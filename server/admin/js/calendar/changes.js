import { ApiError, api } from '../api.js';
import { toast, toastError } from '../dialogs.js';
import { copyText } from '../parts.js';
import { openDetail } from './detail.js';
import { Draft } from './draft.js';
import { openEditor } from './editor.js';
import { askWhichToMove, askWhichToRemove } from './event-ask.js';
import { openTrail, readDate } from './event-dates.js';
import { skipSteps } from './event-hold.js';
import { answerOf, sayings, shareText } from './event-words.js';
import { openInvites } from './invites.js';
import { HOUR, MINUTE, entry, idOf, nextFullHour } from './time.js';
import { cannotAdd, capital } from './words.js';

// Creare, modificare, spostare, eliminare appuntamenti e rispondere agli inviti: le finestre, le domande sulle serie, le richieste, che cosa si dice alla fine e come si annulla.

/** @typedef {import('./time.js').Occurrence} Occurrence */
/** @typedef {import('./time.js').Answer} Answer */
/** @typedef {import('./draft.js').Scope} Scope */
/**
 * Ciò che si vede subito, prima che il server risponda. `id` è `idOf` di una data; `eventId` vale per tutte quelle della serie.
 * @typedef {{ kind: 'add', event: Occurrence } | { kind: 'replace', id: string, event: Occurrence } | { kind: 'drop', id: string } | { kind: 'drop-all', eventId: string }
 *   | { kind: 'drop-from', eventId: string, occurrence: string } | { kind: 'answer', eventId: string, status: Answer }} Effect
 */
/**
 * Il calendario da cui partono le modifiche.
 * - `tz` è il fuso di chi guarda, `today` il giorno di oggi (time.js)
 * - `show` fa vedere subito un effetto. Rende due funzioni: `accept` quando il server ha detto di sì (l'effetto resta finché non arrivano i dati nuovi, e intanto si rileggono), `undo` se ha rifiutato
 * - `reload` rilegge ciò che si sta guardando
 * - `visit` va a un giorno, e a un'ora in minuti; `open` e `close` sono il dettaglio di una data, che sta nell'indirizzo della pagina
 * - `hides`: i filtri attivi nascondono questa data
 * @typedef {{
 *   context: import('../parts.js').Context, tz: () => string, today: () => number, show: (effect: Effect) => { accept: () => void, undo: () => void }, reload: () => void,
 *   visit: (day: number, minute?: number) => void, open: (id: string, occurrence: string | null, options?: { replace?: boolean }) => void, close: () => void, hides: (event: Occurrence) => boolean, signal: AbortSignal,
 * }} Board
 */
/**
 * Ogni azione fa le sue domande, mostra i suoi errori e dice com'è andata: chi la chiama non deve fare altro.
 * - `create` apre il modulo per uno nuovo, con gli orari premuti o senza; si risolve quando si chiude
 * - `detail` apre il dettaglio di una data; `known` è ciò che se ne sa già. `anchor` è il riquadro premuto: su uno schermo largo il dettaglio gli sta accanto. Chiudendosi chiama `board.close`
 * - `reschedule` dopo un trascinamento: gli orari nuovi della data. `shift` sposta di qualche minuto da tastiera o dal menu
 * - `menu`: le voci di un appuntamento. `invites`: l'elemento con gli inviti a cui rispondere, che si aggiorna da solo e sparisce se non ce ne sono; `card` con i pulsanti, `line` una riga sola
 * @typedef {{
 *   create: (times?: { start: number, end: number, all_day?: boolean }) => Promise<void>, edit: (event: Occurrence) => Promise<void>,
 *   detail: (id: string, occurrence: string | null, options?: { known?: Occurrence, anchor?: Element | null }) => { close: () => void },
 *   reschedule: (event: Occurrence, times: { start: number, end: number }) => Promise<void>, shift: (event: Occurrence, minutes: number) => Promise<void>,
 *   remove: (event: Occurrence) => Promise<void>, respond: (event: Occurrence, status: Answer) => Promise<void>,
 *   menu: (event: Occurrence) => import('../controls.js').Item[], invites: (kind: 'card' | 'line') => HTMLElement,
 * }} Changes
 */

/** La classe usata l'ultima volta creando: si ricorda su questo browser. */
const LAST_CLASS = 'calendar.class';
const isGone = (/** @type {unknown} */ error) => error instanceof ApiError && error.status === 404;
/** La data su cui agire; un appuntamento che non si ripete non ne ha. @param {{ occurrence: string | null }} event @returns {Record<string, string>} */
const dateOf = ({ occurrence }) => (occurrence === null ? {} : { occurrence });

/** @returns {Changes} */
export function openChanges(/** @type {Board} */ board) {
  const { context, signal } = board;
  skipSteps(signal);
  const trail = openTrail();
  /** Il dettaglio aperto. @type {ReturnType<typeof openDetail> | null} */
  let view = null;

  /** Dice che cosa è andato storto con le parole del calendario, e rilegge se ciò che si vedeva non è più vero. */
  function explain(/** @type {unknown} */ error) {
    const isConflict = error instanceof ApiError && error.code === 'conflict';
    if (!isConflict && !isGone(error)) return toastError(error);
    toast(isConflict ? 'Intanto qualcuno lo ha modificato: ora vedi la versione aggiornata' : 'Questo appuntamento non c\'è più', true);
    board.reload();
  }

  // Scrivere

  /** @type {Changes['create']} */
  async function create(times) {
    const classes = context.classes.filter((klass) => klass.area === 'calendar' && klass.grant.add);
    if (!classes.length) return toast(cannotAdd(context), true);
    const last = context.prefs.get(LAST_CLASS, '');
    const start = times?.start ?? nextFullHour(board.tz(), Date.now());
    const draft = Draft.fresh({ start, end: times?.end ?? start + HOUR, tz: board.tz(), class_id: (classes.find((klass) => klass.id === last) ?? classes[0]).id });
    if (times?.all_day) draft.setAllDay(true);
    const created = await openEditor(board, { draft, event: null, send: ({ body, key }) => api.post('/calendar/events', body, { key }) });
    if (!created) return;
    context.prefs.set(LAST_CLASS, created.class_id);
    /** @type {Occurrence} */
    const first = { ...created, occurrence: null, exception: false, access: 'full' };
    // Una serie si vede intera quando torna dal server; un appuntamento singolo si può mostrare subito.
    if (created.recurrence) board.reload();
    else board.show({ kind: 'add', event: first }).accept();
    const one = entry(first, board.tz());
    board.visit(one.first, one.segments[0]?.start);
    if (board.hides(first)) toast('Aggiunto, ma i filtri attivi lo nascondono');
  }

  async function edit(/** @type {Occurrence} */ event) {
    if (!event.can.edit) return;
    const now = trail.latest(event);
    const saved = await openEditor(board, { draft: Draft.of(now), event: now, send: (sending) => save(sending.event ?? now, sending) });
    if (saved === undefined) return;
    if (saved) board.show({ kind: 'replace', id: idOf(event), event: saved }).accept();
    else board.reload();
    if (view?.is(event.id, event.occurrence)) view.follow(saved);
  }

  /** Salva i soli campi cambiati. Rende la data com'è adesso, o `null` se non c'è più. @param {Occurrence} event @param {import('./editor.js').Sending} sending */
  async function save(event, { body, key, scope }) {
    const answer = await api.patch(`/calendar/events/${event.id}`, { ...body, scope, ...dateOf(event), rev: event.rev }, { key });
    trail.record(event, answer);
    const { events, occurrence } = /** @type {import('./event-dates.js').Changed} */ (answer);
    if (event.occurrence !== null && !occurrence) {
      toast('Salvato: con la nuova ripetizione questa data non c\'è più');
      return null;
    }
    const date = occurrence ?? { id: event.id, occurrence: null };
    try {
      return await readDate(date, signal);
    } catch (error) {
      if (isGone(error)) {
        toast('Salvato, ma questo appuntamento non è più condiviso con te');
        return null;
      }
      // Salvato è salvato, anche se la rete cade proprio adesso: si mostra ciò che si è appena scritto.
      return { ...applied(event, body), ...date, rev: events.find((one) => one.id === date.id)?.rev ?? event.rev };
    }
  }

  // Spostare

  /** Una modifica alla volta: chi preme tre volte "un'ora dopo" si aspetta tre ore, non due rifiuti. */
  let turn = Promise.resolve();
  const inTurn = (/** @type {() => Promise<void>} */ work) => (turn = turn.then(work));

  /** @type {Changes['reschedule']} */
  async function reschedule(event, { start, end }) {
    if (!event.can.edit || event.start === null || (start === event.start && end === event.end)) return;
    const shown = board.show({ kind: 'replace', id: idOf(event), event: { ...event, start, end } });
    const scope = event.occurrence === null ? 'all' : await askWhichToMove();
    if (!scope) return shown.undo();
    await inTurn(async () => {
      const moved = await move(event, { start, end }, scope, shown);
      if (!moved) return;
      // Per più date insieme "Annulla" non c'è: quelle spostate da sole non si saprebbe più dove rimetterle.
      const canUndo = event.occurrence === null || scope === 'one';
      const back = () => inTurn(async () => {
        const times = { start: event.start ?? 0, end: event.end ?? 0 };
        await move(moved, times, scope, board.show({ kind: 'replace', id: idOf(moved), event: { ...moved, ...times } }));
      });
      toast(capital(sayings(moved, board.tz(), board.today()).when), false, canUndo ? { label: 'Annulla', run: back } : undefined);
    });
  }

  /**
   * Manda gli orari nuovi e basta. Rende la data com'è adesso, o `null` se il server ha rifiutato: allora ciò che si vedeva torna com'era.
   * @param {Occurrence} event @param {{ start: number, end: number }} times @param {Scope} scope @param {ReturnType<Board['show']>} shown
   */
  async function move(event, times, scope, shown) {
    const now = trail.latest(event);
    try {
      trail.record(now, await api.patch(`/calendar/events/${now.id}`, { ...times, scope, ...dateOf(now), rev: now.rev }));
      shown.accept();
      const moved = { ...trail.latest(now), ...times };
      if (view?.is(event.id, event.occurrence)) view.follow(moved);
      return moved;
    } catch (error) {
      shown.undo();
      explain(error);
      return null;
    }
  }

  /** @type {Changes['shift']} */
  const shift = (event, minutes) => reschedule(event, { start: (event.start ?? 0) + minutes * MINUTE, end: (event.end ?? 0) + minutes * MINUTE });

  // Eliminare

  async function remove(/** @type {Occurrence} */ event) {
    if (!event.can.delete) return;
    const scope = await askWhichToRemove(context, event);
    if (!scope) return;
    const { id, occurrence } = event;
    const hidden = board.show(scope === 'all' || occurrence === null ? { kind: 'drop-all', eventId: id } : scope === 'one' ? { kind: 'drop', id: idOf(event) } : { kind: 'drop-from', eventId: id, occurrence });
    if (view?.is(id, occurrence)) view.follow(null);
    await inTurn(async () => {
      const now = trail.latest(event);
      try {
        await api.delete(`/calendar/events/${now.id}?${new URLSearchParams({ scope, ...dateOf(now) })}`);
        hidden.accept();
        if (scope === 'all') toast('Appuntamento eliminato', false, { label: 'Annulla', run: () => restore(now.id) });
        else toast(scope === 'one' ? 'Data eliminata' : 'Date eliminate');
      } catch (error) {
        // Se non c'era già più, resta tolto.
        if (isGone(error)) hidden.accept();
        else hidden.undo();
        explain(error);
      }
    });
  }
  async function restore(/** @type {string} */ id) {
    try {
      await api.post(`/calendar/events/${id}/restore`);
      board.reload();
    } catch (error) {
      explain(error);
    }
  }

  // Rispondere, mandare a qualcuno

  /** La risposta vale per tutta la serie. Vero se il server l'ha accettata. */
  async function respond(/** @type {Occurrence} */ event, /** @type {Answer} */ status) {
    if (answerOf(context, event) === status) return true;
    const shown = board.show({ kind: 'answer', eventId: event.id, status });
    const settle = invites.leave(event.id);
    try {
      await api.post(`/calendar/events/${event.id}/respond`, { status });
      shown.accept();
      settle(true);
      return true;
    } catch (error) {
      shown.undo();
      settle(false);
      explain(error);
      return false;
    }
  }
  const invites = openInvites(board, respond);

  function share(/** @type {Occurrence} */ event) {
    const text = shareText(event, board.tz(), board.today());
    const copy = () => void copyText(text);
    // Su un telefono c'è il foglio per mandarlo a qualcuno; su un computer si copia, e si incolla dove si vuole.
    if (!navigator.share || !matchMedia('(pointer: coarse)').matches) return copy();
    void navigator.share({ text }).catch((error) => error.name !== 'AbortError' && copy());
  }

  // Guardare

  /** Un elemento ridisegnato nel frattempo ha lo stesso id. */
  const alive = (/** @type {Element | null} */ element) => /** @type {HTMLElement | null} */ (element?.isConnected ? element : element?.id ? document.getElementById(element.id) : null);

  /** @type {Changes['detail']} */
  function detail(id, occurrence, { known, anchor } = {}) {
    if (!view?.is(id, occurrence)) {
      view?.close();
      const from = document.activeElement;
      const pressed = anchor ?? invites.pressed({ id, occurrence });
      /** @type {import('./event-panel.js').Box | undefined} */
      let last = pressed?.getBoundingClientRect();
      view = openDetail(board, {
        id, occurrence, known: known ?? invites.find(id), box: last && (() => (last = alive(pressed)?.getBoundingClientRect() ?? /** @type {import('./event-panel.js').Box} */ (last))),
        actions: { edit, remove, respond, share },
        onclose() {
          view = null;
          board.close();
          (alive(pressed) ?? alive(from) ?? document.querySelector('h1'))?.focus({ preventScroll: true });
        },
      });
    }
    const opened = view;
    // Se la data ha cambiato nome resta aperto: chi lo chiude con il nome di prima lo sta per riaprire con quello di adesso.
    return { close: () => {
      if (!opened.is(id, occurrence)) return;
      opened.close();
      if (view === opened) view = null;
    } };
  }

  /** @type {Changes['menu']} */
  function menu(event) {
    if (event.access === 'busy') return [];
    const [mine, canMove] = [answerOf(context, event), event.can.edit && !event.all_day];
    const answer = (/** @type {string} */ label, /** @type {Answer} */ status) => mine !== undefined && { label, checked: mine === status, run: () => respond(event, status) };
    return [
      mine !== undefined && { heading: 'La tua risposta' }, answer('Accetto', 'accepted'), answer('Forse', 'tentative'), answer('Rifiuto', 'declined'), mine !== undefined && '-',
      event.can.edit && { label: 'Modifica', icon: 'edit', run: () => edit(event) },
      canMove && { label: 'Sposta un\'ora prima', icon: 'up', run: () => shift(event, -60) },
      canMove && { label: 'Sposta un\'ora dopo', icon: 'down', run: () => shift(event, 60) },
      { label: 'Condividi come testo', icon: 'share', run: () => share(event) },
      event.can.delete && '-', event.can.delete && { label: 'Elimina', icon: 'trash', danger: true, run: () => remove(event) },
    ];
  }

  return { create, edit, detail, reschedule, shift, remove, respond: async (event, status) => void (await respond(event, status)), menu, invites: invites.element };
}

/** Una data con sopra ciò che si è salvato. @param {Occurrence} event @param {Record<string, any>} body @returns {Occurrence} */
function applied(event, { guest_ids, ...body }) {
  const guests = guest_ids?.map((/** @type {string} */ id) => event.guests.find((guest) => guest.user_id === id) ?? { user_id: id, status: 'pending' }) ?? event.guests;
  const times = body['all_day'] === undefined ? {} : body['all_day'] ? { start: null, end: null } : { start_date: null, end_date: null };
  return { ...event, ...times, ...body, guests };
}
