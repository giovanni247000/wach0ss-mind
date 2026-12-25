import { h } from '../dom.js';
import { counted } from '../format.js';
import { dayNumber, entry } from './time.js';
import { capital, describe, length, words } from './words.js';
import { cityOf } from './zones.js';

// Un appuntamento a parole: quando, ogni quanto, chi, che cosa si perde eliminandolo, e il testo da mandare a chi non usa Mind.

/** @typedef {import('./time.js').Occurrence} Occurrence */
/** @typedef {import('./time.js').Answer} Answer */
/** @typedef {import('../parts.js').Context} Context */

/** Un testo come lo si cerca: senza accenti, apostrofi e maiuscole. */
export const plain = (/** @type {string} */ text) => text.normalize('NFD').replace(/\p{M}|['’]/gu, '').toLocaleLowerCase('it');

export const titleOf = (/** @type {Occurrence} */ event) => event.title || 'Senza titolo';
/** La classe di un appuntamento, se chi guarda la conosce: chi è solo invitato può non vederla. */
export const classOf = (/** @type {Context} */ { classes }, /** @type {string | null} */ id) => classes.find((klass) => klass.id === id && klass.area === 'calendar');
/** Una persona da mostrare; di chi non c'è più resta un segno. */
export const personOf = (/** @type {Context} */ { users }, /** @type {string} */ id) => users.find((user) => user.id === id) ?? { id, display_name: '?', color: 'var(--soft)' };
export const nameOf = (/** @type {Context} */ { users }, /** @type {string} */ id) => users.find((user) => user.id === id)?.display_name ?? 'Utente eliminato';
export const answerOf = (/** @type {Context} */ { me }, /** @type {Occurrence} */ event) => event.guests.find((guest) => guest.user_id === me.id)?.status;

/** Le frasi di un appuntamento, per chi guarda dal fuso `tz` nel giorno `today`. */
export function sayings(/** @type {Occurrence} */ event, /** @type {string} */ tz, /** @type {number} */ today) {
  const say = words(tz, today);
  const one = entry(event, tz);
  const days = one.last - one.first + 1;
  return {
    /** "giovedì 24 dicembre, 9:00–10:30" */
    when: say.when(one),
    lasting: event.all_day ? (days > 1 ? counted(days, 'giorno', 'giorni') : 'Tutto il giorno') : length(one.start, one.end),
    /** L'orario nel fuso dell'appuntamento, se è diverso. */
    elsewhere: say.elsewhere(one, cityOf(event.tz)),
    /** Il giorno della regola è quello della chiave: la data può essere stata spostata da sola. */
    repeats: event.recurrence && capital(describe(event.recurrence, event.occurrence ? dayNumber(event.occurrence) : one.first, today)),
  };
}

/** Un orario non va a capo a metà. */
export const unbroken = (/** @type {string} */ text) => text.split(/(\S*–\S*)/).map((part, i) => (i % 2 ? h('span', { class: 'event-unbroken' }, part) : part));

/** Un appuntamento come testo. */
export function shareText(/** @type {Occurrence} */ event, /** @type {string} */ tz, /** @type {number} */ today) {
  const { when, elsewhere, repeats } = sayings(event, tz, today);
  return [titleOf(event), capital(when), elsewhere && `(${elsewhere})`, repeats, event.location, event.notes && `\n${event.notes}`].filter(Boolean).join('\n');
}

/** Che cosa ha risposto una persona; di sé stessi si parla in seconda persona. */
export const answerText = (/** @type {Answer} */ status, /** @type {boolean} */ isMe) =>
  ({ pending: isMe ? 'Non hai ancora risposto' : 'Non ha ancora risposto', accepted: isMe ? 'Hai accettato' : 'Ha accettato', tentative: 'Forse', declined: isMe ? 'Hai rifiutato' : 'Ha rifiutato' })[status];

/** Che cosa vuol dire per gli altri mettere un appuntamento in una classe. */
export const AUDIENCE = {
  shared: 'Lo vedono gli altri.',
  busy: 'Gli altri vedono solo “Occupato” e l\'orario. In Mind il resto non lo vede nemmeno chi amministra il server.',
  personal: 'Lo vedi solo tu. In Mind non lo vede nemmeno chi amministra il server.',
};

/** Chi altro se ne accorge, se lo si elimina. */
export function lossOf(/** @type {Context} */ context, /** @type {Occurrence} */ event) {
  const scope = classOf(context, event.class_id)?.scope ?? 'personal';
  const loss = event.guests.length || event.owner_id !== context.me.id ? 'Sparisce anche dal calendario delle altre persone.'
    : { shared: 'Sparisce anche per chi vede questa classe.', busy: 'Gli altri non vedranno più “Occupato” in quell\'orario.', personal: 'Lo vedi solo tu.' }[scope];
  return event.occurrence === null ? loss : `${loss} Solo “Elimina tutti” si può annullare.`;
}
