import { textButton } from '../controls.js';
import { tell } from '../dialogs.js';
import { h } from '../dom.js';
import { toggle } from '../forms.js';
import { pickZone } from './event-zone.js';
import { dayNumber, dayOf, dayText, instant, minuteOf, offset, parts } from './time.js';
import { WEEKDAYS, hours, length, words } from './words.js';
import { cityOf, gmt } from './zones.js';

// Quando comincia e quando finisce, nel fuso dell'appuntamento: un giorno e un'ora per parte, e quanto dura detto a parole.

/** Il modulo visto dalle sue parti: ciò che si sta scrivendo, e chi avvisare quando cambia. @typedef {{ draft: import('./draft.js').Draft, changed: () => void }} Sheet */

const timeText = (/** @type {number} */ minute) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
const minuteIn = (/** @type {string} */ text) => (/^\d\d:\d\d/.test(text) ? Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5)) : null);
/** Il giorno scritto in un campo, o `null`. Scrivendo 2027 si passa per l'anno 2, 20 e 202: finché non è un anno che il server accetta non si tocca niente. */
export const dayIn = (/** @type {string} */ text) => (/^(19\d\d|2[01]\d\d|2200)-/.test(text) ? dayNumber(text) : null);

/**
 * Un campo che non si riscrive mentre lo si usa: chi sta scrivendo un anno a metà non se lo vede cambiare sotto le dita. Uscendone torna a dire ciò che vale davvero.
 * @param {{ type: string, label: string, read: () => string, write: (text: string) => void, onleave?: () => void, [attribute: string]: any }} options
 */
export function liveInput({ type, label, read, write, onleave, ...attributes }) {
  const input = h('input', {
    type, 'aria-label': label, ...attributes,
    oninput: () => write(input.value),
    onblur: () => {
      onleave?.();
      draw(true);
    },
  });
  const draw = (/** @type {boolean} */ always = false) => {
    if ((always || document.activeElement !== input) && input.value !== read()) input.value = read();
  };
  return { input, draw };
}

/** @param {{ sheet: Sheet, tz: string, today: number }} options `tz` è il fuso di chi guarda */
export function timeFields({ sheet, tz, today }) {
  const { draft } = sheet;
  /** Gli orari di quando si è entrati in un campo: ogni cifra si conta da lì, non dalla cifra prima. */
  let origin = { start: 0, end: 0, first: 0, last: 0 };
  /** @type {string | null} */
  let editing = null;
  const type = (/** @type {string} */ name, /** @type {() => void} */ apply) => {
    if (editing !== name) {
      const { start, end, first, last } = draft;
      [editing, origin] = [name, { start, end, first, last }];
    }
    Object.assign(draft, origin);
    tell(problem, '');
    apply();
    sheet.changed();
  };
  const leave = () => void (editing = null);

  const day = (/** @type {'start' | 'end'} */ edge) => (draft.all_day ? draft[edge === 'start' ? 'first' : 'last'] : dayOf(draft.tz, draft[edge]));
  const minute = (/** @type {'start' | 'end'} */ edge) => minuteOf(draft.tz, draft[edge]);
  const startDay = liveInput({
    type: 'date', label: 'Giorno di inizio', read: () => dayText(day('start')), onleave: leave,
    write: (text) => type('startDay', () => {
      const next = dayIn(text);
      if (next === null) return;
      if (draft.all_day) draft.setFirst(next);
      else draft.setStart(instant(draft.tz, next, minute('start')));
    }),
  });
  const startTime = liveInput({
    type: 'time', label: 'Ora di inizio', read: () => timeText(minute('start')), onleave: leave,
    write: (text) => type('startTime', () => {
      const next = minuteIn(text);
      if (next !== null) draft.setStart(instant(draft.tz, day('start'), next));
    }),
  });
  /** L'ultimo giorno scritto viene prima dell'inizio: si dice solo uscendo dal campo, perché scrivendo 24 si passa dal 2. */
  let isTooEarly = false;
  const endDay = liveInput({
    type: 'date', label: 'Giorno di fine', read: () => dayText(day('end')),
    onleave() {
      leave();
      if (isTooEarly) tell(problem, 'La fine non può venire prima dell\'inizio.');
      isTooEarly = false;
    },
    write: (text) => type('endDay', () => {
      const next = dayIn(text);
      isTooEarly = next !== null && next < day('start');
      if (next === null || isTooEarly) return;
      if (draft.all_day) draft.setLast(next);
      else draft.setEnd(instant(draft.tz, next, minute('end')));
    }),
  });
  const endTime = liveInput({
    type: 'time', label: 'Ora di fine', read: () => timeText(minute('end')), onleave: leave,
    write: (text) => type('endTime', () => {
      const next = minuteIn(text);
      if (next === null) return;
      const at = instant(draft.tz, day('end'), next);
      // Dalle 22 alle 6: è la mattina dopo.
      draft.setEnd(at < draft.start ? instant(draft.tz, day('end') + 1, next) : at);
    }),
  });

  const allDay = toggle({
    name: 'all_day', label: 'Tutto il giorno', value: draft.all_day,
    onpick(on) {
      draft.setAllDay(on);
      sheet.changed();
    },
  });
  const problem = h('p', { class: 'problem', role: 'alert', hidden: true });
  const about = h('p', { class: 'hint', 'aria-live': 'polite' });
  const [startName, endName] = [h('span', { class: 'hint' }), h('span', { class: 'hint' })];
  const zoneName = h('span', {});
  const zone = textButton({
    icon: 'globe', label: '', class: 'quiet event-zone-button',
    async onclick() {
      const picked = await pickZone({ current: draft.tz, mine: tz, at: draft.start });
      if (!picked) return;
      draft.setZone(picked);
      sheet.changed();
    },
  });
  zone.lastElementChild?.append(zoneName);

  /** "Dura 1 h 30 min", e lo stesso orario per chi sta in un altro fuso. */
  function summary() {
    const { all_day, first, last, start, end } = draft;
    if (all_day) return last > first ? `Dura ${last - first + 1} giorni` : '';
    const lasting = length(start, end) && `Dura ${length(start, end)}`;
    if (offset(tz, start) === offset(draft.tz, start) && offset(tz, end) === offset(draft.tz, end)) return lasting;
    const here = dayOf(tz, start);
    return `${lasting && `${lasting}. `}Da te: ${here === dayOf(draft.tz, start) ? '' : `${words(tz, today).short(here)}, `}${hours(tz, start, end)}`;
  }

  function draw() {
    for (const { draw: write } of [startDay, startTime, endDay, endTime]) write();
    endDay.input.setAttribute('min', dayText(day('start')));
    startTime.input.hidden = endTime.input.hidden = zone.hidden = draft.all_day;
    startName.textContent = WEEKDAYS[parts(day('start')).weekday];
    endName.textContent = WEEKDAYS[parts(day('end')).weekday];
    about.textContent = summary();
    about.hidden = !about.textContent;
    zoneName.textContent = draft.tz === tz ? 'Scegli un altro fuso orario' : `Ora di ${cityOf(draft.tz)}, ${gmt(draft.tz, draft.start)}`;
  }

  const edge = (/** @type {string} */ name, /** @type {Node} */ weekday, /** @type {Node[]} */ ...inputs) => h('div', { class: 'event-edge', role: 'group', 'aria-label': name }, h('p', {}, name, weekday), ...inputs);
  return {
    element: h('div', { class: 'event-times' }, allDay.element, edge('Inizio', startName, startDay.input, startTime.input), edge('Fine', endName, endDay.input, endTime.input), problem, about, zone),
    draw,
    /** Un rifiuto del server che parla degli orari; `name` è il campo di cui parla. */
    problem: (/** @type {string} */ text) => tell(problem, text),
    focus: (/** @type {string} */ name) => (name.startsWith('end') ? endDay : startDay).input.focus(),
  };
}
