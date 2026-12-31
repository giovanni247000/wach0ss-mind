import { isPrivate } from '../access/grants.ts';
import type { Ctx } from '../core/context.ts';
import type { Named } from '../core/db.ts';
import { newId } from '../core/ids.ts';

export type Action =
  | 'auth.login' | 'auth.login_failed' | 'auth.invite_accepted' | 'auth.password_changed'
  | 'file.upload' | 'file.replace' | 'file.rename' | 'file.classify' | 'file.trash' | 'file.restore' | 'file.purge'
  | 'event.create' | 'event.update' | 'event.delete' | 'expense.create' | 'expense.update' | 'expense.delete' | 'playlist.create' | 'playlist.delete'
  | 'user.create' | 'user.update' | 'user.grants' | 'user.invite' | 'user.delete'
  | 'class.create' | 'class.update' | 'class.grants' | 'class.delete' | 'settings.update' | 'notice.send' | 'notice.withdraw'
  | 'disk.archive' | 'disk.adopt' | 'disk.backup' | 'disk.no_backup' | 'disk.import' | 'disk.cleanup'
  | 'report.file' | 'report.event' | 'report.expense' | 'report.playlist';

export interface Target {
  type: 'file' | 'event' | 'expense' | 'playlist' | 'user' | 'class' | 'disk';
  id: string;
  name: string;
}

/**
 * Che cosa si può dire dei dettagli, se l'elemento è privato. Quelli di una segnalazione sono le parole di chi la manda, scritte per chi
 * amministra: si tace solo la data, che racconterebbe un appuntamento che non può vedere.
 */
export function quietDetail(action: string, detail: Record<string, unknown>): Record<string, unknown> {
  if (!action.startsWith('report.')) return {};
  const { occurrence: _, ...said } = detail;
  return said;
}

/**
 * Scrive nel registro delle attività, dentro la stessa transazione della modifica. Se l'elemento viene cancellato, va chiamata prima.
 * Il registro non racconta all'amministratore ciò che elenchi, calendario e spese gli nascondono: di un elemento privato restano solo
 * il tipo e l'id, senza nome né dettagli (vedi `quietDetail`).
 */
export function record(ctx: Ctx, userId: string | null, action: Action, target: Target | null = null, detail: Record<string, unknown> = {}): void {
  const secret = target !== null && isSecret(ctx, target);
  ctx.db.run(
    'INSERT INTO activity (id, at, user_id, action, target_type, target_id, target_name, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    newId(), ctx.now(), userId, action, target?.type ?? null, target?.id ?? null, secret ? null : (target?.name ?? null), JSON.stringify(secret ? quietDetail(action, detail) : detail),
  );
}

/**
 * Le righe vecchie dimenticano il nome di ciò che sta per essere cancellato ed era privato. Serve dove la cancellazione non lascia una riga
 * sua per ognuno: senza, il registro non potrebbe più sapere che erano privati e tornerebbe a mostrare il nome con cui un tempo erano condivisi.
 * `secret` è la sottoselezione dei loro id.
 */
export function forgetNames(ctx: Ctx, secret: string, params: Named): void {
  ctx.db.run(
    `UPDATE activity SET target_name = NULL, detail = CASE WHEN action LIKE 'report.%' THEN json_remove(detail, '$.occurrence') ELSE '{}' END
     WHERE target_name IS NOT NULL AND target_id IN (${secret})`,
    params,
  );
}

function isSecret(ctx: Ctx, target: Target): boolean {
  const query = {
    file: `SELECT ${isPrivate()} AS secret FROM files f WHERE f.id = ?`,
    event: `SELECT c.scope <> 'shared' AS secret FROM events e JOIN classes c ON c.id = e.class_id WHERE e.id = ?`,
    expense: `SELECT c.scope <> 'shared' AS secret FROM expenses s JOIN classes c ON c.id = s.class_id WHERE s.id = ?`,
    playlist: 'SELECT NOT shared AS secret FROM playlists WHERE id = ?',
    user: null,
    class: null,
    disk: null,
  }[target.type];
  return query !== null && ctx.db.get<{ secret: number }>(query, target.id)?.secret !== 0;
}
