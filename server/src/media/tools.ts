import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { totalmem } from 'node:os';
import { basename, join } from 'node:path';
import type { Log } from '../core/log.ts';

// I programmi esterni: ffmpeg e simili. Aprono file scelti dagli utenti, quindi girano sempre con un tempo massimo, a bassa priorità e pochi alla volta.
// Gli argomenti sono sempre un elenco, mai il testo di una shell, e i percorsi sempre assoluti.

/** Oltre, decodificare un'immagine chiederebbe più memoria di quanta ne ha un Raspberry. Un PNG di pochi KB può dichiarare miliardi di punti. */
export const MAX_PIXELS = 120_000_000;

/**
 * I soli formati che ffmpeg può aprire. Senza questo elenco li riconosce dal contenuto, e tra quelli che conosce ci sono playlist (concat, hls, dash…):
 * una "canzone.ogg" potrebbe nominare il file di un altro, e la conversione lo servirebbe a chi non può vederlo.
 */
const FORMATS = 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,asf,mpegts,mpeg,flv,mp3,aac,ac3,eac3,flac,ogg,wav,w64,aiff,caf,amr,ape,wv,tta,dsf,mpc,mpc8,'
  + 'jpeg_pipe,png_pipe,gif,webp_pipe,bmp_pipe,tiff_pipe';
/** Va prima di `-i`, con ffmpeg e con ffprobe. */
export const ONLY_KNOWN = ['-protocol_whitelist', 'file', '-format_whitelist', FORMATS];

/** Chi passa prima: chi sta aspettando, poi l'analisi dei file nuovi, poi le conversioni che nessuno ha ancora chiesto. */
export type Rank = 'waited' | 'analysis' | 'spare';
const RANKS: Rank[] = ['waited', 'analysis', 'spare'];

export interface Outcome {
  ok: boolean;
  stdout: string;
  /** Fermato dal tempo massimo, dallo spegnimento o dal sistema: del file non dice nulla. */
  isStopped: boolean;
  /** Fermato per lasciare il posto a chi aspettava: va ricominciato. */
  isPreempted: boolean;
}

/** Convertire una foto da 48 megapixel chiede centinaia di MB: con poca memoria, un programma alla volta. */
const SLOTS = totalmem() < 2.5e9 ? 1 : 2;
const MAX_OUTPUT = 4 * 1024 * 1024;

interface Running {
  rank: Rank;
  stop: (isPreempted?: boolean) => void;
}

export class Tools {
  readonly ffmpeg = find('ffmpeg');
  readonly ffprobe = find('ffprobe');
  readonly vips = find('vipsthumbnail');
  readonly heif = find('heif-convert') ?? find('heif-dec');
  readonly pdf = find('pdftoppm');
  #log: Log;
  #slots: number;
  #nice = find('nice');
  #running = new Set<Running>();
  #taken = 0;
  #waiting: Record<Rank, ((isMyTurn: boolean) => void)[]> = { waited: [], analysis: [], spare: [] };
  #isClosed = false;
  #tiles: Promise<boolean> | null = null;

  constructor(log: Log, slots = SLOTS) {
    this.#log = log;
    this.#slots = slots;
  }

  async run(program: string, args: string[], { rank = 'waited', timeout = 30_000, signal }: { rank?: Rank; timeout?: number; signal?: AbortSignal } = {}): Promise<Outcome> {
    const stopped = { ok: false, stdout: '', isStopped: true, isPreempted: false };
    if (!(await this.#enter(rank, signal))) return stopped;
    try {
      return this.#isClosed || signal?.aborted ? stopped : await this.#spawn(program, args, rank, timeout, signal);
    } finally {
      const next = RANKS.map((one) => this.#waiting[one]).find((queue) => queue.length)?.shift();
      if (next) next(true);
      else this.#taken--;
    }
  }

  /** Aspetta il proprio turno. `false` se nel frattempo non serve più. */
  #enter(rank: Rank, signal?: AbortSignal): Promise<boolean> {
    if (this.#isClosed || signal?.aborted) return Promise.resolve(false);
    if (this.#taken < this.#slots) {
      this.#taken++;
      return Promise.resolve(true);
    }
    // Con un posto solo, chi aspetta non può restare dietro a una conversione di minuti che nessuno ha chiesto: quella ricomincerà.
    if (rank === 'waited' && [...this.#running].every((one) => one.rank === 'spare')) for (const one of this.#running) one.stop(true);
    return new Promise((resolve) => {
      const queue = this.#waiting[rank];
      const turn = (isMyTurn: boolean): void => {
        signal?.removeEventListener('abort', giveUp);
        resolve(isMyTurn);
      };
      const giveUp = (): void => {
        queue.splice(queue.indexOf(turn), 1);
        turn(false);
      };
      queue.push(turn);
      signal?.addEventListener('abort', giveUp);
    });
  }

  #spawn(program: string, args: string[], rank: Rank, timeout: number, signal?: AbortSignal): Promise<Outcome> {
    return new Promise((resolve) => {
      const child = spawn(this.#nice ?? program, this.#nice ? ['-n', '15', program, ...args] : args, {
        stdio: ['ignore', 'pipe', 'pipe'], cwd: '/', detached: true,
        // libvips riconosce i formati dal contenuto, come ffmpeg: la prima variabile esclude quelli letti da librerie poco sicure, come ImageMagick.
        env: { PATH: process.env['PATH'], LANG: 'C.UTF-8', VIPS_BLOCK_UNTRUSTED: '1', VIPS_CONCURRENCY: '1' },
      });
      let isKilled = false;
      // `detached` gli dà un gruppo tutto suo, e si ferma il gruppo intero: il programma può essere uno script che ne ha avviato un altro.
      const kill = (): void => {
        isKilled = true;
        try {
          if (child.pid) process.kill(-child.pid, 'SIGKILL');
        } catch {
          // Ha già finito.
        }
      };
      let [isStopped, isPreempted] = [false, false];
      const running: Running = {
        rank,
        stop: (forOthers = false) => {
          isStopped = true;
          isPreempted ||= forOthers;
          kill();
        },
      };
      const stop = (): void => running.stop();
      const timer = setTimeout(() => {
        this.#log.warn(`${basename(program)} fermato dopo ${Math.round(timeout / 1000)} secondi: ${args.at(-1)}`);
        stop();
      }, timeout);
      this.#running.add(running);
      signal?.addEventListener('abort', stop);
      const done = (ok: boolean): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
        this.#running.delete(running);
        if (!ok && !isStopped) this.#log.debug(`${basename(program)} non riesce: ${args.at(-1)}`, stderr);
        resolve({ ok, stdout: Buffer.concat(out).toString('utf8'), isStopped, isPreempted });
      };
      const out: Buffer[] = [];
      let size = 0;
      let stderr = '';
      // Quando il sistema non ha più descrittori liberi le uscite non nascono nemmeno, e arriva solo `error`.
      child.stdout?.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_OUTPUT) kill();
        else out.push(chunk);
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderr.length < 4000) stderr += chunk.toString('utf8');
      });
      // Un processo che nasce proprio in quell'istante può sfuggire, e terrebbe occupato il posto: morto il primo, si ripete.
      child.on('exit', () => {
        if (isKilled) kill();
      });
      child.on('error', () => {
        isStopped = true;
        done(false);
      });
      child.on('close', (code, killed) => {
        // Fermato da altri: di solito è il sistema, a corto di memoria. 126 e 127: il programma non parte, per esempio durante un aggiornamento.
        if ((killed && size <= MAX_OUTPUT) || code === 126 || code === 127) isStopped = true;
        done(code === 0);
      });
    });
  }

  /**
   * ffmpeg sa ricomporre una foto HEIC? Le foto di iPhone sono fatte di tessere da 512×512, e prima della 8.1 ne prende una sola senza dire nulla:
   * meglio nessuna miniatura che un angolo della foto.
   */
  joinsTiles(): Promise<boolean> {
    if (!this.ffmpeg) return Promise.resolve(false);
    this.#tiles ??= this.run(this.ffmpeg, ['-version']).then(({ stdout, isStopped }) => {
      if (isStopped) this.#tiles = null;
      const [, major, minor] = /^ffmpeg version n?(\d+)\.(\d+)/.exec(stdout) ?? [];
      return Number(major) > 8 || (Number(major) === 8 && Number(minor) >= 1);
    });
    return this.#tiles;
  }

  /** Ferma tutto ciò che sta girando, e chi aspettava il suo turno. */
  close(): void {
    this.#isClosed = true;
    for (const { stop } of this.#running) stop();
    for (const rank of RANKS) for (const turn of this.#waiting[rank].splice(0)) turn(false);
  }
}

function find(program: string): string | null {
  for (const dir of (process.env['PATH'] ?? '').split(':')) {
    if (!dir.startsWith('/')) continue;
    try {
      accessSync(join(dir, program), constants.X_OK);
      return join(dir, program);
    } catch {
      // Non è qui.
    }
  }
  return null;
}
