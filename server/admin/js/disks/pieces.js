import { attempt, dialog, tell } from '../dialogs.js';
import { h, swap } from '../dom.js';
import { field, form, toggle } from '../forms.js';
import { guide } from './words.js';

// Pezzi che ritornano nelle parti della pagina «Dischi».

/** @typedef {import('../dom.js').Child} Child */
/** @typedef {{ element: HTMLElement, update: () => void }} Slot */

/**
 * Una parte di pagina che si ridisegna solo se cambia ciò che mostra: un menu aperto, o il fuoco, non si perdono perché altrove un numero è andato avanti.
 * @param {() => unknown} depends tutto ciò da cui dipende il disegno
 * @param {() => Child} draw
 * @param {() => void} [advance] ciò che cambia di continuo, sugli elementi che ci sono già
 * @returns {Slot}
 */
export function slot(depends, draw, advance) {
  const element = h('div');
  let known = '';
  return {
    element,
    update() {
      const now = JSON.stringify(depends());
      if (now !== known) {
        known = now;
        swap(element, draw());
      }
      advance?.();
    },
  };
}

/**
 * Un riquadro: d'avviso, o neutro per ciò che va bene o sta succedendo. Non è `notice` di parts.js perché la sua classe `info` è anche quella del riquadro con le informazioni di un file, e gli stili si mescolano.
 * @param {'warn' | 'info'} kind
 * @param {...Child} children
 */
export function note(kind, ...children) {
  const isBad = kind === 'warn';
  return h('div', { class: isBad ? 'notice warn' : 'notice' }, ...children);
}

/** Una barra che avanza. Finché non si sa quanto c'è da fare si muove e basta. */
export function meter(/** @type {string} */ label) {
  const fill = h('i', { class: 'files' });
  const element = h('div', { class: 'bar disk-meter', role: 'progressbar', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100 }, fill);
  return {
    element,
    set(/** @type {number} */ done, /** @type {number} */ total) {
      const part = total > 0 ? Math.min(100, (done / total) * 100) : null;
      element.toggleAttribute('data-waiting', part === null);
      if (part === null) return element.removeAttribute('aria-valuenow');
      element.setAttribute('aria-valuenow', String(Math.round(part)));
      fill.style.setProperty('--w', `${part.toFixed(1)}%`);
    },
  };
}

/** Un pulsante che chiede qualcosa al server: un rifiuto si legge in `problem`, dove si sta guardando. @param {HTMLElement} problem @param {string} label @param {() => Promise<unknown>} task @param {string} [kind] */
export const act = (problem, label, task, kind) => h('button', { type: 'button', class: kind, onclick: (/** @type {any} */ event) => void attempt(event.currentTarget, problem, task) }, label);

/** La guida si apre accanto: ciò che si stava guardando resta dov'è. @param {Parameters<typeof guide>[0]} chapter @param {string} [kind] */
export function guideLink(chapter, kind = 'button') {
  const href = guide(chapter);
  return h('a', { class: kind, href, target: '_blank', rel: 'noopener noreferrer' }, 'Apri la guida');
}

/** La password di chi amministra, chiesta di nuovo prima di ciò che non si può annullare: una pagina lasciata aperta non deve bastare. */
export const passwordField = (hint = 'Quella con cui entri in Mind.') =>
  field({ name: 'password', label: 'La tua password', hint, type: 'password', autocomplete: 'current-password', maxlength: 200, check: (value) => (value ? '' : 'Scrivi la tua password.') });

/** Una casella senza cui non si va avanti. @returns {import('../forms.js').Field} */
export function consentField(/** @type {string} */ label) {
  const problem = h('p', { class: 'problem', id: 'c-consent-errore', hidden: true });
  const box = toggle({ name: 'consent', label, onpick: () => tell(problem, '') });
  box.input.setAttribute('aria-describedby', problem.id);
  return {
    name: 'consent', input: box.input, element: h('div', { class: 'field' }, box.element, problem), value: null,
    problem: (text) => tell(problem, text),
    valid() {
      tell(problem, box.value ? '' : 'Prima di cancellare spunta questa casella.');
      return box.value;
    },
    focus: () => box.input.focus(),
  };
}

export const cancelButton = (/** @type {() => void} */ close) => h('button', { type: 'button', onclick: () => close() }, 'Annulla');

/**
 * Una domanda la cui risposta ridisegna la pagina: se il pulsante da cui si è partiti non c'è più, il fuoco va al titolo. Senza, con la tastiera si ricomincerebbe dall'inizio.
 * @template T
 * @param {() => Promise<T>} question
 * @returns {Promise<T>}
 */
export async function steady(question) {
  const from = document.activeElement;
  const answer = await question();
  if (from && !from.isConnected && document.activeElement === document.body) document.querySelector('h1')?.focus({ preventScroll: true });
  return answer;
}

/**
 * Chiede la password, e poi fa. Un rifiuto si legge nella finestra.
 * @param {{ title: string, body: Child[], submit: string, danger?: boolean, send: (password: string) => Promise<unknown> }} options
 * @returns {Promise<boolean>} vero se è stato fatto
 */
export async function prove({ title, body, submit, danger = false, send }) {
  const done = await steady(() => dialog(title, (close) => {
    const password = passwordField();
    return [form({
      fields: [password], submit, danger, class: 'group', actions: [cancelButton(close)],
      send: async () => {
        await send(password.value);
        close(true);
      },
    }, ...body, password.element)];
  }));
  return done === true;
}
