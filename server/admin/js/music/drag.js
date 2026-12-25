import { unique } from '../api.js';
import { toastError } from '../dialogs.js';
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { addTracks } from './add.js';

// Trascinare: brani, album e artisti su una playlist; e dentro una playlist i brani al loro nuovo posto.

/** @typedef {import('./desk.js').Load} Load */
/** Dove si può lasciare: ciò che si illumina, da che parte si inserisce, e che cosa succede. @typedef {{ element: HTMLElement, edge?: 'before' | 'after', run: () => void }} Target */

/** Un tipo tutto nostro: ciò che si trascina da qui non deve sembrare un testo o un indirizzo a un altro programma. */
const TYPE = 'application/x-mind';
/** Se il browser tace da tanto, il puntatore è uscito dalla finestra. */
const SILENCE = 600;

/**
 * @param {import('./desk.js').Desk} desk
 * @param {{ screen: () => import('./desk.js').Screen | null }} options
 */
export function attachDrag({ page: { signal }, context, library, withTracks }, { screen }) {
  /** @type {Load | null} */
  let load = null;
  /** @type {Target | null} */
  let lit = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let silence;

  function light(/** @type {Target | null} */ next) {
    if (lit?.element === next?.element && lit?.edge === next?.edge) return;
    lit?.element.removeAttribute(lit.edge ? 'data-edge' : 'data-over');
    next?.element.setAttribute(next.edge ? 'data-edge' : 'data-over', next.edge ?? 'true');
    lit = next;
  }
  function end() {
    clearTimeout(silence);
    light(null);
    load = null;
  }
  signal.addEventListener('abort', end);

  const add = (/** @type {Load} */ { source }, /** @type {import('./edits.js').Playlist} */ playlist) => withTracks((tracks) => addTracks(context, playlist, tracks, unique()).catch(toastError))(source);

  /** Che cosa succederebbe lasciando qui ciò che si ha in mano: `null` se niente. @returns {Target | null} */
  function plan(/** @type {DragEvent} */ { target, clientY }) {
    const held = load;
    const spot = /** @type {Element | null} */ (target);
    const goal = /** @type {HTMLElement | null} */ (spot?.closest?.('[data-playlist]') ?? null);
    if (!held) return null;
    if (goal) {
      const playlist = library.playlists?.find(({ id }) => id === goal.dataset['playlist']);
      return playlist && !goal.hasAttribute('data-held') ? { element: goal, run: () => void add(held, playlist) } : null;
    }
    const { table, move } = screen() ?? {};
    const { rows } = held;
    const all = table?.field.all ?? [];
    const here = table?.field.at(spot);
    const entry = here ?? all.at(-1);
    if (!move || !rows || !entry) return null;
    const box = entry.element.getBoundingClientRect();
    const isAfter = clientY > box.top + box.height / 2;
    // Nel vuoto sotto l'ultima riga si va in fondo.
    if (!here && !(isAfter && entry.element.isConnected && spot?.closest?.('main'))) return null;
    const before = isAfter ? all[all.indexOf(entry) + 1]?.id ?? null : entry.id;
    return { element: entry.element, edge: isAfter ? 'after' : 'before', run: () => move(rows.map(({ id }) => id), before) };
  }

  /** @type {(type: string, work: (event: any) => void) => void} */
  const on = (type, work) => document.addEventListener(type, work, { signal });
  on('dragstart', (event) => {
    const now = screen();
    for (const field of now?.fields ?? []) load ??= field.grab(event.target);
    if (!load) return;
    const picture = h('div', { class: 'drag-picture' }, icon(load.icon), h('span', {}, load.label));
    // Una playlist non si aggiunge a sé stessa, e una riga non deve uscire dal documento finché la si ha in mano.
    event.target.closest('[data-id]')?.setAttribute('data-held', '');
    document.body.append(picture);
    event.dataTransfer.clearData();
    event.dataTransfer.setData(TYPE, '');
    event.dataTransfer.effectAllowed = 'copyMove';
    event.dataTransfer.setDragImage(picture, 12, 16);
    setTimeout(() => picture.remove());
  });
  on('dragend', (event) => {
    const held = event.target.closest?.('[data-held]');
    held?.removeAttribute('data-held');
    // Premendo per trascinare il fuoco se n'è andato: lo prende ciò che si aveva in mano, e da lì si continua con la tastiera.
    if (document.activeElement === document.body) held?.querySelector('.track-play, .tile-link')?.focus({ preventScroll: true });
    end();
  });
  // Passando da un elemento a un altro il browser manda solo il primo dei due, e se nessuno risponde in quel momento non si può lasciare.
  for (const type of ['dragenter', 'dragover']) on(type, (event) => {
    if (event.defaultPrevented || !load) return;
    clearTimeout(silence);
    silence = setTimeout(() => light(null), SILENCE);
    // Se la riga da cui si è partiti intanto sparisce il browser non dice quando si è finito: lo dice il puntatore, che mentre si trascina tace.
    document.addEventListener('pointermove', end, { once: true, capture: true, signal });
    const target = plan(event);
    light(target);
    if (!target) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = target.edge ? 'move' : 'copy';
  });
  on('drop', (event) => {
    if (event.defaultPrevented || !load) return;
    const target = plan(event);
    if (target) event.preventDefault();
    end();
    target?.run();
  });
}
