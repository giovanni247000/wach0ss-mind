import { h } from '../dom.js';
import { pathText, pickFolder, readFolders } from '../folders.js';
import { icon } from '../icons.js';

/** @typedef {import('../folders.js').Folder} Folder */

/**
 * La cartella di arrivo: il suo percorso, e un pulsante per cambiarla.
 * @param {import('../parts.js').Context} context
 * @param {{ value: string | null, onread: () => void, onpick: () => void, signal: AbortSignal }} options `onread`: le cartelle si conoscono, o non si riescono a leggere; `onpick`: ne è stata scelta un'altra
 */
export function folderField(context, { value, onread, onpick, signal }) {
  let current = value;
  /** @type {Folder[] | null} */
  let folders = null;
  const path = h('span', { class: 'class-name' });
  const note = h('p', { class: 'hint', id: 'carica-cartella-nota' });
  const button = h('button', { type: 'button', class: 'upload-folder', id: 'carica-cartella', 'aria-labelledby': 'carica-cartella-titolo carica-cartella', 'aria-describedby': note.id, onclick: async () => {
    const chosen = await pickFolder(context, { title: 'Cartella', confirm: 'Scegli questa cartella', folders: folders ?? [], value: current });
    if (chosen === undefined || signal.aborted) return;
    current = chosen;
    // Può essere una cartella appena creata, che qui non si conosce ancora.
    await read();
    onpick();
  } }, icon('files'), path, icon('right'));
  const find = () => folders?.find((folder) => folder.id === current);

  async function read() {
    // Se non risponde resta ciò che si sapeva: si rilegge appena il server torna.
    const next = await readFolders(signal).catch(() => null);
    if (signal.aborted) return;
    if (next) {
      folders = next;
      // Eliminata nel frattempo: si torna alla radice.
      if (!find()) current = null;
    }
    path.textContent = path.title = folders ? pathText(folders, current) : 'Il server non risponde';
  }
  path.textContent = value ? '' : pathText([], null);
  void read().then(() => signal.aborted || onread());
  context.live.on(['folders'], () => void read(), signal);

  return {
    element: h('div', { class: 'field' }, h('p', { class: 'upload-label', id: 'carica-cartella-titolo' }, 'Cartella'), button, note),
    get value() {
      return current;
    },
    /** La cartella scelta; `undefined` se è la radice. */
    get folder() {
      return find();
    },
    set note(/** @type {string} */ text) {
      note.textContent = text;
    },
  };
}
