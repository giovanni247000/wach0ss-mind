import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { create, expand, isOver, nearest, windowOf, WEEKDAYS, type Exceptions, type RecurrenceInput, type Saved, type Time } from '../src/calendar/recurrence.ts';
import { fromWall, toWall, zoneName } from '../src/calendar/tz.ts';
import { startNass } from './help.ts';

// Le regole di docs/RICORRENZE.md riscritte nel modo più ingenuo: una serie è l'elenco delle sue date, trovate con Temporal guardando un giorno alla volta.
// Serve solo a smentire il codice vero, che le calcola. Per provarne altre: SEED=7 ROUNDS=2000 node --test test/ricorrenze-modello.test.ts

// Temporal manca in Node 24: lì questi test si saltano.
const T = (globalThis as any).Temporal;
const skip = T ? false : 'serve una versione di Node con Temporal';
const SEED = Number(process.env['SEED'] ?? 1);
const ROUNDS = Number(process.env['ROUNDS'] ?? 150);

function dice(seed: number) {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));
  return { int, chance: (p: number): boolean => next() < p, one: <X>(list: readonly X[]): X => list[int(0, list.length - 1)]! };
}
type Dice = ReturnType<typeof dice>;

const ZONES = ['Europe/Zurich', 'America/New_York', 'Australia/Lord_Howe', 'Asia/Kathmandu', 'America/Sao_Paulo', 'Africa/Casablanca', 'Pacific/Apia', 'UTC'];
/** Giorni attorno ai quali succede qualcosa: cambi d'ora, fine mese, 29 febbraio, il 30 dicembre 2011 che a Samoa non c'è stato. */
const STARTS = ['2026-03-26', '2026-10-22', '2024-02-29', '2026-01-31', '2027-02-28', '2026-12-28', '2011-12-28', '2026-07-06'];

// ---------------------------------------------------------------- Il modello

type Day = any; // Temporal.PlainDate
interface Rule {
  freq: 'daily' | 'weekly' | 'monthly' | 'yearly';
  interval: number;
  /** Da 1, lunedì. */
  weekdays: number[];
  mode: 'day' | 'nth_weekday' | 'last_weekday';
  monthDay: number;
  nth: number;
  weekday: number;
  month: number;
}
interface Own {
  gone?: true;
  title?: string;
  time?: Time;
}
interface Series {
  rule: Rule;
  days: Day[];
  /** Altre date oltre quelle dell'elenco, che si ferma lontano dal periodo confrontato. */
  more: boolean;
  /** Null: tutto il giorno. */
  clock: any;
  /** Minuti di orologio, o giorni oltre il primo. */
  length: number;
  tz: string;
  /** Ciò che una data ha di suo, per numero. */
  own: Map<number, Own>;
}

/** Una data come la mostra un elenco. */
interface Line extends Time {
  id: string;
  occurrence: string | null;
  exception: boolean;
  title: string;
}

const before = (a: Day, b: Day): boolean => T.PlainDate.compare(a, b) < 0;
const isLast = (day: Day): boolean => day.add({ days: 7 }).month !== day.month;
/** La regola "il giorno X del mese" che passa da quel giorno. */
function monthly(rule: Rule, day: Day, mode: Rule['mode']): Rule {
  const nth = Math.ceil(day.day / 7);
  const named = nth === 5 || (mode === 'last_weekday' && isLast(day)) ? 'last_weekday' : 'nth_weekday';
  return { ...rule, mode: mode === 'day' ? 'day' : named, monthDay: day.day, nth, weekday: day.dayOfWeek, month: day.month };
}
function ruleFrom(asked: RecurrenceInput, day: Day): Rule {
  const weekdays = asked.weekdays?.length ? asked.weekdays.map((name) => WEEKDAYS.indexOf(name) + 1) : [day.dayOfWeek];
  const rule = monthly({ freq: asked.freq, interval: asked.interval ?? 1, weekdays } as Rule, day, asked.month_mode ?? 'day');
  if (asked.month_mode === 'last_weekday') rule.mode = 'last_weekday';
  if (rule.mode === 'day') rule.monthDay = asked.month_day ?? day.day;
  return rule;
}
/** È un giorno della regola, intervallo a parte? */
function fits(rule: Rule, day: Day): boolean {
  if (rule.freq === 'daily') return true;
  if (rule.freq === 'weekly') return rule.weekdays.includes(day.dayOfWeek);
  if (rule.freq === 'yearly' && day.month !== rule.month) return false;
  if (rule.mode === 'day') return day.day === Math.min(rule.monthDay, day.daysInMonth);
  return day.dayOfWeek === rule.weekday && (rule.mode === 'last_weekday' ? isLast(day) : Math.ceil(day.day / 7) === rule.nth);
}
function stepsBetween({ freq }: Rule, first: Day, day: Day): number {
  const monday = (d: Day): Day => d.subtract({ days: d.dayOfWeek - 1 });
  if (freq === 'daily') return first.until(day).days;
  if (freq === 'weekly') return monday(first).until(monday(day)).days / 7;
  return freq === 'monthly' ? (day.year - first.year) * 12 + day.month - first.month : day.year - first.year;
}
/** Un giorno alla volta, dal primo che rispetta la regola. */
function datesOf(rule: Rule, from: Day, until: string | null, count: number | null, horizon: Day): { days: Day[]; more: boolean } {
  let day = from;
  while (!fits(rule, day)) day = day.add({ days: 1 });
  const first = day;
  const days: Day[] = [];
  for (; ; day = day.add({ days: 1 })) {
    if ((until && before(T.PlainDate.from(until), day)) || (count !== null && days.length === count)) return { days, more: false };
    if (before(horizon, day)) return { days, more: true };
    if (fits(rule, day) && stepsBetween(rule, first, day) % rule.interval === 0) days.push(day);
  }
}

const zoned = (at: number, tz: string): any => T.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(tz);
const wallOf = (at: number, tz: string): any => zoned(at, tz).toPlainDateTime();
const instantOf = (wall: any, tz: string): number => wall.toZonedDateTime(tz, { disambiguation: 'compatible' }).epochMilliseconds;
const timed = (start: number, end: number, tz: string): Time => ({ all_day: false, start, end, start_date: null, end_date: null, tz });
const wholeDays = (first: Day, last: Day, tz: string): Time => ({ all_day: true, start: null, end: null, start_date: first.toString(), end_date: last.toString(), tz });
const minutes = (a: any, b: any): number => a.until(b, { largestUnit: 'minutes' }).minutes;

function nominal(s: Series, i: number): Time {
  if (!s.clock) return wholeDays(s.days[i], s.days[i].add({ days: s.length }), s.tz);
  const wall = s.days[i].toPlainDateTime(s.clock);
  const start = instantOf(wall, s.tz);
  const end = instantOf(wall.add({ minutes: s.length }), s.tz);
  return timed(start, end > start ? end : start + s.length * 60_000, s.tz);
}
const keyOf = (s: Series, i: number): string => s.days[i].toString() + (s.clock ? `T${s.clock.toString().slice(0, 5)}` : '');
const shown = (s: Series, i: number): Time => s.own.get(i)?.time ?? nominal(s, i);
const alive = (s: Series): number[] => s.days.map((_, i) => i).filter((i) => !s.own.get(i)?.gone);

/** Giorno, ora e durata scritti in un orario. Un estremo uguale a quello della data numero k conserva l'ora della serie, anche se quella notte era slittata. */
function shapeOf(time: Time, s: Series | null = null, k = 0): { day: Day; clock: any; length: number } {
  if (time.all_day) {
    const day = T.PlainDate.from(time.start_date);
    return { day, clock: null, length: day.until(T.PlainDate.from(time.end_date)).days };
  }
  let [start, end] = [wallOf(time.start!, time.tz), wallOf(time.end!, time.tz)];
  if (s?.clock && s.tz === time.tz) {
    const [was, wall] = [nominal(s, k), s.days[k].toPlainDateTime(s.clock)];
    if (time.start === was.start) start = wall;
    if (time.end === was.end) end = wall.add({ minutes: s.length });
  }
  const length = minutes(start, end);
  return { day: start.toPlainDate(), clock: start.toPlainTime(), length: length > 0 ? length : (time.end! - time.start!) / 60_000 };
}

/** La serie quando l'utente mette la data numero k a quell'orario: le altre si spostano allo stesso modo. Null se la regola non lo sa scrivere. */
function moveAll(s: Series, k: number, time: Time): Series | null {
  const { day, clock, length } = shapeOf(time, s, k);
  const old = s.days[k];
  const shift = old.until(day).days;
  const moved = { ...s, clock, length, tz: time.tz };
  if (shift === 0) return moved;
  if (s.rule.freq === 'daily') return { ...moved, days: s.days.map((d) => d.add({ days: shift })) };
  if (s.rule.freq === 'weekly') {
    const rotated = s.rule.weekdays.map((d) => d - 1 + shift);
    if (s.rule.interval > 1 && new Set(rotated.map((d) => Math.floor(d / 7))).size > 1) return null;
    return { ...moved, rule: { ...s.rule, weekdays: rotated.map((d) => (((d % 7) + 7) % 7) + 1) }, days: s.days.map((d) => d.add({ days: shift })) };
  }
  const rule = monthly(s.rule, day, s.rule.mode);
  const months = (day.year - old.year) * 12 + day.month - old.month;
  const days = s.days.map((d) => {
    let found = d.with({ day: 1 }).add({ months });
    while (!fits(rule, found)) found = found.add({ days: 1 });
    return found;
  });
  return { ...moved, rule, days };
}

const sameTime = (a: Time, b: Time): boolean => (['all_day', 'tz', 'start', 'end', 'start_date', 'end_date'] as const).every((field) => a[field] === b[field]);
/** Toglie ciò che è vuoto: una data che torna uguale alla serie non è più un'eccezione. */
function setOwn(own: Map<number, Own>, i: number, value: Own): void {
  const kept = Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Own;
  if (Object.keys(kept).length) own.set(i, kept);
  else own.delete(i);
}
const sliceOwn = (own: Map<number, Own>, from: number, to = Infinity): Map<number, Own> =>
  new Map([...own].filter(([i]) => i >= from && i < to).map(([i, value]) => [i - from, { ...value }]));
/** Le date prima della numero `cut`, com'erano. */
const upTo = (s: Series, cut: number): Series => ({ ...s, days: s.days.slice(0, cut), more: false, own: sliceOwn(s.own, 0, cut) });

/** La serie che nasce da una richiesta. Conta il giorno che si manda: il 30 dicembre 2011 a Samoa è diventato il 31. */
function seriesFrom(asked: RecurrenceInput, time: Time, horizon: Day): Series {
  const { day, clock, length } = shapeOf(time);
  const rule = ruleFrom(asked, day);
  return { rule, ...datesOf(rule, day, asked.until ?? null, asked.count ?? null, horizon), clock, length, tz: time.tz, own: new Map() };
}

/** La richiesta scrive i giorni che la serie ha già? Un campo che manca vuol dire "come adesso". */
function samePattern(asked: RecurrenceInput, has: Rule): boolean {
  if (asked.freq !== has.freq) return false;
  if (has.freq === 'daily') return true;
  if (has.freq === 'weekly') return !asked.weekdays?.length || String(asked.weekdays.map((name) => WEEKDAYS.indexOf(name) + 1).sort()) === String([...has.weekdays].sort());
  return (asked.month_mode ?? 'day') === has.mode && (has.mode !== 'day' || asked.month_day == null || asked.month_day === has.monthDay);
}

/**
 * La serie dalla data `cut` in poi, quando guardando la numero k si scelgono un orario e una regola (con un numero di volte). `place` è il nuovo
 * numero di quella data, `again` dice se gli invitati devono rispondere di nuovo. Null se la richiesta va rifiutata.
 */
function remade(s: Series, cut: number, k: number, wanted: Time, asked: RecurrenceInput | undefined, horizon: Day): { series: Series; place: number | null; again: boolean } | null {
  const touched = !sameTime(wanted, shown(s, k));
  const same = !asked || samePattern(asked, s.rule);
  const interval = asked ? asked.interval ?? 1 : s.rule.interval;
  // Con giorni nuovi lo spostamento è quello della sola data guardata, come se la serie fosse giornaliera.
  const base: Series = { ...s, rule: same ? { ...s.rule, interval } : { ...s.rule, freq: 'daily' } };
  const moved = touched ? moveAll(base, k, wanted) : base;
  if (!moved) return null;
  const shift = s.days[k].until(moved.days[k]).days;
  let next: Series = { ...moved, days: moved.days.slice(cut) };
  if (asked) {
    const rule = same ? moved.rule : ruleFrom(asked, shapeOf(wanted, s, k).day);
    const first = same || cut ? moved.days[cut]! : s.days[0].add({ days: shift });
    next = { ...moved, rule, ...datesOf(rule, first, null, asked.count!, horizon) };
  }
  // Con gli stessi giorni ogni data conserva il suo numero; altrimenti è quella che cade nello stesso giorno.
  const byNumber = same && interval === s.rule.interval;
  const find = (i: number): number => {
    if (byNumber) return i - cut < next.days.length || next.more ? i - cut : -1;
    return next.days.findIndex((day) => day.equals(s.days[i].add({ days: shift })));
  };
  const rescheduled = next.length !== s.length || next.tz !== s.tz || String(next.clock) !== String(s.clock) || shift !== 0;
  next.own = new Map();
  for (const [i, value] of s.own) {
    if (i >= cut && find(i) >= 0) setOwn(next.own, find(i), { ...value, ...((rescheduled || (i === k && touched)) && { time: undefined! }) });
  }
  if (!alive(next).length && !next.more) return null;
  return { series: next, place: find(k) < 0 ? null : find(k), again: rescheduled || !byNumber };
}

/** Inizio e fine come istanti; tutto il giorno, nel fuso dell'evento. */
function bounds(o: Time): [number, number] {
  if (!o.all_day) return [o.start!, o.end!];
  const midnight = (day: string, after: number): number => instantOf(T.PlainDate.from(day).add({ days: after }).toPlainDateTime(), o.tz);
  return [midnight(o.start_date!, 0), midnight(o.end_date!, 1)];
}
/** Se una data tocca i giorni da `first` a `last`, visti da quel fuso. */
function touching(first: Day, last: Day, tz: string): (o: Time) => boolean {
  const [start, end] = [instantOf(first.toPlainDateTime(), tz), instantOf(last.add({ days: 1 }).toPlainDateTime(), tz)];
  return (o) => (o.all_day ? o.start_date! <= last.toString() && o.end_date! >= first.toString() : o.start! < end && (o.end! > start || o.start! >= start));
}
/** Solo ciò che il modello conosce, in un ordine qualunque ma sempre lo stesso. */
const lines = (list: any[]): Line[] =>
  list
    .map(({ id, occurrence, exception, title, all_day, start, end, start_date, end_date, tz }) =>
      ({ id, occurrence, exception, title, all_day, start, end, start_date, end_date, tz }))
    .sort((a, b) => (a.id + a.occurrence < b.id + b.occurrence ? -1 : 1));

// ---------------------------------------------------------------- Il caso

function randomRecurrence({ int, one, chance }: Dice): RecurrenceInput {
  const freq = one(['daily', 'weekly', 'weekly', 'monthly', 'monthly', 'yearly'] as const);
  const out: RecurrenceInput = { freq, interval: one([1, 1, 1, 2, 3, 5]) };
  if (freq === 'weekly' && chance(0.7)) out.weekdays = WEEKDAYS.filter(() => chance(0.4));
  if (freq === 'monthly' || freq === 'yearly') {
    if (chance(0.7)) out.month_mode = one(['day', 'nth_weekday', 'last_weekday'] as const);
    if (chance(0.3) && (out.month_mode ?? 'day') === 'day') out.month_day = one([1, 15, 28, 29, 30, 31]);
  }
  if (chance(0.4)) out.count = int(1, 14);
  return out;
}
function randomTime({ int, one, chance }: Dice, day: Day, tz: string, allDay = chance(0.25)): Time {
  if (allDay) return wholeDays(day, day.add({ days: one([0, 0, 1, 4]) }), tz);
  const wall = day.toPlainDateTime({ hour: one([0, 1, 2, 2, 3, 9, 18, 23]), minute: one([0, 30, 15, 45]) });
  const start = instantOf(wall, tz);
  return timed(start, Math.max(start, instantOf(wall.add({ minutes: one([0, 30, 60, 90, 480, 1500, 2880]) }), tz)), tz);
}
/** Un orario nuovo per una data che si sta guardando, come lo sceglierebbe una persona. */
function otherTime(random: Dice, seen: Time): Time {
  const { int, one, chance } = random;
  const days = one([0, 0, 0, 1, -1, 2, 7, -7, int(-35, 35)]);
  if (chance(0.1)) return randomTime(random, shapeOf(seen).day, chance(0.5) ? one(ZONES) : seen.tz, !seen.all_day);
  if (seen.all_day) {
    const first = T.PlainDate.from(seen.start_date).add({ days });
    return wholeDays(first, first.add({ days: one([0, 1, 5]) }), seen.tz);
  }
  if (chance(0.15)) return timed(seen.start!, seen.end! + 1_800_000, seen.tz);
  if (chance(0.1)) return timed(seen.start!, seen.end!, one(ZONES));
  const wall = wallOf(seen.start!, seen.tz).add({ days }).add({ minutes: one([0, 30, -30, 60, 615, -500]) });
  const start = instantOf(wall, seen.tz);
  return timed(start, Math.max(start, instantOf(wall.add({ minutes: one([15, 60, 90, 480, 2000]) }), seen.tz)), seen.tz);
}
const timeFields = (now: Time, was: Time): object => ({
  ...(now.all_day !== was.all_day && { all_day: now.all_day, reminders: [] }), ...(now.tz !== was.tz && { tz: now.tz }),
  ...(now.all_day ? { start_date: now.start_date, end_date: now.end_date } : { start: now.start, end: now.end }),
});

test('i fusi: ogni zona, attorno ai suoi cambi d\'ora dal 1900 al 2200, come Temporal', { skip }, () => {
  const { int } = dice(SEED);
  const [from, to] = [Date.UTC(1900, 0, 2), Date.UTC(2199, 11, 30)];
  let checks = 0;
  assert.equal(zoneName('europe/ZURICH'), 'Europe/Zurich');
  for (const tz of [...Intl.supportedValuesOf('timeZone'), 'UTC', 'Europe/Kyiv', 'US/Eastern', 'Etc/GMT+5']) {
    assert.equal(zoneName(tz), tz);
    for (const year of [int(1900, 1945), int(1946, 1975), int(1976, 2030), int(2031, 2199)]) {
      const change = zoned(Date.UTC(year, int(0, 11), int(1, 28)), tz).getTimeZoneTransition('next');
      const centre = change && change.year < 2200 ? change.epochMilliseconds : Date.UTC(year, 5, 1);
      for (const seconds of [-90_000, -3600, -1, 0, 1, 1800, 3600, 7200, 90_000, int(-1e7, 1e7)]) {
        const at = Math.min(Math.max(centre + seconds * 1000, from), to);
        const wall = at + Math.trunc(zoned(at, tz).offsetNanoseconds / 1e6);
        assert.equal(toWall(tz, at), wall, `${tz} ${new Date(at).toISOString()}`);
        // Attorno al cambio: ore che non esistono e ore che capitano due volte.
        const minute = Math.floor(wall / 60_000) * 60_000 + int(-90, 90) * 60_000;
        assert.equal(fromWall(tz, minute), instantOf(T.PlainDateTime.from(new Date(minute).toISOString().slice(0, 19)), tz), `${tz} ${new Date(minute).toISOString()}`);
        checks += 2;
      }
    }
  }
  assert.ok(checks > 30_000);
  for (const wrong of ['', 'Marte/Olimpo', '+02:00', 'UTC+2', '-05:00', 'Europe/Zurich\0', ' UTC', 'x'.repeat(65), '__proto__']) assert.equal(zoneName(wrong), null, wrong);
});

test('elenchi e prossima data: le stesse date trovate un giorno alla volta', { skip }, () => {
  const random = dice(SEED + 1000);
  const { int, one, chance } = random;
  let compared = 0;
  for (let round = 0; round < ROUNDS; round++) {
    const day = T.PlainDate.from(one(STARTS)).add({ days: int(-4, 4) });
    const time = randomTime(random, day, one(ZONES));
    const asked = randomRecurrence(random);
    if (chance(0.2) && !asked.count) asked.until = day.add({ days: int(40, 500) }).toString();
    const series = seriesFrom(asked, time, day.add({ days: 900 }));
    const make = () => create({ ...time, class_id: 'c', title: 'T', location: '', notes: '', reminders: [], recurrence: asked }, 'A');
    if (!series.days.length && !series.more) {
      assert.throws(make, /finisce prima della prima data/);
      continue;
    }
    const event = make();
    const exceptions: Exceptions = new Map();
    for (const i of series.days.map((_, n) => n).slice(0, 60)) {
      if (!chance(0.15)) continue;
      const own: Own = chance(0.4) ? { gone: true } : chance(0.6) ? { time: otherTime(random, nominal(series, i)) } : { title: 'Suo' };
      series.own.set(i, own);
      const { gone, ...patch } = own;
      exceptions.set(keyOf(series, i), { cancelled: gone === true, patch: gone ? null : patch });
    }
    const saved: Saved = { event, exceptions };
    const all = alive(series).map((i) => ({ id: 'A', occurrence: keyOf(series, i), exception: series.own.has(i), title: series.own.get(i)?.title ?? 'T', ...shown(series, i) }));
    const why = JSON.stringify([asked, time, [...exceptions]]).slice(0, 1500);

    for (let i = 0; i < 4; i++) {
      const tz = one(ZONES);
      const first = day.add({ days: int(-30, 420) });
      const last = first.add({ days: one([0, 1, 6, 41, 120, 399]) });
      const found = expand(saved, windowOf(first.toString(), last.toString(), tz)).map((date) => ({ id: 'A', occurrence: date.key, ...date }));
      assert.deepEqual(lines(found), lines(all.filter(touching(first, last, tz))), `dal ${first} al ${last}, ${tz}: ${why}`);
      compared += found.length;

      const now = zoned(instantOf(day.add({ days: int(-20, 380) }).toPlainDateTime({ hour: int(0, 23) }), tz), tz).epochMilliseconds;
      const open = (o: Time): boolean => bounds(o)[1] > now || bounds(o)[0] >= now;
      const inOrder = [...all].sort((a, b) => bounds(a)[0] - bounds(b)[0] || (a.occurrence < b.occurrence ? -1 : 1));
      const next = inOrder.find(open) ?? inOrder.at(-1);
      const got = nearest(saved, now);
      if (series.more && !(next && open(next))) {
        assert.ok(got && open(got) && got.key! > day.add({ days: 900 }).toString(), `oltre l'elenco: ${why}`);
      } else {
        assert.equal(got?.key, next?.occurrence, `prossima alle ${new Date(now).toISOString()}: ${why}`);
        if (got) assert.equal(isOver(got, now), !open(next!));
      }
    }
  }
  assert.ok(compared > ROUNDS * 20, `confrontate solo ${compared} date`);
});

test('sequenze casuali di modifiche attraverso le rotte: resta sempre ciò che dice il modello', { skip }, async (t) => {
  const nass = await startNass(t, { now: () => Date.parse('2026-12-24T12:00+01:00') });
  const [bea, ciro, dina] = [nass.user('bea'), nass.user('ciro'), nass.user('dina')];
  const classId = nass.klass('calendar', 'Privato', { [bea.id]: 'vaoo', [dina.id]: 'v---' }, { scope: 'busy' });
  const random = dice(SEED + 2000);
  const { int, one, chance } = random;
  const done: Record<string, number> = {};

  for (let round = 0; round < ROUNDS; round++) {
    nass.ctx.db.run('DELETE FROM events');
    const day = T.PlainDate.from(one(STARTS)).add({ days: int(-4, 4) });
    const [from, to] = [day.subtract({ days: 60 }), day.add({ days: 339 })];
    const horizon = to.add({ days: 260 });
    const window = `/calendar/occurrences?from=${from}&to=${to}&tz=UTC`;
    const inWindow = touching(from, to, 'UTC');

    /** Gli eventi del modello: una serie, oppure l'orario di un evento solo. */
    const world = new Map<string, { title: string; answer: string; rev: number; series: Series | null; single: Time | null }>();
    const time = randomTime(random, day, one(ZONES));
    const asked = randomRecurrence(random);
    if (chance(0.3) && !asked.count) asked.until = day.add({ days: int(0, 500) }).toString();
    const history: string[] = [JSON.stringify({ asked, time })];
    const fresh = seriesFrom(asked, time, horizon);
    const born = await bea.post('/calendar/events', { title: 'T', class_id: classId, ...time, recurrence: asked, guest_ids: [ciro.id] });
    assert.equal(born.status, fresh.days.length || fresh.more ? 201 : 422, history[0]);
    if (born.status === 422) continue;
    world.set(born.body.id, { title: 'T', answer: 'pending', rev: 1, single: null, series: fresh });

    for (let step = 0; step < 6 && world.size; step++) {
      const [id, event] = one([...world]);
      const { series } = event;
      if (!series) break;
      const near = alive(series).filter((i) => !before(series.days[i], from) && !before(to, series.days[i]));
      if (!near.length) break;
      const k = one(near);
      const key = keyOf(series, k);
      const seen = shown(series, k);
      const own = series.own.get(k) ?? {};
      if (chance(0.5) && event.answer === 'pending') {
        await ciro.ok(200, 'POST', `/calendar/events/${id}/respond`, { status: 'accepted' });
        event.answer = 'accepted';
      }
      const op = one(['one testo', 'one orario', 'one via', 'testo', 'orario', 'orario', 'fine', 'regola', 'regola e orario', 'uno solo', 'via', 'uguale'] as const);
      const scope = one(['following', 'all'] as const);
      const title = `T${round}.${step}`;
      const why = (): string => [...history, `${scope} ${key} ${op}`].join('\n').slice(0, 3000);
      done[op] = (done[op] ?? 0) + 1;

      const patch = async (body: object): Promise<any> => {
        history.push(JSON.stringify(body));
        const reply = await bea.patch(`/calendar/events/${id}`, { occurrence: key, rev: event.rev, ...body });
        return reply.status === 200 ? reply.body : assert.equal(reply.status, 422, why());
      };
      /** "Da qui in avanti" divide la serie, se prima resta qualcosa. Restituisce da quale data comincia la parte nuova. */
      const cut = scope === 'following' && alive(series).some((i) => i < k) ? k : 0;
      const apply = (reply: any, next: { title?: string; series: Series | null; single?: Time | null; answer: string }, place: number | null): void => {
        const target = cut ? reply.events[1]?.id : id;
        assert.deepEqual(reply.events.map((e: any) => e.id), cut ? [id, target] : [id], why());
        if (cut) world.set(id, { ...event, rev: event.rev + 1, series: upTo(series, cut) });
        world.set(target, { title: event.title, single: null, rev: cut ? 1 : event.rev + 1, ...next });
        const expected = place === null ? null : { id: target, occurrence: next.series ? keyOf(next.series, place) : null };
        assert.deepEqual(reply.occurrence, expected, why());
      };

      if (op === 'one testo' || op === 'one orario') {
        const same = chance(0.2);
        const wanted = op === 'one testo' ? { title: same ? event.title : title } : { time: same ? nominal(series, k) : otherTime(random, seen) };
        const reply = await patch({ scope: 'one', ...(wanted.time ? timeFields(wanted.time, seen) : wanted) });
        assert.deepEqual([reply?.events.length, reply?.occurrence], [1, { id, occurrence: key }], why());
        const after: Own = { ...own };
        if (wanted.title !== undefined) after.title = wanted.title === event.title ? undefined! : wanted.title;
        if (wanted.time && !sameTime(wanted.time, seen)) after.time = sameTime(wanted.time, nominal(series, k)) ? undefined! : wanted.time;
        const was = JSON.stringify(own);
        setOwn(series.own, k, after);
        if (JSON.stringify(series.own.get(k) ?? {}) !== was) event.rev++;
      } else if (op === 'one via') {
        await bea.ok(204, 'DELETE', `/calendar/events/${id}?scope=one&occurrence=${key}`);
        history.push(`DELETE one ${key}`);
        if (alive(series).length === 1 && !series.more) world.delete(id);
        else series.own.set(k, { gone: true });
        event.rev++;
      } else if (op === 'via') {
        await bea.ok(204, 'DELETE', `/calendar/events/${id}?scope=${scope}&occurrence=${key}`);
        history.push(`DELETE ${scope} ${key}`);
        if (cut) world.set(id, { ...event, rev: event.rev + 1, series: upTo(series, cut) });
        else {
          world.delete(id);
          // Ripristinato, è identico a prima.
          if (chance(0.5)) {
            await bea.ok(200, 'POST', `/calendar/events/${id}/restore`);
            world.set(id, event);
          }
        }
      } else if (op === 'testo') {
        const reply = await patch({ scope, title });
        const after = sliceOwn(series.own, cut);
        setOwn(after, k - cut, { ...own, title: undefined! });
        apply(reply, { title, answer: event.answer, series: { ...series, days: series.days.slice(cut), own: after } }, k - cut);
      } else if (op === 'uno solo') {
        const reply = await patch({ scope, recurrence: null });
        apply(reply, { title: own.title ?? event.title, answer: 'pending', series: null, single: seen }, 0);
      } else if (op === 'uguale') {
        // Un programma che rimanda tutto ciò che ha sullo schermo, senza che l'utente abbia cambiato niente.
        const all = (await bea.ok(200, 'GET', `/calendar/events/${id}/occurrence?key=${key}`)) as any;
        const { title: _t, ...rest } = all;
        const reply = await patch({ ...rest, scope: one(['one', 'following', 'all']), guest_ids: undefined });
        assert.deepEqual([reply?.events.length, reply?.events[0].rev, reply?.occurrence], [1, event.rev, { id, occurrence: key }], why());
      } else {
        // A volte una data spostata a mano torna proprio all'orario della serie.
        const wanted = op !== 'orario' && op !== 'regola e orario' ? seen : chance(0.2) ? nominal(series, k) : otherTime(random, seen);
        const current = (await bea.ok(200, 'GET', `/calendar/events/${id}`)).recurrence;
        let recurrence: RecurrenceInput | undefined;
        if (op !== 'orario') {
          // Un numero di volte sempre diverso da adesso: la fine che resta uguale ha già i suoi casi di prova.
          const count = one([1, 2, 5, 9, 16].filter((n) => n !== current.count));
          recurrence = op === 'fine' ? { ...current, until: null, count } : { ...randomRecurrence(random), until: null, count };
        }
        const touched = !sameTime(wanted, seen);
        const reply = await patch({ scope, ...(touched && timeFields(wanted, seen)), ...(recurrence && { recurrence }) });
        if (!touched && !recurrence) {
          assert.deepEqual([reply.events.length, reply.events[0].rev], [1, event.rev], why());
          continue;
        }
        const next = remade(series, cut, k, wanted, recurrence, horizon);
        assert.equal(reply === undefined, next === null, `${reply ? 'accettata' : 'rifiutata'}: ${why()}`);
        if (next) apply(reply, { answer: next.again ? 'pending' : event.answer, series: next.series }, next.place);
      }

      // Tutto ciò che si vede nel periodo, confrontato con il modello.
      const expected = [...world].flatMap(([eventId, { title: base, series: s, single }]): Line[] => {
        if (!s) return [{ id: eventId, occurrence: null, exception: false, title: base, ...single! }];
        return alive(s).map((i) => ({ id: eventId, occurrence: keyOf(s, i), exception: s.own.has(i), title: s.own.get(i)?.title ?? base, ...shown(s, i) }));
      });
      const visible = expected.filter(inWindow);
      assert.deepEqual(lines((await bea.ok(200, 'GET', window)).items), lines(visible), why());
      // Chi vede solo "Occupato" trova le stesse ore, e nient'altro.
      const covered = visible.map((o) => ({ ...o, title: 'Occupato', exception: false, tz: 'UTC' }));
      assert.deepEqual(lines((await dina.ok(200, 'GET', window)).items), lines(covered), why());

      for (const [eventId, state] of world) {
        const now = await bea.ok(200, 'GET', `/calendar/events/${eventId}`);
        assert.deepEqual([now.rev, now.title, now.guests], [state.rev, state.title, [{ user_id: ciro.id, status: state.answer }]], why());
        // L'evento porta sempre l'orario della prima data.
        if (state.series?.days.length) assert.ok(sameTime(now, nominal(state.series, 0)), `prima data: ${why()}`);
      }
    }
  }
  assert.equal(Object.keys(done).length, 11, JSON.stringify(done));
});
