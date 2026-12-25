import { DAY_MINUTES, MINUTE, dayOf, inDayOrder, instant, minuteOf, sameLength } from './time.js';

// Dove va ogni riquadro: appuntamenti che si sovrappongono tra le ore, barre di più giorni, e che orario prende ciò che si trascina. Gli stessi conti dell'app.

/** @typedef {import('./time.js').Entry} Entry */
/** @typedef {{ x: number, y: number, w: number, h: number }} Box */
/** Di una colonna: quale (da 0), quante sono in tutto, quanto è larga, quanto è alta un'ora, dove comincia la mezzanotte. @typedef {{ index: number, days: number, width: number, hour: number, top: number }} Column */

/** Un riquadro non è mai più basso di così, o non si leggerebbe. */
const LOWEST = 21;
/** Trascinando si va di quarto d'ora in quarto d'ora. */
const STEP = 15;

/**
 * Affianca ciò che si sovrappone. I posti vanno da 0 a 1 nella larghezza della colonna; ciò che non ci sta è raccolto in `more`, e il suo posto è `null`.
 * @param {{ start: number, end: number }[]} slots in minuti
 * @param {number} most quante colonne al massimo
 */
export function overlap(slots, most) {
  /** @type {({ x: number, w: number } | null)[]} */
  const places = slots.map(() => null);
  /** @type {{ start: number, end: number, count: number, x: number, w: number }[]} */
  const more = [];
  const order = slots.map((_, i) => i).sort((a, b) => slots[a].start - slots[b].start || slots[b].end - slots[a].end || a - b);
  /** Chi si tocca, anche passando per un altro. @type {number[]} */
  let group = [];
  let groupEnd = -Infinity;
  for (const i of order) {
    if (group.length && slots[i].start >= groupEnd) {
      place(group);
      group = [];
      groupEnd = -Infinity;
    }
    group.push(i);
    groupEnd = Math.max(groupEnd, slots[i].end);
  }
  if (group.length) place(group);
  return { places, more };

  function place(/** @type {number[]} */ together) {
    /** @type {number[][]} */
    const columns = [];
    /** @type {Map<number, number>} */
    const columnOf = new Map();
    for (const i of together) {
      let column = columns.findIndex((list) => slots[/** @type {number} */ (list.at(-1))].end <= slots[i].start);
      if (column < 0) column = columns.push([]) - 1;
      columns[column].push(i);
      columnOf.set(i, column);
    }
    const limit = Math.max(1, most);
    const count = Math.min(columns.length, limit);
    // Se non ci stanno tutti, l'ultima colonna diventa "+N".
    const shown = columns.length > limit ? limit - 1 : columns.length;
    const touches = (/** @type {number} */ i, /** @type {number[]} */ column) => column.some((j) => slots[j].end > slots[i].start && slots[j].start < slots[i].end);
    const x = (limit - 1) / limit;
    for (const i of together) {
      const column = columnOf.get(i) ?? 0;
      if (column < shown) {
        let last = column;
        while (last + 1 < shown && !touches(i, columns[last + 1])) last++;
        places[i] = { x: column / count, w: (last - column + 1) / count };
        continue;
      }
      const open = more.at(-1);
      const { start, end } = slots[i];
      if (open && start < open.end) {
        open.end = Math.max(open.end, end);
        open.count++;
      } else more.push({ start, end, count: 1, x, w: 1 / limit });
    }
  }
}

/** Quanti appuntamenti si possono affiancare restando leggibili. */
export const mostSideBySide = (/** @type {number} */ width, /** @type {number} */ days) => Math.max(2, Math.floor(width / (days === 1 ? 40 : days < 5 ? 25 : 15)));

/**
 * I riquadri di un giorno, e i "+N" di chi non ci sta.
 * @param {Entry[]} entries in ordine; chi sta nella fascia si salta da solo
 * @param {number} day
 * @param {Column} column
 */
export function dayColumn(entries, day, { index, days, width, hour, top }) {
  const list = entries.flatMap((one) => one.segments.filter((segment) => segment.day === day).map((segment) => ({ one, segment })));
  const least = Math.ceil((LOWEST / hour) * 60);
  const gap = days > 3 ? 1 : 2;
  const usable = width - 2 * gap;
  const { places, more } = overlap(list.map(({ segment }) => ({ start: segment.start, end: Math.max(segment.end, segment.start + least) })), mostSideBySide(width, days));
  const box = (/** @type {number} */ start, /** @type {number} */ end, /** @type {{ x: number, w: number }} */ place) =>
    ({ x: index * width + gap + usable * place.x, y: top + (start / 60) * hour + 0.5, w: Math.max(4, usable * place.w - gap), h: Math.max(LOWEST, ((end - start) / 60) * hour) - 1.5 });
  return {
    blocks: list.flatMap(({ one, segment }, i) => {
      const place = places[i];
      return place ? [{ entry: one, segment, ...box(segment.start, segment.end, place) }] : [];
    }),
    more: more.map((one) => ({ minute: one.start, count: one.count, ...box(one.start, one.end, one) })),
  };
}

/** Prima le barre di più giorni, poi le altre nell'ordine del giorno. */
export function inBarOrder(/** @type {Entry} */ a, /** @type {Entry} */ b) {
  const [longA, longB] = [a.barLast - a.first, b.barLast - b.first];
  if (longA > 0 !== longB > 0) return longA > 0 ? -1 : 1;
  return (longA > 0 && (a.first - b.first || longB - longA)) || inDayOrder(a, b);
}

/**
 * Mette le barre su righe, senza che si tocchino: la fascia di tutto il giorno, e le settimane del mese.
 * @param {[first: number, last: number][]} spans da che giorno a che giorno, contati dal primo in vista
 * @param {number} columns
 * @param {number} most quante righe ci stanno
 * @returns {{ bars: { index: number, row: number, from: number, to: number }[], hidden: number[], rows: number }} `hidden`: quante ne mancano in ogni giorno; `rows`: quante righe servirebbero per tutte
 */
export function lanes(spans, columns, most) {
  /** @type {Set<number>[]} */
  const rows = [];
  /** @type {{ index: number, row: number, from: number, to: number, range: number[] }[]} */
  const placed = [];
  const hidden = Array.from({ length: columns }, () => 0);
  spans.forEach(([first, last], index) => {
    if (last < 0 || first >= columns) return;
    const [from, to] = [Math.max(0, first), Math.min(columns - 1, last)];
    const range = Array.from({ length: to - from + 1 }, (_, i) => from + i);
    let row = rows.findIndex((busy) => range.every((column) => !busy.has(column)));
    if (row < 0) row = rows.push(new Set()) - 1;
    for (const column of range) rows[row].add(column);
    placed.push({ index, row, from, to, range });
  });
  if (rows.length <= most) return { bars: placed.map(({ range, ...bar }) => bar), hidden, rows: rows.length };
  // L'ultima riga serve ai "+N", dove ce ne sono.
  const last = most - 1;
  const crowded = new Set(placed.filter((bar) => bar.row > last).flatMap((bar) => bar.range));
  const bars = [];
  for (const { range, ...bar } of placed) {
    if (bar.row < last || (bar.row === last && !range.some((column) => crowded.has(column)))) bars.push(bar);
    else for (const column of range) hidden[column]++;
  }
  return { bars, hidden, rows: rows.length };
}

/** Il punto premuto, in minuti dalla mezzanotte del primo giorno in vista. */
export const minuteAt = (/** @type {number} */ x, /** @type {number} */ y, /** @type {Omit<Column, 'index'>} */ { width, days, hour, top }) =>
  Math.min(Math.max(0, Math.floor(x / width)), days - 1) * DAY_MINUTES + Math.min(Math.max(0, ((y - top) / hour) * 60), DAY_MINUTES - 1);

const snap = (/** @type {number} */ minute) => Math.sign(minute) * Math.round(Math.abs(minute) / STEP) * STEP + 0;

/**
 * Gli orari di ciò che si sta trascinando.
 * @param {'body' | 'start' | 'end'} part che cosa si è preso: tutto, l'inizio, la fine
 * @param {{ start: number, end: number }} times com'erano quando lo si è preso
 * @param {number} grabbed dove lo si è preso, e `pointer` dove si è adesso (`minuteAt`)
 * @param {number} pointer
 * @param {{ tz: string, eventTz: string, first: number, days: number }} view il fuso di chi guarda, quello dell'appuntamento, il primo giorno in vista e quanti sono
 */
export function dragged(part, { start, end }, grabbed, pointer, { tz, eventTz, first, days }) {
  const length = days * DAY_MINUTES;
  const shift = pointer - grabbed;
  const from = (dayOf(tz, start) - first) * DAY_MINUTES + minuteOf(tz, start);
  const to = (dayOf(tz, end) - first) * DAY_MINUTES + minuteOf(tz, end);
  // Un appuntamento delle 9:10 non deve saltare alle 9:15 solo per averlo preso.
  if (Math.abs(shift) < STEP / 2) return { start, end };
  if (part === 'body') {
    const minute = Math.min(Math.max(snap(from + shift), Math.min(from, 0)), length - STEP);
    if (minute === from) return { start, end };
    const newStart = instant(tz, first, minute);
    return { start: newStart, end: sameLength(eventTz, newStart, start, end) };
  }
  if (part === 'start') {
    const minute = Math.min(Math.max(snap(from + shift), Math.min(from, 0)), Math.min(to, length) - STEP);
    return { start: minute === from ? start : Math.min(instant(tz, first, minute), end - STEP * MINUTE), end };
  }
  const minute = Math.max(Math.min(snap(to + shift), Math.max(to, length)), Math.max(from, 0) + STEP);
  return { start, end: minute === to ? end : Math.max(instant(tz, first, minute), start + STEP * MINUTE) };
}
