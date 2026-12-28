import { api } from '../api.js';
import { asked, isPrivate, titleOf } from '../archive.js';
import { ask, toast, toastError } from '../dialogs.js';
import { h } from '../dom.js';
import { pickFolder } from '../folders.js';
import { counted, number } from '../format.js';
import { REFUSED, run } from './action-batch.js';
import { download } from './action-download.js';
import { folderActions, folderName } from './action-folders.js';
import { canPurge, fileEntries, folderEntries } from './action-menu.js';
import { rename } from './action-rename.js';
import { classify } from './classify.js';

// Ciò che si può fare con un file o con una cartella: le domande, le richieste, che cosa si dice alla fine e come si annulla. Lo usano gli elenchi e l'anteprima.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('../folders.js').Folder} Folder */
/** @typedef {import('../controls.js').Entry} Entry */
/** @typedef {(Entry | '-' | null | false)[]} Entries */
/**
 * La pagina da cui partono le azioni.
 * - `folders`: le proprie cartelle come sono adesso
 * - `busy`: questi file aspettano il server, e intanto nell'elenco si vedono sbiaditi; con `false` hanno finito
 * - `changed`: qualcosa è cambiato, e conviene rileggere subito: il segnale dal vivo arriva un attimo dopo
 * - `left`: dopo un'azione su più file restano scelti solo quelli rifiutati; vuoto se è andata bene per tutti
 * - `gone`: cartelle appena eliminate; se una era quella aperta bisogna uscirne
 * @typedef {{
 *   context: import('../parts.js').Context, folders: () => Folder[], busy: (ids: string[], isBusy: boolean) => void, changed: () => void, left: (ids: string[]) => void, gone: (folderIds: Set<string>) => void,
 * }} Desk
 */
/**
 * Ogni azione fa le sue domande, mostra i suoi errori e dice com'è andata: chi la chiama non deve fare altro.
 * - `classify` con `add` apre la finestra delle classi con quella già aggiunta (un file lasciato su una classe); `assign` le dà senza chiedere, a file che non ne hanno
 * - `move` senza `to` chiede dove; `null` è la radice. Vale anche per `moveFolder`
 * - `menu`: le voci di un file. `open` lo apre, `info` ne mostra le informazioni, `select` comincia a scegliere (dove si può), `queue` è la coda se è un brano
 * @typedef {{
 *   rename: (item: Item) => Promise<void>, classify: (items: Item[], add?: string) => Promise<void>, assign: (items: Item[], classIds: string[]) => Promise<void>,
 *   move: (items: Item[], to?: string | null) => Promise<void>, unplace: (items: Item[]) => Promise<void>, download: (items: Item[]) => Promise<void>,
 *   trash: (items: Item[]) => Promise<void>, restore: (items: Item[]) => Promise<void>, purge: (items: Item[]) => Promise<void>, emptyTrash: (count: number) => Promise<void>,
 *   newFolder: (parentId: string | null) => Promise<Folder | undefined>, editFolder: (folder: Folder, focus?: 'name' | 'classes') => Promise<void>, moveFolder: (folder: Folder, to?: string | null) => Promise<void>,
 *   removeFolder: (folder: Folder) => Promise<void>, downloadFolder: (folder: Folder) => Promise<void>,
 *   menu: (item: Item, options: { open: () => void, info?: () => void, select?: () => void }) => Entries, folderMenu: (folder: Folder) => Entries,
 * }} Actions
 */

/** Quelli che non si possono eliminare restano fuori, e lo si dice. */
const others = (/** @type {number} */ n) => (n ? ` ${counted(n, 'altro non lo puoi eliminare e resta dov\'è', 'altri non li puoi eliminare e restano dove sono')}.` : '');

/** @returns {Actions} */
export function openActions(/** @type {Desk} */ desk) {
  const { context } = desk;

  /** La stessa operazione per tutti, e poi restano scelti solo i rifiutati. Rende quelli su cui è riuscita. */
  async function each(/** @type {Item[]} */ items, /** @type {import('./action-batch.js').Step} */ step, /** @type {string[]} */ words) {
    const { done, left } = await run(desk, words, [{ items, steps: [step] }]);
    if (done.length || left.length) desk.left(left);
    return done;
  }
  /** Ognuno torna dov'era: in una cartella, o da sistemare. */
  const putBack = (/** @type {Item[]} */ items) => run(desk, REFUSED.moved, [...Map.groupBy(items, ({ placed, folder_id: id }) => (placed ? id : undefined))].map(([id, group]) =>
    ({ items: group, steps: [id === undefined ? { op: 'unplace' } : { op: 'move', folder_id: id }] })));
  const undoing = (/** @type {() => unknown} */ work) => ({ label: 'Annulla', run: work });

  /** Vero se si conferma. La finestra si chiude prima di cominciare: intanto i file si vedono sbiaditi, e com'è andata lo dice `run`. */
  const confirmed = (/** @type {string} */ title, /** @type {string} */ text, /** @type {string} */ confirm) => ask({ title, body: [h('p', {}, text)], confirm, danger: true, run: async () => {} });

  /** @type {Actions} */
  const actions = {
    ...folderActions(desk),
    async rename(item) {
      if (await rename(context, item)) desk.changed();
    },
    classify: (items, add) => classify(desk, items, add),
    async assign(items, classIds) {
      const done = await each(items, { op: 'classify', ...asked(context.classes, classIds), mode: 'replace' }, REFUSED.classified);
      const [main] = context.classes.filter(({ id }) => id === classIds[0]).map((klass) => titleOf(klass, classIds));
      if (done.length) toast(done.length === 1 ? `“${done[0].name}” è in ${main}` : `${number(done.length)} file in ${main}`);
    },

    async move(items, to) {
      const [first] = items;
      const isTogether = items.every(({ placed, folder_id: id }) => placed && id === first.folder_id);
      const folderId = to !== undefined ? to : await pickFolder(context, {
        title: items.length === 1 ? 'Sposta il file' : `Sposta ${number(items.length)} file`, about: items.length === 1 ? first.name : undefined, confirm: 'Sposta qui',
        folders: desk.folders(), value: first.folder_id, here: isTogether ? first.folder_id : undefined,
      });
      if (folderId === undefined) return;
      const away = items.filter(({ placed, folder_id: id }) => !placed || id !== folderId);
      if (!away.length) return;
      const done = await each(away, { op: 'move', folder_id: folderId }, REFUSED.moved);
      if (!done.length) return;
      const place = await folderName(desk, folderId);
      toast(done.length === 1 ? `Spostato in ${place}` : `${number(done.length)} file spostati in ${place}`, false, undoing(() => putBack(done)));
    },
    async unplace(items) {
      const done = await each(items.filter(({ placed }) => placed), { op: 'unplace' }, REFUSED.unplaced);
      if (done.length) toast(done.length === 1 ? 'Tornato in Da sistemare' : `${number(done.length)} file tornati in Da sistemare`, false, undoing(() => putBack(done)));
    },
    download: (items) => download({ files: items }),

    async trash(items) {
      const own = items.filter(({ can }) => can.delete);
      const one = own.length === 1;
      if (!own.length) return toast(`Non hai il permesso di eliminare ${items.length === 1 ? 'questo' : 'questi'} file.`, true);
      const days = counted(context.server.trash_days, 'giorno', 'giorni');
      const isMine = own.every((item) => item.owner_id === context.me.id && isPrivate(context.classes, item.class_ids));
      const text = isMine
        ? one ? `È un file privato. Resta nel cestino per ${days}, poi sparisce.` : `Sono file privati. Restano nel cestino per ${days}, poi spariscono.`
        : one ? `Il file sparirà per tutti gli utenti. Resta nel cestino per ${days}.` : `I file spariranno per tutti gli utenti. Restano nel cestino per ${days}.`;
      const title = one ? `Eliminare “${own[0].name}”?` : `Eliminare ${number(own.length)} file?`;
      if (!(await confirmed(title, text + others(items.length - own.length), isMine ? 'Elimina' : 'Elimina per tutti'))) return;
      const { done } = await run(desk, REFUSED.deleted, [{ items: own, steps: [{ op: 'trash' }] }]);
      // Chi ha eliminato ha finito, anche se qualcuno è stato rifiutato: ormai si sa perché.
      desk.left([]);
      if (done.length) toast(done.length === 1 ? 'Nel cestino' : `${number(done.length)} file nel cestino`, false, undoing(() => run(desk, REFUSED.restored, [{ items: done, steps: [{ op: 'restore' }] }])));
    },
    async restore(items) {
      const done = await each(items, { op: 'restore' }, REFUSED.restored);
      if (done.length) toast(done.length === 1 ? `“${done[0].name}” è tornato al suo posto` : `${number(done.length)} file tornati al loro posto`);
    },
    async purge(items) {
      const own = items.filter((item) => canPurge(context, item));
      const one = own.length === 1;
      if (!own.length) return toast('Solo il proprietario o un amministratore può eliminarlo per sempre.', true);
      const title = one ? `Eliminare per sempre “${own[0].name}”?` : `Eliminare per sempre ${number(own.length)} file?`;
      if (await confirmed(title, `${one ? 'Sparisce' : 'Spariscono'} dal server, per tutti. Non si può annullare.${others(items.length - own.length)}`, 'Elimina per sempre')) await each(own, { op: 'purge' }, REFUSED.deleted);
    },
    async emptyTrash(count) {
      const progress = h('p', { class: 'hint', role: 'status' });
      await ask({
        title: 'Svuotare il cestino?', confirm: 'Svuota il cestino', danger: true,
        body: [h('p', {}, `${counted(count, 'file sparisce', 'file spariscono')} dal server per sempre, compresi quelli eliminati dagli altri. Non si può annullare.`), progress],
        run: async () => {
          // Migliaia di file prendono minuti: si vede che il server ci sta lavorando, e se intanto si chiude la finestra com'è finita si legge in basso.
          progress.textContent = 'Svuoto il cestino';
          try {
            await api.delete('/trash');
            toast('Cestino vuoto');
          } catch (error) {
            if (progress.isConnected) throw error;
            toastError(error);
          } finally {
            progress.textContent = '';
            desk.changed();
          }
        },
      });
    },

    menu: (item, options) => fileEntries({ context, folders: desk.folders, actions }, item, options),
    folderMenu: (folder) => folderEntries({ context, folders: desk.folders, actions }, folder),
  };
  return actions;
}
