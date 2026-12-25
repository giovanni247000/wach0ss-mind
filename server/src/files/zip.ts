import { crc32 } from 'node:zlib';

// Un archivio ZIP scritto mentre si scarica, senza comprimere: foto, video e PDF lo sono già, e un Raspberry farebbe aspettare per nulla.
// La lunghezza si sa prima di cominciare, così il browser può dire quanto manca.

export interface Entry {
  /** "Casa/Bollette/luce.pdf"; una cartella finisce con una barra. */
  path: string;
  size: number;
  /** In millisecondi. */
  modifiedAt: number;
}

/** Da qui in poi i numeri non stanno più in 32 bit, e servono i campi di ZIP64. */
export const LIMITS = { big: 0xffffffff, many: 0xffff };

interface Written {
  name: Buffer;
  entry: Entry;
  crc: number;
  offset: number;
}

const FLAGS = 0x0808; // i nomi sono in UTF-8; impronta e lunghezza stanno anche dopo i byte
const isBig = (n: number): boolean => n >= LIMITS.big;
const nameOf = (entry: Entry): Buffer => Buffer.from(entry.path, 'utf8');
const EXTRA_TIME = 12;

/** Data e ora come le voleva l'MS-DOS: a passi di due secondi, senza fuso, dal 1980 al 2107. */
function dosTime(at: number): [time: number, date: number] {
  const d = new Date(Math.min(Math.max(at, 315_619_200_000), 4_354_732_800_000));
  return [(d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()];
}

/** L'istante vero, in secondi dal 1970: ultimo uso e ultima modifica. Il campo più recente (0x5455) il Mac non lo legge, e d'inverno sbaglierebbe di un'ora le date estive. */
function timeExtra(at: number): Buffer {
  const seconds = Math.min(Math.max(Math.floor(at / 1000), 0), 0x7fffffff);
  const extra = Buffer.alloc(EXTRA_TIME);
  extra.writeUInt16LE(0x5855, 0);
  extra.writeUInt16LE(8, 2);
  extra.writeInt32LE(seconds, 4);
  extra.writeInt32LE(seconds, 8);
  return extra;
}

const localExtra = (entry: Entry): number => EXTRA_TIME + (isBig(entry.size) ? 20 : 0);
const trailer = (entry: Entry): number => (isBig(entry.size) ? 24 : 16);

function localHeader(entry: Entry, name: Buffer): Buffer {
  const big = isBig(entry.size);
  const [time, date] = dosTime(entry.modifiedAt);
  const head = Buffer.alloc(30);
  head.writeUInt32LE(0x04034b50, 0);
  head.writeUInt16LE(big ? 45 : 20, 4);
  head.writeUInt16LE(FLAGS, 6);
  head.writeUInt16LE(time, 10);
  head.writeUInt16LE(date, 12);
  // La lunghezza si sa già: scriverla aiuta chi legge l'archivio dall'inizio. L'impronta no, sta dopo i byte.
  head.writeUInt32LE(big ? 0xffffffff : entry.size, 18);
  head.writeUInt32LE(big ? 0xffffffff : entry.size, 22);
  head.writeUInt16LE(name.length, 26);
  head.writeUInt16LE(localExtra(entry), 28);
  const parts = [head, name];
  if (big) {
    const extra = Buffer.alloc(20);
    extra.writeUInt16LE(1, 0);
    extra.writeUInt16LE(16, 2);
    extra.writeBigUInt64LE(BigInt(entry.size), 4);
    extra.writeBigUInt64LE(BigInt(entry.size), 12);
    parts.push(extra);
  }
  parts.push(timeExtra(entry.modifiedAt));
  return Buffer.concat(parts);
}

function descriptor({ size }: Entry, crc: number): Buffer {
  const big = isBig(size);
  const tail = Buffer.alloc(big ? 24 : 16);
  tail.writeUInt32LE(0x08074b50, 0);
  tail.writeUInt32LE(crc, 4);
  if (big) {
    tail.writeBigUInt64LE(BigInt(size), 8);
    tail.writeBigUInt64LE(BigInt(size), 16);
  } else {
    tail.writeUInt32LE(size, 8);
    tail.writeUInt32LE(size, 12);
  }
  return tail;
}

/** Quanti byte di ZIP64 servono nell'indice: solo per i numeri che non ci stanno. */
const centralBig = (entry: Entry, offset: number): number => (isBig(entry.size) ? 16 : 0) + (isBig(offset) ? 8 : 0);

function centralHeader({ entry, name, crc, offset }: Written): Buffer {
  const room = centralBig(entry, offset);
  const isFolder = entry.path.endsWith('/');
  const [time, date] = dosTime(entry.modifiedAt);
  const head = Buffer.alloc(46);
  head.writeUInt32LE(0x02014b50, 0);
  head.writeUInt16LE((3 << 8) | 45, 4); // scritto su Unix: i permessi qui sotto valgono
  head.writeUInt16LE(room ? 45 : 20, 6);
  head.writeUInt16LE(FLAGS, 8);
  head.writeUInt16LE(time, 12);
  head.writeUInt16LE(date, 14);
  head.writeUInt32LE(crc, 16);
  head.writeUInt32LE(isBig(entry.size) ? 0xffffffff : entry.size, 20);
  head.writeUInt32LE(isBig(entry.size) ? 0xffffffff : entry.size, 24);
  head.writeUInt16LE(name.length, 28);
  head.writeUInt16LE(EXTRA_TIME + (room ? room + 4 : 0), 30);
  head.writeUInt32LE(((isFolder ? 0o40755 : 0o100644) * 0x10000 + (isFolder ? 0x10 : 0)) >>> 0, 38);
  head.writeUInt32LE(isBig(offset) ? 0xffffffff : offset, 42);
  const parts = [head, name];
  if (room) {
    const extra = Buffer.alloc(room + 4);
    extra.writeUInt16LE(1, 0);
    extra.writeUInt16LE(room, 2);
    let at = 4;
    for (const n of [...(isBig(entry.size) ? [entry.size, entry.size] : []), ...(isBig(offset) ? [offset] : [])]) at = extra.writeBigUInt64LE(BigInt(n), at);
    parts.push(extra);
  }
  parts.push(timeExtra(entry.modifiedAt));
  return Buffer.concat(parts);
}

const needsBigEnd = (count: number, size: number, offset: number): boolean => count >= LIMITS.many || isBig(size) || isBig(offset);

function end(count: number, size: number, offset: number): Buffer {
  const parts: Buffer[] = [];
  if (needsBigEnd(count, size, offset)) {
    const record = Buffer.alloc(56);
    record.writeUInt32LE(0x06064b50, 0);
    record.writeBigUInt64LE(44n, 4);
    record.writeUInt16LE((3 << 8) | 45, 12);
    record.writeUInt16LE(45, 14);
    record.writeBigUInt64LE(BigInt(count), 24);
    record.writeBigUInt64LE(BigInt(count), 32);
    record.writeBigUInt64LE(BigInt(size), 40);
    record.writeBigUInt64LE(BigInt(offset), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(offset + size), 8);
    locator.writeUInt32LE(1, 16);
    parts.push(record, locator);
  }
  const last = Buffer.alloc(22);
  last.writeUInt32LE(0x06054b50, 0);
  const entries = count >= LIMITS.many ? 0xffff : count;
  last.writeUInt16LE(entries, 8);
  last.writeUInt16LE(entries, 10);
  last.writeUInt32LE(isBig(size) ? 0xffffffff : size, 12);
  last.writeUInt32LE(isBig(offset) ? 0xffffffff : offset, 16);
  return Buffer.concat([...parts, last]);
}

/** Quanto sarà lungo l'archivio, byte per byte. */
export function zipSize(entries: Entry[]): number {
  let [offset, index] = [0, 0];
  for (const entry of entries) {
    const name = Buffer.byteLength(entry.path);
    const room = centralBig(entry, offset);
    index += 46 + name + EXTRA_TIME + (room ? room + 4 : 0);
    offset += 30 + name + localExtra(entry) + entry.size + trailer(entry);
  }
  return offset + index + (needsBigEnd(entries.length, index, offset) ? 76 : 0) + 22;
}

/** L'archivio, a pezzi. `read` dà i byte di un file: devono essere quanti ne promette `size`, altrimenti ci si ferma con un errore. */
export async function* zip<E extends Entry>(entries: E[], read: (entry: E) => AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  const written: Written[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = nameOf(entry);
    const head = localHeader(entry, name);
    yield head;
    let [crc, size] = [0, 0];
    if (!entry.path.endsWith('/')) {
      for await (const block of read(entry)) {
        crc = crc32(block, crc);
        size += block.length;
        yield block;
      }
    }
    if (size !== entry.size) throw new Error(`${entry.path}: ${size} byte invece di ${entry.size}`);
    const tail = descriptor(entry, crc);
    yield tail;
    written.push({ name, entry, crc, offset });
    offset += head.length + size + tail.length;
  }
  const start = offset;
  for (const one of written) {
    const head = centralHeader(one);
    yield head;
    offset += head.length;
  }
  yield end(entries.length, offset - start, start);
}
