import { h, throttle } from '../dom.js';
import { openBand } from './band.js';
import { openDrag, swipes } from './drag.js';
import { dayColumn } from './layout.js';
import { dots, inksOf, keep, lookOf, others, pressable, signOf, spokenDay, timeOf } from './look.js';
import { monthOf } from './store.js';
import { HOUR, instant, minuteOf, parts, segments } from './time.js';
import { WEEKDAYS, clock, hours as span } from './words.js';

// Giorno, 3 giorni, Settimana: le ore una sotto l'altra, i giorni affiancati, in cima ciò che dura tutto il giorno. Le ore del giorno sono sempre 24, anche quando l'ora cambia.

/** @typedef {import('./time.js').Entry} Entry */
/** @typedef {import('./look.js').Item} Item */

/** Quanto è alta un'ora: la più bassa, quella di partenza, la più alta. */
const [LOWEST, USUAL, HIGHEST] = [34, 56, 190];
/** Sotto questa larghezza un riquadro è stretto: l'orario non ci sta più; sotto quest'altra ci sta solo l'inizio. */
const [NARROW, SHORT] = [62, 84];
/** Più stretto di così anche un "+3" si scrive in verticale. */
const UPRIGHT = 22;
/** L'inizio di una giornata in cui non c'è niente. */
const MORNING = 9 * 60;
const letters = new Intl.Segmenter('it', { granularity: 'grapheme' });

/** Quante righe di titolo ci stanno, se sotto c'è posto anche per l'orario, e come si scrive dove manca la larghezza. */
export function measures(/** @type {number} */ w, /** @type {number} */ height, /** @type {boolean} */ isFirm) {
  const usable = w - (isFirm ? 6 : 4);
  const line = w < NARROW ? 14 : 16;
  const free = height - (height < 26 ? 4 : 8);
  if (usable < 7) return { lines: 0, letters: 0, upright: false, time: false };
  if (usable < 24) return { lines: 1, letters: height >= 40 ? 0 : usable >= 19 ? 3 : usable >= 13 ? 2 : 1, upright: height >= 40, time: false };
  const time = w >= NARROW && free >= line + 13;
  return { lines: Math.max(1, Math.floor((free - (time ? 14 : 0)) / line)), letters: 0, upright: false, time };
}

/** Mette un elemento al suo posto, in pixel. */
const put = (/** @type {HTMLElement} */ element, /** @type {Record<string, number>} */ box) => {
  for (const [name, value] of Object.entries(box)) element.style.setProperty(name, `${value}px`);
};

/** @param {import('./desk.js').Desk} desk */
export function openHours(desk) {
  const { store, week, context: { prefs } } = desk;
  const { days: count } = desk.view();
  const gone = new AbortController();
  let hour = Math.min(HIGHEST, Math.max(LOWEST, prefs.get('calendar.hour', USUAL)));
  /** Ingrandendo si va per frazioni di pixel; si disegna per pixel interi. */
  let exact = hour;
  /** Si è scorso a mano: da allora le ore restano dove sono. */
  let touched = false;
  let expected = 0;
  let followed = -1;
  let page = -1;
  /** Dove mettere il fuoco appena disegnato. @type {string | null} */
  let wish = null;
  /** @type {WeakMap<Element, Entry>} */
  const entries = new WeakMap();

  const spinner = h('i', { class: 'cal-spinner', role: 'status', 'aria-label': 'Caricamento' });
  const heads = h('div', { class: 'cal-heads', hidden: count === 1 });
  const band = openBand(desk, { count, entries, redraw: draw });
  const labels = h('div', { class: 'cal-labels', 'aria-hidden': true }, Array.from({ length: 23 }, (_, i) => h('span', { style: { '--n': String(i + 1) } }, `${i + 1}:00`)), h('b'));
  const columns = h('div', { class: 'cal-columns' });
  const rows = h('div', { class: 'cal-rows' }, labels, columns);
  const scroller = h('div', { class: 'cal-hours', tabindex: 0, role: 'group', onscroll: () => (touched ||= Math.abs(scroller.scrollTop - expected) > 2), onwheel: zoom, ongesturestart: pinch },
    h('div', { class: 'cal-top' }, spinner, band.corner, h('div', {}, heads, band.element)), rows);
  const element = h('div', { class: 'cal-view', style: { '--n': String(count) }, onkeydown: keys, onfocusin: (/** @type {FocusEvent} */ event) => roam(/** @type {HTMLElement} */ (event.target)) }, scroller);

  const days = () => Array.from({ length: count }, (_, i) => desk.first() + i);
  const width = () => (columns.clientWidth || 910) / count;
  /** Com'è adesso ciò che si è preso: se mentre lo si trascinava un altro gli ha cambiato il titolo, si sposta lo stesso; se gli ha cambiato l'orario no, e lo si dice. */
  const latest = (/** @type {Entry} */ { event }) => {
    const now = store.find(event.id, event.occurrence);
    return now?.start === event.start && now?.end === event.end ? now : event;
  };
  const drag = openDrag({
    columns, scroller, signal: gone.signal, canAdd: desk.canAdd, entryOf: (block) => entries.get(block), redraw: draw,
    plane: () => ({ tz: desk.tz(), first: desk.first(), days: count, width: width(), hour }),
    press(minute) {
      const start = instant(desk.tz(), desk.first(), Math.floor(minute / 30) * 30);
      drag.outline({ start, end: start + HOUR }, desk.create({ start, end: start + HOUR }));
    },
    move: (entry, times) => desk.changes.reschedule(latest(entry), times), create: (times) => desk.create(times),
  });
  desk.onshow = drag.settle;
  swipes(columns, (step) => void (drag.ghost() || desk.turnPage(step)));
  const watcher = new ResizeObserver(() => draw());
  watcher.observe(scroller);

  // ——— Riquadri ———

  /** @returns {Item} */
  function block(/** @type {ReturnType<typeof dayColumn>['blocks'][number]} */ { entry, segment, x, y, w, h: height }) {
    const { event } = entry;
    const look = lookOf(desk.context, event);
    const isBusy = look.kind === 'busy';
    const size = measures(w, height, look.kind === 'firm');
    const title = isBusy ? (w < NARROW ? look.initials : [h('b', {}, look.initials), ' Occupato']) : size.letters ? [...letters.segment(look.title)].slice(0, size.letters).map((one) => one.segment).join('') : look.title;
    const time = w >= SHORT ? timeOf(desk, entry) : !segment.before && clock(desk.tz(), entry.start);
    const edges = event.can.edit && !isBusy && height >= 18;
    const id = `o-${segment.day}-${entry.id}`;
    return {
      key: id, sign: signOf(desk, entry, size, time, w < NARROW, height < 26, segment.before, segment.after, edges),
      make: () => pressable(desk, entry, {
        id, class: 'cal-block', 'data-before': segment.before ? '' : null, 'data-after': segment.after ? '' : null, 'data-tight': w < NARROW ? '' : null, 'data-low': height < 26 ? '' : null,
        'data-upright': size.upright ? '' : null, 'data-single': size.lines === 1 && !size.upright && !size.letters ? '' : null, style: { '--n': String(size.lines) },
      }, h('span', { class: 'cal-face', 'aria-hidden': true }, size.lines > 0 && h('span', { class: 'cal-name' }, title),
        size.time && !isBusy && [time && h('span', {}, time), event.location && h('span', {}, event.location)]),
      edges && !segment.before && h('i', { class: 'cal-grip', 'data-edge': 'start' }), edges && !segment.after && h('i', { class: 'cal-grip', 'data-edge': 'end' })),
      place(element) {
        entries.set(element, entry);
        put(element, { left: x, top: y, width: w, height });
        element.toggleAttribute('data-thin', height < 40);
        element.toggleAttribute('data-lifted', drag.ghost()?.entry?.id === entry.id);
        element.toggleAttribute('data-open', desk.opened() === entry.id);
      },
    };
  }

  /** @returns {Item} */
  function moreButton(/** @type {number} */ day, /** @type {ReturnType<typeof dayColumn>['more'][number]} */ { minute, count: hidden, x, y, w, h: height }) {
    return {
      key: `piu-${minute}`, sign: `${hidden} ${w < UPRIGHT}`,
      make: () => h('button', {
        type: 'button', tabindex: -1, id: `p-${day}-${minute}`, class: 'cal-more', 'data-upright': w < UPRIGHT ? '' : null, 'aria-label': `${others(hidden)}, ${desk.words().day(day)}`,
        onclick: () => desk.pick(day, { view: 'giorno', minute }),
      }, `+${hidden}`),
      place: (element) => put(element, { left: x, top: y, width: w, height }),
    };
  }

  /** La sagoma di ciò che si trascina, o dell'ora premuta: un pezzo per ogni giorno che tocca. @returns {Item[]} */
  function outline(/** @type {number} */ day) {
    const ghost = drag.ghost();
    if (!ghost) return [];
    const look = ghost.entry && lookOf(desk.context, ghost.entry.event);
    const time = span(desk.tz(), ghost.start, ghost.end);
    const title = look?.title ?? 'Nuovo appuntamento';
    const w = width();
    return segments(desk.tz(), ghost.start, ghost.end).filter((one) => one.day === day).map((one) => ({
      key: 'sagoma', sign: JSON.stringify([title, time, look?.color, ghost.handles, one, w < NARROW]),
      make: () => h('div', { class: 'cal-ghost', 'data-ghost': '', 'data-handles': ghost.handles ? '' : null, 'aria-hidden': true, style: { '--c': look?.color ?? 'var(--accent)' } },
        w >= NARROW && h('b', {}, title), h('span', {}, time),
        ghost.handles && !one.before && h('i', { class: 'cal-handle', 'data-edge': 'start' }), ghost.handles && !one.after && h('i', { class: 'cal-handle', 'data-edge': 'end' })),
      place: (element) => put(element, { top: (one.start / 60) * hour, height: Math.max(21, ((one.end - one.start) / 60) * hour) }),
    }));
  }

  /** @returns {Item} */
  function head(/** @type {number} */ day) {
    const { weekday, day: date } = parts(day);
    const [isToday, isChosen] = [day === desk.today(), day === desk.chosen().day];
    const inks = count === 7 ? inksOf(desk, day) : null;
    const label = spokenDay(desk, day);
    return {
      key: `testa-${day}`, sign: JSON.stringify([label, isToday, isChosen, inks]),
      make: () => h('button', {
        type: 'button', id: `t-${day}`, tabindex: -1, class: 'cal-head', 'aria-label': label, 'aria-pressed': isChosen, 'aria-current': isToday ? 'date' : null, 'data-rest': week.weekend.has(weekday) ? '' : null,
        // Premuto una volta sceglie il giorno, ancora una volta lo apre da solo.
        title: isChosen ? 'Apri il giorno' : null, onclick: () => (desk.chosen().day === day ? desk.pick(day, { view: 'giorno' }) : desk.pick(day, { by: 'view' })),
      }, h('span', {}, WEEKDAYS[weekday].slice(0, 3)), h('b', { class: 'cal-number' }, String(date)), inks && dots(inks)),
    };
  }

  // ——— Disegno ———

  function draw() {
    const all = days();
    const [tz, now] = [desk.tz(), minuteOf(desk.tz(), desk.now())];
    if (page !== all[0]) {
      page = all[0];
      // Cambiando pagina ciò che si aveva in mano si lascia.
      drag.cancel();
    }
    scroller.setAttribute('aria-label', desk.title());
    spinner.hidden = all.every((day) => store.isLoaded(monthOf(day)) || store.failure(monthOf(day)));
    rows.style.setProperty('--h', `${hour}px`);
    keep(heads, count > 1 ? all.map(head) : []);
    band.draw(all);
    const w = width();
    const hasToday = all.includes(desk.today());
    keep(columns, all.map((day) => {
      const { blocks, more } = dayColumn(store.day(day), day, { index: 0, days: count, width: w, hour, top: 0 });
      const isToday = day === desk.today();
      return {
        key: `colonna-${day}`, sign: `${isToday}`,
        make: () => h('div', { class: 'cal-day', role: 'group', 'data-rest': week.weekend.has(parts(day).weekday) ? '' : null }),
        place(/** @type {HTMLElement} */ element) {
          element.setAttribute('aria-label', spokenDay(desk, day));
          keep(element, [
            // Con più giorni un filo tenue attraversa tutte le colonne, dietro agli appuntamenti; la linea vera sta solo in quella di oggi.
            ...(hasToday && count > 1 ? [line('cal-thread', now)] : []),
            ...blocks.map(block), ...more.map((one) => moreButton(day, one)), ...(isToday ? [line('cal-now', now)] : []), ...outline(day),
          ]);
        },
      };
    }));
    drawLabels(hasToday ? now : null, tz);
    roam();
    if (wish) document.getElementById(wish)?.focus();
    wish = null;
    follow();
  }
  /** @returns {Item} */
  const line = (/** @type {string} */ kind, /** @type {number} */ minute) => ({
    key: kind, sign: '', make: () => h('div', { class: kind === 'cal-now' ? 'cal-now' : 'cal-thread', 'aria-hidden': true }), place: (element) => put(element, { top: (minute / 60) * hour }),
  });
  /** L'ora di adesso sta tra le altre, e nasconde quella che coprirebbe. */
  function drawLabels(/** @type {number | null} */ now, /** @type {string} */ tz) {
    const all = [...labels.children];
    const present = /** @type {HTMLElement} */ (all.pop());
    all.forEach((label, i) => label.toggleAttribute('data-covered', now !== null && Math.abs((i + 1) * 60 - now) / 60 * hour < 15));
    present.hidden = now === null;
    if (now === null) return;
    present.textContent = clock(tz, desk.now());
    present.style.setProperty('top', `${(now / 60) * hour}px`);
  }

  // ——— Scorrere e ingrandire ———

  const show = (/** @type {number} */ minute) => {
    scroller.scrollTop = Math.max(0, Math.floor((minute - 60) / 60) * hour - 10);
    expected = scroller.scrollTop;
  };
  /** Il primo appuntamento con un orario che comincia in questi giorni. */
  const firstStart = (/** @type {number[]} */ all) => {
    const starts = all.flatMap((day) => store.day(day).flatMap((one) => one.segments.filter((segment) => segment.day === day && !segment.before).map((segment) => segment.start)));
    return starts.length ? Math.min(...starts) : null;
  };
  function follow() {
    const { minute, by, stamp, day } = desk.chosen();
    const isNew = stamp !== followed;
    followed = stamp;
    if (isNew && minute !== null) {
      touched = true;
      return show(minute);
    }
    if (!touched) return show(days().includes(desk.today()) ? minuteOf(desk.tz(), desk.now()) : firstStart(days()) ?? MORNING);
    if (!isNew || by !== 'command') return;
    // Un giorno scelto da fuori, con tutti gli appuntamenti fuori vista: si va al primo.
    const [from, to] = [scroller.scrollTop, scroller.scrollTop + scroller.clientHeight - (scroller.firstElementChild?.clientHeight ?? 0)].map((y) => (y / hour) * 60);
    const some = store.day(day).flatMap((one) => one.segments.filter((segment) => segment.day === day));
    if (some.length && !some.some((segment) => segment.end > from && segment.start < to)) show(Math.min(...some.map((segment) => segment.start)));
  }

  const remember = throttle(() => prefs.set('calendar.hour', hour), () => 500);
  /** Ctrl e la rotella, o due dita sul trackpad: resta ferma l'ora sotto il puntatore. */
  function zoom(/** @type {WheelEvent} */ event) {
    if (!event.ctrlKey) return;
    event.preventDefault();
    exact = Math.min(HIGHEST, Math.max(LOWEST, exact * Math.exp(-event.deltaY / 100)));
    const next = Math.round(exact);
    if (next === hour) return;
    const under = (event.clientY - columns.getBoundingClientRect().top) / hour;
    const top = scroller.scrollTop + under * (next - hour);
    hour = next;
    touched = true;
    draw();
    scroller.scrollTop = top;
    remember();
  }
  /** Per due dita sul trackpad Safari manda quelle rotelle solo se non ingrandisce già la pagina. Sullo schermo di un telefono invece la ingrandisce, come dappertutto. */
  function pinch(/** @type {Event} */ event) {
    if (matchMedia('(pointer: fine)').matches) event.preventDefault();
  }

  // ——— Tastiera ———

  /** Ciò che si raggiunge con le frecce, colonna per colonna: la testa del giorno, la fascia, i riquadri. */
  function stops() {
    const all = days();
    const inBand = [.../** @type {NodeListOf<HTMLElement>} */ (band.element.querySelectorAll('button'))];
    return all.map((day, i) => {
      const covers = (/** @type {HTMLElement} */ bar) => {
        const entry = entries.get(bar);
        return entry ? Math.max(entry.first, all[0]) === day : bar.id === `q-${day}`;
      };
      return /** @type {HTMLElement[]} */ ([...(count > 1 ? [heads.children[i]] : []), ...inBand.filter(covers), ...columns.children[i].querySelectorAll('button')]);
    });
  }
  /** Con Tab si entra una volta sola, dove si era; poi si va con le frecce. @param {HTMLElement} [target] */
  function roam(target) {
    const all = stops();
    const flat = all.flat();
    if (target && !flat.includes(target)) return;
    const now = target ?? flat.find((one) => one === document.activeElement) ?? flat.find((one) => one.tabIndex === 0) ?? all[desk.chosen().day - desk.first()]?.[0] ?? flat[0];
    for (const one of flat) if (one !== now) one.tabIndex = -1;
    if (now) now.tabIndex = 0;
  }
  function keys(/** @type {KeyboardEvent} */ event) {
    const focused = /** @type {HTMLElement} */ (document.activeElement);
    const entry = entries.get(focused);
    const step = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const isUpright = event.key === 'ArrowUp' || event.key === 'ArrowDown';
    if (event.altKey) {
      if (!isUpright || !entry || entry.banner || !entry.event.can.edit) return;
      event.preventDefault();
      void desk.changes.shift(entry.event, step * 60);
      return;
    }
    const all = stops();
    const column = all.findIndex((list) => list.includes(focused));
    if (column < 0) return;
    event.preventDefault();
    event.stopPropagation();
    const at = all[column].indexOf(focused);
    if (isUpright) return void all[column][at + step]?.focus();
    const next = all[column + step];
    // Oltre il bordo si volta pagina.
    if (!next) {
      const day = desk.first() + column + step;
      wish = `t-${day}`;
      return desk.pick(day, { by: 'view' });
    }
    if (count > 1 && at === 0) desk.pick(desk.first() + column + step, { by: 'view' });
    const near = entry && next.filter((one) => entries.has(one)).sort((a, b) => distance(a, entry) - distance(b, entry))[0];
    (near ?? next[0])?.focus();
  }
  const distance = (/** @type {HTMLElement} */ one, /** @type {Entry} */ entry) => {
    const other = /** @type {Entry} */ (entries.get(one));
    if (other.banner !== entry.banner) return Infinity;
    return Math.abs(minuteOf(desk.tz(), other.start) - minuteOf(desk.tz(), entry.start));
  };

  return {
    element, draw,
    stop() {
      gone.abort();
      watcher.disconnect();
      desk.onshow = null;
    },
  };
}
