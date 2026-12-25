import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { ApiError, diskFull, isDiskFailing, isDiskFull, notFound } from './errors.ts';
import type { Log } from './log.ts';
import type { Check } from './validate.ts';

const gzipAsync = promisify(gzip);
const MAX_JSON = 1024 * 1024;
const JSON_DEADLINE = 30_000;

export interface AuthUser {
  id: string;
  username: string;
  display_name: string;
  color: string;
  role: 'admin' | 'member';
  active: boolean;
  can_music: boolean;
  can_shared_playlists: boolean;
  quota_bytes: number | null;
}
export interface AuthSession {
  id: string;
  user: AuthUser;
}

export interface Req {
  method: string;
  path: string;
  params: Record<string, string>;
  query: URLSearchParams;
  headers: IncomingHttpHeaders;
  ip: string;
  /** Presente su tutte le rotte non pubbliche. */
  session: AuthSession;
  user: AuthUser;
  /** Legge e controlla il corpo JSON. */
  body<T>(check: Check<T>): Promise<T>;
  /** Per le rotte che trasferiscono file. */
  raw: IncomingMessage;
  res: ServerResponse;
}

/** Il gestore ha già scritto la risposta. */
export const HANDLED = Symbol('handled');
export class Created {
  readonly value: object;
  constructor(value: object) {
    this.value = value;
  }
}
export const created = (value: object): Created => new Created(value);

/** Oggetto → 200 JSON, `created()` → 201, niente → 204, `HANDLED` → risposta già inviata. */
export type Result = object | Created | typeof HANDLED | void;
export type Handler = (req: Req) => Result | Promise<Result>;
/** `link`: un utente, oppure chi apre un indirizzo preparato per lui (links.ts). Solo per rotte che leggono. */
export type Access = 'public' | 'user' | 'admin' | 'link';

interface Route {
  method: string;
  segments: string[];
  access: Access;
  handler: Handler;
}

export class Router {
  #routes = new Map<string, Route[]>();

  add(method: string, path: string, access: Access, handler: Handler): void {
    const segments = path.split('/').filter(Boolean);
    const list = this.#routes.get(method) ?? [];
    list.push({ method, segments, access, handler });
    this.#routes.set(method, list);
  }
  get(path: string, access: Access, handler: Handler): void { this.add('GET', path, access, handler); }
  post(path: string, access: Access, handler: Handler): void { this.add('POST', path, access, handler); }
  put(path: string, access: Access, handler: Handler): void { this.add('PUT', path, access, handler); }
  patch(path: string, access: Access, handler: Handler): void { this.add('PATCH', path, access, handler); }
  delete(path: string, access: Access, handler: Handler): void { this.add('DELETE', path, access, handler); }

  /** Le parti fisse vincono sui parametri: /files/summary prima di /files/:id. */
  match(method: string, path: string): { route: Route; params: Record<string, string> } | null {
    const parts = path.split('/').filter(Boolean);
    let best: { route: Route; params: Record<string, string>; fixed: number } | null = null;
    // HEAD usa le rotte GET.
    for (const route of this.#routes.get(method === 'HEAD' ? 'GET' : method) ?? []) {
      if (route.segments.length !== parts.length) continue;
      const params: Record<string, string> = {};
      let fixed = 0;
      let ok = true;
      for (let i = 0; i < parts.length; i++) {
        const segment = route.segments[i]!;
        if (segment.startsWith(':')) {
          try {
            params[segment.slice(1)] = decodeURIComponent(parts[i]!);
          } catch {
            ok = false;
            break;
          }
        } else if (segment === parts[i]) fixed++;
        else {
          ok = false;
          break;
        }
      }
      if (ok && (!best || fixed > best.fixed)) best = { route, params, fixed };
    }
    return best;
  }
}

export async function readJson(req: IncomingMessage): Promise<unknown> {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > MAX_JSON) throw new ApiError('too_large', 'Richiesta troppo grande.');
  const chunks: Buffer[] = [];
  let size = 0;
  // La connessione può restare aperta ore per un caricamento, ma un corpo JSON che non arriva in mezzo minuto non arriverà più.
  const deadline = setTimeout(() => req.destroy(), JSON_DEADLINE);
  try {
    for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > MAX_JSON) throw new ApiError('too_large', 'Richiesta troppo grande.');
      chunks.push(chunk);
    }
  } finally {
    clearTimeout(deadline);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ApiError('bad_request', 'Il corpo della richiesta non è JSON valido.');
  }
}

export async function sendJson(req: IncomingMessage, res: ServerResponse, status: number, value: object): Promise<void> {
  let body: Buffer = Buffer.from(JSON.stringify(value));
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  if (body.length > 2048 && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
    body = await gzipAsync(body, { level: 4 });
    res.setHeader('Content-Encoding', 'gzip');
  }
  if (res.destroyed) return;
  res.writeHead(status, { 'Content-Length': body.length });
  res.end(req.method === 'HEAD' ? undefined : body);
}

export async function sendError(req: IncomingMessage, res: ServerResponse, error: unknown, log: Log): Promise<void> {
  const isFull = isDiskFull(error);
  const known = error instanceof ApiError ? error : isFull ? diskFull()
    : new ApiError('internal', isDiskFailing(error) ? 'Il disco del server dà errori. Avvisa subito chi lo amministra.' : 'Il server ha avuto un problema. Riprova tra poco.');
  // Un telefono che cambia rete a metà di un invio è normale: non è un errore da scrivere nel registro.
  const gone = res.destroyed || (req.destroyed && !req.complete);
  if (!(error instanceof ApiError)) log[gone ? 'debug' : 'error'](`${req.method} ${req.url?.split('?')[0]}${isFull ? ': il disco è pieno' : ''}`, isFull ? undefined : error);
  if (res.headersSent || res.destroyed) {
    res.destroy();
    return;
  }
  // Il corpo sta ancora arrivando: con "Connection: close" l'iPhone vedrebbe "connessione persa" (-1005) al posto dell'errore.
  if (!req.complete) drain(req);
  const retry = known.details['retry_after'];
  if (typeof retry === 'number') res.setHeader('Retry-After', String(retry));
  await sendJson(req, res, known.status, known.toJSON());
}

/** Risponde subito, scarta ciò che arriva ancora e chiude solo chi dopo 5 secondi sta ancora inviando. */
export function drain(req: IncomingMessage): void {
  const kill = setTimeout(() => req.destroy(), 5000);
  req.once('close', () => clearTimeout(kill));
  req.on('error', () => {});
  req.on('data', () => {}); // anche dentro un `for await` ancora aperto, dove resume() da solo non ha effetto
  req.resume();
}

export const routeNotFound = (): ApiError => notFound('Indirizzo');
