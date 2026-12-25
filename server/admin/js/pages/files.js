import { usable } from '../archive.js';
import { iconButton, moreButton, popup, searchBox, textButton } from '../controls.js';
import { h, throttle } from '../dom.js';
import { allowedView, hrefOf, isSame, viewOf } from '../files/address.js';
import { openAssignment } from '../files/assign.js';
import { openDesk } from '../files/desk.js';
import { attachDrag } from '../files/drag.js';
import { lookEntries, orderEntries } from '../files/filters.js';
import { openHome } from '../files/home.js';
import { openInspector } from '../files/inspector.js';
import { openPane } from '../files/pane.js';
import { isIdle, tidy } from '../files/search.js';
import { openShelf } from '../files/shelf.js';
import { aboutLines, destinationOf, goneOf, headingOf } from '../files/shelves.js';
import { openTrail } from '../files/trail.js';
import { openViewer } from '../files/viewer.js';

// L'archivio. Qui si decide che cosa mostrare a seconda dell'indirizzo, e si tengono insieme le parti: il riquadro, la schermata, l'anteprima, le informazioni.

/** @typedef {import('../files/address.js').View} View */
/** @typedef {import('../files/desk.js').Screen} Screen */

export function files(/** @type {import('../parts.js').Page} */ page) {
  const { context, signal } = page;
  const trail = openTrail(page);
  /** La stessa soglia della cornice: sotto, scorre la pagina intera. */
  const narrow = matchMedia('(max-width: 56rem)');
  let view = /** @type {View} */ (viewOf([], new URLSearchParams()));
  /** @type {Screen | null} */
  let screen = null;
  /** La schermata, se è un elenco. @type {import('../files/shelf.js').Shelf | null} */
  let shelf = null;
  /** @type {ReturnType<typeof openAssignment> | null} */
  let assignment = null;
  /** Il punto da ritrovare, finché non è arrivato ciò che c'era. @type {import('../files/trail.js').Spot | null} */
  let wanted = null;

  const [finder, bars, scroll, tasks] = ['files-find', 'files-bars', 'files-scroll', 'files-tasks'].map((name) => h('div', { class: name }));
  const side = h('aside', { class: 'files-info', 'aria-label': 'Informazioni', hidden: true });
  const main = h('div', { class: 'files-main' }, finder, bars, scroll);
  page.layout('fill');
  page.body.append(h('div', { class: 'files-room' }, main, tasks, side));

  const go = (/** @type {Partial<View> & { place: import('../files/address.js').Place }} */ next, /** @type {{ replace?: boolean }} */ { replace = false } = {}) =>
    trail.go(hrefOf(next), { replace, spot: { text: next.text ?? '' } });
  const desk = openDesk(page, {
    screen: () => screen, go,
    look: (item) => trail.go(hrefOf({ ...view, seen: item.id }), { spot: { ...trail.spot, own: true } }),
    info: (item) => inspector.show(item),
    /** Si esce da una cartella che non c'è più, verso la prima di quelle che la contenevano. */
    away(ids) {
      if (view.place !== 'folder' || !view.id || !ids.has(view.id)) return;
      let above = library.find(view.id)?.parent_id ?? null;
      while (above && ids.has(above)) above = library.find(above)?.parent_id ?? null;
      go({ place: 'folder', id: above }, { replace: true });
    },
  });
  const { library, actions } = desk;

  const viewer = openViewer({
    context, actions, folders: () => library.folders, signal,
    list: () => screen?.items(viewer.id ?? '') ?? [], more: async () => (await screen?.more(viewer.id ?? '')) ?? false,
    moved(id) {
      view = { ...view, seen: id };
      if (performance.now() - told < 400) tellSoon();
      else tell();
    },
    // L'anteprima è un passo nella cronologia: chiudendola si torna indietro, così "avanti" la riapre.
    closed: () => (trail.spot.own ? history.back() : trail.go(hrefOf({ ...view, seen: null }), { replace: true, spot: trail.spot })),
  });
  let told = 0;
  const tell = () => {
    told = performance.now();
    if (viewer.id) trail.go(hrefOf(view), { replace: true, spot: { ...trail.spot, focus: viewer.id } });
  };
  /** Con una freccia tenuta premuta si va in fretta, e il browser rifiuta troppe scritture di fila: dopo la prima l'indirizzo segue a intervalli. */
  const tellSoon = throttle(tell, () => 400);
  const isAway = () => viewer.id !== null || document.querySelector('dialog') !== null;

  const search = searchBox({ label: 'Cerca in tutto l\'archivio', id: 'cerca-file', onsearch: seek });
  search.input.addEventListener('keydown', (/** @type {KeyboardEvent} */ event) => {
    if (event.key !== 'ArrowDown') return;
    event.preventDefault();
    screen?.focus('');
  });
  const beside = h('div', { class: 'pane-search' });
  const pane = openPane(desk, { view: () => view, search: beside });
  /** Si vuole cercare da una schermata in cui il campo non si vede: ci si va appena c'è. */
  let isSeeking = false;
  /** Il campo sta nel riquadro. Su uno schermo stretto, dove il riquadro è chiuso, sta in cima alla schermata iniziale e ai risultati. */
  function placeSearch() {
    const host = narrow.matches && (view.place === 'home' || view.place === 'search') ? finder : beside;
    const isWanted = isSeeking || document.activeElement === search.input;
    isSeeking = false;
    if (search.element.parentElement !== host) host.append(search.element);
    if (isWanted) search.input.focus();
  }
  function seek(/** @type {string} */ text) {
    const words = tidy(text);
    if (view.place !== 'search') return words ? trail.go(hrefOf({ place: 'search' }), { spot: { text: words } }) : undefined;
    trail.keep({ text: words, at: 0, rows: 0, focus: '', picked: false });
    view = { ...view, text: words };
    screen?.show(view);
    write();
  }

  const inspector = openInspector(desk, { place: side, onlost: () => recover(), onchange: () => {
    write();
    follow();
  } });
  const follow = () => inspector.follow(!screen ? [] : screen.chosen.length ? screen.chosen : screen.current ? [screen.current] : []);

  function addTo(/** @type {HTMLElement} */ button) {
    const { to, barred } = destinationOf(context, library, view);
    popup(button, [
      { label: 'Carica file', icon: 'upload', disabled: barred, run: () => context.uploads.pick(to) },
      barred ? context.me.role === 'admin' && { label: 'Crea una classe', icon: 'tag', href: '#/classi/nuova' } : { label: 'Carica cartella', icon: 'files', run: () => context.uploads.pick(to, { folder: true }) },
      ...(view.place === 'class' ? [] : [/** @type {const} */ ('-'), { label: 'Nuova cartella', icon: 'folder-plus', run: () => actions.newFolder(to.folderId) }]),
    ], { label: 'Aggiungi' });
  }
  const add = textButton({ icon: 'plus', label: 'Aggiungi', id: 'aggiungi', class: 'primary files-add', 'aria-haspopup': 'menu', onclick: () => addTo(add) });
  const more = moreButton(() => {
    const folder = view.place === 'folder' ? library.find(view.id) : undefined;
    const { memory, order } = shelf?.order ?? {};
    // Accanto all'elenco, su uno schermo stretto, l'ordine e l'aspetto non ci stanno.
    const how = shelf && narrow.matches ? [lookEntries(shelf.look, shelf.restyle), memory && order ? orderEntries(order, shelf.reorder) : []] : [];
    const groups = [shelf?.entries() ?? [], ...how, folder ? actions.folderMenu(folder) : []];
    return groups.map((group) => group.filter((entry) => !!entry)).filter((group) => group.length).flatMap((group, i) => (i ? ['-', ...group] : group));
  }, 'Altro');
  more.id = 'altro';
  const emptying = textButton({ icon: 'trash', label: 'Svuota', id: 'svuota', class: 'danger-quiet', onclick: () => void actions.emptyTrash(library.summary?.trash ?? 0) });

  let written = '';
  let offered = '';
  /** Il titolo e i comandi. Si riscrivono solo se cambiano: chi legge con la voce non li risente a ogni file che arriva. */
  function write() {
    const { title, path, mark, about } = headingOf(context, library, view, shelf?.listing.isAll ? shelf.listing.entries.items.length : 0);
    const { place, id } = view;
    const { isGone } = goneOf(context, library, view, go);
    const canAdd = !isGone && (place === 'home' || place === 'folder' || (place === 'class' && usable(context, 'files').some((klass) => klass.id === id)));
    const hasMenu = shelf && !isGone && place !== 'unclassified' && !(place === 'search' && isIdle(view));
    const canEmpty = place === 'trash' && context.me.role === 'admin' && !!library.summary?.trash;
    const buttons = [inspector.canOpen && 'info', hasMenu && 'more', canEmpty && 'empty', canAdd && 'add'];
    const [text, set] = [JSON.stringify([title, path, about, id, context.classes.find((klass) => klass.id === id)]), JSON.stringify([...buttons, inspector.isOpen])];
    if (text === written && set === offered) return;
    const info = buttons[0] && iconButton({ icon: 'info', label: 'Informazioni', id: 'informazioni', 'aria-pressed': String(inspector.isOpen), onclick: inspector.toggle });
    page.heading(title, { ...(text === written ? {} : { path, mark, about: aboutLines(about) }), ...(set === offered ? {} : { actions: [info, buttons[1] && more, buttons[2] && emptying, buttons[3] && add] }) });
    [written, offered] = [text, set];
  }

  const where = () => (narrow.matches ? scrollY : scroll.scrollTop);
  function scrollTo(/** @type {number} */ at) {
    if (narrow.matches) window.scrollTo(0, at);
    else scroll.scrollTop = at;
  }
  const keep = () => {
    if (screen && !wanted && viewer.id === null) trail.keep({ at: Math.round(where()), ...screen.mark() });
  };
  const keepSoon = throttle(keep, () => 500);
  for (const place of [scroll, window]) place.addEventListener('scroll', keepSoon, { passive: true, signal });
  // Prima di andare altrove: dopo, l'elenco non c'è più. Con le frecce invece ci si resta, e si va in fretta: il browser rifiuta troppe scritture di fila.
  document.addEventListener('click', keep, { capture: true, signal });
  document.addEventListener('keydown', ({ key }) => (/^(Arrow|Page|Home$|End$)/.test(key) ? keepSoon() : keep()), { capture: true, signal });
  /** Si torna allo stesso punto, appena c'è qualcosa in cui tornare. Conta la voce che stava in cima: intanto più su ne possono essere arrivate altre. */
  function restore() {
    if (!wanted || !screen?.isReady) return;
    const { at, focus, first, above } = wanted;
    wanted = null;
    if (document.activeElement !== search.input) {
      if (focus) screen.focus(focus);
      if (document.activeElement === document.body) page.top();
    }
    scrollTo(at);
    const entry = at > 0 ? shelf?.listing.entries.find(first) : undefined;
    if (entry) scrollTo(where() + entry.element.getBoundingClientRect().top - above);
  }

  /** @type {import('../files/shelf.js').Room} */
  const room = {
    scroller: () => (narrow.matches ? null : scroll), isAway, toTop: () => scrollTo(0), add: addTo,
    search() {
      isSeeking = narrow.matches && view.place !== 'home' && view.place !== 'search';
      if (isSeeking) return go({ place: 'search' });
      search.input.focus();
      search.input.select();
    },
    change: (changes) => go({ ...view, seen: null, ...changes }, { replace: true }),
    propose(changes) {
      // Si continua a scrivere. Su un telefono solo se lo si stava facendo: la tastiera coprirebbe i risultati.
      const isTyping = view.text !== '' || !narrow.matches;
      room.change({ ...changes, text: '' });
      if (isTyping) search.input.focus();
    },
    onmove: follow,
    onchange() {
      restore();
      assignment?.update();
      // Non resta niente da classificare: nemmeno le classi da assegnare servono più.
      const isDone = assignment !== null && !!screen?.isReady && !shelf?.listing.entries.items.length;
      [bars.hidden, tasks.hidden] = [isDone, isDone || !assignment];
      write();
      follow();
    },
  };

  function openScreen(/** @type {import('../files/trail.js').Spot} */ spot, /** @type {boolean} */ isBack) {
    screen?.close();
    [screen, shelf, assignment, wanted] = [null, null, null, isBack ? spot : null];
    if (view.place === 'home') screen = openHome(desk, room);
    else screen = shelf = openShelf(desk, view, room, { rows: spot.rows, picked: spot.picked });
    bars.replaceChildren(...(screen.bar ? [screen.bar] : []));
    scroll.replaceChildren(screen.element);
    if (view.place === 'unclassified' && shelf) {
      const { listing, signal: gone } = shelf;
      assignment = openAssignment(desk, { listing: () => listing, signal: gone });
    }
    tasks.replaceChildren(...(assignment ? [assignment.element] : []));
    inspector.bar(assignment !== null);
    if (isBack) return;
    scrollTo(0);
    if (document.activeElement !== search.input) page.top();
  }

  function moved(/** @type {string[]} */ params, /** @type {URLSearchParams} */ query) {
    const { spot, isBack } = trail.arrive();
    const asked = viewOf(params, query, spot.text);
    if (!asked) return page.go(hrefOf({ place: 'home' }), { replace: true });
    const next = allowedView(context, asked);
    if (hrefOf(next) !== hrefOf(asked)) return trail.go(hrefOf(next), { replace: true, spot });
    const before = view;
    const isOther = !screen || !isSame(before, next);
    view = next;
    search.value = view.text;
    placeSearch();
    if (isOther) openScreen(spot, isBack);
    else screen?.show(view);
    room.onchange();
    pane.draw();
    if (view.seen) {
      if (viewer.id !== view.seen) viewer.show(view.seen);
      return;
    }
    if (viewer.id !== null) viewer.close();
    // Chiusa l'anteprima si riprende da dove si è arrivati sfogliando; se quel file non c'è più, da quello che ne ha preso il posto.
    if (before.seen && !isOther) screen?.focus(screen.find(before.seen) ? before.seen : '');
  }

  // Chiudendosi, una finestra e un menu rendono il fuoco a chi l'aveva. Se intanto se n'è andato, perché un altro l'ha eliminato, si riprende dall'elenco.
  const recover = () => {
    if (document.activeElement !== document.body || isAway()) return;
    if (shelf) shelf.listing.settle();
    else document.querySelector('h1')?.focus({ preventScroll: true });
  };
  for (const type of ['close', 'toggle']) document.addEventListener(type, () => setTimeout(recover), { capture: true, signal });

  attachDrag(desk, { view: () => view, screen: () => screen, main, expand: pane.expand, isAway });
  library.on(write, signal);
  desk.onrights(() => {
    const next = allowedView(context, view);
    if (hrefOf(next) !== hrefOf(view)) trail.go(hrefOf(next), { replace: true, spot: trail.spot });
    write();
  }, signal);
  narrow.addEventListener('change', () => {
    placeSearch();
    screen?.show(view);
  }, { signal });
  signal.addEventListener('abort', () => screen?.close());
  page.onroute(moved);
  moved(page.params, page.query);
}
