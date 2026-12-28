import { ApiError, api } from '../api.js';
import { linked } from '../calendar/event-links.js';
import { textButton } from '../controls.js';
import { ask, dialog, toast, toastError } from '../dialogs.js';
import { h, swap, throttle } from '../dom.js';
import { field } from '../forms.js';
import { counted } from '../format.js';
import { icon } from '../icons.js';
import { avatar, chip } from '../parts.js';
import { report } from '../report.js';
import { contributors, distance, perYear, priceOn, split, today } from './book.js';
import { REMINDER_NOTE, editExpense, lateNote, reminderMenu } from './form.js';
import { money } from './money.js';
import { whoMark, whoName } from './people.js';
import { dayLong, everyText, since, until } from './words.js';

// Tutto di una spesa: quanto, quando, chi ha contribuito, che cosa si è pagato finora e che cosa se ne può fare.

/** @typedef {import('./book.js').Expense} Expense */

/** Quanti pagamenti si vedono prima di chiedere gli altri. */
const FEW = 6;
const GONE = 'Questa spesa non c\'è più, o non è più condivisa con te.';

/** Da un collegamento: può essere di un periodo che non si è ancora letto. */
export async function openExpense(/** @type {import('../parts.js').Context} */ context, /** @type {string} */ id, /** @type {() => void} */ changed) {
  try {
    await showExpense(context, await api.get(`/expenses/${id}`, context.signal), changed);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) toast(GONE, true);
    else toastError(error);
  }
}

/**
 * @param {import('../parts.js').Context} context
 * @param {Expense} known com'è nell'elenco: porta solo i pagamenti del periodo letto, gli altri arrivano subito dopo
 * @param {() => void} changed da chiamare dopo ogni modifica
 */
export async function showExpense(context, known, changed) {
  let expense = known;
  let [isWhole, isGone, showsAll] = [false, false, false];
  const leave = new AbortController();
  const body = h('div', { class: 'expense' });
  let close = () => {};
  const path = `/expenses/${known.id}`;

  async function load() {
    try {
      expense = await api.get(path, leave.signal);
      isWhole = true;
    } catch (error) {
      // Se il server non risponde resta ciò che si vede.
      if (leave.signal.aborted || !(error instanceof ApiError) || error.status !== 404) return;
      isGone = true;
    }
    draw();
  }
  /** Ciò che ha risposto il server dopo una modifica: la spesa com'è adesso, con tutti i pagamenti. */
  function took(/** @type {Expense} */ next) {
    expense = next;
    isWhole = true;
    draw();
    changed();
  }

  async function edit() {
    const next = await editExpense(context, { saved: expense });
    if (next) took(next);
  }
  async function remind(/** @type {string} */ value) {
    try {
      took(await api.put(`${path}/reminder`, { days: value === '' ? null : Number(value) }));
    } catch (error) {
      toastError(error);
      draw();
    }
  }
  /** Concludere e riattivare: cambia solo l'ultimo giorno. */
  const end = (/** @type {string | null} */ day) => ask({
    title: day ? 'Concludere l\'abbonamento?' : 'Riattivare l\'abbonamento?', confirm: day ? 'Concludi' : 'Riattiva',
    body: day ? [h('p', {}, 'Da domani non si rinnova più e non ricevi altri avvisi. Ciò che hai pagato resta nei conti.'), h('p', {}, 'Qui lo segni soltanto: la disdetta va data a chi lo fornisce.')]
      : [h('p', {}, 'I rinnovi saltati nel frattempo tornano nei conti. Se hai ricominciato da poco, creane uno nuovo.')],
    run: async () => took(await api.patch(path, { ends_on: day, rev: expense.rev })),
  });
  async function remove() {
    const isSubscription = !!expense.repeat;
    const run = () => api.delete(path);
    if (isSubscription) {
      const body = [h('p', {}, 'Spariscono anche tutti i suoi pagamenti dai conti dei mesi passati. Se non lo paghi più, concludilo.')];
      if (!(await ask({ title: 'Eliminare l\'abbonamento?', confirm: 'Elimina', danger: true, body, run }))) return;
    } else {
      try {
        await run();
      } catch (error) {
        return toastError(error);
      }
    }
    close();
    changed();
    toast(isSubscription ? 'Abbonamento eliminato' : 'Spesa eliminata', false, { label: 'Annulla', run: async () => {
      await api.post(`${path}/restore`);
      changed();
    } });
  }

  const part = (/** @type {string} */ title, /** @type {import('../dom.js').Child[]} */ ...children) => h('section', {}, h('h3', {}, title), ...children);

  function facts(/** @type {string} */ now) {
    const { repeat, next_on: next, ends_on: last, charges, currency, date } = expense;
    const day = (/** @type {string} */ text) => dayLong(text, now);
    const paid = charges.reduce((sum, { amount }) => sum + amount, 0);
    /** @type {([string, string] | false | null | '')[]} */
    const rows = !repeat ? [['Data', day(date)]] : [
      next && ['Prossimo rinnovo', distance(now, next) <= 14 ? `${until(next, now)}, ${day(next)}` : day(next)],
      ['Prima volta', day(date)],
      last && [next ? 'Finisce' : 'Concluso', day(last)],
      !!next && !(repeat.unit === 'year' && repeat.every === 1) && ['All\'anno', money(perYear(expense), currency)],
      isWhole && charges.length > 0 && ['Pagato finora', `${money(paid, currency)}, ${counted(charges.length, 'volta', 'volte')}`],
    ];
    return h('dl', { class: 'facts' }, rows.flatMap((row) => (row ? [h('dt', {}, row[0]), h('dd', {}, row[1])] : [])));
  }

  /** Quando è solo chi l'ha segnata lo si sa già. */
  function people(/** @type {number} */ price) {
    const all = contributors(expense);
    if (all.length === 1 && (all[0] === 'unknown' || all[0] === expense.owner_id)) return null;
    return part(expense.repeat ? 'Chi contribuisce' : 'Chi ha contribuito',
      h('ul', { class: 'expense-lines' }, split(expense, price).map(({ who, amount }) => h('li', {}, whoMark(context, who), h('span', { class: 'share-name' }, whoName(context, who)), h('span', { class: 'amount' }, money(amount, expense.currency))))),
      all.length > 1 && h('p', { class: 'hint' }, expense.repeat ? 'In parti uguali, a ogni rinnovo.' : 'In parti uguali.'));
  }

  function payments(/** @type {string} */ now) {
    const { charges, currency } = expense;
    if (!isWhole || !expense.repeat || !charges.length) return null;
    const all = charges.map(({ date, amount }, i) => ({ date, amount, old: charges[i - 1]?.amount ?? amount })).reverse();
    return part('Pagamenti',
      h('ul', { class: 'expense-lines' }, (showsAll ? all : all.slice(0, FEW)).map(({ date, amount, old }) => h('li', {},
        h('span', { class: 'share-name' }, dayLong(date, now)), old !== amount && h('span', { class: 'trend', 'data-trend': amount > old ? 'more' : 'less' }, `prima ${money(old, currency)}`), h('span', { class: 'amount' }, money(amount, currency))))),
      !showsAll && all.length > FEW && h('button', { type: 'button', class: 'quiet', id: 'tutti-i-pagamenti', onclick: () => {
        showsAll = true;
        draw();
      } }, `Mostra tutti e ${all.length}`));
  }

  function draw() {
    const { me, users, expenseClasses } = context;
    const { title, amount, currency, repeat, next_on: next, notes, can, owner_id: ownerId } = expense;
    const leaving = h('button', { type: 'button', onclick: () => close() }, 'Chiudi');
    if (isGone) return swap(body, h('p', {}, GONE), h('div', { class: 'actions' }, leaving));
    const now = today();
    const klass = expenseClasses.find(({ id }) => id === expense.class_id);
    const owner = ownerId === me.id ? undefined : users.find(({ id }) => id === ownerId);
    // Il prezzo di oggi, quando quello nuovo comincia dopo.
    const price = priceOn(expense, now);
    const from = expense.past_prices.find(({ until: last }) => now < last)?.until;
    const awaits = !!next && (!!repeat || next > now);
    const late = awaits ? lateNote(next, expense.reminder, !!repeat) : '';
    const reminder = awaits && field({ name: 'avviso', label: 'Avviso', hint: REMINDER_NOTE, input: reminderMenu(expense.reminder), oninput: (value) => void remind(value) });
    swap(body,
      h('div', { class: 'expense-head' }, h('p', { class: 'expense-title' }, title),
        h('p', { class: 'money-total' }, money(price, currency), repeat && [' ', h('span', {}, everyText(repeat).toLocaleLowerCase('it'))]),
        from && h('p', { class: 'trend', 'data-trend': amount > price ? 'more' : 'less' }, icon(amount > price ? 'up' : 'down'), `${money(amount, currency)} ${since(from, now)}`),
        h('p', { class: 'expense-tags' }, klass && chip(klass), owner && h('span', { class: 'expense-owner' }, avatar(owner), owner.display_name))),
      facts(now), people(price),
      reminder && h('section', {}, reminder.element, late && h('p', { class: 'hint attention' }, late)),
      notes && part('Note', h('p', { class: 'expense-notes' }, linked(notes).map((piece) => (typeof piece === 'string' ? piece : h('a', { href: piece.href, target: '_blank', rel: 'noopener noreferrer' }, piece.text))))),
      payments(now),
      h('div', { class: 'actions' },
        can.edit && h('button', { type: 'button', class: 'primary', id: 'modifica-spesa', onclick: () => void edit() }, 'Modifica'),
        !!repeat && can.edit && (next ? !expense.ends_on && expense.date <= now && h('button', { type: 'button', onclick: () => void end(now) }, 'Concludi') : h('button', { type: 'button', onclick: () => void end(null) }, 'Riattiva')),
        can.delete && h('button', { type: 'button', class: 'danger-quiet', onclick: () => void remove() }, 'Elimina'), leaving,
        ownerId !== me.id && me.role !== 'admin' && textButton({ icon: 'report', label: 'Segnala a chi amministra', class: 'quiet', onclick: () => void report(context, { type: 'expense', id: expense.id, name: title, ownerId }) })));
  }

  context.live.on(['expenses', 'classes'], throttle(() => void load(), () => 300), leave.signal);
  draw();
  void load();
  await dialog(known.repeat ? 'Abbonamento' : 'Spesa', (done) => {
    close = () => done();
    return [body];
  });
  leave.abort();
}
