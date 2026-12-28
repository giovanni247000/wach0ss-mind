import { KINDS, partNames, titleOf } from '../archive.js';
import { DAY, briefly, bytes, counted, deadline } from '../format.js';
import { dateOf } from './order.js';

// Ciò che si legge di un file in un elenco, già in parole.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('../parts.js').Context} Context */
/** @typedef {import('../parts.js').Class} Class */
/** @typedef {{ name: string, color: string, isAway: boolean }} Owner */

export const UNPLACED = 'Da sistemare';
export const both = (/** @type {string[]} */ words) => new Intl.ListFormat('it').format(words);

const segments = new Intl.Segmenter('it', { granularity: 'grapheme' });
/** Quanto di un nome si legge sempre, oltre all'estensione: l'ultima parola se non supera `WORD` lettere, altrimenti le ultime. */
const [WORD, TAIL] = [10, 5];
/** Sotto questa lunghezza ci sta quasi ovunque, e resta intero: la ricerca del browser non trova ciò che è diviso in due. */
const SHORT = 20;

/** Un nome in due pezzi: stringendo si accorcia il primo, e la fine, con l'estensione, resta. Senza spezzare emoji e lettere composte. @returns {[start: string, end: string]} */
export function splitName(/** @type {string} */ name) {
  const letters = Array.from(segments.segment(name), ({ segment }) => segment);
  if (letters.length <= SHORT) return [name, ''];
  const dot = letters.lastIndexOf('.');
  const stem = letters.length - dot <= 9 ? dot : letters.length;
  const gap = letters.lastIndexOf(' ', stem - 1);
  const end = gap >= stem - WORD && gap < stem - 1 ? gap + 1 : Math.max(1, stem - TAIL);
  return [letters.slice(0, end).join(''), letters.slice(end).join('')];
}

/** Le classi di un file che chi guarda conosce; la prima è la principale. @returns {Class[]} */
export const classesOf = (/** @type {Context} */ { classes }, /** @type {string[]} */ ids) => ids.flatMap((id) => classes.find((klass) => klass.id === id) ?? []);

/** Di chi è un file, se non è di chi guarda. @returns {Owner | null} */
export function ownerOf(/** @type {Context} */ { me, users }, /** @type {string} */ ownerId) {
  if (ownerId === me.id) return null;
  const user = users.find(({ id }) => id === ownerId);
  return user ? { name: user.display_name, color: user.color, isAway: !user.active } : { name: 'Utente eliminato', color: 'var(--soft)', isAway: true };
}

/** Quanti giorni restano prima che un file nel cestino sparisca da solo; zero vuol dire stanotte. */
export const daysLeft = (/** @type {number} */ trashedAt, /** @type {number} */ days, /** @type {number} */ now = Date.now()) => Math.max(0, Math.ceil((trashedAt + days * DAY - now) / DAY));

/** Chi ha messo un file nel cestino, e quando sparirà. @returns {{ who: string, when: string }} */
export function fateOf(/** @type {Context} */ { me, users, server }, /** @type {Item} */ { trashed_at: trashedAt, trashed_by: trashedBy }) {
  const left = daysLeft(trashedAt ?? Date.now(), server.trash_days);
  return {
    who: trashedBy === null ? '' : trashedBy === me.id ? 'te' : users.find(({ id }) => id === trashedBy)?.display_name ?? 'un utente che non c\'è più',
    when: left ? `tra ${counted(left, 'giorno', 'giorni')}` : 'questa notte',
  };
}

/**
 * Le parole di un file. Se sono le stesse di prima, a schermo non cambia nulla.
 * @param {Item} item
 * @param {{ context: Context, library: import('./library.js').Library, style: import('./entries.js').Style }} options
 */
export function wordsOf(item, { context, library, style: { view, detail, order, everyone } }) {
  const all = classesOf(context, item.class_ids);
  const owner = ownerOf(context, item.owner_id);
  const place = item.placed ? library.path(item.folder_id) : UNPLACED;
  const size = bytes(item.size);
  const [date, modified, created] = [dateOf(item, order?.by ?? 'modified'), item.modified_at, item.created_at].map((time) => ({ short: briefly(time), full: deadline(time) }));
  const fate = detail === 'trash' ? fateOf(context, item) : null;
  const about = fate
    ? [fate.who && `eliminato da ${fate.who}`, `sparisce ${fate.when}`, size]
    : [all.length ? both(all.map((klass) => titleOf(klass, item.subclass_ids))) : 'senza classe', detail === 'archive' && `in ${place}`, size, date.short];
  return {
    // Dove ci sono solo file da classificare, scriverlo su ognuno non direbbe nulla.
    name: item.name, color: all[0]?.color, isLoose: !item.class_ids.length && view.place !== 'unclassified',
    // Nell'elenco di una classe ripeterla su ogni riga non direbbe nulla: di lei si leggono solo le sottoclassi.
    classes: all.map((klass) => ({ name: view.place === 'class' && klass.id === view.id ? partNames(klass, item.subclass_ids) : titleOf(klass, item.subclass_ids), color: klass.color })).filter(({ name }) => name),
    owner, place, isPlaced: item.placed, size, date, modified, created, fate, everyone: everyone?.(item) ?? '',
    spoken: [item.name, ...about, owner && `di ${owner.name}`].filter(Boolean).join(', '),
  };
}
/** @typedef {ReturnType<typeof wordsOf>} Words */

export const kindName = (/** @type {import('../archive.js').Kind} */ kind) => KINDS[kind][1];
