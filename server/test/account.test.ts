import assert from 'node:assert/strict';
import { request } from 'node:http';
import { test, type TestContext } from 'node:test';
import { hashPassword } from '../src/auth/passwords.ts';
import { revokeSessions } from '../src/auth/sessions.ts';
import { newSetupCode } from '../src/auth/setup.ts';
import type { Param } from '../src/core/db.ts';
import { newId } from '../src/core/ids.ts';
import { Client, startNass, type Listener, type Nass, type Reply } from './help.ts';

const DEVICE = { name: 'iPhone di prova', platform: 'ios', app_version: '1.0' };
const DAY = 86_400_000;
const GRANT = { view: true, add: true, edit: 'own', delete: 'own' };

const SETUP = { server_name: 'Casa', username: 'gio', display_name: 'Gio', password: 'password-di-gio', starter_classes: true, device: DEVICE };

const code = (reply: Reply): string => reply.body?.error?.code;
const fields = (reply: Reply): string[] => Object.keys(reply.body?.error?.details?.fields ?? {});

/** La stessa richiesta da un altro indirizzo: sulla porta locale vale l'ultimo valore di X-Forwarded-For. */
async function from(client: Client, ip: string, method: string, path: string, body?: unknown): Promise<Reply> {
  const response = await client.fetch(path, {
    method, headers: { 'X-Forwarded-For': ip, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers };
}

/** Una richiesta il cui corpo arriva solo quando lo si decide: intanto il server ha già controllato chi la manda. */
async function slow(client: Client, method: string, path: string, body: unknown): Promise<() => Promise<Reply>> {
  const text = JSON.stringify(body);
  const req = request(`${client.base}/api/v1${path}`, {
    method, headers: { Authorization: `Bearer ${client.token}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text), Expect: '100-continue' },
  });
  req.flushHeaders();
  // Node risponde "100 Continue" e subito dopo, senza pause, chiama il server: quando arriva, chi chiede è già stato riconosciuto.
  await new Promise((resolve, reject) => req.once('continue', resolve).once('error', reject));
  return () =>
    new Promise((resolve, reject) => {
      req.on('error', reject);
      req.on('response', (res) => {
        let out = '';
        res.setEncoding('utf8').on('data', (chunk) => (out += chunk));
        res.on('end', () => resolve({ status: res.statusCode!, body: out ? JSON.parse(out) : null, headers: new Headers(res.headers as Record<string, string>) }));
      });
      req.end(text);
    });
}

/** I segnali arrivati finora. L'ultimo, finto, dice che non c'è altro in viaggio: così non serve aspettare "abbastanza". */
async function heard(nass: Nass, listener: Listener): Promise<string[][]> {
  const last = newId();
  nass.ctx.bus.emit({ topics: [], origin: last });
  const out: string[][] = [];
  for (;;) {
    const { topics, origin } = await listener.next(2000);
    if (origin === last) return out;
    if (topics.length) out.push(topics);
  }
}

/** Il server chiude da solo il canale dal vivo. */
async function hangsUp(listener: Listener): Promise<void> {
  for (let i = 0; i < 500 && !listener.closed; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(listener.closed, true);
}

/** Esegue `change` appena il server ha letto ciò che cerca `sql`: mentre calcola l'hash, quando il controllo è fatto ma potrebbe non valere più. */
function rightAfter(t: TestContext, nass: Nass, sql: string, change: () => void): void {
  const { db } = nass.ctx;
  const get = db.get.bind(db);
  const spy = t.mock.method(db, 'get', (text: string, ...params: Param[]) => {
    const row = get(text, ...params);
    if (text.includes(sql)) {
      spy.mock.restore();
      queueMicrotask(change);
    }
    return row;
  });
}

const connected = (nass: Nass, reply: Reply): Client => {
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  return new Client(nass.base, reply.body.user.id, reply.body.token, reply.body.session_id);
};
const activity = (nass: Nass, action: string) =>
  nass.ctx.db.all('SELECT user_id, target_id, target_name, detail FROM activity WHERE action = ? ORDER BY id', action)
    .map((row) => ({ ...row, detail: JSON.parse(row['detail']) }));

// ---------------------------------------------------------------- Prima configurazione

test('prima configurazione: con il codice giusto nascono amministratore e classi iniziali', async (t) => {
  const nass = await startNass(t);
  const nobody = nass.stranger();
  const info = await nobody.ok(200, 'GET', '/info');
  assert.deepEqual(Object.keys(info).sort(), ['api', 'name', 'needs_setup', 'product', 'server_id', 'version']);
  assert.deepEqual([info.product, info.api, info.needs_setup, info.server_id], ['nass', 1, true, nass.ctx.settings.get('server_id')]);
  for (const [path, body] of [
    ['/auth/login', { username: 'gio', password: 'password-di-gio', device: DEVICE }],
    ['/auth/invite/lookup', { code: 'ABCDE-12345' }],
    ['/auth/invite/accept', { code: 'ABCDE-12345', password: 'password-di-gio', device: DEVICE }],
  ] as const) {
    const reply = await nobody.post(path, body);
    assert.deepEqual([reply.status, code(reply)], [409, 'setup_required'], path);
  }

  const setupCode = newSetupCode(nass.ctx);
  const wrong = await nobody.post('/setup', { ...SETUP, setup_code: 'AAAA-AAAA' });
  assert.deepEqual([wrong.status, code(wrong)], [403, 'invalid_code']);
  assert.equal((await nobody.ok(200, 'GET', '/info')).needs_setup, true);

  const reply = await nobody.post('/setup', { ...SETUP, username: ' Gio ', server_name: ' Casa  Rossi\n', setup_code: ` ${setupCode.toLowerCase().replace('-', ' ')} ` });
  const gio = connected(nass, reply);
  assert.deepEqual(Object.keys(reply.body).sort(), ['session_id', 'token', 'user']);
  assert.deepEqual(reply.body.user, { id: gio.id, username: 'gio', display_name: 'Gio', color: '#0B6B74', role: 'admin', active: true });
  const after = await nobody.ok(200, 'GET', '/info');
  assert.deepEqual([after.name, after.needs_setup, after.server_id], ['Casa Rossi', false, info.server_id]);

  const { items } = await gio.ok(200, 'GET', '/admin/classes');
  assert.deepEqual(
    items.map((c: any) => [c.area, c.name, c.scope, c.position]),
    [
      ['calendar', 'Privato', 'busy', 0], ['calendar', 'Studio', 'shared', 1], ['calendar', 'Obiettivo', 'shared', 2],
      ['files', 'Documenti', 'shared', 0], ['files', 'Fatture', 'shared', 1], ['files', 'Foto', 'shared', 2], ['files', 'Video', 'shared', 3], ['files', 'Musica', 'shared', 4],
      ['files', 'Personale', 'personal', 5],
    ],
  );
  for (const item of items) assert.deepEqual(item.default_grant, GRANT);
  for (const kind of ['files', 'calendar']) {
    const colors = items.filter((c: any) => c.area === kind).map((c: any) => c.color);
    assert.equal(new Set(colors).size, colors.length, 'nella stessa area ogni classe ha un colore diverso');
  }

  assert.match(nass.ctx.db.get('SELECT password_hash FROM users')!['password_hash'], /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  assert.equal(nass.ctx.settings.get('setup_code_hash'), null);
  const again = await nobody.post('/setup', { ...SETUP, setup_code: setupCode });
  assert.deepEqual([again.status, code(again)], [409, 'setup_done']);
  connected(nass, await nobody.post('/auth/login', { username: 'gio', password: 'password-di-gio', device: DEVICE }));
});

test('due configurazioni insieme: una vince, l\'altra riceve setup_done', async (t) => {
  const nass = await startNass(t);
  const setup_code = newSetupCode(nass.ctx);
  const replies = await Promise.all(['anna', 'bruno'].map((username) => nass.stranger().post('/setup', { ...SETUP, username, setup_code })));
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409]);
  assert.equal(code(replies.find((r) => r.status === 409)!), 'setup_done');
  assert.equal(nass.ctx.db.get('SELECT count(*) AS n FROM users')!['n'], 1);
  assert.equal(nass.ctx.db.get('SELECT count(*) AS n FROM classes')!['n'], 12);
});

test('configurazione: campi sbagliati, classi iniziali facoltative, codice cambiato dal comando nass', async (t) => {
  const nass = await startNass(t);
  const nobody = nass.stranger();
  const first = newSetupCode(nass.ctx);
  const bad = await nobody.post('/setup', { ...SETUP, setup_code: first, username: 'G', display_name: ' \u200b ', password: 'corta', server_name: 7, device: null });
  assert.deepEqual([bad.status, code(bad), fields(bad).sort()], [422, 'validation', ['device', 'display_name', 'password', 'server_name', 'username']]);
  // Il comando `nass codice` scrive nel database mentre il server è acceso.
  const { codeHash } = await import('../src/auth/setup.ts');
  nass.ctx.db.run("UPDATE settings SET value = ? WHERE key = 'setup_code_hash'", JSON.stringify(codeHash('NUOV-CODE')));
  assert.equal((await nobody.post('/setup', { ...SETUP, setup_code: first })).status, 403);
  const { starter_classes: _, ...minimal } = SETUP;
  const gio = connected(nass, await nobody.post('/setup', { ...minimal, setup_code: 'NUOV-CODE', device: { name: '', platform: 'ios', app_version: null } }));
  assert.deepEqual((await gio.ok(200, 'GET', '/admin/classes')).items, []);
  assert.equal((await gio.ok(200, 'GET', '/me/sessions')).items[0].device_name, 'Dispositivo');
});

test('il codice di configurazione non si può indovinare a raffica', async (t) => {
  let now = Date.now();
  const nass = await startNass(t, { now: () => now });
  const setup_code = newSetupCode(nass.ctx);
  const replies = await Promise.all(Array.from({ length: 12 }, () => nass.stranger().post('/setup', { ...SETUP, setup_code: 'AAAA-AAAA' })));
  assert.equal(replies.filter((r) => r.status === 403).length, 5);
  assert.equal(replies.filter((r) => r.status === 429).length, 7);
  assert.equal((await nass.stranger().post('/setup', { ...SETUP, setup_code })).status, 429, 'durante l\'attesa non passa nemmeno quello giusto');
  now += 16_000;
  connected(nass, await nass.stranger().post('/setup', { ...SETUP, setup_code }));
});

// ---------------------------------------------------------------- Accesso

test('accesso: maiuscole e spazi non contano, e ogni rifiuto ha la stessa risposta', async (t) => {
  const nass = await startNass(t);
  nass.user('ada', { role: 'admin' });
  const passwordHash = await hashPassword('giusta-123');
  const bea = nass.user('bea', { passwordHash });
  const dino = nass.user('dino', { passwordHash });
  const eva = nass.user('eva');
  nass.ctx.db.run('UPDATE users SET active = 0 WHERE id = ?', dino.id);
  nass.ctx.db.run('UPDATE users SET password_hash = NULL WHERE id = ?', eva.id);
  const nobody = nass.stranger();
  const login = (username: unknown, password: unknown, device: unknown = DEVICE): Promise<Reply> => nobody.post('/auth/login', { username, password, device });

  const entered = await login(' BEA ', 'giusta-123');
  const phone = connected(nass, entered);
  assert.deepEqual(entered.body.user, { id: bea.id, username: 'bea', display_name: 'Bea', color: '#0B6B74', role: 'member', active: true });
  await phone.ok(200, 'GET', '/bootstrap');
  assert.deepEqual(activity(nass, 'auth.login'), [{ user_id: bea.id, target_id: null, target_name: null, detail: { device: 'iPhone di prova', ip: '127.0.0.1' } }]);

  const refusals = [await login('bea', 'sbagliata'), await login('nessuno', 'giusta-123'), await login('dino', 'giusta-123'), await login('eva', 'giusta-123')];
  for (const reply of refusals) {
    assert.equal(reply.status, 401);
    assert.deepEqual(reply.body, refusals[0]!.body);
  }
  assert.equal(code(refusals[0]!), 'invalid_credentials');
  assert.deepEqual(
    activity(nass, 'auth.login_failed').map((row: any) => [row.user_id, row.target_id, row.target_name]),
    [[bea.id, bea.id, 'bea'], [null, null, null], [dino.id, dino.id, 'dino'], [eva.id, eva.id, 'eva']],
  );

  // Nel campo del nome utente finisce spesso la password: non deve restare da nessuna parte.
  await login('LaMiaPassword!', 'x');
  assert.equal(nass.ctx.db.get("SELECT count(*) AS n FROM activity WHERE target_name LIKE '%password%' OR detail LIKE '%password%'")!['n'], 0);

  assert.deepEqual(fields(await login(3, ['x'], 'iphone')).sort(), ['device', 'password', 'username']);
  assert.equal((await login('bea', 'g'.repeat(201))).status, 422);
  const odd = connected(nass, await login('bea', 'giusta-123', { name: `Telefono\u202e di 👨‍👩‍👧 ${'a'.repeat(300)}`, platform: 'ios' }));
  const session = (await odd.ok(200, 'GET', '/me/sessions')).items.find((s: any) => s.current);
  assert.ok(session.device_name.startsWith('Telefono di 👨‍👩‍👧 aaa'), session.device_name);
  assert.ok(session.device_name.length < 100);
});

test('freno: cinque errori per persona e indirizzo, poi si aspetta sempre di più', async (t) => {
  let now = Date.now();
  const nass = await startNass(t, { now: () => now });
  nass.user('ada', { role: 'admin' });
  const passwordHash = await hashPassword('giusta-123');
  const bea = nass.user('bea', { passwordHash });
  const nobody = nass.stranger();
  const login = (ip: string, username = 'bea', password = 'sbagliata'): Promise<Reply> => from(nobody, ip, 'POST', '/auth/login', { username, password, device: DEVICE });

  // Una raffica in parallelo non prova più password di cinque richieste in fila.
  const burst = await Promise.all(Array.from({ length: 15 }, () => login('203.0.113.7')));
  assert.equal(burst.filter((r) => r.status === 401).length, 5);
  const blocked = burst.find((r) => r.status === 429)!;
  assert.equal(code(blocked), 'rate_limited');
  assert.equal(blocked.body.error.details.retry_after, 15);
  assert.equal(blocked.headers.get('retry-after'), '15');
  assert.equal((await login('203.0.113.7', 'BEA ', 'giusta-123')).status, 429, 'maiuscole e spazi non sono un modo per ricominciare');

  assert.equal((await login('203.0.113.8', 'bea', 'giusta-123')).status, 200, 'da un\'altra parte entra');
  await bea.ok(200, 'GET', '/bootstrap'); // la sessione aperta non c'entra
  now += 15_001;
  assert.equal((await login('203.0.113.7')).status, 401);
  assert.equal((await login('203.0.113.7')).body.error.details.retry_after, 30, 'l\'attesa raddoppia');
  now += 30_001;
  assert.equal((await login('203.0.113.7', 'bea', 'giusta-123')).status, 200);
  for (let i = 0; i < 5; i++) assert.equal((await login('203.0.113.7')).status, 401, 'dopo un accesso riuscito si ricomincia da zero');
  assert.equal((await login('203.0.113.7')).status, 429);

  // Gli indirizzi IPv6 della stessa casa contano come uno solo.
  for (let i = 0; i < 5; i++) assert.equal((await login(`2a02:aa:1:2::${i + 1}`)).status, 401);
  assert.equal((await login('2a02:aa:1:2:ffff::1')).status, 429);
  assert.equal((await login('2a02:aa:1:3::1')).status, 401);
});

test('freno: trenta errori dallo stesso indirizzo bloccano anche i nomi mai provati, ma non chi è già dentro', async (t) => {
  const nass = await startNass(t);
  nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea', { passwordHash: await hashPassword('giusta-123') });
  const nobody = nass.stranger();
  const statuses: number[] = [];
  for (let i = 0; i < 32; i++) {
    statuses.push((await from(nobody, '198.51.100.4', 'POST', '/auth/login', { username: `utente${i}`, password: 'sbagliata', device: DEVICE })).status);
  }
  assert.deepEqual([statuses.filter((s) => s === 401).length, statuses.slice(30)], [30, [429, 429]]);
  assert.equal((await from(nobody, '198.51.100.4', 'POST', '/auth/login', { username: 'bea', password: 'giusta-123', device: DEVICE })).status, 429);
  assert.equal((await from(bea, '198.51.100.4', 'GET', '/bootstrap')).status, 200);
  assert.equal((await from(nobody, '198.51.100.5', 'POST', '/auth/login', { username: 'bea', password: 'giusta-123', device: DEVICE })).status, 200);
});

test('chi viene disattivato mentre si controlla la sua password non entra', async (t) => {
  const nass = await startNass(t);
  nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea', { passwordHash: await hashPassword('giusta-123') });
  const login = (): Promise<Reply> => nass.stranger().post('/auth/login', { username: 'bea', password: 'giusta-123', device: DEVICE });
  const before = nass.ctx.db.get('SELECT count(*) AS n FROM sessions')!['n'];
  for (const [change, undo] of [['active = 0', 'active = 1'], ["password_hash = 'un''altra'", '']] as const) {
    rightAfter(t, nass, 'SELECT id, active, password_hash', () => void nass.ctx.db.run(`UPDATE users SET ${change} WHERE id = ?`, bea.id));
    const reply = await login();
    assert.deepEqual([reply.status, code(reply)], [401, 'invalid_credentials'], change);
    if (undo) nass.ctx.db.run(`UPDATE users SET ${undo} WHERE id = ?`, bea.id);
  }
  assert.equal(nass.ctx.db.get('SELECT count(*) AS n FROM sessions')!['n'], before);
});

// ---------------------------------------------------------------- Inviti

test('invito: dal messaggio alla prima entrata, poi il codice non vale più', async (t) => {
  let now = Date.UTC(2026, 11, 24, 12);
  const nass = await startNass(t, { config: { siteUrl: 'https://nass.example' }, now: () => now });
  const ada = nass.user('ada', { role: 'admin' });
  nass.ctx.settings.set('server_name', 'Casa Rossi');
  const { user, invite } = await ada.ok(201, 'POST', '/admin/users', { username: 'bea', display_name: 'Bea' });
  assert.deepEqual(Object.keys(invite).sort(), ['code', 'expires_at', 'link', 'message', 'web_link']);
  assert.match(invite.code, /^[2-9A-HJKMNP-TV-Z]{5}-[2-9A-HJKMNP-TV-Z]{5}$/);
  assert.equal(invite.expires_at, now + 7 * DAY);
  assert.ok(invite.link.startsWith('nass://invite?h=') && invite.link.endsWith(`&n=Casa%20Rossi&c=${invite.code}`), invite.link);
  assert.ok(invite.link.includes(`&fp=${nass.ctx.tls!.fingerprint}&`));
  assert.equal(invite.web_link, `https://nass.example/i#${invite.link.split('?')[1]}`);
  assert.equal(
    invite.message,
    'Ciao Bea, Ada ti invita su «Casa Rossi»: file, calendario e musica in un posto solo.\n\n' +
      `1. Installa l'app Wach0ss - Mind dall'App Store.\n2. Apri questo invito:\n${invite.web_link}\n\n` +
      "L'invito è solo per te, si usa una volta e vale 7 giorni, fino a giovedì 31 dicembre.",
  );
  assert.equal(nass.ctx.db.get('SELECT count(*) AS n FROM invites WHERE code_hash LIKE ?', `%${invite.code}%`)!['n'], 0, 'nel database c\'è solo l\'impronta');
  assert.deepEqual([user.has_password, user.invite_expires_at, user.session_count, user.last_seen_at], [false, invite.expires_at, 0, null]);

  const nobody = nass.stranger();
  assert.deepEqual(await nobody.ok(200, 'POST', '/auth/invite/lookup', { code: ` ${invite.code.toLowerCase().replace('-', ' ')} ` }), {
    username: 'bea', display_name: 'Bea', server_name: 'Casa Rossi', expires_at: invite.expires_at,
  });
  assert.deepEqual(fields(await nobody.post('/auth/invite/accept', { code: invite.code, password: 'corta', device: DEVICE })), ['password']);
  const listener = await ada.live();
  const reply = await nobody.post('/auth/invite/accept', { code: invite.code, password: 'scelta-da-bea', device: DEVICE });
  const bea = connected(nass, reply);
  assert.equal(bea.id, user.id);
  assert.deepEqual((await listener.next()).topics, ['users'], 'chi amministra vede che è entrata');
  listener.close();
  await bea.ok(200, 'GET', '/bootstrap');
  const saved = (await ada.ok(200, 'GET', '/admin/users')).items.find((u: any) => u.id === bea.id);
  assert.deepEqual([saved.has_password, saved.invite_expires_at, saved.session_count, saved.last_seen_at], [true, null, 1, now]);

  const used = await nobody.post('/auth/invite/accept', { code: invite.code, password: 'di-un-altro-1', device: DEVICE });
  const never = await nobody.post('/auth/invite/accept', { code: 'ABCDE-FGHJK', password: 'di-un-altro-1', device: DEVICE });
  assert.deepEqual([used.status, code(used)], [403, 'invalid_code']);
  assert.deepEqual(used.body, never.body);
  assert.deepEqual((await nobody.post('/auth/invite/lookup', { code: invite.code })).body, never.body);
  connected(nass, await nobody.post('/auth/login', { username: 'bea', password: 'scelta-da-bea', device: DEVICE }));
});

test('invito senza sito dell\'app: si copia il messaggio intero e il link resta riconoscibile', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const { invite } = await ada.ok(201, 'POST', '/admin/users', { username: 'bea', display_name: 'Bea' });
  assert.equal(invite.web_link, null);
  assert.match(invite.message, /2\. Copia tutto questo messaggio, apri Mind, tocca "Ho un invito" e poi "Incolla"\./);
  assert.ok(invite.message.split(/\s+/).includes(invite.link), 'il link è una parola a sé, come lo cerca l\'app');
});

test('password dimenticata: il nuovo invito annulla quello vecchio e, accettato, chiude le sessioni di prima', async (t) => {
  let now = Date.now();
  const nass = await startNass(t, { now: () => now });
  const ada = nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea', { passwordHash: await hashPassword('dimenticata') });
  const old = await ada.ok(200, 'POST', `/admin/users/${bea.id}/invite`);
  const fresh = await ada.ok(200, 'POST', `/admin/users/${bea.id}/invite`);
  assert.match(fresh.message, /^Ciao Bea, con questo invito scegli una nuova password per «Mind»\./);
  const nobody = nass.stranger();
  assert.equal(code(await nobody.post('/auth/invite/lookup', { code: old.code })), 'invalid_code');
  await bea.ok(200, 'GET', '/bootstrap'); // finché non lo usa, resta tutto com'era
  const live = await bea.live();
  const phone = connected(nass, await nobody.post('/auth/invite/accept', { code: fresh.code, password: 'ricordata-1', device: DEVICE }));
  await hangsUp(live);
  assert.equal(code(await bea.get('/bootstrap')), 'unauthorized');
  await phone.ok(200, 'GET', '/bootstrap');
  assert.equal((await nobody.post('/auth/login', { username: 'bea', password: 'dimenticata', device: DEVICE })).status, 401);

  const late = await ada.ok(200, 'POST', `/admin/users/${bea.id}/invite`);
  now += 7 * DAY;
  assert.equal(code(await nobody.post('/auth/invite/accept', { code: late.code, password: 'ricordata-2', device: DEVICE })), 'invalid_code');
  assert.equal((await ada.ok(200, 'GET', '/admin/users')).items.find((u: any) => u.id === bea.id).invite_expires_at, null);
});

test('invito di chi è disattivato: come un codice inesistente, e non se ne può creare un altro', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const { user, invite } = await ada.ok(201, 'POST', '/admin/users', { username: 'bea', display_name: 'Bea' });
  await ada.ok(200, 'PATCH', `/admin/users/${user.id}`, { active: false });
  const nobody = nass.stranger();
  const refused = await nobody.post('/auth/invite/lookup', { code: invite.code });
  assert.deepEqual([refused.status, refused.body], [403, (await nobody.post('/auth/invite/lookup', { code: 'ABCDE-FGHJK' })).body]);
  assert.equal(code(await nobody.post('/auth/invite/accept', { code: invite.code, password: 'password-1', device: DEVICE })), 'invalid_code');
  const reply = await ada.post(`/admin/users/${user.id}/invite`);
  assert.deepEqual([reply.status, code(reply)], [403, 'forbidden']);
});

test('due telefoni accettano insieme lo stesso invito: entra uno solo', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const { invite } = await ada.ok(201, 'POST', '/admin/users', { username: 'bea', display_name: 'Bea' });
  const accept = (password: string): Promise<Reply> => nass.stranger().post('/auth/invite/accept', { code: invite.code, password, device: DEVICE });
  const replies = await Promise.all([accept('primo-telefono'), accept('altro-telefono')]);
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 403]);
  assert.equal(code(replies.find((r) => r.status === 403)!), 'invalid_code');
  connected(nass, replies.find((r) => r.status === 200)!);
});

test('chi ha un invito valido non può usarlo per provarne altri senza freno', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const { invite } = await ada.ok(201, 'POST', '/admin/users', { username: 'bea', display_name: 'Bea' });
  const nobody = nass.stranger();
  // Riaprire il proprio invito tutte le volte che si vuole non toglie tentativi a chi sta nella stessa casa.
  for (let i = 0; i < 40; i++) await nobody.ok(200, 'POST', '/auth/invite/lookup', { code: invite.code });
  const guesses: number[] = [];
  for (let i = 0; i < 7; i++) {
    guesses.push((await nobody.post('/auth/invite/lookup', { code: `ZZZZZ-ZZZZ${i + 2}` })).status);
    await nobody.post('/auth/invite/lookup', { code: invite.code });
  }
  assert.deepEqual(guesses, [403, 403, 403, 403, 403, 429, 429]);
});

// ---------------------------------------------------------------- Bootstrap e profilo

test('bootstrap: solo le classi che si possono vedere, e tutte le persone', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin', music: false });
  const bea = nass.user('bea', { quota: 5000, music: false });
  const ciro = nass.user('ciro');
  nass.ctx.db.run('UPDATE users SET active = 0 WHERE id = ?', ciro.id);
  const docs = nass.klass('files', 'Documenti', { [bea.id]: 'va*o' }, { template: '{data} {nome}' });
  nass.klass('files', 'Riservata');
  const mine = nass.klass('calendar', 'Privato', { [bea.id]: 'vaoo' }, { scope: 'busy' });
  nass.file(bea.id, 'a.txt', [docs], { content: 'x'.repeat(100) });
  nass.file(ada.id, 'b.txt', [docs], { content: 'x'.repeat(40) });
  nass.ctx.db.run('UPDATE files SET trashed_at = 1 WHERE owner_id = ?', bea.id);
  const boot = await bea.ok(200, 'GET', '/bootstrap');
  assert.deepEqual(Object.keys(boot).sort(), ['classes', 'expense_classes', 'me', 'server', 'users']);
  assert.deepEqual(Object.keys(boot.server).sort(), ['addresses', 'allow_unclassified', 'features', 'fingerprint', 'id', 'name', 'trash_days', 'version']);
  assert.match(boot.server.fingerprint, /^[0-9a-f]{64}$/);
  assert.ok(boot.server.addresses.local.length > 0);
  assert.equal(boot.server.addresses.remote, null);
  assert.deepEqual(boot.me, {
    id: bea.id, username: 'bea', display_name: 'Bea', color: '#0B6B74', role: 'member', active: true, can: { music: false, shared_playlists: true },
    quota_bytes: 5000, used_bytes: 100,
    session_id: bea.session, notifications: { uploads: false, push: false },
  });
  assert.deepEqual(boot.users.map((u: any) => [u.username, u.active, Object.keys(u).length]), [['ada', true, 6], ['bea', true, 6], ['ciro', false, 6]]);
  assert.deepEqual(boot.classes, [
    { id: mine, area: 'calendar', name: 'Privato', color: '#0B6B74', icon: 'box', description: '', scope: 'busy', position: 0, name_template: null, subclasses: [], grant: GRANT },
    {
      id: docs, area: 'files', name: 'Documenti', color: '#0B6B74', icon: 'box', description: '', scope: 'shared', position: 0, name_template: '{data} {nome}', subclasses: [],
      grant: { ...GRANT, edit: 'all' },
    },
  ]);
  const admin = await ada.ok(200, 'GET', '/bootstrap');
  assert.equal(admin.classes.length, 3);
  assert.ok(admin.classes.every((c: any) => c.grant.view && c.grant.add && c.grant.edit === 'all' && c.grant.delete === 'all'));
  assert.deepEqual(admin.me.can, { music: true, shared_playlists: true }, 'chi amministra può tutto');

  for (const name of ['Élodie', 'enea', 'Zoe', 'Ödön']) nass.ctx.db.run('UPDATE users SET display_name = ? WHERE id = ?', name, nass.user(`p-${newId()}`).id);
  const people = ['Ada', 'Bea', 'Ciro', 'Élodie', 'enea', 'Ödön', 'Zoe'];
  assert.deepEqual((await ada.ok(200, 'GET', '/bootstrap')).users.map((u: any) => u.display_name), people, 'in ordine alfabetico, accenti compresi');
  assert.deepEqual((await ada.ok(200, 'GET', '/admin/users')).items.map((u: any) => u.display_name), people);
});

test('spazio occupato: file, cestino e caricamenti aperti, a carico del proprietario se sostituiscono un suo file', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea');
  const docs = nass.klass('files', 'Documenti', { [bea.id]: 'va**' });
  const file = nass.file(bea.id, 'a.txt', [docs], { content: 'x'.repeat(100) });
  const upload = (userId: string, size: number, more: { replace?: string; done?: string } = {}): void =>
    void nass.ctx.db.run(
      `INSERT INTO uploads (id, user_id, client_ref, name, size, class_ids, replace_file_id, file_id, created_at, updated_at) VALUES (?, ?, ?, 'x', ?, '[]', ?, ?, 0, 0)`,
      `${userId.slice(0, 20)}${size}`, userId, String(size), size, more.replace ?? null, more.done ?? null,
    );
  upload(bea.id, 1000);
  upload(bea.id, 20_000, { done: file });
  upload(ada.id, 300_000, { replace: file });
  const used = async (who: Client): Promise<number> => (await who.ok(200, 'GET', '/bootstrap')).me.used_bytes;
  assert.deepEqual([await used(bea), await used(ada)], [301_100, 0]);
  assert.deepEqual((await ada.ok(200, 'GET', '/admin/users')).items.map((u: any) => u.used_bytes), [0, 301_100]);
});

test('profilo: ognuno cambia il proprio nome e colore, e gli altri lo vengono a sapere', async (t) => {
  const nass = await startNass(t);
  nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea');
  const ciro = nass.user('ciro');
  const [mine, other] = [await nass.login(bea.id).live(), await ciro.live()];
  assert.deepEqual(await bea.ok(200, 'PATCH', '/me', { display_name: '  Bea\u202e  Neri ', color: '#d6447a', role: 'admin', username: 'ada' }), {
    id: bea.id, username: 'bea', display_name: 'Bea Neri', color: '#D6447A', role: 'member', active: true,
  });
  assert.deepEqual(await mine.next(), { topics: ['me', 'users'], origin: bea.session });
  assert.deepEqual(await other.next(), { topics: ['users'], origin: bea.session });
  await bea.ok(200, 'PATCH', '/me', { display_name: 'Bea Neri' });
  await bea.ok(200, 'PATCH', '/me', {});
  assert.deepEqual([await heard(nass, mine), await heard(nass, other)], [[], []], 'senza cambiamenti nessun segnale');
  assert.equal(activity(nass, 'user.update').length, 1);
  for (const [body, field] of [
    [{ display_name: '' }, 'display_name'], [{ display_name: 'x'.repeat(61) }, 'display_name'], [{ display_name: null }, 'display_name'], [{ color: 'rosso' }, 'color'],
    [{ color: 0 }, 'color'],
  ] as const) {
    const reply = await bea.patch('/me', body);
    assert.deepEqual([reply.status, fields(reply)], [422, [field]]);
  }
  assert.equal((await bea.ok(200, 'PATCH', '/me', { display_name: '👨‍👩‍👧 Béa' })).display_name, '👨‍👩‍👧 Béa');
  mine.close();
  other.close();
});

test('password: quella attuale serve sempre, e le altre sessioni si chiudono', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea', { passwordHash: await hashPassword('vecchia-123') });
  const tablet = nass.login(bea.id);
  const invite = await ada.ok(200, 'POST', `/admin/users/${bea.id}/invite`);
  const wrong = await bea.post('/me/password', { current_password: 'sbagliata', new_password: 'nuova-1234' });
  assert.deepEqual([wrong.status, code(wrong)], [401, 'invalid_credentials']);
  await bea.ok(200, 'GET', '/bootstrap');
  assert.deepEqual(fields(await bea.post('/me/password', { current_password: 'vecchia-123', new_password: 'corta' })), ['new_password']);
  const [here, there] = [await bea.live(), await tablet.live()];
  await bea.ok(204, 'POST', '/me/password', { current_password: 'vecchia-123', new_password: ' nuova 1234 ' });
  await hangsUp(there);
  assert.equal(here.closed, false);
  assert.equal(code(await tablet.get('/bootstrap')), 'unauthorized');
  await bea.ok(200, 'GET', '/bootstrap');
  const nobody = nass.stranger();
  assert.equal((await nobody.post('/auth/login', { username: 'bea', password: 'nuova 1234', device: DEVICE })).status, 401, 'gli spazi fanno parte della password');
  connected(nass, await nobody.post('/auth/login', { username: 'bea', password: ' nuova 1234 ', device: DEVICE }));
  assert.equal(code(await nobody.post('/auth/invite/lookup', { code: invite.code })), 'invalid_code', 'un invito rimasto in giro non può più cambiarla');
  assert.equal(activity(nass, 'auth.password_changed').length, 1);
  here.close();
});

test('password: dopo cinque errori si aspetta, ma il resto dell\'app continua', async (t) => {
  const nass = await startNass(t);
  nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea', { passwordHash: await hashPassword('vecchia-123') });
  const tries = await Promise.all(Array.from({ length: 7 }, (_, i) => bea.post('/me/password', { current_password: `prova-${i}`, new_password: 'nuova-1234' })));
  assert.deepEqual([tries.filter((r) => r.status === 401).length, tries.filter((r) => r.status === 429).length], [5, 2]);
  assert.equal((await bea.delete('/me', { password: 'vecchia-123', shared: 'transfer' })).status, 429, 'il freno è lo stesso per eliminare l\'account');
  assert.equal((await nass.stranger().post('/auth/login', { username: 'bea', password: 'vecchia-123', device: DEVICE })).status, 429);
  await bea.ok(200, 'GET', '/bootstrap');
  await bea.ok(200, 'PATCH', '/me', { display_name: 'Bea' });
});

test('sessioni: si vedono e si chiudono solo le proprie', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea');
  const tablet = nass.login(bea.id);
  const { items } = await bea.ok(200, 'GET', '/me/sessions');
  assert.equal(items.length, 2);
  assert.deepEqual(Object.keys(items[0]).sort(), ['app_version', 'created_at', 'current', 'device_name', 'id', 'last_ip', 'last_used_at', 'platform']);
  assert.deepEqual(items.filter((s: any) => s.current).map((s: any) => s.id), [bea.session]);
  const missing = await bea.delete('/me/sessions/01arz3ndektsv4rrffq69g5fav');
  const foreign = await bea.delete(`/me/sessions/${ada.session}`);
  assert.deepEqual([foreign.status, foreign.body], [404, missing.body]);
  await ada.ok(200, 'GET', '/bootstrap');
  const live = await tablet.live();
  await bea.ok(204, 'DELETE', `/me/sessions/${tablet.session}`);
  await hangsUp(live);
  assert.equal((await tablet.get('/bootstrap')).status, 401);
  await bea.ok(204, 'POST', '/auth/logout');
  assert.equal(code(await bea.get('/me/sessions')), 'unauthorized');
});

test('se la sessione finisce mentre arriva il corpo della richiesta non si scrive nulla', async (t) => {
  const nass = await startNass(t);
  nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea', { passwordHash: await hashPassword('vecchia-123') });
  const finish = await slow(bea, 'PATCH', '/me', { display_name: 'Troppo tardi' });
  const password = await slow(bea, 'POST', '/me/password', { current_password: 'vecchia-123', new_password: 'nuova-1234' });
  revokeSessions(nass.ctx, { userId: bea.id });
  for (const reply of [await finish(), await password()]) assert.deepEqual([reply.status, code(reply)], [401, 'unauthorized']);
  assert.equal(nass.ctx.db.get('SELECT display_name FROM users WHERE id = ?', bea.id)!['display_name'], 'Bea');
  connected(nass, await nass.stranger().post('/auth/login', { username: 'bea', password: 'vecchia-123', device: DEVICE }));
});

test('se la password cambia mentre si controlla quella vecchia, chi la conosceva non può più usarla', async (t) => {
  const nass = await startNass(t);
  const { db } = nass.ctx;
  nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea', { passwordHash: await hashPassword('vecchia-123') });
  for (const [method, path, body] of [
    ['POST', '/me/password', { current_password: 'vecchia-123', new_password: 'nuova-1234' }], ['DELETE', '/me', { password: 'vecchia-123', shared: 'transfer' }],
  ] as const) {
    const stored = db.get('SELECT password_hash AS h FROM users WHERE id = ?', bea.id)!['h'];
    rightAfter(t, nass, 'SELECT u.role, u.password_hash', () => void db.run("UPDATE users SET password_hash = 'un''altra' WHERE id = ?", bea.id));
    const reply = await bea.send(method, path, body);
    assert.deepEqual([reply.status, code(reply)], [401, 'invalid_credentials'], path);
    assert.equal(db.get('SELECT password_hash AS h FROM users WHERE id = ?', bea.id)!['h'], "un'altra");
    db.run('UPDATE users SET password_hash = ? WHERE id = ?', stored, bea.id);
  }
});

test('se il codice di configurazione cambia mentre lo si usa, vale quello nuovo', async (t) => {
  const nass = await startNass(t);
  const setup_code = newSetupCode(nass.ctx);
  rightAfter(t, nass, 'SELECT value FROM settings', () => void newSetupCode(nass.ctx));
  const reply = await nass.stranger().post('/setup', { ...SETUP, setup_code });
  assert.deepEqual([reply.status, code(reply)], [403, 'invalid_code']);
  assert.equal((await nass.stranger().ok(200, 'GET', '/info')).needs_setup, true);
});
