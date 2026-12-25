import { h } from '../dom.js';
import { partTitle } from './home.js';
import { matches } from './order.js';
import { plainRow, rowsOf } from './rows.js';
import { blank, say } from './states.js';
import { openTable } from './table.js';
import { Tracks } from './tracks.js';
import { albumTiles, artistTiles, fill, playlistTiles, strip } from './tiles.js';

// Cercare in tutta la musica: playlist, artisti e album tra quelli che si sanno già, i brani li cerca il server.

/** Quanti se ne mostrano: di più vuol dire che servono altre parole. */
const [ARTISTS, ALBUMS] = [12, 30];

/** @param {import('./desk.js').Desk} desk @param {import('./desk.js').Opening} opening @returns {import('./desk.js').Screen} */
export function openSearch(desk, { words: first, rows, room, signal }) {
  const { library } = desk;
  /** Una parte con i suoi risultati; in una striscia, con i pulsanti per scorrerla. */
  function part(/** @type {string} */ title, /** @type {string} */ kind, /** @type {typeof albumTiles | typeof artistTiles | typeof playlistTiles} */ make, isStrip = true) {
    const list = h('ul', { class: kind, 'aria-label': title });
    const sides = isStrip ? strip(title, list, signal) : null;
    const field = /** @type {import('./field.js').Field<any>} */ (make(desk, { room, signal, area: list }));
    return { field, list, sides, element: h('section', { class: 'home-part' }, partTitle(title, sides?.buttons), list) };
  }
  const playlists = part('Playlist', 'playlist-grid', playlistTiles, false);
  const artists = part('Artisti', 'artist-strip', artistTiles);
  const albums = part('Album', 'album-strip', albumTiles);

  /** Le parole a cui rispondono i brani che si vedono: quelli di prima restano finché non arrivano i nuovi. */
  let [asked, shown] = ['', ''];
  /** @type {Tracks | null} */
  let tracks = null;
  /** @type {Tracks | null} */
  let old = null;
  let isMoved = false;
  const table = openTable(desk, { label: 'Brani', look: { hasAlbum: true }, room, signal, listing: () => (shownTracks() ?? /** @type {Tracks} */ (tracks)).listing('cerca'), all: async () => shownTracks()?.all() });
  const bar = h('div', { class: 'music-bar' }, partTitle('Brani'), table.bar);
  const trackPart = h('section', { class: 'home-part' }, bar, table.element);
  const state = h('div');
  const element = h('div', { class: 'music-found' }, playlists.element, artists.element, albums.element, trackPart, state);
  const shownTracks = () => (tracks?.ready || tracks?.error || !old ? tracks : old);

  /** Cambia ciò che si chiede. */
  function ask(/** @type {string} */ words) {
    const { classId } = library;
    if (tracks?.ready) old = tracks;
    // Di un'altra classe non deve restare nulla sotto gli occhi.
    if (old && old.classId !== classId) old = null;
    tracks?.leave();
    [asked, isMoved] = [words, tracks !== null];
    tracks = desk.list(`cerca ${classId} ${words}`, () => new Tracks({ words, classId, sort: 'title' }));
    tracks.onchange = draw;
  }

  function draw() {
    if (!tracks) return;
    const now = /** @type {Tracks} */ (shownTracks());
    if (now === tracks) [old, shown] = [null, asked];
    // Tutte le parti rispondono alle stesse parole.
    const words = shown || asked;
    const found = {
      playlists: library.classId ? [] : (library.playlists ?? []).filter(({ name }) => matches(words, name)),
      artists: (library.artists ?? []).filter(({ artist }) => matches(words, artist)).slice(0, ARTISTS),
      albums: (library.albums ?? []).filter(({ album, artist }) => matches(words, album, artist)).slice(0, ALBUMS),
    };
    const groups = /** @type {const} */ ([[playlists, found.playlists, 'playlist'], [artists, found.artists, 'artist'], [albums, found.albums, 'album']]);
    for (const [{ field, list, sides, element: section }, items, kind] of groups) {
      section.hidden = !items.length;
      fill(field, list, items, kind, 0);
      sides?.update();
    }
    const isNothing = now.ready && !now.items.length && !found.playlists.length && !found.artists.length && !found.albums.length;
    trackPart.hidden = now.ready && !now.items.length;
    table.draw({
      parts: [{ id: 'cerca', rows: rowsOf(now.items, plainRow) }], ready: now.ready, error: now.error, retry, stuck: now.stuck, more: now.hasMore ? () => void now.more() : null,
      isStale: now !== tracks, isNew: isMoved && now === tracks,
    });
    if (now === tracks) isMoved = false;
    say(state, isNothing ? words : '', () => blank({ title: `Nessun risultato per “${words}”` }));
    room.onchange();
  }
  /** La prima volta arrivano anche le righe che servono per ritrovarsi dove si era. */
  let count = rows;
  function refresh() {
    const reading = tracks?.read(count);
    count = 0;
    return reading;
  }
  function retry() {
    if (tracks) tracks.error = null;
    draw();
    void refresh();
  }
  signal.addEventListener('abort', () => tracks?.leave());
  ask(first);

  return {
    element, draw, refresh, table, fields: [playlists.field, artists.field, albums.field, table.field],
    show: (_, words) => {
      if (words !== asked || tracks?.classId !== library.classId) {
        ask(words);
        void refresh();
      }
      draw();
    },
    heading: () => ({ title: 'Risultati', path: [[desk.href({ place: 'home' }), 'Musica']] }),
    get isReady() {
      return !!tracks?.ready && library.albums !== null;
    },
    get rows() {
      return tracks?.items.length ?? 0;
    },
  };
}
