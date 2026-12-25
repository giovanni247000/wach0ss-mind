import { api, session } from '../api.js';
import { throttle } from '../dom.js';
import { isActive } from './state.js';

// Per spostare i file il server si spegne apposta, e per un po' non risponde a nessuno. Chi amministra lo sa in anticipo, qualunque pagina stia guardando:
// altrimenti leggerebbe che non risponde, e penserebbe a un guasto.

/** @typedef {import('./state.js').Job} Job */

/** Tra un passo e l'altro di un lavoro non arriva nessun segnale: quanto manca si richiede. */
const EVERY = 10_000;
/** Un lavoro appena cominciato, se c'è poco da fare, arriva in fondo prima che se ne abbia altra notizia. */
const FRESH = 10_000;
/** Lo stesso vale per una copia a cui mancano questi secondi. */
const NEAR = 15;
const WHY = 'Mind si è spento apposta: sta passando ai file sul disco nuovo. Tra qualche minuto torna da solo. Intanto non togliere la corrente e non staccare il disco.';

/** Il lavoro che va avanti, secondo l'ultima notizia. @type {Job | null} */
let job = null;
/** Quando se n'è saputo la prima volta. */
let first = { id: '', at: 0 };

/** Il server si sta spegnendo apposta, o lo può fare da un momento all'altro. */
export function isLeaving() {
  if (!job || !['archive', 'adopt'].includes(job.kind)) return false;
  const { state, step, left, kind } = job;
  if (state === 'switching' || Date.now() - first.at < FRESH) return true;
  // Solo due cose dicono che non è ancora il momento: aspetta il suo turno, o ha ancora molto da copiare.
  return step !== 'wait' && (kind === 'adopt' || step !== 'copy' || left === null || left < NEAR);
}

/** Che cosa si leggerà se adesso il server smette di rispondere. Un motivo che ha detto lui stesso resta com'è. */
function warn(/** @type {import('../live.js').Live} */ live) {
  if (isLeaving()) live.expected = WHY;
  else if (live.expected === WHY) live.expected = null;
}

/** Ogni notizia sui dischi passa di qui, chiunque l'abbia chiesta. @param {import('../live.js').Live} live @param {import('./state.js').Pulse | import('./state.js').Answer} news */
export function heed(live, news) {
  // Se l'aiutante non risponde vale ciò che si sapeva: forse il server si sta già spegnendo.
  if (news.available) job = isActive(news.job) ? news.job : null;
  if (job && job.id !== first.id) first = { id: job.id, at: Date.now() };
  warn(live);
}

/**
 * Segue i lavori sui dischi da qualunque pagina. Se Mind passa ai file di un altro la sessione finisce, e si dice con quale nome rientrare.
 * @param {import('../parts.js').Context} context
 */
export function watchDisks({ me, live, signal }) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  job = null;
  const end = session.onend;
  session.onend = (message) => end(job?.kind === 'adopt' ? 'Mind ora usa i file dell\'altro disco. Entra con il nome utente e la password che usavi lì.' : message);
  const look = throttle(async () => {
    clearTimeout(timer);
    if (me.role !== 'admin') return;
    const pulse = /** @type {import('./state.js').Pulse | null} */ (await api.get('/admin/disks/pulse', signal).catch(() => null));
    if (signal.aborted) return;
    // Se è già spento vale ciò che si sapeva.
    if (pulse) heed(live, pulse);
    if (job) timer = setTimeout(look, EVERY);
  }, () => 200);
  live.on(['disks'], () => {
    // Ogni volta che ci si ricollega il motivo si azzera, e il server può spegnersi prima di dire a che punto è.
    warn(live);
    look();
  }, signal);
  signal.addEventListener('abort', () => {
    clearTimeout(timer);
    session.onend = end;
  }, { once: true });
}
