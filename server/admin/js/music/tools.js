import { popup, searchBox } from '../controls.js';
import { h, swap } from '../dom.js';
import { icon } from '../icons.js';
import { tile } from '../parts.js';

// Che cosa guardare e in che ordine: le classi, sopra tutta la sezione; la ricerca e l'ordine, sopra un elenco.

/**
 * Il filtro per classe, uno solo per tutta la musica. Compare quando c'è davvero da scegliere.
 * @param {import('./desk.js').Desk} desk
 * @param {(classId: string) => void} pick
 */
export function openFilter({ library }, pick) {
  const element = h('div', { class: 'music-classes', role: 'group', 'aria-label': 'Classe' });
  let drawn = '';
  const chip = (/** @type {string} */ id, /** @type {boolean} */ isOn, /** @type {Record<string, any>} */ props, /** @type {import('../dom.js').Child[]} */ ...children) =>
    h('button', { type: 'button', id: `classe-${id}`, class: 'filter', 'aria-pressed': String(isOn), 'data-on': isOn ? 'true' : null, ...props }, ...children);
  return {
    element,
    draw(/** @type {boolean} */ isWanted) {
      const { classes, classId } = library;
      const isShown = isWanted && (classes.length > 1 || classId !== '');
      element.hidden = !isShown;
      const text = JSON.stringify([classId, classes]);
      if (!isShown || text === drawn) return;
      drawn = text;
      swap(element, chip('tutte', !classId, { 'aria-label': 'Tutte le classi', onclick: () => pick('') }, h('span', {}, 'Tutte')), classes.map((klass) =>
        chip(klass.id, klass.id === classId, { title: klass.name, style: { '--c': klass.color }, onclick: () => pick(klass.id === classId ? '' : klass.id) }, tile(klass), h('span', {}, klass.name))));
      // Su uno schermo stretto la riga scorre di lato: quella scelta sta in mezzo.
      const chosen = /** @type {HTMLElement | null} */ (element.querySelector('[data-on]'));
      if (chosen) element.scrollLeft = chosen.offsetLeft - element.offsetLeft - (element.clientWidth - chosen.offsetWidth) / 2;
    },
  };
}

/**
 * La riga che resta in vista sopra un elenco: la ricerca, e l'ordine se si può scegliere.
 * @template {string} T
 * @param {{ label: string, words: string, find: (words: string) => void, orders?: Record<T, string>, order?: () => T, pick?: (order: T) => void }} options
 */
export function openTools({ label, words, find, orders, order, pick }) {
  const search = searchBox({ label, value: words, id: 'cerca-qui', onsearch: find });
  const place = h('div', { class: 'music-order' });
  const entries = () => [{ heading: 'Ordina per' }, .../** @type {[T, string][]} */ (Object.entries(orders ?? {})).map(([value, name]) => ({ label: name, checked: value === order?.(), run: () => pick?.(value) }))];
  const element = h('div', { class: 'music-tools' }, search.element, place);
  /** `isIdle`: non c'è nulla da cercare, né da ordinare. */
  function draw(isIdle = false) {
    element.hidden = isIdle && !element.contains(document.activeElement);
    const now = order?.();
    if (!orders || !now || place.dataset['order'] === now) return;
    place.dataset['order'] = now;
    swap(place, h('button', {
      type: 'button', id: 'ordine', class: 'filter order', 'aria-haspopup': 'menu', 'aria-label': `Ordina per: ${orders[now]}`, title: `Ordina per: ${orders[now]}`,
      onclick: (/** @type {any} */ event) => popup(event.currentTarget, entries(), { label: 'Ordina per' }),
    }, icon('sort'), h('span', {}, orders[now])));
  }
  draw();
  return { element, draw };
}
