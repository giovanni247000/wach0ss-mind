import { iconButton } from '../controls.js';
import { h } from '../dom.js';
import { inBarOrder, lanes } from './layout.js';
import { keep, lookOf, others, pressable, signOf } from './look.js';

// In cima alle ore, sempre in vista: ciò che dura tutto il giorno, o almeno ventiquattr'ore.

/** @typedef {import('./time.js').Entry} Entry */
/** Quante righe se ne vedono: poche, o molte dopo averla aperta. */
const [FEW, MANY] = [2, 7];
/** Quanto è alta una riga. */
const ROW = 24;

/**
 * @param {import('./desk.js').Desk} desk
 * @param {{ count: number, entries: WeakMap<Element, Entry>, redraw: () => void }} options `count`: quanti giorni; `entries`: di ogni riquadro il suo appuntamento, anche per la tastiera e per chi trascina
 */
export function openBand(desk, { count, entries, redraw }) {
  let isOpen = false;
  const corner = h('div', { class: 'cal-corner' });
  const element = h('div', { class: 'cal-band' });

  function unfold() {
    isOpen = !isOpen;
    redraw();
  }
  const put = (/** @type {number} */ from, /** @type {number} */ to, /** @type {number} */ row) => (/** @type {HTMLElement} */ bar) => {
    bar.style.setProperty('left', `calc(${(from / count) * 100}% + 2px)`);
    bar.style.setProperty('width', `calc(${((to - from + 1) / count) * 100}% - 4px)`);
    bar.style.setProperty('top', `${row * ROW + 2}px`);
  };

  /** Le barre, e i "+N" dei giorni in cui non ci stanno tutte. */
  function bars(/** @type {number[]} */ days, /** @type {Entry[]} */ list, /** @type {ReturnType<typeof lanes>} */ { bars: placed, hidden }, /** @type {number} */ shown) {
    const items = placed.map(({ index, row, from, to }) => {
      const entry = list[index];
      const look = lookOf(desk.context, entry.event);
      const [starts, ends] = [entry.first >= days[0], entry.last <= days[count - 1]];
      const place = put(from, to, row);
      return {
        key: `f-${entry.id}`, sign: signOf(desk, entry, starts, ends, to > from), at: from * 100 + row,
        make: () => pressable(desk, entry, { id: `f-${entry.id}`, class: 'cal-bar', 'data-before': starts ? null : '', 'data-after': ends ? null : '' },
          h('span', { 'aria-hidden': true }, look.kind === 'busy' ? [h('b', {}, look.initials), to > from && ' Occupato'] : look.title)),
        place(/** @type {HTMLElement} */ bar) {
          entries.set(bar, entry);
          bar.toggleAttribute('data-open', desk.opened() === entry.id);
          place(bar);
        },
      };
    });
    const rest = hidden.flatMap((some, i) => (some === 0 ? [] : [{
      key: `piu-${i}`, sign: `${some} ${isOpen} ${days[i]}`, at: i * 100 + shown - 1,
      // Aprendo la fascia se ne vedono altri; se è già aperta, tutti gli altri sono nell'agenda di quel giorno.
      make: () => h('button', {
        type: 'button', tabindex: -1, id: `q-${days[i]}`, class: 'cal-more', 'aria-label': `${others(some)}, ${desk.words().day(days[i])}`,
        onclick: () => (isOpen ? desk.pick(days[i], { view: 'agenda' }) : unfold()),
      }, `+${some}`),
      place: put(i, i, shown - 1),
    }]));
    // Si leggono da sinistra a destra.
    return [...items, ...rest].sort((a, b) => a.at - b.at);
  }

  function draw(/** @type {number[]} */ days) {
    const most = isOpen ? MANY : FEW;
    const list = desk.store.between(days[0], days[count - 1]).filter((one) => one.banner).sort(inBarOrder);
    const placed = lanes(list.map((one) => [one.first - days[0], one.last - days[0]]), count, most);
    const shown = Math.min(placed.rows, most);
    element.style.setProperty('--h', String(shown));
    element.hidden = shown === 0;
    keep(element, bars(days, list, placed, shown));
    // Accanto: che cos'è, o la freccia per vederla tutta.
    const text = isOpen ? 'Riduci gli appuntamenti di tutto il giorno' : 'Mostra tutti gli appuntamenti di tutto il giorno';
    keep(corner, placed.rows > FEW ? [{ key: 'fascia', sign: text, make: () => iconButton({ icon: isOpen ? 'up' : 'down', label: text, id: 'fascia', 'aria-expanded': isOpen, onclick: unfold }) }]
      : shown ? [{ key: 'nome', sign: '', make: () => h('span', { class: 'cal-allday' }, 'tutto il giorno') }] : []);
  }
  return { corner, element, draw };
}
