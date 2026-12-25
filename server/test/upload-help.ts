import { strict as assert } from 'node:assert';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import type { FileJson } from '../src/files/model.ts';
import type { Client, Nass, Reply } from './help.ts';

// Aiuti per le prove su caricamenti e contenuti.

export interface UploadState {
  id: string;
  offset: number;
  size: number;
  expires_at: number;
  file: FileJson | null;
}

export const sha256 = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');
export const noise = (size: number): Buffer => randomBytes(size);
export const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Aspetta che una cosa succeda, senza indovinare quanto ci mette. */
export async function until(what: string, happened: () => unknown, timeout = 3000): Promise<void> {
  for (const end = Date.now() + timeout; !(await happened()); await wait(5)) assert.ok(Date.now() < end, `non è successo: ${what}`);
}

/** Apre un caricamento; `body` completa o corregge la richiesta. */
export const open = (client: Client, size: number, body: Record<string, unknown> = {}): Promise<Reply<UploadState>> =>
  client.post('/uploads', { client_ref: randomUUID(), name: 'prova.bin', size, class_ids: [], ...body });

/** Un pezzo. */
export async function send(client: Client, id: string, offset: number | string | null, bytes: Uint8Array, extra: RequestInit = {}): Promise<Reply> {
  const response = await client.fetch(`/uploads/${id}`, {
    method: 'PATCH', body: bytes as unknown as string, headers: { 'Content-Type': 'application/octet-stream', ...(offset === null ? {} : { 'Upload-Offset': String(offset) }) }, ...extra,
  });
  return { status: response.status, body: await response.json(), headers: response.headers };
}

/** Pretende uno stato e un codice d'errore. */
export function refused(reply: Reply, status: number, code: string): Reply {
  assert.equal(`${reply.status} ${reply.body?.error?.code}`, `${status} ${code}`, JSON.stringify(reply.body));
  return reply;
}

/** Due contenuti uguali. Con `deepEqual`, se fossero diversi, Node li confronterebbe byte per byte per mostrare le differenze: con qualche MB ci mette minuti. */
export function sameBytes(actual: Uint8Array | null, expected: Uint8Array): void {
  assert.deepEqual([actual?.length, actual && sha256(actual)], [expected.length, sha256(expected)]);
}

/** I byte di un file dell'archivio, letti dal disco. */
export function stored(nass: Nass, fileId: string): Buffer {
  const { object } = nass.ctx.db.get<{ object: string }>('SELECT object FROM files WHERE id = ?', fileId)!;
  return readFileSync(nass.ctx.store.object(object));
}

export const part = (nass: Nass, id: string): Buffer | null => (existsSync(nass.ctx.store.part(id)) ? readFileSync(nass.ctx.store.part(id)) : null);

/** Tutto ciò che c'è in `objects/` e in `uploads/`: dopo un rifiuto non deve restare nulla. */
export function onDisk(nass: Nass): { objects: string[]; parts: string[] } {
  const objects = join(nass.dir, 'objects');
  return { objects: readdirSync(objects).flatMap((folder) => readdirSync(join(objects, folder))).sort(), parts: readdirSync(join(nass.dir, 'uploads')).sort() };
}

/**
 * Ferma le registrazioni quando il contenuto sta per andare al suo posto: `reached` aspetta che una ci arrivi, `release` le lascia proseguire.
 * Dopo due secondi proseguono comunque: spegnere il server aspetta chi sta registrando, e una prova fallita non deve restare appesa.
 */
export function holdAdopt(nass: Nass): { reached(): Promise<void>; release(): void } {
  const { adopt } = nass.ctx.store;
  const held = new Set<() => void>();
  nass.ctx.store.adopt = async function slow(path: string, id?: string) {
    await new Promise<void>((resolve) => {
      const go = (): void => (clearTimeout(limit), held.delete(go), resolve());
      const limit = setTimeout(go, 2000);
      held.add(go);
    });
    return adopt.call(this, path, id);
  };
  return { reached: () => until('comincia la registrazione', () => held.size), release: () => held.forEach((go) => go()) };
}

export interface RawReply {
  status: number;
  headers: Record<string, string>;
  body: any;
}

/** Una connessione scritta a mano: per fermarsi a metà, chiudere di colpo, vedere le risposte intermedie e quelle date prima della fine del corpo. */
export class Wire {
  readonly socket: Socket;
  closed = false;
  /** Le risposte intermedie arrivate finora. */
  signs: number[] = [];
  #data = Buffer.alloc(0);
  #wake: (() => void)[] = [];

  constructor(nass: Nass) {
    this.socket = connect(Number(new URL(nass.base).port), '127.0.0.1');
    this.socket.on('data', (chunk) => {
      this.#data = Buffer.concat([this.#data, chunk]);
      for (const wake of this.#wake.splice(0)) wake();
    });
    this.socket.on('error', () => {});
    this.socket.on('close', () => {
      this.closed = true;
      for (const wake of this.#wake.splice(0)) wake();
    });
  }

  /** Scrive l'inizio di una richiesta; il corpo va mandato dopo, con `write`. */
  begin(client: Client, method: string, path: string, headers: Record<string, string | number>): this {
    const lines = Object.entries({ Host: 'x', Authorization: `Bearer ${client.token}`, ...headers }).map(([name, value]) => `${name}: ${value}\r\n`);
    this.socket.write(`${method} /api/v1${path} HTTP/1.1\r\n${lines.join('')}\r\n`);
    return this;
  }

  patch(client: Client, id: string, offset: number, length: number): this {
    return this.begin(client, 'PATCH', `/uploads/${id}`, { 'Upload-Offset': offset, 'Content-Length': length });
  }

  write(bytes: Uint8Array | string): Promise<void> {
    return new Promise((resolve) => this.socket.write(bytes, () => resolve()));
  }

  /** La prossima risposta definitiva, o `null` se la connessione si chiude prima. */
  async reply(timeout = 5000): Promise<RawReply | null> {
    const deadline = Date.now() + timeout;
    for (;;) {
      const end = this.#data.indexOf('\r\n\r\n');
      if (end >= 0) {
        const [first, ...lines] = this.#data.subarray(0, end).toString('latin1').split('\r\n');
        const status = Number(first!.split(' ')[1]);
        const headers = Object.fromEntries(lines.map((line) => [line.slice(0, line.indexOf(':')).toLowerCase(), line.slice(line.indexOf(':') + 1).trim()]));
        if (status < 200) {
          this.signs.push(status);
          this.#data = this.#data.subarray(end + 4);
          continue;
        }
        const length = Number(headers['content-length'] ?? 0);
        if (this.#data.length >= end + 4 + length) {
          const body = this.#data.subarray(end + 4, end + 4 + length);
          this.#data = this.#data.subarray(end + 4 + length);
          return { status, headers, body: headers['content-type']?.startsWith('application/json') ? JSON.parse(body.toString()) : body };
        }
      }
      if (this.closed) return null;
      assert.ok(Date.now() < deadline, 'nessuna risposta');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(200, timeout));
        this.#wake.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  /** Sparisce di colpo, come un telefono che esce dalla rete. */
  drop(): void {
    this.socket.resetAndDestroy();
  }

  close(): void {
    this.socket.destroy();
  }
}
