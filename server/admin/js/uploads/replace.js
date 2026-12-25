import { unique } from '../api.js';
import { isPrivate } from '../archive.js';
import { dialog } from '../dialogs.js';
import { h, swap } from '../dom.js';
import { bytes, counted, when } from '../format.js';
import { cleanName, splitName } from '../names.js';
import { notice } from '../parts.js';
import { thumb } from '../thumbs.js';
import { choose } from './incoming.js';
import { kindOf } from './names.js';

/** @typedef {import('../archive.js').Item} Item */

/** Per il server chi sostituisce di nuovo lo stesso file entro questo tempo sta ancora facendo la stessa modifica: di prima ne tiene una versione sola. */
const ONE_SITTING = 10 * 60_000;

/**
 * «Carica una nuova versione»: prima si sceglie il file del computer, poi si dice che cosa succede a quello di adesso.
 * @param {import('../parts.js').Context} context
 * @param {Item} item
 * @param {import('./queue.js').Queue} queue
 */
export function replace(context, item, queue) {
  const pick = (/** @type {(file: File) => void} */ use) => choose({ multiple: false }, ([file]) => file && use(file));
  pick((picked) => {
    let file = picked;
    const chosen = h('div', { class: 'group' });
    const draw = () => {
      const name = cleanName(file.name);
      const { ext } = splitName(name);
      const isOther = ext.toLowerCase() !== item.ext.toLowerCase();
      swap(chosen, h('div', { class: 'upload-draft' }, thumb({ id: '', rev: 0, kind: kindOf(ext, file.type), has_thumbnail: false }),
        h('div', { class: 'upload-name' }, h('p', { class: 'upload-title', title: name }, name), h('p', { class: 'hint' }, `${bytes(file.size)} · modificato ${when(file.lastModified)}`))),
      isOther && notice('warn', h('p', {}, `Il file di adesso ${kindText(item.ext)}, questo ${kindText(ext)}. Il nome resta “${item.name}”: potrebbe non aprirsi più.`)));
    };
    draw();
    const isShared = !isPrivate(context.classes, item.class_ids);
    const isRecent = item.updated_at > item.created_at && Date.now() - item.updated_at < ONE_SITTING;
    const kept = isRecent ? ' Se però l\'hai sostituita tu negli ultimi 10 minuti, nel cestino resta solo quella di prima.' : '';
    void dialog('Carica una nuova versione', (close) => [
      chosen,
      h('p', {}, `Prende il posto di “${item.name}”${isShared ? ' per tutti quelli che lo vedono' : ''}. Nome, classi e cartella non cambiano.`),
      h('p', { class: 'hint' }, `La versione di adesso va nel cestino, e ci resta ${counted(context.server.trash_days, 'giorno', 'giorni')}.${kept}`),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'primary', autofocus: true, onclick: () => {
        queue.add([{ ref: unique(), file, name: item.name, classIds: [], folderId: null, replaces: { id: item.id, rev: item.rev }, id: null, isAsked: false }]);
        close();
      } }, 'Carica'), h('button', { type: 'button', onclick: () => close() }, 'Annulla'), h('button', { type: 'button', class: 'quiet', onclick: () => pick((other) => {
        file = other;
        draw();
      }) }, 'Scegli un altro file')),
    ]);
  });
}

const kindText = (/** @type {string} */ ext) => (ext ? `è un ${ext.toUpperCase()}` : 'non ha un\'estensione');
