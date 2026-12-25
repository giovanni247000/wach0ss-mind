import { iconButton } from '../controls.js';
import { dialog } from '../dialogs.js';
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { dots, inksOf, keep, spokenDay, weekdayNames } from './look.js';
import { LIMITS, firstDay, monthOf } from './store.js';
import { dayNumber, dayText, startOfWeek } from './time.js';
import { monthTitle } from './words.js';

// Il mese piccolo accanto al menu: si sfoglia senza spostare la vista, e premendo un giorno ci si va.

/** Sempre sei settimane: sfogliando, ciò che sta sotto non si sposta. */
const WEEKS = 6;

/** "Vai a una data": per i giorni troppo lontani da raggiungere sfogliando. */
export async function askDay(/** @type {import('./desk.js').Desk} */ desk) {
  const chosen = await dialog('Vai a una data', (close) => {
    const input = h('input', { type: 'date', id: 'data-scelta', min: dayText(LIMITS.first), max: dayText(LIMITS.last), value: dayText(desk.chosen().day), required: true });
    return [h('form', { class: 'group', onsubmit: (/** @type {Event} */ event) => {
      event.preventDefault();
      if (input.value) close(input.value);
    } }, h('div', { class: 'field' }, h('label', { for: 'data-scelta' }, 'Giorno'), input),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'primary' }, 'Vai'), h('button', { type: 'button', onclick: () => close() }, 'Chiudi')))];
  });
  if (chosen) desk.pick(dayNumber(chosen));
}

/** @param {import('./desk.js').Desk} desk */
export function openMini(desk) {
  const { week } = desk;
  /** Il mese sfogliato, e la scelta a cui apparteneva: scegliendo un giorno si torna a quel mese. */
  let shown = monthOf(desk.chosen().day);
  let stamp = -1;
  const title = h('button', { type: 'button', id: 'mini-mese', class: 'cal-mini-title', title: 'Vai a una data', onclick: () => void askDay(desk) });
  const grid = h('div', { class: 'cal-mini-days', role: 'group', onkeydown: keys });
  const turn = (/** @type {number} */ step) => {
    shown = Math.min(Math.max(shown + step, monthOf(LIMITS.first)), monthOf(LIMITS.last));
    draw();
  };
  const [back, on] = [iconButton({ icon: 'left', label: 'Mese prima', onclick: () => turn(-1) }), iconButton({ icon: 'right', label: 'Mese dopo', onclick: () => turn(1) })];
  const element = h('div', { class: 'cal-mini' }, h('div', { class: 'cal-mini-head' }, title, back, on), weekdayNames(week), grid);

  function draw() {
    const { day: chosen, stamp: now } = desk.chosen();
    if (now !== stamp) shown = monthOf(chosen);
    stamp = now;
    desk.also('mese piccolo', [shown]);
    const text = monthTitle(firstDay(shown));
    keep(title, [{ key: 'nome', sign: text, make: () => h('span', {}, text) }, { key: 'freccia', sign: '', make: () => icon('down') }]);
    grid.setAttribute('aria-label', text);
    const start = startOfWeek(firstDay(shown), week.first);
    const { days } = desk.view();
    const isSearching = desk.search() !== null;
    keep(grid, Array.from({ length: WEEKS * 7 }, (_, i) => {
      const day = start + i;
      const isOutside = monthOf(day) !== shown;
      const [isToday, isChosen] = [day === desk.today(), day === chosen && !isSearching];
      const isShown = days > 1 && !isSearching && day >= desk.first() && day < desk.first() + days;
      const inks = isOutside ? [] : inksOf(desk, day);
      const label = spokenDay(desk, day);
      return {
        key: `${i}`, sign: JSON.stringify([day, label, isToday, isChosen, isShown, isOutside, inks]),
        make: () => h('button', {
          type: 'button', id: `g-${day}`, class: 'cal-mini-day', tabindex: -1, 'aria-label': label, 'aria-pressed': isChosen, 'aria-current': isToday ? 'date' : null,
          'data-outside': isOutside ? '' : null, 'data-shown': isShown ? '' : null, onclick: () => desk.pick(day),
        }, h('b', { class: 'cal-number' }, String(Number(dayText(day).slice(8)))), dots(inks)),
      };
    }));
    // Con Tab si entra una volta sola: sul giorno scelto, o sul primo del mese che si sta sfogliando.
    const buttons = /** @type {HTMLElement[]} */ ([...grid.children]);
    const reached = buttons.find((one) => one === document.activeElement) ?? buttons.find((one) => one.id === `g-${chosen}`) ?? buttons.find((one) => one.id === `g-${firstDay(shown)}`);
    if (reached) reached.tabIndex = 0;
  }

  function keys(/** @type {KeyboardEvent} */ event) {
    const from = Number(document.activeElement?.id.slice(2));
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    if (!step || !from || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    const day = Math.min(Math.max(from + step, LIMITS.first), LIMITS.last);
    if (monthOf(day) !== shown) {
      shown = monthOf(day);
      draw();
    }
    document.getElementById(`g-${day}`)?.focus();
    draw();
  }
  return { element, draw };
}
