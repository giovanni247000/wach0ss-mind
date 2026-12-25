import { isTrack } from './action-menu.js';

// Chi c'è accanto al file che si guarda. L'elenco è di chi ha aperto l'anteprima, e può cambiare in ogni momento: per questo si chiede ogni volta.

/** @typedef {import('../archive.js').Item} Item */
/**
 * - `of`: i due file accanto a questo; se l'elenco sta finendo ne chiede altro
 * - `drop`: questo è stato eliminato, e l'elenco può non averlo ancora saputo
 * - `renew`: l'elenco può essersi allungato, anche se l'ultima volta era finito
 * @typedef {{ of: (item: Item) => { before: Item | undefined, after: Item | undefined }, drop: (item: Item) => void, renew: () => void }} Around
 */

/** Quando ne restano così pochi si chiede la pagina seguente. */
const NEAR = 5;
/** Quante volte si cerca un file aperto dal suo indirizzo: l'elenco può non essere ancora arrivato, o il file stare più avanti. */
const TRIES = 10;
const LATER = 500;

/**
 * @param {Pick<import('./viewer.js').Source, 'context' | 'list' | 'more'>} source
 * @param {() => void} changed conviene guardare di nuovo
 * @returns {Around}
 */
export function openAround({ context, list, more }, changed) {
  /** L'elenco com'era l'ultima volta che il file c'era dentro. @type {string[]} */
  let order = [];
  let tries = TRIES;
  let isAsking = false;
  /** Quanti file c'erano quando si è saputo che non ce ne sono altri. */
  let complete = -1;
  /** @type {WeakSet<Item>} */
  const dropped = new WeakSet();

  async function ask() {
    const { length } = list();
    if (isAsking || length === complete) return;
    isAsking = true;
    const isMore = await more();
    isAsking = false;
    if (isMore) changed();
    else complete = length;
  }

  return {
    of(item) {
      // I brani li suona il lettore, che ha la sua coda.
      const files = list().filter((file) => file.id === item.id || (!isTrack(context, file) && !dropped.has(file)));
      if (files.some(({ id }) => id === item.id)) order = files.map(({ id }) => id);
      // Un file uscito dall'elenco, per esempio perché l'ho spostato, ha ancora accanto chi c'era prima.
      const at = order.indexOf(item.id);
      const near = (/** @type {1 | -1} */ direction) => {
        for (let i = at + direction; at >= 0 && order[i]; i += direction) {
          const file = files.find(({ id }) => id === order[i]);
          if (file) return file;
        }
        return undefined;
      };
      if (at >= 0 && order.length - at <= NEAR) void ask();
      else if (at < 0 && tries > 0) {
        tries--;
        if (files.length) void ask();
        else setTimeout(changed, LATER);
      }
      return { before: near(-1), after: near(1) };
    },
    drop({ id }) {
      // Se si annulla torna nell'elenco come un oggetto nuovo.
      for (const file of list()) if (file.id === id) dropped.add(file);
    },
    renew() {
      complete = -1;
    },
  };
}
