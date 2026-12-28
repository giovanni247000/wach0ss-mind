import assert from 'node:assert/strict';
import { request } from 'node:http';
import { test } from 'node:test';
import { audience, inTrash, viewer } from '../src/access/grants.ts';
import { watchers } from '../src/admin/users.ts';
import { hashPassword } from '../src/auth/passwords.ts';
import { newSetupCode } from '../src/auth/setup.ts';
import { newId } from '../src/core/ids.ts';
import { Router } from '../src/core/router.ts';
import { Client, startNass, type Listener, type Nass, type Reply } from './help.ts';

const DEVICE = { name: 'iPhone', platform: 'ios' };
const NOTHING = { view: false, add: false, edit: 'none', delete: 'none' };
const COLLABORATE = { view: true, add: true, edit: 'own', delete: 'own' };

const code = (reply: Reply): [number, string] => [reply.status, reply.body?.error?.code];
const fields = (reply: Reply): string[] => Object.keys(reply.body?.error?.details?.fields ?? {}).sort();
const count = (nass: Nass, table: string): number => nass.ctx.db.get(`SELECT count(*) AS n FROM ${table}`)!['n'];
const connected = (nass: Nass, reply: Reply): Client => {
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  return new Client(nass.base, reply.body.user.id, reply.body.token, reply.body.session_id);
};
const log = (nass: Nass, action: string): Record<string, any>[] =>
  nass.ctx.db.all('SELECT user_id, target_id, target_name, detail FROM activity WHERE action = ? ORDER BY id', action)
    .map((row) => ({ ...row, detail: JSON.parse(row['detail']) }));
/** Chi deve rileggere tutto da capo. */
const resets = (nass: Nass): string[] => nass.ctx.db.all("SELECT user_id FROM changes WHERE kind = 'reset' ORDER BY seq").map((row) => row['user_id'] as string);
const without = <T extends object>(value: T, ...keys: string[]): Partial<T> => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key))) as Partial<T>;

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

// ---------------------------------------------------------------- Tutta la vita di una persona

test('una vita intera: configurazione, classi, invito, permessi, revoca, disattivazione, eliminazione', async (t) => {
  const nass = await startNass(t);
  const nobody = nass.stranger();
  const gio = connected(nass, await nobody.post('/setup', {
    setup_code: newSetupCode(nass.ctx), server_name: 'Studio Rossi', username: 'gio', display_name: 'Gio', password: 'password-di-gio', starter_classes: true, device: DEVICE,
  }));
  const contracts = await gio.ok(201, 'POST', '/admin/classes', { area: 'files', name: 'Contratti', color: '#5B5BD6', icon: 'contract' });

  const { user, invite } = await gio.ok(201, 'POST', '/admin/users', { username: 'Bea', display_name: 'Bea Neri' });
  const bea = connected(nass, await nobody.post('/auth/invite/accept', { code: invite.code, password: 'password-di-bea', device: DEVICE }));
  const seen = async (): Promise<string[]> => (await bea.ok(200, 'GET', '/bootstrap')).classes.map((c: any) => c.name);
  assert.deepEqual(await seen(), ['Privato', 'Studio', 'Obiettivo', 'Documenti', 'Fatture', 'Foto', 'Video', 'Musica', 'Personale'], 'le classi iniziali sì, Contratti no');

  await gio.ok(200, 'PUT', `/admin/users/${user.id}/grants`, { grants: [{ class_id: contracts.id, ...COLLABORATE }] });
  assert.ok((await seen()).includes('Contratti'));
  await gio.ok(200, 'PUT', `/admin/classes/${contracts.id}/grants`, { grants: [{ user_id: user.id, view: false }] });
  assert.ok(!(await seen()).includes('Contratti'));

  const live = await bea.live();
  await gio.ok(200, 'PATCH', `/admin/users/${user.id}`, { active: false });
  await hangsUp(live);
  assert.deepEqual(code(await bea.get('/bootstrap')), [401, 'unauthorized']);
  assert.deepEqual(code(await nobody.post('/auth/login', { username: 'bea', password: 'password-di-bea', device: DEVICE })), [401, 'invalid_credentials']);
  assert.equal((await gio.ok(200, 'GET', '/bootstrap')).users.find((u: any) => u.id === user.id).active, false, 'il suo nome serve ancora');

  await gio.ok(204, 'DELETE', `/admin/users/${user.id}`, { transfer_to: gio.id });
  assert.deepEqual((await gio.ok(200, 'GET', '/bootstrap')).users.map((u: any) => u.username), ['gio']);
  const { items } = await gio.ok(200, 'GET', '/admin/activity');
  assert.deepEqual(items.map((row: any) => row.action).reverse(), [
    'auth.login', 'class.create', 'user.create', 'auth.invite_accepted', 'user.grants', 'class.grants', 'user.update', 'auth.login_failed', 'user.delete',
  ]);
});

// ---------------------------------------------------------------- Chi può entrare qui

test('le rotte di amministrazione rispondono 403 a chi non amministra e 401 a chi non è entrato, qualunque sia l\'id', async (t) => {
  const routes: { method: string; path: string; access: string }[] = [];
  const add = Router.prototype.add;
  t.mock.method(Router.prototype, 'add', function (this: Router, ...args: Parameters<typeof add>) {
    routes.push({ method: args[0], path: args[1], access: args[2] });
    return add.apply(this, args);
  });
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea');
  const klass = nass.klass('files', 'Documenti', { [bea.id]: 'va**' });
  const admin = routes.filter((route) => route.path.startsWith('/admin/'));
  assert.ok(admin.length >= 19, `trovate ${admin.length}`);
  const before = [count(nass, 'users'), count(nass, 'classes'), count(nass, 'grants'), count(nass, 'activity')];
  for (const { method, path, access } of admin) {
    assert.equal(access, 'admin', path);
    for (const id of [ada.id, bea.id, klass, newId(), 'boh']) {
      const target = path.replace(':id', id);
      const refused = await bea.send(method, target, method === 'GET' ? undefined : {});
      assert.deepEqual([refused.status, refused.body?.error?.message], [403, 'Serve un amministratore.'], `${method} ${target}`);
      assert.equal((await nass.stranger().send(method, target, method === 'GET' ? undefined : {})).status, 401, `${method} ${target}`);
      // I dischi non stanno nel database: di un id che non c'è più parla admin-disks.test.ts.
      if (!path.includes(':id') || path.startsWith('/admin/disks/')) break;
      // Per chi amministra un id che non esiste è 404 (o 422, se prima manca qualcosa nella richiesta): mai un errore del server.
      const answer = await ada.send(method, path.replace(':id', newId()), method === 'GET' ? undefined : { grants: [], transfer_to: bea.id });
      assert.equal(answer.status, 404, `${method} ${path}`);
    }
  }
  assert.deepEqual([count(nass, 'users'), count(nass, 'classes'), count(nass, 'grants'), count(nass, 'activity')], before);
});

test('chi perde il ruolo mentre arriva la richiesta non cambia più nulla', async (t) => {
  const nass = await startNass(t);
  nass.user('ada', { role: 'admin' });
  const olga = nass.user('olga', { role: 'admin' });
  const bea = nass.user('bea');
  const klass = nass.klass('files', 'Documenti');
  const pending = [
    await slow(olga, 'POST', '/admin/users', { username: 'spia', display_name: 'Spia', role: 'admin' }),
    await slow(olga, 'PATCH', `/admin/users/${bea.id}`, { role: 'admin' }),
    await slow(olga, 'PUT', `/admin/users/${bea.id}/grants`, { grants: [{ class_id: klass, ...COLLABORATE }] }),
    await slow(olga, 'PUT', `/admin/classes/${klass}/grants`, { grants: [{ user_id: bea.id, ...COLLABORATE }] }),
    await slow(olga, 'PATCH', `/admin/classes/${klass}`, { name: 'Altro' }),
    await slow(olga, 'POST', '/admin/classes', { area: 'files', name: 'Nuova', color: '#000000', icon: 'box' }),
    await slow(olga, 'PUT', '/admin/classes/order', { area: 'files', ids: [klass] }),
    await slow(olga, 'PATCH', '/admin/settings', { server_name: 'Mio' }),
    await slow(olga, 'DELETE', `/admin/users/${bea.id}`, { transfer_to: olga.id }),
  ];
  nass.ctx.db.run("UPDATE users SET role = 'member' WHERE id = ?", olga.id);
  for (const finish of pending) assert.deepEqual(code(await finish()), [403, 'forbidden']);
  assert.deepEqual([count(nass, 'users'), count(nass, 'classes'), count(nass, 'grants'), count(nass, 'activity')], [3, 1, 0, 0]);
  assert.equal(nass.ctx.settings.get('server_name'), 'Mind');
});

// ---------------------------------------------------------------- Creazione

test('nuova persona: valori predefiniti, invito e permessi iniziali delle classi', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea');
  const make = (name: string, default_grant: object | null = null): Promise<any> =>
    ada.ok(201, 'POST', '/admin/classes', { area: 'files', name, color: '#2E7DD1', icon: 'box', default_grant });
  const open = await make('Aperta', COLLABORATE);
  await make('Chiusa');
  const listeners = [await ada.live(), await bea.live()] as const;

  const { user, invite } = await ada.ok(201, 'POST', '/admin/users', { username: ' Ciro.Blu ', display_name: '  Ciro\t Blu ' });
  assert.deepEqual(without(user, 'id', 'created_at', 'invite_expires_at'), {
    username: 'ciro.blu', display_name: 'Ciro Blu', color: '#2E7DD1', role: 'member', active: true, can: { music: true, shared_playlists: true },
    quota_bytes: null, used_bytes: 0, grants: [{ class_id: open.id, ...COLLABORATE }], last_seen_at: null, has_password: false, session_count: 0,
  });
  assert.ok(invite.code && user.invite_expires_at === invite.expires_at);
  assert.deepEqual((await listeners[0].next()).topics, ['users', 'classes'], 'chi amministra la trova anche tra i permessi delle classi');
  assert.deepEqual((await listeners[1].next()).topics, ['users']);
  for (const listener of listeners) listener.close();
  assert.deepEqual(log(nass, 'user.create'), [{ user_id: ada.id, target_id: user.id, target_name: 'Ciro Blu', detail: { role: 'member' } }]);

  const ready = await ada.ok(201, 'POST', '/admin/users', {
    username: 'dina', display_name: 'Dina', color: '#abcdef', role: 'admin', can: { music: false }, quota_bytes: 0, password: 'password-di-dina',
  });
  assert.equal(ready.invite, null);
  const { color, role, can, quota_bytes, has_password } = ready.user;
  assert.deepEqual([color, role, can, quota_bytes, has_password], ['#ABCDEF', 'admin', { music: false, shared_playlists: true }, 0, true]);
  connected(nass, await nass.stranger().post('/auth/login', { username: 'dina', password: 'password-di-dina', device: DEVICE }));
});

test('nuova persona: permessi copiati da un\'altra, scelti a mano, o tutti e due', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea');
  const [doc, fat, stu] = [nass.klass('files', 'Documenti', { [bea.id]: 'va*o' }), nass.klass('files', 'Fatture', { [bea.id]: 'v---' }), nass.klass('calendar', 'Studio')];
  const grantsOf = async (extra: object): Promise<Record<string, any>> => {
    const { user } = await ada.ok(201, 'POST', '/admin/users', { username: `u${newId().slice(-12)}`, display_name: 'X', ...extra });
    return Object.fromEntries(user.grants.map(({ class_id, ...grant }: any) => [class_id, grant]));
  };
  const copied = { [doc]: { view: true, add: true, edit: 'all', delete: 'own' }, [fat]: { ...NOTHING, view: true } };
  assert.deepEqual(await grantsOf({ copy_grants_from: bea.id }), copied);
  const byHand = [{ class_id: stu, view: true }, { class_id: doc, view: false, add: true, edit: 'all', delete: 'all' }];
  assert.deepEqual(await grantsOf({ grants: byHand }), { [stu]: { ...NOTHING, view: true } });
  assert.deepEqual(await grantsOf({ grants: [] }), {});
  const onTop = [{ class_id: fat, view: false }, { class_id: stu, ...COLLABORATE }];
  assert.deepEqual(await grantsOf({ copy_grants_from: bea.id, grants: onTop }), { [doc]: copied[doc], [stu]: COLLABORATE });
  assert.deepEqual(await grantsOf({ copy_grants_from: null, grants: null, color: null, role: null, can: null, password: null }), {}, 'null vale come assente');

  const refuse = async (extra: object): Promise<string[]> => {
    const reply = await ada.post('/admin/users', { username: 'rifiutato', display_name: 'X', ...extra });
    assert.deepEqual(code(reply), [422, 'validation']);
    return fields(reply);
  };
  assert.deepEqual(await refuse({ copy_grants_from: newId() }), ['copy_grants_from']);
  assert.deepEqual(await refuse({ grants: [{ class_id: newId(), view: true }] }), ['grants']);
  assert.deepEqual(await refuse({ grants: [{ class_id: doc, view: true }, { class_id: doc, view: false }] }), ['grants.class_id']);
  assert.deepEqual(await refuse({ grants: [{ class_id: doc, view: true, edit: 'tutti' }] }), ['grants.edit']);
  assert.deepEqual(await refuse({ grants: { [doc]: true } }), ['grants']);
  assert.equal(nass.ctx.db.get("SELECT 1 FROM users WHERE username = 'rifiutato'"), undefined);
});

test('nome utente e nome: che cosa si accetta e che cosa no', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const make = (username: unknown, display_name: unknown = 'Prova'): Promise<Reply> => ada.post('/admin/users', { username, display_name });
  for (const good of ['ab', 'a'.repeat(32), 'x.y_z-0', '..', 'CON', ' spazi.ai.lati ', '07']) assert.equal((await make(good)).status, 201, good);
  for (const bad of ['', 'a', 'a'.repeat(33), 'due parole', 'è', 'ﬁ', '😀😀', 'a/b', 'a@b', 'a\u200bb', "a'; DROP TABLE users;--", 7, null, ['ab'], {}]) {
    const reply = await make(bad);
    assert.deepEqual([code(reply), fields(reply)], [[422, 'validation'], ['username']], String(bad));
  }
  for (const taken of ['ada', 'ADA', ' Ada ', 'con', 'X.Y_Z-0']) assert.deepEqual(code(await make(taken)), [409, 'name_taken'], taken);

  const named = async (display_name: string): Promise<string> =>
    (await ada.ok(201, 'POST', '/admin/users', { username: `n${newId().slice(-10)}`, display_name })).user.display_name;
  assert.equal(await named('👨‍👩‍👧 Famiglia'), '👨‍👩‍👧 Famiglia');
  assert.equal(await named('مريم'), 'مريم');
  assert.equal(await named('e\u0301lena'), 'élena');
  assert.equal(await named('Mario\u202e\u2066 Rossi\u0000\u0007'), 'Mario Rossi');
  assert.equal(await named('x'.repeat(60)), 'x'.repeat(60));
  assert.equal(await named('<b>"Bob"</b> & co'), '<b>"Bob"</b> & co');
  for (const bad of ['', '   ', '\u200b\u2060', '\u200d', 'x'.repeat(61), 5, null, true]) {
    assert.deepEqual(fields(await make('valido', bad)), ['display_name'], JSON.stringify(bad));
  }
  const all = await ada.post('/admin/users', {
    username: 1, display_name: 1, color: 'rosso', role: 'capo', can: { music: 'sì' }, quota_bytes: 1.5, password: 'corta', copy_grants_from: 'x', grants: 3,
  });
  assert.deepEqual(fields(all), ['can.music', 'color', 'copy_grants_from', 'display_name', 'grants', 'password', 'quota_bytes', 'role', 'username']);
  for (const quota_bytes of [-1, 2 ** 53, '5']) {
    assert.deepEqual(fields(await ada.post('/admin/users', { username: 'valido', display_name: 'X', quota_bytes })), ['quota_bytes']);
  }
});

test('due persone create insieme con lo stesso nome utente: una sola riesce', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const body = { username: 'gemello', display_name: 'Gemello', password: 'password-lunga' };
  const replies = await Promise.all([body, body, { ...body, username: 'GEMELLO' }].map((b) => ada.post('/admin/users', b)));
  assert.deepEqual(replies.map((r) => r.status).sort(), [201, 409, 409]);
});

test('colore: se manca si sceglie il meno usato', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const colors: string[] = [];
  for (let i = 0; i < 12; i++) colors.push((await ada.ok(201, 'POST', '/admin/users', { username: `utente${i}`, display_name: 'X' })).user.color);
  assert.equal(new Set(colors.slice(0, 11)).size, 11);
  assert.ok(!colors.slice(0, 11).includes('#0B6B74'), 'quello di Ada torna solo quando gli altri sono finiti');
  assert.equal(colors[11], '#0B6B74');
});

// ---------------------------------------------------------------- Modifica

test('modificare una persona: cambia solo ciò che si manda, e lo sa solo chi deve', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea', { quota: 5000 });
  const ciro = nass.user('ciro');
  const patch = (body: object): Promise<any> => ada.ok(200, 'PATCH', `/admin/users/${bea.id}`, body);
  const [admin, mine, other] = [await nass.login(ada.id).live(), await bea.live(), await ciro.live()];
  const told = async (): Promise<string[][][]> => [await heard(nass, admin), await heard(nass, mine), await heard(nass, other)];

  const renamed = await patch({ display_name: 'Beatrice', username: ' BEATRICE ' });
  assert.deepEqual([renamed.display_name, renamed.username, renamed.quota_bytes, renamed.color], ['Beatrice', 'beatrice', 5000, '#0B6B74']);
  assert.deepEqual(await told(), [[['users']], [['me', 'users']], [['users']]]);
  assert.deepEqual([(await patch({ quota_bytes: null })).quota_bytes, (await patch({ can: { music: false } })).can], [null, { music: false, shared_playlists: true }]);
  assert.deepEqual(await told(), [[['users'], ['users']], [['me'], ['me']], []], 'spazio e capacità non interessano gli altri');
  await patch({});
  await patch({ display_name: 'Beatrice', can: { music: false }, quota_bytes: null, active: true, role: 'member', ignoto: 1 });
  assert.deepEqual(await told(), [[], [], []], 'senza cambiamenti nessun segnale');
  assert.equal(log(nass, 'user.update').length, 3);
  assert.deepEqual(resets(nass), []);

  assert.deepEqual(code(await ada.patch(`/admin/users/${bea.id}`, { username: 'Ciro' })), [409, 'name_taken']);
  const wrong = { username: '', display_name: null, color: '#12', role: null, active: 1, can: { shared_playlists: null }, quota_bytes: 'x' };
  assert.deepEqual(fields(await ada.patch(`/admin/users/${bea.id}`, wrong)), ['active', 'can.shared_playlists', 'color', 'display_name', 'quota_bytes', 'role', 'username']);
  assert.deepEqual(code(await ada.patch(`/admin/users/${newId()}`, { display_name: 'X' })), [404, 'not_found']);

  const promoted = await patch({ role: 'admin' });
  assert.equal(promoted.role, 'admin');
  assert.deepEqual(resets(nass), [bea.id], 'solo lei deve rileggere l\'archivio');
  const signals = await told();
  assert.deepEqual(signals.map((topics) => [...new Set(topics.flat())].sort()), [['users'], ['calendar', 'expenses', 'files', 'folders', 'me', 'users'], ['users']]);
  await bea.ok(200, 'GET', '/admin/users');
  await patch({ role: 'member' });
  assert.deepEqual(code(await bea.get('/admin/users')), [403, 'forbidden'], 'vale dalla richiesta successiva');
  for (const listener of [admin, mine, other]) listener.close();
});

test('disattivare: le sessioni si chiudono subito e gli altri lo sanno; riattivare rende tutto com\'era', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea', { passwordHash: await hashPassword('password-di-bea') });
  const ciro = nass.user('ciro');
  const klass = nass.klass('files', 'Documenti', { [bea.id]: 'vaoo' });
  const file = nass.file(bea.id, 'a.txt', [klass]);
  const [phone, tablet, other] = [await bea.live(), await nass.login(bea.id).live(), await ciro.live()];
  const saved = await ada.ok(200, 'PATCH', `/admin/users/${bea.id}`, { active: false });
  assert.deepEqual([saved.active, saved.session_count, saved.has_password], [false, 0, true]);
  await hangsUp(phone);
  await hangsUp(tablet);
  assert.deepEqual((await other.next()).topics, ['users']);
  other.close();
  assert.deepEqual(code(await bea.get('/bootstrap')), [401, 'unauthorized']);
  const back = await ada.ok(200, 'PATCH', `/admin/users/${bea.id}`, { active: true });
  assert.deepEqual(back.grants, [{ class_id: klass, ...COLLABORATE }]);
  assert.equal(nass.ctx.db.get('SELECT owner_id FROM files WHERE id = ?', file)!['owner_id'], bea.id);
  connected(nass, await nass.stranger().post('/auth/login', { username: 'bea', password: 'password-di-bea', device: DEVICE }));
});

test('scollegare i dispositivi di una persona non tocca quelli degli altri', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea');
  const ciro = nass.user('ciro');
  const live = await nass.login(bea.id).live();
  await ada.ok(204, 'DELETE', `/admin/users/${bea.id}/sessions`);
  await hangsUp(live);
  assert.equal((await bea.get('/bootstrap')).status, 401);
  assert.equal((await ciro.get('/bootstrap')).status, 200);
  // Anche i propri, tutti: chi ha perso il telefono e lo fa dal pannello si aspetta questo.
  const mine = await ada.live();
  await ada.ok(204, 'DELETE', `/admin/users/${ada.id}/sessions`);
  await hangsUp(mine);
  assert.equal((await ada.get('/bootstrap')).status, 401);
});

// ---------------------------------------------------------------- Resta sempre un amministratore

test('l\'ultimo amministratore non può togliersi il ruolo né disattivarsi, e chi non è mai entrato non conta', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const { user: olga } = await ada.ok(201, 'POST', '/admin/users', { username: 'olga', display_name: 'Olga', role: 'admin' });
  for (const body of [{ role: 'member' }, { active: false }, { role: 'member', active: false, display_name: 'X' }]) {
    assert.deepEqual(code(await ada.patch(`/admin/users/${ada.id}`, body)), [409, 'last_admin']);
  }
  const me = (await ada.ok(200, 'GET', '/bootstrap')).me;
  assert.deepEqual([me.role, me.display_name], ['admin', 'Ada']);
  assert.equal(log(nass, 'user.update').length, 0);
  nass.ctx.db.run("UPDATE users SET password_hash = 'x', active = 0 WHERE id = ?", olga.id);
  assert.deepEqual(code(await ada.patch(`/admin/users/${ada.id}`, { role: 'member' })), [409, 'last_admin'], 'nemmeno chi è disattivato');
  nass.ctx.db.run('UPDATE users SET active = 1 WHERE id = ?', olga.id);
  assert.equal((await ada.ok(200, 'PATCH', `/admin/users/${ada.id}`, { role: 'member' })).role, 'member');
  assert.equal((await ada.get('/admin/users')).status, 403);
});

test('due amministratori si tolgono il ruolo (o l\'accesso) a vicenda nello stesso momento: uno resta', async (t) => {
  for (const change of [{ role: 'member' }, { active: false }]) {
    const nass = await startNass(t);
    const ada = nass.user('ada', { role: 'admin' });
    const olga = nass.user('olga', { role: 'admin' });
    // Tutte e due le richieste hanno già passato il controllo del ruolo quando la prima viene eseguita.
    const pending = [await slow(ada, 'PATCH', `/admin/users/${olga.id}`, change), await slow(olga, 'PATCH', `/admin/users/${ada.id}`, change)];
    const replies = await Promise.all(pending.map((finish) => finish()));
    const refused = replies.find((reply) => reply.status !== 200)!;
    assert.equal(replies.filter((reply) => reply.status === 200).length, 1);
    // Chi è stato disattivato non ha più una sessione; chi ha perso solo il ruolo riceve la ragione vera.
    assert.deepEqual(code(refused), 'role' in change ? [409, 'last_admin'] : [401, 'unauthorized']);
    assert.equal(nass.ctx.db.get("SELECT count(*) AS n FROM users WHERE role = 'admin' AND active = 1")!['n'], 1);
  }
});

// ---------------------------------------------------------------- Permessi

test('chi vede almeno uno di tanti file, o lo ha nel cestino: la scorciatoia dà lo stesso risultato che guardarli tutti', async (t) => {
  const nass = await startNass(t);
  const people = Array.from({ length: 6 }, (_, i) => nass.user(`utente${i}`, { role: i ? 'member' : 'admin' }));
  // Numeri a caso ma sempre gli stessi, così un errore si può rivedere.
  let seed = 7;
  const random = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
  const classes = Array.from({ length: 5 }, (_, i) =>
    nass.klass('files', `Classe ${i}`, Object.fromEntries(people.filter(() => random(3) === 0).map((who) => [who.id, 'v---'])), i === 4 ? { scope: 'personal' } : {}));
  const files = Array.from({ length: 150 }, (_, i) => {
    const file = nass.file(people[random(6)]!.id, `f${i}`, classes.filter(() => random(4) === 0));
    if (random(4) === 0) nass.ctx.db.run('UPDATE files SET trashed_at = 1 WHERE id = ?', file);
    return file;
  });
  const inTheirTrash = (file: string): string[] => people.filter(({ id }, i) =>
    nass.ctx.db.get(`SELECT 1 FROM files f WHERE f.id = :file AND ${inTrash()}`, { ...viewer({ id, role: i ? 'member' : 'admin' }), file })).map(({ id }) => id);
  const sizes = [new Set<number>(), new Set<number>()];
  for (let round = 0; round < 60; round++) {
    const some = files.filter(() => random(1 + (round % 40)) === 0);
    const library = new Set([...audience(nass.ctx.db, some).values()].flatMap((users) => [...users]));
    const trash = new Set(some.flatMap(inTheirTrash));
    const found = watchers(nass.ctx, some);
    assert.deepEqual([found.library.sort(), found.trash.sort()], [[...library].sort(), [...trash].sort()]);
    [library, trash].forEach((users, i) => sizes[i]!.add(users.size));
  }
  assert.ok(sizes.every((found) => found.size >= 4), 'i casi provati sono davvero diversi tra loro');
});

test('permessi: cambiano solo le righe inviate, e rilegge da capo solo la persona interessata', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea');
  const dina = nass.user('dina');
  const doc = nass.klass('files', 'Documenti', { [bea.id]: 'v---', [dina.id]: 'vaoo' });
  const fat = nass.klass('files', 'Fatture', { [bea.id]: 'va**' });
  const stu = nass.klass('calendar', 'Studio', { [bea.id]: 'vaoo' });
  const [admin, mine, other] = [await nass.login(ada.id).live(), await bea.live(), await dina.live()];
  const told = async (): Promise<string[][][]> =>
    [await heard(nass, admin), await heard(nass, mine), await heard(nass, other)].map((signals) => signals.map((topics) => topics.toSorted()));
  const put = (grants: object[]): Promise<any> => ada.ok(200, 'PUT', `/admin/users/${bea.id}/grants`, { grants });
  const byClass = (user: any): Record<string, object> => Object.fromEntries(user.grants.map(({ class_id, ...grant }: any) => [class_id, grant]));

  const saved = byClass(await put([{ class_id: doc, view: true, add: true, edit: 'own', delete: 'none' }]));
  assert.deepEqual(saved, {
    [doc]: { view: true, add: true, edit: 'own', delete: 'none' }, [fat]: { view: true, add: true, edit: 'all', delete: 'all' }, [stu]: COLLABORATE,
  });
  assert.deepEqual(resets(nass), [bea.id]);
  assert.deepEqual(await told(), [[['classes', 'users']], [['files', 'folders', 'me']], []]);

  // Senza "vede" non resta nulla, nemmeno se la riga dice altro.
  assert.deepEqual(Object.keys(byClass(await put([{ class_id: fat, view: false, add: true, edit: 'all', delete: 'all' }]))).sort(), [doc, stu].sort());
  assert.deepEqual(resets(nass), [bea.id, bea.id]);
  await told();

  // Il calendario si rilegge e basta: l'elenco dei file sul telefono resta valido.
  await put([{ class_id: stu, view: true, add: true, edit: 'all', delete: 'own' }]);
  assert.deepEqual(resets(nass).length, 2);
  assert.deepEqual(await told(), [[['classes', 'users']], [['calendar', 'me']], []]);

  const written = nass.ctx.db.get('SELECT total_changes() AS n')!['n'];
  await put([{ class_id: stu, view: true, add: true, edit: 'all', delete: 'own' }, { class_id: fat, view: false }]);
  await put([]);
  assert.equal(nass.ctx.db.get('SELECT total_changes() AS n')!['n'], written, 'ciò che è già così non si riscrive');
  assert.deepEqual(await told(), [[], [], []]);
  assert.deepEqual(log(nass, 'user.grants').map((row) => [row['target_name'], row['detail']]), [['Bea', { classes: 1 }], ['Bea', { classes: 1 }], ['Bea', { classes: 1 }]]);

  // Una classe che non esiste più ferma tutto: niente a metà.
  const half = await ada.put(`/admin/users/${bea.id}/grants`, { grants: [{ class_id: doc, view: false }, { class_id: newId(), view: true }] });
  assert.deepEqual([code(half), fields(half)], [[422, 'validation'], ['grants']]);
  assert.equal(nass.ctx.db.get('SELECT can_view FROM grants WHERE user_id = ? AND class_id = ?', bea.id, doc)!['can_view'], 1);
  for (const [body, field] of [
    [{}, 'grants'], [{ grants: null }, 'grants'], [{ grants: ['x'] }, 'grants'], [{ grants: [{ view: true }] }, 'grants.class_id'],
    [{ grants: [{ class_id: doc }] }, 'grants.view'], [{ grants: [{ class_id: doc, view: 1 }] }, 'grants.view'],
  ] as const) {
    assert.deepEqual(fields(await ada.put(`/admin/users/${bea.id}/grants`, body)), [field], JSON.stringify(body));
  }
  for (const listener of [admin, mine, other]) listener.close();
});

test('permessi di chi amministra: si conservano per quando smetterà, ma adesso non cambiano nulla', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const olga = nass.user('olga', { role: 'admin' });
  const doc = nass.klass('files', 'Documenti');
  const live = await olga.live();
  const saved = await ada.ok(200, 'PUT', `/admin/users/${olga.id}/grants`, { grants: [{ class_id: doc, view: true }] });
  assert.deepEqual(saved.grants, [{ class_id: doc, ...NOTHING, view: true }]);
  assert.deepEqual(resets(nass), []);
  assert.deepEqual(await heard(nass, live), [['users', 'classes']]);
  live.close();
  await ada.ok(200, 'PATCH', `/admin/users/${olga.id}`, { role: 'member' });
  assert.deepEqual((await olga.ok(200, 'GET', '/bootstrap')).classes.map((c: any) => c.grant), [{ ...NOTHING, view: true }]);
});
