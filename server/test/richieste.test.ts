import { strict as assert } from 'node:assert';
import type { IncomingMessage } from 'node:http';
import { connect } from 'node:net';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Replays } from '../src/core/replays.ts';
import { created, type Result } from '../src/core/router.ts';
import { deepLink } from '../src/net/links.ts';
import { startNass } from './help.ts';

/** Una richiesta arrivata tutta. */
const arrived = { complete: true } as IncomingMessage;

test('la stessa richiesta ripetuta con la stessa chiave si esegue una volta sola', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const carlo = nass.user('carlo');
  const create = (who: typeof bea, name: string, key?: string): Promise<Response> =>
    who.fetch('/folders', { method: 'POST', body: JSON.stringify({ name, parent_id: null }), headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) } });

  const [first, second] = await Promise.all([create(bea, 'Casa', 'k1'), create(bea, 'Casa', 'k1')]);
  assert.deepEqual([first.status, second.status], [201, 201], 'anche se partono insieme');
  assert.deepEqual(await first.json(), await second.json());
  assert.equal((await create(bea, 'Casa', 'k2')).status, 409, 'con un\'altra chiave è una richiesta nuova');
  assert.equal((await create(bea, 'Casa')).status, 409);
  assert.equal((await create(carlo, 'Casa', 'k1')).status, 201, 'la chiave vale per una sola sessione');
  assert.equal((await bea.get('/folders')).body.items.length, 1);

  // Una richiesta rifiutata si può ripetere davvero: la chiave non congela l'errore.
  assert.equal((await create(bea, 'Casa', 'k3')).status, 409);
  const id = (await bea.get('/folders')).body.items[0].id;
  assert.equal((await bea.delete(`/folders/${id}`)).status, 204);
  assert.equal((await create(bea, 'Casa', 'k3')).status, 201);
});

test('se la prima si è interrotta a metà, chi la ripete non la aspetta e non ne eredita l\'errore', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const body = JSON.stringify({ name: 'Casa', parent_id: null });
  const { port } = new URL(nass.base);
  // Il telefono è uscito di casa mentre scriveva: la connessione resta aperta, ma il resto non arriverà mai.
  const lost = connect(Number(port), '127.0.0.1');
  t.after(() => lost.destroy());
  lost.on('error', () => {});
  lost.write(`POST /api/v1/folders HTTP/1.1\r\nHost: nass\r\nAuthorization: Bearer ${bea.token}\r\nIdempotency-Key: k\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body.slice(0, 10)}`);
  await sleep(150);
  const again = (): Promise<Response> => bea.fetch('/folders', { method: 'POST', body, headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'k' } });
  const before = Date.now();
  const answers = await Promise.all([again(), again(), again()]);
  assert.deepEqual(answers.map(({ status }) => status), [201, 201, 201]);
  assert.ok(Date.now() - before < 5_000, 'senza aspettare che scada');
  assert.equal(new Set(await Promise.all(answers.map(async (answer) => ((await answer.json()) as { id: string }).id))).size, 1);
  assert.equal((await bea.get('/folders')).body.items.length, 1, 'ne nasce una sola');
});

test('anche eliminare e modificare si possono ripetere', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const { body: folder } = await bea.post('/folders', { name: 'Casa', parent_id: null });
  const send = (method: string, key: string, body?: object): Promise<Response> =>
    bea.fetch(`/folders/${folder.id}`, { method, headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, ...(body ? { body: JSON.stringify(body) } : {}) });

  assert.equal((await send('PATCH', 'k1', { name: 'Ufficio' })).status, 200);
  assert.equal((await bea.patch(`/folders/${folder.id}`, { name: 'Studio' })).status, 200);
  const again = (await (await send('PATCH', 'k1', { name: 'Ufficio' })).json()) as { name: string };
  assert.equal(again.name, 'Ufficio', 'la risposta di allora');
  assert.equal((await bea.get(`/folders/${folder.id}`)).body.name, 'Studio', 'ma la modifica venuta dopo resta');

  assert.equal((await send('DELETE', 'k1')).status, 204, 'la stessa chiave con un altro metodo è un\'altra richiesta');
  assert.equal((await send('DELETE', 'k1')).status, 204, 'e ripeterla non dice "non trovata"');
  assert.equal((await send('DELETE', 'k2')).status, 404);
});

test('le risposte si ricordano per dieci minuti e non più di cinquecento', async () => {
  let now = 0;
  let runs = 0;
  const replays = new Replays(() => now);
  const work = async (): Promise<object> => ({ n: ++runs });
  assert.deepEqual(await replays.run('a', arrived, work), { n: 1 });
  assert.deepEqual(await replays.run('a', arrived, work), { n: 1 });
  now += 10 * 60_000;
  assert.deepEqual(await replays.run('a', arrived, work), { n: 2 });
  for (let i = 0; i < 500; i++) await replays.run(`b${i}`, arrived, work);
  assert.deepEqual(await replays.run('b499', arrived, work), { n: 502 });
  assert.deepEqual(await replays.run('a', arrived, work), { n: 503 }, 'la più vecchia è uscita');
});

test('gli elenchi lunghi si dimenticano prima, ma mai quello appena arrivato', async () => {
  let runs = 0;
  const replays = new Replays(() => 0);
  const list = (n: number) => async (): Promise<Result> => { runs++; return { items: new Array(n) }; };
  await replays.run('a', arrived, list(8_000));
  await replays.run('b', arrived, async () => { runs++; return created({ items: new Array(8_000) }); });
  await replays.run('a', arrived, list(1));
  assert.equal(runs, 2, 'in due ci stanno');
  await replays.run('c', arrived, list(8_000));
  await replays.run('b', arrived, list(1));
  assert.equal(runs, 3, 'è uscita solo la più vecchia');
  await replays.run('a', arrived, list(8_000));
  assert.equal(runs, 4);
  await replays.run('enorme', arrived, list(30_000));
  await replays.run('enorme', arrived, list(1));
  assert.equal(runs, 5, 'anche da sola oltre il limite');
  await replays.run('c', arrived, list(1));
  assert.equal(runs, 6, 'le altre no');
});

test('un corpo che non è un oggetto è un errore di chi scrive, non del server', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  for (const body of [[], 'x', 5, null]) assert.equal((await bea.post('/folders', body)).status, 422, JSON.stringify(body));
});

test('un segnale subito dopo la chiusura di una sessione non ferma il server', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const listeners = await Promise.all(Array.from({ length: 3 }, () => bea.live()));
  nass.ctx.live.drop({ sessionId: bea.session });
  nass.ctx.bus.emit({ topics: ['files'], origin: null });
  nass.ctx.live.drop({ userId: bea.id });
  nass.ctx.bus.emit({ topics: ['files'], origin: null });
  await listeners[0]!.drain(100);
  assert.deepEqual(listeners.map((l) => l.closed), [true, true, true]);
  // Oltre venti canali aperti si chiude il più vecchio, e quelli nuovi funzionano.
  const many = [];
  for (let i = 0; i < 21; i++) many.push(await bea.live());
  nass.ctx.bus.emit({ topics: ['calendar'], origin: null });
  assert.deepEqual((await many[20]!.next()).topics, ['calendar']);
  assert.equal(many[0]!.closed, true);
  for (const l of many) l.close();
});

test('più modifiche ravvicinate diventano un segnale solo, e quello di sessioni diverse non è di nessuno', async (t) => {
  const nass = await startNass(t, { config: { liveEvery: 80 } });
  const bea = nass.user('bea');
  const live = await bea.live();
  for (const [topic, origin] of [['files', 's1'], ['files', 's1'], ['folders', 's2'], ['files', 's1']] as const) nass.ctx.bus.emit({ topics: [topic], origin });
  assert.deepEqual(await live.next(), { topics: ['files'], origin: 's1' }, 'il primo parte subito');
  assert.deepEqual(await live.next(), { topics: ['files', 'folders'], origin: null });
  assert.deepEqual(await live.drain(200), []);
  live.close();
});

test('nei link la porta è sempre scritta, anche la 443', async (t) => {
  const nass = await startNass(t);
  nass.ctx.settings.set('remote_address', 'https://casa.example.com');
  const hosts = new URLSearchParams(deepLink(nass.ctx, 'pair').split('?')[1]).getAll('h');
  assert.ok(hosts.includes('casa.example.com:443'), hosts.join(' '));
  assert.ok(hosts.every((h) => /:\d+$/.test(h)));
});
