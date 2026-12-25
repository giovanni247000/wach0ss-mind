import { h } from '../dom.js';
import { icon } from '../icons.js';
import { avatar } from '../parts.js';
import { initials } from '../people.js';
import { dayOf, isPast, minuteOf } from './time.js';
import { WEEKDAYS, clock, hours } from './words.js';

// Come si presenta un appuntamento: il colore, se è certo o da confermare, che cosa si legge, che cosa si sente. Lo stesso in ogni vista.

/** @typedef {import('./time.js').Entry} Entry */
/** @typedef {import('./time.js').Occurrence} Occurrence */
/** @typedef {import('./desk.js').Desk} Desk */
/** `firm`: mio, accettato, o di altri; `waiting`: aspetta la mia risposta; `declined`: ho rifiutato; `busy`: si vede solo che c'è. @typedef {'firm' | 'waiting' | 'declined' | 'busy'} Kind */
/** @typedef {{ kind: Kind, color: string, title: string, initials: string, source: string, known: boolean }} Look `source`: la classe, o la persona se la classe non si può sapere; `known`: è la classe */

const GREY = '#7f8c8c';

/** @returns {Look} */
export function lookOf(/** @type {import('../parts.js').Context} */ { me, users, classes }, /** @type {Occurrence} */ event) {
  const owner = users.find((user) => user.id === event.owner_id);
  const name = owner?.display_name ?? 'Utente eliminato';
  const who = owner ? initials(owner.display_name) : '?';
  if (event.access === 'busy') return { kind: 'busy', color: owner?.color ?? GREY, title: 'Occupato', initials: who, source: name, known: false };
  const klass = classes.find((one) => one.id === event.class_id);
  const answer = event.guests.find((guest) => guest.user_id === me.id)?.status;
  const kind = answer === 'declined' ? 'declined' : answer === 'pending' || answer === 'tentative' ? 'waiting' : 'firm';
  return { kind, color: klass?.color ?? GREY, title: event.title || 'Senza titolo', initials: who, source: klass?.name ?? name, known: klass !== undefined };
}

/** I colori di un giorno, per i pallini: al più tre, uno per classe o per persona. */
export function inksOf(/** @type {Desk} */ desk, /** @type {number} */ day) {
  /** @type {Map<string, string>} */
  const inks = new Map();
  for (const { event } of desk.store.day(day)) {
    if (inks.size === 3) break;
    inks.set(event.access === 'busy' ? event.owner_id : event.class_id, lookOf(desk.context, event).color);
  }
  return [...inks.values()];
}
export const dots = (/** @type {string[]} */ inks) => h('span', { class: 'cal-dots', 'aria-hidden': true }, inks.map((color) => h('i', { style: { '--c': color } })));

/** Un'ora con la sua preposizione: "alle 9:00", ma "all'1:30". */
export const at = (/** @type {string} */ tz, /** @type {number} */ time, /** @type {'all' | 'dall' | 'fino all'} */ start) => `${start}${Math.floor(minuteOf(tz, time) / 60) === 1 ? '\'' : 'e '}${clock(tz, time)}`;

/** Quando è un appuntamento nel giorno `day` di un elenco, detto a voce. */
export function spokenTime(/** @type {string} */ tz, /** @type {Entry} */ { event, start, end, first, last }, /** @type {number} */ day) {
  const [count, number] = [last - first + 1, day - first + 1];
  if (count === 1) return event.all_day ? 'tutto il giorno' : `${at(tz, start, 'dall')} ${at(tz, end, 'all')}`;
  if (!event.all_day && number === 1) return `comincia ${at(tz, start, 'all')}`;
  // Chi finisce allo scoccare della mezzanotte ha pieno anche l'ultimo giorno.
  if (!event.all_day && number === count && dayOf(tz, end) <= last) return at(tz, end, 'fino all');
  return `tutto il giorno, giorno ${number} di ${count}`;
}

/** Tutto ciò che a schermo dicono colori, tratteggi e iniziali. `when` è la frase dell'orario, che cambia da una vista all'altra. */
export function spoken(/** @type {Desk} */ { context: { me, users, classes } }, /** @type {Occurrence} */ event, /** @type {string} */ when) {
  const title = event.access === 'busy' ? 'Occupato' : event.title || 'Senza titolo';
  const owner = event.owner_id !== me.id && users.find((user) => user.id === event.owner_id)?.display_name;
  const answer = { pending: 'invito senza risposta', tentative: 'hai risposto forse', declined: 'hai rifiutato', accepted: '' }[event.guests.find((guest) => guest.user_id === me.id)?.status ?? 'accepted'];
  return [title, when, event.location, classes.find((klass) => klass.id === event.class_id)?.name, owner && `di ${owner}`, answer].filter(Boolean).join(', ');
}

/** Gli orari di un riquadro: sempre quelli dell'appuntamento intero, anche nel pezzo del giorno dopo. */
export const timeOf = (/** @type {Desk} */ desk, /** @type {Entry} */ { event, start, end }) => (event.all_day ? '' : hours(desk.tz(), start, end));

/** Tutto ciò che di un appuntamento si vede, si ascolta o serve premendolo: finché è uguale il suo riquadro resta quello. `more` è ciò che dipende da dove sta. */
export const signOf = (/** @type {Desk} */ desk, /** @type {Entry} */ entry, /** @type {unknown[]} */ ...more) =>
  JSON.stringify([spoken(desk, entry.event, desk.words().when(entry)), lookOf(desk.context, entry.event), entry.event.rev, entry.event.can, more]);

/**
 * Il riquadro di un appuntamento, nelle ore, nella fascia e nel mese: premuto si apre, il tasto destro ne mostra il menu, e fermandosi sopra si legge anche ciò che non ci sta.
 * Un "Occupato" non si apre: a chi ascolta lo dice un testo nascosto, perché non è un comando.
 * @param {Desk} desk
 * @param {Entry} entry
 * @param {Record<string, any>} props
 * @param {(Node | string | null | false)[]} face
 */
export function pressable(desk, entry, props, ...face) {
  const { event } = entry;
  const look = lookOf(desk.context, event);
  const label = spoken(desk, event, desk.words().when(entry));
  const all = { ...props, 'data-entry': entry.id, 'data-kind': look.kind, title: [look.title, timeOf(desk, entry), event.location].filter(Boolean).join('\n'), style: { '--c': look.color, ...props.style } };
  if (look.kind === 'busy') return h('div', all, h('span', { class: 'hidden-text' }, label), face);
  return h('button', {
    ...all, type: 'button', tabindex: -1, 'aria-label': label, onclick: (/** @type {any} */ press) => desk.open(event, press.currentTarget), oncontextmenu: (/** @type {any} */ press) => desk.menu(press, event),
  }, face);
}

/** "domani, venerdì 25 dicembre, 3 appuntamenti". */
export function spokenDay(/** @type {Desk} */ desk, /** @type {number} */ day) {
  const count = desk.store.day(day).length;
  const near = ['ieri', 'oggi', 'domani'][day - desk.today() + 1];
  return [near, desk.words().day(day), count === 0 ? 'nessun appuntamento' : count === 1 ? '1 appuntamento' : `${count} appuntamenti`].filter(Boolean).join(', ');
}
/** I "+3" detti a voce. */
export const others = (/** @type {number} */ count) => (count === 1 ? 'Un altro appuntamento' : `Altri ${count} appuntamenti`);

/** Chi c'è oltre a me: chi l'ha creato, poi gli invitati che non hanno rifiutato. */
function people(/** @type {import('../parts.js').Context} */ { me, users }, /** @type {Occurrence} */ event) {
  const ids = new Set([event.owner_id, ...event.guests.filter((guest) => guest.status !== 'declined').map((guest) => guest.user_id)]);
  ids.delete(me.id);
  const known = users.filter((user) => ids.has(user.id)).sort((a, b) => Number(b.id === event.owner_id) - Number(a.id === event.owner_id));
  if (!known.length) return null;
  return h('span', { class: 'cal-people', title: known.map((user) => user.display_name).join(', ') }, known.slice(0, 3).map(avatar), known.length > 3 && h('span', { class: 'cal-plus' }, `+${known.length - 3}`));
}

/**
 * La riga di un appuntamento in un elenco: l'agenda, il giorno scelto nel mese, la ricerca. `prefix` distingue gli elenchi.
 * @param {Desk} desk
 * @param {Entry} entry
 * @param {number} day
 * @param {string} prefix
 * @returns {Item}
 */
export function row(desk, entry, day, prefix) {
  const { event } = entry;
  const look = lookOf(desk.context, event);
  const [lead, detail] = desk.words().rowTime(entry, day);
  const id = `${prefix}-${day}-${entry.id}`;
  const past = isPast(entry, desk.now());
  const label = spoken(desk, event, spokenTime(desk.tz(), entry, day));
  const content = () => [
    h('span', { class: /^\d/.test(lead) ? 'cal-time' : 'cal-time cal-whole' }, h('b', {}, lead), detail && h('span', {}, detail)),
    h('span', { class: 'cal-stripe', 'data-kind': look.kind }),
    h('span', { class: 'cal-what' },
      h('span', { class: 'cal-title' }, look.title), event.location && h('span', { class: 'cal-place' }, event.location),
      h('span', { class: 'cal-about' }, h('span', { class: look.known ? 'cal-class' : '' }, look.source),
        event.occurrence !== null && look.kind !== 'busy' && icon('repeat'), event.reminders.length > 0 && icon('bell'), look.kind === 'waiting' && 'Da confermare')),
    people(desk.context, event),
  ];
  const props = { id, class: 'cal-row', 'data-kind': look.kind, 'data-past': past ? '' : null, style: { '--c': look.color } };
  return {
    key: id, sign: JSON.stringify([label, lead, detail, look, past, event.reminders.length, event.occurrence, event.guests, event.rev, event.can]),
    make: () => h('li', {}, look.kind === 'busy' ? h('div', props, h('span', { class: 'hidden-text' }, label), h('span', { class: 'cal-row-face', 'aria-hidden': true }, content())) : h('button', {
      ...props, type: 'button', 'aria-label': label, title: event.title,
      onclick: (/** @type {any} */ press) => desk.open(event, press.currentTarget), oncontextmenu: (/** @type {any} */ press) => desk.menu(press, event),
    }, content())),
  };
}

/** Un giorno senza nulla, o l'ora di adesso, in un elenco. @returns {Item} */
export const emptyRow = (/** @type {number} */ day) => ({ key: `vuoto-${day}`, sign: '', make: () => h('li', { class: 'cal-none' }, 'Nessun appuntamento') });
/** @returns {Item} */
export function nowRow(/** @type {Desk} */ desk) {
  const time = clock(desk.tz(), desk.now());
  return { key: 'adesso', sign: time, make: () => h('li', { class: 'cal-present' }, h('span', { class: 'hidden-text' }, `Adesso, ${time}`), h('span', { 'aria-hidden': true }, time)) };
}

/**
 * Una cosa da mostrare: `key` dice chi è, `sign` tutto ciò che se ne vede. Con lo stesso `sign` l'elemento resta quello; `place` lo mette al suo posto, ogni volta.
 * @typedef {{ key: string, sign: string, make: () => HTMLElement, place?: (element: any) => void }} Item
 */
/** @type {WeakMap<Element, Map<string, { sign: string, element: HTMLElement }>>} */
const shown = new WeakMap();
/**
 * Riempie un contenitore tenendo gli elementi che non sono cambiati: chi li sta guardando, premendo o leggendo non perde il posto.
 * Se quello con il fuoco è cambiato, il fuoco passa a quello nuovo con lo stesso id.
 */
export function keep(/** @type {HTMLElement} */ container, /** @type {Item[]} */ items) {
  const before = shown.get(container);
  /** @type {Map<string, { sign: string, element: HTMLElement }>} */
  const after = new Map();
  const focused = container.contains(document.activeElement) ? document.activeElement : null;
  for (const { key, sign, make, place } of items) {
    const old = before?.get(key);
    const one = old?.sign === sign ? old : { sign, element: make() };
    place?.(one.element);
    after.set(key, one);
  }
  shown.set(container, after);
  const wanted = [...after.values()].map(({ element }) => element);
  const kept = new Set(wanted);
  for (const child of [...container.children]) if (!kept.has(/** @type {HTMLElement} */ (child))) child.remove();
  wanted.forEach((element, i) => {
    if (container.children[i] !== element) container.insertBefore(element, container.children[i] ?? null);
  });
  if (focused && focused !== document.activeElement) document.getElementById(focused.id)?.focus({ preventScroll: true });
}

/** I nomi dei giorni sopra un mese, dal primo della settimana di chi guarda. A chi ascolta li dice già ogni casella. */
export const weekdayNames = (/** @type {import('./week.js').Week} */ { first, weekend }) =>
  h('div', { class: 'cal-names', 'aria-hidden': true }, Array.from({ length: 7 }, (_, i) => (first + i) % 7).map((day) => h('span', { 'data-rest': weekend.has(day) ? '' : null }, WEEKDAYS[day].slice(0, 3))));
