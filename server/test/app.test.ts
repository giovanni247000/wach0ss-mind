import { strict as assert } from 'node:assert';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { Agent, get, type IncomingMessage } from 'node:http';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { record } from '../src/admin/activity.ts';
import { createApp, createArchive } from '../src/app.ts';
import { hashPassword, verifyPassword } from '../src/auth/passwords.ts';
import { network, RateLimit } from '../src/auth/ratelimit.ts';
import { readConfig } from '../src/config.ts';
import { Db } from '../src/core/db.ts';
import { databaseTrouble, type ApiError } from '../src/core/errors.ts';
import { deepLink, webInvite } from '../src/net/links.ts';
import { fingerprintOf, selfSigned } from '../src/net/tls.ts';
import { startNass } from './help.ts';

test('chi non ha fatto l\'accesso viene fermato, e un indirizzo sconosciuto è 404', async (t) => {
  const nass = await startNass(t);
  const stranger = await nass.stranger().get('/live');
  assert.equal(stranger.status, 401);
  assert.equal(stranger.body.error.code, 'unauthorized');
  const bea = nass.user('bea');
  assert.equal((await bea.get('/non-esiste')).status, 404);
  assert.equal((await bea.get('/%E0%A4%A')).status, 404);
});

/** Impronta del certificato che riceve chi si collega chiedendo quel nome (nessuno = per indirizzo IP). */
function presented(port: number, servername = ''): Promise<string> {
  return new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, servername, path: '/api/v1/niente', rejectUnauthorized: false, agent: false }, (res) => {
      resolve((res.socket as any).getPeerCertificate().fingerprint256.replaceAll(':', '').toLowerCase());
      res.resume();
    }).on('error', reject).end();
  });
}

test('un certificato pubblico si aggiunge a quello del server, non lo sostituisce', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nass-cert-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const made = selfSigned('nas.example.com', ['nas.example.com', '*.casa.example.com']);
  const [tlsCert, tlsKey] = [join(dir, 'cert.pem'), join(dir, 'key.pem')];
  writeFileSync(tlsCert, made.cert);
  writeFileSync(tlsKey, made.key);
  const nass = await startNass(t, { config: { tlsCert, tlsKey } });
  const own = nass.ctx.tls!.fingerprint;
  const extra = fingerprintOf(made.cert);
  assert.notEqual(own, extra);
  assert.equal(await presented(nass.httpsPort), own, 'per indirizzo IP');
  assert.equal(await presented(nass.httpsPort, 'nass.local'), own);
  assert.equal(await presented(nass.httpsPort, 'altro.example.com'), own);
  assert.equal(await presented(nass.httpsPort, 'nas.example.com'), extra);
  assert.equal(await presented(nass.httpsPort, 'foto.casa.example.com'), extra);
  assert.match(deepLink(nass.ctx, 'pair'), new RegExp(`fp=${own}`));
});

test("l'invito come pagina web tiene i dati dopo il cancelletto", async (t) => {
  const nass = await startNass(t, { config: { siteUrl: 'https://esempio.org/nass' } });
  nass.ctx.settings.set('server_name', 'Casa & Studio #1');
  const link = deepLink(nass.ctx, 'invite', { c: 'ABCDE-12345' });
  const web = new URL(webInvite(nass.ctx, link)!);
  assert.equal(web.origin + web.pathname + web.search, 'https://esempio.org/nass/i');
  const data = new URLSearchParams(web.hash.slice(1));
  assert.equal(data.get('n'), 'Casa & Studio #1');
  assert.equal(data.get('c'), 'ABCDE-12345');
  assert.equal(data.get('fp'), nass.ctx.tls!.fingerprint);
  assert.equal(readConfig({ NASS_SITE_URL: 'https://esempio.org/nass/' }).siteUrl, 'https://esempio.org/nass');
  assert.throws(() => readConfig({ NASS_SITE_URL: 'esempio.org' }), /NASS_SITE_URL/);
  // install.sh scrive la voce anche vuota: allora la copia di ogni notte non c'è.
  assert.deepEqual([undefined, '', ' ', '/mnt/copia'].map((folder) => readConfig({ NASS_COPIA: folder }).nightlyCopy), [false, false, false, true]);
});

test('senza il disco dei dati il server si ferma, invece di cominciare un archivio nuovo', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nass-disco-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = (serverId: string | null) => ({ ...readConfig({ NASS_LOG: 'silent', NASS_DATA_DIR: join(dir, 'dati') }), serverId });
  for (const id of ['01abc', null]) assert.throws(() => createApp(config(id)), /il disco è collegato/);
  assert.equal(existsSync(join(dir, 'dati')), false, 'non deve creare nulla');
  createArchive(config(null));
  assert.throws(() => createArchive(config(null)), /c'è già un archivio/);
  const first = createApp(config(null));
  const id = first.ctx.settings.get('server_id');
  await first.close();
  assert.throws(() => createApp(config('01abc')), /il disco è collegato/);
  const again = createApp(config(id));
  assert.equal(again.ctx.settings.get('server_id'), id);
  assert.equal(statSync(join(dir, 'dati', 'nass.db')).mode & 0o077, 0, 'il database è leggibile solo dal suo utente');
  await again.close();
});

test('su un disco senza più un byte si legge tutto lo stesso, e a chi scrive si dice perché', async (t) => {
  let clock = Date.now();
  const nass = await startNass(t, { now: () => clock });
  const ada = nass.user('ada', { role: 'admin' });
  const { id } = await ada.upload('Nota.txt', 'si legge ancora');
  await ada.ok(204, 'DELETE', `/files/${(await ada.upload('Nel cestino.txt', 'via')).id}`);
  const half = await ada.ok(201, 'POST', '/uploads', { client_ref: 'a-metà', name: 'Grande.bin', size: 10, class_ids: [] });
  nass.ctx.db.run = () => {
    throw Object.assign(new Error('database or disk is full'), { code: 'ERR_SQLITE_ERROR', errcode: 13 });
  };
  // Passati cinque minuti si segnerebbe la data dell'accesso: non riuscirci non deve costare la risposta.
  clock += 6 * 60_000;
  for (const path of ['/bootstrap', '/files', `/files/${id}`, '/trash', '/sync/files', '/admin/users']) assert.equal((await ada.get(path)).status, 200, path);
  assert.equal(await (await ada.fetch(`/files/${id}/content`)).text(), 'si legge ancora');
  const more = await ada.fetch(`/uploads/${half.id}`, { method: 'PATCH', body: '12345', headers: { 'Upload-Offset': '0', 'Content-Type': 'application/octet-stream' } });
  const refused = [
    await ada.patch('/me', { display_name: 'Ada B.' }), await ada.delete('/trash'), await ada.post('/folders', { name: 'Nuova', parent_id: null }),
    { status: more.status, body: await more.json() as any },
  ];
  for (const { status, body } of refused) assert.deepEqual([status, body.error.code], [507, 'insufficient_storage']);
});

test('chi trova l\'archivio occupato da un comando appena aperto aspetta, invece di arrendersi', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nass-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'nass.db');
  // Come dopo un ripristino: la prima istruzione del server deve ancora passare al WAL, e le serve il database tutto per sé.
  const fresh = new DatabaseSync(path);
  fresh.exec('CREATE TABLE prova (n)');
  fresh.close();
  const command = new Worker(
    `const { DatabaseSync } = require('node:sqlite'), { parentPort, workerData } = require('node:worker_threads');
     const db = new DatabaseSync(workerData);
     db.exec('BEGIN EXCLUSIVE');
     parentPort.postMessage('occupato');
     setTimeout(() => db.close(), 300);`,
    { eval: true, workerData: path },
  );
  await once(command, 'message');
  const db = new Db(path);
  assert.equal(db.get('PRAGMA journal_mode')!['journal_mode'], 'wal');
  db.raw.close();
});

test('i guai del database si dicono a parole', () => {
  assert.match(databaseTrouble({ errcode: 13 })!, /disco è pieno/);
  assert.match(databaseTrouble({ errcode: 14 })!, /permessi/);
  // SQLITE_BUSY_SNAPSHOT e SQLITE_CORRUPT_INDEX: contano gli ultimi otto bit.
  assert.match(databaseTrouble({ errcode: 5 | (2 << 8) })!, /occupato/);
  assert.match(databaseTrouble({ errcode: 11 | (3 << 8) })!, /rovinato/);
  assert.equal(databaseTrouble(new Error('altro')), undefined);
  assert.equal(databaseTrouble(null), undefined);
});

test('freno ai tentativi: vale anche per una raffica in parallelo', () => {
  let now = 0;
  const limit = new RateLimit(5, () => now);
  let passed = 0;
  for (let i = 0; i < 300; i++) {
    try {
      limit.take('bea|10.0.0.1');
      passed++;
    } catch (error) {
      assert.equal((error as ApiError).code, 'rate_limited');
    }
  }
  assert.equal(passed, 5);
  now += 15_001;
  limit.take('bea|10.0.0.1'); // un altro tentativo dopo l'attesa, poi si aspetta il doppio
  now += 15_001;
  assert.throws(() => limit.take('bea|10.0.0.1'), { code: 'rate_limited' });
  // Chi entra restituisce solo il proprio tentativo.
  for (let i = 0; i < 4; i++) limit.take('10.0.0.2');
  limit.take('10.0.0.2');
  limit.giveBack('10.0.0.2');
  limit.take('10.0.0.2');
  assert.throws(() => limit.take('10.0.0.2'), { code: 'rate_limited' });
  assert.equal(network('2a02:aa:1:2::7'), network('2a02:aa:1:2:ffff::9'));
  assert.notEqual(network('2a02:aa:1:2::7'), network('2a02:aa:1:3::7'));
  assert.equal(network('192.168.1.7'), '192.168.1.7');
});

test('password: al massimo due hash insieme, e una coda corta', async () => {
  const results = await Promise.allSettled(Array.from({ length: 40 }, () => verifyPassword('sbagliata', null)));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 18);
  assert.equal(await verifyPassword('giusta 123', await hashPassword('giusta 123')), true, 'dopo la raffica tutto torna normale');
});

test('il registro non dice il nome di ciò che è privato', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const shared = nass.klass('files', 'Documenti', { [bea.id]: 'vaoo' });
  const personal = nass.klass('files', 'Personale', { [bea.id]: 'vaoo' }, { scope: 'personal' });
  const common = nass.file(bea.id, 'bolletta.pdf', [shared]);
  const secret = nass.file(bea.id, 'referto.pdf', [shared, personal]);
  for (const id of [common, secret]) record(nass.ctx, bea.id, 'file.rename', { type: 'file', id, name: id === common ? 'bolletta.pdf' : 'referto.pdf' }, { from: 'vecchio' });
  const rows = nass.ctx.db.all('SELECT target_id, target_name, detail FROM activity ORDER BY id');
  assert.deepEqual(rows.map((r) => [r['target_id'], r['target_name'], r['detail']]), [[common, 'bolletta.pdf', '{"from":"vecchio"}'], [secret, null, '{}']]);
});

test('il canale dal vivo avvisa solo chi è interessato e si chiude con la sessione', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const ciro = nass.user('ciro');
  const shared = nass.klass('files', 'Documenti', { [bea.id]: 'vaoo', [ciro.id]: 'v---' });
  const personal = nass.klass('files', 'Personale', { [bea.id]: 'vaoo', [ciro.id]: 'vaoo' }, { scope: 'personal' });
  const [a, b] = [await bea.live(), await ciro.live()];
  nass.file(bea.id, 'privato.pdf', [personal]);
  assert.deepEqual((await a.next()).topics, ['files']);
  assert.deepEqual(await b.drain(), []);
  nass.file(bea.id, 'comune.pdf', [shared]);
  assert.deepEqual((await a.next()).topics, ['files']);
  assert.deepEqual((await b.next()).topics, ['files']);
  const rows = nass.ctx.db.all('SELECT user_id, count(*) AS n FROM changes GROUP BY user_id');
  assert.deepEqual(Object.fromEntries(rows.map((r) => [r['user_id'], r['n']])), { [bea.id]: 2, [ciro.id]: 1 });
  nass.ctx.live.drop({ sessionId: ciro.session });
  await b.drain();
  assert.equal(b.closed, true);
  a.close();
});

test('chi si spegne finisce ciò che stava mandando, e non fa rientrare chi era collegato', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const content = Buffer.alloc(24 << 20, 'x');
  const { id } = await bea.upload('Film.mov', content);
  // Una connessione sola, che resta aperta tra una richiesta e l'altra: come fanno i browser e gli iPhone.
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  t.after(() => agent.destroy());
  const ask = (path: string): Promise<IncomingMessage> => new Promise((resolve, reject) => {
    get(`${nass.base}/api/v1${path}`, { agent, headers: { Authorization: `Bearer ${bea.token}` } }, resolve).on('error', reject);
  });
  const film = await ask(`/files/${id}/content`);
  const start = performance.now();
  const off = nass.app.close();
  nass.app.close = () => off;
  assert.ok(Buffer.concat(await film.toArray()).equals(content));
  await assert.rejects(ask('/live'), 'si ricollega a un server che sta per sparire, e crede che sia tornato');
  await off;
  assert.ok(performance.now() - start < 2500, 'si aspetta qualcuno a cui non c\'è più nulla da mandare');
});
