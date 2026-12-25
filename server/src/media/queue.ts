import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate as breathe } from 'node:timers/promises';
import type { Content, Ctx, Media } from '../core/context.ts';
import { jsonList } from '../core/db.ts';
import { searchKey } from '../core/names.ts';
import { changeFiles } from '../files/changes.ts';
import type { MediaInfo } from '../files/model.ts';
import { forgetCopies, isCurrent } from './cache.ts';
import { inspect } from './probe.ts';
import { Thumbs, type Size } from './thumbs.ts';
import { Tools } from './tools.ts';
import { NATIVE, needsConversion, Transcoder } from './transcode.ts';

// L'analisi dei file nuovi: durata, titolo, misure, miniatura. Uno alla volta e a bassa priorità; la coda vera è `media_state = 'pending'` nel database,
// e ciò che un riavvio interrompe riparte da lì.

/** Quanti risultati si scrivono insieme: su una scheda SD ogni transazione costa, e mille foto caricate sarebbero mille transazioni. */
const BATCH = 25;
const FLUSH_AFTER = 1000;

interface Analysed {
  file: Content;
  media: MediaInfo | null;
  hasThumbnail: boolean;
  /** `false`: per la miniatura manca un programma. Quando ci sarà, l'analisi si rifà. */
  isFinal: boolean;
}

interface MediaQueue extends Media {
  resume(): Promise<void>;
}

export function createMedia(ctx: Ctx): MediaQueue {
  const tools = new Tools(ctx.log);
  const thumbs = new Thumbs(ctx, tools);
  const audio = new Transcoder(ctx, tools);
  /** I file appena arrivati, e quelli rimasti dall'ultimo spegnimento: prima i nuovi, che qualcuno sta guardando. */
  const [fresh, backlog] = [new Set<string>(), new Set<string>()];
  let results: Analysed[] = [];
  let since = 0;
  let working: Promise<void> | null = null;
  let isClosed = false;

  const hasWork = (): boolean => fresh.size + backlog.size > 0 && !isClosed;

  function start(): void {
    // Al prossimo giro: chi ha appena registrato un file risponde prima al telefono.
    working ??= breathe().then(work).finally(() => {
      working = null;
      // Un file può essere arrivato proprio mentre si finiva.
      if (hasWork()) start();
    });
  }

  async function work(): Promise<void> {
    while (hasWork()) {
      const queue = fresh.size ? fresh : backlog;
      const [id] = queue;
      queue.delete(id!);
      await analyse(id!);
      if (results.length >= BATCH || performance.now() - since > FLUSH_AFTER || !hasWork()) flush();
      // Con molti file che non si possono analizzare qui non si aspetta mai nulla: si lascia comunque rispondere il server.
      await breathe();
    }
    flush();
  }

  /** Con i programmi che ci sono, di questo file c'è ancora qualcosa da scoprire? Le misure delle foto le legge il server da solo. */
  function canLearn({ kind, mime, media }: Content & { media: string | null }): boolean {
    if (mime === 'application/pdf') return tools.pdf !== null;
    return kind === 'image' ? !media || (tools.vips ?? tools.ffmpeg) !== null : tools.ffprobe !== null;
  }

  async function analyse(id: string): Promise<void> {
    const file = ctx.db.get<Content & { media: string | null }>("SELECT id, rev, object, kind, mime, ext, size, media FROM files WHERE id = ? AND media_state = 'pending'", id);
    if (!file || !canLearn(file)) return;
    try {
      const found = await inspect(tools, ctx.store.object(file.object), file, 'analysis');
      if (!found) return; // fermato a metà: si riprova al prossimo avvio
      const { picture } = found;
      const drawn = picture ? await thumbs.draw(file, 'small', 'analysis', async () => picture) : 'impossible';
      if (isClosed) return;
      const media = found.media && file.kind === 'audio' ? { ...found.media, has_cover: drawn === 'done' } : found.media;
      if (!results.length) since = performance.now();
      results.push({ file, media, hasThumbnail: drawn === 'done', isFinal: drawn !== 'later' });
    } catch (error) {
      // Eliminato o sostituito mentre lo si guardava.
      if (isCurrent(ctx, file)) ctx.log.error(`Il file ${id} non si riesce ad analizzare`, error);
    }
  }

  function flush(): void {
    const batch = results;
    results = [];
    if (!batch.length) return;
    try {
      ctx.db.tx(() => {
        for (const { file, isFinal } of batch) {
          if (isFinal) ctx.db.run("UPDATE files SET media_state = 'done' WHERE id = ? AND rev = ?", file.id, file.rev);
        }
        // Chi ha il file sul telefono viene avvisato solo se c'è qualcosa di nuovo da mostrare.
        const news = batch.filter(({ media, hasThumbnail }) => media || hasThumbnail);
        if (!news.length) return;
        changeFiles(ctx, null, news.map(({ file }) => file.id), () => {
          for (const { file, media, hasThumbnail } of news) {
            // Il nome si rilegge adesso: durante l'analisi può essere cambiato, e se è cambiato il contenuto tutto questo non vale più.
            const row = ctx.db.get<{ name: string }>('SELECT name FROM files WHERE id = ? AND rev = ?', file.id, file.rev);
            if (!row) continue;
            ctx.db.run(
              'UPDATE files SET media = ?, search = ?, has_thumbnail = ? WHERE id = ?',
              media && JSON.stringify(media), searchKey(row.name, media?.title, media?.artist, media?.album), hasThumbnail ? 1 : 0, file.id,
            );
          }
        });
      });
    } catch (error) {
      ctx.log.error('I risultati di un\'analisi non si riescono a salvare', error);
      return;
    }
    for (const { file, media } of batch) if (media) void prepare(file);
  }

  const prepare = (file: Content): Promise<void> => audio.prepare(file).catch((error: unknown) => ctx.log.error('Un brano non si riesce a preparare', error));

  return {
    features: { thumbnails: (tools.vips ?? tools.ffmpeg) !== null, media: tools.ffprobe !== null, transcode: audio.canConvert },

    enqueue(fileId) {
      if (isClosed) return;
      fresh.add(fileId);
      start();
    },

    async thumbnail(file, size: Size) {
      const path = thumbs.path(file, size);
      if ((await ctx.store.sizeOf(path)) !== null) return path;
      const row = ctx.db.get<{ media_state: string; has_thumbnail: number }>('SELECT media_state, has_thumbnail FROM files WHERE id = ? AND rev = ?', file.id, file.rev);
      // Già provato, o non c'è nulla da mostrare: non si riprova a ogni richiesta.
      if (!row || row.media_state === 'none' || (row.media_state === 'done' && !row.has_thumbnail)) return null;
      const drawn = await thumbs.draw(file, size, 'waited', async () => (await inspect(tools, ctx.store.object(file.object), file, 'waited'))?.picture);
      return drawn === 'done' ? path : null;
    },

    async playable(file, always = false) {
      return needsConversion(file) || (always && file.kind === 'audio') ? audio.playable(file) : { path: ctx.store.object(file.object), mime: file.mime, size: file.size };
    },

    forget(fileId) {
      fresh.delete(fileId);
      backlog.delete(fileId);
      thumbs.forget(fileId);
      audio.forget(fileId);
      forgetCopies(ctx, fileId).catch((error: unknown) => ctx.log.warn('Le copie ricavate da un file sono rimaste nella cache', error));
    },

    async resume() {
      // Copie rimaste a metà quando il server si è fermato: quelle in corso adesso sono di pochi minuti fa.
      const folder = ctx.store.cache('work');
      for (const name of await readdir(folder).catch(() => [])) {
        const info = await stat(join(folder, name)).catch(() => null);
        if (info && info.mtimeMs < ctx.now() - 60 * 60_000) await rm(join(folder, name), { recursive: true, force: true });
      }
      for (const { id } of ctx.db.all<{ id: string }>("SELECT id FROM files WHERE media_state = 'pending'")) backlog.add(id);
      start();
      // I brani analizzati e non ancora convertiti, dai più recenti.
      const songs = ctx.db.all<Content>(
        `SELECT id, rev, object, kind, mime, ext, size FROM files WHERE kind = 'audio' AND trashed_at IS NULL AND media_state = 'done' AND media IS NOT NULL
           AND mime NOT IN (SELECT value FROM json_each(?)) ORDER BY id DESC LIMIT 500`,
        jsonList(NATIVE),
      );
      for (const song of songs) await prepare(song);
    },

    async close() {
      isClosed = true;
      tools.close();
      await Promise.all([working, thumbs.close(), audio.close()]);
    },
  };
}

/** Riprende le analisi e le conversioni che l'ultimo spegnimento ha interrotto. Da chiamare all'avvio, senza aspettarla. */
export const resumeMedia = (ctx: Ctx): Promise<void> => (ctx.media as MediaQueue).resume();
