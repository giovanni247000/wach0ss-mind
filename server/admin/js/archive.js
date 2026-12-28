import { api } from './api.js';

// I file dell'archivio come li descrive docs/API.md (2.4 e 5), e le poche regole che valgono in tutte le pagine.

/**
 * @typedef {{
 *   duration: number | null, title: string | null, artist: string | null, album: string | null, track: number | null, disc: number | null, year: number | null, genre: string | null,
 *   width: number | null, height: number | null, taken_at: number | null, has_cover: boolean,
 * }} Media
 */
/** @typedef {'image' | 'video' | 'audio' | 'document' | 'archive' | 'other'} Kind */
/**
 * @typedef {{
 *   id: string, name: string, ext: string, mime: string, kind: Kind, size: number, sha256: string, rev: number, class_ids: string[], subclass_ids: string[], owner_id: string,
 *   placed: boolean, folder_id: string | null, created_at: number, modified_at: number, updated_at: number, trashed_at: number | null, trashed_by: string | null,
 *   media: Media | null, has_thumbnail: boolean, can: { edit: boolean, delete: boolean }, placements?: { user_id: string, path: string }[],
 * }} Item Un file. Si chiama così per non confonderlo con il `File` del browser, che è quello del computer
 */
/** @typedef {{ total: number, unplaced: number, unclassified: number, by_class: Record<string, number>, by_kind: Record<string, number>, trash: number }} Summary */
/** @template T @typedef {{ items: T[], next_cursor: string | null }} Slice */

/** I tipi di file: al singolare e al plurale. @type {Record<Kind, [one: string, many: string]>} */
export const KINDS = {
  image: ['Immagine', 'Immagini'], video: ['Video', 'Video'], audio: ['Audio', 'Audio'], document: ['Documento', 'Documenti'], archive: ['Archivio', 'Archivi'], other: ['Altro', 'Altro'],
};

/** Le classi di un'area in cui chi guarda può aggiungere qualcosa. */
export const usable = (/** @type {import('./parts.js').Context} */ { classes }, /** @type {import('./grants.js').Area} */ area) => classes.filter((klass) => klass.area === area && klass.grant.add);

/**
 * Chi sceglie tiene un elenco solo: le classi, con la principale in testa, e dopo le loro sottoclassi. Al server si mandano separate.
 * @typedef {{ id: string, name: string, subclasses?: { id: string, name: string }[] }} Divided
 */
const partsOf = (/** @type {Divided} */ { subclasses = [] }) => subclasses;
/** Tutto ciò che si può scegliere: le classi e le loro sottoclassi. */
export const idsOf = (/** @type {Divided[]} */ classes) => classes.flatMap((klass) => [klass.id, ...partsOf(klass).map(({ id }) => id)]);
export function asked(/** @type {Divided[]} */ classes, /** @type {string[]} */ ids) {
  const parts = new Set(classes.flatMap(partsOf).map(({ id }) => id));
  return { class_ids: ids.filter((id) => !parts.has(id)), subclass_ids: ids.filter((id) => parts.has(id)) };
}
/** La prima classe scelta che è divisa, e di cui manca ancora la sottoclasse. */
export const undivided = (/** @type {Divided[]} */ classes, /** @type {string[]} */ ids) =>
  classes.find((klass) => ids.includes(klass.id) && partsOf(klass).length && !partsOf(klass).some(({ id }) => ids.includes(id)));
export function missingPart(/** @type {Divided[]} */ classes, /** @type {string[]} */ ids) {
  const klass = undivided(classes, ids);
  return klass ? `Scegli una sottoclasse di “${klass.name}”.` : '';
}
/** "Fornitori, Utenze": quelle, tra le sue, che un file ha. */
export const partNames = (/** @type {Divided} */ klass, /** @type {string[]} */ ids = []) => partsOf(klass).filter(({ id }) => ids.includes(id)).map(({ name }) => name).join(', ');
/** "Fatture › Fornitori"; senza sottoclassi, il nome e basta. */
export const titleOf = (/** @type {Divided} */ klass, /** @type {string[]} */ ids = []) => [klass.name, partNames(klass, ids)].filter(Boolean).join(' › ');

/** Privato: lo vedono solo chi lo ha messo e chi amministra. Basta una classe personale, qualunque siano le altre. */
export const isPrivate = (/** @type {import('./parts.js').Class[]} */ classes, /** @type {string[]} */ ids) => !ids.length || ids.some((id) => classes.find((klass) => klass.id === id)?.scope === 'personal');

/** Chi non vedrà un file con queste classi. @returns {string[]} */
export function personalNotes(/** @type {import('./parts.js').Class[]} */ classes, /** @type {string[]} */ ids) {
  const personal = ids.flatMap((id) => classes.find((klass) => klass.id === id && klass.scope === 'personal') ?? []);
  return [
    ...personal.map((klass) => `${klass.name}: la vedi tu e chi amministra il server.`),
    ...(personal.length && personal.length < ids.length ? ['Con una classe personale il file resta privato, anche se ne ha altre.'] : []),
  ];
}
/** Che cosa comporta dare queste classi a un file: quale lo colora, e chi non lo vedrà. @returns {string[]} */
export const classNotes = (/** @type {import('./parts.js').Class[]} */ classes, /** @type {string[]} */ ids) => [
  ...(ids.length > 1 ? [`${classes.find((klass) => klass.id === ids[0])?.name} è la classe principale: dà il colore al file.`] : []),
  ...personalNotes(classes, ids),
];

/** Tutte le pagine di un elenco, fino a `most` elementi. @template T @param {string} path @param {{ signal: AbortSignal, most?: number }} options @returns {Promise<T[]>} */
export async function readAll(path, { signal, most = 20_000 }) {
  /** @type {T[]} */
  const items = [];
  let cursor = '';
  do {
    const slice = /** @type {Slice<T>} */ (await api.get(`${path}${path.includes('?') ? '&' : '?'}limit=200${cursor && `&cursor=${encodeURIComponent(cursor)}`}`, signal));
    items.push(...slice.items);
    cursor = slice.next_cursor ?? '';
  } while (cursor && items.length < most);
  return items;
}
