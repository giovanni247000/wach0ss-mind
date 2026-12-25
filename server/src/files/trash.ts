import { inTrash, isPrivate, viewer } from '../access/grants.ts';
import { forgetNames, record, type Action } from '../admin/activity.ts';
import type { Ctx } from '../core/context.ts';
import { jsonList } from '../core/db.ts';
import type { AuthUser, Req, Router } from '../core/router.ts';
import { queryInt } from '../core/validate.ts';
import { changeFiles } from './changes.ts';
import { sealCursor } from './cursor.ts';
import { readCursor, type Page } from './list.ts';
import { readFile, readFiles, requireFile, type FileJson } from './model.ts';

const DAY = 24 * 60 * 60_000;
/** Quanti file eliminare per volta: tra un blocco e l'altro il server risponde agli altri. */
const CHUNK = 200;

export interface Named {
  id: string;
  name: string;
}
interface Doomed extends Named {
  object: string;
}

/** Una riga nel registro per ogni operazione: con il nome se il file è uno, con il numero se sono tanti. */
export function logFiles(ctx: Ctx, userId: string | null, action: Action, files: Named[], detail: Record<string, unknown> = {}, count = files.length): void {
  if (count === 1) record(ctx, userId, action, { type: 'file', id: files[0]!.id, name: files[0]!.name }, detail);
  else if (count > 1) record(ctx, userId, action, null, { count });
}

// Le tre operazioni ricevono file già controllati con `requireFile` e vanno chiamate nella stessa transazione del controllo.

export function trashFiles(ctx: Ctx, req: Req, files: Named[]): void {
  const ids = files.map((file) => file.id);
  const now = ctx.now();
  changeFiles(ctx, req.session.id, ids, () => {
    ctx.db.run('UPDATE files SET trashed_at = ?, trashed_by = ?, updated_at = ? WHERE id IN (SELECT value FROM json_each(?))', now, req.user.id, now, jsonList(ids));
  });
  logFiles(ctx, req.user.id, 'file.trash', files);
}

/** I file tornano dov'erano per ognuno: nel cestino hanno tenuto classi e cartelle. Una versione precedente diventa un file come gli altri. */
export function restoreFiles(ctx: Ctx, req: Req, files: Named[]): void {
  const ids = files.map((file) => file.id);
  changeFiles(ctx, req.session.id, ids, () => {
    ctx.db.run(
      'UPDATE files SET trashed_at = NULL, trashed_by = NULL, version_of = NULL, updated_at = ? WHERE id IN (SELECT value FROM json_each(?))',
      ctx.now(), jsonList(ids),
    );
  });
  logFiles(ctx, req.user.id, 'file.restore', files);
}

/** Toglie le righe. I contenuti si eliminano dopo, con `removeContents`: se la transazione fallisse, il file deve esserci ancora tutto. */
export function purgeFiles(ctx: Ctx, userId: string | null, files: Named[], count = files.length): void {
  const ids = jsonList(files.map((file) => file.id));
  logFiles(ctx, userId, 'file.purge', files, {}, count);
  if (count !== 1) forgetNames(ctx, `SELECT f.id FROM files f WHERE f.id IN (SELECT value FROM json_each(:ids)) AND ${isPrivate()}`, { ids });
  // Nessuno li aveva più tra i suoi file: niente diario e niente segnali.
  ctx.db.run('DELETE FROM files WHERE id IN (SELECT value FROM json_each(?))', ids);
}

/** Un contenuto che non si riesce a togliere resta senza riga, e ci pensa la pulizia notturna: per chi ha chiesto, il file è eliminato. */
export async function removeContents(ctx: Ctx, files: Doomed[]): Promise<void> {
  for (const { id, object } of files) {
    try {
      ctx.media.forget(id);
      await ctx.store.remove(object);
    } catch (error) {
      ctx.log.warn('Un contenuto eliminato è rimasto sul disco', error);
    }
  }
}

/** Elimina ciò che era nel cestino fino a quel momento. Ogni blocco rilegge la situazione: un file ripristinato intanto si salva. */
async function purgeUntil(ctx: Ctx, userId: string | null, until: number): Promise<number> {
  let removed = 0;
  for (;;) {
    const files = ctx.db.tx(() => {
      const found = ctx.db.all<Doomed>('SELECT id, name, object FROM files WHERE trashed_at <= ? ORDER BY trashed_at, id LIMIT ?', until, CHUNK);
      if (!found.length) return found;
      // Una riga sola nel registro, già con il totale: se il server si fermasse a metà, resterebbe comunque scritto chi ha eliminato.
      const count = removed ? 0 : ctx.db.get<{ n: number }>('SELECT count(*) AS n FROM files WHERE trashed_at <= ?', until)!.n;
      purgeFiles(ctx, userId, found, count);
      return found;
    });
    if (!files.length) return removed;
    await removeContents(ctx, files);
    removed += files.length;
  }
}

/** Per i lavori notturni: elimina ciò che è nel cestino da più di `trash_days` giorni. Restituisce quanti file. */
export const purgeExpired = (ctx: Ctx): Promise<number> => purgeUntil(ctx, null, ctx.now() - ctx.settings.get('trash_days') * DAY);

/**
 * L'orologio è saltato di `delta` millisecondi. Un Raspberry si riaccende con l'ora di quando è stato spento, e quella giusta arriva dalla rete:
 * senza correggere la data, un file eliminato in quel momento risulterebbe nel cestino da settimane e la notte stessa sparirebbe per sempre.
 * `since` è l'inizio del periodo con l'ora sbagliata.
 */
export const shiftTrash = (ctx: Ctx, delta: number, since: number): number =>
  ctx.db.run('UPDATE files SET trashed_at = trashed_at + :delta WHERE trashed_at BETWEEN :since AND :until', { delta, since, until: ctx.now() - delta });

/** `GET /trash`, dal più recente. */
function listTrash(ctx: Ctx, user: AuthUser, query: URLSearchParams): Page<FileJson> {
  const limit = queryInt(query, 'limit', 100, 1, 200);
  const scope = JSON.stringify(['trash', user.id]);
  const [at, after] = readCursor<[number, string]>(ctx, query, scope) ?? [Number.MAX_SAFE_INTEGER, ''];
  const rows = ctx.db.all<{ id: string; at: number }>(
    `SELECT f.id, f.trashed_at AS at FROM files f WHERE (f.trashed_at, f.id) < (:at, :after) AND ${inTrash()} ORDER BY f.trashed_at DESC, f.id DESC LIMIT :limit`,
    { ...viewer(user), at, after, limit: limit + 1 },
  );
  const last = rows.length > limit ? rows[limit - 1]! : null;
  return { items: readFiles(ctx, user, rows.slice(0, limit).map((row) => row.id)), next_cursor: last && sealCursor(ctx, scope, [last.at, last.id]) };
}

export function register(router: Router, ctx: Ctx): void {
  router.get('/trash', 'user', (req) => listTrash(ctx, req.user, req.query));

  router.delete('/files/:id', 'user', (req) => {
    ctx.db.tx(() => trashFiles(ctx, req, [requireFile(ctx, req.user, req.params['id']!, 'delete')]));
  });

  router.post('/files/:id/restore', 'user', (req) => {
    const id = req.params['id']!;
    ctx.db.tx(() => restoreFiles(ctx, req, [requireFile(ctx, req.user, id, 'restore')]));
    return readFile(ctx, req.user, id);
  });

  router.delete('/trash/:id', 'user', async (req) => {
    const file = ctx.db.tx(() => {
      const found = requireFile(ctx, req.user, req.params['id']!, 'purge');
      purgeFiles(ctx, req.user.id, [found]);
      return found;
    });
    await removeContents(ctx, [file]);
  });

  router.delete('/trash', 'admin', async (req) => {
    await purgeUntil(ctx, req.user.id, ctx.now());
  });
}
