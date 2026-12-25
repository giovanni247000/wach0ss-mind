/** Vicino a un bordo ciò che contiene l'elenco scorre: a quanti punti si comincia, e di quanti si va al più per ogni fotogramma. */
const EDGE = 48;
const STEP = 14;

/** Ciò che scorre intorno a un elenco: una parte della pagina, o la pagina intera. */
function scrollerOf(/** @type {HTMLElement} */ list) {
  for (let at = list.parentElement; at && at !== document.body; at = at.parentElement) if (at.scrollHeight > at.clientHeight && /auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
  return document.documentElement;
}

/**
 * Rende ordinabile un elenco: si trascina la maniglia (`.grip`), oppure la si raggiunge con Tab e si usano le frecce.
 * @param {HTMLElement} list ogni figlio ha `data-id` e contiene una maniglia
 * @param {(ids: string[], moved: HTMLElement, changed: boolean) => void} onorder chiamata a ogni spostamento finito; `changed` è falso se si è lasciato tutto dov'era
 */
export function sortable(list, onorder) {
  const order = () => [...list.children].map((item) => /** @type {HTMLElement} */ (item).dataset['id'] ?? '');
  const itemOf = (/** @type {Event} */ event) => {
    const grip = /** @type {Element} */ (event.target).closest('.grip');
    return grip && list.contains(grip) ? { grip: /** @type {HTMLElement} */ (grip), item: /** @type {HTMLElement} */ (grip.closest('[data-id]')) } : null;
  };
  // Si sposta sempre il vicino, mai l'elemento: toglierlo dalla pagina farebbe perdere la presa del puntatore e il fuoco della tastiera.
  const up = (/** @type {Element} */ item) => item.previousElementSibling && item.after(item.previousElementSibling);
  const down = (/** @type {Element} */ item) => item.nextElementSibling && item.before(item.nextElementSibling);

  list.addEventListener('keydown', (event) => {
    const held = itemOf(event);
    if (!held || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    event.preventDefault();
    const before = order().join();
    if (event.key === 'ArrowUp') up(held.item);
    else down(held.item);
    if (order().join() !== before) onorder(order(), held.item, true);
  });

  list.addEventListener('pointerdown', (event) => {
    const held = itemOf(event);
    if (!held || event.button !== 0) return;
    const { grip, item } = held;
    const before = order();
    const middle = (/** @type {Element} */ element) => {
      const box = element.getBoundingClientRect();
      return box.top + box.height / 2;
    };
    const over = new AbortController();
    const scroller = scrollerOf(list);
    let frame = 0;
    /** La riga va dov'è il puntatore, anche se ha corso; e finché sta vicino a un bordo, l'elenco scorre. */
    const follow = (/** @type {number} */ clientY) => {
      cancelAnimationFrame(frame);
      for (let steps = list.children.length; steps > 0; steps--) {
        const [previous, next] = [item.previousElementSibling, item.nextElementSibling];
        if (previous && clientY < middle(previous)) up(item);
        else if (next && clientY > middle(next)) down(item);
        else break;
      }
      const { top, bottom } = scroller.getBoundingClientRect();
      const by = Math.min(0, clientY - Math.max(0, top) - EDGE) + Math.max(0, clientY - Math.min(innerHeight, bottom) + EDGE);
      if (!by) return;
      frame = requestAnimationFrame(() => {
        const before = scroller.scrollTop;
        scroller.scrollTop += Math.max(-STEP, Math.min(STEP, by / 4));
        if (scroller.scrollTop !== before) follow(clientY);
      });
    };
    grip.setPointerCapture(event.pointerId);
    list.classList.add('sorting');
    item.classList.add('moving');
    grip.addEventListener('pointermove', ({ clientY }) => follow(clientY), { signal: over.signal });
    const finish = (/** @type {boolean} */ keep) => {
      cancelAnimationFrame(frame);
      over.abort();
      list.classList.remove('sorting');
      item.classList.remove('moving');
      if (!keep) for (const id of before) list.append(/** @type {Node} */ ([...list.children].find((child) => /** @type {HTMLElement} */ (child).dataset['id'] === id)));
      onorder(order(), item, order().join() !== before.join());
    };
    grip.addEventListener('pointerup', () => finish(true), { signal: over.signal });
    grip.addEventListener('pointercancel', () => finish(false), { signal: over.signal });
  });
}
