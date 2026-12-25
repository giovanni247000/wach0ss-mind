import { popup } from '../controls.js';
import { undo } from '../dialogs.js';
import { idOf, isSeen } from './entries.js';

// Come si usano le voci di un elenco: con il mouse, con il dito, con la tastiera.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('./entries.js').Entry} Entry */
/** @typedef {import('./entries.js').Thing} Thing */
/** Le voci su cui si lavora: quelle di un elenco, o di tutta una schermata. @typedef {Pick<import('./entries.js').Entries, 'all' | 'items' | 'at' | 'goTo' | 'current'>} Field */
/**
 * - `choice` manca dove non si sceglie
 * - `isAway`: c'è altro davanti all'elenco, per esempio l'anteprima, e la tastiera non è sua; `scroller`: ciò che scorre, `null` se è la finestra
 * - `menu`: le voci di un file o di una cartella; `chosenMenu` quelle di tutti gli scelti
 * - `onmove`: ci si è spostati su un'altra voce
 * @typedef {{
 *   area: HTMLElement, choice: import('./choice.js').Choice | null, isAway: () => boolean, scroller: () => HTMLElement | null, actions: import('./actions.js').Actions,
 *   open: (item: Item, entry: Entry) => void, menu: (thing: Thing) => import('./actions.js').Entries, chosenMenu?: () => import('./actions.js').Entries,
 *   pickAll?: () => void, search: () => void, onmove: () => void, signal: AbortSignal,
 * }} Hands
 */

/** Sta scrivendo: ogni tasto è una lettera. */
export const isTyping = (/** @type {Element | null} */ element) => !!element?.matches('select, textarea') || (!!element?.matches('input') && !isBox(element));
/** Una casella, o una scelta tra poche: non ci si scrive, ma fuori dall'elenco le frecce sono sue. */
const isBox = (/** @type {Element} */ element) => element.matches('[type=checkbox]') || element.matches('[type=radio]');

/** Quante righe salta un colpo di Pagina giù. */
const LEAP = 10;

/** La voce che si raggiunge con una freccia. A riquadri conta ciò che si vede: sopra e sotto sono i più vicini della riga accanto. */
function beside(/** @type {Entry[]} */ all, /** @type {number} */ from, /** @type {string} */ key, /** @type {boolean} */ isGrid) {
  const step = key === 'ArrowDown' || key === 'ArrowRight' ? 1 : -1;
  if (!isGrid || key === 'ArrowLeft' || key === 'ArrowRight') return from + step;
  const box = all[from].element.getBoundingClientRect();
  const middle = box.left + box.width / 2;
  let [best, nearest, row] = [from, Infinity, Number.NaN];
  for (let i = from + step; all[i]; i += step) {
    const other = all[i].element.getBoundingClientRect();
    if (step > 0 ? other.top < box.bottom - 1 : other.bottom > box.top + 1) continue;
    if (!Number.isNaN(row) && Math.abs(other.top - row) > 2) break;
    row = other.top;
    const distance = Math.abs(other.left + other.width / 2 - middle);
    if (distance < nearest) [best, nearest] = [i, distance];
  }
  return best;
}

export function attachGestures(/** @type {Field} */ entries, /** @type {Hands} */ hands) {
  const { area, choice, actions, signal } = hands;
  const order = () => entries.items.map(({ id }) => id);
  /** La voce su cui si era prima di premere: il fuoco passa a quella premuta già prima del clic. @type {Entry | undefined} */
  let before;
  /** Con che cosa si è premuto: in un Safari di qualche anno fa il clic non lo dice. */
  let pointer = '';
  /** Il secondo di un doppio clic non conta: troverebbe il brano già in corso, e aprirebbe il lettore grande. */
  const open = (/** @type {MouseEvent} */ { detail }, /** @type {Item} */ item, /** @type {Entry} */ entry) => detail > 1 || hands.open(item, entry);

  function press(/** @type {any} */ event) {
    const from = before ?? entries.current;
    before = undefined;
    const entry = entries.at(event.target);
    if (!entry || event.target.closest('button')) return;
    const { item } = entry.thing;
    const onLink = event.target.closest('.entry-link');
    if (!item || !choice) {
      if (item && onLink && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
        event.preventDefault();
        open(event, item, entry);
      } else if (!onLink) entries.goTo(entry);
      return;
    }
    const onBox = event.target.closest('.entry-check');
    const isExact = event.detail === 0 || (event.pointerType || pointer) !== 'touch';
    if (onBox || event.metaKey || event.ctrlKey || event.shiftKey || choice.exclusive || (choice.active && !(onLink && isExact))) {
      // La casella si segna da sé, il collegamento non deve portare altrove.
      if (event.target.tagName !== 'INPUT') event.preventDefault();
      if (event.shiftKey) choice.reach(item.id, order(), from && idOf(from.thing));
      else choice.toggle(item.id);
      if (event.target.tagName !== 'INPUT') entries.goTo(entry);
      return;
    }
    if (!onLink) return entries.goTo(entry);
    event.preventDefault();
    open(event, item, entry);
  }

  /** Su che cosa agisce un tasto: gli scelti, o la voce su cui si è. */
  function targets() {
    if (choice?.ids.size) return { items: entries.items.filter(({ id }) => choice.ids.has(id)) };
    const thing = entries.at(document.activeElement)?.thing;
    return { items: thing?.item ? [thing.item] : [], folder: thing?.folder };
  }

  /** @type {Record<string, (event: KeyboardEvent) => boolean | void>} rende falso se il tasto resta del browser */
  const KEYS = {
    ' ': () => {
      const entry = entries.at(document.activeElement);
      if (!entry || !document.activeElement?.matches('.entry-link')) return false;
      if (choice?.exclusive && entry.thing.item) choice.toggle(entry.thing.item.id);
      else if (entry.thing.item) hands.open(entry.thing.item, entry);
    },
    F2: () => {
      const { items, folder } = targets();
      if (folder) void actions.editFolder(folder, 'name');
      else if (items.length === 1 && items[0].can.edit) void actions.rename(items[0]);
      else return false;
    },
    Delete: () => {
      const { items, folder } = targets();
      if (folder) void actions.removeFolder(folder);
      else if (items.length) void (items[0].trashed_at === null ? actions.trash(items) : actions.purge(items));
      else return false;
    },
    '/': () => hands.search(),
    // Anche se non si vede ancora nulla: può essere in corso «Seleziona tutto».
    Escape: () => {
      const isChoosing = !!choice?.active;
      choice?.end();
      return isChoosing;
    },
  };
  KEYS['Backspace'] = KEYS['Delete'];

  /** Arrivando da fuori si riprende da dove si era, se si vede ancora; altrimenti dalla prima voce che si vede. */
  function entrance(/** @type {Entry[]} */ all) {
    const { current } = entries;
    const scroller = hands.scroller();
    return Math.max(0, isSeen(current, scroller) ? all.indexOf(/** @type {Entry} */ (current)) : all.findIndex((entry) => isSeen(entry, scroller)));
  }

  function move(/** @type {KeyboardEvent} */ event) {
    const { key } = event;
    const all = entries.all;
    const active = document.activeElement;
    if (active?.matches('[type=radio]')) return false;
    const isGrid = area.querySelector('.entries-table') === null || area.querySelector('.folder-cards, .file-cards') !== null;
    if (!all.length || (!isGrid && (key === 'ArrowLeft' || key === 'ArrowRight'))) return false;
    const from = entries.at(active) ? all.indexOf(/** @type {Entry} */ (entries.at(active))) : -1;
    let to = from < 0 ? entrance(all) : from;
    if (key === 'Home') to = 0;
    else if (key === 'End') to = all.length - 1;
    else if (from >= 0) for (let i = 0; i < (key.startsWith('Page') ? LEAP : 1); i++) to = Math.min(all.length - 1, Math.max(0, beside(all, to, key.replace('Page', 'Arrow'), isGrid)));
    entries.goTo(all[to], true, true);
    const item = all[to].thing.item;
    if (event.shiftKey && choice && item) choice.reach(item.id, order(), from < 0 ? null : idOf(all[from].thing));
    return true;
  }

  function type(/** @type {KeyboardEvent} */ event) {
    const active = document.activeElement;
    const isUndo = (event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'z';
    // Il menu, il riquadro accanto e la musica hanno la loro tastiera; annullare invece vale ovunque.
    if (event.defaultPrevented || event.altKey || isTyping(active) || hands.isAway() || document.querySelector('dialog, .popup') || (!isUndo && active?.closest('.side, .pane, .player, .uploads'))) return;
    let isDone;
    if (event.metaKey || event.ctrlKey) {
      const key = event.key.toLowerCase();
      if (isUndo) isDone = undo();
      else if (key === 'a' && hands.pickAll && entries.items.length) {
        hands.pickAll();
        isDone = true;
      }
    } else if (/^(Arrow|Page|Home$|End$)/.test(event.key)) isDone = move(event);
    else if (Object.hasOwn(KEYS, event.key)) isDone = KEYS[event.key](event) !== false;
    if (isDone) event.preventDefault();
  }

  area.addEventListener('pointerdown', ({ pointerType }) => void ([before, pointer] = [entries.current, pointerType]), { signal, capture: true });
  area.addEventListener('click', press, { signal });
  area.addEventListener('dblclick', (event) => {
    const entry = entries.at(event.target);
    const target = /** @type {Element} */ (event.target);
    if (!entry || choice?.active || target.closest('a, button, .entry-check')) return;
    if (entry.thing.item) hands.open(entry.thing.item, entry);
    else /** @type {HTMLElement} */ (entry.element.querySelector('.entry-link')).click();
  }, { signal });
  area.addEventListener('contextmenu', (event) => {
    const entry = entries.at(event.target);
    if (!entry) return;
    event.preventDefault();
    entries.current = entry;
    const isChosen = hands.chosenMenu && choice && choice.ids.size > 1 && choice.ids.has(idOf(entry.thing));
    popup(/** @type {HTMLElement} */ (entry.element.querySelector('.entry-link')), isChosen ? /** @type {any} */ (hands).chosenMenu() : hands.menu(entry.thing), { at: { x: event.clientX, y: event.clientY } });
  }, { signal });
  area.addEventListener('focusin', (event) => {
    const entry = entries.at(event.target);
    if (!entry) return;
    entries.current = entry;
    hands.onmove();
  }, { signal });
  document.addEventListener('keydown', type, { signal });
}
