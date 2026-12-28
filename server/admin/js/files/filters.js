import { KINDS } from '../archive.js';
import { popup, segmented } from '../controls.js';
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { avatar, byName, tile } from '../parts.js';
import { SORTS, nextOrder } from './order.js';
import { both, kindName } from './words.js';

// La riga sopra un elenco: che cosa si vuole vedere, in che ordine, in che forma.

/** @typedef {import('./address.js').View} View */
/** @typedef {import('./order.js').Order} Order */
/** @typedef {'list' | 'grid'} Look */
/**
 * Un filtro: `rest` è ciò che si legge quando non filtra, `none` la voce che lo toglie.
 * @typedef {{ id: string, label: string, rest: string, none: string, value: string, color?: string, mark?: Node, options: import('../controls.js').Entry[], onclear: () => void }} Filter
 */

const button = (/** @type {Filter} */ { id, label, rest, none, value, color, mark, options, onclear }) =>
  h('button', {
    type: 'button', id: `filtro-${id}`, class: 'filter', style: color ? { '--c': color } : {}, 'data-on': value ? 'true' : null, 'aria-haspopup': 'menu', 'aria-label': `${label}: ${value || none}`, title: value || null,
    onclick: (/** @type {any} */ event) => popup(event.currentTarget, [{ label: none, checked: !value, run: onclear }, '-', ...options], { label }),
  }, mark, h('span', {}, value || rest), icon('down'));

/** Toglie o aggiunge: nella ricerca si può volerne più d'uno. @template T @param {T[]} list @param {T} one @returns {T[]} */
const toggled = (list, one) => (list.includes(one) ? list.filter((other) => other !== one) : [...list, one]);

/**
 * I filtri di una schermata.
 * @param {import('../parts.js').Context} context
 * @param {View} view
 * @param {(changes: Partial<View>) => void} change
 * @returns {Node[]}
 */
export function filtersOf({ me, users, classes }, view, change) {
  const { place, kinds, person, part } = view;
  const isSearch = place === 'search';
  if (!isSearch && place !== 'class' && place !== 'unplaced' && place !== 'recent') return [];
  const all = /** @type {import('../archive.js').Kind[]} */ (Object.keys(KINDS));
  /** @type {Filter[]} */
  const filters = [{
    id: 'tipo', label: 'Filtra per tipo', rest: 'Tipo', none: 'Tutti i tipi', value: both(kinds.map(kindName)), onclear: () => change({ kinds: [] }),
    options: all.map((kind) => ({ label: kindName(kind), checked: kinds.includes(kind), run: () => change({ kinds: isSearch ? toggled(kinds, kind) : [kind] }) })),
  }];
  const others = classes.filter(({ id, area }) => area === 'files' && (isSearch || id !== view.id));
  const chosen = others.filter(({ id }) => view.classes.includes(id));
  if (others.length && (isSearch || place === 'class')) {
    const names = both(chosen.map(({ name }) => name));
    filters.push({
      id: 'classe', label: isSearch ? 'Filtra per classe' : 'Classi in comune', rest: isSearch ? 'Classe' : 'Classi in comune', none: isSearch ? 'Tutte le classi' : 'Qualsiasi',
      value: names && (isSearch ? names : `Anche in ${names}`), color: chosen[0]?.color, mark: chosen[0] && tile(chosen[0]), onclear: () => change({ classes: [] }),
      options: others.map(({ id, name }) => ({ label: name, checked: view.classes.includes(id), run: () => change({ classes: isSearch ? toggled(view.classes, id) : [id] }) })),
    });
  }
  const page = classes.find(({ id }) => place === 'class' && id === view.id);
  if (page?.subclasses?.length) {
    // I file che c'erano prima delle sottoclassi, o arrivati da un'app che non le conosce.
    const all = [...page.subclasses, { id: 'none', name: 'Senza sottoclasse' }];
    const now = all.find(({ id }) => id === part);
    filters.unshift({
      id: 'sottoclasse', label: 'Filtra per sottoclasse', rest: 'Sottoclasse', none: 'Tutte le sottoclassi', value: now?.name ?? '', color: now && page.color, onclear: () => change({ part: null }),
      options: all.map(({ id, name }) => ({ label: name, checked: id === part, run: () => change({ part: id }) })),
    });
  }
  if (me.role === 'admin' && place === 'class') {
    const one = users.find(({ id }) => id === person);
    filters.push({
      id: 'persona', label: 'Filtra per persona', rest: 'Per persona', none: 'Tutte le persone', value: one?.display_name ?? '', color: one?.color, mark: one && avatar(one), onclear: () => change({ person: null }),
      options: [...users].sort(byName).map(({ id, display_name: name, active }) => ({ label: active ? name : `${name} (disattivato)`, checked: id === person, run: () => change({ person: id }) })),
    });
  }
  const isOn = filters.some(({ value }) => value);
  return [...filters.map(button), ...(isOn ? [h('button', { type: 'button', id: 'filtro-via', class: 'quiet', onclick: () => change({ kinds: [], classes: [], person: null, part: null }) }, 'Togli i filtri')] : [])];
}
export const hasFilters = (/** @type {View} */ { kinds, classes, person, part }) => kinds.length > 0 || classes.length > 0 || person !== null || !!part;

const way = (/** @type {boolean} */ isDown) => (isDown ? 'Decrescente' : 'Crescente');
/** Le voci per cambiare ordine. Nella ricerca si parte da ciò che è più nuovo, che non è tra queste. @returns {import('./actions.js').Entries} */
export const orderEntries = (/** @type {Order} */ order, /** @type {(next: Order) => void} */ pick) => [
  ...SORTS.map(([by, label]) => ({ label, checked: order.by === by, run: () => pick(nextOrder(order, by)) })),
  ...(order.by === 'recent' ? [] : [/** @type {const} */ ('-'), ...[false, true].map((desc) => ({ label: way(desc), checked: order.desc === desc, run: () => pick({ ...order, desc }) }))]),
];
export function orderButton(/** @type {Order} */ order, /** @type {(next: Order) => void} */ pick) {
  const name = SORTS.find(([by]) => by === order.by)?.[1] ?? 'Più recenti';
  return h('button', { type: 'button', id: 'ordine', class: 'filter order', 'aria-haspopup': 'menu', 'aria-label': `Ordina per: ${name}, ${way(order.desc).toLowerCase()}`, title: `Ordina per: ${name}`,
    onclick: (/** @type {any} */ event) => popup(event.currentTarget, orderEntries(order, pick), { label: 'Ordina per' }) }, icon('sort'), h('span', {}, name), icon(order.desc ? 'down' : 'up'));
}

/** @type {[look: Look, label: string, icon: string][]} */
const LOOKS = [['list', 'Elenco', 'list'], ['grid', 'Griglia', 'grid']];
/** @returns {import('./actions.js').Entries} */
export const lookEntries = (/** @type {Look} */ look, /** @type {(next: Look) => void} */ pick) => LOOKS.map(([value, label]) => ({ label, checked: value === look, run: () => pick(value) }));
export const lookPicker = (/** @type {Look} */ look, /** @type {(next: Look) => void} */ pick) =>
  segmented({ label: 'Aspetto', value: look, options: LOOKS.map(([value, label, mark]) => ({ value, label, icon: mark })), onpick: (value) => pick(/** @type {Look} */ (value)) });
