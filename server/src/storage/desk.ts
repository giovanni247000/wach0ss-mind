import { readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { admins } from '../admin/users.ts';
import { COPY_STATE, type Copy } from '../copy-state.ts';
import type { Ctx } from '../core/context.ts';
import { disks, type Stuck } from '../disks.ts';
import { DiskClient } from './client.ts';
import { Importer } from './import.ts';
import { isActive, type Held, type Pulse, type Storage } from './protocol.ts';

// Ciò che il server sa dei dischi. Lo chiede all'aiutante, e quando cambia qualcosa avvisa le pagine aperte di chi amministra. Finché nessuno le guarda
// l'aiutante dorme.

const EVERY = 2000;
/** Se l'aiutante non risponde si riprova con calma. */
const PATIENCE = 30_000;
/** Per quanto si parla di un errore del disco che poi non si è più ripetuto. */
const MEMORY = 30 * 86_400_000;

/** La scrive `nass copia`: la pagina la legge soltanto. */
export { COPY_STATE, type Copy };

/** Vuota: solo le prove ci mettono una cartella. */
const root = (): string => process.env['NASS_TEST_ROOT'] ?? '';
/** Quando è stato scritto un file; 0 se non c'è. */
function timeOf(path: string): number {
  try {
    return Math.round(statSync(path).mtimeMs);
  } catch {
    return 0;
  }
}

export class Desk {
  readonly client = new DiskClient();
  /** Chi copia in Mind i file di un disco. */
  readonly imports: Importer;
  /** Il disco dei file non si può più usare finché non lo si ricollega: chi ha avviato il server sa se lo può far fare. */
  onStuck: ((how: Stuck) => void) | null = null;
  /** Questo server riparte dopo che il suo disco è stato ricollegato per un errore: allora deploy/ricollega.sh ha annotato quando. */
  readonly isBack: boolean;
  readonly #ctx: Ctx;
  readonly #timer: NodeJS.Timeout;
  /** Vuoto: conta la sua data, quella dell'ultimo errore. Sta dove non lo si porta su un altro disco insieme ai file. */
  readonly #trace: string;
  #errorAt: number;
  #errors: number;
  #stuck: Stuck | null = null;
  #isTrying = false;
  #trouble = '';
  #plugged = plugged();
  #last: Pulse | null = null;
  #lastCopy: string | null = null;
  #nightly: boolean | null = null;
  #isAsking = false;
  #restingUntil = 0;

  constructor(ctx: Ctx) {
    this.#ctx = ctx;
    this.imports = new Importer(ctx, this.client);
    this.#trace = join(ctx.store.dir, 'cache', 'errore-del-disco');
    this.#errorAt = timeOf(this.#trace);
    const noted = timeOf(`${root()}/run/nass-errore`);
    this.isBack = noted > 0;
    const { count, at } = disks.errors(ctx.store.dir);
    this.#errors = count;
    this.#note(Math.max(noted, at));
    this.#timer = setInterval(() => {
      this.#count();
      void this.#watch();
    }, EVERY);
    this.#timer.unref();
  }

  /** Va aspettata prima di chiudere il database: chi sta copiando da un disco smette, e non lascia niente a metà. */
  close(): Promise<void> {
    clearInterval(this.#timer);
    return this.imports.close();
  }

  /** La copia di sicurezza parte da sola ogni notte. Chi la sceglie dalla pagina non riavvia il server: ciò che ha letto all'avvio può essere vecchio. */
  get isNightly(): boolean {
    return this.#nightly ?? this.#ctx.config.nightlyCopy;
  }

  /** Il disco con i file di Mind non lascia più scrivere. */
  get isReadOnly(): boolean {
    return this.#stuck !== null || disks.isReadOnly(this.#ctx.store.dir);
  }

  /** Quando quel disco ha dato l'ultimo errore; null se è passato un mese, o se non ne ha mai dati. */
  get errorAt(): number | null {
    return this.#ctx.now() - this.#errorAt < MEMORY ? this.#errorAt : null;
  }

  #note(at: number): void {
    if (at <= this.#errorAt) return;
    this.#errorAt = at;
    try {
      writeFileSync(this.#trace, '');
      utimesSync(this.#trace, at / 1000, at / 1000);
    } catch {
      // Proprio adesso non ci si può scrivere. Se il server si ferma per questo, lo ritrova quando riparte.
    }
  }

  /** Gli errori che il disco ha dato al sistema, anche mentre nessuno usava Mind. */
  #count(): void {
    const { count, at } = disks.errors(this.#ctx.store.dir);
    if (count > this.#errors) {
      this.#note(at);
      void this.doubt();
    }
    this.#errors = count;
  }

  /** Con i file di Mind qualcosa è andato storto, e può essere colpa del disco: si prova se si può ancora usare. */
  async doubt(): Promise<void> {
    if (this.#isTrying) return;
    this.#isTrying = true;
    try {
      const before = this.#stuck;
      this.#stuck = await disks.stuck(this.#ctx.store.dir);
      if (!this.#stuck || before) return;
      this.#note(this.#ctx.now());
      this.#ctx.log.error(`Il disco con i file di Mind ha dato un errore, e il sistema non ci lascia più ${this.#stuck === 'all' ? 'né leggere né scrivere' : 'scrivere'}.`);
      this.onStuck?.(this.#stuck);
      if (this.#stuck === 'write') this.#ctx.db.shelter();
    } catch (error) {
      this.#ctx.log.error('Il disco con i file di Mind dà errori', error);
    } finally {
      this.#isTrying = false;
    }
  }

  async list(): Promise<Storage> {
    const storage = await this.client.ask('list', held(this.#ctx));
    this.#last = storage;
    this.#nightly = storage.backup !== null;
    return storage;
  }

  async pulse(): Promise<Pulse> {
    return (this.#last = await this.client.ask('pulse', {}));
  }

  /** Sta succedendo qualcosa ai dischi, per esempio uno spostamento. Si chiede a parte: `pulse` segnerebbe come già detto ciò che la pagina non sa ancora. */
  isWorking(): Promise<boolean> {
    return this.client.ask('pulse', {}).then(({ job }) => isActive(job), () => false);
  }

  copy(): Copy | null {
    try {
      const copy = JSON.parse(readFileSync(join(this.#ctx.store.dir, COPY_STATE), 'utf8')) as Copy;
      // Chi la faceva non c'è più: è mancata la corrente, o è stato chiuso.
      return copy.state === 'running' && this.#ctx.now() - copy.at > 5 * 60_000 ? { ...copy, state: 'failed', code: 'failed' } : copy;
    } catch {
      // Non se n'è mai fatta una.
      return null;
    }
  }

  async #watch(): Promise<void> {
    if (this.#isAsking || !this.#ctx.live.isOpen(admins(this.#ctx))) return;
    // A che punto è la copia lo chiede chi la sta guardando: qui basta sapere quando comincia e quando finisce.
    const { started_at, state } = this.copy() ?? {};
    const copy = `${started_at} ${state}`;
    const trouble = `${this.isReadOnly} ${this.errorAt}`;
    let isNew = this.#lastCopy !== null && (copy !== this.#lastCopy || trouble !== this.#trouble);
    [this.#lastCopy, this.#trouble] = [copy, trouble];
    if (!this.client.lack && performance.now() > this.#restingUntil) {
      const now = plugged();
      if (now !== this.#plugged) isNew = true;
      this.#plugged = now;
      // Guardare quali dischi ci sono non costa nulla. Si disturba l'aiutante solo se sta facendo qualcosa, o se non si sa.
      if (now === null || !this.#last || this.#last.looking || isActive(this.#last.job)) {
        const before = this.#last;
        this.#isAsking = true;
        try {
          const { change } = await this.pulse();
          if (before && before.change !== change) isNew = true;
        } catch (error) {
          this.#restingUntil = performance.now() + PATIENCE;
          this.#ctx.log.debug("L'aiutante dei dischi non risponde", error);
        } finally {
          this.#isAsking = false;
        }
      }
    }
    if (isNew) this.#ctx.bus.emit({ topics: ['disks'], origin: null, users: admins(this.#ctx) });
  }
}

/** Quanto ha dentro Mind, cestino compreso. */
export const held = (ctx: Ctx): Held =>
  ctx.db.get<Held & object>('SELECT count(*) AS files, coalesce(sum(size), 0) AS bytes, (SELECT count(*) FROM events) + (SELECT count(*) FROM playlists) + (SELECT count(*) FROM expenses) AS others FROM files')!;

/** I dischi collegati, con il numero che cambia ogni volta che se ne attacca uno; null dove non si può sapere. */
function plugged(): string | null {
  const blocks = `${root()}/sys/block`;
  try {
    return readdirSync(blocks).filter((name) => !/^(loop|ram|zram)/.test(name) || process.env['NASS_DISCHI_PROVA'] === '1').map((name) => {
      const read = (file: string): string => {
        try {
          return readFileSync(join(blocks, name, file), 'utf8').trim();
        } catch {
          return '';
        }
      };
      // La misura: una scheda infilata in un lettore già collegato non cambia altro.
      return `${name} ${read('diskseq')} ${read('size')}`;
    }).join('\n');
  } catch {
    return null;
  }
}
