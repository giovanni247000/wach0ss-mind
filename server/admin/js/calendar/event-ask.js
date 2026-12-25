import { dialog } from '../dialogs.js';
import { h } from '../dom.js';
import { lossOf, titleOf } from './event-words.js';

// Le domande di un appuntamento: quali date toccare, se eliminare, se buttare via ciò che si è scritto. Un pulsante per risposta, e niente parte finché non se ne preme uno.

/** @typedef {import('./time.js').Occurrence} Occurrence */
/** @typedef {import('./draft.js').Scope} Scope */

/**
 * Una domanda con poche risposte.
 * @template T
 * @param {{ title: string, about?: string | undefined, choices: [value: T, label: string][], danger?: boolean, cancel?: string, stays?: import('../dialogs.js').Stay }} options con `danger` il fuoco parte da chi rinuncia
 * @returns {Promise<T | undefined>} la risposta, o `undefined` se si è rinunciato
 */
const pick = ({ title, about, choices, danger = false, cancel = 'Annulla', stays = 'page' }) => dialog(title, (close) => {
  const isOne = choices.length === 1;
  return [
    about && h('p', {}, about),
    h('div', {
      class: isOne ? 'actions' : 'event-choices',
      // Chi tiene premuto Invio nel modulo non deve rispondere a una domanda che non ha ancora letto.
      onkeydown: (/** @type {KeyboardEvent} */ event) => event.repeat && event.preventDefault(),
    }, choices.map(([value, label]) => h('button', { type: 'button', class: !danger ? '' : isOne ? 'danger' : 'danger-quiet', onclick: () => close(value) }, label)),
    h('button', { type: 'button', autofocus: danger, onclick: () => close() }, cancel)),
  ];
}, { class: 'event-question', stays });

/** @type {Record<Scope, string>} */
const DATES = { one: 'Solo questo', following: 'Questo e i successivi', all: 'Tutti' };
const choicesOf = (/** @type {Scope[]} */ scopes) => scopes.map((scope) => /** @type {[Scope, string]} */ ([scope, DATES[scope]]));

/** A quali date applicare ciò che si è scritto nel modulo. */
export const askWhichToChange = (/** @type {Scope[]} */ scopes) => pick({
  title: 'A quali date vuoi applicare le modifiche?', choices: choicesOf(scopes),
  about: scopes.includes('one') ? undefined : 'Classe, invitati e ripetizione valgono per tutta la serie: non si possono cambiare in una data sola.',
});

/** Quali date spostare. */
export const askWhichToMove = () => pick({ title: 'Questo appuntamento si ripete', about: 'Quali date vuoi spostare?', choices: choicesOf(['one', 'following', 'all']) });

/** Se eliminare, e quali date: dice che cosa si perde e per chi. */
export function askWhichToRemove(/** @type {import('../parts.js').Context} */ context, /** @type {Occurrence} */ event) {
  /** @type {[Scope, string][]} */
  const choices = event.occurrence === null ? [['all', 'Elimina']] : [['one', 'Elimina solo questo'], ['following', 'Elimina questo e i successivi'], ['all', 'Elimina tutti']];
  return pick({ title: event.occurrence === null ? `Elimina “${titleOf(event)}”?` : 'Questo appuntamento si ripete', about: lossOf(context, event), choices, danger: true });
}

/** Se buttare via ciò che si è scritto. */
export const askToDiscard = (/** @type {boolean} */ isNew) => pick({
  title: isNew ? 'Scartare questo appuntamento?' : 'Scartare le modifiche?', choices: [[true, isNew ? 'Scarta l\'appuntamento' : 'Scarta le modifiche']], danger: true, cancel: 'Continua a scrivere', stays: 'session',
});
