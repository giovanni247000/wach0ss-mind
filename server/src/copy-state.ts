import { closeSync, constants, fchownSync, mkdirSync, openSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { anchor, type Anchor } from './anchor.ts';
import { asOwner, type Trouble } from './backup.ts';

// A che punto è la copia su un altro disco, o com'è finita l'ultima. Lo scrive `nass copia` accanto ai file di Mind, e da lì lo legge la pagina «Dischi»
// (storage/desk.ts): sono due programmi diversi, e di notte la copia la fa partire il sistema.

/** L'ultima copia su un altro disco. Resta scritta anche quando è finita male. */
export interface Copy {
  state: 'running' | 'done' | 'failed';
  /** `check`: la prima copia su un disco nuovo alla fine si rilegge tutta, e i numeri ricominciano da zero. */
  step: 'copy' | 'check';
  started_at: number;
  /** Mentre lavora cambia almeno ogni mezzo minuto: se è fermo da molto, chi copiava non c'è più. */
  at: number;
  /** Mentre copia, quanti di quelli che mancavano; quando ha finito, tutto ciò che la copia contiene. */
  files: number;
  of_files: number;
  bytes: number;
  of_bytes: number;
  /**
   * Perché è finita male: `many_removed` {removed, of}, `unplugged`, `no_space` {needed, room}, `read_only`, `disk_errors`, `taken`, `failed`; oppure
   * `unreadable_files` {count, names}, se la copia c'è ma di qualche file il contenuto non si legge più nemmeno in Mind.
   */
  code: string | null;
  [detail: string]: unknown;
}

/** Dentro la cartella dell'archivio. */
export const COPY_STATE = join('backups', 'su-un-altro-disco.json');

/** Racconta la copia mentre si fa. Se nell'archivio non si può scrivere si tace: è proprio allora che la copia serve di più. */
export class CopyReport {
  readonly #dataDir: string;
  /** Ogni quanto si scrive, se è cambiato qualcosa. */
  readonly #every: number;
  /** E se non cambia nulla: un file solo può richiedere mezz'ora, e intanto si dice che si sta ancora lavorando. */
  readonly #pulse: number;
  #folder: Anchor | null = null;
  #timer: NodeJS.Timeout | undefined;
  #copy: Copy | null = null;
  #isNew = false;

  constructor(dataDir: string, { every = 2000, pulse = 30_000 } = {}) {
    this.#dataDir = dataDir;
    this.#every = every;
    this.#pulse = pulse;
  }

  /** Da quando si è certi che nessun altro sta copiando: prima si cancellerebbe ciò che racconta lui. */
  begin(): void {
    const now = Date.now();
    this.#copy = { state: 'running', step: 'copy', started_at: now, at: now, files: 0, of_files: 0, bytes: 0, of_bytes: 0, code: null };
    try {
      // Con i permessi del server, e una volta sola: mentre si copia non si possono cambiare, varrebbero anche per i file che si stanno scrivendo.
      this.#folder = asOwner(this.#dataDir, () => {
        const folder = join(this.#dataDir, dirname(COPY_STATE));
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        return anchor(folder);
      });
    } catch {
      return;
    }
    this.#write();
    this.#timer = setInterval(() => {
      if (this.#isNew || Date.now() - this.#copy!.at >= this.#pulse) this.#write();
    }, this.#every);
    this.#timer.unref();
  }

  step(step: Copy['step']): void {
    if (!this.#copy || this.#copy.step === step) return;
    Object.assign(this.#copy, { step, files: 0, of_files: 0, bytes: 0, of_bytes: 0 });
    this.#write();
  }

  advance(files: number, of_files: number, bytes: number, of_bytes: number): void {
    if (this.#copy) Object.assign(this.#copy, { files, of_files, bytes, of_bytes });
    this.#isNew = true;
  }

  /** `trouble` null: è andata bene. */
  end(trouble: Trouble | null, total?: { files: number; bytes: number }): void {
    if (!this.#copy) return;
    clearInterval(this.#timer);
    if (total) Object.assign(this.#copy, { files: total.files, of_files: total.files, bytes: total.bytes, of_bytes: total.bytes });
    Object.assign(this.#copy, { state: trouble ? 'failed' : 'done' }, trouble);
    this.#write();
    this.#folder?.close();
    this.#folder = this.#copy = null;
  }

  /** In un colpo solo: chi legge trova quello di prima o quello nuovo, mai mezzo. */
  #write(): void {
    if (!this.#folder || !this.#copy) return;
    const path = join(this.#folder.path, basename(COPY_STATE));
    this.#copy.at = Date.now();
    this.#isNew = false;
    try {
      rmSync(`${path}.tmp`, { force: true });
      const file = openSync(`${path}.tmp`, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try {
        const { uid, gid } = statSync(this.#dataDir);
        if (process.getuid?.() === 0) fchownSync(file, uid, gid);
        writeFileSync(file, JSON.stringify(this.#copy));
      } finally {
        closeSync(file);
      }
      renameSync(`${path}.tmp`, path);
    } catch {
      // Il disco è pieno, o non ci si può più scrivere.
    }
  }
}
