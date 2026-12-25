import { hash, randomBytes } from 'node:crypto';
import type { Ctx } from '../core/context.ts';
import { newId } from '../core/ids.ts';
import type { AuthSession, AuthUser } from '../core/router.ts';

const LIFETIME = 180 * 86_400_000;
const TOUCH_EVERY = 5 * 60_000;

export interface Device {
  name: string;
  platform: string;
  app_version?: string | undefined;
}

/** Nel database finisce solo l'impronta: chi legge una copia di sicurezza non può entrare. */
export const tokenHash = (token: string): string => hash('sha256', token, 'hex') as string;

export function createSession(ctx: Ctx, userId: string, device: Device, ip: string): { token: string; session_id: string } {
  const token = randomBytes(32).toString('base64url');
  const id = newId();
  const now = ctx.now();
  ctx.db.run(
    'INSERT INTO sessions (id, user_id, token_hash, device_name, platform, app_version, created_at, last_used_at, last_ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id, userId, tokenHash(token), device.name, device.platform, device.app_version ?? null, now, now, ip,
  );
  return { token, session_id: id };
}

interface SessionRow {
  sid: string;
  last_used_at: number;
  last_ip: string | null;
  id: string;
  username: string;
  display_name: string;
  color: string;
  role: 'admin' | 'member';
  can_music: number;
  can_shared_playlists: number;
  quota_bytes: number | null;
}

/** La sessione di un token valido, o null. */
export function authenticate(ctx: Ctx, authorization: string | undefined, ip: string): AuthSession | null {
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(authorization ?? '')?.[1];
  return token ? openSession(ctx, { token }, ip) : null;
}

/** I permessi si rileggono a ogni richiesta: una revoca vale subito. */
export function openSession(ctx: Ctx, by: { token: string } | { id: string }, ip: string): AuthSession | null {
  const row = ctx.db.get<SessionRow>(
    `SELECT s.id AS sid, s.last_used_at, s.last_ip, u.id, u.username, u.display_name, u.color, u.role, u.can_music, u.can_shared_playlists, u.quota_bytes
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE ${'token' in by ? 's.token_hash' : 's.id'} = ? AND u.active = 1`,
    'token' in by ? tokenHash(by.token) : by.id,
  );
  const now = ctx.now();
  if (!row || now - row.last_used_at > LIFETIME) return null;
  // Una scrittura ogni tanto, non a ogni richiesta: su una scheda SD conta.
  if (now - row.last_used_at > TOUCH_EVERY || row.last_ip !== ip) noteAccess(ctx, row.id, { id: row.sid, ip });
  const user: AuthUser = {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    color: row.color,
    role: row.role,
    active: true,
    can_music: row.role === 'admin' || row.can_music === 1,
    can_shared_playlists: row.role === 'admin' || row.can_shared_playlists === 1,
    quota_bytes: row.quota_bytes,
  };
  return { id: row.sid, user };
}

/** Segna la data di un accesso. Se il disco è pieno, o si può solo leggere, non ci si riesce: ma si deve poter entrare e aprire i propri file lo stesso. */
export function noteAccess(ctx: Ctx, userId: string, session?: { id: string; ip: string }): void {
  try {
    if (session) ctx.db.run('UPDATE sessions SET last_used_at = ?, last_ip = ? WHERE id = ?', ctx.now(), session.ip, session.id);
    ctx.db.run('UPDATE users SET last_seen_at = ? WHERE id = ?', ctx.now(), userId);
  } catch (error) {
    ctx.log.debug('Non riesco a segnare la data di un accesso', error);
  }
}

/** Chiude le sessioni e i loro canali dal vivo. */
export function revokeSessions(ctx: Ctx, match: { userId: string; except?: string } | { sessionId: string }): void {
  const ids =
    'sessionId' in match
      ? [match.sessionId]
      : ctx.db.all<{ id: string }>('SELECT id FROM sessions WHERE user_id = ? AND id <> ?', match.userId, match.except ?? '').map((r) => r.id);
  for (const id of ids) {
    ctx.db.run('DELETE FROM sessions WHERE id = ?', id);
    ctx.db.afterCommit(() => ctx.live.drop({ sessionId: id }));
  }
}

export const removeExpiredSessions = (ctx: Ctx): number => ctx.db.run('DELETE FROM sessions WHERE last_used_at < ?', ctx.now() - LIFETIME);
