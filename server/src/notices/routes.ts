import { record } from '../admin/activity.ts';
import { asAdmin, maybe, signedIn, tell, tidy } from '../admin/users.ts';
import type { Ctx } from '../core/context.ts';
import { jsonList } from '../core/db.ts';
import { invalid, notFound } from '../core/errors.ts';
import { created, type Req, type Router } from '../core/router.ts';
import { bool, id, list, nullable, object, str, type Check } from '../core/validate.ts';
import { isPushKey } from './apns.ts';
import { markRead, noticesOf, publish, sentNotices, withdraw } from './model.ts';

// Avvisi e notifiche: docs/API.md, sezione 14.

/** Lungo quanto sta in una notifica. Gli a capo restano, gli spazi inutili no. */
const words: Check<string> = (value) =>
  str({ min: 1, max: 500, pattern: /[\p{L}\p{N}\p{P}\p{S}]/u, message: 'Scrivi il testo dell\'avviso.' })(
    typeof value === 'string' ? value.split(/\r\n|\r|\n/).map((line) => tidy(line).trim()).join('\n').replace(/\n{3,}/g, '\n\n') : value,
  );
const NOTICE = object({ text: words, urgent: maybe(bool), user_ids: nullable(list(id, { min: 1 })) });
const READ = object({ ids: list(id) });
const CHOICES = object({ uploads: bool });
const DEVICE = object({
  token: str({ max: 200, pattern: /^(?:[0-9a-f]{2}){16,100}$/i }), topic: str({ max: 200, pattern: /^[a-z0-9.-]+$/i }), team: str({ pattern: /^[A-Z0-9]{10}$/ }), sandbox: bool,
});
const KEY = object({ key_id: str({ pattern: /^[A-Z0-9]{10}$/, message: 'Sono dieci lettere maiuscole e cifre: Apple lo chiama Key ID.' }), key: str({ max: 5000 }) });

/** Ciò che una persona ha scelto, e se a questo dispositivo gli avvisi arrivano da soli. */
export const notificationsJson = (ctx: Ctx, { user, session }: Req): { uploads: boolean; push: boolean } => ({
  uploads: ctx.db.get<{ on: number }>('SELECT notify_uploads AS "on" FROM users WHERE id = ?', user.id)?.on === 1,
  push: ctx.push.reaches(session.id),
});

export function register(router: Router, ctx: Ctx): void {
  const { db } = ctx;

  // ---------------------------------------------------------------- Per tutti

  router.get('/notices', 'user', (req) => ({ items: noticesOf(ctx, req.user) }));

  router.post('/notices/read', 'user', async (req) => {
    const { ids } = await req.body(READ);
    db.tx(() => {
      signedIn(ctx, req);
      markRead(ctx, req.session.id, req.user.id, ids);
    });
  });

  router.put('/me/notifications', 'user', async (req) => {
    const { uploads } = await req.body(CHOICES);
    db.tx(() => {
      signedIn(ctx, req);
      const value = uploads ? 1 : 0;
      if (db.run('UPDATE users SET notify_uploads = ? WHERE id = ? AND notify_uploads <> ?', value, req.user.id, value)) tell(ctx, req.session.id, ['me'], [req.user.id]);
    });
    return notificationsJson(ctx, req);
  });

  router.put('/me/push', 'user', async (req) => {
    const { token, topic, team, sandbox } = await req.body(DEVICE);
    db.tx(() => {
      signedIn(ctx, req);
      // Lo stesso telefono, dove prima era entrato qualcun altro.
      db.run('DELETE FROM push_devices WHERE token = ? AND session_id <> ?', token, req.session.id);
      // L'app lo ripete a ogni avvio: si scrive solo se è cambiato qualcosa.
      db.run(
        `INSERT INTO push_devices (session_id, token, topic, team, sandbox, created_at) VALUES (:session, :token, :topic, :team, :sandbox, :now)
         ON CONFLICT (session_id) DO UPDATE SET token = excluded.token, topic = excluded.topic, team = excluded.team, sandbox = excluded.sandbox
         WHERE token <> excluded.token OR topic <> excluded.topic OR team <> excluded.team OR sandbox <> excluded.sandbox`,
        { session: req.session.id, token, topic, team, sandbox: sandbox ? 1 : 0, now: ctx.now() },
      );
    });
    return notificationsJson(ctx, req);
  });

  router.delete('/me/push', 'user', (req) => {
    db.run('DELETE FROM push_devices WHERE session_id = ?', req.session.id);
  });

  // ---------------------------------------------------------------- Per chi amministra

  router.get('/admin/notices', 'admin', () => ({ items: sentNotices(ctx) }));

  router.post('/admin/notices', 'admin', async (req) => {
    const { text, urgent, user_ids } = await req.body(NOTICE);
    return asAdmin(ctx, req, () => {
      const active = db.all<{ id: string }>('SELECT id FROM users WHERE active = 1 AND (? IS NULL OR id IN (SELECT value FROM json_each(?)))', user_ids && 1, jsonList(user_ids ?? []));
      if (user_ids && active.length < user_ids.length) throw invalid({ user_ids: 'Una di queste persone non c\'è più, o è disattivata.' });
      const sender = db.get<{ id: string; display_name: string }>('SELECT id, display_name FROM users WHERE id = ?', req.user.id)!;
      const noticeId = publish(ctx, req.session.id, { kind: 'notice', sender, text, urgent: urgent ?? false, toAll: user_ids === null }, active.map((user) => user.id));
      // Nel registro si legge a quanti, non che cosa: il testo è nell'elenco degli avvisi, finché non lo si ritira.
      record(ctx, req.user.id, 'notice.send', null, { people: active.length, to_all: user_ids === null, urgent: urgent ?? false });
      return created(sentNotices(ctx, noticeId)[0]!);
    });
  });

  router.delete('/admin/notices/:id', 'admin', (req) => {
    asAdmin(ctx, req, () => {
      if (!withdraw(ctx, req.session.id, req.params['id']!)) throw notFound('Avviso');
      record(ctx, req.user.id, 'notice.withdraw');
    });
  });

  router.get('/admin/push', 'admin', () => ctx.push.state());

  router.put('/admin/push', 'admin', async (req) => {
    const { key_id, key } = await req.body(KEY);
    if (!isPushKey(key)) throw invalid({ key: 'Questo file non è una chiave di Apple: il suo nome finisce con .p8.' });
    asAdmin(ctx, req, () => change(req, { id: key_id, pem: key }));
    return ctx.push.state();
  });

  router.delete('/admin/push', 'admin', (req) => {
    asAdmin(ctx, req, () => change(req, null));
  });

  function change(req: Req, key: { id: string; pem: string } | null): void {
    ctx.settings.set('push_key', key);
    record(ctx, req.user.id, 'settings.update', null, { push_key: key !== null });
    db.afterCommit(() => ctx.push.forget());
    tell(ctx, req.session.id, ['me'], [...ctx.push.owners(), req.user.id]);
  }
}
