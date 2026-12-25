import { iconButton, moreButton } from '../controls.js';
import { h } from '../dom.js';
import { briefly, deadline, length } from '../format.js';
import { icon } from '../icons.js';
import { trackCover } from './covers.js';
import { albumOf, artistOf } from './groups.js';
import { albumLink, artistLink, key, titleOf } from './names.js';

// Come si presenta un brano in un elenco: copertina o numero, titolo, artista, album, durata.

/** @typedef {import('../archive.js').Item} Item */
/** Una riga. `id` è il brano, o la voce di una playlist: lì lo stesso brano può esserci due volte. `hasCover`: anche dove le altre hanno il numero. @typedef {{ id: string, track: Item, hasCover?: boolean }} Row */
/**
 * - `isNumbered`: il numero al posto della copertina, come dentro un album
 * - `artist`: quello di tutta la pagina, che sulle righe non si ripete; `undefined` se si scrive sempre
 * - `hasAlbum`: c'è posto anche per l'album; `isArranging`: si riordina e si toglie, invece di ascoltare
 * @typedef {{ isNumbered?: boolean, artist?: string | null, hasAlbum?: boolean, isArranging?: boolean }} Look
 */

/** Sotto il titolo: l'artista, o quando il brano è arrivato. In un album, e nella pagina di un artista, solo un artista diverso. */
function lineOf(/** @type {Item} */ track, /** @type {Look} */ { artist: own }) {
  const artist = artistOf(track);
  if (artist && key(artist)) return own !== undefined && key(own) === key(artist) ? null : { artist };
  return own === undefined ? { date: briefly(track.created_at), about: `Aggiunto: ${deadline(track.created_at)}` } : null;
}

/** Quanto dura, se si sa. */
export const timeOf = (/** @type {Item} */ { media }) => (media?.duration ? length(media.duration) : '');
/** Tutto ciò che si legge su una riga. */
export function wordsOf(/** @type {import('../parts.js').Context} */ { classes }, /** @type {Row} */ { track, hasCover = false }, /** @type {Look} */ look) {
  const { id, rev, has_thumbnail: hasThumbnail, class_ids: ids, media } = track;
  const isNumbered = look.isNumbered && !hasCover;
  const album = look.hasAlbum && key(albumOf(track)) ? albumOf(track) : null;
  return {
    title: titleOf(track), artist: artistOf(track) ?? '', line: lineOf(track, look), album, time: timeOf(track), number: isNumbered ? media?.track ?? 0 : null,
    isArranging: !!look.isArranging, picture: isNumbered ? null : [id, rev, hasThumbnail, classes.find((klass) => klass.id === ids[0])?.color],
  };
}

/** @type {WeakMap<object[], Row[]>} */
const made = new WeakMap();
/** Le righe di un elenco. Dallo stesso elenco vengono sempre le stesse: così si vede subito che non c'è nulla da ridisegnare. @template T @param {T[]} items @param {(item: T) => Row} make */
export function rowsOf(items, make) {
  const rows = made.get(items) ?? items.map(make);
  made.set(items, rows);
  return rows;
}
/** Un brano dove non può esserci due volte. @returns {Row} */
export const plainRow = (/** @type {Item} */ track) => ({ id: track.id, track });

const cell = (/** @type {string} */ kind, /** @type {import('../dom.js').Child[]} */ ...children) => h('td', { role: 'gridcell', class: kind }, ...children);
/** @param {string} href @param {string} text @param {string} kind */
const link = (href, text, kind) => h('a', { href, class: kind, title: text, draggable: 'false', tabIndex: -1 }, text);

/**
 * @param {import('../parts.js').Context} context
 * @param {Row} row
 * @param {ReturnType<typeof wordsOf>} words
 * @param {{ menu: () => import('../controls.js').Item[], remove: () => void }} on
 */
export function buildRow(context, { id, track }, { title, artist, line, album, time, number, isArranging }, on) {
  const lead = number === null ? cell('track-lead', trackCover(context, track)) : cell('track-lead track-order', h('span', { class: 'track-number' }, number || icon('audio')));
  const by = line && h('span', { class: 'track-by', title: line.about, dir: 'auto' }, line.date ?? link(artistLink(line.artist ?? ''), line.artist ?? '', 'track-link'));
  if (isArranging) {
    return h('tr', { role: 'row', class: 'track track-arranging', 'data-id': id },
      lead,
      cell('track-main', h('span', { class: 'track-title', title, dir: 'auto' }, title), line && h('span', { class: 'track-by', dir: 'auto' }, line.date ?? line.artist)),
      cell('track-time', time),
      cell('track-more', iconButton({ icon: 'minus', label: `Togli ${title}`, class: 'track-remove', onclick: on.remove }),
        h('button', { type: 'button', class: 'grip', 'aria-label': `Sposta ${title}: frecce su e giù`, title: 'Trascina per spostare' })));
  }
  return h('tr', { role: 'row', class: 'track', 'data-id': id, 'data-by': by ? 'true' : null, draggable: 'true' },
    cell('track-check', h('input', { type: 'checkbox', 'aria-label': `Scegli ${title}`, tabIndex: -1 })),
    lead,
    cell('track-main', h('button', { type: 'button', class: 'track-play', tabIndex: -1 }, h('span', { class: 'track-title', title, dir: 'auto' }, title), artist && h('span', { class: 'hidden-text' }, `, ${artist}`)), by),
    h('td', { role: 'gridcell', class: 'track-album', dir: 'auto' }, album && link(albumLink({ album, artist }, track.id), album, 'track-link')),
    cell('track-time', time),
    cell('track-more', moreButton(on.menu, `Azioni per ${title}`)));
}

/** Di una riga uscita dal documento la copertina non si aspetta più: quando torna, se manca, si richiede. */
export function renewCover(/** @type {import('../parts.js').Context} */ context, /** @type {Row} */ { track }, /** @type {HTMLElement} */ row) {
  const old = row.querySelector('.thumb');
  if (track.has_thumbnail && old && !old.querySelector('img')) old.replaceWith(trackCover(context, track));
}

/** Le colonne, per chi ascolta la pagina invece di guardarla. */
export const heading = (/** @type {Look} */ { isNumbered, isArranging }) => h('thead', { class: 'hidden-text' }, h('tr', { role: 'row' },
  (isArranging ? ['Copertina', 'Brano', 'Durata', 'Togli e sposta'] : ['Scegli', isNumbered ? 'Numero' : 'Copertina', 'Brano', 'Album', 'Durata', 'Azioni'])
    .map((label) => h('th', { role: 'columnheader', scope: 'col' }, label))));

const STATES = { playing: 'In riproduzione', paused: 'In pausa' };
/** Segna il brano che suona. */
export function paintSound(/** @type {HTMLElement} */ row, /** @type {'playing' | 'paused' | null} */ state) {
  if ((row.dataset['sound'] ?? null) === state) return;
  const play = row.querySelector('.track-play');
  for (const old of [row.querySelector('.track-bars'), play?.querySelector('[data-state]')]) old?.remove();
  if (!state) {
    delete row.dataset['sound'];
    play?.removeAttribute('aria-current');
    return;
  }
  row.dataset['sound'] = state;
  row.querySelector('.track-lead')?.append(h('span', { class: 'track-bars', 'aria-hidden': true }, h('i'), h('i'), h('i')));
  play?.append(h('span', { class: 'hidden-text', 'data-state': '' }, `, ${STATES[state]}`));
  play?.setAttribute('aria-current', 'true');
}
