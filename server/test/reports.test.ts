import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { newId } from '../src/core/ids.ts';
import { startNass, type Client, type Reply } from './help.ts';

const code = (reply: Reply): [number, string | undefined] => [reply.status, reply.body?.error?.code];
const report = (client: Client, type: string, id: string, more: object = {}): Promise<Reply> => client.post('/reports', { type, id, reason: 'inappropriate', ...more });
const read = async (admin: Client, query = '?kind=report'): Promise<any[]> => (await admin.ok(200, 'GET', `/admin/activity${query}`)).items;
const line = ({ user_id, action, target_type, target_id, target_name, detail }: any) => [user_id, action, target_type, target_id, target_name, detail];

test('segnalare un file, un appuntamento e una playlist: lo legge solo chi amministra, e la cosa segnalata non cambia', async (t) => {
  const nass = await startNass(t);
  const [ada, bea, ciro] = [nass.user('ada', { role: 'admin' }), nass.user('bea'), nass.user('ciro')];
  const casa = nass.klass('files', 'Casa', { [bea.id]: 'vaoo', [ciro.id]: 'v---' });
  const insieme = nass.klass('calendar', 'Insieme', { [bea.id]: 'vaoo', [ciro.id]: 'v---' });
  const file = nass.file(bea.id, 'Festa.jpg', [casa]);
  const event = (await bea.ok(201, 'POST', '/calendar/events', { title: 'Cena', class_id: insieme, all_day: true, start_date: '2026-12-24', end_date: '2026-12-24', tz: 'Europe/Rome' })).id;
  const list = (await bea.ok(201, 'POST', '/playlists', { name: 'Mare', shared: true })).id;
  const before = (await ciro.get(`/files/${file}`)).body;
  const [heard, warned] = [await bea.live(), await ada.live()];

  assert.equal((await report(ciro, 'file', file, { reason: 'privacy', note: '  Si vede\nla targa  ' })).status, 204);
  assert.equal((await report(ciro, 'event', event)).status, 204);
  assert.equal((await report(ciro, 'playlist', list, { reason: 'other', note: '' })).status, 204);
  assert.deepEqual((await read(ada)).map(line), [
    [ciro.id, 'report.playlist', 'playlist', list, 'Mare', { reason: 'other', owner_id: bea.id }],
    [ciro.id, 'report.event', 'event', event, 'Cena', { reason: 'inappropriate', owner_id: bea.id }],
    [ciro.id, 'report.file', 'file', file, 'Festa.jpg', { reason: 'privacy', note: 'Si vede la targa', owner_id: bea.id }],
  ]);
  assert.equal((await read(ada, '?kind=file')).length, 0, 'le segnalazioni hanno un filtro loro');
  assert.deepEqual(code(await ciro.get('/admin/activity?kind=report')), [403, 'forbidden']);
  assert.deepEqual((await ciro.get(`/files/${file}`)).body, before);
  assert.deepEqual(await heard.drain(), [], 'chi l\'ha messo non riceve nulla');
  assert.deepEqual(new Set((await warned.drain()).flatMap((change: any) => change.topics)), new Set(['users']), 'chi amministra se ne accorge subito');
});

test('si segnala solo ciò che si vede, e che è di altri', async (t) => {
  const nass = await startNass(t);
  const [ada, bea, ciro] = [nass.user('ada', { role: 'admin' }), nass.user('bea'), nass.user('ciro', { music: false })];
  const casa = nass.klass('files', 'Casa', { [bea.id]: 'vaoo' });
  const occupato = nass.klass('calendar', 'Studio', { [bea.id]: 'vaoo', [ciro.id]: 'v---' }, { scope: 'busy' });
  const file = nass.file(bea.id, 'Riservato.pdf', [casa]);
  const busy = (await bea.ok(201, 'POST', '/calendar/events', { title: 'Visita', class_id: occupato, all_day: true, start_date: '2026-12-24', end_date: '2026-12-24', tz: 'Europe/Rome' })).id;
  const [mine, shared] = [(await bea.ok(201, 'POST', '/playlists', { name: 'Mia' })).id, (await bea.ok(201, 'POST', '/playlists', { name: 'Di tutti', shared: true })).id];

  for (const [type, id] of [['file', file], ['event', busy], ['file', newId()], ['event', file]] as const) assert.deepEqual(code(await report(ciro, type, id)), [404, 'not_found'], `${type} ${id}`);
  assert.deepEqual(code(await report(ciro, 'playlist', shared)), [403, 'forbidden'], 'chi non ha la musica non conosce le playlist');
  assert.deepEqual(code(await report(ada, 'playlist', mine)), [404, 'not_found']);
  for (const [type, id] of [['file', file], ['event', busy], ['playlist', mine], ['playlist', shared]] as const) assert.deepEqual(code(await report(bea, type, id)), [403, 'forbidden'], `${type} proprio`);
  await bea.ok(204, 'DELETE', `/files/${file}`);
  assert.deepEqual(code(await report(ada, 'file', file)), [404, 'not_found'], 'nel cestino non dà più fastidio a nessuno');
  assert.deepEqual(await read(ada), []);
});

test('di un appuntamento privato segnalato da chi è invitato si tacciono il titolo e la data, non ciò che dice chi segnala', async (t) => {
  const nass = await startNass(t);
  const [ada, bea, ciro] = [nass.user('ada', { role: 'admin' }), nass.user('bea'), nass.user('ciro')];
  const privato = nass.klass('calendar', 'Privato', { [bea.id]: 'vaoo' }, { scope: 'personal' });
  const event = (await bea.ok(201, 'POST', '/calendar/events', { title: 'Sorpresa', class_id: privato, all_day: true, start_date: '2026-12-24', end_date: '2026-12-24', tz: 'Europe/Rome', recurrence: { freq: 'weekly', interval: 1 }, guest_ids: [ciro.id] })).id;
  // Anche senza la data, chi ripete la stessa cosa ha segnalato una volta sola.
  for (let i = 0; i < 2; i++) assert.equal((await report(ciro, 'event', event, { note: 'Non c\'entro', occurrence: '2026-12-24' })).status, 204);
  const told = { reason: 'inappropriate', note: 'Non c\'entro', owner_id: bea.id };
  assert.deepEqual((await read(ada)).map(line), [[ciro.id, 'report.event', 'event', event, null, told]]);

  // Quando era condiviso il titolo si leggeva: diventato privato, e poi sparito con chi l'ha creato, resta solo ciò che ha detto chi segnala.
  const insieme = nass.klass('calendar', 'Insieme', { [bea.id]: 'vaoo', [ciro.id]: 'v---' });
  const open = (await bea.ok(201, 'POST', '/calendar/events', { title: 'Festa a sorpresa', class_id: insieme, all_day: true, start_date: '2026-12-26', end_date: '2026-12-26', tz: 'Europe/Rome', recurrence: { freq: 'weekly', interval: 1 }, guest_ids: [ciro.id] })).id;
  assert.equal((await report(ciro, 'event', open, { note: 'Non c\'entro', occurrence: '2026-12-26' })).status, 204);
  assert.deepEqual(line((await read(ada))[0]), [ciro.id, 'report.event', 'event', open, 'Festa a sorpresa', { ...told, occurrence: '2026-12-26' }]);
  await bea.ok(200, 'PATCH', `/calendar/events/${open}`, { scope: 'all', class_id: privato });
  assert.deepEqual(line((await read(ada))[0]), [ciro.id, 'report.event', 'event', open, null, told]);
  await ada.ok(204, 'DELETE', `/admin/users/${bea.id}`, { transfer_to: ada.id });
  assert.deepEqual(line((await read(ada))[0]), [ciro.id, 'report.event', 'event', open, null, told]);

  // Chi segnala, andandosene, porta via ciò che ha scritto.
  await ada.ok(204, 'DELETE', `/admin/users/${ciro.id}`, { transfer_to: ada.id });
  const { note: _, ...left } = told;
  assert.deepEqual((await read(ada)).map((row) => row.detail), [left, left]);
});

test('di una serie si segnala la data che si ha davanti, con il titolo che ha lì', async (t) => {
  const nass = await startNass(t);
  const [ada, bea, ciro] = [nass.user('ada', { role: 'admin' }), nass.user('bea'), nass.user('ciro')];
  const insieme = nass.klass('calendar', 'Insieme', { [bea.id]: 'vaoo', [ciro.id]: 'v---' });
  const event = (await bea.ok(201, 'POST', '/calendar/events', { title: 'Riunione', class_id: insieme, all_day: true, start_date: '2026-12-24', end_date: '2026-12-24', tz: 'Europe/Rome', recurrence: { freq: 'weekly', interval: 1 } })).id;
  await bea.ok(200, 'PATCH', `/calendar/events/${event}`, { scope: 'one', occurrence: '2026-12-31', title: 'Insulto' });
  assert.equal((await report(ciro, 'event', event, { occurrence: '2026-12-31' })).status, 204);
  assert.deepEqual(line((await read(ada))[0]).slice(4), ['Insulto', { reason: 'inappropriate', owner_id: bea.id, occurrence: '2026-12-31' }]);
  assert.equal((await report(ciro, 'event', event, { occurrence: '2027-01-07' })).status, 204);
  assert.deepEqual(line((await read(ada))[0]).slice(4), ['Riunione', { reason: 'inappropriate', owner_id: bea.id, occurrence: '2027-01-07' }]);
  assert.deepEqual(code(await report(ciro, 'event', event, { occurrence: '2026-12-25' })), [404, 'not_found'], 'quel giorno non c\'è');
});

test('la stessa segnalazione ripetuta in un giorno si scrive una volta sola', async (t) => {
  let now = Date.now();
  const nass = await startNass(t, { now: () => now });
  const [ada, bea, ciro] = [nass.user('ada', { role: 'admin' }), nass.user('bea'), nass.user('ciro')];
  const file = nass.file(bea.id, 'x.txt', [nass.klass('files', 'Casa', { [bea.id]: 'vaoo', [ciro.id]: 'v---' })]);
  for (const more of [{}, {}, { note: 'Guarda' }, { note: 'Guarda' }, { reason: 'other' }, {}]) assert.equal((await report(ciro, 'file', file, more)).status, 204);
  assert.deepEqual((await read(ada)).map((row) => [row.detail.reason, row.detail.note]), [['other', undefined], ['inappropriate', 'Guarda'], ['inappropriate', undefined]]);
  now += 86_400_001;
  assert.equal((await report(ciro, 'file', file)).status, 204);
  assert.equal((await read(ada)).length, 4);
});

test('cercare le segnalazioni non rilegge tutto il registro', async (t) => {
  const nass = await startNass(t);
  const plan = nass.ctx.db.all("EXPLAIN QUERY PLAN SELECT * FROM activity a WHERE a.action >= 'report.' AND a.action < 'report/' AND a.id < '~' ORDER BY a.id DESC LIMIT 2");
  assert.match(JSON.stringify(plan), /activity_report/);
});

test('ogni campo sbagliato si dice per nome', async (t) => {
  const nass = await startNass(t);
  const [ada, bea] = [nass.user('ada', { role: 'admin' }), nass.user('bea')];
  const file = nass.file(ada.id, 'x.txt', [nass.klass('files', 'Casa', { [bea.id]: 'v---' })]);
  const fields = async (body: object): Promise<string[]> => {
    const reply = await bea.post('/reports', body);
    assert.deepEqual(code(reply), [422, 'validation'], JSON.stringify(body));
    return Object.keys(reply.body.error.details.fields);
  };
  assert.deepEqual(await fields({}), ['type', 'id', 'reason']);
  assert.deepEqual(await fields({ type: 'user', id: file, reason: 'other' }), ['type']);
  assert.deepEqual(await fields({ type: 'file', id: 'boh', reason: 'perché sì' }), ['id', 'reason']);
  assert.deepEqual(await fields({ type: 'file', id: file, reason: 'other', note: 'a'.repeat(501), occurrence: 7 }), ['occurrence', 'note']);
  assert.equal((await bea.post('/reports', { type: 'file', id: file, reason: 'other', note: null })).status, 204);
  assert.deepEqual(code(await nass.stranger().post('/reports', { type: 'file', id: file, reason: 'other' })), [401, 'unauthorized']);
});
