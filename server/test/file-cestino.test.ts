import { strict as assert } from 'node:assert';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { newId } from '../src/core/ids.ts';
import type { AuthUser } from '../src/core/router.ts';
import { readableFile, type FileJson } from '../src/files/model.ts';
import { purgeExpired, shiftTrash } from '../src/files/trash.ts';
import { addFile, readAll, scenario } from './file-help.ts';
import { startNass, type Client, type Nass } from './help.ts';

const DAY = 24 * 60 * 60_000;
const objectOf = (nass: Nass, id: string): string => nass.ctx.store.object(nass.ctx.db.get<{ object: string }>('SELECT object FROM files WHERE id = ?', id)!.object);
const exists = (nass: Nass, id: string): boolean => nass.ctx.db.get('SELECT 1 FROM files WHERE id = ?', id) !== undefined;
const userOf = (nass: Nass, person: Client): AuthUser => nass.ctx.db.get('SELECT id, username, role FROM users WHERE id = ?', person.id) as unknown as AuthUser;

test('nel cestino il file resta intero, e torna dov\'era per ognuno', async (t) => {
  let clock = Date.UTC(2026, 11, 24);
  const nass = await startNass(t, { now: () => clock });
  const { people: { ada, bea, ciro, dina }, files, ids } = scenario(nass);
  const id = files[1]!;
  const folder = async (person: Client): Promise<string> => (await person.ok(201, 'POST', '/folders', { name: 'Casa', parent_id: null })).id;
  const [hers, his] = [await folder(bea), await folder(ciro)];
  await bea.ok(200, 'PUT', `/files/${id}/placement`, { folder_id: hers });
  await ciro.ok(200, 'PUT', `/files/${id}/placement`, { folder_id: his });
  await dina.ok(200, 'PUT', `/files/${id}/placement`, { folder_id: null });
  const all = [ada, bea, ciro, dina];
  const before = await Promise.all(all.map((person) => person.ok<FileJson>(200, 'GET', `/files/${id}`)));

  clock += 1000;
  await ciro.ok(204, 'DELETE', `/files/${id}`);
  const trashed = await bea.ok<FileJson>(200, 'GET', `/files/${id}`);
  assert.deepEqual([trashed.trashed_at, trashed.trashed_by, trashed.fs_name, trashed.class_ids], [clock, ciro.id, 'f1.pdf', ids('doc')]);
  assert.ok(existsSync(objectOf(nass, id)));
  nass.ctx.db.run('UPDATE files SET version_of = ? WHERE id = ?', files[2]!, id);
  clock += 1000;
  assert.deepEqual(await bea.ok(200, 'POST', `/files/${id}/restore`), { ...before[1], updated_at: clock });
  for (const [i, person] of all.entries()) assert.deepEqual(await person.ok(200, 'GET', `/files/${id}`), { ...before[i], updated_at: clock });
  assert.equal(nass.ctx.db.get('SELECT version_of FROM files WHERE id = ?', id)!['version_of'], null, 'una versione precedente ripristinata è un file come gli altri');
  assert.equal((await bea.post(`/files/${id}/restore`)).status, 404, 'non è più nel cestino');
});

test('eliminare per sempre toglie il file, il contenuto e le copie ricreabili', async (t) => {
  const nass = await startNass(t);
  const { people: { ada, bea, ciro }, files } = scenario(nass);
  const { ctx } = nass;
  const forgotten: string[] = [];
  ctx.media.forget = (id: string) => void forgotten.push(id);
  const [first, second, third] = [files[1]!, files[3]!, files[4]!];
  const paths = [first, second, third].map((id) => objectOf(nass, id));
  assert.equal((await bea.delete(`/trash/${first}`)).status, 404, 'prima va messo nel cestino');
  for (const id of [first, second, third]) await bea.ok(204, 'DELETE', `/files/${id}`);
  assert.equal((await ciro.delete(`/trash/${first}`)).status, 403);
  await bea.ok(204, 'DELETE', `/trash/${first}`);
  assert.deepEqual(await bea.ok(200, 'POST', '/files/batch', { op: 'purge', ids: [second, files[2]] }), {
    ok: [second], failed: [{ id: files[2], code: 'not_found', message: 'File non trovato.' }],
  });
  assert.deepEqual([paths.map((path) => existsSync(path)), forgotten], [[false, false, true], [first, second]]);
  for (const table of ['file_classes', 'placements']) assert.equal(ctx.db.get<{ n: number }>(`SELECT count(*) AS n FROM ${table} WHERE file_id IN (?, ?)`, first, second)!.n, 0);
  for (const person of [ada, bea]) assert.equal((await person.get(`/files/${first}`)).status, 404);

  // Il disco non collabora: per la persona il file è eliminato, il contenuto lo toglie la pulizia notturna.
  ctx.log.warn = () => {};
  const remove = ctx.store.remove;
  ctx.store.remove = () => Promise.reject(new Error('EIO'));
  await bea.ok(204, 'DELETE', `/trash/${third}`);
  ctx.store.remove = remove;
  assert.deepEqual([exists(nass, third), existsSync(paths[2]!)], [false, true]);
});

test('se il database non riesce a eliminare la riga il contenuto non si tocca', async (t) => {
  const nass = await startNass(t);
  const { people: { ada, bea }, files } = scenario(nass);
  const { db } = nass.ctx;
  await ada.ok(200, 'POST', '/files/batch', { op: 'trash', ids: files.slice(1, 4) });
  db.raw.exec("CREATE TRIGGER guasto BEFORE DELETE ON files WHEN old.name = 'f2.pdf' BEGIN SELECT raise(ABORT, 'guasto'); END");
  nass.ctx.log.error = () => {};
  for (const [person, method, path, body] of [[ada, 'DELETE', '/trash'], [ada, 'POST', '/files/batch', { op: 'purge', ids: files.slice(1, 4) }], [ada, 'DELETE', `/trash/${files[2]}`]] as const) {
    assert.equal((await person.send(method, path, body)).status, 500, path);
    for (const id of files.slice(1, 4)) assert.ok(exists(nass, id) && existsSync(objectOf(nass, id)), path);
  }
  assert.equal(db.get<{ n: number }>("SELECT count(*) AS n FROM activity WHERE action = 'file.purge'")!.n, 0, 'e il registro non dice ciò che non è successo');
  db.raw.exec('DROP TRIGGER guasto');
  assert.equal((await readAll(bea, '/trash')).length, 2);
});

test('svuotare il cestino: solo chi amministra, tutto, con una riga nel registro, salvando ciò che viene ripristinato intanto', async (t) => {
  let clock = Date.UTC(2026, 11, 24);
  const nass = await startNass(t, { now: () => clock });
  const [ada, bea] = [nass.user('ada', { role: 'admin' }), nass.user('bea')];
  const { ctx } = nass;
  // Più di due blocchi, e i file privati di Bea sono compresi.
  const files = Array.from({ length: 450 }, (_, i) => addFile(nass, i % 2 ? ada.id : bea.id, `f${i}.txt`));
  const kept = addFile(nass, bea.id, 'resta.txt');
  ctx.db.run('UPDATE files SET trashed_at = ? WHERE id <> ?', clock - 5, kept);
  assert.equal((await bea.delete('/trash')).status, 403);
  // Mentre si elimina il primo blocco, Bea ne ripristina uno dell'ultimo e ne elimina un altro.
  const saved = files.at(-2)!;
  const remove = ctx.store.remove.bind(ctx.store);
  let calls = 0;
  ctx.store.remove = async (object) => {
    if (++calls === 1) {
      await bea.ok(200, 'POST', `/files/${saved}/restore`);
      clock += 1000;
      await bea.ok(204, 'DELETE', `/files/${kept}`);
    }
    await remove(object);
  };
  await ada.ok(204, 'DELETE', '/trash');
  assert.deepEqual([calls, exists(nass, saved), exists(nass, kept)], [449, true, true]);
  assert.deepEqual((await readAll(ada, '/trash')).map((file) => file.id), [kept], 'ciò che è arrivato dopo resta nel cestino');
  assert.deepEqual(ctx.db.all('SELECT user_id, target_name, detail FROM activity WHERE action = ?', 'file.purge').map((row) => ({ ...row })), [{ user_id: ada.id, target_name: null, detail: '{"count":450}' }]);
});

test('dopo i giorni previsti i file se ne vanno da soli', async (t) => {
  let clock = Date.UTC(2026, 11, 24);
  const nass = await startNass(t, { now: () => clock });
  const { people: { bea }, files } = scenario(nass);
  const { ctx } = nass;
  const path = objectOf(nass, files[1]!);
  assert.equal(await purgeExpired(ctx), 0);
  await bea.ok(204, 'DELETE', `/files/${files[1]}`);
  clock += 10 * DAY;
  await bea.ok(204, 'DELETE', `/files/${files[3]}`);
  clock += 20 * DAY - 1;
  assert.deepEqual([await purgeExpired(ctx), exists(nass, files[1]!)], [0, true]);
  clock += 1;
  assert.deepEqual([await purgeExpired(ctx), exists(nass, files[1]!), existsSync(path), exists(nass, files[3]!)], [1, false, false, true]);
  assert.deepEqual({ ...ctx.db.get<object>('SELECT user_id, action, target_name FROM activity ORDER BY rowid DESC LIMIT 1') }, { user_id: null, action: 'file.purge', target_name: 'f1.pdf' });
  ctx.settings.set('trash_days', 5);
  assert.deepEqual([await purgeExpired(ctx), await purgeExpired(ctx)], [1, 0]);
  assert.equal(ctx.db.get<{ n: number }>('SELECT count(*) AS n FROM files')!.n, 8);
});

test('eliminati insieme, i file diventati privati non tornano nel registro con il loro vecchio nome', async (t) => {
  let clock = Date.UTC(2026, 11, 24);
  const nass = await startNass(t, { now: () => clock });
  const [ada, bea] = [nass.user('ada', { role: 'admin' }), nass.user('bea')];
  const doc = nass.klass('files', 'Documenti', { [bea.id]: 'vaoo' });
  const personal = nass.klass('files', 'Personale', { [bea.id]: 'vaoo' }, { scope: 'personal' });
  const ways: Record<string, (ids: string[]) => Promise<unknown>> = {
    'in blocco': (ids) => bea.ok(200, 'POST', '/files/batch', { op: 'purge', ids }),
    'svuotando il cestino': () => ada.ok(204, 'DELETE', '/trash'),
    'di notte': () => { clock += 40 * DAY; return purgeExpired(nass.ctx); },
  };
  for (const [way, purge] of Object.entries(ways)) {
    nass.ctx.db.run('DELETE FROM activity');
    const names = ['analisi.pdf', 'referto.pdf', 'bolletta.pdf'];
    const files = await Promise.all(names.map((name) => bea.upload(`${way} ${name}`, name, { class_ids: [doc] })));
    const ids = files.map((file) => file.id);
    await bea.ok(200, 'POST', '/files/batch', { op: 'classify', ids: ids.slice(0, 2), class_ids: [personal], mode: 'replace' });
    await bea.ok(200, 'POST', '/files/batch', { op: 'trash', ids });
    const named = async (): Promise<string[]> => (await ada.ok(200, 'GET', '/admin/activity')).items.map((row: any) => row.target_name).filter(Boolean);
    assert.deepEqual(await named(), [`${way} bolletta.pdf`], way);
    await purge(ids);
    assert.ok(ids.every((id) => !exists(nass, id)), way);
    assert.deepEqual(await named(), [`${way} bolletta.pdf`], `${way}: quello condiviso fino all'ultimo sì, gli altri no`);
  }
});

test('se l\'orologio salta avanti, ciò che è appena finito nel cestino non risulta scaduto', async (t) => {
  const real = Date.UTC(2026, 11, 24);
  let clock = real - 50 * DAY;
  const nass = await startNass(t, { now: () => clock });
  const { people: { ada, bea }, files } = scenario(nass);
  const { ctx } = nass;
  const since = async (id: string): Promise<number> => (await ada.ok<FileJson>(200, 'GET', `/files/${id}`)).trashed_at! - real;
  await bea.ok(204, 'DELETE', `/files/${files[1]}`); // questo ci sta davvero da cinquanta giorni
  // Il server si riaccende con l'ora di quaranta giorni prima; quella giusta arriva dopo due minuti, e ce ne vuole un altro per accorgersene.
  const start = (clock = real - 40 * DAY);
  clock += 60_000;
  await bea.ok(204, 'DELETE', `/files/${files[3]}`);
  clock += 60_000 + 40 * DAY;
  await ada.ok(204, 'DELETE', `/files/${files[9]}`);
  clock += 60_000;
  assert.equal(shiftTrash(ctx, 40 * DAY, start), 1);
  assert.deepEqual([await since(files[3]!), await since(files[9]!)], [60_000, 120_000]);
  assert.deepEqual([await purgeExpired(ctx), exists(nass, files[1]!), exists(nass, files[3]!), exists(nass, files[9]!)], [1, false, true, true]);
  // Anche all'indietro: con una data nel futuro resterebbe nel cestino per mesi.
  clock += 100 * DAY;
  const wrong = clock;
  await bea.ok(204, 'DELETE', `/files/${files[4]}`);
  clock -= 100 * DAY;
  assert.deepEqual([shiftTrash(ctx, -100 * DAY, wrong), await since(files[4]!)], [1, 180_000]);
});

test('il cestino si sfoglia dal più recente, a pagine', async (t) => {
  const nass = await startNass(t);
  const [bea, ciro] = [nass.user('bea'), nass.user('ciro')];
  const files = Array.from({ length: 23 }, (_, i) => addFile(nass, i === 5 ? ciro.id : bea.id, 'uguale.txt'));
  // Tanti eliminati nello stesso istante.
  files.forEach((id, i) => nass.ctx.db.run('UPDATE files SET trashed_at = ? WHERE id = ?', 1000 + Math.floor(i / 7), id));
  const expected = files.filter((_, i) => i !== 5).toReversed();
  for (const limit of [1, 5, 22, 200]) assert.deepEqual((await readAll(bea, '/trash', limit)).map((file) => file.id), expected);
  const { next_cursor: cursor } = await bea.ok(200, 'GET', '/trash?limit=5');
  for (const [person, path] of [[ciro, `/trash?cursor=${cursor}`], [bea, `/files?cursor=${cursor}`], [bea, `/trash?cursor=${cursor}x`], [bea, '/trash?limit=0']] as const) assert.equal((await person.get(path)).status, 422, path);
  // Ripristinare mentre si sfoglia non fa saltare gli altri.
  await bea.ok(200, 'POST', `/files/${expected[4]}/restore`);
  assert.deepEqual((await bea.ok(200, 'GET', `/trash?limit=200&cursor=${cursor}`)).items.map((file: FileJson) => file.id), expected.slice(5));
});

test('readableFile: legge i byte solo chi vede il file, nel suo elenco o nel cestino', async (t) => {
  const nass = await startNass(t);
  const { people: { ada, bea, ciro, dina }, files } = scenario(nass);
  const reads = (person: Client, id: string): string => {
    try {
      const file = readableFile(nass.ctx, userOf(nass, person), id);
      assert.deepEqual([file.id, file.size, typeof file.object], [id, Buffer.byteLength(`contenuto di ${file.name}`), 'string']);
      return 'sì';
    } catch (error) {
      const { status, code, message } = error as { status: number; code: string; message: string };
      assert.deepEqual([status, code, message], [404, 'not_found', 'File non trovato.']);
      return '404';
    }
  };
  const row = (id: string): string => [ada, bea, ciro, dina].map((person) => reads(person, id)).join(' ');
  const rows = (): string[] => [files[1]!, files[3]!, files[7]!, newId(), '', '%'].map(row);
  assert.deepEqual(rows(), ['sì sì sì sì', 'sì sì 404 404', 'sì sì sì 404', ...Array(3).fill('404 404 404 404')]);
  await ada.ok(200, 'POST', '/files/batch', { op: 'trash', ids: files.slice(1) });
  assert.deepEqual(rows(), ['sì sì sì 404', 'sì sì 404 404', 'sì 404 404 404', ...Array(3).fill('404 404 404 404')]);
});

test('due persone eliminano e ripristinano lo stesso file nello stesso istante', async (t) => {
  const nass = await startNass(t);
  const { people: { ada, bea, ciro }, files } = scenario(nass);
  const id = files[1]!;
  const both = async (method: string, path: string): Promise<number[]> => (await Promise.all([bea, ciro, ada].map((person) => person.send(method, path)))).map((reply) => reply.status).sort();
  assert.deepEqual(await both('DELETE', `/files/${id}`), [204, 404, 404]);
  assert.deepEqual(await both('POST', `/files/${id}/restore`), [200, 404, 404]);
  await bea.ok(204, 'DELETE', `/files/${id}`);
  const path = objectOf(nass, id);
  const [purged, restored] = await Promise.all([ada.delete(`/trash/${id}`), bea.post(`/files/${id}/restore`)]);
  // Chi arriva prima vince: o il file è tornato intero, o non c'è più del tutto.
  assert.deepEqual([purged.status, restored.status].sort(), purged.status === 204 ? [204, 404] : [200, 404]);
  assert.deepEqual([exists(nass, id), existsSync(path)], purged.status === 204 ? [false, false] : [true, true]);
});
