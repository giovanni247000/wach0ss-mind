import { ApiError, unique } from '../api.js';
import { messageOf } from '../dialogs.js';
import { idOf, isAway, Pace, send } from './send.js';

// La coda dei file che partono dal computer. Non sa nulla della pagina: dice soltanto quando è cambiato qualcosa, e chi la mostra la guarda.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('./send.js').Parcel} Parcel */
/**
 * Un file in coda.
 * - `state`: `waiting` aspetta il suo turno, `running` sta andando, `failed` serve una decisione, `done` è arrivato
 * - `sent`: quanti byte ha il server; `isHeld`: è fermo perché l'ha voluto una persona
 * - `problem` e `remedy`: perché non è riuscito, e che cosa si può fare: riprovare, dargli altre classi, oppure niente
 * @typedef {Parcel & { sent: number, state: 'waiting' | 'running' | 'failed' | 'done', isHeld: boolean, problem: string, remedy: 'retry' | 'classes' | 'none' }} Job
 */

const AT_ONCE = 2;
/** Se il server non risponde si riprova sempre più di rado. */
const [FIRST_WAIT, LONGEST_WAIT] = [2000, 60_000];
/** Quanto restano in vista i file arrivati, dopo l'ultimo. */
const SHOWN = 4000;
/** Su quanto tempo si misura la velocità, e da quanto in poi ha un senso. */
const [WINDOW, ENOUGH] = [12_000, 1000];
/** Le classi scelte non vanno bene. */
const WRONG_CLASSES = ['forbidden', 'validation', 'class_required'];
/** Il file da sostituire è cambiato o non c'è più, o il caricamento non vale più: ripetere darebbe lo stesso risultato. */
const POINTLESS = ['conflict', 'not_found', 'upload_expired'];

/** @returns {Job} */
const newJob = (/** @type {Parcel} */ parcel) => ({ ...parcel, sent: 0, state: 'waiting', isHeld: false, problem: '', remedy: 'retry' });

export class Queue {
  /** @type {Job[]} */
  jobs = [];
  /** Il server non risponde: si riprova da soli. */
  isAway = false;
  /** Quelli che stanno andando, e quelli appena fermati finché l'ultimo pezzo non si è interrotto davvero. @type {Map<Job, { stop: AbortController, done: Promise<void> }>} */
  #running = new Map();
  #pace = new Pace();
  #isClosed = false;
  #wait = FIRST_WAIT;
  /** Finché c'è, si aspetta prima di riprovare. @type {ReturnType<typeof setTimeout> | undefined} */
  #retry;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  #tidying;
  /** I byte arrivati di recente. @type {{ at: number, bytes: number }[]} */
  #recent = [];
  /** @type {import('./ledger.js').Ledger} */
  #ledger;
  #onchange;

  constructor(/** @type {import('./ledger.js').Ledger} */ ledger, /** @type {() => void} */ onchange) {
    this.#ledger = ledger;
    this.#onchange = onchange;
  }

  // ---------------------------------------------------------------- A che punto è

  /** Quelli che devono ancora arrivare. */
  get pending() {
    return this.jobs.filter(({ state }) => state === 'waiting' || state === 'running');
  }
  get failed() {
    return this.jobs.filter(({ state }) => state === 'failed');
  }
  get isPaused() {
    const { pending } = this;
    return pending.length > 0 && pending.every((job) => job.isHeld);
  }
  /** I byte di tutti, tranne i non riusciti. */
  get progress() {
    const counted = this.jobs.filter(({ state }) => state !== 'failed');
    return { sent: counted.reduce((sum, job) => sum + job.sent, 0), total: counted.reduce((sum, { file }) => sum + file.size, 0) };
  }
  /** Byte al secondo; zero se è presto per dirlo. */
  get speed() {
    const now = performance.now();
    this.#recent = this.#recent.filter(({ at }) => now - at < WINDOW);
    // I byte del primo sono arrivati prima di cominciare a misurare.
    const [first, ...rest] = this.#recent;
    const time = rest.length ? rest[rest.length - 1].at - first.at : 0;
    return time < ENOUGH ? 0 : (rest.reduce((sum, { bytes }) => sum + bytes, 0) / time) * 1000;
  }
  /** Quanto spazio prenderanno i file che il server non conosce ancora: nel suo conto non ci sono. */
  get undeclared() {
    return this.pending.reduce((sum, { isAsked, file }) => sum + (isAsked ? 0 : file.size), 0);
  }
  /** Quelli a cui servono altre classi, e che avevano le stesse: erano stati scelti insieme, e insieme si sistemano. */
  companions(/** @type {Job} */ job) {
    const idsOf = (/** @type {Job} */ { classIds, subclassIds = [] }) => [...classIds, ...subclassIds].join();
    return this.failed.filter((other) => other.remedy === 'classes' && idsOf(other) === idsOf(job));
  }

  // ---------------------------------------------------------------- Comandi

  add(/** @type {Parcel[]} */ parcels) {
    if (this.isPaused) for (const job of this.pending) job.isHeld = false;
    clearTimeout(this.#tidying);
    this.jobs = [...this.jobs.filter(({ state }) => state !== 'done'), ...parcels.map(newJob)];
    this.wake();
  }

  /** Ferma questi file: ciò che è già arrivato resta sul server. */
  pause(/** @type {Job[]} */ jobs) {
    for (const job of jobs) {
      job.isHeld = true;
      this.#interrupt(job, 'waiting');
    }
    this.#changed();
  }
  resume(/** @type {Job[]} */ jobs) {
    for (const job of jobs) job.isHeld = false;
    this.wake();
  }

  retry(/** @type {Job[]} */ jobs) {
    for (const job of jobs) if (job.state === 'failed') Object.assign(job, { state: 'waiting', isHeld: false, problem: '' });
    this.wake();
  }

  /** Dà altre classi a dei file rifiutati. */
  reclass(/** @type {Job[]} */ jobs, /** @type {string[]} */ classIds, /** @type {string[]} */ subclassIds = []) {
    const old = new Set(jobs);
    // Un invio nuovo: riprendendo quello di prima il server terrebbe anche le classi di prima.
    this.jobs = this.jobs.map((one) => (old.has(one) ? newJob({ ...one, ref: unique(), id: null, isAsked: false, classIds, subclassIds }) : one));
    void this.#abandon([...old]);
    this.wake();
  }

  /** Rinuncia: ciò che è arrivato si cancella dal server. Rende quelli che intanto erano finiti nell'archivio, e che lì restano. */
  async drop(/** @type {Job[]} */ jobs) {
    const dropped = new Set(jobs);
    this.jobs = this.jobs.filter((job) => !dropped.has(job));
    const abandoned = this.#abandon(jobs);
    this.#tidySoon();
    this.#changed();
    await abandoned;
    return jobs.filter(({ state }) => state === 'done');
  }

  /** I permessi sono cambiati: chi non può più arrivare si ferma subito, invece di mandare un file che alla fine il server rifiuterebbe. `obstacle` è vuoto se può. */
  recheck(/** @type {(classIds: string[]) => string} */ obstacle) {
    for (const job of this.pending) {
      const problem = job.replaces ? '' : obstacle(job.classIds);
      if (!problem) continue;
      this.#interrupt(job, 'failed');
      Object.assign(job, { state: 'failed', problem, remedy: 'classes' });
    }
    this.#tidySoon();
    this.#changed();
  }

  /** Si riprova subito: il server è tornato, o lo chiede una persona. */
  wake() {
    clearTimeout(this.#retry);
    this.#retry = undefined;
    this.#changed();
  }

  /** Si ferma tutto. */
  close() {
    this.#isClosed = true;
    clearTimeout(this.#retry);
    clearTimeout(this.#tidying);
    for (const { stop } of this.#running.values()) stop.abort();
  }

  /** Si ferma tutto, e ciò che è a metà si cancella dal server. */
  async stop() {
    const left = this.jobs.filter(({ state }) => state !== 'done');
    this.close();
    this.jobs = [];
    this.#changed();
    await this.#abandon(left);
  }

  // ---------------------------------------------------------------- Lavoro

  #changed() {
    this.#pump();
    this.#onchange();
  }

  #pump() {
    if (this.#isClosed || this.#retry !== undefined) return;
    for (const job of this.jobs) {
      if (this.#running.size >= AT_ONCE) return;
      if (job.state === 'waiting' && !job.isHeld && !this.#running.has(job)) this.#start(job);
    }
  }

  #start(/** @type {Job} */ job) {
    const stop = new AbortController();
    const { signal } = stop;
    job.state = 'running';
    if (!this.#running.size) this.#recent = [{ at: performance.now(), bytes: 0 }];
    const done = send(job, { pace: this.#pace, signal, onmove: (offset) => this.#moved(job, offset) }).then(
      () => this.#arrived(job),
      (error) => void (signal.aborted || this.#stopped(job, error)),
    ).then(() => {
      this.#running.delete(job);
      this.#tidySoon();
      this.#changed();
    });
    this.#running.set(job, { stop, done });
  }

  #interrupt(/** @type {Job} */ job, /** @type {'waiting' | 'failed'} */ state) {
    if (job.state !== 'running') return;
    job.state = state;
    this.#running.get(job)?.stop.abort();
  }

  #moved(/** @type {Job} */ job, /** @type {number} */ offset) {
    this.isAway = false;
    if (job.id) this.#ledger.add(job.id);
    if (offset > job.sent) this.#heard(offset - job.sent);
    job.sent = offset;
    this.#onchange();
  }

  #arrived(/** @type {Job} */ job) {
    this.isAway = false;
    if (job.id) this.#ledger.forget(job.id);
    this.#heard(job.file.size - job.sent);
    Object.assign(job, { state: 'done', sent: job.file.size });
  }

  /** Sono arrivati dei byte: la prossima attesa ricomincia da poco. */
  #heard(/** @type {number} */ bytes) {
    this.#recent.push({ at: performance.now(), bytes });
    this.#wait = FIRST_WAIT;
  }

  #stopped(/** @type {Job} */ job, /** @type {unknown} */ error) {
    if (error instanceof ApiError && isAway(error)) {
      job.state = 'waiting';
      return this.#rest(Number(error.details['retry_after']) * 1000);
    }
    const code = error instanceof ApiError ? error.code : '';
    Object.assign(job, { state: 'failed', problem: messageOf(error), remedy: !job.replaces && WRONG_CLASSES.includes(code) ? 'classes' : POINTLESS.includes(code) ? 'none' : 'retry' });
  }

  /** Il server non risponde: si aspetta, sempre di più. `wanted` è quanto chiede lui, quando è solo occupato. */
  #rest(/** @type {number} */ wanted) {
    this.isAway = true;
    this.#pace.slow();
    this.#recent = [];
    if (this.#retry !== undefined || this.#isClosed) return;
    this.#retry = setTimeout(() => this.wake(), wanted || this.#wait);
    this.#wait = Math.min(this.#wait * 2, LONGEST_WAIT);
  }

  /** Quando non resta più nulla da mandare, quelli arrivati spariscono da soli. */
  #tidySoon() {
    clearTimeout(this.#tidying);
    if (this.#isClosed || this.pending.length || !this.jobs.some(({ state }) => state === 'done')) return;
    this.#tidying = setTimeout(() => {
      this.jobs = this.jobs.filter(({ state }) => state !== 'done');
      this.#onchange();
    }, SHOWN);
  }

  /** Ferma questi file e butta ciò che ne è arrivato. Le richieste partono una dopo l'altra: possono essere centinaia, e le connessioni sono sei. */
  async #abandon(/** @type {Job[]} */ jobs) {
    const runs = jobs.flatMap((job) => this.#running.get(job) ?? []);
    for (const { stop } of runs) stop.abort();
    await Promise.all(runs.map(({ done }) => done));
    for (const job of jobs) {
      if (job.state === 'done') continue;
      // Senza risposta l'id resta sconosciuto: ci penserà il server, che dopo due giorni pulisce da sé.
      const id = await idOf(job).catch(() => null);
      if (id) await this.#ledger.drop(id);
    }
  }
}
