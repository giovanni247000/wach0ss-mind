import { hash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { changeFiles } from '../src/files/changes.ts';
import type { FileJson, Kind } from '../src/files/model.ts';
import { createApp, createArchive, type App } from '../src/app.ts';
import { createSession } from '../src/auth/sessions.ts';
import { readConfig, type Config } from '../src/config.ts';
import type { Ctx } from '../src/core/context.ts';
import { newId } from '../src/core/ids.ts';
import { fileSortKey, nameKey, searchKey, splitExt } from '../src/core/names.ts';

export interface Reply<T = any> {
  status: number;
  body: T;
  headers: Headers;
}

/** Un dispositivo collegato: le richieste partono davvero, su HTTP. */
export class Client {
  readonly id: string;
  readonly token: string;
  readonly session: string;
  readonly base: string;

  constructor(base: string, id: string, token: string, session: string) {
    this.base = base;
    this.id = id;
    this.token = token;
    this.session = session;
  }

  /** Richiesta grezza: `path` è relativo a /api/v1. */
  fetch(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.token) headers.set('Authorization', `Bearer ${this.token}`);
    return fetch(`${this.base}/api/v1${path}`, { ...init, headers });
  }

  async send<T = any>(method: string, path: string, body?: unknown): Promise<Reply<T>> {
    const response = await this.fetch(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers };
  }

  get<T = any>(path: string): Promise<Reply<T>> { return this.send('GET', path); }
  post<T = any>(path: string, body: unknown = {}): Promise<Reply<T>> { return this.send('POST', path, body); }
  put<T = any>(path: string, body: unknown = {}): Promise<Reply<T>> { return this.send('PUT', path, body); }
  patch<T = any>(path: string, body: unknown = {}): Promise<Reply<T>> { return this.send('PATCH', path, body); }
  delete<T = any>(path: string, body?: unknown): Promise<Reply<T>> { return this.send('DELETE', path, body); }

  /** Come `send`, ma pretende uno stato: se è diverso il test fallisce mostrando la risposta. */
  async ok<T = any>(status: number, method: string, path: string, body?: unknown): Promise<T> {
    const reply = await this.send<T>(method, path, body);
    if (reply.status !== status) throw new Error(`${method} ${path}: atteso ${status}, arrivato ${reply.status} ${JSON.stringify(reply.body)}`);
    return reply.body;
  }

  /** Carica un file con le rotte vere. */
  async upload(name: string, content: Uint8Array | string, extra: Record<string, unknown> = {}): Promise<FileJson> {
    const bytes = typeof content === 'string' ? Buffer.from(content) : content;
    const started = await this.send('POST', '/uploads', { client_ref: randomUUID(), name, size: bytes.length, class_ids: [], ...extra });
    if (started.status !== 201) throw new Error(`POST /uploads: ${started.status} ${JSON.stringify(started.body)}`);
    if (started.body.file) return started.body.file;
    const response = await this.fetch(`/uploads/${started.body.id}`, {
      method: 'PATCH', body: bytes as unknown as string, headers: { 'Upload-Offset': '0', 'Content-Type': 'application/octet-stream' },
    });
    const body = (await response.json()) as any;
    if (response.status !== 200) throw new Error(`PATCH /uploads: ${response.status} ${JSON.stringify(body)}`);
    return body.file;
  }

  /** Ascolta /live. `next()` aspetta un segnale, `none()` controlla che non ne arrivino. */
  async live(): Promise<Listener> {
    const abort = new AbortController();
    const response = await this.fetch('/live', { signal: abort.signal });
    return new Listener(response, abort);
  }
}

export interface Signal {
  topics: string[];
  origin: string | null;
}

export class Listener {
  readonly status: number;
  closed = false;
  #queue: Signal[] = [];
  #waiting: (() => void)[] = [];
  #abort: AbortController;

  constructor(response: Response, abort: AbortController) {
    this.status = response.status;
    this.#abort = abort;
    void this.#read(response).catch(() => {}).finally(() => {
      this.closed = true;
      for (const wake of this.#waiting.splice(0)) wake();
    });
  }

  async #read(response: Response): Promise<void> {
    let text = '';
    const decoder = new TextDecoder();
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      text += decoder.decode(chunk, { stream: true });
      for (let end = text.indexOf('\n\n'); end >= 0; end = text.indexOf('\n\n')) {
        const data = /^data: (.*)$/m.exec(text.slice(0, end))?.[1];
        text = text.slice(end + 2);
        if (data) {
          this.#queue.push(JSON.parse(data));
          for (const wake of this.#waiting.splice(0)) wake();
        }
      }
    }
  }

  async next(timeout = 1000): Promise<Signal> {
    if (!this.#queue.length) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, timeout);
        this.#waiting.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    const signal = this.#queue.shift();
    if (!signal) throw new Error(this.closed ? 'Il canale dal vivo si è chiuso' : 'Nessun segnale dal vivo');
    return signal;
  }

  /** I segnali arrivati finora, dopo una breve attesa. */
  async drain(wait = 60): Promise<Signal[]> {
    await new Promise((resolve) => setTimeout(resolve, wait));
    return this.#queue.splice(0);
  }

  close(): void {
    this.#abort.abort();
  }
}

const KINDS: Record<string, [Kind, string]> = {
  pdf: ['document', 'application/pdf'], txt: ['document', 'text/plain'], jpg: ['image', 'image/jpeg'], png: ['image', 'image/png'],
  mp3: ['audio', 'audio/mpeg'], m4a: ['audio', 'audio/mp4'], mp4: ['video', 'video/mp4'], zip: ['archive', 'application/zip'],
};

/** Un server vero in una cartella temporanea, con scorciatoie che scrivono nel database senza passare dalle rotte degli altri moduli. */
export class Nass {
  readonly app: App;
  readonly ctx: Ctx;
  readonly base: string;
  readonly httpsPort: number;
  readonly dir: string;

  constructor(app: App, dir: string, httpPort: number, httpsPort: number) {
    this.app = app;
    this.ctx = app.ctx;
    this.dir = dir;
    this.base = `http://127.0.0.1:${httpPort}`;
    this.httpsPort = httpsPort;
  }

  /** Nuovo utente già collegato. Il primo creato con `role: 'admin'` è l'amministratore. */
  user(username: string, options: { role?: 'admin' | 'member'; quota?: number | null; music?: boolean; sharedPlaylists?: boolean; passwordHash?: string } = {}): Client {
    const id = newId();
    const now = this.ctx.now();
    this.ctx.db.run(
      `INSERT INTO users (id, username, display_name, color, role, password_hash, can_music, can_shared_playlists, quota_bytes, created_at, updated_at) VALUES (?, ?, ?, '#0B6B74', ?, ?, ?, ?, ?, ?, ?)`,
      id, username, username[0]!.toUpperCase() + username.slice(1), options.role ?? 'member', options.passwordHash ?? 'x', options.music === false ? 0 : 1,
      options.sharedPlaylists === false ? 0 : 1, options.quota ?? null, now, now,
    );
    return this.login(id);
  }

  /** Un altro dispositivo dello stesso utente. */
  login(userId: string): Client {
    const { token, session_id } = createSession(this.ctx, userId, { name: 'Prova', platform: 'test' }, '127.0.0.1');
    return new Client(this.base, userId, token, session_id);
  }

  /** Chi non ha ancora fatto l'accesso. */
  stranger(): Client {
    return new Client(this.base, '', '', '');
  }

  /** Nuova classe. I permessi si scrivono "vede aggiunge modifica elimina", per esempio `{ [bea.id]: 'vao-' }`: o = solo i propri, * = tutti, - = no. */
  klass(area: 'files' | 'calendar' | 'expenses', name: string, grants: Record<string, string> = {}, options: { scope?: 'shared' | 'busy' | 'personal'; template?: string } = {}): string {
    const id = newId();
    const now = this.ctx.now();
    const position = this.ctx.db.get('SELECT count(*) AS n FROM classes WHERE area = ?', area)!['n'];
    this.ctx.db.run(
      `INSERT INTO classes (id, area, name, name_key, color, icon, scope, position, name_template, default_grant, created_at, updated_at) VALUES (?, ?, ?, ?, '#0B6B74', 'box', ?, ?, ?, ?, ?, ?)`,
      id, area, name, nameKey(name), options.scope ?? 'shared', position, options.template ?? null, JSON.stringify({ view: false, add: false, edit: 'none', delete: 'none' }), now, now,
    );
    for (const [userId, grant] of Object.entries(grants)) this.grant(userId, id, grant);
    return id;
  }

  /** Cambia un permesso di nascosto: senza segnali né `reset`, che toccano alle rotte dell'amministratore. */
  grant(userId: string, classId: string, grant: string): void {
    const level = (c: string | undefined): number => (c === '*' ? 2 : c === 'o' ? 1 : 0);
    this.ctx.db.run('DELETE FROM grants WHERE user_id = ? AND class_id = ?', userId, classId);
    if (grant[0] === 'v') this.ctx.db.run('INSERT INTO grants VALUES (?, ?, 1, ?, ?, ?)', userId, classId, grant[1] === 'a' ? 1 : 0, level(grant[2]), level(grant[3]));
  }

  /** Un file già nell'archivio, senza passare dal caricamento. */
  file(ownerId: string, name: string, classIds: string[] = [], options: { content?: string | Uint8Array; modifiedAt?: number; media?: object; kind?: Kind } = {}): string {
    const id = newId();
    const object = newId();
    const bytes = Buffer.from(options.content ?? `contenuto di ${name}`);
    const path = this.ctx.store.object(object);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
    const now = this.ctx.now();
    const ext = splitExt(name).ext.toLowerCase();
    const [kind, mime] = KINDS[ext] ?? ['other', 'application/octet-stream'];
    const media = options.media as { title?: string; artist?: string; album?: string } | undefined;
    changeFiles(this.ctx, null, [id], () => {
      this.ctx.db.run(
        `INSERT INTO files (id, name, name_key, sort_key, ext, mime, kind, size, sha256, object, owner_id, created_at, modified_at, updated_at, search, media, media_state)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'done')`,
        id, name, nameKey(name), fileSortKey(name), ext, mime, options.kind ?? kind, bytes.length, hash('sha256', bytes, 'hex') as string, object, ownerId, now, options.modifiedAt ?? now, now,
        searchKey(name, media?.title, media?.artist, media?.album), media ? JSON.stringify({ ...NO_MEDIA, ...media }) : null,
      );
      classIds.forEach((classId, i) => this.ctx.db.run('INSERT INTO file_classes VALUES (?, ?, ?)', id, classId, i));
    });
    return id;
  }
}

const NO_MEDIA = {
  duration: null, title: null, artist: null, album: null, track: null, disc: null, year: null, genre: null, width: null, height: null, taken_at: null, has_cover: false,
};

/** Avvia un server che si spegne e sparisce alla fine del test. `now` permette di spostare l'orologio. */
export async function startNass(t: TestContext, options: { config?: Partial<Config>; now?: () => number } = {}): Promise<Nass> {
  const dir = mkdtempSync(join(tmpdir(), 'nass-test-'));
  const config = { ...readConfig({ NASS_DATA_DIR: dir, NASS_HOST: '127.0.0.1', NASS_MIN_FREE_MB: '0', NASS_LOG: process.env['NASS_LOG'] ?? 'error' }), port: 0, httpPort: 0, liveEvery: 0, ...options.config };
  createArchive(config);
  const app = createApp(config, options.now);
  const { httpPort, httpsPort } = await app.start();
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return new Nass(app, dir, httpPort!, httpsPort);
}
