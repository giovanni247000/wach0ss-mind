import { api } from './api.js';
import { h } from './dom.js';
import { icon } from './icons.js';

// Le miniature: si chiedono solo quando stanno per vedersi, poche alla volta, e le ultime chieste passano davanti.

/** @typedef {{ id: string, rev: number, kind: string, has_thumbnail: boolean }} Pictured */

/** Il browser concede sei connessioni per server: una segue le novità, due portano i file che si caricano. */
const AT_ONCE = 3;
const KEPT = 400;
/** Senza rete si riprova dopo tanto così. */
const AGAIN = 5000;

/** @type {{ key: string, path: string, wanted: () => boolean, done: (url: string | null, isLost?: boolean) => void }[]} */
let waiting = [];
let running = 0;
/** Dalla meno alla più usata di recente. @type {Map<string, string>} */
const ready = new Map();
/** Scatta quando finisce la sessione. */
let session = new AbortController();

function next() {
  while (running < AT_ONCE && waiting.length) {
    const job = /** @type {typeof waiting[number]} */ (waiting.pop());
    // Intanto la pagina è scorsa altrove.
    if (!job.wanted()) {
      job.done(null);
      continue;
    }
    running++;
    void load(job).finally(() => {
      running--;
      next();
    });
  }
}

async function load(/** @type {typeof waiting[number]} */ { key, path, done }) {
  const { signal } = session;
  try {
    const url = ready.get(key) ?? URL.createObjectURL(await api.image(path, signal));
    if (signal.aborted) return URL.revokeObjectURL(url);
    ready.delete(key);
    ready.set(key, url);
    done(url);
    for (const [old, stale] of ready) {
      if (ready.size <= KEPT) break;
      ready.delete(old);
      URL.revokeObjectURL(stale);
    }
  } catch (error) {
    done(null, /** @type {any} */ (error).code === 'offline'); // resta l'icona, se non è la rete
  }
}

/** Uscendo non deve restare nulla di ciò che si è visto. */
export function forgetThumbs() {
  session.abort();
  session = new AbortController();
  waiting = [];
  for (const url of ready.values()) URL.revokeObjectURL(url);
  ready.clear();
}

/** @type {WeakMap<Element, () => void>} */
const shows = new WeakMap();
/** @type {IntersectionObserver | null} */
let watcher = null;
function onceSeen(/** @type {Element} */ element, /** @type {() => void} */ work) {
  watcher ??= new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      watcher?.unobserve(target);
      shows.get(target)?.();
    }
    // `scrollMargin`: di solito a scorrere è una parte della pagina, non la finestra.
  }, /** @type {IntersectionObserverInit} */ ({ rootMargin: '300px', scrollMargin: '300px' }));
  shows.set(element, work);
  watcher.observe(element);
}

/**
 * La miniatura di un file; finché non arriva, o se non c'è, l'icona del suo tipo. I documenti si vedono interi, il resto riempie il riquadro.
 * @param {Pictured} file
 * @param {{ size?: 'small' | 'large', color?: string }} [options] `color` è quello della classe principale; `large` serve all'anteprima
 */
export function thumb(file, { size = 'small', color } = {}) {
  const element = h('span', { class: 'thumb', style: color ? { '--c': color } : {}, 'data-kind': file.kind, 'aria-hidden': true }, icon(file.kind));
  if (!file.has_thumbnail) return element;
  fill(element, file.id, `${file.id}-${file.rev}-${size}`, size, file.kind === 'video' ? h('span', { class: 'thumb-play' }, icon('play')) : null);
  return element;
}

/**
 * La copertina di un album, di un artista o di una playlist, di cui il server dice solo da che file viene.
 * @param {string | null} fileId
 * @param {{ size?: 'small' | 'large', symbol: string }} options `symbol` è l'icona che ne fa le veci
 */
export function cover(fileId, { size = 'small', symbol }) {
  const element = h('span', { class: 'thumb', 'data-kind': 'audio', 'aria-hidden': true }, icon(symbol));
  if (fileId) fill(element, fileId, `${fileId}-${size}`, size);
  return element;
}

/** Mette l'immagine al posto dell'icona, appena si vede. */
function fill(/** @type {HTMLElement} */ element, /** @type {string} */ id, /** @type {string} */ key, /** @type {'small' | 'large'} */ size, /** @type {HTMLElement | null} */ above = null) {
  const show = (/** @type {string} */ url) => element.replaceChildren(h('img', { src: url, alt: '', draggable: 'false' }), ...(above ? [above] : []));
  const known = ready.get(key);
  if (known) return show(known);
  const ask = () => onceSeen(element, () => {
    waiting.push({ key, path: `/files/${id}/thumbnail?size=${size}`, wanted: () => element.isConnected, done: (url, isLost) => {
      if (url) show(url);
      else if (isLost) setTimeout(() => element.isConnected && ask(), AGAIN);
    } });
    next();
  });
  ask();
}
