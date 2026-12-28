import { idsOf, usable } from '../archive.js';
import { classPicker } from '../controls.js';
import { h, swap } from '../dom.js';

// Le classi di ciò che si carica: ce ne vuole sempre almeno una, perché decide chi lo vedrà.

/** @typedef {import('../parts.js').Context} Context */

export const NEEDS_CLASS = 'Scegli almeno una classe: decide chi vede ciò che carichi.';

/** Perché chi guarda non può aggiungere file. @returns {(Node | string)[]} */
export const noClassReason = (/** @type {Context} */ { me }) => (me.role === 'admin'
  ? ['Prima di aggiungere file crea una classe, in ', h('a', { href: '#/classi/nuova' }, 'Amministrazione'), '.'] : ['Chi amministra il server non ti ha ancora dato una classe in cui aggiungere.']);

/**
 * Le classi già messe: la prima lista di cui si può usare tutto. Una che non si può usare esclude la lista intera: se fosse la personale, con le altre da sole il file lo vedrebbero tutti.
 * Nessuna si propone da sola: le liste sono quella della pagina da cui si parte e quella della cartella.
 * @param {string[][]} lists in ordine di preferenza
 * @param {string[]} addable le classi in cui si può aggiungere, con le loro sottoclassi
 */
export const given = (lists, addable) => lists.find((ids) => ids.length && ids.every((id) => addable.includes(id))) ?? [];
export const addableIds = (/** @type {Context} */ context) => idsOf(usable(context, 'files'));

/**
 * La scelta delle classi, che segue i permessi mentre è aperta: se una di quelle scelte non si può più usare si riparte da nessuna.
 * @param {Context} context
 * @param {{ value?: string[], notes: (classes: import('../parts.js').Class[], ids: string[]) => string[], onpick: (byPerson: boolean) => void, signal: AbortSignal }} options
 *   `onpick`: la scelta è cambiata, perché l'ha voluto una persona o perché una classe non si può più usare
 * @returns {import('../forms.js').Field}
 */
export function classField(context, { value = [], notes, onpick, signal }) {
  const element = h('div');
  const lost = h('p', { class: 'hint attention', role: 'status' });
  /** @type {import('../forms.js').Field} */
  let picker;
  const draw = (/** @type {string[]} */ ids) => {
    const classes = usable(context, 'files');
    picker = classPicker({
      name: 'class_ids', legend: 'Classi', hint: classes.length ? null : noClassReason(context), classes, value: ids, required: NEEDS_CLASS, notes: (chosen) => notes(classes, chosen),
      onpick: () => {
        lost.textContent = '';
        onpick(true);
      },
    });
    swap(element, picker.element, lost);
  };
  draw(value);
  context.onrights(() => {
    const before = picker.value;
    draw(before);
    if (picker.value.length === before.length) return;
    lost.textContent = 'Una delle classi che avevi scelto non si può più usare: scegli di nuovo.';
    onpick(false);
  }, signal);
  return {
    name: 'class_ids', element, input: null,
    get value() {
      return picker.value;
    },
    set value(ids) {
      picker.value = ids;
    },
    problem: (text) => picker.problem(text), valid: () => picker.valid(), focus: () => picker.focus(),
  };
}
