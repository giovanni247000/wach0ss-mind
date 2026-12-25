import { api } from '../api.js';
import { dialog } from '../dialogs.js';
import { h } from '../dom.js';
import { field, form } from '../forms.js';
import { splitName, typedName } from '../names.js';
import { suggestedName } from './action-names.js';

// Cambiare nome a un file. Il nome è uno solo e lo vedono tutti; l'estensione resta fuori dal campo, perché non cambia mai da sola.

/** Vero se il nome è cambiato. */
export async function rename(/** @type {import('../parts.js').Context} */ context, /** @type {import('../archive.js').Item} */ item) {
  const { stem, ext } = splitName(item.name);
  const done = await dialog('Rinomina', (close) => {
    const name = field({
      name: 'name', label: 'Nome', value: stem, maxlength: 200, autocomplete: 'off', spellcheck: 'false', autofocus: true, hint: 'Il nome cambia per tutti quelli che vedono il file.',
      check: (value) => (typedName(value, ext) ? '' : 'Scrivi un nome.'), oninput: () => propose(),
    });
    if (ext) {
      const row = h('div', { class: 'name-row' });
      name.input.replaceWith(row);
      row.append(name.input, h('span', { class: 'name-ext' }, `.${ext}`));
    }
    // Il nome che darebbe la classe principale: chi ha rinominato a mano può tornarci.
    const proposal = h('p', { class: 'hint' });
    const propose = () => {
      const typed = typedName(name.value, ext) || item.name;
      const named = suggestedName(context, { ...item, name: typed }, item.class_ids[0]);
      proposal.hidden = !named || named === typed;
      proposal.replaceChildren(`Con il modello di ${context.classes.find(({ id }) => id === item.class_ids[0])?.name}: “${named}” `, h('button', {
        type: 'button', class: 'quiet', onclick: () => {
          name.value = splitName(named).stem;
          propose();
          name.focus();
        },
      }, 'Usa questo nome'));
    };
    propose();
    return [form({
      fields: [name], submit: 'Salva', actions: [h('button', { type: 'button', onclick: () => close() }, 'Annulla')],
      send: async () => {
        const wanted = typedName(name.value, ext);
        if (wanted === item.name) return close();
        await api.patch(`/files/${item.id}`, { name: wanted });
        close(true);
      },
    }, name.element, proposal)];
  });
  return done === true;
}
