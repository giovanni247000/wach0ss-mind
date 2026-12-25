// La coda: solo le regole, niente audio.

/** @typedef {import('../archive.js').Item} Item */
/** Un posto nella coda: lo stesso brano può averne più d'uno, e conta il posto, non il file. `place` è la voce della playlist da cui viene. @typedef {{ id: number, file: Item, place?: string }} Entry */
/** @typedef {'off' | 'all' | 'one'} Repeat */
/** Ciò che basta per ritrovarla uguale. @typedef {{ entries: Entry[], original: number[] | null }} SavedQueue */

const isGood = (/** @type {ReadonlySet<number>} */ skipped) => (/** @type {Entry} */ { id }) => !skipped.has(id);
/** @type {ReadonlySet<number>} */
const NONE = new Set();

export class Queue {
  static LIMIT = 5000;

  /** Sempre nell'ordine in cui si suona. @type {Entry[]} */
  entries = [];
  index = 0;
  /** @type {Repeat} */
  repeat = 'off';
  /** Con «Casuale» acceso, l'ordine di partenza. @type {number[] | null} */
  original = null;
  #last = 0;

  get current() {
    return this.entries[this.index] ?? null;
  }
  get upcoming() {
    return this.entries.slice(this.index + 1);
  }
  get isShuffled() {
    return this.original !== null;
  }

  #enter(/** @type {Item[]} */ files, /** @type {string[]} */ places = []) {
    return files.slice(0, Queue.LIMIT - this.entries.length).map((file, i) => /** @type {Entry} */ ({ id: ++this.#last, file, ...(places[i] ? { place: places[i] } : {}) }));
  }

  /** Riproduci adesso. Oltre il limite restano i brani attorno a quello scelto. «Casuale», se era acceso, resta acceso. @param {Item[]} files @param {number} [start] @param {string[]} [places] */
  replace(files, start = 0, places = []) {
    const from = Math.max(0, Math.min(start - Queue.LIMIT / 10, files.length - Queue.LIMIT));
    const { isShuffled } = this;
    this.original = null;
    this.entries = [];
    this.entries = this.#enter(files.slice(from), places.slice(from));
    this.index = start - from;
    if (isShuffled) this.shuffle(true);
  }

  /** Subito dopo il brano corrente, anche nell'ordine di partenza. Rende quanti sono entrati, come `append`. */
  insertNext(/** @type {Item[]} */ files) {
    const added = this.#enter(files);
    if (this.original) {
      const at = this.current ? this.original.indexOf(this.current.id) : -1;
      this.original.splice(at < 0 ? this.original.length : at + 1, 0, ...added.map(({ id }) => id));
    }
    this.entries.splice(this.entries.length ? this.index + 1 : 0, 0, ...added);
    return added.length;
  }

  append(/** @type {Item[]} */ files) {
    const added = this.#enter(files);
    this.original?.push(...added.map(({ id }) => id));
    this.entries.push(...added);
    return added.length;
  }

  /** Le pagine seguenti dello stesso elenco: con «Casuale» si mescolano, ma solo a ciò che deve ancora suonare. */
  extend(/** @type {Item[]} */ files) {
    const first = Math.max(this.entries.length, this.index + 1);
    const added = this.append(files);
    const all = this.entries;
    if (this.original) {
      for (let at = first; at < all.length; at++) {
        const other = this.index + 1 + Math.floor(Math.random() * (at - this.index));
        [all[at], all[other]] = [all[other], all[at]];
      }
    }
    return added;
  }

  /** Vero se c'era il corrente: al suo posto c'è già il seguente, o il primo se era l'ultimo. */
  remove(/** @type {ReadonlySet<number>} */ ids) {
    const stays = isGood(ids);
    const lost = this.current !== null && !stays(this.current);
    this.index = this.entries.slice(0, this.index).filter(stays).length;
    this.entries = this.entries.filter(stays);
    this.original &&= this.original.filter((id) => !ids.has(id));
    if (this.index >= this.entries.length) this.index = 0;
    return lost;
  }

  /** Sposta uno dei brani che seguono; i posti sono quelli di `upcoming`. L'ordine di partenza non cambia. */
  move(/** @type {number} */ from, /** @type {number} */ to) {
    const first = this.index + 1;
    this.entries.splice(first + to, 0, ...this.entries.splice(first + from, 1));
  }

  /** Falso se quella voce non c'è più. */
  go(/** @type {number} */ id) {
    const at = this.entries.findIndex((entry) => entry.id === id);
    if (at >= 0) this.index = at;
    return at >= 0;
  }

  /**
   * Che cosa viene dopo. `automatic`: il brano è finito da sé, nessuno ha premuto «Avanti». `skipped`: le voci che non si riescono a suonare.
   * @param {boolean} automatic
   * @param {ReadonlySet<number>} [skipped]
   */
  following(automatic, skipped = NONE) {
    const good = isGood(skipped);
    if (automatic && this.repeat === 'one' && this.current && good(this.current)) return this.current;
    return this.upcoming.find(good) ?? (this.repeat === 'off' ? null : this.entries.slice(0, this.index + 1).find(good) ?? null);
  }
  preceding(/** @type {ReadonlySet<number>} */ skipped = NONE) {
    const good = isGood(skipped);
    return this.entries.slice(0, this.index).findLast(good) ?? (this.repeat === 'off' ? null : this.entries.slice(this.index).findLast(good) ?? null);
  }

  /** Acceso: il corrente diventa il primo. Spento: torna l'ordine di partenza, con dentro ciò che è stato aggiunto. Il brano in corso non si interrompe mai. */
  shuffle(/** @type {boolean} */ on) {
    if (on === this.isShuffled) return;
    const { current } = this;
    const rank = new Map(this.original ? this.original.map((id, at) => [id, at]) : this.entries.map((entry) => [entry.id, entry === current ? -1 : Math.random()]));
    this.original = on ? this.entries.map(({ id }) => id) : null;
    this.#sort((entry) => rank.get(entry.id) ?? Infinity);
  }

  /** L'ordine dell'elenco da cui vengono i brani, quando sono arrivati già mescolati: è quello che si ritrova spegnendo «Casuale». `rank`: il posto di ogni file. */
  settle(/** @type {ReadonlyMap<string, number>} */ rank) {
    const places = new Map(this.entries.map(({ id, file }) => [id, rank.get(file.id) ?? Infinity]));
    // Nel frattempo «Casuale» può essere stato spento: allora si riordina la coda stessa, attorno al brano in corso.
    if (!this.original) return this.#sort(({ id }) => places.get(id) ?? Infinity);
    this.original.sort((a, b) => byRank(places.get(a) ?? Infinity, places.get(b) ?? Infinity));
  }

  #sort(/** @type {(entry: Entry) => number} */ rank) {
    const { current } = this;
    this.entries.sort((a, b) => byRank(rank(a), rank(b)));
    this.index = current ? this.entries.indexOf(current) : 0;
  }

  /** @returns {SavedQueue} */
  get saved() {
    return { entries: this.entries, original: this.original };
  }
  /** La ricostruisce com'era, ferma sulla voce `currentId`. */
  restore(/** @type {SavedQueue} */ { entries, original }, /** @type {number | null} */ currentId) {
    this.entries = entries;
    this.original = original;
    this.#last = entries.reduce((last, { id }) => Math.max(last, id), this.#last);
    this.index = Math.max(0, entries.findIndex(({ id }) => id === currentId));
  }
}

/** Due posti sconosciuti sono pari: la loro differenza non è un numero. */
const byRank = (/** @type {number} */ a, /** @type {number} */ b) => (a === b ? 0 : a - b);
