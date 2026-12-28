import { api, ApiError } from './api.js';
import { choice, toggle } from './forms.js';
import { dialog } from './dialogs.js';
import { h } from './dom.js';
import { CUSTOM, LEVELS, describe, effective, grantOf, levelOf, levelsFor, sameGrant, savePlan } from './grants.js';

// Scegliere i permessi: lo stesso menu dei livelli nella tabella, nella pagina di una persona e in quella di una classe.

/** @typedef {import('./dom.js').Child} Child */
/** @typedef {import('./grants.js').Grant} Grant */
/** @typedef {import('./grants.js').Change} Change */
/** @typedef {{ id: string, name: string, area: import('./grants.js').Area, scope: import('./grants.js').Scope }} Klass */

const CHOOSE = 'choose';

/** Permessi scelti e non ancora salvati. Chi torna al valore di partenza non è più una modifica. */
export class Edits {
  /** @type {Map<string, Change>} */
  #rows = new Map();

  get size() {
    return this.#rows.size;
  }
  get(/** @type {string} */ userId, /** @type {string} */ classId) {
    return this.#rows.get(`${userId} ${classId}`)?.grant;
  }
  /** @param {string} userId @param {Klass} klass @param {Grant} grant @param {Grant} saved */
  pick(userId, klass, grant, saved) {
    if (sameGrant(grant, saved, klass.scope)) this.#rows.delete(`${userId} ${klass.id}`);
    else this.#rows.set(`${userId} ${klass.id}`, { userId, classId: klass.id, grant });
  }
  clear() {
    this.#rows.clear();
  }

  /**
   * Manda al server le righe cambiate, e solo quelle. Una richiesta rifiutata non ferma le altre: ciò che non è passato resta da salvare.
   * @param {(change: Change) => void} onsaved per aggiornare ciò che si era letto
   */
  async save(onsaved) {
    /** @type {unknown} */
    let refused;
    for (const { path, grants, changes } of savePlan([...this.#rows.values()])) {
      try {
        await api.put(path, { grants });
        for (const change of changes) {
          onsaved(change);
          // Una cella toccata di nuovo mentre si salvava è un'altra modifica: resta.
          if (this.get(change.userId, change.classId) === change.grant) this.#rows.delete(`${change.userId} ${change.classId}`);
        }
      } catch (error) {
        refused ??= error;
        if (!(error instanceof ApiError) || error.status === 0 || error.status === 401) break;
      }
    }
    if (refused) throw refused;
  }

  /** Toglie le modifiche che non servono più: persona o classe sparite, oppure qualcun altro ha già scelto lo stesso. */
  prune(/** @type {(change: Change) => boolean} */ useful) {
    for (const [key, change] of this.#rows) if (!useful(change)) this.#rows.delete(key);
  }
}

/**
 * Menu dei livelli di una persona in una classe. `compact` è la cella della tabella: mostra il nome breve, e aprendola quelli interi.
 * @param {{ id: string, who: string, klass: Klass, grant: Grant, compact?: boolean, onpick: (grant: Grant) => void }} options
 */
export function levelMenu({ id, who, klass, grant, compact = false, onpick }) {
  let current = grant;
  const { area, scope } = klass;
  const face = h('span', { class: 'cell-text', 'aria-hidden': true });
  const select = h('select', {
    id, class: 'level',
    onchange: async () => {
      if (select.value !== CHOOSE) return onpick(grantOf(select.value, scope));
      select.value = levelOf(current, scope).key; // finché non si è scelto resta com'era
      const chosen = await customize(`${who}, ${klass.name}`, klass, current);
      if (chosen) onpick(chosen);
    },
  });
  const element = compact ? h('span', { class: 'cell' }, face, select) : select;

  function show(/** @type {Grant} */ next, /** @type {boolean} */ changed) {
    current = next;
    const level = levelOf(next, scope);
    const items = level === CUSTOM ? [...levelsFor(scope), CUSTOM] : levelsFor(scope);
    select.replaceChildren(...items.map(({ key, name }) => h('option', { value: key }, name)), h('option', { value: CHOOSE }, 'Personalizza…'));
    select.value = level.key;
    select.setAttribute('aria-label', `${who}, ${klass.name}${changed ? ', da salvare' : ''}`);
    face.textContent = level.short;
    element.dataset.level = level.key;
    element.dataset.changed = String(changed);
    element.title = level === CUSTOM ? describe(next, area, scope) : '';
  }
  show(grant, false);
  return { element, select, show };
}

/**
 * I quattro permessi uno per uno, con una frase che dice che cosa ne risulta.
 * @returns {Promise<Grant | undefined>}
 */
function customize(/** @type {string} */ title, /** @type {Klass} */ { area, scope }, /** @type {Grant} */ grant) {
  // Chi personalizza un "nessun accesso" vuole dare qualcosa.
  const draft = grant.view ? { ...effective(grant, scope) } : { ...LEVELS[1].grant };
  const things = { files: 'i file', calendar: 'gli appuntamenti', expenses: 'le spese' }[area];
  const [own, all] = area === 'expenses' ? ['Soltanto le proprie', 'Quelle di tutti'] : ['Soltanto i propri', 'Quelli di tutti'];
  const sentence = h('p', { class: 'lead', 'aria-live': 'polite' });
  const reach = (/** @type {'edit' | 'delete'} */ key, /** @type {string} */ legend) => choice({
    name: `p-${key}`, legend, value: draft[key],
    options: [{ value: 'none', label: 'Niente' }, { value: 'own', label: own }, ...(scope === 'shared' ? [{ value: 'all', label: all }] : [])],
    onpick: (value) => update({ [key]: value }),
  });
  const rest = h('fieldset', { class: 'group' }, toggle({ name: 'p-add', label: 'Aggiunge', value: draft.add, onpick: (add) => update({ add }) }).element, reach('edit', 'Modifica').element, reach('delete', 'Elimina').element);
  function update(/** @type {Partial<Grant>} */ change) {
    Object.assign(draft, change);
    rest.disabled = !draft.view;
    sentence.textContent = describe(draft, area, scope);
  }
  update({});
  return dialog(title, (close) => [
    sentence,
    toggle({ name: 'p-view', label: `Vede ${things}`, value: draft.view, onpick: (view) => update({ view }) }).element,
    rest,
    h('div', { class: 'actions' }, h('button', { type: 'button', class: 'primary', onclick: () => close(effective(draft, scope)) }, 'Fatto'), h('button', { type: 'button', onclick: () => close() }, 'Annulla')),
  ]);
}

/**
 * Un elenco con un menu per riga: le classi di una persona, o le persone di una classe.
 * @param {{
 *   all: string,
 *   rows: { key: string, lead: Child, name: string, note?: Child, who: string, klass: Klass, grant: Grant, fixed?: string }[],
 *   onpick: (key: string, grant: Grant) => void,
 * }} options `all` è l'etichetta di "imposta tutte insieme"; con `fixed` la riga non si può cambiare e mostra quel testo
 */
export function levelList({ all, rows, onpick }) {
  const menus = new Map(rows.filter((row) => !row.fixed).map((row) => [row.key, levelMenu({ id: `livello-${row.key}`, who: row.who, klass: row.klass, grant: row.grant, onpick: (grant) => onpick(row.key, grant) })]));
  const together = h('select', {
    class: 'level', 'aria-label': all,
    onchange: () => {
      for (const row of rows) if (menus.has(row.key)) onpick(row.key, grantOf(together.value, row.klass.scope));
      together.value = '';
    },
  }, h('option', { value: '' }, `${all}…`), LEVELS.map((level) => h('option', { value: level.key }, level.name)));
  return {
    element: h('div', {}, menus.size > 1 && h('div', { class: 'list-tools' }, together), h('ul', { class: 'rows' }, rows.map((row) => h('li', { class: 'row' }, row.lead,
      h('span', { class: 'row-text' }, h('span', { class: 'row-name' }, row.name), row.note && h('span', { class: 'hint' }, row.note)), menus.get(row.key)?.element ?? h('span', { class: 'hint' }, row.fixed))))),
    show: (/** @type {string} */ key, /** @type {Grant} */ grant, /** @type {boolean} */ changed) => menus.get(key)?.show(grant, changed),
  };
}

/** Che cosa vuol dire ogni livello, per chi lo vuole leggere. */
export const levelGuide = () => h('details', { class: 'guide' }, h('summary', {}, 'Che cosa permette ogni livello'),
  h('dl', {}, LEVELS.map((level) => [h('dt', {}, level.name), h('dd', {}, level.about)]), h('dt', {}, CUSTOM.name), h('dd', {}, CUSTOM.about)),
  h('p', { class: 'hint' }, 'Nelle classi personali e “Occupato” ognuno tocca soltanto i propri elementi, quindi il livello più alto è Collabora.'));
