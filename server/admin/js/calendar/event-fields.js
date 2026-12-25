import { classPicker, iconButton, popup, searchBox, textButton } from '../controls.js';
import { h } from '../dom.js';
import { compare, counted } from '../format.js';
import { avatar, chip } from '../parts.js';
import { AUDIENCE, answerText, classOf, nameOf, personOf, plain } from './event-words.js';
import { reminder } from './words.js';

// La classe, i promemoria e gli invitati di un appuntamento.

/** @typedef {import('./time.js').Occurrence} Occurrence */
/** @typedef {import('../parts.js').Context} Context */
/** @typedef {{ sheet: import('./event-time.js').Sheet, context: Context, event: Occurrence | null }} Options `event` è quello che si modifica; `null` per uno nuovo */

/** Le classi tra cui si può scegliere. @param {Context} context @param {Occurrence | null} event */
function classesFor({ classes, me }, event) {
  const all = classes.filter((klass) => klass.area === 'calendar');
  if (!event) return all.filter((klass) => klass.grant.add);
  return all.filter((klass) => klass.id === event.class_id || (event.can.delete && klass.grant.add && (klass.scope === 'shared' || event.owner_id === me.id)));
}

/** @param {Options} options */
export function classField({ sheet, context, event }) {
  const { draft } = sheet;
  const element = h('div');
  /** @type {import('../forms.js').Field | null} */
  let picker = null;
  let drawn = '';
  const notes = (/** @type {string | null} */ id) => {
    const scope = classOf(context, id)?.scope;
    return scope ? [AUDIENCE[scope], ...(scope !== 'shared' && draft.guest_ids.length ? ['Chi inviti vede tutto lo stesso.'] : [])] : [];
  };
  function draw() {
    const classes = classesFor(context, event);
    const state = JSON.stringify([classes, draft.guest_ids.length > 0]);
    if (state === drawn) return;
    drawn = state;
    // Di un appuntamento altrui la classe può non vedersi: allora resta la sua, e non c'è niente da scegliere.
    element.hidden = event !== null && !classes.length;
    if (event && classes.length === 1) {
      element.replaceChildren(h('div', { class: 'field' }, h('h3', {}, 'Classe'), chip(classes[0]), notes(classes[0].id).map((text) => h('p', { class: 'hint' }, text)),
        !event.can.delete && h('p', { class: 'hint' }, 'Per cambiarla devi poter eliminare questo appuntamento.')));
      return;
    }
    const hadFocus = element.contains(document.activeElement);
    picker = classPicker({
      name: 'class_id', legend: 'Classe', classes, single: true, value: draft.class_id === null ? [] : [draft.class_id], required: 'Scegli una classe per continuare.', notes: ([id]) => notes(id),
      onpick: ([id]) => {
        draft.class_id = id;
        sheet.changed();
      },
    });
    // Se quella scelta intanto non si può più usare, se ne sceglie un'altra.
    draft.class_id = picker.value[0] ?? (element.hidden ? draft.class_id : null);
    element.replaceChildren(picker.element);
    if (hadFocus) picker.focus();
  }
  /** @type {Pick<import('../forms.js').Field, 'name' | 'problem' | 'valid' | 'focus'>} */
  const field = { name: 'class_id', problem: (text) => picker?.problem(text), valid: () => element.hidden || (picker?.valid() ?? true), focus: () => picker?.focus() };
  return { element, draw, field };
}

const MOST_REMINDERS = 5;
const TIMED = [0, 5, 15, 30, 60, 1440, 10_080];
/** Di tutto il giorno, contati dalla mezzanotte: le 9 del giorno, e le 9 di uno, due e sette giorni prima. */
const DAILY = [-540, 900, 2340, 9540];

/** @param {Options} options */
export function reminderFields({ sheet }) {
  const { draft } = sheet;
  const list = h('ul', { class: 'event-reminders' });
  const set = (/** @type {number[]} */ next) => {
    draft.reminders = next;
    sheet.changed();
  };
  const missing = () => (draft.all_day ? DAILY : TIMED).filter((minutes) => !draft.reminders.includes(minutes));
  const add = textButton({
    icon: 'plus', label: 'Aggiungi promemoria', class: 'quiet', 'aria-haspopup': 'menu',
    onclick: () => popup(add, missing().map((minutes) => ({
      label: reminder(minutes, draft.all_day),
      run() {
        set([...draft.reminders, minutes].sort((a, b) => a - b));
        // Era l'ultimo che si poteva aggiungere: il pulsante non c'è più, e il fuoco non deve perdersi.
        if (add.hidden) setTimeout(() => /** @type {HTMLElement | null} */ (list.querySelector('button'))?.focus());
      },
    })), { label: 'Quando avvisare' }),
  });
  // Il browser non suona: chi li mette da qui deve saperlo.
  const note = h('p', { class: 'hint' }, 'Suonano sul telefono, a chi organizza e a chi è tra gli invitati e non ha rifiutato.');
  let drawn = '';
  function draw() {
    const state = JSON.stringify([draft.reminders, draft.all_day]);
    if (state === drawn) return;
    drawn = state;
    list.replaceChildren(...draft.reminders.map((minutes) => {
      const text = reminder(minutes, draft.all_day);
      return h('li', {}, h('span', {}, text), iconButton({
        icon: 'close', label: `Togli: ${text}`,
        onclick() {
          set(draft.reminders.filter((other) => other !== minutes));
          add.focus();
        },
      }));
    }));
    list.hidden = note.hidden = !draft.reminders.length;
    add.hidden = draft.reminders.length >= MOST_REMINDERS || !missing().length;
  }
  return { element: h('div', { class: 'field' }, h('h3', {}, 'Promemoria'), list, add, note), draw };
}

const MOST_GUESTS = 50;
/** Oltre queste persone si cerca per nome. */
const MANY = 12;

/** @param {Options} options */
export function peopleField({ sheet, context, event }) {
  const { draft } = sheet;
  const [owner, invited] = [event?.owner_id ?? context.me.id, event?.guests ?? []];
  const count = h('span', { class: 'event-guest-count' });
  const list = h('div', { class: 'event-guests' });
  const note = h('p', { class: 'hint', 'aria-live': 'polite' });
  const problem = h('p', { class: 'problem', hidden: true });
  let wanted = '';
  const search = searchBox({
    label: 'Nome', id: 'c-invitati-cerca',
    onsearch(text) {
      wanted = plain(text);
      filter();
    },
  });
  // Qui Invio cerca: non deve salvare l'appuntamento prima che si sia scelta la persona.
  search.input.addEventListener('keydown', (/** @type {KeyboardEvent} */ event) => void (event.key === 'Enter' && event.preventDefault()));
  /** @type {{ id: string, text: string, input: any, element: HTMLElement }[]} */
  let rows = [];
  let drawn = '';

  /** Chi è già invitato, anche se intanto è stato disattivato, e sotto chi si può invitare. */
  function people() {
    const already = invited.map(({ user_id: id }) => ({ id, name: nameOf(context, id), username: context.users.find((user) => user.id === id)?.username ?? '' }));
    const others = context.users.filter(({ id, active }) => active && id !== owner && !already.some((one) => one.id === id)).map(({ id, display_name: name, username }) => ({ id, name, username }));
    return [already, others].flatMap((group) => group.sort((a, b) => compare(a.name, b.name)));
  }
  function filter() {
    for (const row of rows) row.element.hidden = !row.text.includes(wanted);
  }
  function draw() {
    const everyone = people();
    const state = JSON.stringify(everyone.map(({ id }) => personOf(context, id)));
    if (state !== drawn) {
      drawn = state;
      rows = everyone.map(({ id, name, username }) => {
        const answer = invited.find((guest) => guest.user_id === id)?.status;
        const input = h('input', {
          type: 'checkbox', id: `c-invitato-${id}`,
          onchange() {
            draft.guest_ids = input.checked ? [...draft.guest_ids, id] : draft.guest_ids.filter((other) => other !== id);
            problem.hidden = true;
            sheet.changed();
          },
        });
        return {
          id, input, text: plain(`${name} ${username}`),
          element: h('label', { class: 'event-guest', title: name }, input, avatar(personOf(context, id)), h('span', { class: 'event-person-name' }, name, answer && h('span', { class: 'hint' }, answerText(answer, id === context.me.id)))),
        };
      });
      list.replaceChildren(...rows.map((row) => row.element));
      search.element.hidden = rows.length <= MANY;
      element.hidden = !rows.length;
      filter();
    }
    const [chosen, isFull] = [new Set(draft.guest_ids), draft.guest_ids.length >= MOST_GUESTS];
    for (const { id, input } of rows) {
      input.checked = chosen.has(id);
      input.disabled = isFull && !input.checked;
    }
    count.textContent = chosen.size ? counted(chosen.size, 'persona', 'persone') : 'Nessuno';
    note.textContent = isFull ? 'Si possono invitare al massimo 50 persone.' : 'L\'invito arriva quando la loro app si aggiorna: se è chiusa, anche ore dopo.';
    note.hidden = !chosen.size;
  }
  const element = h('fieldset', { class: 'field event-people-field' }, h('legend', {}, 'Invitati ', count), search.element, list, note, problem);
  /** @type {Pick<import('../forms.js').Field, 'name' | 'problem' | 'valid' | 'focus'>} */
  const field = {
    name: 'guest_ids', valid: () => true, focus: () => rows[0]?.input.focus(),
    problem(text) {
      problem.textContent = text;
      problem.hidden = !text;
    },
  };
  return { element, draw, field };
}
