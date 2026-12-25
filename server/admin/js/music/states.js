import { h } from '../dom.js';

// Ciò che si legge al posto di un elenco, o sotto.

/** Che cosa dire quando non c'è nulla, e che cosa si può fare. @typedef {{ title: string, text?: string, action?: { label: string, run: () => unknown } }} Blank */

export const blank = (/** @type {Blank} */ { title, text, action }) =>
  h('div', { class: 'blank' }, h('h2', {}, title), text && h('p', { class: 'hint' }, text), action && h('button', { type: 'button', onclick: () => void action.run() }, action.label));

/**
 * Riscrive una zona solo se deve dire altro: chi sta per premere «Riprova» non perde il pulsante.
 * @param {HTMLElement} place @param {string} text ciò che la distingue; vuoto se non c'è nulla da dire @param {() => Node} content
 */
export function say(place, text, content) {
  if (place.dataset['says'] === text) return;
  place.dataset['says'] = text;
  const isHeld = place.contains(document.activeElement);
  place.replaceChildren(...(text ? [content()] : []));
  if (isHeld) document.querySelector('h1')?.focus({ preventScroll: true });
}
