import { ApiError, unique } from '../api.js';
import { dialog, once, tell, toast } from '../dialogs.js';
import { h } from '../dom.js';
import { explain, field, valid } from '../forms.js';
import { counted } from '../format.js';
import { notice } from '../parts.js';
import { Draft, scopesOf } from './draft.js';
import { askToDiscard, askWhichToChange } from './event-ask.js';
import { nearestDate, readDate } from './event-dates.js';
import { classField, peopleField, reminderFields } from './event-fields.js';
import { holdPage } from './event-hold.js';
import { timeFields } from './event-time.js';
import { repeatFields } from './repeat.js';
import { entry } from './time.js';

// Il modulo di un appuntamento, nuovo o da modificare. Ciò che si è scritto non si perde per un tasto o un gesto: si chiede sempre, e un rifiuto del server lascia tutto com'era.

/** @typedef {import('./time.js').Occurrence} Occurrence */
/** @typedef {import('./draft.js').Scope} Scope */
/** Che cosa si manda: ciò che è cambiato, a quali date, e la data com'era quando si è aperta. @typedef {{ body: Record<string, any>, key: string, scope: Scope, event: Occurrence | null }} Sending */

const TOO_LONG = { title: 'Il titolo è troppo lungo', location: 'Il luogo è troppo lungo', notes: 'Le note sono troppo lunghe' };
const isGone = (/** @type {unknown} */ error) => error instanceof ApiError && error.status === 404;

/**
 * Apre il modulo. Rende ciò che ha risposto `send`, `null` se l'appuntamento non c'è più, `undefined` se si è rinunciato o non c'era niente da salvare.
 * @template T
 * @param {import('./changes.js').Board} board
 * @param {{ draft: Draft, event: Occurrence | null, send: (sending: Sending) => Promise<T> }} options
 * @returns {Promise<T | null | undefined>}
 */
export async function openEditor(board, { draft, event, send }) {
  const { context } = board;
  const isNew = event === null;
  /** Com'era aprendolo: da qui si vede che cosa è cambiato. */
  let before = event ? Draft.of(event) : draft.copy();
  const isChanged = () => (isNew ? JSON.stringify(draft.body()) !== JSON.stringify(before.body()) : Object.keys(draft.changes(before)).length > 0);

  /** Su un telefono, per modificare, la tastiera non deve coprire subito tutto. */
  const startsWriting = isNew || !matchMedia('(pointer: coarse)').matches;
  const content = h('fieldset', { class: 'event-fields' });
  const warning = h('div', { class: 'event-warning', tabindex: -1, hidden: true });
  const problem = h('div', { class: 'problem', role: 'alert', hidden: true });
  const submit = h('button', { class: 'primary' }, isNew ? 'Aggiungi' : 'Salva');
  /** @type {import('../forms.js').Field[]} */
  let fields = [];

  /** Riempie il modulo da `draft`: all'inizio, e quando arriva la versione di un altro. */
  function build() {
    /** @type {{ draw: () => void }[]} */
    const parts = [];
    /** @type {import('./event-time.js').Sheet} */
    const sheet = { draft, changed: () => parts.forEach((part) => part.draw()) };
    const text = (/** @type {'title' | 'location' | 'notes'} */ name, /** @type {string} */ label, /** @type {Record<string, any>} */ options = {}) => {
      const tooLong = () => (draft.excess(name) ? `${TOO_LONG[name]}: togli ${counted(draft.excess(name), 'carattere', 'caratteri')}.` : '');
      const item = field({
        name, label, value: draft[name], autocomplete: 'off', ...options,
        check: () => tooLong() || (name === 'title' && !draft.title.trim() ? 'Scrivi un titolo.' : ''),
        oninput(value) {
          draft[name] = value;
          item.problem(tooLong());
        },
      });
      return item;
    };
    const title = text('title', 'Titolo', { autofocus: startsWriting });
    const place = text('location', 'Luogo o collegamento');
    const notes = text('notes', 'Note', { input: h('textarea', { rows: 3, placeholder: 'Aggiungi note', value: draft.notes }) });
    const options = { sheet, context, event };
    const [klass, reminders, people] = [classField(options), reminderFields(options), peopleField(options)];
    const [times, repeats] = [timeFields({ sheet, tz: board.tz(), today: board.today() }), repeatFields({ sheet, today: board.today() })];
    parts.push(klass, times, repeats, reminders, people);
    sheet.changed();
    refresh = sheet.changed;
    // Il server può parlare di un campo qualunque: gli orari hanno un posto solo per i loro errori.
    const moments = ['start', 'end', 'start_date', 'end_date', 'all_day', 'tz'].map((name) => ({ name, ...times, focus: () => times.focus(name), valid: () => (times.problem(''), true) }));
    fields = /** @type {import('../forms.js').Field[]} */ ([title, place, klass.field, ...moments, repeats.field, people.field, notes]);
    content.replaceChildren(
      h('div', { class: 'event-column' }, title.element, place.element, klass.element),
      h('div', { class: 'event-column' }, times.element, repeats.element, reminders.element),
      people.element, notes.element,
    );
  }
  let refresh = () => {};

  // Salvare

  let isSaving = false;
  let isOver = false;
  /** @type {T | null | undefined} */
  let result;
  /** @type {() => void} */
  let shut = () => {};
  const finish = (/** @type {T | null | undefined} */ value) => {
    [isOver, result] = [true, value];
    shut();
  };
  /** Lo stesso tentativo ha sempre la stessa chiave: se il primo era arrivato, il server non lo fa due volte. */
  let attempt = { text: '', key: '' };

  async function save() {
    if (!valid(fields)) return;
    const body = isNew ? draft.body() : draft.changes(before);
    if (!isNew && !Object.keys(body).length) return finish(undefined);
    const scopes = event ? scopesOf(event, body) : [];
    const scope = scopes.length ? await askWhichToChange(scopes) : 'all';
    if (!scope || isOver) return;
    const text = JSON.stringify([body, scope, event?.rev]);
    if (text !== attempt.text) attempt = { text, key: unique() };
    const focused = /** @type {HTMLElement | null} */ (document.activeElement);
    const wasWriting = content.contains(focused);
    tell(problem, '');
    // I campi si spengono: il fuoco va sul pulsante, e "Annulla" è lì accanto.
    if (wasWriting) submit.focus({ preventScroll: true });
    isSaving = content.disabled = true;
    try {
      const saved = await send({ body, key: attempt.key, scope, event });
      if (!isOver) return finish(saved);
      // Si era smesso di aspettare, ma la richiesta era già partita.
      toast(isNew ? 'L\'appuntamento era già partito: è stato aggiunto' : 'Le modifiche erano già partite: sono state salvate');
      board.reload();
    } catch (error) {
      if (isOver) return;
      content.disabled = false;
      if (wasWriting) focused?.focus();
      await refuse(error);
    } finally {
      isSaving = content.disabled = false;
    }
  }

  async function refuse(/** @type {unknown} */ error) {
    if (isGone(error)) return vanish();
    if (error instanceof ApiError && error.code === 'conflict' && event) return merge(event);
    explain(error, fields, problem);
    if (!problem.hidden) problem.prepend(h('strong', {}, 'Non è stato salvato. '));
  }

  /** Intanto qualcuno lo ha modificato: la sua versione con sopra ciò che si è cambiato qui, poi decide chi guarda. */
  async function merge(/** @type {Occurrence} */ old) {
    try {
      const same = await readDate(old, signal).catch((error) => {
        if (!isGone(error) || old.occurrence === null) throw error;
        return null;
      });
      // Con un altro nome può essere un'altra data: la serie è stata spostata, oppure non si ripete più, o si ripete solo da adesso. Si vede la più vicina.
      const fresh = same && same.occurrence === old.occurrence ? same : await nearestDate(old, board.tz(), signal);
      if (isOver) return;
      /** In un altro giorno, non è detto che sia quella che si voleva. */
      const isElsewhere = fresh.occurrence !== old.occurrence && entry(fresh, board.tz()).first !== entry(old, board.tz()).first;
      const now = Draft.of(fresh);
      [draft, before, event] = [draft.rebased(before, now, isElsewhere ? now.first - before.first : 0), now, fresh];
      build();
      warning.replaceChildren(notice('warn', h('strong', {}, isElsewhere ? 'Intanto qualcuno ha cambiato la serie' : 'Intanto qualcuno lo ha modificato'), h('p', {}, isElsewhere
        ? 'La data che avevi aperto non c\'è più. Ora vedi la più vicina, con sopra le tue modifiche: controlla il giorno e salva di nuovo.' : 'Ora vedi la sua versione con sopra le tue modifiche. Controlla e salva di nuovo.')));
      warning.hidden = false;
      warning.focus();
      board.reload();
    } catch (error) {
      if (!isOver) await refuse(error);
    }
  }
  async function vanish() {
    board.reload();
    await dialog('Questo appuntamento non c\'è più', (close) => [
      h('p', {}, 'È stato eliminato, oppure non è più condiviso con te.'), h('div', { class: 'actions' }, h('button', { type: 'button', class: 'primary', onclick: () => close() }, 'Chiudi')),
    ], { stays: 'session' });
    finish(null);
  }

  // Chiudere

  /** @type {Promise<boolean> | null} */
  let asking = null;
  /** Vero se si può andare: niente di scritto, o lo si vuole buttare. */
  function leave() {
    if (!isChanged()) return Promise.resolve(true);
    asking ??= askToDiscard(isNew).then((yes) => {
      asking = null;
      return yes === true;
    });
    return asking;
  }
  /** Chi ha detto di buttare via tutto non se lo sente chiedere due volte. */
  const dismiss = async () => {
    if (isSaving || !(await leave())) return false;
    finish(undefined);
    return true;
  };

  const end = new AbortController();
  const signal = AbortSignal.any([board.signal, end.signal]);
  /** La finestra che sta sopra il modulo: una domanda, i fusi. */
  const above = () => [...document.querySelectorAll('dialog')].slice(-1).find((last) => !last.contains(form));
  // "Indietro" chiude ciò che sta sopra, poi il modulo.
  const hold = holdPage({
    signal, ongo: () => finish(undefined),
    async mayGo() {
      above()?.close();
      return !isSaving && !above() && leave();
    },
  });
  addEventListener('beforeunload', (event) => {
    if (isChanged()) event.preventDefault();
  }, { signal });
  context.onrights(() => refresh(), signal);

  const form = h('form', {
    novalidate: true, class: 'event-form', tabindex: -1, autofocus: !startsWriting,
    onsubmit: (/** @type {Event} */ event) => {
      event.preventDefault();
      if (!isSaving) void once(submit, save);
    },
  }, warning, content, h('div', { class: 'event-foot' }, problem, h('div', { class: 'actions' }, submit, h('button', { type: 'button', onclick: () => (isSaving ? finish(undefined) : dismiss()) }, 'Annulla'))));
  build();
  while (!isOver) {
    await dialog(isNew ? 'Nuovo appuntamento' : 'Modifica', (close) => {
      shut = close;
      return [form];
    }, { class: 'event-editor', stays: 'session', leave: dismiss });
    // Chiusa senza che lo si sia chiesto: è finita la sessione, o il browser non ha voluto aspettare la risposta.
    if (!isOver && (board.signal.aborted || (await leave()))) finish(undefined);
  }
  end.abort();
  await hold.release();
  return result;
}
