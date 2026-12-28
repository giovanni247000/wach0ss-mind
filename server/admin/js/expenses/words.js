import { dayNumber } from '../calendar/time.js';
import { capital } from '../calendar/words.js';
import { DAY } from '../format.js';
import { distance, firstDay, monthOf, yearOf } from './book.js';
import { money } from './money.js';

// Come si raccontano frequenze, date e confronti: le stesse parole dell'app.

/** @typedef {import('./book.js').Repeat} Repeat */

/** Le frequenze che si propongono; una diversa si mostra lo stesso. @type {Repeat[]} */
export const REPEATS = [
  { unit: 'week', every: 1 }, { unit: 'week', every: 2 }, { unit: 'month', every: 1 }, { unit: 'month', every: 2 }, { unit: 'month', every: 3 }, { unit: 'month', every: 6 },
  { unit: 'year', every: 1 }, { unit: 'year', every: 2 },
];
export const REMINDERS = [0, 1, 2, 3, 7, 14, 30];

export function everyText(/** @type {Repeat} */ { unit, every }) {
  const [one, many] = { week: ['settimana', 'settimane'], month: ['mese', 'mesi'], year: ['anno', 'anni'] }[unit];
  return every === 1 ? `Ogni ${one}` : `Ogni ${every} ${many}`;
}
export const reminderText = (/** @type {number} */ days) =>
  ({ 0: 'Il giorno stesso', 1: 'Il giorno prima', 7: 'Una settimana prima', 14: 'Due settimane prima', 30: 'Un mese prima' })[days] ?? `${days} giorni prima`;

const format = (/** @type {Intl.DateTimeFormatOptions} */ options) => {
  const words = new Intl.DateTimeFormat('it', { ...options, timeZone: 'UTC' });
  return (/** @type {string} */ day) => words.format(dayNumber(day) * DAY);
};
const [long, longYear, short, shortYear, week, month, monthYear, letter] = [
  format({ day: 'numeric', month: 'long' }), format({ day: 'numeric', month: 'long', year: 'numeric' }), format({ day: 'numeric', month: 'short' }), format({ day: 'numeric', month: 'short', year: 'numeric' }),
  format({ weekday: 'short', day: 'numeric' }), format({ month: 'long' }), format({ month: 'long', year: 'numeric' }), format({ month: 'narrow' }),
];

/** "Dicembre 2026". */
export const monthTitle = (/** @type {number} */ index) => capital(monthYear(firstDay(index)));
export const monthName = (/** @type {number} */ index) => month(firstDay(index));
export const monthLetter = (/** @type {number} */ index) => letter(firstDay(index));
/** "12 gennaio", con l'anno se non è questo. */
export const dayLong = (/** @type {string} */ day, /** @type {string} */ now) => (day.slice(0, 4) === now.slice(0, 4) ? long : longYear)(day);
/** "oggi", "ieri", "lun 14": in un elenco dove il mese è già scritto. */
export const dayBrief = (/** @type {string} */ day, /** @type {string} */ now) => ({ 0: 'oggi', '-1': 'ieri' })[distance(now, day)] ?? week(day);
/** "oggi", "domani", "tra 5 giorni", "12 mar": quando arriva un rinnovo. */
export function until(/** @type {string} */ day, /** @type {string} */ now) {
  const days = distance(now, day);
  if (days === 0) return 'oggi';
  if (days === 1) return 'domani';
  if (days > 1 && days <= 14) return `tra ${days} giorni`;
  return (day.slice(0, 4) === now.slice(0, 4) || (days > 0 && days < 180) ? short : shortYear)(day);
}

/** "dal 3 marzo", "dall'8 marzo". */
export const since = (/** @type {string} */ day, /** @type {string} */ now) => (/-(08|11)$/.test(day) ? `dall'${dayLong(day, now)}` : `dal ${dayLong(day, now)}`);

/** Un mese o un anno, in una valuta, di tutte le classi o di una. @typedef {{ span: import('./book.js').Span, currency: string, classId: string }} Shown */

/**
 * Un periodo a confronto con quello prima, o `null` se non c'è niente da confrontare.
 * @param {import('./book.js').Book} book
 * @param {Shown} shown
 * @returns {{ text: string, trend: 'same' | 'more' | 'less' } | null}
 */
export function change(book, { span, currency, classId }) {
  const [current, isYear] = [monthOf(book.now), span[1] > span[0]];
  const isRunning = span[0] <= current && current <= span[1];
  const total = book.total(span, currency, classId);
  const [before, now] = [book.before(span, currency, classId), isRunning ? total.paid : total.all];
  if (span[0] > current || !before || !now) return null;
  const percent = Math.round(((now - before) / before) * 100);
  const name = isYear ? String(yearOf(span[0]) - 1) : monthName(span[0] - 1);
  const point = !isRunning ? '' : isYear ? ', a questo punto dell\'anno' : ', a questo punto del mese';
  // Uno o due punti in più o in meno non dicono niente.
  if (Math.abs(percent) < 3) return { text: `Più o meno come ${isYear ? 'nel' : name.startsWith('a') ? 'ad' : 'a'} ${name}${point}`, trend: 'same' };
  const [size, than] = [Math.abs(percent) > 300 ? 'Molto' : `${Math.abs(percent)}%`, `${isYear ? 'del' : 'di'} ${name}`];
  return percent > 0 ? { text: `${size} in più ${than}${point}`, trend: 'more' } : { text: `${size} in meno ${than}${point}`, trend: 'less' };
}

/** Che cosa vuol dire il totale di un periodo. */
export function caption(/** @type {import('./book.js').Book} */ book, /** @type {Shown} */ { span, currency, classId }, /** @type {string | undefined} */ className) {
  const [current, place] = [monthOf(book.now), className ? ` per ${className}` : ''];
  if (span[0] > current) return `Previsti${place}`;
  if (span[1] < current) return `Spesi in tutto${place}`;
  const { due } = book.total(span, currency, classId);
  return `Spesi finora${place}${due ? ` · altri ${money(due, currency)} in arrivo` : ''}`;
}

/** Chi vede ciò che si mette in questa classe. */
export const audience = (/** @type {import('../parts.js').Class} */ { scope }) =>
  (scope === 'shared' ? 'La vedono le persone scelte da chi amministra.' : 'La vedi solo tu: né qui né nell\'app la vede chi amministra il server.');
