import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { record } from '../admin/activity.ts';
import { admins, tell, usedBytes } from '../admin/users.ts';
import { fromWall } from '../calendar/tz.ts';
import type { Ctx } from '../core/context.ts';
import { jsonList } from '../core/db.ts';
import { ApiError, diskFull, forbidden, isDiskFull } from '../core/errors.ts';
import { newId } from '../core/ids.ts';
import { cleanName, nameKey } from '../core/names.ts';
import type { AuthUser } from '../core/router.ts';
import type { Sender } from '../files/arrivals.ts';
import { together, touchFolders, touchNamesakes } from '../files/changes.ts';
import { stillActive, take } from '../files/uploads.ts';
import { Silence, Unavailable, type DiskClient } from './client.ts';
import { hasWallDates } from './formats.ts';
import { CHUNK, Stop, type Chunk, type Folder, type Reason } from './protocol.ts';

// Copiare in Mind i file di un disco collegato. Li legge l'aiutante, un pezzo alla volta, e li scrive il server per la strada dei telefoni (files/uploads.ts):
// permessi, quota e spazio si ricontrollano a ogni file. Sul disco non cambia nulla, e rifarlo non fa doppioni: ciò che c'è già si salta.

/** In millisecondi; le prove li accorciano. */
export const TIMES = {
  /** Prima di dire quanto manca bisogna aver visto quanto si va veloci. */
  warmUp: 5000,
  /** Quando qualcosa non si legge, ogni quanto al massimo si guarda se il disco è ancora collegato. */
  check: 2000,
  /** Se l'aiutante non risponde, di solito lo stanno aggiornando: si riprova dopo queste pause. */
  pauses: [1000, 2000, 5000, 10_000],
};
/** Dopo così tanti errori di fila il disco non funziona più, anche se risulta ancora collegato. */
const TOO_MANY = 100;
/** Quante volte si ricomincia un file che cambia mentre lo si legge. */
const TRIES = 3;
/** Registrare un file costa quanto copiare questi byte, anche se è minuscolo: serve solo a stimare quanto manca. */
const EACH = 2 * 1024 * 1024;
/** Quante cartelle una dentro l'altra accetta Mind, come in files/folders.ts. */
const MAX_DEPTH = 40;
/** Le date che Mind accetta (core/validate.ts): un disco rovinato ne può avere di qualunque anno. */
const [FIRST_DAY, LAST_DAY] = [Date.UTC(1900, 0), Date.UTC(2200, 0)];

interface Count {
  files: number;
  bytes: number;
}

/** Perché è finita male. `quota`: lo spazio concesso a chi importa non basta. `failed` può avere anche `message`: la regola di Mind che ha detto di no. */
export type Trouble = Reason | { code: 'quota'; needed: number; room: number };

/** `Import` di docs/API.md, sezione 12. */
export interface Import {
  id: string;
  /** Di chi: i file sono suoi, e la cartella in cui finiscono la apre solo lui. */
  user_id: string;
  disk: { id: string; title: string; about: string };
  state: 'counting' | 'running' | 'done' | 'stopped' | 'failed';
  /** Tutti i file scelti, e i byte di quelli da copiare. */
  found: Count;
  done: Count;
  skipped: { already: number; trashed: number; unreadable: number };
  /** Il file che si sta copiando, com'è sul disco. */
  current: string | null;
  /** In secondi. */
  left: number | null;
  error: Trouble | null;
  started_at: number;
  finished_at: number | null;
  folder: { id: string; name: string } | null;
}

/** Che cosa copiare, per chi, e da quale disco. */
export interface Order {
  user: AuthUser;
  /** Il fuso di chi importa: vale per le date nei nomi, e per quelle dei dischi che non dicono il loro. */
  tz: string;
  disk: { id: string; key: string; title: string; about: string };
  part: { id: string; key: string | null; label: string | null; format: string | null; size: number };
  path: string[];
  /** Le voci scelte di quella cartella; null: tutte. */
  names: string[] | null;
  class_ids: string[];
  subclass_ids: string[];
}

/** L'importazione in corso, o l'ultima finita finché non se ne chiude l'avviso. Una alla volta, e solo in memoria: se il server si riavvia si rifà, e continua. */
export class Importer {
  readonly #ctx: Ctx;
  readonly #client: DiskClient;
  #run: Run | null = null;
  #isClosed = false;

  constructor(ctx: Ctx, client: DiskClient) {
    this.#ctx = ctx;
    this.#client = client;
  }

  get json(): Import | null {
    return this.#run?.json ?? null;
  }

  /** Sta copiando. Con `diskId`: proprio da quel disco. */
  isBusy(diskId?: string): boolean {
    return this.#run !== null && !this.#run.isOver && (diskId === undefined || this.#run.order.disk.id === diskId);
  }

  /** `false`: ce n'è già una in corso. */
  start(order: Order): boolean {
    if (this.isBusy() || this.#isClosed) return false;
    this.#run = new Run(this.#ctx, this.#client, order);
    return true;
  }

  /** Ferma quella in corso, e aspetta che abbia smesso di scrivere; di quella finita chiude l'avviso. */
  async dismiss(): Promise<void> {
    if (this.isBusy()) await this.#run!.stop();
    else this.#run = null;
  }

  /** Il server si spegne. */
  async close(): Promise<void> {
    this.#isClosed = true;
    if (this.isBusy()) await this.#run!.stop();
  }
}

/** Che ne è stato dei file, o che ne sarà. `files` e `bytes`: quelli da copiare, o già copiati. */
interface Tally extends Count {
  already: number;
  trashed: number;
  lost: number;
}
const tally = (): Tally => ({ files: 0, bytes: 0, already: 0, trashed: 0, lost: 0 });
const total = ({ files, already, trashed, lost }: Tally): number => files + already + trashed + lost;

type Entry = Folder['entries'][number];
type Piece = { chunk: Chunk; bytes: Buffer };

/** Dal disco non si legge: Mind non c'entra, e con gli altri file si può andare avanti. */
class Lost extends Error {}
/** Qualcuno l'ha cambiato mentre lo si leggeva. */
class Changed extends Lost {}

/** Non risponde l'aiutante: del disco non si sa nulla. */
const isAway = (error: unknown): boolean => error instanceof Unavailable || error instanceof Silence;

/** Quanto pesa un errore, tra quelli di fila che dicono che il disco non funziona più. */
function weigh({ cause }: Lost): number {
  // Di un file che il sistema non lascia aprire, come quelli cifrati da Windows, il disco non ha colpa.
  if (cause instanceof Stop) return ['gone', 'unreadable'].includes(cause.reason.code) ? 1 : 0;
  // Chi non risponde affatto fa aspettare minuti ogni volta: ne bastano pochi.
  return cause ? TOO_MANY / 5 : 0;
}

const KNOWN = `SELECT u.client_ref AS ref, f.trashed_at IS NOT NULL AS trashed FROM json_each(:refs) j
  CROSS JOIN uploads u ON u.user_id = :user AND u.client_ref = j.value CROSS JOIN files f ON f.id = u.file_id`;

class Run {
  readonly order: Order;
  readonly #ctx: Ctx;
  readonly #client: DiskClient;
  readonly #sender: Sender;
  readonly #places: Places;
  readonly #halt = new AbortController();
  readonly #done: Promise<void>;
  readonly #id = randomUUID();
  readonly #startedAt: number;
  #state: Import['state'] = 'counting';
  #error: Trouble | null = null;
  #finishedAt: number | null = null;
  #current: string | null = null;
  /** Quando si è cominciato a copiare. */
  #since = 0;
  /** Prima si contano, poi si copiano: si passa due volte sugli stessi file, e la seconda può andare diversamente. */
  readonly #counted = tally();
  readonly #met = tally();
  #now = this.#counted;
  /** Quanti di quelli che non si leggono lo erano con il disco di sicuro collegato. */
  #sure = 0;
  /** Errori di fila, senza aver letto nulla in mezzo. */
  #row = 0;
  #checkedAt = -Infinity;

  constructor(ctx: Ctx, client: DiskClient, order: Order) {
    this.#ctx = ctx;
    this.#client = client;
    this.order = order;
    this.#sender = { person: () => this.#person(), origin: null, tz: order.tz, isFromDisk: true };
    this.#places = new Places(ctx, order.user.id, order.disk);
    this.#startedAt = ctx.now();
    this.#done = this.#go();
  }

  get isOver(): boolean {
    return this.#finishedAt !== null;
  }

  stop(): Promise<void> {
    this.#halt.abort();
    return this.#done;
  }

  get json(): Import {
    const { disk, user } = this.order;
    const [counted, met] = [this.#counted, this.#met];
    const isDone = this.#state === 'done';
    // Alla fine valgono i conti di chi ha copiato. Ciò che contando c'era e poi no in Mind non è arrivato: sta con ciò che non si legge.
    const { already, trashed } = isDone ? met : counted;
    const unreadable = isDone ? Math.max(met.lost, total(counted) - met.files - already - trashed) : Math.max(counted.lost, met.lost);
    return {
      id: this.#id, user_id: user.id, disk: { id: disk.id, title: disk.title, about: disk.about }, state: this.#state,
      found: isDone ? { files: met.files + already + trashed + unreadable, bytes: met.bytes } : { files: total(counted), bytes: Math.max(counted.bytes, met.bytes) },
      done: { files: met.files, bytes: met.bytes },
      skipped: { already, trashed, unreadable },
      current: this.#current, left: this.#left, error: this.#error, started_at: this.#startedAt, finished_at: this.#finishedAt, folder: this.#places.home,
    };
  }

  get #left(): number | null {
    const elapsed = performance.now() - this.#since;
    if (this.#state !== 'running' || elapsed < TIMES.warmUp) return null;
    const done = this.#met.bytes + this.#met.files * EACH;
    const missing = this.#counted.bytes + (this.#counted.files - this.#met.lost) * EACH - done;
    return done ? Math.max(0, Math.round((missing * elapsed) / done / 1000)) : null;
  }

  // ---------------------------------------------------------------- Dall'inizio alla fine

  async #go(): Promise<void> {
    try {
      await this.#count();
      await this.#checkRoom();
      await this.#copy();
      this.#finish('done');
    } catch (error) {
      this.#finish(...(await this.#verdict(error)));
    }
  }

  async #count(): Promise<void> {
    for await (const { path, files } of this.#walk()) {
      for (const { file, known } of this.#recall(path, files)) {
        if (known) this.#counted[known]++;
        else {
          this.#counted.files++;
          this.#counted.bytes += file.size;
        }
      }
    }
    await this.#checkEnd(1);
  }

  /** Si dice subito che non ci sta tutto, invece di fermarsi a metà. */
  async #checkRoom(): Promise<void> {
    if (this.#counted.bytes > (await this.#room())) throw diskFull();
    if (this.#counted.bytes > this.#allowance()) throw new ApiError('quota_exceeded', 'Non hai più abbastanza spazio per questi file.');
  }

  async #copy(): Promise<void> {
    this.#state = 'running';
    this.#since = performance.now();
    this.#now = this.#met;
    this.#sure = 0;
    for await (const { path, files } of this.#walk()) {
      for (const { file, known } of this.#recall(path, files)) {
        if (known) this.#met[known]++;
        else await this.#bring(path, file);
      }
    }
    await this.#checkEnd(total(this.#counted));
  }

  /** Che cosa dire a chi guarda di ciò che ha interrotto la copia. */
  async #verdict(error: unknown): Promise<[Import['state'], Trouble | null]> {
    try {
      if (this.#halt.signal.aborted || !this.#isAllowed) return ['stopped', null];
      if (error instanceof Stop) return ['failed', error.reason];
      const needed = this.#counted.bytes - this.#met.bytes;
      const code = isDiskFull(error) ? 'insufficient_storage' : error instanceof ApiError ? error.code : null;
      if (code === 'insufficient_storage') return ['failed', { code: 'no_space', needed, room: await this.#room() }];
      if (code === 'quota_exceeded') return ['failed', { code: 'quota', needed, room: this.#allowance() }];
      if (error instanceof ApiError) return ['failed', { code: 'failed', message: error.message }];
    } catch (also) {
      this.#ctx.log.error('Non riesco a capire perché la copia da un disco si è fermata', also);
    }
    this.#ctx.log.error('La copia da un disco si è fermata', error);
    return ['failed', { code: 'failed' }];
  }

  #finish(state: Import['state'], error: Trouble | null = null): void {
    const { user, disk } = this.order;
    const { files: count, bytes } = this.#met;
    this.#state = state;
    this.#error = error;
    this.#current = null;
    this.#finishedAt = this.#ctx.now();
    try {
      this.#ctx.db.tx(() => {
        // Una riga sola per tutti: con una per file, diecimila foto coprirebbero ogni altra cosa.
        if (count) record(this.#ctx, user.id, 'disk.import', { type: 'disk', id: disk.key, name: disk.title }, { count, bytes });
        tell(this.#ctx, null, ['disks'], admins(this.#ctx));
      });
    } catch (also) {
      this.#ctx.log.error('Non riesco a scrivere nel registro la copia da un disco', also);
    }
  }

  // ---------------------------------------------------------------- Chi importa, e quanto posto ha

  /** Chi importa, com'è adesso. La sua sessione non conta: la copia continua anche a pagina chiusa. */
  #person(): AuthUser {
    const user = stillActive(this.#ctx, this.order.user);
    if (user.role !== 'admin') throw forbidden('Serve un amministratore.');
    return user;
  }

  get #isAllowed(): boolean {
    try {
      return Boolean(this.#person());
    } catch (error) {
      if (error instanceof ApiError) return false;
      throw error;
    }
  }

  async #room(): Promise<number> {
    const { free } = await this.#ctx.store.disk();
    return Math.max(0, free - this.#ctx.config.minFreeBytes);
  }

  #allowance(): number {
    const { user } = this.order;
    const quota = this.#ctx.db.get<{ quota: number | null }>('SELECT quota_bytes AS quota FROM users WHERE id = ?', user.id)?.quota ?? Infinity;
    return Math.max(0, quota - usedBytes(this.#ctx, user.id));
  }

  // ---------------------------------------------------------------- Il disco

  /** Percorre ciò che si è scelto, una pagina alla volta: in memoria restano solo le cartelle ancora da aprire. */
  async *#walk(): AsyncGenerator<{ path: string[]; files: Entry[] }> {
    const { path: start, names } = this.order;
    const wanted = names && new Set(names);
    const todo = [{ path: start, from: 0 }];
    for (let at = todo.pop(); at; at = todo.pop()) {
      const { path, from } = at;
      const isChoice = wanted !== null && path === start;
      this.#person();
      const page = await this.#open(path, from);
      if (!page) continue;
      const entries = isChoice ? page.entries.filter(({ name }) => wanted.delete(name)) : page.entries;
      // I nomi che non si riescono a leggere: chi sceglie voce per voce non li ha potuti scegliere. La somma è di tutta la cartella, e torna in ogni pagina.
      if (!isChoice && from === 0) this.#now.lost += page.skipped;
      if (page.next !== null && !(isChoice && !wanted.size)) todo.push({ path, from: page.next });
      // Si riprende dal fondo: al contrario, così si va in ordine.
      for (const { name, kind } of entries.toReversed()) if (kind === 'folder') todo.push({ path: [...path, name], from: 0 });
      yield { path, files: entries.filter(({ kind }) => kind === 'file') };
    }
    // Scelti, e nel frattempo spariti.
    this.#now.lost += wanted?.size ?? 0;
  }

  /** Una pagina di una cartella; null se non si legge. */
  #open(path: string[], from: number): Promise<Folder | null> {
    return this.#attempt(path, () => this.#fetch(() => this.#client.ask('folder', { part: this.order.part.id, path, from }, this.#halt.signal)));
  }

  async #read(path: string[], offset: number): Promise<Piece> {
    const piece = await this.#fetch(() => this.#client.read(this.order.part.id, path, offset, CHUNK, this.#halt.signal));
    if (!piece.chunk.size && offset < piece.chunk.total) throw new Lost('Il file finisce prima di quanto dichiara');
    return piece;
  }

  /** Legge qualcosa dal disco. Se non ce la fa il disco, e non è l'aiutante che manca, l'errore è un `Lost`. */
  async #fetch<T>(work: () => Promise<T>): Promise<T> {
    try {
      const found = await this.#patiently(work);
      // Il disco c'è: ciò che prima non si leggeva era proprio rovinato.
      this.#row = 0;
      this.#sure = this.#now.lost;
      return found;
    } catch (error) {
      throw this.#halt.signal.aborted || isAway(error) ? error : new Lost('Non si legge', { cause: error });
    }
  }

  async #patiently<T>(work: () => Promise<T>, [pause, ...others] = TIMES.pauses): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (pause === undefined || !isAway(error)) throw error;
      await wait(pause, undefined, { signal: this.#halt.signal });
      return this.#patiently(work, others);
    }
  }

  /** Un file o una cartella: se non si legge lo si conta e si va avanti con gli altri, e il risultato è null. Se non si legge perché il disco non c'è più ci si ferma. */
  async #attempt<T>(path: string[], work: () => Promise<T>): Promise<T | null> {
    for (let tries = 1; ; tries++) {
      try {
        return await work();
      } catch (error) {
        if (!(error instanceof Lost)) throw error;
        if (error instanceof Changed && tries < TRIES) continue;
        const isDue = performance.now() - this.#checkedAt >= TIMES.check;
        if (isDue) await this.#check();
        // Il disco c'è. Forse l'aiutante guardava dove non è più: il desktop l'ha appena chiuso, e adesso lo apre lui.
        if (isDue && tries === 1) continue;
        this.#lose(path, error);
        return null;
      }
    }
  }

  #lose(path: string[], error: Lost): void {
    if (++this.#now.lost <= 20) this.#ctx.log.warn(`Dal disco «${this.order.disk.title}» non si legge ${path.join('/')}`, error.cause ?? error);
    this.#row += weigh(error);
    if (this.#row >= TOO_MANY) throw new Stop('unplugged');
  }

  /** Il disco è ancora lì, e non lo si sta usando per altro? Chi legge sa solo che qualcosa non va: lo sa l'elenco. */
  async #check(): Promise<void> {
    const { disk: { id }, part } = this.order;
    const { disks } = await this.#patiently(() => this.#client.ask('list', { files: 0, bytes: 0, others: 0 }, this.#halt.signal));
    this.#checkedAt = performance.now();
    const disk = disks.find((disk) => disk.id === id && disk.parts.some((other) => other.id === part.id));
    if (disk && !(disk.uses.length && !disk.can.look.ok)) {
      this.#sure = this.#now.lost;
      return;
    }
    // Gli ultimi errori erano per questo, e non per i file.
    this.#now.lost = this.#sure;
    const { ok: _, code, ...details } = disk && !disk.can.look.ok ? disk.can.look : { ok: false, code: 'unplugged' as const };
    throw new Stop(code, details);
  }

  /** Arrivati in fondo, se manca qualcosa si guarda se c'è ancora il disco: di uno staccato può restare una cartella vuota, che si apre senza errori. */
  async #checkEnd(expected: number): Promise<void> {
    if (this.#now.lost > this.#sure || total(this.#now) < expected) await this.#check();
  }

  // ---------------------------------------------------------------- Un file

  /** Il nome con cui ci si ricorda di un file di un disco: lo stesso file, con la stessa data, non entra due volte. */
  #refOf(path: string[], { name, size, modified_at }: Entry): string {
    const { disk, part } = this.order;
    return `disco:${createHash('sha256').update(JSON.stringify([part.key ?? [disk.key, part.label, part.size], [...path, name], size, modified_at])).digest('hex')}`;
  }

  /** Di ogni file, se Mind ce l'ha già. Uno eliminato per sempre è come se non fosse mai arrivato. */
  #recall(path: string[], files: Entry[]): { file: Entry; known: 'already' | 'trashed' | null }[] {
    const refs = files.map((file) => this.#refOf(path, file));
    const rows = this.#ctx.db.all<{ ref: string; trashed: number }>(KNOWN, { refs: jsonList(refs), user: this.order.user.id });
    const known = new Map(rows.map(({ ref, trashed }) => [ref, trashed ? 'trashed' : 'already'] as const));
    return files.map((file, i) => ({ file, known: known.get(refs[i]!) ?? null }));
  }

  async #bring(path: string[], file: Entry): Promise<void> {
    const whole = [...path, file.name];
    this.#current = whole.join('/');
    const { bytes } = this.#met;
    const isDone = await this.#attempt(whole, async () => {
      try {
        await this.#copyFile(path, file);
        return true;
      } catch (error) {
        // Metà vecchio e metà nuovo non è un file: quando si ricomincia si riparte da zero.
        this.#met.bytes = bytes;
        throw error;
      }
    });
    if (!isDone) this.#counted.bytes -= file.size;
  }

  async #copyFile(path: string[], file: Entry): Promise<void> {
    const first = await this.#read([...path, file.name], 0);
    const { total: size, modified_at } = first.chunk;
    if (size !== file.size || modified_at !== file.modified_at) {
      // Cambiato dopo l'elenco: vale com'è adesso, e forse in Mind c'è già.
      this.#counted.bytes += size - file.size;
      Object.assign(file, { size, modified_at });
      const known = this.#recall(path, [file])[0]!.known;
      if (known) {
        this.#counted.bytes -= size;
        this.#met[known]++;
        return;
      }
    }
    this.#person();
    const parcel = {
      client_ref: this.#refOf(path, file), name: cleanName(file.name) || 'Senza nome', size, class_ids: this.order.class_ids, subclass_ids: this.order.subclass_ids, folder_id: this.#places.at(path),
      modified_at: this.#dateOf(modified_at),
    };
    await take(this.#ctx, this.#sender, parcel, this.#pieces([...path, file.name], first));
    this.#met.files++;
  }

  #dateOf(modifiedAt: number): number | null {
    const at = hasWallDates(this.order.part.format) ? fromWall(this.order.tz, modifiedAt) : modifiedAt;
    return at >= FIRST_DAY && at < LAST_DAY ? at : null;
  }

  /** I byte di un file. Mentre si scrive un pezzo si legge già il prossimo. */
  async *#pieces(path: string[], first: Piece): AsyncGenerator<Buffer> {
    const { total, modified_at } = first.chunk;
    let offset = 0;
    for (let piece: Piece | null = first; piece; ) {
      if (piece.chunk.total !== total || piece.chunk.modified_at !== modified_at) throw new Changed('Il file è cambiato mentre lo si leggeva');
      offset += piece.chunk.size;
      const next: Promise<Piece> | null = offset < total ? this.#read(path, offset) : null;
      // Se chi scrive si ferma prima non lo aspetta più nessuno.
      next?.catch(() => {});
      yield piece.bytes;
      this.#met.bytes += piece.chunk.size;
      piece = await next;
    }
  }
}

// ---------------------------------------------------------------- Dove finiscono

/** Le cartelle di Mind per i file di un disco: una con il nome del disco, e dentro le stesse che ci sono sul disco. Nascono quando ci entra qualcosa. */
class Places {
  readonly #ctx: Ctx;
  readonly #userId: string;
  readonly #title: string;
  /** La strada fino all'ultima usata, con i nomi del disco. Conta l'id: se intanto qualcuno ne rinomina o sposta una, si continua lì. */
  readonly #way: { name: string; id: string }[] = [];
  #homeId: string | null;

  constructor(ctx: Ctx, userId: string, { title, about }: { title: string; about: string }) {
    this.#ctx = ctx;
    this.#userId = userId;
    this.#title = cleanName(title) ? title : about;
    this.#homeId = this.#find(null, nameKey(cleanName(this.#title)));
  }

  /** La cartella del disco, com'è adesso; null se non è ancora nata, o se l'hanno eliminata. */
  get home(): Import['folder'] {
    return (this.#homeId && this.#ctx.db.get<{ id: string; name: string }>('SELECT id, name FROM folders WHERE id = ?', this.#homeId)) || null;
  }

  /** La cartella per i file che sul disco stanno in `path`. */
  at(path: string[]): string {
    const names = [this.#title, ...path];
    const way = this.#way;
    let same = 0;
    while (same < way.length && way[same]!.name === names[same]) same++;
    way.length = same;
    // Eliminata una cartella, se ne vanno anche quelle dentro: si riparte dall'ultima che c'è ancora.
    while (way.length && !this.#ctx.db.get('SELECT 1 FROM folders WHERE id = ?', way.at(-1)!.id)) way.pop();
    for (const name of names.slice(way.length)) way.push({ name, id: this.#enter(way.at(-1)?.id ?? null, cleanName(name) || 'Senza nome') });
    this.#homeId = way[0]!.id;
    return way.at(-1)!.id;
  }

  #find(parentId: string | null, key: string): string | null {
    const known = this.#ctx.db.get<{ id: string }>("SELECT id FROM folders WHERE user_id = ? AND ifnull(parent_id, '') = ? AND name_key = ?", this.#userId, parentId ?? '', key);
    return known?.id ?? null;
  }

  /** Quella che c'è già, o una nuova. Più in fondo di quanto Mind accetta non si va: i file restano nell'ultima possibile. */
  #enter(parentId: string | null, name: string): string {
    const key = nameKey(name);
    const known = this.#find(parentId, key);
    if (known) return known;
    if (parentId !== null && this.#depth(parentId) >= MAX_DEPTH) return parentId;
    const [id, now] = [newId(), this.#ctx.now()];
    together(this.#ctx, null, () => {
      this.#ctx.db.run(
        'INSERT INTO folders (id, user_id, parent_id, name, name_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, this.#userId, parentId, name, key, now, now,
      );
      touchFolders(this.#ctx, null, this.#userId, [id]);
      touchNamesakes(this.#ctx, null, this.#userId, parentId, key);
    });
    return id;
  }

  #depth(folderId: string): number {
    const { depth } = this.#ctx.db.get<{ depth: number }>(
      `WITH RECURSIVE up (id, parent_id) AS (SELECT id, parent_id FROM folders WHERE id = ? UNION SELECT d.id, d.parent_id FROM up CROSS JOIN folders d ON d.id = up.parent_id)
       SELECT count(*) AS depth FROM up`,
      folderId,
    )!;
    return depth;
  }
}
