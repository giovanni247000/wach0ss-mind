import { ApiError, invalid } from '../core/errors.ts';
import { int, list, nullable, object, oneOf, optional, str, type Check, type Infer } from '../core/validate.ts';
import { DAY, fromWall, MINUTE, toWall, zoneName } from './tz.ts';

// Le date degli appuntamenti: funzioni pure, senza database. Regole, motivi e 117 casi di prova sono in docs/RICORRENZE.md (i numeri tra
// parentesi sono le sue sezioni): una regola non si cambia senza cambiare il suo caso.
// Nessun conto parte dall'inizio della serie: la data numero k si calcola, e da un giorno si risale al suo numero.

export const WEEKDAYS = ['mo', 'tu', 'we', 'th', 'fr', 'sa', 'su'] as const;
type MonthMode = 'day' | 'nth_weekday' | 'last_weekday';

export interface Recurrence {
  freq: 'daily' | 'weekly' | 'monthly' | 'yearly';
  interval: number;
  weekdays: (typeof WEEKDAYS)[number][] | null;
  month_mode: MonthMode | null;
  month_day: number | null;
  until: string | null;
  count: number | null;
}
/** Con un orario valgono `start` ed `end`; tutto il giorno `start_date` ed `end_date`, comprese. Gli altri due sono null. */
export interface Time {
  all_day: boolean;
  start: number | null;
  end: number | null;
  start_date: string | null;
  end_date: string | null;
  tz: string;
}
export interface Texts {
  title: string;
  location: string;
  notes: string;
  reminders: number[];
}
/** Un evento com'è salvato: per una serie l'orario è quello della prima data. */
export interface EventData extends Time, Texts {
  id: string;
  class_id: string;
  recurrence: Recurrence | null;
  /** Ora di orologio della prima data, solo per le serie con un orario. Nel salto dell'ora legale `start` ne direbbe un'altra. */
  start_local: string | null;
  end_local: string | null;
}
/** Una data eliminata, oppure solo ciò che ha di diverso dalla serie. */
export interface Exception {
  cancelled: boolean;
  patch: Patch | null;
}
export type Patch = Partial<Texts> & { time?: Time };
/** Per chiave della data: giorno e ora nominali, "2026-12-24T09:00" o "2026-12-24" (4.4). */
export type Exceptions = Map<string, Exception>;
export interface Saved {
  event: EventData;
  exceptions: Exceptions;
}
/** Una data da mostrare, con i testi e l'orario già corretti dalla sua eccezione. */
export interface Occurrence extends Time, Texts {
  key: string | null;
  exception: boolean;
}

const TEXTS = ['title', 'location', 'notes', 'reminders'] as const;
const TIMES = ['all_day', 'start', 'end', 'start_date', 'end_date', 'tz', 'recurrence'] as const;

// ---------------------------------------------------------------- Giorni

// Un giorno è un numero intero dal 1970-01-01, un mese è anno*12 + mese: sommare giorni e mesi è una somma, e nessun conto passa per "24 ore".
const mod = (a: number, b: number): number => ((a % b) + b) % b;
const dayText = (day: number): string => new Date(day * DAY).toISOString().slice(0, 10);
/** Il giorno di un testo già controllato, o scritto da noi. */
const dayOf = (text: string): number => Date.parse(text.slice(0, 10)) / DAY;
/** Lunedì = 0: la settimana comincia di lunedì per tutti, qualunque cosa dica il telefono. */
const weekdayOf = (day: number): number => mod(day + 3, 7);
const mondayOf = (day: number): number => day - weekdayOf(day);
const monthStart = (month: number): number => Date.UTC(Math.floor(month / 12), mod(month, 12), 1) / DAY;
const dayOfMonth = (day: number): number => new Date(day * DAY).getUTCDate();
function monthOf(day: number): number {
  const date = new Date(day * DAY);
  return date.getUTCFullYear() * 12 + date.getUTCMonth();
}

const FIRST_DAY = dayOf('1900-01-01');
const LAST_DAY = dayOf('2200-12-31');
const inRange = (day: number): boolean => day >= FIRST_DAY && day <= LAST_DAY;
const BAD_DATE = 'Scegli una data valida, tra il 1900 e il 2200.';

function readDay(text: string | null, field: string): number {
  const day = text !== null && /^\d{4}-\d\d-\d\d$/.test(text) ? dayOf(text) : NaN;
  // Date.parse accetta anche il 30 febbraio, e lo chiama 2 marzo.
  if (!inRange(day) || dayText(day) !== text) throw invalid({ [field]: BAD_DATE });
  return day;
}

function readZone(name: string): string {
  const tz = zoneName(name);
  if (tz === null) throw invalid({ tz: 'Fuso orario sconosciuto.' });
  return tz;
}

// ---------------------------------------------------------------- La regola (4)

const recurrenceShape = object({
  freq: oneOf('daily', 'weekly', 'monthly', 'yearly'),
  interval: optional(nullable(int({ min: 1, max: 99 }))),
  weekdays: optional(nullable(list(oneOf(...WEEKDAYS)))),
  month_mode: optional(nullable(oneOf('day', 'nth_weekday', 'last_weekday'))),
  month_day: optional(nullable(int({ min: 1, max: 31 }))),
  until: optional(nullable(str())),
  count: optional(nullable(int({ min: 1, max: 999 }))),
});
export type RecurrenceInput = Infer<typeof recurrenceShape>;
export const recurrenceInput: Check<RecurrenceInput> = (value) => {
  const asked = recurrenceShape(value);
  if (asked.until != null) readDay(asked.until, 'until');
  if (asked.until != null && asked.count != null) throw invalid({ count: 'Scegli una data finale oppure un numero di volte.' });
  return asked;
};

interface Rule {
  freq: Recurrence['freq'];
  interval: number;
  /** Settimanale: i giorni scelti, in ordine. */
  weekdays: number[];
  /** Mensile e annuale: il giorno `monthDay`, oppure l'`nth` giorno `weekday` del mese, oppure l'ultimo. L'annuale nel mese `month`. */
  mode: MonthMode;
  monthDay: number;
  nth: number;
  weekday: number;
  month: number;
}
/** La serie pronta per i conti. `length`: minuti di orologio, o giorni oltre il primo per tutto il giorno. */
interface Series {
  allDay: boolean;
  tz: string;
  first: number;
  minute: number;
  length: number;
  rule: Rule;
  until: number | null;
  count: number | null;
}

/** La regola mensile o annuale che passa da quel giorno. Il quinto venerdì vale "l'ultimo": così nessun mese resta senza data. */
function monthly(rule: Rule, day: number, mode: MonthMode): Rule {
  const nth = Math.ceil(dayOfMonth(day) / 7);
  const isLast = monthOf(day + 7) !== monthOf(day);
  const named = nth === 5 || (mode === 'last_weekday' && isLast) ? 'last_weekday' : 'nth_weekday';
  return { ...rule, mode: mode === 'day' ? mode : named, monthDay: dayOfMonth(day), nth: Math.min(nth, 4), weekday: weekdayOf(day), month: mod(monthOf(day), 12) };
}

/** I campi che mancano si ricavano da `day`, la data che l'utente sta guardando (4.5). */
function readRule(asked: RecurrenceInput, day: number): Rule {
  const rule: Rule = { freq: asked.freq, interval: asked.interval ?? 1, weekdays: [], mode: 'day', monthDay: 0, nth: 0, weekday: 0, month: 0 };
  if (rule.freq === 'daily') return rule;
  if (rule.freq === 'weekly') {
    const chosen = asked.weekdays?.length ? asked.weekdays.map((name) => WEEKDAYS.indexOf(name)) : [weekdayOf(day)];
    return { ...rule, weekdays: chosen.sort((a, b) => a - b) };
  }
  const mode = asked.month_mode ?? 'day';
  if (mode === 'last_weekday') return { ...monthly(rule, day, 'day'), mode };
  const found = monthly(rule, day, mode);
  return mode === 'day' ? { ...found, monthDay: asked.month_day ?? found.monthDay } : found;
}

function writeRule({ rule, until, count }: Series): Recurrence {
  const inMonths = rule.freq === 'monthly' || rule.freq === 'yearly';
  return {
    freq: rule.freq,
    interval: rule.interval,
    weekdays: rule.freq === 'weekly' ? rule.weekdays.map((i) => WEEKDAYS[i]!) : null,
    month_mode: inMonths ? rule.mode : null,
    month_day: inMonths && rule.mode === 'day' ? rule.monthDay : null,
    until: until === null ? null : dayText(until),
    count,
  };
}

const wallMinute = (local: string): number => dayOf(local) * 1440 + Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16));
const localText = (minute: number): string => `${dayText(Math.floor(minute / 1440))}T${clock(mod(minute, 1440))}`;
const clock = (minute: number): string => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

function compile(event: EventData): Series {
  const recurrence = event.recurrence!;
  const start = event.all_day ? dayOf(event.start_date!) * 1440 : wallMinute(event.start_local!);
  const length = event.all_day ? dayOf(event.end_date!) - dayOf(event.start_date!) : wallMinute(event.end_local!) - start;
  const first = Math.floor(start / 1440);
  return {
    allDay: event.all_day, tz: event.tz, first, minute: mod(start, 1440), length, rule: readRule(recurrence, first),
    until: recurrence.until === null ? null : dayOf(recurrence.until), count: recurrence.count,
  };
}

// ---------------------------------------------------------------- Dal numero alla data e ritorno (4.1, 4.2)

const step = (rule: Rule): number => (rule.freq === 'yearly' ? 12 : 1) * rule.interval;
const chosenBefore = (rule: Rule, weekday: number): number => rule.weekdays.filter((d) => d < weekday).length;

/** L'unica data della regola in quel mese: esiste sempre, perché nei mesi corti il 31 diventa l'ultimo giorno. */
function dayIn(rule: Rule, month: number): number {
  const first = monthStart(month);
  const last = monthStart(month + 1) - 1;
  if (rule.mode === 'day') return Math.min(first + rule.monthDay - 1, last);
  if (rule.mode === 'last_weekday') return last - mod(weekdayOf(last) - rule.weekday, 7);
  return first + mod(rule.weekday - weekdayOf(first), 7) + 7 * (rule.nth - 1);
}

/** Data numero k; la prima è la 0. */
function dateAt({ rule, first }: Series, k: number): number {
  if (rule.freq === 'daily') return first + k * rule.interval;
  if (rule.freq !== 'weekly') return dayIn(rule, monthOf(first) + k * step(rule));
  const i = k + chosenBefore(rule, weekdayOf(first));
  return mondayOf(first) + 7 * rule.interval * Math.floor(i / rule.weekdays.length) + rule.weekdays[i % rule.weekdays.length]!;
}

/** Il primo numero la cui data è quel giorno o dopo, senza guardare la fine della serie. */
function firstFrom(series: Series, day: number): number {
  const { rule, first } = series;
  if (day <= first) return 0;
  if (rule.freq === 'daily') return Math.ceil((day - first) / rule.interval);
  if (rule.freq === 'weekly') {
    const week = Math.floor((day - mondayOf(first)) / 7);
    const inWeek = week % rule.interval ? rule.weekdays.length : chosenBefore(rule, weekdayOf(day));
    return Math.max(0, Math.floor(week / rule.interval) * rule.weekdays.length + inWeek - chosenBefore(rule, weekdayOf(first)));
  }
  const k = Math.max(0, Math.floor((monthOf(day) - monthOf(first)) / step(rule)));
  return dateAt(series, k) >= day ? k : k + 1;
}

/** Quante date ha la serie. Quelle eliminate o spostate contano: "10 volte" non ne fa nascere un'altra in fondo. */
const total = (series: Series): number => series.count ?? (series.until === null ? Infinity : firstFrom(series, series.until + 1));

/** Il numero della data di quel giorno, -1 se la serie non ne ha. */
function indexOf(series: Series, day: number): number {
  const k = firstFrom(series, day);
  return k < total(series) && dateAt(series, k) === day ? k : -1;
}

const keyAt = (series: Series, k: number): string => dayText(dateAt(series, k)) + (series.allDay ? '' : `T${clock(series.minute)}`);
function indexOfKey(series: Series, key: string): number {
  if (!/^\d{4}-\d\d-\d\d(T\d\d:\d\d)?$/.test(key)) return -1;
  const day = dayOf(key);
  const k = Number.isNaN(day) ? -1 : indexOf(series, day);
  return k >= 0 && keyAt(series, k) === key ? k : -1;
}

/** Il primo giorno, da quello in poi, che rispetta la regola (4.3). */
function align(rule: Rule, day: number): number {
  if (rule.freq === 'daily') return day;
  if (rule.freq === 'weekly') {
    while (!rule.weekdays.includes(weekdayOf(day))) day++;
    return day;
  }
  let month = rule.freq === 'yearly' ? Math.floor(monthOf(day) / 12) * 12 + rule.month : monthOf(day);
  while (dayIn(rule, month) < day) month += rule.freq === 'yearly' ? 12 : 1;
  return dayIn(rule, month);
}

// ---------------------------------------------------------------- Gli orari (5)

const allDayTime = (first: number, last: number, tz: string): Time =>
  ({ all_day: true, start: null, end: null, start_date: dayText(first), end_date: dayText(last), tz });
const clockTime = (start: number, end: number, tz: string): Time => ({ all_day: false, start, end, start_date: null, end_date: null, tz });

function timeAt(series: Series, k: number): Time {
  const { tz, length } = series;
  const day = dateAt(series, k);
  if (series.allDay) return allDayTime(day, day + length, tz);
  const wall = (day * 1440 + series.minute) * MINUTE;
  const start = fromWall(tz, wall);
  // La fine è di orologio: un turno 22-6 finisce alle 6 anche la notte del cambio. Solo dentro il salto può venire prima dell'inizio: allora vale la durata.
  const end = fromWall(tz, wall + length * MINUTE);
  return clockTime(start, end > start ? end : start + length * MINUTE, tz);
}

const timeOf = ({ all_day, start, end, start_date, end_date, tz }: Time): Time => ({ all_day, start, end, start_date, end_date, tz });
const sameTime = (a: Time, b: Time): boolean =>
  a.all_day === b.all_day && a.tz === b.tz && a.start === b.start && a.end === b.end && a.start_date === b.start_date && a.end_date === b.end_date;

/**
 * Controlla un orario arrivato da fuori e svuota i campi dell'altro tipo. I secondi si tolgono, perché DatePicker li manda; un estremo uguale
 * a com'era in `before` invece non si tocca: fino al 1972 qualche fuso aveva uno scarto con i secondi, e sembrerebbe una modifica.
 */
function checkTime(time: Time, before: Time | null = null): Time {
  const tz = readZone(time.tz);
  if (time.all_day) {
    const first = readDay(time.start_date, 'start_date');
    const last = readDay(time.end_date, 'end_date');
    if (last < first) throw invalid({ end_date: "La fine viene prima dell'inizio." });
    return allDayTime(first, last, tz);
  }
  const read = (field: 'start' | 'end'): number => {
    const at = time[field];
    if (at === null) throw invalid({ [field]: field === 'start' ? "Scegli l'ora di inizio." : "Scegli l'ora di fine." });
    // Intl non accetta istanti troppo lontani: 1e13 è il 2286.
    if (Math.abs(at) > 1e13 || !inRange(Math.floor(toWall(tz, at) / DAY))) throw invalid({ [field]: BAD_DATE });
    return at === before?.[field] ? at : at - mod(toWall(tz, at), MINUTE);
  };
  const [start, end] = [read('start'), read('end')];
  if (end < start) throw invalid({ end: "La fine viene prima dell'inizio." });
  return clockTime(start, end, tz);
}

/** Un promemoria negativo ha senso solo per tutto il giorno: -540 sono le 9 del mattino. Con un orario arriverebbe a cose fatte. */
function checkReminders(reminders: number[] | undefined, allDay: boolean): void {
  if (!reminders) return;
  if (reminders.some((minutes) => minutes > 40_320)) throw invalid({ reminders: 'Un promemoria può arrivare al massimo 28 giorni prima.' });
  if (reminders.some((minutes) => minutes < (allDay ? -1439 : 0))) {
    throw invalid({ reminders: allDay ? 'Un promemoria deve arrivare entro il primo giorno.' : "Un promemoria non può arrivare dopo l'inizio." });
  }
}

// ---------------------------------------------------------------- Salvataggio (1)

const withSeries = (event: EventData, series: Series): EventData => {
  const wall = series.first * 1440 + series.minute;
  const local = series.allDay ? null : { start: localText(wall), end: localText(wall + series.length) };
  return { ...event, ...timeAt(series, 0), recurrence: writeRule(series), start_local: local?.start ?? null, end_local: local?.end ?? null };
};

function checkSeries(series: Series): Series {
  if (series.length > (series.allDay ? 366 : 366 * 1440)) {
    throw invalid({ [series.allDay ? 'end_date' : 'end']: 'Un appuntamento che si ripete può durare al massimo un anno.' });
  }
  if (!inRange(series.first) || !inRange(series.first + (series.allDay ? series.length : 0))) {
    throw invalid({ [series.allDay ? 'start_date' : 'start']: 'La prima data uscirebbe dal calendario, che va dal 1900 al 2200.' });
  }
  if (total(series) < 1) throw invalid({ recurrence: 'La ripetizione finisce prima della prima data.' });
  return series;
}

export interface Draft extends Time, Texts {
  class_id: string;
  recurrence: RecurrenceInput | null;
}
export function create(draft: Draft, id: string): EventData {
  const { title, location, notes, reminders, class_id } = draft;
  const time = checkTime(draft);
  checkReminders(reminders, time.all_day);
  const event = { id, class_id, title, location, notes, reminders, ...time, recurrence: null, start_local: null, end_local: null };
  if (!draft.recurrence) return event;
  const { day, minute, length } = measure(time);
  const rule = readRule(draft.recurrence, day);
  return withSeries(event, checkSeries({ allDay: time.all_day, tz: time.tz, first: align(rule, day), minute, length, rule, ...readEnd(draft.recurrence) }));
}

const readEnd = (asked: RecurrenceInput): Pick<Series, 'until' | 'count'> => ({ until: asked.until == null ? null : dayOf(asked.until), count: asked.count ?? null });

/** Fine "mai", o troppo lontana perché qualcuno la chieda. */
const NO_END = Number.MAX_SAFE_INTEGER;

/**
 * Estremi di tutte le date in millisecondi, comprese quelle spostate a mano: servono a scegliere in SQL che cosa espandere.
 * Tutto il giorno si allarga quanto basta a comprendere lo stesso giorno in ogni fuso.
 */
export function span({ event, exceptions }: Saved): { start: number; end: number } {
  const limits = (time: Time): [number, number] =>
    time.all_day ? [dayOf(time.start_date!) * DAY - 14 * 60 * MINUTE, (dayOf(time.end_date!) + 1) * DAY + 12 * 60 * MINUTE] : [time.start!, time.end!];
  let [start, end] = limits(event);
  if (!event.recurrence) return { start, end };
  const series = compile(event);
  const last = total(series) - 1;
  end = last === Infinity || dateAt(series, last) + 366 > LAST_DAY ? NO_END : limits(timeAt(series, last))[1];
  for (const { patch } of exceptions.values()) {
    if (!patch?.time) continue;
    const moved = limits(patch.time);
    start = Math.min(start, moved[0]);
    end = Math.max(end, moved[1]);
  }
  return { start, end };
}

// ---------------------------------------------------------------- Elenco (6)

/** Giorni chiesti, estremi compresi, e gli istanti in cui cominciano e finiscono nel fuso di chi guarda. */
export interface Window {
  tz: string;
  from: number;
  to: number;
  start: number;
  end: number;
}
const MAX_DAYS = 400;

export function windowOf(from: string, to: string, zone: string): Window {
  const tz = readZone(zone);
  const [first, last] = [readDay(from, 'from'), readDay(to, 'to')];
  if (last < first) throw invalid({ to: 'La fine del periodo viene prima del suo inizio.' });
  if (last - first >= MAX_DAYS) throw invalid({ to: `Si possono chiedere al massimo ${MAX_DAYS} giorni.` });
  return { tz, from: first, to: last, start: fromWall(tz, first * DAY), end: fromWall(tz, (last + 1) * DAY) };
}

/** La fine è esclusa: chi finisce a mezzanotte non tocca il giorno dopo. Chi dura zero appartiene al momento in cui comincia. */
const touches = (time: Time, w: Window): boolean =>
  time.all_day ? dayOf(time.start_date!) <= w.to && dayOf(time.end_date!) >= w.from : time.start! < w.end && (time.end! > w.start || time.start! >= w.start);

function show(event: EventData, key: string | null, exception: Exception | undefined, time: Time): Occurrence {
  const { title, location, notes, reminders } = event;
  const { time: moved, ...texts } = exception?.patch ?? {};
  return { title, location, notes, reminders, ...texts, ...timeOf(moved ?? time), key, exception: exception !== undefined };
}

/** Le date che toccano il periodo, non ordinate. */
export function expand({ event, exceptions }: Saved, w: Window): Occurrence[] {
  if (!event.recurrence) return touches(event, w) ? [show(event, null, undefined, event)] : [];
  const series = compile(event);
  const { tz, length } = series;
  const from = series.allDay ? w.from - length : Math.floor((toWall(tz, w.start) / MINUTE - length) / 1440) - 1;
  const to = series.allDay ? w.to : Math.floor(toWall(tz, w.end) / DAY);
  const end = total(series);
  const out: Occurrence[] = [];
  for (let k = firstFrom(series, from); k < end && dateAt(series, k) <= to; k++) {
    const key = keyAt(series, k);
    const exception = exceptions.get(key);
    // Quelle spostate si guardano dopo, una per una: possono essere finite qui da qualunque punto della serie.
    if (exception && (exception.cancelled || exception.patch?.time)) continue;
    const time = timeAt(series, k);
    if (touches(time, w)) out.push(show(event, key, exception, time));
  }
  for (const [key, exception] of exceptions) {
    const time = exception.patch?.time;
    if (time && touches(time, w)) out.push(show(event, key, exception, time));
  }
  return out;
}

/** Istante in cui comincia, per chi guarda da quel fuso. */
export const startIn = (time: Time, tz: string): number => (time.all_day ? fromWall(tz, dayOf(time.start_date!) * DAY) : time.start!);

// ---------------------------------------------------------------- Una data sola (10)

const gone = (): ApiError => new ApiError('not_found', 'Questa data non esiste più.');

/** La data con quella chiave, com'è adesso. */
export function occurrenceAt({ event, exceptions }: Saved, key: string): Occurrence {
  const series = compile(event);
  const k = indexOfKey(series, key);
  const exception = exceptions.get(key);
  if (k < 0 || exception?.cancelled) throw gone();
  return show(event, key, exception, timeAt(series, k));
}

/** Inizio e fine di una data come istanti. Tutto il giorno finisce a mezzanotte nel fuso dell'evento. */
const bounds = (time: Time): [start: number, end: number] =>
  time.all_day ? [startIn(time, time.tz), fromWall(time.tz, (dayOf(time.end_date!) + 1) * DAY)] : [time.start!, time.end!];
export function isOver(time: Time, now: number): boolean {
  const [start, end] = bounds(time);
  return end <= now && start < now;
}

/**
 * La data non finita che comincia prima; se sono tutte passate, l'ultima. Con `accept` conta solo quelle con certi testi, e può non trovarne.
 * Le date con un'eccezione si guardano a una a una; tra le altre basta la prima da oggi in avanti, o l'ultima andando indietro.
 */
export function nearest({ event, exceptions }: Saved, now: number, accept: (texts: Texts) => boolean = () => true): Occurrence | null {
  if (!event.recurrence) return accept(event) ? show(event, null, undefined, event) : null;
  const series = compile(event);
  const found: Occurrence[] = [];
  for (const [key, exception] of exceptions) {
    if (!exception.cancelled) found.push(show(event, key, exception, exception.patch?.time ?? timeAt(series, indexOfKey(series, key))));
  }
  const special = found.filter(accept);
  const plain = accept(event);
  const end = total(series);
  const today = Math.floor(toWall(series.tz, now) / DAY);
  const days = series.allDay ? series.length : Math.ceil(series.length / 1440);
  const regular = (k: number): Occurrence | null => {
    const key = keyAt(series, k);
    return exceptions.has(key) ? null : show(event, key, undefined, timeAt(series, k));
  };
  const coming = special.filter((o) => !isOver(o, now));
  for (let k = firstFrom(series, today - days - 1); plain && k < end; k++) {
    const next = regular(k);
    if (!next || isOver(next, now)) continue;
    coming.push(next);
    break;
  }
  if (coming.length) return coming.sort(byStart)[0]!;
  for (let k = Math.min(end - 1, firstFrom(series, today + 1)); plain && k >= 0; k--) {
    const last = regular(k);
    if (!last) continue;
    special.push(last);
    break;
  }
  return special.sort(byStart).at(-1) ?? null;
}
const byStart = (a: Occurrence, b: Occurrence): number => bounds(a)[0] - bounds(b)[0] || (a.key! < b.key! ? -1 : 1);

// ---------------------------------------------------------------- Modifiche (7)

export type Scope = 'one' | 'following' | 'all';
export interface Change extends Partial<Time>, Partial<Texts> {
  scope?: Scope;
  occurrence?: string | null;
  class_id?: string;
  recurrence?: RecurrenceInput | null;
  guest_ids?: string[];
}
export interface Edited {
  /** L'evento modificato; se `following` divide la serie, prima la vecchia e poi la nuova. */
  events: Saved[];
  /** La data indicata nella richiesta com'è adesso. Null se non esiste più, o se non ne era indicata una. */
  occurrence: { id: string; occurrence: string | null } | null;
  /** Falso se la richiesta ripete ciò che c'è già: non c'è niente da salvare, e soprattutto niente da dividere. */
  changed: boolean;
  /** Sono cambiati orario o giorni: nell'ultimo evento le risposte degli invitati ripartono da capo. */
  rescheduled: boolean;
}
/** La data che l'utente sta guardando. */
interface Viewed {
  /** Null se l'evento non si ripete. */
  series: Series | null;
  scope: Scope;
  k: number;
  key: string | null;
  exception: Exception | undefined;
  /** L'orario che aveva sullo schermo. */
  before: Time;
}

const same = (a: unknown, b: unknown): boolean => (Array.isArray(a) && Array.isArray(b) ? [...a].sort().join() === [...b].sort().join() : a === b);
/** I soli testi presenti nella richiesta. */
const textsIn = (change: Change): Partial<Texts> => Object.fromEntries(TEXTS.filter((f) => change[f] !== undefined).map((f) => [f, change[f]]));

/** Modifica l'evento come chiede `change`; se la serie si divide, la parte nuova prende `newId`. */
export function edit(saved: Saved, change: Change, newId: string): Edited {
  const { event, exceptions } = saved;
  const viewed = findViewed(saved, change);
  const { series, k, key } = viewed;
  const time = timeAfter(viewed.before, change);
  const touched = !sameTime(time, viewed.before);
  if (series && viewed.scope === 'one') return editOne(saved, change, viewed, time);
  if (series && viewed.before.all_day !== series.allDay) {
    // La data guardata è di un altro tipo, e i suoi promemoria contano da un altro momento: se la serie prende il suo orario prende anche quelli, altrimenti non le si possono dare.
    if (touched && time.all_day === viewed.before.all_day) change = { ...change, reminders: change.reminders ?? viewed.exception?.patch?.reminders ?? [] };
    else if (!touched && change.recurrence !== null && change.reminders?.length) throw invalid({ reminders: 'Il resto della serie non è come questa data: cambia i promemoria solo per questa data.' });
  } else if (time.all_day !== viewed.before.all_day) {
    // Chi cambia tipo senza dire i promemoria resta senza: quelli di prima contavano da un altro momento.
    change = { ...change, reminders: change.reminders ?? [] };
  }
  if (!touched && isIdle(event, change, viewed)) {
    return { events: [saved], occurrence: series && key === null ? null : { id: event.id, occurrence: key }, changed: false, rescheduled: false };
  }
  // Dalla prima data rimasta "da qui in avanti" è tutta la serie: altrimenti ne resterebbe una senza date (7.3).
  const splits = viewed.scope === 'following' && cancelledBefore(series!, exceptions, k) < k;
  const made = remake(viewed, change, time, touched, splits);
  const texts = textsIn(change);
  const base: EventData = { ...event, ...texts, class_id: change.class_id ?? event.class_id, id: splits ? newId : event.id };
  let result: Saved;
  let place: string | null = null;
  if (!made.series) {
    // Resta un evento solo: la data guardata com'è sullo schermo, con i suoi testi.
    const { time: _, ...own } = viewed.exception?.patch ?? {};
    result = { event: { ...base, ...own, ...texts, ...time, recurrence: null, start_local: null, end_local: null }, exceptions: new Map() };
  } else {
    const kept = series ? carry(exceptions, viewed, made, change, touched, splits) : { exceptions: new Map(), place: keyAt(made.series, 0) };
    result = { event: withSeries(base, made.series), exceptions: kept.exceptions };
    place = kept.place;
  }
  checkReminders(change.reminders, result.event.all_day);
  return {
    events: splits ? [truncate(saved, series!, k), result] : [result],
    occurrence: (series && key === null) || (made.series && place === null) ? null : { id: result.event.id, occurrence: place },
    changed: true,
    rescheduled: series ? made.moved || !made.sameDays : touched || made.series !== null,
  };
}

function findViewed({ event, exceptions }: Saved, change: Change): Viewed {
  if (!event.recurrence) return { series: null, scope: 'all', k: 0, key: null, exception: undefined, before: timeOf(event) };
  const series = compile(event);
  const scope = change.scope ?? 'all';
  const key = change.occurrence ?? null;
  if (key === null) {
    // Senza sapere quale data si guardava, un orario nuovo farebbe ricominciare la serie da lì.
    if (scope !== 'all' || TIMES.some((f) => change[f] !== undefined)) throw invalid({ occurrence: 'Indica quale data vuoi cambiare.' });
    return { series, scope, k: 0, key, exception: undefined, before: timeAt(series, 0) };
  }
  const k = indexOfKey(series, key);
  const exception = exceptions.get(key);
  if (k < 0 || exception?.cancelled) throw gone();
  return { series, scope, k, key, exception, before: exception?.patch?.time ?? timeAt(series, k) };
}

/** L'orario di quella data con i campi ricevuti. */
const timeAfter = (before: Time, change: Change): Time => {
  const pick = <K extends keyof Time>(field: K): Time[K] => (change[field] !== undefined ? (change[field] as Time[K]) : before[field]);
  return checkTime({ all_day: pick('all_day'), start: pick('start'), end: pick('end'), start_date: pick('start_date'), end_date: pick('end_date'), tz: pick('tz') }, before);
};

/** Solo questa data (7.2). */
function editOne({ event, exceptions }: Saved, change: Change, { series, k, key, exception, before }: Viewed, time: Time): Edited {
  if (change.recurrence === null || (change.recurrence && !sameRule(change.recurrence, series!))) {
    throw invalid({ recurrence: 'La ripetizione si cambia per tutta la serie o da qui in avanti.' });
  }
  if (change.guest_ids) throw invalid({ guest_ids: 'Gli invitati si cambiano per tutta la serie o da qui in avanti.' });
  if (change.class_id !== undefined && change.class_id !== event.class_id) throw invalid({ class_id: 'La classe si cambia per tutta la serie o da qui in avanti.' });
  checkReminders(change.reminders, time.all_day);
  const texts = textsIn(change);
  const patch: Patch = { ...exception?.patch, ...texts, time };
  // Nell'eccezione resta solo ciò che è diverso dalla serie: se torna tutto uguale sparisce. I promemoria di una data di un altro tipo restano scritti anche
  // se uguali: quelli che la serie avrà domani non saranno i suoi.
  for (const f of TEXTS) if (texts[f] !== undefined && same(texts[f], event[f]) && (f !== 'reminders' || time.all_day === event.all_day)) delete patch[f];
  // Chi cambia tipo senza dire i promemoria prende quelli della serie, se è tornata del suo tipo, altrimenti resta senza.
  if (change.reminders === undefined && time.all_day !== before.all_day) {
    if (time.all_day === event.all_day) delete patch.reminders;
    else patch.reminders = [];
  }
  if (sameTime(time, timeAt(series!, k))) delete patch.time;
  const after: Exceptions = new Map(exceptions);
  if (Object.keys(patch).length) after.set(key!, { cancelled: false, patch });
  else after.delete(key!);
  return {
    events: [{ event, exceptions: after }],
    occurrence: { id: event.id, occurrence: key },
    changed: !samePatch(patch, exception?.patch ?? {}),
    rescheduled: false,
  };
}
const samePatch = (a: Patch, b: Patch): boolean => TEXTS.every((f) => same(a[f], b[f])) && (a.time && b.time ? sameTime(a.time, b.time) : a.time === b.time);

/**
 * Orario a parte, la richiesta ripete ciò che la serie ha già. Un testo della sola data guardata conta come cambiato: quello della serie prende
 * il suo posto. Gli invitati qui non si conoscono: chi chiama toglie `guest_ids` se sono gli stessi.
 */
function isIdle(event: EventData, change: Change, { series, exception }: Viewed): boolean {
  const asked = change.recurrence;
  return (
    change.guest_ids === undefined &&
    (asked === undefined || (asked && series ? sameRule(asked, series) : asked === event.recurrence)) &&
    (change.class_id === undefined || change.class_id === event.class_id) &&
    TEXTS.every((f) => change[f] === undefined || (same(change[f], event[f]) && exception?.patch?.[f] === undefined))
  );
}

interface Remade {
  /** Null se la ripetizione è stata tolta. */
  series: Series | null;
  /** Stessi giorni e stesso intervallo: ogni data conserva il suo numero. */
  sameDays: boolean;
  /** Di quanti giorni si sposta ogni data. */
  shift: number;
  /** Cambiano ora, durata, fuso, tipo o giorno di tutte le date. */
  moved: boolean;
}

/** La serie nuova di `all`, o quella che nasce da `following` (7.4). */
function remake({ series, k }: Viewed, change: Change, time: Time, touched: boolean, splits: boolean): Remade {
  const day = series ? dateAt(series, k) : 0;
  const seen = measure(time, series && { series, k });
  // Se l'orario non è stato toccato resta quello della serie, mai quello dell'eccezione che si sta guardando.
  const shape = series && !touched ? { day, minute: series.minute, length: series.length } : seen;
  const { allDay, tz } = series && !touched ? series : { allDay: time.all_day, tz: time.tz };
  const shift = series ? shape.day - day : 0;
  const asked = change.recurrence;
  if (asked === null || (asked === undefined && !series)) return { series: null, sameDays: false, shift, moved: series !== null };

  let rule: Rule;
  let first: number;
  const sameShape = series !== null && (asked === undefined || samePattern(asked, series));
  if (sameShape) {
    rule = shiftRule({ ...series.rule, interval: asked ? (asked.interval ?? 1) : series.rule.interval }, day, shape.day);
    if (splits) first = shape.day;
    else if (shift === 0) first = series.first;
    else if (rule.freq === 'daily' || rule.freq === 'weekly') first = series.first + shift;
    // Nelle mensili sommare i giorni all'inizio sbaglia mese: si torna indietro dalla data guardata, che resta la numero k.
    else first = dayIn(rule, monthOf(shape.day) - k * step(series.rule));
  } else {
    rule = readRule(asked!, seen.day);
    first = align(rule, series && !splits ? series.first + shift : shape.day);
  }
  const sameDays = sameShape && rule.interval === series.rule.interval;
  const made: Series = { allDay, tz, first, minute: shape.minute, length: shape.length, rule, ...(asked ? readEnd(asked) : { until: series!.until, count: series!.count }) };
  if (series && (!asked || sameEnd(asked, series))) {
    // La fine non è stata toccata: il numero di date resta quello.
    const left = total(series) - (splits ? k : 0);
    if (made.count !== null) made.count = left;
    else if (made.until !== null && sameDays && total(made) !== left) made.until = Math.min(dateAt(made, left - 1), LAST_DAY);
  }
  const moved = series !== null && (shift !== 0 || allDay !== series.allDay || tz !== series.tz || made.minute !== series.minute || made.length !== series.length);
  return { series: checkSeries(made), sameDays, shift, moved };
}

/**
 * Giorno, minuto e durata di orologio di un orario. `nominal` è la data della serie da cui si parte: un estremo che l'utente non ha toccato
 * conserva l'ora nominale, perché quella che vedeva può essere slittata con l'ora legale.
 */
function measure(time: Time, nominal: { series: Series; k: number } | null = null): { day: number; minute: number; length: number } {
  if (time.all_day) return { day: dayOf(time.start_date!), minute: 0, length: dayOf(time.end_date!) - dayOf(time.start_date!) };
  let start = Math.floor(toWall(time.tz, time.start!) / MINUTE);
  let end = Math.floor(toWall(time.tz, time.end!) / MINUTE);
  if (nominal && !nominal.series.allDay && nominal.series.tz === time.tz) {
    const { series, k } = nominal;
    const was = timeAt(series, k);
    const wall = dateAt(series, k) * 1440 + series.minute;
    if (time.start === was.start) start = wall;
    if (time.end === was.end) end = wall + series.length;
  }
  return { day: Math.floor(start / 1440), minute: mod(start, 1440), length: end > start ? end - start : Math.round((time.end! - time.start!) / MINUTE) };
}

/** I giorni scritti nella richiesta sono quelli che la serie ha già? Un campo che manca vuol dire "come adesso" (4.5). */
function samePattern(asked: RecurrenceInput, series: Series): boolean {
  const now = writeRule(series);
  if (asked.freq !== now.freq) return false;
  if (asked.freq === 'daily') return true;
  if (asked.freq === 'weekly') return !asked.weekdays?.length || same(asked.weekdays, now.weekdays);
  return (asked.month_mode ?? 'day') === now.month_mode && (now.month_mode !== 'day' || asked.month_day == null || asked.month_day === now.month_day);
}
const sameEnd = (asked: RecurrenceInput, series: Series): boolean => {
  const { until, count } = readEnd(asked);
  return until === series.until && count === series.count;
};
const sameRule = (asked: RecurrenceInput, series: Series): boolean =>
  samePattern(asked, series) && (asked.interval ?? 1) === series.rule.interval && sameEnd(asked, series);

/** La regola quando una sua data passa da un giorno a un altro. */
function shiftRule(rule: Rule, from: number, to: number): Rule {
  const shift = to - from;
  if (shift === 0 || rule.freq === 'daily') return rule;
  if (rule.freq !== 'weekly') return monthly(rule, to, rule.mode);
  if (rule.interval > 1 && new Set(rule.weekdays.map((d) => Math.floor((d + shift) / 7))).size > 1) {
    throw invalid({ recurrence: 'Così i giorni finirebbero in settimane diverse. Cambia i giorni della ripetizione, oppure sposta solo questa data.' });
  }
  return { ...rule, weekdays: rule.weekdays.map((d) => mod(d + shift, 7)).sort((a, b) => a - b) };
}

/** Le eccezioni seguono la loro data (7.5). `place` è la chiave nuova della data guardata. */
function carry(
  exceptions: Exceptions, { series: old, k, key: viewedKey }: Viewed, made: Remade, change: Change, touched: boolean, splits: boolean,
): { exceptions: Exceptions; place: string | null } {
  const series = made.series!;
  const end = total(series);
  const follow = (i: number): number => {
    if (!made.sameDays) return indexOf(series, dateAt(old!, i) + made.shift);
    const to = splits ? i - k : i;
    return to < end ? to : -1;
  };
  const out: Exceptions = new Map();
  let cancelled = 0;
  for (const [key, exception] of exceptions) {
    const from = indexOfKey(old!, key);
    if (from < 0 || (splits && from < k)) continue;
    const to = follow(from);
    if (to < 0) continue;
    if (exception.cancelled) {
      out.set(keyAt(series, to), exception);
      cancelled++;
      continue;
    }
    const patch: Patch = { ...exception.patch };
    const was = patch.time?.all_day ?? old!.allDay;
    if (made.moved || (key === viewedKey && touched)) delete patch.time;
    if (key === viewedKey) for (const f of TEXTS) if (change[f] !== undefined) delete patch[f];
    // Con e senza orario i promemoria contano da momenti diversi: chi cambia tipo prende quelli della serie, chi resta di un altro tipo ha solo i suoi.
    const allDay = patch.time?.all_day ?? series.allDay;
    if (allDay !== was) delete patch.reminders;
    else if (allDay !== series.allDay) patch.reminders ??= [];
    if (Object.keys(patch).length) out.set(keyAt(series, to), { cancelled: false, patch });
  }
  if (end - cancelled < 1) throw invalid({ recurrence: 'Così non resterebbe nessuna data.' });
  const to = follow(k);
  return { exceptions: out, place: to < 0 ? null : keyAt(series, to) };
}

const cancelledBefore = (series: Series, exceptions: Exceptions, k: number): number => {
  let count = 0;
  for (const [key, { cancelled }] of exceptions) if (cancelled && indexOfKey(series, key) < k) count++;
  return count;
};

/** La serie finisce il giorno prima della data k. Eccezioni e risposte di prima non si toccano. */
function truncate({ event, exceptions }: Saved, series: Series, k: number): Saved {
  const recurrence = writeRule({ ...series, until: dateAt(series, k) - 1, count: null });
  return { event: { ...event, recurrence }, exceptions: new Map([...exceptions].filter(([key]) => indexOfKey(series, key) < k)) };
}

/** Toglie una data, o quella e le successive. Null se non ne resta nessuna: allora si elimina l'evento intero, che si può ripristinare (8). */
export function remove(saved: Saved, scope: Scope, key: string | null): Saved | null {
  const { event, exceptions } = saved;
  if (!event.recurrence || scope === 'all') return null;
  if (key === null) throw invalid({ occurrence: 'Indica quale data vuoi eliminare.' });
  const series = compile(event);
  const k = indexOfKey(series, key);
  if (k < 0 || exceptions.get(key)?.cancelled) throw gone();
  if (scope === 'following') return cancelledBefore(series, exceptions, k) === k ? null : truncate(saved, series, k);
  if (total(series) - cancelledBefore(series, exceptions, Infinity) === 1) return null;
  return { event, exceptions: new Map(exceptions).set(key, { cancelled: true, patch: null }) };
}
