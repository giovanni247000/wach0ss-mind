import { iconButton, moreButton } from '../controls.js';
import { h } from '../dom.js';
import { counted, total } from '../format.js';
import { icon } from '../icons.js';
import { albumCover, artistCover, playlistCover } from './covers.js';
import { Field } from './field.js';
import { albumId } from './groups.js';
import { collectionGroups, grouped, playlistEntries } from './menus.js';
import { albumLink, artistLink, leadKey } from './names.js';

// Album, artisti e playlist: in una griglia, o in una striscia che scorre di lato.

/** @typedef {import('./desk.js').Desk} Desk */
/** @typedef {import('./groups.js').Album} Album */
/** @typedef {import('./groups.js').Artist} Artist */
/** @typedef {import('./edits.js').Playlist} Playlist */
/** @typedef {{ room: import('./desk.js').Room, signal: AbortSignal, area: HTMLElement }} Options `area`: ciò che contiene le voci, o i gruppi */

/** Quanti riquadri si disegnano alla volta. */
const PORTION = 120;

export const artistName = (/** @type {Pick<Album, 'artist'>} */ { artist }) => artist ?? 'Artisti vari';
/** «12 brani · 48 min»; senza durata se non si sa. */
export const amount = (/** @type {{ track_count: number, duration: number }} */ { track_count: count, duration }) =>
  [counted(count, 'brano', 'brani'), duration > 0 && total(duration)].filter(Boolean).join(' · ');
/** «2 album · 14 brani». */
export const artistAmount = (/** @type {Artist} */ { album_count: albums, track_count: tracks }) =>
  [albums > 0 && counted(albums, 'album', 'album'), counted(tracks, 'brano', 'brani')].filter(Boolean).join(' · ');

/** @param {{ id: string, kind: string, href: string, name: string, label: string, menu: () => import('../controls.js').Item[] }} options @param {import('../dom.js').Child[]} children ciò che sta nel collegamento */
const tileOf = ({ id, kind, href, name, label, menu }, ...children) => h('li', { class: kind, 'data-id': id, draggable: 'true' },
  h('a', { href, class: 'tile-link', 'aria-label': label, draggable: 'false', tabIndex: -1 }, ...children), moreButton(menu, `Azioni per ${name}`));
const text = (/** @type {string} */ kind, /** @type {string} */ words, /** @type {import('../dom.js').Child} */ more = null) => h('span', { class: kind, title: words, dir: 'auto' }, words, more);

/** @returns {Field<Album>} */
export const albumTiles = (/** @type {Desk} */ desk, /** @type {Options} */ { room, signal, area }) => new Field({
  area, scroller: room.scroller, signal, isGrid: true, most: PORTION, main: '.tile-link', idOf: (album) => `album ${albumId(album)}`,
  words: ({ album, artist, cover_file_id: cover }) => ({ album, artist, cover }),
  build(album) {
    const [name, artist] = [album.album, artistName(album)];
    const menu = () => grouped(...collectionGroups(desk, desk.albumSource(album)));
    return tileOf({ id: `album ${albumId(album)}`, kind: 'album', href: albumLink(album), name, label: `${name}, ${artist}`, menu }, albumCover(album), text('album-title', name), text('album-artist', artist));
  },
  menu: (album) => grouped(...collectionGroups(desk, desk.albumSource(album))),
  grab: (album) => ({ label: album.album, icon: 'album', source: desk.albumSource(album) }),
});

/** @returns {Field<Artist>} */
export const artistTiles = (/** @type {Desk} */ desk, /** @type {Options} */ { room, signal, area }) => new Field({
  area, scroller: room.scroller, signal, isGrid: true, main: '.tile-link', idOf: ({ artist }) => `artista ${leadKey(artist)}`,
  words: (artist) => artist,
  build(artist) {
    const [name, about] = [artist.artist, artistAmount(artist)];
    const menu = () => grouped(...collectionGroups(desk, desk.artistSource(name)));
    return tileOf({ id: `artista ${leadKey(name)}`, kind: 'artist', href: artistLink(name), name, label: `${name}, ${about}`, menu }, artistCover(artist), h('span', { class: 'artist-text' }, text('artist-name', name), h('span', { class: 'artist-about' }, about)));
  },
  menu: ({ artist }) => grouped(...collectionGroups(desk, desk.artistSource(artist))),
  grab: ({ artist }) => ({ label: artist, icon: 'artist', source: desk.artistSource(artist) }),
});

export const ownerName = (/** @type {Desk} */ { person }, /** @type {Playlist} */ { owner_id: id }) => person(id)?.display_name ?? 'Utente eliminato';
/** @returns {Field<Playlist>} */
export const playlistTiles = (/** @type {Desk} */ desk, /** @type {Options} */ { room, signal, area }) => new Field({
  area, scroller: room.scroller, signal, isGrid: true, main: '.tile-link', idOf: ({ id }) => `playlist ${id}`,
  words: (playlist) => ({ ...playlist, owner: playlist.owner_id === desk.context.me.id ? '' : ownerName(desk, playlist) }),
  build(playlist, { owner }) {
    const { id, name, shared, can_edit: canEdit } = playlist;
    const about = [owner, amount(playlist)].filter(Boolean).join(' · ');
    const sign = shared && h('span', { class: 'playlist-shared', title: 'Condivisa con tutti' }, icon('people'));
    const label = `${name}, ${about}${shared ? ', Condivisa con tutti' : ''}`;
    const element = tileOf({ id: `playlist ${id}`, kind: 'playlist', href: `#/musica/playlist/${id}`, name, label, menu: () => playlistEntries(desk, playlist) }, playlistCover(playlist),
      h('span', { class: 'playlist-text' }, h('span', { class: 'playlist-line' }, text('playlist-name', name), sign), h('span', { class: 'playlist-about', title: about }, about)));
    // Ci si possono lasciare sopra dei brani.
    if (canEdit) element.dataset['playlist'] = id;
    return element;
  },
  menu: (playlist) => playlistEntries(desk, playlist),
  grab: (playlist) => ({ label: playlist.name, icon: 'playlist', source: desk.playlistSource(playlist) }),
});

/**
 * Finché le voci non si sanno ne tengono il posto altrettante grigie.
 * @template T @param {Field<T>} field @param {HTMLElement} box @param {T[] | null} items @param {'album' | 'artist' | 'playlist'} kind @param {number} count
 */
export function fill(field, box, items, kind, count) {
  const grey = box.querySelectorAll('.music-grey');
  if (items) {
    for (const old of grey) old.remove();
    field.draw([{ box, items }]);
  } else if (!grey.length) {
    field.draw([{ box, items: [] }]);
    box.append(...Array.from({ length: count }, () => h('li', { class: `${kind} music-grey`, 'aria-hidden': true }, h('i'), h('i'), h('i'))));
    box.hidden = false;
  }
  box.setAttribute('aria-busy', String(!items));
}

/** Una striscia che scorre di lato: con il mouse servono due pulsanti. @param {string} label @param {HTMLElement} list @param {AbortSignal} signal */
export function strip(label, list, signal) {
  const go = (/** @type {number} */ side) => list.scrollBy({ left: side * list.clientWidth * .8, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  const [back, forth] = [iconButton({ icon: 'left', label: `${label}: indietro`, onclick: () => go(-1) }), iconButton({ icon: 'right', label: `${label}: avanti`, onclick: () => go(1) })];
  const buttons = h('span', { class: 'strip-buttons' }, back, forth);
  /** Con `disabled` chi arriva in fondo premendolo da tastiera perderebbe il fuoco. */
  const bar = (/** @type {Element} */ button, /** @type {boolean} */ isBarred) => (isBarred ? button.setAttribute('aria-disabled', 'true') : button.removeAttribute('aria-disabled'));
  function update() {
    const room = list.scrollWidth - list.clientWidth;
    buttons.hidden = room < 2;
    bar(back, list.scrollLeft < 2);
    bar(forth, list.scrollLeft > room - 2);
  }
  list.addEventListener('scroll', update, { passive: true, signal });
  addEventListener('resize', update, { signal });
  return { buttons, update };
}
