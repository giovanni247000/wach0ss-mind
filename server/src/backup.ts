import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, existsSync, lchownSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { open, readdir, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { Hold, type Anchor } from './anchor.ts';
import type { Ctx } from './core/context.ts';
import { canWrite, placeOf, truly } from './core/db.ts';
import { codeOf, DAMAGE, isBroken } from './core/errors.ts';
import { isId } from './core/ids.ts';
import { SCHEMA_VERSION } from './core/schema.ts';
import { nearest, unplugged } from './disks.ts';

// Copie di sicurezza: quella del solo database, ogni notte, e rimetterne una con `nass ripristina`. Quella intera, su un altro disco, è in copy.ts.

/** Lo stesso motivo per la pagina «Dischi», che ha parole sue: un codice e i suoi numeri. */
export interface Trouble {
  code: string;
  [detail: string]: unknown;
}

/** Un motivo per non fare ciò che è stato chiesto: `message` è già scritto per chi ha dato il comando. */
export class Refusal extends Error {
  readonly reason: Trouble | null;
  constructor(message: string, { reason = null, cause }: { reason?: Trouble | null; cause?: unknown } = {}) {
    super(message, { cause });
    this.reason = reason;
  }
}

/** Quanti file sono pronti e quanti sono in tutto, e lo stesso in byte. */
export type Progress = (files: number, ofFiles: number, bytes: number, ofBytes: number) => void;

const number = new Intl.NumberFormat('it', { maximumFractionDigits: 1 });
export function amount(bytes: number): string {
  let step = 0;
  for (; bytes >= 999.95 && step < 4; step++) bytes /= 1000;
  return `${number.format(bytes)} ${['byte', 'KB', 'MB', 'GB', 'TB'][step]}`;
}

// ---------------------------------------------------------------- Il database

/** Quante copie notturne si tengono. */
const KEEP = 14;

/** Completa una copia del database appena scritta: controlla che sia sana, ne fa un file solo e la distingue dall'originale. */
export function seal(path: string): void {
  const db = new DatabaseSync(path);
  try {
    const found = db.prepare('PRAGMA quick_check').get()!['quick_check'];
    // Con lo stesso codice di quando è SQLite ad accorgersene.
    if (found !== 'ok') throw Object.assign(new Error(`Il database è danneggiato: ${String(found)}`), { errcode: 11 });
    db.exec('PRAGMA journal_mode = DELETE');
    // Se un giorno si rimette questa copia, chi si sincronizzava con un archivio più nuovo deve accorgersene e ripartire da capo.
    db.prepare("INSERT INTO settings (key, value) VALUES ('sync_epoch', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(JSON.stringify(randomBytes(8).toString('hex')));
    // Le revisioni date dopo questa copia sono già sui telefoni, con altri byte: da qui si riparte da un numero mai usato.
    db.prepare("INSERT INTO settings (key, value) VALUES ('rev_floor', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(String(Math.floor(Date.now() / 1000)));
    // I byte dei caricamenti a metà restano fuori: senza la riga il telefono ricomincia da solo.
    db.exec('DELETE FROM uploads WHERE file_id IS NULL');
  } finally {
    db.close();
  }
}

/** Come `seal`, in un altro thread: leggere tutto un database grande richiede secondi, e il server intanto non risponderebbe a nessuno. */
function sealAside(path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./backup-worker.ts', import.meta.url), { workerData: path });
    worker.once('error', reject);
    worker.once('exit', () => resolve());
  });
}

const calendar = new Intl.DateTimeFormat('sv-SE');

/** La copia di ogni notte in `backups/nass-AAAAMMGG.db`. La fa il server: solo dal processo che scrive `backup()` arriva in fondo. */
export async function dailyBackup(ctx: Ctx): Promise<void> {
  const dir = join(ctx.store.dir, 'backups');
  const target = join(dir, `nass-${calendar.format(ctx.now()).replaceAll('-', '')}.db`);
  for (const name of await readdir(dir)) if (/^nass-\d{8}\.db\.tmp/.test(name)) await rm(join(dir, name), { force: true });
  const { size } = await stat(join(ctx.store.dir, 'nass.db'));
  if ((await ctx.store.disk()).free - size < ctx.config.minFreeBytes) throw new Error('Il disco è quasi pieno: la copia notturna del database non è stata fatta');
  await backup(ctx.db.raw, `${target}.tmp`);
  await sealAside(`${target}.tmp`);
  await settle(`${target}.tmp`, target);
  // Le più vecchie si tolgono solo adesso: se il database si rovinasse, le copie buone resterebbero tutte.
  const names = await readdir(dir);
  for (const name of names.filter((name) => /^nass-\d{8}\.db$/.test(name)).sort().slice(0, -KEEP)) await rm(join(dir, name), { force: true });
  // Durano altrettanto quelle messe da parte per un aggiornamento o un ripristino: dentro c'è anche chi intanto ha eliminato il suo account.
  // Conta quando sono arrivate lì: la data del contenuto può essere molto più vecchia.
  for (const name of names.filter((name) => /^(versione|prima-del-ripristino)-/.test(name))) {
    if ((await stat(join(dir, name))).ctimeMs < ctx.now() - KEEP * 86_400_000) await rm(join(dir, name), { force: true });
  }
}

/** Un database da leggere e basta. */
const reading = (path: string): DatabaseSync => new DatabaseSync(placeOf(path), { readOnly: true, timeout: 5000 });

/** Istantanea del database anche mentre il server scrive. Da un altro processo `backup()` ricomincerebbe a ogni scrittura, e può non finire mai. */
export function snapshot(source: string, target: string): void {
  clear(target);
  const db = canWrite(dirname(source)) ? new DatabaseSync(source, { timeout: 5000 }) : reading(source);
  try {
    db.prepare('VACUUM INTO ?').run(target);
  } finally {
    db.close();
  }
  seal(target);
}

/** Toglie un database provvisorio rimasto da una volta che si era interrotta. */
export const clear = (path: string): void => ['', '-journal', '-wal', '-shm'].forEach((suffix) => rmSync(path + suffix, { force: true }));

/** Legge da un database che deve esserci già: `DatabaseSync` ne creerebbe uno vuoto. */
export function peek<T>(path: string, read: (db: DatabaseSync) => T): T {
  if (!existsSync(path)) throw new Refusal(`Non trovo ${path}.`);
  const db = reading(path);
  try {
    // Tutte le letture dello stesso istante: intanto il server lavora.
    db.exec('BEGIN');
    return read(db);
  } catch (thrown) {
    const error = truly(thrown, path);
    // Il consiglio per il database del server qui farebbe danni: si rimetterebbe quello di ieri, quando a essere rovinata è soltanto la copia.
    const folder = dirname(path);
    throw isBroken(error) && isCopy(folder) ? new Refusal(`Il database della copia in ${folder} è rovinato. Per rifarla:  nass copia ${folder}`, { cause: error }) : error;
  } finally {
    db.close();
  }
}

const count = (db: DatabaseSync, table: 'files' | 'users' | 'events' | 'playlists' | 'expenses'): number => db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!['n'] as number;

/** Un'impostazione scritta come testo; '' se manca. */
export function setting(db: DatabaseSync, key: string): string {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? String(JSON.parse(row['value'] as string)) : '';
}

/**
 * Con `sudo` i file nascerebbero di root e il server non potrebbe più toccarli. Ciò che apre l'archivio si fa con i permessi di chi lo possiede;
 * `work` è tutto sincrono, quindi nel frattempo non lavora nessun altro.
 */
export function asOwner<T>(dataDir: string, work: () => T): T {
  if (process.getuid?.() !== 0) return work();
  const { uid, gid } = statSync(dataDir);
  process.setegid!(gid);
  process.seteuid!(uid);
  try {
    return work();
  } finally {
    process.seteuid!(0);
    process.setegid!(0);
  }
}

// ---------------------------------------------------------------- I contenuti

export interface Item {
  object: string;
  size: number;
  sha256: string;
}

/** Un contenuto che non corrisponde alla sua impronta: nella copia si tiene, ma con questo nome, e la volta dopo si riprova a copiarlo. */
export const DAMAGED = '.danneggiato';
/** Quanti file si copiano insieme: con uno solo, su tante foto piccole, il tempo se ne va ad aspettare il disco. */
const LANES = 4;

/** Il nome arriva da un database: se non è uno dei nostri non diventa un percorso, che con dei «..» porterebbe fuori dalla cartella. */
export function objectPath(dir: string, object: string): string {
  if (!isId(object)) throw new Error(`«${object}» non è il nome di un contenuto`);
  return join(dir, 'objects', object.slice(-2), object);
}
/** Null se non c'è. Un collegamento non conta come il file a cui porta: nessuno dei due lo si leggerebbe. */
export const sizeOf = (path: string): number | null => lstatSync(path, { throwIfNoEntry: false })?.size ?? null;

export const itemsIn = (path: string): Item[] =>
  peek(path, (db) => db.prepare('SELECT object, size, sha256 FROM files ORDER BY substr(object, -2), object').all() as unknown as Item[]);

/** I nomi che stanno in `objects/`, compresi quelli provvisori e danneggiati. Ciò che non comincia con un id non è nostro. */
export function objectNames(dir: string): string[] {
  const root = join(dir, 'objects');
  const folders = existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()) : [];
  return folders.flatMap(({ name }) => readdirSync(join(root, name)).filter((file) => isId(file.slice(0, 26)) && file.slice(24, 26) === name));
}

/** I contenuti senza un file che la pulizia notturna ha messo da parte in `lost/`, dal più vecchio. */
export function lostObjects(dataDir: string): string[] {
  const root = join(dataDir, 'lost');
  const days = existsSync(root) ? readdirSync(root).filter((name) => /^\d{8}$/.test(name)).sort() : [];
  return days.flatMap((day) => readdirSync(join(root, day)).filter(isId).map((id) => join(root, day, id)));
}

export async function syncDir(path: string): Promise<void> {
  const dir = await open(path, 'r');
  try {
    await dir.sync();
  } catch (error) {
    // Alcuni dischi di rete, e quelli di Windows, non lo permettono.
    if (!['EINVAL', 'ENOTSUP', 'EPERM', 'EISDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  } finally {
    await dir.close();
  }
}

/** Rende definitivo un file provvisorio: prima i dati al sicuro sul disco, poi il nome. */
export async function settle(tmp: string, target: string): Promise<void> {
  const file = await open(tmp, 'r+');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(tmp, target);
  await syncDir(dirname(target));
}

/**
 * Con sudo si leggono cartelle di cui è padrone un altro utente: mai attraverso un collegamento, che potrebbe portare a qualunque file del computer, e senza
 * restare ad aspettare ciò che non è un file.
 */
const READ = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const WRITE = { w: constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, wx: constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL };

/** Ciò che contiene un file, un pezzo alla volta. */
async function* chunksOf(path: string): AsyncGenerator<Buffer> {
  try {
    const file = await open(path, READ);
    yield* file.createReadStream({ highWaterMark: 1 << 20 }) as AsyncIterable<Buffer>;
  } catch (error) {
    // Un errore mentre si legge non dice di quale file.
    if ((error as NodeJS.ErrnoException).syscall === 'read') Object.assign(error as object, { path });
    throw error;
  }
}

/** Un file piccolo, tutto insieme. */
export function contentOf(path: string): Buffer {
  const file = openSync(path, READ);
  try {
    return readFileSync(file);
  } finally {
    closeSync(file);
  }
}

type OnChunk = (bytes: number) => void;

/** Copia un file e dice l'impronta di ciò che ha letto. Alla fine i dati sono al sicuro sul disco. Con `wx` non sostituisce mai un file che c'è già. */
export async function pour(source: string, target: string, flags: 'w' | 'wx' = 'w', onChunk: OnChunk = () => {}): Promise<string> {
  const digest = createHash('sha256');
  const file = await open(target, WRITE[flags], 0o600);
  try {
    for await (const chunk of chunksOf(source)) {
      digest.update(chunk);
      await file.writeFile(chunk);
      onChunk(chunk.length);
    }
    await file.sync();
  } finally {
    await file.close();
  }
  return digest.digest('hex');
}

/** L'impronta di un contenuto; null se non c'è, o se il disco non riesce a leggerlo. */
export async function digestOf(path: string, onChunk: OnChunk = () => {}): Promise<string | null> {
  const digest = createHash('sha256');
  try {
    for await (const chunk of chunksOf(path)) {
      digest.update(chunk);
      onChunk(chunk.length);
    }
  } catch (error) {
    if (!isUnreadable(error, path)) throw error;
    return null;
  }
  return digest.digest('hex');
}

export interface Losses {
  /** Contenuti che non ci sono, o che il disco non riesce a leggere. */
  missing: string[];
  /** Contenuti diversi da quelli registrati. */
  damaged: string[];
}

/** Lavora su tutti, qualcuno alla volta. Dopo un errore non ne comincia altri. */
export async function inLanes<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  const queue = items.values();
  const failures: unknown[] = [];
  const lane = async (): Promise<void> => {
    for (const item of queue) {
      if (failures.length) return;
      await work(item).catch((error: unknown) => failures.push(error));
    }
  };
  await Promise.all(Array.from({ length: LANES }, lane));
  if (failures.length) throw failures[0];
}

/** Conta ciò che si fa di certi contenuti. Di uno grande si dice anche a metà. */
export function counter(items: { size: number }[], progress: Progress): (size: number) => { pass: OnChunk; end: () => void } {
  const total = items.reduce((sum, item) => sum + item.size, 0);
  let [files, bytes] = [0, 0];
  return (size) => {
    let passed = 0;
    return {
      pass(chunk) {
        [passed, bytes] = [passed + chunk, bytes + chunk];
        // Quasi tutti sono un pezzo solo: di quelli basta la fine.
        if (passed > chunk) progress(files, items.length, Math.min(bytes, total), total);
      },
      end() {
        bytes += size - passed;
        progress(++files, items.length, bytes, total);
      },
    };
  };
}

/** Toglie gli avanzi di una volta che ci si era interrotti. Prima di guardare quanto spazio c'è: possono essere grandi, e quello è spazio che serve adesso. */
export function sweep(to: string): void {
  for (const name of objectNames(to)) if (name.endsWith('.tmp')) rmSync(join(to, 'objects', name.slice(24, 26), name), { force: true });
}

/** Porta in `to` i contenuti indicati e ne controlla l'impronta. Un nome definitivo ce l'ha solo ciò che è arrivato intero; `apart`: il resto si tiene con un altro nome. */
export async function bring(items: Item[], from: string, to: string, apart: boolean, progress: Progress): Promise<Losses> {
  const losses: Losses = { missing: [], damaged: [] };
  const touched = new Set<string>();
  const count = counter(items, progress);
  sweep(to);
  await inLanes(items, async ({ object, size, sha256 }) => {
    const plain = objectPath(from, object);
    const target = objectPath(to, object);
    const tmp = `${target}.${process.pid}.tmp`;
    const one = count(size);
    if (mkdirSync(dirname(target), { recursive: true, mode: 0o700 })) touched.add(dirname(dirname(target)));
    touched.add(dirname(target));
    try {
      const intact = (await pour(existsSync(plain) ? plain : plain + DAMAGED, tmp, 'w', one.pass)) === sha256;
      if (!intact) losses.damaged.push(object);
      await rename(tmp, intact || !apart ? target : target + DAMAGED);
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => {});
      if (!isUnreadable(error, plain)) throw error;
      losses.missing.push(object);
    }
    one.end();
  });
  // I nomi nuovi diventano definitivi qui, prima del database che ne parla.
  for (const folder of touched) await syncDir(folder);
  return losses;
}

/** Il contenuto non c'è (un collegamento non lo è), o il disco da cui si legge è rovinato in quel punto. Gli altri errori fermano tutto. */
export function isUnreadable(error: unknown, path: string): boolean {
  const { path: at = '' } = error as NodeJS.ErrnoException;
  const code = codeOf(error);
  return (code === 'ENOENT' && !existsSync(path)) || (['ELOOP', ...DAMAGE].includes(code) && at.startsWith(path));
}

/** Un errore capitato in una cartella tenuta aperta, con il nome che le dà chi ha dato il comando. */
export function renamed(error: unknown, at: Anchor | null, folder: string): unknown {
  const { path } = error as NodeJS.ErrnoException;
  return at && path ? Object.assign(error as object, { path: path.replace(at.path, folder) }) : error;
}

/** Gli errori del disco, detti a chi ha dato il comando. */
export function explained(error: unknown, folder: string): unknown {
  const { path = folder } = error as NodeJS.ErrnoException;
  const code = codeOf(error);
  const text: Record<string, string> = {
    ENOSPC: `Non c'è più spazio in ${folder}.`,
    EDQUOT: `Non c'è più spazio in ${folder}.`,
    EFBIG: `Il disco di ${folder} è in formato FAT32, che non accetta file più grandi di 4 GB. Serve exFAT, o meglio ext4.`,
    EROFS: `Il disco di ${folder} si può solo leggere.`,
    EACCES: `Non ho i permessi per ${path}. Prova con sudo.`,
    EPERM: `Non ho i permessi per ${path}. Prova con sudo.`,
    ENOTDIR: `${path} non è una cartella.`,
    EEXIST: `${path} non è una cartella.`,
    ELOOP: `${path} è un collegamento: qui ci vuole il file vero.`,
    ...Object.fromEntries(DAMAGE.map((one) => [one, `Il disco di ${folder} dà errori. Controlla che sia collegato bene.`])),
  };
  const codes: Record<string, string> = { ENOSPC: 'no_space', EDQUOT: 'no_space', EROFS: 'read_only', ...Object.fromEntries(DAMAGE.map((one) => [one, 'disk_errors'])) };
  return text[code] ? new Refusal(text[code], { reason: codes[code] ? { code: codes[code] } : null, cause: error }) : error;
}

/**
 * Certificato e chiave: sono l'identità del server, e senza andrebbero ricollegati tutti gli iPhone. `as`: con quali permessi leggerli, perché da un archivio
 * root non deve prendere ciò che il server non potrebbe leggere.
 */
export async function bringIdentity(from: string, to: string, as = <T>(work: () => T): T => work()): Promise<boolean> {
  for (const name of ['key.pem', 'cert.pem']) {
    const [source, target] = [join(from, 'tls', name), join(to, 'tls', name)];
    const bytes = as(() => (existsSync(source) ? contentOf(source) : null));
    if (!bytes) return false;
    if (existsSync(target) && contentOf(target).equals(bytes)) continue;
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    // Nuovo ogni volta: al suo posto potrebbe esserci un collegamento, e la chiave finirebbe altrove.
    await rm(`${target}.tmp`, { force: true });
    await writeFile(`${target}.tmp`, bytes, { mode: 0o600, flag: 'wx' });
    await settle(`${target}.tmp`, target);
  }
  return true;
}

/** Si contano i blocchi interi del disco: su exFAT anche un file piccolissimo può occuparne 128 KB. `name`: come chiamare la cartella con chi legge. */
export async function checkSpace(folder: string, sizes: number[], name = folder): Promise<void> {
  const { bavail, bsize } = await statfs(folder);
  const [needed, room] = [sizes.reduce((sum, size) => sum + Math.ceil(size / bsize) * bsize, 64e6), bavail * bsize];
  if (needed > room) throw new Refusal(`In ${name} servono ${amount(needed)} e ce ne sono ${amount(room)} liberi.`, { reason: { code: 'no_space', needed, room } });
}

// ---------------------------------------------------------------- Le copie intere (copy.ts)

/** Il biglietto che dice di chi è una copia. */
export const MARKER = 'copia.json';

/** Questa cartella è una copia, non i dati di un server. Se un server ci ha lavorato, per esempio perché l'altro disco si era rotto, non lo è più. */
export const isCopy = (folder: string): boolean => existsSync(join(folder, MARKER)) && !isServed(join(folder, 'nass.db'));

/** Un server ha aperto questo database: lo dicono due byte all'inizio, che nelle copie valgono sempre 1. Se l'inizio è rovinato non dicono nulla. */
export function isServed(path: string): boolean {
  if (!existsSync(path)) return false;
  const file = openSync(path, READ);
  const head = Buffer.alloc(20);
  readSync(file, head, 0, 20, 0);
  closeSync(file);
  return head.toString('latin1', 0, 16) === 'SQLite format 3\0' && head[18] === 2;
}

/** Ciò che i sistemi operativi mettono da soli in un disco non conta. */
export const isBare = (folder: string): boolean =>
  !existsSync(folder) || readdirSync(folder).every((name) => /^(\..*|lost\+found|System Volume Information|\$RECYCLE\.BIN)$/i.test(name));

// ---------------------------------------------------------------- nass ripristina

export interface Restored extends Losses {
  serverId: string;
  serverName: string;
  files: number;
  bytes: number;
  /** Senza certificato gli iPhone vanno ricollegati. */
  hasIdentity: boolean;
  /** Dove è finito il database che c'era prima. */
  replaced: string | null;
  /** Contenuti di cui il database rimesso non sa nulla: con una copia notturna, i file arrivati dopo. */
  strays: number;
}

/**
 * Ricrea un archivio da una copia, o dalla cartella dei dati di un altro disco. Con il solo database (una copia notturna) rimette quello, e i contenuti
 * restano dove sono. `nass.db` compare per ultimo: se il ripristino si interrompe il server non parte, e basta ripetere il comando.
 */
export async function restoreArchive(copy: string, dataDir: string, progress: Progress = () => {}): Promise<Restored> {
  const hold = new Hold();
  const pulled = (which: string) => (): Refusal => new Refusal(`Il disco ${which} si è staccato. Ricollegalo e ripeti il comando: riprendo da dove ero arrivato.`);
  let to: Anchor | null = null;
  try {
    const isWhole = existsSync(join(copy, 'nass.db'));
    if (!isWhole && !statSync(copy, { throwIfNoEntry: false })?.isFile()) throw new Refusal(`In ${copy} non c'è una copia di Mind.`);
    // Chi dà il comando può indicare un collegamento: da qui in poi non se ne seguono più.
    const from = realpathSync(copy);
    const reason = unplugged(dataDir);
    if (reason) throw new Refusal(reason);
    if (existsSync(dataDir) && realpathSync(dataDir) === from) throw new Refusal('Questa è la cartella dei dati: indica dove si trova la copia.');
    checkRoom(dataDir, isWhole);

    const source = isWhole ? join(from, 'nass.db') : from;
    const target = join(dataDir, 'nass.db');
    const draft = `${target}.tmp`;
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    sweep(dataDir);
    hold.add(isWhole ? from : dirname(from), pulled(`della copia in ${copy}`));
    to = hold.add(nearest(dataDir), pulled(`di ${dataDir}`));
    const told: Progress = (...numbers) => {
      hold.check();
      progress(...numbers);
    };
    await checkSpace(dataDir, [2 * sizeOf(source)!]);
    // Una copia è un file solo e non la usa nessuno: si legge com'è, anche da dischi di rete dove SQLite non saprebbe lavorare.
    if (isServed(source)) {
      snapshot(source, draft);
    } else {
      clear(draft);
      await pour(source, draft);
      seal(draft);
    }
    const { version, ...about } = peek(draft, (db) => ({
      version: Number(db.prepare('PRAGMA user_version').get()!['user_version']), serverId: setting(db, 'server_id'), serverName: setting(db, 'server_name') || 'Mind',
    }));
    if (version > SCHEMA_VERSION) throw new Refusal('Questa copia viene da una versione più nuova di Mind. Aggiorna prima il server, poi ripeti il comando.');
    const items = itemsIn(draft);
    reclaim(dataDir, items);
    const lacking = items.filter((item) => sizeOf(objectPath(dataDir, item.object)) !== item.size);
    if (!isWhole && items.length && lacking.length === items.length) throw new Refusal(`In ${dataDir} non c'è il contenuto di nessuno dei file di questo database: è di un altro archivio?`);
    if (isWhole) await checkSpace(dataDir, lacking.map((item) => item.size));
    const losses = isWhole ? await bring(lacking, from, to.path, false, told) : { missing: lacking.map((item) => item.object), damaged: [] };
    const hasIdentity = isWhole ? await bringIdentity(from, dataDir) : existsSync(join(dataDir, 'tls', 'key.pem'));
    // Da qui questo diventa l'archivio, e non se ne può più mettere un altro al suo posto: ciò che manca deve mancare davvero.
    if (losses.missing.length) await hold.doubt();
    hold.check();
    const wanted = new Set(items.map((item) => item.object));
    const strays = objectNames(dataDir).filter((name) => isId(name) && !wanted.has(name)).length;
    const replaced = setAside(dataDir);
    handOver(dataDir);
    await settle(draft, target);
    return { ...losses, ...about, files: items.length, bytes: items.reduce((sum, item) => sum + item.size, 0), hasIdentity, replaced, strays };
  } catch (error) {
    if (error instanceof Refusal) throw error;
    await hold.doubt();
    // Qui si legge solo dalla copia: quello di prima, se è rovinato, si mette da parte e basta.
    if (isBroken(error)) throw new Refusal(`Il database in ${copy} è rovinato: da lì non si può ripristinare. Prova con un'altra copia.`, { cause: error });
    throw explained(renamed(error, to, dataDir), dataDir);
  } finally {
    hold.close();
  }
}

/**
 * Un archivio con dentro qualcosa non si sovrascrive con un altro. Si può sostituire quello vuoto fatto dall'installazione, anche se chi amministra è già entrato per
 * scegliere i dischi dal browser, o uno rovinato. Ma solo a server spento.
 */
function checkRoom(dataDir: string, isWhole: boolean): void {
  const path = join(dataDir, 'nass.db');
  if (!existsSync(path)) return;
  asOwner(dataDir, () => {
    const db = new DatabaseSync(path, { timeout: 0 });
    try {
      const [users, files, ...others] = (['users', 'files', 'events', 'playlists', 'expenses'] as const).map((table) => ifHealthy(() => count(db, table)) ?? 0) as [number, number, ...number[]];
      if (isWhole && (users > 1 || files || others.some(Boolean))) throw new Refusal(`In ${dataDir} c'è già un archivio, con ${users} ${users === 1 ? 'utente' : 'utenti'} e ${files} file. Non lo tocco: per metterne un altro sposta prima quella cartella.`);
      // Riesce solo se nessun altro programma ha aperto il database.
      ifHealthy(() => db.exec('PRAGMA journal_mode = DELETE'));
    } finally {
      db.close();
    }
  });
}

/** Null se il database è rovinato, o non ha le tabelle di Mind: non c'è un archivio da difendere. */
function ifHealthy<T>(work: () => T): T | null {
  try {
    return work();
  } catch (error) {
    const code = ((error as { errcode?: number }).errcode ?? 0) & 0xff;
    if (code === 5) throw new Refusal('Il server è acceso. Spegnilo con "sudo systemctl stop nass", poi ripeti il comando.');
    if (![1, 11, 26].includes(code)) throw error;
    return null;
  }
}

/** Ciò che era finito in `lost/`, perché il database di prima non lo conosceva, torna al suo posto se questo lo conosce. */
function reclaim(dataDir: string, items: Item[]): void {
  const lost = new Map(lostObjects(dataDir).map((path) => [basename(path), path]));
  for (const { object, size } of lost.size ? items : []) {
    const [path, target] = [lost.get(object), objectPath(dataDir, object)];
    if (!path || sizeOf(path) !== size || existsSync(target)) continue;
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    renameSync(path, target);
  }
}

/** Il database di prima si tiene, tra le copie: anche uno rovinato può servire a chi sa recuperarlo. */
function setAside(dataDir: string): string | null {
  const path = join(dataDir, 'nass.db');
  // Anche un -wal rimasto solo: SQLite lo applicherebbe al database nuovo, rovinandolo.
  const found = ['-wal', '-shm', ''].filter((suffix) => existsSync(path + suffix));
  if (!found.length) return null;
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  const place = join(dataDir, 'backups', `prima-del-ripristino-${stamp}.db`);
  mkdirSync(dirname(place), { recursive: true, mode: 0o700 });
  for (const suffix of found) renameSync(path + suffix, place + suffix);
  return found.includes('') ? place : null;
}

/** Tutto ciò che `sudo nass ripristina` ha scritto passa a chi possiede la cartella dei dati. */
function handOver(dataDir: string): void {
  if (process.getuid?.() !== 0) return;
  const { uid, gid } = statSync(dataDir);
  // Di un collegamento si cambia lui, mai il file a cui porta.
  for (const entry of readdirSync(dataDir, { recursive: true, withFileTypes: true })) lchownSync(join(entry.parentPath, entry.name), uid, gid);
}
