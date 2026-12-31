import { audience } from '../access/grants.ts';
import type { Ctx } from '../core/context.ts';
import { jsonList } from '../core/db.ts';
import { publish } from './model.ts';

// «Anna ha caricato 12 file», a chi ha chiesto di saperlo. Solo dei file che chi la riceve trova nel proprio archivio, e mai a chi li ha caricati.

/** In un oggetto perché le prove li possano cambiare. */
export const TIMES = {
  /** Quanto si aspetta dopo un file, per dire una volta sola di quelli che arrivano insieme. */
  quiet: 8_000,
  /** Un caricamento che non riceve nulla da così tanto non è più in corso. */
  stalled: 30_000,
  /** Anche se ne arrivano ancora, dopo così tanto si dice di quelli arrivati fin lì. */
  atMost: 5 * 60_000,
};

interface Batch {
  files: string[];
  since: number;
  timer: NodeJS.Timeout | null;
}

export class UploadNews {
  readonly #ctx: Ctx;
  readonly #batches = new Map<string, Batch>();

  constructor(ctx: Ctx) {
    this.#ctx = ctx;
  }

  /** È arrivato un file nuovo. Da chiamare a transazione conclusa. */
  add(userId: string, fileId: string): void {
    try {
      if (!this.#listeners(userId).length) return;
    } catch (error) {
      // Il file è arrivato: non poterlo dire agli altri non deve sembrare un caricamento fallito.
      return this.#ctx.log.warn('Non riesco a sapere a chi dire dei file che arrivano', error);
    }
    const batch = this.#batches.get(userId) ?? { files: [], since: this.#ctx.now(), timer: null };
    this.#batches.set(userId, batch);
    batch.files.push(fileId);
    this.#wait(userId, batch);
  }

  /** Chi vuole saperlo, tranne chi carica. */
  #listeners(userId: string): string[] {
    return this.#ctx.db.all<{ id: string }>('SELECT id FROM users WHERE notify_uploads = 1 AND active = 1 AND id <> ?', userId).map((row) => row.id);
  }

  #wait(userId: string, batch: Batch): void {
    if (batch.timer) clearTimeout(batch.timer);
    batch.timer = setTimeout(() => {
      if (this.#isStillSending(userId) && Math.abs(this.#ctx.now() - batch.since) < TIMES.atMost) this.#wait(userId, batch);
      else this.#tell(userId, batch);
    }, TIMES.quiet);
    batch.timer.unref();
  }

  #isStillSending(userId: string): boolean {
    return Boolean(this.#ctx.db.get('SELECT 1 FROM uploads WHERE user_id = ? AND file_id IS NULL AND updated_at > ?', userId, this.#ctx.now() - TIMES.stalled));
  }

  #tell(userId: string, batch: Batch): void {
    this.#batches.delete(userId);
    if (batch.timer) clearTimeout(batch.timer);
    const { db, log } = this.#ctx;
    try {
      const sender = db.get<{ id: string; display_name: string }>('SELECT id, display_name FROM users WHERE id = ?', userId);
      if (!sender) return;
      const visible = audience(db, batch.files);
      // Chi vede gli stessi file riceve la stessa notizia.
      const groups = new Map<string, { files: string[]; users: string[] }>();
      for (const listener of this.#listeners(userId)) {
        const files = batch.files.filter((file) => visible.get(file)?.has(listener));
        if (!files.length) continue;
        const group = groups.get(files.join()) ?? { files, users: [] };
        group.users.push(listener);
        groups.set(files.join(), group);
      }
      db.tx(() => {
        for (const { files, users } of groups.values()) {
          const named = db.all<{ id: string; name: string }>('SELECT f.id, f.name FROM json_each(?) j JOIN files f ON f.id = j.value ORDER BY j.key', jsonList(files.slice(0, 20)));
          publish(this.#ctx, null, { kind: 'upload', sender, files: named, count: files.length }, users);
        }
      });
    } catch (error) {
      log.warn('Non riesco a dire che sono arrivati dei file', error);
    }
  }

  /** Il server si ferma: ciò che aspettava si dice adesso. */
  close(): void {
    for (const [userId, batch] of [...this.#batches]) this.#tell(userId, batch);
  }
}
