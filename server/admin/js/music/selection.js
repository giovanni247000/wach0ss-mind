import { iconButton, popup, textButton } from '../controls.js';
import { once } from '../dialogs.js';
import { h } from '../dom.js';
import { counted } from '../format.js';
import { grouped, trackCommands } from './menus.js';

// Che cosa si può fare con i brani scelti: la barra che compare mentre si sceglie, e il tasto destro su uno di loro.

/** @typedef {import('./table.js').Table} Table */

/** Il tasto destro su più brani scelti. */
export function chosenEntries(/** @type {import('./desk.js').Desk} */ desk, /** @type {Table} */ table) {
  const { next, queue, add, save } = trackCommands(desk, table.chosen);
  return grouped([{ label: 'Riproduci', icon: 'play', run: table.playChosen }, next, queue], [add, save], [table.canRemove && { label: 'Togli dalla playlist', icon: 'minus', run: table.removeChosen }]);
}

/** I pulsanti restano gli stessi mentre cambia ciò che è scelto: chi usa la tastiera non perde il segno. */
export function openSelection(/** @type {import('./desk.js').Desk} */ desk, /** @type {Table} */ table) {
  const title = h('p', { class: 'selection-title', role: 'status' });
  const isAll = () => table.isAll && table.chosen.length > 0 && table.chosen.length === table.field.items.length;
  const all = h('button', { type: 'button', class: 'quiet', onclick: () => {
    if (isAll()) table.choice.replace([]);
    else void once(all, table.pickAll);
  } }, 'Seleziona tutto');
  const commands = () => trackCommands(desk, table.chosen);
  const remove = textButton({ icon: 'minus', label: 'Togli', class: 'selection-danger', title: 'Togli dalla playlist', onclick: () => table.removeChosen() });
  const buttons = [
    textButton({ icon: 'play', label: 'Riproduci', title: 'Riproduci', onclick: () => table.playChosen() }),
    textButton({ icon: 'playlist', label: 'Aggiungi a playlist', title: 'Aggiungi a playlist', onclick: () => void commands().add.run() }),
    remove,
  ];
  const more = iconButton({ icon: 'more', label: 'Altro', 'aria-haspopup': 'menu', onclick: () => {
    const { next, queue, save } = commands();
    popup(more, [next, queue, '-', save], { label: 'Altro' });
  } });
  const element = h('div', { class: 'selection', role: 'toolbar', 'aria-label': 'Brani scelti', hidden: true }, iconButton({ icon: 'close', label: 'Fine', onclick: () => table.choice.end() }), title, all,
    h('div', { class: 'selection-commands' }, buttons, more));
  return {
    element,
    update() {
      const { choice, chosen } = table;
      // La barra copre ciò che ha sotto, e i suoi comandi si spengono: chi era su uno di loro non deve perdere il segno.
      const isCovering = choice.active && element.hidden && !!element.previousElementSibling?.contains(document.activeElement);
      const held = /** @type {HTMLButtonElement | null} */ (element.contains(document.activeElement) ? document.activeElement : null);
      element.hidden = !choice.active;
      element.parentElement?.toggleAttribute('data-picking', choice.active);
      // Riscriverlo uguale lo farebbe rileggere a chi non vede lo schermo.
      const text = chosen.length ? counted(chosen.length, 'brano scelto', 'brani scelti') : 'Scegli i brani';
      if (title.textContent !== text) title.textContent = text;
      all.textContent = isAll() ? 'Deseleziona' : 'Seleziona tutto';
      remove.hidden = !table.canRemove;
      for (const button of [...buttons, more]) button.disabled = !chosen.length;
      if (isCovering) all.focus();
      if (held && (element.hidden || held.hidden || held.disabled)) table.settle();
    },
  };
}
