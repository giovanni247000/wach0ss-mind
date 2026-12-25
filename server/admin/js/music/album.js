import { h } from '../dom.js';
import { counted, total } from '../format.js';
import { albumCover } from './covers.js';
import { albumId, durationOf, firstCover, gather, groups, sum, tracksOf } from './groups.js';
import { hero } from './hero.js';
import { collectionGroups, grouped } from './menus.js';
import { artistLink, key } from './names.js';
import { plainRow } from './rows.js';
import { openTable } from './table.js';
import { TrackSet, namesakes } from './tracks.js';

// Un album: la copertina, chi l'ha fatto, i brani con il loro numero.

/** @typedef {import('./groups.js').Album} Album */

/** «2019 · 12 brani · 48 min». */
export const albumFacts = (/** @type {{ year: number | null, track_count: number, duration: number }} */ { year, track_count: count, duration }) =>
  [year, counted(count, 'brano', 'brani'), duration > 0 && total(duration)].filter(Boolean).join(' · ');

/** @param {import('./desk.js').Desk} desk @param {import('./desk.js').Opening} opening @returns {import('./desk.js').Screen} */
export function openAlbum(desk, { view, room, signal }) {
  const { library } = desk;
  const { album: title, artist, trackId } = view;
  const id = albumId({ album: title, artist });
  const set = desk.list(`album ${key(title)}`, () => new TrackSet((gone) => namesakes(title, gone)));

  /** Ciò che se ne sa dall'elenco: il numero dei brani distingue una raccolta da un album che non dice l'artista. @returns {Album} */
  const known = () => library.everyAlbum?.find((album) => albumId(album) === id) ?? { album: title, artist, year: null, track_count: 0, duration: 0, cover_file_id: null };
  /** @returns {{ album: Album, tracks: import('../archive.js').Item[], isReady: boolean }} */
  function now() {
    const album = known();
    // Senza artista serve il numero dei brani: finché non si sa, si aspetta.
    const isReady = set.ready && (!!artist || !!trackId || library.everyAlbum !== null);
    const tracks = isReady ? tracksOf(album, set.items, trackId) : [];
    if (!tracks.length) return { album, tracks, isReady };
    const found = groups(tracks);
    return { isReady, tracks, album: {
      // Più gruppi insieme sono una raccolta: vale ciò che dice l'elenco.
      ...album, album: found[0].album, artist: found.length === 1 ? found[0].artist : album.artist,
      year: found.reduce((/** @type {number | null} */ last, { year }) => (year !== null && year > (last ?? -Infinity) ? year : last), null),
      track_count: tracks.length, duration: sum(tracks, durationOf), cover_file_id: firstCover(tracks) ?? album.cover_file_id,
    } };
  }

  const look = { isNumbered: true, artist: /** @type {string | null} */ (artist) };
  const listing = () => {
    const { album, tracks } = now();
    return { origin: `album/${albumId(album)}`, tracks };
  };
  const table = openTable(desk, { label: 'Brani', look, room, signal, listing, isAlbum: true, waiting: 6 });
  const element = h('div', {}, h('div', { class: 'music-bar' }, h('div'), table.bar), table.element);

  function draw() {
    const { album, tracks, isReady } = now();
    look.artist = album.artist;
    const discs = gather(tracks, ({ media }) => String(media?.disc ?? 1));
    table.draw({
      parts: discs.map((own) => {
        const disc = `Disco ${own[0].media?.disc ?? 1}`;
        return { id: disc, rows: own.map(plainRow), head: discs.length > 1 ? { text: disc, content: () => h('span', { class: 'disc' }, disc) } : undefined };
      }),
      ready: isReady, error: set.error, retry() {
        set.error = null;
        draw();
        void set.read();
      },
      blank: () => ({ title: 'Questo album non c\'è più', text: 'I suoi brani sono stati eliminati, o non li puoi più vedere.' }),
    });
    room.onchange();
  }
  set.onchange = draw;
  signal.addEventListener('abort', () => set.leave());

  return {
    element, draw, refresh: () => set.read(), table, fields: [table.field],
    heading() {
      const { album, tracks, isReady } = now();
      const { artist: by, cover_file_id: cover } = album;
      const isGone = isReady && !tracks.length;
      const who = by ? h('a', { href: artistLink(by) }, by) : isReady ? 'Artisti vari' : '\u00a0';
      return hero(desk, {
        title: album.album, path: [[desk.href({ place: 'home' }), 'Musica'], [desk.href({ place: 'albums' }), 'Album']], facts: [album, isReady], canPlay: tracks.length > 0,
        face: cover, cover: () => albumCover({ cover_file_id: cover }, 'large'), lines: isGone ? [] : [h('span', { class: 'hero-by' }, who), album.track_count > 0 ? albumFacts(album) : '\u00a0'],
        source: listing, menu: () => grouped(...collectionGroups(desk, listing)),
      });
    },
    get isReady() {
      return now().isReady;
    },
  };
}
