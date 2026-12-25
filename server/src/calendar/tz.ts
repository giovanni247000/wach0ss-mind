// Fusi orari con il solo Intl: Temporal manca in Node 24.
// "Orologio" (wall) è l'ora che si legge sul muro trattata come se fosse UTC, in millisecondi: così giorni e minuti si sommano come numeri.

import type { IncomingHttpHeaders } from 'node:http';

export const MINUTE = 60_000;
export const DAY = 86_400_000;

interface Zone {
  format: Intl.DateTimeFormat;
  /** Scarto da UTC all'inizio di ogni giorno UTC già incontrato: chiederlo a Intl costa sessanta volte di più. */
  days: Map<number, number>;
}

// I nomi e le date arrivano dalle richieste: senza un tetto, chiederne sempre di diversi riempirebbe la memoria.
const MAX_ZONES = 100;
const MAX_DAYS = 4000;
const zones = new Map<string, Zone>();

/** Lancia RangeError se il fuso non esiste. */
function zone(tz: string): Zone {
  let found = zones.get(tz);
  if (found) return found;
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23',
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  });
  found = { format, days: new Map() };
  if (zones.size >= MAX_ZONES) zones.delete(zones.keys().next().value!);
  zones.set(tz, found);
  return found;
}

/** Il nome IANA come va salvato, o null se non esiste. Uno scarto fisso ("+02:00") non è un fuso: non saprebbe nulla dell'ora legale. */
export function zoneName(tz: string): string | null {
  if (tz.length > 64 || !/^[A-Za-z][\w+/-]*$/.test(tz)) return null;
  try {
    const { timeZone } = zone(tz).format.resolvedOptions();
    // Si corregge solo la grafia: "Europe/Kyiv" non diventa "Europe/Kiev".
    return timeZone.toLowerCase() === tz.toLowerCase() ? timeZone : tz;
  } catch {
    return null;
  }
}

function askOffset(format: Intl.DateTimeFormat, at: number): number {
  const parts: Record<string, number> = {};
  for (const { type, value } of format.formatToParts(at)) parts[type] = Number(value);
  return Date.UTC(parts['year']!, parts['month']! - 1, parts['day'], parts['hour'], parts['minute'], parts['second']) - Math.floor(at / 1000) * 1000;
}

function dayOffset(z: Zone, day: number): number {
  let offset = z.days.get(day);
  if (offset === undefined) {
    if (z.days.size >= MAX_DAYS) z.days.clear();
    z.days.set(day, (offset = askOffset(z.format, day * DAY)));
  }
  return offset;
}

/** Millisecondi da aggiungere a UTC in quell'istante. */
function offsetAt(tz: string, at: number): number {
  const z = zone(tz);
  const day = Math.floor(at / DAY);
  const offset = dayOffset(z, day);
  // Due cambi d'ora non distano mai meno di sei giorni (provato su tutti i fusi, 1900-2200): se il giorno finisce come comincia, in mezzo non cambia.
  return offset === dayOffset(z, day + 1) ? offset : askOffset(z.format, at);
}

/** Istante → orologio. */
export const toWall = (tz: string, at: number): number => at + offsetAt(tz, at);

/** Il giorno sul calendario appeso al muro, in quel fuso: `YYYY-MM-DD`. */
export const dayIn = (tz: string, at: number): string => new Date(toWall(tz, at)).toISOString().slice(0, 10);

/** Il fuso in cui gira il server. */
export const serverZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Il fuso di chi chiede: è il suo giorno quello che finisce nei nomi e nei messaggi. Chi non lo dice ha quello del server. */
export const zoneOf = ({ headers }: { headers: IncomingHttpHeaders }): string => zoneName(String(headers['time-zone'] ?? '')) ?? serverZone();

/** Orologio → istante. Un'ora doppia vale la prima volta; una che non esiste va avanti di quanto dura il salto (2:30 → 3:30). */
export function fromWall(tz: string, wall: number): number {
  const before = offsetAt(tz, wall - DAY);
  const early = wall - before;
  if (offsetAt(tz, early) === before) return early;
  const after = offsetAt(tz, wall + DAY);
  const late = wall - after;
  return offsetAt(tz, late) === after ? late : early;
}
