import { titleOf } from '../archive.js';
import { iconButton, moreButton } from '../controls.js';
import { h, swap } from '../dom.js';
import { icon } from '../icons.js';
import { avatar, chip } from '../parts.js';
import { thumb } from '../thumbs.js';
import { hrefOf } from './address.js';
import { dateName } from './order.js';
import { both, classesOf, splitName, wordsOf } from './words.js';

// File e cartelle a schermo, in una tabella o a riquadri. Ridisegnando, ciò che non è cambiato resta lo stesso elemento: non si perdono il fuoco, il punto in cui si era, il trascinamento.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('../folders.js').Folder} Folder */
/** @typedef {import('./order.js').Sort} Sort */
/** @typedef {import('./words.js').Words} Words */
/** Un file o una cartella. @typedef {{ item: Item, folder?: undefined } | { folder: Folder, item?: undefined }} Thing */
/**
 * Un gruppo di voci, con un titolo se serve. Tra i riquadri, i file insieme a delle cartelle hanno la loro stessa forma. `spread`: di ogni cartella si dice anche dove sta.
 * @typedef {{ title?: string, folders?: Folder[], items?: Item[], spread?: boolean }} Section
 */
/**
 * Come si mostrano.
 * - `grid`: a riquadri invece che in righe
 * - `detail`: che cosa si legge di un file. In una propria cartella non serve dire dove sta; nel cestino conta quando sparirà
 * - `order`: quello dell'elenco, `null` se è sempre lo stesso; `onsort` se si può cambiare
 * - `canPick`: si possono scegliere più file; `onall` li sceglie tutti
 * - `everyone`: per chi amministra, dove li ha messi ognuno
 * - `eye`: un pulsante che apre il file, quando toccare la riga vuol dire sceglierla; `onrestore`: uno che lo riprende dal cestino
 * @typedef {{
 *   grid: boolean, detail: 'folder' | 'archive' | 'trash', view: import('./address.js').View, order: import('./order.js').Order | null, onsort?: (by: Sort) => void, canPick: boolean, onall?: () => void,
 *   everyone?: (item: Item) => string, eye?: (item: Item) => void, onrestore?: (item: Item) => void,
 * }} Style
 */
/** Una voce a schermo: `box` è la sua casella, se si può scegliere. @typedef {{ element: HTMLElement, box: HTMLInputElement | null, thing: Thing, text: string }} Entry */
/** @typedef {{ context: import('../parts.js').Context, library: import('./library.js').Library, menu: (thing: Thing) => import('./actions.js').Entries }} Source */

/** @typedef {'place' | 'date' | 'modified' | 'created' | 'size' | 'who' | 'when'} Column */
/** `date` è una colonna sola, con la data secondo cui si ordina; dove c'è posto prendono il suo posto tutte e due. @type {Record<Style['detail'], Column[]>} */
const COLUMNS = { folder: ['date', 'modified', 'created', 'size'], archive: ['place', 'date', 'modified', 'created', 'size'], trash: ['who', 'when', 'size'] };
/** @type {Record<Column, string>} */
const CLASSES = { place: 'entry-place', date: 'entry-date', modified: 'entry-modified', created: 'entry-created', size: 'entry-size', who: 'entry-place', when: 'entry-when' };

const cell = (/** @type {string} */ kind, /** @type {import('../dom.js').Child[]} */ ...children) => h('td', { role: 'gridcell', class: kind }, ...children);
const nameText = (/** @type {string} */ name) => {
  const [start, end] = splitName(name);
  return h('span', { class: 'entry-name', title: name, dir: 'auto' }, h('span', { class: 'entry-start' }, start), h('span', { class: 'entry-end' }, end));
};
function dots(/** @type {{ name: string, color: string }[]} */ classes, /** @type {string} */ label, /** @type {number} */ most) {
  if (!classes.length) return null;
  const names = both(classes.map(({ name }) => name));
  return h('span', { class: 'entry-dots', role: 'img', 'aria-label': `${label}: ${names}`, title: names }, classes.slice(0, most).map(({ color }) => h('i', { style: { '--c': color } })));
}

/** Dove sta. Un percorso lungo si accorcia dall'inizio: conta dove finisce. */
const where = (/** @type {string} */ text, isPath = true) => h('span', { class: 'entry-where', title: text, 'data-path': isPath ? 'true' : null }, h('bdi', {}, text));

/** Ciò che si legge in una cella, dalle parole di un file. */
function fact(/** @type {Column} */ column, /** @type {Words} */ { place, isPlaced, size, date, modified, created, fate }) {
  if (column === 'place') return where(place, isPlaced);
  if (column === 'size') return size;
  if (column === 'who' || column === 'when') return fate?.[column];
  const { short, full } = { date, modified, created }[column];
  return h('span', { title: full }, short);
}

/** Le stesse cose in una riga sola, quando le colonne non ci stanno. */
function facts(/** @type {Words} */ { place, isPlaced, size, date, fate }, /** @type {Style['detail']} */ detail) {
  if (fate) return h('span', { class: 'entry-facts' }, where(fate.who ? `Eliminato da ${fate.who}` : size, false), h('span', { class: 'entry-rest' }, `Sparisce ${fate.when}`));
  return h('span', { class: 'entry-facts' }, detail === 'archive' && where(place, isPlaced), h('span', { class: 'entry-rest' }, `${size} · ${date.short}`));
}

/** Vero se una voce si vede, almeno in parte. `scroller`: ciò che scorre, `null` se è la finestra. */
export function isSeen(/** @type {Entry | undefined} */ entry, /** @type {HTMLElement | null} */ scroller) {
  const box = entry?.element.getBoundingClientRect();
  return !!box && box.bottom > (scroller?.getBoundingClientRect().top ?? 0) && box.top < innerHeight;
}

/** Ricorda dov'è ciò che si sta guardando; ciò che rende, chiamato dopo un ridisegno, lo rimette lì: un file arrivato più sopra non deve far scivolare gli altri. Qualche browser lo fa da sé. */
function steady(/** @type {Entry[]} */ entries, /** @type {HTMLElement | null} */ scroller) {
  const place = scroller ?? document.scrollingElement;
  // In cima non c'è niente da tenere fermo: ciò che arriva si deve vedere.
  const before = place?.scrollTop ? entries.filter((entry) => isSeen(entry, scroller)).map(({ thing, element }) => ({ id: idOf(thing), top: element.getBoundingClientRect().top })) : [];
  return (/** @type {Map<string, Entry>} */ now) => {
    const shifts = before.flatMap(({ id, top }) => (now.has(id) ? /** @type {Entry} */ (now.get(id)).element.getBoundingClientRect().top - top : [])).sort((a, b) => a - b);
    // Quella di mezzo: una voce può essersi spostata da sola, perché ha cambiato nome.
    const shift = shifts[shifts.length >> 1] ?? 0;
    if (place && Math.abs(shift) >= 1) place.scrollTop += shift;
  };
}

export function openEntries(/** @type {Source} */ { context, library, menu }) {
  const element = h('div', { class: 'entries' });
  /** @type {Map<string, Entry>} */
  let known = new Map();
  /** @type {Style | null} */
  let style = null;
  let shape = '';
  let head = '';
  /** La voce a cui si arriva con il tasto Tab, e se ci si è andati davvero: allora si vede, e tornando indietro si riprende da lì. */
  let current = '';
  let isVisited = false;

  const things = (/** @type {string} */ id) => /** @type {Entry} */ (known.get(id)).thing;
  const pick = (/** @type {string} */ name) => h('input', { type: 'checkbox', 'aria-label': `Scegli ${name}`, tabIndex: -1 });
  const more = (/** @type {string} */ id, /** @type {string} */ name) => moreButton(() => menu(things(id)), `Azioni per ${name}`);
  const owner = (/** @type {Words['owner']} */ one) => one && h('span', { class: 'entry-owner', title: `Di ${one.name}`, 'data-off': one.isAway ? 'true' : null }, avatar({ color: one.color, display_name: one.name }));
  const link = (/** @type {string} */ href, /** @type {string} */ label, /** @type {Node} */ name) => h('a', { href, class: 'entry-link', 'aria-label': label, draggable: 'false', tabIndex: -1 }, name);
  /** I comandi in fondo a una riga: riprendere, guardare, e tutto il resto. */
  const commands = (/** @type {Item} */ { id, name }) => [
    style?.onrestore && iconButton({ icon: 'restore', label: `Ripristina ${name}`, onclick: () => style?.onrestore?.(/** @type {Item} */ (things(id).item)) }),
    style?.eye ? iconButton({ icon: 'eye', label: `Apri ${name}`, onclick: () => style?.eye?.(/** @type {Item} */ (things(id).item)) }) : more(id, name),
  ];

  function fileEntry(/** @type {Item} */ item, /** @type {Words} */ words, /** @type {Style} */ { grid, detail, view, canPick }, /** @type {boolean} */ isSmall) {
    const props = { class: 'entry', 'data-id': item.id, draggable: item.trashed_at === null ? 'true' : null };
    const picture = thumb(item, { color: words.color });
    const open = link(hrefOf({ ...view, seen: item.id }), words.spoken, nameText(item.name));
    const loose = words.isLoose && h('span', { class: 'entry-loose' }, 'Da classificare');
    // Nel cestino conta chi l'ha eliminato.
    const whose = detail !== 'trash' && owner(words.owner);
    if (grid) {
      const about = words.fate ? where(`Sparisce ${words.fate.when}`, false) : detail === 'archive' ? where(words.place, words.isPlaced) : where(words.date.short, false);
      const note = h('span', { class: 'entry-note' }, dots(words.classes, 'Classi', 3), loose, about);
      if (isSmall) return h('li', props, picture, h('div', { class: 'entry-text' }, open, note), whose, commands(item));
      return h('li', props, h('div', { class: 'entry-picture' }, picture, canPick && h('label', { class: 'entry-check' }, pick(item.name)), whose), h('div', { class: 'entry-line' }, open, commands(item)), note);
    }
    const note = (words.classes.length > 0 || words.isLoose) && h('span', { class: 'entry-note' }, words.classes.map((klass) => chip(klass)), loose);
    return h('tr', { ...props, role: 'row' }, canPick && cell('entry-check', pick(item.name)),
      cell('entry-main', picture, h('div', { class: 'entry-text' }, open, note, facts(words, detail), words.everyone && h('span', { class: 'entry-everyone' }, words.everyone))),
      COLUMNS[detail].map((column) => cell(CLASSES[column], fact(column, words))), cell('entry-owned', whose), cell('entry-more', commands(item)));
  }

  /** @param {Folder} folder @param {{ contents: string, place: string, classes: { name: string, color: string }[] }} words @param {Style} style */
  function folderEntry(folder, { contents, place, classes }, { grid, canPick, detail }) {
    const props = { class: 'entry entry-folder', 'data-id': folder.id, draggable: 'true', 'data-drop': hrefOf({ place: 'folder', id: folder.id }) };
    const label = [`Cartella ${folder.name}`, place && `in ${place}`, contents, classes.length && `Classe automatica: ${both(classes.map(({ name }) => name))}`].filter(Boolean).join(', ');
    const about = h('span', { class: 'entry-note' }, where([place && `in ${place}`, contents].filter(Boolean).join(' · '), !!place), dots(classes, 'Classe automatica', 4));
    const parts = [h('span', { class: 'entry-icon', 'aria-hidden': true }, icon('files')), h('div', { class: 'entry-text' }, link(hrefOf({ place: 'folder', id: folder.id }), label, nameText(folder.name)), about)];
    if (grid) return h('li', props, ...parts, more(folder.id, folder.name));
    return h('tr', { ...props, role: 'row' }, canPick && cell('entry-check'), cell('entry-main', ...parts), COLUMNS[detail].map((column) => cell(CLASSES[column])),
      cell('entry-owned'), cell('entry-more', more(folder.id, folder.name)));
  }

  /** La voce di prima se dice ancora le stesse cose, altrimenti una nuova al suo posto. @returns {Entry} */
  function entryOf(/** @type {Thing} */ thing, /** @type {Section} */ { spread, folders }, /** @type {Style} */ now) {
    const old = known.get(idOf(thing));
    /** @type {any} */
    const words = thing.item ? wordsOf(thing.item, { context, library, style: now })
      : { contents: library.contents(thing.folder), place: spread ? library.path(thing.folder.parent_id) : '', classes: classesOf(context, thing.folder.default_class_ids).map((klass) => ({ name: titleOf(klass, thing.folder.default_subclass_ids), color: klass.color })) };
    const text = JSON.stringify([words, thing.item ? [thing.item.rev, thing.item.kind, thing.item.has_thumbnail] : thing.folder.name]);
    if (old?.text === text) return Object.assign(old, { thing });
    const element = /** @type {HTMLElement} */ (thing.item ? fileEntry(thing.item, words, now, !!folders) : folderEntry(thing.folder, words, now));
    old?.element.replaceWith(element);
    return { thing, text, element, box: element.querySelector('input') };
  }

  /** La riga dell'intestazione: ogni colonna che si può ordinare è un pulsante. */
  function heading(/** @type {Style} */ { detail, order, onsort, onall, canPick }) {
    const title = (/** @type {string} */ kind, /** @type {string} */ label, /** @type {Sort | undefined} */ by) => {
      const isBy = by !== undefined && order?.by === by;
      return h('th', { role: 'columnheader', scope: 'col', class: kind, 'aria-sort': isBy ? (order?.desc ? 'descending' : 'ascending') : null },
        onsort && by ? h('button', { type: 'button', class: 'entries-sort', onclick: () => onsort(by) }, label, isBy && icon(order?.desc ? 'down' : 'up')) : label);
    };
    const dated = order?.by === 'created' || order?.by === 'recent' ? order.by : 'modified';
    /** Il nome di ogni colonna, e secondo che cosa ordina. @type {Record<Column, [label: string, by?: Sort]>} */
    const names = {
      place: ['Posto'], date: [dateName(dated), dated === 'recent' ? 'modified' : dated], modified: [dateName('modified'), 'modified'], created: [dateName('created'), 'created'],
      size: ['Dimensione', 'size'], who: ['Eliminato da'], when: ['Sparisce'],
    };
    return h('tr', { role: 'row' }, canPick && h('th', { role: 'columnheader', class: 'entry-check' }, h('input', { type: 'checkbox', 'aria-label': 'Seleziona tutto', onclick: () => onall?.() })), title('entry-main', 'Nome', 'name'), COLUMNS[detail].map((column) => title(CLASSES[column], names[column][0], names[column][1])), h('td', { class: 'entry-owned' }), h('td', { class: 'entry-more' }));
  }

  /** Mette in ordine le voci dentro il loro gruppo, spostando solo quelle fuori posto. */
  function arrange(/** @type {Element} */ container, /** @type {Element[]} */ wanted) {
    const keep = new Set(wanted);
    for (const child of [...container.children]) if (!keep.has(child)) child.remove();
    let at = container.firstElementChild;
    for (const child of wanted) {
      // Se la seguente è quella giusta, fuori posto è questa: si toglie, e si rimette quando tocca a lei.
      if (at && at !== child && at.nextElementSibling === child) {
        at.remove();
        at = child;
      }
      if (child === at) at = at.nextElementSibling;
      else container.insertBefore(child, at);
    }
  }

  /** Il contenitore di ogni gruppo. In una tabella il titolo è una riga che vale per quelle sotto. */
  function groups(/** @type {Section[]} */ sections, /** @type {Style} */ now) {
    if (now.grid) return sections.map(({ title, folders }) => h('section', {}, title && h('h2', { class: 'entries-title' }, title), h('ul', { class: folders ? 'folder-cards' : 'file-cards' })));
    return [h('table', {
      role: 'grid', class: 'entries-table', 'aria-label': 'File e cartelle', 'aria-multiselectable': now.canPick ? 'true' : null, 'data-detail': now.detail, 'data-mine': now.view.place === 'unclassified' ? 'true' : null,
    }, h('thead', {}, heading(now)),
      sections.map(({ title }) => h('tbody', {}, title && h('tr', { role: 'row', class: 'entries-title' }, h('th', { role: 'rowheader', scope: 'rowgroup' }, title)))))];
  }

  /** Porta il fuoco su una voce, di solito facendola vedere. `byKey`: ci si va con la tastiera, e il segno deve vedersi: Safari, dopo un clic, da sé non lo mostra. */
  function goTo(/** @type {Entry | undefined} */ entry, follow = true, byKey = false) {
    if (!entry) return;
    turnTo(entry, true);
    linkOf(entry).focus(/** @type {FocusOptions} */ ({ preventScroll: true, ...(byKey && { focusVisible: true }) }));
    if (follow) entry.element.scrollIntoView({ block: 'nearest' });
  }
  function turnTo(/** @type {Entry | undefined} */ entry, visited = isVisited) {
    const old = known.get(current);
    current = entry ? idOf(entry.thing) : '';
    isVisited = visited && !!entry;
    for (const one of new Set([old, entry])) if (one) dress(one);
  }
  /** I segni della voce su cui ci si trova. */
  function dress(/** @type {Entry} */ { element: row, thing }) {
    const isCurrent = idOf(thing) === current;
    for (const control of /** @type {NodeListOf<HTMLElement>} */ (row.querySelectorAll('a, button, input'))) control.tabIndex = isCurrent ? 0 : -1;
    row.toggleAttribute('data-current', isCurrent && isVisited);
  }
  /** La voce che contiene un elemento. */
  const at = (/** @type {EventTarget | null} */ target) => {
    const row = /** @type {HTMLElement | null} */ (/** @type {Element | null} */ (target)?.closest?.('.entry') ?? null);
    return row && element.contains(row) ? known.get(/** @type {string} */ (row.dataset['id'])) : undefined;
  };

  /** @type {Entry[]} */
  let shown = [];
  return {
    element, goTo, at,
    /**
     * Mostra questi gruppi al posto di quelli di prima.
     * @param {Section[]} sections
     * @param {Style} now
     * @param {{ scroller: HTMLElement | null, follow: boolean }} options `follow`: è cambiato qualcosa per opera di chi guarda, che vuole vedere dove è finito
     */
    draw(sections, now, { scroller, follow }) {
      const held = at(document.activeElement);
      const settle = steady(shown, scroller);
      const [old, from] = [shown, shown.findIndex(({ thing }) => idOf(thing) === current)];
      const nextShape = JSON.stringify([now.grid, now.detail, now.canPick, !!now.eye, now.view.place, now.view.id, sections.map(({ title, folders }) => [title, !!folders])]);
      const nextHead = JSON.stringify([now.order, !!now.onsort]);
      style = now;
      if (nextShape !== shape) {
        // Tra righe e riquadri non c'è nulla in comune; se invece cambiano solo i gruppi, le voci si ritrovano.
        if (JSON.stringify(JSON.parse(nextShape).slice(0, 6)) !== JSON.stringify(JSON.parse(shape || '[]').slice(0, 6))) known = new Map();
        element.replaceChildren(...groups(sections, now));
      } else if (nextHead !== head && !now.grid) swap(/** @type {Element} */ (element.querySelector('thead')), heading(now));
      [shape, head] = [nextShape, nextHead];
      const before = known;
      const next = new Map();
      const places = element.querySelectorAll(now.grid ? 'ul' : 'tbody');
      sections.forEach((section, i) => {
        const entries = [...(section.folders ?? []).map((folder) => ({ folder })), ...(section.items ?? []).map((item) => ({ item }))].map((thing) => entryOf(/** @type {Thing} */ (thing), section, now));
        for (const entry of entries) next.set(idOf(entry.thing), entry);
        arrange(places[i], [...(!now.grid && section.title ? [places[i].children[0]] : []), ...entries.map((entry) => entry.element)]);
      });
      known = next;
      shown = [...next.values()];
      settle(known);
      for (const entry of shown) if (before.get(idOf(entry.thing)) !== entry) dress(entry);
      // Se la voce su cui ci si trovava non c'è più, il suo posto lo prende la prima che resta dopo di lei; se era l'ultima, quella prima.
      if (!known.has(current)) {
        const near = [...old.slice(from + 1), ...old.slice(0, Math.max(from, 0)).toReversed()].find(({ thing }) => known.has(idOf(thing)));
        turnTo(near ? known.get(idOf(near.thing)) : shown[0]);
      }
      // Chi usa la tastiera non perde il segno se la sua riga è cambiata, o se non c'è più.
      if (!held || held.element.contains(document.activeElement)) return;
      if (shown.length) goTo(known.get(current), follow);
      else document.querySelector('h1')?.focus({ preventScroll: true });
    },
    /** I segni che cambiano da soli: chi è scelto, chi aspetta il server, che cosa suona. */
    paint(/** @type {Set<string>} */ busy, /** @type {Set<string>} */ chosen = new Set(), isPicking = false) {
      element.toggleAttribute('data-picking', isPicking);
      for (const entry of shown) {
        const { element: row, box, thing: { item } } = entry;
        if (!item) continue;
        const isChosen = chosen.has(item.id);
        if (box) box.checked = isChosen;
        if (style?.canPick) row.setAttribute('aria-selected', String(isChosen));
        row.toggleAttribute('data-busy', busy.has(item.id));
        const sound = item.kind === 'audio' ? context.player.state(item.id) : null;
        if (sound) row.dataset['sound'] = sound;
        else delete row.dataset['sound'];
        if (sound) linkOf(entry).setAttribute('aria-current', 'true');
        else linkOf(entry).removeAttribute('aria-current');
      }
      const everyone = /** @type {HTMLInputElement | null} */ (element.querySelector('thead input'));
      if (!everyone) return;
      const [count, picked] = [shown.filter(({ thing }) => thing.item).length, chosen.size];
      [everyone.checked, everyone.indeterminate] = [picked > 0 && picked === count, picked > 0 && picked < count];
    },
    /** Tutte le voci, nell'ordine in cui si vedono. */
    get all() {
      return shown;
    },
    get items() {
      return shown.flatMap(({ thing }) => thing.item ?? []);
    },
    find: (/** @type {string} */ id) => known.get(id),
    /** La prima voce che si vede, e a che altezza dello schermo. Sono in fila dall'alto in basso: si cerca a metà, e poi a metà di ciò che resta. */
    top(/** @type {HTMLElement | null} */ scroller) {
      const edge = scroller?.getBoundingClientRect().top ?? 0;
      let [from, to] = [0, shown.length];
      while (from < to) {
        const middle = (from + to) >> 1;
        if (shown[middle].element.getBoundingClientRect().bottom > edge) to = middle;
        else from = middle + 1;
      }
      const entry = shown[from];
      return entry ? { first: idOf(entry.thing), above: Math.round(entry.element.getBoundingClientRect().top) } : { first: '', above: 0 };
    },
    /** La voce su cui ci si trova: è l'unica a cui si arriva con il tasto Tab, alle altre con le frecce. */
    get current() {
      return known.get(current);
    },
    set current(/** @type {Entry | undefined} */ entry) {
      turnTo(entry, true);
    },
    /** La stessa, se ci si è andati: all'inizio non si è su nessuna. */
    get visited() {
      return isVisited ? known.get(current) : undefined;
    },
    /** Ci si è spostati altrove, in un altro gruppo della stessa schermata. */
    leave: () => turnTo(known.get(current), false),
  };
}
/** @typedef {ReturnType<typeof openEntries>} Entries */

const linkOf = (/** @type {Entry} */ { element }) => /** @type {HTMLElement} */ (element.querySelector('.entry-link'));
export const idOf = (/** @type {Thing} */ { item, folder }) => (item ?? folder).id;
