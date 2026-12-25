import { serverZone } from '../calendar/tz.ts';
import type { Ctx } from '../core/context.ts';
import { newCode } from '../core/ids.ts';
import { deepLink, webInvite } from '../net/links.ts';
import { codeHash } from './setup.ts';

const DAYS = 7;

export interface Invite {
  code: string;
  expires_at: number;
  link: string;
  web_link: string | null;
  message: string;
}

export interface Invited {
  id: string;
  username: string;
  display_name: string;
  expires_at: number;
}

/**
 * Nuovo invito, che annulla quello di prima. Serve a chi entra per la prima volta e a chi ha dimenticato la password.
 * Il codice si vede solo adesso: nel database resta l'impronta. `from` è il nome di chi invita, null se lo fa il comando `nass`; `tz` il fuso in cui dire quando scade.
 */
export function createInvite(ctx: Ctx, userId: string, from: string | null, tz = serverZone()): Invite {
  const code = newCode(2, 5);
  const now = ctx.now();
  const expires = now + DAYS * 86_400_000;
  ctx.db.run(
    `INSERT INTO invites (user_id, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET code_hash = excluded.code_hash, created_at = excluded.created_at, expires_at = excluded.expires_at`,
    userId, codeHash(code), now, expires,
  );
  const link = deepLink(ctx, 'invite', { c: code });
  const web = webInvite(ctx, link);
  const user = ctx.db.get<{ display_name: string; known: number }>('SELECT display_name, password_hash IS NOT NULL AS known FROM users WHERE id = ?', userId)!;
  return { code, expires_at: expires, link, web_link: web, message: message(ctx, user, from, link, web, expires, tz) };
}

/** Chi può entrare con questo codice. Errato, scaduto, usato o di un utente disattivato: non si dice quale, a chi prova codici sarebbe utile. */
export const findInvite = (ctx: Ctx, code: string): Invited | undefined =>
  ctx.db.get<Invited>(
    `SELECT u.id, u.username, u.display_name, i.expires_at FROM invites i JOIN users u ON u.id = i.user_id WHERE i.code_hash = ? AND i.expires_at > ? AND u.active = 1`,
    codeHash(code), ctx.now(),
  );

// Si incolla in una chat. Il link sta da solo sulla sua riga: attaccato a una virgola o a un punto l'app non lo riconoscerebbe.
function message(ctx: Ctx, user: { display_name: string; known: number }, from: string | null, link: string, web: string | null, expires: number, tz: string): string {
  const server = `«${ctx.settings.get('server_name')}»`;
  const hello = user.known
    ? `Ciao ${user.display_name}, con questo invito scegli una nuova password per ${server}.`
    : `Ciao ${user.display_name}, ${from ? `${from} ti invita su` : 'ecco il tuo invito per'} ${server}: file, calendario e musica in un posto solo.`;
  const day = new Intl.DateTimeFormat('it', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long' }).format(expires);
  return [
    hello,
    '',
    "1. Installa l'app Wach0ss - Mind dall'App Store.",
    web ? '2. Apri questo invito:' : '2. Copia tutto questo messaggio, apri Mind, tocca "Ho un invito" e poi "Incolla".',
    ...(web ? [web] : ['', link]),
    '',
    `L'invito è solo per te, si usa una volta e vale ${DAYS} giorni, fino a ${day}.`,
  ].join('\n');
}
