import { rm } from 'node:fs/promises';
import { inLibrary, inTrash, isPrivate, levelNumber, normalizeGrant, rowGrant, viewer, type Area, type Grant } from '../access/grants.ts';
import { createInvite, type Invite } from '../auth/invites.ts';
import { zoneOf } from '../calendar/tz.ts';
import { hashPassword } from '../auth/passwords.ts';
import { revokeSessions } from '../auth/sessions.ts';
import { changeEvents } from '../calendar/model.ts';
import { changeExpenses } from '../expenses/model.ts';
import type { Topic } from '../core/bus.ts';
import type { Ctx } from '../core/context.ts';
import { jsonList, type Row } from '../core/db.ts';
import { ApiError, forbidden, invalid, notFound } from '../core/errors.ts';
import { newId } from '../core/ids.ts';
import { alphabetical } from '../core/names.ts';
import { created, type AuthUser, type Req, type Router } from '../core/router.ts';
import { bool, color, id, int, list, nullable, object, oneOf, optional, str, type Check } from '../core/validate.ts';
import { changeFiles, resetSync } from '../files/changes.ts';
import { removeContents } from '../files/trash.ts';
import { forgetNames, record } from './activity.ts';

export type Role = AuthUser['role'];
export interface Can {
  music: boolean;
  shared_playlists: boolean;
}
export type UserJson = Pick<AuthUser, 'id' | 'username' | 'display_name' | 'color' | 'role' | 'active'>;
export interface AdminUser extends UserJson {
  can: Can;
  quota_bytes: number | null;
  used_bytes: number;
  grants: (Grant & { class_id: string })[];
  created_at: number;
  last_seen_at: number | null;
  has_password: boolean;
  invite_expires_at: number | null;
  session_count: number;
}

/** Colori dell'app, abbastanza diversi tra loro da riconoscere una persona o una classe. */
export const PALETTE = ['#0B6B74', '#2E7DD1', '#5B5BD6', '#A24BC4', '#D6447A', '#D9483B', '#E07A1F', '#C99A06', '#5E9C2B', '#1F9D6B', '#6B7785', '#8A6A4F'] as const;

// ---------------------------------------------------------------- Controlli sui dati in arrivo

/** Campo facoltativo di una richiesta che crea qualcosa: `null` vale come assente. */
export const maybe = <T>(rule: Check<T>): Check<T | null> & { optional: true } => optional(nullable(rule));

// Spazi a larghezza zero e segni che cambiano la direzione del testo farebbero sembrare uguali due nomi diversi.
// Restano U+200C e U+200D: servono agli emoji composti e ad alcune lingue.
const INVISIBLE = /[\u00ad\u115f\u1160\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\u3164\ufeff\uffa0]/g;
export const tidy = (text: string): string => text.replace(INVISIBLE, '').replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ');

/** Un testo di una riga da mostrare: nome di una persona, di una classe, del server. */
export const label = (max: number, min = 1): Check<string> => (value) => {
  const text = str({ min, max, message: 'Campo obbligatorio.' })(typeof value === 'string' ? tidy(value) : value);
  return text && str({ pattern: /[\p{L}\p{N}\p{P}\p{S}]/u, message: 'Serve almeno un carattere visibile.' })(text);
};

/** Nome per l'accesso: maiuscole e spazi ai lati non contano. */
export const username: Check<string> = (value) =>
  str({ min: 2, max: 32, pattern: /^[a-z0-9._-]+$/, message: 'Da 2 a 32 caratteri: lettere minuscole senza accenti, cifre, punto, trattino e trattino basso.' })(
    typeof value === 'string' ? value.toLowerCase() : value,
  );

export const newPassword = str({ min: 8, max: 200, trim: false, message: 'Almeno 8 caratteri.' });

const level = oneOf('none', 'own', 'all');
const grantShape = object({ view: bool, add: optional(bool), edit: optional(level), delete: optional(level) });
/** Un permesso. Ciò che non è scritto non è concesso. */
export const grantRule: Check<Grant> = (value) => {
  const g = grantShape(value);
  return normalizeGrant({ view: g.view, add: g.add ?? false, edit: g.edit ?? 'none', delete: g.delete ?? 'none' });
};

export interface GrantRow {
  id: string;
  grant: Grant;
}
/** Permessi riga per riga; `key` dice a chi o a che cosa si riferiscono. Due righe per la stessa casella non si sa quale valga. */
export const grantRows = (key: 'class_id' | 'user_id'): Check<GrantRow[]> => (value) => {
  const target = object({ [key]: id });
  const rows = list((row): GrantRow => ({ id: target(row)[key]!, grant: grantRule(row) }), { unique: false })(value);
  if (new Set(rows.map((row) => row.id)).size < rows.length) throw invalid({ [key]: 'Ogni riga può comparire una volta sola.' });
  return rows;
};

const role = oneOf('admin', 'member');
const quota = nullable(int({ min: 0 }));
const canShape = object({ music: optional(bool), shared_playlists: optional(bool) });
const NEW_USER = object({
  username, display_name: label(60), color: maybe(color), role: maybe(role), can: maybe(canShape), quota_bytes: optional(quota),
  password: maybe(newPassword), copy_grants_from: maybe(id), grants: maybe(grantRows('class_id')),
});
const USER_PATCH = object({
  username: optional(username), display_name: optional(label(60)), color: optional(color), role: optional(role), active: optional(bool),
  can: optional(canShape), quota_bytes: optional(quota),
});

// ---------------------------------------------------------------- Chi chiede e chi va avvisato

const ids = (rows: { id: string }[]): string[] => rows.map((row) => row.id);
export const everyone = (ctx: Ctx): string[] => ids(ctx.db.all('SELECT id FROM users'));
export const admins = (ctx: Ctx): string[] => ids(ctx.db.all("SELECT id FROM users WHERE role = 'admin'"));

/** Da rileggere quando una persona vede file in più o in meno: cambia anche quanti ne contano le sue cartelle. */
export const LIBRARY: Topic[] = ['files', 'folders'];

/** Segnale dal vivo alle sole persone indicate, a modifica conclusa. */
export function tell(ctx: Ctx, origin: string | null, topics: Topic[], users: Iterable<string>): void {
  const list = [...new Set(users)];
  if (list.length) ctx.db.afterCommit(() => ctx.bus.emit({ topics, origin, users: list }));
}

/** Nome, colore, ruolo o stato di una persona: li vedono tutti. */
export function profileChanged(ctx: Ctx, origin: string | null, userId: string): void {
  tell(ctx, origin, ['me', 'users'], [userId]);
  tell(ctx, origin, ['users'], everyone(ctx).filter((other) => other !== userId));
}

/** Una persona in più o in meno: chi amministra la trova anche tra i permessi di ogni classe. */
function rosterChanged(ctx: Ctx, origin: string): void {
  const all = admins(ctx);
  tell(ctx, origin, ['users', 'classes'], all);
  tell(ctx, origin, ['users'], everyone(ctx).filter((other) => !all.includes(other)));
}

// Chi vede un file dipende solo da proprietario, classi e cestino: di migliaia di file basta guardarne uno per ogni combinazione.
const SAMPLES = `SELECT min(f.id) AS id FROM json_each(?) j CROSS JOIN files f ON f.id = j.value
  GROUP BY f.owner_id, f.trashed_at IS NULL, (SELECT group_concat(x.class_id) FROM file_classes x WHERE x.file_id = f.id)`;

const ANY_OF = 'SELECT 1 FROM json_each(?) j CROSS JOIN files f ON f.id = j.value WHERE';

/** Chi ha almeno uno di questi file nel proprio archivio, e chi nel proprio cestino. */
export function watchers(ctx: Ctx, files: string[]): { library: string[]; trash: string[] } {
  if (!files.length) return { library: [], trash: [] };
  const samples = jsonList(ids(ctx.db.all(SAMPLES, jsonList(files))));
  const users = ctx.db.all<{ id: string; role: Role }>('SELECT id, role FROM users');
  const having = (rule: string): string[] => ids(users.filter((user) => ctx.db.get(`${ANY_OF} ${rule}`, viewer(user), samples)));
  return { library: having(inLibrary()), trash: having(inTrash()) };
}

/**
 * Esegue una modifica che tocca molti file insieme e avvisa chi li vedeva prima o li vede dopo. Chi li ha nell'archivio riparte da capo:
 * scrivere il diario riga per riga costerebbe di più. Il cestino nel diario non c'è, e basta il segnale.
 */
export function changeManyFiles(ctx: Ctx, origin: string | null, files: string[], work: () => void): void {
  const before = watchers(ctx, files);
  work();
  const after = watchers(ctx, files);
  const library = [...new Set([...before.library, ...after.library])];
  resetSync(ctx, origin, library, LIBRARY);
  tell(ctx, origin, ['files'], [...before.trash, ...after.trash].filter((userId) => !library.includes(userId)));
}

/**
 * Chi ha fatto la richiesta, com'è adesso. Va riletto nella transazione: mentre arrivava il corpo o si calcolava un hash
 * può aver perso il ruolo, la sessione o l'account.
 */
export function signedIn(ctx: Ctx, req: Req): { role: Role; password_hash: string | null } {
  const row = ctx.db.get<{ role: Role; password_hash: string | null }>(
    'SELECT u.role, u.password_hash FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND u.active = 1', req.session.id,
  );
  if (!row) throw new ApiError('unauthorized', 'La sessione è scaduta. Accedi di nuovo.');
  return row;
}

const notAdmin = (): ApiError => forbidden('Serve un amministratore.');

export function asAdmin<T>(ctx: Ctx, req: Req, work: () => T): T {
  return ctx.db.tx(() => {
    if (signedIn(ctx, req).role !== 'admin') throw notAdmin();
    return work();
  });
}

/** Da chiamare nella transazione, dopo la modifica: deve restare qualcuno che possa entrare e amministrare. Un invito non accettato non basta. */
export function keepAdmin(ctx: Ctx): void {
  if (ctx.db.get("SELECT 1 FROM users WHERE role = 'admin' AND active = 1 AND password_hash IS NOT NULL")) return;
  throw new ApiError('last_admin', 'Nessuno potrebbe più amministrare il server. Prima dai questo ruolo a un\'altra persona che abbia già una password.');
}

// ---------------------------------------------------------------- Lettura

export const userJson = (row: Row): UserJson => ({
  id: row['id'], username: row['username'], display_name: row['display_name'], color: row['color'], role: row['role'], active: row['active'] === 1,
});

/** I permessi raccolti in una query come `[id, vede, aggiunge, modifica, elimina]`. */
export const grantColumn = (key: string): string => `json_group_array(json_array(${key}, g.can_view, g.can_add, g.edit, g.del))`;
export const readGrants = (json: string): GrantRow[] =>
  (JSON.parse(json) as [string, number, number, number, number][]).map(([key, can_view, can_add, edit, del]) => ({
    id: key, grant: rowGrant({ can_view, can_add, edit, del }),
  }));

const USED = `(SELECT coalesce(sum(size), 0) FROM files WHERE owner_id = u.id)
  + (SELECT coalesce(sum(p.size), 0) FROM uploads p LEFT JOIN files r ON r.id = p.replace_file_id WHERE p.file_id IS NULL AND coalesce(r.owner_id, p.user_id) = u.id)`;

/** Spazio a carico di una persona: i suoi file, cestino e versioni precedenti comprese, e i caricamenti ancora aperti (API.md, 5.4). */
export const usedBytes = (ctx: Ctx, userId: string): number => ctx.db.get<{ n: number }>(`SELECT ${USED} AS n FROM users u WHERE u.id = ?`, userId)?.n ?? 0;

function adminUsers(ctx: Ctx, only: string | null = null): AdminUser[] {
  const rows = ctx.db.all(
    `SELECT u.*, ${USED} AS used_bytes,
       (SELECT count(*) FROM sessions s WHERE s.user_id = u.id) AS session_count,
       (SELECT i.expires_at FROM invites i WHERE i.user_id = u.id AND i.expires_at > :now) AS invite_expires_at,
       (SELECT ${grantColumn('g.class_id')} FROM grants g WHERE g.user_id = u.id) AS grants
     FROM users u WHERE :only IS NULL OR u.id = :only`,
    { only, now: ctx.now() },
  );
  const people: AdminUser[] = rows.map((row) => ({
    ...userJson(row),
    can: { music: row['can_music'] === 1, shared_playlists: row['can_shared_playlists'] === 1 },
    quota_bytes: row['quota_bytes'],
    used_bytes: row['used_bytes'],
    grants: readGrants(row['grants']).map(({ id, grant }) => ({ class_id: id, ...grant })),
    created_at: row['created_at'],
    last_seen_at: row['last_seen_at'],
    has_password: row['password_hash'] !== null,
    invite_expires_at: row['invite_expires_at'],
    session_count: row['session_count'],
  }));
  return alphabetical(people, (person) => person.display_name);
}
const adminUser = (ctx: Ctx, userId: string): AdminUser => adminUsers(ctx, userId)[0]!;

export interface UserRow {
  id: string;
  username: string;
  display_name: string;
  color: string;
  role: Role;
  active: number;
  can_music: number;
  can_shared_playlists: number;
  quota_bytes: number | null;
}
function requireUser(ctx: Ctx, req: Req): UserRow {
  const row = ctx.db.get<UserRow>(
    'SELECT id, username, display_name, color, role, active, can_music, can_shared_playlists, quota_bytes FROM users WHERE id = ?', req.params['id']!,
  );
  if (!row) throw notFound('Utente');
  return row;
}

// ---------------------------------------------------------------- Scrittura

const nameTaken = (): ApiError => new ApiError('name_taken', "C'è già una persona con questo nome utente. Scegline un altro.");

function leastUsedColor(ctx: Ctx): string {
  const used = new Map(ctx.db.all<{ color: string; n: number }>('SELECT color, count(*) AS n FROM users GROUP BY color').map((row) => [row.color, row.n]));
  return PALETTE.reduce((best: string, next) => ((used.get(next) ?? 0) < (used.get(best) ?? 0) ? next : best), PALETTE[0]);
}

export interface NewUser {
  username: string;
  display_name: string;
  role: Role;
  password_hash: string | null;
  color?: string | null | undefined;
  can?: Partial<Can> | null | undefined;
  quota_bytes?: number | null | undefined;
}

/** Crea la riga dell'utente e ne restituisce l'id. Permessi e segnali toccano a chi chiama. */
export function insertUser(ctx: Ctx, user: NewUser): string {
  if (ctx.db.get('SELECT 1 FROM users WHERE username = ?', user.username)) throw nameTaken();
  const userId = newId();
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO users (id, username, display_name, color, role, password_hash, can_music, can_shared_playlists, quota_bytes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    userId, user.username, user.display_name, user.color ?? leastUsedColor(ctx), user.role, user.password_hash,
    Number(user.can?.music ?? true), Number(user.can?.shared_playlists ?? true), user.quota_bytes ?? null, now, now,
  );
  return userId;
}

/** Scrive il permesso di una persona su una classe. Restituisce false se era già così. */
export function setGrant(ctx: Ctx, userId: string, classId: string, grant: Grant): boolean {
  const { view, add, edit, delete: del } = normalizeGrant(grant);
  if (!view) return ctx.db.run('DELETE FROM grants WHERE user_id = ? AND class_id = ?', userId, classId) > 0;
  return (
    ctx.db.run(
      `INSERT INTO grants (user_id, class_id, can_view, can_add, edit, del) VALUES (?, ?, 1, ?, ?, ?)
       ON CONFLICT (user_id, class_id) DO UPDATE SET can_view = 1, can_add = excluded.can_add, edit = excluded.edit, del = excluded.del
       WHERE (can_view, can_add, edit, del) IS NOT (1, excluded.can_add, excluded.edit, excluded.del)`,
      userId, classId, Number(add), levelNumber(edit), levelNumber(del),
    ) > 0
  );
}

/**
 * Permessi cambiati, per le sole persone indicate. Per i file il telefono deve ripartire da capo; se sono cambiati soltanto il calendario o le
 * spese no, basta rileggerli. Chi amministra può già tutto: per lui cambiano solo le tabelle dei permessi.
 */
export function rightsChanged(ctx: Ctx, origin: string | null, userIds: string[], areas: Set<Area>): void {
  if (!userIds.length) return;
  const all = admins(ctx);
  const members = userIds.filter((userId) => !all.includes(userId));
  const topics: Topic[] = ['me', ...(areas.has('files') ? LIBRARY : []), ...(['calendar', 'expenses'] as const).filter((area) => areas.has(area))];
  if (areas.has('files')) resetSync(ctx, origin, members, topics);
  else tell(ctx, origin, topics, members);
  tell(ctx, origin, ['users', 'classes'], all);
}

function firstGrants(ctx: Ctx, copyFrom: string | null | undefined, explicit: GrantRow[] | null | undefined): GrantRow[] {
  if (copyFrom && !ctx.db.get('SELECT 1 FROM users WHERE id = ?', copyFrom)) throw invalid({ copy_grants_from: 'Questa persona non è più tra gli utenti.' });
  if (explicit) requireClasses(ctx, explicit);
  if (copyFrom) {
    const copied = ctx.db.get<{ grants: string }>(`SELECT ${grantColumn('g.class_id')} AS grants FROM grants g WHERE g.user_id = ?`, copyFrom)!;
    return [...readGrants(copied.grants), ...(explicit ?? [])];
  }
  if (explicit) return explicit;
  const classes = ctx.db.all<{ id: string; default_grant: string }>('SELECT id, default_grant FROM classes');
  return classes.map((row) => ({ id: row.id, grant: JSON.parse(row.default_grant) as Grant }));
}

/** Le aree delle classi indicate, dopo aver controllato che esistano tutte. */
function requireClasses(ctx: Ctx, rows: GrantRow[]): Map<string, Area> {
  const found = ctx.db.all<{ id: string; area: Area }>('SELECT id, area FROM classes WHERE id IN (SELECT value FROM json_each(?))', jsonList(ids(rows)));
  const areas = new Map(found.map((row) => [row.id, row.area]));
  if (areas.size < rows.length) throw invalid({ grants: 'Una delle classi non esiste più.' });
  return areas;
}

// ---------------------------------------------------------------- Eliminazione di una persona

export interface Legacy {
  /** Riceve ciò che è condiviso con gli altri. */
  heir: string;
  /** false: eventi, spese e playlist condivisi si eliminano, i file condivisi finiscono nel cestino di `heir`. */
  keep: boolean;
  /** Riceve i file privati; null = si eliminano subito. */
  privateTo: string | null;
}

/** Fino a questo numero di file il diario si scrive riga per riga, e i telefoni degli altri rileggono solo quelli. */
const PRECISE = 1000;

/**
 * Elimina una persona e sistema ciò che lascia. Va chiamata in una transazione. L'ordine conta: registro e diario citano righe che alla
 * fine non ci sono più.
 */
export function removeUser(ctx: Ctx, req: Req, user: { id: string; display_name: string }, legacy: Legacy): void {
  const origin = req.session.id;
  record(ctx, req.user.id, 'user.delete', { type: 'user', id: user.id, name: user.display_name });
  // Ciò che è privato se ne va senza una riga sua.
  forgetNames(
    ctx,
    `SELECT f.id FROM files f WHERE f.owner_id = :gone AND ${isPrivate()}
     UNION ALL SELECT e.id FROM events e JOIN classes c ON c.id = e.class_id WHERE e.owner_id = :gone AND c.scope <> 'shared'
     UNION ALL SELECT s.id FROM expenses s JOIN classes c ON c.id = s.class_id WHERE s.owner_id = :gone AND c.scope <> 'shared'
     UNION ALL SELECT p.id FROM playlists p WHERE p.owner_id = :gone AND NOT p.shared`,
    { gone: user.id },
  );
  // Da quali dispositivi e indirizzi si collegava non serve più a nessuno. Il nome resta solo dove dice chi se n'è andato e che cosa ha fatto.
  ctx.db.run("UPDATE activity SET target_name = NULL, detail = '{}' WHERE user_id = ? AND action LIKE 'auth.%'", user.id);
  // Di ciò che ha segnalato resta il motivo, non quello che ha scritto di suo pugno.
  ctx.db.run("UPDATE activity SET detail = json_remove(detail, '$.note') WHERE user_id = ? AND action LIKE 'report.%'", user.id);
  const gone = passFiles(ctx, origin, user.id, legacy);
  passEvents(ctx, origin, user.id, legacy);
  passExpenses(ctx, origin, user.id, legacy);
  passPlaylists(ctx, origin, user.id, legacy);
  const uploads = ids(ctx.db.all('SELECT id FROM uploads WHERE user_id = ? AND file_id IS NULL', user.id));
  revokeSessions(ctx, { userId: user.id }); // dopo i segnali: su un canale dal vivo già chiuso non si può più scrivere
  // Cartelle, sistemazioni, permessi, playlist rimaste, caricamenti, inviti e diario se ne vanno con la riga.
  ctx.db.run('DELETE FROM users WHERE id = ?', user.id);
  rosterChanged(ctx, origin);
  ctx.db.afterCommit(() => {
    void removeContents(ctx, gone);
    for (const upload of uploads) {
      rm(ctx.store.part(upload), { force: true }).catch((error: unknown) => ctx.log.warn('Un caricamento annullato è rimasto sul disco', error));
    }
  });
}

interface Left {
  id: string;
  name: string;
  object: string;
  trashed: number;
  secret: number;
}

/** Restituisce i file cancellati, di cui resta da buttare il contenuto. */
function passFiles(ctx: Ctx, origin: string, userId: string, { heir, keep, privateTo }: Legacy): Left[] {
  const { db } = ctx;
  const files = db.all<Left>(`SELECT f.id, f.name, f.object, f.trashed_at IS NOT NULL AS trashed, ${isPrivate()} AS secret FROM files f WHERE f.owner_id = ?`, userId);
  const gone = privateTo ? [] : files.filter((file) => file.secret);
  // I file privati che si cancellano non erano negli elenchi di nessun altro: non c'è nessuno a cui dirlo.
  const live = ids(files.filter((file) => !file.trashed && (privateTo || !file.secret)));
  // Nel cestino cambia il proprietario dei suoi, e in quelli degli altri che ha buttato via non c'è più scritto da chi.
  const trashed = ids(db.all('SELECT id FROM files WHERE trashed_at IS NOT NULL AND (owner_id = :gone OR trashed_by = :gone)', { gone: userId }));
  const watching = watchers(ctx, trashed).trash;
  const work = (): void => {
    const now = ctx.now();
    db.run('DELETE FROM files WHERE id IN (SELECT value FROM json_each(?))', jsonList(ids(gone)));
    if (privateTo) db.run(`UPDATE files AS f SET owner_id = ?, updated_at = ? WHERE f.owner_id = ? AND ${isPrivate()}`, privateTo, now, userId);
    if (!keep) db.run('UPDATE files SET trashed_at = ? WHERE owner_id = ? AND trashed_at IS NULL', now, userId);
    db.run('UPDATE files SET owner_id = ?, updated_at = ? WHERE owner_id = ?', heir, now, userId);
  };
  if (live.length <= PRECISE) changeFiles(ctx, origin, live, work);
  else changeManyFiles(ctx, origin, live, work);
  db.run('UPDATE files SET trashed_by = NULL WHERE trashed_at IS NOT NULL AND trashed_by = ?', userId);
  tell(ctx, origin, ['files'], [...watching, ...watchers(ctx, trashed).trash]);
  return gone;
}

function passEvents(ctx: Ctx, origin: string, userId: string, { heir, keep }: Legacy): void {
  const { db } = ctx;
  // Anche quelli a cui era solo invitato: agli altri cambia l'elenco degli invitati.
  const touched = ids(db.all('SELECT id FROM events WHERE owner_id = :gone UNION SELECT event_id FROM event_guests WHERE user_id = :gone', { gone: userId }));
  changeEvents(ctx, origin, touched, () => {
    db.run(
      "DELETE FROM events WHERE owner_id = :gone AND (NOT :keep OR class_id IN (SELECT id FROM classes WHERE scope <> 'shared'))",
      { gone: userId, keep: Number(keep) },
    );
    db.run('UPDATE events SET owner_id = ?, updated_at = ? WHERE owner_id = ?', heir, ctx.now(), userId);
    // Il proprietario non può essere tra i propri invitati.
    db.run('DELETE FROM event_guests WHERE user_id = :heir AND event_id IN (SELECT id FROM events WHERE owner_id = :heir)', { heir });
  });
}

function passExpenses(ctx: Ctx, origin: string, userId: string, { heir, keep }: Legacy): void {
  const { db } = ctx;
  // Anche quelle a cui aveva contribuito: agli altri cambia l'elenco.
  const helped = 'EXISTS (SELECT 1 FROM json_each(expenses.people) WHERE value = :gone)';
  changeExpenses(ctx, origin, ids(db.all(`SELECT id FROM expenses WHERE owner_id = :gone OR ${helped}`, { gone: userId })), () => {
    db.run(
      "DELETE FROM expenses WHERE owner_id = :gone AND (NOT :keep OR class_id IN (SELECT id FROM classes WHERE scope <> 'shared'))",
      { gone: userId, keep: Number(keep) },
    );
    db.run('UPDATE expenses SET owner_id = ?, updated_at = ? WHERE owner_id = ?', heir, ctx.now(), userId);
    // Il nome se ne va, la sua parte resta: altrimenti nei conti di ieri crescerebbe quella degli altri.
    db.run(`UPDATE expenses SET former_people = former_people + 1, people = (SELECT json_group_array(value) FROM json_each(expenses.people) WHERE value <> :gone) WHERE ${helped}`, { gone: userId });
  });
}

function passPlaylists(ctx: Ctx, origin: string, userId: string, { heir, keep }: Legacy): void {
  if (!ctx.db.get('SELECT 1 FROM playlists WHERE owner_id = ? AND shared = 1', userId)) return;
  if (keep) ctx.db.run('UPDATE playlists SET owner_id = ?, updated_at = ? WHERE owner_id = ? AND shared = 1', heir, ctx.now(), userId);
  tell(ctx, origin, ['playlists'], ids(ctx.db.all("SELECT id FROM users WHERE role = 'admin' OR can_music = 1")));
}

// ---------------------------------------------------------------- Rotte

export function register(router: Router, ctx: Ctx): void {
  const { db } = ctx;

  router.get('/admin/users', 'admin', () => ({ items: adminUsers(ctx) }));

  router.post('/admin/users', 'admin', async (req) => {
    const body = await req.body(NEW_USER);
    const hash = body.password ? await hashPassword(body.password) : null;
    let invite: Invite | null = null;
    const userId = asAdmin(ctx, req, () => {
      const grants = firstGrants(ctx, body.copy_grants_from, body.grants);
      const newUser = insertUser(ctx, {
        username: body.username, display_name: body.display_name, role: body.role ?? 'member', password_hash: hash,
        color: body.color, can: body.can, quota_bytes: body.quota_bytes,
      });
      for (const row of grants) setGrant(ctx, newUser, row.id, row.grant);
      if (!hash) invite = createInvite(ctx, newUser, req.user.display_name, zoneOf(req));
      record(ctx, req.user.id, 'user.create', { type: 'user', id: newUser, name: body.display_name }, { role: body.role ?? 'member' });
      rosterChanged(ctx, req.session.id);
      return newUser;
    });
    return created({ user: adminUser(ctx, userId), invite });
  });

  router.patch('/admin/users/:id', 'admin', async (req) => {
    const body = await req.body(USER_PATCH);
    const userId = req.params['id']!;
    db.tx(() => {
      const allowed = signedIn(ctx, req).role === 'admin';
      const was = requireUser(ctx, req);
      const next = {
        username: body.username ?? was.username,
        display_name: body.display_name ?? was.display_name,
        color: body.color ?? was.color,
        role: body.role ?? was.role,
        active: Number(body.active ?? was.active),
        can_music: Number(body.can?.music ?? was.can_music),
        can_shared_playlists: Number(body.can?.shared_playlists ?? was.can_shared_playlists),
        quota_bytes: body.quota_bytes === undefined ? was.quota_bytes : body.quota_bytes,
      };
      const changed = Object.fromEntries(Object.entries(next).filter(([key, value]) => value !== was[key as keyof UserRow]));
      const touches = (...keys: (keyof typeof next)[]): boolean => keys.some((key) => key in changed);
      if (touches('username') && db.get('SELECT 1 FROM users WHERE username = ? AND id <> ?', next.username, userId)) throw nameTaken();
      if (Object.keys(changed).length) {
        db.run(
          `UPDATE users SET username = :username, display_name = :display_name, color = :color, role = :role, active = :active, can_music = :can_music,
             can_shared_playlists = :can_shared_playlists, quota_bytes = :quota_bytes, updated_at = :now WHERE id = :id`,
          { ...next, now: ctx.now(), id: userId },
        );
      }
      if (was.role === 'admin' && was.active && (next.role !== 'admin' || !next.active)) keepAdmin(ctx);
      // Solo adesso: se due amministratori si tolgono il ruolo a vicenda, a chi arriva secondo va detto che resterebbe un server senza nessuno.
      if (!allowed) throw notAdmin();
      if (!Object.keys(changed).length) return;
      record(ctx, req.user.id, 'user.update', { type: 'user', id: userId, name: next.display_name }, changed);
      if (touches('role')) resetSync(ctx, req.session.id, [userId], [...LIBRARY, 'calendar', 'expenses']);
      if (touches('username', 'display_name', 'color', 'role', 'active')) profileChanged(ctx, req.session.id, userId);
      else {
        tell(ctx, req.session.id, ['me'], [userId]);
        tell(ctx, req.session.id, ['users'], admins(ctx));
      }
      if (!next.active) revokeSessions(ctx, { userId }); // per ultimo: prima devono partire i segnali
    });
    return adminUser(ctx, userId);
  });

  router.put('/admin/users/:id/grants', 'admin', async (req) => {
    const { grants } = await req.body(object({ grants: grantRows('class_id') }));
    const userId = req.params['id']!;
    asAdmin(ctx, req, () => {
      const user = requireUser(ctx, req);
      const areas = requireClasses(ctx, grants);
      const changed = grants.filter((row) => setGrant(ctx, userId, row.id, row.grant));
      if (!changed.length) return;
      record(ctx, req.user.id, 'user.grants', { type: 'user', id: userId, name: user.display_name }, { classes: changed.length });
      rightsChanged(ctx, req.session.id, [userId], new Set(changed.map((row) => areas.get(row.id)!)));
    });
    return adminUser(ctx, userId);
  });

  router.post('/admin/users/:id/invite', 'admin', (req) =>
    asAdmin(ctx, req, () => {
      const user = requireUser(ctx, req);
      if (!user.active) throw forbidden('Questa persona è disattivata: riattivala, poi mandale un invito.');
      const invite = createInvite(ctx, user.id, req.user.display_name, zoneOf(req));
      record(ctx, req.user.id, 'user.invite', { type: 'user', id: user.id, name: user.display_name });
      tell(ctx, req.session.id, ['users'], admins(ctx));
      return invite;
    }),
  );

  router.delete('/admin/users/:id/sessions', 'admin', (req) => {
    asAdmin(ctx, req, () => {
      const user = requireUser(ctx, req);
      record(ctx, req.user.id, 'user.update', { type: 'user', id: user.id, name: user.display_name }, { sessions: 'closed' });
      tell(ctx, req.session.id, ['users'], admins(ctx));
      revokeSessions(ctx, { userId: user.id });
    });
  });

  router.delete('/admin/users/:id', 'admin', async (req) => {
    const { transfer_to } = await req.body(object({ transfer_to: id }));
    asAdmin(ctx, req, () => {
      const user = requireUser(ctx, req);
      if (user.id === req.user.id) throw invalid({ id: 'Il tuo account si elimina dal tuo profilo.' });
      const heir = db.get('SELECT 1 FROM users WHERE id = ? AND active = 1', transfer_to);
      if (!heir || transfer_to === user.id) throw invalid({ transfer_to: 'Scegli un altro utente attivo.' });
      // I file privati passano a chi esegue, che poteva già aprirli: mai a un altro membro.
      removeUser(ctx, req, user, { heir: transfer_to, keep: true, privateTo: req.user.id });
      keepAdmin(ctx);
    });
  });
}
