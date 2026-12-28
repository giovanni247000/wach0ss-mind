#!/bin/bash
# Installa Mind su Raspberry Pi OS, Debian o Ubuntu a 64 bit. Lo stesso comando, dopo aver scaricato una versione più nuova, lo aggiorna.
#
#   sudo bash install.sh                           i file vanno in /var/lib/nass
#   sudo bash install.sh --dati /mnt/disco/nass    i file vanno su un altro disco
#   sudo bash install.sh --copia /mnt/copia        in più, ogni notte una copia di sicurezza su un secondo disco
#   sudo bash install.sh --disinstalla             toglie Mind; i file restano, se non chiedi altro
#   sudo bash install.sh --elimina                 toglie Mind, tutti i file e ogni traccia, senza ritorno
#
# I dischi si possono scegliere anche dopo, dal browser, nella pagina «Dischi».
# Con --si non fa domande, tranne prima di eliminare. Installare si può ripetere quando si vuole: fa solo ciò che manca, e non tocca mai i file.

# Ogni passo è una funzione e dice che cosa fa prima di farlo. L'ordine è in `set_up`.
# Dove si elimina qualcosa, ${nome:?} ferma tutto se quel percorso fosse vuoto.
set -euo pipefail
umask 022                                 # con una più stretta l'utente «nass» non potrebbe leggere il programma
PATH=$PATH:/usr/local/sbin:/usr/sbin:/sbin # in Debian mancano a chi diventa root con `su` senza trattino

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd) # la cartella server/ scaricata, oppure /opt/nass
# Come si ripete questo comando. Chi ha scritto `git clone … && sudo bash …/install.sh` la seconda volta si fermerebbe già a git clone.
OPTIONS=${*:+ $*}
AGAIN="sudo bash $HERE/deploy/install.sh$OPTIONS"
[ ! -e "${HERE%/*}/install.sh" ] || AGAIN="sudo bash ${HERE%/*}/install.sh$OPTIONS"
ROOT=${NASS_TEST_ROOT:-}                              # vuota: solo le prove ci mettono una cartella, per non toccare il computer
OPT=$ROOT/opt/nass
ETC=$ROOT/etc/nass
UNITS=$ROOT/etc/systemd/system
RULES=$ROOT/etc/udev/rules.d
COMMAND=$ROOT/usr/local/bin/nass
MEMORY=$ROOT/var/lib/nass-dischi # ciò che ricorda chi lavora sui dischi per la pagina «Dischi»: src/storage/memory.ts
CODE='src admin deploy scripts package.json'
SERVICES='nass.service nass-copia.service nass-copia.timer nass-copia-ritorno.service nass-dischi.service nass-dischi-lavoro.service nass-dischi.socket'

DATA=''         # la cartella dei file
IS_MOVING=''    # non è quella di prima
MOUNT=''        # dove è collegato il disco che la contiene
COPY=''         # la cartella delle copie
IS_NEW_COPY=''  # è stata chiesta adesso
IS_ASKING=1
IS_CHANGED=''   # c'è qualcosa di nuovo: il server va riavviato
IS_STOPPED=''   # il server è spento, e l'abbiamo spento noi
IS_EXPLAINED='' # il motivo per cui ci si ferma è già stato detto
DRAFT=''        # la cartella che si sta preparando: se ci si ferma prima si butta
NOTES=()        # ciò che resta da fare a mano

. "$HERE/deploy/turno.sh"

say() { printf '%s\n' "$*"; }
step() { printf '\n== %s\n' "$*"; }
note() { NOTES+=("$*"); }
refuse() {
  printf '\n%s\n' "$*" >&2
  IS_EXPLAINED=1
  exit 1
}
usage() { sed -n '2,/^$/s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"; }
# Lo stesso comando senza dire dove vanno i file, o con un'altra cartella.
without_data() { sed 's| --dati [^ ]*||' <<<"$AGAIN"; }
with_data() { printf '%s --dati %s\n' "$(without_data)" "$1"; }

# Comunque vada a finire, un server che era acceso non resta spento.
leave() {
  local code=$?
  # Può essere proprio lo spazio che manca.
  [ -z "$DRAFT" ] || rm -rf "${DRAFT:?}" || true
  [ -z "$IS_STOPPED" ] || systemctl start nass || true
  if [ $code != 0 ] && [ -z "$IS_EXPLAINED" ]; then
    printf '\nQualcosa non è andato: il motivo è qui sopra. Quando hai rimediato scrivi questo, che riparte da ciò che manca:\n  %s\n' "$AGAIN" >&2
  fi
  exit $code
}

# ---------------------------------------------------------------- La configurazione

# Il valore di una voce di nass.env, o niente.
value() { [ ! -e "$ETC/nass.env" ] || sed -n "s/^$1=//p" "$ETC/nass.env" | tail -n 1; }

# Il file «$1.nuovo» prende il posto di «$1» in un colpo solo: anche se manca la corrente, o il disco è pieno, ce n'è sempre uno intero.
swap() {
  sync "$1.nuovo"
  mv -f "$1.nuovo" "$1"
  sync "$(dirname "$1")"
  IS_CHANGED=1
}

# Cambia una voce di nass.env e lascia il resto com'è.
set_value() {
  local text file=$ETC/nass.env
  text=$(sed "s|^$1=.*|$1=$2|" "$file")
  grep -q "^$1=" <<<"$text" || text+=$'\n'"$1=$2"
  [ "$text" != "$(cat "$file")" ] || return 0
  cp -p "$file" "$file.nuovo" # stesso proprietario e stessi permessi
  printf '%s\n' "$text" >"$file.nuovo"
  swap "$file"
}

# Scrive un file di sistema, se non è già così: percorso, permessi, testo.
write() {
  if [ -e "$1" ] && [ "$3" = "$(cat "$1")" ]; then
    chmod "$2" "$1"
    return
  fi
  mkdir -p "$(dirname "$1")"
  printf '%s\n' "$3" >"$1.nuovo"
  chmod "$2" "$1.nuovo"
  swap "$1"
}

# Mette al suo posto un file di deploy/, scrivendoci la cartella dei file. Le altre sostituzioni cambiano qualcosa solo nelle prove.
place() {
  local text
  text=$(sed -e "s|@DATI@|$DATA|g" -e "s|/opt/nass|$OPT|g" -e "s|/etc/|$ROOT/etc/|g" -e "s|/usr/local/bin/nass|$COMMAND|g" -e "s|/run/nass|$ROOT/run/nass|g" "$HERE/deploy/$1")
  write "$2" "$3" "$text"
}

# L'unità di systemd per il disco collegato in un punto: /mnt/disco-dati diventa mnt-disco\x2ddati.mount.
unit_of() { systemd-escape -p --suffix=mount "$1"; }

# Il servizio $1 aspetta il disco collegato in $2, prova a ricollegarlo, e può scrivere in $3. Dopo un errore grave se lo fa anche ricollegare (ricollega.sh). Quando il
# disco lo sceglie la pagina «Dischi» questo file lo scrive lei, con le stesse righe (src/storage/connect.ts): qui allora non cambia nulla.
wait_for() {
  local unit text path=$UNITS/$1.service.d/50-dischi.conf
  if [ -z "$2" ]; then
    rm -f "$path"
    rmdir "$(dirname "$path")" 2>/dev/null || true
    return
  fi
  unit=$(unit_of "$2")
  text="# Scritto da Mind: quale disco aspettare.
[Unit]
Wants=$unit
After=$unit"
  [ -z "${3-}" ] || text+="

[Service]
ReadWritePaths=-$3"
  [ -z "${3-}" ] || ! is_loose "$2" || text+="
Environment=\"NASS_RICOLLEGA=$2\""
  write "$path" 644 "$text"
  loosen "$2" "$unit"
}

# I dischi del sistema non si scollegano mai.
is_loose() { case $1 in / | /usr | /usr/* | /var | /var/* | /home | /home/* | /boot | /boot/* | /opt | /opt/*) return 1 ;; esac; }

# Un disco collegato da una riga di /etc/fstab e strappato via mentre qualcuno lo usa per il sistema resta collegato: quando torna, il suo posto è ancora occupato.
# Alle sue unità la pagina «Dischi» lo dice già. $1 è dove si collega, $2 la sua unità.
loosen() {
  if ! is_loose "$1" || [ -e "$UNITS/$2" ]; then return; fi
  write "$UNITS/$2.d/50-mind.conf" 644 '# Scritto da Mind: se il disco viene strappato via, il suo posto si libera.
[Mount]
LazyUnmount=yes'
}

# ---------------------------------------------------------------- Prima di toccare qualcosa

check_system() {
  [ "$(id -u)" = 0 ] || refuse "Serve sudo:  $AGAIN"
  if ! command -v apt-get >/dev/null || [ ! -d "$ROOT/run/systemd/system" ]; then
    refuse 'Questo script va bene per Raspberry Pi OS, Debian e Ubuntu. Altrove si può usare Docker: vedi INSTALLAZIONE.md.'
  fi
  case $(dpkg --print-architecture) in
    arm64) ARCH=arm64 ;;
    amd64) ARCH=x64 ;;
    *) refuse 'Mind ha bisogno di un sistema a 64 bit, e questo non lo è. Un Raspberry Pi 3, 4 o 5 va bene: reinstalla Raspberry Pi OS nella versione a 64 bit.' ;;
  esac
}

# Mentre qualcuno copia o sposta i file non si tocca nulla. E finché lavora questo script, non cominciano gli altri.
check_turn() {
  local more=''
  if ! take_turn aggiornamento; then
    [ "$(systemctl show --property=ActiveState --value nass-copia.service)" != activating ] || more="
Se non vuoi aspettare fermala, che la prossima volta riprende da dove era arrivata:
  sudo systemctl stop nass-copia"
    refuse "$BUSY Quando ha finito ripeti:
  $AGAIN$more"
  fi
  [ ! -e "$MEMORY/in-corso" ] || note 'Un lavoro sui dischi si è interrotto. Nella pagina «Dischi» puoi riprenderlo, oppure lasciar perdere.'
}

choose_data() {
  local current next
  current=$(value NASS_DATA_DIR)
  current=${current%/}
  # Senza quella riga si finirebbe sul disco del sistema: lì c'è forse un archivio di anni prima, o se ne creerebbe uno vuoto.
  [ -n "$DATA$current" ] || [ ! -e "$ETC/nass.env" ] || refuse "$ETC/nass.env non dice più dove stanno i file di Mind. Collega il loro disco e indica la cartella, per esempio:
  $AGAIN --dati /mnt/disco/nass"
  DATA=${DATA:-${current:-$ROOT/var/lib/nass}}
  DATA=${DATA%/}
  # La stessa cartella, raggiunta da un altro punto: non c'è niente da spostare.
  [ "$DATA" = "$current" ] || [ "$DATA" -ef "$current" ] || IS_MOVING=1
  check_path "$DATA"
  case ${DATA#"$ROOT"}/ in
    /home/* | /root/*) refuse 'Per proteggerle, il server non vede le cartelle personali. Scegline una fuori da /home, oppure togli --dati e userò /var/lib/nass.' ;;
    /tmp/* | /var/tmp/* | /run/* | /dev/* | /proc/* | /sys/* | /etc/* | /usr/* | /boot/* | /opt/nass/*)
      refuse "$DATA è una cartella del sistema. Va bene, per esempio, /mnt/disco/nass."
      ;;
  esac
  find_disk "$DATA" "$current" --dati
  MOUNT=$FOUND_MOUNT
  check_format

  # Un'installazione interrotta può aver scritto dove andranno i file senza averli ancora creati: allora si può cambiare idea.
  if [ -n "$IS_MOVING" ] && [ -n "$current" ] && { [ -e "$current/nass.db" ] || [ -n "$(value NASS_SERVER_ID)" ]; }; then
    check_move "$current"
  elif [ -e "$DATA/nass.db" ]; then
    return
  elif [ -n "$(value NASS_SERVER_ID)" ]; then
    lost_archive "$DATA"
  elif next=$(moved_to "$DATA") && [ -n "$next" ]; then
    refuse "In $DATA ci sono ancora i file che la pagina «Dischi» ha spostato in $next. Se quel disco funziona collegalo e ripeti così:
  $(with_data "$next")
Per ricominciare da un archivio vuoto serve invece un'altra cartella, per esempio:
  $(with_data /var/lib/mind)"
  elif [ -d "$DATA" ] && [ ! -d "$DATA/objects" ] && [ -n "$(find "$DATA" -mindepth 1 -maxdepth 1 ! -name lost+found ! -name '.*')" ]; then
    # Con `objects` è un archivio che ha perso il database: più avanti `nass crea` lo riconosce e spiega come rimetterlo.
    refuse "In $DATA c'è già dell'altro, e l'archivio vuole una cartella tutta sua. Per esempio:  --dati $DATA/nass"
  fi
}

check_path() {
  [[ $1 =~ ^(/[A-Za-z0-9._-]+)+$ && $1 != */..* ]] || refuse "«$1» non va bene: serve un percorso completo, che comincia con /, fatto solo di lettere senza accenti, cifre, punti e trattini."
}

# Dove la pagina «Dischi» ha spostato i file che stavano in $1; niente, se non li ha spostati lei.
moved_to() { [ -e "$1/nass.db" ] || sed -n 's|^ *"to": "\([A-Za-z0-9._/-]*\)",*$|\1|p' "$1/spostato.json" 2>/dev/null || true; }

lost_archive() {
  local anew=$AGAIN text next
  next=$(moved_to "$1")
  [ -z "$next" ] || refuse "I file di Mind non sono più in $1: la pagina «Dischi» li ha spostati in $next. Ripeti così:
  $(with_data "$next")"
  text="Non trovo l'archivio in $1: il disco è collegato? Collegalo e ripeti:
  $AGAIN"
  if [ -e "$COMMAND" ]; then
    text+="
Se si è rotto, collega quello nuovo alla stessa cartella, al posto del vecchio, poi rimetti una copia:
  sudo nass ripristina /mnt/copia
Per i dischi scelti nella pagina «Dischi» si fa in un altro modo: lo spiega INSTALLAZIONE.md, in «Rimettere una copia»."
  fi
  # Senza nass.env la cartella va detta di nuovo: altrimenti si finirebbe sul disco del sistema.
  [[ $AGAIN == *' --dati '* ]] || anew+=" --dati $1"
  refuse "$text
Se invece vuoi ricominciare da un archivio vuoto, togli la configurazione di prima e ripeti:
  sudo rm $ETC/nass.env
  $anew"
}

# Una colonna di findmnt per il disco di una cartella. Con x-systemd.automount le righe sono due, e quella giusta è l'ultima. -v: di btrfs, il disco senza il volume.
about_disk() { findmnt -n -v -o "$1" --target "$2" | tail -n 1; }

# La cartella, o la più vicina che c'è già.
nearest() {
  local near=$1
  while [ ! -d "$near" ]; do near=$(dirname "$near"); done
  printf '%s\n' "$near"
}

# Una cartella in cui si collegano i dischi. Se il disco non c'è è una cartella qualunque della scheda SD: lì non si scrive.
is_dock() { case ${1#"$ROOT"}/ in /mnt/* | /media/*) ;; *) return 1 ;; esac; }

# Il punto in cui si collega il disco di una cartella, anche se adesso non c'è. Niente se è quello del sistema, o se non si sa.
point_of() {
  local near=$1 mounted
  mounted=$(about_disk TARGET "$(nearest "$1")")
  while [ "$near" != / ] && [ "$near" != "$mounted" ] && [ ! -e "$UNITS/$(unit_of "$near")" ] && [ -z "$(findmnt --fstab -n -o TARGET --target "$near" || true)" ]; do
    near=$(dirname "$near")
  done
  [ "$near" = / ] || printf '%s\n' "$near"
}

# Il disco di una cartella è collegato.
is_plugged() {
  local point
  point=$(point_of "$1")
  if [ -n "$point" ]; then [ "$(about_disk TARGET "$(nearest "$point")")" = "$point" ]; else ! is_dock "$1"; fi
}

# Trova il disco su cui sta, o starà, la cartella $1. Quella di prima è $2, e si cambia con l'opzione $3.
find_disk() {
  local again
  FOUND_MOUNT=$(about_disk TARGET "$(nearest "$1")")
  FOUND_TYPE=$(about_disk FSTYPE "$(nearest "$1")")
  # Con x-systemd.automount, se il disco è scollegato resta solo la riga di systemd.
  if [ "$FOUND_TYPE" != autofs ] && is_plugged "$1"; then return; fi
  if [ -z "$(value NASS_SERVER_ID)" ] && [ "$FOUND_TYPE" != autofs ] && [[ $AGAIN == *" $3 "* ]]; then
    again="Puoi installare Mind senza $3, e scegliere il disco dopo, dal browser, nella pagina «Dischi». Per prepararlo tu, invece, c'è INSTALLAZIONE.md, in «Un disco per i file»."
  else
    # Chi ha già Mind non deve pensare che il disco sia da preparare di nuovo, cioè da cancellare.
    again="Collegalo e ripeti:
  $AGAIN
Per vedere se il computer lo riconosce:  lsblk -f
Se contiene già i file di Mind, o una copia, non prepararlo di nuovo: li cancelleresti."
    case $1 in
      "$2") again+="
Se si è rotto, INSTALLAZIONE.md spiega come rimettere una copia su quello nuovo, in «Rimettere una copia»." ;;
      *) [ -z "$2" ] || again+="
Adesso la cartella è $2: se va bene quella, ripeti senza $3." ;;
    esac
  fi
  refuse "In $1 non c'è nessun disco collegato. $again"
}

# Il disco vero e proprio: due partizioni dello stesso disco si rompono insieme. Niente, se non si riesce a sapere.
disk_of() { lsblk -nrso NAME,TYPE "$(about_disk SOURCE "$1")" 2>/dev/null | awk '$2 == "disk" { print $1; exit }' || true; }

is_same_disk() {
  local one two
  one=$(disk_of "$(nearest "$1")") two=$(disk_of "$(nearest "$2")")
  if [ -n "$one" ] && [ -n "$two" ]; then
    [ "$one" = "$two" ]
  else
    [ "$(about_disk TARGET "$(nearest "$1")")" = "$(about_disk TARGET "$(nearest "$2")")" ]
  fi
}

check_format() {
  local why
  case $FOUND_TYPE in
    ext[234] | btrfs | xfs | zfs | f2fs | bcachefs) return ;;
    vfat | msdos | exfat | ntfs | ntfs3 | fuseblk | hfsplus) why="Il disco di $DATA è in formato $FOUND_TYPE: non conosce i permessi di Linux, e se manca la corrente si può rovinare." ;;
    tmpfs | ramfs | overlay) why="Ciò che sta in $DATA sparisce al riavvio." ;;
    *) why="$DATA sta su un disco di rete, o di un tipo che non conosco ($FOUND_TYPE): prima o poi il database si rovinerebbe." ;;
  esac
  refuse "$why
Per i file di Mind serve un disco collegato a questo computer, in formato ext4. Lo prepara la pagina «Dischi», nel browser; per farlo tu, INSTALLAZIONE.md spiega come, in «Un disco per i file».
Attenzione: preparare un disco cancella ciò che contiene."
}

# I file stanno in $1 e si vuole passare a DATA: li sposta chi amministra, qui si controlla che ci siano tutti.
check_move() {
  local plain moving="  sudo systemctl stop nass
  sudo cp -aT $1 $DATA
  $AGAIN"
  # Chi aggiorna può aver ripreso dalla cronologia il comando della prima volta, e intanto dalla pagina «Dischi» i file sono andati altrove.
  plain=$(without_data)
  [ ! -e "$1/nass.db" ] || [ -z "$(moved_to "$DATA")" ] || refuse "I file di Mind non sono più in $DATA: li ha spostati la pagina «Dischi», e ora stanno in $1. Ripeti senza --dati:
  $plain"
  [ -e "$1/nass.db" ] || [ -e "$DATA/nass.db" ] || lost_archive "$1"
  [ -e "$DATA/nass.db" ] || refuse "I file di Mind sono in $1. Se devono restare lì:
  $plain
Per spostarli su un altro disco c'è la pagina «Dischi», nel browser. Per metterli in $DATA, invece:
$moving"
  ! systemctl is-active --quiet nass || refuse "Il server è acceso, e in $DATA mancherebbe ciò che nel frattempo arriva in $1. Ricomincia da qui:
$moving"
  [ "$(NASS_DATA_DIR=$DATA "$COMMAND" stato --id)" = "$(value NASS_SERVER_ID)" ] || refuse "In $DATA c'è un altro archivio, non quello che sta in $1."
  note "I file ora stanno in $DATA. Quando hai visto che ci sono tutti puoi eliminare la cartella di prima:  sudo rm -r $1"
  leave_disk "$1"
}

# La cartella $1 non serve più. Se il suo disco l'aveva collegato la pagina «Dischi», è lei che lo scollega; se è spenta, lo può fare solo chi amministra.
leave_disk() {
  local point unit
  point=$(point_of "$1")
  [ -n "$point" ] || return 0
  unit=$UNITS/$(unit_of "$point")
  [ -e "$unit" ] || return 0
  if systemctl is-enabled --quiet nass-dischi.socket; then
    note "Il disco in $point si scollega da solo appena apri la pagina «Dischi», nel browser. Ciò che contiene resta lì: quando non ti serve più, è da quella pagina che lo cancelli."
  else
    note "$(unplugging "$unit")"
  fi
}

# Come si scollega per sempre un disco scelto nella pagina «Dischi»: $1 è il file della sua unità.
unplugging() {
  say "Il disco in $(sed -n 's/^Where=//p' "$1") resta collegato, e si ricollega da solo a ogni accensione. Quando non ti serve più:
  sudo systemctl disable --now '${1##*/}' && sudo rm '$1'"
}

# Il disco dei file deve ricollegarsi da solo a ogni accensione, e se manca non deve bloccare il computer.
check_fstab() {
  local options why='deve ricollegarsi da solo a ogni accensione e, se manca, non deve bloccare il computer' advice='ci vuole questa riga' pass=0 safe=''
  case $MOUNT in / | /var | /var/lib) return ;; esac
  # Lo ricollega già un'unità di systemd: di solito quella della pagina «Dischi».
  [ ! -e "$UNITS/$(unit_of "$MOUNT")" ] || return 0
  # ZFS ricollega i suoi dischi da sé, senza /etc/fstab.
  [ "$FOUND_TYPE" != zfs ] || return 0
  options=$(findmnt --fstab -n -o OPTIONS --target "$MOUNT") || options=''
  [ -z "$options" ] || advice="ci vuole questa riga, al posto di quella che c'è"
  # Al primo errore grave il sistema smette di scriverci: Mind se ne accorge e lo fa controllare. Senza, continuerebbe come se niente fosse.
  case $FOUND_TYPE in ext*) pass=2 safe=errors=remount-ro, ;; esac
  if [[ ,$options, = *,nofail,* ]]; then
    # Le istruzioni della versione 1.0.0 dicevano «nofail», ma non «errors=».
    [ -n "$safe" ] && [[ ,$options != *,errors=* ]] || return 0
    why='deve fermarsi al primo errore grave, invece di continuare a scriverci sopra'
  fi
  note "Il disco in $MOUNT $why. In /etc/fstab $advice:
  UUID=$(about_disk UUID "$MOUNT")  $MOUNT  $FOUND_TYPE  defaults,noatime,${safe}nofail,x-systemd.device-timeout=30  0  $pass"
}

# Le copie stanno davvero su un altro disco? Se no, ciò che si sta scegliendo adesso si rifiuta. Di ciò che era già così lo si dice soltanto: un aggiornamento non
# si ferma per questo, e nemmeno se in quel momento il disco delle copie è altrove.
check_copy() {
  local before is_new='' why
  before=$(value NASS_COPIA)
  before=${before%/}
  COPY=${COPY:-$before}
  COPY=${COPY%/}
  [ -n "$COPY" ] || return 0
  if [ "$COPY" != "$before" ]; then
    is_new=1
    check_path "$COPY"
    find_disk "$COPY" "$before" --copia
    [ -z "$before" ] || leave_disk "$before"
  fi
  if ! is_plugged "$COPY" || ! is_same_disk "$DATA" "$COPY"; then return 0; fi
  why="$COPY sta sullo stesso disco dei file: se si rompe, perdi gli uni e l'altra. Per la copia di ogni notte serve un secondo disco."
  [ -z "$is_new$IS_MOVING" ] || refuse "$why"
  note "$why Lo puoi scegliere nella pagina «Dischi»."
}

version_of() { sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$1/package.json" 2>/dev/null || true; }

introduce() {
  local version installed
  version=$(version_of "$HERE")
  installed=$(version_of "$OPT")
  if [ -n "$installed" ] && [ -n "$(value NASS_SERVER_ID)" ]; then
    if [ "$installed" = "$version" ]; then
      say "Mind $version è già installato: controllo che ci sia tutto."
    else
      say "Aggiorno Mind dalla versione $installed alla $version."
    fi
    say "I file restano in $DATA."
    return
  fi
  say "Installo Mind $version su questo computer:

  1. con apt, i programmi che leggono foto, video, musica e PDF
  2. Node.js, da nodejs.org, se manca
  3. l'utente «nass», che fa girare il server ed è l'unico a poter leggere i file
  4. il programma, in $OPT, e il comando «nass»
  5. l'archivio, in $DATA
  6. il servizio, che da oggi parte insieme al computer
  7. un aiutante che collega e prepara i dischi, quando lo chiedi dalla pagina «Dischi»"
  confirm 'Continuo? [S/n]' s
}

# Chi preme soltanto Invio, o non può rispondere, sceglie $2.
confirm() {
  local answer=''
  [ -n "$IS_ASKING" ] || return 0
  printf '\n%s ' "$1"
  read -r answer || echo
  case ${answer:-$2} in [sSyY]*) return ;; esac
  say "Non ho toccato nulla. Per ricominciare:  $AGAIN"
  exit
}

# ---------------------------------------------------------------- L'installazione

is_installed() { [ "$(dpkg-query -W -f '${Status}' "$1" 2>/dev/null)" = 'install ok installed' ]; }

# Quelli di cui si può fare a meno, se ci sono e vanno d'accordo con gli altri: chiederne uno che non si può installare fermerebbe tutto.
can_add() { apt-cache show "$1" >/dev/null 2>&1 && apt-get --simulate install -y ${missing[@]+"${missing[@]}"} "$1" >/dev/null 2>&1 9>&-; }

install_packages() {
  local package missing=()
  step 'I programmi per le anteprime di foto, video, musica e PDF, per i dischi e per farsi trovare nella rete di casa'
  for package in libvips-tools libheif-examples ffmpeg poppler-utils avahi-daemon curl ca-certificates fdisk e2fsprogs; do
    is_installed "$package" || missing+=("$package")
  done
  if [ ${#missing[@]} = 0 ]; then
    say 'Ci sono già.'
    add_f3
    return
  fi
  say "Installo con apt: ${missing[*]}. Possono volerci alcuni minuti."
  # Un computer appena acceso spesso si sta aggiornando da solo, e tiene occupato apt.
  apt-get update 9>&- || { say 'Riprovo tra mezzo minuto.'; sleep 30; apt-get update 9>&-; }
  # Nei sistemi più recenti ciò che legge le foto degli iPhone è un pacchetto a parte. Con i «backports», Debian 12 ne ha uno che vuole una libreria più nuova
  # della sua, e lì non serve.
  for package in libheif-plugin-libde265 f3; do
    is_installed "$package" || ! can_add "$package" || missing+=("$package")
  done
  DEBIAN_FRONTEND=noninteractive apt-get install -y -o DPkg::Lock::Timeout=600 "${missing[@]}" 9>&- ||
    refuse "apt non è riuscito a installare tutto: il motivo è qui sopra. Se su Ubuntu non trova un pacchetto, manca la raccolta «universe»:  sudo add-apt-repository universe
Poi ripeti:  $AGAIN"
  # Il server li cerca quando parte.
  IS_CHANGED=1
}

# Con f3 si scoprono i dischi che dichiarano più spazio di quanto ne hanno. Chi aggiorna senza Internet ne fa a meno, e la volta dopo si riprova.
add_f3() {
  ! is_installed f3 || return 0
  say 'Manca f3, che riconosce i dischi contraffatti: provo a installarlo con apt.'
  { apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y -o DPkg::Lock::Timeout=600 f3; } 9>&- || say 'Non ci riesco, e vado avanti senza.'
}

# Dalla 24.7 Node protegge le password con Argon2, ma non tutte le distribuzioni lo includono: si prova.
is_good_node() {
  "$1" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit((a > 24 || (a === 24 && b >= 7)) && require("node:crypto").argon2 ? 0 : 1)' >/dev/null 2>&1
}

install_node() {
  local site=https://nodejs.org/dist/latest-v24.x found sums line file version work=$OPT/node.nuovo
  step 'Node.js, il programma che fa funzionare il server'
  found=$(command -v node || true)
  # Quello di una cartella personale, come con nvm, il servizio non lo vedrebbe; e snap lì dentro non parte.
  case $(readlink -f "$found" 2>/dev/null || true) in '' | /home/* | /root/* | */snap) found='' ;; esac
  if [ -n "$found" ] && is_good_node "$found"; then
    say "Uso quello che c'è già: $found, versione $("$found" --version)."
    if [ "$(readlink "$OPT/node/bin/node" || true)" != "$found" ]; then
      rm -rf "${OPT:?}/node"
      mkdir -p "$OPT/node/bin"
      ln -s "$found" "$OPT/node/bin/node"
      IS_CHANGED=1
    fi
    return
  fi

  if ! sums=$(curl -fsSL "$site/SHASUMS256.txt"); then
    is_good_node "$OPT/node/bin/node" || refuse "Per scaricare Node.js da nodejs.org serve Internet. Controlla la rete e ripeti:  $AGAIN"
    say "Non riesco a sapere se ce n'è uno più nuovo: tengo quello che c'è."
    return
  fi
  line=$(grep -E "^[0-9a-f]{64}  node-v[0-9.]+-linux-$ARCH\.tar\.gz$" <<<"$sums") || refuse 'Non trovo Node.js per questo computer su nodejs.org.'
  file=${line#*  }
  version=${file#node-}
  version=${version%%-*}
  if [ "$("$OPT/node/bin/node" --version 2>/dev/null || true)" = "$version" ]; then
    say "C'è già l'ultima versione, la $version."
    return
  fi
  say "Scarico la $version da nodejs.org e ne verifico l'impronta."
  rm -rf "${OPT:?}/node.nuovo"
  DRAFT=$work
  mkdir -p "$work"
  curl -fSL --progress-bar -o "$work/$file" "$site/$file"
  if ! (cd "$work" && sha256sum -c - <<<"$line"); then
    rm -rf "${OPT:?}/node.nuovo"
    refuse "Il file scaricato non è quello pubblicato da nodejs.org, e non lo uso. Ripeti:  $AGAIN"
  fi
  tar xzf "$work/$file" -C "$work" --strip-components=1 --no-same-owner
  rm "${work:?}/${file:?}"
  is_good_node "$work/bin/node" || refuse "Node.js $version su questo computer non funziona."
  rm -rf "${OPT:?}/node"
  mv "$work" "$OPT/node"
  DRAFT=''
  IS_CHANGED=1
}

create_user() {
  step "L'utente «nass»"
  if id -u nass >/dev/null 2>&1; then
    say "C'è già."
    return
  fi
  say 'Lo creo. Fa girare il server e possiede i file; con questo nome non si può entrare nel computer.'
  useradd --system --user-group --no-create-home --home-dir "$DATA" --shell /usr/sbin/nologin nass
}

has_same_code() {
  local part
  for part in $CODE; do diff -rq "$HERE/$part" "$OPT/$part" >/dev/null 2>&1 || return 1; done
}

install_code() {
  local part work=$OPT/nuovo aside=$OPT/scambio
  step "Il programma, in $OPT, e il comando «nass»"
  # Lo scambio si era interrotto a metà: prima si rimette tutto com'era.
  if [ -d "$aside" ]; then
    for part in $CODE INSTALLAZIONE.md; do
      [ ! -e "$aside/$part" ] || { rm -rf "${OPT:?}/$part"; mv "$aside/$part" "$OPT/$part"; }
    done
    rmdir "$aside"
  fi
  if has_same_code; then
    say "C'è già questa versione."
  else
    [ ! -e "$OPT/src" ] || stop_server
    rm -rf "${OPT:?}/nuovo"
    DRAFT=$work
    mkdir -p "$work"
    for part in $CODE INSTALLAZIONE.md; do [ ! -e "$HERE/$part" ] || cp -R "$HERE/$part" "$work/"; done
    # Nella cartella scaricata la guida sta con le altre.
    [ -e "$work/INSTALLAZIONE.md" ] || [ ! -e "$HERE/../docs/INSTALLAZIONE.md" ] || cp "$HERE/../docs/INSTALLAZIONE.md" "$work/"
    # Chi fa girare il server lo può leggere, ma non cambiare.
    chown -R root:root "$work"
    chmod -R u=rwX,go=rX "$work"
    mkdir "$aside"
    for part in $CODE INSTALLAZIONE.md; do
      [ ! -e "$OPT/$part" ] || mv "$OPT/$part" "$aside/$part"
      [ ! -e "$work/$part" ] || mv "$work/$part" "$OPT/$part"
    done
    rmdir "$work"
    DRAFT=''
    # La versione di prima si tiene: se la nuova desse problemi si torna indietro con il suo install.sh.
    rm -rf "${OPT:?}/precedente"
    if [ -e "$aside/src" ]; then mv "$aside" "$OPT/precedente"; else rmdir "$aside"; fi
    IS_CHANGED=1
    say 'Copiato.'
  fi
  # Se si sta tornando indietro, dove era partito questo script adesso c'è l'altra versione.
  [ "$HERE" != "$OPT/precedente" ] || AGAIN="sudo bash $OPT/deploy/install.sh$OPTIONS"
  HERE=$OPT
  place nass "$COMMAND" 755
}

# Una versione nuova può cambiare il database, e quella di prima non lo saprebbe più leggere: se ne tiene una copia, per poter tornare indietro.
stop_server() {
  local file part copies=$DATA/backups
  say 'Spengo il server per qualche secondo e metto da parte una copia del database.'
  IS_STOPPED=1
  systemctl stop nass 2>/dev/null || true
  ! systemctl is-active --quiet nass || refuse 'Il server non si spegne. Riprova tra un minuto.'
  [ -e "$DATA/nass.db" ] || return 0
  # Si era tornati indietro senza rimettere il database di allora: è già quello della versione nuova, e la copia buona è quella che c'è.
  [[ $("$COMMAND" stato 2>&1) != *'versione più nuova di Mind'* ]] || return 0
  install -d -o nass -g nass -m 700 "$copies"
  # Basta l'ultima, più quella della versione che si sta installando: chi torna indietro ha bisogno proprio di quella.
  for file in "$copies"/versione-*; do
    case ${file##*/} in "versione-$(version_of "$HERE").db"*) ;; *) rm -f "${file:?}" ;; esac
  done
  for part in '' -wal; do
    [ ! -e "$DATA/nass.db$part" ] || install -o nass -g nass -m 600 "$DATA/nass.db$part" "$copies/versione-$(version_of "$OPT").db$part"
  done
}

write_config() {
  step "La configurazione, in $ETC/nass.env"
  if [ -e "$ETC/nass.env" ]; then
    say "C'è già: la lascio com'è."
  else
    say 'La scrivo. Dentro è spiegata ogni voce.'
    place nass.env "$ETC/nass.env" 640
    chown root:nass "$ETC/nass.env"
  fi
  set_value NASS_DATA_DIR "$DATA"
  [ -z "$COPY" ] || set_value NASS_COPIA "$COPY"
}

create_archive() {
  local id expected
  step "L'archivio, in $DATA"
  if [ -e "$DATA/nass.db" ]; then
    say "C'è già: uso quello."
    # Un disco che arriva da un altro computer: lì l'utente «nass» poteva avere un altro numero.
    [ "$(ls -dn "$DATA" | awk '{ print $3 }')" = "$(id -u nass)" ] || chown -Rh nass:nass "$DATA"
  else
    say "Lo creo, vuoto. Lo può leggere solo l'utente «nass»."
    install -d -o nass -g nass -m 700 "$DATA"
    "$COMMAND" crea >/dev/null
  fi
  id=$("$COMMAND" stato --id)
  expected=$(value NASS_SERVER_ID)
  [ -z "$expected" ] || [ "$expected" = "$id" ] || refuse "L'archivio in $DATA non è quello che questo server usava: è collegato il disco giusto?"
  # Da adesso il server parte solo con questo archivio: se il disco è scollegato, o è un altro, si ferma e aspetta.
  set_value NASS_SERVER_ID "$id"
  # Se la pagina «Dischi» li aveva spostati altrove e adesso sono tornati, ciò che aveva lasciato qui per dirlo non è più vero.
  rm -f "${DATA:?}"/{spostato.json,nass.db.spostato{,-wal,-shm,-journal}}
}

# Chi torna alla versione di prima ha ancora il database di quella più nuova, e con quello il server non parte.
check_database() {
  local saved=$DATA/backups/versione-$(version_of "$OPT").db
  [[ $("$COMMAND" stato 2>&1) == *'versione più nuova di Mind'* ]] || return 0
  IS_STOPPED=''
  if [ ! -e "$saved" ]; then
    [ -e "$OPT/precedente/deploy/install.sh" ] || refuse 'Questo archivio è già passato a una versione più nuova di Mind: installa quella.'
    refuse "Questo archivio è già passato a una versione più nuova di Mind, e la copia di prima non c'è più. Per rimettere quella più nuova:
  sudo bash $OPT/precedente/deploy/install.sh"
  fi
  refuse "Il programma è tornato alla versione di prima, ma il database è ancora quello della più nuova. Per rimettere quello che c'era prima dell'aggiornamento:
  sudo nass ripristina $saved"
}

# I servizi, e chi aspetta quale disco. I collegamenti dei dischi scelti nella pagina «Dischi» (mnt-mind….mount) sono suoi, e qui non si toccano.
place_units() {
  local unit point=''
  wait_for nass "$(point_of "$DATA")" "$DATA"
  [ -z "$COPY" ] || point=$(point_of "$COPY")
  # Se il disco delle copie adesso è altrove, e nessuno sa dove si collega, si tiene ciò che c'era scritto.
  if [ -n "$point" ] || ! is_dock "$COPY"; then wait_for nass-copia "$point"; fi
  place 91-nass-copia.rules "$RULES/91-nass-copia.rules" 644
  for unit in $SERVICES; do place "$unit" "$UNITS/$unit" 644; done
  udevadm control --reload 2>/dev/null || true
  systemctl daemon-reload
  forget_lost
}

# Il disco che la pagina «Dischi» aveva scelto per i file non li contiene più, e non c'è: si è rotto, e si è ricominciato altrove. Non lo si aspetta più a ogni
# accensione; se poi torna è un disco come gli altri, e la pagina può riprendere i suoi file.
forget_lost() {
  local lost point
  lost=$(remembered 'archive?.folder')
  [ -n "$lost" ] && [ "$lost" != "$DATA" ] || return 0
  point=$(point_of "$lost")
  if [ -n "$point" ] && [ -e "$UNITS/$(unit_of "$point")" ] && ! is_plugged "$lost"; then disconnect archive; fi
}

start_service() {
  local second how=start
  step 'Il servizio, che parte insieme al computer'
  # L'aiutante si accende la prima volta. Il segno si toglie quando è acceso: se ci si interrompe prima, la volta dopo è ancora la prima.
  [ -e "$UNITS/nass-dischi.socket" ] || touch "$OPT/accendi-dischi"
  # Chi disinstalla e poi reinstalla ritrova la configurazione, ma il timer va riacceso.
  [ -e "$UNITS/nass-copia.timer" ] || IS_NEW_COPY=1
  place_units
  [ -z "$IS_CHANGED$IS_STOPPED" ] || how=restart
  start_helper "$how"
  systemctl enable --quiet nass
  check_database
  # Chi ha copiato i file a mano, come dice INSTALLAZIONE.md, può staccare il disco appena legge «Fatto»: devono esserci già arrivati.
  sync -f "$DATA" || note 'Il disco dei file ha dato un errore mentre scriveva. Per sapere se manca qualcosa:  sudo nass controlla'
  # Se non risponde come dice nass.env, per esempio perché intanto è cambiata la porta, il server va riavviato lo stesso.
  [ "$how" = restart ] || "$COMMAND" stato >/dev/null 2>&1 || how=restart
  systemctl "$how" nass
  IS_STOPPED=''
  for ((second = 0; second < 60; second++)); do
    if "$COMMAND" stato >/dev/null 2>&1; then
      say 'Il server è acceso.'
      return
    fi
    sleep 1
  done
  journalctl -u nass -n 20 --no-pager -o cat >&2 || true
  refuse "Il server non risponde: qui sopra c'è ciò che ha scritto. Se era un aggiornamento, INSTALLAZIONE.md spiega come tornare alla versione di prima."
}

# L'aiutante che lavora per la pagina «Dischi». Si accende la prima volta: chi poi l'ha spento lo ritrova spento.
start_helper() {
  # Un lavoro interrotto riprende da solo quando il computer si riaccende.
  systemctl enable --quiet nass-dischi-lavoro.service
  if [ -e "$OPT/accendi-dischi" ]; then
    systemctl enable --quiet --now nass-dischi.socket || { note "La pagina «Dischi» non può ancora funzionare. Per sapere perché:  sudo systemctl status nass-dischi.socket"; return; }
    rm -f "${OPT:?}/accendi-dischi"
    say 'I dischi per i file e per le copie si scelgono dal browser: entra con il nome utente di chi amministra Mind, e apri «Dischi».'
  elif systemctl is-enabled --quiet nass-dischi.socket; then
    systemctl "$1" nass-dischi.socket || note "La pagina «Dischi» si è fermata. Per sapere perché:  sudo systemctl status nass-dischi.socket"
  fi
}

schedule_copy() {
  step "La copia di sicurezza, in $COPY"
  # Chi l'ha spenta lo ha fatto apposta: per esempio per tenere ciò che nel frattempo ha eliminato da Mind.
  if [ -z "$IS_NEW_COPY" ] && ! systemctl is-enabled --quiet nass-copia.timer; then
    say 'Quella di ogni notte è spenta, e la lascio così. Per riaccenderla:  sudo systemctl enable --now nass-copia.timer'
    return
  fi
  # Se è rimasta indietro parte subito: da qui in poi non deve trovare occupato.
  exec 9>&-
  systemctl enable --quiet --now nass-copia.timer
  say "Parte da sola ogni notte verso le quattro e mezza. La prima è la più lunga, e puoi farla subito:  sudo nass copia $COPY"
}

check_firewall() {
  local port
  port=$(value NASS_PORT)
  if command -v ufw >/dev/null && [[ $(LC_ALL=C ufw status) == *'Status: active'* ]]; then
    note "Il firewall di questo computer è acceso. Per far entrare gli iPhone:  sudo ufw allow ${port:-8443}/tcp"
  fi
}

# I portatili si addormentano quando si chiude lo schermo, e i computer con il desktop anche da soli, se per un po' nessuno li usa.
check_sleep() {
  grep -qs mem "$ROOT/sys/power/state" || return 0
  compgen -G "$ROOT/sys/class/power_supply/BAT*" >/dev/null || [ -e "$UNITS/display-manager.service" ] || return 0
  [ "$(systemctl show -p LoadState --value suspend.target)" != masked ] || return 0
  note "Questo computer può addormentarsi, e mentre dorme Mind non risponde. Per tenerlo sveglio, anche con lo schermo chiuso:
  sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target"
}

farewell() {
  local text
  step 'Fatto'
  # Il codice QR della prima configurazione, oppure, se è già stata fatta, lo stato del server.
  "$COMMAND" codice 2>/dev/null || "$COMMAND" stato
  [ ${#NOTES[@]} = 0 ] || for text in "${NOTES[@]}"; do printf '\nDa fare: %s\n' "$text"; done
}

set_up() {
  check_system
  check_turn
  choose_data
  check_fstab
  check_copy
  introduce
  install_packages
  install_node
  create_user
  install_code
  write_config
  create_archive
  start_service
  # Chi ha ricominciato senza dire dove vanno le copie troverebbe ogni notte un errore.
  if [ -n "$COPY" ]; then schedule_copy; else systemctl disable --quiet --now nass-copia.timer; fi
  check_firewall
  check_sleep
  farewell
}

# ---------------------------------------------------------------- La disinstallazione

# Il servizio, il comando «nass» e ciò che sta accanto a loro.
remove_service() {
  local unit
  # Uno per uno: se una di queste unità non c'è, systemctl non toccherebbe nemmeno le altre.
  for unit in $SERVICES; do systemctl disable --quiet --now "$unit" 2>/dev/null || true; done
  for unit in $SERVICES; do rm -f "${UNITS:?}/$unit"; done
  wait_for nass ''
  wait_for nass-copia ''
  for unit in "$UNITS"/*.mount.d; do
    [ -e "$unit/50-mind.conf" ] || continue
    rm -f "$unit/50-mind.conf"
    rmdir "$unit" 2>/dev/null || true
  done
  # L'ultimo è dove systemd si segna quando è partita la copia di ogni notte.
  rm -f "${RULES:?}"/{90-nass-dischi,91-nass-copia}.rules "$ROOT/etc/avahi/services/nass.service" "${COMMAND:?}" "$ROOT/var/lib/systemd/timers/stamp-nass-copia.timer"
  udevadm control --reload 2>/dev/null || true
  systemctl daemon-reload
}

# In una cartella dei file toglie solo ciò che ha scritto Mind: se c'è dell'altro, resta.
remove_files() {
  rm -rf "${1:?}"/{nass.db{,.spostato,.tmp}{,-wal,-shm,-journal},objects,uploads,cache,tls,backups,lost,arrivo,spostato.json,in-arrivo.json,copia.json}
  rmdir "$1" 2>/dev/null || true
}

# I file, le impostazioni e l'utente del servizio.
remove_data() {
  [ -z "$DATA" ] || remove_files "$DATA"
  rm -rf "${ETC:?}"
  [ "$(remembered 'archive?.folder')" != "$DATA" ] || disconnect archive
  [ -z "${1-}" ] || disconnect "$1"
  rm -rf "${MEMORY:?}"
  userdel nass 2>/dev/null || true
}

uninstall() {
  local answer='' copies before unit is_missing=''
  [ "$(id -u)" = 0 ] || refuse "Serve sudo:  $AGAIN"
  DATA=$(value NASS_DATA_DIR)
  DATA=${DATA%/}
  [ -n "$DATA" ] || refuse "Non trovo $ETC/nass.env: Mind non è installato."
  check_turn
  say "Tolgo Mind da questo computer: il servizio, il comando «nass» e il programma, in $OPT.
I file restano in $DATA."
  if [ -n "$IS_ASKING" ] && [ ! -e "$DATA/nass.db" ] && [ ! -e "$DATA/objects" ]; then
    is_missing=1
    say 'Adesso però lì non ci sono: forse il loro disco è scollegato. Se vuoi eliminare anche loro rispondi di no, collega il disco e ripeti.'
  fi
  confirm 'Continuo? [s/N]' n
  if [ -n "$IS_ASKING" ] && [ -z "$is_missing" ]; then
    say "
Vuoi eliminare per sempre anche i file, quelli di tutte le persone, con le copie notturne del database?
Se sì scrivi il percorso della cartella, $DATA. Altrimenti premi soltanto Invio."
    read -r answer || echo
  fi

  remove_service
  if [ -n "$answer" ] && [ "$answer" = "$DATA" ]; then
    copies=$(value NASS_COPIA)
    before=$(remembered 'previous?.folder')
    remove_data
    say 'Fatto. Ho eliminato anche i file.'
    [ ! -d "$before" ] || [ "$before" = "$DATA" ] || say "Quelli che la pagina «Dischi» ha spostato altrove sono ancora anche in $before. Per eliminarli:  sudo rm -r $before"
    [ -z "$copies" ] || say "In $copies c'è ancora la copia di sicurezza."
  else
    say "Fatto. I file sono ancora in $DATA, e la configurazione in $ETC: se reinstalli Mind li ritrova da solo."
  fi
  rm -rf "${OPT:?}"
  # I dischi scelti nella pagina «Dischi» restano collegati finché contengono qualcosa di Mind.
  for unit in "$UNITS"/*mnt-mind*.mount; do [ ! -e "$unit" ] || unplugging "$unit"; done
  say 'I programmi installati con apt, come ffmpeg, restano: potrebbero servire ad altro.'
}

# Un'espressione su ciò che ricorda chi lavora sui dischi. Niente, se non c'è.
remembered() {
  "$OPT/node/bin/node" -p "JSON.parse(require('node:fs').readFileSync(process.argv[1], 'utf8')).$1 ?? ''" "$MEMORY/dischi.json" 2>/dev/null || true
}

# Il disco che la pagina «Dischi» aveva scelto per i file, o per le copie, non serve più: se l'aveva collegato lei si può staccare.
disconnect() {
  [ "$(remembered "$1?.managed")" = true ] || return 0
  "$OPT/node/bin/node" --input-type=module -e '
    const [, folder, uuid] = process.argv;
    const [{ thisComputer }, { disconnect }] = await Promise.all(["computer", "connect"].map((name) => import(`${folder}/${name}.ts`)));
    await disconnect(thisComputer(), uuid);' "$OPT/src/storage" "$(remembered "$1?.uuid")" 2>/dev/null || true
}

# ---------------------------------------------------------------- Eliminare tutto

# Per chi cambia computer, o lo dà via. Prima dice che cosa sparisce, e va avanti solo se glielo si scrive. La copia di sicurezza non la tocca mai: è ciò che resta a chi si accorge tardi
# di aver sbagliato.
eliminate() {
  local answer='' is_overwriting='' is_lost='' copies before name folder unit packages=() folders=()
  [ "$(id -u)" = 0 ] || refuse "Serve sudo:  $AGAIN"
  check_turn
  DATA=$(value NASS_DATA_DIR)
  DATA=${DATA%/}
  copies=$(value NASS_COPIA)
  before=$(remembered 'previous?.folder')
  [ "$before" != "$DATA" ] || before=''
  while read -r name; do packages+=("$name"); done < <(added_packages)
  while read -r folder; do folders+=("$folder"); done < <(downloads)

  say 'Elimino Mind da questo computer, per sempre:'
  say '- il programma, il comando «nass» e le impostazioni'
  if [ -e "$DATA/nass.db" ] || [ -e "$DATA/objects" ]; then
    say "- i file di tutte le persone e il database, con le sue copie notturne: $(du -sh "$DATA" 2>/dev/null | cut -f 1) in $DATA"
  elif [ -n "$DATA" ]; then
    is_lost=1
  fi
  [ ! -d "$before" ] || say "- i file di prima che la pagina «Dischi» li spostasse, in $before"
  [ ${#packages[@]} = 0 ] || say "- i programmi che aveva installato con apt, se non servono ad altro: ${packages[*]}"
  say '- il registro del sistema, tutto intero: i messaggi di Mind da soli non si possono togliere'
  [ ${#folders[@]} = 0 ] || for folder in "${folders[@]}"; do say "- la cartella scaricata da GitHub, $folder"; done
  [ -z "$is_lost" ] || say "
I file stanno in $DATA, ma adesso lì non ci sono: forse il loro disco è scollegato. Quelli restano come sono."
  [ -z "$copies" ] || say "
La copia di sicurezza, in $copies, non la tocco."
  say "
Poi non si torna indietro. Se hai portato Mind su un altro computer, prima guarda che lì ci sia tutto."
  printf 'Per continuare scrivi ELIMINA: '
  read -r answer || echo
  case $answer in [eE][lL][iI][mM][iI][nN][aA]) ;; *) say "Non ho toccato nulla. Per ricominciare:  $AGAIN"; exit ;; esac
  say "
Un file eliminato si può ancora recuperare con programmi appositi, finché qualcosa non ci scrive sopra. Alla fine posso riscrivere tutto lo spazio libero del disco del sistema:
sono $(df -hP "$ROOT/var/lib" | awk 'NR == 2 { print $4 }'), con una scheda SD può volerci qualche ora, e intanto gli altri programmi di questo computer potrebbero non riuscire a salvare."
  printf 'Lo faccio? [s/N] '
  read -r answer || echo
  case $answer in [sSyY]*) is_overwriting=1 ;; esac

  step 'Tolgo Mind e i file'
  remove_service
  [ ! -d "$before" ] || remove_files "$before"
  remove_data backup
  forget_user
  rm -rf "${OPT:?}" "$ROOT"/run/{nass,nass-dischi,nass-dischi.sock,nass.lock}
  for unit in "$UNITS"/*mnt-mind*.mount; do [ ! -e "$unit" ] || unplugging "$unit"; done
  if [ ${#packages[@]} != 0 ]; then
    step 'I programmi che aveva installato'
    remove_packages "${packages[@]}"
  fi
  step 'Il registro del sistema'
  clear_logs
  if [ -n "$is_overwriting" ]; then
    step "Lo spazio libero: finisce quando il disco è pieno, ed è normale che lo dica"
    overwrite
  fi
  # Per ultima: se ci si ferma prima, il comando si può ripetere.
  [ ${#folders[@]} = 0 ] || for folder in "${folders[@]}"; do remove_download "$folder"; done

  step "Fatto: su questo computer di Mind non c'è più niente"
  [ -n "$is_lost" ] || [ -z "$(ls -A "$DATA" 2>/dev/null)" ] || say "In $DATA c'è dell'altro, che non è di Mind: l'ho lasciato."
  if [ -n "$copies" ] && [ -d "$copies" ]; then
    say "La copia di sicurezza è ancora in $copies. Per eliminare anche lei:  sudo rm -r $copies"
  elif [ -n "$copies" ]; then
    say 'La copia di sicurezza è ancora sul suo disco, che adesso puoi staccare.'
  fi
  say 'Nella cronologia di questo terminale restano i comandi che hai scritto. Per cancellarla:  history -c && history -w'
}

# Quando si toglie un utente, Linux tiene da parte gli elenchi di prima.
forget_user() {
  local file text
  for file in "$ROOT"/etc/{passwd,group,shadow,gshadow}-; do
    [ -e "$file" ] || continue
    text=$(grep -v '^nass:' "$file") || continue
    printf '%s\n' "$text" >"$file"
  done
}

# I programmi che ha installato questo script, e non chi usa il computer: nel registro di apt il suo comando si riconosce dall'attesa. Quelli di base non si contano.
added_packages() {
  { zgrep -h '^Commandline: apt-get install .*DPkg::Lock::Timeout=600 ' "$ROOT"/var/log/apt/history.log* 2>/dev/null || true; } | tr ' ' '\n' |
    { grep -xE 'libvips-tools|libheif-examples|libheif-plugin-libde265|ffmpeg|poppler-utils|f3' || true; } | sort -u
}

# Ciò che per apt non serve più a niente.
orphans() { LC_ALL=C apt-get --simulate autoremove 2>/dev/null | sed -n 's/^Remv \([^ ]*\).*/\1/p' | sort; }

# Toglie questi programmi e ciò che si erano portati dietro, ma solo se non li usa nient'altro.
remove_packages() {
  local already useless=() name
  already=$(orphans)
  apt-mark auto "$@" >/dev/null || return 0
  while read -r name; do useless+=("$name"); done < <(comm -13 <(printf '%s\n' "$already") <(orphans))
  if [ ${#useless[@]} = 0 ]; then
    say 'Servono anche ad altro: restano.'
    return
  fi
  DEBIAN_FRONTEND=noninteractive apt-get purge -y -o DPkg::Lock::Timeout=600 "${useless[@]}" 9>&- || say 'apt non ci è riuscito: il motivo è qui sopra. Vado avanti.'
}

# Dove c'è rsyslog, i messaggi stanno anche in file di testo.
clear_logs() {
  local file
  { journalctl --quiet --rotate && journalctl --quiet --vacuum-time=1s; } || say 'Non si è svuotato: il motivo è qui sopra. Vado avanti.'
  { zgrep -lwE 'nass|wach0ss-mind' "$ROOT"/var/log/{syslog,messages,daemon.log,user.log,auth.log}* 2>/dev/null || true; } | while read -r file; do
    case $file in *.gz) rm -f "$file" ;; *) : >"$file" ;; esac
  done
}

# Le cartelle scaricate da GitHub: quella da cui parte questo comando, e quella dell'installazione.
downloads() {
  local folder home=''
  [ -z "${SUDO_USER-}" ] || home=$(getent passwd "$SUDO_USER" | cut -d : -f 6)
  for folder in "${HERE%/*}" "$home/wach0ss-mind"; do
    [ ! -d "$folder/.git" ] || [ ! -e "$folder/server/deploy/install.sh" ] || printf '%s\n' "$folder"
  done | sort -u
}

# Se qualcuno ci ha messo qualcosa di suo resta. A git lo chiede il proprietario: per root la cartella di un altro è sospetta.
remove_download() {
  if [ -z "$(runuser -u "$(ls -ld "$1" | awk '{ print $3 }')" -- git -C "$1" status --porcelain --ignored 2>&1)" ]; then
    rm -rf "${1:?}"
  else
    say "In $1 c'è qualcosa di tuo: l'ho lasciata."
  fi
}

# Riempie di zeri lo spazio libero, poi lo restituisce. Il file perde il suo nome prima di crescere: comunque ci si fermi, lo spazio torna libero da solo.
overwrite() {
  local file=$ROOT/var/lib/.spazio-libero disk reserve kept=''
  # ext4 tiene per sé qualche blocco che nessun file può avere, e lì resterebbe ciò che c'era: finché si riempie il disco ci rinuncia.
  disk=$(findmnt -n -o MAJ:MIN --target "$ROOT/var/lib" 2>/dev/null) || disk=''
  reserve=/sys/fs/ext4/$(basename "$(readlink -f "/sys/dev/block/${disk// /}" || echo nessuno)")/reserved_clusters
  if [ -w "$reserve" ]; then
    kept=$(cat "$reserve")
    echo 0 >"$reserve"
  fi
  sync # lo spazio dei file appena eliminati si può riusare solo da qui in poi
  exec 8>"$file"
  rm "$file"
  dd if=/dev/zero bs=4M status=progress >&8 || true
  dd if=/dev/zero bs=4k >&8 2>/dev/null || true # gli ultimi pezzetti, dove uno grande non ci sta
  sync
  exec 8>&-
  [ -z "$kept" ] || echo "$kept" >"$reserve"
}

# ----------------------------------------------------------------

action=set_up
while [ $# -gt 0 ]; do
  case $1 in
    --dati | --copia)
      [ -n "${2-}" ] || { usage >&2; exit 2; }
      if [ "$1" = --dati ]; then DATA=$2; else COPY=$2 IS_NEW_COPY=1; fi
      shift
      ;;
    --si) IS_ASKING='' ;;
    --disinstalla) action=uninstall ;;
    --elimina) action=eliminate ;;
    --aiuto | --help | -h) usage; exit ;;
    *) printf 'Non conosco «%s».\n\n' "$1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done
trap leave EXIT
"$action"
exit
