import type { Content } from '../core/context.ts';
import type { MediaInfo } from '../files/model.ts';
import { readImage } from './image.ts';
import { sniff } from './kinds.ts';
import { MAX_PIXELS, ONLY_KNOWN, type Rank, type Tools } from './tools.ts';

// Che cosa c'è dentro un file: durata, titolo, misure, data, e da dove se ne può ricavare una miniatura.

export type Picture =
  | { from: 'photo'; mime: string; width: number; height: number; orientation: number }
  /** Un fotogramma, preso dopo `at` secondi. */
  | { from: 'video'; stream: number; at: number }
  | { from: 'cover'; stream: number }
  | { from: 'pdf' };

export interface Findings {
  media: MediaInfo | null;
  picture: Picture | null;
}

const NOTHING: MediaInfo = {
  duration: null, title: null, artist: null, album: null, track: null, disc: null, year: null, genre: null, width: null, height: null, taken_at: null, has_cover: false,
};

/** Guarda dentro un file. `null` se adesso non si può: manca ffprobe, o è stato fermato prima della fine. Un file che non si legge è un errore. */
export async function inspect(tools: Tools, path: string, { kind, mime }: Pick<Content, 'kind' | 'mime'>, rank: Rank): Promise<Findings | null> {
  // Si legge sempre qualcosa prima di chiamare i programmi: per loro un disco che non risponde e un file rovinato sono la stessa cosa.
  const seen = await sniff(path);
  if (mime === 'application/pdf') return { media: null, picture: seen === mime ? { from: 'pdf' } : null };
  if (kind === 'image') return inspectImage(path, mime, seen);
  const sheet = await probe(tools, path, rank);
  if (!sheet) return null;
  return kind === 'video' ? inspectVideo(sheet) : inspectAudio(sheet);
}

async function inspectImage(path: string, mime: string, seen: string | null): Promise<Findings> {
  const info = await readImage(path);
  if (!info?.width || !info.height) return { media: null, picture: null };
  const { width, height, orientation } = info;
  // Il tipo che conta è quello che si legge nei byte: un'immagine che non lo è davvero non si dà a nessuno. I RAW si presentano come TIFF.
  const type = seen === 'image/tiff' && mime !== 'image/tiff' ? 'image/x-raw' : seen;
  const picture: Picture | null = type?.startsWith('image/') && width * height <= MAX_PIXELS ? { from: 'photo', mime: type, width, height, orientation } : null;
  return { media: { ...NOTHING, width, height, taken_at: info.taken_at }, picture };
}

// ---------------------------------------------------------------- ffprobe

interface Stream {
  index: number;
  type: string;
  width: number;
  height: number;
  channels: number;
  isCover: boolean;
  /** Gradi, per i video girati in verticale. */
  rotation: number;
  /** Larghezza di un punto rispetto all'altezza: le videocassette le hanno diverse. */
  aspect: number;
  tags: Map<string, string>;
}
interface Sheet {
  duration: number | null;
  tags: Map<string, string>;
  streams: Stream[];
}

const WANTED = 'format=duration:format_tags:stream=index,codec_type,width,height,channels,sample_aspect_ratio,duration:stream_tags:stream_disposition=attached_pic:stream_side_data=rotation';

/** La scheda di un audio o di un video. Vuota se non lo è davvero, `null` se adesso non si può sapere. */
async function probe(tools: Tools, path: string, rank: Rank): Promise<Sheet | null> {
  if (!tools.ffprobe) return null;
  const { ok, stdout, isStopped } = await tools.run(tools.ffprobe, ['-v', 'error', ...ONLY_KNOWN, '-of', 'json', '-show_entries', WANTED, '-i', path], { rank, timeout: 20_000 });
  if (isStopped) return null;
  const { format, streams } = parse(ok ? stdout : '');
  const seconds = [format.duration, ...streams.map((stream) => stream.duration)].map(Number).find((value) => value > 0 && value < 1e8);
  return {
    duration: seconds ? Math.round(seconds * 1000) / 1000 : null, tags: tagsOf(format.tags),
    streams: streams.map((stream) => ({
      index: whole(stream.index), type: String(stream.codec_type), width: whole(stream.width), height: whole(stream.height), channels: whole(stream.channels),
      isCover: stream.disposition?.['attached_pic'] === 1, rotation: whole(stream.side_data_list?.find((data) => data?.['rotation'])?.['rotation'] ?? stream.tags?.['rotate']),
      aspect: ratio(stream.sample_aspect_ratio), tags: tagsOf(stream.tags),
    })),
  };
}

interface RawStream {
  index?: unknown;
  codec_type?: unknown;
  width?: unknown;
  height?: unknown;
  channels?: unknown;
  sample_aspect_ratio?: unknown;
  duration?: unknown;
  disposition?: Record<string, unknown>;
  side_data_list?: (Record<string, unknown> | null)[] | null;
  tags?: Record<string, unknown> | null;
}
interface RawFormat {
  duration?: unknown;
  tags?: Record<string, unknown> | null;
}

function parse(text: string): { format: RawFormat; streams: RawStream[] } {
  try {
    const { format, streams } = JSON.parse(text);
    return { format: format ?? {}, streams: Array.isArray(streams) ? streams.filter(Boolean) : [] };
  } catch {
    return { format: {}, streams: [] };
  }
}

const whole = (value: unknown): number => (Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : 0);
function ratio(value: unknown): number {
  const [width, height] = String(value).split(':').map(Number);
  return width && height ? width / height : 1;
}
const tagsOf = (tags: Record<string, unknown> | null | undefined): Map<string, string> => new Map(Object.entries(tags ?? {}).map(([name, value]) => [name.toLowerCase(), String(value)]));

function inspectVideo({ duration, tags, streams }: Sheet): Findings {
  const film = streams.find((stream) => stream.type === 'video' && !stream.isCover);
  if (!film) return { media: duration ? { ...NOTHING, duration } : null, picture: null };
  const [across, down] = [Math.round(film.width * film.aspect), film.height];
  const [width, height] = film.rotation % 180 ? [down, across] : [across, down];
  // La data con il fuso la scrivono gli iPhone; l'altra è in UTC, e chi non sa che ora è ci mette il 1904 o il 1970.
  const taken = Date.parse(tags.get('com.apple.quicktime.creationdate') ?? tags.get('creation_time') ?? film.tags.get('creation_time') ?? '');
  return {
    media: { ...NOTHING, duration, title: clean(tags.get('title')), width: width || null, height: height || null, taken_at: taken > Date.UTC(1980, 0) ? taken : null },
    // Non il primo fotogramma, che spesso è nero.
    picture: film.width * film.height > 0 && film.width * film.height <= MAX_PIXELS ? { from: 'video', stream: film.index, at: Math.min((duration ?? 0) / 10, 10) } : null,
  };
}

function inspectAudio({ duration, tags: shared, streams }: Sheet): Findings {
  const sound = streams.find((stream) => stream.type === 'audio');
  if (!sound) return { media: null, picture: null };
  const covers = streams.filter((stream) => stream.type === 'video' && stream.width * stream.height > 0 && stream.width * stream.height <= MAX_PIXELS);
  const cover = covers.find((stream) => /front/i.test(stream.tags.get('comment') ?? '')) ?? covers[0];
  // Ogg e Opus scrivono le etichette nel brano, gli altri nel contenitore.
  const tag = (...names: string[]): string | null => names.map((name) => clean(shared.get(name)) ?? clean(sound.tags.get(name))).find(Boolean) ?? null;
  // "3/12": il terzo di dodici.
  const first = (text: string | null, digits = /\d+/): number => whole(digits.exec(text ?? '')?.[0]);
  const [track, disc, year] = [first(tag('track', 'tracknumber')), first(tag('disc', 'discnumber')), first(tag('date', 'year', 'originaldate'), /\d{4}/)];
  return {
    media: {
      ...NOTHING, duration, title: tag('title'), artist: tag('artist', 'album_artist', 'albumartist'), album: tag('album'), genre: tag('genre'),
      track: track > 0 && track < 100_000 ? track : null, disc: disc > 0 && disc < 100 ? disc : null, year: year >= 1000 && year < 3000 ? year : null, has_cover: cover !== undefined,
    },
    picture: cover ? { from: 'cover', stream: cover.index } : null,
  };
}

/** Un'etichetta scritta da chissà quale programma: senza caratteri invisibili, senza a capo e non più lunga di una riga. */
function clean(value: string | undefined): string | null {
  const text = (value ?? '').normalize('NFC').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/[\p{Cc}\s]+/gu, ' ').trim();
  return [...text].slice(0, 300).join('').trim() || null;
}

/** Il primo brano di un file audio, per convertirlo. `undefined` se non c'è, `null` se adesso non si può sapere. */
export async function findSound(tools: Tools, path: string, rank: Rank): Promise<{ stream: number; channels: number; duration: number | null } | undefined | null> {
  const sheet = await probe(tools, path, rank);
  if (!sheet) return null;
  const sound = sheet.streams.find((stream) => stream.type === 'audio');
  return sound && { stream: sound.index, channels: sound.channels, duration: sheet.duration };
}
