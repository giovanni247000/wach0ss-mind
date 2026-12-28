import { findEvent } from '../calendar/model.ts';
import { occurrenceAt } from '../calendar/recurrence.ts';
import type { Ctx } from '../core/context.ts';
import { forbidden, notFound } from '../core/errors.ts';
import type { AuthUser, Router } from '../core/router.ts';
import { id, object, oneOf, str } from '../core/validate.ts';
import { findExpense } from '../expenses/model.ts';
import { requireFile } from '../files/model.ts';
import { needMusic } from '../music/library.ts';
import { record, type Target } from './activity.ts';
import { admins, label, maybe, signedIn, tell } from './users.ts';

const REPORT = object({
  type: oneOf('file', 'event', 'expense', 'playlist'), id, occurrence: maybe(str({ max: 40 })),
  reason: oneOf('inappropriate', 'privacy', 'rights', 'other'), note: maybe(label(500, 0)),
});

type Reported = Target & { type: 'file' | 'event' | 'expense' | 'playlist'; ownerId: string; date?: string | null };

/** L'elemento segnalato, o 404 se chi scrive non lo vede: una segnalazione non deve servire a sapere che cosa esiste. */
function find(ctx: Ctx, user: AuthUser, type: Reported['type'], itemId: string, occurrence: string | null): Reported {
  if (type === 'file') {
    const file = requireFile(ctx, user, itemId, 'see');
    return { type, id: file.id, name: file.name, ownerId: file.owner_id };
  }
  if (type === 'event') {
    const seen = findEvent(ctx.db, user, itemId);
    const date = seen.event.recurrence ? occurrence : null;
    // Una data sola può avere un titolo suo: è quello che ha davanti chi segnala.
    const { title } = date ? occurrenceAt(seen, date) : seen.event;
    // Di un appuntamento privato il registro non tiene la data: allora non conta nemmeno per riconoscere un doppione.
    return { type, id: itemId, name: title, ownerId: seen.ownerId, date: seen.secret ? null : date };
  }
  if (type === 'expense') {
    const seen = findExpense(ctx.db, user, itemId);
    return { type, id: itemId, name: seen.expense.title, ownerId: seen.ownerId };
  }
  needMusic(user);
  const playlist = ctx.db.get<{ name: string; owner_id: string }>('SELECT name, owner_id FROM playlists WHERE id = ? AND (shared OR owner_id = ?)', itemId, user.id);
  if (!playlist) throw notFound('Playlist', 'trovata');
  return { type, id: itemId, name: playlist.name, ownerId: playlist.owner_id };
}

const DAY = 86_400_000;

/** Chi riprova perché la risposta si è persa, o ripete la stessa cosa nello stesso giorno, ha segnalato una volta sola. */
const alreadySaid = (ctx: Ctx, userId: string, itemId: string, reason: string, note: string | null, date: string | null): boolean =>
  ctx.db.get(
    `SELECT 1 FROM activity WHERE target_id = ? AND user_id = ? AND action LIKE 'report.%' AND at > ?
       AND detail ->> 'reason' = ? AND detail ->> 'note' IS ? AND detail ->> 'occurrence' IS ?`,
    itemId, userId, ctx.now() - DAY, reason, note, date,
  ) !== undefined;

export function register(router: Router, ctx: Ctx): void {
  router.post('/reports', 'user', async (req) => {
    const body = await req.body(REPORT);
    const { type, id: itemId, reason } = body;
    const note = body.note || null;
    ctx.db.tx(() => {
      const user = { ...req.user, role: signedIn(ctx, req).role };
      const { ownerId, date = null, ...target } = find(ctx, user, type, itemId, body.occurrence || null);
      if (ownerId === user.id) throw forbidden('Questo l\'hai messo tu: puoi modificarlo o eliminarlo.');
      if (alreadySaid(ctx, user.id, itemId, reason, note, date)) return;
      // Di chi è si dice sempre: un appuntamento privato chi amministra non può aprirlo, e non avrebbe altro modo di saperlo.
      record(ctx, user.id, `report.${type}`, target, { reason, ...(note && { note }), owner_id: ownerId, ...(date && { occurrence: date }) });
      tell(ctx, req.session.id, ['users'], admins(ctx));
    });
  });
}
