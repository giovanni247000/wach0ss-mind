#!/bin/bash
# Un Linux finto per provare gli script di deploy/ su qualunque computer. Fa la parte di tutti i comandi che cambierebbero il sistema: capisce quale
# dal nome con cui viene chiamato, scrive in "log" che cosa gli è stato chiesto e tiene lo stato in $FAKE. Lo usa cli-linux.ts.
name=${0##*/}
echo "$name $*" >>"$FAKE/log"
root=$NASS_TEST_ROOT
units=$root/etc/systemd/system

# ---- systemd: di ogni unità "acceso-…" dice che parte da sola, e "stato-…" com'è adesso. Il server è l'unico che esiste davvero.

is_on() { [ -e "$FAKE/pid" ] && kill -0 "$(cat "$FAKE/pid")" 2>/dev/null; }

state_of() {
  if [ "$1" != nass ]; then cat "$FAKE/stato-$1" 2>/dev/null || echo inactive; elif is_on; then echo active; else echo inactive; fi
}

# Il file di un'unità. Dei dischi in /etc/fstab lo scrive systemd.
text_of() {
  local point type uuid options
  case $1 in
    *.mount)
      while read -r point type uuid options; do
        [ "$options" = - ] || [ "$(systemd-escape -p --suffix=mount "$point")" != "$1" ] || printf '[Mount]\nWhere=%s\nWhat=/dev/disk/by-uuid/%s\n' "$point" "$uuid"
      done <"$FAKE/mounts"
      cat "$units/$1" 2>/dev/null || true
      ;;
    *.*) cat "$units/$1" ;;
    *) cat "$units/$1.service" ;;
  esac
}

start() {
  local text blocked
  text=$(text_of "$1") && [ -n "$text" ] || { echo "Unit $1 not found." >&2; exit 5; }
  case $1 in *.socket | *.timer | *.mount) echo active >"$FAKE/stato-$1" ;; esac
  [ "$1" = nass ] && ! is_on || return 0
  blocked=$(sed -n 's/^ConditionPathExists=!//p' <<<"$text")
  [ -z "$blocked" ] || [ ! -e "$blocked" ] || return 0
  set -a
  . "$root/etc/nass/nass.env"
  set +a
  # Un servizio vero non eredita i file aperti di chi lo accende.
  nohup $(sed -n 's/^ExecStart=//p' <<<"$text") >>"$FAKE/server.log" 2>&1 </dev/null 9>&- &
  echo $! >"$FAKE/pid"
}

stop() {
  rm -f "$FAKE/stato-$1"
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
  apt-get)
    [ ! -e "$FAKE/apt-get-si-rompe" ] || exit 100
    [ "$1" != install ] || printf '%s\n' "${@:3}" >>"$FAKE/packages"
    # Senza più nessuno che li voglia: quelli che erano già così, e quelli che install.sh ha appena lasciato andare.
    [ "$*" != '--simulate autoremove' ] || cat "$FAKE/orfani" "$FAKE/automatici" 2>/dev/null | sed 's/.*/Remv & [1.0]/'
    ;;
  apt-mark) printf '%s\n' "${@:2}" >"$FAKE/automatici" ;;
  runuser) exec "${@:4}" ;;
  dd) ;; # quello vero riempirebbe il disco di chi fa le prove
  apt-cache) case $2 in libheif-plugin-libde265 | f3) ;; *) exit 100 ;; esac ;;
  systemd-escape)
    for word in "$@"; do case $word in --suffix=*) suffix=.${word#*=} ;; /*) path=${word#/} ;; esac; done
    path=${path//-/\\x2d}
    echo "${path//\//-}${suffix-}"
    ;;
  flock)
    # macOS non ce l'ha: lo stesso blocco, sullo stesso file già aperto.
    [ ! -x /usr/bin/flock ] || exec /usr/bin/flock "$@"
    exec perl -e 'open(my $file, "+<&=", $ARGV[1]) or exit 66; exit(flock($file, 6) ? 0 : 1)' -- "$@"
    ;;
  lsblk)
    # "uuid-disco-p1" e "uuid-disco-p2" sono due parti dello stesso disco.
    case $3 in /dev/*) ;; *) exit 32 ;; esac
    path=${3#/dev/}
    printf '%s part\n%s disk\n' "$path" "${path%-p[0-9]}"
    ;;
  umount)
    # Resta solo ciò che sta scritto in fstab.
    while read -r point type uuid options; do
      if [ "$point" != "${*: -1}" ]; then echo "$point $type $uuid $options"; elif [ "$options" != - ]; then echo "$point - $uuid $options"; fi
    done <"$FAKE/mounts" >"$FAKE/mounts.nuovo"
    mv "$FAKE/mounts.nuovo" "$FAKE/mounts"
    ;;
  findmnt)
    # Ogni riga di "mounts": dove, tipo, UUID, opzioni in fstab ("-" se non c'è). Un disco che adesso è scollegato, ma sta in fstab, ha "-" al posto del tipo.
    # Vale il percorso più lungo; se compare più volte si scrivono tutte. In fstab, e con --mountpoint, si cerca proprio quel percorso.
    is_table='' exact=''
    while [ $# -gt 0 ]; do
      case $1 in -o) column=$2; shift ;; --target) path=$2; shift ;; --mountpoint) path=$2 exact=1; shift ;; --fstab) is_table=1 exact=1 ;; esac
      shift
    done
    longest='' found=()
    while read -r point type uuid options; do
      if [ -n "$is_table" ]; then [ "$options" != - ] || continue; else [ "$type" != - ] || continue; fi
      [ -z "$exact" ] || [ "$point" = "$path" ] || continue
      start=${point%/} # a parte, perché la bash 5.2 non riconosce "${point%/}"/* quando resta vuoto
      case $path/ in "$start"/*) ;; *) continue ;; esac
      [ ${#point} -ge ${#longest} ] || continue
      [ ${#point} = ${#longest} ] || found=()
      longest=$point TARGET=$point FSTYPE=$type UUID=$uuid OPTIONS=$options SOURCE=/dev/$uuid
      case $type in autofs) SOURCE=systemd-1 ;; cifs | zfs) SOURCE=altrove ;; esac
      found+=("${!column/#-/}")
    done <"$FAKE/mounts"
    [ -n "${found[*]}" ] && printf '%s\n' "${found[@]}"
    ;;
  systemctl)
    words=() now='' quiet='' property=''
    while [ $# -gt 0 ]; do
      case $1 in
        --now) now=1 ;;
        --quiet) quiet=1 ;;
        -p) property=$2; shift ;;
        --property=*) property=${1#*=} ;;
        --*) ;;
        *) words+=("${1%.service}") ;;
      esac
      shift
    done
    for unit in "${words[@]:1}"; do
      case ${words[0]} in
        is-active) state=$(state_of "$unit"); [ -n "$quiet" ] || echo "$state"; [ "$state" = active ] || exit 3 ;;
        is-enabled) [ -e "$FAKE/acceso-$unit" ] || exit 1 ;;
        is-failed) [ "$(state_of "$unit")" = failed ] || exit 1 ;;
        start) start "$unit" ;;
        stop) stop "$unit" ;;
        restart) stop "$unit"; start "$unit" ;;
        enable)
          [ -n "$(text_of "$unit" 2>/dev/null)" ] || { echo "Unit file $unit does not exist." >&2; exit 1; }
          touch "$FAKE/acceso-$unit"
          [ -z "$now" ] || start "$unit"
          ;;
        disable) rm -f "$FAKE/acceso-$unit"; [ -z "$now" ] || stop "$unit" ;;
        mask) touch "$FAKE/vietato-$unit" ;;
        cat) text_of "$unit" | grep . || exit 1 ;;
        show)
          case $property in
            LoadState) if [ -e "$FAKE/vietato-$unit" ]; then echo masked; else echo loaded; fi ;;
            ActiveState) state_of "$unit" ;;
            What) text_of "$unit" | sed -n 's/^What=//p' ;;
          esac
          ;;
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
