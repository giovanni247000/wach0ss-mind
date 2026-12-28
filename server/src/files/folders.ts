import { automaticClasses, viewer } from '../access/grants.ts';
import { signedIn } from '../admin/users.ts';
import type { Ctx } from '../core/context.ts';
import { jsonList } from '../core/db.ts';
import { ApiError, invalid, notFound } from '../core/errors.ts';
import { newId } from '../core/ids.ts';
import { alphabetical, cleanName, nameKey } from '../core/names.ts';
import { created, type AuthUser, type Req, type Router } from '../core/router.ts';
import { id, list, nullable, object, optional, str } from '../core/validate.ts';
import { changeFiles, together, touchFolders, touchNamesakes } from './changes.ts';
import { placeCounts } from './summary.ts';

/** `Folder` di docs/API.md, sezione 2.4. */
export interface FolderJson {
  id: string;
  parent_id: string | null;
  name: string;
  default_class_ids: string[];
  /** Solo di classi in `default_class_ids`. */
  default_subclass_ids: string[];
  file_count: number;
  created_at: number;
  updated_at: number;
}

interface Folder {
  id: string;
  parent_id: string | null;
  name: string;
  name_key: string;
}

const MAX_DEPTH = 40;

/** Una cartella dell'utente, o 404: quelle degli altri non esistono. */
export function requireFolder(ctx: Ctx, user: AuthUser, folderId: string): Folder {
  const folder = ctx.db.get<Folder>('SELECT id, parent_id, name, name_key FROM folders WHERE id = ? AND user_id = ?', folderId, user.id);
  if (!folder) throw notFound('Cartella', 'trovata');
  return folder;
}

const SELECT = `SELECT d.id, d.parent_id, d.name, d.created_at, d.updated_at,
  (SELECT json_group_array(class_id) FROM (SELECT class_id FROM folder_classes WHERE folder_id = d.id ORDER BY position)) AS classes,
  (SELECT json_group_array(json_array(class_id, id)) FROM (SELECT s.class_id, s.id FROM folder_subclasses y JOIN subclasses s ON s.id = y.subclass_id
    WHERE y.folder_id = d.id ORDER BY s.position)) AS subclasses FROM folders d WHERE d.user_id = :u`;

/** Le cartelle dell'utente: tutte, o quelle indicate che esistono ancora. */
export function readFolders(ctx: Ctx, user: AuthUser, ids?: string[]): FolderJson[] {
  const rows = ids
    ? ctx.db.all(`${SELECT} AND d.id IN (SELECT value FROM json_each(?))`, viewer(user), jsonList(ids))
    : ctx.db.all(SELECT, viewer(user));
  if (!rows.length) return [];
  // Le classi in cui non può più aggiungere restano scritte, ma per ora non contano: se il permesso torna, tornano anche loro.
  const wanted = rows.map((row) => JSON.parse(row['classes']) as string[]);
  const usable = automaticClasses(ctx.db, user, wanted);
  const counts = placeCounts(ctx, user);
  const folders: FolderJson[] = rows.map((row, i) => ({
    id: row['id'], parent_id: row['parent_id'], name: row['name'],
    default_class_ids: usable[i]!,
    default_subclass_ids: (JSON.parse(row['subclasses']) as [string, string][]).flatMap(([classId, subclassId]) => (usable[i]!.includes(classId) ? [subclassId] : [])),
    file_count: counts.get(row['id']) ?? 0,
    created_at: row['created_at'], updated_at: row['updated_at'],
  }));
  return alphabetical(folders, (folder) => folder.name);
}

function readFolder(ctx: Ctx, user: AuthUser, folderId: string): FolderJson {
  const [folder] = readFolders(ctx, user, [folderId]);
  if (!folder) throw notFound('Cartella', 'trovata');
  return folder;
}

function folderName(input: string): string {
  const name = cleanName(input);
  if (!name) throw invalid({ name: 'Scegli un nome per la cartella.' });
  return name;
}

/** La cartella e tutte quelle sopra di lei. */
const chain = (ctx: Ctx, folderId: string | null): string[] =>
  ctx.db.all<{ id: string }>(
    `WITH RECURSIVE up (id, parent_id) AS (SELECT id, parent_id FROM folders WHERE id = ? UNION SELECT d.id, d.parent_id FROM up CROSS JOIN folders d ON d.id = up.parent_id)
     SELECT id FROM up`,
    folderId,
  ).map((row) => row.id);

/** La cartella e tutte quelle dentro, con il livello a cui stanno partendo da 1. */
const subtree = (ctx: Ctx, folderId: string): { id: string; level: number }[] =>
  ctx.db.all(
    `WITH RECURSIVE down (id, level) AS (SELECT ?, 1 UNION ALL SELECT d.id, level + 1 FROM down CROSS JOIN folders d ON d.parent_id = down.id)
     SELECT id, level FROM down`,
    folderId,
  );

/** Controlla che nel posto di arrivo il nome sia libero e che l'albero non diventi troppo profondo. */
function checkPlace(ctx: Ctx, user: AuthUser, parentId: string | null, key: string, levels: number, self = ''): void {
  if (parentId !== null) {
    requireFolder(ctx, user, parentId);
    const above = chain(ctx, parentId);
    if (above.includes(self)) throw invalid({ parent_id: 'Una cartella non può finire dentro sé stessa.' });
    if (above.length + levels > MAX_DEPTH) throw invalid({ parent_id: `Al massimo ${MAX_DEPTH} cartelle una dentro l'altra.` });
  }
  const taken = ctx.db.get("SELECT 1 FROM folders WHERE user_id = ? AND ifnull(parent_id, '') = ? AND name_key = ? AND id <> ?", user.id, parentId ?? '', key, self);
  if (taken) throw new ApiError('name_taken', 'Qui c\'è già una cartella con questo nome.');
}

/** Le classi che una cartella dell'utente assegna adesso ai file che riceve. */
export function defaultClasses(ctx: Ctx, user: AuthUser, folderId: string): string[] {
  const wanted = ctx.db.all<{ id: string }>('SELECT class_id AS id FROM folder_classes WHERE folder_id = ? ORDER BY position', folderId);
  return automaticClasses(ctx.db, user, [wanted.map((row) => row.id)])[0]!;
}

/** Le sottoclassi, di queste classi, che la cartella assegna insieme a loro. */
export function defaultSubclasses(ctx: Ctx, folderId: string, classIds: string[]): string[] {
  return ctx.db.all<{ id: string }>(
    `SELECT s.id FROM folder_subclasses y JOIN subclasses s ON s.id = y.subclass_id
     WHERE y.folder_id = ? AND s.class_id IN (SELECT value FROM json_each(?)) ORDER BY s.position`,
    folderId, jsonList(classIds),
  ).map((row) => row.id);
}

/** Le classi della cartella e, tra le sottoclassi indicate, quelle di una di loro. */
function setClasses(ctx: Ctx, folderId: string, classIds: string[], subclassIds: string[]): void {
  ctx.db.run('DELETE FROM folder_classes WHERE folder_id = ?', folderId);
  ctx.db.run('DELETE FROM folder_subclasses WHERE folder_id = ?', folderId);
  classIds.forEach((classId, i) => ctx.db.run('INSERT INTO folder_classes (folder_id, class_id, position) VALUES (?, ?, ?)', folderId, classId, i));
  ctx.db.run(
    'INSERT INTO folder_subclasses (folder_id, subclass_id) SELECT ?, id FROM subclasses WHERE id IN (SELECT value FROM json_each(?)) AND class_id IN (SELECT value FROM json_each(?))',
    folderId, jsonList(subclassIds), jsonList(classIds),
  );
}

const classIds = optional(nullable(list(id, { max: 100 })));
const NEW = object({ name: str(), parent_id: optional(nullable(id)), default_class_ids: classIds, default_subclass_ids: classIds });
const PATCH = object({ name: optional(str()), parent_id: optional(nullable(id)), default_class_ids: classIds, default_subclass_ids: classIds });

/**
 * Esegue `work` in una transazione, con chi fa la richiesta com'è adesso: mentre ne arrivava il corpo può aver perso il ruolo, la sessione o l'account.
 * Restituisce quella persona.
 */
function change(ctx: Ctx, req: Req, work: (user: AuthUser) => void): AuthUser {
  return together(ctx, req.session.id, () => {
    const user = { ...req.user, role: signedIn(ctx, req).role };
    work(user);
    return user;
  });
}

export function register(router: Router, ctx: Ctx): void {
  router.get('/folders', 'user', (req) => ({ items: readFolders(ctx, req.user) }));

  router.get('/folders/:id', 'user', (req) => readFolder(ctx, req.user, req.params['id']!));

  router.post('/folders', 'user', async (req) => {
    const body = await req.body(NEW);
    const [folderId, name, parentId, now] = [newId(), folderName(body.name), body.parent_id ?? null, ctx.now()];
    const user = change(ctx, req, (user) => {
      checkPlace(ctx, user, parentId, nameKey(name), 1);
      ctx.db.run(
        'INSERT INTO folders (id, user_id, parent_id, name, name_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        folderId, user.id, parentId, name, nameKey(name), now, now,
      );
      setClasses(ctx, folderId, automaticClasses(ctx.db, user, [body.default_class_ids ?? []])[0]!, body.default_subclass_ids ?? []);
      touchFolders(ctx, req.session.id, user.id, [folderId]);
      touchNamesakes(ctx, req.session.id, user.id, parentId, nameKey(name));
    });
    return created(readFolder(ctx, user, folderId));
  });

  router.patch('/folders/:id', 'user', async (req) => {
    const body = await req.body(PATCH);
    const folderId = req.params['id']!;
    const user = change(ctx, req, (user) => {
      const old = requireFolder(ctx, user, folderId);
      const name = body.name === undefined ? old.name : folderName(body.name);
      const key = nameKey(name);
      const parentId = body.parent_id === undefined ? old.parent_id : body.parent_id;
      const oldClasses = defaultClasses(ctx, user, folderId);
      const oldSubclasses = defaultSubclasses(ctx, folderId, oldClasses);
      const classes = body.default_class_ids === undefined ? oldClasses : automaticClasses(ctx.db, user, [body.default_class_ids ?? []])[0]!;
      const subclasses = body.default_subclass_ids === undefined ? oldSubclasses : (body.default_subclass_ids ?? []);
      const moved = parentId !== old.parent_id || key !== old.name_key;
      const relabelled = classes.join() !== oldClasses.join() || [...subclasses].sort().join() !== [...oldSubclasses].sort().join();
      if (moved) checkPlace(ctx, user, parentId, key, Math.max(...subtree(ctx, folderId).map((folder) => folder.level)), folderId);
      else if (name === old.name && !relabelled) return;
      ctx.db.run('UPDATE folders SET name = ?, name_key = ?, parent_id = ?, updated_at = ? WHERE id = ?', name, key, parentId, ctx.now(), folderId);
      if (relabelled) setClasses(ctx, folderId, classes, subclasses);
      touchFolders(ctx, req.session.id, user.id, [folderId]);
      if (!moved) return;
      touchNamesakes(ctx, req.session.id, user.id, old.parent_id, old.name_key);
      touchNamesakes(ctx, req.session.id, user.id, parentId, key);
    });
    return readFolder(ctx, user, folderId);
  });

  router.delete('/folders/:id', 'user', (req) => {
    change(ctx, req, (user) => {
      const folder = requireFolder(ctx, user, req.params['id']!);
      const ids = subtree(ctx, folder.id).map((inside) => inside.id);
      const files = ctx.db.all<{ id: string }>('SELECT file_id AS id FROM placements WHERE user_id = ? AND folder_id IN (SELECT value FROM json_each(?))', user.id, jsonList(ids));
      // Eliminare la cartella porta via le sottocartelle e la sistemazione dei file, mai i file.
      changeFiles(ctx, req.session.id, files.map((file) => file.id), () => ctx.db.run('DELETE FROM folders WHERE id = ?', folder.id), user.id);
      touchFolders(ctx, req.session.id, user.id, ids);
      touchNamesakes(ctx, req.session.id, user.id, folder.parent_id, folder.name_key);
    });
  });
}
