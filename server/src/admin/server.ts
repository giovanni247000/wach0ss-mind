import { mkdirSync, readFileSync, renameSync } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate as pause } from 'node:timers/promises';
import { newSetupCode } from '../auth/setup.ts';
import type { Ctx } from '../core/context.ts';
import { invalid } from '../core/errors.ts';
import { isId, newId } from '../core/ids.ts';
import { HANDLED, type Req, type Router } from '../core/router.ts';
import { bool, check, int, nullable, object, optional, str, type Check } from '../core/validate.ts';
import { Store } from '../files/store.ts';
import { addresses, deepLink } from '../net/links.ts';
import { qrSvg } from '../net/qr.ts';
import { record } from './activity.ts';
import { lastBackup } from './disks.ts';
import { asAdmin, everyone, label, tell } from './users.ts';

export const VERSION: string = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;

// ---------------------------------------------------------------- Impostazioni

const REMOTE = 'Scrivi un indirizzo come https://nome oppure https://nome:porta.';
const HOST = /^(?:\[[0-9a-f:.]+\]|(?=.{1,253}$)[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?(?:\.[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?)*)$/;

/** Solo `https://nome[:porta]`: gli iPhone scartano il resto senza dirlo, e da fuori casa non si collegherebbero mai. Vuoto = nessuno. */
const remoteAddress: Check<string | null> = nullable((value) => {
  const text = str({ max: 300 })(value);
  if (!text) return null;
  const written = str({ pattern: /^https:\/\/[^/?#@\\\s]+\/?$/i, message: REMOTE })(text);
  const url = URL.canParse(written) ? new URL(written) : null;
  str({ min: 1, pattern: HOST, message: REMOTE })(url && url.port !== '0' ? url.hostname : '');
  return url!.origin;
});

const PATCH = object({
  server_name: optional(label(60)), remote_address: optional(remoteAddress), trash_days: optional(int({ min: 1, max: 365 })), allow_unclassified: optional(bool),
});

const settingsJson = ({ settings }: Ctx) => ({
  server_name: settings.get('server_name'),
  remote_address: settings.get('remote_address'),
  trash_days: settings.get('trash_days'),
  allow_unclassified: settings.get('allow_unclassified'),
});

/** Il link di un invito vale come una chiave: il disegno non deve restare nella memoria del browser. */
function sendQr({ method, res }: Req, svg: string): typeof HANDLED {
  res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Content-Length': Buffer.byteLength(svg), 'Cache-Control': 'no-store' });
  res.end(method === 'HEAD' ? undefined : svg);
  return HANDLED;
}

// ---------------------------------------------------------------- Statistiche

interface Amount {
  count: number;
  bytes: number;
}

/** Quante righe si leggono di seguito. L'archivio intero in una volta sola fermerebbe per un secondo musica e caricamenti di tutti. */
const SLICE = 5000;

/** Che cosa occupa il disco: tutti i file, anche quelli privati, perché occupano spazio come gli altri. Un file con due classi conta in entrambe. */
async function usage(ctx: Ctx) {
  const totals = { files: { count: 0, bytes: 0 }, trash: { count: 0, bytes: 0 } };
  const groups = { kind: new Map<string, Amount>(), class_id: new Map<string, Amount>(), user_id: new Map<string, Amount>() };
  const add = (amount: Amount, { count, bytes }: Amount): void => {
    amount.count += count;
    amount.bytes += bytes;
  };
  const addTo = (map: Map<string, Amount>, key: string, amount: Amount): void => {
    if (!map.has(key)) map.set(key, { count: 0, bytes: 0 });
    add(map.get(key)!, amount);
  };
  const last = ctx.db.get<{ n: number | null }>('SELECT max(rowid) AS n FROM files')!.n ?? 0;
  for (let from = 0; from < last; from += SLICE) {
    if (from) await pause();
    const rows = ctx.db.all<Amount & { kind: string; owner_id: string; trashed: number; classes: string }>(
      `SELECT f.kind, f.owner_id, f.trashed_at IS NOT NULL AS trashed, (SELECT json_group_array(class_id) FROM file_classes x WHERE x.file_id = f.id) AS classes,
         count(*) AS count, sum(f.size) AS bytes
       FROM files f WHERE f.rowid > ? AND f.rowid <= ? GROUP BY 1, 2, 3, 4`,
      from, from + SLICE,
    );
    for (const row of rows) {
      if (row.trashed) {
        add(totals.trash, row);
        continue;
      }
      add(totals.files, row);
      addTo(groups.kind, row.kind, row);
      addTo(groups.user_id, row.owner_id, row);
      for (const classId of JSON.parse(row.classes) as string[]) addTo(groups.class_id, classId, row);
    }
  }
  const list = (key: string, map: Map<string, Amount>) => [...map].sort(([, a], [, b]) => b.bytes - a.bytes).map(([value, amount]) => ({ [key]: value, ...amount }));
  return { ...totals, by_kind: list('kind', groups.kind), by_class: list('class_id', groups.class_id), by_user: list('user_id', groups.user_id) };
}

// ---------------------------------------------------------------- Cancellazione del server

const DOOMED = 'cancellati-';

/**
 * Cancella tutto l'archivio e torna da configurare. Restano solo l'id e il certificato: per i telefoni è ancora lo stesso server.
 * Va chiamata in una transazione.
 */
export function eraseServer(ctx: Ctx): void {
  const { db } = ctx;
  for (const userId of everyone(ctx)) db.afterCommit(() => ctx.live.drop({ userId }));
  // Le tabelle si vuotano in un ordine qualunque: i riferimenti si controllano alla fine, quando non c'è più nulla.
  db.raw.exec('PRAGMA defer_foreign_keys = ON');
  const tables = db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'settings'");
  for (const { name } of tables) db.raw.exec(`DELETE FROM "${name}"`);
  db.run("DELETE FROM settings WHERE key <> 'server_id'");
  const code = newSetupCode(ctx);
  db.afterCommit(() => {
    for (const key of ['server_name', 'remote_address', 'trash_days', 'allow_unclassified', 'push_key'] as const) ctx.settings.fresh(key);
    ctx.push.forget();
    ctx.log.warn(`L'archivio è stato cancellato. Per configurare di nuovo il server usa il codice ${code}`);
    eraseDisk(ctx);
  });
}

/** Le righe non ci sono più: qualunque cosa vada storta qui, si va avanti e si scrive nel log. */
function eraseDisk(ctx: Ctx): void {
  const { dir } = ctx.store;
  const doomed = join(dir, `${DOOMED}${newId()}`);
  const steps = [
    // Ciò che è stato cancellato resta altrimenti leggibile nelle pagine libere del database.
    () => ctx.db.raw.exec('VACUUM; PRAGMA wal_checkpoint(TRUNCATE)'),
    // Prima si sposta tutto da parte, poi si cancella con calma: intanto il server può essere riconfigurato e ricevere file nuovi.
    () => mkdirSync(doomed, { mode: 0o700 }),
    ...['objects', 'uploads', 'cache', 'backups', 'lost'].map((name) => () => renameSync(join(dir, name), join(doomed, name))),
    () => new Store(dir), // ricrea le cartelle vuote
  ];
  for (const step of steps) {
    try {
      step();
    } catch (error) {
      ctx.log.error("L'archivio è cancellato, ma qualcosa è rimasto sul disco", error);
    }
  }
  void sweep(ctx);
}

/** Finisce di cancellare ciò che un archivio eliminato ha lasciato, anche se il server si era fermato a metà. */
async function sweep(ctx: Ctx): Promise<void> {
  try {
    for (const name of await readdir(ctx.store.dir)) {
      if (name.startsWith(DOOMED) && isId(name.slice(DOOMED.length))) await rm(join(ctx.store.dir, name), { recursive: true, force: true });
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') ctx.log.error('Non riesco a finire di cancellare il vecchio archivio', error);
  }
}

// ---------------------------------------------------------------- Rotte

const LINK = str({ min: 1, max: 2000, pattern: /^(?:nass|https):\/\/[^\s/]\S*$/, message: 'Serve un link nass:// o https://.' });

export function register(router: Router, ctx: Ctx): void {
  const startedAt = ctx.now();
  void sweep(ctx);

  router.get('/admin/settings', 'admin', () => settingsJson(ctx));

  router.patch('/admin/settings', 'admin', async (req) => {
    const body = await req.body(PATCH);
    asAdmin(ctx, req, () => {
      const now = settingsJson(ctx);
      const changed = Object.fromEntries(Object.entries(body).filter(([key, value]) => value !== undefined && value !== now[key as keyof typeof now])) as typeof body;
      if (!Object.keys(changed).length) return;
      if (changed.server_name !== undefined) ctx.settings.set('server_name', changed.server_name);
      if (changed.remote_address !== undefined) ctx.settings.set('remote_address', changed.remote_address);
      if (changed.trash_days !== undefined) ctx.settings.set('trash_days', changed.trash_days);
      if (changed.allow_unclassified !== undefined) ctx.settings.set('allow_unclassified', changed.allow_unclassified);
      record(ctx, req.user.id, 'settings.update', null, changed);
      // Nome, indirizzi e regole stanno in /bootstrap, che tutti devono rileggere.
      tell(ctx, req.session.id, ['me'], everyone(ctx));
    });
    return settingsJson(ctx);
  });

  router.get('/admin/connection', 'admin', () => ({ addresses: addresses(ctx), fingerprint: ctx.tls?.fingerprint ?? '', pair_link: deepLink(ctx, 'pair') }));

  router.get('/admin/qr', 'admin', (req) => {
    const data = check('data', LINK, req.query.get('data') ?? '');
    let svg: string;
    try {
      svg = qrSvg(data);
    } catch {
      throw invalid({ data: 'Il link è troppo lungo per un codice QR.' });
    }
    return sendQr(req, svg);
  });
  // Collegare un altro dispositivo è di tutti: il codice dice soltanto dov'è il server.
  router.get('/server/qr', 'user', (req) => sendQr(req, qrSvg(deepLink(ctx, 'pair'))));

  router.get('/admin/stats', 'admin', async () => ({
    disk: await ctx.store.disk(),
    ...(await usage(ctx)),
    server: {
      version: VERSION, node: process.versions.node, platform: process.platform, arch: process.arch,
      uptime: Math.max(0, Math.round((ctx.now() - startedAt) / 1000)), started_at: startedAt,
      last_backup_at: lastBackup(ctx), nightly_backup: ctx.disks.isNightly,
    },
  }));
}
