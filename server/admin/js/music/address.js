import { albumLink, artistLink } from './names.js';

// Ogni schermata ha il suo indirizzo: così «indietro», «avanti» e «ricarica» fanno ciò che ci si aspetta.

/** @typedef {import('./order.js').TrackSort} TrackSort */
/** @typedef {'home' | 'search' | 'songs' | 'albums' | 'artists' | 'playlists' | 'album' | 'artist' | 'playlist'} Place */
/**
 * Che cosa si guarda.
 * - `classId`: vuota se si guarda tutto; vale per le schermate che si possono filtrare
 * - `sort`: l'ordine dei brani
 * - `id`: la playlist; `album`, `artist` e `trackId` come in `albumLink`
 * @typedef {{ place: Place, classId: string, sort: TrackSort, id: string, album: string, artist: string | null, trackId: string }} View
 */

/** @type {View} */
const NOTHING = { place: 'home', classId: '', sort: 'title', id: '', album: '', artist: null, trackId: '' };
/** @type {Record<string, Place>} */
const PLACES = { cerca: 'search', brani: 'songs', album: 'albums', artisti: 'artists', playlist: 'playlists' };
/** @type {Partial<Record<Place, string>>} */
const PATHS = Object.fromEntries(Object.entries(PLACES).map(([path, place]) => [place, path]));
/** @type {Record<string, TrackSort>} */
const SORTS = { artista: 'artist', album: 'album', recenti: 'recent' };

/** Le schermate dove vale il filtro per classe. */
export const canFilter = (/** @type {Place} */ place) => place === 'home' || place === 'search' || place === 'songs' || place === 'albums' || place === 'artists';

/** Che cosa dice un indirizzo; `null` se nulla. @returns {View | null} */
export function viewOf(/** @type {string[]} */ [path = '', name = '', artist], /** @type {URLSearchParams} */ query) {
  if (path === 'playlist' && name) return { ...NOTHING, place: 'playlist', id: name };
  if (path === 'artista' && name) return { ...NOTHING, place: 'artist', artist: name };
  if (path === 'album' && name) return { ...NOTHING, place: 'album', album: name, artist: artist || null, trackId: query.get('brano') ?? '' };
  const place = path ? PLACES[path] : 'home';
  if (!place || name) return null;
  return { ...NOTHING, place, classId: canFilter(place) ? query.get('classe') ?? '' : '', sort: SORTS[query.get('ordine') ?? ''] ?? 'title' };
}

/** L'indirizzo di una schermata. */
export function hrefOf(/** @type {Partial<View> & { place: Place }} */ view) {
  const { place, classId, sort, id, album, artist, trackId } = { ...NOTHING, ...view };
  if (place === 'playlist') return `#/musica/playlist/${id}`;
  if (place === 'artist') return artistLink(artist ?? '');
  if (place === 'album') return albumLink({ album, artist }, trackId);
  const order = place === 'songs' && Object.keys(SORTS).find((name) => SORTS[name] === sort);
  const query = new URLSearchParams([...(classId && canFilter(place) ? [['classe', classId]] : []), ...(order ? [['ordine', order]] : [])]).toString();
  return `#/musica${place === 'home' ? '' : `/${PATHS[place]}`}${query && `?${query}`}`;
}
