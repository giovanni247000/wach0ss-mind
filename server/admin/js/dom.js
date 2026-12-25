// Elementi della pagina. Ciò che scrivono le persone entra sempre come testo: qui non c'è, e non deve esserci, un modo di inserire HTML.

/** @typedef {Node | string | number | null | undefined | false} Leaf */
/** Elementi, testi ed elenchi di elementi; ciò che è nullo o falso si salta. @typedef {Leaf | (Leaf | Leaf[])[]} Child */

const PROPERTIES = new Set(['checked', 'disabled', 'hidden', 'readOnly', 'tabIndex']);

/**
 * Crea un elemento: `h('button', { class: 'primary', onclick: save }, 'Salva')`.
 * @param {string} tag
 * @param {Record<string, any>} [props] attributi, `class`, `style` (solo variabili CSS), eventi `on…`; `null` e `undefined` si ignorano
 * @param {...Child} children
 * @returns {any}
 */
export function h(tag, props = {}, ...children) {
  /** @type {any} */
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || key === 'value') continue;
    if (key === 'class') element.className = value;
    else if (key === 'style') for (const [name, text] of Object.entries(value)) element.style.setProperty(name, text);
    else if (typeof value === 'function') element.addEventListener(key.slice(2), value);
    else if (PROPERTIES.has(key)) element[key] = value;
    else if (key.startsWith('aria-') || typeof value !== 'boolean') element.setAttribute(key, String(value));
    else if (value) element.setAttribute(key, '');
  }
  element.append(...nodes(children));
  // Per ultimo: il valore di un menu vale solo quando le voci ci sono già.
  if (props['value'] !== undefined && props['value'] !== null) element.value = props['value'];
  return element;
}

/** @returns {(Node | string)[]} */
export const nodes = (/** @type {Child[]} */ children) =>
  /** @type {any[]} */ (children).flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false).map((child) => (typeof child === 'number' ? String(child) : child));

/**
 * Sostituisce il contenuto senza far perdere il segno a chi usa la tastiera: il fuoco torna sull'elemento con lo stesso id o con le stesse parole,
 * e se non c'è più sul titolo della pagina. Le tabelle restano dove erano.
 * @param {Element} container
 * @param {...Child} children
 */
export function swap(container, ...children) {
  const active = /** @type {HTMLInputElement | null} */ (document.activeElement);
  const focused = active !== null && container.contains(active);
  const { selectionStart: from, selectionEnd: to } = active ?? {};
  const scrolled = container.querySelector('.scroller');
  const at = scrolled && [scrolled.scrollLeft, scrolled.scrollTop];
  container.replaceChildren(...nodes(children));
  const scroller = container.querySelector('.scroller');
  if (at && scroller) [scroller.scrollLeft, scroller.scrollTop] = at;
  if (!focused) return;
  const isSame = (/** @type {Element} */ other) => other.textContent === active.textContent && other.getAttribute('aria-label') === active.getAttribute('aria-label');
  const again = (active.id && document.getElementById(active.id)) || [...container.querySelectorAll(active.tagName)].find(isSame);
  /** @type {HTMLElement | null} */ (again || document.querySelector('h1'))?.focus({ preventScroll: true });
  // Chi salva mentre scrive (⌘S) continua da dov'era.
  if (typeof from === 'number' && /** @type {HTMLInputElement | undefined} */ (again)?.type === active.type) Object.assign(again, { selectionStart: from, selectionEnd: to });
}

/** Esegue al massimo una volta ogni `wait()` millisecondi, comprendendo le richieste arrivate nel frattempo. */
export function throttle(/** @type {() => void} */ work, /** @type {() => number} */ wait) {
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;
  return () => {
    timer ??= setTimeout(() => {
      timer = null;
      work();
    }, wait());
  };
}
