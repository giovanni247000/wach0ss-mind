import assert from 'node:assert/strict';
import { request } from 'node:https';
import { test } from 'node:test';
import { record } from '../src/admin/activity.ts';
import { newId } from '../src/core/ids.ts';
import { startNass, type Client, type Listener, type Nass, type Reply } from './help.ts';

const code = (reply: Reply): [number, string] => [reply.status, reply.body?.error?.code];
const fields = (reply: Reply): string[] => Object.keys(reply.body?.error?.details?.fields ?? {}).sort();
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
const written = (nass: Nass): number => nass.ctx.db.get('SELECT total_changes() AS n')!['n'];

// ---------------------------------------------------------------- Impostazioni

test('impostazioni: cambia solo ciò che si manda, e tutti rileggono le regole del server', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea');
  const listeners = [await ada.live(), await bea.live()] as const;
  const told = async (): Promise<string[][]> => [(await heard(nass, listeners[0])).flat(), (await heard(nass, listeners[1])).flat()];
  assert.deepEqual(await ada.ok(200, 'GET', '/admin/settings'), { server_name: 'Mind', remote_address: null, trash_days: 30, allow_unclassified: true });

  const wanted = { server_name: 'Casa Rossi', remote_address: 'https://casa.example:8443', trash_days: 7, allow_unclassified: false };
  assert.deepEqual(await ada.ok(200, 'PATCH', '/admin/settings', { ...wanted, server_name: '  Casa  Rossi ', server_id: 'altro', ignoto: 1 }), wanted);
  assert.deepEqual(await told(), [['me'], ['me']]);
  const { server } = await bea.ok(200, 'GET', '/bootstrap');
  assert.deepEqual([server.name, server.addresses.remote, server.trash_days, server.allow_unclassified], ['Casa Rossi', wanted.remote_address, 7, false]);
  assert.equal(server.id, nass.ctx.settings.get('server_id'));
  assert.equal((await nass.stranger().ok(200, 'GET', '/info')).name, 'Casa Rossi');
  assert.deepEqual(await ada.ok(200, 'PATCH', '/admin/settings', { trash_days: 365 }), { ...wanted, trash_days: 365 });
  await told();

  const before = written(nass);
  await ada.ok(200, 'PATCH', '/admin/settings', {});
  await ada.ok(200, 'PATCH', '/admin/settings', { ...wanted, trash_days: 365, remote_address: 'HTTPS://CASA.example:8443/' });
  assert.equal(written(nass), before, 'senza cambiamenti non si scrive nulla');
  assert.deepEqual(await told(), [[], []]);
  const logged = nass.ctx.db.all("SELECT detail FROM activity WHERE action = 'settings.update' ORDER BY id");
  assert.deepEqual(logged.map((row) => JSON.parse(row['detail'])), [wanted, { trash_days: 365 }]);

  for (const [body, field] of [
    [{ server_name: '' }, 'server_name'], [{ server_name: '\u200b ' }, 'server_name'], [{ server_name: 'x'.repeat(61) }, 'server_name'], [{ server_name: null }, 'server_name'],
    [{ trash_days: 0 }, 'trash_days'], [{ trash_days: 366 }, 'trash_days'], [{ trash_days: 1.5 }, 'trash_days'], [{ trash_days: '30' }, 'trash_days'],
    [{ trash_days: null }, 'trash_days'], [{ allow_unclassified: 'sì' }, 'allow_unclassified'], [{ allow_unclassified: null }, 'allow_unclassified'],
  ] as [object, string][]) assert.deepEqual(fields(await ada.patch('/admin/settings', { server_name: 'Mai', ...body })), [field], JSON.stringify(body));
  assert.equal((await ada.ok(200, 'GET', '/admin/settings')).server_name, 'Casa Rossi', 'un campo sbagliato ferma anche gli altri');
  for (const listener of listeners) listener.close();
});

test('indirizzo da fuori casa: solo https://nome[:porta], scritto sempre allo stesso modo', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const save = (remote_address: unknown): Promise<Reply> => ada.patch('/admin/settings', { remote_address });
  for (const [typed, saved] of [
    ['https://casa.example', 'https://casa.example'], [' HTTPS://Casa.Example/ ', 'https://casa.example'], ['https://casa.example:443', 'https://casa.example'],
    ['https://casa.example:8443/', 'https://casa.example:8443'], ['https://100.101.102.103:8443', 'https://100.101.102.103:8443'],
    ['https://[FD7A:115C:0:0::1]:8443', 'https://[fd7a:115c::1]:8443'], ['https://nas.tail1234.ts.net', 'https://nas.tail1234.ts.net'],
    ['https://casa_mia.example', 'https://casa_mia.example'], ['https://città.example', 'https://xn--citt-3na.example'],
    ['https://nas', 'https://nas'], ['', null], ['   ', null], [null, null],
  ] as const) assert.deepEqual([(await save(typed)).body.remote_address], [saved], String(typed));
  await save('https://casa.example');
  for (const bad of [
    'casa.example', 'http://casa.example', 'https://', 'https:///', 'https://.', 'https://-x.it', 'https://x-.it', 'https://casa..it', 'https://.casa.it',
    'https://casa.it.', 'https://casa.it:0', 'https://casa.it:70000', 'https://casa.it:porta', 'https:casa.it', 'https:/casa.it', 'https://gio:segreta@casa.it',
    'https://casa.it/nass', 'https://casa.it//', 'https://casa.it?x=1', 'https://casa.it#x', 'https://casa it', 'https://casa.it\\altro',
    'https://casa.it, https://altro.it', 'https://<b>', 'https://%00', 'javascript:alert(1)', 'nass://pair', `https://${'a'.repeat(300)}`,
    `https://${'a.'.repeat(130)}it`, 5, ['https://casa.it'], {},
  ]) {
    const reply = await save(bad);
    assert.deepEqual([code(reply), fields(reply)], [[422, 'validation'], ['remote_address']], JSON.stringify(bad));
  }
  assert.equal(nass.ctx.settings.get('remote_address'), 'https://casa.example');
});

// ---------------------------------------------------------------- Collegamento

test('collegamento: indirizzi, impronta del certificato che il server presenta davvero, link per l\'iPhone', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  await ada.ok(200, 'PATCH', '/admin/settings', { server_name: 'Casa & Studio', remote_address: 'https://casa.example:9443' });
  const { addresses, fingerprint, pair_link } = await ada.ok(200, 'GET', '/admin/connection');
  const presented = await new Promise<string>((resolve, reject) => {
    request({ host: '127.0.0.1', port: nass.httpsPort, path: '/api/v1/info', rejectUnauthorized: false, agent: false }, (res) => {
      resolve((res.socket as any).getPeerCertificate().fingerprint256.replaceAll(':', '').toLowerCase());
      res.resume();
    }).on('error', reject).end();
  });
  assert.equal(fingerprint, presented);
  assert.match(fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(addresses.remote, 'https://casa.example:9443');
  assert.ok(Array.isArray(addresses.local) && addresses.local.every((address: string) => address.startsWith('https://')));
  const params = new URL(pair_link.replace('nass://pair', 'https://x/')).searchParams;
  assert.ok(pair_link.startsWith('nass://pair?h='));
  assert.deepEqual([params.get('fp'), params.get('n'), params.getAll('h').at(-1), params.has('s')], [fingerprint, 'Casa & Studio', 'casa.example:9443', false]);
});

test('QR: solo link di Mind o https, mai conservato dal browser', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const { pair_link } = await ada.ok(200, 'GET', '/admin/connection');
  const ask = (data: string, method = 'GET'): Promise<Response> => ada.fetch(`/admin/qr?data=${encodeURIComponent(data)}`, { method });
  for (const good of [pair_link, 'nass://file/01', 'https://casa.example/i#h=1&c=ABCDE-FGHJK', 'nass://pair?n=<script>alert(1)</script>', `https://x.it/${'a'.repeat(840)}`, `https://x.it/${'a'.repeat(1987)}`]) {
    const reply = await ask(good);
    const svg = await reply.text();
    assert.deepEqual([reply.status, reply.headers.get('content-type'), reply.headers.get('cache-control')], [200, 'image/svg+xml; charset=utf-8', 'no-store'], good);
    assert.match(svg, /^<svg [^>]*><path [^>]*\/><path d="[Mhvz0-9 -]+"\/><\/svg>$/, 'nel disegno non finisce mai il testo');
  }
  const head = await ask(pair_link, 'HEAD');
  assert.deepEqual([head.status, await head.text()], [200, '']);
  for (const bad of [
    '', 'http://casa.example', 'javascript:alert(1)', 'nass://', 'https://', 'nass:///x', 'https:// x', 'https://a b', 'mailto:a@b.it', ' nass', 'xnass://pair',
    `https://x.it/${'a'.repeat(1988)}`,
  ]) {
    const reply = await ada.get(`/admin/qr?data=${encodeURIComponent(bad)}`);
    assert.deepEqual([code(reply), fields(reply)], [[422, 'validation'], ['data']], bad.slice(0, 40));
  }
  assert.deepEqual(fields(await ada.get('/admin/qr')), ['data']);

  // Per collegare un altro dispositivo lo vede chiunque sia entrato: è lo stesso disegno.
  const bea = nass.user('bea');
  const own = await bea.fetch('/server/qr');
  assert.deepEqual([own.status, own.headers.get('cache-control'), await own.text()], [200, 'no-store', await (await ask(pair_link)).text()]);
  assert.equal((await bea.get('/admin/qr')).status, 403);
  assert.equal((await nass.stranger().get('/server/qr')).status, 401);
});

// ---------------------------------------------------------------- Statistiche

test('statistiche: file, cestino, tipi, classi, persone, disco e ultima copia', async (t) => {
  let now = 1_766_566_800_000;
  const nass = await startNass(t, { now: () => now });
  const { db } = nass.ctx;
  const ada = nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea');
  const [doc, fat, per] = [nass.klass('files', 'Documenti'), nass.klass('files', 'Fatture'), nass.klass('files', 'Personale', {}, { scope: 'personal' })];
  const empty = await ada.ok(200, 'GET', '/admin/stats');
  assert.deepEqual([empty.files, empty.trash, empty.by_kind, empty.by_class, empty.by_user], [{ count: 0, bytes: 0 }, { count: 0, bytes: 0 }, [], [], []]);
  assert.equal(empty.server.last_backup_at, null);

  nass.file(ada.id, 'a.pdf', [doc], { content: 'x'.repeat(100) });
  nass.file(bea.id, 'b.pdf', [doc, fat], { content: 'x'.repeat(10) });
  nass.file(bea.id, 'c.jpg', [per], { content: 'x'.repeat(5) });
  nass.file(bea.id, 'd.jpg', [], { content: 'x' });
  db.run('UPDATE files SET trashed_at = 1 WHERE id = ?', nass.file(bea.id, 'e.pdf', [doc], { content: 'x'.repeat(1000) }));
  db.run("INSERT INTO settings VALUES ('last_backup_at', '1766560000000')");
  now += 90_500;
  const stats = await ada.ok(200, 'GET', '/admin/stats');
  assert.deepEqual(stats.files, { count: 4, bytes: 116 });
  assert.deepEqual(stats.trash, { count: 1, bytes: 1000 });
  assert.deepEqual(stats.by_kind, [{ kind: 'document', count: 2, bytes: 110 }, { kind: 'image', count: 2, bytes: 6 }]);
  assert.deepEqual(stats.by_class, [{ class_id: doc, count: 2, bytes: 110 }, { class_id: fat, count: 1, bytes: 10 }, { class_id: per, count: 1, bytes: 5 }]);
  assert.deepEqual(stats.by_user, [{ user_id: ada.id, count: 1, bytes: 100 }, { user_id: bea.id, count: 3, bytes: 16 }]);
  assert.ok(stats.disk.total >= stats.disk.free && stats.disk.free > 0);
  assert.deepEqual(stats.server, {
    version: '1.1.0', node: process.versions.node, platform: process.platform, arch: process.arch, uptime: 91, started_at: 1_766_566_800_000,
    last_backup_at: 1_766_560_000_000, nightly_backup: false,
  });
  for (const [value, shown] of [['null', null], ['"ieri"', null], ['7', 7]] as const) {
    db.run("UPDATE settings SET value = ? WHERE key = 'last_backup_at'", value);
    assert.equal((await ada.ok(200, 'GET', '/admin/stats')).server.last_backup_at, shown);
  }
});

test('statistiche: si sa se la copia deve partire da sola ogni notte', async (t) => {
  const nass = await startNass(t, { config: { nightlyCopy: true } });
  assert.equal((await nass.user('ada', { role: 'admin' }).ok(200, 'GET', '/admin/stats')).server.nightly_backup, true);
});

test('statistiche: con molti file, anche se tra le righe ci sono buchi, i conti tornano', async (t) => {
  const nass = await startNass(t);
  const { db } = nass.ctx;
  const ada = nass.user('ada', { role: 'admin' });
  const doc = nass.klass('files', 'Documenti');
  db.tx(() => {
    for (let i = 1; i <= 12_001; i++) {
      const id = newId();
      db.run(
        `INSERT INTO files (id, name, name_key, sort_key, ext, mime, kind, size, sha256, object, owner_id, created_at, modified_at, updated_at, search)
         VALUES (?, 'a', 'a', 'a', '', '', 'other', ?, '', ?, ?, 0, 0, 0, '')`,
        id, i, id, ada.id,
      );
      db.run('INSERT INTO file_classes VALUES (?, ?, 0)', id, doc);
    }
    db.run('DELETE FROM files WHERE size BETWEEN 4000 AND 9999');
  });
  const expected = db.get('SELECT count(*) AS count, sum(size) AS bytes FROM files')!;
  const stats = await ada.ok(200, 'GET', '/admin/stats');
  assert.deepEqual(stats.files, { ...expected });
  assert.deepEqual([stats.by_class, stats.by_kind], [[{ class_id: doc, ...expected }], [{ kind: 'other', ...expected }]]);
});

// ---------------------------------------------------------------- Registro

test('registro: pagine dal più recente, filtro per persona, cursori sbagliati rifiutati', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea');
  for (let i = 0; i < 230; i++) record(nass.ctx, i % 3 ? ada.id : bea.id, 'user.update', { type: 'user', id: bea.id, name: `n${i}` });
  const all = async (query: string, limit: number): Promise<string[]> => {
    const names: string[] = [];
    let cursor: string | null = '';
    for (let page = 0; cursor !== null; page++) {
      assert.ok(page < 50);
      const reply: any = await ada.ok(200, 'GET', `/admin/activity?limit=${limit}${query}${cursor && `&cursor=${cursor}`}`);
      assert.ok(reply.items.length <= limit);
      names.push(...reply.items.map((row: any) => row.target_name));
      cursor = reply.next_cursor;
      // Ciò che accade mentre si sfoglia non sposta le pagine.
      record(nass.ctx, null, 'settings.update');
    }
    return names.filter(Boolean);
  };
  const expected = Array.from({ length: 230 }, (_, i) => `n${229 - i}`);
  assert.deepEqual(await all('', 100), expected);
  assert.deepEqual(await all('', 23), expected);
  assert.deepEqual(await all(`&user=${bea.id}`, 7), expected.filter((name) => Number(name.slice(1)) % 3 === 0));
  assert.deepEqual(await ada.ok(200, 'GET', `/admin/activity?user=${newId()}`), { items: [], next_cursor: null });
  record(nass.ctx, bea.id, 'file.upload', { type: 'file', id: newId(), name: 'a.txt' });
  record(nass.ctx, ada.id, 'class.create', { type: 'class', id: newId(), name: 'Fatture' });
  const actions = async (query: string): Promise<string[]> => (await ada.ok(200, 'GET', `/admin/activity?${query}`)).items.map((row: any) => row.action);
  assert.deepEqual(await actions('kind=file'), ['file.upload']);
  assert.deepEqual(await actions(`kind=file&user=${ada.id}`), []);
  assert.deepEqual(await all('&kind=admin', 50), ['Fatture', ...expected]);
  assert.deepEqual(await all(`&kind=admin&user=${bea.id}`, 7), expected.filter((name) => Number(name.slice(1)) % 3 === 0));
  assert.deepEqual(await all('&kind=event', 7), []);
  const [row] = (await ada.ok(200, 'GET', `/admin/activity?user=${ada.id}&limit=1`)).items;
  assert.deepEqual(Object.keys(row), ['id', 'at', 'user_id', 'action', 'target_type', 'target_id', 'target_name', 'detail']);
  assert.equal((await ada.ok(200, 'GET', '/admin/activity')).items.length, 100);
  for (const [query, field] of [['limit=0', 'limit'], ['limit=201', 'limit'], ['limit=x', 'limit'], ['cursor=boh', 'cursor'], ["user=' OR 1=1", 'user'], ['kind=boh', 'kind']]) {
    assert.deepEqual(fields(await ada.get(`/admin/activity?${query}`)), [field], query);
  }
});

test('registro: ciò che è privato, o lo diventa dopo, non ha nome né dettagli', async (t) => {
  const nass = await startNass(t);
  const { ctx } = nass;
  const { db } = ctx;
  const ada = nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea');
  const doc = nass.klass('files', 'Documenti');
  const per = nass.klass('files', 'Personale', {}, { scope: 'personal' });
  const [stu, pri] = [nass.klass('calendar', 'Studio'), nass.klass('calendar', 'Privato', {}, { scope: 'busy' })];
  const event = (owner: Client, classId: string): string => {
    const id = newId();
    db.run(
      `INSERT INTO events (id, owner_id, class_id, title, all_day, start_date, end_date, tz, span_start, span_end, search, created_at, updated_at)
       VALUES (?, ?, ?, 'Visita', 1, '2026-12-24', '2026-12-24', 'Europe/Rome', 0, 1, '', 0, 0)`, id, owner.id, classId,
    );
    return id;
  };
  const playlist = newId();
  db.run("INSERT INTO playlists VALUES (?, ?, 'Per Ada', 1, 0, 0)", playlist, bea.id);
  const [file, visit] = [nass.file(bea.id, 'analisi.pdf', [doc]), event(bea, stu)];
  const log = async (): Promise<unknown[]> => {
    const { items } = await ada.ok(200, 'GET', `/admin/activity?user=${bea.id}`);
    return items.map((row: any) => [row.target_type, row.target_name, row.detail]);
  };
  record(ctx, bea.id, 'file.upload', { type: 'file', id: file, name: 'analisi.pdf' }, { size: 3 });
  record(ctx, bea.id, 'event.create', { type: 'event', id: visit, name: 'Visita' }, { day: 'domani' });
  record(ctx, bea.id, 'playlist.create', { type: 'playlist', id: playlist, name: 'Per Ada' });
  record(ctx, bea.id, 'file.upload', { type: 'file', id: nass.file(bea.id, 'segreto.pdf', [per, doc]), name: 'segreto.pdf' }, { size: 3 });
  record(ctx, bea.id, 'event.create', { type: 'event', id: event(bea, pri), name: 'Medico' }, { day: 'oggi' });
  assert.deepEqual(await log(), [
    ['event', null, {}], ['file', null, {}], ['playlist', 'Per Ada', {}], ['event', 'Visita', { day: 'domani' }], ['file', 'analisi.pdf', { size: 3 }],
  ]);

  // Bea si accorge di averli messi nel posto sbagliato e li rende privati.
  db.run('UPDATE file_classes SET class_id = ? WHERE file_id = ?', per, file);
  db.run('UPDATE events SET class_id = ? WHERE id = ?', pri, visit);
  db.run('UPDATE playlists SET shared = 0 WHERE id = ?', playlist);
  assert.deepEqual(await log(), [['event', null, {}], ['file', null, {}], ['playlist', null, {}], ['event', null, {}], ['file', null, {}]]);
  assert.ok(!JSON.stringify((await ada.ok(200, 'GET', '/admin/activity')).items).match(/analisi|Visita|Per Ada|segreto|Medico/));

  // Poi li elimina, e non ne resta nulla: le righe di quando erano condivisi non tornano a parlare. Quelle di ciò che lo è stato fino all'ultimo sì.
  const bill = nass.file(bea.id, 'bolletta.pdf', [doc]);
  record(ctx, bea.id, 'file.upload', { type: 'file', id: bill, name: 'bolletta.pdf' }, { size: 3 });
  record(ctx, bea.id, 'file.purge', { type: 'file', id: file, name: 'analisi.pdf' });
  record(ctx, bea.id, 'event.delete', { type: 'event', id: visit, name: 'Visita' });
  record(ctx, bea.id, 'playlist.delete', { type: 'playlist', id: playlist, name: 'Per Ada' });
  record(ctx, bea.id, 'file.purge', { type: 'file', id: bill, name: 'bolletta.pdf' });
  db.run('DELETE FROM files WHERE id IN (?, ?)', file, bill);
  db.run('DELETE FROM events WHERE id = ?', visit);
  db.run('DELETE FROM playlists WHERE id = ?', playlist);
  const { items } = await ada.ok(200, 'GET', '/admin/activity');
  assert.deepEqual(items.filter((row: any) => row.target_name).map((row: any) => [row.action, row.target_name, row.detail]), [
    ['file.purge', 'bolletta.pdf', {}], ['file.upload', 'bolletta.pdf', { size: 3 }],
  ]);
  assert.equal(items.length, 10);
});
