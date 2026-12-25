import { api } from '../api.js';

// I caricamenti aperti da questo browser e non ancora finiti. Se la scheda si chiude a metà, la volta dopo si cancellano: sul server occuperebbero spazio per due giorni.

/** `add` ne segna uno, `forget` lo toglie perché è finito, `drop` lo cancella dal server. @typedef {{ add: (id: string) => void, forget: (id: string) => void, drop: (id: string) => Promise<void> }} Ledger */

const NAME = 'caricamenti';
/** Quanto si aspetta che le altre schede dicano quali stanno mandando loro. */
const ANSWER = 1000;

/** @returns {Ledger} */
export function openLedger(/** @type {import('../parts.js').Context} */ { me, prefs, live, signal }) {
  /** Quelli di questa scheda. @type {Set<string>} */
  const mine = new Set();
  /** Quelli delle altre schede aperte. @type {Set<string>} */
  const others = new Set();
  const clean = (/** @type {unknown} */ ids) => (Array.isArray(ids) ? ids.filter((id) => /^\w+$/.test(id)) : []);
  const orphans = () => clean(prefs.get(NAME, [])).filter((id) => !mine.has(id) && !others.has(id));
  // Dall'elenco appena riletto: un'altra scheda può averne aggiunti.
  const strike = (/** @type {string} */ id) => prefs.set(NAME, (/** @type {unknown} */ ids) => clean(ids).filter((other) => other !== id));
  const remove = async (/** @type {string} */ id) => {
    await api.delete(`/uploads/${id}`);
    strike(id);
  };

  // Le schede si parlano: chi arriva manda `null`, e le altre rispondono con i caricamenti che hanno in corso.
  const channel = new BroadcastChannel(`nass.caricamenti.${me.id}`);
  channel.onmessage = ({ data }) => {
    if (!data) return channel.postMessage([...mine]);
    for (const id of data) others.add(id);
  };
  signal.addEventListener('abort', () => channel.close(), { once: true });

  live.on([], async () => {
    others.clear();
    if (!orphans().length) return;
    channel.postMessage(null);
    await new Promise((resolve) => setTimeout(resolve, ANSWER));
    for (const id of orphans()) {
      // Senza server restano segnati: si riprova appena torna.
      if (signal.aborted || !(await remove(id).then(() => true, () => false))) return;
    }
  }, signal);

  return {
    add(id) {
      if (mine.has(id)) return;
      mine.add(id);
      prefs.set(NAME, (/** @type {unknown} */ ids) => [...clean(ids).filter((other) => other !== id), id]);
    },
    forget(id) {
      mine.delete(id);
      strike(id);
    },
    async drop(id) {
      mine.delete(id);
      await remove(id).catch(() => {}); // Come sopra.
    },
  };
}
