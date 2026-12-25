import { toast } from '../dialogs.js';
import { h } from '../dom.js';
import { withInner } from '../folders.js';
import { counted } from '../format.js';
import { icon } from '../icons.js';
import { viewOf } from './address.js';
import { isTyping } from './gestures.js';
import { destinationOf } from './shelves.js';

// Trascinare: file e cartelle su una cartella, su una classe, nel cestino; e i file del computer dentro la pagina, lasciati o incollati.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('../folders.js').Folder} Folder */
/** @typedef {import('./address.js').View} View */
/** Ciò che si ha in mano: dei file, o una cartella. @typedef {{ items: Item[], folder?: Folder }} Load */
/** Dove si può lasciare: l'elemento che si illumina, e che cosa succede. @typedef {{ element: Element, view: View, run: () => Promise<void> }} Target */

/** Un tipo tutto nostro: ciò che si trascina da qui non deve sembrare un testo o un indirizzo a un altro programma. */
const TYPE = 'application/x-mind';
/** Restando sopra a una cartella tanto così, si apre. */
const SPRING = 700;
/** Se il browser tace da tanto, il puntatore è uscito dalla finestra. */
const SILENCE = 600;

/** La schermata a cui porta un collegamento dell'archivio. */
function viewAt(/** @type {string | null | undefined} */ hash) {
  const [, way] = /^#\/file(?:\/([^?]*))?$/.exec(hash ?? '') ?? [];
  return hash?.startsWith('#/file') && !hash.includes('?') ? viewOf(way ? way.split('/') : [], new URLSearchParams()) : null;
}

/**
 * @param {import('./desk.js').Desk} desk
 * @param {{ view: () => View, screen: () => import('./desk.js').Screen | null, main: HTMLElement, expand: (folderId: string) => void, isAway: () => boolean }} options
 *   `main`: dove sta l'elenco; `expand` apre un ramo del riquadro
 */
export function attachDrag(desk, { view, screen, main, expand, isAway }) {
  const { context, library, actions, page } = desk;
  const { signal } = page;
  /** @type {Load | null} */
  let load = null;
  /** Ciò che è illuminato, e ciò che sta sotto il puntatore. */
  let [lit, over] = [/** @type {Element | null} */ (null), /** @type {Element | null} */ (null)];
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let spring;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let silence;
  const hint = h('p', { class: 'drop-hint', role: 'status', hidden: true });
  document.body.append(hint);
  signal.addEventListener('abort', () => {
    end();
    hint.remove();
  });

  /** Illumina ciò che sta sotto, se ci si può lasciare. Restandoci sopra una cartella si apre comunque: può servire una di quelle che contiene. */
  function hover(/** @type {Element | null} */ element, canDrop = false, /** @type {View | null} */ view = null) {
    const next = canDrop ? element : null;
    if (next !== lit) {
      lit?.removeAttribute('data-over');
      next?.setAttribute('data-over', 'true');
      lit = next;
    }
    if (element === over) return;
    over = element;
    clearTimeout(spring);
    const id = view?.place === 'folder' ? view.id : null;
    // Nell'elenco la propria riga è solo il punto di partenza; nel riquadro invece il proprio ramo si apre.
    const isStart = id === load?.folder?.id && !element?.matches('.pane-link');
    if (id && element !== main && !isStart) spring = setTimeout(() => (element?.matches('.pane-link') ? expand(id) : desk.go({ place: 'folder', id })), SPRING);
  }
  function end() {
    clearTimeout(silence);
    hover(null);
    hint.hidden = true;
    load = null;
  }
  /** Ciò che sta sotto il puntatore: una cartella dell'elenco, un collegamento, o la cartella aperta. */
  function under(/** @type {EventTarget | null} */ target) {
    const spot = /** @type {Element} */ (target);
    const near = /** @type {HTMLElement | null} */ (spot.closest?.('[data-drop]') ?? spot.closest?.('a:not(.entry-link)') ?? null);
    const goal = viewAt(near?.dataset['drop'] ?? near?.getAttribute('href'));
    if (near && goal) return { element: near, view: goal };
    return main.contains(spot) ? { element: main, view: view() } : null;
  }

  /** Che cosa succederebbe lasciando qui ciò che si ha in mano: `null` se niente. @returns {Target | null} */
  function plan(/** @type {EventTarget | null} */ target) {
    const spot = under(target);
    if (!load || !spot) return null;
    const { items, folder } = load;
    const { place, id } = spot.view;
    if (place === 'folder') {
      const files = items.filter((item) => !item.placed || item.folder_id !== id);
      const canMove = folder && folder.parent_id !== id && !(id && withInner(library.folders, folder.id).has(id));
      return files.length || canMove ? { ...spot, run: async () => (canMove ? actions.moveFolder(folder, id) : actions.move(files, id)) } : null;
    }
    // Lo sfondo di una classe o del cestino non è un posto in cui lasciare: solo la loro voce nel riquadro.
    if (spot.element === main) return null;
    if (place === 'unplaced') {
      const files = items.filter(({ placed }) => placed);
      return files.length ? { ...spot, run: () => actions.unplace(files) } : null;
    }
    if (place === 'class' && id) {
      const files = items.filter((item) => item.can.edit && !item.class_ids.includes(id));
      return files.length && context.classes.find((klass) => klass.id === id)?.grant.add ? { ...spot, run: () => actions.classify(files, id) } : null;
    }
    if (place !== 'trash') return null;
    if (folder) return { ...spot, run: () => actions.removeFolder(folder) };
    return items.some(({ can }) => can.delete) ? { ...spot, run: () => actions.trash(items) } : null;
  }

  /** Dove finirebbero i file del computer. Ovunque tranne che nel cestino. */
  function landing(/** @type {EventTarget | null} */ target) {
    const spot = under(target) ?? { element: main, view: view() };
    if (spot.view.place === 'trash') return { ...spot, to: null, name: '', barred: 'Nel cestino non si aggiunge nulla.' };
    return { ...spot, ...destinationOf(context, library, spot.view) };
  }

  /** @type {(type: string, work: (event: any) => void) => void} */
  const on = (type, work) => document.addEventListener(type, work, { signal });
  on('dragstart', (event) => {
    const row = event.target.closest?.('.entry, .pane-link');
    const item = row?.matches('.entry') ? screen()?.at(row)?.item : undefined;
    const folder = item ? undefined : row?.matches('.entry') ? screen()?.at(row)?.folder : library.find(row?.dataset.folder ?? null);
    if (!item && !folder) return;
    const chosen = screen()?.chosen ?? [];
    const items = !item ? [] : chosen.some(({ id }) => id === item.id) ? chosen : [item];
    load = { items, folder };
    const picture = h('div', { class: 'drag-picture' }, icon(folder ? 'files' : items[0].kind), h('span', {}, folder?.name ?? (items.length > 1 ? counted(items.length, 'file', 'file') : items[0].name)));
    document.body.append(picture);
    event.dataTransfer.clearData();
    event.dataTransfer.setData(TYPE, '');
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setDragImage(picture, 12, 16);
    setTimeout(() => picture.remove());
  });
  on('dragend', end);

  // Passando da un elemento a un altro il browser manda solo il primo dei due, e se nessuno risponde in quel momento non si può lasciare.
  for (const type of ['dragenter', 'dragover']) on(type, (event) => {
    const { dataTransfer: transfer } = event;
    const isOutside = !load && transfer.types.includes('Files');
    if (event.defaultPrevented || (!load && !isOutside)) return;
    clearTimeout(silence);
    silence = setTimeout(() => {
      hover(null);
      hint.hidden = true;
    }, SILENCE);
    if (load) {
      // Se la riga da cui si è partiti intanto sparisce il browser non dice quando si è finito: lo dice il puntatore, che mentre si trascina tace.
      document.addEventListener('pointermove', end, { once: true, capture: true, signal });
      const target = isAway() ? null : plan(event.target);
      const below = isAway() ? null : under(event.target);
      hover(below?.element ?? null, !!target, below?.view);
      if (!target) return;
      event.preventDefault();
      transfer.dropEffect = 'move';
      return;
    }
    // Lasciato fuori posto, un file farebbe sparire la pagina: il browser lo aprirebbe al suo posto.
    event.preventDefault();
    if (isAway()) return void (transfer.dropEffect = 'none');
    const { element, view: place, barred, name } = landing(event.target);
    transfer.dropEffect = barred ? 'none' : 'copy';
    hover(element, !barred, place);
    const text = barred || `Rilascia per aggiungere in ${name}`;
    if (hint.textContent !== text) hint.textContent = text;
    hint.toggleAttribute('data-barred', !!barred);
    hint.hidden = false;
  });
  on('drop', (event) => {
    if (event.defaultPrevented) return;
    if (load) {
      const target = isAway() ? null : plan(event.target);
      if (target) event.preventDefault();
      end();
      void target?.run();
    } else if (event.dataTransfer.types.includes('Files')) {
      event.preventDefault();
      const { to, barred } = landing(event.target);
      end();
      if (!isAway()) receive(event.dataTransfer, to, barred);
    }
  });
  const receive = (/** @type {DataTransfer} */ transfer, /** @type {import('../uploads.js').Destination | null} */ to, /** @type {string} */ barred) =>
    (to && !barred ? context.uploads.receive(transfer, to) : toast(barred, true));

  on('paste', (event) => {
    if (event.defaultPrevented || isAway() || !event.clipboardData?.files.length || isTyping(event.target)) return;
    event.preventDefault();
    const { to, barred } = landing(main);
    receive(event.clipboardData, to, barred);
  });
}
