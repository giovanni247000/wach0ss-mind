import { report } from '../report.js';
import { albumOf, artistOf } from './groups.js';
import { albumLink, artistLink, key } from './names.js';
import { deletePlaylist, renamePlaylist } from './playlist-dialogs.js';

// Le voci dei menu di un brano, di una raccolta, di una playlist. Ciò che non si può fare non compare.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('../controls.js').Item} Entry */
/** @typedef {import('./desk.js').Desk} Desk */
/** @typedef {import('./desk.js').Source} Source */
/** @typedef {import('./edits.js').Playlist} Playlist */

/** Gruppi di voci separati da una riga; quelli rimasti vuoti non lasciano righe di troppo. @returns {Entry[]} */
export const grouped = (/** @type {Entry[][]} */ ...groups) => groups.map((group) => group.filter((entry) => !!entry)).filter((group) => group.length > 0).flatMap((group, i) => (i ? ['-', ...group] : group));

/** Che cosa si può fare con uno o più brani. @param {Desk} desk @param {Item[]} tracks */
export function trackCommands(desk, tracks) {
  const source = () => ({ origin: 'scelti', tracks });
  return {
    next: { label: 'Riproduci dopo', icon: 'next', run: () => desk.playNext(source) }, queue: { label: 'Aggiungi in coda', icon: 'queue', run: () => desk.queue(source) },
    add: { label: 'Aggiungi a playlist', icon: 'playlist', run: () => desk.addTo(source) }, save: { label: 'Scarica', icon: 'download', run: () => desk.save(source) },
  };
}

/**
 * @param {Desk} desk
 * @param {Item} track
 * @param {{ play: () => void, select: () => void, remove: (() => void) | null, isAlbum: boolean, artist?: string | null }} options `isAlbum` e `artist`: dove ci si trova già non si va
 * @returns {Entry[]}
 */
export function trackEntries(desk, track, { play, select, remove, isAlbum, artist: own }) {
  const { next, queue, add, save } = trackCommands(desk, [track]);
  const [album, artist] = [albumOf(track), artistOf(track)];
  return grouped([{ label: 'Riproduci', icon: 'play', run: play }, next, queue], [
    add,
    !isAlbum && !!album && !!key(album) && { label: 'Vai all\'album', icon: 'album', href: albumLink({ album, artist }, track.id) },
    !!artist && !!key(artist) && !own && { label: 'Vai all\'artista', icon: 'artist', href: artistLink(artist) },
    save,
  ], [{ label: 'Seleziona', icon: 'select', run: select }], [remove && { label: 'Togli dalla playlist', icon: 'minus', run: remove }]);
}

/** Album, artisti e playlist: i brani si chiedono solo dopo aver scelto. @returns {Entry[][]} */
export const collectionGroups = (/** @type {Desk} */ desk, /** @type {Source} */ source) => [
  [{ label: 'Riproduci', icon: 'play', run: () => desk.play(source) }, { label: 'Casuale', icon: 'shuffle', run: () => desk.play(source, true) }],
  [
    { label: 'Riproduci dopo', icon: 'next', run: () => desk.playNext(source) }, { label: 'Aggiungi in coda', icon: 'queue', run: () => desk.queue(source) },
    { label: 'Aggiungi a playlist', icon: 'playlist', run: () => desk.addTo(source) }, { label: 'Scarica', icon: 'download', run: () => desk.save(source) },
  ],
];

/** Le playlist sono di chi le ha create: chi amministra non ha a chi segnalarle. */
const reportEntry = (/** @type {import('../parts.js').Context} */ context, /** @type {Playlist} */ { id, name, owner_id: ownerId }) =>
  context.me.role !== 'admin' && ownerId !== context.me.id && { label: 'Segnala a chi amministra', icon: 'report', run: () => report(context, { type: 'playlist', id, name, ownerId }) };

/** Il menu di una playlist nell'elenco. @returns {Entry[]} */
export const playlistEntries = (/** @type {Desk} */ desk, /** @type {Playlist} */ playlist) => grouped(
  ...(playlist.track_count > 0 ? collectionGroups(desk, desk.playlistSource(playlist)) : []),
  playlist.can_edit ? [
    { label: 'Rinomina', icon: 'edit', run: () => renamePlaylist(desk.context, playlist) },
    { label: 'Elimina playlist', icon: 'trash', danger: true, run: () => deletePlaylist(desk.context, playlist) },
  ] : [],
  [reportEntry(desk.context, playlist)],
);

/**
 * Il menu nella pagina di una playlist.
 * @param {Desk} desk
 * @param {Playlist} playlist
 * @param {{ source: Source, isEmpty: boolean, add: () => void, arrange: () => void, share: (shared: boolean) => void, gone: () => void }} options `gone`: è stata eliminata da qui
 */
export const playlistPageEntries = (desk, playlist, { source, isEmpty, add, arrange, share, gone }) => grouped(
  playlist.can_edit ? [
    { label: 'Aggiungi brani', icon: 'plus', run: add },
    !isEmpty && { label: 'Riordina e togli', icon: 'sort', run: arrange },
    { label: 'Rinomina', icon: 'edit', run: () => renamePlaylist(desk.context, playlist) },
    // Chi non può più condividere può sempre smettere.
    (desk.context.me.can.shared_playlists || playlist.shared) && { label: 'Condivisa con tutti', checked: playlist.shared, run: () => share(!playlist.shared) },
  ] : [],
  ...(isEmpty ? [] : collectionGroups(desk, source)),
  [reportEntry(desk.context, playlist)],
  [playlist.can_edit && { label: 'Elimina playlist', icon: 'trash', danger: true, run: async () => (await deletePlaylist(desk.context, playlist)) && gone() }],
);
