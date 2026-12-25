import { iconButton } from '../controls.js';
import { h } from '../dom.js';
import { bytes, counted } from '../format.js';
import { fileInfo, showInfo } from './info.js';

// Le informazioni del file su cui ci si trova, in una colonna accanto all'elenco. Dove la colonna non ci sta si aprono in una finestra.

/** Passando in fretta da una riga all'altra non si legge nulla: si aspetta che ci si fermi. */
const PAUSE = 120;

/** @param {import('./desk.js').Desk} desk @param {{ place: HTMLElement, onchange: () => void, onlost: () => void }} options `onchange`: si è aperta o chiusa; `onlost`: il fuoco era su un suo pulsante che non c'è più */
export function openInspector({ context, library, actions, page }, { place, onchange, onlost }) {
  const { prefs } = context;
  const folders = () => library.folders;
  /** Sotto questa larghezza toglierebbe troppo posto all'elenco. */
  const roomy = matchMedia('(min-width: 75rem)');
  const body = h('div');
  let isWanted = prefs.get('fileInfo', false);
  /** Altro al suo posto, dove le informazioni non servono. */
  let isBarred = false;
  /** Ciò di cui si parla, e la chiave per non riscriverlo uguale. */
  let shown = '';
  let stop = new AbortController();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;

  const isOpen = () => isWanted && roomy.matches && !isBarred;
  function set(/** @type {boolean} */ next) {
    isWanted = next;
    prefs.set('fileInfo', next);
    fit();
    onchange();
  }
  function fit() {
    place.hidden = !isOpen();
    if (!place.hidden) return;
    stop.abort();
    shown = '';
    body.replaceChildren();
  }
  place.replaceChildren(h('header', {}, h('h2', {}, 'Informazioni'), iconButton({ icon: 'close', label: 'Chiudi le informazioni', onclick: () => {
    set(false);
    document.getElementById('informazioni')?.focus();
  } })), body);
  roomy.addEventListener('change', () => {
    fit();
    onchange();
  }, { signal: page.signal });
  page.signal.addEventListener('abort', () => stop.abort());
  fit();

  /** Parla di questi file: uno per intero, di più solo quanti sono. */
  function follow(/** @type {import('../archive.js').Item[]} */ items) {
    clearTimeout(timer);
    if (!isOpen()) return;
    timer = setTimeout(() => {
      const [item] = items;
      const key = items.length === 1 ? item.id : items.map(({ id }) => id).join();
      if (key === shown && body.childNodes.length) return;
      shown = key;
      stop.abort();
      stop = new AbortController();
      const total = items.reduce((sum, { size }) => sum + size, 0);
      const isHeld = body.contains(document.activeElement);
      if (items.length === 1) body.replaceChildren(fileInfo({ context, actions, folders, signal: stop.signal }, item.id, item));
      else body.replaceChildren(h('p', { class: 'hint' }, items.length ? `${counted(items.length, 'file scelto', 'file scelti')}, ${bytes(total)}` : 'Scegli un file per vederne le informazioni.'));
      if (isHeld) onlost();
    }, PAUSE);
  }

  return {
    get isOpen() {
      return isOpen();
    },
    /** La colonna ci sta. */
    get canOpen() {
      return roomy.matches && !isBarred;
    },
    toggle: () => set(!isWanted),
    follow,
    bar(/** @type {boolean} */ next) {
      isBarred = next;
      fit();
    },
    /** «Informazioni» dal menu di un file. */
    show(/** @type {import('../archive.js').Item} */ item) {
      if (!roomy.matches || isBarred) return void showInfo({ context, actions, folders }, item);
      if (!isWanted) set(true);
      follow([item]);
    },
  };
}
