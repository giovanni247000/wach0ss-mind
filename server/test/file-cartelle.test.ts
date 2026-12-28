import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { newId } from '../src/core/ids.ts';
import type { FolderJson } from '../src/files/folders.ts';
import { Phone, readAll, scenario, sendSlowly } from './file-help.ts';
import { startNass, type Client } from './help.ts';

const make = async (person: Client, name: string, parent: string | null = null, classes?: string[]): Promise<FolderJson> =>
  person.ok(201, 'POST', '/folders', { name, parent_id: parent, ...(classes && { default_class_ids: classes }) });
const list = async (person: Client): Promise<FolderJson[]> => (await person.ok<{ items: FolderJson[] }>(200, 'GET', '/folders')).items;
/** Stato e codice, più il campo se è un errore di validazione. */
const outcome = async (person: Client, method: string, path: string, body?: unknown): Promise<string> => {
  const reply = await person.send(method, path, body);
  return reply.status < 300 ? String(reply.status) : `${reply.status} ${[reply.body.error.code, ...Object.keys(reply.body.error.details.fields ?? {})].join(' ')}`;
};

test('una cartella si crea, si legge, si rinomina e si sposta', async (t) => {
  let clock = Date.UTC(2026, 11, 24);
  const nass = await startNass(t, { now: () => clock });
  const bea = nass.user('bea');
  const home = await make(bea, ' Casa ');
  assert.deepEqual(home, { id: home.id, parent_id: null, name: 'Casa', default_class_ids: [], default_subclass_ids: [], file_count: 0, created_at: clock, updated_at: clock });
  const bills = await make(bea, 'Bollette', home.id);
  assert.deepEqual(await bea.ok(200, 'GET', `/folders/${bills.id}`), bills);
  clock += 1000;
  const moved = await bea.ok(200, 'PATCH', `/folders/${bills.id}`, { name: 'Fatture', parent_id: null });
  assert.deepEqual(moved, { ...bills, name: 'Fatture', parent_id: null, updated_at: clock });
  // Lo stesso ordine dei file, anche con i simboli.
  const names = ['Foto 10', 'foto 2', 'Èlite', 'zoo', '2024', '_Bozze', 'Casa-lago', 'Casa & orto'];
  for (const name of names) await make(bea, name);
  for (const name of [...names, 'Casa', 'Fatture']) await bea.upload(name, 'x');
  const sorted = (await bea.ok(200, 'GET', '/files?sort=name')).items.map((file: any) => file.name);
  assert.deepEqual((await list(bea)).map((folder) => folder.name), sorted);
  assert.deepEqual(sorted.filter((name: string) => !/[_&-]/.test(name)), ['2024', 'Casa', 'Èlite', 'Fatture', 'foto 2', 'Foto 10', 'zoo']);
  // Senza `parent_id` è nella radice.
  assert.equal((await bea.ok(201, 'POST', '/folders', { name: 'Altro' })).parent_id, null);
});

test('le cartelle degli altri non esistono, nemmeno per chi amministra', async (t) => {
  const nass = await startNass(t);
  const [ada, bea] = [nass.user('ada', { role: 'admin' }), nass.user('bea')];
  const [theirs, mine] = [await make(bea, 'Segreta'), await make(ada, 'Mia')];
  assert.deepEqual((await list(ada)).map((folder) => folder.name), ['Mia']);
  for (const [method, path, body] of [
    ['GET', (id: string) => `/folders/${id}`], ['PATCH', (id: string) => `/folders/${id}`, () => ({ name: 'x' })], ['DELETE', (id: string) => `/folders/${id}`],
    ['POST', () => '/folders', (id: string) => ({ name: 'x', parent_id: id })], ['PATCH', () => `/folders/${mine.id}`, (id: string) => ({ parent_id: id })], ['GET', (id: string) => `/files?folder=${id}`],
  ] as [string, (id: string) => string, ((id: string) => unknown)?][]) {
    const [hidden, missing] = [await ada.send(method, path(theirs.id), body?.(theirs.id)), await ada.send(method, path(newId()), body?.(newId()))];
    assert.deepEqual([hidden.status, hidden.body], [404, missing.body], `${method} ${path('…')}`);
  }
  assert.deepEqual(await bea.ok(200, 'GET', `/folders/${theirs.id}`), theirs);
});

test('due cartelle con lo stesso nome non stanno nello stesso posto', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const [home, work] = [await make(bea, 'Casa'), await make(bea, 'Lavoro')];
  for (const name of ['casa', 'CASA', ' Casa. ', '.Casa']) assert.equal(await outcome(bea, 'POST', '/folders', { name, parent_id: null }), '409 name_taken', name);
  assert.equal(await outcome(bea, 'PATCH', `/folders/${work.id}`, { name: 'casa' }), '409 name_taken');
  // Accenti e posti diversi sono un'altra cosa; cambiare solo le maiuscole si può.
  const coffee = await make(bea, 'Caffe\u0300');
  assert.equal(coffee.name, 'Caffè');
  assert.equal(await outcome(bea, 'POST', '/folders', { name: 'CAFFÈ', parent_id: null }), '409 name_taken');
  await make(bea, 'Caffe');
  const inner = await make(bea, 'Casa', work.id);
  assert.equal(await outcome(bea, 'PATCH', `/folders/${inner.id}`, { parent_id: null }), '409 name_taken');
  assert.equal((await bea.ok(200, 'PATCH', `/folders/${home.id}`, { name: 'CASA' })).name, 'CASA');
  await bea.ok(200, 'PATCH', `/folders/${inner.id}`, { parent_id: null, name: 'Casa al mare' });
  // Nello stesso istante ne nasce una sola.
  const replies = await Promise.all(Array.from({ length: 6 }, () => outcome(bea, 'POST', '/folders', { name: 'Viaggi', parent_id: null })));
  assert.deepEqual(replies.sort(), ['201', ...Array(5).fill('409 name_taken')]);

  for (const name of ['', '  ', '..', '...', '\u200e', '\n']) assert.equal(await outcome(bea, 'POST', '/folders', { name, parent_id: null }), '422 validation name', JSON.stringify(name));
  for (const [body, field] of [[{}, 'name'], [{ name: 5 }, 'name'], [{ name: 'x', parent_id: 'x' }, 'parent_id'], [{ name: 'x', parent_id: 0 }, 'parent_id'], [{ name: 'x', default_class_ids: 'x' }, 'default_class_ids'], [{ name: 'x', default_class_ids: [1] }, 'default_class_ids']] as const) {
    assert.equal(await outcome(bea, 'POST', '/folders', body), `422 validation ${field}`, JSON.stringify(body));
  }
  for (const [name, clean] of [['a/b\\c', 'a-b-c'], ['CON', 'CON'], ['😀👩‍👩‍👧', '😀👩‍👩‍👧'], ['مجلد', 'مجلد'], ['x'.repeat(250), 'x'.repeat(200)], ['  due  spazi  ', 'due  spazi']]) assert.equal((await make(bea, name!)).name, clean);
});

test('una cartella non finisce dentro sé stessa, nemmeno con due spostamenti nello stesso istante', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const a = await make(bea, 'A');
  const b = await make(bea, 'B', a.id);
  const c = await make(bea, 'C', b.id);
  for (const target of [a, b, c]) assert.equal(await outcome(bea, 'PATCH', `/folders/${a.id}`, { parent_id: target.id }), '422 validation parent_id', target.name);
  for (let round = 0; round < 10; round++) {
    const [x, y] = [await make(bea, `X${round}`), await make(bea, `Y${round}`)];
    const replies = await Promise.all([outcome(bea, 'PATCH', `/folders/${x.id}`, { parent_id: y.id }), outcome(bea, 'PATCH', `/folders/${y.id}`, { parent_id: x.id })]);
    assert.deepEqual(replies.sort(), ['200', '422 validation parent_id']);
  }
  // Da ogni cartella si arriva alla radice.
  const parents = new Map((await list(bea)).map((folder) => [folder.id, folder.parent_id]));
  for (const id of parents.keys()) {
    let at: string | null = id;
    for (let steps = 0; at !== null; steps++) {
      assert.ok(steps < 10, 'un giro senza fine');
      at = parents.get(at)!;
    }
  }
});

test('le cartelle una dentro l\'altra sono al massimo quaranta', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const levels: string[] = [];
  for (let i = 1; i <= 40; i++) levels.push((await make(bea, `Livello ${i}`, levels.at(-1) ?? null)).id);
  assert.equal(await outcome(bea, 'POST', '/folders', { name: 'Troppo', parent_id: levels[39] }), '422 validation parent_id');
  // Conta tutto il ramo che si sposta, non solo la cartella.
  const top = await make(bea, 'Ramo');
  await make(bea, 'Foglia', (await make(bea, 'Mezzo', top.id)).id);
  assert.equal(await outcome(bea, 'PATCH', `/folders/${top.id}`, { parent_id: levels[37] }), '422 validation parent_id');
  assert.equal(await outcome(bea, 'PATCH', `/folders/${top.id}`, { parent_id: levels[36] }), '200');
  assert.equal(await outcome(bea, 'PATCH', `/folders/${levels[0]}`, { parent_id: (await make(bea, 'Sopra')).id }), '422 validation parent_id');
  assert.equal(await outcome(bea, 'PATCH', `/folders/${levels[39]}`, { name: 'Ultimo' }), '200');
});

test('le classi predefinite sono solo quelle in cui la persona può aggiungere', async (t) => {
  const nass = await startNass(t);
  const { people: { bea, dina }, classes, ids, names } = scenario(nass);
  const calendar = nass.klass('calendar', 'Studio', { [bea.id]: 'va**' });
  const folder = await make(bea, 'Casa', null, [...ids('fat,ris,doc'), newId(), calendar, ...ids('fat,per')]);
  assert.equal(names(folder.default_class_ids), 'fat,doc,per');
  assert.equal(names((await make(dina, 'Casa', null, ids('doc,per'))).default_class_ids), 'per', 'Dina i documenti li vede soltanto');
  const read = async (): Promise<string> => names((await bea.ok(200, 'GET', `/folders/${folder.id}`)).default_class_ids);
  // Il permesso va e viene, la scelta della persona resta.
  nass.grant(bea.id, classes['fat']!, 'v---');
  assert.equal(await read(), 'doc,per');
  nass.grant(bea.id, classes['fat']!, 'va--');
  assert.equal(await read(), 'fat,doc,per');
  // Senza la sua classe personale, con le sole altre un file messo qui lo vedrebbero tutti: la cartella non ne propone più nessuna.
  nass.grant(bea.id, classes['per']!, 'v-oo');
  assert.equal(await read(), '');
  assert.equal(names((await make(bea, 'Altra', null, ids('doc,per'))).default_class_ids), '');
  nass.grant(bea.id, classes['per']!, 'vaoo');
  assert.equal(await read(), 'fat,doc,per');
  await bea.ok(200, 'PATCH', `/folders/${folder.id}`, { default_class_ids: ids('doc') });
  assert.equal(await read(), 'doc');
  // Vuoto, `null` e mai scritto sono la stessa cosa.
  for (const none of [[], null]) {
    await bea.ok(200, 'PATCH', `/folders/${folder.id}`, { default_class_ids: none });
    assert.equal(await read(), '');
    await bea.ok(200, 'PATCH', `/folders/${folder.id}`, { default_class_ids: ids('doc') });
  }
  assert.deepEqual((await bea.ok(201, 'POST', '/folders', { name: 'Senza', parent_id: null, default_class_ids: null })).default_class_ids, []);
  for (const wrong of ['x', [5], {}]) assert.equal(await outcome(bea, 'PATCH', `/folders/${folder.id}`, { default_class_ids: wrong }), '422 validation default_class_ids');
});

test('eliminare una cartella non tocca i file: tornano in "Da sistemare", e solo per chi l\'ha eliminata', async (t) => {
  const nass = await startNass(t);
  const { people: { bea, ciro }, files, numbers } = scenario(nass);
  const home = await make(bea, 'Casa');
  const bills = await make(bea, 'Bollette', home.id);
  const old = await make(bea, 'Vecchie', bills.id);
  const other = await make(bea, 'Altro');
  const his = await make(ciro, 'Casa');
  const put = (person: Client, n: number, folder: string | null): Promise<unknown> => person.ok(200, 'PUT', `/files/${files[n]}/placement`, { folder_id: folder });
  await put(bea, 1, home.id); await put(bea, 2, bills.id); await put(bea, 3, old.id); await put(bea, 4, other.id); await put(bea, 5, null);
  await put(ciro, 1, his.id);
  await bea.ok(204, 'DELETE', `/files/${files[3]}`);
  const before = nass.ctx.db.all('SELECT * FROM files ORDER BY id');

  const phone = new Phone(bea);
  await phone.sync();
  await bea.ok(204, 'DELETE', `/folders/${home.id}`);
  assert.deepEqual((await list(bea)).map((folder) => folder.name), ['Altro']);
  assert.equal(numbers(await readAll(bea, '/files?folder=unplaced')), '1 2 6 7 9');
  assert.deepEqual(nass.ctx.db.all('SELECT * FROM files ORDER BY id'), before, 'le righe dei file sono intatte');
  const [page] = await phone.sync();
  assert.deepEqual([page!.folders.deleted.sort(), numbers(page!.files.upserted), page!.files.deleted, page!.reset], [[home.id, bills.id, old.id].sort(), '1 2', [], false]);
  assert.equal(numbers(await readAll(ciro, `/files?folder=${his.id}`)), '1');
  // Quello che era nel cestino torna, ma la cartella non c'è più.
  const back = await bea.ok(200, 'POST', `/files/${files[3]}/restore`);
  assert.deepEqual([back.placed, back.folder_id], [false, null]);
  assert.equal(await outcome(bea, 'DELETE', `/folders/${home.id}`), '404 not_found');
});

test('il numero di file conta solo quelli che la persona vede, e il telefono lo sa', async (t) => {
  const nass = await startNass(t);
  const { people: { ada, bea, ciro }, files, ids } = scenario(nass);
  const folder = await make(ciro, 'Tutto');
  await ciro.ok(200, 'POST', '/files/batch', { op: 'move', ids: files.slice(1), folder_id: folder.id });
  const count = async (): Promise<number> => {
    const { file_count: n } = await ciro.ok<FolderJson>(200, 'GET', `/folders/${folder.id}`);
    assert.deepEqual([(await list(ciro))[0]!.file_count, (await readAll(ciro, `/files?folder=${folder.id}`)).length], [n, n]);
    return n;
  };
  const phone = new Phone(ciro);
  const told = async (): Promise<number | undefined> => (await phone.sync(), phone.folders.get(folder.id)?.file_count);
  assert.deepEqual([await count(), await told()], [7, 7]);
  await ada.ok(204, 'DELETE', `/files/${files[8]}`);
  assert.deepEqual([await count(), await told()], [6, 6]);
  await bea.ok(200, 'PATCH', `/files/${files[1]}`, { class_ids: ids('per') });
  assert.deepEqual([await count(), await told()], [5, 5], 'nascosto da Bea');
  await ada.ok(200, 'POST', `/files/${files[8]}/restore`);
  await bea.ok(200, 'PATCH', `/files/${files[1]}`, { class_ids: ids('doc') });
  assert.deepEqual([await count(), await told()], [7, 7], 'tornano dov\'erano');
});

test('salvare una cartella senza cambiarla non avvisa nessuno', async (t) => {
  let clock = Date.UTC(2026, 11, 24);
  const nass = await startNass(t, { now: () => clock });
  const { people: { bea }, ids } = scenario(nass);
  const home = await make(bea, 'Casa', null, ids('doc'));
  const before = await make(bea, 'Bollette', home.id, ids('doc,fat'));
  const seq = (): unknown => nass.ctx.db.get('SELECT max(seq) AS n FROM changes');
  const [start, live] = [seq(), await bea.live()];
  await live.drain();
  clock += 1000;
  for (const body of [{}, { name: 'Bollette' }, { parent_id: home.id }, { default_class_ids: ids('doc,fat') }, { name: 'Bollette ', parent_id: home.id, default_class_ids: ids('doc,fat,ris') }]) {
    assert.deepEqual(await bea.ok(200, 'PATCH', `/folders/${before.id}`, body), before, JSON.stringify(body));
  }
  assert.deepEqual([seq(), await live.drain()], [start, []]);
  // L'ordine conta: la prima classe è la principale.
  assert.equal((await bea.ok(200, 'PATCH', `/folders/${before.id}`, { default_class_ids: ids('fat,doc') })).updated_at, clock);
  assert.deepEqual((await live.drain()).map((signal) => signal.topics), [['folders']]);
  live.close();
});

test('chi perde la sessione, l\'account o il ruolo mentre la sua richiesta sta arrivando non la porta a termine', async (t) => {
  const nass = await startNass(t);
  const { people: { ada, bea, ciro }, classes } = scenario(nass);
  const eva = nass.user('eva');
  const { db } = nass.ctx;
  const { id } = await make(ciro, 'Casa');
  const before = db.all('SELECT * FROM folders ORDER BY id');
  const drop = (table: string, column: string, person: Client) => (): unknown => db.run(`DELETE FROM ${table} WHERE ${column} = ?`, person.id);
  assert.equal(await sendSlowly(nass, bea, 'POST', '/folders', { name: 'Nuova' }, drop('sessions', 'user_id', bea)), 401);
  assert.equal(await sendSlowly(nass, ciro, 'PATCH', `/folders/${id}`, { name: 'Altra' }, drop('sessions', 'user_id', ciro)), 401);
  assert.equal(await sendSlowly(nass, eva, 'POST', '/folders', { name: 'Nuova' }, drop('users', 'id', eva)), 401);
  assert.deepEqual(db.all('SELECT * FROM folders ORDER BY id'), before);
  // Chi non amministra più non può aggiungere in questa classe: tra quelle predefinite non ci entra.
  const demote = (): unknown => db.run("UPDATE users SET role = 'member' WHERE id = ?", ada.id);
  assert.equal(await sendSlowly(nass, ada, 'POST', '/folders', { name: 'Nuova', default_class_ids: [classes['doc']] }, demote), 201);
  assert.deepEqual(db.all('SELECT * FROM folder_classes'), []);
});
