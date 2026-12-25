#!/bin/bash
# Il disco dei file, quando non si collega da solo o dopo un errore grave. Lo avvia nass.service, che sa quale disco è: sta scritto accanto a lui, in 50-dischi.conf. Quello del
# sistema non c'è: lì si può solo riavviare il computer.
#
#   ricollega.sh        il server si è fermato
#   ricollega.sh prima  il server sta per partire
set -euo pipefail

root=${NASS_TEST_ROOT:-} # vuota: solo le prove ci mettono una cartella
. "$(dirname "$0")/ritrova.sh"

# Dove si collega il disco dei file, e le sue unità di systemd: quella che lo collega, e quella che prima lo controlla.
find_disk() {
  for point in ${NASS_RICOLLEGA:-}; do
    case ${NASS_DATA_DIR:-}/ in "$point"/*) ;; *) continue ;; esac
    unit=$(systemd-escape -p --suffix=mount "$point")
    check=$(systemctl cat "$unit" | sed -n 's/^Requires=\(systemd-fsck@.*\)$/\1/p' | tail -n 1)
    return
  done
  exit 0
}

if [ "${1:-}" = prima ]; then
  find_disk
  device=$(systemctl show --property=What --value "$unit")
  bring_back "$device" "$unit"
  [ -e "$root$device" ] || exit 0
  # Il controllo ripara da solo ciò che può riparare senza rischi. Se il danno è più grave si ferma, e il disco non si collega: allora lo si collega perché si possa almeno
  # leggere, così la pagina «Dischi» può portare i file altrove.
  if [ -z "$check" ] || findmnt -o TARGET --mountpoint "$point" >/dev/null || ! systemctl is-failed --quiet "$check"; then exit 0; fi
  echo "Il controllo del disco in $point non è riuscito: lo collego in sola lettura."
  # Con un servizio tutto suo: in questo, che è quello di Mind, i dischi non li apre nemmeno root (PrivateDevices).
  exec systemd-run --quiet --collect --wait --pipe mount -o ro "$device" "$point"
fi

# Quando è successo. Il controllo, se trova il disco a posto, ne cancella ogni traccia: il server, quando riparte, lo sa da qui (src/storage/desk.ts).
seen=$root/run/nass-errore
# Spento apposta: ciò che c'era da sapere lo ha già letto.
[ "${EXIT_STATUS:-}" != 0 ] || rm -f "$seen"
# Con il codice 74 il server chiede di ricollegarlo (src/main.ts): Linux non lascia più usare un disco che ha dato un errore grave finché non si fa così, anche se è ancora
# lì. Qui si scollega. Dopo dieci secondi systemd riaccende il server, e per lui controlla il disco e lo ricollega.
[ "${EXIT_STATUS:-}" = 74 ] || exit 0
touch "$seen"
find_disk
# Per systemd il controllo dell'accensione vale ancora: se ne rifà un altro solo se si ferma anche lui. Senza aspettare: qui sta ancora chiudendo il server.
exec systemctl stop --no-block "$unit" ${check:+"$check"}
