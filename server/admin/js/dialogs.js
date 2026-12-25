import { ApiError } from './api.js';
import { h, nodes } from './dom.js';

// Finestre, conferme e messaggi brevi.

/** @typedef {import('./dom.js').Child} Child */

/** Ciò che si può dire a una persona di un errore qualunque. */
export function messageOf(/** @type {unknown} */ error) {
  if (error instanceof ApiError) return error.message;
  console.error(error);
  return 'Qualcosa è andato storto in questa pagina. Ricaricala e riprova.';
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
  button.setAttribute('aria-busy', 'true');
  try {
    return await task();
  } finally {
    running.delete(button);
    button.removeAttribute('aria-disabled');
    button.removeAttribute('aria-busy');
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

/** Fin quando resta una finestra se nessuno la chiude: finché l'indirizzo è lo stesso, finché la pagina è la stessa, finché dura la sessione. @typedef {'address' | 'page' | 'session'} Stay */
/** Le finestre aperte. @type {Map<() => void, Stay>} */
const windows = new Map();
/** Che cosa è cambiato: si chiudono le finestre che dopo non servono più. */
export function closeDialogs(/** @type {Stay} */ changed = 'session') {
  const gone = { address: ['address'], page: ['address', 'page'], session: ['address', 'page', 'session'] }[changed];
  for (const [close, stays] of [...windows]) if (gone.includes(stays)) close();
}

/** I messaggi brevi stanno dentro la finestra che si sta guardando: sotto non si leggerebbero, e «Annulla» non si potrebbe premere. */
function liftMessages() {
  const region = document.getElementById('messaggi');
  if (region) ([...document.querySelectorAll('dialog')].filter((one) => one.open).at(-1) ?? document.body).append(region);
}

/** Dove è caduto il primo clic: in quale finestra o riquadro, `null` se nella pagina. @type {Element | null | undefined} */
let pressed = null;
// Il secondo clic di un doppio clic non è per ciò che il primo ha appena aperto, né per ciò che ha scoperto chiudendo: non deve premere niente né togliere il fuoco.
for (const type of ['mousedown', 'click', 'dblclick']) {
  addEventListener(type, (/** @type {any} */ event) => {
    const layer = event.target.closest?.('dialog, [role="dialog"]');
    if (!(event.detail > 1)) pressed = layer;
    if (layer === pressed) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, { capture: true });
}

let count = 0;
/**
 * Apre una finestra. `content` riceve la funzione che la chiude con un risultato.
 * @param {string} title
 * @param {(close: (result?: any) => void) => Child[]} content
 * @param {{ class?: string, stays?: Stay, leave?: () => boolean | Promise<boolean> }} [options] `leave` si chiede quando si preme Esc: dice se si può chiudere, per non perdere ciò che si è scritto
 * @returns {Promise<any>} il risultato, oppure `undefined` se si è rinunciato
 */
export function dialog(title, content, { class: kind, stays = 'address', leave } = {}) {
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
      'aria-labelledby': id, class: kind,
      oncancel: async (/** @type {Event} */ event) => {
        // Anche rinunciare a scegliere un file del computer manda questo evento, da dentro.
        if (!leave || event.target !== element) return;
        event.preventDefault();
        if (await leave()) dismiss();
      },
      onclose: () => {
        windows.delete(dismiss);
        document.removeEventListener('keydown', escape);
        liftMessages();
        element.remove();
        resolve(result);
      },
    }, h('h2', { id }, title), ...nodes(content(close)));
    // Al secondo Esc di fila il browser chiude senza più chiedere: qui il tasto non gli arriva. Se c'è un menu aperto, Esc chiude quello.
    const escape = async (/** @type {KeyboardEvent} */ event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || element.querySelector('.popup') || [...document.querySelectorAll('dialog')].at(-1) !== element) return;
      // Senza niente da chiedere ci pensa il browser; ma in un campo di ricerca Safari si tiene il tasto, anche se è vuoto.
      if (!leave && /** @type {any} */ (event.target).type !== 'search') return;
      event.preventDefault();
      if (!leave || (await leave())) dismiss();
    };
    document.addEventListener('keydown', escape);
    windows.set(dismiss, stays);
    document.body.append(element);
    element.showModal();
    // Ciò che c'è già nel campo da cui si comincia si apre selezionato, per cambiarlo scrivendo e basta. Chiederlo con il fuoco non serve: dopo averlo dato Safari mette il cursore all'inizio.
    /** @type {HTMLInputElement | null} */ (element.querySelector('input[autofocus]'))?.select();
    liftMessages();
  });
}

/**
 * Chiede prima di fare. `run` parte a finestra aperta: se il server rifiuta, il perché si legge dove si stava guardando. Se intanto la si chiude, `run` continua: com'è andata si sa lo stesso.
 * @param {{ title: string, body: Child[], confirm: string, danger?: boolean, run: () => Promise<unknown> }} options
 * @returns {Promise<boolean>} vero se è stato fatto
 */
export async function ask({ title, body, confirm, danger = false, run }) {
  const problem = problemLine();
  /** @type {{ work: Promise<boolean> | null }} */
  const begun = { work: null };
  const done = await dialog(title, (close) => {
    const go = h('button', {
      type: 'button', class: danger ? 'danger' : 'primary',
      onclick: async () => {
        if (begun.work) return;
        begun.work = attempt(go, problem, run);
        if (await begun.work) close(true);
        else begun.work = null;
      },
    }, confirm);
    // Nelle azioni che non si annullano il tasto Invio non deve bastare.
    return [...nodes(body), problem, h('div', { class: 'actions' }, go, h('button', { type: 'button', autofocus: danger, onclick: () => close() }, 'Annulla'))];
  });
  if (done === true || !begun.work) return done === true;
  const isDone = await begun.work;
  if (!isDone) toast(problem.textContent ?? '', true);
  return isDone;
}

/**
 * Messaggio breve in basso: per ciò che è andato bene, o per un errore che non ha un posto suo.
 * @param {string} text
 * @param {boolean} [isProblem]
 * @param {{ label: string, run: () => unknown }} [action] di solito "Annulla": il messaggio resta più a lungo
 */
export function toast(text, isProblem = false, action) {
  const region = document.getElementById('messaggi');
  const item = h('p', { class: isProblem ? 'toast bad' : 'toast' }, text, action && h('button', {
    type: 'button', class: 'toast-action',
    onclick: async () => {
      const isHere = item.contains(document.activeElement);
      item.remove();
      // Sparendo il pulsante, chi usa la tastiera torna dov'era.
      if (isHere) (before?.isConnected ? before : document.querySelector('h1'))?.focus({ preventScroll: true });
      try {
        await action.run();
      } catch (error) {
        toastError(error);
      }
    },
  }, action.label));
  /** @type {HTMLElement | null} */
  let before = null;
  item.addEventListener('focusin', ({ relatedTarget }) => (before ??= /** @type {HTMLElement | null} */ (relatedTarget)));
  region?.replaceChildren(item);
  // Più è lungo, più ci vuole a leggerlo.
  setTimeout(() => item.remove(), Math.max(isProblem || action ? 9000 : 4000, text.length * 60));
}
export const toastError = (/** @type {unknown} */ error) => toast(messageOf(error), true);
/** L'azione del messaggio che si sta leggendo: di solito "Annulla". Vero se c'era. */
export function undo() {
  const button = /** @type {HTMLElement | null} */ (document.querySelector('.toast-action'));
  button?.click();
  return button !== null;
}
