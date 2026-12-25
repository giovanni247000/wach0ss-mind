import { api } from '../api.js';
import { throttle } from '../dom.js';
import { ROOT, readFolders } from '../folders.js';
import { compare, counted } from '../format.js';
import { paced } from './reader.js';

// Le proprie cartelle e i numeri dell'archivio: servono al riquadro accanto al menu, alla schermata iniziale e a ogni elenco.

/** @typedef {import('../folders.js').Folder} Folder */
/** @typedef {import('../archive.js').Summary} Summary */
/**
 * - `folders` e `summary` sono vuoti finché non `ready`; `error` dice perché non si sono potuti leggere
 * - `inside`: le cartelle dentro un'altra (`null` è la radice), in ordine alfabetico; `path`: "Casa/Bollette"; `contents`: "3 cartelle, 12 file"
 * - `hasTrash`: c'è qualcosa da cercare nel cestino, o ci potrebbe essere
 * - `refresh` rilegge subito; `on` avvisa quando è cambiato qualcosa
 * @typedef {{
 *   readonly folders: Folder[], readonly summary: Summary | null, readonly ready: boolean, readonly error: unknown, readonly hasTrash: boolean,
 *   find: (id: string | null) => Folder | undefined, inside: (id: string | null) => Folder[], path: (id: string | null) => string, contents: (folder: Folder) => string,
 *   refresh: () => void, on: (work: () => void, signal: AbortSignal) => void,
 * }} Library
 */

/** @returns {Library} */
export function openLibrary(/** @type {import('../parts.js').Page} */ { context, signal, onchange }) {
  /** @type {Set<() => void>} */
  const listeners = new Set();
  /** @type {Folder[]} */
  let folders = [];
  /** @type {Summary | null} */
  let summary = null;
  /** @type {unknown} */
  let error = null;
  /** Con centinaia di cartelle cercarle ogni volta costerebbe: chi sta dentro chi, e il percorso di ognuna. */
  let [byId, children, paths] = [/** @type {Map<string, Folder>} */ (new Map()), /** @type {Map<string | null, Folder[]>} */ (new Map()), /** @type {Map<string, string>} */ (new Map())];
  let known = '';
  let turn = 0;

  function keep(/** @type {Folder[]} */ next) {
    folders = next;
    byId = new Map(next.map((folder) => [folder.id, folder]));
    paths = new Map();
    // Una cartella di cui non si conosce la madre sta nella radice: non deve sparire.
    children = Map.groupBy([...next].sort((a, b) => compare(a.name, b.name)), ({ parent_id: parent }) => (parent !== null && byId.has(parent) ? parent : null));
  }

  async function read() {
    const mine = ++turn;
    const before = known;
    const wasLost = error !== null;
    try {
      const [next, numbers] = await Promise.all([readFolders(signal), api.get('/files/summary', signal)]);
      if (mine !== turn) return;
      known = JSON.stringify([next, numbers]);
      [summary, error] = [numbers, null];
      keep(next);
    } catch (problem) {
      if (mine !== turn || signal.aborted) return;
      if (!known) error = problem;
    }
    if (known !== before || error || wasLost) for (const work of [...listeners]) work();
  }
  const pace = paced(read, { least: () => 1000, signal });
  onchange(['files', 'folders'], pace.soon);
  // Lo spazio usato sta con il profilo, che per un file in più non cambia da sé.
  onchange(['files'], throttle(() => void (signal.aborted || context.refresh()), () => 3000));
  pace.now();

  const inside = (/** @type {string | null} */ id) => children.get(id) ?? [];
  /** @returns {string} */
  function path(/** @type {string | null} */ id) {
    const folder = id === null ? undefined : byId.get(id);
    if (!folder) return ROOT;
    if (!paths.has(folder.id)) paths.set(folder.id, (folder.parent_id !== null && byId.has(folder.parent_id) ? `${path(folder.parent_id)}/` : '') + folder.name);
    return /** @type {string} */ (paths.get(folder.id));
  }
  return {
    get folders() {
      return folders;
    },
    get summary() {
      return summary;
    },
    get ready() {
      return known !== '';
    },
    get error() {
      return error;
    },
    get hasTrash() {
      return context.me.role === 'admin' || !!summary?.trash || context.classes.some(({ area, grant }) => area === 'files' && grant.delete !== 'none');
    },
    find: (id) => (id === null ? undefined : byId.get(id)),
    inside, path,
    contents({ id, file_count: files }) {
      const inner = inside(id).length;
      return [inner && counted(inner, 'cartella', 'cartelle'), files && counted(files, 'file', 'file')].filter(Boolean).join(', ') || 'Vuota';
    },
    refresh: pace.now,
    on(work, gone) {
      listeners.add(work);
      gone.addEventListener('abort', () => listeners.delete(work), { once: true });
    },
  };
}
