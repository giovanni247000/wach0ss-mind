// I file scelti in un elenco, per fare qualcosa con tutti insieme.

export class Choice {
  /** @type {Set<string>} */
  ids = new Set();
  onchange = () => {};
  /** Si sceglie sempre: è il lavoro di quella schermata. */
  #always;
  #isOpen = false;
  /** Da dove parte una scelta con il tasto Maiuscole, e che cosa era già scelto: tornando indietro la scelta si accorcia. @type {string | null} */
  #from = null;
  /** @type {Set<string>} */
  #before = new Set();

  constructor(always = false) {
    this.#always = always;
  }

  /** Si sta scegliendo, anche se per ora non c'è nulla di scelto. */
  get active() {
    return this.exclusive || this.ids.size > 0;
  }
  /** Si è venuti apposta: toccare un file, ovunque lo si tocchi, vuol dire sceglierlo. Chi ha solo segnato una casella può ancora aprire gli altri. */
  get exclusive() {
    return this.#always || this.#isOpen;
  }

  /** Comincia a scegliere, di solito da un file. */
  start(/** @type {string | null} */ id = null) {
    this.#isOpen = true;
    this.#set(id ? [...this.ids, id] : this.ids, id);
  }
  toggle(/** @type {string} */ id) {
    const next = new Set(this.ids);
    if (!next.delete(id)) next.add(id);
    this.#set(next, id);
  }
  /** Tutti quelli da dove si era a `id`. @param {string} id @param {string[]} order @param {string | null} [from] da dove, se non si era ancora scelto nulla */
  reach(id, order, from = null) {
    const start = this.#from ?? from ?? id;
    if (this.#from === null) this.#before = new Set(this.ids);
    this.#from = start;
    const [a, b] = [order.indexOf(start), order.indexOf(id)].sort((one, other) => one - other);
    this.ids = new Set([...this.#before, ...order.slice(Math.max(a, 0), b + 1)]);
    this.onchange();
  }
  replace(/** @type {Iterable<string>} */ ids) {
    this.#set(ids, null);
  }
  /** Chi non è più nell'elenco esce dalla scelta; se non resta nessuno si smette di scegliere. */
  keep(/** @type {Set<string>} */ present) {
    if ([...this.ids].every((id) => present.has(id))) return;
    const left = [...this.ids].filter((id) => present.has(id));
    if (!left.length) this.#isOpen = false;
    this.#set(left, null);
  }
  end() {
    this.#isOpen = false;
    this.#set([], null);
  }

  #set(/** @type {Iterable<string>} */ ids, /** @type {string | null} */ from) {
    this.ids = new Set(ids);
    this.#from = from;
    this.#before = new Set(this.ids);
    this.onchange();
  }
}
