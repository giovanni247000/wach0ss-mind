import { isTrack } from './action-menu.js';
import { openActions } from './actions.js';
import { hrefOf, requestOf } from './address.js';
import { openLibrary } from './library.js';
import { Reader, tracksAfter } from './reader.js';

// Ciò che le schermate dell'archivio hanno in comune: le cartelle, le azioni, gli elenchi già letti, come si apre un file.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('./address.js').View} View */
/** @typedef {import('./order.js').Order} Order */
/**
 * Una schermata.
 * - `element` è ciò che scorre, `bar` la riga che resta ferma sopra
 * - `show`: l'indirizzo è cambiato, ma si guarda ancora la stessa cosa (un filtro, le parole cercate)
 * - `items` e `more`: i file che l'anteprima può sfogliare partendo da `id`
 * - `find`: un file che si vede qui; `at` la voce che contiene un elemento; `focus` porta il fuoco su una voce; `current` è il file su cui ci si trova
 * - `isReady`: è arrivato tutto ciò che serve per ritrovarsi dove si era; `chosen`: i file scelti; `left`: dopo un'azione restano scelti solo questi
 * - `paint`: sono cambiati i segni sui file (chi aspetta il server, che cosa suona); `refresh` rilegge subito
 * - `mark`: ciò che serve per ritrovare tutto com'era
 * @typedef {{
 *   element: HTMLElement, bar?: HTMLElement, show: (view: View) => void, items: (id: string) => Item[], more: (id: string) => Promise<boolean>,
 *   find: (id: string) => Item | undefined, at: (target: Element) => import('./entries.js').Thing | undefined, focus: (id: string) => void, readonly current: Item | null,
 *   readonly isReady: boolean, readonly chosen: Item[], left: (ids: string[]) => void, paint: () => void, refresh: () => void, mark: () => Partial<import('./trail.js').Spot>, close: () => void,
 * }} Screen
 */
/** @typedef {ReturnType<typeof openDesk>} Desk */

/** Quanti elenchi si ritrovano già pieni tornando indietro. */
const KEPT = 12;
/** Per quanto, dopo un'azione, ciò che cambia si considera opera sua. */
const ECHO = 3000;

/**
 * @param {import('../parts.js').Page} page
 * @param {{
 *   screen: () => Screen | null, look: (item: Item) => void, info: (item: Item) => void, away: (folderIds: Set<string>) => void,
 *   go: (view: Partial<View> & { place: import('./address.js').Place }, options?: { replace?: boolean }) => void,
 * }} options `look` apre l'anteprima; `away`: queste cartelle non ci sono più
 */
export function openDesk(page, { screen, look, info, go, away }) {
  const { context, signal } = page;
  const library = openLibrary(page);
  /** @type {Set<string>} */
  const busy = new Set();
  /** I file dell'ultima azione, e quando è finita. @type {string[]} */
  let acted = [];
  let ended = -Infinity;
  /** @type {Map<string, Reader>} */
  const readers = new Map();
  context.player.on(() => screen()?.paint(), signal);

  /** @type {Set<() => void>} */
  const watchers = new Set();
  context.onrights(() => {
    // Gli elenchi visti prima potrebbero mostrare ciò che non si può più vedere; quello aperto si rilegge da sé.
    for (const [key, reader] of readers) if (!reader.onchange) readers.delete(key);
    for (const work of [...watchers]) work();
  }, signal);

  const actions = openActions({
    context, folders: () => library.folders,
    busy(ids, isBusy) {
      if (isBusy) acted = ids;
      for (const id of ids) busy[isBusy ? 'add' : 'delete'](id);
      screen()?.paint();
    },
    changed() {
      ended = performance.now();
      library.refresh();
      screen()?.refresh();
    },
    left(ids) {
      // Un'azione dal menu di un altro file non tocca quelli scelti.
      const now = screen();
      if (now?.chosen.some(({ id }) => acted.includes(id))) now.left(ids);
    },
    gone: away,
  });

  return {
    page, context, library, actions, busy, info, go,
    /** Avvisa quando cambiano persone, classi o permessi. */
    onrights(/** @type {() => void} */ work, /** @type {AbortSignal} */ gone) {
      watchers.add(work);
      gone.addEventListener('abort', () => watchers.delete(work), { once: true });
    },
    /** Ciò che cambia adesso l'ha voluto chi guarda, non un altro. */
    get isActing() {
      return performance.now() - ended < ECHO;
    },
    /** L'elenco di una richiesta. Quelli visti da poco si ritrovano com'erano, e intanto si rileggono. Lo stesso, a pagine piccole e grandi, è due elenchi: chi ne vuole sei righe non ne rilegge trecento. */
    reader(/** @type {string} */ path, /** @type {number} */ size) {
      const key = `${size} ${path}`;
      const reader = readers.get(key) ?? new Reader(path, size);
      readers.delete(key);
      readers.set(key, reader);
      for (const old of readers.keys()) if (readers.size > KEPT) readers.delete(old);
      return reader;
    },
    /** Un brano suona, insieme agli altri audio dell'elenco; tutto il resto si guarda. */
    open(/** @type {Item} */ item, /** @type {{ view: View, order: Order, items: Item[], hasMore: boolean }} */ { view, order, items, hasMore }) {
      if (!isTrack(context, item)) return look(item);
      const tracks = items.filter((one) => isTrack(context, one));
      const known = new Set(tracks.map(({ id }) => id));
      context.player.press({
        origin: hrefOf({ ...view, seen: null }).slice(2), tracks,
        more: hasMore ? (gone) => tracksAfter(requestOf({ ...view, kinds: ['audio'] }, order), known, gone) : undefined,
      }, tracks.indexOf(item));
    },
    /** I file da sfogliare nell'anteprima: quelli che suonano non ci sono. */
    viewable: (/** @type {Item[]} */ items) => items.filter((item) => !isTrack(context, item)),
  };
}
