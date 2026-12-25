import { h } from '../dom.js';
import { cover, thumb } from '../thumbs.js';

// Le copertine. Dove manca c'è un quadrato con un simbolo: del colore della classe per un brano, di quello della pagina per tutto il resto.

/** @typedef {'small' | 'large'} Size */
/** @typedef {import('../archive.js').Item} Item */

const COVERS = 4;

export const trackCover = (/** @type {import('../parts.js').Context} */ { classes }, /** @type {Item} */ track) =>
  thumb(track, { color: track.class_ids.flatMap((id) => classes.find((klass) => klass.id === id)?.color ?? [])[0] });
export const albumCover = (/** @type {{ cover_file_id: string | null }} */ { cover_file_id: id }, /** @type {Size} */ size = 'small') => h('span', { class: 'cover' }, cover(id, { size, symbol: 'album' }));
export const artistCover = (/** @type {{ cover_file_id: string | null }} */ { cover_file_id: id }, /** @type {Size} */ size = 'small') => h('span', { class: 'cover cover-round' }, cover(id, { size, symbol: 'artist' }));
/** Con quattro copertine un mosaico, con meno la prima. In quattro, anche grandi, bastano quelle piccole. */
export const playlistCover = (/** @type {{ cover_file_ids: string[] }} */ { cover_file_ids: ids }, /** @type {Size} */ size = 'small') => (ids.length < COVERS
  ? h('span', { class: 'cover' }, cover(ids[0] ?? null, { size, symbol: 'playlist' }))
  : h('span', { class: 'cover cover-mosaic' }, ids.slice(0, COVERS).map((id) => cover(id, { symbol: 'playlist' }))));
