import { WEEK, completed, nth, sameRule } from './rule.js';
import { DAY_MINUTES, MINUTE, dayNumber, dayOf, minuteOf, offset, parts } from './time.js';

// Date, orari, promemoria e ripetizioni a parole: le stesse dell'app. Le ore sono sempre 24, senza lo zero davanti.

/** @typedef {import('./time.js').Entry} Entry */
/** @typedef {import('./time.js').Rule} Rule */

const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
/** Da domenica, che è 0. */
export const WEEKDAYS = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
/** Perché non si può aggiungere nulla. A chi amministra manca soltanto la classe, e può crearsela. */
export const cannotAdd = (/** @type {import('../parts.js').Context} */ { me }) =>
  me.role === 'admin' ? 'Prima di aggiungere appuntamenti crea una classe del calendario, in Amministrazione' : 'Chi amministra il server non ti ha ancora dato una classe in cui aggiungere';
export const capital = (/** @type {string} */ text) => text.slice(0, 1).toUpperCase() + text.slice(1);
const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
const amount = (/** @type {number} */ n, /** @type {string} */ one, /** @type {string} */ many) => `${n} ${n === 1 ? one : many}`;

/** "Dicembre 2026": sopra un calendario. */
export const monthTitle = (/** @type {number} */ day) => `${capital(MONTHS[parts(day).month - 1])} ${parts(day).year}`;
/** "9:00", "0:00", "13:05". */
export function clock(/** @type {string} */ tz, /** @type {number} */ at) {
  const minute = minuteOf(tz, at);
  return `${Math.floor(minute / 60)}:${pad(minute % 60)}`;
}
/** "9:00–10:30"; "9:00" se dura zero. */
export const hours = (/** @type {string} */ tz, /** @type {number} */ start, /** @type {number} */ end) => (start === end ? clock(tz, start) : `${clock(tz, start)}–${clock(tz, end)}`);

/** Le frasi che dipendono da chi guarda: il suo fuso, e che giorno è oggi. */
export function words(/** @type {string} */ tz, /** @type {number} */ today) {
  const thisYear = parts(today).year;
  /** "giovedì 24 dicembre", "venerdì 1 gennaio 2027". */
  const day = (/** @type {number} */ one) => {
    const { year, month, day: date, weekday } = parts(one);
    return `${WEEKDAYS[weekday]} ${date} ${MONTHS[month - 1]}${year === thisYear ? '' : ` ${year}`}`;
  };
  /** "gio 24 dic". */
  const short = (/** @type {number} */ one) => {
    const { year, month, day: date, weekday } = parts(one);
    return `${WEEKDAYS[weekday].slice(0, 3)} ${date} ${MONTHS[month - 1].slice(0, 3)}${year === thisYear ? '' : ` ${year}`}`;
  };
  const relative = (/** @type {number} */ one) => ['ieri', 'oggi', 'domani'][one - today + 1];
  const sameMonth = (/** @type {number} */ a, /** @type {number} */ b) => parts(a).year === parts(b).year && parts(a).month === parts(b).month;
  /** Rispetto a un giorno già detto: "domani", "martedì 29", o per intero se cambia il mese. */
  const near = (/** @type {number} */ one, /** @type {number} */ other) => relative(one) ?? (sameMonth(one, other) ? `${WEEKDAYS[parts(one).weekday]} ${parts(one).day}` : day(one));
  return {
    day, short, near,
    /** Sopra i giorni di un elenco: "Oggi · giovedì 24 dicembre", "Lunedì 28 dicembre". */
    heading: (/** @type {number} */ one) => (relative(one) ? `${capital(relative(one))} · ${day(one)}` : capital(day(one))),
    /** I giorni senza nulla, da `from` a `to`. `next`: il giorno del prossimo appuntamento, `null` se dopo non c'è altro. */
    gap: (/** @type {number} */ from, /** @type {number} */ to, /** @type {number | null} */ next) =>
      (next === null && from === to ? `Nessun appuntamento ${near(from, from)}` : `Nessun appuntamento fino a ${near(next ?? to, from)}`),
    /** Quando è: "giovedì 24 dicembre, 9:00–10:30", "da giovedì 24 a sabato 26 dicembre". */
    when(/** @type {Entry} */ { event, first, last, start, end }) {
      if (event.all_day) return first === last ? day(first) : `da ${sameMonth(first, last) ? `${WEEKDAYS[parts(first).weekday]} ${parts(first).day}` : day(first)} a ${day(last)}`;
      return first === last ? `${day(first)}, ${hours(tz, start, end)}` : `da ${day(first)}, ${clock(tz, start)} a ${day(dayOf(tz, end))}, ${clock(tz, end)}`;
    },
    /** L'orario nel fuso dell'appuntamento, se lì l'orologio segna un'altra ora: "15:00–16:30, ora di Tokyo". @param {Entry} one @param {string} city */
    elsewhere({ event, first, start, end }, city) {
      if (event.all_day || offset(event.tz, start) === offset(tz, start)) return null;
      const there = dayOf(event.tz, start);
      const time = `${hours(event.tz, start, end)}, ora di ${city}`;
      return there === first ? time : `${day(there)}, ${time}`;
    },
    /** In un elenco, accanto all'appuntamento nel giorno `one`: l'ora e, sotto, quanto dura o a che giorno si è. @returns {[string, string]} */
    rowTime({ event, first, last, start, end, banner }, one) {
      const [count, at] = [last - first + 1, one - first + 1];
      const progress = count > 1 ? `${at} di ${count}` : '';
      if (event.all_day) return ['Tutto il giorno', progress];
      if (at === 1) return [clock(tz, start), banner ? progress : length(start, end)];
      if (at === count && dayOf(tz, end) <= last) return [clock(tz, end), 'fine'];
      return ['Tutto il giorno', progress];
    },
  };
}
/** @typedef {ReturnType<typeof words>} Words */

/** "45 min", "1 h 30 min", "2 giorni"; da un giorno in su si arrotonda all'ora, "1 g 1 h". Vuoto se dura zero. */
export function length(/** @type {number} */ start, /** @type {number} */ end) {
  const minutes = Math.floor((end - start) / MINUTE);
  if (minutes <= 0) return '';
  if (minutes % DAY_MINUTES === 0) return amount(minutes / DAY_MINUTES, 'giorno', 'giorni');
  if (minutes < DAY_MINUTES) return [minutes >= 60 && `${Math.floor(minutes / 60)} h`, minutes % 60 && `${minutes % 60} min`].filter(Boolean).join(' ');
  // A metà strada verso l'ora pari, come fa iOS.
  const exact = minutes / 60;
  const whole = Math.floor(exact);
  const rounded = exact - whole > 0.5 || (exact - whole === 0.5 && whole % 2) ? whole + 1 : whole;
  return [`${Math.floor(rounded / 24)} g`, rounded % 24 && `${rounded % 24} h`].filter(Boolean).join(' ');
}

/** Un promemoria: "15 minuti prima", "Il giorno prima alle 9". `minutes` si contano dall'inizio, o dalla mezzanotte se è tutto il giorno. */
export function reminder(/** @type {number} */ minutes, /** @type {boolean} */ allDay) {
  if (!allDay) {
    if (minutes <= 0) return 'All\'inizio';
    if (minutes % (7 * DAY_MINUTES) === 0) return `${amount(minutes / (7 * DAY_MINUTES), 'settimana', 'settimane')} prima`;
    if (minutes % DAY_MINUTES === 0) return `${amount(minutes / DAY_MINUTES, 'giorno', 'giorni')} prima`;
    return `${minutes % 60 === 0 ? amount(minutes / 60, 'ora', 'ore') : amount(minutes, 'minuto', 'minuti')} prima`;
  }
  const days = Math.ceil(minutes / DAY_MINUTES);
  const time = days * DAY_MINUTES - minutes;
  const [hour, rest] = [Math.floor(time / 60), time % 60];
  const at = hour === 1 ? `all'1:${pad(rest)}` : rest === 0 ? `alle ${hour}` : `alle ${hour}:${pad(rest)}`;
  const when = days <= 0 ? 'Il giorno stesso' : days === 1 ? 'Il giorno prima' : days === 7 ? 'Una settimana prima' : days === 14 ? 'Due settimane prima' : `${days} giorni prima`;
  return `${when} ${at}`;
}

const every = (/** @type {number} */ n, /** @type {string} */ one, /** @type {string} */ many) => (n <= 1 ? `ogni ${one}` : n === 2 ? `ogni due ${many}` : `ogni ${n} ${many}`);
/** "il 24", "l'8", "il 1°"; con `to` "al 24", "all'8". */
function article(/** @type {number} */ date, to = false) {
  const text = date === 1 ? '1°' : String(date);
  if (date === 8 || date === 11) return to ? `all'${text}` : `l'${text}`;
  return to ? `al ${text}` : `il ${text}`;
}

/** Una ripetizione intera: "ogni due settimane di lunedì e giovedì fino al 30 giugno 2027". `day` è quello della chiave della data guardata. */
export function describe(/** @type {Rule} */ rule, /** @type {number} */ day, /** @type {number} */ today) {
  const full = completed(rule, day);
  const { month, weekday } = parts(day);
  const which = () => {
    if (full.month_mode === 'day') return article(full.month_day ?? 1);
    const isSunday = weekday === 0;
    if (full.month_mode === 'nth_weekday' && nth(day) !== 5) {
      return `${isSunday ? 'la' : 'il'} ${(isSunday ? ['prima', 'seconda', 'terza', 'quarta'] : ['primo', 'secondo', 'terzo', 'quarto'])[nth(day) - 1]} ${WEEKDAYS[weekday]}`;
    }
    return `l'${isSunday ? 'ultima' : 'ultimo'} ${WEEKDAYS[weekday]}`;
  };
  const weekly = () => {
    const [often, days] = [every(full.interval, 'settimana', 'settimane'), full.weekdays ?? []];
    const names = days.map((one) => WEEKDAYS[(WEEK.indexOf(one) + 1) % 7]);
    if (names.length === 7) return full.interval === 1 ? 'ogni giorno' : `${often}, tutti i giorni`;
    if (sameRule(days, WEEK.slice(0, 5))) return `${full.interval === 1 ? 'ogni giorno' : often} da lunedì a venerdì`;
    return `${often} di ${names.length > 1 ? `${names.slice(0, -1).join(', ')} e ${names.at(-1)}` : names[0]}`;
  };
  const repetition = {
    daily: () => every(full.interval, 'giorno', 'giorni'), weekly,
    monthly: () => (full.interval === 1 ? `${which()} di ogni mese` : `${every(full.interval, 'mese', 'mesi')}, ${which()}`),
    yearly: () => `${every(full.interval, 'anno', 'anni')} ${which()} ${full.month_mode === 'day' ? '' : 'di '}${MONTHS[month - 1]}`,
  }[full.freq]();
  if (full.until) {
    const end = parts(dayNumber(full.until));
    return `${repetition} fino ${article(end.day, true)} ${MONTHS[end.month - 1]}${end.year === parts(today).year ? '' : ` ${end.year}`}`;
  }
  return full.count ? `${repetition}${full.count === 1 ? ' una volta sola' : ` per ${full.count} volte`}` : repetition;
}
