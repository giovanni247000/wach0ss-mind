import { ApiError, api } from '../api.js';

// Testi da leggere nella pagina: quali file lo sono, e come sono scritti. Non si aprono mai come documenti: di una pagina web si vede il codice, e non parte niente.

/** @typedef {import('../archive.js').Item} Item */

/** Fino a qui un testo si legge intero: oltre sono registri o esportazioni che nessuno legge scorrendo, e se ne vede l'inizio. */
const WHOLE = 3_000_000;
const START = 500_000;

const WORDS = /^text\/|^application\/(json|yaml|xml|sql|gpx\+xml|vnd\.google-earth\.kml\+xml)$|^message\/rfc822$/;
export const isText = (/** @type {Pick<Item, 'mime'>} */ { mime }) => WORDS.test(mime);

const PROSE = new Set(['', 'txt', 'text', 'md', 'markdown', 'srt', 'vtt', 'tex']);
/** Nei programmi, nei registri e nelle tabelle le lettere stanno in colonna. */
export const hasColumns = (/** @type {Pick<Item, 'ext'>} */ { ext }) => !PROSE.has(ext.toLowerCase());

/** I primi byte possono dire come sono scritti gli altri. @type {[mark: number[], encoding: string][]} */
const MARKS = [[[0xef, 0xbb, 0xbf], 'utf-8'], [[0xff, 0xfe], 'utf-16le'], [[0xfe, 0xff], 'utf-16be']];

/** Il testo, comunque sia scritto; `null` se dentro non ci sono parole. `isCut`: è solo l'inizio, e può fermarsi a metà di un carattere. */
export function decode(/** @type {Uint8Array} */ bytes, isCut = false) {
  const options = { stream: isCut };
  const marked = MARKS.find(([mark]) => mark.every((byte, i) => bytes[i] === byte));
  if (marked) return lines(new TextDecoder(marked[1]).decode(bytes, options));
  // Uno zero in un testo non c'è mai: è un altro tipo di file con il nome sbagliato.
  if (bytes.includes(0)) return null;
  try {
    return lines(new TextDecoder('utf-8', { fatal: true }).decode(bytes, options));
  } catch {
    // I vecchi file di Windows.
    return lines(new TextDecoder('windows-1252').decode(bytes));
  }
}
const lines = (/** @type {string} */ text) => text.replace(/\r\n?/g, '\n');

/** Legge un testo dal server: tutto, oppure solo l'inizio se è molto lungo. */
export async function readText(/** @type {Item} */ { id, size }, /** @type {AbortSignal} */ signal) {
  const isCut = size > WHOLE;
  // Di un file vuoto non c'è niente da chiedere.
  const bytes = size ? await start(await api.stream(`/files/${id}/content`, signal), isCut ? START : size, signal) : new Uint8Array();
  return { text: decode(bytes, isCut), isCut };
}

/** I primi `most` byte di una risposta; il resto non serve, e la connessione si libera subito. */
async function start(/** @type {Response} */ response, /** @type {number} */ most, /** @type {AbortSignal} */ signal) {
  const bytes = new Uint8Array(most);
  let length = 0;
  const reader = /** @type {ReadableStream<Uint8Array>} */ (response.body).getReader();
  try {
    while (length < most) {
      const { done, value } = await reader.read();
      if (done) break;
      const part = value.subarray(0, most - length);
      bytes.set(part, length);
      length += part.length;
    }
  } catch (error) {
    if (signal.aborted) throw error;
    throw new ApiError(0, 'offline', 'Il server ha smesso di inviare il file.');
  }
  await reader.cancel();
  return bytes.subarray(0, length);
}
