import { h } from '../dom.js';

// Un riquadro accanto a ciò che si è premuto: non lo copre, e il calendario resta in vista. Si chiude con Esc, premendo fuori, o aprendo altro.

const GAP = 8;
const EDGE = 12;
/** Ciò che fuori dal riquadro continua a rispondere. Ogni altro punto lo manda via e basta: non deve nascere un appuntamento perché se ne è chiuso uno. */
const LIVE = 'a, button, input, select, textarea, label, summary, [role="button"]';
/** Ciò che sta sopra il riquadro senza esserne parte. */
const ABOVE = 'dialog, .popup, #messaggi';
const FOCUSABLE = 'a[href], button:not([disabled])';

/** @typedef {{ left: number, right: number, top: number, width: number }} Box */

/**
 * @param {{ title: string, content: Node[], box: () => Box, ondismiss: () => void }} options `box` è dove sta ciò che si è premuto; `ondismiss` quando lo manda via chi guarda
 */
export function openPanel({ title, content, box, ondismiss }) {
  const end = new AbortController();
  const { signal } = end;
  const element = h('div', {
    class: 'event-panel', role: 'dialog', 'aria-labelledby': 'appuntamento', tabindex: -1,
    onkeydown: (/** @type {KeyboardEvent} */ event) => {
      if (event.key !== 'Tab') return;
      // Il riquadro sta in fondo alla pagina: uscendone con Tab ci si ritroverebbe lontano da dove si era.
      const all = [...element.querySelectorAll(FOCUSABLE)].filter((item) => !item.closest('[hidden]'));
      const next = event.shiftKey ? [element, all[0]].includes(document.activeElement) && all.at(-1) : all.at(-1) === document.activeElement && all[0];
      if (!next) return;
      event.preventDefault();
      next.focus();
    },
  }, h('h2', { id: 'appuntamento' }, title), ...content);

  const isOutside = (/** @type {Event} */ event) => {
    const target = /** @type {Element} */ (event.target);
    return !element.contains(target) && !target.closest?.(ABOVE);
  };
  /** Dove si era quando si è premuto fuori; `null` se si è premuto dentro. @type {string | null} */
  let pressed = null;
  /** Se quella pressione serve solo a mandare via il riquadro. */
  let isSpent = false;
  addEventListener('pointerdown', (event) => {
    pressed = isOutside(event) ? location.hash : null;
    isSpent = pressed !== null && !(/** @type {Element} */ (event.target).closest(LIVE));
    if (isSpent) event.stopImmediatePropagation();
  }, { capture: true, signal });
  addEventListener('click', (event) => {
    if (!isSpent || !event.detail || !isOutside(event)) return; // `detail` è zero se il clic viene da un tasto
    event.stopImmediatePropagation();
    event.preventDefault();
    ondismiss();
  }, { capture: true, signal });
  // Dopo tutti gli altri: chi ha aperto un altro appuntamento ha già cambiato l'indirizzo, e a questo riquadro pensa la pagina.
  addEventListener('click', (event) => {
    if (event.detail < 2 && pressed === location.hash && isOutside(event)) ondismiss();
  }, { signal });
  addEventListener('contextmenu', (event) => void (isOutside(event) && ondismiss()), { signal });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog, .popup')) return;
    event.preventDefault();
    ondismiss();
  }, { signal });

  /** Accanto, dalla parte dove c'è posto; se è una riga lunga, sopra la sua parte destra: ciò che dice sta a sinistra. */
  function place() {
    const [at, { width, height }] = [box(), element.getBoundingClientRect()];
    const [after, before] = [at.right + GAP, at.left - GAP - width];
    const isWide = at.width > innerWidth * .4;
    const left = isWide ? at.right - width - EDGE : after + width <= innerWidth - EDGE ? after : before;
    element.style.setProperty('--x', `${Math.round(Math.max(EDGE, Math.min(left, innerWidth - EDGE - width)))}px`);
    element.style.setProperty('--y', `${Math.round(Math.max(EDGE, Math.min(at.top, innerHeight - EDGE - height)))}px`);
  }
  addEventListener('resize', place, { signal });
  document.body.append(element);
  place();
  element.focus({ preventScroll: true });
  return {
    place,
    close() {
      end.abort();
      element.remove();
    },
  };
}
