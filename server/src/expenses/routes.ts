import { checkExpenseClass } from '../access/grants.ts';
import { record } from '../admin/activity.ts';
import { label, maybe, signedIn, tell } from '../admin/users.ts';
import { DAY, dayIn, zoneOf } from '../calendar/tz.ts';
import type { Ctx } from '../core/context.ts';
import { jsonList, type Db } from '../core/db.ts';
import { ApiError, forbidden, invalid } from '../core/errors.ts';
import { newId } from '../core/ids.ts';
import { created, type AuthUser, type Req, type Router } from '../core/router.ts';
import { check, id, int, list, nullable, object, oneOf, optional, str, type Check } from '../core/validate.ts';
import { repriced, UNITS } from './charges.ts';
import {
  changeExpenses, expenseJson, expensesBetween, findExpense, findRestorable, saveExpense, searchExpenses, setReminder, type ExpenseData, type ExpenseJson, type SeenExpense,
} from './model.ts';

/** Il periodo più lungo che si può chiedere in una volta: tre anni. */
const LONGEST = 1100;
const MAX_LISTED = 20_000;
const MAX_FOUND = 200;
const MAX_PEOPLE = 50;

// ---------------------------------------------------------------- Che cosa si può mandare

/** Tutte con due decimali: gli importi sono in centesimi. */
const CURRENCIES = ['CHF', 'EUR', 'USD', 'GBP', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'RON', 'CAD', 'AUD'] as const;

const written = str({ pattern: /^(?:19[7-9]\d|2[01]\d\d)-\d\d-\d\d$/, message: 'Serve un giorno tra il 1970 e il 2199, scritto come 2026-12-28.' });
/** Un giorno che esiste: il 31 febbraio `Date` lo prenderebbe per il 3 marzo. */
const day: Check<string> = (value) => {
  const text = written(value);
  const at = Date.parse(text);
  return Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== text ? str({ pattern: /^$/, message: 'Questo giorno non esiste.' })(text) : text;
};
const longText = str({ max: 10_000 });
const notes: Check<string> = (value) => longText(typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '') : value);

const required = { title: label(200), class_id: id, amount: int({ min: 1, max: 100_000_000_000 }), currency: oneOf(...CURRENCIES), date: day };
const free = {
  notes: maybe(notes), repeat: optional(nullable(object({ unit: oneOf(...UNITS), every: int({ min: 1, max: 60 }) }))), ends_on: maybe(day),
  reminder: maybe(int({ min: 0, max: 60 })), people: optional(list(id, { max: MAX_PEOPLE })),
};
const NEW_EXPENSE = object({ ...required, ...free });
const CHANGE = object({
  title: optional(required.title), class_id: optional(required.class_id), amount: optional(required.amount), currency: optional(required.currency),
  date: optional(required.date), ...free, amount_from: maybe(day), rev: maybe(int()),
});

/** Solo un abbonamento ha una fine e dei prezzi di prima. */
function settled(expense: ExpenseData): ExpenseData {
  if (!expense.repeat) return { ...expense, ends_on: null, past_prices: [] };
  if (expense.ends_on !== null && expense.ends_on < expense.date) throw invalid({ ends_on: 'Finisce prima di cominciare.' });
  return expense;
}

/** Chi ha contribuito. Chi c'era già può restare anche se nel frattempo il suo accesso è stato sospeso. */
function readPeople(db: Db, asked: string[], now: string[] = []): string[] {
  const added = asked.filter((userId) => !now.includes(userId));
  const active = db.get<{ n: number }>('SELECT count(*) AS n FROM users WHERE active = 1 AND id IN (SELECT value FROM json_each(?))', jsonList(added))!.n;
  if (active !== added.length) throw invalid({ people: 'Una delle persone scelte non ha più accesso al server.' });
  return asked.toSorted();
}

// ---------------------------------------------------------------- Rotte

export function register(router: Router, ctx: Ctx): void {
  const { db } = ctx;

  /** Chi chiede, riletto nella transazione: mentre arrivava il corpo può aver perso la sessione o il ruolo. */
  const asker = (req: Req): AuthUser => ({ ...req.user, role: signedIn(ctx, req).role });
  const today = (req: Req): string => dayIn(zoneOf(req), ctx.now());
  /** Una spesa da sola arriva con tutto ciò che si è pagato finora. */
  const whole = (req: Req, seen: SeenExpense): ExpenseJson => expenseJson(seen, today(req), seen.expense.date, seen.expense.repeat ? today(req) : seen.expense.date);
  const log = (user: AuthUser, action: 'expense.create' | 'expense.update' | 'expense.delete', { id: expenseId, title }: ExpenseData, detail: Record<string, unknown> = {}): void =>
    record(ctx, user.id, action, { type: 'expense', id: expenseId, name: title }, detail);

  router.get('/expenses', 'user', (req) => {
    const { query, user } = req;
    const words = query.get('query');
    if (words !== null) {
      const found = searchExpenses(db, user, check('query', str({ max: 200 }), words), MAX_FOUND);
      return { items: found.map((seen) => expenseJson(seen, today(req), seen.expense.date, seen.expense.date)) };
    }
    const [from, to] = [check('from', day, query.get('from') ?? ''), check('to', day, query.get('to') ?? '')];
    if (to < from) throw invalid({ to: 'La fine viene prima dell\'inizio.' });
    if (Date.parse(to) - Date.parse(from) > LONGEST * DAY) throw invalid({ to: 'Scegli un periodo di al massimo tre anni.' });
    const expenses = expensesBetween(db, user, from, to, MAX_LISTED + 1);
    if (expenses.length > MAX_LISTED) throw invalid({ to: 'Ci sono troppe spese in questo periodo. Scegli meno giorni.' });
    return { items: expenses.map((seen) => expenseJson(seen, today(req), from, to)) };
  });

  router.get('/expenses/:id', 'user', (req) => whole(req, findExpense(db, req.user, req.params['id']!)));

  router.post('/expenses', 'user', async (req) => {
    const { reminder, ...body } = await req.body(NEW_EXPENSE);
    const expenseId = newId();
    return created(
      changeExpenses(ctx, req.session.id, [expenseId], () => {
        const user = asker(req);
        checkExpenseClass(db, user, user.id, body.class_id);
        const expense = settled({
          ...body, id: expenseId, notes: body.notes ?? '', repeat: body.repeat ?? null, ends_on: body.ends_on ?? null, past_prices: [], people: readPeople(db, body.people ?? []), former_people: 0,
        });
        saveExpense(ctx, expense, user.id);
        setReminder(db, expenseId, user.id, reminder ?? null);
        log(user, 'expense.create', expense);
        return whole(req, findExpense(db, user, expenseId));
      }),
    );
  });

  router.patch('/expenses/:id', 'user', async (req) => {
    const { rev, reminder, amount, amount_from, notes: text, people, ...body } = await req.body(CHANGE);
    const expenseId = req.params['id']!;
    return db.tx(() => {
      const user = asker(req);
      const seen = findExpense(db, user, expenseId);
      const was = seen.expense;
      if (!seen.can.edit) throw forbidden('Non puoi modificare questa spesa.');
      if (rev != null && rev !== seen.rev) {
        throw new ApiError('conflict', 'Questa spesa è cambiata nel frattempo. Riaprila e riprova.', { current_rev: seen.rev });
      }
      if (body.class_id !== undefined && body.class_id !== was.class_id) {
        if (!seen.can.delete) throw forbidden('Per cambiare classe devi poter eliminare questa spesa.');
        checkExpenseClass(db, user, seen.ownerId, body.class_id);
      }
      const asked: ExpenseData = { ...was, ...body, notes: text === undefined ? was.notes : (text ?? ''), people: people ? readPeople(db, people, was.people) : was.people };
      const next = settled({ ...asked, ...(amount !== undefined && repriced(asked, amount, amount_from ?? null)) });
      if (JSON.stringify(next) !== JSON.stringify(was)) {
        changeExpenses(ctx, req.session.id, [expenseId], () => {
          // Il registro tace il titolo di ciò che è privato in quel momento: deve tacerlo se lo era prima o se lo diventa.
          if (seen.secret) log(user, 'expense.update', next);
          saveExpense(ctx, next, seen.ownerId);
          if (!seen.secret) log(user, 'expense.update', next);
        });
      }
      if (reminder !== undefined) remind(req, user, expenseId, reminder);
      return whole(req, findExpense(db, user, expenseId));
    });
  });

  /** Lo cambia ognuno per sé: basta vedere la spesa. Interessa solo agli altri suoi dispositivi. */
  const remind = (req: Req, user: AuthUser, expenseId: string, days: number | null): void => {
    setReminder(db, expenseId, user.id, days);
    tell(ctx, req.session.id, ['expenses'], [user.id]);
  };

  router.put('/expenses/:id/reminder', 'user', async (req) => {
    const { days } = await req.body(object({ days: nullable(int({ min: 0, max: 60 })) }));
    return db.tx(() => {
      const user = asker(req);
      remind(req, user, findExpense(db, user, req.params['id']!).expense.id, days);
      return whole(req, findExpense(db, user, req.params['id']!));
    });
  });

  router.delete('/expenses/:id', 'user', ({ params, session, user }) => {
    const expenseId = params['id']!;
    changeExpenses(ctx, session.id, [expenseId], () => {
      const seen = findExpense(db, user, expenseId);
      if (!seen.can.delete) throw forbidden('Non puoi eliminare questa spesa.');
      db.run('UPDATE expenses SET deleted_at = ? WHERE id = ?', ctx.now(), expenseId);
      log(user, 'expense.delete', seen.expense);
    });
  });

  router.post('/expenses/:id/restore', 'user', (req) => {
    const expenseId = req.params['id']!;
    return db.tx(() => {
      const seen = findRestorable(ctx, req.user, expenseId);
      if (!seen.can.delete) throw forbidden('Non puoi ripristinare questa spesa.');
      if (seen.deleted) {
        changeExpenses(ctx, req.session.id, [expenseId], () => {
          db.run('UPDATE expenses SET deleted_at = NULL WHERE id = ?', expenseId);
          log(req.user, 'expense.update', seen.expense, { restored: true });
        });
      }
      return whole(req, findExpense(db, req.user, expenseId));
    });
  });
}
