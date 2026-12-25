import type { ServerResponse } from 'node:http';
import type { Bus, Change, Topic } from '../core/bus.ts';

const PING = 25_000;
const MAX_PER_USER = 20;

interface Listener {
  res: ServerResponse;
  userId: string;
  sessionId: string;
  topics: Set<Topic>;
  origins: Set<string | null>;
  timer: NodeJS.Timeout | null;
}

/** Canale "è cambiato qualcosa" (Server-Sent Events). Porta solo argomenti, mai dati. */
export class Live {
  #listeners = new Set<Listener>();
  #timer: NodeJS.Timeout;
  #unsubscribe: () => void;
  #every: number;

  /** `every`: tempo minimo tra due segnali alla stessa connessione. Mille foto caricate non devono far richiedere mille volte gli elenchi a ogni telefono. */
  constructor(bus: Bus, every: number) {
    this.#every = every;
    this.#unsubscribe = bus.subscribe((change) => this.#send(change));
    this.#timer = setInterval(() => {
      for (const l of this.#listeners) l.res.write(': ping\n\n');
    }, PING);
    this.#timer.unref();
  }

  add(userId: string, sessionId: string, res: ServerResponse): void {
    const mine = [...this.#listeners].filter((l) => l.userId === userId);
    if (mine.length >= MAX_PER_USER) this.#end(mine[0]!);
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    res.write(': ciao\n\n');
    const listener: Listener = { res, userId, sessionId, topics: new Set(), origins: new Set(), timer: null };
    this.#listeners.add(listener);
    res.on('error', () => {});
    res.on('close', () => this.#forget(listener));
  }

  /** Almeno uno di loro sta guardando. */
  isOpen(userIds: string[]): boolean {
    return [...this.#listeners].some((l) => userIds.includes(l.userId));
  }

  #forget(l: Listener): void {
    this.#listeners.delete(l);
    if (l.timer) clearTimeout(l.timer);
  }

  /** Prima fuori dall'elenco, poi chiuso: un segnale scritto dopo `end()` farebbe cadere tutto il server. */
  #end(l: Listener): void {
    this.#forget(l);
    l.res.end();
  }

  #send(change: Change): void {
    for (const l of this.#listeners) {
      if (change.users && !change.users.includes(l.userId)) continue;
      for (const topic of change.topics) l.topics.add(topic);
      l.origins.add(change.origin);
      if (!l.timer) this.#flush(l); // il primo parte subito, i successivi si uniscono
    }
  }

  #flush(l: Listener): void {
    l.timer = null;
    if (!l.origins.size || !this.#listeners.has(l)) return;
    // Un telefono sparito senza chiudere non deve accumulare messaggi in memoria.
    if (l.res.writableLength > 64 * 1024) return void l.res.destroy();
    // Modifiche di sessioni diverse nello stesso segnale: nessuno deve scartarlo credendolo suo.
    const origin = l.origins.size === 1 ? [...l.origins][0]! : null;
    l.res.write(`event: change\ndata: ${JSON.stringify({ topics: [...l.topics], origin })}\n\n`);
    l.topics.clear();
    l.origins.clear();
    if (this.#every) l.timer = setTimeout(() => this.#flush(l), this.#every);
  }

  /**
   * Il server sta per fermarsi, e il motivo si sa. `disk`: il disco con i suoi file si è staccato; `disk_error`: ha dato un errore, e va controllato. Lo dice la pagina
   * web; l'app non lo conosce, e lo ignora.
   */
  leave(away: 'disk' | 'disk_error'): void {
    for (const l of this.#listeners) l.res.write(`event: away\ndata: ${JSON.stringify({ topics: [], origin: null, away })}\n\n`);
  }

  /** Chiude i canali di una sessione revocata, o di tutte quelle di un utente. */
  drop(match: { userId?: string; sessionId?: string }): void {
    for (const l of this.#listeners) {
      if ((match.sessionId && l.sessionId === match.sessionId) || (match.userId && l.userId === match.userId)) this.#end(l);
    }
  }

  close(): void {
    clearInterval(this.#timer);
    this.#unsubscribe();
    for (const l of this.#listeners) this.#end(l);
  }
}
