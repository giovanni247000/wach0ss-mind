import { ApiError } from '../api.js';
import { iconButton, textButton } from '../controls.js';
import { dialog, messageOf } from '../dialogs.js';
import { h, swap, throttle } from '../dom.js';
import { icon } from '../icons.js';
import { avatar, empty, failure, skeleton, tile } from '../parts.js';
import { report } from '../report.js';
import { answerButtons } from './event-answers.js';
import { readDate } from './event-dates.js';
import { linked, placeLink } from './event-links.js';
import { openPanel } from './event-panel.js';
import { answerOf, answerText, classOf, nameOf, personOf, sayings, titleOf, unbroken } from './event-words.js';
import { capital, reminder } from './words.js';

// Tutto di un appuntamento: quando, dove, con chi, e che cosa se ne può fare. Si apre con ciò che si sa già, e resta aggiornato finché è aperto.

/** @typedef {import('./time.js').Occurrence} Occurrence */
/** @typedef {import('./time.js').Answer} Answer */
/** @typedef {import('./changes.js').Board} Board */
/**
 * @typedef {{
 *   edit: (event: Occurrence) => unknown, remove: (event: Occurrence) => unknown, respond: (event: Occurrence, status: Answer) => Promise<boolean>, share: (event: Occurrence) => unknown,
 * }} Actions `respond` rende vero se il server ha accettato
 */

const outside = (/** @type {string} */ href, /** @type {string} */ hint, /** @type {import('../dom.js').Child[]} */ ...children) =>
  h('a', { href, title: hint || null, ...(href.startsWith('http') ? { target: '_blank', rel: 'noopener noreferrer' } : {}) }, ...children);
const row = (/** @type {string} */ name, /** @type {import('../dom.js').Child[]} */ ...children) => h('div', { class: 'event-row' }, icon(name), h('div', {}, ...children));

/** @param {Board} board @param {Occurrence} event */
function headline({ context, tz, today }, event) {
  const klass = classOf(context, event.class_id);
  const { when, lasting, elsewhere, repeats } = sayings(event, tz(), today());
  return [
    h('h3', { class: answerOf(context, event) === 'declined' ? 'event-name event-refused' : 'event-name' }, titleOf(event)),
    klass && h('p', { class: 'event-class' }, tile(klass), klass.name),
    row('clock', h('p', { class: 'event-when' }, unbroken(capital(when))), lasting && h('p', { class: 'hint' }, lasting), elsewhere && h('p', { class: 'hint' }, unbroken(capital(elsewhere)))),
    (repeats || event.exception) && row('repeat', repeats && h('p', {}, repeats), event.exception && h('p', { class: 'hint' }, 'Questa data è diversa dalle altre della serie')),
  ];
}

/** Luogo, promemoria, note. @param {Occurrence} event */
function facts({ location, reminders, notes, all_day }) {
  const { href, isMap } = placeLink(location);
  return [
    location && row(isMap ? 'place' : 'link', h('p', {}, outside(href, isMap ? 'Cerca su Google Maps' : href, location))),
    reminders.length > 0 && row('bell', [...reminders].sort((a, b) => a - b).map((minutes) => h('p', {}, reminder(minutes, all_day)))),
    notes && row('note', h('p', { class: 'event-notes' }, linked(notes).map((piece) => (typeof piece === 'string' ? piece : outside(piece.href, '', piece.text))))),
  ];
}

/** Chi organizza, chi è invitato e che cosa ha risposto. @param {Board} board @param {Occurrence} event */
function people({ context }, { owner_id, guests, reminders }) {
  if (!guests.length && owner_id === context.me.id) return null;
  const person = (/** @type {string} */ id, /** @type {string} */ about, /** @type {Answer} */ status = 'pending') => h('li', { class: 'event-person' },
    avatar(personOf(context, id)), h('span', { class: 'event-person-name' }, id === context.me.id ? 'Tu' : nameOf(context, id), h('span', { class: 'hint' }, about)),
    status !== 'pending' && h('span', { class: status === 'accepted' ? 'event-yes' : 'event-maybe' }, status === 'tentative' ? '?' : icon(status === 'accepted' ? 'check' : 'close')));
  return h('section', {}, h('h3', {}, 'Persone'),
    h('ul', { class: 'event-people' }, person(owner_id, owner_id === context.me.id ? 'Organizzi' : 'Organizza'), guests.map(({ user_id, status }) => person(user_id, answerText(status, user_id === context.me.id), status))),
    reminders.length > 0 && guests.length > 0 && h('p', { class: 'hint' }, 'I promemoria suonano a chi organizza e a chi non ha rifiutato.'));
}

const NARROW = '(max-width: 56rem)';

/**
 * @param {Board} board
 * @param {{ id: string, occurrence: string | null, known?: Occurrence | undefined, box: (() => import('./event-panel.js').Box) | undefined, actions: Actions, onclose: () => void }} options
 *   `box` è dove sta ciò che si è premuto: senza, o su uno schermo stretto, il dettaglio è una finestra. `onclose` quando lo chiude chi guarda, non quando lo chiude la pagina
 */
export function openDetail(board, { id, occurrence, known, box, actions, onclose }) {
  const { context } = board;
  const end = new AbortController();
  const signal = AbortSignal.any([board.signal, end.signal]);
  let event = known ?? null;
  /** Perché non si vede l'appuntamento: non c'è più, o non è arrivato. @type {unknown} */
  let trouble = null;
  let isGone = false;
  /** La risposta che sta partendo. @type {Answer | null} */
  let answering = null;
  /** Cresce a ogni lettura e a ogni modifica fatta qui: una risposta partita prima non deve rimettere i dati vecchi. */
  let version = 0;
  let drawn = '';

  const body = h('div', { class: 'event-body' });
  const editButton = textButton({ icon: 'edit', label: 'Modifica', class: 'quiet', hidden: true, onclick: () => event && actions.edit(event) });
  const tools = h('div', { class: 'event-tools' }, editButton, iconButton({ icon: 'close', label: 'Chiudi', onclick: () => dismiss() }));

  async function load() {
    const turn = ++version;
    try {
      const fresh = await readDate({ id, occurrence }, signal);
      if (turn === version) [event, trouble, isGone] = [fresh, null, false];
    } catch (error) {
      if (turn !== version || signal.aborted) return;
      isGone = error instanceof ApiError && error.status === 404;
      // Se il server non risponde resta ciò che si vedeva: che non risponde lo dice già la striscia in alto.
      trouble = event ? null : error;
    }
    draw();
  }

  async function answer(/** @type {Answer} */ status) {
    if (!event || answering || answerOf(context, event) === status) return;
    answering = status;
    draw();
    const isDone = await actions.respond(event, status);
    answering = null;
    if (isDone) {
      version++;
      event = { ...event, guests: event.guests.map((guest) => (guest.user_id === context.me.id ? { ...guest, status } : guest)) };
    }
    draw();
  }

  function content(/** @type {Occurrence} */ one) {
    const [mine, isMine] = [answerOf(context, one), one.owner_id === context.me.id];
    const now = answering ?? mine;
    return [
      headline(board, one),
      mine && h('section', {}, h('h3', {}, 'La tua risposta'), answerButtons({ status: now, onpick: (status) => void answer(status) }), one.occurrence !== null && h('p', { class: 'hint' }, 'Vale per tutte le date.')),
      facts(one),
      people(board, one),
      h('div', { class: 'event-actions' },
        textButton({ icon: 'share', label: 'Condividi come testo', class: 'quiet', onclick: () => actions.share(one) }),
        !isMine && context.me.role !== 'admin' && textButton({ icon: 'report', label: 'Segnala a chi amministra', class: 'quiet', onclick: () => void report(context, {
          type: 'event', id: one.id, occurrence: one.occurrence, name: titleOf(one), ownerId: one.owner_id, mayBePrivate: classOf(context, one.class_id)?.scope !== 'shared',
        }) }),
        one.can.delete && textButton({ icon: 'trash', label: 'Elimina', class: 'quiet event-remove', onclick: () => actions.remove(one) })),
    ];
  }

  function draw() {
    if (signal.aborted) return;
    // Un segnale che qui non cambia nulla non deve togliere la selezione a chi sta copiando un indirizzo.
    const state = JSON.stringify([event, isGone, answering, board.tz(), board.today(), context.users, context.classes, trouble && messageOf(trouble)]);
    if (state === drawn) return;
    drawn = state;
    editButton.hidden = isGone || !event?.can.edit;
    swap(body, isGone ? empty(h('h3', {}, 'Questo appuntamento non c\'è più'), 'È stato eliminato o spostato, oppure non è più condiviso con te.') : event ? content(event) : trouble ? failure(trouble, retry) : skeleton(4));
    panel?.place();
  }
  function retry() {
    trouble = null;
    draw();
    void load();
  }

  /** @type {ReturnType<typeof openPanel> | null} */
  let panel = null;
  const narrow = matchMedia(NARROW);
  function show() {
    if (box && !narrow.matches && !document.querySelector('dialog')) {
      panel = openPanel({ title: 'Appuntamento', content: [tools, body], box, ondismiss: dismiss });
      return;
    }
    void dialog('Appuntamento', (shut) => {
      end.signal.addEventListener('abort', () => shut(), { once: true });
      return [tools, body];
    }, { class: 'event-window', stays: 'page' }).then(() => dismiss());
  }
  function close() {
    end.abort();
    panel?.close();
  }
  function dismiss() {
    if (signal.aborted) return;
    close();
    onclose();
  }

  draw();
  show();
  void load();
  const refresh = throttle(() => void (signal.aborted || load()), () => 200);
  context.live.on(['calendar', 'classes', 'users'], refresh, signal);
  context.onrights(draw, signal);
  board.signal.addEventListener('abort', close, { signal: end.signal });
  // Stringendo la finestra del browser il riquadro non avrebbe più posto: diventa una finestra.
  narrow.addEventListener('change', () => {
    if (!narrow.matches || !panel) return;
    panel.close();
    panel = null;
    show();
  }, { signal });

  return {
    is: (/** @type {string} */ otherId, /** @type {string | null} */ key) => id === otherId && occurrence === key,
    /** Una modifica fatta qui: la data com'è adesso, che può avere un altro nome, o `null` se non esiste più. */
    follow(/** @type {Occurrence | null} */ fresh) {
      if (!fresh) return dismiss();
      version++;
      const isRenamed = id !== fresh.id || occurrence !== fresh.occurrence;
      [event, id, occurrence, isGone] = [fresh, fresh.id, fresh.occurrence, false];
      draw();
      if (isRenamed) board.open(id, occurrence, { replace: true });
    },
    close,
  };
}
