import { iconButton, popup } from '../controls.js';
import { h, swap } from '../dom.js';
import { icon } from '../icons.js';
import { paneGroup, paneLink } from '../parts.js';
import { create } from './home.js';
import { playlistEntries } from './menus.js';

// Il riquadro accanto al menu: tutta la musica a un clic, e le playlist su cui lasciare dei brani. Su uno schermo stretto si apre con il pulsante accanto al titolo.

/** @typedef {import('./address.js').Place} Place */
/** @typedef {import('./edits.js').Playlist} Playlist */

/** Le pagine che stanno dentro una voce. @type {Partial<Record<Place, Place>>} */
const INSIDE = { album: 'albums', artist: 'artists' };

/**
 * @param {import('./desk.js').Desk} desk
 * @param {{ view: () => import('./address.js').View, search: HTMLElement }} options `search`: dove sta il campo di ricerca
 */
export function openPane(desk, { view, search }) {
  const { page, context, library } = desk;
  const [places, lists] = [h('div', { class: 'pane-part' }), h('div', { class: 'pane-part' })];

  function link(/** @type {Place} */ place, /** @type {string} */ label, /** @type {string} */ mark, /** @type {number | null | undefined} */ count = 0) {
    const element = paneLink({ href: desk.href({ place }), id: `riquadro-${place}`, label, mark, count, current: view().place === place });
    if (INSIDE[view().place] === place) element.setAttribute('aria-current', 'true');
    return element;
  }
  function playlistLink(/** @type {Playlist} */ { id, name, shared, track_count: count, can_edit: canEdit }) {
    const element = paneLink({ href: `#/musica/playlist/${id}`, id: `riquadro-${id}`, label: name, mark: 'playlist', count, current: view().place === 'playlist' && view().id === id });
    element.title = name;
    element.dataset['list'] = id;
    if (canEdit) element.dataset['playlist'] = id;
    const sign = 'Condivisa con tutti';
    if (shared) element.querySelector('.pane-label').after(h('span', { class: 'playlist-shared', title: sign }, icon('people'), h('span', { class: 'hidden-text' }, sign)));
    return h('li', {}, element);
  }
  /** Ogni volta uno nuovo: rimettendo quello di prima `swap` non saprebbe che aveva il fuoco. */
  const add = () => iconButton({ icon: 'plus', label: 'Nuova playlist', id: 'riquadro-nuova', onclick: () => void create(desk) });

  /** Ciò che si legge adesso in ogni parte: riscriverla uguale farebbe perdere il fuoco, o il trascinamento. @type {Map<Element, string>} */
  const said = new Map();
  function say(/** @type {HTMLElement} */ place, /** @type {unknown} */ data, /** @type {() => import('../dom.js').Child} */ content) {
    const text = JSON.stringify([data, view()]);
    if (said.get(place) === text) return;
    said.set(place, text);
    swap(place, content());
  }
  function draw() {
    const { playlists, albums, artists, count, classId } = library;
    say(places, [playlists?.length, albums?.length, artists?.length, count, classId], () => [
      link('home', 'Musica', 'music'), link('playlists', 'Playlist', 'playlist', playlists?.length),
      link('albums', 'Album', 'album', albums?.length), link('artists', 'Artisti', 'artist', artists?.length), link('songs', 'Brani', 'audio', count),
    ]);
    const isMine = (/** @type {Playlist} */ { owner_id: id }) => id === context.me.id;
    const [mine, others] = [playlists?.filter(isMine) ?? [], playlists?.filter((playlist) => !isMine(playlist)) ?? []];
    say(lists, playlists, () => playlists && [
      paneGroup('Le mie playlist', add(), h('ul', {}, mine.map(playlistLink))), others.length > 0 && paneGroup('Condivise con me', null, h('ul', {}, others.map(playlistLink))),
    ]);
  }

  /** Su e giù tra le voci. */
  function press(/** @type {KeyboardEvent} */ event) {
    const now = /** @type {HTMLElement} */ (event.target).closest('.pane-link');
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!now || !step || event.metaKey || event.ctrlKey || event.altKey) return;
    const links = /** @type {HTMLElement[]} */ ([...places.parentElement?.querySelectorAll('.pane-link') ?? []]);
    event.preventDefault();
    links[links.indexOf(/** @type {HTMLElement} */ (now)) + step]?.focus();
  }
  function choose(/** @type {MouseEvent} */ event) {
    const now = /** @type {HTMLElement | null} */ (/** @type {Element} */ (event.target).closest('[data-list]'));
    const playlist = library.playlists?.find(({ id }) => id === now?.dataset['list']);
    const entries = playlist ? playlistEntries(desk, playlist) : [];
    if (!now || !entries.length) return;
    event.preventDefault();
    popup(now, entries, { label: `Azioni per ${playlist?.name}`, at: { x: event.clientX, y: event.clientY } });
  }

  page.pane('Musica e playlist', search, places, lists);
  places.parentElement?.addEventListener('keydown', press, { signal: page.signal });
  places.parentElement?.addEventListener('contextmenu', choose, { signal: page.signal });
  return { draw };
}
