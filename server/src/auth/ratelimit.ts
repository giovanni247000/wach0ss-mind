import { isIPv6 } from 'node:net';
import { ApiError } from '../core/errors.ts';

interface Entry {
  failures: number;
  since: number;
  blockedUntil: number;
}

const WINDOW = 15 * 60_000;
const MAX_ENTRIES = 10_000;

/** Un IPv6 di casa ne ha miliardi vicini, tutti della stessa persona: si contano insieme per rete (/64). */
export function network(ip: string): string {
  if (!isIPv6(ip)) return ip;
  const [head = '', tail = ''] = ip.split('%')[0]!.split('::');
  const start = head ? head.split(':') : [];
  const end = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...start, ...Array<string>(Math.max(0, 8 - start.length - end.length)).fill('0'), ...end] : start;
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}

/** Freno ai tentativi: superata la soglia ogni errore raddoppia l'attesa, fino a 15 minuti. */
export class RateLimit {
  #entries = new Map<string, Entry>();
  #threshold: number;
  #now: () => number;

  constructor(threshold: number, now: () => number = Date.now) {
    this.#threshold = threshold;
    this.#now = now;
  }

  /**
   * Da chiamare **prima** di verificare: lancia `rate_limited` se la chiave deve aspettare, altrimenti conta subito un errore.
   * Contandolo dopo il calcolo dell'hash, trecento richieste in parallelo proverebbero trecento password.
   */
  take(key: string): void {
    const now = this.#now();
    let entry = this.#entries.get(key);
    const wait = entry ? entry.blockedUntil - now : 0;
    if (wait > 0) {
      const seconds = Math.ceil(wait / 1000);
      const text = seconds < 60 ? `${seconds} secondi` : `${Math.ceil(seconds / 60)} minuti`;
      throw new ApiError('rate_limited', `Troppi tentativi. Riprova tra ${text}.`, { retry_after: seconds });
    }
    if (!entry || now - entry.since > WINDOW) entry = { failures: 0, since: now, blockedUntil: 0 };
    entry.failures++;
    if (entry.failures >= this.#threshold) {
      entry.blockedUntil = now + Math.min(WINDOW, 15_000 * 2 ** Math.min(10, entry.failures - this.#threshold));
      entry.since = now;
    }
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    if (this.#entries.size > MAX_ENTRIES) this.#entries.delete(this.#entries.keys().next().value!);
  }

  /** Il tentativo è riuscito: toglie solo quello. Per un indirizzo condiviso, chi entra non azzera gli errori degli altri. */
  giveBack(key: string): void {
    const entry = this.#entries.get(key);
    if (!entry) return;
    entry.failures--;
    if (entry.failures < this.#threshold) entry.blockedUntil = 0;
    if (entry.failures <= 0) this.#entries.delete(key);
  }

  reset(key: string): void {
    this.#entries.delete(key);
  }
}
