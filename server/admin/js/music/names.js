// Come si chiamano i brani, e quando due nomi sono lo stesso: i file di musica scrivono lo stesso artista in tanti modi.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {string | null | undefined} Name */

/** Due scritture dello stesso nome hanno la stessa chiave: maiuscole, accenti e spazi in più non contano. */
export const key = (/** @type {Name} */ text) => (text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().toLowerCase().split(/\s+/).filter(Boolean).join(' ');

/** Dove cominciano gli ospiti. «AC/DC» resta intero. */
const GUEST = / feat\.| feat | ft\.| ft | featuring | \(feat|;| \/ /i;
/** «Mina feat. Ornella» → «Mina». */
export function leadName(/** @type {string} */ artist) {
  const at = artist.search(GUEST);
  return (at < 0 ? '' : artist.slice(0, at).trim()) || artist;
}
/** Vuota se non c'è un artista. */
export const leadKey = (/** @type {Name} */ artist) => (artist == null ? '' : key(leadName(artist)));

/** Il titolo, o il nome del file senza estensione. */
export const titleOf = (/** @type {Pick<Item, 'name' | 'media'>} */ { name, media }) => media?.title || name.replace(/(?<=[^/])\.[^./ ]+$/, '');

export const artistLink = (/** @type {string} */ artist) => `#/musica/artista/${encodeURIComponent(leadName(artist))}`;
/** Senza `artist` è una raccolta di artisti vari. `trackId` è il brano da cui ci si arriva: fra due album con lo stesso titolo dice qual è. */
export const albumLink = (/** @type {{ album: string, artist?: Name }} */ { album, artist }, /** @type {string} */ trackId = '') =>
  `#/musica/album/${encodeURIComponent(album)}${artist ? `/${encodeURIComponent(leadName(artist))}` : ''}${trackId && `?brano=${trackId}`}`;
