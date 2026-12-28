import { api, ApiError, keyring } from '../api.js';
import { AREAS, PALETTE, PLACEHOLDERS, SCOPES, afterMoving, contents, destinations, ending, hidesItems, isWider, scopeChange, scopeNote, templateExample, templateProblem } from '../classes.js';
import { iconButton } from '../controls.js';
import { ask, tell, toast, toastError } from '../dialogs.js';
import { h, swap } from '../dom.js';
import { choice, colorField, field, form, iconField, menu, saveBar, valid } from '../forms.js';
import { compare, counted } from '../format.js';
import { NOTHING, grantOf, putGrant, sameGrant } from '../grants.js';
import { Edits, levelGuide, levelList, levelMenu } from '../levels.js';
import { avatar, tile, empty, readRights, remote, section } from '../parts.js';
import { sortable } from '../sortable.js';

/** @typedef {import('../parts.js').Page} Page */
/** @typedef {import('../people.js').AdminUser} AdminUser */
/** @typedef {import('../classes.js').AdminClass} AdminClass */
/** @typedef {import('../grants.js').Area} Area */
/** @typedef {import('../grants.js').Grant} Grant */
/** @typedef {import('../grants.js').Scope} Scope */
/** @typedef {{ name: string, color: string, icon: string, description: string, scope: Scope, name_template: string | null, subclasses: Part[] }} Identity */
/** Una sottoclasse che si sta scrivendo: senza `id` è nuova. @typedef {{ id?: string, name: string, item_count?: number }} Part */

const FIELDS = /** @type {const} */ (['name', 'color', 'icon', 'description', 'scope', 'name_template']);

/** Le classi delle tre aree, nell'ordine in cui le vedono tutti. */
export function classes(/** @type {Page} */ page) {
  page.heading('Classi');
  const spoken = h('p', { class: 'hidden-text', role: 'status' });
  /** Gli spostamenti si salvano uno dopo l'altro, nell'ordine in cui sono stati fatti. */
  let queue = Promise.resolve();
  let waiting = 0;
  const view = remote(page, {
    topics: ['classes'],
    read: (signal) => api.get('/admin/classes', signal),
    draw: ({ items, expense_classes: more = [] }) => {
      // Mentre si trascina, o finché resta uno spostamento da salvare, non si ridisegna: l'elemento sparirebbe da sotto il dito o tornerebbe indietro.
      if (waiting || view.element.querySelector('.sorting')) return undefined;
      return /** @type {Area[]} */ (['files', 'calendar', 'expenses']).map((area) => areaSection(area, /** @type {AdminClass[]} */ ([...items, ...more]).filter((klass) => klass.area === area)));
    },
  });

  function areaSection(/** @type {Area} */ area, /** @type {AdminClass[]} */ items) {
    const list = h('ul', { class: 'rows' }, items.map((klass) => h('li', { class: 'sortable', 'data-id': klass.id },
      h('button', { type: 'button', class: 'grip', id: `sposta-${klass.id}`, 'aria-label': `Sposta ${klass.name}: frecce su e giù`, title: 'Trascina per cambiare l\'ordine' }),
      h('a', { class: 'row', id: `classe-${klass.id}`, href: `#/classi/${klass.id}` }, tile(klass), h('span', { class: 'row-text' }, h('span', { class: 'row-name' }, klass.name), h('span', { class: 'hint' }, [scopeNote(klass), ...klass.subclasses.map(({ name }) => name)].join(' · '))),
        h('span', { class: 'number' }, contents(klass))))));
    sortable(list, (ids, moved, changed) => {
      if (!changed) return view.redraw();
      waiting++;
      spoken.textContent = `${items.find((klass) => klass.id === moved.dataset['id'])?.name}, posizione ${ids.indexOf(moved.dataset['id'] ?? '') + 1} di ${ids.length}`;
      queue = queue.then(() => api.put('/admin/classes/order', { area, ids })).catch(toastError).then(() => (--waiting ? undefined : view.load()));
    });
    return section(AREAS[area].title, {
      files: 'Un file ne ha una o più. L\'ordine è quello che vedono tutti.', calendar: 'Un appuntamento ne ha una sola, che gli dà il colore.',
      expenses: 'Una spesa ne ha una sola, che decide chi la vede. Chi non può usarne nessuna non trova nemmeno la sezione Spese.',
    }[area],
      items.length ? list : empty('Non ce n\'è ancora nessuna.'), h('div', { class: 'actions' }, h('a', { class: 'button', id: `nuova-${area}`, href: `#/classi/nuova?area=${area}` }, 'Nuova classe')));
  }
  page.body.append(view.element, spoken);
}

/** Come deve diventare l'elenco delle sottoclassi; `null` se non è cambiato. Una riga nuova lasciata vuota non conta. */
function partChanges(/** @type {Part[]} */ parts, /** @type {Part[]} */ saved) {
  const items = parts.filter(({ id, name }) => id || name.trim()).map(({ id, name }) => ({ ...(id ? { id } : {}), name: name.trim() }));
  const removed = saved.flatMap(({ id = '' }) => (items.some((item) => item.id === id) ? [] : [id]));
  return removed.length || items.length !== saved.length || items.some((item, i) => item.id !== saved[i].id || item.name !== saved[i].name) ? { items, removed } : null;
}

/** Le sottoclassi di una classe dei file: si scrivono, si trascinano, si tolgono. Scrive in `draft` e avvisa. */
function partList(/** @type {{ draft: Identity, onchange: () => void }} */ { draft, onchange }) {
  const box = h('div');
  const problem = h('p', { class: 'problem', role: 'alert', hidden: true });
  const obstacle = () => {
    const names = (partChanges(draft.subclasses, [])?.items ?? []).map(({ name }) => name.toLocaleLowerCase('it'));
    return names.includes('') ? 'Dai un nome a ogni sottoclasse, oppure toglila.' : new Set(names).size < names.length ? 'Due sottoclassi hanno lo stesso nome.' : '';
  };
  const change = (/** @type {Part[]} */ parts, focus = -1) => {
    draft.subclasses = parts;
    draw();
    if (focus >= 0) document.getElementById(`sottoclasse-${focus}`)?.focus();
    onchange();
  };
  /** Una riga vuota alla volta. */
  const add = () => {
    const { subclasses: parts } = draft;
    change(parts.length && !parts[parts.length - 1].name.trim() ? parts : [...parts, { name: '' }], draft.subclasses.length - (parts.length && !parts[parts.length - 1].name.trim() ? 1 : 0));
  };
  const remove = async (/** @type {Part} */ part) => {
    const count = part.item_count ?? 0;
    const sure = !count || await ask({
      title: `Eliminare la sottoclasse “${part.name}”?`, confirm: 'Elimina', danger: true, run: async () => {},
      body: [h('p', {}, `Quando salvi, ${counted(count, 'file resta', 'file restano')} nella classe senza sottoclasse.`)],
    });
    if (sure) change(draft.subclasses.filter((other) => other !== part));
  };
  function draw() {
    const { subclasses: parts } = draft;
    const list = h('ul', { class: 'rows' }, parts.map((part, i) => h('li', { class: 'sortable part-line', 'data-id': String(i) },
      h('button', { type: 'button', class: 'grip', id: `sposta-sottoclasse-${i}`, 'aria-label': `Sposta ${part.name || 'questa sottoclasse'}: frecce su e giù`, title: 'Trascina per cambiare l\'ordine' }),
      h('input', {
        type: 'text', id: `sottoclasse-${i}`, value: part.name, maxlength: 60, autocomplete: 'off', placeholder: 'Nome', 'aria-label': `Sottoclasse ${i + 1}`,
        oninput: (/** @type {any} */ event) => {
          part.name = event.currentTarget.value;
          tell(problem, '');
          onchange();
        },
        onkeydown: (/** @type {KeyboardEvent} */ event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          add();
        },
      }),
      !!part.item_count && h('span', { class: 'number' }, counted(part.item_count, 'file', 'file')),
      iconButton({ icon: 'trash', label: `Elimina ${part.name || 'questa sottoclasse'}`, onclick: () => remove(part) }))));
    sortable(list, (ids, moved, changed) => changed && change(ids.map((id) => parts[Number(id)])));
    swap(box, parts.length > 0 && list);
  }
  draw();
  /** @type {import('../forms.js').Field} */
  const lines = {
    name: 'subclasses', input: null, value: null, element: h('div', { class: 'part-list' }, box, problem, h('div', { class: 'actions' }, h('button', { type: 'button', id: 'nuova-sottoclasse', onclick: add }, 'Aggiungi una sottoclasse'))),
    problem: (text) => tell(problem, text),
    valid() {
      tell(problem, obstacle());
      return problem.hidden;
    },
    focus: () => document.getElementById('sottoclasse-0')?.focus(),
  };
  return lines;
}

/**
 * Com'è fatta una classe. Lo stesso modulo per crearla e per modificarla: scrive in `draft` e avvisa.
 * @param {{ area: Area, draft: Identity, saved?: AdminClass, userName: string, onchange: () => void }} options
 */
function identity({ area, draft, saved, userName, onchange }) {
  const preview = h('div', { class: 'preview', 'aria-hidden': true });
  const example = h('p', { class: 'hint', 'aria-live': 'polite' });
  const consequence = h('p', { class: 'hint attention', role: 'status', hidden: true });
  const set = (/** @type {Partial<Identity>} */ change) => {
    Object.assign(draft, change);
    draw();
    onchange();
  };

  const name = field({ name: 'name', label: 'Nome', maxlength: 60, value: draft.name, autocomplete: 'off', check: (value) => (value.trim() ? '' : 'Scrivi un nome.'), oninput: (value) => set({ name: value.trim() }) });
  const description = field({ name: 'description', label: 'Descrizione', hint: 'Facoltativa. Aiuta a capire che cosa mettere qui.', maxlength: 500, value: draft.description, autocomplete: 'off', oninput: (value) => set({ description: value.trim() }) });
  const scope = choice({ name: 'scope', legend: 'Chi vede che cosa', options: SCOPES[area], value: draft.scope, onpick: (value) => set({ scope: /** @type {Scope} */ (value) }) });
  const template = field({
    name: 'name_template', label: 'Modello del nome', maxlength: 200, value: draft.name_template ?? '', autocomplete: 'off', spellcheck: 'false',
    hint: 'Facoltativo. Decide come si chiamano i file nuovi che hanno questa come classe principale, cioè la prima. Dopo si possono rinominare.',
    check: (value) => (value.trim() ? templateProblem(value.trim()) : ''), oninput: (value) => set({ name_template: value.trim() || null }),
  });
  const tokens = h('div', { class: 'tokens' }, PLACEHOLDERS.map(([token, about]) => h('button', {
    type: 'button', title: about,
    onclick: () => {
      const { input } = template;
      const [from, to] = [input.selectionStart ?? input.value.length, input.selectionEnd ?? input.value.length];
      // Come nell'app: uno spazio lo separa dalle parole e dai segnaposto che ha accanto.
      const before = /[\p{L}\p{N}}]$/u.test(input.value.slice(0, from)) ? ' ' : '';
      const after = /^[\p{L}\p{N}{]/u.test(input.value.slice(to)) ? ' ' : '';
      input.setRangeText(before + token + after, from, to, 'end');
      input.focus();
      template.problem('');
      set({ name_template: input.value.trim() || null });
    },
  }, token)));

  const parts = partList({ draft, onchange });

  function draw() {
    swap(preview, tile(draft), h('span', { class: 'row-text' }, h('span', { class: 'row-name' }, draft.name || 'Nuova classe'), h('span', { class: 'hint' }, scopeNote({ ...draft, area }))));
    const wrong = draft.name_template ? templateProblem(draft.name_template) : '';
    example.textContent = !draft.name_template ? 'Senza modello ogni file tiene il suo nome.' : wrong || `Esempio: ${templateExample(draft.name_template, { className: draft.name || 'Nuova classe', userName })}`;
    consequence.textContent = saved ? scopeChange(area, saved.scope, draft.scope) : '';
    consequence.hidden = !consequence.textContent;
  }
  draw();
  return {
    scope,
    fields: [name, description, scope, ...(area === 'files' ? [parts, template] : [])],
    elements: [
      section('Aspetto', 'Colore e icona sono ciò che si riconosce a colpo d\'occhio, dappertutto.', preview, name.element, colorField({ value: draft.color, onpick: (color) => set({ color }) }), iconField({ value: draft.icon, onpick: (icon) => set({ icon }) }), description.element),
      area === 'files' && section('Sottoclassi', 'Facoltative. Se ce ne sono, chi carica un file in questa classe deve sceglierne una; i file che ci sono già restano senza, finché qualcuno non gliela dà.', parts.element),
      section('Riservatezza', null, scope.element, consequence),
      area === 'files' && section('Nome dei file', null, template.element, tokens, example),
    ],
  };
}

/** Le righe delle persone, con il permesso di partenza. Chi amministra può già tutto. */
const userRows = (/** @type {AdminUser[]} */ users, /** @type {AdminClass} */ klass, /** @type {(user: AdminUser) => Grant} */ grantOfUser) => users.map((user) => ({
  key: user.id, lead: avatar(user), name: user.display_name, note: user.active ? undefined : 'Disattivato', who: user.display_name, klass, grant: grantOfUser(user),
  ...(user.role === 'admin' ? { fixed: 'Amministra: può tutto' } : {}),
}));

/** Una classe nuova. I permessi si scelgono subito: una classe che nessuno vede sembra un guasto. */
export function newClass(/** @type {Page} */ page) {
  const area = /** @type {Area[]} */ (['calendar', 'expenses']).find((one) => one === page.query.get('area')) ?? 'files';
  page.heading(`Nuova classe per ${{ files: 'i file', calendar: 'il calendario', expenses: 'le spese' }[area]}`, { back: ['#/classi', 'Classi'] });
  page.body.append(remote(page, { rows: 8, read: readRights, draw: (data) => creation(page, area, data.users, data.classes) }).element);
}

function creation(/** @type {Page} */ page, /** @type {Area} */ area, /** @type {AdminUser[]} */ users, /** @type {AdminClass[]} */ others) {
  const used = new Set(others.filter((klass) => klass.area === area).map((klass) => klass.color.toUpperCase()));
  /** @type {Identity} */
  const draft = { name: '', color: (PALETTE.find(([hex]) => !used.has(hex)) ?? PALETTE[0])[0], icon: { files: 'document', calendar: 'calendar', expenses: 'money' }[area], description: '', scope: 'shared', name_template: null, subclasses: [] };
  let done = false;
  /** Se la risposta si perde e si riprova, il server rende la stessa classe, e i permessi si salvano. */
  const keyFor = keyring();
  /** @type {Map<string, Grant>} */
  const picked = new Map();
  const people = users.filter((user) => user.role === 'member');
  const custom = h('div', { hidden: true });
  // Quanto si spende non è affare di tutti: chi lo vede si sceglie, non si esclude.
  const start = area === 'expenses' ? 'none' : 'contribute';
  const mode = choice({
    name: 'mode', legend: 'Chi può usarla', value: start,
    options: [
      { value: 'contribute', label: 'Tutti vedono e aggiungono', about: 'Ognuno modifica ed elimina soltanto i propri elementi.' },
      { value: 'read', label: 'Tutti vedono, nessuno aggiunge', about: 'A chi serve darai di più dopo.' },
      { value: 'none', label: 'Nessuno, per ora', about: 'La vede solo chi amministra.' },
      ...(people.length ? [{ value: 'custom', label: 'Scelgo persona per persona', about: 'Chi aggiungerai in futuro partirà senza accesso.' }] : []),
    ],
    onpick: (value) => {
      custom.hidden = value !== 'custom';
    },
  });
  const drawPeople = () => {
    const klass = /** @type {AdminClass} */ ({ ...draft, id: '', area, name: draft.name || 'Nuova classe' });
    const list = levelList({
      all: 'Imposta tutti', rows: userRows(people, klass, (user) => picked.get(user.id) ?? grantOf(start)),
      onpick: (key, grant) => {
        picked.set(key, grant);
        list.show(key, grant, false);
      },
    });
    swap(custom, list.element, levelGuide());
  };
  let scope = draft.scope;
  const look = identity({
    area, draft, userName: page.context.me.display_name,
    onchange: () => {
      if (scope === draft.scope) return;
      scope = draft.scope; // i livelli che hanno senso dipendono da chi vede che cosa
      drawPeople();
    },
  });
  drawPeople();
  page.guard(() => (!done && draft.name ? 1 : 0));

  return form({
    fields: look.fields, submit: 'Crea classe',
    send: async () => {
      const each = mode.value === 'custom';
      const { subclasses: parts, ...rest } = draft;
      const wanted = partChanges(parts, []);
      const body = { area, ...rest, ...(wanted ? { subclasses: { items: wanted.items } } : {}), default_grant: each ? NOTHING : grantOf(mode.value) };
      const klass = await api.post('/admin/classes', body, { key: keyFor(body) });
      done = true;
      const grants = people.map((user) => ({ user_id: user.id, ...(picked.get(user.id) ?? grantOf(start)) })).filter((grant) => grant.view);
      try {
        if (each && grants.length) await api.put(`/admin/classes/${klass.id}/grants`, { grants });
        toast('Classe creata');
      } catch (error) {
        toast(`La classe c'è, ma i permessi non sono stati salvati. ${error instanceof ApiError ? error.message : ''}`, true);
      }
      location.hash = each ? `#/classi/${klass.id}` : '#/classi';
    },
  }, ...look.elements, section('Permessi', 'Si possono cambiare in ogni momento.', mode.element, custom));
}

/** Una classe: aspetto, riservatezza, chi può usarla, e come si elimina. */
export function klass(/** @type {Page} */ page) {
  const id = page.params[0];
  page.heading('Classe', { back: ['#/classi', 'Classi'] });
  const end = h('div');
  /** @type {ReturnType<typeof editing> | null} */
  let editor = null;
  const view = remote(page, {
    topics: ['classes', 'users'], rows: 8, read: readRights,
    draw: ({ users, classes: all }) => {
      const found = all.find((other) => other.id === id);
      if (!found) {
        page.guard(() => 0);
        return empty('Questa classe non c\'è più.');
      }
      page.heading(found.name, { back: ['#/classi', 'Classi'] });
      swap(end, removal(page, found, all, users));
      // Chi sta modificando non deve perdere ciò che ha scritto, né la riga in cui sta per scrivere.
      if (editor?.bar.count || document.activeElement?.id.startsWith('sottoclasse-')) return undefined;
      // E chi sta rispondendo a una domanda non deve perdere la risposta: si ridisegna quando la finestra si chiude.
      const box = editor && document.querySelector('dialog');
      if (box) {
        box.addEventListener('close', () => setTimeout(() => page.signal.aborted || view.redraw()), { once: true });
        return undefined;
      }
      editor = editing(page, found, users, view);
      return [editor.element, end, editor.bar.element];
    },
  });
  page.body.append(view.element);
}

function editing(/** @type {Page} */ page, /** @type {AdminClass} */ saved, /** @type {AdminUser[]} */ users, /** @type {{ load: () => Promise<void>, redraw: () => void }} */ view) {
  /** @type {Identity} */
  const draft = { name: saved.name, color: saved.color, icon: saved.icon, description: saved.description, scope: saved.scope, name_template: saved.name_template, subclasses: saved.subclasses.map((part) => ({ ...part })) };
  let initial = saved.default_grant;
  const edits = new Edits();
  const savedGrant = (/** @type {string} */ userId) => saved.grants.find((grant) => grant.user_id === userId) ?? NOTHING;
  const place = h('div');

  function drawPeople() {
    const now = { ...saved, scope: draft.scope };
    const list = levelList({
      all: 'Imposta tutti', rows: userRows(users, now, (user) => edits.get(user.id, saved.id) ?? savedGrant(user.id)),
      onpick: (key, grant) => {
        edits.pick(key, now, grant, savedGrant(key));
        list.show(key, edits.get(key, saved.id) ?? savedGrant(key), edits.get(key, saved.id) !== undefined);
        bar.update();
      },
    });
    for (const user of users) if (edits.get(user.id, saved.id)) list.show(user.id, /** @type {Grant} */ (edits.get(user.id, saved.id)), true);
    const later = levelMenu({ id: 'livello-nuovi', who: 'Nuovi utenti', klass: now, grant: initial, onpick: (grant) => {
      initial = grant;
      later.show(grant, !sameGrant(grant, saved.default_grant, draft.scope));
      bar.update();
    } });
    later.show(initial, !sameGrant(initial, saved.default_grant, draft.scope));
    swap(place, list.element, h('div', { class: 'row after' }, h('span', { class: 'row-text' }, h('span', { class: 'row-name' }, 'Nuovi utenti'), h('span', { class: 'hint' }, 'Il permesso con cui parte chi aggiungerai da ora in poi.')), later.element));
  }

  /** Solo ciò che è cambiato. */
  function patch() {
    /** @type {Record<string, unknown>} */
    const changes = {};
    for (const key of FIELDS) if (draft[key] !== saved[key]) changes[key] = draft[key];
    const parts = partChanges(draft.subclasses, saved.subclasses);
    if (parts) changes['subclasses'] = parts;
    if (!sameGrant(initial, saved.default_grant, draft.scope)) changes['default_grant'] = initial;
    return changes;
  }
  let scope = draft.scope;
  const look = identity({
    area: saved.area, draft, saved, userName: page.context.me.display_name,
    onchange: () => {
      if (scope !== draft.scope) {
        scope = draft.scope;
        drawPeople();
      }
      bar.update();
    },
  });
  const bar = saveBar({
    page, fields: () => look.fields, undo: view.redraw, reload: view.load, changes: () => Object.keys(patch()).length + edits.size,
    save: async () => {
      const sendGrants = () => edits.save(({ userId, grant }) => putGrant(saved.grants, 'user_id', userId, grant));
      const sendClass = async () => {
        const changes = patch();
        if (!Object.keys(changes).length) return;
        const now = await api.patch(`/admin/classes/${saved.id}`, changes);
        Object.assign(saved, Object.fromEntries(Object.keys(changes).map((name) => [name, now[name]])));
        // Chi sta ancora scrivendo ritrova le sue righe, che adesso esistono.
        for (const part of draft.subclasses) part.id ??= saved.subclasses.find(({ name }) => name === part.name.trim())?.id;
      };
      try {
        // Neanche per un istante qualcuno deve vedere più di quanto si sta scegliendo: se la classe si apre, prima i permessi; se si chiude, prima la classe.
        for (const step of isWider(saved.scope, draft.scope) ? [sendGrants, sendClass] : [sendClass, sendGrants]) await step();
      } catch (error) {
        if (!(error instanceof ApiError) || error.code !== 'class_in_use') throw error;
        look.scope.problem(`Contiene ${counted(Number(error.details['count']), ...words)} di altre persone, ${ending(saved.area, 'nati privati: aprendola li', 'nate private: aprendola le')} vedrebbero tutti. Lasciala com'è e crea una classe nuova per ciò che vuoi condividere.`);
        look.scope.focus();
        return false;
      }
      toast('Salvato');
      return true;
    },
  });
  /** @type {[string, string]} */
  const words = [AREAS[saved.area].one, AREAS[saved.area].many];
  drawPeople();
  return { bar, element: h('div', {}, ...look.elements, section('Chi può usarla', 'Che cosa può fare ogni persona in questa classe.', place, levelGuide())) };
}

/** Eliminare una classe: i suoi elementi vanno da un'altra parte, e quelli privati devono restare privati. */
function removal(/** @type {Page} */ page, /** @type {AdminClass} */ klass, /** @type {AdminClass[]} */ all, /** @type {AdminUser[]} */ users) {
  const { one, many } = AREAS[klass.area];
  const files = klass.area === 'files';
  const them = ending(klass.area, 'li', 'le');
  const reserved = klass.scope !== 'shared';
  const targets = destinations(all, klass).sort((a, b) => compare(a.name, b.name));
  /** Un file condiviso può restare nelle altre classi che ha; un appuntamento ne ha una sola, e un elemento privato non deve finire dove lo vedono altri. */
  const optional = files && !reserved;
  const nowhere = `Non c'è un'altra classe ${reserved ? 'altrettanto riservata ' : ''}in cui metter${them}: creane una prima.`;

  const start = async () => {
    let required = klass.item_count > 0 && !optional;
    const target = field({
      name: 'reassign_to', label: `Dove mettere ${{ files: 'i file', calendar: 'gli appuntamenti', expenses: 'le spese' }[klass.area]}`,
      hint: reserved ? 'Contiene elementi privati: si possono spostare solo in una classe altrettanto riservata.' : null,
      input: menu({ options: [['', optional ? 'Da nessuna parte: restano nelle altre classi che hanno' : 'Scegli una classe…'], .../** @type {[string, string][]} */ (targets.map((other) => [other.id, other.name]))] }),
      check: (value) => (value || !required ? '' : `Scegli dove metter${them}.`),
      oninput: () => explain(),
    });
    const notes = h('div', { class: 'notes attention', role: 'status' });
    /** Chi vedrà ciò che si sposta, e chi non lo vedrà più. */
    const explain = () => {
      const chosen = targets.find((other) => other.id === target.value);
      const left = optional && !required ? ['Chi non può vedere le altre classi di un file non lo vedrà più, nemmeno se è suo.'] : [];
      swap(notes, ...(chosen ? afterMoving(klass, chosen, users) : left).map((note) => h('p', {}, note)));
    };
    explain();
    const inside = klass.item_count ? `Contiene ${contents(klass)}.` : hidesItems(klass) ? `Non contiene ${many} ${ending(klass.area, 'tuoi', 'tue')}.` : `Non contiene ${many}.`;
    const count = h('p', {}, inside, hidesItems(klass) && ' Se ne contiene di altre persone, da qui non si vedono.');
    const where = h('div', { hidden: !klass.item_count && !hidesItems(klass) }, targets.length ? [target.element, notes] : h('p', { class: 'attention' }, nowhere));
    const done = await ask({
      title: `Eliminare “${klass.name}”?`, confirm: 'Elimina classe', danger: true,
      body: [h('p', {}, `La classe sparisce per tutti, con i suoi permessi. ${{ files: 'I file restano nell\'archivio.', calendar: 'Gli appuntamenti restano nel calendario.', expenses: 'Le spese restano nei conti.' }[klass.area]}`), count, where],
      run: async () => {
        if (required && !targets.length) throw new ApiError(422, 'validation', nowhere);
        if (!valid([target])) throw new ApiError(422, 'validation', 'Manca una scelta.');
        try {
          await api.delete(`/admin/classes/${klass.id}${target.value ? `?reassign_to=${encodeURIComponent(target.value)}` : ''}`);
        } catch (error) {
          if (!(error instanceof ApiError) || error.code !== 'class_in_use') throw error;
          // Il server conta anche ciò che qui non si vede: il cestino, gli appuntamenti privati degli altri, quelli eliminati da poco.
          required = true;
          where.hidden = false;
          explain();
          const left = Number(error.details['count']);
          const what = reserved ? `Contiene ancora ${counted(left, `${one} ${ending(klass.area, 'privato', 'privata')}`, `${many} ${ending(klass.area, 'privati', 'private')}`)}` : counted(left, `${one} resterebbe senza classe`, `${many} resterebbero senza classe`);
          throw new ApiError(error.status, error.code, `${what}, ${files ? 'cestino compreso' : ending(klass.area, 'compresi quelli eliminati da poco', 'comprese quelle eliminate da poco')}: scegli dove metter${left === 1 ? ending(klass.area, 'lo', 'la') : them}.`);
        }
      },
    });
    if (!done) return;
    page.guard(() => 0);
    toast('Classe eliminata');
    location.hash = '#/classi';
  };
  return section('Elimina', `${{ files: 'I file', calendar: 'Gli appuntamenti', expenses: 'Le spese' }[klass.area]} non si cancellano: cambiano classe.`,
    h('div', { class: 'actions' }, h('button', { type: 'button', class: 'danger-quiet', onclick: start }, 'Elimina classe…')));
}
