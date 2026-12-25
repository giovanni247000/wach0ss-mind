import { h, swap } from '../dom.js';
import { choice, field, menu } from '../forms.js';
import { dayIn, liveInput } from './event-time.js';
import { WEEK, isLast, nth, presetOf } from './rule.js';
import { dayText, parts } from './time.js';
import { WEEKDAYS, capital, describe, words } from './words.js';

// Ogni quanto si ripete, e quando smette. I conti li fa `Draft`: qui si sceglie, e sotto si legge che cosa vuol dire.

/** @typedef {import('./time.js').Rule} Rule */

/** @type {[import('./rule.js').Preset, string][]} */
const PRESETS = [['never', 'Mai'], ['daily', 'Ogni giorno'], ['weekly', 'Ogni settimana'], ['everyTwoWeeks', 'Ogni due settimane'], ['monthly', 'Ogni mese'], ['yearly', 'Ogni anno'], ['custom', 'Personalizzata']];
/** @type {[Rule['freq'], string, string][]} */
const FREQUENCIES = [['daily', 'giorno', 'giorni'], ['weekly', 'settimana', 'settimane'], ['monthly', 'mese', 'mesi'], ['yearly', 'anno', 'anni']];
/** Un numero scritto in un campo, al massimo `most`; `null` finché non è almeno uno. */
const countIn = (/** @type {string} */ text, /** @type {number} */ most) => (Number.parseInt(text, 10) >= 1 ? Math.min(Number.parseInt(text, 10), most) : null);

/** @param {{ sheet: import('./event-time.js').Sheet, today: number }} options */
export function repeatFields({ sheet, today }) {
  const { draft } = sheet;
  /** Chi sta componendo la sua ripetizione passa anche per quelle già pronte: "ogni 1 settimana" non deve far sparire i campi. */
  let isCustom = false;
  const change = (/** @type {() => void} */ apply) => {
    apply();
    sheet.changed();
  };

  const preset = menu({
    options: PRESETS,
    onchange: () => change(() => {
      isCustom = preset.value === 'custom';
      draft.setPreset(preset.value);
    }),
  });
  const repeats = field({ name: 'recurrence', label: 'Si ripete', input: preset });

  // Personalizzata

  const interval = liveInput({
    type: 'number', label: 'Ogni quanto', min: 1, max: 99, inputmode: 'numeric', read: () => String(draft.recurrence?.interval ?? 1),
    write(text) {
      const n = countIn(text, 99);
      if (n) change(() => draft.setInterval(n));
    },
  });
  const frequency = menu({ options: FREQUENCIES.map(([key, , many]) => /** @type {[string, string]} */ ([key, many])), 'aria-label': 'Frequenza', onchange: () => change(() => draft.setFrequency(frequency.value)) });
  const circles = WEEK.map((key, i) => {
    const name = WEEKDAYS[(i + 1) % 7];
    const input = h('input', {
      type: 'checkbox', 'aria-label': name,
      onchange() {
        const chosen = circles.filter((one) => one.input.checked).map((one) => one.key);
        // Almeno un giorno resta.
        if (chosen.length) change(() => draft.setWeekdays(chosen));
        else input.checked = true;
      },
    });
    return { key, input, element: h('label', { class: 'event-circle', title: name }, input, h('span', { 'aria-hidden': 'true' }, name[0].toUpperCase())) };
  });
  const weekdays = h('fieldset', { class: 'event-circles' }, h('legend', { class: 'hidden-text' }, 'Nei giorni'), circles.map((one) => one.element));
  const months = h('div');
  const custom = h('div', { class: 'event-custom' }, h('div', { class: 'event-every' }, h('span', {}, 'Ogni'), interval.input, frequency), weekdays, months);

  /** "Il 24 di ogni mese", "Il quarto giovedì di ogni mese", "L'ultimo giovedì di ogni mese": solo quelle vere per il giorno scelto. @param {Rule} rule */
  function monthChoices({ freq, month_mode: mode = 'day', month_day }) {
    const text = (/** @type {NonNullable<Rule['month_mode']>} */ one) => {
      // Quella di adesso vale per il giorno della serie, le altre per il giorno che si legge.
      const day = one === mode ? draft.seriesDay : draft.first;
      const words = describe({ freq, interval: 1, month_mode: one, ...(one === 'day' ? { month_day: mode === 'day' && month_day ? month_day : parts(day).day } : {}) }, day, today);
      return { value: one, label: capital(words.replace(/^ogni anno /, '')) };
    };
    return [text('day'), (nth(draft.first) < 5 || mode === 'nth_weekday') && text('nth_weekday'), (isLast(draft.first) || mode === 'last_weekday') && text('last_weekday')].filter((one) => one !== false);
  }
  let shownMonths = '';
  function drawMonths(/** @type {Rule} */ rule) {
    const options = monthChoices(rule);
    const [value, key] = [rule.month_mode ?? 'day', JSON.stringify([options, rule.month_mode])];
    if (key === shownMonths) return;
    shownMonths = key;
    swap(months, choice({ name: 'month_mode', legend: 'In che giorno', options, value, onpick: (mode) => change(() => draft.setMonthMode(/** @type {NonNullable<Rule['month_mode']>} */ (mode))) }).element);
  }

  // Quando smette

  const finish = menu({ id: 'c-finisce', options: [['never', 'Mai'], ['day', 'Il giorno'], ['count', 'Dopo']], onchange: () => change(() => draft.setFinish(finish.value)) });
  const until = liveInput({
    type: 'date', label: 'Ultimo giorno', read: () => draft.recurrence?.until ?? '',
    write(text) {
      const day = dayIn(text);
      if (day !== null && draft.recurrence) draft.setRecurrence({ ...draft.recurrence, until: dayText(day) });
      sheet.changed();
    },
  });
  const count = liveInput({
    type: 'number', label: 'Quante volte', min: 1, max: 999, inputmode: 'numeric', read: () => String(draft.recurrence?.count ?? ''),
    write(text) {
      const n = countIn(text, 999);
      if (n && draft.recurrence) draft.setRecurrence({ ...draft.recurrence, count: n });
      sheet.changed();
    },
  });
  const times = h('span', { class: 'event-count' }, count.input, h('span', { 'aria-hidden': 'true' }, 'volte'));
  const ends = h('div', { class: 'field' }, h('label', { for: 'c-finisce' }, 'Finisce'), h('div', { class: 'event-finish' }, finish, until.input, times));
  const note = h('p', { class: 'hint', 'aria-live': 'polite' });
  const problem = h('p', { class: 'problem', role: 'alert' }, 'L\'ultimo giorno viene prima dell\'inizio.');

  function draw() {
    const rule = draft.recurrence;
    const name = presetOf(rule, draft.seriesDay);
    isCustom = rule !== null && (isCustom || name === 'custom');
    preset.value = isCustom ? 'custom' : name;
    custom.hidden = !isCustom;
    ends.hidden = !rule;
    problem.hidden = !draft.endsBeforeStart;
    note.hidden = !rule || draft.endsBeforeStart;
    if (!rule) return;
    interval.draw();
    frequency.value = rule.freq;
    [...frequency.options].forEach((option, i) => (option.textContent = FREQUENCIES[i][rule.interval === 1 ? 1 : 2]));
    weekdays.hidden = rule.freq !== 'weekly';
    for (const { key, input } of circles) input.checked = rule.weekdays?.includes(key) ?? false;
    months.hidden = rule.freq !== 'monthly' && rule.freq !== 'yearly';
    if (!months.hidden) drawMonths(rule);
    finish.value = rule.until ? 'day' : rule.count ? 'count' : 'never';
    until.input.hidden = !rule.until;
    times.hidden = !rule.count;
    until.draw();
    count.draw();
    const first = draft.alignedFirst;
    note.textContent = first === null ? capital(describe(rule, draft.seriesDay, today)) : `La prima data sarà ${words('UTC', today).day(first)}.`;
  }

  return {
    element: h('div', { class: 'event-repeat' }, repeats.element, custom, ends, problem, note),
    draw,
    field: {
      ...repeats,
      valid: () => !draft.endsBeforeStart,
      focus: () => (draft.endsBeforeStart ? until.input : preset).focus(),
    },
  };
}
