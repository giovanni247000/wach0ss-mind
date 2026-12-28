import { DAY } from '../calendar/tz.ts';

// Le date in cui si paga, e quanto. Una spesa fatta una volta sola ha una data e basta; un abbonamento ne ha una a ogni rinnovo.
// I giorni sono testi "2026-12-28": si confrontano così come sono.

export const UNITS = ['week', 'month', 'year'] as const;
export interface Repeat {
  unit: (typeof UNITS)[number];
  every: number;
}
/** Un prezzo di prima: vale per i rinnovi che vengono prima di `until`. */
export interface PastPrice {
  until: string;
  amount: number;
}
export interface Cost {
  /** Quando è stata fatta la spesa, o la prima volta che si paga l'abbonamento. */
  date: string;
  /** In centesimi. Di un abbonamento è il prezzo di adesso. */
  amount: number;
  repeat: Repeat | null;
  /** L'ultimo giorno in cui può ancora rinnovarsi. */
  ends_on: string | null;
  /** Dal più vecchio. */
  past_prices: PastPrice[];
}
export interface Charge {
  date: string;
  amount: number;
}

const dayText = (at: number): string => new Date(at).toISOString().slice(0, 10);
const dayBefore = (day: string): string => dayText(Date.parse(day) - DAY);

/** Il giorno del rinnovo `k`; la prima data è il numero 0. I mesi si contano sempre da quella: chi parte il 31 paga a fine mese, e dopo febbraio torna al 31. */
function dateAt(first: string, { unit, every }: Repeat, k: number): string {
  const [year, month, day] = first.split('-').map(Number) as [number, number, number];
  if (unit === 'week') return dayText(Date.UTC(year, month - 1, day + 7 * every * k));
  const at = month - 1 + k * every * (unit === 'year' ? 12 : 1);
  const last = new Date(Date.UTC(year, at + 1, 0)).getUTCDate();
  return dayText(Date.UTC(year, at, Math.min(day, last)));
}

/** Quanti giorni possono passare, al massimo, tra un rinnovo e l'altro. */
const LONGEST = { week: 7, month: 31, year: 366 };

/** Il numero del primo rinnovo da `day` in poi. */
function firstFrom(first: string, repeat: Repeat, day: string): number {
  if (day <= first) return 0;
  let k = Math.floor((Date.parse(day) - Date.parse(first)) / DAY / (LONGEST[repeat.unit] * repeat.every));
  while (dateAt(first, repeat, k) < day) k++;
  return k;
}

const priceOn = ({ amount, past_prices }: Cost, day: string): number => past_prices.find((price) => day < price.until)?.amount ?? amount;

/** Che cosa si è pagato, o si pagherà, da `from` a `to` compresi. */
export function chargesBetween(cost: Cost, from: string, to: string): Charge[] {
  const { date, repeat, ends_on } = cost;
  if (!repeat) return from <= date && date <= to ? [{ date, amount: cost.amount }] : [];
  const last = ends_on !== null && ends_on < to ? ends_on : to;
  const out: Charge[] = [];
  for (let k = firstFrom(date, repeat, from); ; k++) {
    const day = dateAt(date, repeat, k);
    if (day > last) return out;
    out.push({ date: day, amount: priceOn(cost, day) });
  }
}

/** La prossima volta che si paga, da `day` compreso in poi; null se non ce n'è più una. */
export function nextFrom({ date, repeat, ends_on }: Cost, day: string): string | null {
  if (!repeat) return date >= day ? date : null;
  const next = dateAt(date, repeat, firstFrom(date, repeat, day));
  return ends_on !== null && next > ends_on ? null : next;
}

/**
 * Un prezzo nuovo. Con `from`, ciò che si è pagato prima di quel giorno resta com'era: un aumento non deve cambiare i conti dei mesi passati.
 * Senza, si corregge il prezzo di adesso.
 */
export function repriced(cost: Cost, amount: number, from: string | null): Pick<Cost, 'amount' | 'past_prices'> {
  if (from === null) return { amount, past_prices: cost.past_prices };
  if (!cost.repeat || from <= cost.date) return { amount, past_prices: [] };
  const old = priceOn(cost, dayBefore(from));
  const kept = cost.past_prices.filter((price) => price.until < from);
  return { amount, past_prices: old === amount ? kept : [...kept, { until: from, amount: old }] };
}
