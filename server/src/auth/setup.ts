import type { Ctx } from '../core/context.ts';
import { newCode, normalizeCode } from '../core/ids.ts';
import { tokenHash } from './sessions.ts';

/** Il server va configurato finché nessuno può amministrarlo. */
export const needsSetup = (ctx: Pick<Ctx, 'db'>): boolean => !ctx.db.get("SELECT 1 FROM users WHERE role = 'admin'");

export const codeHash = (code: string): string => tokenHash(normalizeCode(code));

/**
 * Prepara il codice da digitare alla prima configurazione. Dimostra di avere accesso al server:
 * senza, chiunque nella rete potrebbe diventarne amministratore per primo.
 */
export function newSetupCode(ctx: Pick<Ctx, 'config' | 'settings'>): string {
  const code = ctx.config.setupCode ?? newCode(2, 4);
  ctx.settings.set('setup_code_hash', codeHash(code));
  return code;
}
