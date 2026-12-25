import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Content, Ctx } from '../core/context.ts';
import { newId } from '../core/ids.ts';
import { cachePath, isCurrent } from './cache.ts';
import { readImage } from './image.ts';
import type { Picture } from './probe.ts';
import { MAX_PIXELS, ONLY_KNOWN, type Outcome, type Rank, type Tools } from './tools.ts';

// Le miniature: un JPEG per misura, in cache/thumbs. Si creano una volta sola, anche se le chiedono in molti nello stesso momento.

export type Size = 'small' | 'large';
const SIDES: Record<Size, number> = { small: 320, large: 1280 };

/** `later`: adesso non si può (manca il programma, il disco è pieno, ci ha messo troppo), ma del file non si è saputo nulla. */
export type Drawn = 'done' | 'impossible' | 'later';

/** Sotto, non si scrive nulla che si possa rifare: un disco pieno fa sembrare rovinati anche i file sani. */
const ROOM = 64 * 1024 * 1024;

type Attempt = (work: string) => Promise<Outcome>;

export class Thumbs {
  #ctx: Ctx;
  #tools: Tools;
  #drawing = new Map<string, Promise<Drawn>>();
  /** Quelle non riuscite: si riprova al massimo al prossimo avvio, non a ogni richiesta. */
  #failed = new Map<string, Drawn>();

  constructor(ctx: Ctx, tools: Tools) {
    this.#ctx = ctx;
    this.#tools = tools;
  }

  path(file: Pick<Content, 'id' | 'rev'>, size: Size): string {
    return cachePath(this.#ctx, 'thumbs', file, `-${size}.jpg`);
  }

  /** Crea la miniatura, o aspetta chi la sta già creando. `look` dice da dove ricavarla: `undefined` se adesso non si può sapere. */
  draw(file: Content, size: Size, rank: Rank, look: () => Promise<Picture | null | undefined>): Promise<Drawn> {
    const target = this.path(file, size);
    const failed = this.#failed.get(target);
    if (failed) return Promise.resolve(failed);
    let drawing = this.#drawing.get(target);
    if (!drawing) {
      drawing = this.#draw(file, target, SIDES[size], rank, look).finally(() => this.#drawing.delete(target));
      this.#drawing.set(target, drawing);
    }
    return drawing;
  }

  async #draw(file: Content, target: string, side: number, rank: Rank, look: () => Promise<Picture | null | undefined>): Promise<Drawn> {
    if ((await this.#ctx.store.disk()).free < ROOM) return 'later';
    const picture = await look();
    const result = picture ? await this.#create(this.#ctx.store.object(file.object), target, side, rank, picture) : picture === null ? 'impossible' : 'later';
    if (result === 'done') {
      // Eliminato o sostituito mentre si lavorava: di un file che non c'è più non deve restare nemmeno la miniatura.
      if (!isCurrent(this.#ctx, file)) await rm(target, { force: true });
    } else {
      this.#failed.set(target, result);
      if (this.#failed.size > 2000) this.#failed.delete(this.#failed.keys().next().value!);
    }
    return result;
  }

  async #create(source: string, target: string, side: number, rank: Rank, picture: Picture): Promise<Drawn> {
    const { attempts, isEquipped } = await this.#attempts(source, side, rank, picture);
    if (!attempts.length) return 'later';
    // Una cartella provvisoria sullo stesso disco: ciò che riesce va al suo posto in un colpo solo, e nessuno vede mai una miniatura a metà.
    const work = this.#ctx.store.cache('work', newId());
    let hasGivenUp = false;
    try {
      await mkdir(work, { recursive: true, mode: 0o700 });
      for (const attempt of attempts) {
        const { ok, isStopped } = await attempt(work);
        hasGivenUp ||= isStopped;
        const made = join(work, 'out.jpg');
        if (!ok || !(await isRight(made, side, picture))) continue;
        await mkdir(dirname(target), { recursive: true, mode: 0o700 });
        await rename(made, target);
        return 'done';
      }
    } finally {
      await rm(work, { recursive: true, force: true });
    }
    return hasGivenUp || !isEquipped ? 'later' : 'impossible';
  }

  /**
   * I modi di ricavarla con i programmi che ci sono, dal migliore; ognuno scrive `out.jpg` nella cartella che riceve.
   * `isEquipped`: c'è un programma adatto, quindi se nessuno riesce la colpa è del file.
   */
  async #attempts(source: string, side: number, rank: Rank, picture: Picture): Promise<{ attempts: Attempt[]; isEquipped: boolean }> {
    const { ffmpeg, vips, heif, pdf } = this.#tools;
    const attempts: Attempt[] = [];
    const run = (program: string, args: string[]): Promise<Outcome> => this.#tools.run(program, args, { rank });
    const draw = (input: string[], graph: string): Attempt => (work) =>
      run(ffmpeg!, [...FFMPEG, ...input, '-filter_complex', `${graph}${fit(side)},${ON_WHITE}[v]`, ...JPEG, join(work, 'out.jpg')]);
    const shrink = (input: string, work: string, ...options: string[]): Promise<Outcome> =>
      run(vips!, [input, '-s', `${side}x${side}>`, '-e', 'srgb', ...options, '-o', `${join(work, 'out.jpg')}[Q=80,strip,background=255]`]);

    if (picture.from === 'pdf') {
      if (pdf) attempts.push((work) => run(pdf, ['-jpeg', '-jpegopt', 'quality=80', '-singlefile', '-f', '1', '-l', '1', '-scale-to', String(side), source, join(work, 'out')]));
    } else if (picture.from === 'cover') {
      if (ffmpeg) attempts.push(draw(['-i', source], `[0:${picture.stream}]`));
    } else if (picture.from === 'video') {
      // Il fotogramma chiave più vicino, senza decodificare quelli in mezzo: con un video 4K un Raspberry ci metterebbe mezzo minuto.
      const frame = (at: number): Attempt => draw(['-noaccurate_seek', '-ss', at.toFixed(3), '-i', source], `[0:${picture.stream}]scale=w='max(1,round(iw*sar))':h=ih,setsar=1,`);
      if (ffmpeg) attempts.push(...[...new Set([picture.at, 0])].map(frame));
    } else {
      const { mime, width, height, orientation } = picture;
      if (vips) attempts.push((work) => shrink(source, work));
      if (['image/heic', 'image/heif', 'image/avif'].includes(mime)) {
        const canJoin = await this.#tools.joinsTiles();
        if (heif && (vips ?? ffmpeg)) {
          attempts.push(async (work) => {
            const outcome = await run(heif, ['-q', '90', source, join(work, 'whole.jpg')]);
            // Se nel file ci sono più immagini scrive whole-1.jpg, whole-2.jpg…
            const [whole] = (await readdir(work)).filter((name) => name.startsWith('whole')).sort();
            if (!outcome.ok || !whole) return { ...outcome, ok: false };
            // La foto esce già nel verso giusto, ma a volte con scritto ancora di girarla.
            if (vips) return shrink(join(work, whole), work, '--no-rotate');
            // Con l'estensione .jpg ffmpeg sceglierebbe il lettore di sequenze di immagini, che non è tra quelli permessi.
            await rename(join(work, whole), join(work, 'intera'));
            return draw(['-noautorotate', '-i', join(work, 'intera')], '[0:v:0]')(work);
          });
        }
        if (canJoin) attempts.push(draw(['-i', source], '[0:g:0]'));
        // Le immagini non divise in tessere le legge anche ffmpeg 7. `crop` fallisce se ciò che si è letto è più piccolo della foto intera.
        const [across, down] = orientation >= 5 ? [height, width] : [width, height];
        if (ffmpeg) attempts.push(draw(['-noautorotate', '-i', source], `[0:v:0]crop=${across}:${down}:0:0,${TURNS[orientation]}`));
        return { attempts, isEquipped: (vips ?? heif) !== null || canJoin };
      }
      if (ffmpeg && BY_FFMPEG.has(mime)) attempts.push(draw(['-noautorotate', '-i', source], `[0:v:0]${TURNS[orientation]}`));
    }
    return { attempts, isEquipped: attempts.length > 0 };
  }

  forget(id: string): void {
    for (const target of this.#failed.keys()) if (target.includes(id)) this.#failed.delete(target);
  }

  /** Aspetta chi sta ancora scrivendo. */
  async close(): Promise<void> {
    await Promise.allSettled(this.#drawing.values());
  }
}

const FFMPEG = ['-v', 'error', '-nostdin', '-y', '-threads', '1', ...ONLY_KNOWN, '-max_pixels', String(MAX_PIXELS)];
const JPEG = ['-map', '[v]', '-frames:v', '1', '-map_metadata', '-1', '-threads', '1', '-q:v', '4', '-f', 'mjpeg'];
const BY_FFMPEG = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/bmp', 'image/tiff']);
/** I giri di EXIF, da 1 a 8. Le versioni di ffmpeg di Debian non li applicano da sole alle foto. */
const TURNS = ['', '', 'hflip,', 'hflip,vflip,', 'vflip,', 'transpose=0,', 'transpose=1,', 'transpose=3,', 'transpose=2,'];
/** Dentro un quadrato, senza mai ingrandire né scendere sotto un punto. */
const fit = (side: number): string => `scale=${['w', 'h'].map((edge) => `${edge}='max(1,round(i${edge}*min(1,${side}/max(iw,ih))))'`).join(':')}`;
/** Il JPEG non ha trasparenza: senza uno sfondo diventerebbe nera. `drawbox=replace=1`, più ovvio, fa cadere l'ffmpeg 5.1 di Debian 12. */
const ON_WHITE = 'format=rgba,split[a][b];[b]lutrgb=r=255:g=255:b=255:a=255[w];[w][a]overlay=format=rgb,format=yuvj420p';

/** Il risultato è un'immagine intera della misura giusta? Alcune versioni di ffmpeg danno una tessera sola di una foto e dicono che è andata bene. */
async function isRight(path: string, side: number, picture: Picture): Promise<boolean> {
  const made = await readImage(path).catch(() => null);
  if (!made?.width || !made.height || Math.max(made.width, made.height) > side + 1) return false;
  if (picture.from !== 'photo') return true;
  // Un punto di differenza è solo arrotondamento. L'anteprima dentro un RAW può avere proporzioni un po' diverse dalla foto.
  const slack = picture.mime.startsWith('image/x-') ? side * 0.1 : 1.5;
  const scale = Math.max(made.width, made.height) / Math.max(picture.width, picture.height);
  return Math.abs(picture.width * scale - made.width) <= slack && Math.abs(picture.height * scale - made.height) <= slack;
}
