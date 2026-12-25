// La coda e il punto a cui si era, per ritrovarli ricaricando la pagina.
//
// Dentro ci sono i titoli di ciò che si ascolta, e nel browser non si lascia nulla di riservato: perciò la coda si conserva cifrata, con una chiave ricavata dall'identificativo della sessione.
// Quello lo dice solo il server, a chi ha ancora il gettone: finita la sessione, o chiusa la scheda senza aver scelto di restare collegati, ciò che è rimasto non si può più leggere.
// Ogni sessione ha la sua coda: aprendo una seconda scheda ed entrando di nuovo, quella della prima resta dov'è.

import { Jobs } from './jobs.js';

/** @typedef {import('./queue.js').SavedQueue & { origin: string | null }} SavedList */
/** La voce in corso e il secondo a cui si era: cambia di continuo, e da sola non dice nulla di nessuno. @typedef {{ id: number | null, at: number }} Point */

const STORE = 'musica';
/** Dove si tiene quando ogni sessione è stata usata l'ultima volta. */
const SESSIONS = 'sessioni';
/** Dopo quanto si butta ciò che ha lasciato una sessione, in millisecondi. */
const KEPT = 30 * 86_400_000;

/** @template T @param {IDBRequest<T>} request @returns {Promise<T>} */
const answer = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
function open() {
  const request = indexedDB.open('nass', 1);
  request.onupgradeneeded = () => request.result.createObjectStore(STORE);
  return answer(request);
}
/** La chiave e il nome sotto cui si conserva: dal nome non si risale né alla chiave né alla sessione. */
async function identify(/** @type {string} */ sessionId) {
  const [secret, public_] = await Promise.all(['musica', 'nome'].map((purpose) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${purpose} ${sessionId}`))));
  return {
    key: await crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt', 'decrypt']),
    name: Array.from(new Uint8Array(public_, 0, 12), (byte) => byte.toString(16).padStart(2, '0')).join(''),
  };
}
const erase = (/** @type {IDBObjectStore} */ store, /** @type {string} */ name) => ['coda', 'punto'].forEach((what) => store.delete(`${name}/${what}`));

export class Memory {
  #sessionId;
  #read;
  #jobs = new Jobs();
  /** @type {Promise<IDBDatabase> | undefined} */
  #database;
  /** @type {ReturnType<typeof identify> | undefined} */
  #identity;
  /** Una scrittura per volta, nell'ordine in cui si chiedono: una vecchia non deve arrivare dopo quella che cancella. @type {Promise<void>} */
  #last = Promise.resolve();

  /**
   * @param {string} sessionId
   * @param {{ list: () => SavedList | null, point: () => Point }} read come sono adesso; `null` se la coda è vuota
   */
  constructor(sessionId, read) {
    this.#sessionId = sessionId;
    this.#read = read;
  }

  /** Ciò che si ascoltava. @returns {Promise<{ list: SavedList, point: Point } | null>} */
  async load() {
    try {
      const { key, name } = await this.#own;
      const store = await this.#store('readonly');
      const [list, point] = await Promise.all([answer(store.get(`${name}/coda`)), answer(store.get(`${name}/punto`))]);
      this.#clean();
      if (!list) return null;
      const text = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: list.iv }, key, list.bytes);
      return { list: JSON.parse(new TextDecoder().decode(text)), point: point ?? { id: null, at: 0 } };
    } catch {
      // Il browser blocca il suo magazzino, oppure ciò che c'è è rovinato: si comincia da capo.
      this.erase();
      return null;
    }
  }
  /** L'elenco può essere lungo: si scrive quando cambia, e non a ogni passo mentre lo si riordina. */
  listChanged() {
    this.#jobs.after('list', 400, () => this.#save());
  }
  pointChanged() {
    this.#jobs.after('point', 150, () => this.#mark());
  }
  /** Adesso: la pagina sta per chiudersi. Solo ciò che è cambiato: intanto può avere scritto un'altra scheda della stessa sessione. */
  flush() {
    const isNew = this.#jobs.isRunning('list');
    if (isNew) this.#save();
    if (isNew || this.#jobs.isRunning('point')) this.#mark();
    this.#jobs.stopAll();
  }

  #save() {
    const list = this.#read.list();
    if (!list) return this.erase();
    // Il testo si fa subito: la coda può cambiare mentre si aspetta di scriverla.
    const text = new TextEncoder().encode(JSON.stringify(list));
    this.#write(async ({ key, name }) => {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const bytes = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, text);
      (await this.#store('readwrite')).put({ iv, bytes }, `${name}/coda`);
    });
  }
  #mark() {
    const point = this.#read.point();
    if (point.id !== null) this.#write(async ({ name }) => void (await this.#store('readwrite')).put(point, `${name}/punto`));
  }
  erase() {
    this.#jobs.stopAll();
    this.#write(async ({ name }) => erase(await this.#store('readwrite'), name));
  }
  /** Butta ciò che hanno lasciato le sessioni finite da tempo: nessuno può più leggerlo, ma occupa posto. */
  #clean() {
    this.#write(async ({ name }) => {
      const store = await this.#store('readwrite');
      const used = { ...(await answer(store.get(SESSIONS))), [name]: Date.now() };
      for (const old of Object.keys(used).filter((one) => used[one] < Date.now() - KEPT)) {
        delete used[old];
        erase(store, old);
      }
      store.put(used, SESSIONS);
    });
  }

  get #own() {
    return (this.#identity ??= identify(this.#sessionId));
  }
  async #store(/** @type {IDBTransactionMode} */ mode) {
    const database = await (this.#database ??= open());
    return database.transaction(STORE, mode).objectStore(STORE);
  }
  #write(/** @type {(own: { key: CryptoKey, name: string }) => Promise<void>} */ work) {
    // Se non si può scrivere la coda dura quanto la pagina.
    this.#last = this.#last.then(async () => work(await this.#own)).catch(() => {});
  }
}
