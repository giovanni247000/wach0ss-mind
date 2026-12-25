import { PRESETS, completed, endOf, firstDate, presetOf, proposedUntil, sameRule, shifted, withoutEnd } from './rule.js';
import { HOUR, dayNumber, dayOf, dayText, instant, minuteOf, sameLength } from './time.js';

// Ciò che si sta scrivendo nel modulo di un appuntamento, e che cosa ne parte: solo i campi cambiati, come vuole docs/API.md (6).

/** @typedef {import('./time.js').Occurrence} Occurrence */
/** @typedef {import('./time.js').Rule} Rule */

const trim = (/** @type {string} */ text) => text.replace(/^[\s\u0085]+|[\s\u0085]+$/g, '');
const sameSet = (/** @type {(string | number)[]} */ a, /** @type {(string | number)[]} */ b) => sameRule([...new Set(a)].sort(), [...new Set(b)].sort());
const inOrder = (/** @type {number[]} */ list) => [...list].sort((a, b) => a - b);
/** @type {Rule} */
const WEEKLY = { freq: 'weekly', interval: 1 };
const TEXTS = /** @type {const} */ (['title', 'location', 'notes']);
/** Quante lettere accetta il server. */
export const LIMITS = { title: 300, location: 300, notes: 10_000 };

/** Gli orari sono nel fuso dell'appuntamento, `tz`, non in quello di chi guarda. Si cambia con i metodi, che tengono d'accordo inizio, fine, giorni e ripetizione. */
export class Draft {
  title = '';
  /** `null` finché non se ne sceglie una; vuota se è una che chi guarda non può vedere. @type {string | null} */
  class_id = null;
  location = '';
  notes = '';
  all_day = false;
  tz = '';
  /** Con orario. */
  start = 0;
  end = 0;
  /** I giorni, compresi: con tutto il giorno sono questi che contano. */
  first = 0;
  last = 0;
  /** @type {string[]} */
  guest_ids = [];
  /** I promemoria con orario e quelli di tutto il giorno: vogliono dire cose diverse, e ognuno ricompare con il suo tipo. @type {number[]} */
  timed = [15];
  /** @type {number[]} */
  daily = [];

  /** La regola, e il giorno per cui è scritta. @type {Rule | null} */
  rule = null;
  ruleDay = 0;
  /** Il giorno della data nella serie, anche se è stata spostata da sola. */
  nominal = 0;
  /** Se qui si sono cambiati i giorni della regola, o la regola. */
  hasNewDays = false;
  isRuleEdited = false;
  /** Gli orari di quando si è aperto; `null` per uno nuovo. @type {string | null} */
  opening = null;

  /** Per crearne uno. @param {{ start: number, end: number, tz: string, class_id?: string | null }} options */
  static fresh({ start, end, tz, class_id = null }) {
    const draft = new Draft();
    Object.assign(draft, { start, end: Math.max(start, end), tz, class_id });
    draft.#followTimes();
    draft.ruleDay = draft.nominal = draft.first;
    return draft;
  }

  /** Per modificarne uno: si parte sempre dalla data che si sta guardando. */
  static of(/** @type {Occurrence} */ event) {
    const draft = new Draft();
    const { title, class_id, location, notes, all_day, tz } = event;
    Object.assign(draft, { title, class_id, location, notes, all_day, tz });
    if (event.all_day) {
      draft.first = dayNumber(event.start_date ?? '');
      draft.last = Math.max(draft.first, dayNumber(event.end_date ?? ''));
      // Pronti, se si toglie "Tutto il giorno".
      draft.start = instant(tz, draft.first, 9 * 60);
      draft.end = instant(tz, draft.last, 10 * 60);
    } else {
      draft.start = event.start ?? 0;
      draft.end = Math.max(draft.start, event.end ?? 0);
      draft.#followTimes();
    }
    draft.rule = event.recurrence;
    draft.nominal = draft.ruleDay = event.occurrence ? dayNumber(event.occurrence) : draft.first;
    const reminders = inOrder(event.reminders);
    draft.timed = !event.all_day ? reminders : reminders.length ? [15] : [];
    draft.daily = event.all_day ? reminders : reminders.length ? [-540] : [];
    draft.guest_ids = event.guests.map((guest) => guest.user_id);
    draft.opening = draft.#moment();
    return draft;
  }

  copy() {
    return Object.assign(new Draft(), structuredClone({ ...this }));
  }

  get reminders() {
    return this.all_day ? this.daily : this.timed;
  }
  set reminders(list) {
    if (this.all_day) this.daily = list;
    else this.timed = list;
  }
  #moment() {
    return JSON.stringify(this.all_day ? [this.first, this.last, this.tz] : [this.start, this.end, this.tz, 'ore']);
  }

  // Quando

  /** Cambiando l'inizio resta la durata. */
  setStart(/** @type {number} */ at) {
    this.end = sameLength(this.tz, at, this.start, this.end);
    this.start = at;
    this.#followTimes();
  }
  setEnd(/** @type {number} */ at) {
    this.end = Math.max(this.start, at);
    this.#followTimes();
  }
  #followTimes() {
    this.first = dayOf(this.tz, this.start);
    this.last = Math.max(this.first, dayOf(this.tz, this.end - 1));
  }
  setFirst(/** @type {number} */ day) {
    this.last += day - this.first;
    this.first = day;
  }
  setLast(/** @type {number} */ day) {
    this.last = Math.max(this.first, day);
  }
  setAllDay(/** @type {boolean} */ on) {
    if (on === this.all_day) return;
    this.all_day = on;
    if (on) return;
    // Le 0:00 di fine sono quelle dell'ultimo giorno.
    const minute = minuteOf(this.tz, this.end);
    const day = minute === 0 && this.end > this.start ? this.last + 1 : this.last;
    this.start = instant(this.tz, this.first, minuteOf(this.tz, this.start));
    this.end = instant(this.tz, day, minute);
    if (this.end <= this.start) this.end = this.start + HOUR;
  }
  /** Restano il giorno e l'ora che si leggono: le 9:00 di Roma diventano le 9:00 di Tokyo. */
  setZone(/** @type {string} */ tz) {
    if (tz === this.tz) return;
    const read = (/** @type {number} */ at) => /** @type {const} */ ([dayOf(this.tz, at), minuteOf(this.tz, at)]);
    const [start, end, lasting] = [read(this.start), read(this.end), this.end - this.start];
    this.tz = tz;
    this.start = instant(tz, ...start);
    this.end = instant(tz, ...end);
    if (this.end < this.start) this.end = this.start + lasting;
  }

  // Ogni quanto

  /** Il giorno per cui vale la regola: quello della serie, finché non si cambiano gli orari o i giorni. */
  get seriesDay() {
    return this.hasNewDays || this.#moment() !== this.opening ? this.first : this.nominal;
  }
  /** La regola com'è adesso: "di giovedì" segue la data, come farà il server. @returns {Rule | null} */
  get recurrence() {
    if (!this.rule) return null;
    if (this.hasNewDays && presetOf(this.rule, this.ruleDay) === 'custom') return this.rule;
    return shifted(this.rule, this.ruleDay, this.seriesDay);
  }
  setRecurrence(/** @type {Rule | null} */ rule) {
    const days = (/** @type {Rule | null} */ one) => one && [one.freq, one.weekdays ?? null, one.month_mode ?? null, one.month_day ?? null];
    if (!sameRule(days(rule), days(this.recurrence))) this.hasNewDays = true;
    this.ruleDay = this.seriesDay;
    this.rule = rule && completed(rule, this.ruleDay);
    this.isRuleEdited = true;
  }
  /** Una voce di "Si ripete": tiene la fine già scelta. */
  setPreset(/** @type {import('./rule.js').Preset} */ name) {
    const before = this.recurrence;
    if (name !== 'custom') this.setRecurrence(name === 'never' ? null : { ...PRESETS[name](this.first), ...endOf(before) });
    else if (!before) this.setRecurrence(PRESETS.weekly(this.first));
  }
  /** Cambiando la frequenza i giorni ripartono da quello guardato. */
  setFrequency(/** @type {Rule['freq']} */ freq) {
    const before = this.recurrence ?? WEEKLY;
    this.setRecurrence({ ...completed({ freq, interval: before.interval }, this.first), ...endOf(before) });
  }
  setInterval(/** @type {number} */ interval) {
    this.setRecurrence({ ...(this.recurrence ?? WEEKLY), interval });
  }
  setWeekdays(/** @type {import('./time.js').Weekday[]} */ weekdays) {
    this.setRecurrence({ ...(this.recurrence ?? WEEKLY), weekdays });
  }
  setMonthMode(/** @type {NonNullable<Rule['month_mode']>} */ month_mode) {
    const { month_day, ...rest } = this.recurrence ?? WEEKLY;
    this.setRecurrence({ ...rest, month_mode, ...(month_mode === 'day' ? { month_day: Number(dayText(this.first).slice(8)) } : {}) });
  }
  /** Quando smette: mai, il giorno proposto, o dopo dieci volte. */
  setFinish(/** @type {'never' | 'day' | 'count'} */ kind) {
    const rule = withoutEnd(this.recurrence ?? WEEKLY);
    if (kind === 'day') rule.until = proposedUntil(rule, this.first);
    if (kind === 'count') rule.count = 10;
    this.setRecurrence(rule);
  }
  /** La prima data vera, se il giorno scelto non rispetta la regola. */
  get alignedFirst() {
    if (!this.isRuleEdited || !this.recurrence) return null;
    const day = firstDate(this.recurrence, this.seriesDay);
    return day === this.seriesDay ? null : day;
  }
  get endsBeforeStart() {
    const until = this.isRuleEdited && this.recurrence?.until;
    return !!until && dayNumber(until) < this.first;
  }

  /** Quante lettere di troppo, contate come fa il server. */
  excess(/** @type {keyof typeof LIMITS} */ name) {
    return Math.max(0, trim(this[name]).normalize('NFC').length - LIMITS[name]);
  }
  get isComplete() {
    return trim(this.title) !== '' && this.class_id !== null && !this.endsBeforeStart && TEXTS.every((name) => !this.excess(name));
  }

  // Che cosa parte

  #times() {
    return this.all_day ? { start_date: dayText(this.first), end_date: dayText(this.last) } : { start: this.start, end: this.end };
  }
  #hasSameTimes(/** @type {Draft} */ other) {
    return this.all_day === other.all_day && (this.all_day ? this.first === other.first && this.last === other.last : this.start === other.start && this.end === other.end);
  }
  /** Per crearlo. */
  body() {
    const { class_id, all_day, tz, recurrence, guest_ids } = this;
    return {
      title: trim(this.title), class_id, location: trim(this.location), notes: trim(this.notes), all_day, ...this.#times(), tz, ...(recurrence ? { recurrence } : {}), reminders: inOrder(this.reminders), guest_ids,
    };
  }
  /** Solo ciò che è cambiato rispetto a com'era aprendolo. */
  changes(/** @type {Draft} */ before) {
    /** @type {Record<string, any>} */
    const body = {};
    for (const name of TEXTS) if (trim(this[name]) !== trim(before[name])) body[name] = trim(this[name]);
    if (this.class_id !== before.class_id) body['class_id'] = this.class_id;
    if (this.all_day !== before.all_day) body['all_day'] = this.all_day;
    if (this.tz !== before.tz) body['tz'] = this.tz;
    if (!this.#hasSameTimes(before)) Object.assign(body, this.#times());
    if (this.isRuleEdited && !sameRule(this.recurrence, before.recurrence && completed(before.recurrence, before.seriesDay))) body['recurrence'] = this.recurrence;
    // Cambiando tipo i minuti vogliono dire altro: si mandano sempre, anche se non ce ne sono.
    if (this.all_day !== before.all_day || !sameSet(this.reminders, before.reminders)) body['reminders'] = inOrder(this.reminders);
    if (!sameSet(this.guest_ids, before.guest_ids)) body['guest_ids'] = this.guest_ids;
    return body;
  }
  /**
   * Intanto qualcuno lo ha modificato: le proprie modifiche, fatte su `before`, riportate sulla versione nuova.
   * Se quella è un'altra data, `days` giorni più in là, gli orari scritti la seguono: altrimenti salvando la si porterebbe nel giorno di prima.
   * @param {Draft} before @param {Draft} now @param {number} [days]
   */
  rebased(before, now, days = 0) {
    /** @type {Record<string, any>} */
    const next = now.copy();
    const mine = /** @type {Record<string, any>} */ (/** @type {unknown} */ (this));
    for (const name of [...TEXTS, 'class_id']) if (mine[name] !== /** @type {any} */ (before)[name]) next[name] = mine[name];
    if (!this.#hasSameTimes(before) || this.tz !== before.tz) {
      for (const name of ['all_day', 'start', 'end', 'first', 'last', 'tz']) next[name] = mine[name];
      if (days && next['all_day']) next['setFirst'](next['first'] + days);
      else if (days) next['setStart'](instant(next['tz'], next['first'] + days, minuteOf(next['tz'], next['start'])));
    }
    if (this.isRuleEdited) for (const name of ['rule', 'ruleDay', 'hasNewDays', 'isRuleEdited']) next[name] = mine[name];
    for (const name of ['timed', 'daily', 'guest_ids']) if (!sameRule(mine[name], /** @type {any} */ (before)[name])) next[name] = mine[name];
    return /** @type {Draft} */ (/** @type {unknown} */ (next));
  }
}

/** @typedef {'one' | 'following' | 'all'} Scope */
/** A quali date si può applicare una modifica; vuoto se non c'è niente da chiedere, perché non è una serie. @returns {Scope[]} */
export const scopesOf = (/** @type {Occurrence} */ event, /** @type {object} */ body) =>
  (!event.occurrence || !Object.keys(body).length ? [] : 'class_id' in body || 'guest_ids' in body || 'recurrence' in body ? ['following', 'all'] : ['one', 'following', 'all']);
