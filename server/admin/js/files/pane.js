import { iconButton, popup } from '../controls.js';
import { h, swap } from '../dom.js';
import { ROOT, pathOf } from '../folders.js';
import { bytes } from '../format.js';
import { icon } from '../icons.js';
import { paneGroup, paneLink, tile } from '../parts.js';
import { hrefOf } from './address.js';
import { HOME, LOOSE, RECENT, TRASH } from './shelves.js';
import { UNPLACED } from './words.js';

// Il riquadro accanto al menu: tutto l'archivio a un clic. Su uno schermo stretto si apre con il pulsante accanto al titolo.

/** Quanto spazio deve restare prima di farlo notare. */
const TIGHT = .9;

/**
 * @param {import('./desk.js').Desk} desk
 * @param {{ view: () => import('./address.js').View, search: HTMLElement }} options `search`: dove sta il campo di ricerca
 */
export function openPane({ page, context, library, actions }, { view, search }) {
  const { prefs, me } = context;
  const kept = prefs.get('fileBranches', /** @type {string[]} */ ([]));
  /** I rami aperti, ricordati per identificativo. */
  const open = new Set(Array.isArray(kept) ? kept : []);
  const [places, classes, tree, below] = Array.from({ length: 4 }, () => h('div', { class: 'pane-part' }));

  function toggle(/** @type {string} */ id, isOpen = !open.has(id)) {
    open[isOpen ? 'add' : 'delete'](id);
    // Le cartelle eliminate non restano in memoria per sempre.
    if (library.ready) for (const old of open) if (!library.find(old)) open.delete(old);
    prefs.set('fileBranches', [...open]);
    draw();
  }

  const link = (/** @type {import('./address.js').Place} */ place, /** @type {string} */ label, /** @type {string} */ mark, /** @type {number} */ count = 0) =>
    paneLink({ href: hrefOf({ place }), id: `riquadro-${place}`, label, mark, count, current: view().place === place && view().id === null });

  function classLink(/** @type {import('../parts.js').Class} */ klass) {
    const { id, name, description, scope } = klass;
    const element = paneLink({ href: hrefOf({ place: 'class', id }), id: `riquadro-${id}`, label: name, mark: tile(klass), count: library.summary?.by_class[id], current: view().place === 'class' && view().id === id });
    if (description) element.title = description;
    if (scope === 'personal') element.querySelector('.pane-label').after(h('span', { class: 'class-lock', title: 'Personale' }, icon('lock'), h('span', { class: 'hidden-text' }, 'personale')));
    return element;
  }

  const add = () => iconButton({ icon: 'folder-plus', label: 'Nuova cartella', id: 'nuova-cartella', onclick: () => void actions.newFolder(view().place === 'folder' ? view().id : null) });
  /** Un ramo, con quelli che contiene se è aperto. @returns {HTMLElement[]} */
  const branch = (/** @type {string | null} */ parent, /** @type {number} */ depth) => library.inside(parent).flatMap((folder) => {
    const { id, name, file_count: count } = folder;
    const hasInner = library.inside(id).length > 0;
    const isOpen = open.has(id);
    const element = paneLink({ href: hrefOf({ place: 'folder', id }), id: `riquadro-${id}`, label: name, mark: 'files', count, current: view().place === 'folder' && view().id === id });
    element.title = name;
    element.dataset['folder'] = id;
    const twist = hasInner && iconButton({
      icon: isOpen ? 'down' : 'right', id: `ramo-${id}`, label: `${isOpen ? 'Chiudi' : 'Apri'} ${name}`, class: 'branch-toggle', 'aria-expanded': String(isOpen), onclick: () => toggle(id),
    });
    return [h('li', { class: 'branch', style: { '--n': String(depth) } }, twist, element), ...(hasInner && isOpen ? branch(id, depth + 1) : [])];
  });

  /** Ciò che si legge adesso in ogni parte: riscriverla uguale farebbe perdere il fuoco, o il trascinamento. @type {Map<Element, string>} */
  const said = new Map();
  const say = (/** @type {HTMLElement} */ place, /** @type {unknown} */ data, /** @type {() => import('../dom.js').Child} */ content) => {
    const text = JSON.stringify([data, view().place, view().id]);
    if (said.get(place) === text) return;
    said.set(place, text);
    swap(place, content());
  };

  /** Il percorso della cartella aperta: i rami che ci portano si aprono arrivandoci, o quando si viene a sapere dove sta. Chiusi a mano restano chiusi. */
  let shown = '';
  function reveal() {
    const path = view().place === 'folder' ? pathOf(library.folders, view().id).map(({ id }) => id) : [];
    if (path.join() === shown) return;
    shown = path.join();
    const above = path.slice(0, -1).filter((id) => !open.has(id));
    for (const id of above) open.add(id);
    if (above.length) prefs.set('fileBranches', [...open]);
  }

  function draw() {
    const { summary } = library;
    reveal();
    say(places, [summary?.unplaced, summary?.unclassified], () => [
      link('home', HOME, 'files'), link('unplaced', UNPLACED, 'inbox', summary?.unplaced), !!summary?.unclassified && link('unclassified', LOOSE, 'tag', summary.unclassified), link('recent', RECENT, 'clock'),
    ]);
    const own = context.classes.filter(({ area }) => area === 'files');
    say(classes, [own, summary?.by_class], () => own.length > 0 && paneGroup('Classi', null, own.map(classLink)));
    say(tree, [library.folders, [...open]], () => paneGroup('Cartelle', add(), link('folder', ROOT, 'files'), h('ul', {}, branch(null, 1))));
    const { used_bytes: used, quota_bytes: quota } = me;
    const share = quota ? Math.min(1, used / quota) : 0;
    say(below, [library.hasTrash, summary?.trash, used, quota], () => [
      library.hasTrash && link('trash', TRASH, 'trash', summary?.trash),
      h('div', { class: 'space', 'data-tight': share >= TIGHT ? 'true' : null }, quota !== null && h('div', { class: 'space-bar', 'aria-hidden': true }, h('i', { style: { '--w': `${Math.round(share * 1000) / 10}%` } })),
        h('p', {}, quota === null ? `${bytes(used)} usati` : `${bytes(used)} usati di ${bytes(quota)}`)),
    ]);
  }

  /** Su e giù tra le voci; a destra si apre un ramo, a sinistra si chiude. */
  function press(/** @type {KeyboardEvent} */ event) {
    const now = /** @type {HTMLElement} */ (/** @type {HTMLElement} */ (event.target).closest('.pane-link'));
    if (!now || event.metaKey || event.ctrlKey || event.altKey) return;
    const links = /** @type {HTMLElement[]} */ ([...places.parentElement?.querySelectorAll('.pane-link') ?? []]);
    const at = links.indexOf(now);
    const id = now.dataset['folder'];
    const hasInner = id !== undefined && library.inside(id).length > 0;
    let next;
    if (event.key === 'ArrowDown') next = links[at + 1];
    else if (event.key === 'ArrowUp') next = links[at - 1];
    else if (event.key === 'ArrowRight' && hasInner) {
      if (open.has(id)) next = links[at + 1];
      else toggle(id, true);
    } else if (event.key === 'ArrowLeft' && id !== undefined) {
      if (hasInner && open.has(id)) toggle(id, false);
      else next = links.find((one) => one.dataset['folder'] === library.find(id)?.parent_id) ?? document.getElementById('riquadro-folder');
    } else return;
    event.preventDefault();
    next?.focus();
  }

  /** Il tasto destro su una cartella dell'albero apre lo stesso menu dell'elenco. */
  function choose(/** @type {MouseEvent} */ event) {
    const now = /** @type {HTMLElement | null} */ (/** @type {Element} */ (event.target).closest('[data-folder]'));
    const folder = library.find(now?.dataset['folder'] ?? null);
    if (!now || !folder) return;
    event.preventDefault();
    popup(now, actions.folderMenu(folder), { label: `Azioni per ${folder.name}`, at: { x: event.clientX, y: event.clientY } });
  }

  page.pane('Cartelle e classi', search, places, classes, tree, below);
  places.parentElement?.addEventListener('keydown', press, { signal: page.signal });
  places.parentElement?.addEventListener('contextmenu', choose, { signal: page.signal });
  library.on(draw, page.signal);
  page.onrights(draw);
  context.onspace(draw, page.signal);
  draw();
  return {
    draw,
    /** Restandoci sopra con qualcosa in mano un ramo chiuso si apre. */
    expand(/** @type {string} */ id) {
      if (library.inside(id).length && !open.has(id)) toggle(id, true);
    },
  };
}
