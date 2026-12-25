import { strict as assert } from 'node:assert';
import { chmodSync, readdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { newId } from '../src/core/ids.ts';
import { scenario, sendText } from './file-help.ts';
import { startNass, type Client, type Nass } from './help.ts';
import { noise, refused, sha256, until, wait, Wire } from './upload-help.ts';

// I byte dei file: intervalli, copie già in possesso, nomi, e ciò che succede se qualcosa cambia a metà (docs/API.md, 5.5).

const objectOf = (nass: Nass, id: string): string => nass.ctx.store.object(nass.ctx.db.get<{ object: string }>('SELECT object FROM files WHERE id = ?', id)!.object);
async function read(client: Client, id: string, headers: Record<string, string> = {}, method = 'GET'): Promise<{ status: number; headers: Headers; bytes: Buffer }> {
  const response = await client.fetch(`/files/${id}/content`, { method, headers });
  return { status: response.status, headers: response.headers, bytes: Buffer.from(await response.arrayBuffer()) };
}
const openFiles = (): number => readdirSync('/dev/fd').length;

test('un file intero, con tutte le intestazioni', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const bytes = noise(300_000);
  const file = await bea.upload('Relazione.pdf', bytes);
  const reply = await read(bea, file.id);
  assert.equal(reply.status, 200);
  assert.ok(reply.bytes.equals(bytes));
  const expected = {
    etag: `"${file.id}-1"`, 'accept-ranges': 'bytes', 'content-length': '300000', 'content-type': 'application/pdf', 'cache-control': 'private, no-cache',
    'x-content-type-options': 'nosniff', 'content-disposition': 'attachment; filename="Relazione.pdf"; filename*=UTF-8\'\'Relazione.pdf', 'content-range': null,
  };
  assert.deepEqual(Object.fromEntries(Object.keys(expected).map((name) => [name, reply.headers.get(name)])), expected);
  const head = await read(bea, file.id, { Range: 'bytes=0-9' }, 'HEAD');
  assert.deepEqual([head.status, head.bytes.length, head.headers.get('content-length'), head.headers.get('etag')], [200, 0, '300000', `"${file.id}-1"`]);
  assert.equal((await nass.stranger().fetch(`/files/${file.id}/content`)).status, 401);
});

test('intervalli', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const bytes = noise(1000);
  const { id } = await bea.upload('dati.bin', bytes);
  const good: [string, number, number][] = [
    ['0-0', 0, 0], ['10-19', 10, 19], ['990-', 990, 999], ['-10', 990, 999], ['0-', 0, 999], ['990-5000', 990, 999], ['-5000', 0, 999], ['999-999', 999, 999], [`0-${'9'.repeat(30)}`, 0, 999],
  ];
  for (const [range, start, end] of good) {
    const reply = await read(bea, id, { Range: `bytes=${range}` });
    assert.deepEqual([reply.status, reply.headers.get('content-range'), reply.headers.get('content-length')], [206, `bytes ${start}-${end}/1000`, String(end - start + 1)], range);
    assert.ok(reply.bytes.equals(bytes.subarray(start, end + 1)), range);
  }
  for (const range of ['1000-', '5000-6000', '-0', `${'9'.repeat(30)}-`]) {
    const response = await bea.fetch(`/files/${id}/content`, { headers: { Range: `bytes=${range}` } });
    assert.deepEqual([response.status, response.headers.get('content-range'), ((await response.json()) as any).error.code], [416, 'bytes */1000', 'range_not_satisfiable'], range);
  }
  // Ciò che non si capisce, o più intervalli insieme, vale come se non ci fosse.
  for (const range of ['bytes=5-2', 'bytes=a-b', 'bytes=', 'bytes=-', 'items=0-5', 'bytes=0-1,5-6', '0-5', 'bytes=0x1-5', 'bytes=-1-5']) {
    const reply = await read(bea, id, { Range: range });
    assert.deepEqual([reply.status, reply.bytes.length], [200, 1000], range);
  }
  const empty = await bea.upload('vuoto.txt', '');
  for (const headers of [{}, { Range: 'bytes=0-' }, { Range: 'bytes=0-1' }, { Range: 'bytes=-5' }] as Record<string, string>[]) {
    const reply = await read(bea, empty.id, headers);
    assert.deepEqual([reply.status, reply.bytes.length, reply.headers.get('content-length')], [200, 0, '0']);
  }
});

test('chi ha già il file non lo riscarica, e chi ne ha una parte vecchia lo riceve intero', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const { id } = await bea.upload('nota.txt', 'prima versione');
  const etag = `"${id}-1"`;
  for (const known of [etag, `W/${etag}`, `"altro", ${etag}`, '*', ` ${etag} `]) {
    const reply = await read(bea, id, { 'If-None-Match': known, Range: 'bytes=0-1' });
    assert.deepEqual([reply.status, reply.bytes.length, reply.headers.get('etag')], [304, 0, etag], known);
    assert.equal((await read(bea, id, { 'If-None-Match': known }, 'HEAD')).status, 304);
  }
  for (const known of [`"${id}-2"`, `${id}-1`, '""', `"${id}-1-m4a"`]) assert.equal((await read(bea, id, { 'If-None-Match': known })).status, 200, known);

  const partial = await read(bea, id, { Range: 'bytes=6-', 'If-Range': etag });
  assert.deepEqual([partial.status, partial.bytes.toString()], [206, 'versione']);
  assert.equal((await sendText(bea, { replace_file_id: id, base_rev: 1 }, 'seconda, un po\' diversa')).status, 200);
  // Continua uno scaricamento cominciato prima: riceve tutto da capo, mai un pezzo nuovo attaccato a uno vecchio.
  for (const known of [etag, 'Wed, 21 Oct 2026 07:28:00 GMT', `W/"${id}-2"`]) {
    const reply = await read(bea, id, { Range: 'bytes=6-', 'If-Range': known });
    assert.deepEqual([reply.status, reply.headers.get('content-range'), reply.headers.get('etag')], [200, null, `"${id}-2"`], known);
  }
  assert.equal((await read(bea, id, { 'If-None-Match': etag })).status, 200);
});

test('vettore R4: senza permesso è sempre 404, anche conoscendo l\'ETag', async (t) => {
  const nass = await startNass(t);
  const { people: { bea, ciro, dina }, files, ids } = scenario(nass);
  const hidden = [[bea, files[8]!], [dina, files[3]!], [ciro, files[5]!]] as const;
  for (const [who, id] of hidden) {
    const never = await who.get(`/files/${newId()}/content`);
    for (const headers of [{}, { 'If-None-Match': `"${id}-1"` }, { 'If-None-Match': '*' }, { Range: 'bytes=99999-' }] as Record<string, string>[]) {
      const response = await who.fetch(`/files/${id}/content`, { headers });
      assert.deepEqual([response.status, await response.json(), response.headers.get('etag'), response.headers.get('content-range')], [404, never.body, null, null]);
    }
    assert.equal((await who.fetch(`/files/${id}/content`, { method: 'HEAD' })).status, 404);
  }
  const f1 = { 'If-None-Match': `"${files[1]}-1"` };
  assert.equal((await read(dina, files[1]!, f1)).status, 304);
  nass.grant(dina.id, ids('doc')[0]!, '----');
  assert.equal((await read(dina, files[1]!, f1)).status, 404);
  for (const id of ['..%2F..%2Fnass.db', 'x', '%00', `${files[1]}%20`, files[1]!.toUpperCase()]) assert.equal((await bea.fetch(`/files/${id}/content`)).status, 404, id);
  refused(await bea.get(`/files/${files[1]}/content?playable=forse`), 422, 'validation');
});

test('nel cestino lo legge solo chi lo vede lì', async (t) => {
  const nass = await startNass(t);
  const { people: { ada, bea, ciro, dina }, files } = scenario(nass);
  await bea.ok(204, 'DELETE', `/files/${files[1]}`);
  const states = [];
  for (const who of [ada, bea, ciro, dina]) states.push((await read(who, files[1]!)).status);
  assert.deepEqual(states, [200, 200, 200, 404]);
});

test('un nome qualunque non rompe le intestazioni', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const cases: [string, string, string][] = [
    ['Città "bella" 100%.txt', 'Citt_ _bella_ 100_.txt', 'Citt%C3%A0%20%22bella%22%20100%25.txt'], ["l'estate (1)*.txt", "l'estate (1)*.txt", 'l%27estate%20%281%29%2A.txt'],
    ['日本.txt', '__.txt', '%E6%97%A5%E6%9C%AC.txt'], ['🏖️.txt', '__.txt', '%F0%9F%8F%96%EF%B8%8F.txt'], ['a;b=c, d.txt', 'a;b=c, d.txt', 'a%3Bb%3Dc%2C%20d.txt'],
  ];
  for (const [name, plain, full] of cases) {
    const { id } = await bea.upload(name, 'x');
    assert.equal((await read(bea, id)).headers.get('content-disposition'), `attachment; filename="${plain}"; filename*=UTF-8''${full}`);
  }
  // Una coppia surrogata spezzata non può arrivare da un caricamento, ma non deve far cadere nulla.
  const id = nass.file(bea.id, 'rotto\ud800.txt');
  assert.equal((await read(bea, id)).status, 200);
});

test('una pagina web caricata da qualcuno non si apre mai come pagina', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const page = '<!doctype html><script>alert(1)</script>';
  for (const name of ['pagina.html', 'foto.jpg', 'disegno.svg', 'senza', 'a.xyz']) {
    const { headers } = await read(bea, (await bea.upload(name, page, { mime: 'text/html' })).id);
    assert.match(headers.get('content-disposition')!, /^attachment;/);
    assert.equal(headers.get('x-content-type-options'), 'nosniff');
    if (!/html/.test(name)) assert.doesNotMatch(headers.get('content-type')!, /html/, name);
  }
});

// ---------------------------------------------------------------- Qualcosa cambia a metà

/** Comincia a scaricare e si ferma dopo i primi byte, come un telefono con la rete lenta. */
async function begin(nass: Nass, client: Client, id: string): Promise<Wire> {
  const wire = new Wire(nass).begin(client, 'GET', `/files/${id}/content`, {});
  await new Promise<void>((resolve) => wire.socket.once('data', () => resolve()));
  wire.socket.pause();
  return wire;
}

test('sostituito o eliminato mentre qualcuno lo scarica: chi ha cominciato finisce quello di prima', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const old = noise(6_000_000);
  const { id } = await bea.upload('grande.bin', old);
  const first = await begin(nass, bea, id);
  await sendText(bea, { replace_file_id: id, base_rev: 1 }, 'secondo');
  const objects = objectOf(nass, id);
  // Il secondo salvataggio di seguito butta davvero il contenuto intermedio dal disco.
  const second = await begin(nass, bea, id);
  await sendText(bea, { replace_file_id: id, base_rev: 2 }, 'terzo');
  await until('il contenuto intermedio sparisce', () => objectOf(nass, id) !== objects);
  second.socket.resume();
  const answer = (await second.reply())!;
  assert.deepEqual([answer.headers['etag'], answer.body.toString()], [`"${id}-2"`, 'secondo']);
  second.close();

  const [version] = (await bea.get('/trash')).body.items;
  await bea.ok(204, 'DELETE', `/trash/${version.id}`);
  await wait(50);
  first.socket.resume();
  const reply = (await first.reply())!;
  assert.deepEqual([reply.status, reply.headers['etag'], sha256(reply.body)], [200, `"${id}-1"`, sha256(old)]);
  first.close();
  assert.equal((await read(bea, id)).bytes.toString(), 'terzo');
  refused(await bea.get(`/files/${version.id}/content`), 404, 'not_found');
});

test('sostituito proprio tra la lettura della riga e quella del disco', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const id = nass.file(bea.id, 'nota.txt', [], { content: 'vecchio' });
  const next = nass.file(bea.id, 'altro.txt', [], { content: 'nuovo' });
  const { object } = nass.ctx.store;
  let races = 0;
  nass.ctx.store.object = function racing(name: string) {
    const path = object.call(this, name);
    if (races++ === 0) {
      rmSync(path);
      const { object: replacement } = nass.ctx.db.get<{ object: string }>('SELECT object FROM files WHERE id = ?', next)!;
      nass.ctx.db.run('DELETE FROM files WHERE id = ?', next);
      nass.ctx.db.run('UPDATE files SET object = ?, rev = 2, size = 5 WHERE id = ?', replacement, id);
    }
    return path;
  };
  const reply = await read(bea, id);
  assert.deepEqual([reply.status, reply.headers.get('etag'), reply.bytes.toString()], [200, `"${id}-2"`, 'nuovo']);
  // Eliminato, invece: non c'è più.
  races = 0;
  nass.ctx.store.object = function racing(name: string) {
    const path = object.call(this, name);
    rmSync(path, { force: true });
    nass.ctx.db.run('DELETE FROM files WHERE id = ?', id);
    return path;
  };
  assert.equal((await read(bea, id)).status, 404);
});

test('un contenuto che manca, è tronco o non si legge è un errore, mai un file a metà spacciato per intero', async (t) => {
  const nass = await startNass(t);
  const errors: string[] = [];
  nass.ctx.log.error = (message, error) => void errors.push(`${message} ${(error as Error).message}`);
  const bea = nass.user('bea');
  const [gone, short, long, locked] = Array.from({ length: 4 }, (_, i) => nass.file(bea.id, `${i}.txt`, [], { content: 'dieci byte' }));
  rmSync(objectOf(nass, gone!));
  truncateSync(objectOf(nass, short!), 4);
  writeFileSync(objectOf(nass, long!), 'dieci byte e altri');
  chmodSync(objectOf(nass, locked!), 0);
  for (const id of [gone, short, long, locked]) {
    for (const headers of [{}, { Range: 'bytes=0-1' }] as Record<string, string>[]) {
      const response = await bea.fetch(`/files/${id}/content`, { headers });
      const body = (await response.json()) as any;
      assert.deepEqual([response.status, body.error.code], [500, 'internal']);
      // Riprovare serve solo se è il disco a non rispondere.
      assert.match(body.error.message, id === locked ? /Riprova/ : /questo file è rovinato, o manca/);
      assert.ok(!JSON.stringify(body).includes(nass.dir));
    }
  }
  // Si accorcia mentre lo si manda: la connessione cade, e il telefono sa di non avere tutto.
  const big = nass.file(bea.id, 'grande.bin', [], { content: noise(8_000_000) });
  const wire = await begin(nass, bea, big);
  truncateSync(objectOf(nass, big), 1000);
  wire.socket.resume();
  assert.equal(await wire.reply(), null);
  assert.equal(errors.length, 9);
  assert.match(errors.at(-1)!, /finisce prima del previsto/);
});

test('chi smette di scaricare non lascia file aperti', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const { id } = await bea.upload('grande.bin', noise(4_000_000));
  const before = openFiles();
  const wires = await Promise.all(Array.from({ length: 15 }, () => begin(nass, bea, id)));
  assert.ok(openFiles() >= before + 30, 'una connessione e un file per ognuno');
  for (const [i, wire] of wires.entries()) {
    if (i % 2) wire.drop();
    else wire.close();
  }
  await until('si chiude tutto', () => openFiles() <= before + 2);
  // Saltare qua e là in un brano: richieste cominciate e lasciate a metà sulla stessa connessione logica.
  for (let i = 0; i < 20; i++) {
    const stop = new AbortController();
    const response = await bea.fetch(`/files/${id}/content`, { headers: { Range: `bytes=${i * 1000}-` }, signal: stop.signal });
    assert.equal(response.status, 206);
    stop.abort();
  }
  await until('si chiude tutto', () => openFiles() <= before + 4);
});

test('venti telefoni insieme ricevono ognuno la sua parte giusta', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const bytes = noise(1_000_000);
  const { id } = await bea.upload('condiviso.bin', bytes);
  await Promise.all(Array.from({ length: 20 }, async (_, i) => {
    const [start, end] = [i * 40_000, i * 40_000 + 200_000];
    const reply = await read(bea, id, { Range: `bytes=${start}-${end}` });
    assert.ok(reply.bytes.equals(bytes.subarray(start, end + 1)), String(i));
  }));
});
