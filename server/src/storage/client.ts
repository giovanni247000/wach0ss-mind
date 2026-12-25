import { existsSync } from 'node:fs';
import { connect } from 'node:net';
import { Stop, type Asks, type Chunk, type Code, type Op } from './protocol.ts';

// Dalla parte del server: come si parla con l'aiutante che tocca i dischi (helper.ts). Il server non ha permessi: chiede, e riceve un sì o il motivo del no.

/** Perché la pagina «Dischi» su questo computer non può funzionare. */
export type Lack =
  | 'docker' // in un contenitore i dischi del computer non si vedono
  | 'system' // non è un Linux con systemd
  | 'off'; // l'aiutante non c'è, o chi amministra il computer lo ha spento

export class Unavailable extends Error {
  readonly lack: Lack;
  constructor(lack: Lack, options?: ErrorOptions) {
    super(`L'aiutante dei dischi non risponde (${lack})`, options);
    this.lack = lack;
  }
}

const MINUTE = 60_000;
/** Quanto si aspetta una risposta. Aprire o chiudere un disco vecchio può richiedere minuti: chi scrive su una chiavetta lenta deve finire. */
const PATIENCE: Record<Op, number> = {
  pulse: MINUTE, list: 2 * MINUTE, folder: 2 * MINUTE, read: 2 * MINUTE, eject: 12 * MINUTE, use: 12 * MINUTE,
  copy: MINUTE, no_backup: 12 * MINUTE, cleanup: 2 * MINUTE, stop: MINUTE, retry: 2 * MINUTE, dismiss: 2 * MINUTE,
};
/** Chi non cambia nulla si può chiedere due volte: l'aiutante può spegnersi proprio mentre si bussa. */
const HARMLESS: Op[] = ['pulse', 'list', 'folder', 'read'];
/** Quanti si servono insieme. L'aiutante ne accetta otto: qualcuno resta per chi legge un disco mentre qualcun altro lo guarda. */
const LANES = 4;

export class DiskClient {
  readonly #path: string;
  #free = LANES;
  readonly #waiting: (() => void)[] = [];

  constructor(path = process.env['NASS_DISCHI']?.trim() || '/run/nass-dischi.sock') {
    this.#path = path;
  }

  /** Perché non c'è; null se c'è. Non bussa: guarda soltanto la porta. */
  get lack(): Lack | null {
    if (existsSync(this.#path)) return null;
    if (process.env['NASS_DOCKER']) return 'docker';
    return existsSync('/run/systemd/system') ? 'off' : 'system';
  }

  /** `signal`: chi ha chiesto può smettere di aspettare. Ciò che l'aiutante ha cominciato, però, lo finisce. */
  async ask<K extends Op>(op: K, ask: Asks[K]['ask'], signal?: AbortSignal): Promise<Asks[K]['answer']> {
    return (await this.#send(op, ask, signal)).answer as Asks[K]['answer'];
  }

  async read(part: string, path: string[], offset: number, length: number, signal?: AbortSignal): Promise<{ chunk: Chunk; bytes: Buffer }> {
    const { answer, rest } = await this.#send('read', { part, path, offset, length }, signal);
    const chunk = answer as unknown as Chunk;
    // Il disco non c'entra: quando non legge, l'aiutante lo dice.
    if (rest.length !== chunk.size) throw new Silence("L'aiutante dei dischi ha chiuso a metà di un pezzo");
    return { chunk, bytes: rest };
  }

  async #send(op: Op, ask: object, signal?: AbortSignal): Promise<{ answer: object; rest: Buffer }> {
    signal?.throwIfAborted();
    if (this.#free > 0) this.#free--;
    else await this.#queue(signal);
    try {
      return await this.#knock(op, ask, signal).catch((error: unknown) => {
        if (error instanceof Silence && HARMLESS.includes(op)) return this.#knock(op, ask, signal);
        throw error;
      });
    } finally {
      const next = this.#waiting.shift();
      if (next) next();
      else this.#free++;
    }
  }

  /** Aspetta che si liberi un posto. */
  #queue(signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const enter = (): void => {
        signal?.removeEventListener('abort', leave);
        resolve();
      };
      const leave = (): void => {
        this.#waiting.splice(this.#waiting.indexOf(enter), 1);
        reject(signal!.reason as Error);
      };
      this.#waiting.push(enter);
      signal?.addEventListener('abort', leave, { once: true });
    });
  }

  #knock(op: Op, ask: object, signal?: AbortSignal): Promise<{ answer: object; rest: Buffer }> {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const parts: Buffer[] = [];
      const socket = connect(this.#path);
      const timer = setTimeout(() => socket.destroy(new Error(`L'aiutante dei dischi non risponde a «${op}»`)), PATIENCE[op]);
      const leave = (): void => void socket.destroy(signal!.reason as Error);
      signal?.addEventListener('abort', leave, { once: true });
      socket.on('connect', () => socket.write(`${JSON.stringify({ op, ...ask })}\n`));
      socket.on('data', (part) => parts.push(part));
      socket.on('error', (error: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        if (['ENOENT', 'ECONNREFUSED', 'EACCES', 'ENOTSOCK'].includes(error.code ?? '')) reject(new Unavailable(this.lack ?? 'off', { cause: error }));
        else reject(['ECONNRESET', 'EPIPE'].includes(error.code ?? '') ? new Silence('L\'aiutante dei dischi ha chiuso senza rispondere', { cause: error }) : error);
      });
      socket.on('close', () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', leave);
        const all = Buffer.concat(parts);
        const end = all.indexOf(10);
        if (end < 0) return reject(new Silence("L'aiutante dei dischi ha chiuso senza rispondere"));
        const { ok, ...answer } = JSON.parse(all.toString('utf8', 0, end)) as { ok: boolean; [detail: string]: unknown };
        if (ok) return resolve({ answer, rest: all.subarray(end + 1) });
        const { code, ...details } = answer;
        reject(new Stop(code as Code, details));
      });
    });
  }
}

/** Ha chiuso senza dire nulla: si stava spegnendo, o aveva già troppa gente davanti. */
export class Silence extends Error {}
