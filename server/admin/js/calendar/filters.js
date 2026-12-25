import { h, swap } from '../dom.js';
import { avatar, byName, paneGroup, tile } from '../parts.js';

// Che cosa si vuole vedere: di chi, e di quali classi. Vale subito, su ciò che è già arrivato; sul server non parte nulla.

/** @typedef {import('./time.js').Occurrence} Occurrence */
/**
 * Si ricorda chi è spento, non chi è acceso: una persona o una classe nuova compare da sola.
 * - `only`: si è scelto di vedere solo queste persone; `null`: tutte, tranne quelle in `except`
 * - `classes`: le classi nascoste. "Occupato" non dice la sua, quindi resta
 * @typedef {{ only: string[] | null, except: string[], classes: string[] }} Filter
 */

/** @type {Filter} */
export const NONE = { only: null, except: [], classes: [] };

/** Quante cose non si vedono: il numero accanto a "Filtri". */
export const countOf = (/** @type {Filter} */ { only, except, classes }) => classes.length + (only ? 1 : except.length);
export const isActive = (/** @type {Filter} */ filter) => countOf(filter) > 0;
export const showsPerson = (/** @type {Filter} */ { only, except }, /** @type {string} */ id) => (only ? only.includes(id) : !except.includes(id));
/** Un appuntamento è di chi lo ha creato e di chi è tra gli invitati e non ha rifiutato. */
export const shows = (/** @type {Filter} */ filter, /** @type {Occurrence} */ event) =>
  !filter.classes.includes(event.class_id) && (showsPerson(filter, event.owner_id) || event.guests.some((guest) => guest.status !== 'declined' && showsPerson(filter, guest.user_id)));

const flip = (/** @type {string[]} */ list, /** @type {string} */ id) => (list.includes(id) ? list.filter((other) => other !== id) : [...list, id]);
export const flipClass = (/** @type {Filter} */ filter, /** @type {string} */ id) => ({ ...filter, classes: flip(filter.classes, id) });
/** `everyone`: le persone tra cui si sceglie. Riaccese tutte si torna a "tutti", così chi arriva dopo si vede. @returns {Filter} */
export function flipPerson(/** @type {Filter} */ filter, /** @type {string} */ id, /** @type {string[]} */ everyone) {
  if (!filter.only) return { ...filter, except: flip(filter.except, id) };
  const only = flip(filter.only, id);
  return everyone.every((one) => only.includes(one)) ? { ...filter, only: null, except: [] } : { ...filter, only };
}
/** Toglie chi non c'è più: se restasse solo chi è stato eliminato, il calendario sembrerebbe vuoto senza motivo. @returns {Filter} */
export function keepKnown(/** @type {Filter} */ { only, except, classes }, /** @type {string[]} */ people, /** @type {string[]} */ known) {
  const left = only?.filter((id) => people.includes(id)) ?? null;
  return { only: left?.length || !only?.length ? left : null, except: except.filter((id) => people.includes(id)), classes: classes.filter((id) => known.includes(id)) };
}

/** Un filtro letto dalle preferenze, che possono essere di una versione passata. @returns {Filter} */
export function readFilter(/** @type {any} */ saved) {
  const texts = (/** @type {unknown} */ list) => (Array.isArray(list) ? list.filter((id) => typeof id === 'string') : []);
  return { only: Array.isArray(saved?.only) ? texts(saved.only) : null, except: texts(saved?.except), classes: texts(saved?.classes) };
}

/** Un interruttore del riquadro: di chi o di che cosa si tratta, e se si vede. */
const line = (/** @type {{ id: string, color: string, on: boolean, mark: Node, label: string, onflip: () => void }} */ { id, color, on, mark, label, onflip }) =>
  h('li', {}, h('label', { class: 'cal-switch', title: label, style: { '--c': color } }, h('input', { type: 'checkbox', id, checked: on, onchange: onflip }), mark, h('span', { class: 'pane-label', dir: 'auto' }, label)));

/** Persone e classi con i loro interruttori, per il riquadro accanto al menu. */
export function filterPane(/** @type {import('./desk.js').Desk} */ desk) {
  const { context } = desk;
  const [people, classes] = [h('div'), h('div')];
  /** Una scelta sola per tutti: resta al suo posto anche quando è già così, e il fuoco con lei. */
  const all = (/** @type {string} */ id, /** @type {string} */ label, /** @type {boolean} */ isNow, /** @type {Filter} */ next) =>
    h('button', { type: 'button', id, class: 'quiet cal-all', 'aria-pressed': isNow, onclick: () => desk.filter(next) }, label);

  function draw() {
    const filter = desk.filtered();
    const { me } = context;
    const everyone = context.users.filter((user) => user.active || user.id === me.id).sort((a, b) => Number(b.id === me.id) - Number(a.id === me.id) || byName(a, b));
    const shown = context.classes.filter((klass) => klass.area === 'calendar');
    const [hasAll, isAlone] = [!filter.only && !filter.except.length, filter.only?.join() === me.id];
    const both = h('span', {}, all('f-io', 'Solo io', isAlone, { ...filter, only: [me.id], except: [] }), all('f-tutti', 'Tutti', hasAll, { ...filter, only: null, except: [] }));
    swap(people, everyone.length > 1 && paneGroup('Persone', both,
      h('ul', {}, everyone.map((user) => line({
        id: `f-${user.id}`, color: user.color, on: showsPerson(filter, user.id), mark: avatar(user), label: user.id === me.id ? 'Tu' : user.display_name,
        onflip: () => desk.filter(flipPerson(filter, user.id, everyone.map(({ id }) => id))),
      }))),
      h('p', { class: 'hint cal-note' }, 'Un appuntamento è di chi lo ha creato e di chi è tra gli invitati e non ha rifiutato.')));
    swap(classes, shown.length > 0 && paneGroup('Classi', all('f-tutte', 'Tutte', !filter.classes.length, { ...filter, classes: [] }),
      h('ul', {}, shown.map((klass) => line({
        id: `f-${klass.id}`, color: klass.color, on: !filter.classes.includes(klass.id), mark: tile(klass), label: klass.name, onflip: () => desk.filter(flipClass(filter, klass.id)),
      })))));
  }
  return { elements: [people, classes], draw };
}
