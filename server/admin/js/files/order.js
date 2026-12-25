// L'ordine degli elenchi. Se ne ricordano due: uno per le cartelle, che si guardano per nome, e uno per tutto il resto, dove conta ciò che è nuovo.

/** @typedef {'name' | 'modified' | 'created' | 'size' | 'recent'} Sort */
/** @typedef {{ by: Sort, desc: boolean }} Order */
/** @typedef {'folders' | 'archive'} Memory */

/** @type {[by: Sort, label: string][]} */
export const SORTS = [['name', 'Nome'], ['modified', 'Data di modifica'], ['created', 'Data di aggiunta'], ['size', 'Dimensione']];
/** Ciò che è successo per ultimo: aggiunto o modificato. @type {Order} */
export const LATEST = { by: 'recent', desc: true };

/** Il nome nelle preferenze, e da che cosa si parte. Un meno davanti vuol dire decrescente. @type {Record<Memory, [key: string, first: string]>} */
const KEPT = { folders: ['fileOrderFolders', 'name'], archive: ['fileOrderArchive', '-modified'] };

/** @returns {Order} */
export function readOrder(/** @type {import('../keep.js').Preferences} */ prefs, /** @type {Memory} */ memory) {
  const [key, first] = KEPT[memory];
  const kept = prefs.get(key, first);
  const by = SORTS.find(([one]) => one === kept.replace(/^-/, ''))?.[0];
  return by ? { by, desc: kept.startsWith('-') } : { by: /** @type {Sort} */ (first.replace(/^-/, '')), desc: first.startsWith('-') };
}
export const keepOrder = (/** @type {import('../keep.js').Preferences} */ prefs, /** @type {Memory} */ memory, /** @type {Order} */ { by, desc }) => prefs.set(KEPT[memory][0], `${desc ? '-' : ''}${by}`);

/** Scegliere di nuovo lo stesso lo inverte; uno nuovo parte dall'inizio dell'alfabeto, o da ciò che è più nuovo o più grande. @returns {Order} */
export const nextOrder = (/** @type {Order} */ now, /** @type {Sort} */ by) => ({ by, desc: by === now.by ? !now.desc : by !== 'name' });

/** La data che si legge accanto a un file: quella secondo cui è ordinato. */
export const dateOf = (/** @type {import('../archive.js').Item} */ item, /** @type {Sort} */ by) =>
  by === 'created' ? item.created_at : by === 'recent' ? Math.max(item.created_at, item.modified_at) : item.modified_at;
/** Il nome di quella data, in cima alla colonna. */
export const dateName = (/** @type {Sort} */ by) => (by === 'created' ? 'Data di aggiunta' : by === 'recent' ? 'Data' : 'Data di modifica');
