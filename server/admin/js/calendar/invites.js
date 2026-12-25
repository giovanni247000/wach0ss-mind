import { api } from '../api.js';
import { dialog } from '../dialogs.js';
import { h, nodes, throttle } from '../dom.js';
import { icon } from '../icons.js';
import { avatar } from '../parts.js';
import { answerButtons } from './event-answers.js';
import { nameOf, personOf, sayings, titleOf, unbroken } from './event-words.js';
import { idOf } from './time.js';

// Gli inviti a cui manca una risposta: il primo in cima all'agenda, una riga sopra le altre viste, tutti in una finestra. Vengono dal loro elenco, non da ciò che si sta guardando.

/** @typedef {import('./time.js').Occurrence} Occurrence */
/** @typedef {import('./time.js').Answer} Answer */
/** @typedef {import('./changes.js').Board} Board */
/** Ciò che si vede con gli inviti `all`; `answer` risponde a uno, `isAnswer` dice se si ridisegna perché si è risposto. @typedef {(all: Occurrence[], answer: (event: Occurrence, status: Answer) => void, isAnswer: boolean) => import('../dom.js').Child[]} Content */

/** Risposto a un invito, al suo posto arriva il prossimo: per un momento i pulsanti non rispondono, o un doppio clic accetterebbe anche quello. */
const SETTLING = 350;

/** @param {Board} board @param {(event: Occurrence, status: Answer) => Promise<unknown>} respond */
export function openInvites(board, respond) {
  const { context, signal } = board;
  /** @type {Occurrence[]} */
  let invites = [];
  /** Quelli a cui si sta rispondendo: spariscono subito, e tornano se il server rifiuta. @type {Set<string>} */
  const leaving = new Set();
  /** Chi li mostra. @type {Set<(isAnswer: boolean) => void>} */
  const views = new Set();
  const tell = (isAnswer = false) => views.forEach((draw) => draw(isAnswer));

  let latest = 0;
  async function load() {
    const turn = ++latest;
    const answer = await api.get('/calendar/invites', signal).catch(() => null); // resta ciò che si sapeva, e al prossimo segnale si riprova
    if (!answer || turn !== latest) return;
    invites = answer.items;
    tell();
  }

  /** Riempie `element`, e lo ridisegna solo quando gli inviti cambiano. @param {HTMLElement} element @param {Content} content @param {AbortSignal} [until] */
  function view(element, content, until = signal) {
    let drawn = '';
    const draw = (/** @type {boolean} */ isAnswer) => {
      const all = invites.filter(({ id }) => !leaving.has(id));
      const state = JSON.stringify([all, board.tz(), board.today(), context.users]);
      if (state === drawn) return;
      drawn = state;
      const at = performance.now();
      const hadFocus = element.contains(document.activeElement);
      element.replaceChildren(...nodes(content(all, (event, status) => void (isAnswer && performance.now() - at < SETTLING ? null : respond(event, status)), isAnswer)));
      element.hidden = !element.childElementCount;
      // Il fuoco va su chi invita, non sul pulsante dell'invito dopo.
      if (hadFocus) /** @type {HTMLElement | null} */ (element.querySelector('button') ?? document.querySelector('h1'))?.focus({ preventScroll: true });
    };
    views.add(draw);
    until.addEventListener('abort', () => views.delete(draw));
    draw(false);
    return element;
  }

  /** Ciò che si è premuto per ultimo: il dettaglio si apre lì accanto. @type {{ id: string, element: Element } | null} */
  let pressed = null;
  const open = (/** @type {Occurrence} */ event, /** @type {Element} */ element) => {
    pressed = { id: idOf(event), element };
    board.open(event.id, event.occurrence);
  };
  const invite = (/** @type {Occurrence} */ event, /** @type {Parameters<Content>[1]} */ answer) => h('div', { class: 'event-invite', role: 'group', 'aria-label': titleOf(event) },
    h('button', { type: 'button', class: 'event-invite-about', onclick: (/** @type {any} */ press) => open(event, press.currentTarget) }, avatar(personOf(context, event.owner_id)),
      h('span', {}, h('span', { class: 'event-invite-title' }, titleOf(event)), h('span', { class: 'hint' }, unbroken(`${nameOf(context, event.owner_id)} ti invita: ${sayings(event, board.tz(), board.today()).when}`)))),
    answerButtons({ status: undefined, isCommand: true, onpick: (status) => answer(event, status) }));

  async function openWindow() {
    const end = new AbortController();
    await dialog('Inviti', (close) => [
      view(h('div', { class: 'event-inbox' }), (all, answer, isAnswer) => {
        // Risposto all'ultimo, qui non c'è più niente da fare.
        if (!all.length && isAnswer) close();
        return all.length ? all.map((event) => invite(event, answer)) : [h('p', {}, 'Nessun invito in attesa')];
      }, end.signal),
      h('p', { class: 'hint' }, 'La risposta vale per tutte le date di una serie.'), h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => close() }, 'Chiudi')),
    ], { stays: 'page' });
    end.abort();
  }

  /** @type {Record<'card' | 'line', () => HTMLElement>} */
  const kinds = {
    card: () => view(h('section', { class: 'event-invites', 'aria-label': 'Inviti' }), (all, answer) => [
      all.length > 0 && invite(all[0], answer),
      all.length > 1 && h('button', { type: 'button', class: 'quiet', onclick: openWindow }, all.length === 2 ? 'C\'è un altro invito' : `Ci sono altri ${all.length - 1} inviti`),
    ]),
    line: () => view(h('div', { class: 'event-invites' }), ({ length }) => [length > 0 && h('button', { type: 'button', class: 'event-invite-line', onclick: openWindow },
      icon('inbox'), h('span', {}, length === 1 ? 'Un invito aspetta la tua risposta' : `${length} inviti aspettano la tua risposta`), icon('right'))]),
  };
  /** Uno per tipo: tornando a una vista si riusa. @type {Partial<Record<'card' | 'line', HTMLElement>>} */
  const made = {};
  let isListening = false;

  return {
    element(/** @type {'card' | 'line'} */ kind) {
      if (!isListening) {
        isListening = true;
        void load();
        context.live.on(['calendar', 'classes', 'users'], throttle(() => void (signal.aborted || load()), () => 300), signal);
        context.onrights(() => tell(), signal);
      }
      return (made[kind] ??= kinds[kind]());
    },
    find: (/** @type {string} */ id) => invites.find((event) => event.id === id),
    /** Da quale invito si sta aprendo una data. */
    pressed: (/** @type {{ id: string, occurrence: string | null }} */ date) => (pressed?.id === idOf(date) ? pressed.element : null),
    /** Toglie subito un invito a cui si sta rispondendo. Rende che cosa fare quando si sa com'è andata. */
    leave(/** @type {string} */ id) {
      leaving.add(id);
      tell(true);
      return (/** @type {boolean} */ isDone) => {
        if (isDone) invites = invites.filter((event) => event.id !== id);
        leaving.delete(id);
        tell(isDone);
        if (!isDone) void load();
      };
    },
  };
}
