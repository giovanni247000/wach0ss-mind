#!/bin/bash
# Installa Mind su Raspberry Pi OS, Debian o Ubuntu a 64 bit. Lo stesso comando, dopo aver scaricato una versione più nuova, lo aggiorna.
#
#   sudo bash install.sh                           i file vanno in /var/lib/nass
#   sudo bash install.sh --dati /mnt/disco/nass    i file vanno su un altro disco
#   sudo bash install.sh --copia /mnt/copia        in più, ogni notte una copia di sicurezza su un secondo disco
#   sudo bash install.sh --disinstalla             toglie Mind; i file restano, se non chiedi altro
#
# Con --si non fa domande. Si può ripetere quando si vuole: fa solo ciò che manca, e non tocca mai i file.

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
COMMAND=$ROOT/usr/local/bin/nass
CODE='src admin deploy scripts package.json'

DATA=''         # la cartella dei file
MOUNT=''        # dove è collegato il disco che la contiene
COPY=''         # la cartella delle copie
IS_ASKING=1
IS_CHANGED=''   # c'è qualcosa di nuovo: il server va riavviato
IS_STOPPED=''   # il server è spento, e l'abbiamo spento noi
IS_EXPLAINED='' # il motivo per cui ci si ferma è già stato detto
NOTES=()        # ciò che resta da fare a mano

say() { printf '%s\n' "$*"; }
step() { printf '\n== %s\n' "$*"; }
note() { NOTES+=("$*"); }
refuse() {
  printf '\n%s\n' "$*" >&2
  IS_EXPLAINED=1
  exit 1
}
usage() { sed -n '2,/^$/s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"; }

# Comunque vada a finire, un server che era acceso non resta spento.
leave() {
  local code=$?
  [ -z "$IS_STOPPED" ] || systemctl start nass || true
  if [ $code != 0 ] && [ -z "$IS_EXPLAINED" ]; then
    printf '\nQualcosa non è andato: il motivo è qui sopra. Quando hai rimediato scrivi questo, che riparte da ciò che manca:\n  %s\n' "$AGAIN" >&2
  fi
  exit $code
}

# ---------------------------------------------------------------- La configurazione

# Il valore di una voce di nass.env, o niente.
value() { [ ! -e "$ETC/nass.env" ] || sed -n "s/^$1=//p" "$ETC/nass.env" | tail -n 1; }

# Cambia una voce di nass.env e lascia il resto com'è.
set_value() {
  local text
  text=$(sed "s|^$1=.*|$1=$2|" "$ETC/nass.env")
  grep -q "^$1=" <<<"$text" || text+=$'\n'"$1=$2"
  [ "$text" != "$(cat "$ETC/nass.env")" ] || return 0
  printf '%s\n' "$text" >"$ETC/nass.env"
  IS_CHANGED=1
}

# Mette al suo posto un file di deploy/, scrivendoci i percorsi di questo computer. Le ultime tre sostituzioni cambiano qualcosa solo nelle prove.
place() {
  local text unit=''
  # Un trattino nel percorso diventa \x2d, e sed deve lasciarlo così.
  [ "$MOUNT" = / ] || unit=$(systemd-escape -p --suffix=mount "$MOUNT" | sed 's|\\|&&|g')
  text=$(sed -e "s|@DATI@|$DATA|g" -e "s|@DISCO@|$unit|g" -e "s|/opt/nass|$OPT|g" -e "s|/etc/|$ROOT/etc/|g" -e "s|/usr/local/bin/nass|$COMMAND|g" "$HERE/deploy/$1")
  if [ ! -e "$2" ] || [ "$text" != "$(cat "$2")" ]; then
    mkdir -p "$(dirname "$2")"
    printf '%s\n' "$text" >"$2"
    IS_CHANGED=1
  fi
  chmod "$3" "$2"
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

choose_data() {
  local current
  current=$(value NASS_DATA_DIR)
  DATA=${DATA:-${current:-$ROOT/var/lib/nass}}
  DATA=${DATA%/}
  check_path "$DATA"
  case ${DATA#"$ROOT"}/ in
    /home/* | /root/*) refuse 'Per proteggerle, il server non vede le cartelle personali. Scegline una fuori da /home, oppure togli --dati e userò /var/lib/nass.' ;;
    /tmp/* | /var/tmp/* | /run/* | /dev/* | /proc/* | /sys/* | /etc/* | /usr/* | /boot/* | /opt/nass/*)
      refuse "$DATA è una cartella del sistema. Va bene, per esempio, /mnt/disco/nass."
      ;;
  esac
  find_disk "$DATA"
  MOUNT=$FOUND_MOUNT
  check_format

  # Un'installazione interrotta può aver scritto dove andranno i file senza averli ancora creati: allora si può cambiare idea.
  if [ "$DATA" != "${current:-$DATA}" ] && { [ -e "$current/nass.db" ] || [ -n "$(value NASS_SERVER_ID)" ]; }; then
    check_move "$current"
  elif [ -e "$DATA/nass.db" ]; then
    return
  elif [ -n "$(value NASS_SERVER_ID)" ]; then
    lost_archive "$DATA"
  elif [ -d "$DATA" ] && [ ! -d "$DATA/objects" ] && [ -n "$(find "$DATA" -mindepth 1 -maxdepth 1 ! -name lost+found ! -name '.*')" ]; then
    # Con `objects` è un archivio che ha perso il database: più avanti `nass crea` lo riconosce e spiega come rimetterlo.
    refuse "In $DATA c'è già dell'altro, e l'archivio vuole una cartella tutta sua. Per esempio:  --dati $DATA/nass"
  fi
}

check_path() {
  [[ $1 =~ ^(/[A-Za-z0-9._-]+)+$ && $1 != */..* ]] || refuse "«$1» non va bene: serve un percorso completo, che comincia con /, fatto solo di lettere senza accenti, cifre, punti e trattini."
}

lost_archive() {
  local anew=$AGAIN text="Non trovo l'archivio in $1: il disco è collegato? Collegalo e ripeti:
  $AGAIN"
  [ ! -e "$COMMAND" ] || text+="
Se si è rotto, collega quello nuovo alla stessa cartella, al posto del vecchio, poi rimetti una copia:
  sudo nass ripristina /mnt/copia"
  # Senza nass.env la cartella va detta di nuovo: altrimenti si finirebbe sul disco del sistema.
  [[ $AGAIN == *' --dati '* ]] || anew+=" --dati $1"
  refuse "$text
Se invece vuoi ricominciare da un archivio vuoto, togli la configurazione di prima e ripeti:
  sudo rm $ETC/nass.env
  $anew"
}

# Una colonna di findmnt per il disco di una cartella. Con x-systemd.automount le righe sono due, e quella giusta è l'ultima.
about_disk() { findmnt -n -o "$1" --target "$2" | tail -n 1; }

# Trova il disco su cui sta, o starà, una cartella. /mnt/disco senza il suo disco è una cartella qualunque della scheda SD: lì non si scrive.
find_disk() {
  local near=$1
  while [ ! -d "$near" ]; do near=$(dirname "$near"); done
  FOUND_MOUNT=$(about_disk TARGET "$near")
  FOUND_TYPE=$(about_disk FSTYPE "$near")
  # Con x-systemd.automount, se il disco è scollegato resta solo la riga di systemd.
  [ "$FOUND_TYPE" != autofs ] || refuse "In $1 non c'è nessun disco collegato. Collegalo e ripeti:
  $AGAIN"
  case ${1#"$ROOT"}/ in /mnt/* | /media/*) ;; *) return ;; esac
  case ${FOUND_MOUNT#"$ROOT"}/ in
    /mnt/* | /media/*) ;;
    *) refuse "In $1 non c'è nessun disco collegato. INSTALLAZIONE.md spiega come prepararlo, in «Un disco per i file». Per vedere i dischi:  lsblk -f" ;;
  esac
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
Per i file di Mind serve un disco collegato a questo computer, in formato ext4. INSTALLAZIONE.md spiega come prepararlo, in «Un disco per i file».
Attenzione: formattare un disco cancella ciò che contiene."
}

# I file stanno in $1 e si vuole passare a DATA: li sposta chi amministra, qui si controlla che ci siano tutti.
check_move() {
  local moving="  sudo systemctl stop nass
  sudo cp -aT $1 $DATA
  $AGAIN"
  [ -e "$1/nass.db" ] || [ -e "$DATA/nass.db" ] || lost_archive "$1"
  [ -e "$DATA/nass.db" ] || refuse "I file di Mind sono in $1. Per spostarli in $DATA:
$moving"
  ! systemctl is-active --quiet nass || refuse "Il server è acceso, e in $DATA mancherebbe ciò che nel frattempo arriva in $1. Ricomincia da qui:
$moving"
  [ "$(NASS_DATA_DIR=$DATA "$COMMAND" stato --id)" = "$(value NASS_SERVER_ID)" ] || refuse "In $DATA c'è un altro archivio, non quello che sta in $1."
  note "I file ora stanno in $DATA. Quando hai visto che ci sono tutti puoi eliminare la cartella di prima:  sudo rm -r $1"
}

# Il disco dei file deve ricollegarsi da solo a ogni accensione, e se manca non deve bloccare il computer.
check_fstab() {
  local options advice='ci vuole questa riga' pass=0
  case $MOUNT in / | /var | /var/lib) return ;; esac
  # ZFS ricollega i suoi dischi da sé, senza /etc/fstab.
  [ "$FOUND_TYPE" != zfs ] || return 0
  options=$(findmnt --fstab -n -o OPTIONS --target "$MOUNT") || options=''
  case ,$options, in *,nofail,*) return ;; esac
  [ -z "$options" ] || advice="ci vuole questa riga, al posto di quella che c'è"
  case $FOUND_TYPE in ext*) pass=2 ;; esac
  note "Il disco in $MOUNT deve ricollegarsi da solo a ogni accensione e, se manca, non deve bloccare il computer. In /etc/fstab $advice:
  UUID=$(about_disk UUID "$MOUNT")  $MOUNT  $FOUND_TYPE  defaults,noatime,nofail,x-systemd.device-timeout=30  0  $pass"
}

check_copy() {
  COPY=${COPY%/}
  check_path "$COPY"
  find_disk "$COPY"
  [ "$FOUND_MOUNT" != "$MOUNT" ] || refuse "$COPY sta sullo stesso disco dei file: se si rompe, perdi gli uni e l'altra. Per la copia di ogni notte serve un secondo disco."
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
  6. il servizio, che da oggi parte insieme al computer"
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

install_packages() {
  local package missing=()
  step 'I programmi per le anteprime di foto, video, musica e PDF, e per farsi trovare nella rete di casa'
  for package in libvips-tools libheif-examples ffmpeg poppler-utils avahi-daemon curl ca-certificates; do
    is_installed "$package" || missing+=("$package")
  done
  if [ ${#missing[@]} = 0 ]; then
    say 'Ci sono già.'
    return
  fi
  say "Installo con apt: ${missing[*]}. Possono volerci alcuni minuti."
  # Un computer appena acceso spesso si sta aggiornando da solo, e tiene occupato apt.
  apt-get update || { say 'Riprovo tra mezzo minuto.'; sleep 30; apt-get update; }
  # Nei sistemi più recenti ciò che legge le foto degli iPhone è un pacchetto a parte.
  if apt-cache show libheif-plugin-libde265 >/dev/null 2>&1; then missing+=(libheif-plugin-libde265); fi
  DEBIAN_FRONTEND=noninteractive apt-get install -y -o DPkg::Lock::Timeout=600 "${missing[@]}" ||
    refuse "apt non è riuscito a installare tutto: il motivo è qui sopra. Se su Ubuntu non trova un pacchetto, manca la raccolta «universe»:  sudo add-apt-repository universe
Poi ripeti:  $AGAIN"
  # Il server li cerca quando parte.
  IS_CHANGED=1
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
  local part work=$OPT/nuovo
  step "Il programma, in $OPT, e il comando «nass»"
  if has_same_code; then
    say "C'è già questa versione."
  else
    [ ! -e "$OPT/src" ] || stop_server
    rm -rf "${OPT:?}/nuovo"
    mkdir -p "$work"
    for part in $CODE INSTALLAZIONE.md; do [ ! -e "$HERE/$part" ] || cp -R "$HERE/$part" "$work/"; done
    # Nella cartella scaricata la guida sta con le altre.
    [ -e "$work/INSTALLAZIONE.md" ] || [ ! -e "$HERE/../docs/INSTALLAZIONE.md" ] || cp "$HERE/../docs/INSTALLAZIONE.md" "$work/"
    # Chi fa girare il server lo può leggere, ma non cambiare.
    chown -R root:root "$work"
    chmod -R u=rwX,go=rX "$work"
    # La versione di prima si tiene: se la nuova desse problemi si torna indietro con il suo install.sh.
    rm -rf "${OPT:?}/precedente"
    [ ! -e "$OPT/src" ] || mkdir "$OPT/precedente"
    for part in $CODE INSTALLAZIONE.md; do
      [ ! -e "$OPT/$part" ] || mv "$OPT/$part" "$OPT/precedente/$part"
      [ ! -e "$work/$part" ] || mv "$work/$part" "$OPT/$part"
    done
    rmdir "$work"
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
  local site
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
  site=$(sed -n 's/^NASS_SITE_URL=//p' "$HERE/deploy/nass.env")
  [ -z "$site" ] || [ -n "$(value NASS_SITE_URL)" ] || set_value NASS_SITE_URL "$site"
}

create_archive() {
  local id expected
  step "L'archivio, in $DATA"
  if [ -e "$DATA/nass.db" ]; then
    say "C'è già: uso quello."
    # Un disco che arriva da un altro computer: lì l'utente «nass» poteva avere un altro numero.
    [ "$(ls -dn "$DATA" | awk '{ print $3 }')" = "$(id -u nass)" ] || chown -R nass:nass "$DATA"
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

start_service() {
  local second
  step 'Il servizio, che parte insieme al computer'
  place nass.service "$UNITS/nass.service" 644
  place nass-copia.service "$UNITS/nass-copia.service" 644
  place nass-copia.timer "$UNITS/nass-copia.timer" 644
  systemctl daemon-reload
  systemctl enable --quiet nass
  check_database
  if [ -n "$IS_CHANGED$IS_STOPPED" ]; then systemctl restart nass; else systemctl start nass; fi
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

schedule_copy() {
  step "La copia di sicurezza, in $COPY"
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
  choose_data
  check_fstab
  [ -z "$COPY" ] || check_copy
  introduce
  install_packages
  install_node
  create_user
  install_code
  write_config
  create_archive
  start_service
  # Scelta in un'altra occasione: chi disinstalla e poi reinstalla ritrova la configurazione, ma il timer va riacceso.
  COPY=${COPY:-$(value NASS_COPIA)}
  [ -z "$COPY" ] || schedule_copy
  check_firewall
  check_sleep
  farewell
}

# ---------------------------------------------------------------- La disinstallazione

uninstall() {
  local answer=''
  [ "$(id -u)" = 0 ] || refuse "Serve sudo:  $AGAIN"
  DATA=$(value NASS_DATA_DIR)
  [ -n "$DATA" ] || refuse "Non trovo $ETC/nass.env: Mind non è installato."
  say "Tolgo Mind da questo computer: il servizio, il comando «nass» e il programma, in $OPT.
I file restano in $DATA."
  confirm 'Continuo? [s/N]' n
  if [ -n "$IS_ASKING" ]; then
    say "
Vuoi eliminare per sempre anche i file, quelli di tutte le persone, con le copie notturne del database?
Se sì scrivi il percorso della cartella, $DATA. Altrimenti premi soltanto Invio."
    read -r answer || echo
  fi

  systemctl disable --quiet --now nass nass-copia.timer 2>/dev/null || true
  rm -f "${UNITS:?}/nass.service" "${UNITS:?}/nass-copia.service" "${UNITS:?}/nass-copia.timer" "$ROOT/etc/avahi/services/nass.service" "${COMMAND:?}"
  systemctl daemon-reload
  rm -rf "${OPT:?}"

  if [ -n "$answer" ] && [ "$answer" = "$DATA" ]; then
    # Solo ciò che ha scritto Mind: se nella cartella c'è dell'altro, resta.
    rm -rf "${DATA:?}"/{nass.db,nass.db-wal,nass.db-shm,objects,uploads,cache,tls,backups,lost} "${ETC:?}"
    rmdir "$DATA" 2>/dev/null || true
    userdel nass 2>/dev/null || true
    say 'Fatto. Ho eliminato anche i file.'
  else
    say "Fatto. I file sono ancora in $DATA, e la configurazione in $ETC: se reinstalli Mind li ritrova da solo."
  fi
  say 'I programmi installati con apt, come ffmpeg, restano: potrebbero servire ad altro.'
}

# ----------------------------------------------------------------

action=set_up
while [ $# -gt 0 ]; do
  case $1 in
    --dati | --copia)
      [ -n "${2-}" ] || { usage >&2; exit 2; }
      if [ "$1" = --dati ]; then DATA=$2; else COPY=$2; fi
      shift
      ;;
    --si) IS_ASKING='' ;;
    --disinstalla) action=uninstall ;;
    --aiuto | --help | -h) usage; exit ;;
    *) printf 'Non conosco «%s».\n\n' "$1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done
trap leave EXIT
"$action"
exit
