import { api } from '../api.js';
import { PALETTE } from '../classes.js';
import { ask, dialog, toast } from '../dialogs.js';
import { h } from '../dom.js';
import { field, form } from '../forms.js';
import { avatar } from '../parts.js';

// Nome e colore con cui mi vedono le altre persone.

const LONGEST = 60;

/** I dodici colori proposti. Chi ne ha uno diverso, dato da chi amministra, lo tiene finché non ne sceglie un altro. */
const palette = (/** @type {string} */ value, /** @type {(color: string) => void} */ onpick) =>
  h('fieldset', { class: 'field' }, h('legend', {}, 'Colore'), h('div', { class: 'swatches' }, PALETTE.map(([hex, name]) => h('input', {
    type: 'radio', name: 'color', id: `c-color-${hex.slice(1)}`, class: 'swatch', style: { '--c': hex }, 'aria-label': name, title: name, value: hex, checked: hex === value, onchange: () => onpick(hex),
  }))));

export async function editProfile(/** @type {import('../parts.js').Context} */ context) {
  const { me } = context;
  const saved = { display_name: me.display_name, color: me.color.toUpperCase() };
  const wanted = { ...saved };
  const isChanged = () => wanted.display_name !== saved.display_name || wanted.color !== saved.color;
  const problem = () => (!wanted.display_name ? 'Scrivi come ti chiami.' : wanted.display_name.length > LONGEST ? `Troppo lungo: al massimo ${LONGEST} caratteri.` : '');

  const face = h('div', { class: 'face' });
  const name = field({
    name: 'display_name', label: 'Nome', placeholder: 'Il tuo nome', value: saved.display_name, autocomplete: 'name', autofocus: true, check: problem,
    oninput: (value) => {
      wanted.display_name = value.trim();
      // Vuoto non è un errore: si sta per scrivere.
      name.problem(wanted.display_name && problem());
      draw();
    },
  });
  const colors = palette(saved.color, (color) => {
    wanted.color = color;
    draw();
  });
  let save = h('button');
  function draw() {
    face.replaceChildren(avatar(wanted));
    save.disabled = !isChanged() || problem() !== '';
  }

  const done = await dialog('Modifica profilo', (close) => {
    const element = form({
      fields: [name], submit: 'Salva', actions: [h('button', { type: 'button', onclick: () => close() }, 'Annulla')],
      send: async () => {
        await api.patch('/me', wanted);
        await context.refresh();
        close(true);
      },
    }, face, name.element, colors, h('p', { class: 'hint' }, `Nome e colore li vedono le altre persone del server. Il nome utente, ${me.username}, lo può cambiare solo chi amministra.`));
    save = element.querySelector('.primary');
    draw();
    return [element];
  }, {
    class: 'slim', stays: 'page',
    leave: async () => !isChanged() || ask({ title: 'Scartare le modifiche?', confirm: 'Scarta le modifiche', danger: true, body: [h('p', {}, 'Nome e colore restano quelli di prima.')], run: async () => {} }),
  });
  if (done) toast('Profilo aggiornato');
}
