#!/bin/bash
# Il disco delle copie: lo si aspetta, e quando torna se ne fa una.
#
#   ritorno.sh        si è appena collegato un disco. Se è quello delle copie se ne fa subito una: di notte potrebbe non esserci più. Lo avvia nass-copia-ritorno.service.
#   ritorno.sh prima  sta per cominciare una copia: lo avvia nass-copia.service.
set -euo pipefail

root=${NASS_TEST_ROOT:-} # vuota: solo le prove ci mettono una cartella
. "$(dirname "$0")/ritrova.sh"
note=$root/etc/systemd/system/nass-copia.service.d/50-dischi.conf # quale disco aspettare: scritto da install.sh, o dalla pagina «Dischi»
last=${NASS_DATA_DIR:-}/backups/su-un-altro-disco.json            # com'è andata l'ultima copia: src/copy-state.ts

[ -n "${NASS_COPIA:-}" ] && [ -e "$note" ] || exit 0
# Chi ha spento la copia di ogni notte non ne vuole nemmeno di giorno.
[ "${1:-}" = prima ] || systemctl is-enabled --quiet nass-copia.timer || exit 0
# Le parti di un disco compaiono una alla volta.
udevadm settle --timeout=10 || true
unit=$(sed -n 's/^Wants=//p' "$note")
text=$(systemctl cat "$unit" 2>/dev/null) || exit 0
device=$(sed -n 's/^What=//p' <<<"$text" | tail -n 1)
place=$(sed -n 's/^Where=//p' <<<"$text" | tail -n 1)
[ "${1:-}" != prima ] || bring_back "$device" "$unit"
# Se ne è collegato un altro, e quello delle copie non c'è.
recall "$device" || exit 0

# Strappato via mentre ci si copiava, per il sistema è ancora collegato quello che non c'è più: si libera il posto per quello che è tornato.
source=$(findmnt -n -v -o SOURCE --mountpoint "$place" | tail -n 1) || true
case $source in
  /dev/*)
    if [ ! -e "$root$source" ]; then
      umount --lazy "$place"
      [ "${1:-}" != prima ] || systemctl start "$unit"
    fi
    ;;
esac
[ "${1:-}" != prima ] || exit 0
# Quella dell'ultima ora va ancora bene: quando si accende il computer, per esempio, si passa di qui per ogni disco.
if grep -qs '"state":"done"' "$last" && [ -n "$(find "$last" -mmin -60)" ]; then exit 0; fi
exec systemctl start --no-block nass-copia.service
