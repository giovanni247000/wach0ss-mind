import { ApiError, api } from '../api.js';
import { dialog, messageOf, toast } from '../dialogs.js';
import { h } from '../dom.js';
import { number } from '../format.js';

// Un'operazione su uno o più file, a gruppi, e il racconto di che cosa non è riuscito (docs/API.md, 5.2).

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('./actions.js').Desk} Desk */
/** @typedef {{ op: 'move', folder_id: string | null } | { op: 'unplace' | 'trash' | 'restore' | 'purge' } | { op: 'classify', class_ids: string[], subclass_ids?: string[], mode: 'replace' | 'add' | 'remove' }} Step */
/** Che cosa fare a questi file, un passo dopo l'altro: chi è rifiutato da un passo non arriva al seguente. @typedef {{ items: Item[], steps: Step[] }} Job */

/** Quanti file accetta il server in una richiesta. */
const MOST = 500;
/** Quanti nomi si leggono sotto lo stesso motivo. */
const NAMED = 8;

/** Che cosa non è riuscito, di un file e di più file. */
export const REFUSED = {
  moved: ['non è stato spostato', 'non sono stati spostati'], unplaced: ['è rimasto nella cartella', 'sono rimasti nella cartella'], deleted: ['non è stato eliminato', 'non sono stati eliminati'],
  classified: ['non ha cambiato classi', 'non hanno cambiato classi'], restored: ['non è stato ripristinato', 'non sono stati ripristinati'],
};

/** File che aspettano già il server: un secondo comando non li manda due volte. @type {Set<string>} */
const waiting = new Set();

/**
 * Esegue più lavori come un'azione sola. Che cosa non è riuscito, e perché, lo dice da sé.
 * @param {Desk} desk
 * @param {string[]} words una voce di `REFUSED`
 * @param {Job[]} wanted
 * @returns {Promise<{ done: Item[], left: string[] }>} i file su cui tutto è riuscito, e quelli su cui no
 */
export async function run(desk, words, wanted) {
  const jobs = wanted.map(({ items, steps }) => ({ items: items.filter(({ id }) => !waiting.has(id)), steps }));
  const items = jobs.flatMap((job) => job.items);
  const ids = items.map(({ id }) => id);
  if (!ids.length) return { done: [], left: [] };
  for (const id of ids) waiting.add(id);
  desk.busy(ids, true);
  const { done, refused, missed } = await complete(jobs);
  for (const id of ids) waiting.delete(id);
  desk.changed();
  desk.busy(ids, false);
  // Un rifiuto per un file solo, o un guasto che li ha fermati tutti: basta il motivo.
  const reasons = new Map([...refused, ...missed]);
  if (reasons.size && (items.length === 1 || (!done.size && !refused.size))) toast([...reasons.values()][0], true);
  // Il resto si dice dopo che si è letto: sotto la finestra un messaggio non si vedrebbe, e «Annulla» non si potrebbe premere.
  else if (reasons.size) await tell(items.filter(({ id }) => reasons.has(id)), reasons, words);
  return { done: items.filter(({ id }) => done.has(id)), left: ids.filter((id) => !done.has(id)) };
}

/** Manda i lavori, a gruppi. `refused`: i file che il server ha rifiutato, uno per uno; `missed`: quelli a cui non si è arrivati. Con il motivo. */
async function complete(/** @type {Job[]} */ jobs) {
  const [refused, missed] = [/** @type {Map<string, string>} */ (new Map()), /** @type {Map<string, string>} */ (new Map())];
  /** @type {Set<string>} */
  const done = new Set();
  let trouble = '';
  let isDown = false;
  for (const { items, steps } of jobs) {
    let ids = items.map(({ id }) => id);
    try {
      for (const step of isDown ? [] : steps) {
        const passed = [];
        for (let at = 0; at < ids.length; at += MOST) {
          const { ok, failed } = await api.post('/files/batch', { ...step, ids: ids.slice(at, at + MOST) });
          passed.push(...ok);
          for (const { id, message } of failed) refused.set(id, message);
          // Prima dell'ultimo passo non si può dire riuscito nulla.
          if (step === steps.at(-1)) for (const id of ok) done.add(id);
        }
        ids = passed;
      }
    } catch (error) {
      trouble = messageOf(error);
      // Se manca la cartella di arrivo si va avanti con gli altri lavori; se manca la rete no.
      isDown = !(error instanceof ApiError) || error.status === 0;
    }
    for (const { id } of items) if (!done.has(id) && !refused.has(id)) missed.set(id, trouble);
  }
  return { done, refused, missed };
}

/** Dice, per nome, che cosa non è riuscito, finché non si chiude. Lo stesso motivo si scrive una volta sola, seguito dai nomi. */
function tell(/** @type {Item[]} */ items, /** @type {Map<string, string>} */ reasons, /** @type {string[]} */ [one, many]) {
  const isOne = items.length === 1;
  const names = (/** @type {Item[]} */ files) => h('ul', { class: 'refused' }, files.slice(0, NAMED).map(({ name }) => h('li', {}, name)),
    files.length > NAMED && h('li', { class: 'hint' }, files.length === NAMED + 1 ? 'e un altro' : `e altri ${number(files.length - NAMED)}`));
  return dialog(isOne ? `“${items[0].name}” ${one}` : `${number(items.length)} file ${many}`, (close) => [
    // Il nome di uno solo sta già nel titolo.
    ...[...Map.groupBy(items, ({ id }) => reasons.get(id))].map(([reason, files]) => h('div', {}, h('p', {}, reason), !isOne && names(files))),
    h('div', { class: 'actions' }, h('button', { type: 'button', class: 'primary', onclick: () => close() }, 'OK')),
  ]);
}
