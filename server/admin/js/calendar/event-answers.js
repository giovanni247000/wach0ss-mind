import { h } from '../dom.js';
import { icon } from '../icons.js';

/** @typedef {import('./time.js').Answer} Answer */

/**
 * I tre pulsanti per rispondere a un invito. La risposta di adesso resta segnata, e si può cambiare.
 * @param {{ status: Answer | undefined, isCommand?: boolean, onpick: (status: Answer) => void }} options `isCommand`: dove si legge un invito sono comandi ("Accetta"), nel dettaglio parla chi risponde ("Accetto")
 */
export const answerButtons = ({ status, isCommand = false, onpick }) =>
  h('div', { class: 'event-answers', role: 'group', 'aria-label': 'La tua risposta' }, /** @type {[Answer, string][]} */ ([['accepted', isCommand ? 'Accetta' : 'Accetto'], ['tentative', 'Forse'], ['declined', isCommand ? 'Rifiuta' : 'Rifiuto']])
    .map(([value, label]) => h('button', { type: 'button', 'aria-pressed': isCommand ? null : String(value === status), onclick: () => onpick(value) }, value === status && icon('check'), label)));
