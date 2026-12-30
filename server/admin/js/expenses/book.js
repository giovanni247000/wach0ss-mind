import { dayNumber, dayText } from '../calendar/time.js';

// I conti: quanto si spende in un mese o in un anno, per che cosa, chi ha contribuito, e quanto pesano gli abbonamenti. Ogni valuta fa conto a sé. Le date dei rinnovi le calcola il server.

/** @typedef {{ unit: 'week' | 'month' | 'year', every: number }} Repeat */
/**
 * Una spesa fatta una volta, o un abbonamento (`repeat`). I giorni sono testi "2026-12-28", gli importi centesimi. `charges` è ciò che si è pagato, o si pagherà, nel periodo chiesto.
 * @typedef {{
 *   id: string, class_id: string, title: string, notes: string, currency: string, date: string, amount: number, repeat: Repeat | null, ends_on: string | null,
 *   past_prices: { until: string, amount: number }[], people: string[], former_people: number, owner_id: string, reminder: number | null, next_on: string | null, charges: { date: string, amount: number }[],
 *   rev: number, created_at: number, updated_at: number, can: { edit: boolean, delete: boolean },
 * }} Expense
 */
/** Una riga dei movimenti: una spesa, o una delle volte in cui un abbonamento si è rinnovato. @typedef {{ expense: Expense, date: string, amount: number }} Entry */
/** Un periodo: il primo e l'ultimo mese. @typedef {[first: number, last: number]} Span */
/** @typedef {ReturnType<typeof openBook>} Book */

export const today = () => new Intl.DateTimeFormat('sv-SE').format(Date.now());
export const distance = (/** @type {string} */ from, /** @type {string} */ to) => dayNumber(to) - dayNumber(from);
export const addDays = (/** @type {string} */ day, /** @type {number} */ days) => dayText(dayNumber(day) + days);

/** Un mese è un numero: quello dopo è `month + 1`. */
export const monthOf = (/** @type {string} */ day) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
export const yearOf = (/** @type {number} */ month) => Math.floor(month / 12);
export const monthText = (/** @type {number} */ month) => `${yearOf(month)}-${String((month % 12) + 1).padStart(2, '0')}`;
export const firstDay = (/** @type {number} */ month) => `${monthText(month)}-01`;

/** @returns {Span} */
export const alone = (/** @type {number} */ month) => [month, month];
/** @returns {Span} */
export const wholeYear = (/** @type {number} */ month) => [yearOf(month) * 12, yearOf(month) * 12 + 11];

/** Chi ha contribuito: le persone, un `former` per ognuna che non ha più un account; `unknown` se non si è detto. @returns {string[]} */
export const contributors = (/** @type {Expense} */ { people, former_people: gone }) => (people.length || gone ? [...people, ...Array(gone).fill('former')] : ['unknown']);
/** Un importo in parti uguali. I centesimi che avanzano vanno ai primi. */
export function split(/** @type {Expense} */ expense, /** @type {number} */ amount) {
  const all = contributors(expense);
  const [each, rest] = [Math.floor(amount / all.length), amount % all.length];
  return all.map((who, i) => ({ who, amount: each + (i < rest ? 1 : 0) }));
}

/** Quante volte capita in un anno. */
const yearly = (/** @type {Repeat | null} */ repeat) => (!repeat ? 0 : { week: 365.25 / 7, month: 12, year: 1 }[repeat.unit] / repeat.every);
export const perYear = (/** @type {Expense} */ { amount, repeat }) => Math.round(amount * yearly(repeat));
/** Quanto costa quel giorno: un prezzo cambiato vale da una certa data. */
export const priceOn = (/** @type {Expense} */ { amount, past_prices }, /** @type {string} */ day) => past_prices.find(({ until }) => day < until)?.amount ?? amount;

const sum = (/** @type {{ amount: number }[]} */ all) => all.reduce((total, { amount }) => total + amount, 0);
const order = (/** @type {string | number} */ a, /** @type {string | number} */ b) => (a < b ? -1 : a > b ? 1 : 0);

export function openBook(/** @type {Expense[]} */ expenses, /** @type {string} */ now) {
  /** @type {Entry[]} */
  const all = expenses.flatMap((expense) => expense.charges.map(({ date, amount }) => ({ expense, date, amount })));
  const months = Map.groupBy(all.sort((a, b) => order(b.date, a.date) || order(b.expense.created_at, a.expense.created_at) || order(b.expense.id, a.expense.id)), ({ date }) => monthOf(date));
  const current = monthOf(now);

  /** I movimenti di un periodo, dal più recente; con `classId` solo quelli di una classe. */
  const entries = (/** @type {Span} */ [first, last], classId = '') =>
    Array.from({ length: last - first + 1 }, (_, i) => months.get(last - i) ?? []).flat().filter(({ expense }) => !classId || expense.class_id === classId);
  const own = (/** @type {Span} */ span, /** @type {string} */ currency, classId = '') => entries(span, classId).filter(({ expense }) => expense.currency === currency);
  /** Ciò che si divide per classe e per persona: quanto si è già pagato, così le parti fanno il totale che si legge. Solo di un periodo che deve ancora cominciare, il previsto. */
  const shown = (/** @type {Span} */ span, /** @type {string} */ currency, classId = '') => own(span, currency, classId).filter(({ date }) => span[0] > current || date <= now);

  /** Dal mese della prima spesa a quello di oggi. @type {Span} */
  const history = [Math.min(current, ...months.keys()), current];

  const subscriptions = (classId = '') => expenses.filter(({ repeat, class_id }) => repeat && (!classId || class_id === classId));
  /** Quelli in corso, dal primo che si rinnova. */
  const active = (classId = '') => subscriptions(classId).filter(({ next_on }) => next_on).sort((a, b) => order(a.next_on ?? '', b.next_on ?? '') || order(a.title, b.title) || order(a.id, b.id));
  /** Quanto fa ogni gruppo, da quello che pesa di più. */
  const ranked = (/** @type {Map<string, { amount: number }[]>} */ groups) => [...groups].map(([key, some]) => ({ key, amount: sum(some) })).sort((a, b) => b.amount - a.amount || order(a.key, b.key));
  /** In fondo chi non ha più un account, e ciò di cui non si è detto. */
  const rankedPeople = (/** @type {{ who: string, amount: number }[]} */ all) =>
    ranked(Map.groupBy(all, ({ who }) => who)).sort((a, b) => ['former', 'unknown'].indexOf(a.key) - ['former', 'unknown'].indexOf(b.key));

  return {
    now, entries, active, history,
    /** Il giorno della prima spesa. */
    start: (/** @type {string} */ currency, classId = '') => shown(history, currency, classId).at(-1)?.date,
    /** Quanto si è speso in ogni anno, dal più recente, fino a oggi: insieme fanno il totale. */
    years: (/** @type {string} */ currency, classId = '') =>
      [...Map.groupBy(shown(history, currency, classId), ({ date }) => Number(date.slice(0, 4)))].map(([year, some]) => ({ year, amount: sum(some) })),
    /** `paid` fino a oggi compreso; `due` deve ancora arrivare. */
    total(/** @type {Span} */ span, /** @type {string} */ currency, classId = '') {
      const some = own(span, currency, classId);
      const paid = sum(some.filter(({ date }) => date <= now));
      return { paid, due: sum(some) - paid, all: sum(some) };
    },
    /** Quanto è andato in ogni classe. */
    shares: (/** @type {Span} */ span, /** @type {string} */ currency) => ranked(Map.groupBy(shown(span, currency), ({ expense }) => expense.class_id)),
    /** Quanto ha messo ognuno. */
    parts: (/** @type {Span} */ span, /** @type {string} */ currency, classId = '') => rankedPeople(shown(span, currency, classId).flatMap(({ expense, amount }) => split(expense, amount))),
    /**
     * Con che cosa confrontare un periodo: quello prima, intero; per quello in corso solo fino allo stesso giorno, altrimenti sembrerebbe sempre di aver speso meno.
     * Zero se allora non si segnava ancora dall'inizio: il confronto ingannerebbe.
     */
    before(/** @type {Span} */ [first, last], /** @type {string} */ currency, classId = '') {
      const length = last - first + 1;
      if (!months.has(first - length)) return 0;
      const end = first <= current && current <= last ? current - length : first;
      return sum(own([first - length, first - 1], currency, classId).filter(({ date }) => monthOf(date) < end || (monthOf(date) === end && date.slice(8) <= now.slice(8))));
    },
    /** I dodici mesi fino a `last` compreso. */
    bars: (/** @type {number} */ last, /** @type {string} */ currency, classId = '') =>
      Array.from({ length: 12 }, (_, i) => ({ month: last - 11 + i, amount: sum(own(alone(last - 11 + i), currency, classId)) })),
    /** Le valute usate, dalla più frequente. */
    currencies: [...Map.groupBy(expenses, ({ currency }) => currency)].map(([currency, some]) => ({ currency, count: some.reduce((n, { charges }) => n + Math.max(1, charges.length), 0) }))
      .sort((a, b) => b.count - a.count || order(a.currency, b.currency)).map(({ currency }) => currency),
    /** Quelli conclusi, dall'ultimo. */
    ended: (classId = '') => subscriptions(classId).filter(({ next_on }) => !next_on).sort((a, b) => order(b.ends_on ?? b.date, a.ends_on ?? a.date) || order(a.title, b.title)),
    /** Quanto costano all'anno gli abbonamenti in corso, per valuta. */
    weights: (classId = '') => ranked(Map.groupBy(active(classId).map((one) => ({ currency: one.currency, amount: one.amount * yearly(one.repeat) })), ({ currency }) => currency)),
    /** Quanto ci mette ognuno, in media al mese. Le parti si arrotondano insieme, così fanno il totale. */
    monthlyParts: (/** @type {string} */ currency, classId = '') => {
      let [exact, said] = [0, 0];
      return rankedPeople(active(classId).filter((one) => one.currency === currency).flatMap((one) => {
        const all = contributors(one);
        return all.map((who) => ({ who, amount: (one.amount * yearly(one.repeat)) / 12 / all.length }));
      })).map(({ key, amount }) => {
        exact += amount;
        const part = Math.round(exact) - said;
        said += part;
        return { key, amount: part };
      });
    },
  };
}
