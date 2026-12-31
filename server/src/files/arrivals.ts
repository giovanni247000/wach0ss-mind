import { checkClassChange } from '../access/grants.ts';
import { record } from '../admin/activity.ts';
import { usedBytes } from '../admin/users.ts';
import { dayIn } from '../calendar/tz.ts';
import type { Ctx } from '../core/context.ts';
import { NEXT_REV, type Row } from '../core/db.ts';
import { ApiError } from '../core/errors.ts';
import { newId } from '../core/ids.ts';
import { cleanName, fileSortKey, nameKey, searchKey, splitExt } from '../core/names.ts';
import type { AuthUser } from '../core/router.ts';
import { needsAnalysis } from '../media/kinds.ts';
import { changeFiles } from './changes.ts';
import { requireFile, setSubclasses, templateName, type Kind, type MediaInfo, type StoredFile } from './model.ts';

// Che cosa nasce da un caricamento finito: un file nuovo, o la nuova versione di uno che c'è già (docs/API.md, 5.4).

// ---------------------------------------------------------------- La riga di `uploads`

export interface Upload {
  id: string;
  user_id: string;
  client_ref: string;
  name: string;
  size: number;
  mime: string | null;
  modified_at: number | null;
  /** Elenco JSON. Vuoto: il file entra senza classe. */
  class_ids: string;
  /** Elenco JSON. Alla fine contano solo quelle che ci sono ancora, di una classe del file. */
  subclass_ids: string;
  /** `null` = la radice, `UNPLACED` = "Da sistemare". */
  folder_id: string | null;
  sha256: string | null;
  replace_file_id: string | null;
  base_rev: number | null;
  created_at: number;
  updated_at: number;
  /** `null` = ancora aperto, `CANCELLED` = annullato, scaduto o rifiutato; altrimenti il file che ne è nato. */
  file_id: string | null;
}
export const UNPLACED = 'unplaced';
/** La riga di un caricamento chiuso senza un file resta un po', per poterlo dire a chi lo cerca ancora. */
export const CANCELLED = '';
/** Un caricamento fermo da così tanto si butta. */
export const PATIENCE = 48 * 60 * 60_000;
/** Un caricamento finito si dimentica dopo 30 giorni (cleanup.ts). Ciò che viene da un disco mai: lo stesso disco si può collegare di nuovo tra un anno. */
const FOREVER = Date.UTC(2200, 0);

/** Chi manda un file: un telefono, o chi ne copia da un disco collegato al server. */
export interface Sender {
  /** Chi è, con il ruolo di adesso: mentre arrivano i byte può cambiare tutto. Lancia un errore se non può più mandare nulla. */
  person: () => AuthUser;
  /** La sessione che lo manda, per i segnali dal vivo; `null` se non è di un dispositivo in particolare. */
  origin: string | null;
  /** Il fuso delle date nei nomi. */
  tz: string;
  /** Nel registro non se ne scrive uno per uno (basta la riga dell'importazione), e ci si ricorda per sempre di averlo già preso. */
  isFromDisk: boolean;
}

/** Da questo momento non può più diventare un file. `idleSince`: solo se è fermo da allora. Restituisce `false` se non era aperto. */
export const cancel = (ctx: Ctx, uploadId: string, idleSince = Number.MAX_SAFE_INTEGER): boolean =>
  ctx.db.run('UPDATE uploads SET file_id = ?, updated_at = ? WHERE id = ? AND file_id IS NULL AND updated_at <= ?', CANCELLED, ctx.now(), uploadId, idleSince) > 0;

// ---------------------------------------------------------------- Controlli

/** Ciò che si è letto dai byte. */
export interface Contents {
  sha256: string;
  kind: Kind;
  mime: string;
}

/** Ciò che resta da buttare dopo il commit: il contenuto di prima, quando non se ne tiene una copia. */
export interface Arrival {
  fileId: string;
  dropped: StoredFile | null;
}

/** Per quanto le modifiche di seguito della stessa persona contano come una sola: chi salva ogni minuto non riempie il cestino di versioni. */
const ONE_SITTING = 10 * 60_000;

/**
 * Permesso e versione di partenza: si controllano alla creazione e di nuovo all'ultimo byte, perché intanto può essere cambiato tutto.
 * Restituisce il file da sostituire, se è una sostituzione.
 */
export function checkRights(ctx: Ctx, user: AuthUser, upload: Upload): StoredFile | null {
  if (upload.replace_file_id !== null) {
    const file = requireFile(ctx, user, upload.replace_file_id, 'edit');
    if (file.rev === upload.base_rev) return file;
    throw new ApiError('conflict', 'Nel frattempo il file è cambiato. Guarda la versione nuova prima di sostituirla.', { current_rev: file.rev });
  }
  checkClasses(ctx, user, JSON.parse(upload.class_ids) as string[]);
  return null;
}

/** Le classi di un file nuovo: chi lo manda deve poterci aggiungere. */
export function checkClasses(ctx: Ctx, user: AuthUser, classIds: string[]): void {
  if (classIds.length) checkClassChange(ctx.db, user, user.id, [], classIds);
  else if (!ctx.settings.get('allow_unclassified')) throw new ApiError('class_required', 'Scegli almeno una classe.');
}

/**
 * Lo spazio di chi paga: chi carica, o il proprietario del file da sostituire. Il caricamento è già tra quelli contati;
 * `freed` è quanto posto si libera con questa stessa operazione.
 */
export function checkQuota(ctx: Ctx, user: AuthUser, payer: string, freed = 0): void {
  const quota = ctx.db.get<{ quota: number | null }>('SELECT quota_bytes AS quota FROM users WHERE id = ?', payer)?.quota ?? null;
  if (quota === null || usedBytes(ctx, payer) - freed <= quota) return;
  throw new ApiError('quota_exceeded', payer === user.id ? 'Non hai più abbastanza spazio per questo file.' : 'Chi possiede il file non ha più abbastanza spazio.');
}

// ---------------------------------------------------------------- Registrazione

/** Registra il file arrivato, con tutti i controlli rifatti. Va chiamata in una transazione, con il contenuto già al suo posto in `objects/`. */
export function register(ctx: Ctx, sender: Sender, upload: Upload, contents: Contents): Arrival {
  const user = sender.person();
  const replaced = checkRights(ctx, user, upload);
  const arrival = replaced ? replaceContent(ctx, user, sender, upload, contents, replaced) : createFile(ctx, user, sender, upload, contents);
  ctx.db.run('UPDATE uploads SET file_id = ?, updated_at = ? WHERE id = ?', arrival.fileId, sender.isFromDisk ? FOREVER : ctx.now(), upload.id);
  return arrival;
}

function createFile(ctx: Ctx, user: AuthUser, { origin, tz, isFromDisk }: Sender, upload: Upload, { sha256, kind, mime }: Contents): Arrival {
  checkQuota(ctx, user, user.id);
  const [id, now] = [newId(), ctx.now()];
  const classIds = JSON.parse(upload.class_ids) as string[];
  const modifiedAt = upload.modified_at ?? now;
  const [first] = classIds;
  const name = first ? templateName(ctx, { name: upload.name, modified_at: modifiedAt, owner_id: user.id }, first, tz) : upload.name;
  changeFiles(ctx, origin, [id], () => {
    insertFile(ctx, {
      id, name, mime, kind, size: upload.size, sha256, object: upload.id, owner_id: user.id, rev: 1, created_at: now, modified_at: modifiedAt, updated_at: now,
      trashed_at: null, trashed_by: null, version_of: null, media: null, media_state: needsAnalysis(kind, mime) ? 'pending' : 'none', has_thumbnail: 0,
    });
    classIds.forEach((classId, i) => ctx.db.run('INSERT INTO file_classes (file_id, class_id, position) VALUES (?, ?, ?)', id, classId, i));
    setSubclasses(ctx, id, JSON.parse(upload.subclass_ids) as string[]);
    // Una cartella sparita mentre arrivavano i byte non ferma il file, che resta da sistemare.
    const folder = upload.folder_id;
    const hasPlace = folder === null || (folder !== UNPLACED && ctx.db.get('SELECT 1 FROM folders WHERE id = ? AND user_id = ?', folder, user.id));
    if (hasPlace) ctx.db.run('INSERT INTO placements (user_id, file_id, folder_id, placed_at) VALUES (?, ?, ?, ?)', user.id, id, folder, now);
  });
  if (!isFromDisk) {
    record(ctx, user.id, 'file.upload', { type: 'file', id, name }, { size: upload.size });
    ctx.db.afterCommit(() => ctx.news.add(user.id, id));
  }
  return { fileId: id, dropped: null };
}

function replaceContent(ctx: Ctx, user: AuthUser, { origin, tz }: Sender, upload: Upload, { sha256, kind, mime }: Contents, file: StoredFile): Arrival {
  const now = ctx.now();
  // Se l'ultima versione messa da parte è di poco fa e della stessa persona, il contenuto di adesso è suo e di questa stessa seduta.
  const last = ctx.db.get<{ by: string | null }>(
    'SELECT trashed_by AS by FROM files WHERE trashed_at BETWEEN ? AND ? AND version_of = ? ORDER BY trashed_at DESC, id DESC LIMIT 1', now - ONE_SITTING, now, file.id,
  );
  const keep = last?.by !== user.id;
  checkQuota(ctx, user, file.owner_id, keep ? 0 : file.size);
  const before = ctx.db.get('SELECT * FROM files WHERE id = ?', file.id)!;
  changeFiles(ctx, origin, [file.id], () => {
    ctx.db.run(
      `UPDATE files SET size = :size, sha256 = :sha256, object = :object, mime = :mime, kind = :kind, rev = ${NEXT_REV}, modified_at = :modified, updated_at = :now,
         search = :search, media = NULL, media_state = :state, has_thumbnail = 0 WHERE id = :id`,
      {
        id: file.id, size: upload.size, sha256, object: upload.id, mime, kind, modified: upload.modified_at ?? now, now, search: searchKey(file.name),
        state: needsAnalysis(kind, mime) ? 'pending' : 'none',
      },
    );
    if (keep) keepVersion(ctx, user, before, tz);
  });
  record(ctx, user.id, 'file.replace', { type: 'file', id: file.id, name: file.name }, { size: upload.size });
  return { fileId: file.id, dropped: keep ? null : file };
}

/** Il contenuto di prima finisce nel cestino come file a sé, con lo stesso proprietario, le stesse classi e, per chi lo ripristina, lo stesso posto. */
function keepVersion(ctx: Ctx, user: AuthUser, before: Row, tz: string): void {
  const id = newId();
  const now = ctx.now();
  const name = versionName(before['name'], before['modified_at'], tz);
  insertFile(ctx, { ...before, id, name, rev: 1, updated_at: now, trashed_at: now, trashed_by: user.id, version_of: before['id'] });
  const pair = { id, file: before['id'] as string };
  ctx.db.run('INSERT INTO file_classes (file_id, class_id, position) SELECT :id, class_id, position FROM file_classes WHERE file_id = :file', pair);
  ctx.db.run('INSERT INTO file_subclasses (file_id, subclass_id) SELECT :id, subclass_id FROM file_subclasses WHERE file_id = :file', pair);
  ctx.db.run('INSERT INTO placements (user_id, file_id, folder_id, placed_at) SELECT user_id, :id, folder_id, placed_at FROM placements WHERE file_id = :file', pair);
  if (before['media_state'] === 'pending') ctx.db.afterCommit(() => ctx.media.enqueue(id));
}

/** "Contratto.pdf" → "Contratto (versione del 24.12.2026).pdf". Un nome lunghissimo si accorcia prima, così la data resta. */
export function versionName(name: string, modifiedAt: number, tz: string): string {
  const { stem, ext } = splitExt(name);
  const mark = ` (versione del ${dayIn(tz, modifiedAt).split('-').reverse().join('.')})`;
  const letters = [...stem];
  while (letters.join('').length + mark.length + ext.length + 1 > 200) letters.pop();
  return cleanName(`${letters.join('').trimEnd()}${mark}${ext ? `.${ext}` : ''}`);
}

/** Scrive la riga di un file; nome in chiaro, estensione, chiavi e testo di ricerca vengono dal nome. */
function insertFile(ctx: Ctx, file: Row): void {
  const name = file['name'] as string;
  const info = file['media'] ? (JSON.parse(file['media']) as MediaInfo) : null;
  ctx.db.run(
    `INSERT INTO files (id, name, name_key, sort_key, ext, mime, kind, size, sha256, object, owner_id, rev, created_at, modified_at, updated_at, trashed_at, trashed_by, version_of,
       search, media, media_state, has_thumbnail)
     VALUES (:id, :name, :name_key, :sort_key, :ext, :mime, :kind, :size, :sha256, :object, :owner_id, :rev, :created_at, :modified_at, :updated_at, :trashed_at, :trashed_by, :version_of,
       :search, :media, :media_state, :has_thumbnail)`,
    { ...file, name_key: nameKey(name), sort_key: fileSortKey(name), ext: splitExt(name).ext.toLowerCase(), search: searchKey(name, info?.title, info?.artist, info?.album) },
  );
}
