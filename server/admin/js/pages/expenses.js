import { api } from '../api.js';
import { capital } from '../calendar/words.js';
import { iconButton, moreButton, searchBox, segmented } from '../controls.js';
import { h } from '../dom.js';
import { addDays, alone, contributors, firstDay, monthOf, monthText, openBook, priceOn, today, wholeYear, yearOf } from '../expenses/book.js';
import { saveSheet, sheet } from '../expenses/csv.js';
import { openExpense, showExpense } from '../expenses/detail.js';
import { editExpense } from '../expenses/form.js';
import { LOCAL_CURRENCY, money } from '../expenses/money.js';
import { PARTS_NOTE, faces, shareLine, tellsMore, whoColor, whoMark, whoName } from '../expenses/people.js';
import { caption, change, dayBrief, dayLong, everyText, monthLetter, monthName, monthTitle, until } from '../expenses/words.js';
import { counted } from '../format.js';
import { icon } from '../icons.js';
import { empty, remote, tile } from '../parts.js';

// Le spese: quanto si è speso in un mese, in un anno o da sempre, per che cosa e da chi, e gli abbonamenti con ciò che pesano. Le stesse cose dell'app.

/** @typedef {import('../parts.js').Page} Page */
/** @typedef {import('../dom.js').Child} Child */
/** @typedef {import('../expenses/book.js').Expense} Expense */
/** @typedef {import('../expenses/book.js').Book} Book */
/** Un mese, un anno, tutto o gli abbonamenti. Di `month` ci si ricorda sempre: è quello a cui si torna. @typedef {{ mode: 'month' | 'year' | 'all' | 'subscriptions', month: number }} View */

/** Si leggono tre anni alla volta: di questi il server ha anche quello prima e quello dopo. */
const [EARLIEST, LATEST] = [1971, 2198];
/** Il primo mese in cui il server accetta una spesa, e quanti mesi dà al massimo in una volta. */
const [OLDEST, PIECE] = [1970 * 12, 36];
/** Quanti risultati dà al massimo una ricerca. */
const MOST_FOUND = 200;
const thisMonth = () => monthOf(today());

/** Che cosa mostra un indirizzo, o `null` se non esiste. @returns {View | null} */
export function viewOf(/** @type {string[]} */ params, /** @type {number} */ month) {
  const [text = ''] = params;
  if (params.length > 1) return null;
  if (!text) return { mode: 'month', month: thisMonth() };
  if (text === 'abbonamenti') return { mode: 'subscriptions', month };
  if (text === 'tutto') return { mode: 'all', month };
  const [, year, index] = /^(\d{4})(?:-(0[1-9]|1[0-2]))?$/.exec(text) ?? [];
  if (!year || Number(year) < EARLIEST || Number(year) > LATEST) return null;
  return index ? { mode: 'month', month: Number(year) * 12 + Number(index) - 1 } : { mode: 'year', month: Number(year) * 12 + (month % 12) };
}
export const hrefOf = (/** @type {View} */ { mode, month }) =>
  mode === 'subscriptions' ? '#/spese/abbonamenti' : mode === 'all' ? '#/spese/tutto' : mode === 'year' ? `#/spese/${yearOf(month)}` : month === thisMonth() ? '#/spese' : `#/spese/${monthText(month)}`;

const block = (/** @type {string} */ title, /** @type {Child} */ action, /** @type {Child[]} */ ...children) => h('section', { class: 'money-block' }, h('header', {}, h('h2', {}, title), action), ...children);

/** Tutte le spese fino a oggi. Il server le dà a pezzi: ogni abbonamento torna a essere uno solo, con tutti i suoi pagamenti. */
async function allExpenses(/** @type {AbortSignal} */ signal) {
  const last = thisMonth();
  const starts = Array.from({ length: Math.ceil((last - OLDEST + 1) / PIECE) }, (_, i) => OLDEST + i * PIECE);
  const pieces = await Promise.all(starts.map((first) => api.get(`/expenses?from=${firstDay(first)}&to=${addDays(firstDay(Math.min(first + PIECE, last + 1)), -1)}`, signal)));
  /** @type {Map<string, Expense>} */
  const found = new Map();
  for (const expense of /** @type {Expense[]} */ (pieces.flatMap(({ items }) => items))) {
    const known = found.get(expense.id);
    if (known) known.charges.push(...expense.charges);
    else found.set(expense.id, expense);
  }
  return [...found.values()];
}

export function expenses(/** @type {Page} */ page) {
  const { context, go } = page;
  const first = viewOf(page.params, thisMonth());
  if (!first) return go('#/spese', { replace: true });
  let view = first;
  let [classId, words, showsEnded] = ['', '', false];
  /** @type {Book | null} */
  let shownBook = null;

  page.layout('wide');
  const yearRead = () => yearOf(view.mode === 'subscriptions' ? thisMonth() : view.month);
  /** Che cosa si è letto: tutto, o i tre anni intorno a uno. */
  const scope = () => (view.mode === 'all' ? 'all' : yearRead());
  const table = remote(page, {
    topics: ['expenses'], rows: 8, draw,
    read: async (signal) => {
      if (words) return { found: /** @type {Expense[]} */ ((await api.get(`/expenses?query=${encodeURIComponent(words)}`, signal)).items) };
      if (view.mode === 'all') return { items: await allExpenses(signal) };
      const year = yearRead();
      return { items: /** @type {Expense[]} */ ((await api.get(`/expenses?from=${year - 1}-01-01&to=${year + 1}-12-31`, signal)).items) };
    },
  });
  const refresh = () => void table.load();

  const modes = segmented({
    label: 'Che cosa vedere', value: view.mode, options: [{ value: 'month', label: 'Mese' }, { value: 'year', label: 'Anno' }, { value: 'all', label: 'Tutto' }, { value: 'subscriptions', label: 'Abbonamenti' }],
    // Dall'anno in corso si torna al mese in corso, non a uno che deve ancora arrivare.
    onpick: (mode) => go(hrefOf({ mode: /** @type {View['mode']} */ (mode), month: mode === 'month' && view.mode === 'year' && yearOf(view.month) === yearOf(thisMonth()) ? thisMonth() : view.month })),
  });
  const seek = searchBox({ label: 'Cerca tra le spese', id: 'cerca-spese', onsearch: (text) => {
    words = text.slice(0, 200);
    refresh();
  } });
  const tools = h('div', { class: 'money-tools' }, modes, seek.element);

  function head() {
    const { expenseClasses: all, me } = context;
    const canAdd = all.some(({ grant }) => grant.add);
    tools.hidden = !all.length;
    page.heading('Spese', { actions: [
      canAdd && h('button', { type: 'button', class: 'primary', id: 'nuova-spesa', onclick: () => void add(false) }, 'Nuova spesa'),
      canAdd && h('button', { type: 'button', id: 'nuovo-abbonamento', onclick: () => void add(true) }, 'Nuovo abbonamento'),
      all.length > 0 && moreButton(() => [
        { label: `Esporta ${view.mode === 'month' ? monthTitle(view.month).toLocaleLowerCase('it') : view.mode === 'all' ? 'tutto' : `il ${yearRead()}`} per Excel o Numbers`, icon: 'download', run: exportSheet },
        me.role === 'admin' && { label: 'Classi delle spese, e chi le vede', icon: 'classes', href: '#/classi' },
      ]),
    ] });
  }

  async function add(/** @type {boolean} */ isSubscription) {
    const made = await editExpense(context, { isSubscription, currency: context.prefs.get('expenses.currency', '') });
    if (!made) return;
    context.prefs.set('expenses.currency', made.currency);
    // Si va dove si vede: chi segna una spesa di novembre guardando dicembre penserebbe che si sia persa.
    const wanted = hrefOf(made.repeat ? { mode: 'subscriptions', month: view.month } : { mode: 'month', month: monthOf(made.date) });
    const isThere = made.repeat ? view.mode === 'subscriptions' : view.mode === 'month' && view.month === monthOf(made.date);
    if (classId !== made.class_id) classId = '';
    refresh();
    if (!isThere) go(wanted);
  }

  function exportSheet() {
    if (!shownBook) return;
    const { history, now } = shownBook;
    if (view.mode === 'all') return saveSheet('Spese', sheet(shownBook.entries(history, classId).filter(({ date }) => date <= now), context));
    const span = view.mode === 'month' ? alone(view.month) : wholeYear(yearRead() * 12);
    saveSheet(`Spese ${view.mode === 'month' ? monthTitle(view.month).toLocaleLowerCase('it') : yearRead()}`, sheet(shownBook.entries(span, classId), context));
  }

  const classOf = (/** @type {string} */ id) => context.expenseClasses.find((klass) => klass.id === id);
  const pick = (/** @type {string} */ id) => {
    classId = classId === id ? '' : id;
    table.redraw();
  };

  /**
   * Una spesa in un elenco.
   * @param {{ expense: Expense, amount: number, detail?: string, note?: string, isDim?: boolean, id: string }} options `note`: al posto del nome della classe
   */
  function row({ expense, amount, detail, note, isDim = false, id }) {
    const klass = classOf(expense.class_id);
    const owner = expense.owner_id === context.me.id ? undefined : context.users.find((user) => user.id === expense.owner_id);
    return h('li', {}, h('button', { type: 'button', class: 'money-row', id, 'data-dim': isDim, onclick: () => void showExpense(context, expense, refresh) },
      klass && tile(klass),
      h('span', { class: 'row-text' },
        // Dove si dice ogni quanto si ripete, il segno sarebbe di troppo.
        h('span', { class: 'row-name' }, expense.title, !!expense.repeat && !note && [' ', h('span', { class: 'money-repeats', title: 'Abbonamento' }, icon('repeat'), h('span', { class: 'hidden-text' }, 'abbonamento'))]),
        h('span', { class: 'hint' }, [note ?? klass?.name, owner?.display_name].filter(Boolean).join(' · '), contributors(expense).length > 1 && faces(context, expense.people))),
      h('span', { class: 'money-side' }, h('span', { class: 'amount' }, money(amount, expense.currency)), detail && h('span', { class: 'hint' }, detail))));
  }
  const rows = (/** @type {Parameters<typeof row>[0][]} */ all) => h('ul', { class: 'money-rows' }, all.map(row));

  /** Se c'è solo chi guarda non dice niente di nuovo, e non si mostra. */
  const people = (/** @type {string} */ title, /** @type {{ key: string, amount: number }[]} */ parts, /** @type {string} */ currency) => tellsMore(context, parts) && block(title, null,
    h('ul', { class: 'money-shares' }, parts.map(({ key, amount }) => shareLine({
      mark: whoMark(context, key), name: whoName(context, key), amount, total: parts.reduce((sum, part) => sum + part.amount, 0), currency, color: whoColor(context, key),
    }))), h('p', { class: 'hint' }, PARTS_NOTE));

  function draw(/** @type {{ found?: Expense[], items?: Expense[] }} */ { found, items = [] }) {
    if (!context.expenseClasses.length) {
      return empty(h('h2', {}, 'Tieni d\'occhio le spese'), h('p', { class: 'hint' }, 'Qui si segnano le spese fatte e gli abbonamenti, con un avviso sull\'iPhone prima che si rinnovino. Per cominciare crea una classe, come Casa, Auto o Studio, e scegli chi la vede.'),
        h('a', { class: 'button primary', href: '#/classi/nuova?area=expenses' }, 'Crea la prima classe'));
    }
    if (!classOf(classId)) classId = '';
    if (found) return results(found);
    const book = openBook(items, today());
    shownBook = book;
    const wanted = context.prefs.get('expenses.currency', '');
    if (view.mode === 'subscriptions') return subscriptions(book);
    return (view.mode === 'all' ? everything : period)(book, book.currencies.includes(wanted) ? wanted : book.currencies[0] ?? (wanted || LOCAL_CURRENCY));
  }

  const results = (/** @type {Expense[]} */ found) => (!found.length ? empty(`Nessuna spesa con “${words}” nel titolo o nelle note.`)
    : block(found.length === MOST_FOUND ? `I primi ${MOST_FOUND} risultati` : counted(found.length, 'risultato', 'risultati'), null,
      rows(found.map((expense) => ({ expense, amount: expense.amount, detail: dayLong(expense.date, today()), id: `trovata-${expense.id}` })))));

  function period(/** @type {Book} */ book, /** @type {string} */ currency) {
    const [isYear, current] = [view.mode === 'year', thisMonth()];
    const span = isYear ? wholeYear(view.month) : alone(view.month);
    const isRunning = span[0] <= current && current <= span[1];
    const shown = { span, currency, classId };
    const total = book.total(span, currency, classId);
    const trend = change(book, shown);
    const step = (/** @type {-1 | 1} */ by) => {
      const month = view.month + by * (isYear ? 12 : 1);
      return iconButton({
        icon: by < 0 ? 'left' : 'right', id: by < 0 ? 'prima' : 'dopo', label: `${isYear ? 'Anno' : 'Mese'} ${by < 0 ? 'precedente' : 'successivo'}`,
        disabled: yearOf(month) < EARLIEST || yearOf(month) > LATEST, onclick: () => go(hrefOf({ mode: view.mode, month })),
      });
    };

    return h('div', { class: 'money' },
      h('div', { class: 'money-summary' },
        h('section', { class: 'money-card' },
          h('div', { class: 'money-when' }, step(-1), h('h2', {}, isYear ? String(yearOf(view.month)) : monthTitle(view.month)), step(1), !isRunning && h('a', { href: hrefOf({ mode: view.mode, month: current }) }, 'Torna a oggi')),
          h('p', { class: 'money-total' }, money(isRunning ? total.paid : total.all, currency)),
          h('p', { class: 'hint' }, caption(book, shown, classOf(classId)?.name)),
          trend && h('p', { class: 'trend', 'data-trend': trend.trend }, icon({ same: 'minus', more: 'up', less: 'down' }[trend.trend]), trend.text),
          otherCurrencies(book, currency, (one) => book.total(span, one, classId).all),
          chart(book, currency, isYear ? span[1] : null)),
        byClass(book, span, currency),
        people('Per persona', book.parts(span, currency, classId), currency)),
      h('div', { class: 'money-list' }, isYear ? months(book, currency, span[1]) : movements(book, span)));
  }

  /** Ogni valuta fa conto a sé: si tocca per passare a un'altra. */
  function otherCurrencies(/** @type {Book} */ book, /** @type {string} */ currency, /** @type {(one: string) => number} */ amountOf) {
    const others = book.currencies.filter((one) => one !== currency).map((one) => ({ one, amount: amountOf(one) })).filter(({ amount }) => amount);
    return others.length > 0 && h('div', { class: 'money-others' }, others.map(({ one, amount }) => h('button', { type: 'button', id: `valuta-${one}`, title: `Mostra i conti in ${one}`, onclick: () => {
      context.prefs.set('expenses.currency', one);
      table.redraw();
    } }, `+ ${money(amount, one)}`)));
  }

  /** Quanto è andato in ogni classe: si tocca per vederne una sola. */
  function byClass(/** @type {Book} */ book, /** @type {import('../expenses/book.js').Span} */ span, /** @type {string} */ currency) {
    const shares = book.shares(span, currency);
    const whole = shares.reduce((sum, { amount }) => sum + amount, 0);
    return (shares.length > 1 || !!classId) && block('Per classe', !!classId && h('button', { type: 'button', class: 'quiet', id: 'tutte-le-classi', onclick: () => pick(classId) }, 'Tutte'),
      h('ul', { class: 'money-shares' }, shares.map(({ key, amount }) => {
        const klass = classOf(key);
        return klass && shareLine({
          mark: tile(klass), name: klass.name, amount, total: whole, currency, color: klass.color,
          onclick: () => pick(key), id: `peso-${key}`, 'aria-pressed': String(classId === key), 'data-dim': !!classId && classId !== key, title: `Mostra solo ${klass.name}`,
        });
      })));
  }

  /** Tutto ciò che si è speso, dalla prima spesa a oggi, e quanto in ogni anno. */
  function everything(/** @type {Book} */ book, /** @type {string} */ currency) {
    const { history: span } = book;
    const [start, years, klass] = [book.start(currency, classId), book.years(currency, classId), classOf(classId)];
    const place = klass ? ` per ${klass.name}` : '';
    return h('div', { class: 'money' },
      h('div', { class: 'money-summary' },
        h('section', { class: 'money-card' },
          h('p', { class: 'money-total' }, money(book.total(span, currency, classId).paid, currency)),
          h('p', { class: 'hint' }, start ? `Spesi in tutto${place}, da ${monthTitle(monthOf(start)).toLocaleLowerCase('it')}` : `Ancora nessuna spesa${place}`),
          otherCurrencies(book, currency, (one) => book.total(span, one, classId).paid)),
        byClass(book, span, currency),
        people('Per persona', book.parts(span, currency, classId), currency)),
      h('div', { class: 'money-list' }, years.length > 0 && block('Anno per anno', null, h('ul', { class: 'money-rows' }, years.map(({ year, amount }) =>
        h('li', {}, h('a', { class: 'money-row', id: `anno-${year}`, href: hrefOf({ mode: 'year', month: year * 12 }) },
          h('span', { class: 'row-text' }, h('span', { class: 'row-name' }, String(year), year === yearOf(thisMonth()) && h('span', { class: 'hint' }, ' finora'))),
          h('span', { class: 'amount' }, money(amount, currency)), icon('right'))))))));
  }

  /** Dodici mesi, uno per colonna: si tocca per aprirne uno. Di un anno intero (`end`) nessuno è scelto, e sbiadisce ciò che deve ancora arrivare. */
  function chart(/** @type {Book} */ book, /** @type {string} */ currency, /** @type {number | null} */ end) {
    const current = thisMonth();
    // L'ultimo è quello di oggi finché quello scelto ci sta dentro, così aprendone uno gli altri non scorrono via.
    const bars = book.bars(end ?? (view.month <= current && view.month > current - 12 ? current : view.month), currency, classId);
    const most = Math.max(...bars.map(({ amount }) => amount));
    if (!most) return null;
    // Dal primo mese in cui si è segnato qualcosa, senza quello in corso, che non è finito.
    const past = bars.filter(({ month }) => month < current);
    const full = past.slice(past.findIndex(({ amount }) => amount) >>> 0);
    return [
      h('ul', { class: 'money-bars', 'aria-label': 'Mese per mese', style: { '--c': classOf(classId)?.color ?? 'var(--accent)' } }, bars.map(({ month, amount }) => {
        const text = `${monthTitle(month)}: ${money(amount, currency)}`;
        return h('li', {}, h('a', {
          href: hrefOf({ mode: 'month', month }), id: `mese-${month}`, title: text, 'aria-label': text, 'aria-current': end === null && month === view.month ? 'true' : null, 'data-dim': end === null ? month !== view.month : month > current,
        }, h('span', { class: 'money-bar', style: { '--h': `${((amount / most) * 100).toFixed(1)}%` } }), h('span', {}, monthLetter(month))));
      })),
      full.length > 1 && h('p', { class: 'hint' }, `In media ${money(Math.floor(full.reduce((sum, { amount }) => sum + amount, 0) / full.length), currency)} al mese`),
    ];
  }

  function movements(/** @type {Book} */ book, /** @type {import('../expenses/book.js').Span} */ span) {
    const all = book.entries(span, classId);
    if (!all.length) return empty(h('h2', {}, 'Nessuna spesa'), h('p', { class: 'hint' }, 'Le spese e gli abbonamenti di questo mese compaiono qui.'));
    const [ahead, done] = [all.filter(({ date }) => date > book.now).reverse(), all.filter(({ date }) => date <= book.now)];
    const idOf = (/** @type {import('../expenses/book.js').Entry} */ { expense, date }) => `voce-${expense.id}-${date}`;
    return [
      ahead.length > 0 && block('In arrivo', null, rows(ahead.map((entry) => ({ ...entry, detail: until(entry.date, book.now), isDim: true, id: idOf(entry) })))),
      done.length > 0 && block(counted(done.length, 'movimento', 'movimenti'), null, rows(done.map((entry) => ({ ...entry, detail: dayBrief(entry.date, book.now), id: idOf(entry) })))),
    ];
  }

  function months(/** @type {Book} */ book, /** @type {string} */ currency, /** @type {number} */ last) {
    const [all, current] = [book.bars(last, currency, classId).filter(({ amount }) => amount).reverse(), thisMonth()];
    if (!all.length) return empty(h('h2', {}, 'Nessuna spesa'), h('p', { class: 'hint' }, 'Le spese e gli abbonamenti di quest\'anno compaiono qui.'));
    return block('Mese per mese', null, h('ul', { class: 'money-rows' }, all.map(({ month, amount }) => h('li', {}, h('a', { class: 'money-row', id: `riga-${month}`, href: hrefOf({ mode: 'month', month }), 'data-dim': month > current },
      h('span', { class: 'row-text' }, h('span', { class: 'row-name' }, capital(monthName(month)), month > current && h('span', { class: 'hint' }, ' previsto'))), h('span', { class: 'amount' }, money(amount, currency)), icon('right'))))));
  }

  function subscriptions(/** @type {Book} */ book) {
    const [active, ended, weights] = [book.active(classId), book.ended(classId), book.weights(classId)];
    if (!book.active().length && !book.ended().length) {
      return empty(h('h2', {}, 'Nessun abbonamento'), h('p', { class: 'hint' }, 'Segna ciò che si rinnova da solo: affitto, telefono, assicurazioni. Vedi quanto pesa ogni mese, e un avviso ti arriva sull\'iPhone prima del rinnovo.'));
    }
    const classes = context.expenseClasses.filter(({ id }) => book.active().some((one) => one.class_id === id));
    const note = (/** @type {Expense} */ { repeat, class_id }) => [repeat && everyText(repeat), classOf(class_id)?.name].filter(Boolean).join(' · ');
    return h('div', { class: 'money' },
      h('div', { class: 'money-summary' },
        h('section', { class: 'money-card' },
          weights.map(({ key, amount }, i) => h('div', { 'data-second': i > 0 }, h('p', { class: 'money-total' }, money(Math.round(amount / 12), key), ' ', h('span', {}, 'al mese')), h('p', { class: 'hint' }, `${money(Math.round(amount), key)} all'anno`))),
          h('p', { class: 'hint' }, active.length ? `${counted(active.length, 'abbonamento in corso', 'abbonamenti in corso')}. Ciò che si paga una volta l'anno è diviso su dodici mesi.` : 'Nessun abbonamento in corso.'),
          classes.length > 1 && h('div', { class: 'money-classes', role: 'group', 'aria-label': 'Classe' }, classes.map((klass) => h('button', {
            type: 'button', id: `classe-${klass.id}`, style: { '--c': klass.color }, 'aria-pressed': String(classId === klass.id), onclick: () => pick(klass.id),
          }, klass.name)))),
        weights.length > 0 && people('Per persona, al mese', book.monthlyParts(weights[0].key, classId), weights[0].key)),
      h('div', { class: 'money-list' },
        active.length > 0 && block('Prossimi rinnovi', null, rows(active.map((expense) => ({
          expense, amount: priceOn(expense, expense.next_on ?? book.now), detail: until(expense.next_on ?? book.now, book.now), note: note(expense), id: `rinnovo-${expense.id}`,
        })))),
        ended.length > 0 && h('details', { class: 'money-block', open: showsEnded, ontoggle: (/** @type {any} */ event) => {
          showsEnded = event.currentTarget.open;
        } }, h('summary', {}, `Conclusi (${ended.length})`), rows(ended.map((expense) => ({
          expense, amount: expense.amount, detail: expense.ends_on ? dayLong(expense.ends_on, book.now) : '', note: note(expense), isDim: true, id: `concluso-${expense.id}`,
        }))))));
  }

  /** Cambia solo il resto dell'indirizzo: la pagina resta aperta. */
  function arrive(/** @type {string[]} */ params, /** @type {URLSearchParams} */ query) {
    const next = viewOf(params, view.month);
    if (!next) return go('#/spese', { replace: true });
    const before = scope();
    view = next;
    for (const input of modes.querySelectorAll('input')) input.checked = input.value === view.mode;
    if (words) {
      words = '';
      const input = /** @type {HTMLInputElement} */ (seek.element.querySelector('input'));
      input.value = '';
      input.dispatchEvent(new Event('input'));
      table.restart();
    } else if (scope() === before) table.redraw();
    else table.restart();
    open(query);
  }
  /** `?spesa=`: si apre una volta sola, e l'indirizzo torna quello del mese. */
  function open(/** @type {URLSearchParams} */ query) {
    const asked = query.get('spesa');
    if (!asked) return;
    go(hrefOf(view), { replace: true });
    void openExpense(context, asked, refresh);
  }

  page.body.append(tools, table.element);
  head();
  page.onroute(arrive);
  page.onrights(() => {
    head();
    refresh();
  });
  open(page.query);
}
