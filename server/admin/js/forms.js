import { ApiError } from './api.js';
import { ICONS, PALETTE } from './classes.js';
import { messageOf, once, problemLine, tell } from './dialogs.js';
import { h, nodes } from './dom.js';
import { glyph } from './icons.js';

// Campi e moduli. Ogni campo ha un'etichetta vera, una spiegazione e un posto per il suo errore.

/** @typedef {import('./dom.js').Child} Child */
/**
 * @typedef {{ name: string, element: HTMLElement, input: any, value: any, problem: (text: string) => void, valid: () => boolean, focus: () => void }} Field
 */

/**
 * Riga di testo, password, numero o menu (`input` già pronto).
 * @param {{ name: string, label: string, hint?: Child, check?: (value: string) => string, input?: any, oninput?: (value: string) => void, [attribute: string]: any }} options
 * @returns {Field}
 */
export function field({ name, label, hint, check, input, oninput, ...attributes }) {
  const id = `c-${name}`;
  const control = input ?? h('input', { type: 'text', ...attributes });
  control.id = id;
  const problem = h('p', { class: 'problem', id: `${id}-errore`, hidden: true });
  const show = (/** @type {string} */ text) => {
    tell(problem, text);
    if (text) control.setAttribute('aria-invalid', 'true');
    else control.removeAttribute('aria-invalid');
  };
  control.setAttribute('aria-describedby', `${hint ? `${id}-nota ` : ''}${id}-errore`);
  control.addEventListener('input', () => {
    show('');
    oninput?.(control.value);
  });
  return {
    name,
    input: control,
    element: h('div', { class: 'field' }, h('label', { for: id }, label), control, hint && h('p', { class: 'hint', id: `${id}-nota` }, hint), problem),
    get value() {
      return control.value;
    },
    set value(value) {
      control.value = value;
    },
    problem: show,
    valid() {
      const text = check?.(control.value) ?? '';
      show(text);
      return !text;
    },
    focus: () => control.focus(),
  };
}

/**
 * Menu a tendina.
 * @param {{ options: [string, string][], value?: string, [attribute: string]: any }} options
 */
export const menu = ({ options, value, ...attributes }) =>
  h('select', { ...attributes, value: value ?? options[0]?.[0] }, options.map(([key, text]) => h('option', { value: key }, text)));

/**
 * Due password uguali, con la possibilità di guardarle.
 * @param {{ name: string, label: string, hint: string }} options
 */
export function newPassword({ name, label, hint }) {
  const first = field({ name, label, hint, type: 'password', autocomplete: 'new-password', maxlength: 200, check: (value) => (value.length < 8 ? 'Almeno 8 caratteri.' : '') });
  const second = field({
    name: 'repeat', label: 'Ripeti la password', type: 'password', autocomplete: 'new-password', maxlength: 200,
    check: (value) => (value === first.value ? '' : 'Le due password sono diverse.'),
  });
  const reveal = toggle({
    name: 'reveal', label: 'Mostra le password',
    onpick: (on) => {
      for (const item of [first, second]) item.input.type = on ? 'text' : 'password';
    },
  });
  return { fields: [first, second], elements: [first.element, second.element, reveal.element], value: () => first.value };
}

/**
 * Una scelta tra poche, tutte visibili e spiegate.
 * @param {{ name: string, legend: string, hint?: Child, options: { value: string, label: string, about?: Child }[], value?: string, required?: string, onpick?: (value: string) => void }} options
 *   `required` è il messaggio se si parte senza una scelta e non se ne fa una
 * @returns {Field}
 */
export function choice({ name, legend, hint, options, value = '', required = '', onpick }) {
  const problem = h('p', { class: 'problem', hidden: true });
  let current = value;
  const inputs = options.map((option) => h('input', {
    type: 'radio', name, id: `c-${name}-${option.value}`, value: option.value, checked: option.value === value,
    onchange: () => {
      current = option.value;
      tell(problem, '');
      onpick?.(current);
    },
  }));
  return {
    name,
    input: inputs,
    element: h('fieldset', { class: 'field' }, h('legend', {}, legend), hint && h('p', { class: 'hint' }, hint),
      options.map((option, i) => h('label', { class: 'option' }, inputs[i], h('span', {}, option.label, option.about && h('span', { class: 'hint' }, option.about)))), problem),
    get value() {
      return current;
    },
    set value(next) {
      current = next;
      for (const input of inputs) input.checked = input.value === next;
    },
    problem: (text) => tell(problem, text),
    valid() {
      tell(problem, current ? '' : required);
      return !!current || !required;
    },
    focus: () => (inputs.find((input) => input.checked) ?? inputs[0]).focus(),
  };
}

/**
 * Sì o no.
 * @param {{ name: string, label: Child, about?: Child, value?: boolean, onpick?: (value: boolean) => void }} options
 */
export function toggle({ name, label, about, value = false, onpick }) {
  const input = h('input', { type: 'checkbox', id: `c-${name}`, checked: value, onchange: () => onpick?.(input.checked) });
  return { name, input, element: h('label', { class: 'option' }, input, h('span', {}, label, about && h('span', { class: 'hint' }, about))), get value() { return /** @type {boolean} */ (input.checked); } };
}

/** I colori proposti, più uno qualunque. */
export function colorField(/** @type {{ value: string, onpick: (color: string) => void }} */ { value, onpick }) {
  const current = value.toUpperCase();
  const other = !PALETTE.some(([hex]) => hex === current);
  const custom = h('input', { type: 'color', class: other ? 'chosen' : '', id: 'c-color-altro', 'aria-label': 'Un altro colore', title: 'Un altro colore', value: current.toLowerCase() });
  const swatches = PALETTE.map(([hex, name]) => h('input', {
    type: 'radio', name: 'color', id: `c-color-${hex.slice(1)}`, class: 'swatch', style: { '--c': hex }, 'aria-label': name, title: name, value: hex, checked: hex === current,
    onchange: () => {
      custom.className = '';
      onpick(hex);
    },
  }));
  custom.addEventListener('input', () => {
    for (const swatch of swatches) swatch.checked = false;
    custom.className = 'chosen';
    onpick(custom.value.toUpperCase());
  });
  return h('fieldset', { class: 'field' }, h('legend', {}, 'Colore'), h('div', { class: 'swatches' }, swatches, custom));
}

export function iconField(/** @type {{ value: string, onpick: (icon: string) => void }} */ { value, onpick }) {
  return h('fieldset', { class: 'field' }, h('legend', {}, 'Icona'), h('div', { class: 'icons' }, Object.entries(ICONS).map(([key, [, name]]) =>
    h('label', { class: 'icon', title: name }, h('input', { type: 'radio', name: 'icon', id: `c-icon-${key}`, 'aria-label': name, value: key, checked: key === value, onchange: () => onpick(key) }), glyph(key)))));
}

/** Controlla tutti i campi; il fuoco va sul primo sbagliato. */
export function valid(/** @type {Pick<Field, 'valid' | 'focus'>[]} */ fields) {
  const wrong = fields.filter((item) => !item.valid());
  wrong[0]?.focus();
  return wrong.length === 0;
}

/**
 * Scrive un rifiuto dove serve: accanto ai campi di cui parla, il resto in `problem`.
 * @param {unknown} error
 * @param {Field[]} fields
 * @param {HTMLElement} problem
 */
export function explain(error, fields, problem) {
  const messages = error instanceof ApiError ? { ...error.fields } : {};
  if (error instanceof ApiError && error.code === 'name_taken') {
    const name = fields.find((item) => item.name === 'username' || item.name === 'name');
    if (name) messages[name.name] = error.message;
  }
  const wrong = fields.filter((item) => messages[item.name]);
  for (const item of wrong) {
    item.problem(messages[item.name]);
    delete messages[item.name];
  }
  wrong[0]?.focus();
  tell(problem, wrong.length ? Object.values(messages).join(' ') : messageOf(error));
}

/**
 * Un modulo: controlla prima di mandare, mette gli errori accanto ai campi, non parte due volte.
 * Dopo troppi tentativi il pulsante conta i secondi che mancano.
 * @param {{ fields: Field[], submit: string, send: () => Promise<unknown>, actions?: Child[], class?: string, danger?: boolean }} options `danger`: non si può annullare
 * @param {...Child} children
 */
export function form({ fields, submit, send, actions = [], class: kind, danger = false }, ...children) {
  const problem = problemLine();
  const button = h('button', { class: danger ? 'danger' : 'primary' }, submit);
  return h('form', {
    novalidate: true, class: kind,
    onsubmit: (/** @type {Event} */ event) => {
      event.preventDefault();
      if (!valid(fields)) return;
      tell(problem, '');
      void once(button, async () => {
        try {
          await send();
        } catch (error) {
          explain(error, fields, problem);
          if (error instanceof ApiError && error.code === 'rate_limited') await countdown(button, submit, Number(error.details['retry_after']) || 5);
        }
      });
    },
  }, ...nodes(children), problem, h('div', { class: 'actions' }, button, ...actions));
}

async function countdown(/** @type {HTMLElement} */ button, /** @type {string} */ label, /** @type {number} */ seconds) {
  for (let left = Math.ceil(seconds); left > 0 && button.isConnected; left--) {
    button.textContent = left > 60 ? `Riprova tra ${Math.ceil(left / 60)} minuti` : `Riprova tra ${left} s`;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  button.textContent = label;
}

/**
 * Barra che compare quando c'è qualcosa da salvare e dice quanto. Si salva anche con Ctrl+S o ⌘S.
 * @param {{
 *   page: { signal: AbortSignal, guard: (count: () => number) => void }, fields?: () => Field[],
 *   changes: () => number, save: () => Promise<unknown>, reload: () => Promise<unknown>, undo: () => void,
 * }} options `changes` conta ciò che è diverso da quanto salvato; `save` rende `false` se alla fine non si è salvato
 */
export function saveBar({ page, fields = () => [], changes, save, reload, undo }) {
  let count = 0;
  /** Cresce a ogni modifica: dice se si è continuato a scrivere mentre il server rispondeva. */
  let touches = 0;
  const text = h('p', { 'aria-live': 'polite' });
  const problem = problemLine();
  const button = h('button', { type: 'button', class: 'primary', onclick: () => once(button, send) }, 'Salva');
  const cancel = h('button', {
    type: 'button',
    onclick: () => {
      show(0);
      undo();
    },
  }, 'Annulla modifiche');
  const element = h('div', { class: 'savebar', hidden: true }, h('div', {}, text, problem), h('div', { class: 'actions' }, button, cancel));

  function show(/** @type {number} */ next) {
    count = next;
    if (!count) tell(problem, '');
    text.textContent = count === 0 ? '' : count === 1 ? '1 modifica non salvata' : `${count} modifiche non salvate`;
    // La barra sparisce con il fuoco dentro: chi usa la tastiera riparte dal titolo.
    if (!count && element.contains(document.activeElement)) document.querySelector('h1')?.focus({ preventScroll: true });
    element.hidden = count === 0;
  }
  async function send() {
    tell(problem, '');
    if (!valid(fields())) return;
    const before = touches;
    try {
      if ((await save()) === false) return show(changes());
    } catch (error) {
      show(changes()); // una parte può essere già passata
      return explain(error, fields(), problem);
    }
    // Il server ripulisce i testi, per esempio due spazi di seguito: ciò che torna diverso da come si è scritto non è rimasto da salvare.
    show(touches === before ? 0 : changes());
    // Senza aspettare: chi continua a scrivere deve poter salvare di nuovo, anche con una rete lenta.
    void reload();
  }

  page.guard(() => count);
  document.addEventListener('keydown', (event) => {
    if (event.key.toLowerCase() !== 's' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
    event.preventDefault();
    if (count && !document.querySelector('dialog')) button.click();
  }, { signal: page.signal });
  return {
    element,
    /** Quante cose sono cambiate e non ancora salvate. */
    get count() {
      return count;
    },
    /** Da chiamare a ogni modifica. */
    update() {
      touches++;
      show(changes());
    },
  };
}
