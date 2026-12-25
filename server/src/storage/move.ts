import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, rmdirSync, rmSync, statSync, writeSync } from 'node:fs';
import { copyFile, readdir, rename, rm, stat, statfs, utimes, writeFile } from 'node:fs/promises';
import { get } from 'node:https';
import { dirname, join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createInterface } from 'node:readline';
import { bring, counter, digestOf, inLanes, isBare, isUnreadable, itemsIn, objectNames, objectPath, peek, pour, setting, settle, sizeOf, sweep, syncDir, type Item } from '../backup.ts';
import { readConfig } from '../config.ts';
import { codeOf, sqliteCode } from '../core/errors.ts';
import { isId } from '../core/ids.ts';
import { SCHEMA_VERSION } from '../core/schema.ts';
import { troubleIn } from '../disks.ts';
import { labels } from '../inspect.ts';
import { Stop } from './protocol.ts';

// Spostare i file di Mind su un altro disco. Lo fa un processo con i permessi del server e non di root: in queste cartelle il server scrive ciò che vuole, e un
// collegamento messo al posto di un file porterebbe root dove non deve. A root resta ciò che solo lui può fare, e lo fa job.ts, che comanda questo.
//
// Prima si copia tutto mentre il server lavora, e lo si rilegge dal disco nuovo. Solo allora si spegne, e si portano le novità di quel tempo. Finché il disco
// nuovo non è completo e provato, quello di prima resta l'archivio, e nessuno lo ha toccato.

const ARRIVING = 'in-arrivo.json';
const MOVED = 'spostato.json';
/** Il GB che il server vuole sempre libero, e un altro per lavorare. */
const SPARE = 2e9;
/** Ciò che sta intorno ai file: anteprime, copie del database, contenuti messi da parte. Pesa poco, ma le anteprime possono essere centinaia di migliaia. */
const AROUND = ['cache/thumbs', 'backups', 'lost'];
/** Quando le novità sono così poche si può spegnere il server: il resto si porta in pochi secondi. */
const isFew = (items: { size: number }[]): boolean => items.length <= 50 && sum(items) <= 256e6;

export interface Plan {
  from: string;
  to: string;
  server_id: string;
  job: string;
}

export interface Copied {
  files: number;
  bytes: number;
  /** I contenuti che non si riescono a leggere, con il nome del loro file. */
  lost: (Item & { label: string })[];
  /** Resta poco da rileggere: mentre lo si fa, di nuovo arriverà poco. */
  is_calm: boolean;
}

type Report = (done: number, total: number) => void;
const sum = (items: { size: number }[]): number => items.reduce((total, { size }) => total + size, 0);

export class Mover {
  readonly #plan: Plan;
  /** Ciò che sta sul disco nuovo e non è ancora stato riletto, con l'impronta che deve avere. */
  readonly #unread = new Map<string, string>();
  /** Ciò che è stato riletto, ed è giusto. */
  readonly #sound = new Set<string>();
  /** Quante volte si è provato a leggere un contenuto senza riuscirci. */
  readonly #failed = new Map<string, number>();
  /** Il database di prima, tenuto chiuso a tutti gli altri finché non si è finito. */
  #held: DatabaseSync | null = null;
  /** Dove lo si legge: di solito al suo posto. */
  #database: string;

  constructor(plan: Plan) {
    this.#plan = plan;
    this.#database = join(plan.from, 'nass.db');
  }

  /** Prende possesso della cartella di arrivo, che dev'essere vuota, o rimasta da una volta che ci si era interrotti. */
  async begin(): Promise<void> {
    const { from, to, server_id, job } = this.#plan;
    const identity = this.#read((db) => ({ server_id: setting(db, 'server_id'), server_name: setting(db, 'server_name') || 'Mind' }));
    if (identity.server_id !== server_id) throw new Error(`In ${from} c'è l'archivio ${identity.server_id} e non ${server_id}`);
    await rm(join(to, `${ARRIVING}.tmp`), { force: true });
    if (!isBare(to) && arrivingIn(to) !== server_id) throw new Error(`In ${to} c'è già dell'altro`);
    await write(join(to, ARRIVING), { nota: 'Mind sta spostando qui i suoi file: finché c\'è questo biglietto non sono tutti.', job, ...identity });
    // Un database di allora, o il suo diario, si mescolerebbe con quello che sta per arrivare.
    for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(join(to, `nass.db${suffix}`), { force: true });
    rmSync(join(to, 'arrivo'), { recursive: true, force: true });
  }

  /** Porta di là ciò che manca, a server acceso, finché le novità non sono poche. Si può ripetere: ciò che è già arrivato non si ricopia. */
  async copy(report: Report = () => {}): Promise<Copied> {
    const around = await this.#weigh(AROUND);
    for (let round = 1; ; round++) {
      const { items, lacking } = this.#compare();
      const bytes = sum(items);
      const total = bytes + around.size;
      await this.#checkRoom(lacking, around.lacking);
      const brought = await this.#bring(items, lacking, (done) => report(done, total));
      if (round >= 2 && (isFew(brought) || round >= 8)) {
        let done = bytes;
        await this.#mirror(AROUND, false, (size) => report(Math.min((done += size), total), total));
        return { files: items.length, bytes, lost: this.#lost(items), is_calm: isFew(items.filter(({ object }) => this.#unread.has(objectPath(this.#plan.to, object)))) };
      }
    }
  }

  /** Rilegge dal disco nuovo ciò che ci è arrivato, e toglie ciò che non è giusto perché si possa ricopiare. Quanti contenuti ha tolto. */
  async check(report: Report = () => {}): Promise<number> {
    const paths = [...this.#unread].map(([path, digest]) => ({ path, digest, size: sizeOf(path) ?? 0 }));
    const count = counter(paths, (_files, _ofFiles, bytes, total) => report(bytes, total));
    let wrong = 0;
    await inLanes(paths, async ({ path, digest, size }) => {
      const one = count(size);
      if ((await digestOf(path, one.pass)) === digest) {
        this.#sound.add(path);
      } else {
        wrong++;
        await rm(path, { force: true });
      }
      this.#unread.delete(path);
      one.end();
    });
    return wrong;
  }

  /** A server spento: porta le ultime novità e il database, che nessuno può più cambiare. */
  async close(report: Report = () => {}): Promise<Copied> {
    const { from, to } = this.#plan;
    const arrived = join(to, 'arrivo', 'nass.db');
    mkdirSync(join(to, 'arrivo'), { recursive: true, mode: 0o700 });
    try {
      this.#lock();
    } catch (error) {
      // Dopo un errore un disco può mettersi in sola lettura, o non accettare più ciò che ci si scrive.
      if (![8, 10, 14].includes(sqliteCode(error))) throw error;
      console.error(error);
      this.release();
      await this.#closeThere(arrived);
    }

    const { items, lacking } = this.#compare();
    await this.#checkRoom(lacking);
    await this.#bring(items, lacking, report);
    // I contenuti senza un file: un caricamento finito proprio mentre il server si spegneva. Il telefono li cercherà.
    const known = new Set(items.map(({ object }) => object));
    const strays: string[] = [];
    await this.#trying(join(from, 'objects'), async () => void strays.push(...objectNames(from).filter((name) => isId(name) && !known.has(name))));
    for (const object of strays) await this.#trying(objectPath(from, object), () => this.#place(objectPath(from, object), objectPath(to, object)));
    await this.#mirror(['uploads', 'tls'], true);
    // Le anteprime degli ultimi file no: si rifanno quando qualcuno le guarda, e guardare se ne manca qualcuna può durare minuti.
    await this.#mirror(['backups', 'lost'], false);
    for (const name of objectNames(to)) if (isId(name) && !known.has(name) && !strays.includes(name)) await rm(objectPath(to, name), { force: true });

    if (this.#held) await this.#place(join(from, 'nass.db'), arrived);
    return { files: items.length, bytes: sum(items), lost: this.#lost(items), is_calm: true };
  }

  /** Chiude il database di prima a tutti gli altri. */
  #lock(): void {
    const db = new DatabaseSync(this.#database, { timeout: 5000 });
    this.#held = db;
    // Riesce solo se nessun altro lo sta usando, e lascia un file solo, senza il suo diario.
    const mode = db.prepare('PRAGMA journal_mode = DELETE').get()?.['journal_mode'];
    if (mode !== 'delete') throw new Error('Il database di Mind è ancora in uso');
    db.exec('BEGIN EXCLUSIVE');
  }

  /** Il disco di prima si può solo leggere: allora non ci scrive nessuno. Si porta di là il database con il suo diario, e se ne fa un file solo lì. */
  async #closeThere(arrived: string): Promise<void> {
    const { from } = this.#plan;
    for (const suffix of ['', '-wal']) if (existsSync(join(from, `nass.db${suffix}`))) await this.#place(join(from, `nass.db${suffix}`), arrived + suffix);
    this.#database = arrived;
    this.#lock();
    this.release();
    this.#unread.delete(`${arrived}-wal`);
    this.#unread.set(arrived, (await digestOf(arrived))!);
  }

  /**
   * Il disco nuovo è completo, a parte ciò di cui si è già parlato? Allora diventa un archivio vero, e si prova che un server ci parta. Dice com'è il database, per
   * riconoscere più tardi se in quello di prima è cambiato qualcosa.
   */
  async complete(accepted: string[]): Promise<string> {
    const { to } = this.#plan;
    if (this.#unread.size) throw new Error('Non è stato riletto tutto');
    const arrived = join(to, 'arrivo', 'nass.db');
    const [here, there, health] = [this.#read(stateOf), peek(arrived, stateOf), peek(arrived, (db) => String(db.prepare('PRAGMA quick_check').get()!['quick_check']))];
    if (here !== there || health !== 'ok') throw new Error(`Il database arrivato non è quello di prima: ${here}, ${there}, ${health}`);
    const missing = this.#compare().lacking.filter(({ object }) => !accepted.includes(object));
    if (missing.length) throw new Error(`Mancano ${missing.length} contenuti`);
    await settle(arrived, join(to, 'nass.db'));
    rmdirSync(join(to, 'arrivo'));
    await syncDir(to);
    await tryOut(to, this.#plan.server_id);
    return there;
  }

  /** Lascia andare il database di prima. */
  release(): void {
    this.#held?.close();
    this.#held = null;
  }

  // ---------------------------------------------------------------- Come

  /** Finché è chiuso agli altri, il database si legge da dove lo si tiene chiuso. */
  #read<T>(read: (db: DatabaseSync) => T): T {
    try {
      return this.#held ? read(this.#held) : peek(this.#database, read);
    } catch (error) {
      // Un errore di SQLite non dice di quale file.
      throw Object.assign(error as object, { path: this.#database });
    }
  }

  /** L'elenco viene dal database e non dalla cartella: lì c'è anche ciò che sta ancora arrivando. */
  #compare(): { items: Item[]; lacking: Item[] } {
    const items = this.#read((db) => db.prepare('SELECT object, size, sha256 FROM files ORDER BY substr(object, -2), object').all() as unknown as Item[]);
    const lacking = items.filter(({ object, size, sha256 }) => {
      const path = objectPath(this.#plan.to, object);
      if (sizeOf(path) !== size) return true;
      // Arrivato in un'altra occasione: si vedrà, rileggendolo, se è davvero lui.
      if (!this.#sound.has(path)) this.#unread.set(path, sha256);
      return false;
    });
    return { items, lacking };
  }

  /** Copia ciò che manca, e dice che cosa ha provato a copiare. Dopo due volte un contenuto che non si legge si lascia perdere. */
  async #bring(items: Item[], lacking: Item[], report: Report): Promise<Item[]> {
    const total = sum(items);
    const ready = total - sum(lacking);
    const wanted = lacking.filter(({ object }) => (this.#failed.get(object) ?? 0) < 2);
    const losses = await bring(wanted, this.#plan.from, this.#plan.to, true, (_files, _ofFiles, bytes) => report(ready + bytes, total));
    const lost = new Set([...losses.missing, ...losses.damaged]);
    for (const { object, sha256 } of wanted) {
      if (lost.has(object)) this.#failed.set(object, (this.#failed.get(object) ?? 0) + 1);
      else this.#unread.set(objectPath(this.#plan.to, object), sha256);
    }
    return wanted;
  }

  #lost(items: Item[]): Copied['lost'] {
    const lost = items.filter(({ object, size }) => sizeOf(objectPath(this.#plan.to, object)) !== size);
    return this.#read((db) => {
      const labelOf = labels(db);
      return lost.map((item) => ({ ...item, label: labelOf(item.object) ?? item.object }));
    });
  }

  /** Copia un file e ne tiene a mente l'impronta. */
  async #place(source: string, target: string): Promise<void> {
    const info = await stat(source);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    const tmp = `${target}.${process.pid}.tmp`;
    const digest = await pour(source, tmp);
    await utimes(tmp, info.atime, info.mtime);
    await settle(tmp, target);
    this.#sound.delete(target);
    this.#unread.set(target, digest);
  }

  /** Come `#place`, per ciò che si può sempre rifare: non vale le attese che servono a un file di qualcuno. Al sicuro ci finisce prima di rileggere (job.ts). */
  async #sketch(source: string, target: string): Promise<void> {
    const info = await stat(source);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    const tmp = `${target}.${process.pid}.tmp`;
    await copyFile(source, tmp);
    await utimes(tmp, info.atime, info.mtime);
    await rename(tmp, target);
  }

  /** Tutto ciò che non è un file di qualcuno: anteprime, caricamenti a metà, certificato… `anew`: anche ciò che sembra già arrivato. */
  #mirror(folders: string[], anew: boolean, onPass: (size: number) => void = () => {}): Promise<void> {
    return this.#walk(folders, async (source, target, size, isThere) => {
      if (anew || !isThere) await (relative(this.#plan.from, source).startsWith('cache/') ? this.#sketch(source, target) : this.#place(source, target));
      onPass(size);
    });
  }

  /** Quanto pesano queste cartelle, e quanto ne manca di là. */
  async #weigh(folders: string[]): Promise<{ size: number; lacking: number }> {
    const all = { size: 0, lacking: 0 };
    await this.#walk(folders, async (_source, _target, size, isThere) => {
      all.size += size;
      if (!isThere) all.lacking += size;
    });
    return all;
  }

  /** Passa per tutti i file di certe cartelle, una alla volta: insieme sarebbero troppi da tenere a mente. */
  async #walk(folders: string[], visit: (source: string, target: string, size: number, isThere: boolean) => Promise<void>): Promise<void> {
    const { from, to } = this.#plan;
    for (const folder of folders) {
      const root = join(from, folder);
      if (!existsSync(root)) continue;
      // Senza il certificato andrebbero ricollegati tutti gli iPhone.
      const trying = folder === 'tls' ? (_path: string, work: () => Promise<void>): Promise<void> => work() : this.#trying;
      await trying(root, async () => {
        const entries = await readdir(root, { withFileTypes: true });
        const files = entries.filter((entry) => entry.isFile() && !/\.tmp|^copia\.(db|lock)/.test(entry.name));
        await inLanes(files, ({ name }) => {
          const [source, target] = [join(root, name), join(to, folder, name)];
          return trying(source, async () => {
            const [here, there] = [await stat(source), statSync(target, { throwIfNoEntry: false })];
            await visit(source, target, here.size, there?.size === here.size && Math.abs(there.mtimeMs - here.mtimeMs) < 2000);
          });
        });
        await this.#walk(entries.filter((entry) => entry.isDirectory()).map(({ name }) => join(folder, name)), visit);
      });
    }
  }

  /** Ciò che non è il file di qualcuno si porta se si può: intanto può essere stato eliminato, o il disco di prima lì non si legge più. */
  #trying = async (path: string, work: () => Promise<void>): Promise<void> => {
    try {
      await work();
    } catch (error) {
      if (!isUnreadable(error, path)) throw error;
      if (codeOf(error) !== 'ENOENT') console.error(error);
    }
  };

  async #checkRoom(lacking: Item[], more = 0): Promise<void> {
    sweep(this.#plan.to);
    const { bavail, bsize } = await statfs(this.#plan.to);
    const needed = lacking.reduce((total, { size }) => total + Math.ceil(size / bsize) * bsize, SPARE + more + 2 * (sizeOf(join(this.#plan.from, 'nass.db')) ?? 0));
    const room = bavail * bsize;
    if (needed > room) throw new Stop('no_space', { needed, room });
  }
}

function arrivingIn(folder: string): string | null {
  try {
    return String((JSON.parse(readFileSync(join(folder, ARRIVING), 'utf8')) as Record<string, unknown>)['server_id']);
  } catch {
    return null;
  }
}

async function write(path: string, value: object): Promise<void> {
  await writeFile(`${path}.tmp`, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await settle(`${path}.tmp`, path);
}

/** Accende un server sull'archivio nuovo, a porte chiuse: risponde solo a noi, e per un attimo. */
async function tryOut(dataDir: string, serverId: string): Promise<void> {
  const { createApp } = await import('../app.ts');
  const app = createApp(readConfig({ NASS_DATA_DIR: dataDir, NASS_SERVER_ID: serverId, NASS_HOST: '127.0.0.1', NASS_PORT: '0', NASS_LOG: 'warn' }));
  try {
    const { httpsPort } = await app.start();
    const text = await new Promise<string>((resolve, reject) => {
      const req = get({ host: '127.0.0.1', port: httpsPort, path: '/api/v1/info', rejectUnauthorized: false, agent: false, timeout: 30_000 }, (res) => {
        let body = '';
        res.setEncoding('utf8').on('data', (chunk: string) => (body += chunk)).on('end', () => resolve(body));
      });
      req.on('timeout', () => req.destroy(new Error('Il server di prova non risponde'))).on('error', reject);
    });
    if ((JSON.parse(text) as { server_id: string }).server_id !== serverId) throw new Error('Il server di prova ha un altro archivio');
  } catch (error) {
    throw new Stop('not_starting', {}, { cause: error });
  } finally {
    await app.close();
  }
}

/** Ciò che cambia ogni volta che qualcuno usa Mind. */
const stateOf = (db: DatabaseSync): string =>
  JSON.stringify(db.prepare('SELECT (SELECT count(*) FROM files) AS files, (SELECT count(*) FROM users) AS users, (SELECT max(seq) FROM changes) AS seq, (SELECT max(id) FROM activity) AS activity').get());

/** In questo archivio nessuno ha ancora messo nulla. */
export const isEmpty = (folder: string): boolean =>
  !objectNames(folder).length && !peek(join(folder, 'nass.db'), (db) => Number(db.prepare('SELECT (SELECT count(*) FROM files) + (SELECT count(*) FROM events) + (SELECT count(*) FROM playlists) AS n').get()!['n']));

/** L'archivio è questo: via i biglietti di quando non lo era ancora, o non lo era più. */
export async function settleIn(folder: string): Promise<void> {
  for (const name of [ARRIVING, MOVED]) await rm(join(folder, name), { force: true });
  await syncDir(folder);
}

/** L'archivio di prima resta dov'è, ma nessuno lo può più scambiare per buono. Si può ripetere. */
export async function retire({ from, to, server_id, job }: Plan, about: { moved_at: number; complete: boolean }, state: string): Promise<void> {
  const path = join(from, 'nass.db');
  // Già fatto, oppure il suo disco non c'è: allora si farà prima di eliminarlo.
  if (!existsSync(path)) return;
  const old = peek(path, (db) => ({ id: setting(db, 'server_id'), name: setting(db, 'server_name') || 'Mind', state: stateOf(db) }));
  if (old.id !== server_id || old.state !== state) throw new Error(`In ${from} qualcuno ha lavorato ancora, dopo lo spostamento: non lo tocco`);
  const { files } = JSON.parse(state) as { files: number };
  await write(join(from, MOVED), { nota: `I file di Mind sono stati spostati in ${to}. Questi sono quelli di prima: si eliminano dalla pagina «Dischi».`, job, to, server_id, server_name: old.name, files, ...about });
  for (const suffix of ['-wal', '-shm', '-journal', '']) if (existsSync(path + suffix)) await rename(path + suffix, join(from, `nass.db.spostato${suffix}`));
  await syncDir(from);
}

// ---------------------------------------------------------------- Rimettere ciò che si è perso, ed eliminare

/** Un contenuto che dal disco di prima non si legge più, preso dalla copia di sicurezza. Arriva già aperto: quella cartella la può leggere solo root. */
export async function fill(to: string, item: Item, source: number): Promise<boolean> {
  const target = objectPath(to, item.object);
  const tmp = `${target}.${process.pid}.tmp`;
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  if (drain(source, tmp) !== item.sha256) {
    rmSync(tmp, { force: true });
    return false;
  }
  await settle(tmp, target);
  return true;
}

/** Copia un file già aperto, dall'inizio. */
function drain(source: number, target: string): string {
  const digest = createHash('sha256');
  const file = openSync(target, 'w', 0o600);
  const bytes = Buffer.alloc(1 << 20);
  try {
    for (let at = 0; ; ) {
      const size = readSync(source, bytes, 0, bytes.length, at);
      if (!size) break;
      digest.update(bytes.subarray(0, size));
      writeSync(file, bytes, 0, size);
      at += size;
    }
  } finally {
    closeSync(file);
  }
  return digest.digest('hex');
}

/**
 * Prima di eliminare i file di prima: quelli che si usano adesso ci sono ancora tutti? Il disco nuovo può essersi rovinato, e quelli di prima sarebbero gli unici
 * rimasti. Se ne manca qualcuno lo si cerca due volte: intanto qualcun altro può averlo eliminato.
 */
export async function vouch(folder: string, server_id: string): Promise<void> {
  const trouble = await troubleIn(folder);
  if (trouble) throw new Stop('disk_errors', {}, { cause: trouble });
  const database = join(folder, 'nass.db');
  const owner = peek(database, (db) => setting(db, 'server_id'));
  if (owner !== server_id) throw new Error(`In ${folder} c'è l'archivio ${owner} e non ${server_id}`);
  const missing = (): Item[] => itemsIn(database).filter(({ object, size }) => sizeOf(objectPath(folder, object)) !== size);
  const lost = missing().length ? missing() : [];
  if (!lost.length) return;
  const names = peek(database, (db) => {
    const labelOf = labels(db);
    return lost.slice(0, 20).map(({ object }) => labelOf(object) ?? object);
  });
  throw new Stop('unreadable_files', { count: lost.length, names });
}

/** Elimina i file di Mind da una cartella che non è più, o non è ancora, il suo archivio. Solo ciò che ha scritto Mind: se c'è dell'altro, resta. */
export async function clean(folder: string, what: 'previous' | 'arriving', job: string, report: Report = () => {}): Promise<void> {
  const note = join(folder, what === 'previous' ? MOVED : ARRIVING);
  // Interrotto mentre lo si scriveva: non c'è ancora altro.
  await rm(`${note}.tmp`, { force: true });
  if (!existsSync(note)) {
    if (isBare(folder) || !existsSync(folder)) return;
    throw new Error(`In ${folder} manca il biglietto: non elimino nulla`);
  }
  const about = JSON.parse(readFileSync(note, 'utf8')) as Record<string, unknown>;
  // Un archivio vivo non ha biglietti; se però c'è anche un nass.db, qualcuno ci ha rimesso mano.
  if (existsSync(join(folder, 'nass.db')) && what === 'previous') throw new Error(`In ${folder} c'è un archivio in uso: non elimino nulla`);
  if (what === 'previous' && (about['job'] !== job || about['complete'] !== true)) throw new Error(`Il biglietto in ${folder} è di un altro spostamento: non elimino nulla`);
  // Il database per primo: un'eliminazione a metà non deve lasciare un archivio che sembra buono.
  for (const name of ['nass.db', 'nass.db.spostato']) for (const suffix of ['', '-wal', '-shm', '-journal']) await rm(join(folder, name + suffix), { force: true });
  await syncDir(folder);
  const objects = objectNames(folder).map((name) => join(folder, 'objects', name.slice(24, 26), name));
  const total = objects.reduce((all, path) => all + (sizeOf(path) ?? 0), 0);
  let done = 0;
  for (const path of objects) {
    const size = sizeOf(path) ?? 0;
    await rm(path, { force: true });
    report((done += size), total);
  }
  for (const name of ['objects', 'uploads', 'cache', 'backups', 'lost', 'tls', 'arrivo']) await rm(join(folder, name), { recursive: true, force: true });
  await rm(note, { force: true });
  await syncDir(folder);
}

// ---------------------------------------------------------------- Di chi è un archivio

/** Legge da un database già aperto da altri chi è il suo server. Lo si copia prima in `folder`, che nasce e muore qui: SQLite non sa partire da un file già aperto. */
export function identify(folder: string, database: number, log: number | null): Record<string, unknown> {
  mkdirSync(folder, { mode: 0o700 });
  try {
    drain(database, join(folder, 'nass.db'));
    if (log !== null) drain(log, join(folder, 'nass.db-wal'));
    const db = new DatabaseSync(join(folder, 'nass.db'));
    try {
      const last = db.prepare('SELECT max(at) AS at FROM activity').get()?.['at'];
      return {
        server_id: setting(db, 'server_id').slice(0, 100),
        server_name: (setting(db, 'server_name') || 'Mind').slice(0, 100),
        files: Number(db.prepare('SELECT count(*) AS n FROM files').get()!['n']),
        at: last === null || last === undefined ? null : Number(last),
        is_newer: Number(db.prepare('PRAGMA user_version').get()!['user_version']) > SCHEMA_VERSION,
      };
    } finally {
      db.close();
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- Il processo

/** Una richiesta per riga, una risposta per riga; in mezzo, a che punto è. */
export type Answer = { done: number; total: number } | Outcome;
export type Outcome = { result: unknown } | { stop: { code: string; [detail: string]: unknown } } | { error: { code: string; message: string; from: boolean } };

/** Ciò che dice SQLite, con le parole di un disco: si può solo leggere, dà errore, è pieno; un database rovinato vuol dire un disco che non conserva ciò che riceve. */
const TROUBLES: Record<number, string> = { 8: 'EROFS', 10: 'EIO', 11: 'EIO', 13: 'ENOSPC', 26: 'EIO' };

/** Fa un passo per volta, e dice com'è andato. */
export class Steps {
  readonly #report: Report;
  #mover: Mover | null = null;
  /** La cartella da cui si copia: un errore lì non è colpa del disco nuovo. */
  #source: string | null = null;

  constructor(report: Report) {
    this.#report = report;
  }

  async answer(step: string, args: any): Promise<Outcome> {
    try {
      return { result: (await this.#run(step, args)) ?? null };
    } catch (error) {
      if (error instanceof Stop) {
        if (error.cause) console.error(error.cause);
        return { stop: error.reason };
      }
      console.error(error);
      const { path = '', message } = error as NodeJS.ErrnoException;
      return { error: { code: TROUBLES[sqliteCode(error)] ?? codeOf(error), message, from: this.#source !== null && path.startsWith(`${this.#source}/`) } };
    }
  }

  release(): void {
    this.#mover?.release();
  }

  async #run(step: string, args: any): Promise<unknown> {
    switch (step) {
      case 'begin':
        this.#source = args.from;
        return (this.#mover = new Mover(args)).begin();
      case 'copy': return this.#mover!.copy(this.#report);
      case 'check': return this.#mover!.check(this.#report);
      case 'close': return this.#mover!.close(this.#report);
      case 'complete': return this.#mover!.complete(args.accepted);
      case 'settle': return settleIn(args.folder);
      case 'retire': return retire(args.plan, args.about, args.state);
      case 'try': return tryOut(args.folder, args.server_id);
      case 'empty': return isEmpty(args.folder);
      case 'vouch': return vouch(args.folder, args.server_id);
      case 'clean': return clean(args.folder, args.what, args.job, this.#report);
      case 'fill': return fill(args.to, args.item, args.source);
      default: throw new Error(`Non conosco ${step}`);
    }
  }
}

async function serve(): Promise<void> {
  const say = (answer: Answer): void => void process.stdout.write(`${JSON.stringify(answer)}\n`);
  let last = 0;
  const steps = new Steps((done, total) => {
    if (performance.now() - last < 500) return;
    last = performance.now();
    say({ done, total });
  });
  for await (const line of createInterface({ input: process.stdin })) {
    const { step, args } = JSON.parse(line) as { step: string; args: object };
    say(await steps.answer(step, args));
  }
}

if (import.meta.main) {
  process.umask(0o077);
  const [, , step, folder, log] = process.argv;
  if (step === 'identify') process.stdout.write(JSON.stringify(identify(folder!, 3, log === 'log' ? 4 : null)));
  else await serve();
}
