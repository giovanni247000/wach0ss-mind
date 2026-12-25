import { ApiError, api } from '../api.js';
import { pause } from './jobs.js';

// Il contenuto di un brano: in che forma chiederlo, e perché non arriva. L'elemento `<audio>` sa dire solo che qualcosa non va.

/** @typedef {import('../archive.js').Item} Item */
/** `1`: com'è, se non è un formato raro. `aac`: convertito comunque, per i formati che un iPhone legge e questo browser no. @typedef {'1' | 'aac'} Form */
/**
 * Che cosa dice il server di un brano che non si sente: `served` lo darebbe, `missing` non c'è più o non si può più vedere, `preparing` lo sta convertendo, `silent` non risponde.
 * @typedef {{ kind: 'served' | 'missing' | 'silent' } | { kind: 'preparing', after: number } | { kind: 'refused', message: string }} Verdict
 */

/** Il server li dà così come sono. Gli altri (ogg, opus, wma…) deve convertirli, e la prima volta ci vuole un po'. */
const AS_IS = new Set(['mp3', 'mp2', 'm4a', 'm4b', 'm4r', 'mp4', 'aac', 'flac', 'wav', 'wave', 'aif', 'aiff', 'aifc', 'caf', 'ac3', 'eac3', 'amr', 'au']);
/** Quanto si aspetta una risposta: il server ne può usare venti per finire una conversione, prima di dire che non è pronta. */
const PATIENCE = 35_000;
const TRIES = 60;

/** Può volerci una conversione: l'elemento `<audio>` non saprebbe aspettarla. */
export const mayConvert = (/** @type {Item} */ { ext }, /** @type {Form} */ form) => form === 'aac' || !AS_IS.has(ext.toLowerCase());

/** Il motivo di un rifiuto, o di un silenzio. @returns {Verdict} */
export function verdictOf(/** @type {unknown} */ error) {
  // Senza una risposta di Mind (rete caduta, tempo scaduto, un proxy che non lo raggiunge) non si sa nulla: si richiederà.
  if (error instanceof DOMException || (error instanceof ApiError && (error.status === 0 || error.code === 'unreadable'))) return { kind: 'silent' };
  if (!(error instanceof ApiError)) throw error;
  if (error.status === 404) return { kind: 'missing' };
  if (error.code === 'not_ready') return { kind: 'preparing', after: Math.min(30, Math.max(1, Number(error.details['retry_after']) || 1)) };
  return { kind: 'refused', message: error.message };
}

/** Chiede perché, senza scaricare il brano. @param {string} fileId @param {Form} form @param {AbortSignal} signal @returns {Promise<Verdict>} */
export async function ask(fileId, form, signal) {
  try {
    const response = await api.stream(`/files/${fileId}/content?playable=${form}`, AbortSignal.any([signal, AbortSignal.timeout(PATIENCE)]));
    void response.body?.cancel();
    return { kind: 'served' };
  } catch (error) {
    return verdictOf(error);
  }
}

/** Come `ask`, ma se il server lo sta convertendo aspetta che abbia finito. @param {string} fileId @param {Form} form @param {AbortSignal} signal @returns {Promise<Verdict>} */
export async function ready(fileId, form, signal) {
  for (let tries = 1; ; tries++) {
    const verdict = await ask(fileId, form, signal);
    if (verdict.kind !== 'preparing' || tries === TRIES || !(await pause(verdict.after * 1000, signal))) return verdict;
  }
}
