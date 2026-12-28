import { ApiError, api } from '../api.js';

// Un file verso il server, un pezzo alla volta (docs/API.md, 5.4). Se qualcosa si interrompe si riparte da dove il server dice di essere arrivato.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {{ id: string, offset: number, size: number, file: Item | null }} Progress */
/**
 * Che cosa si carica.
 * - `ref` rende l'invio ripetibile: con lo stesso il server riprende, e non nasce mai un doppione
 * - `folderId`: `null` è la radice, `UNPLACED` è "Da sistemare"; `replaces` è il file di cui questo è la nuova versione, e allora classi e cartella non contano
 * - `id` è il caricamento sul server; `isAsked` dice che lì può essercene uno, anche se la risposta con l'id non è ancora arrivata
 * @typedef {{
 *   ref: string, file: File, name: string, classIds: string[], subclassIds?: string[], folderId: string | null, replaces: { id: string, rev: number } | null, id: string | null, isAsked: boolean,
 * }} Parcel
 */

export const UNPLACED = 'unplaced';
const MB = 2 ** 20;
const LARGEST = 32 * MB;
const SMALLEST = MB / 16;
/** Un pezzo si adatta alla rete per metterci pochi secondi. */
const [QUICK, SLOW] = [1000, 4000];
/** Se dopo tanto non c'è risposta la connessione è morta: il portatile è stato chiuso, o la rete è cambiata. Riprovare non fa danni. */
const DEAD = 60_000;
/** Quante volte si ricomincia un caricamento che il server ha dimenticato, e quante ci si può trovare in punti diversi. */
const [REOPENINGS, SLIPS] = [2, 6];

/** Quanto è grande un pezzo. Vale per tutti i file: la rete è la stessa. */
export class Pace {
  size = MB;
  #most = LARGEST;

  /** Un pezzo intero è arrivato in `ms` millisecondi. */
  took(/** @type {number} */ ms) {
    if (ms < QUICK) this.size = Math.min(this.#most, this.size * 2);
    else if (ms > SLOW) this.slow();
  }
  slow() {
    this.size = Math.max(SMALLEST, this.size / 2);
  }
  /** Chi sta tra qui e il server non accetta pezzi così grandi: non ci si riprova più. Falso se erano già i più piccoli. */
  refuse(/** @type {number} */ size) {
    if (size <= SMALLEST) return false;
    this.#most = this.size = Math.min(this.size, Math.max(SMALLEST, size / 2));
    return true;
  }
}

const offline = () => new ApiError(0, 'offline', 'Il server non risponde.');
/** Il server non c'è, è occupato, o chi sta in mezzo non lo raggiunge. Non è un rifiuto: si aspetta e si riprova. */
export const isAway = (/** @type {ApiError} */ { code, status }) => code === 'offline' || [408, 429, 503].includes(status) || (code === 'unreadable' && status >= 500);
/** Il caricamento, o la cartella, sul server non c'è più. */
const isGone = (/** @type {ApiError} */ { code }) => code === 'upload_expired' || code === 'not_found';

/** La data di un file, tra quelle che il server accetta: un orologio sbagliato non deve fermare un caricamento. */
export const dateOf = (/** @type {File} */ { lastModified }) => Math.min(Date.UTC(2200, 0), Math.max(Date.UTC(1900, 0), Math.round(lastModified)));

/** Apre il caricamento, o lo ritrova. @returns {Promise<Progress>} */
async function open(/** @type {Parcel} */ parcel) {
  const { ref, file, name, classIds, subclassIds = [], folderId, replaces } = parcel;
  parcel.isAsked = true;
  try {
    const progress = await Promise.race([api.post('/uploads', {
      client_ref: ref, name, size: file.size, mime: file.type || null, modified_at: dateOf(file),
      ...(replaces ? { replace_file_id: replaces.id, base_rev: replaces.rev } : { class_ids: classIds, subclass_ids: subclassIds, folder_id: folderId }),
    }), new Promise((_, reject) => setTimeout(() => reject(offline()), DEAD))]);
    parcel.id = progress.id;
    return progress;
  } catch (error) {
    if (!(error instanceof ApiError) || isAway(error)) throw error;
    // Un rifiuto: sul server non è nato nulla.
    parcel.isAsked = false;
    if (!isGone(error) || !folderId || folderId === UNPLACED) throw error;
    // La cartella è stata eliminata mentre il file aspettava: come quelli che c'erano dentro, arriva in "Da sistemare".
    parcel.folderId = UNPLACED;
    return open(parcel);
  }
}

/** Il pezzo che comincia da `from`. Uno alla volta: in memoria non sta mai il file intero. */
async function read(/** @type {File} */ file, /** @type {number} */ from, /** @type {number} */ size) {
  const bytes = await file.slice(from, from + size).arrayBuffer().catch(() => null);
  if (bytes && (bytes.byteLength || from >= file.size)) return bytes;
  throw new ApiError(0, 'file_changed', 'Il file sul computer è cambiato, o non c\'è più. Sceglilo di nuovo.');
}

/** @returns {Promise<Progress>} */
async function push(/** @type {Parcel} */ parcel, /** @type {number} */ from, /** @type {Pace} */ pace, /** @type {AbortSignal} */ signal) {
  const { size } = pace;
  const bytes = await read(parcel.file, from, size);
  const start = performance.now();
  try {
    // Senza più byte da mandare si aspetta che il server finisca di registrare il file: per uno enorme possono volerci minuti.
    const progress = await api.chunk(`/uploads/${parcel.id}`, from, bytes, bytes.byteLength ? AbortSignal.any([signal, AbortSignal.timeout(DEAD)]) : signal);
    if (bytes.byteLength === size) pace.took(performance.now() - start);
    if (!bytes.byteLength && !progress.file) throw offline();
    return progress;
  } catch (error) {
    signal.throwIfAborted();
    // Tempo scaduto, o una risposta arrivata a metà.
    if (!(error instanceof ApiError)) throw offline();
    if (error.status === 413 && error.code === 'unreadable' && pace.refuse(bytes.byteLength)) return push(parcel, from, pace, signal);
    throw error;
  }
}

/**
 * Manda un file e rende com'è nell'archivio. Lancia l'errore del server, oppure il motivo di `signal`: ciò che è arrivato resta, e la volta dopo si continua da lì.
 * @param {Parcel} parcel
 * @param {{ pace: Pace, signal: AbortSignal, onmove: (offset: number) => void }} options `onmove` dice quanti byte ha il server
 * @returns {Promise<Item>}
 */
export async function send(parcel, { pace, signal, onmove }) {
  let reopenings = 0;
  let slips = 0;
  /** @type {Progress | null} */
  let progress = null;
  for (;;) {
    try {
      /** @type {Progress} */
      const now = progress ? await push(parcel, progress.offset, pace, signal) : parcel.id ? await api.get(`/uploads/${parcel.id}`, signal) : await open(parcel);
      if (now.file) return now.file;
      progress = now;
      onmove(now.offset);
      // La richiesta che apre un caricamento non si interrompe a metà: chi intanto ha rinunciato deve sapere quale cancellare.
      signal.throwIfAborted();
    } catch (error) {
      if (!(error instanceof ApiError) || signal.aborted) throw error;
      if (error.code === 'offset_mismatch' && progress && ++slips <= SLIPS) progress = { ...progress, offset: Number(error.details['offset']) || 0 };
      else if (isGone(error) && parcel.id && ++reopenings <= REOPENINGS) progress = parcel.id = null;
      else throw error;
    }
  }
}

/** L'id di un caricamento a cui si rinuncia; `null` se sul server non c'è. La risposta può essersi persa: chiedendolo di nuovo il server dà lo stesso. */
export const idOf = async (/** @type {Parcel} */ parcel) => parcel.id ?? (parcel.isAsked ? (await open(parcel)).id : null);
