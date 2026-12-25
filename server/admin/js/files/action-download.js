import { api } from '../api.js';
import { toast, toastError } from '../dialogs.js';
import { bytes, counted } from '../format.js';
import { follow, forgetLink, save } from '../links.js';

// Portare i file sul computer: uno com'è, più d'uno, o una cartella, in un archivio ZIP (docs/API.md, 5.6).

/** Se il server risponde prima, dire che si aspetta sarebbe solo un lampo. */
const SOON = 400;

/** Dice da sé com'è andata. @param {{ files?: { id: string }[], folders?: { id: string }[] }} wanted */
export async function download({ files = [], folders = [] }) {
  if (!files.length && !folders.length) return;
  const waiting = setTimeout(() => toast('Preparo lo scaricamento'), SOON);
  try {
    if (files.length === 1 && !folders.length) {
      // Un indirizzo già usato può non valere più, per esempio se il server si è riavviato: lo scaricamento fallirebbe senza dire perché.
      forgetLink(files[0].id);
      return await save(files[0]);
    }
    const { url, count, bytes: size } = await api.post('/downloads', { file_ids: files.map(({ id }) => id), folder_ids: folders.map(({ id }) => id) });
    follow(url);
    // Di una cartella non si sa quanti file ci si aspettava.
    const missing = folders.length ? 0 : files.length - count;
    toast(`${counted(count, 'file', 'file')} in un archivio ZIP, ${bytes(size)}${missing > 0 ? `. ${missing === 1 ? 'Ne manca 1: non c\'è' : `Ne mancano ${missing}: non ci sono`} più.` : ''}`, missing > 0);
  } catch (error) {
    toastError(error);
  } finally {
    clearTimeout(waiting);
  }
}
