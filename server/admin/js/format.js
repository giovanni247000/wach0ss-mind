// Numeri, date e quantità come si leggono in italiano.

const integer = new Intl.NumberFormat('it');
const decimal = new Intl.NumberFormat('it', { maximumFractionDigits: 1 });
const time = new Intl.DateTimeFormat('it', { hour: '2-digit', minute: '2-digit' });
const dayMonth = new Intl.DateTimeFormat('it', { day: 'numeric', month: 'long' });
const dayMonthYear = new Intl.DateTimeFormat('it', { day: 'numeric', month: 'long', year: 'numeric' });
const weekday = new Intl.DateTimeFormat('it', { weekday: 'long', day: 'numeric', month: 'long' });
const short = new Intl.DateTimeFormat('it', { day: 'numeric', month: 'short' });
const shortYear = new Intl.DateTimeFormat('it', { day: 'numeric', month: 'short', year: 'numeric' });
const collator = new Intl.Collator('it', { sensitivity: 'base', numeric: true });

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export const number = (/** @type {number} */ n) => integer.format(n);

/** "1 file", "12 persone". */
export const counted = (/** @type {number} */ n, /** @type {string} */ one, /** @type {string} */ many) => `${integer.format(n)} ${n === 1 ? one : many}`;

/** "2,4 MB": unità decimali, come su iPhone. */
export function bytes(/** @type {number} */ n) {
  if (n < 1000) return `${integer.format(n)} byte`;
  const units = ['kB', 'MB', 'GB', 'TB', 'PB'];
  let value = n / 1000;
  let unit = 0;
  while (value >= 999.5 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${value < 100 ? decimal.format(value) : integer.format(Math.round(value))} ${units[unit]}`;
}

/** Ordine alfabetico che ci si aspetta: maiuscole e accenti non contano. */
export const compare = (/** @type {string} */ a, /** @type {string} */ b) => collator.compare(a, b);

/** Giorni di calendario tra due istanti: ieri sera e stamattina distano un giorno. */
export function daysBetween(/** @type {number} */ from, /** @type {number} */ to) {
  const midnight = (/** @type {number} */ at) => new Date(at).setHours(0, 0, 0, 0);
  return Math.round((midnight(to) - midnight(from)) / DAY);
}

// In italiano il primo del mese è ordinale: "1º maggio".
const ordinal = (/** @type {string} */ text) => text.replace(/\b1 (?=\p{L})/u, '1º ');
const date = (/** @type {number} */ at, /** @type {number} */ now) => ordinal((new Date(at).getFullYear() === new Date(now).getFullYear() ? dayMonth : dayMonthYear).format(at));

export const clock = (/** @type {number} */ at) => time.format(at);

/** "oggi alle 14:20", "ieri alle 9:05", "12 dicembre". */
export function when(/** @type {number} */ at, /** @type {number} */ now = Date.now()) {
  const days = daysBetween(at, now);
  if (days === 0) return `oggi alle ${clock(at)}`;
  if (days === 1) return `ieri alle ${clock(at)}`;
  if (days === -1) return `domani alle ${clock(at)}`;
  return date(at, now);
}

/** Come `when`, ma sta in una colonna: "14:20", "Ieri", "1 dic", "1 dic 2025". */
export function briefly(/** @type {number} */ at, /** @type {number} */ now = Date.now()) {
  const days = daysBetween(at, now);
  if (days === 0) return clock(at);
  if (days === 1) return 'Ieri';
  return (new Date(at).getFullYear() === new Date(now).getFullYear() ? short : shortYear).format(at);
}

/** Con giorno e ora sempre scritti: per le scadenze. */
export const deadline = (/** @type {number} */ at, /** @type {number} */ now = Date.now()) =>
  Math.abs(daysBetween(at, now)) <= 1 ? when(at, now) : `${date(at, now)} alle ${clock(at)}`;

/** Titolo di un giorno in un elenco: "Oggi", "Ieri", "lunedì 21 dicembre". */
export function dayTitle(/** @type {number} */ at, /** @type {number} */ now = Date.now()) {
  const days = daysBetween(at, now);
  if (days === 0) return 'Oggi';
  if (days === 1) return 'Ieri';
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return ordinal(weekday.format(at)) + (sameYear ? '' : ` ${new Date(at).getFullYear()}`);
}

/** Da quanto tempo, a parole: "3 giorni", "5 ore", "meno di un minuto". */
export function duration(/** @type {number} */ ms) {
  if (ms >= DAY) return counted(Math.floor(ms / DAY), 'giorno', 'giorni');
  if (ms >= HOUR) return counted(Math.floor(ms / HOUR), 'ora', 'ore');
  if (ms >= MINUTE) return counted(Math.floor(ms / MINUTE), 'minuto', 'minuti');
  return 'meno di un minuto';
}

/** La durata di un brano o di un video: "3:05", "1:02:33". */
export function length(/** @type {number} */ seconds) {
  const whole = Math.max(0, Math.round(seconds));
  const [hours, minutes, rest] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, String(whole % 60).padStart(2, '0')];
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

/** Quanto dura un album o una playlist: "42 min", "3 h 10 min". */
export function total(/** @type {number} */ seconds) {
  const minutes = Math.max(seconds > 0 ? 1 : 0, Math.round(seconds / 60));
  return minutes < 60 ? `${minutes} min` : `${integer.format(Math.floor(minutes / 60))} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
}

/** Le prime 16 cifre dell'impronta, come le mostrano l'app e l'avvio del server: "22BD D931 2E63 7791". */
export const shortCode = (/** @type {string} */ fingerprint) => (fingerprint.slice(0, 16).toUpperCase().match(/.{4}/g) ?? []).join(' ');
