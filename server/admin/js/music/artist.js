import { h } from '../dom.js';
import { counted, total } from '../format.js';
import { albumFacts } from './album.js';
import { albumCover, artistCover } from './covers.js';
import { albumId, discography, durationOf, firstCover, sum } from './groups.js';
import { hero } from './hero.js';
import { collectionGroups, grouped } from './menus.js';
import { albumLink, leadKey, leadName } from './names.js';
import { plainRow, rowsOf } from './rows.js';
import { openTable } from './table.js';
import { TrackSet, artistTracks } from './tracks.js';

// Un artista: i suoi album dal più recente, e poi i brani che non hanno un album.

/** @param {import('./desk.js').Desk} desk @param {import('./desk.js').Opening} opening @returns {import('./desk.js').Screen} */
export function openArtist(desk, { view, room, signal }) {
  const name = leadName(view.artist ?? '');
  const set = desk.list(`artista ${leadKey(name)}`, () => new TrackSet((gone) => artistTracks(name, gone)));
  /** Si rifà solo quando arrivano altri brani. @type {{ from: unknown, found: ReturnType<typeof discography> }} */
  let made = { from: null, found: discography([]) };
  const now = () => {
    if (made.from !== set.items) made = { from: set.items, found: discography(set.items) };
    return made.found;
  };
  const listing = () => ({ origin: `artista/${leadKey(name)}`, tracks: now().tracks });
  const table = openTable(desk, { label: 'Brani', look: { artist: name, isNumbered: true }, room, signal, listing });
  const element = h('div', {}, h('div', { class: 'music-bar' }, h('div'), table.bar), table.element);

  /** La testata di un album porta alla sua pagina; il primo brano dice di quale gruppo si tratta, se è un'antologia. */
  const headOf = (/** @type {import('./groups.js').Group} */ album) => ({
    text: JSON.stringify([album.album, album.year, album.track_count, album.duration, album.cover_file_id]),
    content: () => h('a', { href: albumLink(album, album.tracks[0].id), class: 'album-head' }, albumCover(album),
      h('span', { class: 'album-head-text' }, h('span', { class: 'album-head-title', title: album.album, dir: 'auto' }, album.album), h('span', { class: 'album-head-about' }, albumFacts(album)))),
  });

  function draw() {
    const { albums, loose } = now();
    const others = {
      id: '', rows: rowsOf(loose, (track) => ({ ...plainRow(track), hasCover: true })),
      head: albums.length ? { text: 'altri', content: () => h('span', { class: 'disc' }, 'Altri brani') } : undefined,
    };
    table.draw({
      parts: [...albums.map((album) => ({ id: albumId(album), rows: rowsOf(album.tracks, plainRow), head: headOf(album) })), ...(loose.length ? [others] : [])],
      ready: set.ready, error: set.error, retry() {
        set.error = null;
        draw();
        void set.read();
      },
      blank: () => ({ title: 'Nessun brano di questo artista', text: 'Sono stati eliminati, o non li puoi più vedere.' }),
    });
    room.onchange();
  }
  set.onchange = draw;
  signal.addEventListener('abort', () => set.leave());

  return {
    element, draw, refresh: () => set.read(), table, fields: [table.field],
    heading() {
      const { albums, tracks } = now();
      const seconds = sum(tracks, durationOf);
      const facts = [albums.length > 0 && counted(albums.length, 'album', 'album'), counted(tracks.length, 'brano', 'brani'), seconds > 0 && total(seconds)].filter(Boolean).join(' · ');
      const cover = firstCover(tracks) ?? desk.library.artists?.find(({ artist }) => leadKey(artist) === leadKey(name))?.cover_file_id ?? null;
      return hero(desk, {
        title: name, path: [[desk.href({ place: 'home' }), 'Musica'], [desk.href({ place: 'artists' }), 'Artisti']], facts: [facts, set.ready], canPlay: tracks.length > 0,
        face: cover, cover: () => artistCover({ cover_file_id: cover }, 'large'), lines: [tracks.length ? facts : !set.ready && '\u00a0'], source: listing, menu: () => grouped(...collectionGroups(desk, listing)),
      });
    },
    get isReady() {
      return set.ready;
    },
  };
}
