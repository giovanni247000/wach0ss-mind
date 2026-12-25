import { record, type Action } from '../admin/activity.ts';
import { createStarterClasses, knownClasses } from '../admin/classes.ts';
import { eraseServer, VERSION } from '../admin/server.ts';
import {
  admins, insertUser, label, LIBRARY, maybe, newPassword, PALETTE, profileChanged, removeUser, signedIn, tell, tidy, usedBytes, userJson, username, type Role,
  type UserJson,
} from '../admin/users.ts';
import type { Ctx } from '../core/context.ts';
import { ApiError, invalid, notFound } from '../core/errors.ts';
import { alphabetical } from '../core/names.ts';
import type { Req, Router } from '../core/router.ts';
import { bool, color, id, object, oneOf, optional, str, type Check } from '../core/validate.ts';
import { resetSync } from '../files/changes.ts';
import { addresses } from '../net/links.ts';
import { findInvite, type Invited } from './invites.ts';
import { hashPassword, verifyPassword } from './passwords.ts';
import { network, RateLimit } from './ratelimit.ts';
import { createSession, revokeSessions, type Device } from './sessions.ts';
import { codeHash, needsSetup } from './setup.ts';

// ---------------------------------------------------------------- Freno ai tentativi

const PER_PERSON = 5;
const PER_NETWORK = 30;

/** Conta ogni tentativo prima di verificarlo, per persona e rete e per sola rete. Le rotte normali di una sessione aperta non passano di qui. */
class Brake {
  #person: RateLimit;
  #network: RateLimit;

  constructor(now: () => number) {
    this.#person = new RateLimit(PER_PERSON, now);
    this.#network = new RateLimit(PER_NETWORK, now);
  }

  /**
   * `who` è il nome utente, o null per i codici, che non dicono di chi sono. `verify` dice se il tentativo è riuscito;
   * se si interrompe (troppe password insieme da calcolare) non è stato un tentativo.
   */
  async attempt(ip: string, who: string | null, verify: () => boolean | Promise<boolean>): Promise<boolean> {
    const net = network(ip);
    const person = `${who ?? ''}|${net}`;
    this.#network.take(net);
    let passed: boolean | null = null;
    try {
      this.#person.take(person);
      try {
        passed = await verify();
      } finally {
        // Chi entra dimentica i propri errori. Con un codice giusto no: chi ne ha uno potrebbe usarlo per continuare a provarne altri.
        if (passed && who !== null) this.#person.reset(person);
        else if (passed !== false) this.#person.giveBack(person);
      }
    } finally {
      if (passed !== false) this.#network.giveBack(net);
    }
    return passed;
  }
}

// ---------------------------------------------------------------- Controlli sui dati in arrivo

/** Il dispositivo si presenta da solo: un nome strano o lunghissimo si accorcia, non impedisce di entrare. */
const clip = (max: number, fallback = ''): Check<string> => (value) => [...tidy(str({ max: 10_000 })(value))].slice(0, max).join('').trim() || fallback;
const deviceShape = object({ name: clip(80, 'Dispositivo'), platform: clip(20), app_version: maybe(clip(40)) });
const device: Check<Device> = (value) => {
  const { app_version, ...rest } = deviceShape(value);
  return { ...rest, app_version: app_version ?? undefined };
};
const typed = str({ min: 1, max: 200, trim: false });
const code = str({ min: 1, max: 100 });

const SETUP = object({ setup_code: code, server_name: label(60), username, display_name: label(60), password: newPassword, starter_classes: maybe(bool), device });
const LOGIN = object({ username: str({ min: 1, max: 200 }), password: typed, device });
const ACCEPT = object({ code, password: newPassword, device });
const PROFILE = object({ display_name: optional(label(60)), color: optional(color) });
const FAREWELL = object({ password: typed, shared: oneOf('transfer', 'delete'), new_admin_id: maybe(id), erase_server: maybe(bool) });

// ---------------------------------------------------------------- Risposte

interface AuthResponse {
  token: string;
  session_id: string;
  user: UserJson;
}

const wrongLogin = (): ApiError => new ApiError('invalid_credentials', 'Il nome utente o la password non sono corretti.');
const wrongPassword = (): ApiError => new ApiError('invalid_credentials', 'La password attuale non è corretta.');
const wrongInvite = (): ApiError => new ApiError('invalid_code', 'Questo invito non è valido o è scaduto. Chiedine uno nuovo a chi gestisce il server.');
const wrongSetupCode = (): ApiError =>
  new ApiError('invalid_code', 'Il codice di configurazione non è corretto. Lo trovi nel terminale del server, oppure con il comando "nass codice".');
const setupDone = (): ApiError => new ApiError('setup_done', 'Questo server è già configurato. Accedi con il tuo nome utente.');

/** Apre la sessione di chi ha appena dimostrato di essere lui. */
function enter(ctx: Ctx, req: Req, userId: string, device: Device, action: Action): AuthResponse {
  const session = createSession(ctx, userId, device, req.ip);
  ctx.db.run('UPDATE users SET last_seen_at = ? WHERE id = ?', ctx.now(), userId);
  record(ctx, userId, action, null, { device: device.name, ip: req.ip });
  return { ...session, user: userJson(ctx.db.get('SELECT * FROM users WHERE id = ?', userId)!) };
}

function bootstrap(ctx: Ctx, { user, session }: Req) {
  const { can_music, can_shared_playlists, quota_bytes, ...profile } = user;
  return {
    server: {
      id: ctx.settings.get('server_id'), name: ctx.settings.get('server_name'), version: VERSION, fingerprint: ctx.tls?.fingerprint ?? '', addresses: addresses(ctx),
      trash_days: ctx.settings.get('trash_days'), allow_unclassified: ctx.settings.get('allow_unclassified'), features: ctx.media.features,
    },
    me: { ...profile, can: { music: can_music, shared_playlists: can_shared_playlists }, quota_bytes, used_bytes: usedBytes(ctx, user.id), session_id: session.id },
    users: alphabetical(ctx.db.all('SELECT * FROM users').map(userJson), (person) => person.display_name),
    classes: knownClasses(ctx, user),
  };
}

// ---------------------------------------------------------------- Eliminazione del proprio account

interface Other {
  id: string;
  display_name: string;
  role: Role;
  ready: number;
}

/**
 * Chi riceve ciò che resta: l'amministratore più anziano, oppure la persona scelta per diventarlo. Se se ne va un amministratore, conta solo chi
 * può entrare davvero: un invito non ancora accettato non ha una password. `others` è in ordine: prima chi può entrare, poi per anzianità.
 */
function heirOf(ctx: Ctx, req: Req, leaving: Role, others: Other[], chosen: string | null | undefined): string {
  const admin = others.find((other) => other.role === 'admin');
  if (admin && (admin.ready || leaving !== 'admin')) return admin.id;
  const ready = others.filter((other) => other.ready);
  if (!ready.length || !chosen) {
    throw new ApiError(
      'last_admin',
      ready.length
        ? 'Nessun altro amministra il server: scegli chi prende il tuo posto.'
        : 'Le altre persone sono disattivate o non sono mai entrate. Elimina prima i loro account.',
      { candidates: ready.map((other) => other.id) },
    );
  }
  const heir = ready.find((other) => other.id === chosen);
  if (!heir) throw invalid({ new_admin_id: 'Scegli una persona attiva che abbia già una password.' });
  ctx.db.run("UPDATE users SET role = 'admin', updated_at = ? WHERE id = ?", ctx.now(), heir.id);
  record(ctx, req.user.id, 'user.update', { type: 'user', id: heir.id, name: heir.display_name }, { role: 'admin' });
  resetSync(ctx, req.session.id, [heir.id], ['me', ...LIBRARY, 'calendar']);
  return heir.id;
}

// ---------------------------------------------------------------- Rotte

export function register(router: Router, ctx: Ctx): void {
  const { db } = ctx;
  const brake = new Brake(ctx.now);

  const requireSetup = (): void => {
    if (needsSetup(ctx)) throw new ApiError('setup_required', 'Questo server è ancora da configurare.');
  };

  /** Verifica la password di chi ha già una sessione. Restituisce l'hash controllato: chi scrive si accerta che intanto non sia cambiato. */
  const confirm = async (req: Req, password: string): Promise<string> => {
    const stored = signedIn(ctx, req).password_hash;
    if (!(await brake.attempt(req.ip, req.user.username, () => verifyPassword(password, stored)))) throw wrongPassword();
    return stored!;
  };

  const invitedWith = async (req: Req, typedCode: string): Promise<Invited> => {
    const passed = await brake.attempt(req.ip, null, () => findInvite(ctx, typedCode) !== undefined);
    const invited = passed && findInvite(ctx, typedCode);
    if (!invited) throw wrongInvite();
    return invited;
  };

  router.get('/info', 'public', () => ({
    product: 'nass', api: 1, version: VERSION, server_id: ctx.settings.get('server_id'), name: ctx.settings.get('server_name'), needs_setup: needsSetup(ctx),
  }));

  router.post('/setup', 'public', async (req) => {
    if (!needsSetup(ctx)) throw setupDone();
    const body = await req.body(SETUP);
    // Il comando `nass codice` può averlo cambiato mentre il server è acceso.
    const isRight = (): boolean => codeHash(body.setup_code) === ctx.settings.fresh('setup_code_hash');
    if (!(await brake.attempt(req.ip, null, isRight))) throw needsSetup(ctx) ? wrongSetupCode() : setupDone();
    const hash = await hashPassword(body.password);
    return db.tx(() => {
      if (!needsSetup(ctx)) throw setupDone();
      if (!isRight()) throw wrongSetupCode();
      const userId = insertUser(ctx, { username: body.username, display_name: body.display_name, role: 'admin', password_hash: hash, color: PALETTE[0] });
      if (body.starter_classes) createStarterClasses(ctx);
      ctx.settings.set('server_name', body.server_name);
      ctx.settings.set('setup_code_hash', null);
      ctx.log.info('Il server è configurato');
      return enter(ctx, req, userId, body.device, 'auth.login');
    });
  });

  router.post('/auth/login', 'public', async (req) => {
    requireSetup();
    const body = await req.body(LOGIN);
    const name = body.username.toLowerCase();
    const known = db.get<{ id: string; active: number; password_hash: string | null }>('SELECT id, active, password_hash FROM users WHERE username = ?', name);
    const stored = known?.active ? known.password_hash : null;
    if (!(await brake.attempt(req.ip, name, () => verifyPassword(body.password, stored)))) {
      // Nel campo sbagliato spesso finisce la password: un nome che non esiste non si scrive da nessuna parte.
      record(ctx, known?.id ?? null, 'auth.login_failed', known ? { type: 'user', id: known.id, name } : null, { device: body.device.name, ip: req.ip });
      throw wrongLogin();
    }
    return db.tx(() => {
      // Mentre si calcolava l'hash la password può essere cambiata, o l'utente essere stato disattivato.
      if (!db.get('SELECT 1 FROM users WHERE id = ? AND active = 1 AND password_hash = ?', known!.id, stored)) throw wrongLogin();
      return enter(ctx, req, known!.id, body.device, 'auth.login');
    });
  });

  router.post('/auth/invite/lookup', 'public', async (req) => {
    requireSetup();
    const { username, display_name, expires_at } = await invitedWith(req, (await req.body(object({ code }))).code);
    return { username, display_name, server_name: ctx.settings.get('server_name'), expires_at };
  });

  router.post('/auth/invite/accept', 'public', async (req) => {
    requireSetup();
    const body = await req.body(ACCEPT);
    await invitedWith(req, body.code);
    const hash = await hashPassword(body.password);
    return db.tx(() => {
      const invited = findInvite(ctx, body.code);
      if (!invited) throw wrongInvite(); // mentre si calcolava l'hash l'ha usato un altro telefono, o è stato annullato
      db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', hash, ctx.now(), invited.id);
      db.run('DELETE FROM invites WHERE user_id = ?', invited.id);
      tell(ctx, null, ['users'], admins(ctx));
      revokeSessions(ctx, { userId: invited.id });
      return enter(ctx, req, invited.id, body.device, 'auth.invite_accepted');
    });
  });

  router.post('/auth/logout', 'user', (req) => revokeSessions(ctx, { sessionId: req.session.id }));

  router.get('/bootstrap', 'user', (req) => bootstrap(ctx, req));

  router.patch('/me', 'user', async (req) => {
    const body = await req.body(PROFILE);
    return db.tx(() => {
      signedIn(ctx, req);
      const me = req.user.id;
      const was = db.get<{ display_name: string; color: string }>('SELECT display_name, color FROM users WHERE id = ?', me)!;
      const next = { display_name: body.display_name ?? was.display_name, color: body.color ?? was.color };
      const changed = Object.fromEntries(Object.entries(next).filter(([key, value]) => value !== was[key as keyof typeof was]));
      if (Object.keys(changed).length) {
        db.run('UPDATE users SET display_name = ?, color = ?, updated_at = ? WHERE id = ?', next.display_name, next.color, ctx.now(), me);
        record(ctx, me, 'user.update', { type: 'user', id: me, name: next.display_name }, changed);
        profileChanged(ctx, req.session.id, me);
      }
      return userJson(db.get('SELECT * FROM users WHERE id = ?', me)!);
    });
  });

  router.post('/me/password', 'user', async (req) => {
    const body = await req.body(object({ current_password: typed, new_password: newPassword }));
    const stored = await confirm(req, body.current_password);
    const hash = await hashPassword(body.new_password);
    db.tx(() => {
      if (signedIn(ctx, req).password_hash !== stored) throw wrongPassword();
      const me = req.user.id;
      db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', hash, ctx.now(), me);
      // Un invito ancora aperto permetterebbe a chi lo ha di cambiarla di nuovo.
      if (db.run('DELETE FROM invites WHERE user_id = ?', me)) tell(ctx, req.session.id, ['users'], admins(ctx));
      revokeSessions(ctx, { userId: me, except: req.session.id });
      record(ctx, me, 'auth.password_changed');
    });
  });

  router.get('/me/sessions', 'user', (req) => ({
    items: db
      .all(
        'SELECT id, device_name, platform, app_version, created_at, last_used_at, last_ip FROM sessions WHERE user_id = ? ORDER BY last_used_at DESC, id DESC',
        req.user.id,
      )
      .map((row) => ({ ...row, current: row['id'] === req.session.id })),
  }));

  router.delete('/me/sessions/:id', 'user', (req) => {
    const sessionId = req.params['id']!;
    if (!db.get('SELECT 1 FROM sessions WHERE id = ? AND user_id = ?', sessionId, req.user.id)) throw notFound('Dispositivo');
    revokeSessions(ctx, { sessionId });
  });

  router.delete('/me', 'user', async (req) => {
    const body = await req.body(FAREWELL);
    const stored = await confirm(req, body.password);
    db.tx(() => {
      const me = signedIn(ctx, req);
      if (me.password_hash !== stored) throw wrongPassword();
      const others = db.all<Other>(
        'SELECT id, display_name, role, active = 1 AND password_hash IS NOT NULL AS ready FROM users WHERE id <> ? ORDER BY ready DESC, created_at, id', req.user.id,
      );
      if (!others.length) {
        if (body.erase_server) return eraseServer(ctx);
        throw new ApiError('last_admin', "Sul server ci sei solo tu: eliminando il tuo account si cancella tutto l'archivio. Va confermato.", { only_user: true });
      }
      const heir = heirOf(ctx, req, me.role, others, body.new_admin_id);
      const name = db.get<{ display_name: string }>('SELECT display_name FROM users WHERE id = ?', req.user.id)!.display_name;
      removeUser(ctx, req, { id: req.user.id, display_name: name }, { heir, keep: body.shared === 'transfer', privateTo: null });
    });
  });
}
