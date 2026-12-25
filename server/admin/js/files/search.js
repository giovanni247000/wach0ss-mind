import { h } from '../dom.js';
import { compare } from '../format.js';
import { icon } from '../icons.js';
import { tile } from '../parts.js';
import { hasFilters } from './filters.js';
import { kindName } from './words.js';

// Cercare in tutto l'archivio: mentre si scrive si propongono filtri e cartelle, e sotto si vedono i file.

/** @typedef {import('./address.js').View} View */
/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('../archive.js').Kind} Kind */
/** @typedef {import('../parts.js').Class} Class */
/** Un filtro da proporre. @typedef {{ klass: Class, kind?: undefined } | { kind: Kind, klass?: undefined }} Hint */

/** Le parole con cui si può cercare un tipo di file, oltre al suo nome. «Altro» non si propone. @type {[kind: Kind, words: string[]][]} */
const KIND_WORDS = [['image', ['Foto']], ['video', ['Filmati']], ['audio', ['Musica', 'Note vocali']], ['document', ['PDF']], ['archive', ['ZIP']]];
/** Oltre questi i file sotto si allontanerebbero troppo. */
const MOST_FOLDERS = 8;
/** Con pochi risultati dividerli per tipo confonde e basta. */
const FEW = 6;

/** Accenti e maiuscole non contano. */
const folded = (/** @type {string} */ text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
export const tidy = (/** @type {string} */ text) => text.trim().replace(/\s+/g, ' ');
/** Non si è ancora detto che cosa cercare. */
export const isIdle = (/** @type {View} */ view) => !view.text && !hasFilters(view);

/** I filtri da proporre: tutti finché non si scrive, poi quelli che cominciano come ciò che si è scritto. @returns {Hint[]} */
export function hintsFor(/** @type {View} */ { text, kinds, classes: ids }, /** @type {Class[]} */ classes) {
  /** @type {{ hint: Hint, words: string[] }[]} */
  const free = [
    ...classes.filter(({ id, area }) => area === 'files' && !ids.includes(id)).map((klass) => ({ hint: { klass }, words: [klass.name] })),
    ...KIND_WORDS.filter(([kind]) => !kinds.includes(kind)).map(([kind, words]) => ({ hint: { kind }, words: [kindName(kind), ...words] })),
  ];
  if (!text) return kinds.length || ids.length ? [] : free.map(({ hint }) => hint);
  const wanted = folded(text);
  return free.filter(({ words }) => words.map(folded).some((word) => word.startsWith(wanted) || word.includes(` ${wanted}`))).map(({ hint }) => hint);
}

/** Le proprie cartelle che hanno nel nome tutte le parole scritte. Con un filtro si cercano file, non cartelle. */
export function foldersFor(/** @type {View} */ view, /** @type {import('../folders.js').Folder[]} */ folders) {
  const words = folded(view.text).split(' ').filter(Boolean);
  if (!words.length || hasFilters(view)) return [];
  return folders.filter(({ name }) => words.every((word) => folded(name).includes(word))).sort((a, b) => compare(a.name, b.name)).slice(0, MOST_FOLDERS);
}

/** I risultati divisi per tipo, a partire da quello con il file più recente. Finché mancano delle pagine restano insieme: i gruppi cambierebbero sotto gli occhi. @returns {import('./entries.js').Section[]} */
export function groupsOf(/** @type {Item[]} */ items, /** @type {boolean} */ isAll) {
  const groups = isAll && items.length > FEW ? [...Map.groupBy(items, ({ kind }) => kind)] : [];
  return groups.length > 1 ? groups.map(([kind, group]) => ({ title: kindName(kind), items: group })) : [{ items }];
}

/** Le proposte sotto il campo di ricerca. @returns {Node[]} */
export function hintSections(/** @type {View} */ view, /** @type {Class[]} */ classes, /** @type {(changes: Partial<View>) => void} */ pick) {
  const hints = hintsFor(view, classes);
  const buttons = (/** @type {Hint[]} */ some) => h('div', { class: 'hints' }, some.map(({ klass, kind }) => klass
    ? h('button', { type: 'button', class: 'filter', style: { '--c': klass.color }, onclick: () => pick({ classes: [...view.classes, klass.id] }) }, tile(klass), h('span', {}, klass.name))
    : h('button', { type: 'button', class: 'filter', onclick: () => pick({ kinds: [...view.kinds, kind] }) }, icon(kind), h('span', {}, view.text ? `Tipo: ${kindName(kind)}` : kindName(kind)))));
  const part = (/** @type {string} */ title, /** @type {Hint[]} */ some) => (some.length ? [h('section', { class: 'hint-group' }, h('h2', { class: 'entries-title' }, title), buttons(some))] : []);
  if (view.text) return part('Filtra', hints);
  return [...part('Cerca in una classe', hints.filter(({ klass }) => klass)), ...part('Cerca in un tipo di file', hints.filter(({ kind }) => kind))];
}
