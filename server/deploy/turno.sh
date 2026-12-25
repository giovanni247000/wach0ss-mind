# Uno alla volta: copiare i file di Mind, rimetterli, spostarli su un altro disco e aggiornare il programma non si possono incrociare. Lo leggono install.sh e il
# comando `nass`; chi lavora sui dischi usa lo stesso file nello stesso modo (src/storage/computer.ts).

# Prende il turno per $1, che è «copia», «ripristino» o «aggiornamento». Se ce l'ha qualcun altro dà 1, e in BUSY c'è scritto chi.
# Il turno sta sul file aperto, e passa ai programmi avviati da qui: torna libero quando finiscono, comunque finiscano.
take_turn() {
  local lock=${NASS_TEST_ROOT:-}/run/nass.lock result=0 who=dischi
  (umask 077 && : >>"$lock")
  exec 9<>"$lock"
  flock -n 9 || result=$?
  if [ $result = 0 ] && ! is_moving; then
    printf '%s\n' "$1" >"$lock"
    return
  fi
  [ $result = 0 ] || who=$(cat "$lock")
  exec 9>&-
  case $result$who in
    [01]dischi) BUSY='Mind sta lavorando su un disco: a che punto è lo dice la pagina «Dischi».' ;;
    1copia) BUSY='Mind sta facendo la copia di sicurezza.' ;;
    1ripristino) BUSY='Mind sta rimettendo una copia di sicurezza.' ;;
    1aggiornamento) BUSY='Qualcuno sta installando o aggiornando Mind.' ;;
    1*) BUSY='Mind sta già facendo qualcosa con i suoi file.' ;;
    *) BUSY="Non riesco a sapere se Mind sta facendo altro: il programma flock non funziona (uscita $result)." ;;
  esac
  return 1
}

# Un lavoro sui dischi che si è interrotto riparte da solo: tra un tentativo e l'altro il turno è libero, ma non è finito.
is_moving() {
  [ -e "${NASS_TEST_ROOT:-}/var/lib/nass-dischi/in-corso" ] || return 1
  case $(systemctl is-active nass-dischi-lavoro.service) in active | activating | deactivating | reloading) ;; *) return 1 ;; esac
}
