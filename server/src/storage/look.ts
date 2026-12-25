import { constants } from 'node:fs';
import { open, readdir, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { isId } from '../core/ids.ts';
import { firstOf, holds, isFound, namesIn, within, type Named, type Open, type Some } from './browse.ts';
import { textOf, type Computer } from './computer.ts';
import type { Doors } from './doors.ts';
import { isReadable } from './formats.ts';
import type { Found, Slice } from './list.ts';
import { Stop, type Contents, type MindData } from './protocol.ts';

// Che cosa c'è in un disco, prima di decidere che cosa farne: qualche nome, un sistema operativo, dei file di Mind. Chi lo cancella deve sapere che cosa perde.

/** Ciò che si è visto in un disco, e lo spazio di ogni sua parte. */
export interface Seen {
  /** null se il disco serve ad altro: di quello si guarda solo quanto spazio ha. */
  contents: Contents | null;
  room: Record<string, { used: number; free: number }>;
  /** Questo computer si accende da qui, anche se poi il sistema sta su un altro disco. */
  boots: boolean;
}

/** Quanto può essere grande il database di un archivio per leggerne il nome. */
const MOST = 2e9;
/** Oltre quanto non si comincia a leggerne altri: su un disco possono essercene tanti, e gli altri dischi aspettano. */
const PATIENCE = 60_000;
/** Ogni formato si tiene un po' di spazio per sé, il 2% al massimo: oltre, qualcuno ci ha messo qualcosa. */
const OWN = 0.05;

/** Lo spazio delle parti già collegate di un disco che serve al computer, o a Mind. */
export async function measure(computer: Computer, disk: Found): Promise<Seen> {
  const room: Seen['room'] = {};
  for (const slice of disk.slices) if (slice.point) await computer.room(computer.at(slice.point)).then((found) => (room[slice.id] = found), () => {});
  return { contents: null, room, boots: false };
}

/** `identify` legge chi è l'archivio di cui riceve il database già aperto: lo fa un processo senza permessi, perché quel file l'ha scritto qualcun altro. */
export type Identify = (database: number, log: number | null) => Promise<Omit<MindData, 'what' | 'part' | 'path' | 'ours'> | null>;
const UNKNOWN = { server_id: '', server_name: '', files: null, at: null, is_newer: false };

export async function look(computer: Computer, doors: Doors, disk: Found, serverId: string, identify: Identify): Promise<Seen> {
  const contents: Contents = { state: 'blank', why: null, used: null, names: [], more: 0, hidden: false, system: null, mind: null };
  const room: Seen['room'] = {};
  const parts = disk.slices.filter((slice) => !slice.isAccessory).sort((a, b) => b.size - a.size);
  const fail = (device: string, error: unknown): void => computer.say(`${device} non si apre: ${error instanceof Error ? `${error.message} ${error.cause instanceof Error ? error.cause.message : ''}` : String(error)}`);
  if (!parts.length) {
    const isNew = await isBlank(computer, disk).catch((error: unknown) => fail(disk.device, error) ?? null);
    if (!isNew) Object.assign(contents, { state: 'unreadable', why: isNew === null ? 'broken' : 'unknown', hidden: true });
    return { contents, room, boots: false };
  }

  let [count, boots] = [0, false];
  const show = ({ names, count: many }: Some): void => {
    contents.names.push(...names.slice(0, 3 - contents.names.length));
    count += many;
  };
  /** Ciò che di solito non si mostra. */
  const [kept, made]: [Some, Some] = [{ names: [], count: 0 }, { names: [], count: 0 }];
  const put = (some: Some, names: string[], many = names.length): void => {
    some.names.push(...names);
    some.count += many;
  };
  for (const slice of parts) {
    if (!isReadable(slice.format)) {
      contents.hidden = true;
      contents.why ??= whyNot(slice.format);
      continue;
    }
    try {
      await doors.through(slice, async (point) => {
        room[slice.id] = await computer.room(point);
        contents.used = (contents.used ?? 0) + room[slice.id]!.used;
        const { names, hidden, made: theirs, skipped } = await within(point, [], namesIn);
        show({ names: names.slice(0, 3).map(({ name }) => name), count: names.length });
        contents.more += skipped;
        // Dove finisce ciò che si ritrova riparando il disco c'è quasi sempre, ed è quasi sempre vuoto.
        const bare: string[] = [];
        for (const name of hidden.names) if (isFound(name) && (await isBare(point, name))) bare.push(name);
        put(kept, hidden.names.filter((name) => !bare.includes(name)), hidden.count - bare.length);
        put(made, [...bare, ...theirs.names], bare.length + theirs.count);
        const system = await systemIn(point, names);
        // Una scheda di Raspberry ha anche una parte con Linux, che è la più grande e si guarda per prima.
        if (system === 'raspberry' || !contents.system) contents.system = system;
        boots ||= system === 'raspberry' && (await isBootOf(computer, point, disk));
        contents.mind ??= await mindIn(computer, point, slice, names, serverId, identify);
      });
    } catch (error) {
      fail(slice.device, error);
      contents.hidden = true;
      const code = error instanceof Stop ? error.reason.code : null;
      contents.why ??= slice.format === 'hfsplus' ? 'mac' : code === 'missing_program' ? 'program' : code === 'format' ? 'format' : 'broken';
    }
  }
  // Chi lo cancella deve sapere che cosa perde anche se è nascosto, o se è solo ciò che si è salvato riparando il disco.
  if (!count) show(kept);
  const isHeavy = (contents.used ?? 0) > Math.max(1e9, disk.size * OWN);
  if (!count && isHeavy) show(made);
  contents.more += count - contents.names.length;
  if (count || contents.more || contents.mind) contents.state = 'files';
  // Occupato da qualcosa che non si vede.
  else if (contents.hidden || isHeavy) Object.assign(contents, { state: 'unreadable', why: contents.why ?? 'unknown', hidden: true });
  else contents.state = 'empty';
  return { contents, room, boots };
}

function whyNot(format: string | null): Contents['why'] {
  if (/^(crypto_LUKS|BitLocker)$/i.test(format ?? '')) return 'encrypted';
  if (/^(apfs|hfs)/i.test(format ?? '')) return 'mac';
  if (/(_member|_raid)/i.test(format ?? '')) return 'volume';
  return format === null ? 'unknown' : 'format';
}

/** Mai usato: tutto a zero, almeno dove si guarda. Un volume cifrato senza etichetta, invece, sembra rumore. */
async function isBlank(computer: Computer, { device, size, isMarked }: Found): Promise<boolean> {
  const file = await open(computer.at(device), constants.O_RDONLY);
  try {
    // Una tabella delle partizioni vuota sta nel primo e nell'ultimo MB: conta ciò che c'è in mezzo.
    const [from, to] = isMarked ? [1 << 20, size - (2 << 20)] : [0, size - (1 << 20)];
    const bytes = Buffer.alloc(1 << 16);
    for (let i = 0; i < 64; i++) {
      const at = Math.floor((from + ((to - from) * i) / 64) / 4096) * 4096;
      const { bytesRead } = await file.read(bytes, 0, bytes.length, Math.max(0, at));
      if (bytes.subarray(0, bytesRead).some((byte) => byte !== 0 && byte !== 0xff)) return false;
    }
    return true;
  } finally {
    await file.close();
  }
}

const has = (point: string, ...path: string[]): Promise<boolean> => within(point, path, async () => true).catch(() => false);
/** Se non si riesce a guardare, qualcosa c'è. */
const isBare = (point: string, name: string): Promise<boolean> => within(point, [name], async (folder) => (await readdir(folder.path)).length === 0).catch(() => false);

async function systemIn(point: string, names: Named[]): Promise<Contents['system']> {
  const find = (wanted: string): string | undefined => names.find(({ name }) => name.toLowerCase() === wanted)?.name;
  const hasAll = (...wanted: string[]): boolean => wanted.every((one) => names.some(({ name }) => name === one));
  const windows = find('windows');
  if (windows && (await has(point, windows, 'System32'))) return 'windows';
  if (find('cmdline.txt') && find('config.txt')) return 'raspberry';
  if (hasAll('System', 'Library', 'Applications')) return 'mac';
  return hasAll('etc', 'usr', 'var') ? 'linux' : null;
}

/**
 * Certi Raspberry non sanno accendersi da un SSD: partono da una scheda, che dice dove sta il sistema e poi non serve più a nessuno. Non risulta usata, ma
 * senza di lei al prossimo riavvio il computer non si accenderebbe.
 */
async function isBootOf(computer: Computer, point: string, { kernel, slices }: Found): Promise<boolean> {
  const rootIn = (text: string | null): string | undefined => /(?:^|\s)root=(\S+)/.exec(text ?? '')?.[1];
  const root = rootIn(await within(point, [], (folder) => shortText(folder, 'cmdline.txt')).catch(() => null));
  if (!root || root !== rootIn(textOf(computer.at('/proc/cmdline')))) return false;
  // Se parla di una parte che ha anche lei, l'SSD è una sua copia: si accende da solo, e questa resta una scheda qualunque.
  if (slices.some(({ device, uuid, partuuid }) => [device, `UUID=${uuid}`, `PARTUUID=${partuuid}`].includes(root))) return false;
  // Il 4 e il 5 dicono da dove sono partiti: 1 è la scheda.
  const mode = textOf(computer.at('/proc/device-tree/chosen/bootloader/boot-mode'));
  return mode === null || (mode.charCodeAt(3) === 1) === kernel.startsWith('mmcblk');
}

// ---------------------------------------------------------------- I file di Mind

/** Cerca un archivio o una copia di Mind: nella radice, in una sua cartella, e dove sta quando i file sono sul disco del sistema. */
async function mindIn(computer: Computer, point: string, slice: Slice, names: Named[], serverId: string, identify: Identify): Promise<MindData | null> {
  const folders = names.filter(({ isFolder }) => isFolder);
  const places = [[], ...folders.slice(0, 200).map(({ name }) => [name]), ...(folders.some(({ name }) => name === 'var') ? [['var', 'lib', 'nass']] : [])];
  const start = computer.awake();
  let found: MindData | null = null;
  for (const path of places) {
    if ((computer.awake() - start) / 1000 > PATIENCE) break;
    const data = await within(point, path, (folder) => mindAt(folder, identify)).catch(() => null);
    if (!data) continue;
    const mind = { ...data, part: slice.id, path, ours: data.server_id === serverId };
    // Se ce n'è più d'uno conta quello di questo Mind.
    if (mind.ours) return mind;
    found ??= mind;
  }
  return found;
}

/** Dove un disco ha già la copia di sicurezza di un certo Mind, se è in una cartella con un nome dei nostri. */
export const copyOf = (point: string, serverId: string): Promise<string | undefined> =>
  firstOf(point, 'backup', async (folder) => (await note(folder, 'copia.json'))?.['server_id'] === serverId && !(await isServed(folder)));

type Bare = Omit<MindData, 'part' | 'path' | 'ours'>;

async function mindAt(folder: Open, identify: Identify): Promise<Bare | null> {
  // Una copia ha anche lei un nass.db: si guarda prima il suo biglietto. Se un server ci ha lavorato sopra è diventata un archivio.
  const copy = await note(folder, 'copia.json');
  if (copy && !(await isServed(folder))) return { what: 'copy', server_id: text(copy['server_id']), server_name: text(copy['server_name']), files: count(copy['files']), at: count(copy['finished_at']), is_newer: false };
  // Se il database è al suo posto quell'archivio è tornato in uso, o non si era ancora messo da parte.
  const moved = (await holds(folder, 'nass.db')) ? null : await note(folder, 'spostato.json');
  if (moved) return { what: 'previous', server_id: text(moved['server_id']), server_name: text(moved['server_name']), files: count(moved['files']), at: count(moved['moved_at']), is_newer: false };
  const arriving = await note(folder, 'in-arrivo.json');
  // Come per una copia: se un server ci ha lavorato sopra lo spostamento era finito, e il biglietto è solo rimasto lì.
  if (arriving && !(await isServed(folder))) return { ...UNKNOWN, what: 'arriving', server_id: text(arriving['server_id']), server_name: text(arriving['server_name']) };
  return database(folder, async (file, log) => {
    const about = file === null ? null : await identify(file, log).catch(() => null);
    // Se il nome non è uno dei nostri quel database non dice la verità: da lì passerebbe nella configurazione, che leggono programmi di root.
    if (!isId(about?.server_id)) return { what: 'archive', ...UNKNOWN };
    return { what: 'archive', server_id: about.server_id, server_name: text(about.server_name), files: count(about.files), at: count(about.at), is_newer: about.is_newer === true };
  });
}

const text = (value: unknown): string => (typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').slice(0, 80) : '');
const count = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const FILE = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/** Il testo di un file piccolo; null se non c'è, o se non è ciò che sembra. */
async function shortText(folder: Open, name: string): Promise<string | null> {
  const file = await open(join(folder.path, name), FILE).catch(() => null);
  if (!file) return null;
  try {
    const info = await file.stat();
    return info.isFile() && info.size <= 65_536 ? await file.readFile('utf8') : null;
  } finally {
    await file.close();
  }
}

/** Un biglietto scritto da Mind. */
async function note(folder: Open, name: string): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = JSON.parse((await shortText(folder, name)) ?? 'null');
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Un server ha aperto questo database: lo dicono due byte all'inizio, che nelle copie valgono sempre 1. Se l'inizio è rovinato non dicono nulla. */
async function isServed(folder: Open): Promise<boolean> {
  const file = await open(join(folder.path, 'nass.db'), FILE).catch(() => null);
  if (!file) return false;
  try {
    const { buffer } = await file.read(Buffer.alloc(20), 0, 20, 0);
    return buffer.toString('latin1', 0, 16) === 'SQLite format 3\0' && buffer[18] === 2;
  } finally {
    await file.close();
  }
}

/** Null se qui non c'è un archivio. Uno troppo grande per leggerne il nome c'è lo stesso: a chi vuole cancellare il disco va detto. */
async function database<T>(folder: Open, read: (file: number | null, log: number | null) => Promise<T>): Promise<T | null> {
  const file = await open(join(folder.path, 'nass.db'), FILE).catch(() => null);
  if (!file) return null;
  const log = await open(join(folder.path, 'nass.db-wal'), FILE).catch(() => null);
  const isFit = async (file: FileHandle): Promise<boolean> => {
    const info = await file.stat();
    return info.isFile() && info.size <= MOST;
  };
  try {
    if (!(await file.stat()).isFile()) return null;
    return await ((await isFit(file)) && (!log || (await isFit(log))) ? read(file.fd, log?.fd ?? null) : read(null, null));
  } finally {
    await file.close();
    await log?.close();
  }
}
