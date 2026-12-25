import { setImmediate as pause } from 'node:timers/promises';
import { viewer } from '../access/grants.ts';
import { record } from '../admin/activity.ts';
import { label, maybe, tell } from '../admin/users.ts';
import { authenticate } from '../auth/sessions.ts';
import type { Ctx } from '../core/context.ts';
import { jsonList } from '../core/db.ts';
import { ApiError, forbidden, invalid } from '../core/errors.ts';
import { newId } from '../core/ids.ts';
import { alphabetical } from '../core/names.ts';
import { created, type AuthUser, type Req, type Router } from '../core/router.ts';
import { bool, id, int, list, object, optional } from '../core/validate.ts';
import type { FileJson } from '../files/model.ts';
import { circlesOf, indexReady, libraryFiles, needMusic } from './library.ts';

export interface PlaylistJson {
  id: string;
  name: string;
  owner_id: string;
  shared: boolean;
  track_count: number;
  duration: number;
  cover_file_ids: string[];
  can_edit: boolean;
  created_at: number;
  updated_at: number;
}
export interface PlaylistDetail {
  playlist: PlaylistJson;
  items: { id: string; file: FileJson }[];
}

const LONGEST = 5000;
/** Distanza tra due brani vicini: inserirne altri in mezzo non sposta quelli che ci sono già. Più di LONGEST, così dopo aver rinumerato c'è sempre posto. */
const STEP = 2 ** 20;
/** Quanti file si leggono di seguito per rispondere: ognuno porta con sé i suoi permessi e la sua sistemazione. */
const CHUNK = 500;

const name = label(100);
const tracks = list(id, { max: LONGEST, unique: false });
const NEW_PLAYLIST = object({ name, shared: maybe(bool), file_ids: maybe(tracks) });
const PATCH = object({ name: optional(name), shared: optional(bool) });
const ADD = object({ file_ids: tracks, at: maybe(int({ min: 0, max: LONGEST })) });
const ORDER = object({ item_ids: list(id, { max: LONGEST }) });

// ---------------------------------------------------------------- Lettura

// Di una playlist condivisa ognuno vede i brani che può vedere: numero, durata e copertine sono quelli. Gli altri, come quelli nel cestino, restano al loro posto.
const VISIBLE = `playlist_items i CROSS JOIN tracks t ON t.id = i.file_id WHERE i.playlist_id = p.id AND t.circle IN (SELECT value FROM json_each(:circles))`;
// Copertine di album diversi: quattro volte la stessa non direbbe nulla.
const select = (where: string): string => `SELECT p.*, p.owner_id = :u OR (:adm AND p.shared) AS can_edit,
    (SELECT json_array(count(*), total(t.duration)) FROM ${VISIBLE}) AS totals,
    (SELECT json_group_array(id) FROM (SELECT t.id, min(i.position) AS first FROM ${VISIBLE} AND t.cover IS NOT NULL
       GROUP BY CASE t.album WHEN '' THEN t.id ELSE t.album END ORDER BY first LIMIT 4)) AS covers
  FROM playlists p WHERE ${where}`;
const MINE_OR_SHARED = select('p.owner_id = :u OR p.shared');
const ONE = select('p.id = :id');

function readPlaylists(ctx: Ctx, user: AuthUser, circles: string, only: string | null = null): PlaylistJson[] {
  return ctx.db.all(only ? ONE : MINE_OR_SHARED, { ...viewer(user), circles, id: only }).map((row) => {
    const [track_count, duration] = JSON.parse(row['totals']) as [number, number];
    return {
      id: row['id'], name: row['name'], owner_id: row['owner_id'], shared: row['shared'] === 1, track_count, duration, cover_file_ids: JSON.parse(row['covers']),
      can_edit: row['can_edit'] === 1, created_at: row['created_at'], updated_at: row['updated_at'],
    };
  });
}

interface Item {
  id: string;
  file_id: string;
}
/** I brani che l'utente vede, nell'ordine. */
const visibleItems = (ctx: Ctx, circles: string, playlistId: string): Item[] =>
  ctx.db.all<Item>(`SELECT i.id, i.file_id FROM playlists p CROSS JOIN ${VISIBLE} AND p.id = :id ORDER BY i.position, i.id`, { circles, id: playlistId });
/** Tutti, anche quelli nascosti. */
const allItems = (ctx: Ctx, playlistId: string): string[] =>
  ctx.db.all<Item>('SELECT id FROM playlist_items WHERE playlist_id = ? ORDER BY position, id', playlistId).map((item) => item.id);

/** La playlist con i suoi brani. Con migliaia, tra un gruppo e l'altro il server risponde anche agli altri. */
async function detail(ctx: Ctx, user: AuthUser, playlistId: string): Promise<PlaylistDetail> {
  const circles = circlesOf(ctx, user);
  const playlist = readPlaylists(ctx, user, circles, playlistId)[0]!;
  const items = visibleItems(ctx, circles, playlistId);
  const ids = [...new Set(items.map((item) => item.file_id))];
  const files = new Map<string, FileJson>();
  for (let i = 0; i < ids.length; i += CHUNK) {
    if (i) await pause();
    for (const [fileId, file] of libraryFiles(ctx, user, ids.slice(i, i + CHUNK))) files.set(fileId, file);
  }
  return { playlist, items: items.flatMap(({ id, file_id }) => (files.has(file_id) ? { id, file: files.get(file_id)! } : [])) };
}

// ---------------------------------------------------------------- Modifica

/** Chi ha fatto la richiesta, com'è adesso: mentre arrivava il corpo può aver perso la sessione, il ruolo o l'accesso alla musica. */
function asker(ctx: Ctx, req: Req): AuthUser {
  const session = authenticate(ctx, req.headers.authorization, req.ip);
  if (!session) throw new ApiError('unauthorized', 'La sessione è scaduta. Accedi di nuovo.');
  needMusic(session.user);
  return session.user;
}

interface PlaylistRow {
  id: string;
  name: string;
  owner_id: string;
  shared: number;
}

/** La playlist della richiesta, o 404 se per l'utente non esiste. */
function find(ctx: Ctx, req: Req, user: AuthUser): PlaylistRow {
  const row = ctx.db.get<PlaylistRow>('SELECT id, name, owner_id, shared FROM playlists WHERE id = ? AND (owner_id = ? OR shared)', req.params['id']!, user.id);
  if (!row) throw new ApiError('not_found', "Questa playlist non c'è più.");
  return row;
}

function findToEdit(ctx: Ctx, req: Req, user: AuthUser): PlaylistRow {
  const playlist = find(ctx, req, user);
  if (playlist.owner_id !== user.id && user.role !== 'admin') throw forbidden("Questa playlist può modificarla solo chi l'ha creata.");
  return playlist;
}

function needSharing(user: AuthUser): void {
  if (!user.can_shared_playlists) throw forbidden('Non puoi condividere playlist.');
}

/** Una playlist privata riguarda solo chi l'ha creata; una condivisa, o che lo era, chiunque abbia la musica. */
function signal(ctx: Ctx, req: Req, ownerId: string, shared: boolean): void {
  const users = shared ? ctx.db.all<{ id: string }>("SELECT id FROM users WHERE role = 'admin' OR can_music").map((row) => row.id) : [ownerId];
  tell(ctx, req.session.id, ['playlists'], users);
}

function changed(ctx: Ctx, req: Req, playlist: PlaylistRow): void {
  ctx.db.run('UPDATE playlists SET updated_at = ? WHERE id = ?', ctx.now(), playlist.id);
  signal(ctx, req, playlist.owner_id, playlist.shared === 1);
}

/** Un brano che l'utente non vede vale come uno che non esiste, e allora non se ne aggiunge nessuno. */
function needTracks(ctx: Ctx, circles: string, fileIds: string[]): void {
  const missing = ctx.db.get(
    `SELECT 1 FROM json_each(:ids) j WHERE NOT EXISTS (SELECT 1 FROM tracks t WHERE t.id = j.value AND t.circle IN (SELECT value FROM json_each(:circles)))`,
    { ids: jsonList(fileIds), circles },
  );
  if (missing) throw new ApiError('not_found', "Uno dei brani non c'è più.");
}

/** Aggiunge i brani prima di `next`, o in fondo a tutti. */
function insert(ctx: Ctx, playlistId: string, fileIds: string[], next: string | null): void {
  const { db } = ctx;
  const place = (): { start: number; step: number } => {
    const after = next === null ? null : db.get<{ position: number }>('SELECT position FROM playlist_items WHERE id = ?', next)!.position;
    const before = db.get<{ last: number | null }>('SELECT max(position) AS last FROM playlist_items WHERE playlist_id = :id AND (:after IS NULL OR position < :after)', { id: playlistId, after })!.last;
    if (after === null) return { start: before ?? 0, step: STEP };
    const low = before ?? after - STEP;
    return { start: low, step: Math.floor((after - low) / (fileIds.length + 1)) };
  };
  let { start, step } = place();
  if (step < 1) {
    arrange(ctx, allItems(ctx, playlistId));
    ({ start, step } = place());
  }
  db.run(
    `INSERT INTO playlist_items (id, playlist_id, file_id, position) SELECT value ->> 0, :playlist, value ->> 1, :start + (key + 1) * :step FROM json_each(:items)`,
    { playlist: playlistId, start, step, items: JSON.stringify(fileIds.map((fileId) => [newId(), fileId])) },
  );
}

/** Dà ai brani l'ordine dell'elenco, che deve averli tutti. Riscrive solo quelli che si spostano. */
function arrange(ctx: Ctx, itemIds: string[]): void {
  ctx.db.run(
    'UPDATE playlist_items SET position = (j.key + 1) * :step FROM json_each(:ids) j WHERE playlist_items.id = j.value AND position <> (j.key + 1) * :step',
    { step: STEP, ids: jsonList(itemIds) },
  );
}

// ---------------------------------------------------------------- Rotte

export function register(router: Router, ctx: Ctx): void {
  const { db } = ctx;

  router.get('/playlists', 'user', async (req) => {
    needMusic(req.user);
    await indexReady(ctx);
    return { items: alphabetical(readPlaylists(ctx, req.user, circlesOf(ctx, req.user)), (playlist) => playlist.name) };
  });

  router.post('/playlists', 'user', async (req) => {
    const body = await req.body(NEW_PLAYLIST);
    await indexReady(ctx);
    return db.tx(() => {
      const user = asker(ctx, req);
      if (body.shared) needSharing(user);
      const circles = circlesOf(ctx, user);
      const fileIds = body.file_ids ?? [];
      needTracks(ctx, circles, fileIds);
      const [playlistId, now] = [newId(), ctx.now()];
      db.run('INSERT INTO playlists (id, owner_id, name, shared, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', playlistId, user.id, body.name, body.shared ? 1 : 0, now, now);
      insert(ctx, playlistId, fileIds, null);
      record(ctx, user.id, 'playlist.create', { type: 'playlist', id: playlistId, name: body.name });
      signal(ctx, req, user.id, body.shared === true);
      return created(readPlaylists(ctx, user, circles, playlistId)[0]!);
    });
  });

  router.get('/playlists/:id', 'user', async (req) => {
    needMusic(req.user);
    await indexReady(ctx);
    return detail(ctx, req.user, find(ctx, req, req.user).id);
  });

  router.patch('/playlists/:id', 'user', async (req) => {
    const body = await req.body(PATCH);
    await indexReady(ctx);
    return db.tx(() => {
      const user = asker(ctx, req);
      const playlist = findToEdit(ctx, req, user);
      const wasShared = playlist.shared === 1;
      const { name = playlist.name, shared = wasShared } = body;
      if (shared && !wasShared) needSharing(user);
      if (name !== playlist.name || shared !== wasShared) {
        db.run('UPDATE playlists SET name = ?, shared = ?, updated_at = ? WHERE id = ?', name, shared ? 1 : 0, ctx.now(), playlist.id);
        signal(ctx, req, playlist.owner_id, shared || wasShared);
      }
      return readPlaylists(ctx, user, circlesOf(ctx, user), playlist.id)[0]!;
    });
  });

  router.delete('/playlists/:id', 'user', (req) =>
    db.tx(() => {
      const user = asker(ctx, req);
      const playlist = findToEdit(ctx, req, user);
      record(ctx, user.id, 'playlist.delete', { type: 'playlist', id: playlist.id, name: playlist.name });
      db.run('DELETE FROM playlists WHERE id = ?', playlist.id);
      signal(ctx, req, playlist.owner_id, playlist.shared === 1);
    }));

  router.post('/playlists/:id/items', 'user', async (req) => {
    const { file_ids: fileIds, at } = await req.body(ADD);
    await indexReady(ctx);
    const { user, playlist } = db.tx(() => {
      const user = asker(ctx, req);
      const playlist = findToEdit(ctx, req, user);
      const circles = circlesOf(ctx, user);
      needTracks(ctx, circles, fileIds);
      const { n } = db.get<{ n: number }>('SELECT count(*) AS n FROM playlist_items WHERE playlist_id = ?', playlist.id)!;
      if (n + fileIds.length > LONGEST) throw invalid({ file_ids: `Una playlist può avere al massimo ${LONGEST} brani.` });
      if (fileIds.length) {
        // La posizione è quella che si legge sullo schermo, dove i brani nascosti non ci sono.
        insert(ctx, playlist.id, fileIds, at === undefined || at === null ? null : (visibleItems(ctx, circles, playlist.id)[at]?.id ?? null));
        changed(ctx, req, playlist);
      }
      return { user, playlist };
    });
    return detail(ctx, user, playlist.id);
  });

  router.put('/playlists/:id/items', 'user', async (req) => {
    const { item_ids: asked } = await req.body(ORDER);
    await indexReady(ctx);
    const { user, playlist } = db.tx(() => {
      const user = asker(ctx, req);
      const playlist = findToEdit(ctx, req, user);
      const shown = new Set(visibleItems(ctx, circlesOf(ctx, user), playlist.id).map((item) => item.id));
      const before = allItems(ctx, playlist.id);
      const after = [...asked.filter((itemId) => shown.has(itemId)), ...before.filter((itemId) => !shown.has(itemId))];
      if (after.length < before.length || after.some((itemId, i) => itemId !== before[i])) {
        db.run('DELETE FROM playlist_items WHERE playlist_id = ? AND id NOT IN (SELECT value FROM json_each(?))', playlist.id, jsonList(after));
        arrange(ctx, after);
        changed(ctx, req, playlist);
      }
      return { user, playlist };
    });
    return detail(ctx, user, playlist.id);
  });

  router.delete('/playlists/:id/items/:item', 'user', (req) =>
    db.tx(() => {
      const user = asker(ctx, req);
      const playlist = findToEdit(ctx, req, user);
      const item = visibleItems(ctx, circlesOf(ctx, user), playlist.id).find(({ id }) => id === req.params['item']);
      if (!item) throw new ApiError('not_found', 'Questo brano non è più nella playlist.');
      db.run('DELETE FROM playlist_items WHERE id = ?', item.id);
      changed(ctx, req, playlist);
    }));
}
