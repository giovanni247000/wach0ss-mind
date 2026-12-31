import { isPrivate } from '../access/grants.ts';
import type { Ctx } from '../core/context.ts';
import { jsonList, type Row } from '../core/db.ts';
import type { Router } from '../core/router.ts';
import { check, id, oneOf, queryInt } from '../core/validate.ts';
import { quietDetail } from './activity.ts';

/** Che cosa si può chiedere di vedere: le azioni si chiamano "file.upload", "user.create"… */
export const KINDS = { file: ['file'], event: ['event'], expense: ['expense'], playlist: ['playlist'], auth: ['auth'], admin: ['user', 'class', 'settings', 'notice', 'disk'], report: ['report'] } as const;
const kindName = oneOf('file', 'event', 'expense', 'playlist', 'auth', 'admin', 'report');

// `record` tace già ciò che è privato quando accade. Qui si guarda di nuovo com'è adesso: un appuntamento creato per sbaglio in una classe
// condivisa e poi spostato in "Privato" non deve continuare a mostrare il titolo nelle righe vecchie. NULL = non c'è più.
const SECRET = `CASE a.target_type
  WHEN 'file' THEN (SELECT ${isPrivate()} FROM files f WHERE f.id = a.target_id)
  WHEN 'event' THEN (SELECT c.scope <> 'shared' FROM events e JOIN classes c ON c.id = e.class_id WHERE e.id = a.target_id)
  WHEN 'expense' THEN (SELECT c.scope <> 'shared' FROM expenses s JOIN classes c ON c.id = s.class_id WHERE s.id = a.target_id)
  WHEN 'playlist' THEN (SELECT NOT p.shared FROM playlists p WHERE p.id = a.target_id)
  ELSE 0 END`;

/** Tra gli elementi indicati, che non ci sono più, quelli privati fino all'ultimo: lo dice l'ultima riga che ne parla, se tace il nome. */
function silenced(ctx: Ctx, gone: string[]): Set<string> {
  if (!gone.length) return new Set();
  const last = ctx.db.all<{ target_id: string; target_name: string | null }>(
    'SELECT target_id, target_name, max(id) FROM activity WHERE target_id IN (SELECT value FROM json_each(?)) GROUP BY target_id', jsonList(gone),
  );
  return new Set(last.filter((row) => row.target_name === null).map((row) => row.target_id));
}

// I filtri ci sono solo se servono: scritti come "utente, se indicato" non userebbero gli indici. Quello delle segnalazioni ripete la condizione del suo.
const OF_KIND = "substr(a.action, 1, instr(a.action, '.') - 1) IN (SELECT value FROM json_each(:kinds)) AND";
const page = (byUser: boolean, kind: keyof typeof KINDS | null): string => `SELECT a.*, ${SECRET} AS secret FROM activity a
  WHERE ${byUser ? 'a.user_id = :user AND' : ''} ${kind === 'report' ? "a.action >= 'report.' AND a.action < 'report/' AND" : kind ? OF_KIND : ''} a.id < :before
  ORDER BY a.id DESC LIMIT :limit`;

const activityJson = ({ id, at, user_id, action, target_type, target_id, target_name, detail }: Row, secret: boolean) => ({
  id, at, user_id, action, target_type, target_id, target_name: secret ? null : target_name, detail: secret ? quietDetail(action, JSON.parse(detail)) : JSON.parse(detail),
});

export function register(router: Router, ctx: Ctx): void {
  router.get('/admin/activity', 'admin', ({ query }) => {
    const limit = queryInt(query, 'limit', 100, 1, 200);
    const user = query.get('user') ? check('user', id, query.get('user')) : null;
    const kind = query.get('kind') ? check('kind', kindName, query.get('kind')) : null;
    // Il cursore è l'id dell'ultima riga già letta; '~' viene dopo ogni id.
    const before = query.get('cursor') ? check('cursor', id, query.get('cursor')) : '~';
    const found = ctx.db.all(page(user !== null, kind), { user, kinds: kind && jsonList(KINDS[kind]), before, limit: limit + 1 });
    const rows = found.slice(0, limit);
    const quiet = silenced(ctx, rows.filter((row) => row['secret'] === null && row['target_name'] !== null).map((row) => row['target_id']));
    const items = rows.map((row) => activityJson(row, row['secret'] === 1 || quiet.has(row['target_id'])));
    return { items, next_cursor: found.length > limit ? items.at(-1)!.id : null };
  });
}
