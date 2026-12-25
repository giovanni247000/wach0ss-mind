import { dayText, mod, parts } from './time.js';

// Le ripetizioni viste da chi modifica: come cambia una regola quando la data si sposta, e quali proporre. Le date le calcola il server (docs/RICORRENZE.md).

/** @typedef {import('./time.js').Rule} Rule */
/** @typedef {import('./time.js').Weekday} Weekday */

/** La settimana di una regola comincia sempre di lunedì, qualunque sia quella del calendario. @type {Weekday[]} */
export const WEEK = ['mo', 'tu', 'we', 'th', 'fr', 'sa', 'su'];
const weekdayOf = (/** @type {number} */ day) => WEEK[mod(parts(day).weekday - 1, 7)];
/** Quante volte quel giorno della settimana è già capitato nel mese, da 1 a 5. */
export const nth = (/** @type {number} */ day) => Math.floor((parts(day).day - 1) / 7) + 1;
export const isLast = (/** @type {number} */ day) => parts(day + 7).month !== parts(day).month;
function monthDay(/** @type {number} */ year, /** @type {number} */ month, /** @type {number} */ day) {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return Date.UTC(year, month - 1, Math.min(day, last)) / 86_400_000;
}

/** Con tutto ciò che il contratto sottintende, e senza ciò che per quella frequenza non conta. */
export function completed(/** @type {Rule} */ rule, /** @type {number} */ day) {
  /** @type {Rule} */
  const full = { freq: rule.freq, interval: rule.interval };
  if (rule.freq === 'weekly') {
    const chosen = WEEK.filter((one) => rule.weekdays?.includes(one));
    full.weekdays = chosen.length ? chosen : [weekdayOf(day)];
  }
  if (rule.freq === 'monthly' || rule.freq === 'yearly') {
    full.month_mode = rule.month_mode ?? 'day';
    if (full.month_mode === 'day') full.month_day = rule.month_day ?? parts(day).day;
  }
  if (rule.until) full.until = rule.until;
  if (rule.count) full.count = rule.count;
  return full;
}

/** La regola quando la data guardata passa dal giorno `from` al giorno `to`: come farà il server. */
export function shifted(/** @type {Rule} */ rule, /** @type {number} */ from, /** @type {number} */ to) {
  if (from === to) return rule;
  const full = completed(rule, from);
  if (rule.freq === 'weekly') full.weekdays = WEEK.filter((one) => full.weekdays?.includes(WEEK[mod(WEEK.indexOf(one) - (to - from), 7)]));
  else if (full.month_mode === 'day') full.month_day = parts(to).day;
  else if (full.month_mode === 'nth_weekday') full.month_mode = nth(to) === 5 ? 'last_weekday' : 'nth_weekday';
  else if (full.month_mode === 'last_weekday') full.month_mode = isLast(to) ? 'last_weekday' : 'nth_weekday';
  return full;
}

/** La prima data vera di una serie che comincia da `day`: se quel giorno non rispetta la regola, è una dopo. */
export function firstDate(/** @type {Rule} */ rule, /** @type {number} */ day) {
  const full = completed(rule, day);
  const { weekdays, month_mode, month_day } = full;
  if (weekdays) return [0, 1, 2, 3, 4, 5, 6].map((i) => day + i).find((one) => weekdays.includes(weekdayOf(one))) ?? day;
  if (month_mode === 'last_weekday') return [0, 1, 2, 3, 4].map((i) => day + 7 * i).find(isLast) ?? day;
  if (month_mode !== 'day' || !month_day) return day;
  const { year, month } = parts(day);
  const here = monthDay(year, month, month_day);
  return here >= day ? here : monthDay(year, month + (rule.freq === 'yearly' ? 12 : 1), month_day);
}

/** Le ripetizioni che si propongono, scritte per un giorno. @type {Record<'daily' | 'weekly' | 'everyTwoWeeks' | 'monthly' | 'yearly', (day: number) => Rule>} */
export const PRESETS = {
  daily: () => ({ freq: 'daily', interval: 1 }),
  weekly: (day) => ({ freq: 'weekly', interval: 1, weekdays: [weekdayOf(day)] }),
  everyTwoWeeks: (day) => ({ freq: 'weekly', interval: 2, weekdays: [weekdayOf(day)] }),
  monthly: (day) => ({ freq: 'monthly', interval: 1, month_mode: 'day', month_day: parts(day).day }),
  yearly: (day) => ({ freq: 'yearly', interval: 1, month_mode: 'day', month_day: parts(day).day }),
};
/** @typedef {keyof typeof PRESETS | 'never' | 'custom'} Preset */

export const sameRule = (/** @type {unknown} */ a, /** @type {unknown} */ b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** Senza la fine: quando smette non dice ogni quanto si ripete. */
export function withoutEnd(/** @type {Rule} */ rule) {
  const { until, count, ...rest } = rule;
  return /** @type {Rule} */ (rest);
}
/** Quando smette, da portare in un'altra regola. */
export const endOf = (/** @type {Rule | null} */ rule) => ({ ...(rule?.until ? { until: rule.until } : {}), ...(rule?.count ? { count: rule.count } : {}) });

/** Quale delle voci proposte è questa regola. @returns {Preset} */
export function presetOf(/** @type {Rule | null} */ rule, /** @type {number} */ day) {
  if (!rule) return 'never';
  const bare = withoutEnd(completed(rule, day));
  return /** @type {(keyof typeof PRESETS)[]} */ (Object.keys(PRESETS)).find((name) => sameRule(PRESETS[name](day), bare)) ?? 'custom';
}

/** L'ultimo giorno che si propone scegliendo "Il giorno". */
export const proposedUntil = (/** @type {Rule} */ rule, /** @type {number} */ day) => dayText(day + (rule.freq === 'yearly' ? 1826 : rule.freq === 'monthly' ? 365 : 90));
