import { canDeleteExpense, canEditExpense, canSeeExpense, viewer } from '../access/grants.ts';
import { forgetNames } from '../admin/activity.ts';
import { DAY } from '../calendar/tz.ts';
import type { Ctx } from '../core/context.ts';
import { jsonList, NEXT_REV, type Db, type Named } from '../core/db.ts';
import { notFound } from '../core/errors.ts';
import { searchKey, searchTerms } from '../core/names.ts';
import type { AuthUser } from '../core/router.ts';
import { chargesBetween, nextFrom, type Charge, type Cost } from './charges.ts';

// Le spese nel database: come si leggono per chi le chiede, come si salvano e a chi si dice che sono cambiate.

/** Una spesa eliminata si può ripristinare per questi giorni; poi sparisce davvero. */
const KEEP_DAYS = 30;

export interface ExpenseData extends Cost {
  id: string;
  class_id: string;
  title: string;
  notes: string;
  currency: string;
  /** Chi ha contribuito, in parti uguali; sempre nello stesso ordine. */
  people: string[];
  /** Quante altre persone avevano contribuito e non hanno più un account. */
  former_people: number;
}

/** Una spesa per chi la sta chiedendo. */
export interface SeenExpense {
  expense: ExpenseData;
  ownerId: string;
  /** Quanti giorni prima avvisare chi chiede. */
  reminder: number | null;
  /** Sta in una classe `personal`. */
  secret: boolean;
  can: { edit: boolean; delete: boolean };
  rev: number;
  createdAt: number;
  updatedAt: number;
  deleted: boolean;
}

export interface ExpenseJson extends ExpenseData {
  owner_id: string;
  /** È di ognuno: gli altri non lo vedono. */
  reminder: number | null;
  next_on: string | null;
  charges: Charge[];
  rev: number;
  created_at: number;
  updated_at: number;
  can: { edit: boolean; delete: boolean };
}

// ---------------------------------------------------------------- Lettura

/** `where` è scritto qui sotto, mai con testo di fuori. Parametri: `viewer(user)` più quelli che nomina. */
function select(db: Db, user: AuthUser, where: string, params: Named): SeenExpense[] {
  const rows = db.all(
    `SELECT s.*, ${canEditExpense} AS can_edit, ${canDeleteExpense} AS can_delete, (SELECT c.scope <> 'shared' FROM classes c WHERE c.id = s.class_id) AS secret,
       (SELECT r.days FROM expense_reminders r WHERE r.expense_id = s.id AND r.user_id = :u) AS reminder
     FROM expenses s WHERE ${canSeeExpense} AND ${where}`,
    { ...viewer(user), ...params },
  );
  return rows.map((row) => ({
    expense: {
      id: row['id'], class_id: row['class_id'], title: row['title'], notes: row['notes'], amount: row['amount'], currency: row['currency'], date: row['date'],
      repeat: row['unit'] === null ? null : { unit: row['unit'], every: row['every'] }, ends_on: row['ends_on'], past_prices: JSON.parse(row['past_prices']),
      people: JSON.parse(row['people']), former_people: row['former_people'],
    },
    ownerId: row['owner_id'], reminder: row['reminder'], secret: row['secret'] === 1, can: { edit: row['can_edit'] === 1, delete: row['can_delete'] === 1 },
    rev: row['rev'], createdAt: row['created_at'], updatedAt: row['updated_at'], deleted: row['deleted_at'] !== null,
  }));
}

export function findExpense(db: Db, user: AuthUser, id: string): SeenExpense {
  const [seen] = select(db, user, 's.id = :id AND s.deleted_at IS NULL', { id });
  if (!seen) throw notFound('Spesa', 'trovata');
  return seen;
}

/** Come sopra, ma comprende una spesa eliminata da poco, che però esiste solo per chi poteva eliminarla. */
export function findRestorable(ctx: Ctx, user: AuthUser, id: string): SeenExpense {
  const [seen] = select(ctx.db, user, `s.id = :id AND (s.deleted_at IS NULL OR s.deleted_at > :since AND ${canDeleteExpense})`, { id, since: oldest(ctx) });
  if (!seen) throw notFound('Spesa', 'trovata');
  return seen;
}

/** Le spese fatte nel periodo e tutti gli abbonamenti, anche conclusi; dalla più recente, al massimo `limit`. */
export const expensesBetween = (db: Db, user: AuthUser, from: string, to: string, limit: number): SeenExpense[] =>
  select(db, user, 's.deleted_at IS NULL AND (s.unit IS NOT NULL OR s.date BETWEEN :from AND :to) ORDER BY s.date DESC, s.id DESC LIMIT :limit', { from, to, limit });

/** Spese e abbonamenti di qualsiasi data con tutte le parole cercate; dalla più recente. */
export function searchExpenses(db: Db, user: AuthUser, query: string, limit: number): SeenExpense[] {
  const terms = searchTerms(query);
  if (!terms.length) return [];
  const params: Named = { limit };
  terms.forEach((term, i) => (params[`t${i}`] = term));
  const found = terms.map((_, i) => `s.search LIKE :t${i} ESCAPE '\\'`).join(' AND ');
  return select(db, user, `s.deleted_at IS NULL AND ${found} ORDER BY s.date DESC, s.id DESC LIMIT :limit`, params);
}

/** Con ciò che si è pagato, o si pagherà, da `from` a `to`. `today` è il giorno di chi guarda. */
export const expenseJson = ({ expense, ...seen }: SeenExpense, today: string, from: string, to: string): ExpenseJson => ({
  ...expense, owner_id: seen.ownerId, reminder: seen.reminder, next_on: nextFrom(expense, today), charges: chargesBetween(expense, from, to),
  rev: seen.rev, created_at: seen.createdAt, updated_at: seen.updatedAt, can: seen.can,
});

// ---------------------------------------------------------------- Scrittura

const FIELDS = ['class_id', 'title', 'notes', 'amount', 'currency', 'date', 'unit', 'every', 'ends_on', 'past_prices', 'people', 'former_people', 'search'];
const SAVE = `INSERT INTO expenses (id, owner_id, created_at, updated_at, ${FIELDS.join(', ')}) VALUES (:id, :owner_id, :now, :now, ${FIELDS.map((f) => `:${f}`).join(', ')})
  ON CONFLICT (id) DO UPDATE SET ${FIELDS.map((f) => `${f} = excluded.${f}`).join(', ')}, rev = ${NEXT_REV}, updated_at = excluded.updated_at`;

/** Una che c'è già passa alla revisione successiva e resta di chi l'ha segnata. */
export function saveExpense(ctx: Ctx, { repeat, past_prices, people, ...expense }: ExpenseData, ownerId: string): void {
  ctx.db.run(SAVE, {
    ...expense, owner_id: ownerId, now: ctx.now(), unit: repeat?.unit ?? null, every: repeat?.every ?? null, past_prices: JSON.stringify(past_prices),
    people: JSON.stringify(people), search: searchKey(expense.title, expense.notes),
  });
}

export function setReminder(db: Db, expenseId: string, userId: string, days: number | null): void {
  if (days === null) db.run('DELETE FROM expense_reminders WHERE expense_id = ? AND user_id = ?', expenseId, userId);
  else db.run('INSERT INTO expense_reminders (expense_id, user_id, days) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET days = excluded.days', expenseId, userId, days);
}

/** Chi vede almeno una di queste spese. La regola è quella delle letture, un utente alla volta. */
function audience(db: Db, ids: string[]): string[] {
  const query = `SELECT 1 FROM expenses s WHERE s.id IN (SELECT value FROM json_each(:ids)) AND s.deleted_at IS NULL AND ${canSeeExpense} LIMIT 1`;
  const users = db.all<Pick<AuthUser, 'id' | 'role'>>('SELECT id, role FROM users');
  return users.filter((user) => db.get(query, { ...viewer(user), ids: jsonList(ids) })).map((user) => user.id);
}

/** Esegue `work`, che modifica le spese indicate, e avvisa chi ne vedeva o ne vede una. L'id di una nuova va deciso prima, così può stare in `ids`. */
export function changeExpenses<T>(ctx: Ctx, origin: string | null, ids: string[], work: () => T): T {
  return ctx.db.tx(() => {
    const before = audience(ctx.db, ids);
    const result = work();
    const users = [...new Set([...before, ...audience(ctx.db, ids)])];
    if (users.length) ctx.db.afterCommit(() => ctx.bus.emit({ topics: ['expenses'], origin, users }));
    return result;
  });
}

const oldest = (ctx: Ctx): number => ctx.now() - KEEP_DAYS * DAY;

/** Toglie per sempre le spese eliminate da più di un mese (lavoro notturno). Restituisce quante erano. */
export const purgeDeletedExpenses = (ctx: Ctx): number => ctx.db.tx(() => {
  const until = oldest(ctx);
  // La loro classe può essere diventata privata dopo che erano state eliminate.
  forgetNames(ctx, "SELECT s.id FROM expenses s JOIN classes c ON c.id = s.class_id WHERE s.deleted_at <= :until AND c.scope <> 'shared'", { until });
  return ctx.db.run('DELETE FROM expenses WHERE deleted_at <= ?', until);
});
