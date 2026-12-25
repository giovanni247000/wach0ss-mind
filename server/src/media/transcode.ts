import { mkdir, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Content, Ctx } from '../core/context.ts';
import { ApiError } from '../core/errors.ts';
import { newId } from '../core/ids.ts';
import { cachePath, isCurrent } from './cache.ts';
import { findSound } from './probe.ts';
import { ONLY_KNOWN, type Tools } from './tools.ts';

// I brani che iPhone non sa leggere (ogg, opus, wma…) convertiti in AAC, in cache/audio. Uno alla volta e una sola volta: chi aspetta divide il risultato.

/** Quelli che il lettore di iOS apre così come sono. CAF no: lo saprebbe leggere, ma dal tipo non lo riconosce. */
export const NATIVE = new Set(['audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/flac', 'audio/wav', 'audio/aiff', 'audio/basic', 'audio/ac3', 'audio/eac3', 'audio/amr']);
export const needsConversion = ({ kind, mime }: Pick<Content, 'kind' | 'mime'>): boolean => kind === 'audio' && !NATIVE.has(mime);

export const LIMITS = {
  /** Quanto può restare in attesa una richiesta, in millisecondi. Oltre, il lettore dell'app si arrenderebbe. */
  wait: 20_000,
  /** Quanto può occupare la cache. */
  cache: 5 * 1024 ** 3,
};
/** Dopo quanti secondi richiedere un brano che non è ancora pronto. */
const RETRY_AFTER = 5;
/** Quando la colpa è del computer e non del file, dopo un po' si può riprovare. */
const PAUSE = 10 * 60_000;
const HOUR = 60 * 60_000;

const unplayable = (why: string): ApiError => new ApiError('transcode_unavailable', `Questo brano non si può riprodurre: ${why}`);
const diskFull = (): ApiError => new ApiError('insufficient_storage', 'Il disco del server è quasi pieno e il brano non si può convertire. Avvisa chi lo amministra.');

interface Refusal {
  error: ApiError;
  until: number;
}
/** `later`: nessuno l'aveva chiesto e adesso non c'è posto, oppure il server si sta spegnendo. */
type Result = 'done' | 'later' | Refusal;

interface Job {
  file: Content;
  /** Qualcuno lo sta ascoltando, o ci ha provato: non lascia più il posto agli altri. */
  isWanted: boolean;
  /** Fermato per lasciare il posto a qualcun altro: ricomincia dopo. */
  stop: AbortController;
  result: Promise<Result>;
  finish: (result: Result) => void;
}

export class Transcoder {
  #ctx: Ctx;
  #tools: Tools;
  #jobs = new Map<string, Job>();
  #current: Job | null = null;
  #working: Promise<void> | null = null;
  #refused = new Map<string, Refusal>();
  #isClosed = false;

  constructor(ctx: Ctx, tools: Tools) {
    this.#ctx = ctx;
    this.#tools = tools;
  }

  get canConvert(): boolean {
    return this.#tools.ffmpeg !== null && this.#tools.ffprobe !== null;
  }

  #path(file: Content): string {
    return cachePath(this.#ctx, 'audio', file, '.m4a');
  }

  /** Il brano convertito. Se non è pronto aspetta un po', poi risponde di richiederlo; la conversione intanto continua. */
  async playable(file: Content): Promise<{ path: string; mime: string; size: number }> {
    const ready = await this.#ready(file);
    if (ready) return ready;
    if (!this.canConvert) throw unplayable('sul server manca ffmpeg.');
    const refusal = this.#refused.get(this.#path(file));
    if (refusal && refusal.until > this.#ctx.now()) throw refusal.error;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<'later'>((resolve) => (timer = setTimeout(resolve, LIMITS.wait, 'later')));
    const result = await Promise.race([this.#add(file, true).result, late]);
    clearTimeout(timer);
    if (typeof result === 'object') throw result.error;
    const made = result === 'done' ? await this.#ready(file) : null;
    if (made) return made;
    throw new ApiError('not_ready', 'Il brano si sta preparando. Riprova tra poco.', { retry_after: RETRY_AFTER });
  }

  async #ready(file: Content): Promise<{ path: string; mime: string; size: number } | null> {
    const path = this.#path(file);
    const info = await stat(path).catch(() => null);
    if (!info) return null;
    // La data dice quando è servito l'ultima volta: se manca spazio si buttano i brani che nessuno ascolta da più tempo.
    const now = this.#ctx.now();
    if (info.mtimeMs < now - HOUR) await utimes(path, now / 1000, now / 1000).catch(() => {});
    return { path, mime: 'audio/mp4', size: info.size };
  }

  /** Converte un brano prima che qualcuno lo chieda, finché nella cache c'è posto. */
  async prepare(file: Content): Promise<void> {
    if (this.canConvert && needsConversion(file) && !this.#jobs.has(this.#path(file)) && !(await this.#ready(file))) this.#add(file, false);
  }

  #add(file: Content, isWanted: boolean): Job {
    const key = this.#path(file);
    let job = this.#jobs.get(key);
    if (!job) {
      const { promise, resolve } = Promise.withResolvers<Result>();
      this.#jobs.set(key, (job = { file, isWanted, stop: new AbortController(), result: promise, finish: resolve }));
    }
    job.isWanted ||= isWanted;
    // Chi ascolta non aspetta una conversione che nessuno ha chiesto.
    if (isWanted && this.#current && !this.#current.isWanted) this.#current.stop.abort();
    this.#start();
    return job;
  }

  #start(): void {
    this.#working ??= this.#work().finally(() => {
      this.#working = null;
      // Un brano può essere arrivato proprio mentre si finiva.
      if (this.#jobs.size && !this.#isClosed) this.#start();
    });
  }

  async #work(): Promise<void> {
    while (!this.#isClosed && this.#jobs.size) {
      const [key, job] = [...this.#jobs].find(([, one]) => one.isWanted) ?? [...this.#jobs][0]!;
      this.#current = job;
      const result = await this.#convert(job, key).catch((error: unknown): Refusal => {
        this.#ctx.log.error('Un brano non si riesce a convertire', error);
        return { error: unplayable('il server ha avuto un problema.'), until: this.#ctx.now() + PAUSE };
      });
      this.#current = null;
      if (result === 'later' && job.stop.signal.aborted && this.#jobs.has(key)) {
        job.stop = new AbortController();
        continue;
      }
      this.#jobs.delete(key);
      if (typeof result === 'object') {
        this.#refused.set(key, result);
        if (this.#refused.size > 2000) this.#refused.delete(this.#refused.keys().next().value!);
      }
      job.finish(result);
    }
    for (const job of this.#jobs.values()) job.finish('later');
    this.#jobs.clear();
  }

  async #convert(job: Job, target: string): Promise<Result> {
    const { store, config, now } = this.#ctx;
    const source = store.object(job.file.object);
    const sound = await findSound(this.#tools, source, job.isWanted ? 'waited' : 'analysis');
    if (sound === undefined) return { error: unplayable('il file è rovinato o in un formato sconosciuto.'), until: Number.MAX_SAFE_INTEGER };
    const slow = (): Result => (this.#isClosed || job.stop.signal.aborted ? 'later' : { error: unplayable('il server non riesce a convertirlo.'), until: now() + PAUSE });
    if (sound === null) return slow();

    const bitrate = sound.channels === 1 ? 96_000 : 192_000;
    const seconds = sound.duration ?? 600;
    const size = (seconds * bitrate) / 8;
    if (size > LIMITS.cache) return { error: unplayable('è troppo lungo per essere convertito.'), until: Number.MAX_SAFE_INTEGER };
    if (!job.isWanted && (await this.#songs()).total + size > LIMITS.cache) return 'later';
    if ((await store.disk()).free - size < config.minFreeBytes) return job.isWanted ? { error: diskFull(), until: now() } : 'later';

    const work = store.cache('work', newId());
    const made = join(work, 'out.m4a');
    try {
      await mkdir(work, { recursive: true, mode: 0o700 });
      const { ok, isStopped, isPreempted } = await this.#tools.run(this.#tools.ffmpeg!, [
        '-v', 'error', '-nostdin', '-y', '-threads', '1', ...ONLY_KNOWN, '-i', source, '-map', `0:${sound.stream}`,
        // Due canali e 48 kHz al massimo: ciò che ogni iPhone e ogni cuffia sanno riprodurre.
        '-af', 'aformat=channel_layouts=stereo|mono:sample_rates=48000|44100', '-c:a', 'aac', '-b:a', String(bitrate),
        '-map_metadata', '-1', '-movflags', '+faststart', '-f', 'ipod', made,
      ], { rank: job.isWanted ? 'waited' : 'spare', signal: job.stop.signal, timeout: 120_000 + seconds * 2000 });
      if (isPreempted) job.stop.abort();
      if (isStopped) return slow();
      if (!ok || (await store.sizeOf(made) ?? 0) < 1000) return { error: unplayable('il file è rovinato.'), until: Number.MAX_SAFE_INTEGER };
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await rename(made, target);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
    if (!isCurrent(this.#ctx, job.file)) await rm(target, { force: true });
    await this.#shrink(target);
    return 'done';
  }

  async #songs(): Promise<{ total: number; songs: { path: string; size: number; at: number }[] }> {
    const root = this.#ctx.store.cache('audio');
    const songs = [];
    for (const name of await readdir(root, { recursive: true })) {
      const info = await stat(join(root, name)).catch(() => null);
      if (info?.isFile()) songs.push({ path: join(root, name), size: info.size, at: info.mtimeMs });
    }
    return { total: songs.reduce((sum, song) => sum + song.size, 0), songs };
  }

  /** Se la cache è troppo grande butta i brani usati meno di recente, mai quello appena fatto. */
  async #shrink(latest: string): Promise<void> {
    const { total, songs } = await this.#songs();
    let excess = total - LIMITS.cache;
    for (const { path, size } of songs.sort((a, b) => a.at - b.at)) {
      if (excess <= 0) return;
      if (path === latest) continue;
      await rm(path, { force: true });
      excess -= size;
    }
  }

  /** Il file non c'è più, o ha un contenuto nuovo: la conversione di quello di prima non serve a nessuno. */
  forget(id: string): void {
    for (const [key, job] of this.#jobs) {
      if (job.file.id !== id || isCurrent(this.#ctx, job.file)) continue;
      this.#jobs.delete(key);
      if (this.#current === job) job.stop.abort();
      else job.finish('later');
    }
    for (const key of this.#refused.keys()) if (key.includes(id)) this.#refused.delete(key);
  }

  /** Aspetta che si fermi: i programmi li ferma `Tools.close`. */
  async close(): Promise<void> {
    this.#isClosed = true;
    await this.#working;
  }
}
