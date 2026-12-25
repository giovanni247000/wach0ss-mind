import { ApiError } from '../api.js';
import { iconButton } from '../controls.js';
import { h } from '../dom.js';
import { field } from '../forms.js';
import { length } from '../format.js';
import { icon } from '../icons.js';
import { strength, verdict } from './strength.js';

// I campi delle password: l'occhio per rileggerle, il giudizio su quella nuova, l'attesa dopo troppi tentativi.

/** @typedef {import('../forms.js').Field} Field */

/** L'occhio che mostra ciò che si è scritto. Si chiude da sé quando la pagina va dietro: chi torna può non essere da solo. */
function eye(/** @type {HTMLInputElement[]} */ inputs, /** @type {AbortSignal} */ signal) {
  const show = (/** @type {boolean} */ on) => {
    for (const input of inputs) input.type = on ? 'text' : 'password';
    button.replaceChildren(icon(on ? 'eye-off' : 'eye'));
    button.title = on ? 'Nascondi la password' : 'Mostra la password';
    button.setAttribute('aria-label', button.title);
  };
  const button = iconButton({ icon: 'eye', label: 'Mostra la password', onclick: () => show(inputs[0].type === 'password') });
  document.addEventListener('visibilitychange', () => document.hidden && show(false), { signal });
  return button;
}
/** Mette l'occhio dentro il primo dei campi. */
function watch(/** @type {Field[]} */ fields, /** @type {AbortSignal} */ signal) {
  const box = h('div', { class: 'secret' });
  fields[0].input.before(box);
  box.append(fields[0].input, eye(fields.map(({ input }) => input), signal));
}

/** Senza il controllo ortografico: quando si vede, certi browser manderebbero la password a un servizio che la corregge. */
const HIDDEN = { type: 'password', spellcheck: 'false', autocapitalize: 'none' };

/**
 * La password che si ha già.
 * @param {{ name: string, label: string, missing: string, signal: AbortSignal, autofocus?: boolean }} options `missing` è ciò che si dice se non la si scrive
 */
export function secret({ name, label, missing, signal, ...rest }) {
  const item = field({ name, label, ...HIDDEN, autocomplete: 'current-password', check: (value) => (value ? '' : missing), ...rest });
  watch([item], signal);
  return item;
}

/**
 * Una password nuova, scritta due volte. Quanto è robusta si legge mentre la si scrive.
 * @param {{ name: string, label: string, words: string[], signal: AbortSignal }} options `words`: le prime cose che proverebbe chi conosce la persona
 */
export function newPasswords({ name, label, words, signal }) {
  const says = h('span');
  const judgement = h('span', { class: 'strength', 'aria-live': 'polite' }, h('span', { class: 'strength-bar', 'aria-hidden': true }, h('i'), h('i'), h('i')), says);
  const first = field({
    name, label, hint: judgement, ...HIDDEN, autocomplete: 'new-password',
    oninput: () => {
      judge();
      compare();
    },
    check: (value) => (!value ? 'Scrivi la password nuova.' : { short: 'Almeno 8 caratteri.', long: 'Al massimo 200 caratteri.' }[/** @type {string} */ (strength(value))] ?? ''),
  });
  const second = field({
    name: 'repeat', label: 'Ripeti la password', ...HIDDEN, autocomplete: 'new-password', oninput: () => compare(),
    // Uscendo verso un pulsante lo dice il pulsante: una riga che compare in quel momento lo sposterebbe da sotto il mouse.
    onblur: (/** @type {FocusEvent} */ event) => /** @type {Element | null} */ (event.relatedTarget)?.tagName === 'INPUT' && compare(),
    check: (value) => (value === first.value ? '' : value ? DIFFERENT : 'Scrivila un\'altra volta.'),
  });
  watch([first, second], signal);

  function judge() {
    const { level, text } = verdict(first.value, words);
    judgement.dataset.level = level;
    says.textContent = text;
  }
  /** Finché si sta scrivendo la seconda, e fin lì è uguale, non c'è niente di sbagliato. */
  function compare() {
    const isWriting = document.activeElement === second.input && first.value.startsWith(second.value);
    second.problem(second.value && second.value !== first.value && !isWriting ? DIFFERENT : '');
  }
  judge();
  return { fields: [first, second], elements: [first.element, second.element], value: () => /** @type {string} */ (first.value) };
}
const DIFFERENT = 'Le due password sono diverse.';

/**
 * Esegue una richiesta che controlla una password o un codice. Dopo troppi tentativi il server fa aspettare: `line` dice quanto manca, e solo alla fine questa funzione rende,
 * così il pulsante che l'ha chiamata resta spento (vedi `once`).
 * @param {HTMLElement} line
 * @param {() => Promise<unknown>} task
 */
export async function patiently(line, task) {
  try {
    await task();
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== 'rate_limited') throw error;
    await countdown(line, Number(error.details['retry_after']) || 5);
  }
}
export const waitLine = () => h('p', { class: 'problem', hidden: true });

async function countdown(/** @type {HTMLElement} */ line, /** @type {number} */ seconds) {
  // Conta l'ora, non i giri: in una scheda che sta dietro il browser li rallenta.
  const end = Date.now() + seconds * 1000;
  const left = h('span', { class: 'clock' });
  // Chi ascolta sente l'avviso una volta, non ogni secondo.
  line.replaceChildren(h('span', { role: 'alert' }, 'Troppi tentativi.'), ' Puoi riprovare tra ', left);
  line.hidden = false;
  for (let rest = seconds; rest > 0 && line.isConnected; rest = (end - Date.now()) / 1000) {
    left.textContent = length(Math.ceil(rest));
    // Fino al secondo dopo, preciso: un attimo prima si leggerebbe due volte lo stesso, e poi se ne salterebbe uno.
    await new Promise((resolve) => setTimeout(resolve, (rest % 1 || 1) * 1000));
  }
  line.hidden = true;
}
