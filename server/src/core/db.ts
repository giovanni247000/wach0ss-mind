import { accessSync, closeSync, constants, existsSync, openSync, readSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { isBroken } from './errors.ts';

export type Row = Record<string, any>;
/** Parametri con nome (`:u`): vanno per primi e si possono mescolare con i `?`. Quelli che la query non usa si ignorano. */
export type Named = Record<string, SQLInputValue>;
export type Param = SQLInputValue | Named;

const CACHE_SIZE = 400;

/**
 * Node 26 e Node 24 non accettano gli stessi parametri, e alcuni errori passerebbero in silenzio: `undefined` è NULL sul primo e un errore sul secondo,
 * NaN diventa NULL, una data o una lista al primo posto viene presa per un elenco di nomi e sposta tutti gli altri valori.
 */
function checked(params: Param[]): SQLInputValue[] {
  return params.map((value, i) => {
    if (i === 0 && isNamed(value)) return Object.fromEntries(Object.entries(value).map(([name, v]) => [name, plain(v, name)])) as unknown as SQLInputValue;
    return plain(value, String(i + 1));
  });
}

const isNamed = (value: unknown): value is Named => typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype;

function plain(value: unknown, where: string): SQLInputValue {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value === null || typeof value === 'string' || typeof value === 'bigint' || (typeof value === 'number' && Number.isFinite(value)) || value instanceof Uint8Array) return value as SQLInputValue;
  throw new TypeError(`Parametro ${where} della query non valido: ${String(value)}`);
}

/** SQLite dice rovinato anche un database che il disco non lascia leggere: allora l'errore è quello del disco. */
export function truly(error: unknown, path: string): unknown {
  if (!isBroken(error) || path === ':memory:') return error;
  try {
    const file = openSync(path, 'r');
    try {
      readSync(file, Buffer.alloc(1), 0, 1, 0);
    } finally {
      closeSync(file);
    }
    return error;
  } catch (trouble) {
    return trouble;
  }
}

export function canWrite(folder: string): boolean {
  try {
    accessSync(folder, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** Come si chiede a SQLite un database. Anche solo per leggerlo vuole scriverci accanto: dove non si può, se nessuno lo stava usando, gli si dice che non cambierà. */
export function placeOf(path: string): string {
  if (path === ':memory:' || canWrite(dirname(path)) || ['-wal', '-journal'].some((suffix) => existsSync(path + suffix))) return path;
  const url = pathToFileURL(path);
  url.search = 'immutable=1';
  return url.href;
}

/** SQLite sincrono: ogni transazione è atomica anche rispetto alle altre richieste, perché non contiene `await`. */
export class Db {
  readonly raw: DatabaseSync;
  readonly #path: string;
  #statements = new Map<string, StatementSync>();
  #inTransaction = false;
  #isSheltered = false;
  #afterCommit: (() => void)[] = [];

  /** `patience`: quanti millisecondi si aspetta un altro programma che sta scrivendo. */
  constructor(path: string, patience = 5000) {
    // L'attesa vale già per la prima istruzione: un comando `nass` può star aprendo o chiudendo lo stesso archivio proprio mentre il server parte.
    this.raw = new DatabaseSync(placeOf(path), { timeout: patience });
    this.#path = path;
    this.#ask(() => this.raw.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA foreign_keys = ON;
      PRAGMA temp_store = MEMORY;
      PRAGMA cache_size = -16000;
    `));
  }

  #ask<T>(work: () => T): T {
    try {
      return work();
    } catch (error) {
      throw truly(error, this.#path);
    }
  }

  #prepare(sql: string): StatementSync {
    let statement = this.#statements.get(sql);
    if (statement) {
      this.#statements.delete(sql);
    } else {
      statement = this.raw.prepare(sql);
      statement.setAllowUnknownNamedParameters(true);
      if (this.#statements.size >= CACHE_SIZE) this.#statements.delete(this.#statements.keys().next().value!);
    }
    this.#statements.set(sql, statement);
    return statement;
  }

  all<T = Row>(sql: string, ...params: Param[]): T[] {
    return this.#ask(() => this.#prepare(sql).all(...checked(params))) as T[];
  }

  get<T = Row>(sql: string, ...params: Param[]): T | undefined {
    return this.#ask(() => this.#prepare(sql).get(...checked(params))) as T | undefined;
  }

  run(sql: string, ...params: Param[]): number {
    return Number(this.#ask(() => this.#prepare(sql).run(...checked(params))).changes);
  }

  /** Transazione. Una chiamata annidata fa parte di quella esterna. */
  tx<T>(work: () => T): T {
    if (this.#inTransaction) return work();
    this.#ask(() => this.raw.exec(this.#isSheltered ? 'BEGIN' : 'BEGIN IMMEDIATE'));
    this.#inTransaction = true;
    let result: T;
    try {
      result = work();
      if (result instanceof Promise) throw new Error('Una transazione non può essere asincrona');
      this.raw.exec('COMMIT');
    } catch (error) {
      if (this.raw.isTransaction) this.raw.exec('ROLLBACK');
      this.#afterCommit = [];
      throw error;
    } finally {
      this.#inTransaction = false;
    }
    const callbacks = this.#afterCommit;
    this.#afterCommit = [];
    for (const callback of callbacks) callback();
    return result;
  }

  /**
   * Sul disco non si può più scrivere. Le sessioni e il registro continuano in memoria, finché il server resta acceso: così si può ancora entrare, aprire i file e
   * portarli altrove. Ogni altra modifica dà errore, come deve.
   */
  shelter(): void {
    if (this.#isSheltered) return;
    // Del registro basta ciò che si guarda: per intero, dopo anni, riempirebbe la memoria di un Raspberry.
    this.raw.exec(`
      CREATE TEMP TABLE sessions AS SELECT * FROM main.sessions;
      CREATE TEMP TABLE activity AS SELECT * FROM main.activity ORDER BY id DESC LIMIT 2000;
    `);
    this.#isSheltered = true;
  }

  /** Esegue dopo il commit; fuori da una transazione, subito. Se la transazione fallisce non parte. */
  afterCommit(callback: () => void): void {
    if (this.#inTransaction) this.#afterCommit.push(callback);
    else callback();
  }

  close(): void {
    this.#statements.clear();
    this.raw.close();
  }
}

/**
 * La revisione che segue, nell'UPDATE di una riga con `rev`: di solito una in più. Dopo il ripristino di una copia si riparte invece da un numero mai usato (`rev_floor`):
 * quelli dati dopo la copia sono già sui telefoni, con un altro contenuto.
 */
export const NEXT_REV = "max(rev + 1, ifnull((SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'rev_floor'), 0))";

/** Liste nelle query senza SQL variabile: `id IN (SELECT value FROM json_each(?))`. */
export const jsonList = (values: Iterable<string>): string => JSON.stringify([...values]);
