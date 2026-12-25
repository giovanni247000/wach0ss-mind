#!/bin/bash
# Un Linux finto per provare gli script di deploy/ su qualunque computer. Fa la parte di tutti i comandi che cambierebbero il sistema: capisce quale
# dal nome con cui viene chiamato, scrive in "log" che cosa gli è stato chiesto e tiene lo stato in $FAKE. Lo usa cli-linux.ts.
name=${0##*/}
echo "$name $*" >>"$FAKE/log"
root=$NASS_TEST_ROOT
unit_file=$root/etc/systemd/system/nass.service

is_on() { [ -e "$FAKE/pid" ] && kill -0 "$(cat "$FAKE/pid")" 2>/dev/null; }

start() {
  [ "$1" = nass ] || return 0
  ! is_on || return 0
  [ -e "$unit_file" ] || exit 5
  set -a
  . "$root/etc/nass/nass.env"
  set +a
  nohup $(sed -n 's/^ExecStart=//p' "$unit_file") >>"$FAKE/server.log" 2>&1 </dev/null &
  echo $! >"$FAKE/pid"
}

stop() {
  [ "$1" = nass ] && is_on || return 0
  kill "$(cat "$FAKE/pid")"
  while is_on; do /bin/sleep 0.05; done
}

case $name in
  id)
    if [ "${2-}" != nass ]; then echo "${FAKE_UID:-0}"; elif [ -e "$FAKE/nass" ]; then /usr/bin/id -u; else exit 1; fi
    ;;
  useradd) [ ! -e "$FAKE/useradd-si-rompe" ] && touch "$FAKE/nass" ;;
  userdel) rm "$FAKE/nass" ;;
  chown) [ ! -e "$FAKE/chown-si-rompe" ] ;;
  dpkg) echo "${FAKE_ARCH:-arm64}" ;;
  dpkg-query) grep -qx -- "$4" "$FAKE/packages" && printf 'install ok installed' ;;
  apt-get) [ "$1" != install ] || printf '%s\n' "${@:3}" >>"$FAKE/packages" ;;
  apt-cache) [ "$2" = libheif-plugin-libde265 ] ;;
  systemd-escape)
    path=${3#/}
    path=${path//-/\\x2d}
    echo "${path//\//-}.mount"
    ;;
  findmnt)
    # Ogni riga di "mounts": dove, tipo, UUID, opzioni in fstab ("-" se non c'è). Vale il percorso più lungo; se compare più volte si scrivono tutte.
    while [ $# -gt 0 ]; do
      case $1 in -o) column=$2; shift ;; --target) path=$2; shift ;; esac
      shift
    done
    longest='' found=()
    while read -r point type uuid options; do
      start=${point%/} # a parte, perché la bash 5.2 non riconosce "${point%/}"/* quando resta vuoto
      case $path/ in "$start"/*) ;; *) continue ;; esac
      [ ${#point} -ge ${#longest} ] || continue
      [ ${#point} = ${#longest} ] || found=()
      longest=$point TARGET=$point FSTYPE=$type UUID=$uuid OPTIONS=$options
      found+=("${!column/#-/}")
    done <"$FAKE/mounts"
    [ -n "${found[*]}" ] && printf '%s\n' "${found[@]}"
    ;;
  systemctl)
    words=() now=''
    for word in "$@"; do case $word in --now) now=1 ;; --*) ;; *) words+=("$word") ;; esac; done
    for unit in "${words[@]:1}"; do
      case ${words[0]} in
        is-active) is_on || exit 3 ;;
        start) start "$unit" ;;
        stop) stop "$unit" ;;
        restart) stop "$unit"; start "$unit" ;;
        enable) touch "$FAKE/acceso-$unit"; [ -z "$now" ] || start "$unit" ;;
        disable) rm -f "$FAKE/acceso-$unit"; [ -z "$now" ] || stop "$unit" ;;
        mask) touch "$FAKE/vietato-$unit" ;;
        show) [[ $unit != *.target ]] || if [ -e "$FAKE/vietato-$unit" ]; then echo masked; else echo loaded; fi ;;
      esac
    done
    ;;
  sleep) /bin/sleep 0.1 ;;
  journalctl) cat "$FAKE/server.log" ;;
  ufw) echo "Status: ${FAKE_UFW:-inactive}" ;;
  curl)
    [ -e "$FAKE/SHASUMS256.txt" ] || exit 6
    if [ "$1" = -fsSL ]; then cat "$FAKE/SHASUMS256.txt"; else cp "$FAKE/${5##*/}" "$4"; fi
    ;;
  install)
    words=()
    while [ $# -gt 0 ]; do
      case $1 in -o | -g) shift ;; *) words+=("$1") ;; esac
      shift
    done
    /usr/bin/install "${words[@]}"
    ;;
esac
