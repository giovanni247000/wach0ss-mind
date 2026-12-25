import { canDeleteEvent, canEditEvent, eventAccess, viewer, visibleEventClass } from '../access/grants.ts';
import { forgetNames } from '../admin/activity.ts';
import type { Ctx } from '../core/context.ts';
import { jsonList, NEXT_REV, type Db, type Named } from '../core/db.ts';
import { notFound } from '../core/errors.ts';
import { searchKey, searchTerms } from '../core/names.ts';
import type { AuthUser } from '../core/router.ts';
import { DAY } from './tz.ts';
import { span, type EventData, type Exceptions, type Occurrence, type Patch, type Recurrence, type Saved, type Texts, type Time, type Window } from './recurrence.ts';

// Gli appuntamenti nel database: come si leggono per chi li chiede, come si salvano e a chi si dice che sono cambiati.

/** Un evento eliminato si può ripristinare per questi giorni; poi sparisce davvero. */
const KEEP_DAYS = 30;

export interface Guest {
  user_id: string;
  status: 'pending' | 'accepted' | 'tentative' | 'declined';
}
export interface GuestRow extends Guest {
  responded_at: number | null;
}
type Can = { edit: boolean; delete: boolean };

export interface EventJson extends Time, Texts {
  id: string;
  owner_id: string;
  class_id: string;
  recurrence: Recurrence | null;
  guests: Guest[];
  rev: number;
  created_at: number;
  updated_at: number;
  can: Can;
}
export interface OccurrenceJson extends Omit<EventJson, 'created_at'> {
  occurrence: string | null;
  exception: boolean;
  access: 'full' | 'busy';
}

/** Un evento per chi lo sta chiedendo. Contiene tutto, anche se l'accesso è "Occupato": al client arriva solo attraverso `eventJson` e `occurrenceJson`. */
export interface Seen extends Saved {
  ownerId: string;
  guests: GuestRow[];
  access: 'full' | 'busy';
  /** La classe, se chi chiede la conosce; altrimenti ''. */
  classId: string;
  /** Sta in una classe `busy` o `personal`. */
  secret: boolean;
  can: Can;
  rev: number;
  createdAt: number;
  updatedAt: number;
  deleted: boolean;
}

interface EventRow extends Omit<EventData, 'all_day' | 'start' | 'end' | 'recurrence' | 'reminders'> {
  owner_id: string;
  all_day: number;
  start_at: number | null;
  end_at: number | null;
  recurrence: string | null;
  reminders: string;
  rev: number;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
  access: number;
  known_class: string;
  secret: number;
  can_edit: number;
  can_delete: number;
}

// ---------------------------------------------------------------- Lettura

/** `where` è scritto qui sotto, mai con testo di fuori. Parametri: `viewer(user)` più quelli che nomina. */
function select(db: Db, user: AuthUser, where: string, params: Named): Seen[] {
  const rows = db.all<EventRow>(
    `SELECT e.id, e.owner_id, e.class_id, e.title, e.location, e.notes, e.all_day, e.start_at, e.end_at, e.start_date, e.end_date, e.tz, e.recurrence, e.start_local, e.end_local,
       e.reminders, e.rev, e.created_at, e.updated_at, e.deleted_at,
       ${eventAccess} AS access, ${visibleEventClass} AS known_class, ${canEditEvent} AS can_edit, ${canDeleteEvent} AS can_delete,
       (SELECT c.scope <> 'shared' FROM classes c WHERE c.id = e.class_id) AS secret
     FROM events e WHERE ${where}`,
    { ...viewer(user), ...params },
  );
  const exceptions = readExceptions(db, rows.filter((row) => row.recurrence !== null).map((row) => row.id));
  const guests = readGuests(db, rows.filter((row) => row.access === 2).map((row) => row.id));
  return rows.map((row) => ({
    event: eventData(row),
    exceptions: exceptions.get(row.id) ?? new Map(),
    ownerId: row.owner_id,
    // Un evento può passare a chi era tra gli invitati: da proprietario non lo è più.
    guests: (guests.get(row.id) ?? []).filter((guest) => guest.user_id !== row.owner_id),
    access: row.access === 2 ? 'full' : 'busy',
    classId: row.known_class,
    secret: row.secret === 1,
    can: { edit: row.can_edit === 1, delete: row.can_delete === 1 },
    rev: row.rev,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deleted: row.deleted_at !== null,
  }));
}

const eventData = (row: EventRow): EventData => ({
  id: row.id, class_id: row.class_id, title: row.title, location: row.location, notes: row.notes, reminders: JSON.parse(row.reminders),
  all_day: row.all_day === 1, start: row.start_at, end: row.end_at, start_date: row.start_date, end_date: row.end_date, tz: row.tz,
  recurrence: row.recurrence === null ? null : JSON.parse(row.recurrence), start_local: row.start_local, end_local: row.end_local,
});

function readExceptions(db: Db, ids: string[]): Map<string, Exceptions> {
  const out = new Map<string, Exceptions>();
  if (!ids.length) return out;
  const rows = db.all<{ event_id: string; occurrence: string; cancelled: number; patch: string | null }>(
    'SELECT event_id, occurrence, cancelled, patch FROM event_exceptions WHERE event_id IN (SELECT value FROM json_each(?))', jsonList(ids),
  );
  for (const row of rows) {
    let mine = out.get(row.event_id);
    if (!mine) out.set(row.event_id, (mine = new Map()));
    mine.set(row.occurrence, { cancelled: row.cancelled === 1, patch: row.patch === null ? null : (JSON.parse(row.patch) as Patch) });
  }
  return out;
}

function readGuests(db: Db, ids: string[]): Map<string, GuestRow[]> {
  const out = new Map<string, GuestRow[]>();
  if (!ids.length) return out;
  const rows = db.all<GuestRow & { event_id: string }>(
    'SELECT event_id, user_id, status, responded_at FROM event_guests WHERE event_id IN (SELECT value FROM json_each(?)) ORDER BY event_id, user_id', jsonList(ids),
  );
  for (const { event_id, ...guest } of rows) {
    const mine = out.get(event_id);
    if (mine) mine.push(guest);
    else out.set(event_id, [guest]);
  }
  return out;
}

/** L'evento con tutti i dettagli. Per chi non può leggerli non esiste, nemmeno se nel calendario lo trova come "Occupato". */
export function findEvent(db: Db, user: AuthUser, id: string): Seen {
  const [seen] = select(db, user, `e.id = :id AND e.deleted_at IS NULL AND ${eventAccess} = 2`, { id });
  if (!seen) throw notFound('Appuntamento');
  return seen;
}

/** Come sopra, ma comprende un evento eliminato da poco, che però esiste solo per chi poteva eliminarlo. */
export function findRestorable(ctx: Ctx, user: AuthUser, id: string): Seen {
  const [seen] = select(ctx.db, user, `e.id = :id AND ${eventAccess} = 2 AND (e.deleted_at IS NULL OR e.deleted_at > :since AND ${canDeleteEvent})`, { id, since: oldest(ctx) });
  if (!seen) throw notFound('Appuntamento');
  return seen;
}

/** Gli eventi che possono avere una data nel periodo, compresi quelli visti come "Occupato"; al massimo `limit`. */
export function eventsBetween(db: Db, user: AuthUser, window: Window, filter: { classIds: string[]; ownerId: string | null }, limit: number): Seen[] {
  return select(
    db, user,
    // Con il filtro per classe gli "Occupato" restano fuori: rivelerebbero la classe. Lo stesso per chi è invitato e la classe non la conosce.
    `e.deleted_at IS NULL AND e.span_start < :end AND e.span_end >= :start AND (:owner IS NULL OR e.owner_id = :owner)
       AND (:classes IS NULL OR (e.class_id IN (SELECT value FROM json_each(:classes)) AND ${visibleEventClass} <> '' AND ${eventAccess} = 2))
       AND ${eventAccess} > 0 LIMIT :limit`,
    { start: window.start, end: window.end, owner: filter.ownerId, classes: filter.classIds.length ? jsonList(filter.classIds) : null, limit },
  );
}

/** Gli inviti a cui l'utente non ha ancora risposto e che potrebbero avere una data non finita. */
export function openInvites(db: Db, user: AuthUser, now: number): Seen[] {
  return select(
    db, user,
    `e.id IN (SELECT event_id FROM event_guests WHERE user_id = :u AND status = 'pending') AND e.owner_id <> :u
       AND e.deleted_at IS NULL AND e.span_end >= :now AND ${eventAccess} = 2`,
    { now },
  );
}

/**
 * Eventi con tutte le parole cercate nei loro testi, o in quelli delle loro date cambiate. Al massimo `limit`: prima quelli in corso e i prossimi,
 * poi i passati dal più recente. Le parole possono stare in date diverse: se una le ha davvero tutte lo dice `mentions`.
 */
export function searchEvents(db: Db, user: AuthUser, query: string, now: number, limit: number): Seen[] {
  const terms = searchTerms(query);
  if (!terms.length) return [];
  const params: Named = { now, limit };
  terms.forEach((term, i) => (params[`t${i}`] = term));
  const found = `e.deleted_at IS NULL AND ${terms.map((_, i) => `e.search LIKE :t${i} ESCAPE '\\'`).join(' AND ')} AND ${eventAccess} = 2`;
  const coming = select(db, user, `${found} AND e.span_end >= :now ORDER BY max(e.span_start, :now), e.span_end LIMIT :limit`, params);
  if (coming.length === limit) return coming;
  return [...coming, ...select(db, user, `${found} AND e.span_end < :now ORDER BY e.span_end DESC LIMIT :limit`, { ...params, limit: limit - coming.length })];
}

/** Se dei testi contengono tutte le parole cercate, con le stesse regole della ricerca in SQL. */
export function mentions(query: string): (texts: Texts) => boolean {
  const words = searchTerms(query).map((term) => term.slice(1, -1).replace(/\\(.)/g, '$1'));
  return ({ title, location, notes }) => {
    const text = searchKey(title, location, notes);
    return words.every((word) => text.includes(word));
  };
}

// ---------------------------------------------------------------- Risposte

export function eventJson({ event, ...seen }: Seen): EventJson {
  const { start_local: _start, end_local: _end, ...known } = event;
  return {
    ...known, owner_id: seen.ownerId, class_id: seen.classId, guests: seen.guests.map(({ user_id, status }) => ({ user_id, status })), rev: seen.rev,
    created_at: seen.createdAt, updated_at: seen.updatedAt, can: seen.can,
  };
}

/** Una data. Di quelle "Occupato" escono solo gli orari: tutto il resto è costante, uguale per ogni evento. `tz` è il fuso di chi guarda. */
export function occurrenceJson(seen: Seen, date: Occurrence, tz: string): OccurrenceJson {
  const { key, all_day, start, end, start_date, end_date } = date;
  if (seen.access !== 'full') {
    return {
      id: seen.event.id, owner_id: seen.ownerId, all_day, start, end, start_date, end_date, occurrence: key, access: 'busy',
      title: 'Occupato', class_id: '', location: '', notes: '', tz, exception: false, recurrence: null, reminders: [], guests: [], rev: 0, updated_at: 0,
      can: { edit: false, delete: false },
    };
  }
  const { created_at: _, ...event } = eventJson(seen);
  return {
    ...event, title: date.title, location: date.location, notes: date.notes, reminders: date.reminders, all_day, start, end, start_date, end_date, tz: date.tz,
    occurrence: key, exception: date.exception, access: 'full',
  };
}

// ---------------------------------------------------------------- Scrittura

const FIELDS = [
  'class_id', 'title', 'location', 'notes', 'all_day', 'start_at', 'end_at', 'start_date', 'end_date', 'tz', 'recurrence', 'start_local', 'end_local',
  'span_start', 'span_end', 'reminders', 'search',
];
const SAVE = `INSERT INTO events (id, owner_id, created_at, updated_at, ${FIELDS.join(', ')}) VALUES (:id, :owner_id, :now, :now, ${FIELDS.map((f) => `:${f}`).join(', ')})
  ON CONFLICT (id) DO UPDATE SET ${FIELDS.map((f) => `${f} = excluded.${f}`).join(', ')}, rev = ${NEXT_REV}, updated_at = excluded.updated_at`;

/** Salva l'evento con le sue eccezioni: uno che c'è già passa alla revisione successiva e resta del suo proprietario. */
export function saveEvent(ctx: Ctx, saved: Saved, ownerId: string): void {
  const { event, exceptions } = saved;
  const { start, end } = span(saved);
  const own = [...exceptions.values()].flatMap(({ patch }) => [patch?.title, patch?.location, patch?.notes]);
  ctx.db.run(SAVE, {
    id: event.id, owner_id: ownerId, now: ctx.now(), class_id: event.class_id, title: event.title, location: event.location, notes: event.notes,
    all_day: event.all_day ? 1 : 0, start_at: event.start, end_at: event.end, start_date: event.start_date, end_date: event.end_date, tz: event.tz,
    recurrence: event.recurrence && JSON.stringify(event.recurrence), start_local: event.start_local, end_local: event.end_local, span_start: start, span_end: end,
    reminders: JSON.stringify(event.reminders), search: searchKey(event.title, event.location, event.notes, ...own),
  });
  ctx.db.run('DELETE FROM event_exceptions WHERE event_id = ?', event.id);
  for (const [key, { cancelled, patch }] of exceptions) {
    ctx.db.run('INSERT INTO event_exceptions (event_id, occurrence, cancelled, patch) VALUES (?, ?, ?, ?)', event.id, key, cancelled ? 1 : 0, patch && JSON.stringify(patch));
  }
}

export function saveGuests(db: Db, eventId: string, guests: GuestRow[]): void {
  db.run('DELETE FROM event_guests WHERE event_id = ?', eventId);
  for (const { user_id, status, responded_at } of guests) {
    db.run('INSERT INTO event_guests (event_id, user_id, status, responded_at) VALUES (?, ?, ?, ?)', eventId, user_id, status, responded_at);
  }
}

/**
 * Gli invitati dopo una modifica. `ids` è l'elenco nuovo, se è cambiato: chi resta conserva la sua risposta. Se sono cambiati orario o giorni
 * (`rescheduled`) tutti devono rispondere di nuovo, tranne chi li ha cambiati.
 */
export function nextGuests(guests: GuestRow[], ids: string[] | undefined, rescheduled: boolean, editorId: string): GuestRow[] {
  const next = ids?.map((id) => guests.find((guest) => guest.user_id === id) ?? { user_id: id, status: 'pending' as const, responded_at: null }) ?? guests;
  return rescheduled ? next.map((guest) => (guest.user_id === editorId ? guest : { ...guest, status: 'pending', responded_at: null })) : next;
}

// ---------------------------------------------------------------- A chi interessa

/**
 * Chi vede almeno uno di questi eventi, anche solo come "Occupato" (con `level` 2, chi ne vede i dettagli). Va calcolato prima e dopo una
 * modifica: chi ha perso un appuntamento deve saperlo quanto chi l'ha guadagnato. La regola è quella delle letture, un utente alla volta.
 */
export function eventAudience(db: Db, ids: string[], level: 1 | 2 = 1): Set<string> {
  const query = `SELECT 1 FROM events e WHERE e.id IN (SELECT value FROM json_each(:ids)) AND e.deleted_at IS NULL AND ${eventAccess} >= :level LIMIT 1`;
  const users = db.all<Pick<AuthUser, 'id' | 'role'>>('SELECT id, role FROM users');
  return new Set(users.filter((user) => db.get(query, { ...viewer(user), ids: jsonList(ids), level })).map((user) => user.id));
}

/** Esegue `work`, che modifica gli eventi indicati, e avvisa chi ne vedeva o ne vede uno. L'id di un evento nuovo va deciso prima, così può stare in `ids`. */
export function changeEvents<T>(ctx: Ctx, origin: string | null, ids: string[], work: () => T, level: 1 | 2 = 1): T {
  return ctx.db.tx(() => {
    const before = eventAudience(ctx.db, ids, level);
    const result = work();
    const users = [...new Set([...before, ...eventAudience(ctx.db, ids, level)])];
    if (users.length) ctx.db.afterCommit(() => ctx.bus.emit({ topics: ['calendar'], origin, users }));
    return result;
  });
}

const oldest = (ctx: Ctx): number => ctx.now() - KEEP_DAYS * DAY;

/** Toglie per sempre gli eventi eliminati da più di un mese (lavoro notturno). Restituisce quanti erano. */
export const purgeDeletedEvents = (ctx: Ctx): number => ctx.db.tx(() => {
  const until = oldest(ctx);
  // La loro classe può essere diventata privata dopo che erano stati eliminati.
  forgetNames(ctx, "SELECT e.id FROM events e JOIN classes c ON c.id = e.class_id WHERE e.deleted_at <= :until AND c.scope <> 'shared'", { until });
  return ctx.db.run('DELETE FROM events WHERE deleted_at <= ?', until);
});
