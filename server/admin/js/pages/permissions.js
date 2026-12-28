import { dialog, toast } from '../dialogs.js';
import { h } from '../dom.js';
import { saveBar } from '../forms.js';
import { counted } from '../format.js';
import { LEVELS, NOTHING, grantOf, levelsFor, putGrant, sameGrant } from '../grants.js';
import { Edits, levelGuide, levelMenu } from '../levels.js';
import { avatar, tile, empty, link, readRights, remote } from '../parts.js';

/** @typedef {import('../people.js').AdminUser} AdminUser */
/** @typedef {import('../classes.js').AdminClass} AdminClass */
/** @typedef {import('../grants.js').Grant} Grant */

const savedGrant = (/** @type {AdminUser} */ user, /** @type {string} */ classId) => user.grants.find((grant) => grant.class_id === classId) ?? NOTHING;

/** Permessi: persone in riga, classi in colonna. Si toccano quante celle si vuole e si salva una volta sola. */
export function permissions(/** @type {import('../parts.js').Page} */ page) {
  page.heading('Permessi');
  const edits = new Edits();
  /** La cella su cui ci si trovava: dopo un aggiornamento si riparte da lì. */
  const place = { id: '' };
  /** @type {AdminUser[]} */
  let people = [];

  const view = remote(page, {
    topics: ['users', 'classes'], rows: 8, read: readRights,
    draw: ({ users, classes }) => {
      people = users;
      const columns = ['files', 'calendar', 'expenses'].flatMap((area) => classes.filter((klass) => klass.area === area));
      // Non è più una modifica se la persona o la classe non c'è più, o se qualcun altro ha già scelto lo stesso.
      edits.prune(({ userId, classId, grant }) => {
        const user = users.find((u) => u.id === userId);
        const klass = classes.find((c) => c.id === classId);
        return user?.role === 'member' && klass !== undefined && !sameGrant(grant, savedGrant(user, classId), klass.scope);
      });
      bar.update();
      if (!columns.length) return empty('Non ci sono ancora classi.', h('a', { class: 'button', href: '#/classi/nuova?area=files' }, 'Crea la prima classe'));
      if (!users.some((user) => user.role === 'member')) {
        return empty('Ci sono solo amministratori, e chi amministra può fare tutto in ogni classe.', h('a', { class: 'button', href: '#/utenti/nuovo' }, 'Nuova persona'));
      }
      return [
        h('p', { class: 'hint' }, 'Tocca una cella per cambiarla, oppure il nome di una persona o di una classe per cambiarle tutte. Con la tastiera: frecce per spostarti, spazio per il menu, cifre da 0 (nessun accesso) a 4 (controllo completo).'),
        matrix(users, columns, edits, place, () => bar.update()),
        levelGuide(),
      ];
    },
  });

  const bar = saveBar({
    page, reload: view.load, changes: () => edits.size,
    undo: () => {
      edits.clear();
      view.redraw();
    },
    save: async () => {
      try {
        await edits.save(({ userId, classId, grant }) => {
          const user = people.find((person) => person.id === userId);
          if (user) putGrant(user.grants, 'class_id', classId, grant);
        });
      } catch (error) {
        view.redraw(); // ciò che è passato non è più da salvare
        throw error;
      }
      toast('Permessi salvati');
    },
  });
  page.body.append(view.element, bar.element);
}

/**
 * @param {AdminUser[]} users
 * @param {AdminClass[]} columns
 * @param {Edits} edits
 * @param {{ id: string }} place
 * @param {() => void} onchange
 */
function matrix(users, columns, edits, place, onchange) {
  /** @type {{ user: AdminUser, klass: AdminClass, menu: ReturnType<typeof levelMenu>, pick: (grant: Grant) => void }[]} */
  const cells = [];
  const pickAll = (/** @type {typeof cells} */ some, /** @type {string} */ level) => {
    for (const cell of some) cell.pick(grantOf(level, cell.klass.scope));
  };

  const heads = columns.map((klass) => h('button', {
    type: 'button', class: 'head', id: `classe-${klass.id}`, title: `${klass.name}: imposta per tutti`,
    onclick: async () => {
      const mine = cells.filter((cell) => cell.klass === klass);
      const level = await chooseLevel(klass.name, `Lo stesso livello per ${counted(mine.length, 'persona', 'persone')}. Si salva insieme al resto.`, levelsFor(klass.scope), link(`#/classi/${klass.id}`, 'Apri la classe'));
      if (level) pickAll(mine, level);
    },
  }, tile(klass), h('span', { class: 'head-name' }, klass.name), klass.scope !== 'shared' && h('span', { class: 'hint' }, klass.scope === 'busy' ? 'occupato' : 'personale')));

  /** Ciò che si raggiunge con le frecce: la prima riga sono le classi, la prima colonna le persone. @type {(HTMLElement | null)[][]} */
  const grid = [[null, ...heads]];
  const rows = users.map((user) => {
    const face = [avatar(user), h('span', { class: 'row-text' }, h('span', { class: 'row-name' }, user.display_name), !user.active && h('span', { class: 'hint' }, 'Disattivato'))];
    if (user.role === 'admin') return h('tr', { class: 'fixed' }, h('th', { scope: 'row' }, h('div', { class: 'head' }, face)), h('td', { colspan: columns.length }, h('span', { class: 'hint' }, 'Amministra: può tutto in ogni classe.')));
    const mine = columns.map((klass) => {
      // Si chiede ogni volta: appena salvato è già cambiato, e la tabella si rilegge dopo.
      const saved = () => savedGrant(user, klass.id);
      const pick = (/** @type {Grant} */ grant) => {
        edits.pick(user.id, klass, grant, saved());
        show();
        onchange();
      };
      const menu = levelMenu({ id: `cella-${user.id}-${klass.id}`, who: user.display_name, klass, grant: saved(), compact: true, onpick: pick });
      const show = () => menu.show(edits.get(user.id, klass.id) ?? saved(), edits.get(user.id, klass.id) !== undefined);
      show();
      return { user, klass, menu, pick };
    });
    cells.push(...mine);
    const head = h('button', {
      type: 'button', class: 'head', id: `utente-${user.id}`, title: `${user.display_name}: imposta in tutte le classi`,
      onclick: async () => {
        const level = await chooseLevel(user.display_name, `Lo stesso livello in ${counted(mine.length, 'classe', 'classi')}. Si salva insieme al resto.`, LEVELS, link(`#/utenti/${user.id}`, 'Apri l\'utente'));
        if (level) pickAll(mine, level);
      },
    }, face);
    grid.push([head, ...mine.map((cell) => cell.menu.select)]);
    return h('tr', { class: user.active ? '' : 'off' }, h('th', { scope: 'row' }, head), mine.map((cell) => h('td', { style: { '--c': cell.klass.color } }, cell.menu.element)));
  });

  const areas = /** @type {[string, string][]} */ ([['files', 'File'], ['calendar', 'Calendario'], ['expenses', 'Spese']]).map(([area, title]) => ({ title, span: columns.filter((klass) => klass.area === area).length })).filter(({ span }) => span);
  const table = h('table', { class: 'matrix', role: 'grid', 'aria-label': 'Permessi di ogni persona in ogni classe' },
    h('thead', {},
      h('tr', { class: 'areas' }, h('td'), areas.map(({ title, span }) => h('th', { colspan: span, scope: 'colgroup' }, h('span', {}, title)))),
      h('tr', { class: 'heads' }, h('td'), heads.map((head) => h('th', { scope: 'col' }, head)))),
    h('tbody', {}, rows));
  roving(table, grid, place);
  table.addEventListener('keydown', (/** @type {KeyboardEvent} */ event) => {
    const cell = cells.find(({ menu }) => menu.select === event.target);
    if (!cell || event.ctrlKey || event.metaKey || event.altKey || !/^[0-4]$/.test(event.key)) return;
    event.preventDefault();
    cell.pick(grantOf(LEVELS[Number(event.key)].key, cell.klass.scope));
  });
  return h('div', { class: 'scroller' }, table);
}

/** Come in un foglio di calcolo: Tab entra ed esce dalla tabella, le frecce si muovono dentro. */
function roving(/** @type {HTMLElement} */ table, /** @type {(HTMLElement | null)[][]} */ grid, /** @type {{ id: string }} */ place) {
  const all = /** @type {HTMLElement[]} */ (grid.flat().filter((item) => item !== null));
  let current = all.find((item) => item.id === place.id) ?? /** @type {HTMLElement} */ (grid[1]?.[1] ?? all[0]);
  for (const item of all) item.tabIndex = item === current ? 0 : -1;

  table.addEventListener('focusin', (event) => {
    const item = all.find((other) => other === event.target);
    if (!item || item === current) return;
    current.tabIndex = -1;
    item.tabIndex = 0;
    current = item;
    place.id = item.id;
  });
  table.addEventListener('keydown', (event) => {
    const row = grid.findIndex((items) => items.includes(/** @type {HTMLElement} */ (event.target)));
    // Alt+freccia resta al browser: apre il menu della cella.
    if (row < 0 || event.altKey || event.shiftKey) return;
    const column = grid[row].indexOf(/** @type {HTMLElement} */ (event.target));
    const [last, end] = [grid.length - 1, grid[0].length - 1];
    const corner = event.ctrlKey || event.metaKey;
    /** Da dove si comincia a cercare e in che direzione: una casella vuota si salta. @type {[number, number, number, number] | undefined} */
    const step = corner ? { Home: [1, 1, 0, 1], End: [last, end, 0, -1] }[event.key]
      : { ArrowUp: [row - 1, column, -1, 0], ArrowDown: [row + 1, column, 1, 0], ArrowLeft: [row, column - 1, 0, -1], ArrowRight: [row, column + 1, 0, 1], Home: [row, 0, 0, 1], End: [row, end, 0, -1] }[event.key];
    if (event.key === 'Enter' && event.target instanceof HTMLSelectElement) {
      event.preventDefault();
      event.target.showPicker?.();
    }
    if (!step) return;
    event.preventDefault();
    let [r, c] = step;
    while (grid[r] && c >= 0 && c <= end && !grid[r][c]) [r, c] = [r + step[2], c + step[3]];
    grid[r]?.[c]?.focus();
  });
}

/** @param {string} title @param {string} about @param {typeof LEVELS} levels @param {HTMLElement} more @returns {Promise<string | undefined>} */
const chooseLevel = (title, about, levels, more) => dialog(title, (close) => {
  more.addEventListener('click', () => close());
  return [
    h('p', {}, about),
    h('div', { class: 'levels' }, levels.map((level) => h('button', { type: 'button', onclick: () => close(level.key) }, h('span', { class: 'row-name' }, level.name), h('span', { class: 'hint' }, level.about)))),
    h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => close() }, 'Annulla'), more),
  ];
});
