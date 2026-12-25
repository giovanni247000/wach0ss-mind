import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// Un lettore, un PDF o uno scaricamento in una pagina web non sanno mandare il gettone della sessione. Al suo posto ricevono un indirizzo preparato
// apposta, che apre una cosa sola, per qualche ora, e solo finché dura la sessione che l'ha chiesto. I permessi si ricontrollano a ogni richiesta.

/** Cambia a ogni avvio: gli indirizzi di prima smettono di valere, e la pagina ne chiede altri. */
const KEY = randomBytes(32);
const LIFETIME = 12 * 60 * 60_000;

const seal = (path: string, sessionId: string, until: number): string => createHmac('sha256', KEY).update(`${path}\n${sessionId}\n${until}`).digest('base64url');

/** `path` è quello di una rotta `link`, senza /api/v1. */
export function signLink(path: string, sessionId: string, now: number, lifetime = LIFETIME): { url: string; expires_at: number } {
  const until = now + lifetime;
  return { url: `/api/v1${path}?ticket=${sessionId}.${until.toString(36)}.${seal(path, sessionId, until)}`, expires_at: until };
}

/** Di quale sessione è un biglietto ancora valido per questo indirizzo, o null. */
export function openLink(path: string, ticket: string | null, now: number): string | null {
  const [, sessionId, until, mac] = /^([0-9a-z]{26})\.([0-9a-z]{1,10})\.([A-Za-z0-9_-]{43})$/.exec(ticket ?? '') ?? [];
  if (!sessionId || !until || !mac || parseInt(until, 36) <= now) return null;
  return timingSafeEqual(Buffer.from(mac), Buffer.from(seal(path, sessionId, parseInt(until, 36)))) ? sessionId : null;
}
