import { iconButton, popup, textButton } from '../controls.js';
import { once } from '../dialogs.js';
import { h } from '../dom.js';
import { counted } from '../format.js';
import { canPurge } from './action-menu.js';

// Che cosa si può fare con i file scelti: la barra che compare mentre si sceglie, e il tasto destro su uno di loro.

/** @typedef {import('../archive.js').Item} Item */
/** Un comando su tutti gli scelti: spento, se per nessuno di loro si può, dice perché. @typedef {{ label: string, icon: string, run: (event?: any) => unknown, danger?: boolean, barred?: string }} Command */

/** @returns {{ main: Command[], more: Command[] }} `more` è ciò che nella barra sta dentro «Altro» */
function commandsOf(/** @type {import('./desk.js').Desk} */ { context, actions }, /** @type {import('./address.js').View} */ view, /** @type {Item[]} */ items) {
  const none = items.length ? '' : 'Prima scegli qualche file';
  /** Perché un comando è spento: non c'è nulla di scelto, o per nessuno degli scelti si può. */
  const unless = (/** @type {(item: Item) => boolean} */ isAllowed, /** @type {string} */ reason) => none || (items.some(isAllowed) ? '' : reason);
  if (view.place === 'trash') {
    return { main: [
      { label: 'Ripristina', icon: 'restore', run: () => actions.restore(items), barred: none },
      { label: 'Elimina per sempre', icon: 'trash', danger: true, run: () => actions.purge(items), barred: unless((item) => canPurge(context, item), 'Può farlo solo chi possiede i file, o chi amministra') },
    ], more: [] };
  }
  return {
    main: [
      { label: 'Sposta', icon: 'move', run: () => actions.move(items), barred: none },
      // In Da classificare le classi stanno già lì accanto.
      ...(view.place === 'unclassified' ? [] : [{ label: 'Classi', icon: 'tag', run: () => actions.classify(items), barred: unless(({ can }) => can.edit, 'Non puoi cambiare le classi di questi file') }]),
      { label: 'Scarica', icon: 'download', run: () => actions.download(items), barred: none },
      { label: 'Elimina', icon: 'trash', danger: true, run: () => actions.trash(items), barred: unless(({ can }) => can.delete, 'Non puoi eliminare questi file') },
    ],
    more: items.some(({ placed }) => placed) ? [{ label: view.place === 'folder' && view.id ? 'Togli da questa cartella' : 'Rimetti in Da sistemare', icon: 'inbox', run: () => actions.unplace(items) }] : [],
  };
}

/** Le voci del tasto destro su un file già scelto, insieme agli altri. @returns {import('./actions.js').Entries} */
export function chosenEntries(/** @type {Parameters<typeof commandsOf>} */ ...args) {
  const { main, more } = commandsOf(...args);
  const entry = (/** @type {Command} */ { label, icon, run, danger, barred }) => ({ label, icon, danger, disabled: barred, run: () => run() });
  const last = main.filter(({ danger }) => danger);
  return [...[...main.filter(({ danger }) => !danger), ...more].map(entry), '-', ...last.map(entry)];
}

/**
 * La barra della scelta. I pulsanti restano gli stessi mentre cambia ciò che è scelto: chi usa la tastiera non perde il segno.
 * @param {import('./desk.js').Desk} desk
 * @param {{ view: () => import('./address.js').View, listing: () => import('./listing.js').Listing }} options
 */
export function openSelectionBar(desk, { view, listing }) {
  const title = h('p', { class: 'selection-title', role: 'status' });
  const all = h('button', { type: 'button', class: 'quiet', onclick: () => {
    const { choice, entries } = listing();
    if (isAll()) choice.replace([]);
    else if (entries.items.length) void once(all, listing().pickAll);
  } }, 'Seleziona tutto');
  const end = view().place !== 'unclassified' && iconButton({ icon: 'close', label: 'Fine', onclick: () => listing().choice.end() });
  const isAll = () => listing().isAll && listing().chosen.length > 0 && listing().chosen.length === listing().entries.items.length;
  const now = () => commandsOf(desk, view(), listing().chosen);
  /** @type {Map<string, any>} */
  const buttons = new Map(commandsOf(desk, view(), []).main.map(({ label, icon, danger }) =>
    [label, textButton({ icon, label, class: danger ? 'selection-danger' : '', onclick: (/** @type {MouseEvent} */ { detail }) => detail > 1 || void now().main.find((command) => command.label === label)?.run() })]));
  const more = iconButton({ icon: 'more', label: 'Altro', 'aria-haspopup': 'menu', onclick: () => popup(more, now().more, { label: 'Altro' }) });
  const element = h('div', { class: 'selection', role: 'toolbar', 'aria-label': 'File scelti', hidden: true }, end, title, all, h('div', { class: 'selection-commands' }, ...buttons.values(), more));
  return {
    element,
    update() {
      const { choice, chosen, entries } = listing();
      const { main, more: rest } = now();
      // La barra copre i filtri, e i suoi comandi si spengono: chi era su uno di loro non deve perdere il segno.
      const isCovering = choice.active && element.hidden && !!element.previousElementSibling?.contains(document.activeElement);
      const held = /** @type {HTMLButtonElement | null} */ (element.contains(document.activeElement) ? document.activeElement : null);
      element.hidden = !choice.active;
      // Riscriverlo uguale lo farebbe rileggere a chi non vede lo schermo.
      const text = chosen.length ? counted(chosen.length, 'file scelto', 'file scelti') : 'Scegli i file';
      if (title.textContent !== text) title.textContent = text;
      all.textContent = isAll() ? 'Deseleziona' : 'Seleziona tutto';
      all.disabled = !entries.items.length;
      for (const { label, barred } of main) {
        const button = buttons.get(label);
        button.disabled = !!barred;
        button.title = barred || label;
      }
      more.hidden = !rest.length;
      if (isCovering) all.focus();
      if (held && (element.hidden || held.hidden || held.disabled)) listing().settle();
    },
  };
}
