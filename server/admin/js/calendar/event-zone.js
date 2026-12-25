import { searchBox } from '../controls.js';
import { dialog } from '../dialogs.js';
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { plain } from './event-words.js';
import { cityOf, gmt, zones } from './zones.js';

// La scelta del fuso orario: si cerca una città, o il nome che si dà a quell'ora.

/** "Ora dell'Europa centrale". */
const nameOf = (/** @type {string} */ tz, /** @type {number} */ at) =>
  new Intl.DateTimeFormat('it', { timeZone: tz, timeZoneName: 'longGeneric' }).formatToParts(at).find((part) => part.type === 'timeZoneName')?.value ?? '';

/**
 * Apre l'elenco: in cima il fuso di adesso e quello di chi guarda.
 * @param {{ current: string, mine: string, at: number }} options `at` è quando comincia l'appuntamento: la differenza con Greenwich cambia con l'ora legale
 * @returns {Promise<string | undefined>}
 */
export const pickZone = ({ current, mine, at }) => dialog('Fuso orario', (close) => {
  const first = [...new Set([current, mine])].map((tz) => ({ tz, city: cityOf(tz) }));
  const rows = [...first, ...zones().filter(({ tz }) => tz !== current && tz !== mine)].map(({ tz, city }) => {
    const [name, difference, isCurrent] = [nameOf(tz, at), gmt(tz, at), tz === current];
    const about = tz === mine ? `${name} · dove sei` : name;
    return {
      text: plain(`${city} ${name} ${tz.replaceAll('_', ' ')} ${difference}`),
      element: h('button', { type: 'button', class: 'event-zone', 'aria-current': isCurrent ? 'true' : null, onclick: () => close(tz) },
        h('span', { class: 'event-zone-city' }, city, h('span', { class: 'hint' }, about)), h('span', { class: 'event-zone-gmt' }, difference), isCurrent && icon('check')),
    };
  });
  const nothing = h('p', { class: 'hint', hidden: true }, 'Nessuna città con questo nome.');
  const search = searchBox({
    label: 'Città', id: 'c-citta',
    onsearch(text) {
      const wanted = plain(text).split(/\s+/);
      for (const row of rows) row.element.hidden = !wanted.every((word) => row.text.includes(word));
      nothing.hidden = rows.some((row) => !row.element.hidden);
      list.scrollTop = 0;
    },
  });
  const list = h('div', { class: 'event-zones' }, rows.map((row) => row.element), nothing);
  // Quattrocento righe non si scorrono con Tab: frecce su e giù, dalla ricerca e tra le città.
  const move = (/** @type {KeyboardEvent} */ event) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const shown = rows.map((row) => row.element).filter((element) => !element.hidden);
    const next = shown.findIndex((element) => element === document.activeElement) + step;
    (next < 0 ? search.input : shown[next])?.focus();
  };
  return [h('div', { onkeydown: move }, search.element, list), h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => close() }, 'Annulla'))];
}, { stays: 'session' });
