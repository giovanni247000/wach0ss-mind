import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { FileJson } from '../src/files/model.ts';
import type { Client, Nass } from './help.ts';
import { until } from './upload-help.ts';

// Aiuti per le prove su miniature e audio.

const version = /version n?(\d+)\.(\d+)/.exec(spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' }).stdout ?? '');
/** Senza ffmpeg le prove che hanno bisogno di file veri si saltano. */
export const NO_FFMPEG = version ? false : 'manca ffmpeg';
export const NO_TILES = version && (Number(version[1]) > 8 || (Number(version[1]) === 8 && Number(version[2]) >= 1)) ? false : 'serve ffmpeg 8.1';
export const NO_HEIC = version && Number(version[1]) >= 7 ? false : 'serve ffmpeg 7';
/** Con vipsthumbnail, e il pezzo di libheif che l'installatore aggiunge, le foto di iPhone si leggono qualunque sia ffmpeg. */
export const NO_VIPS = spawnSync('vipsthumbnail', ['--vips-version']).status === 0 ? false : 'manca vipsthumbnail';

/** Le opzioni per girare di 90 gradi un video senza ricomprimerlo, come quelli ripresi con il telefono in piedi. */
export const turned = (video: string): string[] =>
  version && Number(version[1]) < 6 ? ['-i', video, '-c', 'copy', '-metadata:s:v:0', 'rotate=90'] : ['-display_rotation', '90', '-i', video, '-c', 'copy'];

const quiet = ['-v', 'error', '-nostdin', '-y'];

/** Crea file di prova con ffmpeg, in una cartella che sparisce alla fine. */
export class Samples {
  readonly dir = mkdtempSync(join(tmpdir(), 'nass-campioni-'));

  make(name: string, ...args: string[]): Buffer {
    const path = join(this.dir, name);
    execFileSync('ffmpeg', [...quiet, ...args, path], { cwd: this.dir, stdio: ['ignore', 'ignore', 'inherit'] });
    return readFileSync(path);
  }

  path(name: string): string {
    return join(this.dir, name);
  }

  /** Quattro quarti: rosso e verde sopra, blu e giallo sotto. */
  photo(name: string, width = 1600, height = 1000, ...out: string[]): Buffer {
    const tile = (color: string, label: string): string => `color=c=${color}:s=${width / 2}x${height / 2}[${label}]`;
    return this.make(name, '-filter_complex', `${tile('red', 'a')};${tile('green', 'b')};${tile('blue', 'c')};${tile('yellow', 'd')};[a][b]hstack[t];[c][d]hstack[u];[t][u]vstack[v]`,
      '-map', '[v]', '-frames:v', '1', ...out);
  }

  remove(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}

export interface Pixels {
  width: number;
  height: number;
  /** Il colore in un punto, con coordinate da 0 a 1. */
  at(x: number, y: number): string;
}

const NAMES: [string, number, number, number][] = [['rosso', 255, 0, 0], ['verde', 0, 128, 0], ['blu', 0, 0, 255], ['giallo', 255, 255, 0], ['bianco', 255, 255, 255], ['nero', 0, 0, 0]];

/** Decodifica un JPEG. */
export function pixels(jpeg: Uint8Array): Pixels {
  const [width, height] = sizeOf(jpeg);
  const raw = execFileSync('ffmpeg', [...quiet.filter((arg) => arg !== '-nostdin'), '-f', 'mjpeg', '-i', 'pipe:0', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { input: jpeg, maxBuffer: 64 * 1024 * 1024 });
  return {
    width, height,
    at(x, y) {
      const start = (Math.min(height - 1, Math.floor(y * height)) * width + Math.min(width - 1, Math.floor(x * width))) * 3;
      const [r, g, b] = [raw[start]!, raw[start + 1]!, raw[start + 2]!];
      return NAMES.map(([name, ...rgb]) => ({ name, far: Math.hypot(rgb[0]! - r, rgb[1]! - g, rgb[2]! - b) })).sort((one, two) => one.far - two.far)[0]!.name;
    },
  };
}

/** I quattro quarti di una foto fatta con `photo`: alto a sinistra, alto a destra, basso a sinistra, basso a destra. */
export const quarters = ({ at }: Pixels): string => [at(0.25, 0.25), at(0.75, 0.25), at(0.25, 0.75), at(0.75, 0.75)].join(' ');

/** Larghezza e altezza scritte in un JPEG. */
export function sizeOf(jpeg: Uint8Array): [number, number] {
  const bytes = Buffer.from(jpeg);
  assert.equal(bytes.readUInt16BE(0), 0xffd8, 'non è un JPEG');
  for (let at = 2; ; at += 2 + bytes.readUInt16BE(at + 2)) {
    const marker = bytes[at + 1]!;
    if (marker >= 0xc0 && marker <= 0xc3) return [bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5)];
  }
}

/** Un JPEG con solo le intestazioni: basta a chi ne legge le misure. */
export function fakeJpeg(width: number, height: number): Buffer {
  const frame = Buffer.from([0xff, 0xc0, 0, 17, 8, 0, 0, 0, 0, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  frame.writeUInt16BE(height, 5);
  frame.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), frame, Buffer.from([0xff, 0xd9]), Buffer.alloc(32)]);
}

/** Aggiunge a un JPEG un EXIF con il verso e, se c'è, la data di scatto. */
export function withExif(jpeg: Buffer, orientation: number, taken = '', zone = ''): Buffer {
  const text = (value: string): Buffer => Buffer.from(`${value}\0`);
  const field = (tag: number, type: number, count: number, value: number): Buffer => {
    const out = Buffer.alloc(12);
    out.writeUInt16LE(tag, 0);
    out.writeUInt16LE(type, 2);
    out.writeUInt32LE(count, 4);
    out.writeUInt32LE(value, 8);
    return out;
  };
  const count = (n: number): Buffer => Buffer.from([n, 0]);
  const end = Buffer.alloc(4);
  const dates = 38 + 2 + 24 + 4;
  const tiff = Buffer.concat([
    Buffer.from('II*\0\x08\0\0\0', 'latin1'), count(2), field(0x112, 3, 1, orientation), field(0x8769, 4, 1, 38), end,
    count(2), field(0x9003, 2, taken.length + 1, dates), field(0x9011, 2, zone.length + 1, dates + taken.length + 1), end, text(taken), text(zone),
  ]);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), head, body, jpeg.subarray(2)]);
}

/** Aspetta che l'analisi sia finita e restituisce il file com'è adesso. */
export async function analysed(nass: Nass, client: Client, id: string, timeout = 8000): Promise<FileJson> {
  await until("l'analisi finisce", () => nass.ctx.db.get<{ media_state: string }>('SELECT media_state FROM files WHERE id = ?', id)?.media_state !== 'pending', timeout);
  return client.ok(200, 'GET', `/files/${id}`);
}

/** Le copie ricavate dai file che sono nella cache. */
export function cached(nass: Nass, kind: 'thumbs' | 'audio' | 'work'): string[] {
  const root = nass.ctx.store.cache(kind);
  return existsSync(root) ? readdirSync(root, { recursive: true }).map(String).filter((name) => /\.\w+$/.test(name)).sort() : [];
}

export interface Fakes {
  dir: string;
  /** Le chiamate fatte finora: programma e argomenti, separati da spazi. */
  calls(program?: string): string[];
  set(program: string, script: string): void;
}

let launcher: string | null = null;
/**
 * Un programma finto: annota la chiamata e fa ciò che dice il testo accanto. È un file solo con tanti nomi, perché macOS controlla ogni eseguibile nuovo
 * la prima volta che parte, e ci mette un decimo di secondo e mezzo.
 */
function fakeProgram(): string {
  if (launcher) return launcher;
  const dir = mkdtempSync(join(tmpdir(), 'nass-programma-'));
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  launcher = join(dir, 'programma');
  writeFileSync(launcher, '#!/bin/sh\necho "${0##*/} $*" >> "${0%/*}/../chiamate.txt"\n. "${0%/*}/../${0##*/}.sh"\n', { mode: 0o755 });
  return launcher;
}

/** Al posto dei programmi veri, script finti: è l'unico modo di provare quelli che su questo computer non ci sono. Va chiamata prima di `startNass`. */
export function fakeTools(t: TestContext, scripts: Record<string, string>): Fakes {
  const dir = mkdtempSync(join(tmpdir(), 'nass-programmi-'));
  const log = join(dir, 'chiamate.txt');
  writeFileSync(log, '');
  mkdirSync(join(dir, 'bin'));
  const set = (program: string, script: string): void => {
    writeFileSync(join(dir, `${program}.sh`), script);
    if (!existsSync(join(dir, 'bin', program))) linkSync(fakeProgram(), join(dir, 'bin', program));
  };
  for (const [program, script] of Object.entries(scripts)) set(program, script);
  const before = process.env['PATH'];
  process.env['PATH'] = join(dir, 'bin');
  t.after(() => {
    process.env['PATH'] = before;
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, set, calls: (program = '') => readFileSync(log, 'utf8').split('\n').filter((line) => line && line.startsWith(program)) };
}
