import { addableClasses, canSeeExpense, eventAccess, grantedClasses, NO_GRANT, viewer, type Area, type Grant, type Scope } from '../access/grants.ts';
import { changeEvents, purgeDeletedEvents } from '../calendar/model.ts';
import type { Ctx } from '../core/context.ts';
import { jsonList, type Row } from '../core/db.ts';
import { ApiError, invalid, notFound } from '../core/errors.ts';
import { newId } from '../core/ids.ts';
import { nameKey } from '../core/names.ts';
import { created, type AuthUser, type Req, type Router } from '../core/router.ts';
import { check, color, id, list, nullable, object, oneOf, optional, str, type Check } from '../core/validate.ts';
import { changeExpenses, purgeDeletedExpenses } from '../expenses/model.ts';
import { touchFolders } from '../files/changes.ts';
import { record } from './activity.ts';
import {
  admins, asAdmin, changeManyFiles, grantColumn, grantRows, grantRule, label, maybe, readGrants, rightsChanged, setGrant, tell, type Role,
} from './users.ts';

/** Una divisione dentro una classe dei file: permessi, colore e icona sono quelli della classe. */
export interface SubclassJson {
  id: string;
  name: string;
}
export interface ClassJson {
  id: string;
  area: Area;
  name: string;
  color: string;
  icon: string;
  description: string;
  scope: Scope;
  position: number;
  name_template: string | null;
  /** Nell'ordine deciso da chi amministra. */
  subclasses: SubclassJson[];
}
export interface AdminClass extends ClassJson {
  subclasses: (SubclassJson & { item_count: number })[];
  default_grant: Grant;
  item_count: number;
  grants: (Grant & { user_id: string })[];
}

const ICONS =
  'document invoice contract photo video music book archive person people home work studio school health money car travel food ' +
  'sport heart star lock key target flag idea tools project map chat mail phone calendar clock gift pet plant code box';
/** Dalla più aperta alla più riservata. */
const SCOPES = ['shared', 'busy', 'personal'] as const;
const reserve = (scope: Scope): number => SCOPES.indexOf(scope);

// ---------------------------------------------------------------- Controlli sui dati in arrivo

const area = oneOf('files', 'calendar', 'expenses');
const note = str({ max: 500 });
const icon = str({ pattern: new RegExp(`^(?:${ICONS.replaceAll(' ', '|')})$`), message: 'Scegli una delle icone proposte.' });

const KNOWN = String.raw`\{(?:nome|classe|data|anno|mese|utente)\}`;
const words = [
  str({ pattern: /^[^/\\]*$/, message: 'Nel nome di un file non possono esserci / e \\.' }),
  // Una graffa da sola è un carattere come gli altri; "{…}" deve essere un segnaposto che il server conosce.
  str({ pattern: new RegExp(`^(?:[^{]|${KNOWN}|\\{(?![^{}]*\\}))*$`), message: 'Segnaposto ammessi: {nome}, {classe}, {data}, {anno}, {mese}, {utente}.' }),
  str({ pattern: new RegExp(KNOWN), message: 'Serve almeno un segnaposto, per esempio {nome}: altrimenti i file avrebbero tutti lo stesso nome.' }),
];
/** Vuoto vale come nessun modello: ogni file tiene il suo nome. */
const template: Check<string | null> = nullable((value) => {
  const text = label(200, 0)(value);
  return text === '' ? null : words.reduce((clean, rule) => rule(clean), text);
});

/** Come deve diventare l'elenco: chi ha un id cambia nome o posto, chi non ce l'ha nasce, `removed` sparisce. */
const DIVISION = object({ items: list(object({ id: optional(id), name: label(60) }), { max: 100 }), removed: optional(list(id)) });
type Division = ReturnType<typeof DIVISION>;

const NEW_CLASS = object({
  area, name: label(60), color, icon, description: maybe(note), scope: maybe(oneOf(...SCOPES)), name_template: optional(template), default_grant: maybe(grantRule),
  subclasses: optional(DIVISION),
});
const CLASS_PATCH = object({
  name: optional(label(60)), color: optional(color), icon: optional(icon), description: maybe(note), scope: optional(oneOf(...SCOPES)),
  name_template: optional(template), default_grant: optional(grantRule), subclasses: optional(DIVISION),
});

/** Ciò che dipende dall'area: "Occupato" esiste solo nel calendario, il modello di nome e le sottoclassi solo per i file. */
function checkArea(kind: Area, { scope, name_template: nameTemplate, subclasses }: Pick<ReturnType<typeof CLASS_PATCH>, 'name_template' | 'subclasses'> & { scope?: Scope | null | undefined }): void {
  if (kind !== 'calendar' && scope === 'busy') throw invalid({ scope: `Per ${kind === 'files' ? 'i file' : 'le spese'} si può scegliere solo tra condivisa e personale.` });
  if (kind !== 'files' && subclasses?.items.length) throw invalid({ subclasses: 'Le sottoclassi valgono solo per le classi dei file.' });
  if (kind !== 'files' && nameTemplate) throw invalid({ name_template: 'Il modello di nome vale solo per le classi dei file.' });
}

// ---------------------------------------------------------------- Lettura

/** Le sottoclassi di `c`, nell'ordine, come elenco JSON; `more` aggiunge qualcosa a ognuna. */
const subclassList = (more = ''): string =>
  `(SELECT json_group_array(json_object('id', s.id, 'name', s.name${more})) FROM (SELECT id, name FROM subclasses WHERE class_id = c.id ORDER BY position, id) s) AS subclasses`;
const WITH_COUNT = `, 'item_count', (SELECT count(*) FROM file_subclasses x JOIN files f ON f.id = x.file_id WHERE x.subclass_id = s.id AND f.trashed_at IS NULL)`;

const classJson = (row: Row): ClassJson => ({
  id: row['id'], area: row['area'], name: row['name'], color: row['color'], icon: row['icon'], description: row['description'],
  scope: row['scope'], position: row['position'], name_template: row['name_template'],
  subclasses: JSON.parse(row['subclasses']),
});

/**
 * Le app fino alla 1.1 conoscono solo file e calendario, e una classe di un'altra area le fermerebbe: quelle delle spese viaggiano sempre
 * a parte, in `expense_classes`.
 */
interface Classes<T> {
  classes: T[];
  expense_classes: T[];
}
const apart = <T extends { area: Area }>(all: T[]): Classes<T> => ({
  classes: all.filter((klass) => klass.area !== 'expenses'), expense_classes: all.filter((klass) => klass.area === 'expenses'),
});

/** Le classi che una persona può conoscere, con i suoi permessi. */
export function knownClasses(ctx: Ctx, user: Pick<AuthUser, 'id' | 'role'>): Classes<ClassJson & { grant: Grant }> {
  const granted = new Map((['files', 'calendar', 'expenses'] as const).flatMap((kind) => [...grantedClasses(ctx.db, user, kind)]));
  return apart(ctx.db.all(`SELECT c.*, ${subclassList()} FROM classes c ORDER BY c.area, c.position, c.id`).flatMap((row) => {
    const found = granted.get(row['id']);
    return found ? [{ ...classJson(row), grant: found.grant }] : [];
  }));
}

// Per i file si conta sull'indice e si toglie il cestino: chi amministra può aprire tutto il resto, e verificarlo file per file costerebbe dieci volte tanto.
// Degli eventi altrui in "Occupato" e "Personale", e delle spese altrui in "Personale", non si dice nemmeno quanti sono.
const ITEMS = `CASE c.area
  WHEN 'files' THEN (SELECT count(*) FROM file_classes x WHERE x.class_id = c.id)
    - (SELECT count(*) FROM files f CROSS JOIN file_classes x ON x.file_id = f.id AND x.class_id = c.id WHERE f.trashed_at IS NOT NULL)
  WHEN 'calendar' THEN (SELECT count(*) FROM events e WHERE e.class_id = c.id AND e.deleted_at IS NULL AND ${eventAccess} = 2)
  ELSE (SELECT count(*) FROM expenses s WHERE s.class_id = c.id AND s.deleted_at IS NULL AND ${canSeeExpense}) END`;

function adminClasses(ctx: Ctx, user: AuthUser, only: string | null = null): AdminClass[] {
  return ctx.db
    .all(
      `SELECT c.*, ${subclassList(WITH_COUNT)}, ${ITEMS} AS item_count, (SELECT ${grantColumn('g.user_id')} FROM grants g WHERE g.class_id = c.id) AS grants
       FROM classes c WHERE :only IS NULL OR c.id = :only ORDER BY c.area, c.position, c.id`,
      { ...viewer(user), only },
    )
    .map((row) => ({
      ...classJson(row),
      subclasses: JSON.parse(row['subclasses']),
      default_grant: JSON.parse(row['default_grant']),
      item_count: row['item_count'],
      grants: readGrants(row['grants']).map(({ id, grant }) => ({ user_id: id, ...grant })),
    }));
}

function findClass(ctx: Ctx, classId: string): ClassJson | undefined {
  const row = ctx.db.get(`SELECT c.*, ${subclassList()} FROM classes c WHERE c.id = ?`, classId);
  return row && classJson(row);
}
function requireClass(ctx: Ctx, req: Req): ClassJson {
  const found = findClass(ctx, req.params['id']!);
  if (!found) throw notFound('Classe', 'trovata');
  return found;
}

/** Chi vede la classe tra le proprie: a loro va detto se cambia nome, colore, posto. */
const viewersOf = (ctx: Ctx, classId: string): string[] => [
  ...admins(ctx), ...ctx.db.all<{ user_id: string }>('SELECT user_id FROM grants WHERE class_id = ? AND can_view = 1', classId).map((row) => row.user_id),
];

// ---------------------------------------------------------------- Creazione

export interface NewClass {
  area: Area;
  name: string;
  color: string;
  icon: string;
  description?: string | null | undefined;
  scope?: Scope | null | undefined;
  name_template?: string | null | undefined;
  default_grant?: Grant | null | undefined;
}

const nameTaken = (): ApiError => new ApiError('name_taken', "C'è già una classe con questo nome. Scegline un altro.");
const isTaken = (ctx: Ctx, kind: Area, name: string, except: string): boolean =>
  ctx.db.get('SELECT 1 FROM classes WHERE area = ? AND name_key = ? AND id <> ?', kind, nameKey(name), except) !== undefined;

/** Crea la classe in fondo alla sua area e dà il permesso iniziale a tutti quelli che ci sono già. */
function insertClass(ctx: Ctx, klass: NewClass): string {
  const { db } = ctx;
  if (isTaken(ctx, klass.area, klass.name, '')) throw nameTaken();
  const classId = newId();
  const now = ctx.now();
  const grant = klass.default_grant ?? NO_GRANT;
  db.run(
    `INSERT INTO classes (id, area, name, name_key, color, icon, description, scope, position, name_template, default_grant, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, (SELECT coalesce(max(position) + 1, 0) FROM classes WHERE area = ?), ?, ?, ?, ?)`,
    classId, klass.area, klass.name, nameKey(klass.name), klass.color, klass.icon, klass.description ?? '', klass.scope ?? 'shared', klass.area,
    klass.name_template ?? null, JSON.stringify(grant), now, now,
  );
  for (const { id: userId } of db.all<{ id: string }>('SELECT id FROM users')) setGrant(ctx, userId, classId, grant);
  return classId;
}

/**
 * Applica alle sottoclassi di una classe ciò che chi amministra ha deciso. I file di una tolta restano nella classe. Una che non si nomina, perché creata
 * intanto da un'altra schermata, resta in fondo. Restituisce se è cambiato qualcosa.
 */
function divide(ctx: Ctx, origin: string, classId: string, wish: Division): boolean {
  const { db } = ctx;
  const before = db.all<{ id: string; name: string; name_key: string }>('SELECT id, name, name_key FROM subclasses WHERE class_id = ? ORDER BY position, id', classId);
  const isNamed = (row: { id: string }): boolean => wish.items.some((item) => item.id === row.id);
  if (wish.items.some((item) => item.id && !before.some((row) => row.id === item.id))) throw invalid({ subclasses: 'Una delle sottoclassi non esiste più.' });
  const removed = before.filter((row) => !isNamed(row) && wish.removed?.includes(row.id));
  const others = before.filter((row) => !isNamed(row) && !removed.includes(row));
  // Una richiesta ripetuta trova già nate quelle che aveva creato: senza id e con lo stesso nome, sono loro.
  const wanted = wish.items.map(({ id: known, name }) => ({ id: known ?? others.find((row) => row.name_key === nameKey(name))?.id ?? newId(), name }));
  const after = [...wanted, ...others.filter((row) => !wanted.some((item) => item.id === row.id))];
  if (new Set(after.map((item) => nameKey(item.name))).size < after.length) throw new ApiError('name_taken', 'Due sottoclassi hanno lo stesso nome.');
  if (after.length === before.length && after.every((item, i) => item.id === before[i]!.id && item.name === before[i]!.name)) return false;

  if (removed.length) {
    const gone = jsonList(removed.map((row) => row.id));
    const those = 'subclass_id IN (SELECT value FROM json_each(?))';
    const files = db.all<{ id: string }>(`SELECT DISTINCT file_id AS id FROM file_subclasses WHERE ${those}`, gone).map((row) => row.id);
    const folders = db.all<{ id: string; user_id: string }>(`SELECT DISTINCT d.id, d.user_id FROM folder_subclasses y JOIN folders d ON d.id = y.folder_id WHERE ${those}`, gone);
    changeManyFiles(ctx, origin, files, () => db.run('DELETE FROM subclasses WHERE id IN (SELECT value FROM json_each(?))', gone));
    for (const [userId, rows] of Map.groupBy(folders, (row) => row.user_id)) touchFolders(ctx, origin, userId, rows.map((row) => row.id));
  }
  // Due che si scambiano il nome non devono trovarselo occupato a metà strada.
  db.run('UPDATE subclasses SET name_key = id WHERE class_id = ?', classId);
  after.forEach(({ id: subclassId, name }, position) => db.run(
    `INSERT INTO subclasses (id, class_id, name, name_key, position) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET name = excluded.name, name_key = excluded.name_key, position = excluded.position`,
    subclassId, classId, name, nameKey(name), position,
  ));
  return true;
}

const COLLABORATE: Grant = { view: true, add: true, edit: 'own', delete: 'own' };
const STARTERS: NewClass[] = [
  { area: 'files', name: 'Documenti', color: '#2E7DD1', icon: 'document' },
  { area: 'files', name: 'Fatture', color: '#E07A1F', icon: 'invoice' },
  { area: 'files', name: 'Foto', color: '#1F9D6B', icon: 'photo' },
  { area: 'files', name: 'Video', color: '#D9483B', icon: 'video' },
  { area: 'files', name: 'Musica', color: '#A24BC4', icon: 'music' },
  { area: 'files', name: 'Personale', color: '#6B7785', icon: 'person', scope: 'personal' },
  { area: 'calendar', name: 'Privato', color: '#6B7785', icon: 'lock', scope: 'busy' },
  { area: 'calendar', name: 'Studio', color: '#0B6B74', icon: 'studio' },
  { area: 'calendar', name: 'Obiettivo', color: '#C99A06', icon: 'target' },
  { area: 'expenses', name: 'Casa', color: '#E07A1F', icon: 'home' },
  { area: 'expenses', name: 'Auto', color: '#2E7DD1', icon: 'car' },
  { area: 'expenses', name: 'Lavoro', color: '#0B6B74', icon: 'work' },
];

/**
 * Le classi con cui comincia un server nuovo: chi viene invitato può subito caricare file e segnare i propri appuntamenti. Le spese no: chi le vede
 * lo decide chi amministra, persona per persona.
 */
export function createStarterClasses(ctx: Ctx): void {
  for (const klass of STARTERS) insertClass(ctx, { ...klass, default_grant: klass.area === 'expenses' ? NO_GRANT : COLLABORATE });
}

// ---------------------------------------------------------------- Ambito ed eliminazione

// Ciò che una classe contiene: di chi è, e se non ha altre classi. Compresi il cestino, gli eventi e le spese che si possono ancora ripristinare e i file che
// stanno arrivando: chi li ha mandati ha scelto quella classe com'è adesso.
const CONTENTS: Record<Area, string> = {
  files: `SELECT f.owner_id AS owner, NOT EXISTS (SELECT 1 FROM file_classes y WHERE y.file_id = x.file_id AND y.class_id <> :id) AS alone
      FROM file_classes x JOIN files f ON f.id = x.file_id WHERE x.class_id = :id
    UNION ALL SELECT user_id, json_array_length(class_ids) = 1 FROM uploads
      WHERE file_id IS NULL AND replace_file_id IS NULL AND EXISTS (SELECT 1 FROM json_each(class_ids) WHERE value = :id)`,
  calendar: 'SELECT owner_id AS owner, 1 AS alone FROM events WHERE class_id = :id',
  expenses: 'SELECT owner_id AS owner, 1 AS alone FROM expenses WHERE class_id = :id',
};

/** `foreign`: gli elementi di altre persone. `stuck`: quelli che, senza la classe, resterebbero senza nessuna o non sarebbero più privati. */
function contents(ctx: Ctx, klass: ClassJson, userId: string): { foreign: number; stuck: number } {
  if (klass.area === 'calendar') purgeDeletedEvents(ctx);
  if (klass.area === 'expenses') purgeDeletedExpenses(ctx);
  return ctx.db.get<{ foreign: number; stuck: number }>(
    `SELECT coalesce(sum(owner <> :user), 0) AS "foreign", coalesce(sum(alone OR (:reserved AND owner <> :user)), 0) AS stuck FROM (${CONTENTS[klass.area]})`,
    { id: klass.id, user: userId, reserved: Number(klass.scope !== 'shared') },
  )!;
}

const items = (n: number, one: string, many: string): string => (n === 1 ? one : many.replace('#', new Intl.NumberFormat('it').format(n)));

/**
 * Esegue una modifica che tocca tutti gli elementi di una classe e avvisa chi li vedeva prima o li vede dopo. Anche chi non ha permessi sulla
 * classe può essere tra loro: basta che il file ne abbia anche un'altra, e una classe `personal` in più o in meno glielo toglie o glielo mostra.
 */
function changeItems(ctx: Ctx, origin: string, klass: ClassJson, work: () => void): void {
  const list = (sql: string): string[] => ctx.db.all<{ id: string }>(sql, klass.id).map((row) => row.id);
  if (klass.area === 'calendar') return changeEvents(ctx, origin, list('SELECT id FROM events WHERE class_id = ?'), work);
  if (klass.area === 'expenses') return changeExpenses(ctx, origin, list('SELECT id FROM expenses WHERE class_id = ?'), work);
  changeManyFiles(ctx, origin, list('SELECT file_id AS id FROM file_classes WHERE class_id = ?'), work);
}

function removeClass(ctx: Ctx, req: Req, klass: ClassJson, target: ClassJson | null): void {
  const { db } = ctx;
  const origin = req.session.id;
  const { foreign, stuck } = contents(ctx, klass, req.user.id);
  if (stuck && !target) {
    const message = items(stuck, 'Un elemento usa ancora questa classe: scegli dove spostarlo.', '# elementi usano ancora questa classe: scegli dove spostarli.');
    throw new ApiError('class_in_use', message, { count: stuck });
  }
  if (target && foreign && reserve(target.scope) < reserve(klass.scope)) {
    throw invalid({ reassign_to: 'Contiene elementi privati di altre persone, che lì diventerebbero visibili: scegli una classe altrettanto riservata.' });
  }
  const viewers = viewersOf(ctx, klass.id);
  record(ctx, req.user.id, 'class.delete', { type: 'class', id: klass.id, name: klass.name }, target ? { reassigned_to: target.name } : {});
  changeItems(ctx, origin, klass, () => {
    if (klass.area === 'files') moveFiles(ctx, origin, klass, target);
    else if (target) db.run(`UPDATE ${klass.area === 'calendar' ? 'events' : 'expenses'} SET class_id = ? WHERE class_id = ?`, target.id, klass.id);
    db.run('DELETE FROM classes WHERE id = ?', klass.id);
  });
  tell(ctx, origin, ['classes'], viewers);
}

/** Mette `target` al posto della classe in tutti i file; senza, la toglie e basta. */
function moveFiles(ctx: Ctx, origin: string, klass: ClassJson, target: ClassJson | null): void {
  const { db } = ctx;
  const ends = { from: klass.id, to: target?.id ?? null };
  if (target) {
    // Chi ha già la classe d'arrivo la tiene una volta sola, al posto più importante dei due.
    db.run(
      `UPDATE file_classes AS t SET position = min(position, (SELECT x.position FROM file_classes x WHERE x.file_id = t.file_id AND x.class_id = :from))
       WHERE class_id = :to AND EXISTS (SELECT 1 FROM file_classes x WHERE x.file_id = t.file_id AND x.class_id = :from)`,
      ends,
    );
    db.run('UPDATE OR IGNORE file_classes SET class_id = :to WHERE class_id = :from', ends);
  }
  db.run('DELETE FROM file_classes WHERE class_id = ?', klass.id);
  // Un caricamento partito prima non deve fallire all'ultimo byte per una classe che non c'è più.
  db.run(
    `UPDATE uploads SET class_ids = (SELECT json_group_array(DISTINCT iif(value = :from, :to, value)) FROM json_each(class_ids) WHERE :to IS NOT NULL OR value <> :from)
     WHERE file_id IS NULL AND EXISTS (SELECT 1 FROM json_each(class_ids) WHERE value = :from)`,
    ends,
  );
  // Una cartella che assegnava una classe riservata non deve ritrovarsene una più aperta senza che lo decida chi la usa.
  moveFolderDefaults(ctx, origin, klass, target && reserve(target.scope) >= reserve(klass.scope) ? target : null);
}

/**
 * Le cartelle che assegnavano da sole la classe ne assegnano un'altra, o nessuna. Se era `personal` e nessuna la sostituisce, si tolgono anche
 * le altre: ciò che si copiava lì era privato, e con le sole classi rimaste diventerebbe visibile a tutti in silenzio.
 */
function moveFolderDefaults(ctx: Ctx, origin: string, klass: ClassJson, heir: ClassJson | null): void {
  const { db } = ctx;
  const rows = db.all<{ folder_id: string; user_id: string; role: Role }>(
    'SELECT d.folder_id, w.id AS user_id, w.role FROM folder_classes d JOIN folders o ON o.id = d.folder_id JOIN users w ON w.id = o.user_id WHERE d.class_id = ?',
    klass.id,
  );
  for (const [userId, defaults] of Map.groupBy(rows, (row) => row.user_id)) {
    const folders = defaults.map((row) => row.folder_id);
    const where = { folders: jsonList(folders) };
    const here = 'folder_id IN (SELECT value FROM json_each(:folders))';
    // Una classe in cui non può aggiungere sarebbe ignorata, e resterebbero solo le altre.
    const replaced = heir !== null && addableClasses(db, { id: userId, role: defaults[0]!.role }, [heir.id]).length > 0;
    if (replaced) {
      // Come per i file: chi ha già la classe d'arrivo la tiene al posto più importante dei due.
      const move = { ...where, from: klass.id, to: heir.id };
      db.run(
        `UPDATE folder_classes AS t SET position = min(position, (SELECT x.position FROM folder_classes x WHERE x.folder_id = t.folder_id AND x.class_id = :from))
         WHERE class_id = :to AND ${here} AND EXISTS (SELECT 1 FROM folder_classes x WHERE x.folder_id = t.folder_id AND x.class_id = :from)`,
        move,
      );
      db.run(`UPDATE OR IGNORE folder_classes SET class_id = :to WHERE class_id = :from AND ${here}`, move);
    } else if (klass.scope === 'personal') db.run(`DELETE FROM folder_classes WHERE ${here}`, where);
    touchFolders(ctx, origin, userId, folders);
  }
  db.run('DELETE FROM folder_classes WHERE class_id = ?', klass.id);
  // Senza la classe, la sottoclasse che la cartella assegnava non deve tornare il giorno in cui la classe si rimette.
  db.run(`DELETE FROM folder_subclasses AS y WHERE NOT EXISTS
    (SELECT 1 FROM subclasses s JOIN folder_classes x ON x.class_id = s.class_id WHERE s.id = y.subclass_id AND x.folder_id = y.folder_id)`);
}

// ---------------------------------------------------------------- Rotte

export function register(router: Router, ctx: Ctx): void {
  const { db } = ctx;
  const answer = (req: Req, classId: string): AdminClass => adminClasses(ctx, req.user, classId)[0]!;

  router.get('/admin/classes', 'admin', (req) => {
    const { classes, expense_classes } = apart(adminClasses(ctx, req.user));
    return { items: classes, expense_classes };
  });

  router.post('/admin/classes', 'admin', async (req) => {
    const body = await req.body(NEW_CLASS);
    checkArea(body.area, body);
    const classId = asAdmin(ctx, req, () => {
      const made = insertClass(ctx, body);
      if (body.subclasses) divide(ctx, req.session.id, made, body.subclasses);
      record(ctx, req.user.id, 'class.create', { type: 'class', id: made, name: body.name });
      // Una classe nuova è vuota: non cambia nessun file, evento o spesa, solo l'elenco delle classi di chi la vede.
      tell(ctx, req.session.id, ['me', 'classes'], viewersOf(ctx, made));
      return made;
    });
    return created(answer(req, classId));
  });

  router.put('/admin/classes/order', 'admin', async (req) => {
    const body = await req.body(object({ area, ids: list(id) }));
    asAdmin(ctx, req, () => {
      const now = db.all<{ id: string; position: number }>('SELECT id, position FROM classes WHERE area = ? ORDER BY position, id', body.area);
      if (body.ids.some((wanted) => !now.some((row) => row.id === wanted))) throw invalid({ ids: 'Una delle classi non esiste più.' });
      // Chi manca dall'elenco, per esempio una classe appena creata da un'altra schermata, resta in fondo.
      const order = [...body.ids, ...now.map((row) => row.id).filter((other) => !body.ids.includes(other))];
      const moved = order.filter((classId, position) => now.find((row) => row.id === classId)!.position !== position);
      if (!moved.length) return;
      order.forEach((classId, position) => db.run('UPDATE classes SET position = ? WHERE id = ?', position, classId));
      tell(ctx, req.session.id, ['classes'], order.flatMap((classId) => viewersOf(ctx, classId)));
    });
  });

  router.patch('/admin/classes/:id', 'admin', async (req) => {
    const body = await req.body(CLASS_PATCH);
    const classId = asAdmin(ctx, req, () => {
      const was = requireClass(ctx, req);
      checkArea(was.area, body);
      const next = {
        name: body.name ?? was.name,
        color: body.color ?? was.color,
        icon: body.icon ?? was.icon,
        description: body.description === undefined ? was.description : (body.description ?? ''),
        scope: body.scope ?? was.scope,
        name_template: body.name_template === undefined ? was.name_template : body.name_template,
      };
      const changed = Object.fromEntries(Object.entries(next).filter(([key, value]) => value !== was[key as keyof ClassJson]));
      if ('name' in changed && isTaken(ctx, was.area, next.name, was.id)) throw nameTaken();
      if (reserve(next.scope) < reserve(was.scope)) {
        const { foreign: count } = contents(ctx, was, req.user.id);
        if (count) {
          const message = items(
            count,
            "Contiene un elemento nato privato di un'altra persona, che diventerebbe visibile. Crea una nuova classe condivisa.",
            'Contiene # elementi nati privati di altre persone, che diventerebbero visibili. Crea una nuova classe condivisa.',
          );
          throw new ApiError('class_in_use', message, { count });
        }
      }
      const update = (): void =>
        void db.run(
          `UPDATE classes SET name = :name, name_key = :key, color = :color, icon = :icon, description = :description, scope = :scope,
             name_template = :name_template, updated_at = :now WHERE id = :id`,
          { ...next, key: nameKey(next.name), now: ctx.now(), id: was.id },
        );
      // Vale solo per chi arriverà: chi c'è già tiene i permessi che ha.
      const grant = body.default_grant && JSON.stringify(body.default_grant);
      const defaults = grant && db.run('UPDATE classes SET default_grant = :grant WHERE id = :id AND default_grant <> :grant', { grant, id: was.id });
      const divided = body.subclasses !== undefined && divide(ctx, req.session.id, was.id, body.subclasses);
      if (!Object.keys(changed).length && !defaults && !divided) return was.id;
      if ('scope' in changed) changeItems(ctx, req.session.id, was, update);
      else update();
      // Chi copiava cose private in una cartella con questa classe le pubblicherebbe senza accorgersene.
      if (reserve(next.scope) < reserve(was.scope)) moveFolderDefaults(ctx, req.session.id, was, null);
      record(ctx, req.user.id, 'class.update', { type: 'class', id: was.id, name: next.name }, { ...changed, ...(defaults ? { default_grant: body.default_grant } : {}), ...(divided ? { subclasses: true } : {}) });
      tell(ctx, req.session.id, ['classes'], divided || Object.keys(changed).length ? viewersOf(ctx, was.id) : admins(ctx));
      return was.id;
    });
    return answer(req, classId);
  });

  router.put('/admin/classes/:id/grants', 'admin', async (req) => {
    const { grants } = await req.body(object({ grants: grantRows('user_id') }));
    const classId = asAdmin(ctx, req, () => {
      const klass = requireClass(ctx, req);
      const known = db.get<{ n: number }>('SELECT count(*) AS n FROM users WHERE id IN (SELECT value FROM json_each(?))', jsonList(grants.map((row) => row.id)))!.n;
      if (known < grants.length) throw invalid({ grants: "Una delle persone non c'è più." });
      const changed = grants.filter((row) => setGrant(ctx, row.id, klass.id, row.grant)).map((row) => row.id);
      if (changed.length) record(ctx, req.user.id, 'class.grants', { type: 'class', id: klass.id, name: klass.name }, { users: changed.length });
      rightsChanged(ctx, req.session.id, changed, new Set([klass.area]));
      return klass.id;
    });
    return answer(req, classId);
  });

  router.delete('/admin/classes/:id', 'admin', (req) => {
    const raw = req.query.get('reassign_to');
    const targetId = raw ? check('reassign_to', id, raw) : null;
    asAdmin(ctx, req, () => {
      const klass = requireClass(ctx, req);
      const target = targetId && targetId !== klass.id ? findClass(ctx, targetId) : null;
      if (targetId && target?.area !== klass.area) throw invalid({ reassign_to: "Scegli un'altra classe della stessa area." });
      removeClass(ctx, req, klass, target ?? null);
    });
  });
}
