// Richieste al server secondo docs/API.md, e la sessione. Fuori da qui nessuno conosce il gettone.

/** Un testo che non si ripete. `crypto.randomUUID` manca dove il server si apre senza https. */
export const unique = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
/** Una chiave per ogni richiesta diversa: ripetendo la stessa, il server non la fa due volte. */
export function keyring() {
  let known = { text: '', key: '' };
  return (/** @type {unknown} */ body) => {
    const text = JSON.stringify(body);
    if (text !== known.text) known = { text, key: unique() };
    return known.key;
  };
}

const BASE = '/api/v1';
const KEY = 'nass.token';
/** Una lettura che non arriva in venti secondi non arriva più; una modifica grande invece può richiedere minuti, e va lasciata finire. */
const READ_LIMIT = 20_000;
const WRITE_LIMIT = 10 * 60_000;

/** Un rifiuto del server, con il suo codice, oppure `offline` se non ha risposto. Il messaggio si può sempre mostrare. */
export class ApiError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   * @param {Record<string, any>} [details]
   */
  constructor(status, code, message, details = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }

  /** Messaggi da scrivere accanto ai campi. @returns {Record<string, string>} */
  get fields() {
    return this.details['fields'] ?? {};
  }
}

/**
 * Il gettone sta in memoria e in `sessionStorage`: sopravvive a un ricaricamento, sparisce chiudendo la scheda.
 * Solo chi sceglie di restare collegato lo lascia in `localStorage`, che vale per tutte le schede e per la prossima volta.
 */
let token = '';
let stays = false;
try {
  token = sessionStorage.getItem(KEY) ?? '';
  if (!token) [token, stays] = [localStorage.getItem(KEY) ?? '', true];
} catch {
  // Il browser blocca l'archivio locale: resta la memoria.
}

function keep(/** @type {string} */ value, /** @type {boolean} */ stay = false) {
  const before = token;
  token = value;
  try {
    // Un'altra scheda può essere rimasta collegata con un altro account: il suo gettone non si tocca.
    if (stays && localStorage.getItem(KEY) === before) localStorage.removeItem(KEY);
    stays = stay;
    sessionStorage.removeItem(KEY);
    if (value) (stay ? localStorage : sessionStorage).setItem(KEY, value);
  } catch {
    // Come sopra.
  }
}

export const session = {
  /** Chiamata quando la sessione finisce senza che sia stata chiusa da qui. @type {(message: string) => void} */
  onend: () => {},
  get open() {
    return token !== '';
  },
  start: (/** @type {string} */ value, /** @type {boolean} */ stay = false) => keep(value, stay),
  end: () => keep(''),
};
// Chi esce in una scheda esce anche nelle altre che usano la stessa sessione.
addEventListener('storage', (event) => {
  if (!stays || !token || event.key !== KEY || event.newValue !== null) return;
  keep('');
  session.onend('Hai chiuso la sessione in un\'altra scheda.');
});

/**
 * @param {string} method
 * @param {string} path
 * @param {{ body?: unknown, bytes?: BodyInit, headers?: Record<string, string>, signal?: AbortSignal | undefined, stream?: boolean, priority?: 'high' | 'low' | 'auto' }} [options]
 *   `body` diventa JSON, `bytes` parte com'è
 * @returns {Promise<Response>}
 */
async function send(method, path, { body, bytes, headers: more = {}, signal, stream = false, priority = 'auto' } = {}) {
  const used = token;
  /** @type {Record<string, string>} */
  const headers = { ...more };
  if (used) headers['Authorization'] = `Bearer ${used}`;
  headers['Time-Zone'] = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const limit = AbortSignal.any([signal, stream ? null : AbortSignal.timeout(method === 'GET' ? READ_LIMIT : WRITE_LIMIT)].filter((s) => s !== null && s !== undefined));
  // Safari butta un segnale composto che nessuno ascolta, anche se una richiesta conta su di lui: non scadrebbe e non si interromperebbe più.
  limit.addEventListener('abort', () => {});
  /** @type {Response} */
  let response;
  try {
    // Sul disco del computer non deve restare nulla: dopo l'uscita lo troverebbe chi usa lo stesso browser.
    response = await fetch(BASE + path, { method, headers, cache: 'no-store', priority, signal: limit, ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(bytes === undefined ? {} : { body: bytes }) });
  } catch {
    if (signal?.aborted) throw signal.reason;
    throw offline();
  }
  if (response.ok) return response;
  const error = await refusal(response);
  // Solo `unauthorized` chiude la sessione, e solo quella che ha fatto la richiesta: nel frattempo si può essere rientrati.
  if (error.code === 'unauthorized' && used && used === token) {
    keep('');
    session.onend(error.message);
  }
  throw error;
}

const offline = () => new ApiError(0, 'offline', 'Il server non risponde. Controlla che sia acceso e che questo computer sia nella sua rete.');

async function refusal(/** @type {Response} */ response) {
  try {
    const { error } = await response.json();
    return new ApiError(response.status, String(error.code), String(error.message), error.details ?? {});
  } catch {
    // Non è Mind che risponde: di solito è un proxy che non lo raggiunge.
    return new ApiError(response.status, 'unreadable', `Il server ha risposto in modo inatteso (${response.status}). Riprova tra poco.`);
  }
}

/**
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body]
 * @param {{ signal?: AbortSignal, key?: string }} [options]
 */
async function json(method, path, body, { signal, key } = {}) {
  const response = await send(method, path, { body, signal, headers: key ? { 'Idempotency-Key': key } : {} });
  if (response.status === 204) return null;
  return response.json().catch(() => {
    throw offline();
  });
}

/**
 * Risposte del server come oggetti. Le letture ricevono il segnale della pagina; le modifiche no: cambiare pagina non le annulla.
 * Una modifica rimasta senza risposta può essere già passata: ripetuta con lo stesso `key` (vedi `unique`), il server non la fa due volte.
 * @typedef {{ key?: string }} Repeatable
 * @type {{
 *   get: (path: string, signal: AbortSignal) => Promise<any>, post: (path: string, body?: object, options?: Repeatable) => Promise<any>, put: (path: string, body: object, options?: Repeatable) => Promise<any>,
 *   patch: (path: string, body: object, options?: Repeatable) => Promise<any>, delete: (path: string, body?: object, options?: Repeatable) => Promise<any>,
 *   image: (path: string, signal: AbortSignal) => Promise<Blob>, stream: (path: string, signal: AbortSignal) => Promise<Response>,
 *   start: (path: string, length: number, signal: AbortSignal) => Promise<ArrayBuffer>, chunk: (path: string, offset: number, bytes: ArrayBuffer, signal: AbortSignal) => Promise<any>,
 * }}
 */
export const api = {
  get: (path, signal) => json('GET', path, undefined, { signal }),
  post: (path, body = {}, options = {}) => json('POST', path, body, options),
  put: (path, body, options = {}) => json('PUT', path, body, options),
  patch: (path, body, options = {}) => json('PATCH', path, body, options),
  delete: (path, body, options = {}) => json('DELETE', path, body, options),
  image: async (path, signal) => (await send('GET', path, { signal, priority: 'low' })).blob(),
  /** I primi `length` byte di un contenuto. */
  start: async (path, length, signal) => (await send('GET', path, { signal, headers: { Range: `bytes=0-${length - 1}` } })).arrayBuffer(),
  /** Un pezzo di un caricamento, dalla posizione `offset`. */
  chunk: async (path, offset, bytes, signal) => (await send('PATCH', path, { signal, bytes, headers: { 'Upload-Offset': String(offset), 'Content-Type': 'application/octet-stream' } })).json(),
  stream: (path, signal) => send('GET', path, { signal, stream: true }),
};
