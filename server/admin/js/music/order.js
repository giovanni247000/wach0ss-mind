import { compare } from '../format.js';
import { albumOf, artistOf } from './groups.js';
import { key, titleOf } from './names.js';

// Cercare e ordinare ciò che è già arrivato, come farebbe il server.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('./groups.js').Album} Album */
/** @typedef {'title' | 'artist' | 'album' | 'recent'} TrackSort */
/** @typedef {'title' | 'artist' | 'year'} AlbumSort */

/** @type {Record<TrackSort, string>} */
export const TRACK_SORTS = { title: 'Titolo', artist: 'Artista', album: 'Album', recent: 'Aggiunti di recente' };
/** @type {Record<AlbumSort, string>} */
export const ALBUM_SORTS = { title: 'Titolo', artist: 'Artista', year: 'Anno' };

/** Vero se ci sono tutte le parole, in qualunque ordine e in qualunque campo. */
export function matches(/** @type {string} */ words, /** @type {(string | null | undefined)[]} */ ...fields) {
  const text = key(fields.filter((field) => field != null).join(' '));
  return key(words).split(' ').every((word) => text.includes(word));
}

/** Come la prepara il server, che poi confronta lettera per lettera: davanti a ogni numero c'è quante cifre ha, così «Brano 2» viene prima di «Brano 10». */
const sortKey = (/** @type {string | null} */ text) => (text ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim()
  .replace(/(0*)(\d+)/g, (_, zeros, digits) => `${digits.length < 9 ? digits.length : `9${String(Math.min(digits.length, 99)).padStart(2, '0')}`}${digits}${'\u0001'.repeat(zeros.length)}`);
/** L'album, il disco e il numero, il titolo. Il numero che manca viene prima. */
const placeOf = (/** @type {Item} */ track) => [sortKey(albumOf(track)), (track.media?.disc ?? 1) * 1e5 + (track.media?.track ?? 0), sortKey(titleOf(track))];

/** Un elenco già in memoria, nell'ordine che gli darebbe il server. @param {Item[]} tracks @param {TrackSort} sort */
export function ordered(tracks, sort) {
  if (sort === 'recent') return tracks.toSorted((a, b) => b.created_at - a.created_at);
  // Le chiavi si preparano una volta sola: per cinquemila brani si confrontano sessantamila volte.
  const keys = new Map(tracks.map((track) => [track, [...(sort === 'title' ? [sortKey(titleOf(track))] : sort === 'artist' ? [sortKey(artistOf(track)), ...placeOf(track)] : placeOf(track)), track.id]]));
  return tracks.toSorted((a, b) => {
    const [mine, other] = [keys.get(a) ?? [], keys.get(b) ?? []];
    const at = mine.findIndex((value, i) => value !== other[i]);
    return at < 0 ? 0 : mine[at] < other[at] ? -1 : 1;
  });
}

/** Per anno: dal più recente, e in fondo chi non ce l'ha. @param {Album[]} albums @param {AlbumSort} sort */
export function orderedAlbums(albums, sort) {
  const byTitle = (/** @type {Album} */ a, /** @type {Album} */ b) => compare(a.album, b.album);
  const byArtist = (/** @type {Album} */ a, /** @type {Album} */ b) => compare(a.artist ?? 'Artisti vari', b.artist ?? 'Artisti vari');
  const orders = {
    title: (/** @type {Album} */ a, /** @type {Album} */ b) => byTitle(a, b) || byArtist(a, b),
    artist: (/** @type {Album} */ a, /** @type {Album} */ b) => byArtist(a, b) || byTitle(a, b),
    year: (/** @type {Album} */ a, /** @type {Album} */ b) => (b.year ?? -Infinity) - (a.year ?? -Infinity) || byTitle(a, b),
  };
  return albums.toSorted(orders[sort]);
}

/** Sotto quale lettera sta un nome: numeri e simboli insieme, in fondo. */
export function initialOf(/** @type {string} */ name) {
  const [first = ''] = key(name).toUpperCase();
  return /\p{L}/u.test(first) ? first : '#';
}
