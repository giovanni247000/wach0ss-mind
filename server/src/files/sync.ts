import { inLibrary, viewer } from '../access/grants.ts';
import type { Ctx } from '../core/context.ts';
import { jsonList } from '../core/db.ts';
import type { AuthUser, Router } from '../core/router.ts';
import { queryInt } from '../core/validate.ts';
import { openCursor, sealCursor } from './cursor.ts';
import { readFolders, type FolderJson } from './folders.ts';
import { smallest } from './list.ts';
import { fileJson, selectFiles, type FileJson } from './model.ts';
import { REACH } from './summary.ts';

export interface SyncPage {
  cursor: string;
  more: boolean;
  reset: boolean;
  folders: { upserted: FolderJson[]; deleted: string[] };
  files: { upserted: FileJson[]; deleted: string[] };
}

/**
 * Un punto nel diario dell'utente: numero e ora di una sua riga. Vale finché quella riga c'è. Si accorcia solo dall'inizio (`trimJournal`),
 * quindi se c'è lei ci sono anche tutte quelle dopo. L'ora smaschera un punto preso prima di ripristinare una copia vecchia dell'archivio,
 * dove lo stesso numero può essere toccato a un'altra riga.
 */
type Point = [seq: number, at: number];
/** Con l'elenco completo a metà, anche da dove riprendere: prima le cartelle, poi i file, in ordine di id. */
type Cursor = Point | [...Point, phase: 'folders' | 'files', after: string];

const KEEP_FOR = 60 * 24 * 60 * 60_000;
const KEEP_ROWS = 20_000;
const CHUNK = 2000;

/**
 * Un cursore vale solo per la copia dell'archivio in cui è nato: chi fa una copia di sicurezza ci scrive un `sync_epoch` nuovo. Numero e ora non bastano:
 * un telefono che stava leggendo l'elenco ha un punto di prima della copia ma dati di dopo, e se quella copia venisse rimessa li terrebbe per sempre.
 */
const scopeOf = (ctx: Ctx, user: AuthUser): string =>
  JSON.stringify(['sync', user.id, ctx.db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'sync_epoch'")?.value ?? null]);
const seal = (ctx: Ctx, user: AuthUser, cursor: Cursor): string => sealCursor(ctx, scopeOf(ctx, user), cursor);

function newest(ctx: Ctx, user: AuthUser): Point {
  const read = (): { seq: number; at: number } | undefined => ctx.db.get('SELECT seq, at FROM changes WHERE user_id = ? ORDER BY seq DESC LIMIT 1', user.id);
  let row = read();
  if (!row) {
    // Un punto è sempre una riga: a chi non ne ha ancora se ne dà una, che non racconta nulla.
    ctx.db.run("INSERT INTO changes (user_id, kind, at) VALUES (?, 'reset', ?)", user.id, ctx.now());
    row = read()!;
  }
  return [row.seq, row.at];
}

/** Da quel punto si può ancora proseguire? No se il diario è stato accorciato, o se nel frattempo sono cambiati i permessi. */
function isAlive(ctx: Ctx, user: AuthUser, [seq, at]: Cursor): boolean {
  const { alive } = ctx.db.get<{ alive: number }>(
    `SELECT EXISTS (SELECT 1 FROM changes WHERE seq = :seq AND user_id = :user AND at = :at)
       AND NOT EXISTS (SELECT 1 FROM changes WHERE user_id = :user AND seq > :seq AND kind = 'reset') AS alive`,
    { user: user.id, seq, at },
  )!;
  return alive === 1;
}

const page = (cursor: string, more: boolean): SyncPage => ({ cursor, more, reset: false, folders: { upserted: [], deleted: [] }, files: { upserted: [], deleted: [] } });

/** I file indicati, tra quelli che l'utente ha nei suoi elenchi. */
const libraryFiles = (ctx: Ctx, user: AuthUser, ids: string[]): FileJson[] =>
  ctx.db.all(selectFiles(`f.id IN (SELECT value FROM json_each(?)) AND ${inLibrary()}`), viewer(user), jsonList(ids)).map(fileJson);

/** L'elenco completo, a pagine. Finito quello, le novità partono da `start`: ciò che è cambiato nel frattempo arriva allora. */
function snapshot(ctx: Ctx, user: AuthUser, start: Point, phase: 'folders' | 'files', after: string, limit: number): SyncPage {
  const folders = phase === 'folders' ? folderIds(ctx, user, after, limit + 1) : [];
  let files: string[] = [];
  let next: Cursor = start;
  if (folders.length > limit) {
    folders.pop();
    next = [...start, 'folders', folders.at(-1)!];
  } else {
    const [room, from] = [limit - folders.length, phase === 'files' ? after : ''];
    files = libraryIds(ctx, user, from, room + 1);
    if (files.length > room) {
      files.pop();
      next = [...start, 'files', files.at(-1) ?? from];
    }
  }
  const pending = ctx.db.get('SELECT 1 FROM changes WHERE user_id = ? AND seq > ? LIMIT 1', user.id, start[0]) !== undefined;
  const out = page(seal(ctx, user, next), next !== start || pending);
  out.folders.upserted = readFolders(ctx, user, folders);
  out.files.upserted = libraryFiles(ctx, user, files);
  return out;
}

const folderIds = (ctx: Ctx, user: AuthUser, after: string, limit: number): string[] =>
  ctx.db.all<{ id: string }>('SELECT id FROM folders WHERE user_id = ? AND id > ? ORDER BY id LIMIT ?', user.id, after, limit).map((row) => row.id);

function libraryIds(ctx: Ctx, user: AuthUser, after: string, limit: number): string[] {
  const params = { ...viewer(user), after, limit };
  const few = user.role === 'admin' ? null : smallest(ctx, [REACH], params);
  const id = few ? '+f.id' : 'f.id';
  const sql = `SELECT f.id FROM files f WHERE ${few ? `f.id IN (${few}) AND` : ''} ${id} > :after AND ${inLibrary()} ORDER BY ${id} LIMIT :limit`;
  return ctx.db.all<{ id: string }>(sql, params).map((row) => row.id);
}

/** Le novità dopo un punto. Il diario dice solo quali elementi guardare: contano i permessi e i dati di adesso. */
function delta(ctx: Ctx, user: AuthUser, start: Point, limit: number): SyncPage {
  const rows = ctx.db.all<{ seq: number; at: number; kind: string; entity_id: string }>(
    'SELECT seq, at, kind, entity_id FROM changes WHERE user_id = ? AND seq > ? ORDER BY seq LIMIT ?', user.id, start[0], limit + 1,
  );
  const more = rows.length > limit;
  if (more) rows.pop();
  const last = rows.at(-1);
  const out = page(seal(ctx, user, last ? [last.seq, last.at] : start), more);
  const changed = (kind: string): string[] => [...new Set(rows.filter((row) => row.kind === kind).map((row) => row.entity_id))];
  const [folders, files] = [changed('folder'), changed('file')];
  out.folders.upserted = readFolders(ctx, user, folders);
  out.folders.deleted = missing(folders, out.folders.upserted);
  out.files.upserted = libraryFiles(ctx, user, files);
  out.files.deleted = missing(files, out.files.upserted);
  return out;
}

function missing(ids: string[], found: { id: string }[]): string[] {
  const known = new Set(found.map((item) => item.id));
  return ids.filter((id) => !known.has(id));
}

function syncFiles(ctx: Ctx, user: AuthUser, query: URLSearchParams): SyncPage {
  const limit = queryInt(query, 'limit', 500, 1, 1000);
  const text = query.get('cursor');
  if (!text) return snapshot(ctx, user, newest(ctx, user), 'folders', '', limit);
  const cursor = openCursor(ctx, scopeOf(ctx, user), text) as Cursor | undefined;
  // Ritoccato, di un altro utente o troppo vecchio: si riparte. Il cursore della risposta è già l'inizio di un elenco nuovo.
  if (!cursor || !isAlive(ctx, user, cursor)) return { ...page(seal(ctx, user, [...newest(ctx, user), 'folders', '']), true), reset: true };
  const [seq, at, phase, after] = cursor;
  return phase ? snapshot(ctx, user, [seq, at], phase, after!, limit) : delta(ctx, user, [seq, at], limit);
}

/**
 * Per i lavori notturni: accorcia il diario di ogni utente, sempre dall'inizio. Restano almeno la riga più nuova (chi è aggiornato non deve ricominciare)
 * e ciò che serve a un telefono spento da qualche settimana. Oltre, rileggere tutto costa meno che seguire le modifiche una a una.
 */
export async function trimJournal(ctx: Ctx): Promise<number> {
  let removed = 0;
  for (const { id: user } of ctx.db.all<{ id: string }>('SELECT id FROM users')) {
    const { cut } = ctx.db.get<{ cut: number | null }>(
      `SELECT min((SELECT max(seq) - 1 FROM changes WHERE user_id = :user), max(
         ifnull((SELECT seq FROM changes WHERE user_id = :user AND at < :old ORDER BY seq DESC LIMIT 1), 0),
         ifnull((SELECT seq FROM changes WHERE user_id = :user ORDER BY seq DESC LIMIT 1 OFFSET :keep), 0),
         ifnull((SELECT max(seq) - 1 FROM changes WHERE user_id = :user AND kind = 'reset'), 0))) AS cut`,
      { user, old: ctx.now() - KEEP_FOR, keep: KEEP_ROWS },
    )!;
    if (cut === null) continue;
    for (let n = CHUNK; n === CHUNK; removed += n) {
      n = ctx.db.run('DELETE FROM changes WHERE seq IN (SELECT seq FROM changes WHERE user_id = ? AND seq <= ? ORDER BY seq LIMIT ?)', user, cut, CHUNK);
      await new Promise((resolve) => setImmediate(resolve));
    }
  }
  return removed;
}

export function register(router: Router, ctx: Ctx): void {
  router.get('/sync/files', 'user', (req) => syncFiles(ctx, req.user, req.query));
  router.get('/sync/cursor', 'user', (req) => ({ cursor: seal(ctx, req.user, newest(ctx, req.user)) }));
}
