// Giorni e orari del calendario con il solo `Intl`: `Temporal` manca ancora in molti browser. Il metodo è quello di docs/RICORRENZE.md (3), uguale nell'app e nel server.
// Un giorno è il numero di giorni dal 1° gennaio 1970; un istante sono millisecondi; un minuto è quello dell'orologio, contato dalla mezzanotte.

/** @typedef {'mo' | 'tu' | 'we' | 'th' | 'fr' | 'sa' | 'su'} Weekday */
/**
 * @typedef {{
 *   freq: 'daily' | 'weekly' | 'monthly' | 'yearly', interval: number, weekdays?: Weekday[] | null, month_mode?: 'day' | 'nth_weekday' | 'last_weekday' | null, month_day?: number | null,
 *   until?: string | null, count?: number | null,
 * }} Rule Ogni quanto si ripete
 */
/** @typedef {'pending' | 'accepted' | 'tentative' | 'declined'} Answer */
/**
 * Una data di un appuntamento, com'è scritta in docs/API.md (6). È sempre questa che si disegna.
 * @typedef {{
 *   id: string, owner_id: string, title: string, class_id: string, location: string, notes: string, all_day: boolean, start: number | null, end: number | null, start_date: string | null, end_date: string | null,
 *   tz: string, recurrence: Rule | null, reminders: number[], guests: { user_id: string, status: Answer }[], rev: number, updated_at: number, can: { edit: boolean, delete: boolean },
 *   occurrence: string | null, exception: boolean, access: 'full' | 'busy',
 * }} Occurrence
 */

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** I minuti di un giorno sull'orologio: anche in quelli da 23 o 25 ore la griglia ha 24 righe. */
export const DAY_MINUTES = 1440;

/** Il resto che non è mai negativo. */
export const mod = (/** @type {number} */ a, /** @type {number} */ b) => ((a % b) + b) % b;

/** Il fuso di chi guarda. */
export const ownZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** @type {Map<string, { format: Intl.DateTimeFormat, days: Map<number, number> }>} */
const zones = new Map();
function zoneOf(/** @type {string} */ tz) {
  let zone = zones.get(tz);
  if (!zone) {
    const format = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    zones.set(tz, (zone = { format, days: new Map() }));
  }
  return zone;
}
function ask(/** @type {string} */ tz, /** @type {number} */ at) {
  /** @type {Record<string, number>} */
  const read = {};
  for (const { type, value } of zoneOf(tz).format.formatToParts(at)) read[type] = Number(value);
  return Date.UTC(read['year'], read['month'] - 1, read['day'], read['hour'], read['minute'], read['second']) - Math.floor(at / 1000) * 1000;
}
/** Quanto sommare a un istante per avere l'orologio di quel fuso. Chiedere a `Intl` costa: si chiede una volta al giorno, e di più solo nei giorni in cui l'ora cambia. */
export function offset(/** @type {string} */ tz, /** @type {number} */ at) {
  const day = Math.floor(at / DAY);
  const { days } = zoneOf(tz);
  const midnight = (/** @type {number} */ one) => {
    if (!days.has(one)) days.set(one, ask(tz, one * DAY));
    return /** @type {number} */ (days.get(one));
  };
  return midnight(day) === midnight(day + 1) ? midnight(day) : ask(tz, at);
}
const wall = (/** @type {string} */ tz, /** @type {number} */ at) => at + offset(tz, at);
/** Dall'orologio all'istante: un'ora doppia vale la prima volta, una che non esiste va avanti di quanto dura il salto. */
function fromWall(/** @type {string} */ tz, /** @type {number} */ time) {
  const before = offset(tz, time - DAY);
  const early = time - before;
  if (offset(tz, early) === before) return early;
  const after = offset(tz, time + DAY);
  const late = time - after;
  return offset(tz, late) === after ? late : early;
}

/** "2026-12-24" → il numero del giorno. Vale anche per la chiave di una data, che comincia così. */
export const dayNumber = (/** @type {string} */ text) => Date.UTC(Number(text.slice(0, 4)), Number(text.slice(5, 7)) - 1, Number(text.slice(8, 10))) / DAY;
export const dayText = (/** @type {number} */ day) => new Date(day * DAY).toISOString().slice(0, 10);
/** Il mese va da 1 a 12; la domenica è 0. */
export function parts(/** @type {number} */ day) {
  const date = new Date(day * DAY);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), weekday: date.getUTCDay() };
}
/** Il giorno e il minuto che segna l'orologio di un fuso. */
export const dayOf = (/** @type {string} */ tz, /** @type {number} */ at) => Math.floor(wall(tz, at) / DAY);
export const minuteOf = (/** @type {string} */ tz, /** @type {number} */ at) => Math.floor(mod(wall(tz, at), DAY) / MINUTE);
/** `minute` può uscire da 0…1439: cambia giorno. */
export const instant = (/** @type {string} */ tz, /** @type {number} */ day, /** @type {number} */ minute) => fromWall(tz, day * DAY + minute * MINUTE);
export const nextFullHour = (/** @type {string} */ tz, /** @type {number} */ now) => now + HOUR - mod(wall(tz, now), HOUR);
export const startOfWeek = (/** @type {number} */ day, /** @type {number} */ firstWeekday) => day - mod(parts(day).weekday - firstWeekday, 7);
/** Il primo giorno di un mese; `month` può uscire da 1…12: cambia anno. */
export const firstOfMonth = (/** @type {number} */ year, /** @type {number} */ month) => Date.UTC(year, month - 1, 1) / DAY;

/** Fine di ciò che dura quanto prima sull'orologio del fuso `tz`: un turno 22:00–6:00 resta tale anche la notte in cui cambia l'ora. */
export function sameLength(/** @type {string} */ tz, /** @type {number} */ newStart, /** @type {number} */ start, /** @type {number} */ end) {
  const minutes = (dayOf(tz, end) - dayOf(tz, start)) * DAY_MINUTES + minuteOf(tz, end) - minuteOf(tz, start);
  const moved = instant(tz, dayOf(tz, newStart), minuteOf(tz, newStart) + minutes);
  return moved > newStart ? moved : newStart + (end - start);
}

/** Il pezzo di un appuntamento in un giorno; `before` e `after`: continua dal giorno prima, o in quello dopo. @typedef {{ day: number, start: number, end: number, before: boolean, after: boolean }} Segment */
/**
 * Una data pronta da disegnare, nel fuso di chi guarda.
 * - `first` e `last`: i giorni in cui compare, compresi; `banner`: sta nella fascia in alto (tutto il giorno, o almeno 24 ore), e allora non ha pezzi tra le ore
 * - `barLast`: dove finisce la sua barra nel mese. Una cena oltre mezzanotte sta solo nel primo giorno
 * @typedef {{ event: Occurrence, id: string, start: number, end: number, first: number, last: number, banner: boolean, barLast: number, segments: Segment[] }} Entry
 */

/** Identifica una data: quelle di una serie hanno lo stesso `id`. */
export const idOf = (/** @type {{ id: string, occurrence: string | null }} */ event) => `${event.id}@${event.occurrence ?? ''}`;

/** @returns {Entry} */
export function entry(/** @type {Occurrence} */ event, /** @type {string} */ tz) {
  const [from, to] = [event.start_date ? dayNumber(event.start_date) : 0, event.end_date ? dayNumber(event.end_date) : 0];
  const start = event.start ?? instant(tz, from, 0);
  const end = Math.max(start, event.end ?? instant(tz, to + 1, 0));
  const first = event.all_day ? from : dayOf(tz, start);
  // Chi finisce a mezzanotte non tocca il giorno dopo.
  const last = event.all_day ? to : dayOf(tz, Math.max(start, end - 1));
  const banner = event.all_day || end - start >= DAY;
  return { event, id: idOf(event), start, end, first, last, banner, barLast: banner ? last : first, segments: banner ? [] : segments(tz, start, end) };
}

/** @returns {Segment[]} */
export function segments(/** @type {string} */ tz, /** @type {number} */ start, /** @type {number} */ end) {
  const [first, last] = [dayOf(tz, start), dayOf(tz, Math.max(start, end - 1))];
  const all = [];
  for (let day = first; day <= last; day++) {
    const from = day === first ? minuteOf(tz, start) : 0;
    let to = day === last ? minuteOf(tz, end) : DAY_MINUTES;
    if (day === last && to <= from && end > start) to = dayOf(tz, end) !== day ? DAY_MINUTES : Math.min(DAY_MINUTES, from + Math.floor((end - start) / MINUTE));
    all.push({ day, start: from, end: to, before: day !== first, after: day !== last });
  }
  return all;
}

export const isPast = (/** @type {Entry} */ one, /** @type {number} */ now) => one.end <= now && one.start < now;
const byText = (/** @type {string} */ a, /** @type {string} */ b) => (a < b ? -1 : a > b ? 1 : 0);
/** Prima chi sta nella fascia, poi per ora d'inizio; a pari ora prima chi dura di più. */
export const inDayOrder = (/** @type {Entry} */ a, /** @type {Entry} */ b) =>
  Number(b.banner) - Number(a.banner) || a.start - b.start || b.end - a.end || byText(a.event.title, b.event.title) || byText(a.id, b.id);
