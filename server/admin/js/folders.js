import { api } from './api.js';
import { asked, personalNotes, undivided } from './archive.js';
import { classPicker, iconButton, searchBox, textButton } from './controls.js';
import { dialog, tell } from './dialogs.js';
import { h } from './dom.js';
import { field, form } from './forms.js';
import { compare, number } from './format.js';
import { icon } from './icons.js';

// Le proprie cartelle: ognuno ha il suo albero, e spostarci un file non lo sposta per gli altri.

/** @typedef {{ id: string, parent_id: string | null, name: string, default_class_ids: string[], default_subclass_ids: string[], file_count: number, created_at: number, updated_at: number }} Folder */
/** @typedef {import('./parts.js').Context} Context */

export const ROOT = 'Le mie cartelle';

/** @returns {Promise<Folder[]>} */
export const readFolders = async (/** @type {AbortSignal} */ signal) => (await api.get('/folders', signal)).items;

/** Le cartelle dentro `parentId` (`null` è la radice), in ordine alfabetico. Una cartella di cui non si conosce la madre sta nella radice: non deve sparire. */
export function inside(/** @type {Folder[]} */ folders, /** @type {string | null} */ parentId) {
  const known = new Set(folders.map((folder) => folder.id));
  return folders.filter((folder) => (folder.parent_id !== null && known.has(folder.parent_id) ? folder.parent_id : null) === parentId).sort((a, b) => compare(a.name, b.name));
}

/** Dalla radice alla cartella, lei compresa. */
export function pathOf(/** @type {Folder[]} */ folders, /** @type {string | null} */ id) {
  /** @type {Folder[]} */
  const path = [];
  for (let folder = folders.find((one) => one.id === id); folder; folder = folders.find((one) => one.id === /** @type {Folder} */ (folder).parent_id)) path.unshift(folder);
  return path;
}
/** "Casa/Bollette"; per la radice, o una cartella che non c'è più, "Le mie cartelle". */
export const pathText = (/** @type {Folder[]} */ folders, /** @type {string | null} */ id) => pathOf(folders, id).map((folder) => folder.name).join('/') || ROOT;

/** La cartella e tutte quelle dentro di lei. */
export function withInner(/** @type {Folder[]} */ folders, /** @type {string} */ id) {
  const ids = new Set([id]);
  for (let before = 0; before !== ids.size;) {
    before = ids.size;
    for (const folder of folders) if (folder.parent_id && ids.has(folder.parent_id)) ids.add(folder.id);
  }
  return ids;
}

const key = (/** @type {string} */ name) => name.trim().normalize('NFC').toLowerCase();
/** Nello stesso posto due cartelle non possono chiamarsi uguale, comunque siano scritte. `except` è la cartella che si sta modificando. */
export const hasTwin = (/** @type {Folder[]} */ folders, /** @type {string | null} */ parentId, /** @type {string} */ name, /** @type {string} */ except = '') =>
  inside(folders, parentId).some((folder) => folder.id !== except && key(folder.name) === key(name));

/**
 * Crea una cartella, o ne cambia il nome e le classi automatiche.
 * @param {Context} context
 * @param {{ folders: Folder[], folder?: Folder, parentId?: string | null, focus?: 'name' | 'classes' }} options
 * @returns {Promise<Folder | undefined>} la cartella com'è adesso, o `undefined` se si rinuncia
 */
export function editFolder(context, { folders, folder, parentId = folder?.parent_id ?? null, focus = 'name' }) {
  const parentName = folders.find((one) => one.id === parentId)?.name ?? ROOT;
  return dialog(!folder ? 'Nuova cartella' : focus === 'name' ? 'Rinomina cartella' : 'Classe automatica', (close) => {
    const before = [...(folder?.default_class_ids ?? []), ...(folder?.default_subclass_ids ?? [])];
    const classes = context.classes.filter((klass) => klass.area === 'files' && (klass.grant.add || before.includes(klass.id)));
    const name = field({
      name: 'name', label: 'Nome', value: folder?.name ?? '', maxlength: 200, autocomplete: 'off', autofocus: focus === 'name',
      hint: folder ? null : `Dentro “${parentName}”. Vale solo per te: ognuno ha le sue cartelle.`,
      check: (value) => (!value.trim() ? 'Scrivi un nome.' : hasTwin(folders, parentId, value, folder?.id) ? `In “${parentName}” c'è già una cartella con questo nome.` : ''),
    });
    const picker = classPicker({
      name: 'default_class_ids', legend: 'Classe automatica', classes, value: before,
      notes: (ids, all) => [...personalNotes(classes, ids), ...[undivided(classes, all)].flatMap((klass) => (klass ? [`Senza una sottoclasse di “${klass.name}” la sceglierai a ogni caricamento.`] : []))],
      hint: 'Se ne scegli una, quando carichi qui la trovi già messa: ti si chiede solo se è giusta. La prende anche ciò che copi dall\'app File del telefono.',
    });
    const send = async () => {
      const [text, ids] = [name.value.trim(), picker.value];
      const { class_ids: classIds, subclass_ids: subclassIds } = asked(classes, ids);
      const chosen = { default_class_ids: classIds, default_subclass_ids: subclassIds };
      if (!folder) return close(await api.post('/folders', { name: text, parent_id: parentId, ...chosen }));
      const body = { ...(text === folder.name ? {} : { name: text }), ...(ids.join() === before.join() ? {} : chosen) };
      close(Object.keys(body).length ? await api.patch(`/folders/${folder.id}`, body) : folder);
    };
    // La finestra dà il fuoco al primo campo, il nome: chi è venuto per la classe comincia da lì.
    if (focus === 'classes') queueMicrotask(() => picker.focus());
    return [form({ fields: [name, picker], submit: folder ? 'Salva' : 'Crea', actions: [h('button', { type: 'button', onclick: () => close() }, 'Annulla')], send },
      name.element, classes.length > 0 && picker.element)];
  });
}

/** Fino a tante cartelle l'albero si vede tutto aperto. */
const OPEN = 20;
/** Oltre queste serve un campo di ricerca. */
const FEW = 12;

/**
 * Fa scegliere una propria cartella. Rende `undefined` se si rinuncia, `null` per la radice.
 * @param {Context} context
 * @param {{ title: string, confirm: string, about?: string, folders: Folder[], value?: string | null, here?: string | null, moving?: Folder }} options
 *   `here`: dove sta già tutto ciò che si sposta, e quindi non serve sceglierla; `moving`: la cartella che si sposta, che non può finire dentro sé stessa
 * @returns {Promise<string | null | undefined>}
 */
export async function pickFolder(context, { title, confirm, about, folders, value = null, here, moving }) {
  const open = new AbortController();
  const barred = moving ? withInner(folders, moving.id) : new Set();
  let current = folders.some((folder) => folder.id === value) ? value : null;
  /** I rami aperti. */
  const shown = new Set([...(folders.length <= OPEN ? folders : pathOf(folders, current)).map((folder) => folder.id)]);
  let wanted = '';

  const chosen = await dialog(title, (close) => {
    const list = h('ul', { class: 'folder-options' });
    const problem = h('p', { class: 'hint', hidden: true });
    const obstacle = () => {
      if (here !== undefined && current === here) return 'È già qui: scegli un\'altra cartella.';
      if (moving && hasTwin(folders, current, moving.name, moving.id)) return `Qui c'è già una cartella “${moving.name}”: cambia il nome a una delle due.`;
      return '';
    };
    const pick = (/** @type {string | null} */ id) => {
      current = id;
      tell(problem, obstacle());
    };
    /** @param {Folder | null} folder @param {number} depth @param {string} [place] nella ricerca, dove si trova */
    const line = (folder, depth, place) => {
      const id = folder?.id ?? null;
      const isBarred = id !== null && barred.has(id);
      const hasInner = id !== null && !place && inside(folders, id).length > 0;
      const isOpen = id !== null && shown.has(id);
      return h('li', { class: 'folder-line', style: { '--n': String(depth) } },
        hasInner && iconButton({ icon: isOpen ? 'down' : 'right', id: `apri-${id}`, label: `${isOpen ? 'Chiudi' : 'Apri'} ${folder?.name}`, class: 'folder-toggle', 'aria-expanded': String(isOpen), onclick: () => {
          if (isOpen) shown.delete(id);
          else shown.add(id);
          draw();
          document.getElementById(`apri-${id}`)?.focus();
        } }),
        h('label', { class: isBarred ? 'folder-option folder-barred' : 'folder-option' },
          h('input', { type: 'radio', name: 'folder', id: `c-folder-${id ?? 'root'}`, checked: current === id, disabled: isBarred, onchange: () => pick(id) }), icon('files'),
          h('span', { class: 'class-name' }, folder?.name ?? ROOT, place && h('span', { class: 'hint' }, place)), !!folder?.file_count && h('span', { class: 'pane-count' }, number(folder.file_count))));
    };
    const branch = (/** @type {string | null} */ parent, /** @type {number} */ depth) =>
      /** @type {any[]} */ (inside(folders, parent).flatMap((folder) => [line(folder, depth), ...(shown.has(folder.id) ? branch(folder.id, depth + 1) : [])]));
    const draw = () => {
      const words = key(wanted).split(/\s+/).filter(Boolean);
      const found = words.length ? folders.filter((folder) => words.every((word) => key(folder.name).includes(word))).sort((a, b) => compare(a.name, b.name)) : null;
      list.replaceChildren(...(found ? (found.length ? found.map((folder) => line(folder, 0, pathText(folders, folder.parent_id))) : [h('li', { class: 'hint' }, 'Nessuna cartella con questo nome.')]) : [line(null, 0), ...branch(null, 1)]));
      tell(problem, obstacle());
    };
    draw();
    // Mentre si sceglie le cartelle possono cambiare da un altro dispositivo.
    context.live.on(['folders'], () => void readFolders(open.signal).then((next) => {
      folders = next;
      if (current && !folders.some((folder) => folder.id === current)) current = null;
      draw();
    }).catch(() => {}), open.signal);
    return [about && h('p', { class: 'hint' }, about), form({
      fields: [{ name: 'folder', element: list, input: null, value: null, problem: (text) => tell(problem, text), valid: () => !obstacle(), focus: () => document.getElementById(`c-folder-${current ?? 'root'}`)?.focus() }],
      submit: confirm, actions: [h('button', { type: 'button', onclick: () => close() }, 'Annulla'), textButton({
        icon: 'folder-plus', label: 'Nuova cartella', class: 'quiet', onclick: async () => {
          const made = await editFolder(context, { folders, parentId: current });
          if (!made) return;
          folders = [...folders.filter((folder) => folder.id !== made.id), made];
          if (current) shown.add(current);
          current = made.id;
          wanted = '';
          draw();
        },
      })],
      send: async () => close({ id: current }),
    }, folders.length > FEW && searchBox({ label: 'Cerca una cartella', onsearch: (text) => {
      wanted = text;
      draw();
    } }).element, list, problem)];
  });
  open.abort();
  return chosen?.id;
}
