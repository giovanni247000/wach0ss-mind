import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { AdminClass } from '../src/admin/classes.ts';
import type { FolderJson } from '../src/files/folders.ts';
import type { FileJson } from '../src/files/model.ts';
import { sendText } from './file-help.ts';
import { startNass, type Client, type Nass } from './help.ts';
import { refused } from './upload-help.ts';

// Ada amministra; Bea lavora in Fatture e in Foto; Ciro vede solo Foto. Fatture ha due sottoclassi, Foto nessuna.
async function bench(nass: Nass) {
  const [ada, bea, ciro] = [nass.user('ada', { role: 'admin' }), nass.user('bea'), nass.user('ciro')];
  const bills = nass.klass('files', 'Fatture', { [bea.id]: 'va**' });
  const photos = nass.klass('files', 'Foto', { [bea.id]: 'va**', [ciro.id]: 'va**' });
  const divided = await ada.ok<AdminClass>(200, 'PATCH', `/admin/classes/${bills}`, { subclasses: { items: [{ name: 'Clienti' }, { name: 'Fornitori' }] } });
  const [clients, suppliers] = divided.subclasses.map((item) => item.id) as [string, string];
  return { ada, bea, ciro, bills, photos, clients, suppliers };
}
const namesOf = async (client: Client, classId: string): Promise<string[]> =>
  (await client.ok(200, 'GET', '/bootstrap')).classes.find((item: { id: string }) => item.id === classId)?.subclasses.map((item: { name: string }) => item.name);
const listed = async (client: Client, query: string): Promise<string> =>
  (await client.ok(200, 'GET', `/files?${query}`)).items.map((file: FileJson) => file.name).join(' ');

test('chi amministra crea, rinomina, riordina e toglie le sottoclassi; i file di una tolta restano nella classe', async (t) => {
  const nass = await startNass(t);
  const { ada, bea, ciro, bills, photos, clients, suppliers } = await bench(nass);
  assert.deepEqual([await namesOf(bea, bills), await namesOf(bea, photos), await namesOf(ciro, bills)], [['Clienti', 'Fornitori'], [], undefined]);
  const path = `/admin/classes/${bills}`;

  // Una richiesta ripetuta non raddoppia niente, e una sottoclasse creata intanto da un'altra schermata resta in fondo.
  const more = { subclasses: { items: [{ name: 'Tasse' }] } };
  const once = await ada.ok<AdminClass>(200, 'PATCH', path, more);
  assert.deepEqual(once.subclasses.map((item) => item.name), ['Tasse', 'Clienti', 'Fornitori']);
  assert.deepEqual(await ada.ok(200, 'PATCH', path, more), once);

  // Due si scambiano il nome.
  const swapped = await ada.ok<AdminClass>(200, 'PATCH', path, { subclasses: { items: [{ id: clients, name: 'Fornitori' }, { id: suppliers, name: 'Clienti' }] } });
  assert.deepEqual(swapped.subclasses.map(({ id, name }) => [id, name]), [[clients, 'Fornitori'], [suppliers, 'Clienti'], [once.subclasses[0]!.id, 'Tasse']]);

  refused(await ada.patch(path, { subclasses: { items: [{ name: 'uno' }, { name: 'UNO' }] } }), 409, 'name_taken');
  refused(await ada.patch(path, { subclasses: { items: [{ id: photos, name: 'x' }] } }), 422, 'validation');
  refused(await bea.patch(path, more), 403, 'forbidden');
  const event = nass.klass('calendar', 'Studio');
  refused(await ada.patch(`/admin/classes/${event}`, more), 422, 'validation');

  const file = await bea.upload('a.txt', 'a', { class_ids: [bills], subclass_ids: [clients] });
  const folder = await bea.ok<FolderJson>(201, 'POST', '/folders', { name: 'Conti', default_class_ids: [bills], default_subclass_ids: [clients] });
  const left = await ada.ok<AdminClass>(200, 'PATCH', path, { subclasses: { items: [], removed: [clients] } });
  assert.deepEqual(left.subclasses.map((item) => [item.name, item.item_count]), [['Clienti', 0], ['Tasse', 0]]);
  const after = await bea.ok<FileJson>(200, 'GET', `/files/${file.id}`);
  assert.deepEqual([after.class_ids, after.subclass_ids], [[bills], []]);
  assert.deepEqual((await bea.ok<FolderJson>(200, 'GET', `/folders/${folder.id}`)).default_subclass_ids, []);

  const made = await ada.ok<AdminClass>(201, 'POST', '/admin/classes', { area: 'files', name: 'Viaggi', color: '#0B6B74', icon: 'travel', subclasses: { items: [{ name: 'Mare' }] } });
  assert.deepEqual(made.subclasses.map((item) => item.name), ['Mare']);
  await ada.ok(204, 'DELETE', `/admin/classes/${made.id}`);
});

test('caricando, di una classe divisa va detta la sottoclasse; le app che non le conoscono caricano come prima', async (t) => {
  const nass = await startNass(t);
  const { ada, bea, bills, photos, clients, suppliers } = await bench(nass);
  const wish = { name: 'a.txt', class_ids: [bills] };
  const reply = refused(await sendText(bea, { ...wish, subclass_ids: [] }, 'a'), 422, 'class_required');
  assert.match(reply.body.error.message, /sottoclasse di “Fatture”/);
  refused(await sendText(bea, { ...wish, subclass_ids: ['01J00000000000000000000000'] }, 'a'), 422, 'validation');
  refused(await sendText(bea, { name: 'a.txt', class_ids: [photos], subclass_ids: [clients] }, 'a'), 422, 'validation');

  assert.deepEqual((await bea.upload('vecchia app.txt', 'a', { class_ids: [bills] })).subclass_ids, []);
  assert.deepEqual((await bea.upload('foto.txt', 'a', { class_ids: [photos], subclass_ids: [] })).subclass_ids, []);
  const both = await bea.upload('tutte e due.txt', 'a', { class_ids: [photos, bills], subclass_ids: [suppliers, clients] });
  assert.deepEqual([both.class_ids, both.subclass_ids], [[photos, bills], [clients, suppliers]]);

  // Una sottoclasse tolta mentre arrivano i byte non ferma il file.
  const opened = await bea.ok(201, 'POST', '/uploads', { client_ref: 'x', size: 1, name: 'lento.txt', class_ids: [bills], subclass_ids: [suppliers] });
  await ada.ok(200, 'PATCH', `/admin/classes/${bills}`, { subclasses: { items: [], removed: [suppliers] } });
  const done = await bea.fetch(`/uploads/${opened.id}`, { method: 'PATCH', body: 'a', headers: { 'Upload-Offset': '0', 'Content-Type': 'application/octet-stream' } });
  assert.deepEqual(((await done.json()) as { file: FileJson }).file.subclass_ids, []);
});

test('una cartella assegna classe e sottoclasse, anche a chi non le manda', async (t) => {
  const nass = await startNass(t);
  const { bea, bills, photos, clients, suppliers } = await bench(nass);
  const folder = await bea.ok<FolderJson>(201, 'POST', '/folders', { name: 'Conti', default_class_ids: [bills], default_subclass_ids: [clients] });
  assert.deepEqual([folder.default_class_ids, folder.default_subclass_ids], [[bills], [clients]]);
  const upload = async (extra: object): Promise<string[]> => (await bea.upload('a.txt', 'a', { folder_id: folder.id, ...extra })).subclass_ids;
  assert.deepEqual(await upload({ class_ids: null }), [clients], 'dall\'app File');
  assert.deepEqual(await upload({ class_ids: [bills] }), [clients], 'da un\'app fino alla 1.1');
  assert.deepEqual(await upload({ class_ids: [bills], subclass_ids: [suppliers] }), [suppliers], 'scelta a mano');

  const path = `/folders/${folder.id}`;
  assert.deepEqual((await bea.ok<FolderJson>(200, 'PATCH', path, { name: 'Casa' })).default_subclass_ids, [clients]);
  assert.deepEqual((await bea.ok<FolderJson>(200, 'PATCH', path, { default_subclass_ids: [suppliers] })).default_subclass_ids, [suppliers]);
  assert.deepEqual((await bea.ok<FolderJson>(200, 'PATCH', path, { default_class_ids: [photos] })).default_subclass_ids, []);
  assert.deepEqual((await bea.ok<FolderJson>(200, 'PATCH', path, { default_class_ids: [photos, bills] })).default_subclass_ids, [], 'non tornano da sole');
});

test('chi modifica un file ne cambia le sottoclassi; tolta la classe se ne vanno, e chi non vede la classe non le vede', async (t) => {
  const nass = await startNass(t);
  const { ada, bea, ciro, bills, photos, clients, suppliers } = await bench(nass);
  const file = await bea.upload('a.txt', 'a', { class_ids: [photos, bills], subclass_ids: [clients] });
  const path = `/files/${file.id}`;
  assert.deepEqual((await ciro.ok<FileJson>(200, 'GET', path)).subclass_ids, []);
  refused(await ciro.patch(path, { subclass_ids: [] }), 403, 'forbidden');

  const seq = nass.ctx.db.get<{ n: number }>('SELECT max(seq) AS n FROM changes')!.n;
  assert.deepEqual((await bea.ok<FileJson>(200, 'PATCH', path, { subclass_ids: [suppliers] })).subclass_ids, [suppliers]);
  assert.ok(nass.ctx.db.get<{ n: number }>('SELECT max(seq) AS n FROM changes')!.n > seq, 'gli altri telefoni lo vengono a sapere');
  assert.deepEqual((await bea.ok<FileJson>(200, 'PATCH', path, { class_ids: [photos] })).subclass_ids, []);
  refused(await bea.patch(path, { class_ids: [photos, bills], subclass_ids: [] }), 422, 'class_required');
  assert.deepEqual((await bea.ok<FileJson>(200, 'PATCH', path, { class_ids: [photos, bills] })).subclass_ids, [], 'da un\'app fino alla 1.1');

  const other = await bea.upload('b.txt', 'b', { class_ids: [photos], subclass_ids: [] });
  const classify = (body: object): Promise<any> => bea.ok(200, 'POST', '/files/batch', { op: 'classify', ids: [file.id, other.id], ...body });
  const now = async (): Promise<string[][]> => Promise.all([file, other].map(async ({ id }) => (await bea.ok<FileJson>(200, 'GET', `/files/${id}`)).subclass_ids));
  await classify({ class_ids: [bills], subclass_ids: [clients], mode: 'add' });
  assert.deepEqual(await now(), [[clients], [clients]]);
  await classify({ class_ids: [], subclass_ids: [suppliers], mode: 'add' });
  assert.deepEqual(await now(), [[clients, suppliers], [clients, suppliers]]);
  await classify({ class_ids: [], subclass_ids: [clients], mode: 'remove' });
  assert.deepEqual(await now(), [[suppliers], [suppliers]]);
  await classify({ class_ids: [bills], mode: 'remove' });
  assert.deepEqual(await now(), [[], []]);

  // La versione di prima, nel cestino, tiene le sue.
  const kept = await bea.upload('c.txt', 'c', { class_ids: [bills], subclass_ids: [clients] });
  await sendText(bea, { replace_file_id: kept.id, base_rev: kept.rev }, 'cc');
  assert.deepEqual((await bea.ok(200, 'GET', '/trash')).items.map((item: FileJson) => item.subclass_ids), [[clients]]);
  assert.equal((await ada.ok(200, 'GET', '/admin/classes')).items[0].subclasses[0].item_count, 1, 'il cestino non si conta');
});

test('gli elenchi si filtrano per sottoclasse, e per chi non ne ha', async (t) => {
  const nass = await startNass(t);
  const { bea, ciro, bills, photos, clients, suppliers } = await bench(nass);
  await bea.upload('a', 'a', { class_ids: [bills], subclass_ids: [clients] });
  await bea.upload('b', 'a', { class_ids: [bills, photos], subclass_ids: [suppliers] });
  await bea.upload('c', 'a', { class_ids: [bills] });
  await bea.upload('d', 'a', { class_ids: [photos] });
  const cases = { [`subclass=${clients}`]: 'a', [`subclass=${clients}&subclass=${suppliers}`]: 'a b', [`class=${bills}&subclass=none`]: 'c', [`class=${bills}&subclass=none&subclass=${clients}`]: 'a c', 'subclass=none': '' };
  for (const [query, names] of Object.entries(cases)) assert.equal(await listed(bea, query), names, query);
  assert.equal(await listed(ciro, `subclass=${suppliers}`), '', 'chi non vede la classe non la cerca');
  assert.equal(await listed(ciro, ''), 'b d');
});
