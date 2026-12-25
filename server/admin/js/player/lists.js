import { ApiError } from '../api.js';
import { Jobs } from './jobs.js';

// Da un elenco alla coda. Le pagine che mancano arrivano mentre la musica è già partita, e per l'ordine casuale i brani li pesca il server, fra tutti.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('../player.js').Listing} Listing */
/** @typedef {import('../player.js').Pages} Pages */
/**
 * - `start` mette l'elenco al posto di ciò che si ascoltava: `fill` riempie la coda
 * - `changed`: la coda è cresciuta, o ha cambiato ordine
 * @typedef {{ queue: import('./queue.js').Queue, start: (origin: string, fill: () => void) => void, changed: () => void }} Host
 */

/** Quanto si aspettano i brani pescati dal server prima di partire con quelli che si hanno già. */
const HASTE = 2000;

export class Lists {
  #host;
  /** `pages`: ciò che sta arrivando; `first`: l'attesa della prima pagina. */
  #jobs = new Jobs();

  constructor(/** @type {Host} */ host) {
    this.#host = host;
  }

  /** Da un brano in poi. «Casuale» resta com'era. */
  from(/** @type {Listing} */ list, /** @type {number} */ at) {
    this.#play(list, () => this.#host.queue.replace(list.tracks, at, list.places));
  }
  /** Dal primo, anche se prima si ascoltava in ordine casuale. */
  inOrder(/** @type {Listing} */ list) {
    this.#play(list, () => {
      this.#host.queue.shuffle(false);
      this.#host.queue.replace(list.tracks, 0, list.places);
    });
  }
  shuffled(/** @type {Listing} */ list) {
    if (list.more && list.random) this.#draw(list, list.random);
    else this.#play(list, () => this.#mix(list));
  }
  /** Non arriva più nient'altro. */
  stop() {
    this.#jobs.stopAll();
  }

  #play(/** @type {Listing} */ list, /** @type {() => void} */ fill) {
    if (!list.tracks.length) return;
    this.stop();
    this.#host.start(list.origin, fill);
    if (list.more) this.#follow(list.more, (page) => page);
  }
  #mix(/** @type {Pick<Listing, 'tracks' | 'places'>} */ { tracks, places }) {
    const { queue } = this.#host;
    queue.shuffle(false);
    queue.replace(tracks, Math.floor(Math.random() * tracks.length), places);
    queue.shuffle(true);
  }

  /** Mescolare le pagine già lette darebbe sempre le stesse lettere: si parte con la prima pagina che pesca il server, o se tarda con i brani che si hanno. */
  #draw(/** @type {Listing} */ list, /** @type {Pages} */ random) {
    const { queue, start, changed } = this.#host;
    let isWaiting = true;
    const begin = (/** @type {Pick<Listing, 'tracks' | 'places'>} */ first) => {
      if (!isWaiting || !first.tracks.length) return false;
      isWaiting = false;
      this.#jobs.stop('first');
      start(list.origin, () => this.#mix(first));
      return true;
    };
    this.#jobs.after('first', HASTE, () => begin(list));
    this.#follow(random, (page) => {
      if (begin({ tracks: page })) return [];
      // Quelli con cui si è partiti il server può pescarli di nuovo.
      const known = new Set(queue.entries.map(({ file }) => file.id));
      return page.filter(({ id }) => !known.has(id));
    }, () => {
      begin(list);
      if (!list.order) return;
      queue.settle(new Map(list.order(queue.entries.map(({ file }) => file)).map(({ id }, at) => [id, at])));
      changed();
    });
  }

  /** @param {Pages} pages @param {(page: Item[]) => Item[]} choose che cosa accodare di ogni pagina @param {() => void} [finish] */
  #follow(pages, choose, finish) {
    const { queue, changed } = this.#host;
    this.#jobs.start('pages', async (signal) => {
      try {
        for await (const page of pages(signal)) {
          if (signal.aborted) return;
          const fresh = choose(page);
          const added = queue.extend(fresh);
          changed();
          if (added < fresh.length) break;
        }
      } catch (error) {
        // Senza rete la coda resta con i brani arrivati fin qui.
        if (!signal.aborted && !(error instanceof ApiError)) throw error;
      }
      if (!signal.aborted) finish?.();
    });
  }
}
