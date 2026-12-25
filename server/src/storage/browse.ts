import { constants, existsSync, lstatSync, readFileSync } from 'node:fs';
import { lstat, open, opendir, readdir, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { codeOf, DAMAGE } from '../core/errors.ts';
import { CHUNK, PAGE, Stop, type Chunk, type Folder } from './protocol.ts';

// Guardare dentro un disco di altri, come root, senza che un suo collegamento porti fuori. Si cammina una cartella alla volta tenendo aperta quella in cui si
// è: se intanto qualcuno al suo posto mette un collegamento, si resta dove si era.

const FOLDER = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
// Aprire un canale o un dispositivo potrebbe aspettare per sempre.
const FILE = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/** Una cartella aperta. `path` vale quanto un percorso normale, ma non dipende più da come si chiamano le cartelle che le stanno sopra. */
export interface Open {
  handle: FileHandle;
  path: string;
}

/** Linux dà un percorso anche a ciò che è già aperto; sul Mac, dove si fanno solo prove, si usa quello di partenza. */
const pathOf = (handle: FileHandle, plain: string): string => (existsSync('/proc/self/fd') ? `/proc/self/fd/${handle.fd}` : plain);

/** Apre una cartella del disco collegato in `point`, e la chiude quando `work` ha finito. */
export async function within<T>(point: string, path: string[], work: (folder: Open) => Promise<T>): Promise<T> {
  let at: Open | null = null;
  try {
    let handle = await open(point, FOLDER);
    at = { handle, path: pathOf(handle, point) };
    const home = mountOf(handle);
    for (const name of checked(path)) {
      if (await isBarred(at, name)) throw new Stop('gone');
      const next = await open(join(at.path, name), FOLDER);
      const plain = join(at.path, name);
      await at.handle.close();
      at = { handle: next, path: pathOf(next, plain) };
      // Dentro un disco se ne può collegare un altro: quello non è ciò che si è chiesto.
      if (mountOf(next) !== home) throw new Stop('gone');
      handle = next;
    }
    return await work(at);
  } catch (error) {
    throw told(error);
  } finally {
    await at?.handle.close();
  }
}

/** Il numero del mount su cui sta un file aperto. `st_dev` non va bene: in btrfs cambia da una cartella all'altra. */
function mountOf(handle: FileHandle): string {
  const path = `/proc/self/fdinfo/${handle.fd}`;
  return existsSync(path) ? (/^mnt_id:\s*(\d+)$/m.exec(readFileSync(path, 'utf8'))?.[1] ?? '') : '';
}

/** Un percorso arriva da fuori: dev'essere fatto di nomi, e non di altri percorsi. */
function checked(path: string[]): string[] {
  const isName = (name: unknown): boolean => typeof name === 'string' && name !== '.' && name !== '..' && !/[/\0]/.test(name) && name.length > 0 && Buffer.byteLength(name) <= 255;
  if (!Array.isArray(path) || path.length > 64 || !path.every(isName)) throw new Stop('gone');
  return path;
}

/** Le cartelle di Mind su un disco che contiene anche altro: se un nome c'è già, il prossimo. */
export const NAMES = { archive: 'nass', backup: 'copia-mind' } as const;
const namesFor = (use: keyof typeof NAMES): string[] => [NAMES[use], ...Array.from({ length: 98 }, (_, i) => `${NAMES[use]}-${i + 2}`)];

/** Il primo nome che su quel disco non usa ancora nessuno. */
export const freeName = (point: string, use: keyof typeof NAMES): Promise<string | undefined> =>
  within(point, [], async ({ path }) => namesFor(use).find((name) => !lstatSync(join(path, name), { throwIfNoEntry: false })));

/** La cartella in cui un disco ha già qualcosa di Mind: la prima che va bene a `isIt`. */
export async function firstOf(point: string, use: keyof typeof NAMES, isIt: (folder: Open) => Promise<boolean>): Promise<string | undefined> {
  for (const name of namesFor(use)) if (await within(point, [name], isIt).catch(() => false)) return name;
  return undefined;
}

/** Gli errori di un disco, detti con i codici che si sanno raccontare. */
export function told(error: unknown): unknown {
  const { code = '' } = error as NodeJS.ErrnoException;
  if (['ENOENT', 'ENOTDIR', 'ELOOP', 'ESTALE', 'ENXIO'].includes(code)) return new Stop('gone', {}, { cause: error });
  return [...DAMAGE, 'ENOTCONN', 'EINVAL', 'ENODEV'].includes(codeOf(error)) ? new Stop('unreadable', {}, { cause: error }) : error;
}

/** Ciò che i sistemi mettono da soli in ogni disco. */
export const isMade = (name: string): boolean =>
  /^(system volume information|\$recycle\.bin|recycler|recycled|desktop\.ini|thumbs\.db|indexervolumeguid|wpsettings\.dat|\.(trash(es|-.*)?|spotlight-v100|fseventsd|temporaryitems|documentrevisions-v100|ds_store|_.*))$/i.test(name);
/** Dove finisce ciò che ritrova chi ripara un disco. Di solito è vuota. */
export const isFound = (name: string): boolean => /^(lost\+found|found\.\d{3})$/i.test(name);
/** Ciò che non si mostra: le cose dei sistemi, e quelle che chi usa il disco ha scelto di non vedere. */
export const isJunk = (name: string): boolean => name.startsWith('.') || isMade(name) || isFound(name);

/** Ciò che Mind scrive nella sua cartella, e i biglietti che la fanno riconoscere. Quei contenuti sono anche i file privati di tutti: da qui non si guardano. */
const isMinds = (name: string): boolean => /^(nass\.db.*|copia\.(json|db|lock)|spostato\.json|in-arrivo\.json|objects|uploads|cache|backups|lost|tls|arrivo)$/.test(name);
const SIGNS = ['nass.db', 'nass.db.spostato', 'copia.json', 'spostato.json', 'in-arrivo.json'];
export const holds = (folder: Open, name: string): Promise<boolean> => lstat(join(folder.path, name)).then(() => true, () => false);
async function holdsMind(folder: Open): Promise<boolean> {
  for (const name of SIGNS) if (await holds(folder, name)) return true;
  return false;
}

/** Accanto a quei biglietti si apre solo ciò che si vede nell'elenco. exFAT e FAT32 non distinguono le maiuscole: «OBJECTS» aprirebbe «objects». */
const isBarred = async (folder: Open, name: string): Promise<boolean> => (await holdsMind(folder)) && (isMinds(name) || !(await readdir(folder.path)).includes(name));

export interface Named {
  name: string;
  isFolder: boolean;
}

/** Quante sono, e i nomi delle prime. */
export interface Some {
  names: string[];
  count: number;
}

export interface Listed {
  names: Named[];
  /** Quelle che chi usa il disco ha scelto di non vedere, o che ha ritrovato chi l'ha riparato. */
  hidden: Some;
  /** Quelle dei sistemi: un Mac ne lascia una accanto a ogni file. */
  made: Some;
  /** Quelle con un nome che Node cambierebbe leggendolo, e che poi non ritroverebbe; o che sono troppe. */
  skipped: number;
  mind: boolean;
}

/** Quante voci di una cartella si tengono, e quante lettere in tutto: chi le legge ha 64 MB. */
const MOST = 200_000;
const LETTERS = 14e6;
/** Di quelle che non si mostrano basta sapere quante sono. */
const FEW = 1000;

const order = new Intl.Collator('it', { numeric: true });

/** Le voci di una cartella, prima le cartelle. */
export async function namesIn(folder: Open): Promise<Listed> {
  // Due elenchi lunghi insieme potrebbero non starci.
  last = null;
  const names: Named[] = [];
  const [hidden, made]: [Some, Some] = [{ names: [], count: 0 }, { names: [], count: 0 }];
  const mind = await holdsMind(folder);
  let [skipped, letters] = [0, 0];
  // Una alla volta, e non tutte insieme: una telecamera ne può lasciare centinaia di migliaia.
  for await (const entry of await opendir(folder.path, { encoding: 'buffer' as BufferEncoding, bufferSize: 1000 })) {
    const bytes = entry.name as unknown as Buffer;
    const name = bytes.toString();
    // I collegamenti portano altrove, e il resto non sono file.
    if ((mind && isMinds(name)) || !(entry.isFile() || entry.isDirectory())) continue;
    if (isJunk(name)) {
      const kind = isMade(name) ? made : hidden;
      if (kind.count++ < FEW) kind.names.push(name);
    } else if (names.length < MOST && letters < LETTERS && Buffer.from(name).equals(bytes)) {
      names.push({ name, isFolder: entry.isDirectory() });
      letters += name.length;
    } else skipped++;
  }
  names.sort((a, b) => Number(b.isFolder) - Number(a.isFolder) || order.compare(a.name, b.name));
  return { names, hidden, made, skipped, mind };
}

/** L'ultima cartella elencata solo in parte: chi la scorre torna subito a chiedere il resto, e rileggerla e riordinarla a ogni pagina costerebbe troppo. */
let last: { key: string; list: Listed } | null = null;

export const listFolder = (point: string, path: string[], from = 0): Promise<Folder> =>
  within(point, path, async (folder) => {
    const start = Number.isSafeInteger(from) && from > 0 ? from : 0;
    const { dev, ino, mtimeMs } = await folder.handle.stat();
    const key = JSON.stringify([point, path, dev, ino, mtimeMs]);
    const list = start && last?.key === key ? last.list : await namesIn(folder);
    const { names, hidden, skipped, mind } = list;
    const entries: Folder['entries'] = [];
    for (const { name, isFolder } of names.slice(start, start + PAGE)) {
      // Intanto qualcuno può averlo tolto. Se invece è il disco a non saper dire com'è, si vede lo stesso: chi proverà a leggerlo saprà che è rovinato.
      const info = await lstat(join(folder.path, name)).catch((error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? null : { size: 0, mtimeMs: 0 }));
      if (info) entries.push({ name, kind: isFolder ? 'folder' : 'file', size: isFolder ? 0 : info.size, modified_at: Math.round(info.mtimeMs) });
    }
    const next = names.length > start + PAGE ? start + PAGE : null;
    last = next === null ? null : { key, list };
    return { entries, next, skipped, hidden: hidden.count - hidden.names.filter(isFound).length, mind };
  });

/** Un pezzo di file. Si legge tutto prima di rispondere: a metà non ci sarebbe più modo di dire che il disco non ce la fa. */
export async function readPiece(point: string, path: string[], offset: number, length: number): Promise<{ chunk: Chunk; bytes: Buffer }> {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1 || length > CHUNK) throw new Stop('gone');
  return within(point, path.slice(0, -1), async (folder) => {
    const [name = ''] = checked(path.slice(-1));
    if (await isBarred(folder, name)) throw new Stop('gone');
    const file = await open(join(folder.path, name), FILE);
    try {
      const info = await file.stat();
      if (!info.isFile()) throw new Stop('gone');
      const bytes = Buffer.alloc(Math.min(length, Math.max(0, info.size - offset)));
      let size = 0;
      while (size < bytes.length) {
        const { bytesRead } = await file.read(bytes, size, bytes.length - size, offset + size);
        if (!bytesRead) break;
        size += bytesRead;
      }
      return { chunk: { size, total: info.size, modified_at: Math.round(info.mtimeMs) }, bytes: bytes.subarray(0, size) };
    } finally {
      await file.close();
    }
  });
}
