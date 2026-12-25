import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { PlaylistDetail, PlaylistJson } from '../src/music/playlists.ts';
import { startNass, type Client, type Nass, type Signal } from './help.ts';

const NOBODY = '0'.repeat(26);

/** Un gruppo di prova: Ada amministra, Bea carica, Ciro ascolta e vede solo la classe Casa. */
function group(nass: Nass) {
  const [ada, bea, ciro] = [nass.user('ada', { role: 'admin' }), nass.user('bea'), nass.user('ciro')];
  const casa = nass.klass('files', 'Casa', { [bea.id]: 'vaoo', [ciro.id]: 'v---' });
  const chiusa = nass.klass('files', 'Riservata', { [bea.id]: 'vaoo' });
  const song = (n: number, classes = [casa], media: object = {}): string => nass.file(bea.id, `brano ${n}.mp3`, classes, { media: { duration: 60, ...media } });
  return { ada, bea, ciro, casa, chiusa, song, songs: Array.from({ length: 5 }, (_, i) => song(i)) };
}
const numbers = ({ items }: PlaylistDetail): string => items.map((item) => /\d+/.exec(item.file.name)![0]).join(' ');
const open = (client: Client, id: string): Promise<PlaylistDetail> => client.ok(200, 'GET', `/playlists/${id}`);
const make = (client: Client, body: object): Promise<PlaylistJson> => client.ok(201, 'POST', '/playlists', body);

test('creare, riempire, riordinare, togliere, eliminare', async (t) => {
  let now = Date.UTC(2026, 11, 24);
  const nass = await startNass(t, { now: () => now });
  const { bea, songs } = group(nass);
  const made = await make(bea, { name: '  Per  il viaggio ', file_ids: [songs[0], songs[1]] });
  assert.deepEqual(made, {
    id: made.id, name: 'Per il viaggio', owner_id: bea.id, shared: false, track_count: 2, duration: 120, cover_file_ids: [], can_edit: true, created_at: now, updated_at: now,
  });
  assert.deepEqual((await bea.get('/playlists')).body, { items: [made] });

  now += 1000;
  // Lo stesso brano due volte: a distinguere le righe è il loro id.
  const added: PlaylistDetail = await bea.ok(200, 'POST', `/playlists/${made.id}/items`, { file_ids: [songs[2], songs[0], songs[0]] });
  assert.equal(numbers(added), '0 1 2 0 0');
  assert.equal(new Set(added.items.map((item) => item.id)).size, 5);
  assert.deepEqual([added.playlist.track_count, added.playlist.duration, added.playlist.created_at, added.playlist.updated_at], [5, 300, now - 1000, now]);
  assert.deepEqual(added.items[0]!.file, (await bea.get(`/files/${songs[0]}`)).body);
  assert.equal(numbers(await bea.ok(200, 'POST', `/playlists/${made.id}/items`, { file_ids: [songs[3], songs[4]], at: 1 })), '0 3 4 1 2 0 0');
  assert.equal(numbers(await bea.ok(200, 'POST', `/playlists/${made.id}/items`, { file_ids: [songs[4]], at: 0 })), '4 0 3 4 1 2 0 0');
  assert.equal(numbers(await bea.ok(200, 'POST', `/playlists/${made.id}/items`, { file_ids: [songs[1]], at: 4999 })), '4 0 3 4 1 2 0 0 1', 'oltre la fine è in fondo');

  const full = await open(bea, made.id);
  const backwards: PlaylistDetail = await bea.ok(200, 'PUT', `/playlists/${made.id}/items`, { item_ids: full.items.map((item) => item.id).reverse() });
  assert.equal(numbers(backwards), '1 0 0 2 1 4 3 0 4');
  assert.deepEqual(backwards.items.map((item) => item.id), full.items.map((item) => item.id).reverse());
  // Chi manca è tolto; un id sconosciuto o ripetuto non conta.
  const [a, , , b, c] = backwards.items.map((item) => item.id);
  assert.equal(numbers(await bea.ok(200, 'PUT', `/playlists/${made.id}/items`, { item_ids: [b, NOBODY, a, b, c] })), '2 1 1');
  await bea.ok(204, 'DELETE', `/playlists/${made.id}/items/${a}`);
  assert.equal(numbers(await open(bea, made.id)), '2 1');
  for (const item of [a, NOBODY, 'boh']) assert.equal((await bea.delete(`/playlists/${made.id}/items/${item}`)).status, 404);
  assert.equal(numbers(await bea.ok(200, 'PUT', `/playlists/${made.id}/items`, { item_ids: [] })), '');

  await bea.ok(204, 'DELETE', `/playlists/${made.id}`);
  const gone = await bea.get(`/playlists/${made.id}`);
  assert.deepEqual([gone.status, gone.body.error.message], [404, "Questa playlist non c'è più."]);
  assert.deepEqual((await bea.get('/playlists')).body, { items: [] });
  assert.equal((await bea.get(`/files/${songs[0]}`)).status, 200, 'i brani restano nell\'archivio');
});

test('ognuno conta i brani che vede; quelli nascosti restano al loro posto e dopo un riordino vanno in fondo', async (t) => {
  const nass = await startNass(t);
  const { ada, bea, ciro, casa, chiusa, song, songs } = group(nass);
  const secret = song(9, [chiusa], { album: 'Segreto' });
  nass.ctx.db.run('UPDATE files SET has_thumbnail = 1 WHERE id = ?', secret);
  const list = await make(bea, { name: 'Di tutti', shared: true, file_ids: [songs[0], secret, songs[1], songs[2]] });
  assert.deepEqual([list.track_count, list.duration, list.cover_file_ids], [4, 240, [secret]]);
  const [theirs] = (await ciro.get('/playlists')).body.items;
  assert.deepEqual(theirs, { ...list, track_count: 3, duration: 180, cover_file_ids: [], can_edit: false });
  const seen = await open(ciro, list.id);
  assert.equal(numbers(seen), '0 1 2');
  assert.deepEqual(seen.playlist, theirs);

  // Chi amministra può sistemarla; "at" conta solo ciò che si vede.
  assert.equal(numbers(await ada.ok(200, 'POST', `/playlists/${list.id}/items`, { file_ids: [songs[3]], at: 1 })), '0 3 9 1 2');
  await nass.ctx.db.run('UPDATE playlists SET owner_id = ? WHERE id = ?', ciro.id, list.id);
  assert.equal(numbers(await open(ciro, list.id)), '0 3 1 2');
  assert.equal(numbers(await ciro.ok(200, 'POST', `/playlists/${list.id}/items`, { file_ids: [songs[4]], at: 2 })), '0 3 4 1 2');
  assert.equal(numbers(await open(bea, list.id)), '0 3 9 4 1 2');
  const hidden = (await open(bea, list.id)).items[2]!.id;
  assert.equal((await ciro.delete(`/playlists/${list.id}/items/${hidden}`)).status, 404, 'un brano che non vede, per lui non esiste');

  // Lo stesso ordine di prima, ma chi non si vede va in fondo.
  const ids = (await open(ciro, list.id)).items.map((item) => item.id);
  assert.equal(numbers(await ciro.ok(200, 'PUT', `/playlists/${list.id}/items`, { item_ids: ids })), '0 3 4 1 2');
  assert.equal(numbers(await open(bea, list.id)), '0 3 4 1 2 9');
  await ciro.ok(200, 'PUT', `/playlists/${list.id}/items`, { item_ids: [hidden, ids[4], ids[0]] });
  assert.equal(numbers(await open(bea, list.id)), '2 0 9', 'l\'id di un brano nascosto non lo toglie e non lo sposta');

  // Nel cestino sparisce per tutti, poi torna dov'era.
  await bea.ok(204, 'DELETE', `/files/${songs[2]}`);
  for (const client of [ada, bea]) assert.equal(numbers(await open(client, list.id)), '0 9');
  await bea.ok(200, 'POST', `/files/${songs[2]}/restore`);
  assert.equal(numbers(await open(bea, list.id)), '2 0 9');
  assert.equal((await ada.patch(`/files/${secret}`, { class_ids: [casa] })).status, 200);
  assert.equal(numbers(await open(ciro, list.id)), '2 0 9');
  // Eliminato per sempre, se ne va anche dalla playlist.
  await bea.ok(204, 'DELETE', `/files/${songs[2]}`);
  await bea.ok(204, 'DELETE', `/trash/${songs[2]}`);
  assert.equal(nass.ctx.db.get('SELECT count(*) AS n FROM playlist_items')!['n'], 2);
});

test('un brano che non si vede risponde come uno che non esiste, e non se ne aggiunge nessuno', async (t) => {
  const nass = await startNass(t);
  const { bea, ciro, chiusa, song, songs, casa } = group(nass);
  const secret = song(9, [chiusa]);
  const trashed = song(8);
  await bea.ok(204, 'DELETE', `/files/${trashed}`);
  const paper = nass.file(bea.id, 'testo.pdf', [casa]);
  const list = await make(ciro, { name: 'Mia', file_ids: [songs[0]] });
  for (const id of [secret, trashed, paper, NOBODY]) {
    const attempts = [await ciro.post(`/playlists/${list.id}/items`, { file_ids: [songs[1], id] }), await ciro.post('/playlists', { name: 'Altra', file_ids: [songs[1], id] })];
    for (const { status, body } of attempts) assert.deepEqual([status, body], [404, { error: { code: 'not_found', message: "Uno dei brani non c'è più.", details: {} } }]);
  }
  assert.equal(numbers(await open(ciro, list.id)), '0');
  assert.equal((await ciro.get('/playlists')).body.items.length, 1);
  assert.equal(nass.ctx.db.get("SELECT count(*) AS n FROM activity WHERE action = 'playlist.create'")!['n'], 1);
});

test('chi può vederla e chi può cambiarla', async (t) => {
  const nass = await startNass(t);
  const { ada, bea, ciro, songs } = group(nass);
  const dina = nass.user('dina', { sharedPlaylists: false });
  const [mine, shared] = [await make(bea, { name: 'Mia', file_ids: [songs[0]] }), await make(bea, { name: 'Di tutti', shared: true, file_ids: [songs[0]] })];
  const item = (await open(bea, shared.id)).items[0]!.id;
  const edits = (id: string): [string, string, unknown?][] => [
    ['PATCH', `/playlists/${id}`, { name: 'Presa' }], ['PATCH', `/playlists/${id}`, { shared: false }], ['POST', `/playlists/${id}/items`, { file_ids: [songs[1]] }],
    ['PUT', `/playlists/${id}/items`, { item_ids: [] }], ['DELETE', `/playlists/${id}/items/${item}`], ['DELETE', `/playlists/${id}`],
  ];
  // Quella privata non esiste per nessun altro, neanche per chi amministra.
  const missing = (await ada.get(`/playlists/${NOBODY}`)).body;
  for (const client of [ada, ciro]) {
    assert.deepEqual((await client.get('/playlists')).body.items.map((list: PlaylistJson) => list.id), [shared.id]);
    for (const [method, path, body] of [['GET', `/playlists/${mine.id}`] as const, ...edits(mine.id)]) {
      const refused = await client.send(method, path, body);
      assert.deepEqual([refused.status, refused.body], [404, missing], `${method} ${path}`);
    }
  }
  // Quella condivisa si ascolta soltanto.
  for (const [method, path, body] of edits(shared.id)) {
    const refused = await ciro.send(method, path, body);
    assert.deepEqual([refused.status, refused.body.error.code, refused.body.error.message], [403, 'forbidden', "Questa playlist può modificarla solo chi l'ha creata."], `${method} ${path}`);
  }
  assert.deepEqual(await open(bea, shared.id), { ...(await open(bea, shared.id)), playlist: shared });

  // Condividere richiede il permesso; tenerne una già condivisa no.
  assert.equal((await dina.post('/playlists', { name: 'No', shared: true })).body.error.message, 'Non puoi condividere playlist.');
  const hers = await make(dina, { name: 'Sua', shared: false });
  assert.equal((await dina.patch(`/playlists/${hers.id}`, { shared: true, name: 'Nuova' })).status, 403);
  assert.equal((await dina.get(`/playlists/${hers.id}`)).body.playlist.name, 'Sua');
  nass.ctx.db.run('UPDATE playlists SET shared = 1 WHERE id = ?', hers.id);
  assert.equal((await dina.patch(`/playlists/${hers.id}`, { shared: true, name: 'Nuova' })).body.name, 'Nuova');

  // Chi amministra la corregge, e se la toglie dalla vista di tutti la perde anche lui.
  const fixed = await ada.ok<PlaylistJson>(200, 'PATCH', `/playlists/${shared.id}`, { name: 'Sistemata' });
  assert.deepEqual([fixed.name, fixed.can_edit, fixed.owner_id], ['Sistemata', true, bea.id]);
  const hidden = await ada.ok<PlaylistJson>(200, 'PATCH', `/playlists/${shared.id}`, { shared: false });
  assert.deepEqual([hidden.shared, hidden.can_edit], [false, false]);
  assert.equal((await ada.get(`/playlists/${shared.id}`)).status, 404);
  assert.equal((await open(bea, shared.id)).playlist.name, 'Sistemata');
});

test('campi sbagliati: 422 con il nome del campo', async (t) => {
  const nass = await startNass(t);
  const { bea, songs } = group(nass);
  const { id } = await make(bea, { name: 'Mia', file_ids: [songs[0]], shared: null, altro: 1 });
  const wrong: [string, string, unknown, string][] = [
    ['POST', '/playlists', {}, 'name'], ['POST', '/playlists', { name: ' ' }, 'name'], ['POST', '/playlists', { name: '\u200b' }, 'name'], ['POST', '/playlists', { name: 'x'.repeat(101) }, 'name'],
    ['POST', '/playlists', { name: 7 }, 'name'], ['POST', '/playlists', { name: 'x', shared: 'sì' }, 'shared'], ['POST', '/playlists', { name: 'x', file_ids: 'tutti' }, 'file_ids'],
    ['POST', '/playlists', { name: 'x', file_ids: ['boh'] }, 'file_ids'], ['PATCH', `/playlists/${id}`, { name: '' }, 'name'], ['PATCH', `/playlists/${id}`, { shared: 1 }, 'shared'],
    ['POST', `/playlists/${id}/items`, {}, 'file_ids'], ['POST', `/playlists/${id}/items`, { file_ids: [songs[0]], at: -1 }, 'at'], ['POST', `/playlists/${id}/items`, { file_ids: [songs[0]], at: 1.5 }, 'at'],
    ['POST', `/playlists/${id}/items`, { file_ids: [songs[0]], at: '1' }, 'at'], ['PUT', `/playlists/${id}/items`, {}, 'item_ids'], ['PUT', `/playlists/${id}/items`, { item_ids: [null] }, 'item_ids'],
  ];
  for (const [method, path, body, field] of wrong) {
    const refused = await bea.send(method, path, body);
    assert.deepEqual([refused.status, Object.keys(refused.body.error.details.fields ?? {})], [422, [field]], `${method} ${path} ${JSON.stringify(body)}`);
  }
  assert.equal(numbers(await open(bea, id)), '0');
  assert.equal((await make(bea, { name: 'a/b "c" \u202e🎧 ' })).name, 'a/b "c" 🎧');
});

test('le playlist sono in ordine di nome e le copertine vengono da album diversi', async (t) => {
  const nass = await startNass(t);
  const { bea, song } = group(nass);
  const cover = (n: number, album: string | null, artist = 'Uno'): string => {
    const id = song(n, undefined, { album, artist });
    nass.ctx.db.run('UPDATE files SET has_thumbnail = 1 WHERE id = ?', id);
    return id;
  };
  const [a, b, c, d, e, f, g] = [cover(10, 'Onde'), cover(11, 'ONDE ', 'Due'), cover(12, null), cover(13, null), song(14, undefined, { album: 'Senza copertina' }), cover(15, 'Mare'), cover(16, 'Terra')];
  const list = await make(bea, { name: 'Copertine', file_ids: [e, a, b, c, c, d, f, g] });
  assert.deepEqual(list.cover_file_ids, [a, c, d, f]);
  for (const name of ['Zeta', 'èlite', 'Estate 10', 'Estate 9', 'copertine']) await make(bea, { name });
  assert.deepEqual((await bea.get('/playlists')).body.items.map((item: PlaylistJson) => item.name), ['Copertine', 'copertine', 'èlite', 'Estate 9', 'Estate 10', 'Zeta']);
});

test('avvisa solo chi la vede, prima o dopo la modifica, e tace quando non cambia nulla', async (t) => {
  const nass = await startNass(t);
  const { ada, bea, ciro, songs } = group(nass);
  const deaf = nass.user('dina', { music: false });
  const other = nass.login(bea.id);
  const channels = await Promise.all([ada, bea, other, ciro, deaf].map((client) => client.live()));
  const heard = async (): Promise<string> => {
    const all = await Promise.all(channels.map((channel) => channel.drain()));
    const wrong = all.flat().filter((signal: Signal) => signal.topics.join() !== 'playlists' || signal.origin === null);
    assert.deepEqual(wrong, []);
    return all.map((signals) => signals.length).join(' ');
  };
  // Ada, Bea, un altro telefono di Bea, Ciro, Dina che non ha la musica.
  const mine = await make(bea, { name: 'Mia', file_ids: [songs[0], songs[1]] });
  assert.equal(await heard(), '0 1 1 0 0');
  await bea.ok(200, 'POST', `/playlists/${mine.id}/items`, { file_ids: [songs[2]] });
  assert.equal(await heard(), '0 1 1 0 0');
  await bea.ok(200, 'PATCH', `/playlists/${mine.id}`, { shared: true });
  assert.equal(await heard(), '1 1 1 1 0');
  const { items } = await open(bea, mine.id);
  await ada.ok(200, 'PUT', `/playlists/${mine.id}/items`, { item_ids: items.map((item) => item.id).reverse() });
  assert.equal(await heard(), '1 1 1 1 0');
  await bea.ok(204, 'DELETE', `/playlists/${mine.id}/items/${items[0]!.id}`);
  assert.equal(await heard(), '1 1 1 1 0');
  // Smettere di condividerla riguarda chi la vedeva.
  await bea.ok(200, 'PATCH', `/playlists/${mine.id}`, { shared: false });
  assert.equal(await heard(), '1 1 1 1 0');

  const before = await open(bea, mine.id);
  await bea.ok(200, 'PATCH', `/playlists/${mine.id}`, { shared: false, name: 'Mia' });
  await bea.ok(200, 'PATCH', `/playlists/${mine.id}`, {});
  await bea.ok(200, 'POST', `/playlists/${mine.id}/items`, { file_ids: [] });
  await bea.ok(200, 'PUT', `/playlists/${mine.id}/items`, { item_ids: before.items.map((item) => item.id) });
  assert.equal((await ciro.delete(`/playlists/${mine.id}`)).status, 404);
  assert.equal(await heard(), '0 0 0 0 0');
  assert.deepEqual(await open(bea, mine.id), before);
  await bea.ok(204, 'DELETE', `/playlists/${mine.id}`);
  assert.equal(await heard(), '0 1 1 0 0');
  for (const channel of channels) channel.close();
});

test('nel registro delle attività resta il nome solo di quelle condivise', async (t) => {
  const nass = await startNass(t);
  const { bea } = group(nass);
  const [mine, shared] = [await make(bea, { name: 'Segreta' }), await make(bea, { name: 'Di tutti', shared: true })];
  for (const list of [mine, shared]) await bea.ok(204, 'DELETE', `/playlists/${list.id}`);
  const rows = nass.ctx.db.all("SELECT action, target_id, target_name FROM activity WHERE target_type = 'playlist' ORDER BY id").map((row) => Object.values(row));
  assert.deepEqual(rows, [
    ['playlist.create', mine.id, null], ['playlist.create', shared.id, 'Di tutti'], ['playlist.delete', mine.id, null], ['playlist.delete', shared.id, 'Di tutti'],
  ]);
});

test('un permesso perso mentre arrivava il corpo vale subito', async (t) => {
  const nass = await startNass(t);
  const { ada, bea, ciro, songs } = group(nass);
  const list = await make(bea, { name: 'Di tutti', shared: true, file_ids: [songs[0]] });
  /** Manda metà del corpo, fa succedere qualcosa, poi l'altra metà. */
  const slow = async (client: Client, method: string, path: string, body: object, meanwhile: () => void): Promise<number> => {
    const text = Buffer.from(JSON.stringify(body));
    const stream = new ReadableStream({
      async start(controller) {
        controller.enqueue(text.subarray(0, 5));
        await new Promise((resolve) => setTimeout(resolve, 60));
        meanwhile();
        controller.enqueue(text.subarray(5));
        controller.close();
      },
    });
    return (await client.fetch(path, { method, body: stream, duplex: 'half', headers: { 'Content-Type': 'application/json' } } as RequestInit)).status;
  };
  const { db } = nass.ctx;
  assert.equal(await slow(ciro, 'POST', '/playlists', { name: 'Tardi' }, () => db.run('UPDATE users SET can_music = 0 WHERE id = ?', ciro.id)), 403);
  assert.equal(await slow(bea, 'POST', '/playlists', { name: 'Tardi', shared: true }, () => db.run('UPDATE users SET can_shared_playlists = 0 WHERE id = ?', bea.id)), 403);
  assert.equal(await slow(ada, 'PATCH', `/playlists/${list.id}`, { name: 'Tardi' }, () => db.run("UPDATE users SET role = 'member' WHERE id = ?", ada.id)), 403);
  assert.equal(await slow(bea, 'PATCH', `/playlists/${list.id}`, { name: 'Tardi' }, () => db.run('DELETE FROM sessions WHERE user_id = ?', bea.id)), 401);
  assert.deepEqual(db.all('SELECT name FROM playlists').map((row) => row['name']), ['Di tutti']);
});

test('al massimo 5000 brani, e inserirne sempre nello stesso punto non finisce mai lo spazio', async (t) => {
  const nass = await startNass(t);
  const { bea, songs } = group(nass);
  const list = await make(bea, { name: 'Lunga', file_ids: Array.from({ length: 4999 }, (_, i) => songs[i % 2]) });
  assert.equal(list.track_count, 4999);
  const refused = await bea.post(`/playlists/${list.id}/items`, { file_ids: [songs[2], songs[2]] });
  assert.deepEqual([refused.status, refused.body.error.details], [422, { fields: { file_ids: 'Una playlist può avere al massimo 5000 brani.' } }]);
  const full: PlaylistDetail = await bea.ok(200, 'POST', `/playlists/${list.id}/items`, { file_ids: [songs[2]], at: 2 });
  assert.deepEqual([full.items.length, full.items[2]!.file.id], [5000, songs[2]]);
  assert.equal((await bea.post(`/playlists/${list.id}/items`, { file_ids: [songs[2]] })).status, 422);
  assert.equal((await bea.post('/playlists', { name: 'Troppi', file_ids: Array(5001).fill(songs[0]) })).status, 422);

  const short = await make(bea, { name: 'Corta', file_ids: [songs[0], songs[0]] });
  let expected = '0 0';
  for (let i = 0; i < 60; i++) {
    const n = 1 + (i % 4);
    const at = i < 30 ? 1 : 0;
    const detail: PlaylistDetail = await bea.ok(200, 'POST', `/playlists/${short.id}/items`, { file_ids: [songs[n]], at });
    expected = at ? `0 ${n}${expected.slice(1)}` : `${n} ${expected}`;
    assert.equal(numbers(detail), expected);
  }
  // Tremila in mezzo a due vicini: si rinumera una volta e c'è posto.
  await bea.ok(200, 'PUT', `/playlists/${short.id}/items`, { item_ids: (await open(bea, short.id)).items.slice(0, 2).map((item) => item.id) });
  const wide: PlaylistDetail = await bea.ok(200, 'POST', `/playlists/${short.id}/items`, { file_ids: Array(3000).fill(songs[3]), at: 1 });
  assert.equal(wide.items.length, 3002);
  assert.ok(wide.items.slice(1, 3001).every((item) => item.file.id === songs[3]));
  const positions = nass.ctx.db.all('SELECT position FROM playlist_items WHERE playlist_id = ?', short.id).map((row) => row['position']);
  assert.equal(new Set(positions).size, 3002, 'due brani non hanno mai la stessa posizione');
  assert.ok(positions.every(Number.isSafeInteger));
});

test('più modifiche insieme: nessun brano perso né raddoppiato', async (t) => {
  const nass = await startNass(t);
  const { ada, bea, songs } = group(nass);
  const list = await make(bea, { name: 'Insieme', shared: true, file_ids: [songs[0]] });
  await Promise.all(Array.from({ length: 30 }, (_, i) => (i % 2 ? ada : bea).ok(200, 'POST', `/playlists/${list.id}/items`, { file_ids: [songs[i % 5]], at: i % 3 })));
  const detail = await open(bea, list.id);
  assert.equal(detail.items.length, 31);
  assert.equal(new Set(detail.items.map((item) => item.id)).size, 31);
  // La stessa richiesta ripetuta perché la risposta si era persa aggiunge una volta sola.
  const again = (): Promise<Response> => bea.fetch(`/playlists/${list.id}/items`, {
    method: 'POST', body: JSON.stringify({ file_ids: [songs[1]] }), headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'prova' },
  });
  const [first, second] = [await (await again()).json(), await (await again()).json()];
  assert.deepEqual(first, second);
  assert.equal((await open(bea, list.id)).items.length, 32);
});
