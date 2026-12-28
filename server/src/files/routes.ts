import { checkClassChange, checkSubclasses, isPrivate } from '../access/grants.ts';
import { record } from '../admin/activity.ts';
import { signedIn } from '../admin/users.ts';
import { zoneOf } from '../calendar/tz.ts';
import type { Ctx } from '../core/context.ts';
import { jsonList } from '../core/db.ts';
import { ApiError, invalid } from '../core/errors.ts';
import { cleanName, fileSortKey, nameKey, searchKey, splitExt } from '../core/names.ts';
import type { AuthUser, Req, Router } from '../core/router.ts';
import { id, instant, list, nullable, object, oneOf, optional, str } from '../core/validate.ts';
import { changeFiles } from './changes.ts';
import { requireFolder } from './folders.ts';
import { listFiles, placementsOf } from './list.ts';
import { readFile, requireFile, setSubclasses, templateName, type MediaInfo, type Need, type StoredFile } from './model.ts';
import { summary } from './summary.ts';
import { logFiles, purgeFiles, removeContents, restoreFiles, trashFiles, type Named } from './trash.ts';

const PATCH = object({ name: optional(str()), class_ids: optional(list(id, { max: 100 })), subclass_ids: optional(list(id, { max: 100 })), modified_at: optional(instant) });
const PLACE = object({ folder_id: nullable(id) });
const BATCH = object({
  op: oneOf('move', 'unplace', 'classify', 'trash', 'restore', 'purge'),
  ids: list(id, { max: 500 }),
  folder_id: optional(nullable(id)),
  class_ids: optional(nullable(list(id, { max: 100 }))),
  subclass_ids: optional(nullable(list(id, { max: 100 }))),
  mode: optional(nullable(oneOf('replace', 'add', 'remove'))),
});
const NEEDS = { move: 'see', unplace: 'see', classify: 'edit', trash: 'delete', restore: 'restore', purge: 'purge' } as const satisfies Record<string, Need>;

// ---------------------------------------------------------------- Nome, classi, data

/** Come deve diventare un file. */
interface Edit {
  file: StoredFile;
  name: string;
  class_ids: string[];
  subclass_ids: string[];
  modified_at: number;
}
type Mode = 'replace' | 'add' | 'remove';

// Estensioni che una persona può voler cambiare di proposito. Mancano quelle che in un nome italiano sono altro: "Rossi S.n.c", "Sig.ra", "Open.ai".
const EXTENSIONS = new Set(
  `jpg jpeg jpe png gif webp heic heif avif jxl tif tiff bmp svg raw dng cr2 cr3 nef arw orf rw2 raf psd eps ico mp4 m4v mov avi mkv webm mpg mpeg wmv 3gp mts m2ts flv
   mp3 m4a m4b aac flac wav ogg oga opus wma aif aiff alac mid midi pdf txt md rtf doc docx docm dot dotx odt pages xls xlsx xlsm ods numbers csv tsv ppt pptx pps ppsx odp key
   epub mobi azw3 html htm xhtml xml json yaml yml toml ini conf log tex bib vcf ics eml msg p7m p7s p12 pem crt zip rar 7z tar gz tgz bz2 xz zst dmg iso img pkg apk ipa exe msi deb rpm
   js mjs ts css sql py rb sh bat java swift php cpp hpp ipynb stl step stp dwg dxf obj 3mf gcode skp blend ttf otf woff woff2 srt vtt sub gpx kml kmz geojson torrent sqlite db bak tmp`.split(/\s+/),
);

/**
 * Il nome scritto da una persona, ripulito. L'estensione resta quella di prima se non ne indica un'altra: ciò che segue l'ultimo punto
 * conta come estensione solo se lo è davvero, altrimenti "Bolletta 03.2024" diventerebbe un file che nessuno sa aprire.
 */
function newName(file: StoredFile, input: string): string {
  const name = cleanName(input);
  if (!name) throw invalid({ name: 'Scegli un nome per il file.' });
  const written = splitExt(name).ext.toLowerCase();
  if (!file.ext || written === file.ext || EXTENSIONS.has(written) || (written && !EXTENSIONS.has(file.ext))) return name;
  return cleanName(`${name}.${splitExt(file.name).ext || file.ext}`);
}

const sameList = (a: string[], b: string[]): boolean => a.length === b.length && a.every((value, i) => value === b[i]);
/** Le sottoclassi di un file non hanno un ordine: lo dà la classe. */
const sameSet = (a: string[], b: string[]): boolean => a.length === b.length && a.every((value) => b.includes(value));
const isRelabelled = ({ file, class_ids: classIds, subclass_ids: subclassIds }: Edit): boolean =>
  !sameList(classIds, file.class_ids) || !sameSet(subclassIds, file.subclass_ids);
const isReal = (edit: Edit): boolean => edit.name !== edit.file.name || edit.modified_at !== edit.file.modified_at || isRelabelled(edit);

/**
 * Le sottoclassi del file dopo la modifica: quelle di una classe tolta se ne vanno con lei. Senza un `wish`, come fanno le app fino alla 1.1, le altre
 * restano; con un `wish` la scelta va fatta per ogni classe nuova. Chi può modificare un file ne conosce tutte le classi: non c'è niente da nascondergli.
 */
function nextSubclasses(ctx: Ctx, user: AuthUser, file: StoredFile, classIds: string[], wish: string[] | null | undefined, mode: Mode): string[] {
  const now = ctx.db
    .all<{ id: string; class_id: string }>('SELECT id, class_id FROM subclasses WHERE id IN (SELECT value FROM json_each(?))', jsonList(file.subclass_ids))
    .filter((row) => classIds.includes(row.class_id));
  if (!wish) return now.map((row) => row.id);
  if (mode === 'remove') return now.flatMap((row) => (wish.includes(row.id) ? [] : [row.id]));
  checkSubclasses(ctx.db, user, classIds, wish, classIds.filter((classId) => !file.class_ids.includes(classId)));
  return mode === 'add' ? [...new Set([...now.map((row) => row.id), ...wish])] : wish;
}

/** Controlla ciò che si vuole cambiare in un file che la persona può già modificare. */
function editOf(ctx: Ctx, req: Req, file: StoredFile, wish: ReturnType<typeof PATCH>, mode: Mode = 'replace'): Edit {
  let name = wish.name === undefined ? file.name : newName(file, wish.name);
  const at = wish.modified_at ?? file.modified_at;
  if (wish.class_ids) {
    checkClassChange(ctx.db, req.user, file.owner_id, file.class_ids, wish.class_ids);
    // Senza classi non ne ha mai avute: entra adesso nella prima, e ne prende il modello di nome come se arrivasse in questo momento.
    if (!file.class_ids.length) name = templateName(ctx, { name, modified_at: at, owner_id: file.owner_id }, wish.class_ids[0]!, zoneOf(req));
  }
  const classIds = wish.class_ids ?? file.class_ids;
  return { file, name, class_ids: classIds, subclass_ids: nextSubclasses(ctx, req.user, file, classIds, wish.subclass_ids, mode), modified_at: at };
}

function applyEdits(ctx: Ctx, req: Req, edits: Edit[]): void {
  const now = ctx.now();
  changeFiles(ctx, req.session.id, edits.map(({ file }) => file.id), () => {
    for (const edit of edits) {
      const { file, name, class_ids: classIds, modified_at: at } = edit;
      ctx.db.run('UPDATE files SET modified_at = ?, updated_at = ? WHERE id = ?', at, now, file.id);
      if (name !== file.name) {
        const { media } = ctx.db.get<{ media: string | null }>('SELECT media FROM files WHERE id = ?', file.id)!;
        const info = media ? (JSON.parse(media) as MediaInfo) : null;
        ctx.db.run(
          'UPDATE files SET name = ?, name_key = ?, sort_key = ?, ext = ?, search = ? WHERE id = ?',
          name, nameKey(name), fileSortKey(name), splitExt(name).ext.toLowerCase(), searchKey(name, info?.title, info?.artist, info?.album), file.id,
        );
      }
      if (!sameList(classIds, file.class_ids)) {
        ctx.db.run('DELETE FROM file_classes WHERE file_id = ?', file.id);
        classIds.forEach((classId, i) => ctx.db.run('INSERT INTO file_classes (file_id, class_id, position) VALUES (?, ?, ?)', file.id, classId, i));
      }
      if (isRelabelled(edit)) setSubclasses(ctx, file.id, edit.subclass_ids);
    }
  });
}

/** Il registro non deve dire il nome di un file che prima o dopo è privato: `record` guarda le righe di quel momento, quindi si scrive quando lo è. */
function logAround(ctx: Ctx, file: Named, log: () => void, change: () => void): void {
  const secret = ctx.db.get<{ secret: number }>(`SELECT ${isPrivate()} AS secret FROM files f WHERE f.id = ?`, file.id)!.secret === 1;
  if (secret) log();
  change();
  if (!secret) log();
}

// ---------------------------------------------------------------- Posto nell'albero di chi chiede

/** Mette i file in una cartella dell'utente (null = la radice). Chi è già lì non si tocca: tiene il suo turno tra gli omonimi. */
function placeFiles(ctx: Ctx, req: Req, files: Named[], folderId: string | null): void {
  const ids = ctx.db.all<{ id: string }>(
    'SELECT j.value AS id FROM json_each(:ids) j LEFT JOIN placements p ON p.user_id = :user AND p.file_id = j.value WHERE p.file_id IS NULL OR p.folder_id IS NOT :folder',
    { ids: jsonList(files.map((file) => file.id)), user: req.user.id, folder: folderId },
  ).map((row) => row.id);
  changeFiles(ctx, req.session.id, ids, () => {
    ctx.db.run(
      `INSERT INTO placements (user_id, file_id, folder_id, placed_at) SELECT :user, value, :folder, :now FROM json_each(:ids) WHERE true
       ON CONFLICT (user_id, file_id) DO UPDATE SET folder_id = excluded.folder_id, placed_at = excluded.placed_at`,
      { user: req.user.id, folder: folderId, now: ctx.now(), ids: jsonList(ids) },
    );
  }, req.user.id);
}

/** Riporta i file in "Da sistemare". */
function unplaceFiles(ctx: Ctx, req: Req, files: Named[]): void {
  const ids = ctx.db.all<{ id: string }>(
    'SELECT file_id AS id FROM placements WHERE user_id = ? AND file_id IN (SELECT value FROM json_each(?))', req.user.id, jsonList(files.map((file) => file.id)),
  ).map((row) => row.id);
  changeFiles(ctx, req.session.id, ids, () => {
    ctx.db.run('DELETE FROM placements WHERE user_id = ? AND file_id IN (SELECT value FROM json_each(?))', req.user.id, jsonList(ids));
  }, req.user.id);
}

/** La richiesta con i permessi di adesso: mentre ne arrivava il corpo, chi l'ha fatta può non amministrare più, o non esserci più. */
const current = (ctx: Ctx, req: Req): Req => ({ ...req, user: { ...req.user, role: signedIn(ctx, req).role } });

export function register(router: Router, ctx: Ctx): void {
  router.get('/files', 'user', (req) => listFiles(ctx, req.user, req.query));

  router.get('/files/summary', 'user', (req) => summary(ctx, req.user));

  router.get('/files/:id', 'user', (req) => readFile(ctx, req.user, req.params['id']!));

  router.get('/files/:id/placements', 'admin', (req) => {
    const file = requireFile(ctx, req.user, req.params['id']!, 'see');
    return { items: placementsOf(ctx, [file.id]).get(file.id) ?? [] };
  });

  router.patch('/files/:id', 'user', async (request) => {
    const body = await request.body(PATCH);
    return ctx.db.tx(() => {
      const req = current(ctx, request);
      const file = requireFile(ctx, req.user, req.params['id']!, 'edit');
      const edit = editOf(ctx, req, file, body);
      if (isReal(edit)) {
        const log = (): void => {
          const target = { type: 'file' as const, id: file.id, name: edit.name };
          if (body.name !== undefined && edit.name !== file.name) record(ctx, req.user.id, 'file.rename', target, { from: file.name });
          if (isRelabelled(edit)) record(ctx, req.user.id, 'file.classify', target, { from: file.class_ids, to: edit.class_ids });
        };
        logAround(ctx, file, log, () => applyEdits(ctx, req, [edit]));
      }
      return readFile(ctx, req.user, file.id);
    });
  });

  router.put('/files/:id/placement', 'user', async (request) => {
    const body = await request.body(PLACE);
    return ctx.db.tx(() => {
      const req = current(ctx, request);
      const file = requireFile(ctx, req.user, req.params['id']!, 'see');
      if (body.folder_id !== null) requireFolder(ctx, req.user, body.folder_id);
      placeFiles(ctx, req, [file], body.folder_id);
      return readFile(ctx, req.user, file.id);
    });
  });

  router.delete('/files/:id/placement', 'user', (req) => {
    const fileId = req.params['id']!;
    ctx.db.tx(() => unplaceFiles(ctx, req, [requireFile(ctx, req.user, fileId, 'see')]));
    return readFile(ctx, req.user, fileId);
  });

  router.post('/files/batch', 'user', async (request) => {
    const { op, ids, folder_id: folderId, class_ids: classIds, subclass_ids: subclassIds, mode } = await request.body(BATCH);
    if (op === 'move' && folderId === undefined) throw invalid({ folder_id: 'Campo obbligatorio.' });
    if (op === 'classify' && !classIds) throw invalid({ class_ids: 'Campo obbligatorio.' });
    const files: StoredFile[] = [];
    const edits: Edit[] = [];
    const failed: { id: string; code: string; message: string }[] = [];
    ctx.db.tx(() => {
      const req = current(ctx, request);
      if (op === 'move' && folderId) requireFolder(ctx, req.user, folderId);
      for (const fileId of ids) {
        try {
          const file = requireFile(ctx, req.user, fileId, NEEDS[op]);
          if (op === 'classify') {
            const how = mode ?? 'replace';
            edits.push(editOf(ctx, req, file, { class_ids: nextClasses(file.class_ids, classIds!, how), ...(subclassIds ? { subclass_ids: subclassIds } : {}) }, how));
          }
          files.push(file);
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          failed.push({ id: fileId, code: error.code, message: error.message });
        }
      }
      if (op === 'move') placeFiles(ctx, req, files, folderId ?? null);
      else if (op === 'unplace') unplaceFiles(ctx, req, files);
      else if (op === 'trash') trashFiles(ctx, req, files);
      else if (op === 'restore') restoreFiles(ctx, req, files);
      else if (op === 'purge') purgeFiles(ctx, req.user.id, files);
      else {
        const real = edits.filter(isReal);
        const [first] = real;
        if (!first) return;
        const log = (): void => logFiles(ctx, req.user.id, 'file.classify', real.map((edit) => edit.file), { from: first.file.class_ids, to: first.class_ids });
        logAround(ctx, first.file, log, () => applyEdits(ctx, req, real));
      }
    });
    if (op === 'purge') await removeContents(ctx, files);
    return { ok: files.map((file) => file.id), failed };
  });
}

function nextClasses(before: string[], given: string[], mode: Mode): string[] {
  if (mode === 'replace') return given;
  return mode === 'add' ? [...new Set([...before, ...given])] : before.filter((classId) => !given.includes(classId));
}
