import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { Ctx } from '../src/core/context.ts';
import { resetSync } from '../src/files/changes.ts';
import { openCursor, sealCursor } from '../src/files/cursor.ts';
import { trimJournal, type SyncPage } from '../src/files/sync.ts';
import { addFile, Phone, readAll, scenario, sorted } from './file-help.ts';
import { startNass, type Client, type Nass } from './help.ts';

const DAY = 24 * 60 * 60_000;
const start = (person: Client, query = ''): Promise<SyncPage> => person.ok(200, 'GET', `/sync/files?${query}`);
const from = (person: Client, cursor: string, query = ''): Promise<SyncPage> => person.ok(200, 'GET', `/sync/files?cursor=${cursor}&${query}`);
const rows = (nass: Nass, person: Client): number => nass.ctx.db.get<{ n: number }>('SELECT count(*) AS n FROM changes WHERE user_id = ?', person.id)!.n;

test('ogni operazione arriva solo a chi vedeva o vede il file', async (t) => {
  const nass = await startNass(t);
  const { people, all, files, ids } = scenario(nass);
  const { ada, bea, ciro, dina } = people;
  const phones = all.map((person) => new Phone(person));
  const live = await Promise.all(all.map((person) => person.live()));
  const folder = (await bea.ok(201, 'POST', '/folders', { name: 'Casa', parent_id: null })).id;
  const [f1, f3, f4, f6] = [files[1]!, files[3]!, files[4]!, files[6]!];
  // U = aggiornato, D = tolto, R = si ricomincia, · = né novità né segnale. Le colonne: ada (amministra), bea, ciro, dina.
  const steps: [string, () => Promise<unknown> | unknown][] = [
    ['·  U  ·  ·', () => bea.ok(200, 'PATCH', `/files/${f3}`, { name: 'Diario' })],
    ['·  U  ·  ·', () => addFile(nass, bea.id, 'f11.pdf', ids('per'))],
    ['·  U  ·  ·', () => bea.ok(200, 'PATCH', `/files/${f3}`, { class_ids: ids('per,doc') })],
    ['·  U  ·  ·', () => bea.ok(200, 'PATCH', `/files/${f4}`, { class_ids: ids('per') })],
    ['U  U  U  U', () => bea.ok(200, 'PATCH', `/files/${f4}`, { class_ids: ids('doc') })],
    ['D  U  D  D', () => bea.ok(200, 'PATCH', `/files/${f4}`, { class_ids: ids('doc,per') })],
    ['U  D  U  D', () => ada.ok(200, 'PATCH', `/files/${f6}`, { class_ids: ids('ris') })],
    ['D  D  D  D', () => ciro.ok(204, 'DELETE', `/files/${f1}`)],
    ['U  U  U  U', () => bea.ok(200, 'POST', `/files/${f1}/restore`)],
    ['·  U  ·  ·', () => bea.ok(200, 'PUT', `/files/${f1}/placement`, { folder_id: folder })],
    ['D  D  D  D', () => ada.ok(204, 'DELETE', `/files/${f1}`)],
    ['·  ·  ·  ·', () => ada.ok(204, 'DELETE', `/trash/${f1}`)],
    ['·  ·  ·  R', () => (nass.grant(dina.id, ids('doc')[0]!, '----'), resetSync(nass.ctx, null, [dina.id], ['me', 'files']))],
    ['·  ·  ·  ·', () => nass.ctx.bus.emit({ topics: ['classes'], origin: null })],
  ];
  for (const phone of phones) await phone.sync();
  for (const one of live) await one.drain(20);
  for (const [n, [expected, work]] of steps.entries()) {
    await work();
    const told: string[] = [];
    for (const [i, phone] of phones.entries()) {
      const pages = await phone.sync();
      const files = (kind: 'upserted' | 'deleted'): number => pages.reduce((sum, page) => sum + page.files[kind].length, 0);
      told.push(pages.some((page) => page.reset) ? 'R' : files('upserted') ? 'U' : files('deleted') ? 'D' : '·');
      const signals = (await live[i]!.drain(15)).flatMap((signal) => signal.topics);
      assert.equal(signals.includes('files'), told[i] !== '·', `passo ${n + 1}, segnale alla colonna ${i + 1}`);
      assert.deepEqual(sorted(phone.files.values()), sorted(await readAll(phone.client, '/files')), `passo ${n + 1}, colonna ${i + 1}`);
    }
    assert.equal(told.join('  '), expected, `passo ${n + 1}`);
  }
  for (const one of live) one.close();
});

test('l\'elenco completo arriva a pagine di qualunque misura', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const folders = await Promise.all(Array.from({ length: 7 }, async (_, i) => (await bea.ok(201, 'POST', '/folders', { name: `C${i}`, parent_id: null })).id as string));
  for (let i = 0; i < 12; i++) addFile(nass, bea.id, `f${i}.txt`, [], i % 2 ? { folder: folders[i % 7]! } : {});
  const whole = await start(bea);
  assert.deepEqual([whole.folders.upserted.length, whole.files.upserted.length, whole.more, whole.reset], [7, 12, false, false]);
  for (const limit of [1, 2, 6, 7, 8, 18, 19, 20, 1000]) {
    const phone = new Phone(bea);
    const pages = await phone.sync(limit);
    assert.deepEqual([sorted(phone.files.values()), sorted(phone.folders.values())], [sorted(whole.files.upserted), sorted(whole.folders.upserted)], `limit=${limit}`);
    assert.ok(pages.length <= Math.ceil(19 / limit) + 1, `limit=${limit}: ${pages.length} pagine`);
    // Finito l'elenco non c'è altro, e il cursore resta fermo.
    assert.deepEqual(await from(bea, phone.cursor!), { cursor: phone.cursor, more: false, reset: false, folders: { upserted: [], deleted: [] }, files: { upserted: [], deleted: [] } });
  }
  const empty = nass.user('ciro');
  assert.deepEqual((({ cursor: _, ...page }) => page)(await start(empty)), { more: false, reset: false, folders: { upserted: [], deleted: [] }, files: { upserted: [], deleted: [] } });
  for (const query of ['limit=0', 'limit=1001', 'limit=x', 'limit=-1']) assert.equal((await bea.get(`/sync/files?${query}`)).status, 422, query);
  assert.equal((await bea.get('/sync/files?limit=&cursor=')).status, 200);
});

test('ciò che cambia mentre si legge l\'elenco non va perso', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const doc = nass.klass('files', 'Documenti', { [bea.id]: 'va**' });
  const files = Array.from({ length: 10 }, (_, i) => addFile(nass, bea.id, `f${i}.txt`, [doc]));
  const first = await start(bea, 'limit=4');
  const known = new Map(first.files.upserted.map((file) => [file.id, file]));
  assert.ok(first.more && known.size === 4);
  // Uno già letto cambia, uno già letto sparisce, uno non ancora letto sparisce, ne nasce uno e una cartella.
  await bea.ok(200, 'PATCH', `/files/${files[0]}`, { name: 'cambiato.txt' });
  await bea.ok(204, 'DELETE', `/files/${files[1]}`);
  await bea.ok(204, 'DELETE', `/files/${files[8]}`);
  const born = addFile(nass, bea.id, 'nuovo.txt', [doc]);
  const folder = (await bea.ok(201, 'POST', '/folders', { name: 'Nuova', parent_id: null })).id;
  const phone = new Phone(bea);
  for (const [id, file] of known) phone.files.set(id, file);
  phone.cursor = first.cursor;
  await phone.sync(3);
  assert.deepEqual(sorted(phone.files.values()), sorted(await readAll(bea, '/files')));
  assert.deepEqual([phone.files.get(files[0]!)!.name, phone.files.has(files[1]!), phone.files.has(born), [...phone.folders.keys()], phone.resets], ['cambiato.txt', false, true, [folder], 0]);

  // Lo stesso se a metà elenco cambiano i permessi: si ricomincia, e ciò che non si vede più non resta sul telefono.
  const half = await start(bea, 'limit=4');
  nass.grant(bea.id, doc, 'v---');
  resetSync(nass.ctx, null, [bea.id], ['me', 'files']);
  const reset = await from(bea, half.cursor);
  assert.deepEqual([reset.reset, reset.more, reset.files.upserted.length], [true, true, 0]);
  assert.ok((await from(bea, reset.cursor)).files.upserted.every((file) => !file.can.edit));
});

test('un cursore ritoccato, di un altro o di un altro archivio fa ricominciare, senza raccontare nulla', async (t) => {
  const nass = await startNass(t);
  const { people: { bea, ciro } } = scenario(nass);
  const [{ cursor }, hers] = [await start(bea), await start(bea, 'limit=1')];
  const last = (text: string): string => `${text.slice(0, -1)}${text.endsWith('A') ? 'Q' : 'A'}`;
  const list = (await bea.ok(200, 'GET', '/files?limit=1')).next_cursor;
  for (const [person, wrong] of [[ciro, cursor], [ciro, hers.cursor], [bea, last(cursor)], [bea, cursor.slice(3)], [bea, 'x'], [bea, '%00'], [bea, '1'], [bea, list], [bea, 'A'.repeat(3000)]] as const) {
    const page = await from(person, wrong);
    assert.deepEqual([page.reset, page.more, page.files, page.folders], [true, true, { upserted: [], deleted: [] }, { upserted: [], deleted: [] }], wrong.slice(0, 20));
    // Quel che risponde è già l'inizio di un elenco nuovo.
    assert.equal((await from(person, page.cursor)).files.upserted.length, person === bea ? 8 : 7);
  }
  // Una copia di sicurezza rimessa al suo posto è un altro archivio, anche se il diario è uguale.
  assert.equal((await from(bea, cursor)).reset, false);
  nass.ctx.db.run("INSERT INTO settings (key, value) VALUES ('sync_epoch', '\"abcd\"')");
  assert.equal((await from(bea, cursor)).reset, true);
  // Una vecchia fatta senza dirlo si riconosce dall'ora: lo stesso numero di riga è di un'altra modifica.
  const { cursor: before } = await bea.ok(200, 'GET', '/sync/cursor');
  assert.equal((await from(bea, before)).reset, false);
  nass.ctx.db.run('UPDATE changes SET at = at - 1 WHERE user_id = ?', bea.id);
  assert.equal((await from(bea, before)).reset, true);
});

test('i cursori sopravvivono a un riavvio e non dicono quanto lavorano gli altri', () => {
  const server = (key: string): Ctx => ({ tls: { key } }) as unknown as Ctx;
  const cursor = sealCursor(server('chiave'), 'bea', [123456, 1]);
  assert.deepEqual(openCursor(server('chiave'), 'bea', cursor), [123456, 1]);
  assert.equal(sealCursor(server('chiave'), 'bea', [123456, 1]), cursor, 'stesso punto, stesso cursore');
  assert.equal(openCursor(server('altra'), 'bea', cursor), undefined);
  assert.equal(openCursor(server('chiave'), 'ciro', cursor), undefined);
  assert.ok(!Buffer.from(cursor, 'base64url').toString('latin1').includes('123456'));
});

test('/sync/cursor dice dove ci si trova adesso, e da lì arriva tutto ciò che succede dopo', async (t) => {
  const nass = await startNass(t);
  const { people: { bea, ciro }, files } = scenario(nass);
  const here = async (person: Client): Promise<string> => (await person.ok<{ cursor: string }>(200, 'GET', '/sync/cursor')).cursor;
  const cursor = await here(bea);
  assert.equal(await here(bea), cursor);
  addFile(nass, ciro.id, 'privato.txt');
  assert.equal(await here(bea), cursor, 'ciò che fanno gli altri di nascosto non si nota');
  await bea.ok(200, 'PATCH', `/files/${files[1]}`, { name: 'dopo.pdf' });
  assert.notEqual(await here(bea), cursor);
  const page = await from(bea, cursor);
  assert.deepEqual([page.files.upserted.map((file) => file.name), page.more, page.reset, page.cursor], [['dopo.pdf'], false, false, await here(bea)]);
  // Anche per chi non ha ancora nulla.
  const dan = nass.user('dan');
  const empty = await here(dan);
  assert.equal(await here(dan), empty);
  addFile(nass, dan.id, 'primo.txt');
  assert.equal((await from(dan, empty)).files.upserted.length, 1);
});

test('mille modifiche allo stesso file arrivano a pagine, ma il file è uno', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const id = addFile(nass, bea.id, 'a.txt');
  const { cursor } = await start(bea);
  for (let i = 0; i < 25; i++) await bea.ok(200, 'PATCH', `/files/${id}`, { name: `a${i}.txt` });
  const page = await from(bea, cursor);
  assert.deepEqual([page.files.upserted.map((file) => file.name), page.more], [['a24.txt'], false]);
  const phone = new Phone(bea);
  phone.cursor = cursor;
  assert.equal((await phone.sync(10)).length, 3);
  assert.equal(phone.files.get(id)!.name, 'a24.txt');
});

test('il diario si accorcia senza far ricominciare chi è aggiornato', async (t) => {
  let clock = Date.UTC(2026, 11, 24);
  const nass = await startNass(t, { now: () => clock });
  const [bea, ciro, dan] = [nass.user('bea'), nass.user('ciro'), nass.user('dan')];
  const files = Array.from({ length: 5 }, (_, i) => addFile(nass, bea.id, `f${i}.txt`));
  addFile(nass, ciro.id, 'suo.txt');
  const old = (await start(bea)).cursor;
  assert.equal(await trimJournal(nass.ctx), 0, 'tutto recente');
  clock += 61 * DAY;
  await bea.ok(200, 'PATCH', `/files/${files[0]}`, { name: 'nuovo.txt' });
  const recent = (await start(bea)).cursor;
  const his = (await start(ciro)).cursor;
  assert.deepEqual([await trimJournal(nass.ctx), rows(nass, bea), rows(nass, ciro), rows(nass, dan)], [5, 1, 1, 0]);
  assert.deepEqual([(await from(bea, recent)).reset, (await from(ciro, his)).reset, (await from(bea, old)).reset], [false, false, true]);
  // Dopo un cambio di permessi le righe di prima non servono più a nessuno.
  for (const id of files) await bea.ok(200, 'PATCH', `/files/${id}`, { modified_at: 5 });
  resetSync(nass.ctx, null, [bea.id], ['me', 'files']);
  const after = (await start(bea)).cursor;
  assert.deepEqual([await trimJournal(nass.ctx), rows(nass, bea), (await from(bea, after)).reset], [6, 1, false]);
  // Per quanto sia lungo, non supera ventimila righe a persona.
  nass.ctx.db.run(`INSERT INTO changes (user_id, kind, entity_id, at) WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20500) SELECT ?, 'file', ?, ? FROM n`, bea.id, files[0]!, clock);
  const end = (await bea.ok(200, 'GET', '/sync/cursor')).cursor;
  assert.deepEqual([await trimJournal(nass.ctx), rows(nass, bea), (await from(bea, end)).reset, await trimJournal(nass.ctx)], [501, 20_000, false, 0]);
});

test('le cartelle arrivano insieme ai file, e di quelle degli altri non si sa nulla', async (t) => {
  const nass = await startNass(t);
  const { people: { bea, ciro }, files } = scenario(nass);
  const [mine, his] = [new Phone(bea), new Phone(ciro)];
  await mine.sync();
  await his.sync();
  const cursor = his.cursor;
  const home = (await bea.ok(201, 'POST', '/folders', { name: 'Casa', parent_id: null })).id;
  const inner = (await bea.ok(201, 'POST', '/folders', { name: 'Dentro', parent_id: home })).id;
  await bea.ok(200, 'PUT', `/files/${files[1]}/placement`, { folder_id: inner });
  await bea.ok(200, 'PATCH', `/folders/${home}`, { name: 'Casa mia' });
  const [page] = await mine.sync();
  assert.deepEqual(page!.folders.upserted.map((folder) => `${folder.name} ${folder.file_count}`).sort(), ['Casa mia 0', 'Dentro 1']);
  await bea.ok(204, 'DELETE', `/folders/${home}`);
  await mine.sync();
  assert.deepEqual([mine.folders.size, mine.files.get(files[1]!)!.placed], [0, false]);
  await his.sync();
  assert.equal(his.cursor, cursor);
  // Creata ed eliminata tra una sincronizzazione e l'altra: "eliminata" per il telefono non è un errore.
  const brief = (await bea.ok(201, 'POST', '/folders', { name: 'Breve', parent_id: null })).id;
  await bea.ok(204, 'DELETE', `/folders/${brief}`);
  assert.deepEqual((await mine.sync())[0]!.folders, { upserted: [], deleted: [brief] });
});
