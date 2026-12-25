import { api } from '../api.js';
import { h, swap } from '../dom.js';
import { counted } from '../format.js';
import { requestOf } from './address.js';
import { placesOf } from './audience.js';
import { blankOf, goneOf, orderOf } from './shelves.js';
import { filtersOf, lookPicker, orderButton } from './filters.js';
import { openListing } from './listing.js';
import { keepOrder, nextOrder } from './order.js';
import { foldersFor, groupsOf, hintSections, isIdle } from './search.js';
import { chosenEntries, openSelectionBar } from './selection.js';

// Una schermata con un elenco: una cartella, una classe, Da sistemare, Recenti, Da classificare, i risultati di una ricerca, il cestino.

/** @typedef {import('./address.js').View} View */
/** @typedef {import('./order.js').Order} Order */
/** @typedef {import('./desk.js').Desk} Desk */
/** @typedef {import('./filters.js').Look} Look */
/**
 * Ciò che della pagina serve a una schermata.
 * - `scroller`: ciò che scorre, `null` se è la finestra; `isAway`: davanti c'è altro; `toTop` torna in cima; `search` porta al campo di ricerca
 * - `onchange`: è cambiato ciò che si vede o ciò che è scelto; `onmove`: ci si è spostati su un'altra voce
 * - `add`: il menu «Aggiungi», accanto al pulsante premuto; `change`: cambia i filtri nell'indirizzo; `propose`: ne aggiunge uno al posto di ciò che si stava scrivendo
 * @typedef {{
 *   scroller: () => HTMLElement | null, isAway: () => boolean, toTop: () => void, search: () => void, onchange: () => void, onmove: () => void,
 *   add: (button: HTMLElement) => void, change: (changes: Partial<View>) => void, propose: (changes: Partial<View>) => void,
 * }} Room
 */

/**
 * @param {Desk} desk
 * @param {View} first
 * @param {Room} room
 * @param {{ rows?: number, picked?: boolean }} [options] quante righe servono per ritrovarsi dove si era; `picked`: cercando, l'ordine era già stato scelto
 */
export function openShelf(desk, first, room, { rows = 0, picked = false } = {}) {
  const { context, library, actions } = desk;
  const { prefs, me } = context;
  let view = first;
  /** Cercando: l'ordine l'ha scelto una persona. */
  let isPicked = picked;
  /** Chi vede che cosa, per dire a chi amministra dove l'ha messo ognuno. @type {import('../classes.js').AdminClass[] | null} */
  let grants = null;
  const stop = new AbortController();

  const hints = h('div', { class: 'hint-groups' });
  /** @type {import('./listing.js').Listing} */
  const listing = openListing(desk, { ...room, always: first.place === 'unclassified', chosenMenu: () => chosenEntries(desk, view, listing.chosen), onchange: () => {
    selection.update();
    room.onchange();
  } });
  const selection = openSelectionBar(desk, { view: () => view, listing: () => listing });
  const element = h('div', {}, hints, listing.element);
  const tools = h('div', { class: 'tools' });
  const bar = h('div', { class: 'shelf-bar', 'data-always': first.place === 'unclassified' ? 'true' : null }, tools, selection.element);

  const look = () => /** @type {Look} */ (prefs.get('fileLook', 'list'));
  const order = () => orderOf(context, view, isPicked).order;
  function reorder(/** @type {Order} */ next) {
    const { memory } = orderOf(context, view, true);
    if (memory) keepOrder(prefs, memory, next);
    isPicked = true;
    draw();
  }
  function restyle(/** @type {Look} */ next) {
    prefs.set('fileLook', next);
    draw();
    room.toTop();
  }

  /** @returns {import('./entries.js').Section[]} */
  function sections(/** @type {import('../archive.js').Item[]} */ items, /** @type {boolean} */ isAll) {
    if (view.place === 'folder') {
      const folders = library.inside(view.id);
      const { by, desc } = order();
      return [...(folders.length ? [{ folders: by === 'name' && desc ? folders.toReversed() : folders }] : []), ...(items.length ? [{ items }] : [])];
    }
    if (view.place !== 'search') return [{ items }];
    const folders = foldersFor(view, library.folders);
    const groups = items.length ? (isPicked ? [{ items }] : groupsOf(items, isAll)) : [];
    if (!folders.length) return groups;
    return [{ title: 'Cartelle', folders, spread: true }, ...groups.map((group) => ({ title: 'File', ...group }))];
  }

  /** "Anna: Casa/Bollette · Marco: Da sistemare": di sé si sa già. */
  const everyone = (/** @type {import('../archive.js').Item} */ item) =>
    (item.placements && grants ? placesOf(item, context.users, grants).filter(({ user }) => user.id !== me.id).map(({ user, place }) => `${user.display_name}: ${place}`).join(' · ') : '');
  const readGrants = () => void api.get('/admin/classes', stop.signal).then(({ items }) => {
    grants = items;
    draw();
  }).catch(() => {}); // senza, si vede l'elenco com'è di solito

  let drawnTools = '';
  /** @type {any} */
  let picker = null;
  function drawTools() {
    const { memory } = orderOf(context, view, isPicked);
    // Finché non si sa che cosa cercare, i filtri sono le proposte qui sotto.
    const isEmpty = view.place === 'search' && isIdle(view);
    const next = JSON.stringify([view, order(), look(), context.classes, context.users, memory]);
    if (next === drawnTools) return;
    if (!picker || JSON.parse(drawnTools)[2] !== look()) picker = lookPicker(look(), restyle);
    drawnTools = next;
    swap(tools, ...(isEmpty ? [] : [...filtersOf(context, view, room.change), h('div', { class: 'tools-view' }, memory && orderButton(order(), reorder), picker)]));
  }

  function draw(/** @type {number} */ needed = 0) {
    if (stop.signal.aborted) return;
    drawTools();
    const isEmpty = view.place === 'search' && isIdle(view);
    const proposals = view.place === 'search' ? hintSections(view, context.classes, room.propose) : [];
    swap(hints, ...proposals);
    listing.element.hidden = isEmpty;
    if (isEmpty) {
      listing.clear();
      return room.onchange();
    }
    const { memory } = orderOf(context, view, isPicked);
    const now = order();
    listing.show({
      path: requestOf(view, now), sections, from: { view, order: now },
      style: {
        view, grid: look() === 'grid', detail: view.place === 'trash' ? 'trash' : view.place === 'folder' || view.place === 'unplaced' ? 'folder' : 'archive', order: view.place === 'trash' ? null : now, canPick: true,
        onsort: memory ? (by) => reorder(nextOrder(now, by)) : undefined, onall: () => (listing.chosen.length === listing.entries.items.length && listing.isAll ? listing.choice.replace([]) : void listing.pickAll()),
        everyone: view.everyone ? everyone : undefined,
        eye: view.place === 'unclassified' ? listing.open : undefined, onrestore: view.place === 'trash' ? (item) => void actions.restore([item]) : undefined,
      },
      blank: () => (view.place === 'folder' && library.inside(view.id).length ? null : view.place === 'search' && (foldersFor(view, library.folders).length || proposals.length) && !view.kinds.length && !view.classes.length
        ? { title: 'Nessun file trovato' } : blankOf(context, view, { add: room.add, change: room.change, go: desk.go })),
      ...goneOf(context, library, view, desk.go),
      foot: view.place === 'trash' ? `Dopo ${counted(context.server.trash_days, 'giorno', 'giorni')} i file spariscono da soli.` : undefined,
    }, needed);
  }

  library.on(draw, stop.signal);
  desk.onrights(() => {
    if (view.everyone) readGrants();
    draw();
  }, stop.signal);
  if (first.everyone) readGrants();
  draw(rows);

  return {
    element, bar, listing, signal: stop.signal,
    show(/** @type {View} */ next) {
      if (next.everyone && !view.everyone) readGrants();
      if (next.text !== view.text) isPicked = false;
      view = next;
      draw();
    },
    items: () => desk.viewable(listing.entries.items),
    more: listing.more,
    find: (/** @type {string} */ id) => listing.entries.find(id)?.thing.item,
    at: (/** @type {Element} */ target) => listing.entries.at(target)?.thing,
    focus: listing.focus,
    get current() {
      return listing.entries.visited?.thing.item ?? null;
    },
    get isReady() {
      return listing.isReady && library.ready;
    },
    get chosen() {
      return listing.chosen;
    },
    left: (/** @type {string[]} */ ids) => (ids.length ? listing.choice.replace(ids) : listing.choice.end()),
    paint: listing.paint, refresh: listing.refresh, mark: () => ({ ...listing.mark(), picked: isPicked }),
    /** Le voci di «Altro» che riguardano l'elenco. @returns {import('./actions.js').Entries} */
    entries: () => [
      view.place !== 'unclassified' && { label: 'Seleziona', icon: 'select', disabled: listing.entries.items.length ? false : 'Qui non ci sono file', run: () => listing.choice.start() },
      view.place === 'class' && me.role === 'admin' && { label: 'Dove l\'ha messo ognuno', checked: view.everyone, run: () => room.change({ everyone: !view.everyone }) },
    ],
    get look() {
      return look();
    },
    restyle, reorder,
    get order() {
      return orderOf(context, view, isPicked);
    },
    close() {
      stop.abort();
      listing.close();
    },
  };
}
/** @typedef {ReturnType<typeof openShelf>} Shelf */
