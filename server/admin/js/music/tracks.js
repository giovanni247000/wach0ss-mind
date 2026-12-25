import { ApiError, api } from '../api.js';
import { readAll } from '../archive.js';
import { tracksAfter } from '../files/reader.js';
import { artistOf } from './groups.js';
import { leadKey } from './names.js';
import { ordered } from './order.js';

// I brani come li dà il server: una pagina alla volta negli elenchi lunghi, tutti insieme in un album o in un artista.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('./order.js').TrackSort} TrackSort */
/** Che cosa si chiede: `words` sono le parole cercate, `classId` è vuota se vanno bene tutte. @typedef {{ words: string, classId: string, sort: TrackSort }} Question */

/** Il massimo che il server dà in una volta. */
const PAGE = 200;
/** Quante pagine si rileggono quando cambia qualcosa: più in basso resta ciò che c'era. */
const AGAIN = 5;
/** Il seme dell'ordine casuale va da 1 a questo. */
const SEEDS = 2 ** 31 - 1;

const pathOf = (/** @type {Record<string, string>} */ query) => `/music/tracks?${new URLSearchParams(Object.entries(query).filter(([, value]) => value))}`;
const isStale = (/** @type {unknown} */ error) => error instanceof ApiError && error.code === 'validation';

/** Un elenco che si allunga scorrendo. */
export class Tracks {
  /** @type {Item[]} */
  items = [];
  /** Vero dalla prima risposta. */
  ready = false;
  /** Perché non c'è nulla da mostrare. @type {unknown} */
  error = null;
  /** Perché non è arrivata la pagina seguente. @type {unknown} */
  stuck = null;
  /** È cambiato qualcosa: lo decide chi mostra l'elenco. @type {(() => void) | null} */
  onchange = null;
  #question;
  /** @type {string | null} */
  #next = null;
  /** Interrompe le letture in viaggio: preparate prima, direbbero cose vecchie. */
  #turn = new AbortController();
  /** @type {Promise<void> | null} */
  #reading = null;
  /** @type {Promise<void> | null} */
  #paging = null;

  constructor(/** @type {Question} */ question) {
    this.#question = question;
  }
  #path(/** @type {Record<string, string>} */ more = {}) {
    const { words, classId, sort } = this.#question;
    return pathOf({ query: words, class: classId, sort, ...more });
  }

  get hasMore() {
    return this.#next !== null;
  }
  /** La classe che si sta guardando. */
  get classId() {
    return this.#question.classId;
  }

  /** Legge dall'inizio, e cambia tutto insieme. `rows`: quante ne servono per ritrovarsi dove si era. */
  read(rows = 0) {
    this.#turn.abort();
    this.#turn = new AbortController();
    return this.#start(rows);
  }
  #start(/** @type {number} */ rows, isWhole = false) {
    const reading = this.#read(rows, this.#turn.signal, isWhole).finally(() => {
      if (this.#reading === reading) this.#reading = null;
    });
    this.#reading = reading;
    return reading;
  }

  /** @returns {Promise<void>} */
  async #read(/** @type {number} */ rows, /** @type {AbortSignal} */ signal, isWhole = false) {
    const before = this.items;
    const wanted = isWhole || !before.length ? Math.max(rows, before.length) : Math.min(before.length, PAGE * AGAIN);
    /** @type {Map<string, Item>} */
    const found = new Map();
    let cursor = '';
    try {
      do {
        const slice = await this.#ask(cursor, signal);
        for (const item of slice.items) found.set(item.id, item);
        cursor = slice.next_cursor ?? '';
      } while (cursor && found.size < wanted);
    } catch (error) {
      if (signal.aborted) return;
      if (cursor && isStale(error) && !isWhole) return this.#read(rows, signal, true);
      // Ciò che si vedeva resta: che il server non risponde lo dice la striscia in alto. Se però il cursore non vale più, il resto dell'elenco manca.
      if (!this.ready) this.error = error;
      else if (isWhole) this.stuck = error;
      this.onchange?.();
      return;
    }
    // Le righe più in basso di quelle rilette si riattaccano, con il cursore di prima: non si perde il punto in cui si era.
    const last = before.findLastIndex(({ id }) => found.has(id));
    const below = cursor && last >= 0 && !isWhole ? before.slice(last + 1) : [];
    if (!below.length) this.#next = cursor || null;
    Object.assign(this, { items: [...found.values(), ...below], ready: true, error: null, stuck: null });
    this.onchange?.();
  }

  async #ask(/** @type {string} */ cursor, /** @type {AbortSignal} */ signal) {
    const slice = /** @type {import('../archive.js').Slice<Item>} */ (await api.get(this.#path({ limit: String(PAGE), cursor }), signal));
    // Arrivata un attimo prima che la si interrompesse: è già vecchia.
    signal.throwIfAborted();
    return slice;
  }

  /** La pagina seguente. Se non arriva non si insiste: lo dice `stuck`. */
  more() {
    return (this.#paging ??= this.#more().finally(() => (this.#paging = null)));
  }
  async #more() {
    // Una lettura può averne interrotta un'altra: si aspetta l'ultima, che cambia tutto insieme.
    while (this.#reading) await this.#reading;
    const { signal } = this.#turn;
    if (!this.#next || signal.aborted) return;
    try {
      const slice = await this.#ask(this.#next, signal);
      const known = new Set(this.items.map(({ id }) => id));
      this.items = [...this.items, ...slice.items.filter(({ id }) => !known.has(id))];
      this.#next = slice.next_cursor;
      this.stuck = null;
    } catch (error) {
      if (signal.aborted) return;
      // Intanto sono cambiati i permessi: il cursore non vale più, e si riparte da capo.
      if (isStale(error)) return void this.#start(0, true);
      this.stuck = error;
    }
    this.onchange?.();
  }

  /** Fa arrivare tutte le pagine che mancano, anche se intanto si rilegge; se una non arriva si ferma lì. */
  async all() {
    this.stuck = null;
    while (this.hasMore && !this.stuck && !this.#turn.signal.aborted) await this.more();
  }

  /** Per ascoltarlo tutto, anche le pagine non ancora arrivate: la musica va avanti da sé, pure andando altrove. @returns {import('../player.js').Listing} */
  listing(/** @type {string} */ origin) {
    const { items } = this;
    if (!this.hasMore) return { origin, tracks: items };
    const known = new Set(items.map(({ id }) => id));
    const seed = String(1 + Math.floor(Math.random() * SEEDS));
    return {
      origin, tracks: items, more: (signal) => tracksAfter(this.#path(), known, signal), random: (signal) => tracksAfter(this.#path({ sort: 'random', seed }), new Set(), signal),
      order: (tracks) => ordered(tracks, this.#question.sort),
    };
  }

  /** Si va altrove: ciò che è arrivato si tiene, per quando si torna. */
  leave() {
    this.#turn.abort();
    this.onchange = null;
  }
}

/** I brani di un album o di un artista: arrivano tutti insieme. */
export class TrackSet {
  /** @type {Item[]} */
  items = [];
  ready = false;
  /** @type {unknown} */
  error = null;
  /** @type {(() => void) | null} */
  onchange = null;
  #load;
  #turn = new AbortController();

  constructor(/** @type {(signal: AbortSignal) => Promise<Item[]>} */ load) {
    this.#load = load;
  }
  async read() {
    this.#turn.abort();
    const { signal } = (this.#turn = new AbortController());
    try {
      const items = await this.#load(signal);
      signal.throwIfAborted();
      Object.assign(this, { items, ready: true, error: null });
    } catch (error) {
      if (signal.aborted) return;
      if (!this.ready) this.error = error;
    }
    this.onchange?.();
  }
  leave() {
    this.#turn.abort();
    this.onchange = null;
  }
}

/** Oltre tanti non si cerca: di solito sono i brani di altri che nominano l'artista. */
const NAMED = 1000;

/** Tutti i brani degli album con questo titolo: quali siano dell'album che si cerca lo dice `tracksOf`. Chiedendo anche l'artista, quelli con degli ospiti mancherebbero. @returns {Promise<Item[]>} */
export const namesakes = (/** @type {string} */ album, /** @type {AbortSignal} */ signal) => readAll(pathOf({ album, sort: 'album' }), { signal });
/** Tutti i brani di un artista. Il server confronta il nome intero, e «Mina» non trova «Mina feat. Ornella»: si cerca anche tra le parole. */
export async function artistTracks(/** @type {string} */ name, /** @type {AbortSignal} */ signal) {
  const found = await Promise.all([readAll(pathOf({ artist: name, sort: 'album' }), { signal }), readAll(pathOf({ query: name, sort: 'album' }), { signal, most: NAMED })]);
  const tracks = new Map(/** @type {Item[]} */ (found.flat()).map((track) => [track.id, track]));
  return ordered([...tracks.values()].filter((track) => leadKey(artistOf(track)) === leadKey(name)), 'album');
}
/** Tutti i brani di una classe: da questi si ricavano i suoi album e i suoi artisti, che il server non sa filtrare. @returns {Promise<Item[]>} */
export const classTracks = (/** @type {string} */ classId, /** @type {AbortSignal} */ signal) => readAll(pathOf({ class: classId, sort: 'artist' }), { signal, most: 5000 });
