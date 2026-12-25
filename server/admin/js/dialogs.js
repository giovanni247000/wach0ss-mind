import { ApiError } from './api.js';
import { h, nodes } from './dom.js';

// Finestre, conferme e messaggi brevi.

/** @typedef {import('./dom.js').Child} Child */

/** Ciò che si può dire a una persona di un errore qualunque. */
export function messageOf(/** @type {unknown} */ error) {
  if (error instanceof ApiError) return error.message;
  console.error(error);
  return 'Qualcosa è andato storto nel pannello. Ricarica la pagina e riprova.';
}

/** Scrive o toglie il testo di un errore. */
export function tell(/** @type {HTMLElement} */ problem, /** @type {string} */ text) {
  problem.textContent = text;
  problem.hidden = !text;
}
export const problemLine = () => h('p', { class: 'problem', role: 'alert', hidden: true });

/** @type {WeakSet<Element>} */
const running = new WeakSet();
/**
 * Esegue un'azione una volta sola, anche con un doppio clic. Il pulsante resta raggiungibile, così chi usa la tastiera non perde il posto.
 * @template T
 * @param {HTMLElement} button
 * @param {() => Promise<T>} task
 * @returns {Promise<T | undefined>}
 */
export async function once(button, task) {
  if (running.has(button)) return undefined;
  running.add(button);
  button.setAttribute('aria-disabled', 'true');
  try {
    return await task();
  } finally {
    running.delete(button);
    button.removeAttribute('aria-disabled');
  }
}

/** Come `once`, e un rifiuto si legge in `problem`. Vero se è andata a buon fine. */
export async function attempt(/** @type {HTMLElement} */ button, /** @type {HTMLElement} */ problem, /** @type {() => Promise<unknown>} */ task) {
  tell(problem, '');
  const done = await once(button, async () => {
    try {
      await task();
      return true;
    } catch (error) {
      tell(problem, messageOf(error));
      return false;
    }
  });
  return done === true;
}

/** @type {Set<() => void>} */
const windows = new Set();
/** Andando altrove le finestre aperte non servono più. */
export function closeDialogs() {
  for (const close of [...windows]) close();
}

let count = 0;
/**
 * Apre una finestra. `content` riceve la funzione che la chiude con un risultato.
 * @param {string} title
 * @param {(close: (result?: any) => void) => Child[]} content
 * @returns {Promise<any>} il risultato, oppure `undefined` se si è rinunciato
 */
export function dialog(title, content) {
  return new Promise((resolve) => {
    /** @type {any} */
    let result;
    const id = `finestra-${++count}`;
    const close = (/** @type {any} */ value) => {
      result = value;
      element.close();
    };
    const dismiss = () => close(undefined);
    const element = h('dialog', {
      'aria-labelledby': id,
      onclose: () => {
        windows.delete(dismiss);
        element.remove();
        resolve(result);
      },
    }, h('h2', { id }, title), ...nodes(content(close)));
    windows.add(dismiss);
    document.body.append(element);
    element.showModal();
  });
}

/**
 * Chiede prima di fare. `run` parte a finestra aperta: se il server rifiuta, il perché si legge dove si stava guardando.
 * @param {{ title: string, body: Child[], confirm: string, danger?: boolean, run: () => Promise<unknown> }} options
 * @returns {Promise<boolean>} vero se è stato fatto
 */
export async function ask({ title, body, confirm, danger = false, run }) {
  const done = await dialog(title, (close) => {
    const problem = problemLine();
    const go = h('button', {
      type: 'button', class: danger ? 'danger' : 'primary',
      onclick: async () => {
        if (await attempt(go, problem, run)) close(true);
      },
    }, confirm);
    // Nelle azioni che non si annullano il tasto Invio non deve bastare.
    return [...nodes(body), problem, h('div', { class: 'actions' }, go, h('button', { type: 'button', autofocus: danger, onclick: () => close() }, 'Annulla'))];
  });
  return done === true;
}

/** Messaggio breve in basso: per ciò che è andato bene, o per un errore che non ha un posto suo. */
export function toast(/** @type {string} */ text, /** @type {boolean} */ isProblem = false) {
  const region = document.getElementById('messaggi');
  const item = h('p', { class: isProblem ? 'toast bad' : 'toast' }, text);
  region?.replaceChildren(item);
  setTimeout(() => item.remove(), isProblem ? 9000 : 4000);
}
export const toastError = (/** @type {unknown} */ error) => toast(messageOf(error), true);
