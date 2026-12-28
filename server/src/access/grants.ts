import type { Db, Named } from '../core/db.ts';
import { ApiError, forbidden, invalid } from '../core/errors.ts';
import type { AuthUser } from '../core/router.ts';

// UNICO posto dove si decide chi può fare cosa. Le regole in parole sono in docs/API.md, sezione 2.3.
// I frammenti SQL usano i parametri `:u` (id utente) e `:adm` (0|1) che arrivano da `viewer(user)`;
// `f` è l'alias di `files`, `e` quello di `events`, `s` quello di `expenses`.

export type Level = 'none' | 'own' | 'all';
export interface Grant {
  view: boolean;
  add: boolean;
  edit: Level;
  delete: Level;
}
export type Scope = 'shared' | 'busy' | 'personal';
export type Area = 'files' | 'calendar' | 'expenses';
type Who = Pick<AuthUser, 'id' | 'role'>;

const LEVELS: readonly Level[] = ['none', 'own', 'all'];
export const levelNumber = (level: Level): number => LEVELS.indexOf(level);
export const levelName = (n: number): Level => LEVELS[n] ?? 'none';

export const NO_GRANT: Grant = Object.freeze({ view: false, add: false, edit: 'none', delete: 'none' });
export const FULL_GRANT: Grant = Object.freeze({ view: true, add: true, edit: 'all', delete: 'all' });

/** Senza "vede" non resta nessun altro permesso: spegnere un interruttore basta a togliere tutto. */
export const normalizeGrant = (grant: Grant): Grant =>
  grant.view ? { view: true, add: grant.add, edit: grant.edit, delete: grant.delete } : NO_GRANT;

export const viewer = (user: Who): Named => ({ u: user.id, adm: user.role === 'admin' ? 1 : 0 });

// ---------------------------------------------------------------- File: frammenti SQL

const hasClass = (f: string): string => `EXISTS (SELECT 1 FROM file_classes x WHERE x.file_id = ${f}.id)`;
const hasPersonal = (f: string): string => `EXISTS (SELECT 1 FROM file_classes x JOIN classes c ON c.id = x.class_id WHERE x.file_id = ${f}.id AND c.scope = 'personal')`;
const hasViewable = (f: string, u: string, adm: string): string =>
  `EXISTS (SELECT 1 FROM file_classes x LEFT JOIN grants g ON g.class_id = x.class_id AND g.user_id = ${u} WHERE x.file_id = ${f}.id AND (${adm} OR g.can_view))`;

/** Privato: senza classi, o con almeno una classe `personal`. Ne basta una, altrimenti aggiungerne una condivisa pubblicherebbe il file per sbaglio. */
export const isPrivate = (f = 'f'): string => `(NOT ${hasClass(f)} OR ${hasPersonal(f)})`;

/** Il file compare negli elenchi dell'utente. Anche per l'amministratore restano fuori i file privati degli altri. */
export const inLibrary = (f = 'f', u = ':u', adm = ':adm'): string => `(${f}.trashed_at IS NULL AND ${belongs(f, u, adm)})`;

// Come sopra, senza guardare il cestino.
const belongs = (f: string, u: string, adm: string): string =>
  `(CASE WHEN ${f}.owner_id = ${u} THEN NOT ${hasClass(f)} OR ${hasViewable(f, u, adm)} ELSE ${hasViewable(f, u, adm)} AND NOT ${hasPersonal(f)} END)`;

const everyClass = (column: 'edit' | 'del', f: string): string => `(:adm OR CASE WHEN ${hasClass(f)}
  THEN NOT EXISTS (SELECT 1 FROM file_classes x JOIN classes c ON c.id = x.class_id LEFT JOIN grants g ON g.class_id = c.id AND g.user_id = :u
    WHERE x.file_id = ${f}.id AND NOT (coalesce(g.${column}, 0) = 2 AND c.scope = 'shared' OR coalesce(g.${column}, 0) >= 1 AND ${f}.owner_id = :u))
  ELSE ${f}.owner_id = :u END)`;

/** Il file esiste, per l'utente: rotte con l'id. Vale per i file fuori dal cestino. */
export const canSee = (f = 'f'): string => `(${f}.trashed_at IS NULL AND (:adm OR ${belongs(f, ':u', ':adm')}))`;
export const canEdit = (f = 'f'): string => everyClass('edit', f);
export const canDelete = (f = 'f'): string => everyClass('del', f);
/** Il file è nel cestino e l'utente può vederlo lì: è chi avrebbe potuto eliminarlo. */
export const inTrash = (f = 'f'): string => `(${f}.trashed_at IS NOT NULL AND ${canDelete(f)})`;
/** Dal cestino elimina per sempre l'amministratore, o il proprietario che ha il permesso di eliminare. */
export const canPurge = (f = 'f'): string => `(${inTrash(f)} AND (:adm OR ${f}.owner_id = :u))`;

/** Le classi del file che l'utente può sapere, nell'ordine, come elenco JSON. */
export const visibleClassIds = (f = 'f'): string => `(SELECT json_group_array(class_id) FROM (SELECT x.class_id FROM file_classes x JOIN classes c ON c.id = x.class_id
  LEFT JOIN grants g ON g.class_id = c.id AND g.user_id = :u
  WHERE x.file_id = ${f}.id AND (:adm OR g.can_view AND (c.scope = 'shared' OR ${f}.owner_id = :u)) ORDER BY x.position))`;

/** Le sottoclassi del file, solo quelle delle classi che l'utente può sapere, come elenco JSON. */
export const visibleSubclassIds = (f = 'f'): string => `(SELECT json_group_array(id) FROM (SELECT s.id FROM file_subclasses y JOIN subclasses s ON s.id = y.subclass_id
  JOIN file_classes x ON x.file_id = y.file_id AND x.class_id = s.class_id JOIN classes c ON c.id = s.class_id LEFT JOIN grants g ON g.class_id = c.id AND g.user_id = :u
  WHERE y.file_id = ${f}.id AND (:adm OR g.can_view AND (c.scope = 'shared' OR ${f}.owner_id = :u)) ORDER BY x.position, s.position))`;

/** Utenti (attivi o no) che hanno il file tra i propri: a loro va detto quando cambia. */
export function audience(db: Db, fileIds: string[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const rows = db.all<{ file_id: string; user_id: string }>(
    `SELECT f.id AS file_id, w.id AS user_id FROM json_each(?) j CROSS JOIN files f ON f.id = j.value CROSS JOIN users w
     WHERE ${inLibrary('f', 'w.id', "(w.role = 'admin')")}`,
    JSON.stringify(fileIds),
  );
  for (const row of rows) {
    let users = out.get(row.file_id);
    if (!users) out.set(row.file_id, (users = new Set()));
    users.add(row.user_id);
  }
  return out;
}

// ---------------------------------------------------------------- Eventi: frammenti SQL

const isGuest = `(EXISTS (SELECT 1 FROM event_guests i WHERE i.event_id = e.id AND i.user_id = :u) AND e.owner_id <> :u)`;

/** 2 = tutto, 1 = solo "Occupato", 0 = non esiste. In "Occupato" e "Personale" neanche l'amministratore vede di più. */
export const eventAccess = `(CASE WHEN ${isGuest} THEN 2
  ELSE (SELECT CASE WHEN NOT (:adm OR coalesce(g.can_view, 0)) THEN 0 WHEN c.scope = 'shared' OR e.owner_id = :u THEN 2 WHEN c.scope = 'busy' THEN 1 ELSE 0 END
    FROM classes c LEFT JOIN grants g ON g.class_id = c.id AND g.user_id = :u WHERE c.id = e.class_id) END)`;

const eventLevel = (column: 'edit' | 'del'): string => `(${eventAccess} = 2 AND (SELECT CASE
    WHEN e.owner_id = :u THEN (:adm OR coalesce(g.${column}, 0) >= 1)
    ELSE c.scope = 'shared' AND (:adm OR coalesce(g.${column}, 0) = 2) END
  FROM classes c LEFT JOIN grants g ON g.class_id = c.id AND g.user_id = :u WHERE c.id = e.class_id))`;
export const canEditEvent = eventLevel('edit');
export const canDeleteEvent = eventLevel('del');

/** La classe dell'evento se l'utente la conosce, altrimenti ''. */
export const visibleEventClass = `(CASE WHEN :adm OR EXISTS (SELECT 1 FROM grants g WHERE g.class_id = e.class_id AND g.user_id = :u AND g.can_view) THEN e.class_id ELSE '' END)`;

// ---------------------------------------------------------------- Spese: frammenti SQL

const expenseWhere = (rule: string): string =>
  `EXISTS (SELECT 1 FROM classes c LEFT JOIN grants g ON g.class_id = c.id AND g.user_id = :u WHERE c.id = s.class_id AND (:adm OR g.can_view) AND (${rule}))`;

/** La spesa esiste, per l'utente. Di quelle in una classe "Personale" neanche l'amministratore vede le altrui. */
export const canSeeExpense = expenseWhere("c.scope = 'shared' OR s.owner_id = :u");
const expenseLevel = (column: 'edit' | 'del'): string =>
  expenseWhere(`CASE WHEN s.owner_id = :u THEN :adm OR g.${column} >= 1 ELSE c.scope = 'shared' AND (:adm OR g.${column} = 2) END`);
export const canEditExpense = expenseLevel('edit');
export const canDeleteExpense = expenseLevel('del');

// ---------------------------------------------------------------- Classi

export interface GrantedClass {
  id: string;
  area: Area;
  scope: Scope;
  grant: Grant;
}

interface GrantRow {
  id: string;
  area: Area;
  scope: Scope;
  can_view: number | null;
  can_add: number | null;
  edit: number | null;
  del: number | null;
}

export const rowGrant = (row: Pick<GrantRow, 'can_view' | 'can_add' | 'edit' | 'del'>): Grant =>
  row.can_view ? { view: true, add: row.can_add === 1, edit: levelName(row.edit ?? 0), delete: levelName(row.del ?? 0) } : NO_GRANT;

/** Le classi che l'utente può vedere in un'area, con i suoi permessi. Una classe che manca, per lui non esiste. */
export function grantedClasses(db: Db, user: Who, area: Area): Map<string, GrantedClass> {
  const rows = db.all<GrantRow>(
    `SELECT c.id, c.area, c.scope, g.can_view, g.can_add, g.edit, g.del FROM classes c LEFT JOIN grants g ON g.class_id = c.id AND g.user_id = ? WHERE c.area = ?`,
    user.id,
    area,
  );
  const out = new Map<string, GrantedClass>();
  for (const row of rows) {
    const grant = user.role === 'admin' ? FULL_GRANT : rowGrant(row);
    if (grant.view) out.set(row.id, { id: row.id, area: row.area, scope: row.scope, grant });
  }
  return out;
}

const allows = (level: Level, scope: Scope, own: boolean): boolean => (own ? level !== 'none' : level === 'all' && scope === 'shared');

/**
 * Controlla che l'utente possa portare un file (o un file nuovo, con `before` vuoto) da un insieme di classi a un altro.
 * Togliere una classe fa sparire il file a chi lo vedeva da lì: serve lo stesso permesso che per eliminarlo.
 * Lo stesso vale per metterne una `personal` a un file condiviso, che lo nasconde a tutti gli altri.
 */
export function checkClassChange(db: Db, user: Who, ownerId: string, before: string[], after: string[]): void {
  if (after.length === 0) throw new ApiError('class_required', 'Scegli almeno una classe.');
  const known = grantedClasses(db, user, 'files');
  if (after.some((id) => !known.has(id))) throw invalid({ class_ids: 'Una delle classi non esiste più.' });
  if (user.role === 'admin') return;
  const own = ownerId === user.id;
  const wasPrivate = before.length === 0 || db.get(`SELECT 1 FROM classes WHERE scope = 'personal' AND id IN (SELECT value FROM json_each(?))`, JSON.stringify(before)) !== undefined;
  const willBePrivate = after.some((id) => known.get(id)!.scope === 'personal');
  for (const id of after) {
    // Un file che smette di essere privato entra adesso, per gli altri, anche nelle classi che aveva già.
    if (before.includes(id) && !(wasPrivate && !willBePrivate)) continue;
    const { grant, scope } = known.get(id)!;
    if (!grant.add || (scope !== 'shared' && !own)) throw forbidden('Non puoi mettere file in questa classe.');
  }
  for (const id of before) {
    const leaves = !after.includes(id);
    if (!leaves && !(willBePrivate && !wasPrivate)) continue;
    const found = known.get(id);
    if (!found || !allows(found.grant.delete, found.scope, own)) {
      throw forbidden(leaves ? 'Non puoi togliere questo file da una delle sue classi.' : 'Con una classe personale il file sparirebbe agli altri: può farlo solo chi potrebbe eliminarlo.');
    }
  }
}

/**
 * Controlla le sottoclassi scelte per un file con le classi `classIds`: devono essere loro. `asked` sono le classi che il file riceve adesso: di quelle che
 * hanno sottoclassi bisogna dirne almeno una. Una classe che l'utente non conosce non si nomina: la rifiuta `checkClassChange`.
 */
export function checkSubclasses(db: Db, user: Who, classIds: string[], chosen: string[], asked: string[]): void {
  const known = grantedClasses(db, user, 'files');
  const rows = db
    .all<{ id: string; class_id: string; class_name: string }>(
      'SELECT s.id, s.class_id, c.name AS class_name FROM subclasses s JOIN classes c ON c.id = s.class_id WHERE c.id IN (SELECT value FROM json_each(?)) ORDER BY c.position',
      JSON.stringify(classIds),
    )
    .filter((row) => known.has(row.class_id));
  if (chosen.some((id) => !rows.some((row) => row.id === id))) throw invalid({ subclass_ids: 'Una delle sottoclassi non esiste più.' });
  const settled = new Set(rows.filter((row) => chosen.includes(row.id)).map((row) => row.class_id));
  const bare = rows.find((row) => asked.includes(row.class_id) && !settled.has(row.class_id));
  if (bare) throw new ApiError('class_required', `Scegli una sottoclasse di “${bare.class_name}”.`);
}

/** Le classi, tra quelle indicate, in cui l'utente può aggiungere file suoi. */
export function addableClasses(db: Db, user: Who, ids: string[]): string[] {
  const known = grantedClasses(db, user, 'files');
  return ids.filter((id) => known.get(id)?.grant.add);
}

/**
 * Per ogni elenco, le classi che una cartella può assegnare da sola: quelle in cui l'utente può aggiungere file suoi. Se tra le altre ce n'è una personale
 * non ne resta nessuna: con le sole rimaste ciò che si mette lì nascerebbe visibile a tutti.
 */
export function automaticClasses(db: Db, user: Who, lists: string[][]): string[][] {
  const known = grantedClasses(db, user, 'files');
  const personal = new Set(db.all<{ id: string }>("SELECT id FROM classes WHERE scope = 'personal'").map((row) => row.id));
  return lists.map((ids) => {
    const usable = ids.filter((id) => known.get(id)?.grant.add);
    return ids.some((id) => personal.has(id) && !usable.includes(id)) ? [] : usable;
  });
}

/** Classe di un evento o di una spesa nuovi, o a cui si cambia classe (chi chiama ha già controllato modifica ed eliminazione su quella vecchia). */
const checkOneClass = (area: Area, things: string) => (db: Db, user: Who, ownerId: string, classId: string): void => {
  const found = grantedClasses(db, user, area).get(classId);
  if (!found) throw invalid({ class_id: 'Questa classe non esiste più.' });
  if (!found.grant.add || (found.scope !== 'shared' && ownerId !== user.id)) throw forbidden(`Non puoi mettere ${things} in questa classe.`);
};
export const checkEventClass = checkOneClass('calendar', 'appuntamenti');
export const checkExpenseClass = checkOneClass('expenses', 'spese');
