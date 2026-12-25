#!/bin/bash
# Installa Mind su questo computer, lo usa, lo aggiorna, lo ripristina e lo toglie, come farebbe chi segue docs/INSTALLAZIONE.md.
# Lo lancia .github/workflows/prove.yml, su Ubuntu e Debian appena preparati. Solo su un computer usa e getta: alla fine elimina tutto.
#
#   bash .github/prova-installazione.sh prima [opzioni di install.sh]    installa e prova
#   bash .github/prova-installazione.sh aggiorna COMMIT [opzioni]        installa la versione che c'era in quel commit, la usa, e passa a questa
#   bash .github/prova-installazione.sh dopo                             controlla che ci sia ancora tutto, per esempio dopo un riavvio, e toglie
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
WORK=/var/tmp/prova-mind # quello che serve anche dopo un riavvio
NODE=/opt/nass/node/bin/node

title() { printf '\n\n######## %s\n\n' "$*"; }
fail() {
  printf '\nNON VA: %s\n' "$*" >&2
  sudo systemctl status nass --no-pager >&2 || true
  sudo journalctl -u nass -n 60 --no-pager -o cat >&2 || true
  sudo journalctl -u nass-dischi -n 20 --no-pager -o cat >&2 || true
  exit 1
}
use() { "$NODE" --disable-warning=ExperimentalWarning .github/prova-uso.ts "$@" || fail "prova-uso.ts $1"; }
install() { sudo bash install.sh --si "$@" 2>&1 | tee "$WORK/installazione.log"; }
said() { grep -q "$1" "$WORK/installazione.log" || fail "install.sh non ha detto «$1»"; }
# Il servizio, se cade, riparte dopo dieci secondi.
wait_for_it() {
  for _ in {1..60}; do
    if sudo nass stato >/dev/null 2>&1; then return; fi
    sleep 1
  done
  fail 'il server non risponde'
}
data() { sudo sed -n 's/^NASS_DATA_DIR=//p' /etc/nass/nass.env; }
version_in() { sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$1/server/package.json"; }
code() { sudo nass codice | sed -n 's/.*codice di configurazione  //p'; }

# Chi ha già Mind, dalla prima versione uscita in poi: git pull, e di nuovo install.sh.
upgrade() {
  local version before setup
  version=$(version_in .)
  mkdir -p "$WORK/file"
  git clone -q . "$WORK/mind"
  git -C "$WORK/mind" checkout -q "$1"
  before=$(version_in "$WORK/mind")
  shift

  title "La versione $before, com'era quando è uscita"
  sudo bash "$WORK/mind/install.sh" --si "$@"
  ffmpeg -loglevel error -y -f lavfi -i sine=duration=5 -c:a libvorbis -metadata title='Prova di ascolto' -metadata artist=Mind "$WORK/file/Brano.ogg"
  setup=$(code)
  use configura "$setup" "$WORK/file"
  if [[ " $* " == *' --copia '* ]]; then sudo systemctl start nass-copia; fi

  title 'Il comando della guida'
  git -C "$WORK/mind" checkout -q -
  sudo bash "$WORK/mind/install.sh" </dev/null 2>&1 | tee "$WORK/installazione.log"
  said "Aggiorno Mind dalla versione $before alla $version"
  [ "$(nass --version)" = "$version" ] || fail 'la versione non è quella nuova'
  use ritrova "$WORK/file"
  use pagina
  sudo nass stato
  sudo nass controlla --sha256
  if [[ " $* " == *' --copia '* ]]; then
    systemctl is-active nass-copia.timer
    sudo systemctl start nass-copia || { sudo journalctl -u nass-copia --no-pager >&2; fail 'la copia di ogni notte'; }
  fi

  title 'Si torna a quella di prima, e poi di nuovo a questa'
  sudo /opt/nass/precedente/deploy/install.sh </dev/null
  [ "$(nass --version)" = "$before" ] || fail 'la versione non è quella di prima'
  use ritrova "$WORK/file"
  sudo bash "$WORK/mind/install.sh" </dev/null
  use ritrova "$WORK/file"
  use pagina
}

first() {
  local version setup mount unit
  mkdir -p "$WORK/file"
  version=$(version_in .)

  title 'Installazione'
  install "$@"
  said 'usa il codice di configurazione'
  systemctl is-active nass && systemctl is-enabled nass
  "$NODE" --version
  mount=$(findmnt -n -o TARGET --target "$(data)")
  if [ "$mount" = /mnt/disco-dati ] && grep -q 'deve ricollegarsi da solo' "$WORK/installazione.log"; then fail 'la riga di /etc/fstab va già bene'; fi
  if sudo nass stato | tee /dev/stderr | grep -q 'Programmi mancanti'; then fail 'mancano dei programmi'; fi

  title 'Ripetere il comando non cambia nulla'
  install "$@"
  said 'è già installato'
  said "C'è già questa versione"

  title 'La prima configurazione, e file veri'
  cp server/test/media-verticale.heic "$WORK/file/IMG_0001.heic"
  ffmpeg -loglevel error -y -f lavfi -i testsrc2=size=4032x3024 -frames:v 1 "$WORK/file/Foto grande.jpg"
  ffmpeg -loglevel error -y -f lavfi -i testsrc2=size=1920x1080:rate=30:duration=3 -f lavfi -i sine=duration=3 -c:v libx264 -pix_fmt yuv420p -c:a aac "$WORK/file/Filmato.mp4"
  ffmpeg -loglevel error -y -f lavfi -i sine=duration=5 -c:a libvorbis -metadata title='Prova di ascolto' -metadata artist=Mind "$WORK/file/Brano.ogg"
  setup=$(code)
  use configura "$setup" "$WORK/file"
  use pagina
  sudo nass invito prova | tail -n 12
  sudo nass impronta

  title 'Si annuncia nella rete di casa'
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq avahi-utils >/dev/null
  timeout 30 avahi-browse -rpt _nass._tcp | tee "$WORK/annuncio.txt"
  grep -q "id=$(sudo nass stato --id)" "$WORK/annuncio.txt" || fail 'nella rete non si vede'

  title 'Copia, controllo, esportazione'
  sudo nass copia /srv/copia
  sudo nass controlla --sha256
  sudo nass controlla /srv/copia --sha256
  sudo nass esporta /srv/esportati
  sudo find /srv/esportati -type f | sort
  sudo test -e '/srv/esportati/Foto/Contratto.pdf' || fail 'nella cartella esportata manca Contratto.pdf'
  if [[ " $* " == *' --copia '* ]]; then
    systemctl is-active nass-copia.timer
    sudo systemctl start nass-copia || { sudo journalctl -u nass-copia --no-pager >&2; fail 'la copia di ogni notte'; }
    if sudo nass stato | grep 'Copia su un altro disco' | tee /dev/stderr | grep -q mai; then fail 'la copia di ogni notte non risulta'; fi
  fi

  title 'Una versione nuova, e poi di nuovo quella di prima'
  sudo rm -rf "$WORK/nuova"
  cp -R . "$WORK/nuova"
  sed -i 's/"version": "[^"]*"/"version": "99.0.0"/' "$WORK/nuova/server/package.json"
  sudo bash "$WORK/nuova/install.sh" --si 2>&1 | tee "$WORK/installazione.log"
  said "Aggiorno Mind dalla versione $version alla 99.0.0"
  [ "$(nass --version)" = 99.0.0 ] || fail 'la versione non è quella nuova'
  use ritrova "$WORK/file"
  sudo /opt/nass/precedente/deploy/install.sh --si
  [ "$(nass --version)" = "$version" ] || fail 'la versione non è quella di prima'
  use ritrova "$WORK/file"

  title 'Cade, e si rialza da solo'
  # Il processo, e non "systemctl kill": quello, se il gruppo si svuota mentre lo conta, dà errore anche quando ha funzionato.
  running=$(systemctl show --property=MainPID --value nass)
  sudo bash -c "kill -KILL $running" # quello di bash: il programma "kill" in un Debian ridotto all'osso non c'è
  sleep 2
  wait_for_it
  [ "$(systemctl show --property=MainPID --value nass)" != "$running" ] || fail 'non era caduto'
  use ritrova "$WORK/file"

  title 'Il disco dei file si è rotto: su quello nuovo si rimette la copia'
  if sudo nass ripristina /srv/copia; then fail "ha scritto sopra a un archivio che c'era già"; fi
  sudo systemctl stop nass
  sudo mkdir /srv/rotto
  sudo find "$(data)" -mindepth 1 -maxdepth 1 -exec mv -t /srv/rotto {} +
  sudo nass ripristina /srv/copia
  wait_for_it
  use ritrova "$WORK/file"

  title 'Si è rovinato il database: ne basta una copia'
  sudo nass ripristina "/srv/rotto/backups/versione-$version.db"
  wait_for_it
  use ritrova "$WORK/file"

  if [ "$mount" = /mnt/disco-dati ]; then
    title 'Il disco dei file si scollega, e torna'
    sudo systemctl stop nass
    sudo umount /mnt/disco-dati
    # A ogni avvio systemd prova anche a ricollegarlo: finché non lo si permette, è come se il disco fosse staccato.
    unit=$(systemd-escape -p --suffix=mount /mnt/disco-dati)
    sudo systemctl mask --runtime "$unit"
    sudo systemctl start nass
    sleep 5
    sudo journalctl -u nass -n 20 --no-pager -o cat | tee /dev/stderr | grep -q "Non trovo l'archivio" || fail 'non spiega che il disco manca'
    if sudo test -e "$(data)"; then fail 'ha scritto nella cartella vuota, al posto del disco'; fi
    sudo systemctl unmask --runtime "$unit"
    sudo systemctl daemon-reload
    wait_for_it
    use ritrova "$WORK/file"
  fi
}

after() {
  local id data
  title "Dopo un riavvio c'è ancora tutto"
  wait_for_it
  use ritrova "$WORK/file"
  id=$(sudo nass stato --id)
  data=$(data)

  title 'Tolto e rimesso, ritrova i file'
  sudo /opt/nass/deploy/install.sh --disinstalla --si
  if [ -e /opt/nass ] || [ -e /usr/local/bin/nass ] || systemctl is-active nass; then fail 'non ha tolto tutto'; fi
  sudo test -e "$data/nass.db" || fail 'ha tolto anche i file'
  install
  [ "$(sudo nass stato --id)" = "$id" ] || fail "l'archivio non è quello di prima"
  use ritrova "$WORK/file"

  title 'Tolto per sempre, anche i file'
  printf 's\n%s\n' "$data" | sudo bash install.sh --disinstalla
  if sudo test -e "$data/nass.db" || [ -e /etc/nass ] || id nass 2>/dev/null; then fail 'è rimasto qualcosa'; fi
  printf '\n\nTutto a posto.\n'
}

case ${1-} in
  prima) shift; first "$@" ;;
  aggiorna) shift; upgrade "$@" ;;
  dopo) after ;;
  *) sed -n '2,/^set/s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"; exit 2 ;;
esac
