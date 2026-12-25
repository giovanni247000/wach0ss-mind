/** Mette in `list` questi elementi toccando solo ciò che è cambiato: chi ha il fuoco non lo perde. */
export function arrange(/** @type {Element} */ list, /** @type {Element[]} */ elements) {
  const kept = new Set(elements);
  for (const child of [...list.children]) if (!kept.has(child)) child.remove();
  elements.forEach((element, i) => {
    if (list.children[i] !== element) list.insertBefore(element, list.children[i] ?? null);
  });
}
