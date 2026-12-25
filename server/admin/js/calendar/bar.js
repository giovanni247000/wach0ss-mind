import { iconButton, popup, segmented } from '../controls.js';
import { h, swap } from '../dom.js';
import { icon } from '../icons.js';
import { VIEWS } from './desk.js';
import { askDay } from './mini.js';

// I comandi accanto al titolo, che dice il periodo: oggi, avanti e indietro, la vista, la ricerca, un appuntamento nuovo. Si fanno una volta sola e poi si aggiornano, così il fuoco resta dov'è.

/** Come si chiama una pagina di ogni vista, per chi sfoglia. @type {Record<string, [before: string, after: string]>} */
const PAGES = {
  agenda: ['Mese prima', 'Mese dopo'], giorno: ['Giorno prima', 'Giorno dopo'], '3-giorni': ['3 giorni prima', '3 giorni dopo'], settimana: ['Settimana prima', 'Settimana dopo'], mese: ['Mese prima', 'Mese dopo'],
};

/** @param {import('./desk.js').Desk} desk */
export function openBar(desk) {
  const show = (/** @type {string} */ view) => desk.pick(desk.chosen().day, { view });
  const back = iconButton({ icon: 'left', label: '', onclick: () => desk.turnPage(-1) });
  const on = iconButton({ icon: 'right', label: '', onclick: () => desk.turnPage(1) });
  const turns = h('div', { class: 'cal-turns' }, h('button', { type: 'button', title: 'Torna a oggi, all\'ora di adesso (T)', onclick: desk.goToday }, 'Oggi'), back, on);
  const views = segmented({ label: 'Vista', options: VIEWS, value: desk.view().value, onpick: show });
  const inputs = /** @type {NodeListOf<HTMLInputElement>} */ (views.querySelectorAll('input'));
  VIEWS.forEach(({ label, key }, i) => inputs[i].parentElement?.setAttribute('title', `${label} (${key.toUpperCase()})`));
  // Dove non c'è posto per cinque pulsanti ce n'è uno con un menu.
  const menu = h('button', {
    type: 'button', class: 'cal-view-menu', 'aria-haspopup': 'menu', onclick: (/** @type {any} */ press) => popup(press.currentTarget, [
      ...VIEWS.map(({ value, label }) => ({ label, checked: desk.search() === null && value === desk.view().value, run: () => show(value) })),
      '-', { label: 'Vai a una data', icon: 'calendar', run: () => askDay(desk) },
    ], { label: 'Vista' }),
  });
  const search = iconButton({ icon: 'search', label: 'Cerca', title: 'Cerca negli appuntamenti (/)', onclick: () => (desk.search() === null ? desk.seek('') : desk.leaveSearch()) });
  const add = h('button', { type: 'button', class: 'with-icon primary cal-add', title: 'Nuovo appuntamento (N)', 'aria-label': 'Nuovo appuntamento', onclick: () => void desk.create() },
    icon('plus'), h('span', {}, 'Nuovo', h('span', { class: 'cal-long' }, ' appuntamento')));

  return {
    actions: [turns, views, menu, search, add],
    draw() {
      const isSearching = desk.search() !== null;
      const { value, label } = desk.view();
      turns.hidden = isSearching;
      [back, on].forEach((button, i) => {
        button.setAttribute('aria-label', PAGES[value][i]);
        button.title = `${PAGES[value][i]} (${'←→'[i]})`;
      });
      for (const input of inputs) input.checked = !isSearching && input.value === value;
      if (menu.dataset.view !== label) {
        menu.dataset.view = label;
        menu.setAttribute('aria-label', `Vista: ${label}`);
        swap(menu, h('span', {}, label), icon('down'));
      }
      search.setAttribute('aria-pressed', String(isSearching));
      add.hidden = !desk.canAdd();
    },
  };
}
