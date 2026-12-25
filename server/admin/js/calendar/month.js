import { iconButton, popup } from '../controls.js';
import { messageOf } from '../dialogs.js';
import { h, swap } from '../dom.js';
import { skeleton } from '../parts.js';
import { agenda, dayHeading, rowsOf } from './agenda.js';
import { swipes } from './drag.js';
import { inBarOrder, lanes } from './layout.js';
import { dots, inksOf, keep, lookOf, others, pressable, signOf, spokenDay, weekdayNames } from './look.js';
import { firstDay, lastDay, monthOf } from './store.js';
import { isPast, parts, startOfWeek } from './time.js';
import { cannotAdd, clock } from './words.js';

// Il mese intero, con le barre che attraversano i giorni; accanto, o sotto se lo schermo è stretto, l'elenco del giorno scelto.

/** @typedef {import('./time.js').Entry} Entry */
/** @typedef {import('./look.js').Item} Item */

/** Sopra le barre sta il numero del giorno. */
const NUMBER = 28;
/** Quanto è alta una riga: dove c'è larghezza si legge comodi; nelle caselle strette come nell'app, tra 13 e 15. */
const [ROOMY, LOWEST, HIGHEST] = [21, 13, 15];
/** Da questa larghezza una casella è comoda; da questa ci sta anche l'ora, e il titolo si legge ancora. */
const [WIDE, AMPLE] = [62, 118];

/** Quante righe di appuntamenti stanno in una settimana alta così, e quanto è alta ognuna; nessuna se resta posto solo per i pallini. */
export function rowsIn(/** @type {number} */ height, /** @type {boolean} */ isWide) {
  const free = height - (isWide ? NUMBER + 2 : 26);
  if (free < 12) return { most: 0, row: 0 };
  if (isWide && free >= 2 * ROOMY) return { most: Math.floor(free / ROOMY), row: ROOMY };
  const most = Math.max(1, Math.floor(free / LOWEST));
  return { most, row: Math.min(HIGHEST, free / most) };
}

/** @param {import('./desk.js').Desk} desk */
export function openMonth(desk) {
  const { store, week } = desk;
  const spinner = h('i', { class: 'cal-spinner', role: 'status', 'aria-label': 'Caricamento' });
  const weeks = h('div', { class: 'cal-weeks', role: 'group', onkeydown: keys });
  const heading = h('div');
  const list = h('ul');
  const state = h('div', { class: 'cal-state' });
  const side = h('section', { class: 'cal-list', 'aria-labelledby': 'mese-giorno' }, heading, state, list);
  const element = h('div', { class: 'cal-view cal-month' }, h('div', { class: 'cal-grid' }, spinner, weekdayNames(week), weeks), side);
  swipes(weeks, desk.turnPage);
  const watcher = new ResizeObserver(() => draw());
  watcher.observe(weeks);
  /** Dove si è cominciato a leggere: un altro giorno comincia dall'alto. */
  let read = -1;

  /** @returns {Item} */
  function cell(/** @type {number} */ day, /** @type {number} */ month, /** @type {boolean} */ isTight) {
    const { day: date } = parts(day);
    const [isToday, isChosen, isOutside] = [day === desk.today(), day === desk.chosen().day, monthOf(day) !== month];
    const label = spokenDay(desk, day);
    const inks = isTight ? inksOf(desk, day) : [];
    return {
      key: `m-${day}`, sign: JSON.stringify([label, isToday, isChosen, isOutside, isTight, inks]),
      make: () => h('button', {
        type: 'button', id: `m-${day}`, class: 'cal-cell', tabindex: isChosen ? 0 : -1, 'aria-label': label, 'aria-pressed': isChosen, 'aria-current': isToday ? 'date' : null, 'data-outside': isOutside ? '' : null,
        'data-rest': week.weekend.has(parts(day).weekday) ? '' : null, onclick: () => desk.pick(day, { by: 'view' }),
        oncontextmenu: (/** @type {any} */ press) => {
          press.preventDefault();
          popup(press.currentTarget, [
            { label: 'Apri il giorno', icon: 'calendar', run: () => desk.pick(day, { view: 'giorno' }) },
            { label: 'Nuovo appuntamento', icon: 'plus', disabled: !desk.canAdd() && cannotAdd(desk.context), run: () => {
              desk.pick(day, { by: 'view' });
              void desk.create();
            } },
          ], { label, at: { x: press.clientX, y: press.clientY } });
        },
      }, h('b', { class: 'cal-number' }, String(date)), isTight && dots(inks)),
    };
  }

  /** Le barre di una settimana. Con la tastiera ci si arriva dall'elenco del giorno. @returns {Item[]} */
  function bars(/** @type {number} */ first, /** @type {number} */ most, /** @type {number} */ row, /** @type {boolean} */ isWide, /** @type {boolean} */ isAmple) {
    const entries = store.between(first, first + 6).sort(inBarOrder);
    const { bars: placed, hidden, rows } = lanes(entries.map((one) => [one.first - first, one.barLast - first]), 7, most);
    const shown = Math.min(rows, most);
    const top = isWide ? NUMBER : 25;
    const place = (/** @type {number} */ from, /** @type {number} */ to, /** @type {number} */ line) => (/** @type {HTMLElement} */ element) => {
      element.style.setProperty('left', `calc(${(from / 7) * 100}% + 2px)`);
      element.style.setProperty('width', `calc(${((to - from + 1) / 7) * 100}% - 4px)`);
      element.style.setProperty('top', `${top + line * row}px`);
      element.style.setProperty('height', `${row - (isWide ? 2 : 1)}px`);
    };
    const items = placed.map(({ index, row: line, from, to }) => {
      const entry = entries[index];
      const look = lookOf(desk.context, entry.event);
      const isBusy = look.kind === 'busy';
      const [starts, ends, past] = [entry.first >= first, entry.barLast <= first + 6, isPast(entry, desk.now())];
      const time = isAmple && !isBusy && !entry.banner && clock(desk.tz(), entry.start);
      // Di un "Occupato" non c'è altro da aprire: premuto, si va al suo giorno.
      const toDay = isBusy ? { onclick: () => desk.pick(Math.max(first, entry.first), { by: 'view' }) } : {};
      return {
        key: `b-${entry.id}`, sign: signOf(desk, entry, time, starts, ends, past, isWide),
        make: () => pressable(desk, entry, { class: 'cal-chip', 'data-before': starts ? null : '', 'data-after': ends ? null : '', 'data-past': past ? '' : null, ...toDay },
          h('span', { 'aria-hidden': true }, time && h('span', { class: 'cal-hour' }, time), isBusy ? (isWide ? `${look.initials} · Occupato` : look.initials) : look.title)),
        place(/** @type {HTMLElement} */ element) {
          element.toggleAttribute('data-open', desk.opened() === entry.id);
          place(from, to, line)(element);
        },
      };
    });
    return [...items, ...hidden.flatMap((some, i) => (some === 0 ? [] : [{
      key: `piu-${i}`, sign: `${some} ${isWide}`,
      make: () => h('button', { type: 'button', tabindex: -1, class: 'cal-rest', 'aria-label': `${others(some)}, ${desk.words().day(first + i)}`, onclick: () => desk.pick(first + i, { by: 'view' }) },
        isWide ? `+${some} ${some === 1 ? 'altro' : 'altri'}` : `+${some}`),
      place: place(i, i, shown - 1),
    }]))];
  }

  function draw() {
    const { day: chosen } = desk.chosen();
    const month = monthOf(chosen);
    const start = startOfWeek(firstDay(month), week.first);
    const count = Math.ceil((lastDay(month) - start + 1) / 7);
    const width = (weeks.clientWidth || 910) / 7;
    const isWide = width >= WIDE;
    const { most, row } = rowsIn((weeks.clientHeight || 600) / count, isWide);
    weeks.setAttribute('aria-label', desk.title());
    element.toggleAttribute('data-wide', isWide);
    spinner.hidden = store.isLoaded(month) || store.failure(month) !== null;
    keep(weeks, Array.from({ length: count }, (_, i) => start + 7 * i).map((first) => ({
      key: `settimana-${first}`, sign: '', make: () => h('div', { class: 'cal-week' }, h('div', { class: 'cal-cells' }), h('div', { class: 'cal-bars' })),
      place(/** @type {HTMLElement} */ line) {
        keep(/** @type {HTMLElement} */ (line.firstElementChild), Array.from({ length: 7 }, (_, i) => cell(first + i, month, most === 0)));
        keep(/** @type {HTMLElement} */ (line.lastElementChild), most ? bars(first, most, row, isWide, width >= AMPLE) : []);
      },
    })));
    drawList(chosen);
  }

  /** Che cosa sta al posto dell'elenco, l'ultima volta. */
  let waiting = '';
  function drawList(/** @type {number} */ day) {
    const month = monthOf(day);
    keep(heading, [{
      key: 'testa', sign: desk.words().heading(day), make: () => h('div', { class: 'cal-list-title' }, dayHeading(desk, day, 'mese-giorno'),
        iconButton({ icon: 'calendar', label: 'Apri il giorno', id: 'mese-apri', onclick: () => desk.pick(desk.chosen().day, { view: 'giorno' }) })),
    }]);
    const error = store.failure(month);
    const now = store.isLoaded(month) ? '' : error ? messageOf(error) : 'attesa';
    if (now !== waiting) {
      waiting = now;
      swap(state, now === 'attesa' ? skeleton(3) : now && [h('p', { class: 'hint' }, now), h('button', { type: 'button', onclick: () => store.refresh() }, 'Riprova')]);
    }
    keep(list, now ? [] : agenda(day, day, { today: desk.today(), focus: day, now: desk.now(), events: store.day }).flatMap((one) => (one.kind === 'day' ? rowsOf(desk, day, one.rows, 'l') : [])));
    if (read !== day) side.scrollTop = 0;
    read = day;
  }

  /** Le frecce scelgono il giorno, Pagina su e giù il mese; Invio porta agli appuntamenti di quel giorno. */
  function keys(/** @type {KeyboardEvent} */ event) {
    const { day } = desk.chosen();
    const start = startOfWeek(day, week.first);
    const next = { ArrowLeft: day - 1, ArrowRight: day + 1, ArrowUp: day - 7, ArrowDown: day + 7, Home: start, End: start + 6 }[event.key];
    const isOnChosen = document.activeElement?.id === `m-${day}`;
    if (event.key === 'Enter' && isOnChosen) {
      const first = /** @type {HTMLElement | null} */ (list.querySelector('button'));
      if (!first) return;
      event.preventDefault();
      return first.focus();
    }
    const page = { PageUp: -1, PageDown: 1 }[event.key];
    if ((next ?? page) === undefined || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    if (page) desk.turnPage(page);
    else desk.pick(/** @type {number} */ (next), { by: 'view' });
    // Il fuoco va sulla casella nuova appena c'è, anche se è in un altro mese.
    queueMicrotask(() => document.getElementById(`m-${desk.chosen().day}`)?.focus());
  }
  return { element, draw, stop: () => watcher.disconnect() };
}
