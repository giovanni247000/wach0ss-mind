import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { open as openFile } from 'node:fs/promises';
import { test } from 'node:test';
import type { FileJson } from '../src/files/model.ts';
import { forgetProgress, isActive, TIMES } from '../src/files/receive.ts';
import { startNass } from './help.ts';
import { holdAdopt, noise, onDisk, open, part, refused, sameBytes, send, sha256, stored, until, wait, Wire, type UploadState } from './upload-help.ts';

// Il protocollo: byte che arrivano a pezzi, si interrompono, si ripetono. Le regole su chi può caricare e dove finisce il file sono in upload-regole.test.ts.

const DAY = 24 * 60 * 60_000;

test('un file arriva a pezzi, e ripetere l\'ultimo dà la stessa risposta', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const doc = nass.klass('files', 'Documenti', { [bea.id]: 'vaoo' });
  const bytes = noise(300_000);
  const at = Date.UTC(2025, 4, 6);
  const { status, body } = await open(bea, bytes.length, { name: 'Vacanza al mare.JPG', class_ids: [doc], modified_at: at, sha256: sha256(bytes).toUpperCase() });
  assert.equal(status, 201);
  assert.deepEqual({ ...body, id: '', expires_at: 0 }, { id: '', offset: 0, size: 300_000, expires_at: 0, file: null });
  assert.ok(Math.abs(body.expires_at - Date.now() - 2 * DAY) < 5000);

  const first = await send(bea, body.id, 0, bytes.subarray(0, 100_000));
  assert.deepEqual([first.status, first.body.offset, first.body.file], [200, 100_000, null]);
  assert.equal((await bea.get(`/uploads/${body.id}`)).body.offset, 100_000);
  const last = await send(bea, body.id, 100_000, bytes.subarray(100_000));
  const file = last.body.file as FileJson;
  assert.equal(last.body.offset, 300_000);
  assert.deepEqual(
    { ...file, id: '', created_at: 0, updated_at: 0, media: null, has_thumbnail: false },
    {
      id: '', name: 'Vacanza al mare.JPG', ext: 'jpg', mime: 'image/jpeg', kind: 'image', size: 300_000, sha256: sha256(bytes), rev: 1, class_ids: [doc], subclass_ids: [], owner_id: bea.id,
      placed: true, folder_id: null, fs_name: 'Vacanza al mare.JPG', created_at: 0, modified_at: at, updated_at: 0, trashed_at: null, trashed_by: null, media: null,
      has_thumbnail: false, can: { edit: true, delete: true },
    },
  );
  sameBytes(stored(nass, file.id), bytes);
  assert.deepEqual(onDisk(nass), { objects: [body.id], parts: [] });

  for (const [offset, chunk] of [[100_000, bytes.subarray(100_000)], [0, bytes], [300_000, Buffer.alloc(0)]] as const) {
    const again = await send(bea, body.id, offset, chunk);
    assert.deepEqual([again.status, again.body.offset, again.body.file.id], [200, 300_000, file.id]);
  }
  assert.equal((await bea.get(`/uploads/${body.id}`)).body.file.id, file.id);
  assert.equal((await bea.get('/files')).body.items.length, 1);
  const log = nass.ctx.db.all("SELECT user_id, action, target_id, target_name, detail FROM activity WHERE action LIKE 'file.%'").map((row) => ({ ...row }));
  assert.deepEqual(log, [{ user_id: bea.id, action: 'file.upload', target_id: file.id, target_name: 'Vacanza al mare.JPG', detail: '{"size":300000}' }]);
});

test('un file vuoto nasce subito', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const { status, body } = await open(bea, 0, { name: 'vuoto.txt' });
  assert.equal(status, 201);
  assert.deepEqual([body.offset, body.size, body.file!.size, body.file!.sha256, body.file!.name], [0, 0, 0, sha256(''), 'vuoto.txt']);
  assert.equal(stored(nass, body.file!.id).length, 0);
});

test('due richieste uguali nello stesso momento non creano due file', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  for (const size of [0, 5000]) {
    const body = { client_ref: randomUUID(), name: `insieme ${size}.bin` };
    const replies = await Promise.all(Array.from({ length: 6 }, () => open(bea, size, body)));
    assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 200, 200, 200, 200, 201]);
    assert.equal(new Set(replies.map((reply) => reply.body.id)).size, 1);
    if (size === 0) assert.equal(new Set(replies.map((reply) => reply.body.file!.id)).size, 1);
  }
  assert.equal(nass.ctx.db.get('SELECT count(*) AS n FROM files')!['n'], 1);
  assert.equal(nass.ctx.db.get('SELECT count(*) AS n FROM uploads')!['n'], 2);
});

test('più indietro si può ripartire, più avanti no', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const bytes = noise(200_000);
  const { id } = (await open(bea, bytes.length)).body;
  await send(bea, id, 0, bytes.subarray(0, 70_000));
  assert.deepEqual(refused(await send(bea, id, 90_000, bytes.subarray(90_000)), 409, 'offset_mismatch').body.error.details, { offset: 70_000 });
  assert.equal((await send(bea, id, 0, bytes.subarray(0, 50_000))).body.offset, 70_000, 'un pezzo già arrivato non fa danni');
  assert.equal((await send(bea, id, 60_000, bytes.subarray(60_000, 80_000))).body.offset, 80_000);
  // Gli invii in background di iOS sanno mandare solo il file intero.
  const done = await send(bea, id, 0, bytes);
  assert.equal(done.body.file.sha256, sha256(bytes));
  sameBytes(stored(nass, done.body.file.id), bytes);
});

test('Upload-Offset assente o senza senso', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const { id } = (await open(bea, 10)).body;
  for (const offset of [null, '', '-1', '1.5', 'zero', '1e3', '99999999999999999999']) refused(await send(bea, id, offset, Buffer.from('ciao')), 400, 'bad_request');
  assert.deepEqual(refused(await send(bea, id, '999999999999999', Buffer.from('ciao')), 409, 'offset_mismatch').body.error.details, { offset: 0 });
  assert.equal((await bea.get(`/uploads/${id}`)).body.offset, 0);
});

test('i byte in più si rifiutano e non restano, nemmeno se la lunghezza non era dichiarata', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const bytes = noise(3_000_000);
  const { id } = (await open(bea, bytes.length)).body;
  await send(bea, id, 0, bytes.subarray(0, 1000));
  refused(await send(bea, id, 1000, noise(bytes.length)), 413, 'too_large');
  assert.equal(part(nass, id)!.length, 1000);

  // Senza lunghezza ci si accorge solo quando i byte sono troppi: il file intero, a quel punto, sembrerebbe arrivato.
  const wire = new Wire(nass).begin(bea, 'PATCH', `/uploads/${id}`, { 'Upload-Offset': 1000, 'Transfer-Encoding': 'chunked' });
  const chunk = noise(500_000);
  for (let i = 0; i < 7; i++) void wire.write(Buffer.concat([Buffer.from(`${chunk.length.toString(16)}\r\n`), chunk, Buffer.from('\r\n')]));
  void wire.write('0\r\n\r\n');
  assert.equal((await wire.reply())!.body.error.code, 'too_large');
  wire.close();
  await until('la richiesta finisce', () => !isActive(id));
  sameBytes(part(nass, id), bytes.subarray(0, 1000));
  assert.equal((await bea.get(`/uploads/${id}`)).body.file, null);
  assert.equal((await send(bea, id, 1000, bytes.subarray(1000))).body.file.sha256, sha256(bytes));
});

test('se la connessione cade, ciò che è arrivato resta', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const bytes = noise(4_000_000);
  const { id } = (await open(bea, bytes.length)).body;
  const wire = new Wire(nass).patch(bea, id, 0, bytes.length);
  // In due volte: se la connessione cadesse con la finestra di ricezione piena il server non lo saprebbe, come con un telefono sparito.
  await wire.write(bytes.subarray(0, 2_300_000));
  await until('arrivano i primi byte', () => (part(nass, id)?.length ?? 0) >= 2_000_000);
  await wait(50);
  await wire.write(bytes.subarray(2_300_000, 2_500_000));
  await wait(50);
  wire.drop();
  await until('il server si accorge', () => !isActive(id));
  const { offset } = (await bea.get<UploadState>(`/uploads/${id}`)).body;
  assert.equal(offset, part(nass, id)!.length);
  assert.equal(offset, 2_500_000, 'anche i byte non ancora scritti quando è caduta');
  assert.equal((await send(bea, id, offset, bytes.subarray(offset))).body.file.sha256, sha256(bytes));
});

test('una PATCH nuova prende il posto di una rimasta aperta', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const bytes = noise(2_000_000);
  const { id } = (await open(bea, bytes.length)).body;
  // Una connessione muta: per il server è ancora viva.
  const mute = new Wire(nass).patch(bea, id, 0, bytes.length);
  await mute.write(bytes.subarray(0, 1_200_000));
  await until('arrivano i primi byte', () => (part(nass, id)?.length ?? 0) > 0);
  // Due nello stesso momento: ne resta una sola, e nessuna mescola i propri byte a quelli delle altre.
  const others = [new Wire(nass).patch(bea, id, 0, bytes.length), new Wire(nass).patch(bea, id, 0, bytes.length)];
  for (const wire of others) await wire.write(bytes.subarray(0, 1000));
  assert.equal(await mute.reply(), null, 'la prima connessione è stata chiusa');
  await until('ne resta una', () => others.filter((wire) => wire.closed).length === 1);
  const started = Date.now();
  const done = await send(bea, id, 0, bytes);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.file.sha256, sha256(bytes));
  sameBytes(stored(nass, done.body.file.id), bytes);
  assert.ok(Date.now() - started < 1000);
  await until('sono chiuse tutte', () => others.every((wire) => wire.closed));
});

test('un telefono sparito senza chiudere non tiene occupato il caricamento', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  t.after(() => void (TIMES.silence = 60_000));
  TIMES.silence = 150;
  const { id } = (await open(bea, 1_000_000)).body;
  const wire = new Wire(nass).patch(bea, id, 0, 1_000_000);
  await wire.write(noise(1000));
  await until('comincia', () => isActive(id));
  assert.equal(await wire.reply(), null, 'la connessione muta si chiude');
  await until('il caricamento si libera', () => !isActive(id));
  assert.equal((await bea.get(`/uploads/${id}`)).body.offset, 1000);

  // Fuori dal corpo di un caricamento la stessa connessione può restare ferma più a lungo.
  const calm = new Wire(nass).patch(bea, id, 1000, 10);
  await calm.write(noise(10));
  assert.equal((await calm.reply())!.body.offset, 1010);
  await wait(400);
  assert.equal(calm.closed, false);
  calm.close();
});

test('gli errori decisi mentre il corpo arriva non chiudono la connessione', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const { id } = (await open(bea, 5_000_000)).body;
  const wire = new Wire(nass).patch(bea, id, 4_000_000, 1_000_000);
  const early = (await wire.reply())!;
  assert.deepEqual([early.status, early.body.error.code, early.headers['connection']], [409, 'offset_mismatch', 'keep-alive']);
  // Chi stava inviando finisce, e la stessa connessione serve ancora.
  await wire.write(noise(1_000_000));
  wire.begin(bea, 'GET', `/uploads/${id}`, {});
  assert.equal((await wire.reply())!.body.offset, 0);
  wire.close();
});

// ---------------------------------------------------------------- Ripartire da ciò che c'è

test('il server si riavvia con tutti i byte arrivati e nessun file: basta chiedere', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const bytes = noise(400_000);
  const complete = async (): Promise<string> => {
    const { id } = (await open(bea, bytes.length)).body;
    writeFileSync(nass.ctx.store.part(id), bytes);
    return id;
  };

  const seen = await complete();
  const state = (await bea.get<UploadState>(`/uploads/${seen}`)).body;
  assert.deepEqual([state.offset, state.file], [bytes.length, null], 'risponde subito, senza aspettare');
  await until('il file nasce', async () => (await bea.get(`/uploads/${seen}`)).body.file);

  // La PATCH vuota aspetta la fine e dà la risposta definitiva; anche quella con tutto il file, che non viene riscritto.
  for (const body of [Buffer.alloc(0), bytes]) {
    const id = await complete();
    const done = await send(bea, id, body.length ? 0 : bytes.length, body);
    assert.equal(done.body.file.sha256, sha256(bytes));
    sameBytes(stored(nass, done.body.file.id), bytes);
  }
  assert.equal((await bea.get('/files')).body.items.length, 3);
  assert.deepEqual(onDisk(nass).parts, []);
});

test('il server si ferma tra lo spostamento del contenuto e la registrazione: non si rimanda nulla', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const bytes = noise(50_000);
  for (const ask of ['GET', 'PATCH', 'POST'] as const) {
    const body = { client_ref: randomUUID(), name: `${ask}.bin` };
    const { id } = (await open(bea, bytes.length, body)).body;
    writeFileSync(nass.ctx.store.part(id), bytes);
    assert.equal(await nass.ctx.store.adopt(nass.ctx.store.part(id), id), id);
    if (ask === 'GET') assert.equal((await bea.get(`/uploads/${id}`)).body.offset, bytes.length);
    if (ask === 'PATCH') assert.equal((await send(bea, id, bytes.length, Buffer.alloc(0))).body.file.sha256, sha256(bytes));
    if (ask === 'POST') assert.equal((await open(bea, bytes.length, body)).body.offset, bytes.length);
    await until('il file nasce', async () => (await bea.get(`/uploads/${id}`)).body.file);
    sameBytes(stored(nass, (await bea.get(`/uploads/${id}`)).body.file.id), bytes);
  }
  assert.equal(onDisk(nass).objects.length, 3);
});

test('l\'impronta persa in un riavvio si ricalcola dal disco', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const bytes = noise(1_500_000);
  const { id } = (await open(bea, bytes.length, { sha256: sha256(bytes) })).body;
  await send(bea, id, 0, bytes.subarray(0, 700_000));
  forgetProgress(id);
  assert.equal((await send(bea, id, 700_000, bytes.subarray(700_000))).body.file.sha256, sha256(bytes));
});

test('un .part più lungo del dovuto non vale nulla', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const bytes = noise(1000);
  const { id } = (await open(bea, bytes.length)).body;
  writeFileSync(nass.ctx.store.part(id), noise(2000));
  assert.equal((await bea.get(`/uploads/${id}`)).body.offset, 0);
  assert.equal((await send(bea, id, 0, bytes)).body.file.sha256, sha256(bytes));
});

test('se il database non riesce a scrivere il contenuto resta, e si riprova senza rimandarlo', async (t) => {
  const nass = await startNass(t, { config: { logLevel: 'silent' } });
  const bea = nass.user('bea');
  const bytes = noise(20_000);
  const { id } = (await open(bea, bytes.length)).body;
  nass.ctx.db.raw.exec("CREATE TRIGGER guasto BEFORE INSERT ON files BEGIN SELECT RAISE(ABORT, 'guasto'); END");
  refused(await send(bea, id, 0, bytes), 500, 'internal');
  assert.deepEqual(onDisk(nass), { objects: [id], parts: [] });
  assert.deepEqual((await bea.get(`/uploads/${id}`)).body.offset, bytes.length);
  await until('anche il secondo tentativo fallisce', () => !isActive(id));
  nass.ctx.db.raw.exec('DROP TRIGGER guasto');
  assert.equal((await send(bea, id, bytes.length, Buffer.alloc(0))).body.file.sha256, sha256(bytes));
});

// ---------------------------------------------------------------- Disco pieno

test('disco pieno a metà di un pezzo: 507, e ciò che è entrato resta', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const bytes = noise(3_000_000);
  const { id } = (await open(bea, bytes.length)).body;

  const handle = await openFile(nass.ctx.store.dir, 'r');
  const proto = Object.getPrototypeOf(handle);
  await handle.close();
  const { write } = proto;
  t.after(() => void (proto.write = write));
  let room = 1_300_000;
  proto.write = function limited(this: unknown, buffer: Buffer, offset: number, length: number, position: number) {
    if (room <= 0) return Promise.reject(Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }));
    const size = Math.min(length, room);
    room -= size;
    return write.call(this, buffer, offset, size, position);
  };
  refused(await send(bea, id, 0, bytes), 507, 'insufficient_storage');
  proto.write = write;
  sameBytes(part(nass, id), bytes.subarray(0, 1_300_000));
  assert.equal((await send(bea, id, 1_300_000, bytes.subarray(1_300_000))).body.file.sha256, sha256(bytes));
});

test('lo spazio libero minimo si controlla prima di cominciare e a ogni pezzo', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  let free = 1_000_000;
  nass.ctx.store.disk = async () => ({ total: 10_000_000, free });
  nass.ctx.config.minFreeBytes = 400_000;
  refused(await open(bea, 700_000), 507, 'insufficient_storage');
  const { id } = (await open(bea, 600_000)).body;
  free = 900_000;
  refused(await send(bea, id, 0, noise(300_000)), 507, 'insufficient_storage');
  free = 1_000_000;
  assert.equal((await send(bea, id, 0, noise(300_000))).body.offset, 300_000);
  // I byte già arrivati non servono più.
  free = 700_000;
  assert.equal((await send(bea, id, 300_000, noise(300_000))).body.offset, 600_000);
});

// ---------------------------------------------------------------- Rinunciare

test('annullare: si può ripetere, libera lo spazio e chiude chi stava inviando', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const { id } = (await open(bea, 2_000_000)).body;
  const wire = new Wire(nass).patch(bea, id, 0, 2_000_000);
  await wire.write(noise(1_500_000));
  await until('arrivano i primi byte', () => (part(nass, id)?.length ?? 0) > 0);
  assert.equal((await bea.delete(`/uploads/${id}`)).status, 204);
  assert.deepEqual(onDisk(nass), { objects: [], parts: [] });
  assert.equal(await wire.reply(), null);
  assert.equal((await bea.delete(`/uploads/${id}`)).status, 204);
  refused(await bea.get(`/uploads/${id}`), 410, 'upload_expired');
  refused(await send(bea, id, 0, noise(10)), 410, 'upload_expired');
  assert.deepEqual(onDisk(nass), { objects: [], parts: [] });
});

test('annullare un caricamento finito non tocca il file', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const file = await bea.upload('resta.txt', 'ciao');
  const { id } = nass.ctx.db.get<{ id: string }>('SELECT id FROM uploads')!;
  assert.equal((await bea.delete(`/uploads/${id}`)).status, 204);
  assert.equal((await bea.get(`/uploads/${id}`)).body.file.id, file.id);
});

test('dopo una rinuncia lo stesso client_ref ricomincia con un id nuovo', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const body = { client_ref: randomUUID() };
  const first = (await open(bea, 1000, body)).body;
  await send(bea, first.id, 0, noise(500));
  await bea.delete(`/uploads/${first.id}`);
  const second = await open(bea, 1000, body);
  assert.deepEqual([second.status, second.body.offset], [201, 0]);
  assert.notEqual(second.body.id, first.id);
  assert.equal(nass.ctx.db.get('SELECT count(*) AS n FROM uploads')!['n'], 1);
});

// ---------------------------------------------------------------- Stesso client_ref

test('richiedere lo stesso caricamento lo tiene in vita, guardare a che punto è no', async (t) => {
  let clock = Date.now();
  const nass = await startNass(t, { now: () => clock });
  const bea = nass.user('bea');
  const body = { client_ref: randomUUID() };
  const { id } = (await open(bea, 100, body)).body;
  clock += 47 * 60 * 60_000;
  const again = await open(bea, 100, body);
  assert.deepEqual([again.status, again.body.id, again.body.expires_at], [200, id, clock + 2 * DAY]);
  const renewed = again.body.expires_at;
  clock += 60 * 60_000;
  assert.equal((await bea.get(`/uploads/${id}`)).body.expires_at, renewed);
});

test('la stessa richiesta riprende da dov\'era, con i dati della prima', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const doc = nass.klass('files', 'Documenti', { [bea.id]: 'vaoo' });
  const altro = nass.klass('files', 'Altro', { [bea.id]: 'vaoo' });
  const body = { client_ref: randomUUID(), modified_at: 1_700_000_000_000 };
  const bytes = noise(5000);
  const first = (await open(bea, 5000, { ...body, name: 'una volta.bin', class_ids: [doc] })).body;
  await send(bea, first.id, 0, bytes.subarray(0, 2000));
  const again = await open(bea, 5000, { ...body, name: 'due volte.bin', class_ids: [altro], folder_id: 'unplaced' });
  assert.deepEqual([again.status, again.body.id, again.body.offset, again.body.size], [200, first.id, 2000, 5000]);
  const { file } = (await send(bea, first.id, 2000, bytes.subarray(2000))).body;
  assert.deepEqual([file.name, file.class_ids, file.placed], ['una volta.bin', [doc], true]);
  const late = await open(bea, 5000, body);
  assert.deepEqual([late.status, late.body.file!.id, late.body.offset], [200, file.id, 5000]);
  assert.equal((await bea.get('/files')).body.items.length, 1);
});

test('se il contenuto è un altro si riparte da zero, senza mescolare vecchio e nuovo', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const doc = nass.klass('files', 'Documenti', { [bea.id]: 'vaoo' });
  const body = { client_ref: randomUUID(), name: 'appunti.bin', class_ids: [doc], modified_at: 1_750_000_000_000 };
  const used = async (): Promise<number> => (await bea.get('/bootstrap')).body.me.used_bytes;
  const [old, fresh] = [noise(5000), noise(3000)];
  const first = (await open(bea, 5000, body)).body;
  await send(bea, first.id, 0, old.subarray(0, 4000));

  const shorter = await open(bea, 3000, { ...body, name: 'altro.bin', class_ids: [] });
  assert.deepEqual([shorter.status, shorter.body.id, shorter.body.offset, shorter.body.size], [200, first.id, 0, 3000]);
  assert.equal(part(nass, first.id), null);
  assert.equal(await used(), 3000);
  for (const change of [{ modified_at: 1_750_000_060_000 }, { modified_at: null }, { modified_at: 1_750_000_060_000, sha256: sha256(fresh) }]) {
    await send(bea, first.id, 0, old.subarray(0, 1000));
    const newer = await open(bea, 3000, { ...body, ...change });
    assert.deepEqual([newer.body.id, newer.body.offset], [first.id, 0], JSON.stringify(change));
  }
  const { file } = (await send(bea, first.id, 0, fresh)).body;
  assert.deepEqual([file.sha256, file.name, file.class_ids, file.modified_at], [sha256(fresh), 'appunti.bin', [doc], 1_750_000_060_000]);
  // Già finito: la risposta è quel file, e tocca a chi carica accorgersi che non è il suo.
  const late = await open(bea, 4000, body);
  assert.deepEqual([late.status, late.body.file!.id, late.body.offset, late.body.size], [200, file.id, 3000, 3000]);
});

test('il contenuto cambia mentre qualcuno sta ancora inviando quello vecchio', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const body = { client_ref: randomUUID() };
  const { id } = (await open(bea, 2_000_000, body)).body;
  const wire = new Wire(nass).patch(bea, id, 0, 2_000_000);
  await wire.write(noise(1_500_000));
  await until('arrivano i primi byte', () => (part(nass, id)?.length ?? 0) > 0);
  const replies = await Promise.all(Array.from({ length: 8 }, () => open(bea, 1000, body)));
  for (const reply of replies) assert.deepEqual([reply.status, reply.body.id, reply.body.offset, reply.body.size], [200, id, 0, 1000]);
  assert.equal(await wire.reply(), null);
  const bytes = noise(1000);
  assert.equal((await send(bea, id, 0, bytes)).body.file.sha256, sha256(bytes));
});

// ---------------------------------------------------------------- Impronta e rifiuti finali

test('un\'impronta diversa da quella dichiarata annulla tutto', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const { id } = (await open(bea, 1000, { sha256: sha256('altro') })).body;
  refused(await send(bea, id, 0, noise(1000)), 422, 'checksum_mismatch');
  refused(await bea.get(`/uploads/${id}`), 410, 'upload_expired');
  refused(await send(bea, id, 0, noise(1000)), 410, 'upload_expired');
  assert.deepEqual(onDisk(nass), { objects: [], parts: [] });
  assert.deepEqual((await bea.get('/files')).body.items, []);
  assert.equal((await bea.get('/bootstrap')).body.me.used_bytes, 0);
});

test('un rifiuto che nessuno ha sentito arriva alla domanda successiva', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const hold = holdAdopt(nass);
  for (const ask of ['GET', 'PATCH', 'nessuno è sparito'] as const) {
    nass.ctx.settings.set('allow_unclassified', true);
    const bytes = noise(2000);
    const { id } = (await open(bea, bytes.length)).body;
    const wire = new Wire(nass).patch(bea, id, 0, bytes.length);
    await wire.write(bytes);
    await hold.reached();
    nass.ctx.settings.set('allow_unclassified', false);
    if (ask !== 'nessuno è sparito') {
      wire.drop();
      await wait(30);
    }
    hold.release();
    await until('il caricamento finisce', () => !isActive(id));
    if (ask === 'GET') refused(await bea.get(`/uploads/${id}`), 422, 'class_required');
    else if (ask === 'PATCH') refused(await send(bea, id, bytes.length, Buffer.alloc(0)), 422, 'class_required');
    else assert.equal((await wire.reply())!.body.error.code, 'class_required');
    refused(await bea.get(`/uploads/${id}`), 410, 'upload_expired');
    refused(await send(bea, id, bytes.length, Buffer.alloc(0)), 410, 'upload_expired');
    wire.close();
  }
  assert.deepEqual(onDisk(nass), { objects: [], parts: [] });
});

test('chi aspetta la registrazione riceve la risposta finale, e intanto un segno di vita', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  t.after(() => void (TIMES.sign = 15_000));
  TIMES.sign = 40;
  const hold = holdAdopt(nass);

  for (const outcome of ['bene', 'male'] as const) {
    const bytes = noise(100_000);
    const { id } = (await open(bea, bytes.length, { name: `${outcome}.bin` })).body;
    const first = new Wire(nass).patch(bea, id, 0, bytes.length);
    await first.write(bytes);
    await hold.reached();
    // Il telefono ha cambiato rete: la prima connessione per il server è ancora viva, ma nessuno la ascolta. Arrivano due pezzi vuoti.
    const second = new Wire(nass).patch(bea, id, bytes.length, 0);
    const third = new Wire(nass).patch(bea, id, bytes.length, 0);
    assert.deepEqual((await bea.get<UploadState>(`/uploads/${id}`)).body.file, null);
    if (outcome === 'male') nass.ctx.settings.set('allow_unclassified', false);
    await until('arrivano i segni', () => [first, second, third].every((wire) => (void wire.reply(1).catch(() => {}), wire.signs.length >= 2)));
    hold.release();
    for (const wire of [first, second, third]) {
      const reply = (await wire.reply())!;
      if (outcome === 'bene') assert.deepEqual([reply.status, reply.body.file.sha256], [200, sha256(bytes)]);
      else assert.deepEqual([reply.status, reply.body.error.code], [422, 'class_required']);
      assert.ok(wire.signs.every((status) => status === 102));
      wire.close();
    }
  }
  assert.equal((await bea.get('/files')).body.items.length, 1);
  assert.equal(onDisk(nass).objects.length, 1);
});

test('annullare durante la registrazione: il file non nasce', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const hold = holdAdopt(nass);
  const { id } = (await open(bea, 1000)).body;
  const sending = send(bea, id, 0, noise(1000));
  await hold.reached();
  const cancelling = bea.delete(`/uploads/${id}`);
  await until('è annullato', () => nass.ctx.db.get('SELECT file_id FROM uploads')!['file_id'] === '');
  hold.release();
  assert.equal((await cancelling).status, 204);
  refused(await sending, 410, 'upload_expired');
  assert.deepEqual(onDisk(nass), { objects: [], parts: [] });
  assert.deepEqual((await bea.get('/files')).body.items, []);
});

test('la riga sparisce o cambia durante la registrazione: niente doppioni, e un contenuto già registrato non si tocca', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const hold = holdAdopt(nass);
  // Con la persona se ne vanno anche i suoi caricamenti.
  const { id: lost } = (await open(bea, 1000)).body;
  const first = send(bea, lost, 0, noise(1000));
  await hold.reached();
  nass.ctx.db.run('DELETE FROM uploads WHERE id = ?', lost);
  hold.release();
  refused(await first, 404, 'not_found');
  refused(await bea.get(`/uploads/${lost}`), 404, 'not_found');
  assert.deepEqual(onDisk(nass), { objects: [], parts: [] });
  assert.deepEqual((await bea.get('/files')).body.items, []);

  // Lo ha già registrato qualcun altro, per esempio un secondo server avviato per sbaglio sullo stesso archivio.
  const { id: taken } = (await open(bea, 1000)).body;
  const second = send(bea, taken, 0, noise(1000));
  await hold.reached();
  nass.ctx.db.run("UPDATE uploads SET file_id = 'un file' WHERE id = ?", taken);
  hold.release();
  refused(await second, 410, 'upload_expired');
  assert.deepEqual(onDisk(nass), { objects: [taken], parts: [] });
});

test('il telefono sparisce durante la registrazione: il file arriva lo stesso', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const hold = holdAdopt(nass);
  const bytes = noise(1000);
  const { id } = (await open(bea, 1000)).body;
  const wire = new Wire(nass).patch(bea, id, 0, 1000);
  await wire.write(bytes);
  await hold.reached();
  wire.drop();
  await wait(30);
  hold.release();
  await until('il file nasce', async () => (await bea.get(`/uploads/${id}`)).body.file);
  assert.equal((await bea.get(`/uploads/${id}`)).body.file.sha256, sha256(bytes));
});

test('sessione chiusa mentre i byte arrivano: 401, e non nasce nulla finché non si rientra', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const bytes = noise(1000);
  const { id } = (await open(bea, 1000)).body;
  const wire = new Wire(nass).patch(bea, id, 0, 1000);
  await wire.write(bytes.subarray(0, 500));
  // Che la sessione valga si guarda prima di aprire il file: da lì in poi ciò che arriva si tiene.
  await until('comincia', () => part(nass, id) !== null);
  nass.ctx.db.run('DELETE FROM sessions WHERE id = ?', bea.session);
  await wire.write(bytes.subarray(500));
  assert.equal((await wire.reply())!.status, 401);
  wire.close();
  assert.deepEqual(onDisk(nass).objects, []);
  const back = nass.login(bea.id);
  assert.equal((await send(back, id, 1000, Buffer.alloc(0))).body.file.sha256, sha256(bytes));
});

test('una persona eliminata mentre invia non lascia nulla nell\'archivio', async (t) => {
  const nass = await startNass(t, { config: { logLevel: 'silent' } });
  const ada = nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea');
  const { id } = (await open(bea, 1000)).body;
  const wire = new Wire(nass).patch(bea, id, 0, 1000);
  await wire.write(noise(500));
  await until('comincia', () => isActive(id));
  await ada.ok(204, 'DELETE', `/admin/users/${bea.id}`, { transfer_to: ada.id });
  await wire.write(noise(500));
  assert.equal((await wire.reply())!.status, 401);
  wire.close();
  assert.deepEqual(onDisk(nass).objects, []);
  assert.equal(nass.ctx.db.get('SELECT count(*) AS n FROM files')!['n'], 0);
});

test('spegnere il server aspetta chi sta registrando un file', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const { adopt } = nass.ctx.store;
  nass.ctx.store.adopt = async function slow(path: string, id?: string) {
    await wait(300);
    return adopt.call(this, path, id);
  };
  const { id } = (await open(bea, 1000)).body;
  const wire = new Wire(nass).patch(bea, id, 0, 1000);
  await wire.write(noise(1000));
  await until('comincia la registrazione', () => isActive(id) && part(nass, id)?.length === 1000);
  wire.drop();
  await nass.app.close();
  assert.ok(existsSync(nass.ctx.store.object(id)), 'il contenuto è al suo posto');
  nass.app.close = async () => {}; // già chiuso
});
