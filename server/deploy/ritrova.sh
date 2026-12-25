# Un disco di cui il sistema si è dimenticato. Lo leggono ricollega.sh e ritorno.sh, che aspettano quello dei file e quello delle copie.
#
# A dare un nome ai dischi è udev: li guarda quando compaiono, e di nuovo ogni volta che qualcuno ha finito di scriverci. Se li guarda nell'istante in cui li si controlla, o li
# si collega, può trovare dati a metà: allora per lui non contengono nulla, il loro nome sparisce, systemd li scollega, e non tornano finché non li si stacca. Succede con Ubuntu
# 24.04, dopo uno strappo o quando torna la corrente. Basta chiedergli di guardarli di nuovo. La pagina «Dischi» fa lo stesso in src/storage/udev.ts.

# Il disco che si chiama $1, per esempio /dev/disk/by-uuid/…, è collegato? Se non si trova, si fanno guardare di nuovo quelli di cui non si sa che cosa contengono.
recall() {
  local root=${NASS_TEST_ROOT:-} node about lost=()
  [ ! -e "$root$1" ] || return 0
  udevadm settle --timeout=10 || true
  [ ! -e "$root$1" ] || return 0
  for node in "$root"/sys/class/block/*; do
    [ -e "$node/partition" ] || [ -e "$node/device" ] || continue
    about=$'\n'$(udevadm info --query=property --name="/dev/${node##*/}") || continue
    case $about in *$'\n'ID_FS_TYPE=*) continue ;; esac
    # Di una parte udev ripete anche ciò che sa del disco: che lui abbia una tabella delle partizioni non dice nulla di lei.
    if [ ! -e "$node/partition" ]; then case $about in *$'\n'ID_PART_TABLE_TYPE=*) continue ;; esac; fi
    lost+=("/dev/${node##*/}")
  done
  [ ${#lost[@]} -gt 0 ] || return 1
  udevadm trigger --action=change "${lost[@]}" || true
  udevadm settle --timeout=10 || true
  [ -e "$root$1" ]
}

# Il disco $1 lo collega l'unità $2, e systemd lo ha già aspettato: se il suo nome non si trova, o non c'è, o non lo vedeva. Appena lo rivede glielo si fa collegare. Prima però lo si
# controlla, e il controllo ci scrive: se intanto udev se ne dimentica ancora, si ricomincia.
bring_back() {
  local root=${NASS_TEST_ROOT:-}
  for _ in 1 2 3; do
    udevadm settle --timeout=10 || true
    if [ -e "$root$1" ] || ! recall "$1"; then return; fi
    echo "Il sistema non riconosceva più $1: gliel'ho fatto guardare di nuovo."
    systemctl start "$2" || true
  done
}
