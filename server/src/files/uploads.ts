import { rm, writeFile } from 'node:fs/promises';
import { checkSubclasses } from '../access/grants.ts';
import { signedIn } from '../admin/users.ts';
import { zoneOf } from '../calendar/tz.ts';
import type { Ctx } from '../core/context.ts';
import { ApiError, diskFull, invalid, isDiskFull, notFound } from '../core/errors.ts';
import { newId } from '../core/ids.ts';
import { cleanName } from '../core/names.ts';
import { created, drain, type AuthUser, type Req, type Router } from '../core/router.ts';
import { id, instant, int, list, nullable, object, optional, str, type Check } from '../core/validate.ts';
import { cleanMime, typeOf } from '../media/kinds.ts';
import { cancel, CANCELLED, checkQuota, checkRights, PATIENCE, register as registerArrival, UNPLACED, type Sender, type Upload } from './arrivals.ts';
import { defaultClasses, defaultSubclasses, requireFolder } from './folders.ts';
import { readFile, type FileJson } from './model.ts';
import { exclusive, finalHash, forgetProgress, idle, isActive, receive, storeBytes, TIMES } from './receive.ts';
import { removeContents } from './trash.ts';

export { uploadsIdle } from './receive.ts';
export { cleanOrphans, cleanUploads, shiftUploads } from './cleanup.ts';

/** `Upload` di docs/API.md, sezione 5.4. */
interface UploadJson {
  id: string;
  offset: number;
  size: number;
  expires_at: number;
  file: FileJson | null;
}

const maybe = <T>(rule: Check<T>): Check<T | null> & { optional: true } => optional(nullable(rule));
const NEW = object({
  client_ref: str({ min: 1, max: 200 }),
  name: maybe(str({ max: 1000 })),
  size: int({ min: 0 }),
  mime: maybe((value) => cleanMime(str({ max: Infinity })(value))),
  modified_at: maybe(instant),
  class_ids: maybe(list(id, { max: 100 })),
  // Le app fino alla 1.1 non le conoscono e non le mandano: a loro non si possono chiedere.
  subclass_ids: maybe(list(id, { max: 100 })),
  folder_id: maybe((value) => (value === UNPLACED ? UNPLACED : id(value))),
  sha256: maybe((value) => str({ pattern: /^[0-9a-f]{64}$/i, message: 'Serve uno SHA-256: 64 cifre esadecimali.' })(value).toLowerCase()),
  replace_file_id: maybe(id),
  base_rev: maybe(int({ min: 1 })),
});
type Wish = ReturnType<typeof NEW>;

// ---------------------------------------------------------------- Apertura

/** Ciò che distingue un contenuto da un altro: se cambia qualcosa qui, i byte già arrivati non valgono più. */
const contentOf = (wish: Wish): Pick<Upload, 'size' | 'modified_at' | 'sha256' | 'replace_file_id' | 'base_rev'> => ({
  size: wish.size,
  modified_at: wish.modified_at ?? null,
  sha256: wish.sha256 ?? null,
  replace_file_id: wish.replace_file_id ?? null,
  base_rev: wish.replace_file_id ? wish.base_rev! : null,
});

const isSame = (upload: Upload, wish: Wish): boolean => Object.entries(contentOf(wish)).every(([key, value]) => upload[key as keyof Upload] === value);

/** Nome, classi, sottoclassi e cartella: vale ciò che ha detto la prima richiesta. Una nuova versione tiene quelli del file che sostituisce. */
function destinationOf(ctx: Ctx, user: AuthUser, wish: Wish): Pick<Upload, 'name' | 'mime' | 'class_ids' | 'subclass_ids' | 'folder_id'> {
  const mime = wish.mime ?? null;
  if (wish.replace_file_id) return { name: '', mime, class_ids: '[]', subclass_ids: '[]', folder_id: null };
  const folder = wish.folder_id ?? null;
  const own = folder !== null && folder !== UNPLACED;
  if (own) requireFolder(ctx, user, folder);
  const classIds = wish.class_ids?.length ? wish.class_ids : own ? defaultClasses(ctx, user, folder) : [];
  const chosen = wish.class_ids?.length ? wish.subclass_ids : null;
  if (chosen) checkSubclasses(ctx.db, user, classIds, chosen, classIds);
  const subclassIds = chosen ?? (own ? defaultSubclasses(ctx, folder, classIds) : []);
  return { name: cleanName(wish.name!), mime, class_ids: JSON.stringify(classIds), subclass_ids: JSON.stringify(subclassIds), folder_id: folder };
}

/** Scrive la riga di un caricamento e controlla che sia permesso: va chiamata in una transazione, che se non lo è torna indietro. */
function write(ctx: Ctx, user: AuthUser, upload: Upload): Upload {
  ctx.db.run(
    `INSERT INTO uploads (id, user_id, client_ref, name, size, mime, modified_at, class_ids, subclass_ids, folder_id, sha256, replace_file_id, base_rev, created_at, updated_at, file_id)
     VALUES (:id, :user_id, :client_ref, :name, :size, :mime, :modified_at, :class_ids, :subclass_ids, :folder_id, :sha256, :replace_file_id, :base_rev, :created_at, :updated_at, NULL)
     ON CONFLICT (id) DO UPDATE SET name = excluded.name, size = excluded.size, mime = excluded.mime, modified_at = excluded.modified_at, class_ids = excluded.class_ids,
       subclass_ids = excluded.subclass_ids, folder_id = excluded.folder_id, sha256 = excluded.sha256, replace_file_id = excluded.replace_file_id, base_rev = excluded.base_rev,
       updated_at = excluded.updated_at, file_id = NULL`,
    { ...upload },
  );
  const replaced = checkRights(ctx, user, upload);
  checkQuota(ctx, user, replaced?.owner_id ?? user.id);
  return upload;
}

/** Il caricamento di questa richiesta: quello già cominciato con lo stesso `client_ref`, o uno nuovo. */
async function open(ctx: Ctx, req: Req, wish: Wish): Promise<{ upload: Upload; isNew: boolean }> {
  const { free } = await ctx.store.disk();
  const found = ctx.db.tx(() => {
    const user = current(ctx, req);
    const now = ctx.now();
    const known = ctx.db.get<Upload>('SELECT * FROM uploads WHERE user_id = ? AND client_ref = ?', user.id, wish.client_ref);
    // Annullato e ancora in mano a qualcuno: forse lo sta facendo ripartire da zero, e allora il caricamento resta quello.
    if (known && (known.file_id !== CANCELLED || isActive(known.id))) {
      if (known.file_id === null && isSame(known, wish)) touch(ctx, known.id);
      return { upload: find(ctx, known.id)!, isNew: false };
    }
    if (free - wish.size < ctx.config.minFreeBytes) throw diskFull();
    // Dopo una rinuncia l'id è un altro: un invio rimasto a metà del caricamento di prima non può finire in questo.
    if (known) ctx.db.run('DELETE FROM uploads WHERE id = ?', known.id);
    const upload = { id: newId(), user_id: user.id, client_ref: wish.client_ref, ...destinationOf(ctx, user, wish), ...contentOf(wish), created_at: now, updated_at: now, file_id: null };
    return { upload: write(ctx, user, upload), isNew: true };
  });
  const { upload, isNew } = found;
  if (upload.file_id === CANCELLED) {
    await idle(upload.id);
    return open(ctx, req, wish);
  }
  if (isNew || upload.file_id !== null || isSame(upload, wish)) return found;
  const again = await restart(ctx, req, wish, upload.id);
  return again ? { upload: again, isNew: false } : open(ctx, req, wish);
}

/**
 * Il file sul telefono è cambiato a metà dell'invio: continuare ne darebbe uno mezzo vecchio e mezzo nuovo, quindi si riparte da zero.
 * Restituisce `null` se mentre si aspettava la situazione è cambiata, e va riguardata da capo.
 */
function restart(ctx: Ctx, req: Req, wish: Wish, uploadId: string): Promise<Upload | null> {
  return exclusive(uploadId, async () => {
    const before = find(ctx, uploadId);
    if (!before || isSame(before, wish) || !cancel(ctx, uploadId)) return null;
    // Annullato, svuotato e riaperto: se il server si fermasse in mezzo, il contenuto nuovo non troverebbe i byte di quello vecchio.
    await dropBytes(ctx, uploadId);
    return ctx.db.tx(() => {
      const user = current(ctx, req);
      const known = find(ctx, uploadId);
      if (known?.file_id !== CANCELLED) return null;
      const isNewFile = !known.replace_file_id && !wish.replace_file_id;
      return write(ctx, user, { ...known, ...(isNewFile ? {} : destinationOf(ctx, user, wish)), ...contentOf(wish), updated_at: ctx.now(), file_id: null });
    });
  });
}

// ---------------------------------------------------------------- Stato

const find = (ctx: Ctx, uploadId: string): Upload | undefined => ctx.db.get<Upload>('SELECT * FROM uploads WHERE id = ?', uploadId);

/** Chi fa la richiesta, con il ruolo di adesso: mentre arrivavano i byte può averlo perso, o la sessione può essere stata chiusa. */
const current = (ctx: Ctx, req: Req): AuthUser => ({ ...req.user, role: signedIn(ctx, req).role });

const touch = (ctx: Ctx, uploadId: string): number => ctx.db.run('UPDATE uploads SET updated_at = ? WHERE id = ? AND file_id IS NULL', ctx.now(), uploadId);

/** Butta ciò che è arrivato. Va chiamata dentro `exclusive` e dopo aver annullato la riga: un file registrato non deve mai restare senza contenuto. */
async function dropBytes(ctx: Ctx, uploadId: string): Promise<void> {
  forgetProgress(uploadId);
  await rm(ctx.store.part(uploadId), { force: true });
  await ctx.store.remove(uploadId);
}

/** Quanti byte ci sono e dove. Conta il disco, non il database: dopo un blocco del server è l'unico a dire la verità. */
async function arrived(ctx: Ctx, { id: uploadId, size }: Upload): Promise<{ bytes: number; path: string; isSettled: boolean }> {
  const path = ctx.store.part(uploadId);
  const bytes = await ctx.store.sizeOf(path);
  if (bytes !== null) return { path, bytes: bytes > size ? 0 : bytes, isSettled: false };
  // Se la registrazione si è interrotta il contenuto è già al suo posto definitivo, con l'id del caricamento: non va mandato di nuovo.
  const object = ctx.store.object(uploadId);
  const isSettled = (await ctx.store.sizeOf(object)) === size;
  return isSettled ? { path: object, bytes: size, isSettled } : { path, bytes: 0, isSettled };
}

/** Perché un caricamento completo è stato rifiutato: se chi lo mandava non c'era più a sentirlo, lo saprà alla prossima domanda. */
interface Refusal {
  error: ApiError;
  isTold: boolean;
}
const refusals = new Map<string, Refusal>();

function refuse(uploadId: string, error: ApiError): void {
  refusals.set(uploadId, { error, isTold: false });
  if (refusals.size > 500) refusals.delete(refusals.keys().next().value!);
}

const gone = (): ApiError => new ApiError('upload_expired', 'Questo caricamento non è più valido. Scegli di nuovo il file.');

/** Il caricamento di chi chiede: di quelli degli altri non si dice nemmeno che esistono. `waited`: chi chiede stava aspettando la fine. */
function requireUpload(ctx: Ctx, req: Req, waited = false): Upload {
  const upload = ctx.db.get<Upload>('SELECT * FROM uploads WHERE id = ? AND user_id = ?', req.params['id']!, req.user.id);
  if (!upload) throw notFound('Caricamento');
  if (upload.file_id !== CANCELLED) return upload;
  const refusal = refusals.get(upload.id);
  if (!refusal || (refusal.isTold && !waited)) throw gone();
  refusal.isTold = !req.res.destroyed;
  throw refusal.error;
}

const uploadJson = (upload: Upload, offset: number, file: FileJson | null = null): UploadJson => ({
  id: upload.id, offset, size: upload.size, expires_at: upload.updated_at + PATIENCE, file,
});

/** La risposta per un caricamento finito, con il file com'è adesso per chi chiede. Se non può più vederlo, dei suoi dati non si dice nulla. */
function finished(ctx: Ctx, req: Req, upload: Upload): UploadJson {
  try {
    return uploadJson(upload, upload.size, readFile(ctx, current(ctx, req), upload.file_id!));
  } catch (error) {
    throw error instanceof ApiError && error.code === 'not_found' ? gone() : error;
  }
}

// ---------------------------------------------------------------- Fine

/**
 * Se sono arrivati tutti i byte li mette al sicuro e registra il file. Va chiamata dentro `exclusive`. Non dipende da chi ha fatto la richiesta:
 * se intanto il telefono si scollega, il lavoro arriva in fondo lo stesso.
 */
async function finish(ctx: Ctx, sender: Sender, uploadId: string): Promise<void> {
  const upload = find(ctx, uploadId);
  if (!upload || upload.file_id !== null) return;
  const { bytes, path, isSettled } = await arrived(ctx, upload);
  if (bytes !== upload.size) return;
  try {
    if (upload.size === 0) await writeFile(path, '', { mode: 0o600 });
    const sha256 = await finalHash(upload, path);
    if (upload.sha256 !== null && upload.sha256 !== sha256) throw new ApiError('checksum_mismatch', 'Il file è arrivato rovinato. Riprova.');
    if (!isSettled) await ctx.store.adopt(path, uploadId);
    const target = upload.replace_file_id && ctx.db.get<{ name: string }>('SELECT name FROM files WHERE id = ?', upload.replace_file_id);
    const type = await typeOf(ctx.store.object(uploadId), target ? target.name : upload.name, upload.mime);
    const { fileId, dropped } = ctx.db.tx(() => {
      const now = find(ctx, uploadId);
      if (!now) throw notFound('Caricamento');
      if (now.file_id !== null) throw gone();
      return registerArrival(ctx, sender, now, { sha256, ...type });
    });
    // Prima si butta ciò che riguardava il contenuto di prima, poi si analizza quello nuovo.
    if (dropped) await removeContents(ctx, [dropped]);
    else if (upload.replace_file_id) ctx.media.forget(fileId);
    ctx.media.enqueue(fileId);
  } catch (error) {
    if (!(error instanceof ApiError)) throw isDiskFull(error) ? diskFull() : error;
    // Una regola ha detto di no: il caricamento è annullato. Con qualunque altro errore i byte restano dove sono, perché il COMMIT potrebbe essere riuscito.
    refuse(uploadId, error);
    cancel(ctx, uploadId);
    // Se intanto ne fosse nato un file, quei byte sono il suo contenuto: non si toccano.
    if (!find(ctx, uploadId)?.file_id) await dropBytes(ctx, uploadId);
    throw error;
  }
}

/** La sessione non conta più, i byte sono arrivati quando era valida; la persona sì, con il ruolo che ha adesso. */
export function stillActive(ctx: Ctx, user: AuthUser): AuthUser {
  const row = ctx.db.get<Pick<AuthUser, 'role'>>('SELECT role FROM users WHERE id = ? AND active = 1', user.id);
  if (!row) throw new ApiError('unauthorized', 'La sessione è scaduta. Accedi di nuovo.');
  return { ...user, role: row.role };
}

const phone = (ctx: Ctx, req: Req): Sender => ({ person: () => stillActive(ctx, req.user), origin: req.session.id, tz: zoneOf(req), isFromDisk: false });

/** Come `finish`, per chi resta ad aspettare: se c'è un rifiuto lo riceve lui, a meno che intanto non se ne sia andato. */
async function finishNow(ctx: Ctx, req: Req, uploadId: string): Promise<void> {
  try {
    await finish(ctx, phone(ctx, req), uploadId);
  } catch (error) {
    const refusal = refusals.get(uploadId);
    if (refusal) refusal.isTold = !req.res.destroyed;
    throw error;
  }
}

/** Riprende una registrazione interrotta senza far aspettare chi chiede. */
function finishLater(ctx: Ctx, req: Req, uploadId: string): void {
  if (isActive(uploadId)) return;
  exclusive(uploadId, () => finish(ctx, phone(ctx, req), uploadId)).catch((error: unknown) => {
    if (!(error instanceof ApiError)) ctx.log.error('Un caricamento completo non si riesce a registrare', error);
  });
}

// ---------------------------------------------------------------- Da un disco

/** Un file di un disco collegato al server, con classi e cartella già decise da chi importa. */
export interface Parcel extends Pick<Upload, 'client_ref' | 'name' | 'size' | 'modified_at' | 'folder_id'> {
  class_ids: string[];
  subclass_ids: string[];
}

/** Aperto o annullato: non ne è nato nessun file. */
const UNBORN = "ifnull(file_id, '') = ''";

/**
 * Fa entrare un file in una volta sola, per la strada dei telefoni: la riga, i byte, la registrazione. Restituisce l'id del file.
 * Se qualcosa va storto è come se non fosse mai partito: i byte sono ancora sul disco, e la prossima volta si rileggono da lì.
 */
export async function take(ctx: Ctx, sender: Sender, { class_ids, subclass_ids, ...parcel }: Parcel, chunks: AsyncIterable<Buffer>): Promise<string> {
  const { id: userId } = sender.person();
  // Rimasto aperto quando il server si è fermato di colpo.
  const left = ctx.db.get<{ id: string }>(`SELECT id FROM uploads WHERE user_id = ? AND client_ref = ? AND ${UNBORN}`, userId, parcel.client_ref);
  if (left) await exclusive(left.id, () => undo(ctx, left.id));
  const mayContinue = async (missing: number): Promise<void> => {
    sender.person();
    const { free } = await ctx.store.disk();
    if (free - missing < ctx.config.minFreeBytes) throw diskFull();
  };
  await mayContinue(parcel.size);
  const [uploadId, now] = [newId(), ctx.now()];
  const known = { mime: null, sha256: null, replace_file_id: null, base_rev: null, created_at: now, updated_at: now, file_id: null };
  ctx.db.tx(() => {
    // Il file nato l'altra volta è stato eliminato per sempre: questo ne prende il posto.
    ctx.db.run('DELETE FROM uploads WHERE user_id = ? AND client_ref = ? AND NOT EXISTS (SELECT 1 FROM files WHERE id = file_id)', userId, parcel.client_ref);
    write(ctx, sender.person(), { id: uploadId, user_id: userId, ...parcel, class_ids: JSON.stringify(class_ids), subclass_ids: JSON.stringify(subclass_ids), ...known });
  });
  return exclusive(uploadId, async () => {
    try {
      if (parcel.size > 0) await storeBytes(chunks, { id: uploadId, size: parcel.size, path: ctx.store.part(uploadId), start: 0, offset: 0 }, mayContinue);
      await finish(ctx, sender, uploadId);
      const fileId = find(ctx, uploadId)?.file_id;
      if (!fileId) throw gone();
      return fileId;
    } catch (error) {
      await undo(ctx, uploadId).catch((also: unknown) => ctx.log.warn('Non riesco a togliere un file copiato a metà', also));
      throw error;
    }
  });
}

/** Prima i byte, poi la riga: a disco pieno è lo spazio che serve al database. Se il file è nato non tocca nulla. Va chiamata dentro `exclusive`. */
async function undo(ctx: Ctx, uploadId: string): Promise<void> {
  forgetProgress(uploadId);
  await rm(ctx.store.part(uploadId), { force: true });
  if (ctx.db.run(`DELETE FROM uploads WHERE id = ? AND ${UNBORN}`, uploadId)) await ctx.store.remove(uploadId);
}

// ---------------------------------------------------------------- Rotte

function startingPoint(req: Req): number {
  const header = String(req.headers['upload-offset'] ?? '');
  if (!/^\d{1,15}$/.test(header)) throw new ApiError('bad_request', 'Manca Upload-Offset, il punto del file da cui si riparte.');
  return Number(header);
}

async function openUpload(ctx: Ctx, req: Req): Promise<{ upload: Upload; isNew: boolean; json: UploadJson }> {
  const wish = await req.body(NEW);
  if (wish.replace_file_id && !wish.base_rev) throw invalid({ base_rev: 'Campo obbligatorio.' });
  if (!wish.replace_file_id && !wish.name) throw invalid({ name: 'Campo obbligatorio.' });
  if (!wish.replace_file_id && !cleanName(wish.name!)) throw invalid({ name: 'Scegli un nome per il file.' });
  const { upload, isNew } = await open(ctx, req, wish);
  const done = (row: Upload): { upload: Upload; isNew: boolean; json: UploadJson } => ({ upload: row, isNew, json: finished(ctx, req, row) });
  if (upload.file_id !== null) return done(upload);
  if (upload.size === 0) {
    // Non c'è nulla da mandare: nasce subito.
    const waited = isActive(upload.id);
    await exclusive(upload.id, () => finishNow(ctx, req, upload.id));
    return done(requireUpload(ctx, { ...req, params: { id: upload.id } }, waited));
  }
  const { bytes } = await arrived(ctx, upload);
  if (bytes === upload.size) finishLater(ctx, req, upload.id);
  return { upload, isNew, json: uploadJson(upload, bytes) };
}

async function sendBytes(ctx: Ctx, req: Req): Promise<UploadJson> {
  const { raw, res } = req;
  const found = requireUpload(ctx, req);
  if (found.file_id !== null) return finished(ctx, req, found);
  const offset = startingPoint(req);
  const { id: uploadId } = found;

  let isReceiving = false;
  const sign = setInterval(() => {
    if (!isReceiving && !res.headersSent && !res.destroyed && raw.httpVersion !== '1.0') res.writeProcessing();
  }, TIMES.sign);
  const mayContinue = async (missing: number): Promise<void> => {
    current(ctx, req);
    const { free } = await ctx.store.disk();
    if (free - missing < ctx.config.minFreeBytes) throw diskFull();
  };
  const waited = isActive(uploadId);
  // Chi ha già mandato tutto non va interrotto: la registrazione arriva in fondo, e chi arriva dopo ne aspetta l'esito.
  let isFinishing = false;
  const giveUp = (): void => void (isFinishing || raw.complete || raw.destroy());
  try {
    return await exclusive(uploadId, async () => {
      const upload = requireUpload(ctx, req, waited);
      if (upload.file_id !== null) return finished(ctx, req, upload);
      const { bytes: start, path } = await arrived(ctx, upload);
      if (offset > start) throw new ApiError('offset_mismatch', 'Il server è arrivato a un altro punto del file.', { offset: start });
      let reached = start;
      if (start < upload.size) {
        isReceiving = true;
        try {
          reached = await receive(raw, { id: uploadId, size: upload.size, path, start, offset }, mayContinue);
        } finally {
          isReceiving = false;
          touch(ctx, uploadId);
        }
      }
      isFinishing = true;
      current(ctx, req);
      if (reached === upload.size) {
        raw.resume(); // ciò che arriva ancora c'è già
        await finishNow(ctx, req, uploadId);
      }
      const now = requireUpload(ctx, req, true);
      return now.file_id === null ? uploadJson(now, reached) : finished(ctx, req, now);
    }, giveUp);
  } finally {
    clearInterval(sign);
  }
}

export function register(router: Router, ctx: Ctx): void {
  router.post('/uploads', 'user', async (req) => {
    const { isNew, json } = await openUpload(ctx, req);
    return isNew ? created(json) : json;
  });

  router.get('/uploads/:id', 'user', async (req) => {
    const upload = requireUpload(ctx, req);
    if (upload.file_id !== null) return finished(ctx, req, upload);
    const { bytes } = await arrived(ctx, upload);
    if (bytes === upload.size) finishLater(ctx, req, upload.id);
    return uploadJson(upload, bytes);
  });

  router.patch('/uploads/:id', 'user', async (req) => {
    const json = await sendBytes(ctx, req);
    // Il file c'è già tutto ma il corpo sta ancora arrivando: si risponde senza aspettarlo.
    if (!req.raw.complete) drain(req.raw);
    return json;
  });

  router.delete('/uploads/:id', 'user', async (req) => {
    const uploadId = req.params['id']!;
    // Finito, mai esistito o di un altro: la risposta è la stessa e non succede nulla.
    if (ctx.db.get('SELECT 1 FROM uploads WHERE id = ? AND user_id = ?', uploadId, req.user.id) && cancel(ctx, uploadId)) {
      await exclusive(uploadId, () => dropBytes(ctx, uploadId));
    }
  });
}
