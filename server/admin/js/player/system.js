import { toast } from '../dialogs.js';
import { titleOf } from '../music/names.js';

// Il lettore fuori dalla pagina: i tasti multimediali e la schermata di blocco, il nome della scheda, la barra spaziatrice, gli avvisi per chi non sta guardando.

/** @typedef {import('./playback.js').Playback} Playback */

/** Quanto si salta nei brani lunghi, in secondi. */
export const BACK = 15;
export const AHEAD = 30;
/** Velocità zero non è ammessa: così, per chi guarda, il tempo è fermo. */
const STILL = 0.0001;

/** Un avviso dato mentre la scheda è nascosta non lo leggerebbe nessuno: aspetta che ci si torni. */
export function speaker(/** @type {AbortSignal} */ signal) {
  /** @type {[text: string, isProblem: boolean] | null} */
  let held = null;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !held) return;
    toast(...held);
    held = null;
  }, { signal });
  return (/** @type {string} */ text, isProblem = false) => {
    if (document.hidden) held = [text, isProblem];
    else toast(text, isProblem);
  };
}

/** I tasti multimediali, il centro di controllo, la schermata di blocco. */
export function connectKeys(/** @type {Playback} */ playback, /** @type {import('./cover.js').Cover} */ cover, /** @type {AbortSignal} */ signal) {
  const { mediaSession } = navigator;
  const handle = (/** @type {MediaSessionAction} */ action, /** @type {MediaSessionActionHandler | null} */ work) => {
    try {
      mediaSession.setActionHandler(action, work);
    } catch {
      // Questo browser non ha quel comando.
    }
  };
  let shown = '';
  const draw = () => {
    const { current: file, playing, running, duration, speed, position, isLong, hasNext } = playback;
    const now = file ? `${file.id} ${cover.small}` : '';
    if (now !== shown) {
      const { artist, album } = file?.media ?? {};
      mediaSession.metadata = file && new MediaMetadata({ title: titleOf(file), artist: artist ?? '', album: album ?? '', artwork: cover.small ? [{ src: cover.small, sizes: '320x320' }] : [] });
      shown = now;
    }
    mediaSession.playbackState = !file ? 'none' : playing ? 'playing' : 'paused';
    mediaSession.setPositionState(file && duration ? { duration, position: Math.min(position, duration), playbackRate: running ? speed : STILL } : undefined);
    handle('play', file && (() => playback.resume()));
    handle('pause', file && (() => playback.pause()));
    handle('previoustrack', file && !isLong ? () => playback.previous() : null);
    handle('nexttrack', file && !isLong && hasNext ? () => playback.next() : null);
    handle('seekbackward', file && isLong ? () => playback.skip(-BACK) : null);
    handle('seekforward', file && isLong ? () => playback.skip(AHEAD) : null);
    handle('seekto', file && duration ? ({ seekTime = 0 }) => playback.seek(seekTime) : null);
  };
  playback.changes.on(draw, signal);
  cover.changes.on(draw, signal);
  // Uscendo la coda è già vuota: qui si toglie anche il nome dell'ultimo brano.
  signal.addEventListener('abort', draw);
}

/** Mentre suona, la scheda porta il nome del brano. */
export function nameTab(/** @type {Playback} */ playback, /** @type {AbortSignal} */ signal) {
  /** Quello della pagina aperta. */
  let own = document.title;
  let shown = own;
  const draw = () => {
    // Cambiando pagina lo riscrive la cornice.
    if (document.title !== shown) own = document.title;
    const { current: file, playing } = playback;
    const name = file && playing ? [titleOf(file), file.media?.artist].filter(Boolean).join(' · ') : own;
    if (name !== document.title) document.title = name;
    // Riletto: il browser toglie gli spazi in più.
    shown = document.title;
  };
  const watcher = new MutationObserver(draw);
  watcher.observe(/** @type {Element} */ (document.head.querySelector('title')), { childList: true });
  playback.changes.on(draw, signal);
  signal.addEventListener('abort', () => {
    watcher.disconnect();
    draw();
  });
}

/** Ciò che con la barra spaziatrice fa già altro. */
const TAKEN = 'input:not([type=range]), select, textarea, summary, audio, video, [contenteditable], [role=menu], dialog';
/** La barra spaziatrice ferma e riprende la musica, se non si sta scrivendo né su un pulsante. */
export function listenToSpace(/** @type {Playback} */ playback, /** @type {AbortSignal} */ signal) {
  /** Il pulsante appena premuto col mouse ha il fuoco, ma nessuno pensa di esserci sopra: lì la barra non ripete il clic. @type {EventTarget | null} */
  let clicked = null;
  document.addEventListener('focusin', ({ target }) => {
    clicked = /** @type {Element} */ (target).matches(':focus-visible') ? null : target;
  }, { signal });
  document.addEventListener('keydown', (event) => {
    if (event.key !== ' ' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !playback.current) return;
    const target = /** @type {Element} */ (event.target);
    if (target.closest(TAKEN) || (target !== clicked && target.closest('a, button'))) return;
    event.preventDefault();
    if (!event.repeat) playback.toggle();
  }, { signal });
}
