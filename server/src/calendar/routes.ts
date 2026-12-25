import { checkEventClass } from '../access/grants.ts';
import { record } from '../admin/activity.ts';
import { signedIn } from '../admin/users.ts';
import type { Ctx } from '../core/context.ts';
import { jsonList, type Db } from '../core/db.ts';
import { ApiError, forbidden, invalid, notFound } from '../core/errors.ts';
import { newId } from '../core/ids.ts';
import { created, type AuthUser, type Req, type Router } from '../core/router.ts';
import { bool, check, id, int, list, nullable, object, oneOf, optional, str, type Check } from '../core/validate.ts';
import {
  changeEvents, eventJson, eventsBetween, findEvent, findRestorable, mentions, nextGuests, occurrenceJson, openInvites, saveEvent, saveGuests, searchEvents,
  type GuestRow, type OccurrenceJson, type Seen,
} from './model.ts';
import { create, edit, expand, isOver, nearest, occurrenceAt, recurrenceInput, remove, startIn, windowOf, type Change, type Occurrence } from './recurrence.ts';

const MAX_GUESTS = 50;
/** Date in una risposta sola: più o meno 30 MB. */
const MAX_DATES = 50_000;
const MAX_FOUND = 500;

// ---------------------------------------------------------------- Che cosa si può mandare

/** Titolo e luogo stanno su una riga, ma un testo incollato può contenere a capo e caratteri invisibili. */
const line = (min: number, max: number): Check<string> => {
  const rule = str({ min, max });
  return (value) => rule(typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ') : value);
};
const longText = str({ max: 10_000 });
const notes: Check<string> = (value) => longText(typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '') : value);

const SCOPE = oneOf('one', 'following', 'all');
const required = { title: line(1, 300), class_id: id, all_day: bool, tz: str() };
// Giorni, ore e promemoria li controlla recurrence.ts, che sa in quale fuso e per quale tipo di evento.
const free = {
  location: optional(nullable(line(0, 300))),
  notes: optional(nullable(notes)),
  start: optional(nullable(int())),
  end: optional(nullable(int())),
  start_date: optional(nullable(str())),
  end_date: optional(nullable(str())),
  recurrence: optional(nullable(recurrenceInput)),
  reminders: optional(nullable(list(int(), { max: 5 }))),
  guest_ids: optional(nullable(list(id))),
};
const NEW_EVENT = object({ ...required, ...free });
const CHANGE = object({
  title: optional(required.title), class_id: optional(required.class_id), all_day: optional(required.all_day), tz: optional(required.tz), ...free,
  scope: optional(SCOPE), occurrence: optional(nullable(str())), rev: optional(nullable(int())),
});
const ANSWER = object({ status: oneOf('pending', 'accepted', 'tentative', 'declined') });

/** Un campo svuotato arriva come null. */
const orEmpty = <T, E>(value: T | null | undefined, empty: E): T | E | undefined => (value === null ? empty : value);

/** Gli id di un filtro nell'indirizzo, che si può ripetere come negli elenchi di file; vuoto vale come assente. */
const idsIn = (query: URLSearchParams, name: string, max: number): string[] => check(name, list(id, { max }), query.getAll(name).filter(Boolean));

/** Gli invitati chiesti, senza il proprietario. Chi c'era già può restare anche se nel frattempo il suo accesso è stato sospeso. */
function readGuests(db: Db, asked: string[], ownerId: string, now: GuestRow[]): string[] {
  const guests = asked.filter((userId) => userId !== ownerId);
  if (guests.length > MAX_GUESTS) throw invalid({ guest_ids: `Puoi invitare al massimo ${MAX_GUESTS} persone.` });
  const added = guests.filter((userId) => !now.some((guest) => guest.user_id === userId));
  const active = db.get<{ n: number }>('SELECT count(*) AS n FROM users WHERE active = 1 AND id IN (SELECT value FROM json_each(?))', jsonList(added))!.n;
  if (active !== added.length) throw invalid({ guest_ids: 'Una delle persone invitate non ha più accesso al server.' });
  return guests;
}

// ---------------------------------------------------------------- Elenchi di date

interface Row {
  at: number;
  item: OccurrenceJson;
}
/** `tz` è il fuso di chi guarda. */
const row = (seen: Seen, date: Occurrence, tz: string): Row => ({ at: startIn(date, tz), item: occurrenceJson(seen, date, tz) });

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** Per inizio; a parità prima tutto il giorno, poi id e chiave, che non dicono nulla di ciò che è coperto. */
const inOrder = (rows: Row[]): { items: OccurrenceJson[] } => ({
  items: rows
    .sort((a, b) => a.at - b.at || Number(b.item.all_day) - Number(a.item.all_day) || compare(a.item.id, b.item.id) || compare(a.item.occurrence ?? '', b.item.occurrence ?? ''))
    .map(({ item }) => item),
});

// ---------------------------------------------------------------- Rotte

export function register(router: Router, ctx: Ctx): void {
  const { db } = ctx;

  /** Chi chiede, riletto nella transazione: mentre arrivava il corpo può aver perso la sessione o il ruolo. */
  const asker = (req: Req): AuthUser => ({ ...req.user, role: signedIn(ctx, req).role });
  const log = (user: AuthUser, action: 'event.create' | 'event.update' | 'event.delete', eventId: string, title: string, detail: object = {}): void =>
    record(ctx, user.id, action, { type: 'event', id: eventId, name: title }, { ...detail });

  router.get('/calendar/occurrences', 'user', ({ query, user }) => {
    const window = windowOf(query.get('from') ?? '', query.get('to') ?? '', query.get('tz') ?? '');
    const tooMany = (): ApiError => invalid({ to: 'Ci sono troppi appuntamenti in questo periodo. Scegli meno giorni.' });
    const events = eventsBetween(db, user, window, { classIds: idsIn(query, 'class', 100), ownerId: idsIn(query, 'owner', 1)[0] ?? null }, MAX_DATES + 1);
    if (events.length > MAX_DATES) throw tooMany();
    const rows: Row[] = [];
    let weight = 0;
    for (const seen of events) {
      for (const date of expand(seen, window)) {
        const found = row(seen, date, window.tz);
        rows.push(found);
        // Le note si ripetono in ogni data: contano anche loro, altrimenti poche serie basterebbero a riempire la memoria.
        weight += 1 + Math.floor(found.item.notes.length / 1000);
        if (weight > MAX_DATES) throw tooMany();
      }
    }
    return inOrder(rows);
  });

  router.get('/calendar/invites', 'user', ({ user }) => {
    const now = ctx.now();
    const rows = openInvites(db, user, now).flatMap((seen) => {
      const date = nearest(seen, now);
      return date && !isOver(date, now) ? [row(seen, date, date.tz)] : [];
    });
    return inOrder(rows);
  });

  router.get('/calendar/search', 'user', ({ query, user }) => {
    const words = check('query', str({ max: 200 }), query.get('query') ?? '');
    const now = ctx.now();
    const accept = mentions(words);
    const rows = searchEvents(db, user, words, now, MAX_FOUND).flatMap((seen) => {
      const date = nearest(seen, now, accept);
      return date ? [row(seen, date, date.tz)] : [];
    });
    return inOrder(rows);
  });

  router.get('/calendar/events/:id', 'user', ({ params, user }) => eventJson(findEvent(db, user, params['id']!)));

  router.get('/calendar/events/:id/occurrence', 'user', ({ params, query, user }) => {
    const seen = findEvent(db, user, params['id']!);
    const key = query.get('key');
    const date = key && seen.event.recurrence ? occurrenceAt(seen, key) : nearest(seen, ctx.now());
    if (!date) throw notFound('Appuntamento');
    return occurrenceJson(seen, date, date.tz);
  });

  router.post('/calendar/events', 'user', async (req) => {
    const body = await req.body(NEW_EVENT);
    const eventId = newId();
    return created(
      changeEvents(ctx, req.session.id, [eventId], () => {
        const user = asker(req);
        checkEventClass(db, user, user.id, body.class_id);
        const event = create(
          {
            title: body.title, class_id: body.class_id, location: body.location ?? '', notes: body.notes ?? '', reminders: body.reminders ?? [],
            all_day: body.all_day, start: body.start ?? null, end: body.end ?? null, start_date: body.start_date ?? null, end_date: body.end_date ?? null, tz: body.tz,
            recurrence: body.recurrence ?? null,
          },
          eventId,
        );
        const guests = readGuests(db, body.guest_ids ?? [], user.id, []);
        saveEvent(ctx, { event, exceptions: new Map() }, user.id);
        saveGuests(db, eventId, nextGuests([], guests, false, user.id));
        log(user, 'event.create', eventId, event.title);
        return eventJson(findEvent(db, user, eventId));
      }),
    );
  });

  router.patch('/calendar/events/:id', 'user', async (req) => {
    const { rev, guest_ids, ...body } = await req.body(CHANGE);
    const eventId = req.params['id']!;
    const nextId = newId();
    return db.tx(() => {
      const user = asker(req);
      const seen = findEvent(db, user, eventId);
      if (!seen.can.edit) throw forbidden('Non puoi modificare questo appuntamento.');
      if (rev != null && rev !== seen.rev) {
        throw new ApiError('conflict', 'Questo appuntamento è cambiato nel frattempo. Riaprilo e riprova.', { current_rev: seen.rev });
      }
      if (body.class_id !== undefined && body.class_id !== seen.event.class_id) {
        if (!seen.can.delete) throw forbidden('Per cambiare classe devi poter eliminare questo appuntamento.');
        checkEventClass(db, user, seen.ownerId, body.class_id);
      }
      const change: Change = { ...body, location: orEmpty(body.location, ''), notes: orEmpty(body.notes, ''), reminders: orEmpty(body.reminders, []) };
      if (guest_ids !== undefined) {
        const guests = readGuests(db, guest_ids ?? [], seen.ownerId, seen.guests);
        const sameGuests = guests.length === seen.guests.length && seen.guests.every((guest) => guests.includes(guest.user_id));
        // Ripetere gli stessi invitati non è una modifica; su una data sola invece non si possono nemmeno indicare, e ci pensa edit().
        if (!sameGuests || (body.scope === 'one' && seen.event.recurrence)) change.guest_ids = guests;
      }
      const edited = edit(seen, change, nextId);
      if (edited.changed) {
        const last = edited.events.at(-1)!.event;
        const detail = seen.event.recurrence ? { scope: body.scope ?? 'all', occurrence: body.occurrence ?? null } : {};
        changeEvents(ctx, req.session.id, edited.events.map(({ event }) => event.id), () => {
          // Il registro tace il titolo di ciò che è privato in quel momento: deve tacerlo se lo era prima o se lo diventa.
          if (seen.secret) log(user, 'event.update', eventId, last.title, detail);
          for (const saved of edited.events) saveEvent(ctx, saved, seen.ownerId);
          saveGuests(db, last.id, nextGuests(seen.guests, change.guest_ids, edited.rescheduled, user.id));
          if (!seen.secret) log(user, 'event.update', last.id, last.title, detail);
        });
      }
      return { events: edited.events.map(({ event }) => eventJson(findEvent(db, user, event.id))), occurrence: edited.occurrence };
    });
  });

  router.delete('/calendar/events/:id', 'user', ({ params, query, session, user }) => {
    const eventId = params['id']!;
    // Uno `scope` vuoto è un errore del programma che chiede: prenderlo per "tutta la serie" butterebbe via troppo.
    const scope = check('scope', SCOPE, query.get('scope') ?? 'all');
    const key = query.get('occurrence') || null;
    changeEvents(ctx, session.id, [eventId], () => {
      const seen = findEvent(db, user, eventId);
      if (!seen.can.delete) throw forbidden('Non puoi eliminare questo appuntamento.');
      const left = remove(seen, scope, key);
      if (left) {
        saveEvent(ctx, left, seen.ownerId);
        // La serie c'è ancora: chi legge il registro non deve crederla eliminata.
        log(user, 'event.update', eventId, seen.event.title, { scope, occurrence: key, removed: true });
      } else {
        db.run('UPDATE events SET deleted_at = ? WHERE id = ?', ctx.now(), eventId);
        log(user, 'event.delete', eventId, seen.event.title);
      }
    });
  });

  router.post('/calendar/events/:id/restore', 'user', ({ params, session, user }) => {
    const eventId = params['id']!;
    return db.tx(() => {
      const seen = findRestorable(ctx, user, eventId);
      if (!seen.can.delete) throw forbidden('Non puoi ripristinare questo appuntamento.');
      if (seen.deleted) {
        changeEvents(ctx, session.id, [eventId], () => {
          db.run('UPDATE events SET deleted_at = NULL WHERE id = ?', eventId);
          log(user, 'event.update', eventId, seen.event.title, { restored: true });
        });
      }
      return eventJson(findEvent(db, user, eventId));
    });
  });

  router.post('/calendar/events/:id/respond', 'user', async (req) => {
    const { status } = await req.body(ANSWER);
    const eventId = req.params['id']!;
    return db.tx(() => {
      const user = asker(req);
      const mine = findEvent(db, user, eventId).guests.find((guest) => guest.user_id === user.id);
      if (!mine) throw forbidden('Può rispondere solo chi è tra gli invitati.');
      if (mine.status !== status) {
        // Chi vede solo "Occupato" non vede gli invitati: per lui non cambia niente.
        const answer = (): number => db.run('UPDATE event_guests SET status = ?, responded_at = ? WHERE event_id = ? AND user_id = ?', status, ctx.now(), eventId, user.id);
        changeEvents(ctx, req.session.id, [eventId], answer, 2);
      }
      return eventJson(findEvent(db, user, eventId));
    });
  });
}
