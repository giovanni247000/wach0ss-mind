// La settimana com'è per chi guarda. Le ripetizioni invece cominciano sempre di lunedì, dovunque ci si trovi (docs/RICORRENZE.md).

/** Da che giorno comincia, e quali sono di riposo; la domenica è 0. @typedef {{ first: number, weekend: Set<number> }} Week */

/** @returns {Week} */
export function ownWeek(/** @type {string | undefined} */ language = navigator.language) {
  try {
    /** @type {any} */
    const locale = new Intl.Locale(/** @type {string} */ (language));
    const known = locale.getWeekInfo?.() ?? locale.weekInfo;
    if (known) return { first: known.firstDay % 7, weekend: new Set(known.weekend.map((/** @type {number} */ day) => day % 7)) };
  } catch {
    // Una lingua che il browser non riconosce: vale la settimana di qui.
  }
  return { first: 1, weekend: new Set([6, 0]) };
}
