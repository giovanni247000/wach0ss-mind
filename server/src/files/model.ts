import { canDelete, canEdit, canPurge, canSee, inLibrary, inTrash, viewer, visibleClassIds, visibleSubclassIds } from '../access/grants.ts';
import { dayIn } from '../calendar/tz.ts';
import type { Ctx } from '../core/context.ts';
import { jsonList, type Row } from '../core/db.ts';
import { forbidden, notFound } from '../core/errors.ts';
import { cleanName, splitExt } from '../core/names.ts';
import type { AuthUser } from '../core/router.ts';

export type Kind = 'image' | 'video' | 'audio' | 'document' | 'archive' | 'other';

export interface MediaInfo {
  duration: number | null;
  title: string | null;
  artist: string | null;
  album: string | null;
  track: number | null;
  disc: number | null;
  year: number | null;
  genre: string | null;
  width: number | null;
  height: number | null;
  taken_at: number | null;
  has_cover: boolean;
}

/** `File` di docs/API.md, sezione 2.4. */
export interface FileJson {
  id: string;
  name: string;
  ext: string;
  mime: string;
  kind: Kind;
  size: number;
  sha256: string;
  rev: number;
  class_ids: string[];
  subclass_ids: string[];
  owner_id: string;
  placed: boolean;
  folder_id: string | null;
  fs_name: string;
  created_at: number;
  modified_at: number;
  updated_at: number;
  trashed_at: number | null;
  trashed_by: string | null;
  media: MediaInfo | null;
  has_thumbnail: boolean;
  /** Nel cestino `delete` vuol dire "eliminare per sempre", e `edit` è sempre falso. */
  can: { edit: boolean; delete: boolean };
}

// Un altro file `s`, che l'utente vede, nello stesso posto del suo albero.
// EXISTS si ferma al primo trovato: con mille "IMG_0001.JPG" contarli tutti, per ogni riga, richiederebbe secondi.
// CASE fa guardare prima il posto, che costa una lettura, e solo dopo il permesso, che ne costa molte: da solo SQLite farebbe il contrario.
const neighbour = (rule: string): string => `EXISTS (SELECT 1 FROM files s LEFT JOIN placements q ON q.user_id = :u AND q.file_id = s.id
    WHERE ${rule} AND CASE WHEN (q.file_id IS NULL) = (p.file_id IS NULL) AND q.folder_id IS p.folder_id THEN ${inLibrary('s')} END)`;
const folderCalled = (key: string): string =>
  `(p.file_id IS NOT NULL AND EXISTS (SELECT 1 FROM folders d WHERE d.user_id = :u AND ifnull(d.parent_id, '') = ifnull(p.folder_id, '') AND d.name_key = ${key}))`;
const OLDER_TWIN = 's.name_key = f.name_key AND (coalesce(q.placed_at, 0), s.id) < (coalesce(p.placed_at, 0), f.id)';
const SUFFIXED = `(CASE f.ext WHEN '' THEN f.name_key || ' (' || substr(f.id, -4) || ')'
  ELSE substr(f.name_key, 1, length(f.name_key) - length(f.ext) - 1) || ' (' || substr(f.id, -4) || ').' || f.ext END)`;

// Come si chiama il file nell'app File, dove i nomi sono unici: 0 = con il suo nome, 1 = "nome (xxxx).ext" perché un omonimo più anziano o una cartella
// ce l'ha già, 2 = con l'id intero, perché è preso anche quello. In changes.ts, `namesakes` sa quali file cambiano quando un nome arriva o se ne va.
const CLASH = `(CASE WHEN f.trashed_at IS NOT NULL OR NOT (${neighbour(OLDER_TWIN)} OR ${folderCalled('f.name_key')}) THEN 0
  WHEN ${neighbour(`${OLDER_TWIN} AND substr(s.id, -4) = substr(f.id, -4)`)} OR ${neighbour(`s.name_key = ${SUFFIXED}`)} OR ${folderCalled(SUFFIXED)} THEN 2 ELSE 1 END)`;

const COLUMNS = `f.id, f.name, f.ext, f.mime, f.kind, f.size, f.sha256, f.rev, f.owner_id, f.created_at, f.modified_at, f.updated_at, f.trashed_at, f.trashed_by,
  f.media, f.has_thumbnail, f.name_key, f.object, p.file_id IS NOT NULL AS placed, p.folder_id, ${visibleClassIds()} AS class_ids, ${visibleSubclassIds()} AS subclass_ids,
  f.trashed_at IS NULL AND ${canEdit()} AS can_edit, CASE WHEN f.trashed_at IS NULL THEN ${canDelete()} ELSE ${canPurge()} END AS can_delete, ${CLASH} AS clash`;

/**
 * Query pronta per `fileJson`. Il primo parametro deve essere `viewer(user)`; `where` può usare `f` (files) e `p` (la sistemazione dell'utente)
 * e deve contenere una regola di grants.ts: `inLibrary()` per gli elenchi, `canSee()` per un id preciso, `inTrash()` per il cestino.
 */
export const selectFiles = (where: string, tail = '', join = ''): string =>
  // Il + nasconde l'utente al pianificatore: con le statistiche di ANALYZE, chi ha sistemato pochi file gli farebbe leggere e ordinare tutto l'archivio.
  `SELECT ${COLUMNS} FROM files f ${join} LEFT JOIN placements p ON p.user_id = +:u AND p.file_id = f.id WHERE ${where} ${tail}`;

export function fileJson(row: Row): FileJson {
  return {
    id: row['id'],
    name: row['name'],
    ext: row['ext'],
    mime: row['mime'],
    kind: row['kind'],
    size: row['size'],
    sha256: row['sha256'],
    rev: row['rev'],
    class_ids: JSON.parse(row['class_ids']),
    subclass_ids: JSON.parse(row['subclass_ids']),
    owner_id: row['owner_id'],
    placed: row['placed'] === 1,
    folder_id: row['folder_id'],
    fs_name: fsName(row['name'], row['id'], row['clash']),
    created_at: row['created_at'],
    modified_at: row['modified_at'],
    updated_at: row['updated_at'],
    trashed_at: row['trashed_at'],
    trashed_by: row['trashed_by'],
    media: row['media'] ? JSON.parse(row['media']) : null,
    has_thumbnail: row['has_thumbnail'] === 1,
    can: { edit: row['can_edit'] === 1, delete: row['can_delete'] === 1 },
  };
}

function fsName(name: string, id: string, clash: 0 | 1 | 2): string {
  if (clash === 0) return name;
  const { stem, ext } = splitExt(name);
  // Il segno invisibile dopo l'id intero viene tolto da ogni nome scritto dalle persone (`cleanName`): nessun file può chiamarsi davvero così.
  return `${stem} (${clash === 1 ? id.slice(-4) : `${id}\u200e`})${ext ? `.${ext}` : ''}`;
}

/** Il file come lo vede l'utente, o 404. Cerca anche nel cestino, se l'utente può vederlo lì. */
export function readFile(ctx: Ctx, user: AuthUser, id: string): FileJson {
  const row = ctx.db.get(selectFiles(`f.id = ? AND (${canSee()} OR ${inTrash()})`), viewer(user), id);
  if (!row) throw notFound('File');
  return fileJson(row);
}

/** Come `readFile`, in blocco e nell'ordine dato; ciò che l'utente non vede manca. */
export function readFiles(ctx: Ctx, user: AuthUser, ids: string[]): FileJson[] {
  const rows = ctx.db.all(selectFiles(`f.id IN (SELECT value FROM json_each(?)) AND (${canSee()} OR ${inTrash()})`), viewer(user), JSON.stringify(ids));
  const byId = new Map(rows.map((row) => [row['id'] as string, fileJson(row)]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

export interface StoredFile {
  id: string;
  name: string;
  ext: string;
  mime: string;
  kind: Kind;
  size: number;
  sha256: string;
  object: string;
  owner_id: string;
  rev: number;
  modified_at: number;
  trashed_at: number | null;
  /** Tutte le classi, anche quelle che l'utente non vede: non vanno mai restituite così. Lo stesso per le sottoclassi. */
  class_ids: string[];
  subclass_ids: string[];
}

export type Need = 'see' | 'edit' | 'delete' | 'read' | 'restore' | 'purge';

const EXISTS: Record<Need, string> = {
  see: canSee(), edit: canSee(), delete: canSee(),
  read: `(${canSee()} OR ${inTrash()})`, // contenuto e miniature si aprono anche dal cestino
  restore: inTrash(), purge: inTrash(),
};
const ALLOWED: Record<Need, string> = { see: '1', read: '1', restore: '1', edit: canEdit(), delete: canDelete(), purge: canPurge() };
const REFUSED: Partial<Record<Need, string>> = {
  edit: 'Non hai il permesso di modificare questo file.',
  delete: 'Non hai il permesso di eliminare questo file.',
  purge: 'Solo il proprietario o un amministratore può eliminarlo per sempre.',
};

/** La riga del file dopo aver controllato il permesso: 404 se per l'utente non esiste, 403 se esiste ma non può farlo. */
export function requireFile(ctx: Ctx, user: AuthUser, id: string, need: Need): StoredFile {
  const row = ctx.db.get(
    `SELECT f.id, f.name, f.ext, f.mime, f.kind, f.size, f.sha256, f.object, f.owner_id, f.rev, f.modified_at, f.trashed_at, ${ALLOWED[need]} AS allowed,
      (SELECT json_group_array(class_id) FROM (SELECT class_id FROM file_classes WHERE file_id = f.id ORDER BY position)) AS class_ids,
      (SELECT json_group_array(subclass_id) FROM file_subclasses WHERE file_id = f.id) AS subclass_ids
     FROM files f WHERE f.id = ? AND ${EXISTS[need]}`,
    viewer(user),
    id,
  );
  if (!row) throw notFound('File');
  if (!row['allowed']) throw forbidden(REFUSED[need]);
  const { allowed: _, ...file } = row;
  return { ...file, class_ids: JSON.parse(row['class_ids']), subclass_ids: JSON.parse(row['subclass_ids']) } as StoredFile;
}

/**
 * Il file di cui l'utente può leggere i byte (contenuto, miniatura), o 404. Dal cestino legge solo chi lo vede lì.
 * Il risultato va bene come `Content` per `ctx.media`; `class_ids` contiene tutte le classi e non va restituito.
 */
export const readableFile = (ctx: Ctx, user: AuthUser, id: string): StoredFile => requireFile(ctx, user, id, 'read');

/** Dà al file queste sottoclassi e nessun'altra. Contano solo quelle di una classe che il file ha adesso: di una tolta, o sparita intanto, non resta niente. */
export function setSubclasses(ctx: Ctx, fileId: string, subclassIds: string[]): void {
  ctx.db.run('DELETE FROM file_subclasses WHERE file_id = ?', fileId);
  ctx.db.run(
    `INSERT INTO file_subclasses (file_id, subclass_id) SELECT x.file_id, s.id FROM file_classes x JOIN subclasses s ON s.class_id = x.class_id
     WHERE x.file_id = ? AND s.id IN (SELECT value FROM json_each(?))`,
    fileId, jsonList(subclassIds),
  );
}

/**
 * Il nome che un file prende quando entra per la prima volta in una classe, la sua principale: quello del modello, se la classe ne ha uno
 * (docs/API.md, 5.4). `name` è il nome scelto da chi carica o classifica; l'estensione resta la sua. `tz`: il fuso di chi chiede.
 */
export function templateName(ctx: Ctx, file: Pick<StoredFile, 'name' | 'modified_at' | 'owner_id'>, classId: string, tz: string): string {
  const found = ctx.db.get<{ template: string; classe: string; utente: string }>(
    'SELECT c.name_template AS template, c.name AS classe, w.display_name AS utente FROM classes c CROSS JOIN users w WHERE c.id = ? AND w.id = ? AND c.name_template IS NOT NULL',
    classId, file.owner_id,
  );
  if (!found) return file.name;
  const { stem, ext } = splitExt(file.name);
  const data = dayIn(tz, file.modified_at);
  const [anno, mese] = data.split('-');
  const values: Record<string, string> = { nome: stem, classe: found.classe, utente: found.utente, data, anno: anno!, mese: mese! };
  const name = cleanName(found.template.replace(/\{(nome|classe|data|anno|mese|utente)\}/g, (_, key: string) => values[key]!));
  if (!name) return file.name;
  return ext ? cleanName(`${name}.${ext}`) : name;
}
