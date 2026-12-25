import { h } from './dom.js';
import { bar } from './player/bar.js';
import { Cover } from './player/cover.js';
import { Playback } from './player/playback.js';
import { stage } from './player/stage.js';
import { connectKeys, listenToSpace, nameTab, speaker } from './player/system.js';

// Ciò che sta suonando: continua cambiando pagina.

/** @typedef {import('./archive.js').Item} Item */
/** Le pagine di un elenco, una alla volta. @typedef {(signal: AbortSignal) => AsyncIterable<Item[]>} Pages */
/**
 * Un elenco da ascoltare.
 * - `origin` lo distingue dagli altri (`brani`, `album/…`, `playlist/…`, `file/…`): premere un brano che sta già suonando, nello stesso elenco, non lo fa ricominciare
 * - `tracks` è ciò che si ha già, nell'ordine in cui si vede; `places`, nelle playlist, le voci: lo stesso brano può esserci due volte
 * - `more` rende ciò che viene dopo `tracks`; assente se non manca nulla
 * - `random` fa la stessa domanda dall'inizio, in ordine casuale, e `order` rimette i brani nell'ordine dell'elenco: servono solo insieme a `more`
 * @typedef {{ origin: string, tracks: Item[], places?: string[], more?: Pages, random?: Pages, order?: (tracks: Item[]) => Item[] }} Listing
 */
/**
 * - `press`: è stato premuto un brano dell'elenco. Se è già quello in corso, lì, apre il lettore o riprende; altrimenti suona l'elenco da quel punto
 * - `play`: «Riproduci», dal primo; con `shuffle` «Casuale»
 * - `next` («Riproduci dopo») e `append` («Aggiungi in coda») dicono da sé com'è andata
 * - `stop` svuota tutto; `open` apre il lettore grande
 * - `state`: come segnare un brano in un elenco. `place` è la voce, nelle playlist
 * - `on` avvisa quando cambia il brano, o si ferma e riparte
 * @typedef {{
 *   press: (list: Listing, at: number) => void, play: (list: Listing, options?: { shuffle?: boolean }) => void, next: (tracks: Item[]) => void, append: (tracks: Item[]) => void,
 *   toggle: () => void, pause: () => void, stop: () => void, open: () => void, state: (trackId: string, place?: string) => 'playing' | 'paused' | null,
 *   readonly current: Item | null, readonly playing: boolean, on: (work: () => void, signal: AbortSignal) => void,
 * }} Player
 */

/**
 * @param {import('./parts.js').Context} context
 * @param {HTMLElement} place la barra in basso
 * @returns {Player}
 */
export function openPlayer(context, place) {
  const { me, signal } = context;
  // Restano sempre questi due, e nella pagina: Safari lascia suonare da soli solo gli elementi che qualcuno ha già fatto partire.
  const audios = [h('audio', { preload: 'auto' }), h('audio', { preload: 'auto' })];
  const cover = new Cover(context);
  const playback = new Playback({ audios, cover, say: speaker(signal), context });
  const { open } = stage({ playback, cover, context });
  place.replaceChildren(...bar({ playback, cover, context, open }), ...audios);
  playback.changes.on(() => {
    const isHere = place.contains(document.activeElement);
    place.hidden = !playback.current;
    place.setAttribute('aria-label', playback.playing ? 'In riproduzione' : 'In pausa');
    if (place.hidden && isHere) document.querySelector('h1')?.focus({ preventScroll: true });
  }, signal);
  connectKeys(playback, cover, signal);
  nameTab(playback, signal);
  listenToSpace(playback, signal);

  // Il server darebbe comunque il contenuto dei file: tolto il permesso, a fermarsi dev'essere la pagina.
  const obey = () => me.can.music || playback.stop();
  if (me.can.music) void playback.restore();
  else playback.stop();
  context.onrights(obey, signal);

  const { queue, lists } = playback;
  /** La stessa voce, e non solo lo stesso file. Se la coda viene da altrove le voci di questo elenco non le conosce, e basta il file. */
  const isHere = (/** @type {string} */ trackId, /** @type {string | undefined} */ item) => {
    const { current: entry } = queue;
    if (entry?.file.id !== trackId) return false;
    return !item || entry.place === item || !queue.entries.some((other) => other.place === item);
  };
  return {
    press(list, at) {
      const [track, item] = [list.tracks[at], list.places?.[at]];
      if (!track) return;
      if (playback.origin !== list.origin || !isHere(track.id, item)) lists.from(list, at);
      else if (playback.playing) open();
      else playback.resume();
    },
    play: (list, { shuffle = false } = {}) => (shuffle ? lists.shuffled(list) : lists.inOrder(list)),
    next: (tracks) => playback.playNext(tracks),
    append: (tracks) => playback.append(tracks),
    toggle: () => playback.toggle(),
    pause: () => playback.pause(),
    stop: () => playback.stop(),
    open,
    state: (trackId, item) => (!isHere(trackId, item) ? null : playback.playing ? 'playing' : 'paused'),
    get current() {
      return playback.current;
    },
    get playing() {
      return playback.playing;
    },
    on(work, gone) {
      const now = () => `${queue.current?.id} ${playback.playing}`;
      let known = now();
      playback.changes.on(() => {
        if (now() === known) return;
        known = now();
        work();
      }, gone);
    },
  };
}
