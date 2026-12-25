// Richieste al server secondo docs/API.md, e la sessione di questa scheda.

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

/** Il gettone sta in memoria e in `sessionStorage`: sopravvive a un ricaricamento, sparisce chiudendo la scheda. */
let token = '';
try {
  token = sessionStorage.getItem(KEY) ?? '';
} catch {
  // Il browser blocca l'archivio locale: resta la memoria.
}

function keep(/** @type {string} */ value) {
  token = value;
  try {
    if (value) sessionStorage.setItem(KEY, value);
    else sessionStorage.removeItem(KEY);
  } catch {
    // Come sopra.
  }
}

export const session = {
  /** Chiamata quando è il server a chiudere la sessione. @type {(message: string) => void} */
  onend: () => {},
  get open() {
    return token !== '';
  },
  start: (/** @type {string} */ value) => keep(value),
  end: () => keep(''),
};

/**
 * @param {string} method
 * @param {string} path
 * @param {{ body?: unknown, signal?: AbortSignal | undefined, stream?: boolean }} [options]
 * @returns {Promise<Response>}
 */
async function send(method, path, { body, signal, stream = false } = {}) {
  const used = token;
  /** @type {Record<string, string>} */
  const headers = {};
  if (used) headers['Authorization'] = `Bearer ${used}`;
  if (method !== 'GET') headers['Time-Zone'] = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const limits = [signal, stream ? null : AbortSignal.timeout(method === 'GET' ? READ_LIMIT : WRITE_LIMIT)].filter((s) => s !== null && s !== undefined);
  /** @type {Response} */
  let response;
  try {
    response = await fetch(BASE + path, { method, headers, cache: 'no-store', signal: AbortSignal.any(limits), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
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
 * @param {AbortSignal} [signal]
 */
async function json(method, path, body, signal) {
  const response = await send(method, path, { body, signal });
  if (response.status === 204) return null;
  return response.json().catch(() => {
    throw offline();
  });
}

/**
 * Risposte del server come oggetti. Le letture ricevono il segnale della pagina; le modifiche no: cambiare pagina non le annulla.
 * @type {{
 *   get: (path: string, signal: AbortSignal) => Promise<any>, post: (path: string, body?: object) => Promise<any>, put: (path: string, body: object) => Promise<any>,
 *   patch: (path: string, body: object) => Promise<any>, delete: (path: string, body?: object) => Promise<any>,
 *   image: (path: string, signal: AbortSignal) => Promise<Blob>, stream: (path: string, signal: AbortSignal) => Promise<Response>,
 * }}
 */
export const api = {
  get: (path, signal) => json('GET', path, undefined, signal),
  post: (path, body = {}) => json('POST', path, body),
  put: (path, body) => json('PUT', path, body),
  patch: (path, body) => json('PATCH', path, body),
  delete: (path, body) => json('DELETE', path, body),
  image: async (path, signal) => (await send('GET', path, { signal })).blob(),
  stream: (path, signal) => send('GET', path, { signal, stream: true }),
};
