import { open, type FileHandle } from 'node:fs/promises';

// Misure, verso e data di un'immagine, letti dalle intestazioni senza decodificarla. Serve prima di darla a un programma esterno:
// per rifiutare quelle enormi, e per girarla nel verso giusto, che le versioni di ffmpeg di Debian non sanno fare.

export interface ImageInfo {
  /** Come si vede, cioè già girata. Zero se non si sa. */
  width: number;
  height: number;
  /** Da 1 a 8, come in EXIF: come va girata per vederla dritta. */
  orientation: number;
  taken_at: number | null;
}

/** `null` se non è un'immagine che si sa leggere, o se è rovinata. */
export async function readImage(path: string): Promise<ImageInfo | null> {
  const file = await open(path, 'r');
  try {
    const source = new Source(file);
    const head = (await source.read(0, 32)).toString('latin1');
    const raw = head.startsWith('\xff\xd8') ? await readJpeg(source)
      : head.startsWith('\x89PNG') ? await readPng(source)
      : head.startsWith('GIF8') ? sized(await source.read(6, 4), 'LE', 0, 2)
      : /^RIFF....WEBP/s.test(head) ? await readWebp(source)
      : head.startsWith('BM') ? await readBmp(source)
      : /^(II\*\0|MM\0\*)/.test(head) ? await readTiff(source, 0)
      : head.startsWith('ftyp', 4) ? await readHeif(source)
      : null;
    if (!raw) return null;
    const isTurned = raw.orientation >= 5;
    return { ...raw, width: isTurned ? raw.height : raw.width, height: isTurned ? raw.width : raw.height };
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  } finally {
    await file.close();
  }
}

/** Legge qua e là in un file senza caricarlo tutto. Leggere oltre la fine è un `RangeError`, come per i Buffer. */
class Source {
  #file: FileHandle;
  #window = Buffer.alloc(0);
  #from = 0;

  constructor(file: FileHandle) {
    this.#file = file;
  }

  async read(at: number, length: number): Promise<Buffer> {
    if (at < 0 || length < 0 || length > 4 * 1024 * 1024) throw new RangeError('intestazione rovinata');
    if (at < this.#from || at + length > this.#from + this.#window.length) {
      const size = Math.max(length, 64 * 1024);
      const { buffer, bytesRead } = await this.#file.read(Buffer.alloc(size), 0, size, at);
      this.#window = buffer.subarray(0, bytesRead);
      this.#from = at;
    }
    const start = at - this.#from;
    if (start + length > this.#window.length) throw new RangeError('file troncato');
    return this.#window.subarray(start, start + length);
  }
}

type Raw = ImageInfo; // con le misure ancora da girare
const plain = (width: number, height: number, exif: Partial<Raw> = {}): Raw => ({ orientation: 1, taken_at: null, ...exif, width, height });
const sized = (bytes: Buffer, order: 'LE' | 'BE', w: number, h: number): Raw => plain(bytes[`readUInt16${order}`](w), bytes[`readUInt16${order}`](h));

async function readJpeg(source: Source): Promise<Raw | null> {
  let exif: Partial<Raw> = {};
  for (let at = 2, i = 0; i < 2000; i++) {
    const segment = await source.read(at, 4);
    const marker = segment[1]!;
    if (segment[0] !== 0xff) return null;
    if (marker === 0xff) {
      at++; // riempimento
      continue;
    }
    if (marker === 0xda || marker === 0xd9) return null;
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) return { ...sized(await source.read(at + 5, 4), 'BE', 2, 0), ...exif };
    if (marker === 0xe1 && (await source.read(at + 4, 6)).toString('latin1') === 'Exif\0\0') exif = await exifAt(source, at + 10);
    at += marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7) ? 2 : 2 + segment.readUInt16BE(2);
  }
  return null;
}

async function readPng(source: Source): Promise<Raw> {
  const size = await source.read(16, 8);
  let exif: Partial<Raw> = {};
  for (let at = 33, i = 0; i < 200; i++) {
    const chunk = await source.read(at, 8).catch(() => null);
    const name = chunk?.toString('latin1', 4) ?? 'IDAT';
    if (name === 'IDAT' || name === 'IEND') break;
    if (name === 'eXIf') exif = await exifAt(source, at + 8);
    at += 12 + chunk!.readUInt32BE(0);
  }
  return plain(size.readUInt32BE(0), size.readUInt32BE(4), exif);
}

async function readWebp(source: Source): Promise<Raw | null> {
  const head = await source.read(12, 18);
  const name = head.toString('latin1', 0, 4);
  if (name === 'VP8 ') return plain(head.readUInt16LE(14) & 0x3fff, head.readUInt16LE(16) & 0x3fff);
  if (name === 'VP8L') return plain((head.readUInt32LE(9) & 0x3fff) + 1, ((head.readUInt32LE(9) >>> 14) & 0x3fff) + 1);
  if (name !== 'VP8X') return null;
  let exif: Partial<Raw> = {};
  for (let at = 30, i = 0; i < 2000; i++) {
    const chunk = await source.read(at, 8).catch(() => null);
    if (!chunk) break;
    if (chunk.toString('latin1', 0, 4) === 'EXIF') {
      const hasPrefix = (await source.read(at + 8, 6)).toString('latin1') === 'Exif\0\0';
      exif = await exifAt(source, at + (hasPrefix ? 14 : 8));
    }
    const length = chunk.readUInt32LE(4);
    at += 8 + length + (length % 2);
  }
  return plain(head.readUIntLE(12, 3) + 1, head.readUIntLE(15, 3) + 1, exif);
}

async function readBmp(source: Source): Promise<Raw> {
  const head = await source.read(14, 12);
  // Il formato di OS/2, con le misure in 16 bit. Negli altri l'altezza negativa vuol dire "dall'alto in basso".
  return head.readUInt32LE(0) === 12 ? sized(head, 'LE', 4, 6) : plain(Math.abs(head.readInt32LE(4)), Math.abs(head.readInt32LE(8)));
}

// ---------------------------------------------------------------- TIFF ed EXIF

const TAG = { width: 0x100, height: 0x101, orientation: 0x112, others: 0x14a, exif: 0x8769, taken: 0x9003, takenZone: 0x9011, scanned: 0x9004, scannedZone: 0x9012, realWidth: 0xa002, realHeight: 0xa003 };

interface Field {
  /** 3 = numero da 16 bit; 4 = da 32; 2 = testo. */
  type: number;
  count: number;
  /** Quattro byte: il valore, o dove trovarlo se non ci sta. */
  value: Buffer;
}
type Fields = Map<number, Field>;

/** EXIF è un piccolo TIFF dentro la foto. Se è rovinato la foto si vede lo stesso. */
async function exifAt(source: Source, base: number): Promise<Partial<Raw>> {
  try {
    const { orientation, taken_at } = await readTiff(source, base);
    return { orientation, taken_at };
  } catch (error) {
    if (error instanceof RangeError) return {};
    throw error;
  }
}

async function readTiff(source: Source, base: number): Promise<Raw> {
  const order = (await source.read(base, 2)).toString('latin1') === 'II' ? 'LE' : 'BE';
  const u16 = (bytes: Buffer, at = 0): number => bytes[`readUInt16${order}`](at);
  const u32 = (bytes: Buffer, at = 0): number => bytes[`readUInt32${order}`](at);
  const directory = async (at: number): Promise<Fields> => {
    const count = u16(await source.read(base + at, 2));
    if (count > 1000) throw new RangeError('intestazione rovinata');
    const table = Buffer.from(await source.read(base + at + 2, count * 12));
    const fields: Fields = new Map();
    for (let i = 0; i < table.length; i += 12) fields.set(u16(table, i), { type: u16(table, i + 2), count: u32(table, i + 4), value: table.subarray(i + 8, i + 12) });
    return fields;
  };
  const number = (field: Field | undefined): number => (field ? (field.type === 3 ? u16 : u32)(field.value) : 0);
  const text = async (field: Field | undefined): Promise<string> => {
    if (!field) return '';
    const length = Math.min(field.count, 64);
    const bytes = length <= 4 ? field.value.subarray(0, length) : await source.read(base + u32(field.value), length);
    return bytes.toString('latin1').replace(/\0.*$/s, '').trim();
  };

  const main = await directory(u32(await source.read(base + 4, 4)));
  const exif: Fields = main.has(TAG.exif) ? await directory(number(main.get(TAG.exif))) : new Map();
  let best = [number(main.get(TAG.width)), number(main.get(TAG.height))] as const;
  const consider = (width: Field | undefined, height: Field | undefined): void => {
    if (number(width) * number(height) > best[0] * best[1]) best = [number(width), number(height)];
  };
  // Nei file RAW la prima immagine è spesso un'anteprima: la foto vera sta in quelle elencate a parte.
  consider(exif.get(TAG.realWidth), exif.get(TAG.realHeight));
  const others = main.get(TAG.others);
  for (let i = 0; i < Math.min(others?.count ?? 0, 8); i++) {
    const at = others!.count === 1 ? number(others) : u32(await source.read(base + number(others) + i * 4, 4));
    const found = await directory(at).catch(() => new Map() as Fields);
    consider(found.get(TAG.width), found.get(TAG.height));
  }
  const orientation = number(main.get(TAG.orientation));
  return {
    width: best[0], height: best[1], orientation: orientation >= 1 && orientation <= 8 ? orientation : 1,
    taken_at: when(await text(exif.get(TAG.taken)), await text(exif.get(TAG.takenZone))) ?? when(await text(exif.get(TAG.scanned)), await text(exif.get(TAG.scannedZone))),
  };
}

/** "2024:07:14 18:30:05" e "+09:00". Senza il fuso, che le fotocamere non scrivono, vale quello del server. */
function when(date: string, zone: string): number | null {
  const parts = /^(\d{4})[:-](\d\d)[:-](\d\d)[ T](\d\d):(\d\d):(\d\d)/.exec(date);
  if (!parts) return null;
  const [year, month, day, hour, minute, second] = parts.slice(1).map(Number) as [number, number, number, number, number, number];
  const offset = /^([+-])(\d\d):?(\d\d)$/.exec(zone);
  const at = offset
    ? Date.UTC(year, month - 1, day, hour, minute, second) - Number(`${offset[1]}1`) * (Number(offset[2]) * 60 + Number(offset[3])) * 60_000
    : new Date(year, month - 1, day, hour, minute, second).getTime();
  // "0000:00:00" e simili vogliono dire che l'orologio della fotocamera non era regolato.
  return year >= 1900 && month >= 1 && day >= 1 ? at : null;
}

// ---------------------------------------------------------------- HEIC e AVIF

interface Box {
  type: string;
  /** Il contenuto, senza l'intestazione. */
  data: Buffer;
}

function boxes(data: Buffer): Box[] {
  const out: Box[] = [];
  for (let at = 0; at + 8 <= data.length; ) {
    const size = data.readUInt32BE(at);
    const end = size === 0 ? data.length : at + size;
    if (end < at + 8 || end > data.length) throw new RangeError('intestazione rovinata');
    out.push({ type: data.toString('latin1', at + 4, at + 8), data: data.subarray(at + 8, end) });
    at = end;
  }
  return out;
}

async function readHeif(source: Source): Promise<Raw | null> {
  let meta: Buffer | null = null;
  for (let at = 0, i = 0; i < 20 && !meta; i++) {
    const head = await source.read(at, 8);
    const size = head.readUInt32BE(0);
    if (head.toString('latin1', 4, 8) === 'meta') meta = Buffer.from(await source.read(at + 12, size - 12)); // 8 di intestazione, 4 di versione
    if (size < 8) return null;
    at += size;
  }
  if (!meta) return null;
  const parts = new Map(boxes(meta).map((box) => [box.type, box.data]));
  const [pitm, iprp] = [parts.get('pitm'), parts.get('iprp')];
  if (!pitm || !iprp) return null;
  const main = pitm[0] === 0 ? pitm.readUInt16BE(4) : pitm.readUInt32BE(4);

  const props = new Map(boxes(iprp).map((box) => [box.type, box.data]));
  const list = boxes(props.get('ipco') ?? Buffer.alloc(0));
  let [width, height] = [0, 0];
  // Specchiata o no, poi girata in senso orario di tanti quarti: le istruzioni si applicano nell'ordine in cui sono scritte.
  let [mirrored, quarters] = [0, 0];
  for (const index of propertiesOf(props.get('ipma') ?? Buffer.alloc(8), main)) {
    const box = list[index - 1];
    if (box?.type === 'ispe') [width, height] = [box.data.readUInt32BE(4), box.data.readUInt32BE(8)];
    else if (box?.type === 'irot') quarters += 4 - (box.data[0]! & 3);
    else if (box?.type === 'imir') [mirrored, quarters] = [1 - mirrored, (box.data[0]! & 1 ? 8 : 10) - (quarters % 4)];
  }
  const orientation = [[1, 6, 3, 8], [2, 7, 4, 5]][mirrored]![quarters % 4]!;
  const exif = await heifExif(source, parts.get('iinf'), parts.get('iloc'));
  return { width, height, orientation, taken_at: exif.taken_at ?? null };
}

/** Le proprietà di un'immagine, come posizioni (da 1) nell'elenco `ipco`. */
function propertiesOf(ipma: Buffer, item: number): number[] {
  const [version, isWide] = [ipma[0]!, (ipma[3]! & 1) === 1];
  let at = 8;
  for (let i = ipma.readUInt32BE(4); i > 0; i--) {
    const id = version === 0 ? ipma.readUInt16BE(at) : ipma.readUInt32BE(at);
    at += version === 0 ? 2 : 4;
    const count = ipma.readUInt8(at++);
    const found: number[] = [];
    for (let j = 0; j < count; j++, at += isWide ? 2 : 1) found.push(isWide ? ipma.readUInt16BE(at) & 0x7fff : ipma.readUInt8(at) & 0x7f);
    if (id === item) return found;
  }
  return [];
}

async function heifExif(source: Source, iinf: Buffer | undefined, iloc: Buffer | undefined): Promise<Partial<Raw>> {
  if (!iinf || !iloc) return {};
  const entries = boxes(iinf.subarray(iinf[0] === 0 ? 6 : 8)).filter((box) => box.type === 'infe' && box.data[0]! >= 2);
  const exif = entries.find(({ data }) => data.toString('latin1', data[0] === 2 ? 8 : 10, data[0] === 2 ? 12 : 14) === 'Exif')?.data;
  if (!exif) return {};
  const at = locationOf(iloc, exif[0] === 2 ? exif.readUInt16BE(4) : exif.readUInt32BE(4));
  // Quattro byte dicono dove comincia il TIFF, dopo un'eventuale scritta "Exif".
  return at === null ? {} : exifAt(source, at + 4 + (await source.read(at, 4)).readUInt32BE(0));
}

/** Dove comincia, nel file, un pezzo descritto da `iloc`; `null` se non sta direttamente nel file. */
function locationOf(iloc: Buffer, item: number): number | null {
  const version = iloc[0]!;
  const [offsetSize, lengthSize, baseSize, indexSize] = [iloc[4]! >> 4, iloc[4]! & 15, iloc[5]! >> 4, version === 0 ? 0 : iloc[5]! & 15];
  let at = 6;
  const take = (size: number): number => {
    const value = size === 0 ? 0 : size === 8 ? Number(iloc.readBigUInt64BE(at)) : iloc.readUIntBE(at, size);
    at += size;
    return value;
  };
  for (let count = take(version < 2 ? 2 : 4); count > 0; count--) {
    const id = take(version < 2 ? 2 : 4);
    const method = version === 0 ? 0 : take(2) & 15;
    take(2);
    const base = take(baseSize);
    const extents = take(2);
    let first: number | null = null;
    for (let i = 0; i < extents; i++) {
      take(indexSize);
      const offset = take(offsetSize);
      take(lengthSize);
      first ??= base + offset;
    }
    if (id === item) return method === 0 ? first : null;
  }
  return null;
}
