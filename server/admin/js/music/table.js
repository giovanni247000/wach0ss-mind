import { messageOf, toastError } from '../dialogs.js';
import { h } from '../dom.js';
import { Choice } from '../files/choice.js';
import { placeholders, trouble } from '../files/listing.js';
import { counted } from '../format.js';
import { failure } from '../parts.js';
import { sortable } from '../sortable.js';
import { Field, arrange } from './field.js';
import { trackEntries } from './menus.js';
import { titleOf } from './names.js';
import { buildRow, heading, paintSound, renewCover, wordsOf } from './rows.js';
import { chosenEntries, openSelection } from './selection.js';
import { blank, say } from './states.js';

// Un elenco di brani: si preme per ascoltarli, si scelgono per farne qualcosa insieme, si trascinano su una playlist.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('../player.js').Listing} Listing */
/** @typedef {import('./desk.js').Desk} Desk */
/** @typedef {import('./rows.js').Row} Row */
/** Dei brani che stanno insieme, con un titolo sopra: un disco, un album. `text` dice se il titolo è cambiato. @typedef {{ id: string, rows: Row[], head?: { text: string, content: () => Node } }} Part */
/**
 * Che cosa mostrare.
 * - `ready`: i brani si sanno; `error`: perché non si sanno, e `retry` li richiede; `blank`: che cosa dire se non ce ne sono
 * - `more` chiede la pagina seguente, se c'è, e `stuck` dice perché non è arrivata
 * - `isStale`: sono quelli di prima, in attesa degli altri; `isNew`: si guarda altro, e si riparte dalla cima
 * @typedef {{
 *   parts: Part[], ready: boolean, error?: unknown, retry?: () => void, blank?: () => import('./states.js').Blank | null,
 *   more?: (() => void) | null, stuck?: unknown, isStale?: boolean, isNew?: boolean,
 * }} Contents
 */
/** @typedef {ReturnType<typeof openTable>} Table */

/** Quante righe si disegnano alla volta. */
const PORTION = 200;
/** Quante stanno nello stesso contenitore: quelli lontani dallo schermo restano vuoti, e anche con migliaia di righe tutto resta svelto. */
const BLOCK = 25;
const blocksOf = (/** @type {Part} */ { id, rows, head }) =>
  Array.from({ length: Math.ceil(rows.length / BLOCK) || 1 }, (_, i) => ({ id: `${id} ${i}`, rows: rows.slice(i * BLOCK, (i + 1) * BLOCK), head: i ? undefined : head }));

/**
 * @param {Desk} desk
 * @param {{
 *   label: string, look?: import('./rows.js').Look, room: import('./desk.js').Room, signal: AbortSignal, listing: () => Listing,
 *   all?: () => Promise<unknown>, remove?: (ids: string[]) => void, reorder?: (ids: string[]) => void, isAlbum?: boolean, waiting?: number,
 * }} options
 *   `listing`: ciò che si ascolta premendo una riga; `all`: fa arrivare anche le pagine che mancano; `remove` e `reorder`: una playlist, da cui si toglie e che si riordina; `waiting`: quante righe grigie nell'attesa
 */
export function openTable(desk, { label, look = {}, room, signal, listing, all, remove, reorder, isAlbum = false, waiting = 6 }) {
  const { context } = desk;
  const { player } = context;
  const choice = new Choice();
  let columns = heading(look);
  /** @type {Map<string, HTMLElement>} */
  let boxes = new Map();
  /** Ciò che si è già disegnato: finché è lo stesso non c'è nulla da rifare. @type {unknown[]} */
  let drawn = [];
  /** @type {Contents} */
  let contents = { parts: [], ready: false };
  let canRemove = false;

  const area = h('table', { role: 'grid', class: 'tracks', 'aria-label': label, 'aria-multiselectable': true, 'data-numbered': look.isNumbered ? 'true' : null, 'data-albums': look.hasAlbum ? 'true' : null });
  const [state, rest] = [h('div'), h('div', { class: 'music-rest' })];

  const field = /** @type {Field<Row>} */ (new Field({
    area, scroller: room.scroller, signal, isSparse: true, most: PORTION, idOf: ({ id }) => id, main: '.track-play, .grip',
    words: (row) => wordsOf(context, row, look),
    build: (row, words) => buildRow(context, row, words, { menu: () => menu(row), remove: () => remove?.([row.id]) }),
    menu: (row) => (look.isArranging ? [] : choice.ids.size > 1 && choice.ids.has(row.id) ? chosenEntries(desk, table) : menu(row)),
    ondraw() {
      number();
      paint();
    },
    onreturn: ({ item, element: row }) => renewCover(context, item, row),
    grab(row) {
      // Con una riga scelta vengono anche le altre.
      const rows = choice.ids.has(row.id) ? table.rows : [row];
      return { label: rows.length === 1 ? titleOf(row.track) : counted(rows.length, 'brano', 'brani'), icon: 'audio', rows, source: () => ({ origin: 'scelti', tracks: rows.map(({ track }) => track) }) };
    },
    onmove: (from, to, { shiftKey }) => {
      if (shiftKey && !look.isArranging) choice.reach(to, order(), from);
    },
  }));
  const element = h('div', { class: 'music-list' }, area, state, rest, field.end);
  const order = () => field.items.map(({ id }) => id);

  function play(/** @type {Row} */ { id, track }) {
    const list = listing();
    player.press(list, list.places ? list.places.indexOf(id) : list.tracks.findIndex((one) => one.id === track.id));
  }
  const canTake = () => remove !== undefined && canRemove;
  const menu = (/** @type {Row} */ row) => trackEntries(desk, row.track, {
    play: () => play(row), select: () => choice.start(row.id), remove: canTake() ? () => remove?.([row.id]) : null, isAlbum, artist: isAlbum ? undefined : look.artist,
  });

  /** A che riga ci si trova: chi ascolta la pagina non può contarle, perché quelle lontane non ci sono. La prima è quella delle colonne. */
  function number() {
    let at = 1;
    /** @type {Element | null} */
    let last = null;
    for (const { box, element } of field.all) {
      if (box !== last) {
        last = box;
        const title = box.querySelector('.tracks-title');
        if (title) title.setAttribute('aria-rowindex', String(++at));
      }
      element.setAttribute('aria-rowindex', String(++at));
    }
  }
  const tick = (/** @type {HTMLElement} */ row, /** @type {boolean} */ isChosen) => void (/** @type {HTMLInputElement} */ (row.querySelector('input')).checked = isChosen);
  /** Ciò che cambia da sé: che cosa suona, che cosa è scelto. */
  function paint() {
    const isPlaylist = remove !== undefined;
    area.toggleAttribute('data-picking', choice.active);
    for (const { id, item: { track }, element: row } of field.all) {
      paintSound(row, player.state(track.id, isPlaylist ? id : undefined));
      const isChosen = choice.ids.has(id);
      if (look.isArranging || row.getAttribute('aria-selected') === String(isChosen)) continue;
      row.setAttribute('aria-selected', String(isChosen));
      tick(row, isChosen);
    }
  }
  player.on(paint, signal);
  choice.onchange = () => {
    paint();
    selection.update();
  };

  /** Con che cosa si preme: il clic non lo dice in tutti i browser. */
  let pointer = '';
  area.addEventListener('pointerdown', ({ pointerType }) => void (pointer = pointerType), { signal });
  function press(/** @type {any} */ event) {
    const entry = field.at(event.target);
    if (!entry || look.isArranging || event.target.closest('a, .track-more')) return;
    const { id, item } = entry;
    const [isBox, isPlay, isTouch] = [event.target.closest('.track-check'), event.target.closest('.track-play, .track-lead'), (event.pointerType || pointer) === 'touch'];
    if (isBox || event.metaKey || event.ctrlKey || event.shiftKey || choice.exclusive || (choice.active && (isTouch || !isPlay))) {
      if (event.shiftKey) choice.reach(id, order(), field.visited?.id);
      else choice.toggle(id);
      // Premendola la casella si è già segnata da sé, forse al contrario.
      tick(entry.element, choice.ids.has(id));
      if (event.target.tagName !== 'INPUT') field.goTo(entry);
    } else if (isPlay || isTouch) {
      // Il secondo di un doppio clic troverebbe il brano già in corso, e aprirebbe il lettore grande.
      if (!(event.detail > 1)) play(item);
    } else field.goTo(entry);
  }
  area.addEventListener('click', press, { signal });
  area.addEventListener('dblclick', (event) => {
    const entry = field.at(event.target);
    if (entry && !choice.active && !look.isArranging && !/** @type {Element} */ (event.target).closest('a, button, .track-check, .track-lead')) play(entry.item);
  }, { signal });

  /** Il contenitore di un gruppo di righe, con il suo titolo. */
  function boxOf(/** @type {Part} */ { id, rows, head }) {
    const box = boxes.get(id) ?? h('tbody');
    if (reorder && look.isArranging && !boxes.has(id)) sortable(box, reorder);
    // Quanto è alto si sa prima di averlo disegnato: il titolo vale due righe.
    box.style.setProperty('--n', String(rows.length + (head ? 2 : 0)));
    if ((box.dataset['head'] ?? '') === (head?.text ?? '')) return box;
    box.dataset['head'] = head?.text ?? '';
    box.querySelector('.tracks-title')?.remove();
    if (head) box.prepend(h('tr', { role: 'row', class: 'tracks-title' }, h('th', { role: 'rowheader', scope: 'rowgroup' }, head.content())));
    return box;
  }

  function drawRows() {
    const { parts, ready, stuck, isNew } = contents;
    const more = stuck ? null : contents.more;
    const now = [ready, !!more, context.classes, ...parts.map(({ rows }) => rows)];
    if (!isNew && now.length === drawn.length && now.every((one, i) => one === drawn[i])) return;
    drawn = now;
    // Quelle da riordinare devono stare tutte insieme.
    const groups = (look.isArranging ? parts : parts.flatMap(blocksOf)).map((part) => ({ id: part.id, box: boxOf(part), items: part.rows }));
    boxes = new Map(groups.map(({ id, box }) => [id, box]));
    area.setAttribute('aria-rowcount', more ? '-1' : String(1 + parts.reduce((sum, { rows, head }) => sum + rows.length + (head ? 1 : 0), 0)));
    field.draw(groups, { more, isNew, place: () => arrange(area, [columns, ...groups.map(({ box }) => box)]) });
    if (isNew) room.toTop();
    if (ready) choice.keep(new Set(order()));
  }

  /** Con i brani può non essere arrivato altro, per esempio le playlist del riquadro: si richiede tutto. */
  function again() {
    desk.library.refresh();
    contents.retry?.();
  }
  function draw(/** @type {Contents} */ next = contents) {
    contents = next;
    const { parts, ready, error, blank: why, more, stuck, isStale } = contents;
    const count = parts.reduce((sum, { rows }) => sum + rows.length, 0);
    drawRows();
    area.hidden = !count;
    area.toggleAttribute('data-stale', !!isStale);
    element.setAttribute('aria-busy', String(!!isStale || (!ready && !error)));

    const nothing = ready && !count ? why?.() : null;
    if (error && !count) say(state, `errore ${messageOf(error)}`, () => trouble(error, again));
    else if (!ready && !count) say(state, 'attesa', () => placeholders(waiting));
    else say(state, nothing ? JSON.stringify([nothing.title, nothing.text, nothing.action?.label]) : '', () => blank(/** @type {import('./states.js').Blank} */ (nothing)));
    if (stuck) say(rest, `ferma ${messageOf(stuck)}`, () => failure(stuck, () => more?.()));
    else say(rest, more && count ? 'altri' : '', () => h('p', { class: 'hint' }, 'Carico gli altri brani'));
    selection.update();
  }

  const table = {
    element, field, choice, draw, paint, play,
    /** Da mettere in una riga che resta in vista: la copre mentre si sceglie. */
    get bar() {
      return selection.element;
    },
    get isAll() {
      return contents.ready && !contents.more;
    },
    /** Le righe scelte, nell'ordine in cui si vedono. */
    get rows() {
      return field.items.filter(({ id }) => choice.ids.has(id));
    },
    get chosen() {
      return table.rows.map(({ track }) => track);
    },
    get canRemove() {
      return canTake();
    },
    set canRemove(/** @type {boolean} */ isAllowed) {
      canRemove = isAllowed;
    },
    /** Tutti, anche quelli non ancora arrivati; se qualche pagina manca il motivo si legge in fondo, e intanto si sceglie ciò che c'è. */
    async pickAll() {
      await all?.();
      if (signal.aborted) return;
      choice.replace(order());
      // Il motivo sta anche in fondo all'elenco, dove può non vedersi.
      if (contents.stuck) toastError(contents.stuck);
    },
    playChosen: () => void desk.play(() => ({ origin: 'scelti', tracks: table.chosen })),
    removeChosen: () => remove?.(table.rows.map(({ id }) => id)),
    /** Con il tasto Canc: gli scelti, o la riga su cui si è. Falso se non c'è nulla da togliere. */
    removeHere() {
      const here = field.at(document.activeElement);
      const ids = choice.ids.size ? table.rows.map(({ id }) => id) : here ? [here.id] : [];
      if (!canTake() || !ids.length) return false;
      remove?.(ids);
      return true;
    },
    /** Passa dall'ascoltare al riordinare, e viceversa. */
    arrange(/** @type {boolean} */ isArranging) {
      if (choice.active) choice.end();
      look.isArranging = isArranging;
      field.isRoving = !isArranging;
      area.toggleAttribute('data-arranging', isArranging);
      [columns, boxes, drawn] = [heading(look), new Map(), []];
      draw();
    },
    /** Chi aveva il fuoco se n'è andato: si riprende dalla riga in cui ci si trovava, o dal titolo. */
    settle() {
      if (field.visited) field.goTo(field.visited);
      else document.querySelector('h1')?.focus({ preventScroll: true });
    },
  };
  const selection = openSelection(desk, table);
  return table;
}
