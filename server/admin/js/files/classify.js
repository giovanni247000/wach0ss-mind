import { api } from '../api.js';
import { missingPart, personalNotes, undivided } from '../archive.js';
import { partField, searchBox } from '../controls.js';
import { ask, dialog, tell, toast } from '../dialogs.js';
import { h, swap } from '../dom.js';
import { counted, number } from '../format.js';
import { field, form, menu } from '../forms.js';
import { tile } from '../parts.js';
import { REFUSED, run } from './action-batch.js';
import { Selection, canGoBack, consequence, refusal } from './action-classes.js';
import { templateName } from './action-names.js';

// La finestra "Classi": mette e toglie classi a uno o più file, dicendo prima chi li vedrà dopo.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('./actions.js').Desk} Desk */

/** Oltre queste serve un campo di ricerca. */
const FEW = 14;

/** Apre la finestra e salva. `add` è una classe da trovare già aggiunta. */
export async function classify(/** @type {Desk} */ desk, /** @type {Item[]} */ all, /** @type {string} */ add = '') {
  const { context } = desk;
  const items = all.filter(({ can }) => can.edit);
  if (!items.length) return toast(all.length === 1 ? 'Non hai il permesso di modificare questo file.' : 'Non hai il permesso di modificare questi file.', true);
  const selection = new Selection(items);
  if (add && selection.mark(add) !== 'all' && selection.canToggle(add, context)) selection.toggle(add);

  const saved = await choose(context, selection, all.length - items.length);
  if (!saved) return;
  let changed = items;
  if (items.length > 1) {
    /** @type {import('./action-batch.js').Step[]} */
    const steps = [];
    // Prima si aggiunge e poi si toglie: al contrario un file resterebbe per un attimo senza classi, e il server rifiuterebbe.
    const { added, removed, parts } = selection;
    if (added.length + parts.added.length) steps.push({ op: 'classify', class_ids: added, subclass_ids: parts.added, mode: 'add' });
    if (removed.length + parts.removed.length) steps.push({ op: 'classify', class_ids: removed, subclass_ids: parts.removed, mode: 'remove' });
    const { done, left } = await run(desk, REFUSED.classified, [{ items, steps }]);
    desk.left(left);
    changed = done;
  } else {
    desk.changed();
    desk.left([]);
  }
  if (!changed.length) return;
  const isUndoable = changed.every((item) => canGoBack(context, item, selection.result(item)));
  toast(changed.length === 1 ? 'Classi aggiornate' : `Classi aggiornate per ${number(changed.length)} file`, false, isUndoable ? { label: 'Annulla', run: () => putBack(desk, changed) } : undefined);
}

/** Ogni file riprende le classi che aveva. Una che aveva senza sottoclasse gli torna così, in due passi: a chi la prende il server la chiederebbe, a chi ce l'ha già no. */
const putBack = (/** @type {Desk} */ desk, /** @type {Item[]} */ items) => run(desk, REFUSED.classified, [...Map.groupBy(items, (item) => [...item.class_ids, ...item.subclass_ids].join()).values()].map((group) => {
  const [{ class_ids: ids, subclass_ids: parts }] = group;
  /** @type {import('./action-batch.js').Step} */
  const whole = { op: 'classify', class_ids: ids, subclass_ids: parts, mode: 'replace' };
  return { items: group, steps: undivided(desk.context.classes, [...ids, ...parts]) ? [{ op: 'classify', class_ids: ids, mode: 'replace' }, whole] : [whole] };
}));

/**
 * La finestra. Un file solo si salva da qui, così se il server rifiuta il perché si legge dove si è scelto; con più file si chiude, e poi si dice com'è andata.
 * @param {import('../parts.js').Context} context
 * @param {Selection} selection
 * @param {number} skipped file scelti insieme agli altri, ma che non si possono modificare
 * @returns {Promise<true | undefined>}
 */
async function choose(context, selection, skipped) {
  const { items } = selection;
  const one = items.length === 1 ? items[0] : null;
  const open = new AbortController();
  const saved = await dialog('Classi', (close) => {
    const picker = classList(context, selection, skipped);
    context.onrights(picker.draw, open.signal);
    return [h('p', { class: 'name' }, one ? one.name : `${number(items.length)} file`), form({
      fields: [picker.field], submit: 'Salva', actions: [h('button', { type: 'button', onclick: () => close() }, 'Annulla')],
      send: async () => {
        if (!selection.isChanged) return close();
        const warning = consequence(context, selection);
        if (warning && !(await ask({ title: warning.title, body: [h('p', {}, warning.text)], confirm: warning.confirm, run: async () => {} }))) return;
        if (one) await api.patch(`/files/${one.id}`, { class_ids: selection.result(one), subclass_ids: selection.partsOf(one, context.classes) });
        close(true);
      },
    }, picker.field.element)];
  });
  open.abort();
  return saved;
}

/** L'elenco delle classi con i loro segni, la principale e le note. `draw` lo rifà quando cambiano i permessi. */
function classList(/** @type {import('../parts.js').Context} */ context, /** @type {Selection} */ selection, /** @type {number} */ skipped) {
  const { items } = selection;
  const one = items.length === 1 ? items[0] : null;
  const options = h('div', { class: 'class-options' });
  const divisions = h('div', { class: 'divisions' });
  const main = h('div');
  const notes = h('div', { class: 'notes', 'aria-live': 'polite' });
  const problem = h('p', { class: 'problem', role: 'alert', hidden: true });
  const search = h('div');
  /** @type {{ klass: import('../parts.js').Class, input: any, some: HTMLElement, element: HTMLElement }[]} */
  let lines = [];

  /** Perché così non si può salvare. */
  function obstacle() {
    if (selection.isIncomplete) return one ? 'Scegli almeno una classe.' : 'Ogni file deve avere almeno una classe.';
    if (!selection.isChanged) return '';
    const lack = selection.lacking(context.classes);
    return lack ? missingPart([lack], [lack.id]) : one ? refusal(context, one, selection.result(one)) : '';
  }
  function line(/** @type {import('../parts.js').Class} */ klass) {
    const some = h('span', { class: 'class-part' }, 'Solo alcuni dei file');
    const input = h('input', { type: 'checkbox', id: `c-class_ids-${klass.id}`, onchange: () => {
      selection.toggle(klass.id);
      if (selection.mark(klass.id) === 'none') selection.forget(klass);
      drawParts();
      update();
      tell(problem, obstacle());
    } });
    return { klass, input, some, element: h('label', { class: 'class-option', style: { '--c': klass.color } }, input, tile(klass), h('span', { class: 'class-name' }, klass.name, some)) };
  }

  /** Quelle di una classe che hanno solo alcuni dei file si scelgono dopo averla data a tutti. */
  function drawParts() {
    divisions.replaceChildren(...lines.filter(({ klass }) => klass.subclasses?.length && selection.mark(klass.id) === 'all').map(({ klass }) => partField({
      name: 'class_ids', klass, markOf: (id) => selection.parts.mark(id), onpick: (id) => {
        selection.parts.toggle(id);
        update();
        tell(problem, obstacle());
      },
    })));
  }

  /** Quelle in cui si può aggiungere, e quelle che i file hanno già. */
  function draw() {
    selection.review(context);
    lines = context.classes.filter(({ id, area, grant }) => area === 'files' && (grant.add || items.some((item) => item.class_ids.includes(id)))).map(line);
    swap(options, lines.map(({ element }) => element));
    search.replaceChildren(...(lines.length > FEW ? [searchBox({ label: 'Cerca una classe', onsearch: (text) => {
      const wanted = text.toLocaleLowerCase('it');
      for (const { klass, element } of lines) element.hidden = !klass.name.toLocaleLowerCase('it').includes(wanted);
    } }).element] : []));
    drawParts();
    update();
  }
  function update() {
    const shown = lines.map(({ klass, input, some, element }) => {
      const [mark, canToggle] = [selection.mark(klass.id), selection.canToggle(klass.id, context)];
      input.checked = mark === 'all';
      input.indeterminate = mark === 'some';
      input.disabled = !canToggle;
      some.hidden = mark !== 'some';
      element.classList.toggle('class-some', mark === 'some');
      element.classList.toggle('class-barred', !canToggle);
      element.title = canToggle ? klass.description : 'Non hai il permesso di cambiarla';
      return { mark, canToggle };
    });
    const ids = one ? selection.result(one) : [];
    swap(main, ids.length > 1 && mainField(ids));
    const named = one && !one.class_ids.length && templateName(context, one, ids[0]);
    notes.replaceChildren(...[
      !lines.length && noClass(context),
      shown.some(({ mark }) => mark === 'some') && 'Le classi tratteggiate le hanno solo alcuni dei file: sceglile per darle a tutti.',
      shown.some(({ canToggle }) => !canToggle) && 'Quelle spente non le puoi cambiare.',
      skipped > 0 && `${counted(skipped, 'file non lo puoi modificare e resta com\'è', 'file non li puoi modificare e restano come sono')}.`,
      ...personalNotes(context.classes, lines.map(({ klass }) => klass.id)),
      named && `Verrà salvato come “${named}”.`,
    ].filter((note) => !!note).map((note) => h('p', { class: 'hint' }, note)));
  }
  /** La prima classe dà il colore alla miniatura. */
  const mainField = (/** @type {string[]} */ ids) => field({
    name: 'main', label: 'Classe principale', hint: 'Dà il colore al file.',
    input: menu({
      options: context.classes.filter(({ id }) => ids.includes(id)).map(({ id, name }) => /** @type {[string, string]} */ ([id, name])), value: ids[0],
      onchange: (/** @type {any} */ event) => {
        selection.main = event.currentTarget.value;
        update();
      },
    }),
  }).element;

  draw();
  /** @type {import('../forms.js').Field} */
  const picker = {
    name: 'class_ids', input: null, value: null, element: h('div', { class: 'group' }, h('fieldset', { class: 'field' }, h('legend', { class: 'hidden-text' }, 'Classi'), search, options, divisions), main, problem, notes),
    problem: (text) => tell(problem, text),
    valid() {
      tell(problem, obstacle());
      return problem.hidden;
    },
    focus: () => lines.find(({ input }) => !input.disabled)?.input.focus(),
  };
  return { field: picker, draw };
}

/** Senza nemmeno una classe da scegliere si dice perché. */
const noClass = (/** @type {import('../parts.js').Context} */ { me }) => (me.role === 'admin'
  ? ['Prima di aggiungere file crea una classe, in ', h('a', { href: '#/classi/nuova' }, 'Amministrazione'), '.'] : 'Chi amministra il server non ti ha ancora dato una classe in cui aggiungere.');
