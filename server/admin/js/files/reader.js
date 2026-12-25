import { ApiError, api } from '../api.js';

// Un elenco del server: si legge una pagina alla volta mentre si scorre, e si rilegge senza farlo saltare sotto gli occhi di chi guarda.

/** @typedef {import('../archive.js').Item} Item */

const PAGE = 100;
/** Il massimo che il server dà in una volta. */
const MOST = 200;
/** Quante pagine in più si guardano per ritrovare un file scelto, scivolato in basso perché ne sono arrivati altri. */
const FURTHER = 3;
const isStale = (/** @type {unknown} */ error) => error instanceof ApiError && error.code === 'validation';

export class Reader {
  /** @type {Item[]} */
  items = [];
  /** Vero dalla prima risposta. */
  ready = false;
  /** Perché non c'è nulla da mostrare. @type {unknown} */
  error = null;
  /** Perché non è arrivata la pagina seguente. @type {unknown} */
  stuck = null;
  /** È cambiato qualcosa: lo decide chi mostra l'elenco; `null` se non lo sta guardando nessuno. @type {(() => void) | null} */
  onchange = null;
  #path;
  #size;
  /** @type {string | null} */
  #next = null;
  /** Interrompe le letture in viaggio: preparate prima, direbbero cose vecchie. */
  #turn = new AbortController();
  #visit = 0;
  /** @type {Promise<void> | null} */
  #reading = null;
  /** @type {Promise<boolean> | null} */
  #paging = null;

  /** @param {string} path la richiesta, senza pagina @param {number} [size] quante righe servono all'inizio */
  constructor(path, size = PAGE) {
    this.#path = path;
    this.#size = size;
  }

  get hasMore() {
    return this.#next !== null;
  }

  /**
   * Legge dall'inizio tante righe quante se ne vedevano già, e le cambia tutte insieme.
   * @param {{ rows?: number, keep?: Iterable<string> }} [options] `rows`: quante ne servono per tornare dove si era; `keep`: file scelti, da ritrovare se ci sono ancora
   */
  read({ rows = 0, keep = [] } = {}) {
    this.#turn.abort();
    this.#turn = new AbortController();
    const reading = this.#read(Math.max(rows, this.items.length), [...keep], this.#turn.signal).finally(() => {
      if (this.#reading === reading) this.#reading = null;
    });
    this.#reading = reading;
    return reading;
  }

  /** @returns {Promise<void>} */
  async #read(/** @type {number} */ rows, /** @type {string[]} */ keep, /** @type {AbortSignal} */ signal, again = false) {
    const limit = rows > this.#size ? MOST : this.#size;
    /** @type {Map<string, Item>} */
    const found = new Map();
    let cursor = '';
    try {
      for (let further = FURTHER; ;) {
        const slice = await this.#ask(limit, cursor, signal);
        for (const item of slice.items) found.set(item.id, item);
        cursor = slice.next_cursor ?? '';
        if (!cursor || (found.size >= rows && (!further-- || keep.every((id) => found.has(id))))) break;
      }
      Object.assign(this, { items: [...found.values()], ready: true, error: null, stuck: null });
      this.#next = cursor || null;
    } catch (error) {
      if (signal.aborted) return;
      // Tra una pagina e l'altra sono cambiati i permessi.
      if (cursor && isStale(error) && !again) return this.#read(rows, keep, signal, true);
      // Ciò che si vedeva resta: che il server non risponde lo dice la striscia in alto. Se invece l'elenco non esiste più, non si può far finta di niente.
      const isGone = error instanceof ApiError && error.status === 404;
      if (isGone) Object.assign(this, { items: [], ready: false });
      if (!this.ready) this.error = error;
    }
    this.onchange?.();
  }

  async #ask(/** @type {number} */ limit, /** @type {string} */ cursor, /** @type {AbortSignal} */ signal) {
    const page = `limit=${limit}${cursor && `&cursor=${encodeURIComponent(cursor)}`}`;
    const slice = /** @type {import('../archive.js').Slice<Item>} */ (await api.get(`${this.#path}${this.#path.includes('?') ? '&' : '?'}${page}`, signal));
    // Arrivata un attimo prima che la si interrompesse: è già vecchia.
    signal.throwIfAborted();
    return slice;
  }

  /** La pagina seguente. Vero se è arrivata. */
  more(limit = this.#size) {
    return (this.#paging ??= this.#more(limit).finally(() => (this.#paging = null)));
  }

  async #more(/** @type {number} */ limit) {
    // Intanto può esserne partita un'altra: la pagina seguente si chiede dal punto in cui finisce l'ultima.
    while (this.#reading) await this.#reading;
    const { signal } = this.#turn;
    if (!this.#next || signal.aborted) return false;
    try {
      const slice = await this.#ask(limit, this.#next, signal);
      const known = new Set(this.items.map(({ id }) => id));
      this.items = [...this.items, ...slice.items.filter(({ id }) => !known.has(id))];
      this.#next = slice.next_cursor;
      this.stuck = null;
    } catch (error) {
      if (signal.aborted) return false;
      if (isStale(error)) {
        void this.read();
        return false;
      }
      this.stuck = error;
    }
    this.onchange?.();
    return !this.stuck;
  }

  /** Tutte le pagine che mancano. Vero se adesso ci sono tutte. */
  async all() {
    const visit = this.#visit;
    this.stuck = null;
    for (;;) {
      while (this.#reading) await this.#reading;
      if (visit !== this.#visit || this.error || this.stuck) return false;
      if (!this.#next) return true;
      await this.more(MOST);
    }
  }

  /** Si va altrove: ciò che è arrivato si tiene, per quando si torna. */
  leave() {
    this.#visit++;
    this.#turn.abort();
    this.onchange = null;
  }
}

/**
 * I brani delle pagine che non sono ancora arrivate: la musica va avanti anche oltre ciò che si è scorso.
 * @param {string} path la stessa richiesta dell'elenco, con i soli brani
 * @param {Set<string>} known quelli già in coda
 * @param {AbortSignal} signal
 */
export async function* tracksAfter(path, known, signal) {
  for (let cursor = ''; ;) {
    const slice = /** @type {import('../archive.js').Slice<Item>} */ (await api.get(`${path}&limit=${MOST}${cursor}`, signal));
    const fresh = slice.items.filter(({ id }) => !known.has(id));
    if (fresh.length) yield fresh;
    if (!slice.next_cursor) return;
    cursor = `&cursor=${encodeURIComponent(slice.next_cursor)}`;
  }
}

/** Il primo segnale non si fa aspettare, ma più cose insieme fanno una lettura sola. */
const SOON = 60;
const LONGEST = 10_000;

/**
 * Rilegge quando qualcosa cambia, con calma: mille foto che arrivano non devono far richiedere mille volte lo stesso elenco.
 * @param {() => Promise<unknown>} work non deve fallire
 * @param {{ least: () => number, signal: AbortSignal }} options `least`: il tempo minimo tra due letture; dopo una lettura lenta si aspetta di più
 * @returns {{ soon: () => void, now: () => void }} `soon` quando tocca, `now` subito
 */
export function paced(work, { least, signal }) {
  let [turn, ended, took] = [0, -Infinity, 0];
  let isReading = false;
  let again = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const soon = () => {
    if (isReading) again = true;
    else timer ??= setTimeout(now, Math.max(SOON, ended + Math.min(LONGEST, Math.max(least(), took * 4)) - performance.now()));
  };
  async function now() {
    clearTimeout(timer);
    timer = undefined;
    if (signal.aborted) return;
    const mine = ++turn;
    const start = performance.now();
    isReading = true;
    again = false;
    await work();
    if (mine !== turn) return;
    isReading = false;
    ended = performance.now();
    took = ended - start;
    if (again) soon();
  }
  return { soon, now: () => void now() };
}
