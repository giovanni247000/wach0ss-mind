import { createHash, randomBytes } from 'node:crypto';
import { chownSync, closeSync, createReadStream, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { open, readdir, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import type { Ctx } from './core/context.ts';
import { isBroken } from './core/errors.ts';
import { isId } from './core/ids.ts';
import { SCHEMA_VERSION } from './core/schema.ts';
import { nearest, unplugged } from './disks.ts';

// Copie di sicurezza: quella del solo database, ogni notte, e quella intera su un altro disco, con `nass copia` e `nass ripristina`.

/** Un motivo per non fare ciò che è stato chiesto: `message` è già scritto per chi ha dato il comando. */
export class Refusal extends Error {}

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

/** Istantanea del database anche mentre il server scrive. Da un altro processo `backup()` ricomincerebbe a ogni scrittura, e può non finire mai. */
export function snapshot(source: string, target: string): void {
  clear(target);
  const db = new DatabaseSync(source, { timeout: 5000 });
  try {
    db.prepare('VACUUM INTO ?').run(target);
  } finally {
    db.close();
  }
  seal(target);
}

/** Toglie un database provvisorio rimasto da una volta che si era interrotta. */
const clear = (path: string): void => ['', '-journal', '-wal', '-shm'].forEach((suffix) => rmSync(path + suffix, { force: true }));

/** Legge da un database che deve esserci già: `DatabaseSync` ne creerebbe uno vuoto. */
export function peek<T>(path: string, read: (db: DatabaseSync) => T): T {
  if (!existsSync(path)) throw new Refusal(`Non trovo ${path}.`);
  const db = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
  try {
    // Tutte le letture dello stesso istante: intanto il server lavora.
    db.exec('BEGIN');
    return read(db);
  } catch (error) {
    // Il consiglio per il database del server qui farebbe danni: si rimetterebbe quello di ieri, quando a essere rovinata è soltanto la copia.
    const folder = dirname(path);
    throw isBroken(error) && isCopy(folder) ? new Refusal(`Il database della copia in ${folder} è rovinato. Per rifarla:  nass copia ${folder}`, { cause: error }) : error;
  } finally {
    db.close();
  }
}

const count = (db: DatabaseSync, table: 'files' | 'users'): number => db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!['n'] as number;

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

interface Item {
  object: string;
  size: number;
  sha256: string;
}

/** Un contenuto che non corrisponde alla sua impronta: nella copia si tiene, ma con questo nome, e la volta dopo si riprova a copiarlo. */
export const DAMAGED = '.danneggiato';
/** Quanti file si copiano insieme: con uno solo, su tante foto piccole, il tempo se ne va ad aspettare il disco. */
const LANES = 4;

export const objectPath = (dir: string, object: string): string => join(dir, 'objects', object.slice(-2), object);
export const sizeOf = (path: string): number | null => statSync(path, { throwIfNoEntry: false })?.size ?? null;

const itemsIn = (path: string): Item[] =>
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

async function syncDir(path: string): Promise<void> {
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
async function settle(tmp: string, target: string): Promise<void> {
  const file = await open(tmp, 'r+');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(tmp, target);
  await syncDir(dirname(target));
}

/** Copia un file e dice l'impronta di ciò che ha letto. Alla fine i dati sono al sicuro sul disco. Con `wx` non sostituisce mai un file che c'è già. */
export async function pour(source: string, target: string, flags: 'w' | 'wx' = 'w'): Promise<string> {
  const digest = createHash('sha256');
  const file = await open(target, flags, 0o600);
  try {
    for await (const chunk of createReadStream(source, { highWaterMark: 1 << 20 })) {
      digest.update(chunk);
      await file.writeFile(chunk);
    }
    await file.sync();
  } finally {
    await file.close();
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

/** Porta in `to` i contenuti indicati e ne controlla l'impronta. Un nome definitivo ce l'ha solo ciò che è arrivato intero; `apart`: il resto si tiene con un altro nome. */
async function bring(items: Item[], from: string, to: string, apart: boolean, progress: Progress): Promise<Losses> {
  const losses: Losses = { missing: [], damaged: [] };
  const touched = new Set<string>();
  const total = items.reduce((sum, item) => sum + item.size, 0);
  let [files, bytes] = [0, 0];
  // Gli avanzi di una volta che si era interrotta: possono essere grandi, e lo spazio serve adesso.
  for (const name of objectNames(to)) if (name.endsWith('.tmp')) await rm(join(to, 'objects', name.slice(24, 26), name), { force: true });
  await inLanes(items, async ({ object, size, sha256 }) => {
    const plain = objectPath(from, object);
    const target = objectPath(to, object);
    const tmp = `${target}.${process.pid}.tmp`;
    if (mkdirSync(dirname(target), { recursive: true, mode: 0o700 })) touched.add(dirname(dirname(target)));
    touched.add(dirname(target));
    try {
      const intact = (await pour(existsSync(plain) ? plain : plain + DAMAGED, tmp)) === sha256;
      if (!intact) losses.damaged.push(object);
      await rename(tmp, intact || !apart ? target : target + DAMAGED);
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => {});
      if (!isUnreadable(error, plain)) throw error;
      losses.missing.push(object);
    }
    progress(++files, items.length, (bytes += size), total);
  });
  // I nomi nuovi diventano definitivi qui, prima del database che ne parla.
  for (const folder of touched) await syncDir(folder);
  return losses;
}

/** Il contenuto non c'è, o il disco da cui si legge è rovinato in quel punto. Gli altri errori fermano tutto. */
export function isUnreadable(error: unknown, path: string): boolean {
  const { code, syscall } = error as NodeJS.ErrnoException;
  return (code === 'ENOENT' && !existsSync(path)) || (code === 'EIO' && syscall === 'read');
}

/** Gli errori del disco, detti a chi ha dato il comando. */
export function explained(error: unknown, folder: string): unknown {
  const { code = '', path = folder } = error as NodeJS.ErrnoException;
  const text: Record<string, string> = {
    ENOSPC: `Non c'è più spazio in ${folder}.`,
    EDQUOT: `Non c'è più spazio in ${folder}.`,
    EFBIG: `Il disco di ${folder} è in formato FAT32, che non accetta file più grandi di 4 GB. Serve exFAT, o meglio ext4.`,
    EROFS: `Il disco di ${folder} si può solo leggere.`,
    EACCES: `Non ho i permessi per ${path}. Prova con sudo.`,
    EPERM: `Non ho i permessi per ${path}. Prova con sudo.`,
    EIO: `Il disco di ${folder} dà errori. Controlla che sia collegato bene.`,
    ENOTDIR: `${path} non è una cartella.`,
    EEXIST: `${path} non è una cartella.`,
  };
  return text[code] ? new Refusal(text[code], { cause: error }) : error;
}

/** Certificato e chiave: sono l'identità del server, e senza andrebbero ricollegati tutti gli iPhone. */
async function bringIdentity(from: string, to: string): Promise<boolean> {
  for (const name of ['key.pem', 'cert.pem']) {
    const [source, target] = [join(from, 'tls', name), join(to, 'tls', name)];
    if (!existsSync(source)) return false;
    const bytes = readFileSync(source);
    if (existsSync(target) && readFileSync(target).equals(bytes)) continue;
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    await writeFile(`${target}.tmp`, bytes, { mode: 0o600 });
    await settle(`${target}.tmp`, target);
  }
  return true;
}

/** Si contano i blocchi interi del disco: su exFAT anche un file piccolissimo può occuparne 128 KB. */
export async function checkSpace(folder: string, sizes: number[]): Promise<void> {
  const { bavail, bsize } = await statfs(folder);
  const needed = sizes.reduce((sum, size) => sum + Math.ceil(size / bsize) * bsize, 64e6);
  if (needed > bavail * bsize) throw new Refusal(`In ${folder} servono ${amount(needed)} e ce ne sono ${amount(bavail * bsize)} liberi.`);
}

// ---------------------------------------------------------------- nass copia

const MARKER = 'copia.json';

/** Dice di chi è la copia, a questo programma e a chi ritrova il disco tra dieci anni. */
interface Marker {
  nota: string;
  server_id: string;
  server_name: string;
  finished_at: number | null;
  files: number;
  bytes: number;
}

/** Questa cartella è una copia, non i dati di un server. Se un server ci ha lavorato, per esempio perché l'altro disco si era rotto, non lo è più. */
export const isCopy = (folder: string): boolean => existsSync(join(folder, MARKER)) && !isServed(join(folder, 'nass.db'));

function readMarker(folder: string): Marker | null {
  const path = join(folder, MARKER);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Marker;
  } catch (error) {
    throw new Refusal(`${path} non si legge, e senza non so di chi è quella copia. Scegli un'altra cartella.`, { cause: error });
  }
}

async function writeMarker(folder: string, marker: Omit<Marker, 'nota'>): Promise<void> {
  const nota = 'Copia di sicurezza di Mind. Per usarla: nass ripristina <questa cartella>. Non rinominare e non spostare i file che contiene.';
  await writeFile(join(folder, `${MARKER}.tmp`), `${JSON.stringify({ nota, ...marker }, null, 2)}\n`);
  await settle(join(folder, `${MARKER}.tmp`), join(folder, MARKER));
}

/** Ciò che i sistemi operativi mettono da soli in un disco non conta. */
export const isBare = (folder: string): boolean =>
  !existsSync(folder) || readdirSync(folder).every((name) => /^(\..*|lost\+found|System Volume Information|\$RECYCLE\.BIN)$/i.test(name));

export interface CopyOptions {
  now?: () => number;
  /** Accetta che l'archivio abbia perso più di metà di ciò che la copia contiene. */
  force?: boolean;
  progress?: Progress;
}

export interface Copied extends Losses {
  files: number;
  bytes: number;
  added: number;
  addedBytes: number;
  removed: number;
}

/**
 * Copia l'archivio in un'altra cartella, a server acceso. Una copia interrotta si riprende: ciò che è già arrivato non si ricopia, e finché quella nuova
 * non è completa resta valida quella di prima.
 */
export async function copyArchive(dataDir: string, folder: string, { now = Date.now, force = false, progress = () => {} }: CopyOptions = {}): Promise<Copied> {
  const draft = join(dataDir, 'backups', 'copia.db');
  const unlock = asOwner(dataDir, () => lock(dataDir));
  try {
    const identity = asOwner(dataDir, () => peek(join(dataDir, 'nass.db'), (db) => ({ server_id: setting(db, 'server_id'), server_name: setting(db, 'server_name') || 'Mind' })));
    await claim(folder, dataDir, identity);
    const held = objectNames(folder).filter(isId);
    let [added, addedBytes] = [0, 0];
    for (let attempt = 1; ; attempt++) {
      const items = asOwner(dataDir, () => {
        snapshot(join(dataDir, 'nass.db'), draft);
        return itemsIn(draft);
      });
      const wanted = new Set(items.map((item) => item.object));
      const surplus = held.filter((name) => !wanted.has(name));
      // Un archivio svuotato per errore, o da qualcuno, non deve svuotare anche la copia.
      if (!force && surplus.length >= 20 && surplus.length > held.length / 2) {
        throw new Refusal(
          `Nell'archivio mancano ${number.format(surplus.length)} dei ${number.format(held.length)} file che la copia contiene. Non la tocco: potrebbe essere l'unica rimasta. `
            + 'Se li hai eliminati tu, ripeti il comando aggiungendo --conferma.',
        );
      }
      const lacking = items.filter((item) => sizeOf(objectPath(folder, item.object)) !== item.size);
      await checkSpace(folder, [sizeOf(draft)!, ...lacking.map((item) => item.size)]);
      // Il database è il primo a partire e l'ultimo a prendere il suo nome: parla solo di contenuti che nella copia ci sono già.
      await pour(draft, join(folder, 'nass.db.tmp'));
      asOwner(dataDir, () => clear(draft));
      const losses = await bring(lacking, dataDir, folder, true, progress);
      const lost = new Set([...losses.missing, ...losses.damaged]);
      for (const { object, size } of lacking) if (!lost.has(object)) [added, addedBytes] = [added + 1, addedBytes + size];
      // Ciò che è stato eliminato o sostituito dopo l'istantanea non c'è più: se ne fa un'altra, e questa volta manca pochissimo.
      if (losses.missing.length && asOwner(dataDir, () => hasMoved(dataDir, losses.missing))) {
        if (attempt === 5) throw new Refusal('Nel server si stanno eliminando molti file proprio adesso. La copia di prima è ancora valida: riprova tra qualche minuto.');
        continue;
      }
      await bringIdentity(dataDir, folder);
      await settle(join(folder, 'nass.db.tmp'), join(folder, 'nass.db'));
      const bytes = items.reduce((sum, item) => sum + item.size, 0);
      await writeMarker(folder, { ...identity, finished_at: now(), files: items.length, bytes });
      // Da qui la copia nuova è completa, e ciò che serviva solo a quella di prima si può togliere.
      return { ...losses, files: items.length, bytes, added, addedBytes, removed: await tidy(folder, wanted) };
    }
  } catch (error) {
    throw explained(error, folder);
  } finally {
    asOwner(dataDir, () => clear(draft));
    unlock();
  }
}

/** Una copia per volta. Il blocco appartiene al processo: se si interrompe sparisce con lui, e non resta nulla da sbloccare a mano. */
function lock(dataDir: string): () => void {
  mkdirSync(join(dataDir, 'backups'), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, 'backups', 'copia.lock'), { timeout: 0 });
  try {
    db.exec('BEGIN EXCLUSIVE');
  } catch {
    db.close();
    throw new Refusal("C'è già una copia in corso: aspetta che finisca.");
  }
  return () => db.close();
}

/** La cartella di arrivo dev'essere vuota, o una copia di questo stesso archivio. Tutto il resto non si tocca. */
async function claim(folder: string, dataDir: string, identity: Pick<Marker, 'server_id' | 'server_name'>): Promise<void> {
  const reason = unplugged(folder);
  if (reason) throw new Refusal(reason);
  if (`${nearest(folder)}${sep}`.startsWith(`${realpathSync(dataDir)}${sep}`)) throw new Refusal('La copia non può stare nella stessa cartella dei dati: scegline una su un altro disco.');
  const marker = readMarker(folder);
  if (marker && isServed(join(folder, 'nass.db'))) throw new Refusal(`Un server ha lavorato sulla copia in ${folder}, che ora può contenere cose sue. Scegli un'altra cartella.`);
  if (marker?.server_id === identity.server_id) return;
  if (marker) throw new Refusal(`In ${folder} c'è la copia di un altro server, «${marker.server_name}». Scegli un'altra cartella.`);
  if (!isBare(folder)) throw new Refusal(`In ${folder} c'è già dell'altro. La copia vuole una cartella tutta sua, per esempio ${join(folder, 'nass')}.`);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  await writeMarker(folder, { ...identity, finished_at: null, files: 0, bytes: 0 });
}

/** Un server ha aperto questo database: lo dicono due byte all'inizio, che nelle copie valgono sempre 1. */
function isServed(path: string): boolean {
  if (!existsSync(path)) return false;
  const file = openSync(path, 'r');
  const head = Buffer.alloc(20);
  readSync(file, head, 0, 20, 0);
  closeSync(file);
  return head[18] === 2;
}

/** Qualcuno di questi contenuti non serve più a nessun file: è cambiato l'archivio, non si è rotto il disco. */
const hasMoved = (dataDir: string, objects: string[]): boolean =>
  peek(join(dataDir, 'nass.db'), (db) => {
    const known = db.prepare('SELECT 1 FROM files WHERE object = ?');
    return objects.some((object) => !known.get(object));
  });

/** Toglie dalla copia i contenuti senza un file, gli avanzi di copie interrotte e le versioni danneggiate di ciò che ora è intero. Dice quanti contenuti ha tolto. */
async function tidy(folder: string, wanted: Set<string>): Promise<number> {
  let removed = 0;
  for (const name of objectNames(folder)) {
    const object = name.slice(0, 26);
    const isUseful = name === object || (name === object + DAMAGED && !existsSync(objectPath(folder, object)));
    if (isUseful && wanted.has(object)) continue;
    await rm(join(folder, 'objects', object.slice(-2), name), { force: true });
    if (name === object) removed++;
  }
  return removed;
}

/**
 * Dà il nome dei contenuti rovinati a quelli che `nass controlla` ha trovato così in una copia. `copyArchive` guarda solo le dimensioni: con il loro nome
 * resterebbero lì per sempre, così invece la volta dopo li riprende dall'archivio.
 */
export function markDamaged(folder: string, paths: string[]): void {
  try {
    for (const path of paths) if (existsSync(path)) renameSync(path, path + DAMAGED);
  } catch (error) {
    throw explained(error, folder);
  }
}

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
export async function restoreArchive(from: string, dataDir: string, progress: Progress = () => {}): Promise<Restored> {
  try {
    const isWhole = existsSync(join(from, 'nass.db'));
    if (!isWhole && !statSync(from, { throwIfNoEntry: false })?.isFile()) throw new Refusal(`In ${from} non c'è una copia di Mind.`);
    const reason = unplugged(dataDir);
    if (reason) throw new Refusal(reason);
    if (existsSync(dataDir) && realpathSync(dataDir) === realpathSync(from)) throw new Refusal('Questa è la cartella dei dati: indica dove si trova la copia.');
    checkRoom(dataDir, isWhole);

    const source = isWhole ? join(from, 'nass.db') : from;
    const target = join(dataDir, 'nass.db');
    const draft = `${target}.tmp`;
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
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
    const losses = isWhole ? await bring(lacking, from, dataDir, false, progress) : { missing: lacking.map((item) => item.object), damaged: [] };
    const hasIdentity = isWhole ? await bringIdentity(from, dataDir) : existsSync(join(dataDir, 'tls', 'key.pem'));
    const wanted = new Set(items.map((item) => item.object));
    const strays = objectNames(dataDir).filter((name) => isId(name) && !wanted.has(name)).length;
    const replaced = setAside(dataDir);
    handOver(dataDir);
    await settle(draft, target);
    return { ...losses, ...about, files: items.length, bytes: items.reduce((sum, item) => sum + item.size, 0), hasIdentity, replaced, strays };
  } catch (error) {
    // Qui si legge solo dalla copia: quello di prima, se è rovinato, si mette da parte e basta.
    if (isBroken(error)) throw new Refusal(`Il database in ${from} è rovinato: da lì non si può ripristinare. Prova con un'altra copia.`, { cause: error });
    throw explained(error, dataDir);
  }
}

/** Un archivio con dentro qualcosa non si sovrascrive con un altro. Si può sostituire quello vuoto fatto dall'installazione o uno rovinato, ma solo a server spento. */
function checkRoom(dataDir: string, isWhole: boolean): void {
  const path = join(dataDir, 'nass.db');
  if (!existsSync(path)) return;
  asOwner(dataDir, () => {
    const db = new DatabaseSync(path, { timeout: 0 });
    try {
      const [users, files] = [ifHealthy(() => count(db, 'users')) ?? 0, ifHealthy(() => count(db, 'files')) ?? 0];
      if (isWhole && users + files) throw new Refusal(`In ${dataDir} c'è già un archivio, con ${users} ${users === 1 ? 'utente' : 'utenti'} e ${files} file. Non lo tocco: per metterne un altro sposta prima quella cartella.`);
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
  for (const entry of readdirSync(dataDir, { recursive: true, withFileTypes: true })) chownSync(join(entry.parentPath, entry.name), uid, gid);
}
