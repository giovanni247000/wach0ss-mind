import { createServer as createHttp, type IncomingMessage, type RequestListener, type Server, type ServerResponse } from 'node:http';
import { createServer as createHttps, type Server as HttpsServer } from 'node:https';
import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import * as activityLog from './admin/activity-routes.ts';
import * as adminClasses from './admin/classes.ts';
import * as adminDisks from './admin/disks.ts';
import * as reports from './admin/reports.ts';
import * as adminServer from './admin/server.ts';
import * as adminUsers from './admin/users.ts';
import { Settings } from './admin/settings.ts';
import * as accounts from './auth/routes.ts';
import { authenticate, openSession } from './auth/sessions.ts';
import { clear } from './backup.ts';
import * as calendar from './calendar/routes.ts';
import type { Config } from './config.ts';
import { Bus } from './core/bus.ts';
import type { Ctx } from './core/context.ts';
import { canWrite, Db } from './core/db.ts';
import { ApiError, forbidden, isDiskFailing } from './core/errors.ts';
import { newId } from './core/ids.ts';
import { openLink } from './core/links.ts';
import { createLog } from './core/log.ts';
import { Replays } from './core/replays.ts';
import { Created, HANDLED, readJson, Router, routeNotFound, sendError, sendJson, type Req, type Result } from './core/router.ts';
import { migrate } from './core/schema.ts';
import { check } from './core/validate.ts';
import * as expenses from './expenses/routes.ts';
import * as content from './files/content.ts';
import * as downloads from './files/downloads.ts';
import * as files from './files/routes.ts';
import * as folders from './files/folders.ts';
import * as sync from './files/sync.ts';
import * as trash from './files/trash.ts';
import * as uploads from './files/uploads.ts';
import { Store } from './files/store.ts';
import { startJobs } from './jobs.ts';
import { Live } from './live/sse.ts';
import { createMedia } from './media/queue.ts';
import * as library from './music/library.ts';
import * as playlists from './music/playlists.ts';
import { localAddresses } from './net/addresses.ts';
import { ownTls, PublicCertificate } from './net/tls.ts';
import { Push } from './notices/push.ts';
import * as notices from './notices/routes.ts';
import { UploadNews } from './notices/uploads.ts';
import { Desk } from './storage/desk.ts';
import { serveWeb } from './web/static.ts';

const API = '/api/v1';
/** ChaCha20 davanti ad AES: i processori di Raspberry 3 e 4 non hanno istruzioni AES, e l'iPhone chiederebbe AES per primo. */
const TLS = {
  minVersion: 'TLSv1.2' as const,
  honorCipherOrder: true,
  ciphers: 'TLS_CHACHA20_POLY1305_SHA256:TLS_AES_128_GCM_SHA256:TLS_AES_256_GCM_SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305:ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256',
};
/** Una connessione ferma da così tanto è di un telefono sparito. Il canale dal vivo manda un segnale ogni 25 secondi. */
const IDLE = 10 * 60_000;

export interface App {
  ctx: Ctx;
  router: Router;
  start(): Promise<{ httpsPort: number; httpPort: number | null }>;
  close(): Promise<void>;
}

export function createApp(config: Config, now: () => number = Date.now): App {
  const log = createLog(config.logLevel);
  const db = openArchive(config);
  const bus = new Bus();
  const settings = new Settings(db);
  const store = new Store(config.dataDir);
  const live = new Live(bus, config.liveEvery);
  const ctx: Ctx = { config, log, db, bus, live, settings, store, now, tls: null, media: undefined as never, disks: undefined as never, push: undefined as never, news: undefined as never };
  ctx.media = createMedia(ctx);
  ctx.disks = new Desk(ctx);
  ctx.push = new Push(ctx);
  ctx.news = new UploadNews(ctx);

  const replays = new Replays(now);
  const router = new Router();
  const modules = [accounts, files, folders, trash, uploads, content, downloads, sync, calendar, expenses, library, playlists, notices, adminUsers, adminClasses, adminServer, adminDisks, activityLog, reports];
  for (const module of modules) module.register(router, ctx);
  router.get('/live', 'user', (req) => {
    live.add(req.user.id, req.session.id, req.res);
    return HANDLED;
  });

  const handle = async (raw: IncomingMessage, res: ServerResponse, trusted: boolean): Promise<void> => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    // Una pagina di un altro sito non deve poter mostrare nulla di qui, nemmeno conoscendone l'indirizzo.
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    try {
      const url = new URL(raw.url ?? '/', 'http://localhost');
      if (url.pathname !== API && !url.pathname.startsWith(`${API}/`)) {
        await serveWeb(raw, res, url.pathname);
        return;
      }
      const path = url.pathname.slice(API.length) || '/';
      const found = router.match(raw.method ?? 'GET', path);
      if (!found) throw routeNotFound();
      const ip = clientAddress(raw, trusted);
      const linked = found.route.access === 'link' ? openLink(path, url.searchParams.get('ticket'), now()) : null;
      const session = authenticate(ctx, raw.headers.authorization, ip) ?? (linked ? openSession(ctx, { id: linked }, ip) : null);
      if (found.route.access !== 'public') {
        if (!session) throw new ApiError('unauthorized', 'La sessione è scaduta. Accedi di nuovo.');
        if (found.route.access === 'admin' && session.user.role !== 'admin') throw forbidden('Serve un amministratore.');
      }
      const req: Req = {
        method: raw.method ?? 'GET', path, params: found.params, query: url.searchParams, headers: raw.headers, ip,
        // Le rotte pubbliche non usano né sessione né utente.
        session: session!, user: session?.user!,
        body: async (rule) => check('body', rule, await readJson(raw)),
        raw, res,
      };
      const work = async (): Promise<Result> => found.route.handler(req);
      const key = raw.headers['idempotency-key'];
      const isRepeatable = raw.method !== 'GET' && raw.method !== 'HEAD' && session && typeof key === 'string' && key.length <= 100;
      const result = isRepeatable ? await replays.run(`${session.id} ${raw.method} ${path} ${key}`, raw, work) : await work();
      if (result === HANDLED) return;
      if (result === undefined) res.writeHead(204).end();
      else if (result instanceof Created) await sendJson(raw, res, 201, result.value);
      else await sendJson(raw, res, 200, result);
    } catch (error) {
      if (isDiskFailing(error)) void ctx.disks.doubt();
      // Safari, se a metà di un brano o di un video gli si rifiuta il pezzo seguente, lo richiede subito, centinaia di volte al secondo: un secondo di attesa lo calma.
      if (raw.headers.range && raw.url?.includes('?ticket=')) await sleep(1000);
      await sendError(raw, res, error, log).catch(() => res.destroy());
    }
  };
  let isClosing = false;
  const listener = (trusted: boolean): RequestListener => (req, res) => {
    // Chi ha ancora una connessione aperta la userebbe per ricollegarsi, e crederebbe che il server sia già tornato.
    if (isClosing) req.socket.destroy();
    else void handle(req, res, trusted);
  };

  let watch: NodeJS.Timeout | null = null;
  let https: HttpsServer | null = null;
  let http: Server | null = null;
  let stopJobs: (() => Promise<void>) | null = null;

  return {
    ctx,
    router,
    async start() {
      ctx.tls = ownTls(config.dataDir, settings.get('server_name'), localAddresses(config.port, config.advertise).map((a) => new URL(a).hostname));
      const readPublic = (): PublicCertificate | null => (config.tlsCert && config.tlsKey ? new PublicCertificate(config.tlsCert, config.tlsKey) : null);
      let extra = readPublic();
      const options = { cert: ctx.tls.cert, key: ctx.tls.key, ...TLS };
      https = tune(createHttps({ ...options, SNICallback: (name, done) => done(null, extra?.contextFor(name)) }, listener(false)));
      // Un certificato pubblico si rinnova ogni pochi mesi: si rilegge senza fermare il server.
      watch = setInterval(() => {
        try {
          const next = readPublic();
          if (next?.fingerprint !== extra?.fingerprint) log.info('Certificato pubblico aggiornato');
          extra = next;
        } catch (error) {
          log.warn('Il nuovo certificato pubblico non si può leggere: resta in uso quello di prima', error);
        }
      }, 60 * 60_000);
      watch.unref();
      const httpsPort = await listen(https, config.port, config.host);
      let httpPort: number | null = null;
      if (config.httpPort !== null) {
        http = tune(createHttp(listener(true)));
        httpPort = await listen(http, config.httpPort, '127.0.0.1');
      }
      stopJobs = startJobs(ctx);
      return { httpsPort, httpPort };
    },
    async close() {
      isClosing = true;
      if (watch) clearInterval(watch);
      const jobs = stopJobs?.();
      const disks = ctx.disks.close();
      live.close();
      await Promise.all([https, http].map((server) => stop(server)));
      await disks;
      await uploads.uploadsIdle();
      ctx.news.close();
      ctx.push.close();
      await ctx.media.close();
      // La copia notturna già cominciata si finisce: risulta fatta, e senza aspettarla quella notte non ce ne sarebbe una.
      await jobs;
      db.close();
    },
  };
}

/** L'archivio non c'è, o non è quello atteso. `main` esce con il codice 78 e systemd (o Docker) riprova finché il disco non torna. */
export class MissingArchive extends Error {}

/** Crea un archivio vuoto. Lo fanno solo `nass crea`, i test e il server di prova. */
export function createArchive(config: Config): void {
  const path = join(config.dataDir, 'nass.db');
  if (existsSync(path)) throw new Error(`In ${config.dataDir} c'è già un archivio.`);
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  // Prende il suo nome solo quando è completo: se manca la corrente, o lo spazio, basta ripetere. Il punto davanti lo tiene fuori da ciò che conta come «dell'altro».
  const draft = join(config.dataDir, '.nass.db.nuovo');
  clear(draft);
  try {
    const db = new Db(draft);
    try {
      migrate(db);
      new Settings(db).set('server_id', newId());
    } finally {
      db.close();
    }
    renameSync(draft, path);
    const folder = openSync(config.dataDir, 'r');
    fsyncSync(folder);
    closeSync(folder);
  } catch (error) {
    clear(draft);
    throw error;
  }
}

/**
 * Apre l'archivio e non ne crea mai uno. Se il disco dati non è collegato, crearne uno nuovo sarebbe un disastro silenzioso: i telefoni vedrebbero
 * un server sconosciuto e i file finirebbero sulla scheda SD. NASS_SERVER_ID protegge anche dal disco sbagliato.
 */
function openArchive(config: Config): Db {
  const path = join(config.dataDir, 'nass.db');
  const missing = new MissingArchive(`Non trovo l'archivio in ${config.dataDir}: il disco è collegato? Se è la prima volta: nass crea`);
  if (!existsSync(path)) throw missing;
  const db = new Db(path);
  try {
    // Hash delle password e appuntamenti di tutti: gli altri utenti del computer non devono poterlo leggere, qualunque sia la cartella.
    for (const suffix of ['', '-wal', '-shm']) if (existsSync(path + suffix)) chmodSync(path + suffix, 0o600);
  } catch {
    // Dischi senza permessi Unix (exFAT, reti): resta la protezione della cartella.
  }
  migrate(db);
  if (config.serverId && new Settings(db).get('server_id') !== config.serverId) {
    db.close();
    throw missing;
  }
  if (!canWrite(config.dataDir)) db.shelter();
  return db;
}

function tune<T extends Server | HttpsServer>(server: T): T {
  // Un file grande può metterci ore: nessun limite alla durata, solo all'inattività.
  server.requestTimeout = 0;
  server.headersTimeout = 20_000;
  server.keepAliveTimeout = 65_000;
  server.timeout = IDLE;
  server.on('clientError', (_error, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });
  return server;
}

/** Senza `host` Node ascolta su IPv6 e IPv4, o solo su IPv4 se IPv6 è spento: indicare "::" lì farebbe fallire l'avvio. */
function listen(server: Server | HttpsServer, port: number, host: string | null): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port, ...(host ? { host } : {}) }, () => {
      server.off('error', reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

function stop(server: Server | HttpsServer | null): Promise<void> {
  return new Promise((resolve) => {
    if (!server?.listening) return resolve();
    // Una connessione si chiude appena ha finito ciò che stava facendo.
    const sweep = setInterval(() => server.closeIdleConnections(), 50);
    server.close(() => {
      clearInterval(sweep);
      resolve();
    });
    // Chi sta scaricando ha qualche secondo per finire.
    setTimeout(() => server.closeAllConnections(), 3000).unref();
  });
}

/** Dietro un proxy sullo stesso computer l'indirizzo vero è l'ultimo che il proxy ha aggiunto; altrove quell'intestazione non è credibile. */
function clientAddress(req: IncomingMessage, trusted: boolean): string {
  const forwarded = trusted ? String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)?.trim() : '';
  return forwarded || (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
}
