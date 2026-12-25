import { report } from '../report.js';

// Le voci dei menu di un file e di una cartella. Ciò che non è permesso non compare; i permessi li dice il server, mai le classi.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('../parts.js').Context} Context */
/** @typedef {import('./actions.js').Entries} Entries */
/** @typedef {{ context: Context, folders: () => import('../folders.js').Folder[], actions: import('./actions.js').Actions }} Source */

/** Un audio che si ascolta con il lettore di Mind, invece di aprirsi nell'anteprima. */
export const isTrack = (/** @type {Context} */ { me }, /** @type {Item} */ { kind, trashed_at: trashedAt }) => kind === 'audio' && me.can.music && trashedAt === null;
/** Dal cestino elimina per sempre chi amministra, o chi possiede il file e lo può eliminare. */
export const canPurge = (/** @type {Context} */ { me }, /** @type {Item} */ { owner_id: ownerId, can }) => me.role === 'admin' || (ownerId === me.id && can.delete);

/** Gruppi di voci separati da una riga; quelli rimasti vuoti non lasciano righe di troppo. @returns {Entries} */
const grouped = (/** @type {Entries[]} */ ...groups) => groups.map((group) => group.filter((entry) => !!entry)).filter((group) => group.length > 0).flatMap((group, i) => (i ? ['-', ...group] : group));

/** Nome, classi, contenuto e cartella. @returns {Entries} */
const changes = (/** @type {Source} */ { context, folders, actions }, /** @type {Item} */ item) => [
  item.can.edit && { label: 'Rinomina', icon: 'edit', run: () => actions.rename(item) },
  item.can.edit && { label: 'Cambia classi', icon: 'tag', run: () => actions.classify([item]) },
  item.can.edit && { label: 'Carica una nuova versione', icon: 'upload', run: () => context.uploads.replace(item) },
  { label: 'Sposta', icon: 'move', run: () => actions.move([item]) },
  item.placed && { label: takeAway(folders(), item), icon: 'inbox', run: () => actions.unplace([item]) },
];
/** Con il nome della cartella: nell'elenco di una classe "questa cartella" non direbbe quale. */
function takeAway(/** @type {import('../folders.js').Folder[]} */ folders, /** @type {Item} */ { folder_id: folderId }) {
  const folder = folders.find(({ id }) => id === folderId);
  return folder ? `Togli da “${folder.name}”` : 'Rimetti in Da sistemare';
}

/** Solo per i file degli altri; chi amministra non ha a chi segnalare. @returns {Entries} */
const reports = (/** @type {Source} */ { context }, /** @type {Item} */ item) => [
  context.me.role !== 'admin' && item.owner_id !== context.me.id && { label: 'Segnala a chi amministra', icon: 'report', run: () => report(context, { type: 'file', id: item.id, name: item.name, ownerId: item.owner_id }) },
];

/** Ciò che nell'anteprima non ha già un pulsante suo. */
export const viewerEntries = (/** @type {Source} */ source, /** @type {Item} */ item) => grouped(changes(source, item), reports(source, item));

/**
 * Tutto ciò che si può fare con un file.
 * @param {Source} source
 * @param {Item} item
 * @param {{ open: () => void, info?: () => void, select?: () => void }} options
 */
export function fileEntries(source, item, { open, info, select }) {
  const { context, actions } = source;
  const about = info && { label: 'Informazioni', icon: 'info', run: info };
  const pick = select && { label: 'Seleziona', icon: 'select', run: select };
  if (item.trashed_at !== null) {
    return grouped([{ label: 'Apri', icon: 'eye', run: open }, pick ?? null], [{ label: 'Ripristina', icon: 'restore', run: () => actions.restore([item]) }],
      [canPurge(context, item) && { label: 'Elimina per sempre', icon: 'trash', danger: true, run: () => actions.purge([item]) }]);
  }
  const listen = [
    { label: 'Riproduci', icon: 'play', run: open }, { label: 'Riproduci dopo', icon: 'next', run: () => context.player.next([item]) },
    { label: 'Aggiungi in coda', icon: 'queue', run: () => context.player.append([item]) },
  ];
  return grouped([...(isTrack(context, item) ? listen : [{ label: 'Apri', icon: 'eye', run: open }]), about ?? null, pick ?? null], changes(source, item),
    [{ label: 'Scarica', icon: 'download', run: () => actions.download([item]) }], reports(source, item),
    [item.can.delete && { label: 'Elimina', icon: 'trash', danger: true, run: () => actions.trash([item]) }]);
}

/** Tutto ciò che si può fare con una propria cartella. */
export function folderEntries(/** @type {Source} */ { context, actions }, /** @type {import('../folders.js').Folder} */ folder) {
  const hasClasses = folder.default_class_ids.length > 0 || context.classes.some(({ area, grant }) => area === 'files' && grant.add);
  return grouped([
    { label: 'Rinomina', icon: 'edit', run: () => actions.editFolder(folder, 'name') },
    hasClasses && { label: 'Classe automatica', icon: 'tag', run: () => actions.editFolder(folder, 'classes') },
    { label: 'Sposta', icon: 'move', run: () => actions.moveFolder(folder) },
    { label: 'Scarica', icon: 'download', run: () => actions.downloadFolder(folder) },
  ], [{ label: 'Elimina cartella', icon: 'trash', danger: true, run: () => actions.removeFolder(folder) }]);
}
