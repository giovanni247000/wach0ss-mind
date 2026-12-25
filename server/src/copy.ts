import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hold, wasPulled, type Anchor } from './anchor.ts';
import {
  asOwner, bring, bringIdentity, checkSpace, clear, contentOf, counter, DAMAGED, digestOf, explained, inLanes, isBare, isServed, itemsIn, MARKER, objectNames, objectPath, peek, pour, Refusal, renamed, setting, settle, sizeOf, sweep,
  snapshot, type Item, type Losses, type Progress,
} from './backup.ts';
import type { Copy } from './copy-state.ts';
import { codeOf, DAMAGE, isBroken, isDiskFull } from './core/errors.ts';
import { isId } from './core/ids.ts';
import { isGone, nearest, unplugged } from './disks.ts';

// `nass copia`: l'archivio intero in un'altra cartella, meglio se su un altro disco, a server acceso. Per rimetterla c'è `nass ripristina` (backup.ts).

/** Dice di chi è la copia, a questo programma e a chi ritrova il disco tra dieci anni. */
interface Marker {
  server_id: string;
  server_name: string;
  /** Null finché la prima copia non è finita. */
  finished_at: number | null;
  /** Quando si è riletta tutta dal disco, la prima volta. Quelle cominciate con la versione 1.0.0 non ce l'hanno. */
  checked_at?: number;
  files: number;
  bytes: number;
}

export interface CopyOptions {
  now?: () => number;
  /** Accetta che l'archivio abbia perso più di metà di ciò che la copia contiene. */
  force?: boolean;
  /** Da qui in poi è certo che nessun altro sta copiando. */
  onStart?: () => void;
  /** Dopo la prima copia si rilegge tutto, e i numeri di `progress` ricominciano da zero. */
  onStep?: (step: Copy['step']) => void;
  progress?: Progress;
}

export interface Copied extends Losses {
  files: number;
  bytes: number;
  added: number;
  addedBytes: number;
  removed: number;
}

const number = new Intl.NumberFormat('it');
const sum = (sizes: Iterable<number>): number => [...sizes].reduce((total, size) => total + size, 0);

/**
 * Copia l'archivio in un'altra cartella. Una copia interrotta si riprende: ciò che è già arrivato non si ricopia, e finché quella nuova non è completa resta
 * valida quella di prima.
 */
export async function copyArchive(dataDir: string, folder: string, options: CopyOptions = {}): Promise<Copied> {
  const unlock = asOwner(dataDir, () => lock(dataDir));
  const hold = new Hold();
  let to: Anchor | null = null;
  try {
    options.onStart?.();
    hold.add(realpathSync(dataDir), () => new Refusal(`Il disco dei file di Mind, in ${dataDir}, si è staccato. Ricollegalo e ripeti il comando: riprendo da dove ero arrivato.`));
    const identity = asOwner(dataDir, () => peek(join(dataDir, 'nass.db'), (db) => ({ server_id: setting(db, 'server_id'), server_name: setting(db, 'server_name') || 'Mind' })));
    let marker = claim(folder, dataDir, identity);
    to = hold.add(nearest(folder), () => pulled(folder));
    // Il disco può essersi staccato proprio adesso: quella appena aperta sarebbe una cartella del sistema.
    checkPlugged(folder);
    if (!marker) await writeMarker(to.path, (marker = { ...identity, finished_at: null, files: 0, bytes: 0 }));
    return await fill({ dataDir, folder, to, hold }, { ...marker, ...identity }, options);
  } catch (error) {
    throw await told(error, { dataDir, folder, to, hold });
  } finally {
    hold.close();
    unlock();
  }
}

/** Da dove a dove si copia. */
interface Ends {
  dataDir: string;
  /** Come la chiama chi ha dato il comando, e la stessa cartella tenuta aperta. */
  folder: string;
  to: Anchor;
  /** Tutte e due. */
  hold: Hold;
}

interface Way extends Ends {
  /** I contenuti che c'erano già: chi amministra può accettare di perderli, e allora non si contano. */
  held: string[];
  /** Quelli arrivati questa volta, e quanto sono grandi. */
  arrived: Map<string, number>;
  progress: Progress;
}

/** Tutto ciò che c'è in Mind in un certo istante, arrivato nella copia a parte `losses`. */
interface Taken {
  items: Item[];
  /** L'impronta del database. */
  digest: string;
  losses: Losses;
}

/** Fa arrivare nella copia ciò che manca, e toglie ciò che in Mind non c'è più. */
async function fill(ends: Ends, marker: Marker, { now = Date.now, force = false, onStep = () => {}, progress = () => {} }: CopyOptions): Promise<Copied> {
  const { folder, to, hold } = ends;
  const way: Way = {
    ...ends, held: force ? [] : objectNames(to.path).filter(isId), arrived: new Map(),
    progress(...numbers) {
      hold.check();
      progress(...numbers);
    },
  };
  const isFirst = marker.finished_at === null;
  let taken = await gather(way);
  for (let failures = 0; isFirst; ) {
    onStep('check');
    const wrong = await reread(way, taken);
    if (!wrong) break;
    // Una volta può essere stato il cavo. Due di seguito no: e di una copia che non si rilegge non ci si può fidare.
    if (++failures === 2) {
      throw new Refusal(`Il disco di ${folder} non conserva ciò che riceve: ${number.format(wrong)} file sono arrivati rovinati per la seconda volta. Per le copie serve un altro disco.`, { reason: { code: 'disk_errors' } });
    }
    onStep('copy');
    taken = await gather(way);
  }
  const { items, losses } = taken;
  const [files, bytes, finished_at] = [items.length, sum(items.map(({ size }) => size)), now()];
  await writeMarker(to.path, { ...marker, finished_at, ...(isFirst ? { checked_at: finished_at } : {}), files, bytes });
  // Da qui la copia nuova è completa, e ciò che serviva solo a quella di prima si può togliere.
  return { ...losses, files, bytes, added: way.arrived.size, addedBytes: sum(way.arrived.values()), removed: await tidy(to.path, new Set(items.map(({ object }) => object))) };
}

/** Porta nella copia ciò che le manca. Se intanto l'archivio cambia si ricomincia, e ciò che è già arrivato resta. */
async function gather(way: Way): Promise<Taken> {
  const { dataDir, folder, to, hold, arrived } = way;
  for (let tries = 0; tries < 5; tries++) {
    const { items, digest } = await prepare(way);
    const lacking = lackingIn(to.path, items);
    const losses = await bring(lacking, dataDir, to.path, true, way.progress).catch(async (error: unknown) => {
      // Lo spazio c'era, e intanto l'ha preso qualcun altro: quanto ne serve ancora lo dice lo stesso controllo.
      if (isDiskFull(error)) await checkSpace(to.path, lackingIn(to.path, items).map((item) => item.size), folder);
      throw error;
    });
    const lost = lostIn(losses);
    for (const { object, size } of lacking) if (!lost.has(object)) arrived.set(object, size);
    if (losses.missing.length) await hold.doubt();
    // Ciò che è stato eliminato o sostituito dopo l'istantanea non c'è più: se ne fa un'altra, e questa volta manca pochissimo.
    if (losses.missing.length && asOwner(dataDir, () => hasMoved(dataDir, losses.missing))) continue;
    await bringIdentity(dataDir, to.path, (work) => asOwner(dataDir, work));
    hold.check();
    await settle(join(to.path, 'nass.db.tmp'), join(to.path, 'nass.db'));
    return { items, digest, losses };
  }
  throw new Refusal('Nel server si stanno eliminando molti file proprio adesso. La copia di prima è ancora valida: riprova tra qualche minuto.');
}

const lostIn = ({ missing, damaged }: Losses): Set<string> => new Set([...missing, ...damaged]);

/** Il database com'è adesso, già al sicuro nella copia ma non ancora con il suo nome: è il primo a partire e l'ultimo a prenderlo, perché parla solo di contenuti che ci sono già. */
async function prepare({ dataDir, folder, to, held }: Way): Promise<Omit<Taken, 'losses'>> {
  const { path, items, drop } = asOwner(dataDir, () => draw(dataDir));
  try {
    checkRemoved(held, items);
    sweep(to.path);
    await checkSpace(to.path, [sizeOf(path)!, ...lackingIn(to.path, items).map((item) => item.size)], folder);
    return { items, digest: await pour(path, join(to.path, 'nass.db.tmp')) };
  } finally {
    asOwner(dataDir, drop);
  }
}

const lackingIn = (folder: string, items: Item[]): Item[] => items.filter((item) => sizeOf(objectPath(folder, item.object)) !== item.size);

/** Un archivio svuotato per errore, o da qualcuno, non deve svuotare anche la copia. */
function checkRemoved(held: string[], items: Item[]): void {
  const wanted = new Set(items.map(({ object }) => object));
  const removed = held.filter((name) => !wanted.has(name)).length;
  if (removed < 20 || removed <= held.length / 2) return;
  throw new Refusal(
    `Nell'archivio mancano ${number.format(removed)} dei ${number.format(held.length)} file che la copia contiene. Non la tocco: potrebbe essere l'unica rimasta. `
      + 'Se li hai eliminati tu, ripeti il comando aggiungendo --conferma.',
    { reason: { code: 'many_removed', removed, of: held.length } },
  );
}

/**
 * Un'istantanea del database, e i file di cui parla. Sta accanto all'archivio; se quel disco è pieno, o si può solo leggere, in una cartella provvisoria del
 * sistema: è proprio allora che una copia serve di più.
 */
function draw(dataDir: string): Draft {
  const attempts = [() => draftIn(dataDir, join(dataDir, 'backups'), false), ...[tmpdir(), '/dev/shm'].map((place) => () => draftIn(dataDir, mkdtempSync(join(place, 'nass-copia-')), true))];
  let trouble: unknown;
  for (const attempt of attempts) {
    try {
      return attempt();
    } catch (error) {
      // Il database è occupato, o rovinato: altrove non andrebbe meglio.
      if (isBusy(error) || isBroken(error)) throw error;
      trouble ??= error;
    }
  }
  throw trouble;
}

interface Draft {
  path: string;
  items: Item[];
  drop: () => void;
}

/** `isPassing`: la cartella è provvisoria, e se ne va insieme all'istantanea. */
function draftIn(dataDir: string, folder: string, isPassing: boolean): Draft {
  const path = join(folder, 'copia.db');
  const drop = (): void => {
    try {
      clear(path);
      if (isPassing) rmdirSync(folder);
    } catch {
      // Su un disco che si può solo leggere non si toglie nulla. Altrove lo toglierà la prossima copia.
    }
  };
  try {
    snapshot(join(dataDir, 'nass.db'), path);
    return { path, items: itemsIn(path), drop };
  } catch (error) {
    drop();
    throw error;
  }
}

const isBusy = (error: unknown): boolean => ((error as { errcode?: number }).errcode ?? 0) % 256 === 5;

/** Una copia per volta. Il blocco appartiene al processo: se si interrompe sparisce con lui, e non resta nulla da sbloccare a mano. */
function lock(dataDir: string): () => void {
  let db: DatabaseSync | null = null;
  const unlock = (): void => db?.close();
  try {
    mkdirSync(join(dataDir, 'backups'), { recursive: true, mode: 0o700 });
    db = new DatabaseSync(join(dataDir, 'backups', 'copia.lock'), { timeout: 0 });
    db.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    // Se nell'archivio non si può scrivere si copia lo stesso: chi usa il comando `nass` ha comunque un turno solo per tutti i lavori.
    if (!isBusy(error)) return unlock;
    unlock();
    throw new Refusal("C'è già una copia in corso: aspetta che finisca.");
  }
  return unlock;
}

// ---------------------------------------------------------------- La cartella della copia

function checkPlugged(folder: string): void {
  const reason = unplugged(folder);
  if (reason) throw new Refusal(reason, { reason: { code: 'unplugged' } });
}

const pulled = (folder: string): Refusal =>
  new Refusal(`Il disco della copia in ${folder} si è staccato. Ricollegalo e ripeti il comando: riprendo da dove ero arrivato.`, { reason: { code: 'unplugged' } });

/** Riprovare non serve: ci vuole un'altra cartella. */
const TAKEN = { reason: { code: 'taken' } };

/** La cartella di arrivo dev'essere vuota, o una copia di questo stesso archivio. Tutto il resto non si tocca. Null se la copia comincia adesso. */
function claim(folder: string, dataDir: string, identity: Pick<Marker, 'server_id' | 'server_name'>): Marker | null {
  checkPlugged(folder);
  if (`${nearest(folder)}${sep}`.startsWith(`${realpathSync(dataDir)}${sep}`)) throw new Refusal('La copia non può stare nella stessa cartella dei dati: scegline una su un altro disco.');
  const marker = readMarker(folder);
  if (marker && isServed(join(folder, 'nass.db'))) throw new Refusal(`Un server ha lavorato sulla copia in ${folder}, che ora può contenere cose sue. Scegli un'altra cartella.`, TAKEN);
  if (marker?.server_id === identity.server_id) {
    checkLinks(folder);
    return marker;
  }
  if (marker) throw new Refusal(`In ${folder} c'è la copia di un altro server, «${marker.server_name}». Scegli un'altra cartella.`, TAKEN);
  if (!isBare(folder)) throw new Refusal(`In ${folder} c'è già dell'altro. La copia vuole una cartella tutta sua, per esempio ${join(folder, 'nass')}.`, TAKEN);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  return null;
}

/** Le cartelle di una copia sono cartelle. Un disco va in giro: chi al loro posto ci ha messo dei collegamenti farebbe scrivere root dove vuole lui. */
function checkLinks(folder: string): void {
  const isLink = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
  const objects = join(folder, 'objects');
  const inside = existsSync(objects) && !isLink(objects) ? readdirSync(objects).map((name) => join(objects, name)) : [];
  const link = [objects, join(folder, 'tls'), ...inside].find(isLink);
  if (link) throw new Refusal(`${link} dovrebbe essere una cartella, ed è un collegamento: qualcuno ha cambiato questa copia. Scegli un'altra cartella.`, TAKEN);
}

function readMarker(folder: string): Marker | null {
  const path = join(folder, MARKER);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(contentOf(path).toString()) as Marker;
  } catch (error) {
    throw new Refusal(`${path} non si legge, e senza non so di chi è quella copia. Scegli un'altra cartella.`, { ...TAKEN, cause: error });
  }
}

async function writeMarker(folder: string, marker: Marker): Promise<void> {
  const nota = 'Copia di sicurezza di Mind. Per usarla: nass ripristina <questa cartella>. Non rinominare e non spostare i file che contiene.';
  const tmp = join(folder, `${MARKER}.tmp`);
  // Nuovo ogni volta: se lì c'è già qualcosa, anche un collegamento, si toglie e non ci si scrive dentro.
  await rm(tmp, { force: true });
  await writeFile(tmp, `${JSON.stringify(Object.assign({ nota }, marker, { nota }), null, 2)}\n`, { flag: 'wx' });
  await settle(tmp, join(folder, MARKER));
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

// ---------------------------------------------------------------- Rileggere

/**
 * Rilegge dal disco tutto ciò che la copia contiene, e toglie ciò che non è come dovrebbe. Dice quanto ne ha trovato. Un disco guasto, o che dichiara più
 * spazio di quanto ne ha, accetta tutto senza un errore: lo si scopre solo così.
 */
async function reread({ to: { path: folder }, progress }: Way, { items: all, digest: database, losses }: Taken): Promise<number> {
  forgetReads();
  const lost = lostIn(losses);
  const items = all.filter(({ object }) => !lost.has(object));
  let wrong = 0;
  const check = async (path: string, sha256: string, onChunk?: (bytes: number) => void): Promise<void> => {
    if ((await digestOf(path, onChunk)) === sha256) return;
    wrong++;
    await rm(path, { force: true });
  };
  const count = counter(items, progress);
  await inLanes(items, async ({ object, size, sha256 }) => {
    const one = count(size);
    await check(objectPath(folder, object), sha256, one.pass);
    one.end();
  });
  await check(join(folder, 'nass.db'), database);
  return wrong;
}

/** Il computer ricorda ciò che ha appena scritto, e senza questo rileggerebbe la sua memoria al posto del disco. */
function forgetReads(): void {
  try {
    writeFileSync('/proc/sys/vm/drop_caches', '1');
  } catch {
    // Lo può chiedere solo root: gli altri rileggono dal disco ciò che in memoria non ci sta.
  }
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

// ---------------------------------------------------------------- Che cosa è andato storto

/** Gli errori che dà un disco appena staccato, prima che il sistema se ne accorga. SQLite dice che il database è rovinato. */
const PULLED = [...DAMAGE, 'EROFS', 'ENOENT', 'ENOTDIR', 'ENODEV', 'ENXIO', 'ESHUTDOWN', 'ERR_SQLITE_ERROR'];

/** L'errore, detto a chi ha chiesto la copia: di quale dei due dischi parla, e se c'è ancora. */
async function told(error: unknown, { dataDir, folder, to, hold }: Omit<Ends, 'to'> & { to: Anchor | null }): Promise<unknown> {
  if (error instanceof Refusal) return error;
  const { path = '' } = error as NodeJS.ErrnoException;
  if (PULLED.includes(codeOf(error))) {
    const gone = await hold.doubt().catch((why: unknown) => why);
    if (gone) return gone;
  }
  if (path.startsWith(join(dataDir, sep))) {
    // Il motivo che si dà alla pagina parla del disco delle copie: qui non è lui che non va.
    const about = explained(error, dataDir);
    return about instanceof Refusal ? new Refusal(about.message, { cause: error }) : error;
  }
  // Non si è nemmeno riusciti ad aprirla.
  if (!to && PULLED.includes(codeOf(error)) && (await wasPulled(() => isGone(folder)))) return pulled(folder);
  return explained(renamed(error, to, folder), folder);
}
