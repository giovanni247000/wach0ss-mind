import { ApiError, api } from '../api.js';
import { ask, toast, toastError } from '../dialogs.js';
import { h } from '../dom.js';
import { ROOT, editFolder as edit, pathText, pickFolder, readFolders, withInner } from '../folders.js';
import { download } from './action-download.js';

// Le proprie cartelle: crearle, cambiarle, spostarle, eliminarle. Valgono solo per chi le ha.

/** @typedef {import('../folders.js').Folder} Folder */
/** @typedef {import('./actions.js').Desk} Desk */

/** Le cartelle, rilette se manca quella che serve: può essere appena nata, o l'elenco non essere ancora arrivato. */
async function foldersWith(/** @type {Pick<Desk, 'context' | 'folders'>} */ { context, folders }, /** @type {string | null} */ id) {
  const known = folders();
  return id === null || known.some((folder) => folder.id === id) ? known : readFolders(context.signal).catch(() => known);
}
/** Il nome di una cartella. */
export const folderName = async (/** @type {Desk} */ desk, /** @type {string | null} */ id) => (await foldersWith(desk, id)).find((folder) => folder.id === id)?.name ?? ROOT;
/** Dove sta un file per chi guarda: "Casa/Bollette". */
export const placeText = async (/** @type {Pick<Desk, 'context' | 'folders'>} */ source, /** @type {import('../archive.js').Item} */ { placed, folder_id: id }) =>
  (placed ? pathText(await foldersWith(source, id), id) : 'Da sistemare');

/** @returns {Pick<import('./actions.js').Actions, 'newFolder' | 'editFolder' | 'moveFolder' | 'removeFolder' | 'downloadFolder'>} */
export function folderActions(/** @type {Desk} */ desk) {
  const { context } = desk;

  /** Rende la cartella com'è adesso, o `undefined` se si è rinunciato. */
  async function change(/** @type {{ folder?: Folder, parentId?: string | null, focus?: 'name' | 'classes' }} */ options) {
    const made = await edit(context, { folders: desk.folders(), ...options });
    if (made) desk.changed();
    return made;
  }

  async function put(/** @type {Folder} */ folder, /** @type {string | null} */ parentId, /** @type {string | null} */ before) {
    try {
      await api.patch(`/folders/${folder.id}`, { parent_id: parentId });
    } catch (error) {
      return toastError(error);
    }
    desk.changed();
    toast(`${folder.name} è ora in ${await folderName(desk, parentId)}`, false, { label: 'Annulla', run: () => put(folder, before, parentId) });
  }

  return {
    newFolder: (parentId) => change({ parentId }),
    editFolder: async (folder, focus) => void (await change({ folder, focus })),
    async moveFolder(folder, to) {
      const folders = desk.folders();
      const here = folder.parent_id;
      const parentId = to === undefined ? await pickFolder(context, { title: `Sposta “${folder.name}”`, confirm: 'Sposta qui', folders, value: here, here, moving: folder }) : to;
      if (parentId === undefined || parentId === here || (parentId !== null && withInner(folders, folder.id).has(parentId))) return;
      await put(folder, parentId, here);
    },
    async removeFolder(folder) {
      const all = withInner(desk.folders(), folder.id);
      const isSure = await ask({
        title: `Eliminare la cartella “${folder.name}”?`, confirm: 'Elimina cartella', danger: true, run: async () => {},
        body: [h('p', {}, `${all.size > 1 ? 'Spariscono anche le cartelle che contiene. ' : ''}I file non vengono eliminati: tornano in Da sistemare.`)],
      });
      if (!isSure) return;
      try {
        await api.delete(`/folders/${folder.id}`);
      } catch (error) {
        // Se non c'è già più l'ha eliminata un altro dispositivo: era ciò che si voleva.
        if (!(error instanceof ApiError) || error.status !== 404) return toastError(error);
      }
      desk.gone(all);
      desk.changed();
      toast('Cartella eliminata');
    },
    downloadFolder: (folder) => download({ folders: [folder] }),
  };
}
