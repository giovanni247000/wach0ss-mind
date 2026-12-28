import { tell } from '../dialogs.js';
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { avatar, byName } from '../parts.js';
import { money } from './money.js';

// Chi ha contribuito a una spesa: sceglierlo, rileggerlo, e quanto ha messo ognuno.

/** @typedef {import('../parts.js').Context} Context */

export const PARTS_NOTE = 'Ogni importo è diviso in parti uguali tra chi ha contribuito.';
const userOf = (/** @type {Context} */ { users }, /** @type {string} */ who) => users.find(({ id }) => id === who);

/** `who` è una persona, `former` o `unknown`. */
export const whoName = (/** @type {Context} */ context, /** @type {string} */ who) =>
  who === context.me.id ? 'Tu' : who === 'unknown' ? 'Non indicato' : userOf(context, who)?.display_name ?? 'Chi ha lasciato il server';
export function whoMark(/** @type {Context} */ context, /** @type {string} */ who) {
  const user = userOf(context, who);
  return user ? avatar(user) : h('span', { class: 'avatar nobody', 'aria-hidden': true }, icon('person'));
}
export const whoColor = (/** @type {Context} */ context, /** @type {string} */ who) => userOf(context, who)?.color ?? '#7f8c8c';

/** Se c'è solo chi guarda, dirlo non serve. */
export const tellsMore = (/** @type {Context} */ { me }, /** @type {{ key: string }[]} */ parts) => parts.some(({ key }) => key !== 'unknown' && key !== me.id);

/** Facce piccole, accanto a ciò che si è pagato insieme. */
export function faces(/** @type {Context} */ context, /** @type {string[]} */ people) {
  const users = people.flatMap((id) => userOf(context, id) ?? []);
  return h('span', { class: 'faces' }, h('span', { class: 'hidden-text' }, `con ${users.map(({ id }) => whoName(context, id)).join(', ')}`), users.slice(0, 3).map(avatar), users.length > 3 && h('span', { 'aria-hidden': true }, `+${users.length - 3}`));
}

/**
 * Quanto pesa una voce sul totale: chi o che cosa, la percentuale, l'importo e una barra. Con `onclick` si tocca.
 * @param {{ mark: import('../dom.js').Child, name: string, amount: number, total: number, currency: string, color: string, onclick?: () => void, [attribute: string]: any }} options
 */
export function shareLine({ mark, name, amount, total, currency, color, onclick, ...attributes }) {
  const part = (amount / Math.max(1, total)) * 100;
  const content = [
    mark, h('span', { class: 'share-name' }, name), h('span', { class: 'number' }, part > 0 && part < 0.5 ? '<1%' : `${Math.round(part)}%`), h('span', { class: 'amount' }, money(Math.round(amount), currency)),
    h('span', { class: 'share-bar', 'aria-hidden': true, style: { '--w': `${Math.max(1, part).toFixed(1)}%`, '--c': color } }),
  ];
  return h('li', {}, onclick ? h('button', { type: 'button', class: 'share-line', onclick, ...attributes }, content) : h('div', { class: 'share-line' }, content));
}

/**
 * Le persone del server, da scegliere toccandole. Contribuire non fa vedere la spesa: quello lo decide la classe.
 * @param {Context} context
 * @param {{ value: string[], former: number, onpick: () => void }} options `former`: quante hanno contribuito e non hanno più un account
 */
export function peoplePicker(context, { value, former, onpick }) {
  const problem = h('p', { class: 'problem', hidden: true });
  const note = h('p', { class: 'hint', 'aria-live': 'polite' });
  const legend = h('legend');
  const isMe = (/** @type {{ id: string }} */ { id }) => Number(id === context.me.id);
  const all = context.users.filter(({ id, active }) => active || value.includes(id)).sort((a, b) => isMe(b) - isMe(a) || byName(a, b));
  const inputs = all.map(({ id }) => h('input', {
    type: 'checkbox', name: 'people', id: `c-people-${id}`, value: id, checked: value.includes(id),
    onchange: () => {
      tell(problem, '');
      onpick();
    },
  }));
  const chosen = () => /** @type {string[]} */ (inputs.filter(({ checked }) => checked).map((input) => input.value)).sort();
  return {
    name: 'people', input: inputs,
    // Chi è solo sul server non ha nessuno tra cui scegliere.
    element: h('fieldset', { class: 'field', hidden: all.length < 2 }, legend, h('div', { class: 'people-options' }, all.map((user, i) => h('label', {}, inputs[i], h('span', {}, avatar(user), whoName(context, user.id))))), note, problem),
    get value() {
      return chosen();
    },
    set value(ids) {
      for (const input of inputs) input.checked = ids.includes(input.value);
    },
    problem: (/** @type {string} */ text) => tell(problem, text),
    valid: () => true,
    focus: () => inputs[0]?.focus(),
    /** Quanto fa a testa. */
    explain(/** @type {{ isSubscription: boolean, amount: number | null, currency: string }} */ { isSubscription, amount, currency }) {
      const count = chosen().length + former;
      legend.textContent = isSubscription ? 'Chi contribuisce' : 'Chi ha contribuito';
      note.textContent = !count ? 'Facoltativo: serve ai totali per persona.' : count > 1 && amount ? `In parti uguali: ${money(Math.floor(amount / count), currency)} a testa${isSubscription ? ', a ogni rinnovo' : ''}.` : '';
      note.hidden = !note.textContent;
    },
  };
}
