import { usable } from '../archive.js';
import { textButton } from '../controls.js';
import { h, swap } from '../dom.js';
import { number } from '../format.js';
import { icon } from '../icons.js';
import { albumsOf } from './groups.js';
import { newPlaylist } from './playlist-dialogs.js';
import { plainRow } from './rows.js';
import { blank, say } from './states.js';
import { openTable } from './table.js';
import { albumTiles, fill, strip } from './tiles.js';

// L'ingresso: dove andare, e ciò che è arrivato da poco.

/** @typedef {import('./desk.js').Desk} Desk */

/** Quanti album e quanti brani recenti si vedono qui; gli altri sono dietro «Mostra tutti». */
const [ALBUMS, TRACKS] = [20, 8];

/** Il titolo di una parte di pagina, con dove trovare il resto. */
export const partTitle = (/** @type {string} */ title, /** @type {import('../dom.js').Child[]} */ ...rest) => h('header', { class: 'music-title' }, h('h2', {}, title), ...rest);
const everything = (/** @type {string} */ title) => h('a', { class: 'music-all', 'aria-label': `Mostra tutti: ${title}` }, 'Mostra tutti');

/** «Nuova playlist», e poi la apre. */
export const creates = (/** @type {Desk} */ desk, /** @type {string} */ kind = '') => textButton({ icon: 'plus', label: 'Nuova playlist', id: 'nuova-playlist', class: kind, onclick: () => void create(desk) });
export async function create(/** @type {Desk} */ { context, library, page }) {
  const made = await newPlaylist(context, { names: library.playlists?.map(({ name }) => name) });
  if (made) page.go(`#/musica/playlist/${made.id}`);
}

/** Non c'è nessun brano: con un filtro forse ce ne sono altrove. @returns {import('./states.js').Blank} */
export function noTracks(/** @type {Desk} */ { context, library }, /** @type {import('./desk.js').Room} */ room) {
  const klass = context.classes.find(({ id }) => id === library.classId);
  if (klass) return { title: `Nessun brano in “${klass.name}”`, text: 'Stai vedendo solo questa classe.', action: { label: 'Mostra tutte le classi', run: () => room.change({ classId: '' }) } };
  return {
    title: 'Ancora niente musica', text: 'I file audio dell\'archivio compaiono qui, con album, artisti e copertine.',
    action: usable(context, 'files').length ? { label: 'Carica dei file', run: () => context.uploads.pick({ folderId: null }) } : undefined,
  };
}

/** @param {Desk} desk @param {import('./desk.js').Opening} opening @returns {import('./desk.js').Screen} */
export function openHome(desk, { room, signal }) {
  const { library } = desk;
  const ways = h('ul', { class: 'music-ways' });
  const albumList = h('ul', { class: 'album-strip', 'aria-label': 'Aggiunti di recente' });
  const albums = albumTiles(desk, { room, signal, area: albumList });
  const [allAlbums, allTracks] = [everything('Aggiunti di recente'), everything('Ultimi brani')];
  const sides = strip('Aggiunti di recente', albumList, signal);
  const albumPart = h('section', { class: 'home-part' }, partTitle('Aggiunti di recente', sides.buttons, allAlbums), albumList);
  const table = openTable(desk, { label: 'Ultimi brani', look: { hasAlbum: true }, room, signal, waiting: TRACKS, listing: () => ({ origin: 'recenti', tracks: library.recent ?? [] }) });
  const bar = h('div', { class: 'music-bar' }, partTitle('Ultimi brani', allTracks), table.bar);
  const trackPart = h('section', { class: 'home-part' }, bar, table.element);
  const state = h('div');
  const element = h('div', {}, ways, albumPart, trackPart, state);

  /** Ci sono da subito, anche senza sapere quanto contengono. */
  function drawWays() {
    const { playlists, albums: every, artists, count } = library;
    const way = (/** @type {import('./address.js').Place} */ place, /** @type {string} */ label, /** @type {string} */ mark, /** @type {number | null | undefined} */ many) =>
      h('li', {}, h('a', { href: desk.href({ place }), id: `vai-${place}` }, icon(mark), h('span', { class: 'way-name' }, label), many != null && h('span', { class: 'number' }, number(many))));
    swap(ways, way('playlists', 'Playlist', 'playlist', playlists?.length), way('albums', 'Album', 'album', every?.length), way('artists', 'Artisti', 'artist', artists?.length), way('songs', 'Brani', 'audio', count));
  }

  function draw() {
    const { everyAlbum, playlists, classId } = library;
    // Senza brani conta se ci sono delle playlist: finché non si sa si aspetta, o si vedrebbe un lampo di pagina vuota.
    const isKnown = library.recent?.length || playlists || library.errorOf('playlists');
    const recent = isKnown ? library.recent : null;
    const isEmpty = recent?.length === 0;
    const isBare = isEmpty && !classId && playlists?.length === 0;
    ways.hidden = isBare;
    drawWays();
    allAlbums.setAttribute('href', desk.href({ place: 'albums' }));
    allTracks.setAttribute('href', desk.href({ place: 'songs', sort: 'recent' }));

    const error = library.errorOf('recent');
    // Finché non si sanno tutti gli album non si sa di quale fa parte un brano: intanto le copertine sono grigie.
    const known = recent && everyAlbum ? albumsOf(recent, everyAlbum).slice(0, ALBUMS) : null;
    albumPart.hidden = !!error || isEmpty || known?.length === 0;
    if (!albumPart.hidden) fill(albums, albumList, known, 'album', 6);
    sides.update();
    bar.hidden = !!error || isEmpty;
    table.draw({ parts: [{ id: 'recenti', rows: (recent ?? []).slice(0, TRACKS).map(plainRow) }], ready: !!recent, error });
    // Senza brani ma con delle playlist non c'è altro da dire: le quattro voci dicono già tutto.
    const nothing = isEmpty && (isBare || classId) ? noTracks(desk, room) : null;
    say(state, nothing ? JSON.stringify([nothing.title, nothing.action?.label]) : '', () => blank(/** @type {import('./states.js').Blank} */ (nothing)));
    room.onchange();
  }

  return {
    element, draw, table, fields: [albums, table.field],
    heading: () => ({ title: 'Musica', path: [], offer: !!library.recent, actions: () => [library.recent && creates(desk)] }),
    get isReady() {
      return library.recent !== null && library.everyAlbum !== null;
    },
  };
}
