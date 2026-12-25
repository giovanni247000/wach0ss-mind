import { textButton } from '../controls.js';
import { messageOf, once } from '../dialogs.js';
import { h, nodes } from '../dom.js';
import { bytes } from '../format.js';
import { icon } from '../icons.js';
import { contentLink } from '../links.js';
import { thumb } from '../thumbs.js';
import { download } from './action-download.js';

// Ciò che si vede al posto di un file che il browser non sa mostrare, che si aspetta, o che non arriva.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('../dom.js').Child} Child */
/**
 * Un file da mostrare nell'anteprima.
 * - `color`: quello della classe principale; `signal` scatta passando oltre
 * - `isFirst`: è quello con cui si è aperta l'anteprima, e se è un video parte da solo
 * - `places`: dove si era arrivati nei video e negli audio già aperti
 * - `bare`: nasconde i comandi, o li fa tornare; `step` passa al file accanto
 * @typedef {{
 *   context: import('../parts.js').Context, item: Item, color: string | undefined, signal: AbortSignal, isFirst: boolean, places: Map<string, number>, bare: () => void, step: (direction: 1 | -1) => void,
 * }} Subject
 */
/** Il suo contenuto. `key` riceve i tasti e dice se era per lui; `tools` sono i comandi in più, da mettere nella barra. @typedef {{ element: HTMLElement, key?: (key: string) => boolean, tools?: HTMLElement[] }} Content */

export const UNKNOWN = 'Il browser non sa mostrare questo tipo di file. Scaricalo per aprirlo con un programma.';
export const UNREADABLE = 'Il browser non riesce a leggere questo formato. Scaricalo per aprirlo con un programma.';

/** Il secondo clic di un doppio clic (`detail` è 2) non ne scarica un'altra copia: `once` non basta, perché l'indirizzo arriva prima. */
export const saveButton = (/** @type {Item} */ item, kind = 'primary') =>
  textButton({ icon: 'download', label: 'Scarica', class: kind, onclick: (/** @type {any} */ event) => event.detail > 1 || once(event.currentTarget, () => download({ files: [item] })) });

/** Un file che qui non si vede: la miniatura grande, che cos'è, e come portarlo via. @param {Pick<Subject, 'item' | 'color'>} subject @param {string} text @param {...Child} actions altri comandi */
export const card = ({ item, color }, text, ...actions) => h('div', { class: 'viewer-card' }, thumb(item, { size: 'large', color }), h('p', { class: 'viewer-card-name' }, item.name), h('p', { class: 'number' }, bytes(item.size)),
  h('p', { class: 'hint' }, text), h('div', { class: 'actions' }, ...actions, saveButton(item, actions.length ? '' : 'primary')));

/** Qualcosa non è andato, e che cosa si può fare: riprovare, o almeno scaricare il file. */
export const trouble = (/** @type {string} */ title, /** @type {string} */ reason, /** @type {Child} */ action) =>
  h('div', { class: 'viewer-card', role: 'alert' }, h('p', { class: 'viewer-card-name' }, title), h('p', { class: 'hint' }, reason), h('div', { class: 'actions' }, action));
export const retryButton = (/** @type {() => void} */ retry) => h('button', { type: 'button', class: 'primary', onclick: retry }, 'Riprova');

/** Ciò che il browser apre da sé in un'altra scheda: gli stessi tipi che permette il server. */
const SHOWN = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif']);
/**
 * L'indirizzo con cui mostrare un contenuto, e il comando che lo apre in un'altra scheda: un collegamento vero, che si può anche aprire con il tasto di mezzo. Si accende quando si sa dove porta.
 * @param {Item} item
 */
export function shownAt({ id, mime }) {
  const link = SHOWN.has(mime) && h('a', { class: 'button icon-button', id: 'viewer-external', target: '_blank', rel: 'noopener', 'aria-label': 'Apri in un\'altra scheda', title: 'Apri in un\'altra scheda' }, icon('external'));
  return {
    /** @type {HTMLElement[]} */
    tools: link ? [link] : [],
    async address() {
      const url = await contentLink(id, { inline: true });
      if (link) link.setAttribute('href', url);
      return url;
    },
  };
}

/** Un comando che adesso non serve si vede spento, ma resta dov'è: chi usa la tastiera non perde il posto. */
export const bar = (/** @type {Element} */ button, /** @type {boolean} */ isBarred) => (isBarred ? button.setAttribute('aria-disabled', 'true') : button.removeAttribute('aria-disabled'));

/** Si sta aspettando: si vede solo se l'attesa si nota. */
export const spinner = (text = 'Caricamento') => h('div', { class: 'viewer-wait', role: 'status' }, h('span', { class: 'viewer-spinner', 'aria-hidden': true }), h('p', {}, text));

/** Cambia ciò che si vede. Se il fuoco era su un comando che sparisce resta lì, e non torna in cima alla pagina. */
export function put(/** @type {HTMLElement} */ element, /** @type {Child[]} */ ...children) {
  const hadFocus = element.contains(document.activeElement);
  element.replaceChildren(...nodes(children));
  if (hadFocus && !element.contains(document.activeElement)) element.focus({ preventScroll: true });
}

/** Riempie `element` con ciò che rende `read`; se non arriva, il motivo e «Riprova». */
export async function fill(/** @type {HTMLElement} */ element, /** @type {AbortSignal} */ signal, /** @type {() => Promise<Child>} */ read) {
  put(element, spinner());
  try {
    const content = await read();
    if (!signal.aborted) put(element, content);
  } catch (error) {
    if (!signal.aborted) put(element, trouble('Il file non è arrivato', messageOf(error), retryButton(() => void fill(element, signal, read))));
  }
}
