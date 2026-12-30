import { h, swap } from '../dom.js';
import { counted, number } from '../format.js';
import { icon } from '../icons.js';
import { link, tile } from '../parts.js';
import { textButton } from '../controls.js';
import { usable } from '../archive.js';
import { hrefOf, requestOf, viewOf } from './address.js';
import { idOf, openEntries } from './entries.js';
import { attachGestures } from './gestures.js';
import { placeholders, trouble } from './listing.js';
import { LATEST } from './order.js';
import { paced } from './reader.js';
import { RECENT, TRASH, noClassNote } from './shelves.js';
import { UNPLACED } from './words.js';

// La schermata iniziale: che cosa c'è da fare, le classi, le proprie cartelle, ciò che è arrivato da poco.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('./address.js').View} View */
/** @typedef {import('./order.js').Order} Order */

/** Quanti file della radice si vedono qui, e quanti di quelli recenti. */
const FIRST = 6;
const LATELY = 20;
/** Se i recenti si vedono: chi sta accanto può leggere anche lì. */
const SHOWS_RECENT = 'files.recent';
/** Oltre tante classi i riquadri lasciano il posto a etichette. */
const FEW_CLASSES = 8;

/** Una parte della schermata, con il suo titolo e un collegamento accanto. */
const part = (/** @type {string} */ title, /** @type {import('../dom.js').Child} */ beside, /** @type {import('../dom.js').Child[]} */ ...children) =>
  h('section', { class: 'home-part' }, h('header', {}, h('h2', {}, title), beside), ...children);

function classTiles(/** @type {import('../parts.js').Context} */ { classes: all, me }, /** @type {import('../archive.js').Summary | null} */ summary) {
  const classes = all.filter(({ area }) => area === 'files');
  if (!classes.length) {
    if (me.role !== 'admin') return h('p', { class: 'hint' }, 'Quando chi amministra il server ti darà accesso a una classe, la troverai qui.');
    return h('p', { class: 'hint' }, 'Non ce ne sono ancora. ', link('#/classi/nuova', 'Creane una'), ': ogni file ne ha almeno una, e decide chi lo vede.');
  }
  const isMany = classes.length > FEW_CLASSES;
  return h('ul', { class: isMany ? 'class-labels' : 'class-tiles' }, classes.map((klass) => {
    const count = summary && (summary.by_class[klass.id] ?? 0);
    const label = [klass.name, count !== null && counted(count, 'file', 'file'), klass.scope === 'personal' && 'personale'].filter(Boolean).join(', ');
    return h('li', {}, h('a', { href: hrefOf({ place: 'class', id: klass.id }), id: `classe-${klass.id}`, 'aria-label': label, title: klass.description || null, style: { '--c': klass.color } },
      tile(klass), h('span', { class: 'class-name' }, klass.name), klass.scope === 'personal' && h('span', { class: 'class-lock', title: 'Personale' }, icon('lock')),
      h('span', { class: 'class-count', 'data-none': count ? null : 'true' }, count === null ? '' : number(count))));
  }));
}

/**
 * @param {import('./desk.js').Desk} desk
 * @param {import('./shelf.js').Room} room
 * @returns {import('./desk.js').Screen}
 */
export function openHome(desk, room) {
  const { context, library, actions } = desk;
  const stop = new AbortController();
  const signal = AbortSignal.any([desk.page.signal, stop.signal]);
  const root = /** @type {View} */ (viewOf(['cartelle'], new URLSearchParams()));
  const recent = /** @type {View} */ (viewOf(['recenti'], new URLSearchParams()));
  /** @type {Order} */
  const byName = { by: 'name', desc: false };

  /** Una parte con dei file: quelli fuori dalle cartelle, o gli ultimi. */
  const shelf = (/** @type {View} */ view, /** @type {Order} */ order, /** @type {number} */ size) => {
    const reader = desk.reader(requestOf(view, order), size);
    const open = (/** @type {Item} */ item) => {
      last = one;
      desk.open(item, { view, order, items: entries.items, hasMore: reader.hasMore });
    };
    const menu = (/** @type {import('./entries.js').Thing} */ { item, folder }) => (folder ? actions.folderMenu(folder) : actions.menu(item, { open: () => open(item), info: () => desk.info(item) }));
    const entries = openEntries({ context, library, menu });
    const one = { reader, entries, open, menu, style: /** @type {import('./entries.js').Style} */ ({ view: { ...view, place: 'home' }, grid: true, detail: 'folder', order, canPick: false }) };
    reader.onchange = () => draw();
    return one;
  };
  const own = shelf(root, byName, FIRST);
  const lately = shelf(recent, LATEST, LATELY);
  const all = [own, lately];
  /** Dove ci si trova. */
  let last = own;
  const parts = (/** @type {EventTarget | null} */ target) => all.find(({ entries }) => entries.element.contains(/** @type {Node | null} */ (target)));

  const [note, classes, folders, news, below] = [h('div'), h('div'), h('div'), h('div'), h('div', { class: 'home-below' })];
  const element = h('div', { class: 'home' }, note, classes, folders, news, below);
  const loose = h('a', { href: hrefOf({ place: 'unplaced' }), id: 'da-sistemare', class: 'folder-card' });
  /** Ciò che si legge adesso in ogni zona: si riscrive solo se cambia. @type {Map<Element, string>} */
  const said = new Map();
  const say = (/** @type {HTMLElement} */ place, /** @type {unknown} */ data, /** @type {() => import('../dom.js').Child} */ content) => {
    const text = JSON.stringify(data);
    if (said.get(place) === text) return;
    said.set(place, text);
    swap(place, content());
  };

  function draw() {
    if (signal.aborted) return;
    const { summary, ready, error } = library;
    const { me } = context;
    const canAdd = usable(context, 'files').length > 0;
    const first = library.inside(null);
    const isReady = ready && own.reader.ready;
    const isEmpty = isReady && summary?.total === 0 && !library.folders.length && !own.reader.items.length;
    const problem = !isReady && (error ?? own.reader.error);
    const how = { scroller: room.scroller(), follow: desk.isActing };
    own.entries.draw([{ folders: first, items: own.reader.items.slice(0, FIRST) }], own.style, how);
    const showsRecent = context.prefs.get(SHOWS_RECENT, true);
    // Nascosti non ci si arriva nemmeno con le frecce.
    lately.entries.draw([{ items: showsRecent ? lately.reader.items : [] }], lately.style, how);

    const waiting = summary?.unclassified ?? 0;
    say(note, waiting, () => waiting > 0 && h('a', { href: hrefOf({ place: 'unclassified' }), class: 'home-note' }, icon('tag'), h('span', {}, h('strong', {}, `${counted(waiting, 'file', 'file')} da classificare`),
      h('span', { class: 'hint' }, waiting === 1 ? 'Finché non ha una classe è privato' : 'Finché non hanno una classe sono privati')), icon('right')));
    const files = context.classes.filter(({ area }) => area === 'files');
    say(classes, [files, summary?.by_class, isEmpty, me.role], () => (files.length > 0 || (isReady && !isEmpty)) && part('Classi', null, classTiles(context, summary)));

    if (problem) say(folders, ['errore', String(problem)], () => trouble(problem, refresh.now));
    else if (!isReady) say(folders, 'attesa', () => part('Le mie cartelle', null, placeholders(5, true)));
    else if (isEmpty) {
      say(folders, ['vuoto', canAdd], () => h('div', { class: 'blank' }, h('h2', {}, 'Ancora nessun file'),
        canAdd ? h('p', { class: 'hint' }, 'Aggiungi il primo: scegli tu la classe, che decide chi lo vede.') : noClassNote(context),
        canAdd && textButton({ icon: 'plus', label: 'Aggiungi', id: 'aggiungi-primo', onclick: (/** @type {any} */ event) => room.add(event.currentTarget) })));
    } else {
      const unplaced = summary?.unplaced ?? 0;
      const about = unplaced ? 'Non ancora in una tua cartella' : 'Niente da mettere a posto';
      say(loose, unplaced, () => [h('span', { class: 'entry-icon', 'aria-hidden': true }, icon('inbox')), h('span', { class: 'entry-name' }, UNPLACED),
        h('span', { class: 'hint', title: about }, about), unplaced > 0 && h('span', { class: 'class-count' }, number(unplaced))]);
      say(folders, ['cartelle', first.length > 0, own.reader.hasMore], () => part('Le mie cartelle', link(hrefOf({ place: 'folder' }), own.reader.hasMore ? 'Mostra tutti i file' : 'Apri'), h('div', { class: 'home-first' },
        loose, !first.length && textButton({ icon: 'folder-plus', label: 'Nuova cartella', id: 'prima-cartella', onclick: () => void actions.newFolder(null) }), own.entries.element)));
    }
    say(news, [lately.reader.items.length > 0, showsRecent], () => lately.reader.items.length > 0 && part(RECENT, h('span', { class: 'home-actions' },
      h('button', { type: 'button', class: 'quiet', id: 'recenti-si-no', 'aria-expanded': String(showsRecent), onclick: () => {
        context.prefs.set(SHOWS_RECENT, !showsRecent);
        draw();
      } }, showsRecent ? 'Nascondi' : 'Mostra'),
      showsRecent && link(hrefOf({ place: 'recent' }), 'Mostra tutti')), showsRecent && h('div', { class: 'home-strip' }, lately.entries.element)));
    say(below, [library.hasTrash, summary?.trash], () => library.hasTrash
      && link(hrefOf({ place: 'trash' }), icon('trash'), h('span', { class: 'class-name' }, TRASH), !!summary?.trash && h('span', { class: 'class-count' }, number(summary.trash))));
    paint();
    room.onchange();
  }
  const paint = () => all.forEach(({ entries }) => entries.paint(desk.busy));
  // Le frecce passano dalle cartelle ai file, e dai file ai recenti.
  attachGestures({
    get all() {
      return all.flatMap(({ entries }) => entries.all);
    },
    get items() {
      return all.flatMap(({ entries }) => entries.items);
    },
    at: (target) => parts(target)?.entries.at(target),
    goTo: (entry, ...how) => parts(entry?.element ?? null)?.entries.goTo(entry, ...how),
    get current() {
      return last.entries.current;
    },
    set current(entry) {
      last = parts(entry?.element ?? null) ?? last;
      for (const one of all) if (one !== last) one.entries.leave();
      last.entries.current = entry;
    },
  }, {
    area: element, choice: null, isAway: room.isAway, scroller: room.scroller, actions, signal, search: room.search, onmove: room.onmove,
    open: (item, entry) => parts(entry.element)?.open(item), menu: (thing) => last.menu(thing),
  });
  const refresh = paced(() => Promise.all(all.map(({ reader }) => reader.read())), { least: () => 1000, signal });
  context.live.on(['files', 'folders'], refresh.soon, signal);
  desk.onrights(() => {
    draw();
    refresh.now();
  }, signal);
  library.on(draw, signal);
  signal.addEventListener('abort', () => all.forEach(({ reader }) => reader.leave()));
  draw();
  refresh.now();

  /** La parte in cui si vede un file: la stessa anteprima si può aprire dalle cartelle o dai recenti. */
  const around = (/** @type {string} */ id) => (last.entries.find(id) ? last : all.find(({ entries }) => entries.find(id)) ?? last);
  return {
    element, show: draw,
    items: (id) => desk.viewable(around(id).entries.items),
    more: async () => false,
    find: (id) => around(id).entries.find(id)?.thing.item,
    at: (target) => parts(target)?.entries.at(target)?.thing,
    focus: (id) => around(id).entries.goTo(id ? around(id).entries.find(id) : last.entries.current),
    get current() {
      return last.entries.visited?.thing.item ?? null;
    },
    get isReady() {
      return library.ready && all.every(({ reader }) => reader.ready);
    },
    chosen: [], left() {}, paint, refresh: refresh.now,
    mark: () => ({ rows: 0, focus: last.entries.visited ? idOf(last.entries.visited.thing) : '' }),
    close: () => stop.abort(),
  };
}
