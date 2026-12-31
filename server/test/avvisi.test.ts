import { strict as assert } from 'node:assert';
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { createServer, type IncomingHttpHeaders } from 'node:http2';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { purgeNotices, uploadWords, type NoticeJson, type SentNoticeJson } from '../src/notices/model.ts';
import { TIMES as PUSH } from '../src/notices/push.ts';
import { TIMES as NEWS } from '../src/notices/uploads.ts';
import { startNass, type Client, type Nass } from './help.ts';
import { refused } from './upload-help.ts';

PUSH.retries = [20, 40];
PUSH.doubt = 0;
// Abbastanza perché anche un computer occupato carichi il file dopo prima che si dica di quello prima.
[NEWS.quiet, NEWS.atMost] = [300, 3_000];

const mine = async (client: Client): Promise<NoticeJson[]> => (await client.ok(200, 'GET', '/notices')).items;
const sent = async (client: Client): Promise<SentNoticeJson[]> => (await client.ok(200, 'GET', '/admin/notices')).items;
const choices = async (client: Client): Promise<{ uploads: boolean; push: boolean }> => (await client.ok(200, 'GET', '/bootstrap')).me.notifications;

async function until<T>(look: () => T | Promise<T>, what: string): Promise<NonNullable<T>> {
  for (let i = 0; i < 200; i++) {
    const found = await look();
    if (found) return found;
    await sleep(10);
  }
  throw new Error(`Non è successo: ${what}`);
}

// Ada amministra; Bea e Ciro ricevono; Dora non c'entra.
const people = (nass: Nass) => ({ ada: nass.user('ada', { role: 'admin' }), bea: nass.user('bea'), ciro: nass.user('ciro'), dora: nass.user('dora') });

test('un avviso arriva a chi è stato scelto, si vede chi lo ha letto, e si può ritirare', async (t) => {
  const nass = await startNass(t);
  const { ada, bea, ciro, dora } = people(nass);
  const [beaLive, doraLive] = [await bea.live(), await dora.live()];

  const made = await ada.ok<SentNoticeJson>(201, 'POST', '/admin/notices', { text: '  Domani il server resta spento \r\n\r\n\r\n\r\ndalle 8  alle 9. ', user_ids: [bea.id, ciro.id], urgent: true });
  assert.deepEqual([made.text, made.urgent, made.to_all, made.sender_id], ['Domani il server resta spento\n\ndalle 8 alle 9.', true, false, ada.id]);
  assert.deepEqual(new Set(made.recipients.map((one) => one.user_id)), new Set([bea.id, ciro.id]));
  assert.deepEqual((await beaLive.next()).topics, ['notices']);
  assert.deepEqual(await doraLive.drain(), []);

  const [notice] = await mine(bea);
  assert.deepEqual(notice, { id: made.id, kind: 'notice', sender_id: ada.id, title: 'Avviso da Ada', body: made.text, urgent: true, created_at: made.created_at, read_at: null, file_id: null });
  assert.deepEqual([await mine(dora), await mine(ada)], [[], []]);

  await bea.ok(204, 'POST', '/notices/read', { ids: [made.id] });
  await dora.ok(204, 'POST', '/notices/read', { ids: [made.id] });
  assert.ok((await mine(bea))[0]!.read_at);
  const readers = (await sent(ada))[0]!.recipients.filter((one) => one.read_at !== null).map((one) => one.user_id);
  assert.deepEqual(readers, [bea.id]);

  const all = await ada.ok<SentNoticeJson>(201, 'POST', '/admin/notices', { text: 'Buone feste', user_ids: null });
  assert.deepEqual([all.to_all, all.urgent, all.recipients.length], [true, false, 4]);
  assert.deepEqual((await mine(bea)).map((one) => one.body), ['Buone feste', made.text]);

  await ada.ok(204, 'DELETE', `/admin/notices/${made.id}`);
  refused(await ada.delete(`/admin/notices/${made.id}`), 404, 'not_found');
  assert.deepEqual([(await mine(bea)).length, (await sent(ada)).length], [1, 1]);
  const log = (await ada.ok(200, 'GET', '/admin/activity?limit=10')).items as { action: string; detail: object }[];
  assert.deepEqual(log.map((row) => row.action), ['notice.withdraw', 'notice.send', 'notice.send']);
  assert.ok(!JSON.stringify(log).includes('Buone feste'), 'nel registro non c\'è il testo');
});

test('gli avvisi li manda solo chi amministra, con un testo e a persone che ci sono', async (t) => {
  const nass = await startNass(t);
  const { ada, bea } = people(nass);
  refused(await bea.post('/admin/notices', { text: 'Ciao', user_ids: null }), 403, 'forbidden');
  refused(await bea.get('/admin/notices'), 403, 'forbidden');
  refused(await bea.get('/admin/push'), 403, 'forbidden');
  for (const wrong of [{ text: ' \n ', user_ids: null }, { text: 'x'.repeat(501), user_ids: null }, { text: 'Ciao' }, { text: 'Ciao', user_ids: [] }, { text: 'Ciao', user_ids: ['01h00000000000000000000000'] }]) {
    refused(await ada.post('/admin/notices', wrong), 422, 'validation');
  }
  await ada.ok(200, 'PATCH', `/admin/users/${bea.id}`, { active: false });
  refused(await ada.post('/admin/notices', { text: 'Ciao', user_ids: [bea.id] }), 422, 'validation');
  assert.equal((await ada.ok(201, 'POST', '/admin/notices', { text: 'A tutti', user_ids: null })).recipients.length, 3, 'chi è disattivato non conta');
});

test('chi lo ha chiesto sa dei file che arrivano: solo quelli che vede, e insieme se arrivano insieme', async (t) => {
  const nass = await startNass(t);
  const { ada, bea, ciro, dora } = people(nass);
  const plans = nass.klass('files', 'Progetti', { [bea.id]: 'vaoo', [ciro.id]: 'v---' });
  const bills = nass.klass('files', 'Fatture', { [bea.id]: 'vaoo' });
  const own = nass.klass('files', 'Mie', { [bea.id]: 'vaoo', [ciro.id]: 'vaoo' }, { scope: 'personal' });
  assert.deepEqual(await choices(ciro), { uploads: false, push: false }, 'all\'inizio nessuno è avvisato');
  for (const client of [ada, bea, ciro, dora]) assert.deepEqual(await client.ok(200, 'PUT', '/me/notifications', { uploads: true }), { uploads: true, push: false });
  assert.equal((await choices(ciro)).uploads, true);

  const one = await bea.upload('Pianta.pdf', 'uno', { class_ids: [plans] });
  const news = await until(async () => (await mine(ciro))[0], 'la notizia per Ciro');
  assert.deepEqual([news.kind, news.title, news.body, news.sender_id, news.file_id, news.urgent], ['upload', 'Bea ha caricato un file', 'Pianta.pdf', bea.id, one.id, false]);
  assert.deepEqual([(await mine(ada)).length, (await mine(bea)).length, (await mine(dora)).length], [1, 0, 0]);
  assert.deepEqual(await sent(ada), [], 'tra quelli mandati ci sono solo gli avvisi');

  // Cinque insieme: Ciro ne vede tre, chi amministra quattro; quello privato non lo sa nessuno.
  for (const [name, klass] of [['A.pdf', plans], ['B.pdf', bills], ['C.pdf', plans], ['Diario.txt', own], ['D.pdf', plans]] as const) await bea.upload(name, name, { class_ids: [klass] });
  await until(async () => (await mine(ciro)).length === 2, 'la seconda notizia');
  assert.deepEqual((await mine(ciro))[0]!.body, 'A.pdf, C.pdf e D.pdf');
  const [many] = await mine(ada);
  assert.deepEqual([many!.title, many!.body, many!.file_id], ['Bea ha caricato 4 file', 'A.pdf, B.pdf, C.pdf e un altro', null]);

  // Un file che Ciro non vede più: resta la notizia, non il nome.
  await ada.ok(200, 'PATCH', `/files/${one.id}`, { class_ids: [bills], rev: one.rev });
  const [, old] = await mine(ciro);
  assert.deepEqual([old!.body, old!.file_id], ['Non è più tra i tuoi file.', null]);

  await ciro.ok(200, 'PUT', '/me/notifications', { uploads: false });
  await bea.upload('E.pdf', 'e', { class_ids: [plans] });
  await until(async () => (await mine(ada)).length === 3, 'la terza per chi amministra');
  assert.equal((await mine(ciro)).length, 2);
});

test('le parole di una notizia', () => {
  assert.deepEqual(uploadWords('Anna', 1, ['x'.repeat(200)]).body.length, 80);
  assert.deepEqual(uploadWords('Anna', 12, ['a', 'b', 'c', 'd']), { title: 'Anna ha caricato 12 file', body: 'a, b, c e altri 9' });
  assert.deepEqual(uploadWords('Anna', 2, []).body, 'Non sono più tra i tuoi file.');
});

// ---------------------------------------------------------------- Apple

interface Delivery {
  token: string;
  headers: IncomingHttpHeaders;
  payload: any;
}
/** Un finto servizio di Apple: segna ciò che riceve e risponde ciò che gli si dice. */
async function apple(t: TestContext, answer: (token: string) => [status: number, reason?: string] = () => [200]) {
  const deliveries: Delivery[] = [];
  const server = createServer();
  server.on('stream', (stream, headers) => {
    let text = '';
    stream.setEncoding('utf8');
    stream.on('data', (piece: string) => (text += piece));
    stream.on('end', () => {
      const token = String(headers[':path']).replace('/3/device/', '');
      // Quello di zeri serve a provare la chiave: Apple non lo conosce mai.
      const [status, reason] = /^0+$/.test(token) && answer(token)[0] === 200 ? [400, 'BadDeviceToken'] : answer(token);
      if (!/^0+$/.test(token)) deliveries.push({ token, headers, payload: JSON.parse(text) });
      stream.respond({ ':status': status, 'content-type': 'application/json' });
      stream.end(reason ? JSON.stringify({ reason }) : '');
    });
  });
  const sessions = new Set<{ destroy: () => void }>();
  server.on('session', (session) => sessions.add(session));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const session of sessions) session.destroy();
    server.close();
  });
  return { deliveries, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
const KEY = { key_id: 'ABCDE12345', key: PEM };
const phone = (token: string, more: object = {}) => ({ token: token.repeat(64), topic: 'it.esempio.mind', team: 'TEAM123456', sandbox: false, ...more });

test('con la chiave di Apple l\'avviso va all\'iPhone, firmato e completo', async (t) => {
  const { deliveries, url } = await apple(t);
  const nass = await startNass(t, { config: { pushUrl: url } });
  const { ada, bea, ciro } = people(nass);
  assert.deepEqual(await ada.ok(200, 'GET', '/admin/push'), { state: 'off', key_id: null, devices: 0, reason: null });
  refused(await ada.put('/admin/push', { key_id: 'ABCDE12345', key: 'ciao' }), 422, 'validation');
  const { privateKey: other } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  refused(await ada.put('/admin/push', { ...KEY, key: other.export({ type: 'pkcs8', format: 'pem' }) }), 422, 'validation');
  refused(await ada.put('/admin/push', { ...KEY, key_id: 'corta' }), 422, 'validation');
  refused(await bea.put('/admin/push', KEY), 403, 'forbidden');
  const saved = await ada.put('/admin/push', KEY);
  assert.deepEqual([saved.status, saved.body], [200, { state: 'waiting', key_id: 'ABCDE12345', devices: 0, reason: null }]);

  assert.deepEqual(await bea.ok(200, 'PUT', '/me/push', phone('a')), { uploads: false, push: true });
  assert.deepEqual([(await choices(bea)).push, (await choices(ciro)).push], [true, false]);
  assert.deepEqual(await ada.ok(200, 'GET', '/admin/push'), { state: 'ready', key_id: 'ABCDE12345', devices: 1, reason: null });
  refused(await bea.put('/me/push', phone('z')), 422, 'validation');

  const { id } = await ada.ok(201, 'POST', '/admin/notices', { text: 'Ciao\na tutti 👋', user_ids: [bea.id, ciro.id], urgent: true });
  const [push] = await until(() => (deliveries.length ? deliveries : null), 'la consegna');
  assert.equal(push!.token, 'a'.repeat(64));
  assert.deepEqual(push!.payload, {
    aps: { alert: { title: 'Avviso da Ada', body: 'Ciao\na tutti 👋' }, sound: 'default', 'interruption-level': 'time-sensitive', 'thread-id': 'avvisi' }, link: `nass://notice/${id}`,
  });
  const { headers } = push!;
  assert.deepEqual([headers['apns-topic'], headers['apns-push-type'], headers['apns-priority'], headers['apns-collapse-id']], ['it.esempio.mind', 'alert', '10', id]);
  const [head, claims, signature] = String(headers['authorization']).replace('bearer ', '').split('.') as [string, string, string];
  const read = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString());
  assert.deepEqual([read(head), read(claims).iss], [{ alg: 'ES256', kid: 'ABCDE12345' }, 'TEAM123456']);
  assert.ok(Math.abs(read(claims).iat - Date.now() / 1000) < 60);
  assert.ok(verify('sha256', Buffer.from(`${head}.${claims}`), { key: createPublicKey(publicKey.export({ type: 'spki', format: 'pem' })), dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));

  // La chiave non si può più rileggere, da nessuna parte.
  const secret = PEM.split('\n')[1]!;
  for (const path of ['/admin/push', '/admin/settings', '/admin/activity', '/bootstrap', '/admin/stats']) assert.ok(!JSON.stringify(await ada.ok(200, 'GET', path)).includes(secret), path);

  // Senza, i telefoni tornano ad arrangiarsi: lo vengono a sapere.
  const live = await bea.live();
  await ada.ok(204, 'DELETE', '/admin/push');
  assert.deepEqual((await live.next()).topics, ['me']);
  assert.equal((await choices(bea)).push, false);
});

test('una notizia di un file apre il file, e il telefono segue chi lo usa', async (t) => {
  const { deliveries, url } = await apple(t);
  const nass = await startNass(t, { config: { pushUrl: url } });
  const { ada, bea, ciro } = people(nass);
  const plans = nass.klass('files', 'Progetti', { [bea.id]: 'vaoo', [ciro.id]: 'v---' });
  await ada.ok(200, 'PUT', '/admin/push', KEY);
  await ciro.ok(200, 'PUT', '/me/notifications', { uploads: true });
  await ciro.ok(200, 'PUT', '/me/push', phone('b', { sandbox: true }));
  const file = await bea.upload('Pianta.pdf', 'uno', { class_ids: [plans] });
  const [push] = await until(() => (deliveries.length ? deliveries : null), 'la consegna');
  assert.deepEqual([push!.payload.link, push!.payload.aps['thread-id'], push!.payload.aps['interruption-level']], [`nass://file/${file.id}`, 'caricamenti', 'active']);

  // Sullo stesso iPhone entra Bea: gli avvisi di Ciro non ci vanno più, nemmeno se lui non è uscito.
  await bea.ok(200, 'PUT', '/me/push', phone('b', { sandbox: true }));
  await ada.ok(201, 'POST', '/admin/notices', { text: 'Per Ciro', user_ids: [ciro.id] });
  await ada.ok(201, 'POST', '/admin/notices', { text: 'Per Bea', user_ids: [bea.id] });
  await until(() => deliveries.length === 2, 'la seconda consegna');
  assert.equal(deliveries[1]!.payload.aps.alert.body, 'Per Bea');
  await bea.ok(204, 'POST', '/auth/logout');
  assert.equal(nass.ctx.db.get('SELECT count(*) AS n FROM push_devices')!['n'], 0, 'chi esce porta via anche il telefono');
});

test('se Apple non risponde si riprova; un indirizzo che non vale più si dimentica; una chiave rifiutata si dice', async (t) => {
  let [status, reason]: [number, string] = [503, 'ServiceUnavailable'];
  const { deliveries, url } = await apple(t, () => [status, reason]);
  const nass = await startNass(t, { config: { pushUrl: url, logLevel: 'silent' } });
  const { ada, bea } = people(nass);
  await ada.ok(200, 'PUT', '/admin/push', KEY);
  await bea.ok(200, 'PUT', '/me/push', phone('c'));
  assert.deepEqual(await ada.ok(200, 'GET', '/admin/push'), { state: 'unreachable', key_id: 'ABCDE12345', devices: 1, reason: 'ServiceUnavailable' });
  const send = (text: string) => ada.ok(201, 'POST', '/admin/notices', { text, user_ids: [bea.id] });
  await send('Uno');
  await until(() => deliveries.length === 1, 'il primo tentativo');
  [status, reason] = [200, ''];
  await until(() => deliveries.length === 2, 'il secondo tentativo');
  await sleep(80);
  assert.equal(deliveries.length, 2, 'arrivato: non si riprova più');

  // La chiave non va bene: il telefono viene avvisato, e torna a chiedere da sé.
  [status, reason] = [403, 'InvalidProviderToken'];
  const live = await bea.live();
  await send('Due');
  const topics = [...(await live.next()).topics, ...(await live.next()).topics].sort();
  assert.deepEqual(topics, ['me', 'notices']);
  assert.equal((await choices(bea)).push, false);
  assert.deepEqual(await ada.ok(200, 'GET', '/admin/push'), { state: 'refused', key_id: 'ABCDE12345', devices: 1, reason: 'InvalidProviderToken' });
  [status, reason] = [200, ''];
  assert.equal((await ada.ok(200, 'GET', '/admin/push')).state, 'ready', 'messa a posto: si richiede');
  assert.equal((await choices(bea)).push, true);

  [status, reason] = [410, 'Unregistered'];
  await send('Tre');
  await until(() => nass.ctx.db.get('SELECT count(*) AS n FROM push_devices')!['n'] === 0, 'telefono dimenticato');
  assert.equal((await choices(bea)).push, false);
});

test('senza rete, e con l\'ora corretta in ritardo', async (t) => {
  const nass = await startNass(t, { config: { pushUrl: 'http://127.0.0.1:9', logLevel: 'silent' } });
  const { ada, bea } = people(nass);
  await ada.ok(200, 'PUT', '/admin/push', KEY);
  await bea.ok(200, 'PUT', '/me/push', phone('d'));
  const { state, reason } = await ada.ok(200, 'GET', '/admin/push');
  assert.equal(state, 'unreachable');
  assert.match(String(reason), /ECONN|ERR_HTTP2/);
  await ada.ok(201, 'POST', '/admin/notices', { text: 'Arriva lo stesso nell\'elenco', user_ids: null });
  assert.equal((await mine(bea)).length, 1);

  let isLate = true;
  const { deliveries, url } = await apple(t, () => {
    const answer: [number, string?] = isLate ? [403, 'ExpiredProviderToken'] : [200];
    isLate = false;
    return answer;
  });
  const other = await startNass(t, { config: { pushUrl: url } });
  const [eva, ivo] = [other.user('eva', { role: 'admin' }), other.user('ivo')];
  await eva.ok(200, 'PUT', '/admin/push', KEY);
  await ivo.ok(200, 'PUT', '/me/push', phone('e'));
  await eva.ok(201, 'POST', '/admin/notices', { text: 'Ciao', user_ids: [ivo.id] });
  await until(() => deliveries.length === 2, 'rifirmata');
  assert.equal((await choices(ivo)).push, true);
});

test('gli avvisi vecchi spariscono da soli, e quelli di chi se n\'è andato restano senza nome', async (t) => {
  let now = Date.UTC(2026, 11, 31, 12);
  const nass = await startNass(t, { now: () => now });
  const { ada, bea, ciro } = people(nass);
  const eva = nass.user('eva', { role: 'admin' });
  await eva.ok(201, 'POST', '/admin/notices', { text: 'Da Eva', user_ids: [bea.id] });
  await ada.ok(201, 'POST', '/admin/notices', { text: 'Per Ciro', user_ids: [ciro.id] });
  await ada.ok(204, 'DELETE', `/admin/users/${eva.id}`, { transfer_to: ada.id });
  await ada.ok(204, 'DELETE', `/admin/users/${ciro.id}`, { transfer_to: ada.id });
  const [notice] = await mine(bea);
  assert.deepEqual([notice!.title, notice!.sender_id], ['Avviso', null]);
  assert.equal(purgeNotices(nass.ctx), 1, 'quello che non ha più nessuno');
  now += 91 * 86_400_000;
  assert.equal(purgeNotices(nass.ctx), 1);
  assert.deepEqual(await sent(ada), []);
});
