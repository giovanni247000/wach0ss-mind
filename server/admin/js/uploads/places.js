import { ApiError, api } from '../api.js';
import { inside, readFolders } from '../folders.js';
import { cleanName, nameKey } from '../names.js';

// Una cartella del computer si rifà uguale nell'archivio: le sue sottocartelle nascono dentro quella di arrivo.

/** @typedef {import('../folders.js').Folder} Folder */

/** Come si chiamerà una cartella: con le stesse regole dei file. */
const folderName = (/** @type {string} */ name) => cleanName(name) || 'Senza nome';
/** Distingue due posti: maiuscole e accenti scritti in modo diverso non contano, come per il server. */
export const placeKey = (/** @type {string[]} */ path) => path.map((name) => nameKey(folderName(name))).join('/');

/** Le cartelle da avere, ognuna una volta e dopo quella che la contiene. @returns {string[][]} */
export function placesOf(/** @type {string[][]} */ paths) {
  /** @type {Map<string, string[]>} */
  const places = new Map();
  for (const path of paths) for (let depth = 1; depth <= path.length; depth++) {
    const place = path.slice(0, depth);
    if (!places.has(placeKey(place))) places.set(placeKey(place), place);
  }
  return [...places.values()].sort((a, b) => a.length - b.length);
}

/**
 * Prepara le cartelle: quelle che ci sono già si riusano, le altre si creano. Riprovando dopo un errore non ne nascono di doppie.
 * @param {string | null} parentId dove nascono
 * @param {string[][]} places quelle di `placesOf`
 * @param {{ signal: AbortSignal, onstep?: (done: number) => void }} options
 * @returns {Promise<(path: string[]) => string | null>} dato il percorso di un file, la cartella in cui metterlo
 */
export async function makePlaces(parentId, places, { signal, onstep }) {
  /** @type {Map<string, string | null>} */
  const ids = new Map([['', parentId]]);
  let folders = places.length ? await readFolders(signal) : [];
  // Sparita mentre si sceglieva: si riparte dalla radice, come quando ci si accorge prima.
  if (places.length && !folders.some((folder) => folder.id === parentId)) ids.set('', null);
  for (const [i, place] of places.entries()) {
    signal.throwIfAborted();
    onstep?.(i);
    const parent = /** @type {string | null} */ (ids.get(placeKey(place.slice(0, -1))));
    const name = folderName(/** @type {string} */ (place.at(-1)));
    const twin = () => inside(folders, parent).find((folder) => nameKey(folder.name) === nameKey(name));
    let folder = twin();
    if (!folder) {
      try {
        folder = /** @type {Folder} */ (await api.post('/folders', { name, parent_id: parent }));
        folders.push(folder);
      } catch (error) {
        // Nata un attimo fa da un altro dispositivo.
        if (!(error instanceof ApiError) || error.code !== 'name_taken') throw error;
        folders = await readFolders(signal);
        folder = twin();
        if (!folder) throw error;
      }
    }
    ids.set(placeKey(place), folder.id);
  }
  return (path) => ids.get(placeKey(path)) ?? null;
}
