import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { newId } from '../src/core/ids.ts';
import type { FileJson } from '../src/files/model.ts';
import { versionName } from '../src/files/arrivals.ts';
import { isActive } from '../src/files/receive.ts';
import { cleanOrphans, cleanUploads, shiftUploads } from '../src/files/uploads.ts';
import { scenario, sendText } from './file-help.ts';
import { startNass, type Client, type Nass, type Reply } from './help.ts';
import { noise, onDisk, open, refused, send, stored, until, Wire, type UploadState } from './upload-help.ts';

// Chi può caricare che cosa, dove finisce e come si chiama (docs/API.md, 5.4). Il protocollo dei byte è in upload.test.ts.

const DAY = 24 * 60 * 60_000;
const usedBy = async (client: Client): Promise<number> => (await client.ok(200, 'GET', '/bootstrap')).me.used_bytes;
/** Tutti i byte meno l'ultimo, poi `meanwhile`, poi l'ultimo. */
async function sendAround(client: Client, wish: Record<string, unknown>, meanwhile: () => unknown): Promise<Reply> {
  const bytes = Buffer.from('contenuto lungo quanto basta');
  const { body } = await open(client, bytes.length, wish);
  await send(client, body.id, 0, bytes.subarray(0, -1));
  await meanwhile();
  return send(client, body.id, bytes.length - 1, bytes.subarray(-1));
}
const count = (nass: Nass, sql: string): number => nass.ctx.db.get<{ n: number }>(`SELECT count(*) AS n FROM ${sql}`)!.n;

// ---------------------------------------------------------------- Permessi

test('vettori U1-U7: classi e cartelle alla creazione', async (t) => {
  const nass = await startNass(t);
  const { people: { bea, ciro, dina }, ids, names } = scenario(nass);
  // U1
  assert.deepEqual(names((await sendText(bea, { name: 'a.txt', class_ids: ids('doc') }, 'x')).body.file.class_ids), 'doc');
  // U2: una classe che non può conoscere si comporta come una che non esiste.
  const never = await sendText(bea, { name: 'a.txt', class_ids: [newId()] }, 'x');
  for (const wish of [ids('ris'), ids('doc,ris')]) assert.deepEqual([(await sendText(bea, { name: 'a.txt', class_ids: wish }, 'x')).body], [never.body]);
  refused(never, 422, 'validation');
  // U3
  refused(await sendText(dina, { name: 'a.txt', class_ids: ids('doc') }, 'x'), 403, 'forbidden');
  refused(await sendText(dina, { name: 'a.txt', class_ids: ids('per,doc') }, 'x'), 403, 'forbidden');
  // U4: nell'ordine della cartella, perché la prima è la principale.
  for (const defaults of ['doc,fat', 'fat,doc']) {
    const folder = await bea.ok(201, 'POST', '/folders', { name: defaults, default_class_ids: ids(defaults) });
    const { file } = (await sendText(bea, { name: 'a.txt', class_ids: [], folder_id: folder.id }, 'x')).body;
    assert.deepEqual([names(file.class_ids), file.folder_id, file.placed], [defaults, folder.id, true]);
  }
  // U5, U6: i predefiniti senza `add` si scartano.
  const folder = await dina.ok(201, 'POST', '/folders', { name: 'Mia' });
  nass.ctx.db.run('INSERT INTO folder_classes (folder_id, class_id, position) VALUES (?, ?, 0)', folder.id, ids('doc')[0]!);
  for (const wish of [{ folder_id: folder.id }, {}, { class_ids: null }, { folder_id: 'unplaced' }]) {
    nass.ctx.settings.set('allow_unclassified', true);
    const { status, body } = await sendText(dina, { name: 'a.txt', ...wish }, 'x');
    assert.deepEqual([status, body.file.class_ids, body.file.owner_id], [200, [], dina.id]);
    for (const other of [bea, ciro]) refused(await other.get(`/files/${body.file.id}`), 404, 'not_found');
    nass.ctx.settings.set('allow_unclassified', false);
    refused(await sendText(dina, { name: 'a.txt', ...wish }, 'x'), 422, 'class_required');
  }
  // U7
  const hers = await ciro.ok(201, 'POST', '/folders', { name: 'Di Ciro' });
  const hidden = await sendText(bea, { name: 'a.txt', class_ids: ids('doc'), folder_id: hers.id }, 'x');
  refused(hidden, 404, 'not_found');
  assert.deepEqual(hidden.body, (await sendText(bea, { name: 'a.txt', class_ids: ids('doc'), folder_id: newId() }, 'x')).body);
});

test('una cartella che assegna una classe personale non pubblica mai nulla in silenzio', async (t) => {
  const nass = await startNass(t);
  const { people: { bea, ciro }, ids, names } = scenario(nass);
  const folder = await bea.ok(201, 'POST', '/folders', { name: 'Referti', default_class_ids: ids('per,doc') });
  const before = (await sendText(bea, { name: 'a.txt', folder_id: folder.id }, 'x')).body.file;
  assert.equal(names(before.class_ids), 'per,doc');
  // Le tolgono `add` sulla classe personale: con la sola "doc" il file lo vedrebbero tutti.
  nass.grant(bea.id, ids('per')[0]!, 'v-oo');
  const after = (await sendText(bea, { name: 'b.txt', folder_id: folder.id }, 'x')).body.file;
  assert.deepEqual([after.class_ids, after.folder_id], [[], folder.id]);
  refused(await ciro.get(`/files/${after.id}`), 404, 'not_found');
  nass.ctx.settings.set('allow_unclassified', false);
  refused(await sendText(bea, { name: 'c.txt', folder_id: folder.id }, 'x'), 422, 'class_required');
});

test('vettori U8-U11: sostituire un file', async (t) => {
  const nass = await startNass(t);
  const { people: { bea, ciro, dina }, files, names } = scenario(nass);
  const f1 = files[1]!;
  const before = await bea.ok<FileJson>(200, 'GET', `/files/${f1}`);
  const [beaUsed, ciroUsed] = [await usedBy(bea), await usedBy(ciro)];
  // U8: nome, classi e cartella mandati per errore non contano, nemmeno se non esistono.
  const wish = { replace_file_id: f1, base_rev: 1, name: 'altro.exe', class_ids: [newId()], folder_id: newId(), modified_at: Date.UTC(2026, 0, 2) };
  const { file } = (await sendText(ciro, wish, 'contenuto nuovo di Ciro')).body as { file: FileJson };
  assert.deepEqual([file.id, file.rev, file.owner_id, names(file.class_ids), file.name, file.size], [f1, 2, bea.id, 'doc', 'f1.pdf', 23]);
  assert.deepEqual([file.created_at, file.modified_at, stored(nass, f1).toString()], [before.created_at, Date.UTC(2026, 0, 2), 'contenuto nuovo di Ciro']);
  assert.deepEqual([await usedBy(bea) - beaUsed, await usedBy(ciro)], [23, ciroUsed], 'paga chi possiede il file; quello di prima è ancora nel cestino');
  // U9, U10, U11
  refused(await sendText(dina, { replace_file_id: f1, base_rev: 2 }, 'x'), 403, 'forbidden');
  const hidden = await sendText(bea, { replace_file_id: files[8], base_rev: 1 }, 'x');
  refused(hidden, 404, 'not_found');
  assert.deepEqual(hidden.body, (await sendText(bea, { replace_file_id: newId(), base_rev: 1 }, 'x')).body);
  const old = refused(await sendText(ciro, { replace_file_id: f1, base_rev: 1 }, 'x'), 409, 'conflict');
  assert.deepEqual(old.body.error.details, { current_rev: 2 });
  const late = await sendAround(ciro, { replace_file_id: f1, base_rev: 2 }, () => sendText(bea, { replace_file_id: f1, base_rev: 2 }, 'arrivo prima io'));
  assert.deepEqual([late.status, late.body.error.code, late.body.error.details], [409, 'conflict', { current_rev: 3 }]);
  assert.equal(stored(nass, f1).toString(), 'arrivo prima io');
  assert.deepEqual(onDisk(nass).parts, []);
});

test('vettore U12: ciò che cambia mentre i byte arrivano vale all\'ultimo byte', async (t) => {
  const nass = await startNass(t);
  const { people: { bea, ciro }, ids, files, names } = scenario(nass);
  const [doc, fat] = [ids('doc')[0]!, ids('fat')[0]!];
  const total = count(nass, 'files');
  refused(await sendAround(bea, { class_ids: [doc] }, () => nass.grant(bea.id, doc, 'v-oo')), 403, 'forbidden');
  nass.grant(bea.id, doc, 'vaoo');
  refused(await sendAround(bea, { class_ids: [doc] }, () => nass.grant(bea.id, doc, '----')), 422, 'validation');
  refused(await sendAround(ciro, { replace_file_id: files[7], base_rev: 1 }, () => nass.grant(ciro.id, fat, 'va--')), 403, 'forbidden');
  nass.grant(ciro.id, fat, 'va*-');
  refused(await sendAround(ciro, { replace_file_id: files[7], base_rev: 1 }, () => nass.grant(ciro.id, fat, '----')), 404, 'not_found');
  nass.grant(ciro.id, fat, 'va*-');
  const before = onDisk(nass).objects.length;
  // Il file da sostituire finisce nel cestino, o per sempre fuori dall'archivio.
  refused(await sendAround(bea, { replace_file_id: files[5], base_rev: 1 }, () => bea.ok(204, 'DELETE', `/files/${files[5]}`)), 404, 'not_found');
  const mine = nass.file(bea.id, 'mio.txt');
  refused(await sendAround(bea, { replace_file_id: mine, base_rev: 1 }, async () => {
    await bea.ok(204, 'DELETE', `/files/${mine}`);
    await bea.ok(204, 'DELETE', `/trash/${mine}`);
  }), 404, 'not_found');
  // Ha un altro proprietario: la sostituzione vale ancora, e paga lui.
  const passed = await sendAround(ciro, { replace_file_id: files[7], base_rev: 1 }, () => nass.ctx.db.run('UPDATE files SET owner_id = ? WHERE id = ?', ciro.id, files[7]!));
  assert.deepEqual([passed.status, passed.body.file.owner_id], [200, ciro.id]);
  // Senza classi e con la regola cambiata.
  refused(await sendAround(ciro, {}, () => nass.ctx.settings.set('allow_unclassified', false)), 422, 'class_required');
  assert.equal(count(nass, "files WHERE version_of IS NULL"), total);
  assert.deepEqual([onDisk(nass).objects.length, onDisk(nass).parts], [before + 1, []], 'dei rifiuti non resta un byte');
  assert.equal(names((await ciro.ok(200, 'GET', `/files/${files[7]}`)).class_ids), 'fat');
});

test('vettori U13-U14: ripetere una richiesta non mostra mai ciò che non si può più vedere', async (t) => {
  const nass = await startNass(t);
  const { people: { bea, ciro }, ids } = scenario(nass);
  const doc = ids('doc')[0]!;
  const wish = { client_ref: randomUUID(), name: 'a.txt', class_ids: [doc], size: 3 };
  const { body } = await bea.post('/uploads', wish);
  await send(bea, body.id, 0, Buffer.from('ciao').subarray(0, 3));
  // Rinominato da un altro: si vede com'è adesso.
  const { file } = await bea.ok(200, 'POST', '/uploads', wish);
  await ciro.ok(200, 'PATCH', `/files/${file.id}`, { name: 'rinominato' });
  assert.equal((await bea.ok(200, 'POST', '/uploads', wish)).file.name, 'rinominato.txt');
  assert.equal((await bea.ok(200, 'GET', `/uploads/${body.id}`)).file.name, 'rinominato.txt');

  nass.ctx.db.run('UPDATE files SET owner_id = ? WHERE id = ?', ciro.id, file.id);
  nass.grant(bea.id, doc, '----');
  for (const reply of [await bea.post('/uploads', wish), await bea.get(`/uploads/${body.id}`), await send(bea, body.id, 0, Buffer.from('cia'))]) {
    refused(reply, 410, 'upload_expired');
    assert.equal(JSON.stringify(reply.body).includes('rinominato'), false);
  }
  // Un caricamento è solo di chi lo ha creato, e lo stesso client_ref di un'altra persona è un'altra cosa.
  const hers = (await open(bea, 10)).body;
  for (const reply of [await ciro.get(`/uploads/${hers.id}`), await send(ciro, hers.id, 0, noise(10))]) refused(reply, 404, 'not_found');
  assert.deepEqual((await ciro.get(`/uploads/${hers.id}`)).body, (await ciro.get(`/uploads/${newId()}`)).body);
  assert.equal((await ciro.delete(`/uploads/${hers.id}`)).status, (await ciro.delete(`/uploads/${newId()}`)).status);
  assert.equal((await bea.get(`/uploads/${hers.id}`)).status, 200, 'non lo ha annullato');
  const other = await ciro.post('/uploads', wish);
  assert.deepEqual([other.status, other.body.id !== body.id], [201, true]);
});

test('i segnali vanno solo a chi vede il file, e chi carica lo trova nella sincronizzazione', async (t) => {
  const nass = await startNass(t);
  const { people: { ada, bea, ciro }, ids } = scenario(nass);
  const lives = await Promise.all([ada, bea, ciro].map((person) => person.live()));
  for (const live of lives) await live.drain();
  const rows = (): number => count(nass, 'changes');
  const before = rows();
  const { file } = (await sendText(bea, { name: 'referto.txt', class_ids: ids('per') }, 'x')).body;
  assert.deepEqual((await Promise.all(lives.map((live) => live.drain()))).map((signals) => signals.map((signal) => signal.topics.join())), [[], ['files'], []]);
  assert.equal(rows() - before, 1, 'una riga di diario sola, per Bea');
  // Un rifiuto non avvisa nessuno.
  await sendAround(bea, { class_ids: ids('doc') }, () => nass.grant(bea.id, ids('doc')[0]!, 'v---'));
  assert.deepEqual((await Promise.all(lives.map((live) => live.drain()))).flat(), []);
  for (const live of lives) live.close();
  assert.deepEqual(nass.ctx.db.all('SELECT action, target_id, user_id FROM activity WHERE target_id = ?', file.id).map((row) => ({ ...row })), [{ action: 'file.upload', target_id: file.id, user_id: bea.id }]);
});

// ---------------------------------------------------------------- Dove finisce e come si chiama

test('radice, "Da sistemare", una cartella, una cartella che sparisce', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const place = ({ body }: Reply): unknown[] => [body.file.folder_id, body.file.placed];
  assert.deepEqual(place(await sendText(bea, { name: 'a.txt' }, 'x')), [null, true]);
  assert.deepEqual(place(await sendText(bea, { name: 'a.txt', folder_id: null }, 'x')), [null, true]);
  assert.deepEqual(place(await sendText(bea, { name: 'a.txt', folder_id: 'unplaced' }, 'x')), [null, false]);
  const folder = await bea.ok(201, 'POST', '/folders', { name: 'Mia' });
  assert.deepEqual(place(await sendText(bea, { name: 'a.txt', folder_id: folder.id }, 'x')), [folder.id, true]);
  assert.deepEqual(place(await sendAround(bea, { folder_id: folder.id }, () => bea.ok(204, 'DELETE', `/folders/${folder.id}`))), [null, false]);
  for (const folder_id of ['root', '', 'x', 5, {}, []]) {
    const reply = refused(await sendText(bea, { name: 'a.txt', folder_id }, 'x'), 422, 'validation');
    assert.deepEqual(Object.keys(reply.body.error.details.fields), ['folder_id']);
  }
});

test('modello di nome: gli stessi risultati che mostra l\'app prima di caricare', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const modified_at = new Date(2026, 2, 9, 12).getTime();
  const named = async (template: string, name: string, extra: object = {}): Promise<string> => {
    const klass = nass.klass('files', `Bollette ${newId()}`, { [bea.id]: 'vaoo' }, { template });
    nass.ctx.db.run("UPDATE classes SET name = 'Bollette' WHERE id = ?", klass);
    const reply = await sendText(bea, { name, class_ids: [klass], modified_at, ...extra }, 'x');
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return reply.body.file.name;
  };
  assert.equal(await named('{data} {nome}', 'Bolletta luce.pdf'), '2026-03-09 Bolletta luce.pdf');
  assert.equal(await named('{data} {nome} - {classe} {anno}{mese}', 'gas.pdf'), '2026-03-09 gas - Bollette 202603.pdf');
  assert.equal(await named('{utente}/{nome}', 'gas.tar.gz'), 'Bea-gas.tar.gz');
  assert.equal(await named('{nome}.pdf', 'foto.jpg'), 'foto.pdf.jpg', 'l\'estensione originale resta sempre in fondo');
  assert.equal(await named('{Nome} {giorno} {} {nome', 'x.txt'), '{Nome} {giorno} {} {nome.txt', 'ciò che non è un segnaposto resta com\'è');
  assert.equal(await named('{nome}{nome}', '$& $1 {data}.txt'), '$& $1 {data}$& $1 {data}.txt', 'il nome non viene interpretato');
  assert.equal(await named('...', 'senza nulla.txt'), 'senza nulla.txt', 'un modello che non dà un nome si ignora');
  assert.equal(await named('{nome}', 'LEGGIMI'), 'LEGGIMI');
  const long = await named('{data} {nome}', `${'è'.repeat(300)}.pdf`);
  assert.deepEqual([long.length, long.slice(0, 12), long.slice(-5)], [200, '2026-03-09 è', 'è.pdf']);
  // Vale solo la classe principale, e il nome scritto da chi sostituisce un file non conta.
  const [plain, templated] = [nass.klass('files', 'Senza', { [bea.id]: 'vaoo' }), nass.klass('files', 'Con', { [bea.id]: 'vaoo' }, { template: 'X {nome}' })];
  assert.equal((await sendText(bea, { name: 'a.txt', class_ids: [plain, templated] }, 'x')).body.file.name, 'a.txt');
  assert.equal((await sendText(bea, { name: 'a.txt', class_ids: [templated, plain] }, 'x')).body.file.name, 'X a.txt');
});

test('il giorno nel nome è quello di chi chiede anche se è una domanda a far riprendere la registrazione', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const bills = nass.klass('files', 'Bollette', { [bea.id]: 'vaoo' }, { template: '{data} {nome}' });
  const { id } = (await open(bea, 3, { name: 'luce.pdf', class_ids: [bills], modified_at: Date.UTC(2026, 2, 9, 12) })).body;
  // I byte ci sono tutti, ma il server si era fermato prima di registrarli.
  writeFileSync(nass.ctx.store.part(id), 'abc');
  const ask = async (): Promise<UploadState> => (await (await bea.fetch(`/uploads/${id}`, { headers: { 'Time-Zone': 'Pacific/Kiritimati' } })).json()) as UploadState;
  await until('il file nasce', async () => (await ask()).file);
  assert.equal((await ask()).file!.name, '2026-03-10 luce.pdf');
});

test('nomi strani', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const cases: [string, string][] = [
    ['foto 🏖️👨‍👩‍👧.jpg', 'foto 🏖️👨‍👩‍👧.jpg'], ['../../etc/passwd', '-..-etc-passwd'], ['..\\..\\boot.ini', '-..-boot.ini'], ['CON', 'CON'], ['fine...', 'fine'],
    ['.nascosto', 'nascosto'], ['a\u0000b\nc\td.txt', 'abcd.txt'], ['\u202Egnp.exe', 'gnp.exe'], ['cafe\u0301.txt', 'caf\u00e9.txt'], ['  spazi  .txt', 'spazi  .txt'],
    ['مرحبا.pdf', 'مرحبا.pdf'], ["'; DROP TABLE files; --.txt", "'; DROP TABLE files; --.txt"], ['%s%n$(id)`id`.txt', '%s%n$(id)`id`.txt'],
  ];
  for (const [given, kept] of cases) {
    const { file } = (await sendText(bea, { name: given }, 'x')).body;
    assert.equal(file.name, kept);
    const response = await bea.fetch(`/files/${file.id}/content`);
    assert.equal(decodeURIComponent(/filename\*=UTF-8''(\S+)$/.exec(response.headers.get('content-disposition')!)![1]!), kept);
    assert.equal(await response.text(), 'x');
  }
  const long = (await sendText(bea, { name: `${'👨‍👩‍👧'.repeat(60)}.jpeg` }, 'x')).body.file.name as string;
  assert.ok(long.length <= 200 && long.endsWith('👨‍👩‍👧.jpeg'), 'non si spezza un\'emoji a metà');
  for (const name of ['...', '   ', '\u200e', '/', '', null, undefined]) {
    const reply = await sendText(bea, { name }, 'x');
    if (name === '/') assert.equal(reply.body.file.name, '-');
    else assert.deepEqual(Object.keys(refused(reply, 422, 'validation').body.error.details.fields), ['name'], String(name));
  }
});

test('tipi sbagliati ovunque: 422 con il nome del campo', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const good = { client_ref: 'x', name: 'a.txt', size: 1 };
  const wrong: [string, unknown[]][] = [
    ['client_ref', [undefined, null, '', 5, 'x'.repeat(201)]], ['name', [5, {}, [], 'x'.repeat(1001)]], ['size', [undefined, null, -1, 1.5, '1', NaN, 2 ** 53, 1e300]], ['mime', [5, {}]],
    ['modified_at', ['ieri', 1.5, 1e18, {}]], ['class_ids', ['x', {}, [5], ['x'], [null], Array(101).fill(newId())]], ['sha256', ['abc', 5, 'g'.repeat(64)]],
    ['replace_file_id', ['x', 5]], ['base_rev', ['1', 0, -1, 1.5]],
  ];
  for (const [field, values] of wrong) {
    for (const value of values) {
      const reply = await bea.post('/uploads', { ...good, [field]: value });
      assert.deepEqual(Object.keys(refused(reply, 422, 'validation').body.error.details.fields), [field], `${field}: ${JSON.stringify(value)}`);
    }
  }
  assert.deepEqual(Object.keys((await bea.post('/uploads', { ...good, replace_file_id: newId() })).body.error.details.fields), ['base_rev']);
  for (const body of ['{', '[]', 'null', '5']) {
    const response = await bea.fetch('/uploads', { method: 'POST', body });
    assert.ok([400, 422].includes(response.status), body);
  }
  assert.equal((await bea.post('/uploads', { ...good, sconosciuto: { a: 1 } })).status, 201);
  assert.equal(count(nass, 'uploads'), 1);
});

test('tipo e mime: contano i byte e l\'estensione, non ciò che dice il telefono', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const cases: [string, string | null, string, string, string][] = [
    ['a.pdf', 'text/html', '%PDF-1.7', 'document', 'application/pdf'], ['a.jpg', 'application/pdf', 'GIF89a', 'image', 'image/gif'],
    ['a.xyz', 'text/html', '\x01\x02', 'other', 'application/octet-stream'], ['a.xyz', 'image/svg+xml', '\x01\x02', 'other', 'application/octet-stream'],
    ['a.xyz', 'non è un tipo', '\x01\x02', 'other', 'application/octet-stream'], ['a.xyz', 'text/plain\r\nX: y', '\x01\x02', 'other', 'application/octet-stream'],
    ['a.xyz', 'application/x-mio', '\x01\x02', 'other', 'application/x-mio'], ['a.xyz', 'x'.repeat(5000), '\x01\x02', 'other', 'application/octet-stream'],
    ['a.zip', null, 'PK\x03\x04', 'archive', 'application/zip'], ['LEGGIMI', null, 'ciao\n', 'document', 'text/plain'], ['a.mov', null, '\0\0\0\x14ftypqt  \0\0\0\0', 'video', 'video/quicktime'],
  ];
  for (const [name, mime, text, kind, expected] of cases) {
    const { file } = (await sendText(bea, { name, mime }, text)).body;
    assert.deepEqual([file.kind, file.mime], [kind, expected], `${name} ${mime}`);
  }
});

// ---------------------------------------------------------------- Versioni e spazio

test('la versione di prima va nel cestino, ma non una ogni minuto', async (t) => {
  let clock = Date.now();
  const nass = await startNass(t, { now: () => clock });
  const { people: { bea, ciro }, files, names } = scenario(nass);
  const f1 = files[1]!;
  const folder = await bea.ok(201, 'POST', '/folders', { name: 'Lavoro' });
  await bea.ok(200, 'PUT', `/files/${f1}/placement`, { folder_id: folder.id });
  let rev = 1;
  const save = async (who: Client, text: string, minutes: number): Promise<void> => {
    clock += minutes * 60_000;
    const reply = await sendText(who, { replace_file_id: f1, base_rev: rev++, modified_at: clock }, text);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
  };
  const versions = async (): Promise<[string, string][]> => {
    const { items } = await bea.ok<{ items: FileJson[] }>(200, 'GET', '/trash');
    return items.map((item) => [item.trashed_by === bea.id ? 'bea' : 'ciro', stored(nass, item.id).toString()]);
  };
  await save(bea, 'uno', 1);
  assert.deepEqual(await versions(), [['bea', 'contenuto di f1.pdf']]);
  await save(bea, 'due', 5);
  await save(bea, 'tre', 4);
  assert.deepEqual(await versions(), [['bea', 'contenuto di f1.pdf']], 'la stessa persona sta ancora lavorando');
  assert.equal(onDisk(nass).objects.length, files.length, 'i contenuti intermedi non restano sul disco');
  await save(ciro, 'quattro', 0.5);
  assert.deepEqual(await versions(), [['ciro', 'tre'], ['bea', 'contenuto di f1.pdf']], 'quello che ha scritto un altro si tiene sempre');
  await save(bea, 'cinque', 0.5);
  assert.deepEqual((await versions())[0], ['bea', 'quattro']);
  await save(bea, 'sei', 11);
  assert.deepEqual((await versions())[0], ['bea', 'cinque']);

  const { items } = await bea.ok<{ items: FileJson[] }>(200, 'GET', '/trash');
  const first = items.at(-1)!;
  const day = new Intl.DateTimeFormat('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(first.modified_at).replaceAll('/', '.');
  assert.deepEqual([first.name, first.owner_id, names(first.class_ids), first.rev], [`f1 (versione del ${day}).pdf`, bea.id, 'doc', 1]);
  const restored = await bea.ok(200, 'POST', `/files/${first.id}/restore`);
  assert.deepEqual([restored.folder_id, restored.placed, restored.trashed_at], [folder.id, true, null]);
  assert.equal(await (await bea.fetch(`/files/${first.id}/content`)).text(), 'contenuto di f1.pdf');
  assert.equal(await (await bea.fetch(`/files/${f1}/content`)).text(), 'sei');
});

test('il nome di una versione tiene sempre la data e l\'estensione', () => {
  const at = Date.UTC(2026, 11, 24, 23, 30);
  assert.equal(versionName('Contratto.pdf', at, 'UTC'), 'Contratto (versione del 24.12.2026).pdf');
  assert.equal(versionName('LEGGIMI', at, 'Europe/Zurich'), 'LEGGIMI (versione del 25.12.2026)', 'il giorno è quello di chi sostituisce il file');
  const long = versionName(`${'👨‍👩‍👧'.repeat(24)}.numbers`, at, 'UTC');
  assert.ok(long.length <= 200 && long.endsWith(' (versione del 24.12.2026).numbers'), long);
});

test('vettore U15: lo spazio conta anche ciò che sta arrivando', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea', { quota: 1000 });
  const both = await Promise.all([open(bea, 800), open(bea, 800)]);
  assert.deepEqual(both.map((reply) => reply.status).sort(), [201, 413]);
  assert.equal(both.find((reply) => reply.status === 413)!.body['error' as never]['code'], 'quota_exceeded');
  assert.equal(await usedBy(bea), 800, 'la richiesta rifiutata non occupa nulla');
  const { id } = both.find((reply) => reply.status === 201)!.body;
  refused(await open(bea, 201), 413, 'quota_exceeded');
  assert.equal((await open(bea, 200)).status, 201);
  await bea.ok(204, 'DELETE', `/uploads/${id}`);
  assert.equal(await usedBy(bea), 200);
  const { file } = (await sendText(bea, { name: 'a.txt' }, 'x'.repeat(800))).body;
  // Il cestino occupa spazio finché non si svuota.
  await bea.ok(204, 'DELETE', `/files/${file.id}`);
  refused(await open(bea, 1), 413, 'quota_exceeded');
  await bea.ok(204, 'DELETE', `/trash/${file.id}`);
  assert.equal((await open(bea, 800)).status, 201);
  // Un file vuoto entra sempre, e chi non ha un limite non ne ha.
  assert.equal((await open(bea, 0)).status, 201);
  assert.equal((await open(nass.user('ciro'), 5000)).status, 201);
});

test('lo spazio si controlla di nuovo alla fine, e una sostituzione la paga il proprietario', async (t) => {
  const nass = await startNass(t);
  const [bea, ciro] = [nass.user('bea', { quota: 100 }), nass.user('ciro', { quota: 10 })];
  const doc = nass.klass('files', 'Documenti', { [bea.id]: 'vaoo', [ciro.id]: 'va**' });
  const { file } = (await sendText(bea, { name: 'a.txt', class_ids: [doc] }, 'x'.repeat(40))).body;
  // Ciro ha solo 10 byte, ma il file è di Bea.
  const replaced = await sendText(ciro, { replace_file_id: file.id, base_rev: 1 }, 'y'.repeat(50));
  assert.equal(replaced.status, 200, JSON.stringify(replaced.body));
  assert.deepEqual([await usedBy(bea), await usedBy(ciro)], [90, 0]);
  const full = refused(await sendText(ciro, { replace_file_id: file.id, base_rev: 2 }, 'z'.repeat(11)), 413, 'quota_exceeded');
  assert.match(full.body.error.message, /Chi possiede il file/);
  // Il limite di chi paga si abbassa mentre i byte arrivano: conta il suo, non quello di chi invia.
  nass.ctx.db.run('UPDATE users SET quota_bytes = 1000 WHERE id = ?', bea.id);
  const wish = { replace_file_id: file.id, base_rev: 2 };
  refused(await sendAround(ciro, wish, () => nass.ctx.db.run('UPDATE users SET quota_bytes = 60 WHERE id = ?', bea.id)), 413, 'quota_exceeded');
  nass.ctx.db.run('UPDATE users SET quota_bytes = 1000 WHERE id = ?', bea.id);
  refused(await sendAround(bea, {}, () => nass.ctx.db.run('UPDATE users SET quota_bytes = 91 WHERE id = ?', bea.id)), 413, 'quota_exceeded');
  assert.equal(await usedBy(bea), 90);
  assert.equal(onDisk(nass).parts.length, 0);
});

test('salvare spesso lo stesso file non esaurisce lo spazio', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea', { quota: 100 });
  const { file } = (await sendText(bea, { name: 'a.txt' }, 'x'.repeat(30))).body;
  // Dopo la prima versione, ogni salvataggio libera il contenuto di prima: 30 + 30 restano, e i nuovi 30 prendono il posto dei vecchi.
  for (let rev = 1; rev <= 6; rev++) {
    const reply = await sendText(bea, { replace_file_id: file.id, base_rev: rev }, String(rev).repeat(30));
    assert.equal(reply.status, 200, `${rev}: ${JSON.stringify(reply.body)}`);
  }
  assert.equal(await usedBy(bea), 60);
});

// ---------------------------------------------------------------- Pulizie

test('i caricamenti fermi da 48 ore si buttano, quelli vivi no', async (t) => {
  let clock = Date.now();
  const nass = await startNass(t, { now: () => clock });
  const bea = nass.user('bea', { quota: 1000 });
  const [still, alive, slow] = [(await open(bea, 100)).body, (await open(bea, 100)).body, (await open(bea, 100)).body];
  for (const { id } of [still, alive, slow]) await send(bea, id, 0, noise(40));
  const done = (await sendText(bea, { name: 'finito.txt' }, 'x')).body;
  writeFileSync(nass.ctx.store.part(newId()), 'rimasto senza riga');
  writeFileSync(join(nass.dir, 'uploads', 'appunti.txt'), 'non è un caricamento');
  assert.equal(await cleanUploads(nass.ctx), 0);
  assert.equal(onDisk(nass).parts.length, 5, 'ciò che è recente non si tocca');

  clock += 47 * 60 * 60_000;
  assert.equal(await cleanUploads(nass.ctx), 0);
  await send(bea, alive.id, 40, noise(10));
  clock += 2 * 60 * 60_000;
  // Uno sta ancora ricevendo: la riga è vecchia, il telefono no.
  const wire = new Wire(nass).patch(bea, slow.id, 40, 60);
  await wire.write(noise(30));
  await until('la richiesta è in corso', () => isActive(slow.id));
  utimesSync(nass.ctx.store.part(alive.id), new Date(clock), new Date(clock));
  utimesSync(nass.ctx.store.part(slow.id), new Date(clock - 3 * DAY), new Date(clock - 3 * DAY));
  assert.equal(await cleanUploads(nass.ctx), 1);
  refused(await bea.get(`/uploads/${still.id}`), 410, 'upload_expired');
  refused(await send(bea, still.id, 40, noise(60)), 410, 'upload_expired');
  assert.equal((await bea.get(`/uploads/${alive.id}`)).body.offset, 50);
  assert.deepEqual(onDisk(nass).parts, [`${alive.id}.part`, `${slow.id}.part`, 'appunti.txt'].sort());
  await wire.write(noise(30));
  assert.equal((await wire.reply())!.status, 200);
  wire.close();
  assert.equal(await usedBy(bea), 201);

  // La risposta di un caricamento finito si può richiedere per 30 giorni.
  clock += 27 * DAY;
  await cleanUploads(nass.ctx);
  assert.equal((await bea.get(`/uploads/${done.id}`)).status, 200);
  clock += 2 * DAY;
  await cleanUploads(nass.ctx);
  refused(await bea.get(`/uploads/${done.id}`), 404, 'not_found');
  assert.equal((await bea.get(`/files/${done.file.id}`)).status, 200, 'il file resta');
});

test('gli oggetti senza riga si mettono da parte, e si buttano dopo 30 giorni', async (t) => {
  let clock = Date.now();
  const nass = await startNass(t, { now: () => clock });
  const bea = nass.user('bea');
  const { file } = (await sendText(bea, { name: 'vero.txt' }, 'vero')).body;
  const object = (text: string): string => {
    const id = newId();
    mkdirSync(dirname(nass.ctx.store.object(id)), { recursive: true });
    writeFileSync(nass.ctx.store.object(id), text);
    return id;
  };
  const orphan = object('forse serve ancora');
  // Un caricamento completo la cui registrazione si è interrotta: il contenuto è già al suo posto e aspetta la riga.
  const waiting = (await open(bea, 4)).body;
  mkdirSync(dirname(nass.ctx.store.object(waiting.id)), { recursive: true });
  writeFileSync(nass.ctx.store.object(waiting.id), 'ecco');
  mkdirSync(nass.ctx.store.cache('thumbs', 'zz'), { recursive: true });
  const thumbs = [`${file.id}-1-small.jpg`, `${file.id}-2-small.jpg`, `${newId()}-1-small.jpg`].map((name) => nass.ctx.store.cache('thumbs', join('zz', name)));
  for (const path of thumbs) writeFileSync(path, 'x');

  assert.equal(await cleanOrphans(nass.ctx), 0, 'appena arrivato: forse la transazione è ancora in corso');
  assert.deepEqual(thumbs.map((path) => existsSync(path)), [true, false, false], 'le miniature di file eliminati invece spariscono subito');
  clock += 25 * 60 * 60_000;
  const today = new Intl.DateTimeFormat('sv-SE').format(clock).replaceAll('-', '');
  assert.equal(await cleanOrphans(nass.ctx), 1);
  assert.deepEqual([existsSync(nass.ctx.store.object(orphan)), readdirSync(nass.ctx.store.lost(today))], [false, [orphan]]);
  assert.equal(await cleanOrphans(nass.ctx), 0);
  assert.equal((await bea.get(`/uploads/${waiting.id}`)).body.offset, 4);
  await until('si registra', async () => (await bea.get(`/uploads/${waiting.id}`)).body.file !== null);
  assert.equal(await (await bea.fetch(`/files/${file.id}/content`)).text(), 'vero');

  clock += 29 * DAY;
  await cleanOrphans(nass.ctx);
  assert.ok(existsSync(nass.ctx.store.lost(today, orphan)));
  clock += 2 * DAY;
  await cleanOrphans(nass.ctx);
  assert.deepEqual(readdirSync(nass.ctx.store.lost()), []);
});

test('l\'orologio che si corregge non fa sembrare vecchio ciò che è appena arrivato', async (t) => {
  // Un Raspberry senza orologio si accende con l'ora di giorni fa.
  let clock = Date.now() - 5 * DAY;
  const nass = await startNass(t, { now: () => clock });
  const bea = nass.user('bea');
  const since = clock;
  const { id } = (await open(bea, 100)).body;
  await send(bea, id, 0, noise(40));
  utimesSync(nass.ctx.store.part(id), new Date(clock), new Date(clock));
  clock += 5 * DAY;
  assert.equal(shiftUploads(nass.ctx, 5 * DAY, since), 1);
  await cleanUploads(nass.ctx);
  assert.equal((await bea.get(`/uploads/${id}`)).body.offset, 40);
});
