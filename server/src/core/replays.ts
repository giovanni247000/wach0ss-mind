import type { IncomingMessage } from 'node:http';
import { Created, HANDLED, type Result } from './router.ts';

const KEEP = 10 * 60_000;
const MAX = 500;
/** Quanti elementi in tutto negli elenchi ricordati: venti riordini di una playlist da 4000 brani terrebbero 60 MB, troppi per un Raspberry da 1 GB. */
const MAX_ITEMS = 20_000;

interface Entry {
  at: number;
  result: Promise<Result>;
  items: number;
  /** Finché è in corso. */
  request: IncomingMessage | null;
}

/**
 * Le risposte già date alle richieste con `Idempotency-Key`. Se la rete cade mentre la risposta torna indietro, il telefono ripete la stessa richiesta:
 * senza questa memoria nascerebbero due appuntamenti o due playlist uguali.
 */
export class Replays {
  /** Dalla più vecchia alla più nuova. */
  #entries = new Map<string, Entry>();
  #items = 0;
  #now: () => number;

  constructor(now: () => number) {
    this.#now = now;
  }

  async run(key: string, request: IncomingMessage, work: () => Promise<Result>): Promise<Result> {
    for (let known: Entry | undefined; (known = this.#entries.get(key)) && Math.abs(this.#now() - known.at) < KEEP; ) {
      // Chi ripete ha già dato per persa la prima: ciò che del suo corpo non è ancora arrivato non arriverà più, ed è inutile aspettarlo.
      if (known.request && !known.request.complete) known.request.destroy();
      // Se invece è solo in corso, si aspetta quella. Se non riesce non ha cambiato nulla, e tocca a questa.
      const result = await known.result.catch((): Result => HANDLED);
      if (result !== HANDLED) return result;
      if (this.#entries.get(key) === known) break;
    }
    const entry: Entry = { at: this.#now(), result: work(), items: 0, request };
    this.#forget(key);
    this.#entries.set(key, entry);
    this.#trim(key);
    // Una richiesta rifiutata non ha cambiato nulla: la prossima volta si riprova davvero.
    entry.result.then(
      (result) => {
        entry.request = null;
        this.#weigh(key, entry, result);
      },
      () => {
        if (this.#entries.get(key) === entry) this.#forget(key);
      },
    );
    return entry.result;
  }

  #weigh(key: string, entry: Entry, result: Result): void {
    if (this.#entries.get(key) !== entry) return;
    const value = result instanceof Created ? result.value : result;
    entry.items = value && typeof value === 'object' && 'items' in value && Array.isArray(value.items) ? value.items.length : 0;
    this.#items += entry.items;
    this.#trim(key);
  }

  /** Dimentica le scadute e, se sono troppe o pesano troppo, le più vecchie: mai quella appena arrivata. */
  #trim(newest: string): void {
    const now = this.#now();
    for (const [key, entry] of this.#entries) {
      const isFull = this.#entries.size > MAX || this.#items > MAX_ITEMS;
      if (key === newest || (!isFull && now - entry.at < KEEP)) break;
      this.#forget(key);
    }
  }

  #forget(key: string): void {
    this.#items -= this.#entries.get(key)?.items ?? 0;
    this.#entries.delete(key);
  }
}
