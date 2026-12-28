import { api, ApiError, keyring } from '../api.js';
import { classPicker } from '../controls.js';
import { ask, dialog } from '../dialogs.js';
import { h } from '../dom.js';
import { choice, field, form, menu, toggle } from '../forms.js';
import { addDays, today } from './book.js';
import { CURRENCIES, LOCAL_CURRENCY, POINT, centsOf, plain } from './money.js';
import { peoplePicker } from './people.js';
import { REMINDERS, REPEATS, audience, dayLong, everyText, reminderText } from './words.js';

// Una spesa o un abbonamento, da segnare o da cambiare.

/** @typedef {import('./book.js').Expense} Expense */
/** @typedef {import('./book.js').Repeat} Repeat */
/** @typedef {import('../parts.js').Context} Context */

const [EARLIEST, LATEST] = ['1970-01-01', '2199-12-31'];
const NAMES = /** @type {const} */ (['title', 'class_id', 'amount', 'currency', 'date', 'notes', 'repeat', 'ends_on', 'reminder', 'people']);
const isDay = (/** @type {string} */ text) => /^\d{4}-\d\d-\d\d$/.test(text) && text >= EARLIEST && text <= LATEST;
const isSame = (/** @type {unknown} */ a, /** @type {unknown} */ b) => JSON.stringify(a) === JSON.stringify(b);
const keyOf = (/** @type {Repeat | null} */ repeat) => (repeat ? `${repeat.unit} ${repeat.every}` : '');
const repeatOf = (/** @type {string} */ key) => (key ? { unit: key.split(' ')[0], every: Number(key.split(' ')[1]) } : null);

/** Le classi tra cui si può scegliere. Cambiare classe a una spesa la toglie a chi la vedeva: serve poterla eliminare, e solo chi l'ha messa può renderla privata. */
export function choices(/** @type {Context} */ { expenseClasses, me }, /** @type {Expense | undefined} */ saved) {
  if (!saved) return expenseClasses.filter(({ grant }) => grant.add);
  if (!saved.can.delete) return expenseClasses.filter(({ id }) => id === saved.class_id);
  return expenseClasses.filter(({ id, grant, scope }) => id === saved.class_id || (grant.add && (saved.owner_id === me.id || scope === 'shared')));
}

/** Quanti giorni prima avvisare; anche uno scelto altrove, che qui non si propone. */
export const reminderMenu = (/** @type {number | null} */ value, /** @type {Record<string, any>} */ options = {}) => menu({
  ...options, value: value === null ? '' : String(value),
  options: [['', 'Nessuno'], .../** @type {[string, string][]} */ ([...new Set([...REMINDERS, value ?? 0])].sort((a, b) => a - b).map((days) => [String(days), reminderText(days)]))],
});
export const REMINDER_NOTE = 'Arriva sull\'iPhone alle 9 del mattino, e solo a te: ognuno sceglie il suo.';
/** L'ora dell'avviso è già passata. */
export function lateNote(/** @type {string | null} */ next, /** @type {number | null} */ days, /** @type {boolean} */ isSubscription) {
  const now = today();
  if (next === null || days === null || next <= now) return '';
  const day = addDays(next, -days);
  if (day > now || (day === now && new Date(Date.now()).getHours() < 9)) return '';
  return isSubscription ? 'Per il prossimo pagamento è tardi: comincia da quello dopo.' : 'Per questa data è tardi: non arriverà.';
}

/**
 * Apre il modulo. Rende la spesa com'è sul server dopo il salvataggio, o `undefined` se si è rinunciato.
 * @param {Context} context
 * @param {{ saved?: Expense, isSubscription?: boolean, currency?: string }} options `currency`: quella che si usa di solito
 * @returns {Promise<Expense | undefined>}
 */
export function editExpense(context, { saved, isSubscription = false, currency = '' }) {
  const classes = choices(context, saved);
  const now = today();
  const keyFor = keyring();
  const repeats = [...REPEATS, ...(saved?.repeat && !REPEATS.some((one) => isSame(keyOf(one), keyOf(saved?.repeat ?? null))) ? [saved.repeat] : [])];
  // La classe si sceglie sempre; se ce n'è una sola non c'è niente da scegliere.
  const first = saved ?? {
    title: '', class_id: classes.length === 1 ? classes[0].id : '', amount: 0, currency: currency || LOCAL_CURRENCY, date: now, notes: '', repeat: isSubscription ? REPEATS[2] : null,
    ends_on: null, reminder: isSubscription ? 1 : null, people: [context.me.id],
  };
  const day = (/** @type {Record<string, any>} */ options) => field({ type: 'date', min: EARLIEST, max: LATEST, oninput: () => arrange(), ...options, name: options['name'], label: options['label'] });

  const title = field({
    name: 'title', label: first.repeat ? 'Che abbonamento è' : 'Che cosa', maxlength: 200, autocomplete: 'off', autofocus: !saved, value: first.title,
    check: (value) => (value.trim() ? '' : 'Scrivi che cos\'è.'),
  });
  const amount = field({
    name: 'amount', label: 'Importo', inputmode: 'decimal', autocomplete: 'off', placeholder: `0${POINT}00`, value: saved ? plain(saved.amount) : '', oninput: () => arrange(),
    check: (value) => (centsOf(value) ? '' : value.trim() ? `Scrivi un importo, per esempio 12${POINT}90.` : 'Scrivi quanto.'),
  });
  const coin = field({ name: 'currency', label: 'Valuta', oninput: () => arrange(), input: menu({ value: first.currency, options: CURRENCIES.map((code) => [code, code]) }) });
  const klass = classPicker({
    name: 'class_id', legend: 'Classe', classes, value: first.class_id ? [first.class_id] : [], single: true, required: 'Scegli una classe.',
    notes: (ids) => classes.filter(({ id }) => ids.includes(id)).map(audience),
  });
  const repeat = field({ name: 'repeat', label: 'Si ripete', input: menu({ value: keyOf(first.repeat), options: [['', 'Mai'], .../** @type {[string, string][]} */ (repeats.map((one) => [keyOf(one), everyText(one)]))] }), oninput: () => arrange() });
  const date = day({ name: 'date', label: 'Data', value: first.date, check: (/** @type {string} */ value) => (isDay(value) ? '' : 'Scegli un giorno.') });
  const ends = toggle({
    name: 'ends', label: 'Ha una fine', value: first.ends_on !== null,
    onpick: (on) => {
      if (on && !end.value) end.value = `${Math.max(Number(now.slice(0, 4)), Number(date.value.slice(0, 4)) || 0) + 1}${(date.value > now ? date.value : now).slice(4).replace('-02-29', '-02-28')}`;
      arrange();
    },
  });
  const end = day({
    name: 'ends_on', label: 'Ultimo giorno', value: first.ends_on ?? '',
    check: (/** @type {string} */ value) => (!repeat.value || !ends.value ? '' : !isDay(value) ? 'Scegli un giorno.' : value < date.value ? 'Finisce prima di cominciare.' : ''),
  });
  const reminder = field({ name: 'reminder', label: 'Avviso', hint: REMINDER_NOTE, input: reminderMenu(first.reminder), oninput: () => arrange() });
  const notes = field({ name: 'notes', label: 'Note', input: h('textarea', { rows: 3, maxlength: 10_000, placeholder: 'Numero cliente, come si disdice…', value: first.notes }) });
  const people = peoplePicker(context, { value: first.people, former: saved?.former_people ?? 0, onpick: () => arrange() });
  const start = choice({
    name: 'start', legend: 'Da quando vale il prezzo nuovo', value: 'next',
    options: [{ value: 'next', label: `Dal prossimo rinnovo, ${dayLong(saved?.next_on ?? now, now)}` }, { value: 'always', label: 'Anche per quelli già pagati' }],
  });
  const past = h('p', { class: 'hint attention', role: 'status', hidden: true }, 'Così cambiano anche i pagamenti già segnati. Se il contratto è un altro, concludi questo abbonamento e creane uno nuovo.');
  const late = h('p', { class: 'hint attention', role: 'status', hidden: true });
  const finish = h('div', { class: 'money-end' }, ends.element, end.element);

  /** Un abbonamento già pagato almeno una volta cambia prezzo: si chiede da quando, perché un aumento non deve cambiare i mesi passati. */
  const asksStart = () => !!saved?.repeat && saved.next_on !== null && saved.next_on > saved.date && !!centsOf(amount.value) && centsOf(amount.value) !== saved.amount
    && repeat.value === keyOf(saved.repeat) && date.value === saved.date;
  function arrange() {
    const rule = repeat.value;
    /** @type {HTMLElement} */ (date.element.firstElementChild).textContent = rule ? 'Prima volta che si paga' : 'Data';
    finish.hidden = !rule;
    end.element.hidden = !ends.value;
    start.element.hidden = !asksStart();
    past.hidden = !(saved?.repeat && rule && saved.date < now && (rule !== keyOf(saved.repeat) || date.value !== saved.date));
    // Di una spesa già fatta non c'è niente da ricordare.
    reminder.element.hidden = !rule && date.value <= now;
    const next = date.value >= now ? date.value : saved && rule === keyOf(saved.repeat) && date.value === saved.date ? saved.next_on : null;
    late.textContent = reminder.element.hidden || reminder.value === '' ? '' : lateNote(next, Number(reminder.value), !!rule);
    late.hidden = !late.textContent;
    people.explain({ isSubscription: !!rule, amount: centsOf(amount.value), currency: coin.value });
  }
  arrange();

  const draft = () => ({
    title: title.value.trim(), class_id: klass.value[0] ?? '', amount: centsOf(amount.value) ?? 0, currency: coin.value, date: date.value, notes: notes.value.trim(), repeat: repeatOf(repeat.value),
    ends_on: repeat.value && ends.value ? end.value : null, reminder: reminder.element.hidden || reminder.value === '' ? null : Number(reminder.value),
    people: people.value,
  });
  const written = () => JSON.stringify([draft(), amount.value.trim()]);
  const untouched = written();
  const mayLeave = async () => written() === untouched || ask({ title: saved ? 'Scartare le modifiche?' : 'Scartare ciò che hai scritto?', confirm: 'Scarta', danger: true, body: [], run: async () => {} });

  /** Intanto è cambiata: le mie modifiche si riportano sulla versione nuova, così chi scrive non deve ricominciare. */
  function rebase(/** @type {Expense} */ fresh) {
    const mine = draft();
    const write = {
      title: () => (title.value = fresh.title), class_id: () => (klass.value = [fresh.class_id]), amount: () => (amount.value = plain(fresh.amount)), currency: () => (coin.value = fresh.currency),
      date: () => (date.value = fresh.date), notes: () => (notes.value = fresh.notes), repeat: () => (repeat.value = keyOf(fresh.repeat)), reminder: () => (reminder.value = fresh.reminder === null ? '' : String(fresh.reminder)), people: () => (people.value = fresh.people),
      ends_on: () => {
        ends.input.checked = fresh.ends_on !== null;
        end.value = fresh.ends_on ?? '';
      },
    };
    for (const name of NAMES) if (isSame(mine[name], saved?.[name])) write[name]();
    saved = fresh;
    arrange();
  }

  async function send() {
    const body = draft();
    if (!saved) return api.post('/expenses', body, { key: keyFor(body) });
    const { id, rev, next_on } = saved;
    // Solo ciò che è cambiato: il resto può averlo cambiato qualcun altro.
    const changes = Object.fromEntries(NAMES.filter((name) => !isSame(body[name], saved?.[name])).map((name) => [name, body[name]]));
    if (!Object.keys(changes).length) return saved;
    const change = { ...changes, ...('amount' in changes && asksStart() && start.value === 'next' ? { amount_from: next_on } : {}), rev };
    try {
      return await api.patch(`/expenses/${id}`, change, { key: keyFor(change) });
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== 'conflict') throw error;
      rebase(await api.get(`/expenses/${id}`, context.signal));
      throw new ApiError(409, 'conflict', 'Intanto qualcuno l\'ha modificata: ora vedi la sua versione con sopra le tue modifiche. Controlla e salva di nuovo.');
    }
  }

  return dialog(saved ? 'Modifica' : isSubscription ? 'Nuovo abbonamento' : 'Nuova spesa', (close) => [form({
    fields: [title, amount, klass, people, date, end, notes], submit: saved ? 'Salva' : 'Aggiungi', send: async () => close(await send()),
    actions: [h('button', { type: 'button', onclick: async () => {
      if (await mayLeave()) close();
    } }, 'Annulla')],
  }, title.element, h('div', { class: 'money-pair' }, amount.element, coin.element), start.element, klass.element, people.element, h('div', { class: 'money-pair' }, repeat.element, date.element), past, finish, reminder.element, late, notes.element)],
  { class: 'money-form', leave: mayLeave });
}
