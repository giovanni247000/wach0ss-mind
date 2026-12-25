import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { newId } from '../src/core/ids.ts';
import { templateName, type FileJson } from '../src/files/model.ts';
import { readAll, scenario, sendSlowly } from './file-help.ts';
import { startNass, type Client, type Nass } from './help.ts';

/** Che cosa ha lasciato scritto un'operazione: righe di diario per persona, righe del registro, segnali. */
async function traces(nass: Nass, work: () => Promise<unknown>): Promise<{ journal: Record<string, number>; activity: any[]; signals: { topics: string; users: string[]; origin: string | null }[] }> {
  const { db, bus } = nass.ctx;
  const seq = db.get<{ n: number }>('SELECT ifnull(max(seq), 0) AS n FROM changes')!.n;
  const lines = db.get<{ n: number }>('SELECT count(*) AS n FROM activity')!.n;
  const nameOf = (id: string): string => db.get<{ username: string }>('SELECT username FROM users WHERE id = ?', id)!.username;
  const signals: { topics: string; users: string[]; origin: string | null }[] = [];
  const stop = bus.subscribe((change) => signals.push({ topics: [...change.topics].sort().join(), users: (change.users ?? ['tutti']).map(nameOf).sort(), origin: change.origin }));
  await work();
  stop();
  const journal = Object.fromEntries(db.all<{ user_id: string; n: number }>('SELECT user_id, count(*) AS n FROM changes WHERE seq > ? GROUP BY 1', seq).map((row) => [nameOf(row.user_id), row.n] as const).sort());
  const activity = db.all('SELECT action, target_id, target_name, detail, user_id FROM activity ORDER BY rowid LIMIT -1 OFFSET ?', lines).map((row) => ({ ...row, detail: JSON.parse(row['detail']) }));
  return { journal, activity, signals };
}
const NOTHING = { journal: {}, activity: [], signals: [] };

test('più campi insieme cambiano tutti o nessuno', async (t) => {
  let clock = Date.UTC(2026, 11, 24);
  const nass = await startNass(t, { now: () => clock });
  const { people: { bea }, files, ids } = scenario(nass);
  const id = files[1]!;
  const before = await bea.ok<FileJson>(200, 'GET', `/files/${id}`);
  clock += 5000;
  for (const [body, status] of [
    [{ name: 'Nuovo', class_ids: ids('doc,ris') }, 422], [{ name: 'Nuovo', class_ids: [] }, 422], [{ name: '..', modified_at: 5 }, 422],
    [{ name: 'Nuovo', modified_at: '5' }, 422], [{ class_ids: ids('fat'), name: '' }, 422],
  ] as const) {
    assert.deepEqual(await traces(nass, async () => assert.equal((await bea.patch(`/files/${id}`, body)).status, status, JSON.stringify(body))), NOTHING);
  }
  assert.deepEqual(await bea.ok(200, 'GET', `/files/${id}`), before);

  const changed = await bea.ok<FileJson>(200, 'PATCH', `/files/${id}`, { name: 'Nuovo', class_ids: ids('fat,doc'), modified_at: -5, size: 1, owner_id: 'x' });
  assert.deepEqual(changed, { ...before, name: 'Nuovo.pdf', fs_name: 'Nuovo.pdf', class_ids: ids('fat,doc'), modified_at: -5, updated_at: clock, can: { edit: true, delete: false } });
});

test('riscrivere ciò che c\'è già non cambia, non segnala e non registra nulla', async (t) => {
  let clock = Date.UTC(2026, 11, 24);
  const nass = await startNass(t, { now: () => clock });
  const { people: { bea, ada }, files, ids } = scenario(nass);
  const folder = (await bea.ok(201, 'POST', '/folders', { name: 'Casa', parent_id: null })).id;
  const id = files[2]!;
  await bea.ok(200, 'PUT', `/files/${id}/placement`, { folder_id: folder });
  const before = await bea.ok<FileJson>(200, 'GET', `/files/${id}`);
  clock += 5000;
  assert.deepEqual(await traces(nass, async () => {
    for (const body of [{}, { name: 'f2' }, { name: ' f2.pdf ' }, { class_ids: ids('doc,fat') }, { modified_at: before.modified_at }, { name: 'f2.pdf', class_ids: ids('doc,fat'), modified_at: before.modified_at }]) {
      assert.deepEqual(await bea.ok(200, 'PATCH', `/files/${id}`, body), before);
    }
    assert.deepEqual(await bea.ok(200, 'PUT', `/files/${id}/placement`, { folder_id: folder }), before);
    await bea.ok(200, 'DELETE', `/files/${files[1]}/placement`);
    for (const body of [
      { op: 'move', ids: [id], folder_id: folder }, { op: 'unplace', ids: [files[1]] }, { op: 'classify', ids: [id], class_ids: ids('doc'), mode: 'add' },
      { op: 'classify', ids: [id], class_ids: ids('per'), mode: 'remove' }, { op: 'classify', ids: [id], class_ids: ids('doc,fat') }, { op: 'trash', ids: [] },
    ]) assert.deepEqual(await bea.ok(200, 'POST', '/files/batch', body), { ok: body.ids, failed: [] }, JSON.stringify(body));
    await ada.ok(204, 'DELETE', '/trash');
  }), NOTHING);
  assert.deepEqual(await bea.ok(200, 'GET', `/files/${id}`), before);
});

test('lo sa solo chi c\'entra, e una volta sola', async (t) => {
  const nass = await startNass(t);
  const { all, people: { bea, ciro }, files, ids } = scenario(nass);
  const everyone = await Promise.all(all.map((person) => person.live()));
  const heard = async (): Promise<string> => (await Promise.all(everyone.map((one) => one.drain(40)))).map((signals) => signals.map((signal) => signal.topics.join('+')).join(' ') || '-').join(' | ');
  await heard();
  const folder = (await bea.ok(201, 'POST', '/folders', { name: 'Casa', parent_id: null })).id;
  assert.equal(await heard(), '- | folders | - | -');
  await bea.ok(200, 'PATCH', `/files/${files[3]}`, { name: 'Diario' });
  assert.equal(await heard(), '- | files | - | -', 'il file è privato');
  await bea.ok(200, 'PATCH', `/files/${files[1]}`, { name: 'Contratto', modified_at: 3 });
  assert.equal(await heard(), 'files | files | files | files');
  await bea.ok(200, 'PATCH', `/files/${files[1]}`, { class_ids: ids('per') });
  assert.equal(await heard(), 'files | files | files | files', 'sparisce agli altri, e devono saperlo');
  await bea.ok(200, 'PATCH', `/files/${files[1]}`, { class_ids: ids('per,doc') });
  assert.equal(await heard(), '- | files | - | -');
  await ciro.ok(200, 'PATCH', `/files/${files[7]}`, { name: 'Fattura' });
  assert.equal(await heard(), 'files | files | files | -', 'Dina non vede le fatture');
  await bea.ok(200, 'PUT', `/files/${files[1]}/placement`, { folder_id: folder });
  assert.equal(await heard(), '- | files+folders | - | -');
  await bea.ok(200, 'POST', '/files/batch', { op: 'move', ids: files.slice(1), folder_id: null });
  assert.equal(await heard(), '- | files+folders | - | -');
  for (const one of everyone) one.close();
});

test('il registro racconta ciò che succede, ma non i nomi dei file privati', async (t) => {
  const nass = await startNass(t);
  const { people: { bea }, files, ids } = scenario(nass);
  const said = async (work: () => Promise<unknown>): Promise<string> => (await traces(nass, work)).activity.map((row) => {
    assert.equal(row.user_id, bea.id);
    return `${row.action} ${files.indexOf(row.target_id)} ${row.target_name} ${JSON.stringify(row.detail)}`;
  }).join('\n');
  const patch = (n: number, body: object) => (): Promise<unknown> => bea.ok(200, 'PATCH', `/files/${files[n]}`, body);
  const [doc, per] = [ids('doc'), ids('per')];
  assert.equal(await said(patch(1, { name: 'Contratto' })), 'file.rename 1 Contratto.pdf {"from":"f1.pdf"}');
  assert.equal(await said(patch(1, { modified_at: 7 })), '');
  assert.equal(await said(patch(3, { name: 'Diario' })), 'file.rename 3 null {}');
  // Da condiviso a privato e viceversa: né il nome di prima né quello di dopo.
  assert.equal(await said(patch(1, { name: 'Segreto', class_ids: per })), 'file.rename 1 null {}\nfile.classify 1 null {}');
  assert.equal(await said(patch(1, { name: 'Pubblico', class_ids: doc })), 'file.rename 1 null {}\nfile.classify 1 null {}');
  assert.equal(await said(patch(1, { class_ids: ids('doc,fat') })), `file.classify 1 Pubblico.pdf ${JSON.stringify({ from: doc, to: ids('doc,fat') })}`);
  assert.equal(await said(() => bea.ok(204, 'DELETE', `/files/${files[3]}`)), 'file.trash 3 null {}');
  assert.equal(await said(() => bea.ok(200, 'POST', `/files/${files[3]}/restore`)), 'file.restore 3 null {}');
  assert.equal(await said(() => bea.ok(200, 'POST', '/files/batch', { op: 'classify', ids: [files[4]], class_ids: doc })), 'file.classify 4 null {}');
  assert.equal(await said(() => bea.ok(200, 'POST', '/files/batch', { op: 'classify', ids: [files[4]], class_ids: per, mode: 'add' })), 'file.classify 4 null {}');
  // Tanti file insieme: una riga sola, con il numero.
  assert.equal(await said(() => bea.ok(200, 'POST', '/files/batch', { op: 'trash', ids: [files[3], files[4], files[5]] })), 'file.trash -1 null {"count":3}');
  assert.equal(await said(() => bea.ok(200, 'POST', '/files/batch', { op: 'purge', ids: [files[3], files[4]] })), 'file.purge -1 null {"count":2}');
  assert.equal(await said(() => bea.ok(204, 'DELETE', `/trash/${files[5]}`)), 'file.purge 5 null {}');
  // Sistemare nelle proprie cartelle è affar suo.
  assert.equal(await said(() => bea.ok(200, 'PUT', `/files/${files[1]}/placement`, { folder_id: null })), '');
});

test('sistemare un file vale solo per chi lo fa', async (t) => {
  const nass = await startNass(t);
  const { all, people: { bea, ciro, dina }, files } = scenario(nass);
  const mine = (await bea.ok(201, 'POST', '/folders', { name: 'Casa', parent_id: null })).id;
  const theirs = (await ciro.ok(201, 'POST', '/folders', { name: 'Casa', parent_id: null })).id;
  const id = files[1]!;
  const moved = await bea.ok<FileJson>(200, 'PUT', `/files/${id}/placement`, { folder_id: mine });
  assert.deepEqual([moved.placed, moved.folder_id], [true, mine]);
  assert.deepEqual((await dina.ok(200, 'PUT', `/files/${id}/placement`, { folder_id: null })).folder_id, null);
  const places = await Promise.all(all.map(async (person) => {
    const { placed, folder_id: folder } = await person.ok<FileJson>(200, 'GET', `/files/${id}`);
    return placed ? folder : 'da sistemare';
  }));
  assert.deepEqual(places, ['da sistemare', mine, 'da sistemare', null]);
  const [wrong, missing] = [await bea.put(`/files/${id}/placement`, { folder_id: theirs }), await bea.put(`/files/${id}/placement`, { folder_id: newId() })];
  assert.deepEqual([wrong.status, wrong.body], [404, missing.body]);
  for (const body of [{}, { folder_id: 5 }, { folder_id: '' }, { folder_id: 'root' }]) assert.equal((await bea.put(`/files/${id}/placement`, body)).status, 422, JSON.stringify(body));
  const back = await bea.ok<FileJson>(200, 'DELETE', `/files/${id}/placement`);
  assert.deepEqual([back.placed, back.folder_id], [false, null]);
});

test('tante modifiche insieme: ogni file si giudica da solo, il resto va avanti', async (t) => {
  const nass = await startNass(t);
  const { people: { bea, ciro }, files, ids, numbers } = scenario(nass);
  const missing = newId();
  const everything = [...files.slice(1), missing, files[1]!];
  const batch = async (person: Client, body: object): Promise<string> => {
    const { ok, failed } = await person.ok<{ ok: string[]; failed: { id: string; code: string; message: string }[] }>(200, 'POST', '/files/batch', { ids: everything, ...body });
    // Ogni file compare una volta sola, tra i riusciti o tra gli altri.
    assert.deepEqual([...ok, ...failed.map((one) => one.id)].sort(), [...new Set(everything)].sort());
    assert.deepEqual(failed.find((one) => one.id === missing), { id: missing, code: 'not_found', message: 'File non trovato.' });
    const codes = Map.groupBy(failed.filter((one) => one.id !== missing), (one) => one.code);
    return [`ok: ${numbers(ok.map((id) => ({ id })))}`, ...[...codes].sort().map(([code, list]) => `${code}: ${numbers(list)}`)].join(', ');
  };
  const folder = (await bea.ok(201, 'POST', '/folders', { name: 'Casa', parent_id: null })).id;
  assert.equal(await batch(bea, { op: 'move', folder_id: folder }), 'ok: 1 2 3 4 5 6 7 9, not_found: 8 10');
  assert.equal(numbers(await readAll(bea, `/files?folder=${folder}`)), '1 2 3 4 5 6 7 9');
  assert.equal(await batch(bea, { op: 'unplace' }), 'ok: 1 2 3 4 5 6 7 9, not_found: 8 10');
  assert.equal(numbers(await readAll(bea, '/files?folder=unplaced')), '1 2 3 4 5 6 7 9');
  assert.equal(await batch(bea, { op: 'classify', class_ids: ids('doc'), mode: 'add' }), 'ok: 1 2 3 4 5 7, forbidden: 6 9, not_found: 8 10');
  assert.equal(await batch(bea, { op: 'classify', class_ids: ids('doc'), mode: 'remove' }), 'ok: 2 3 4 7, class_required: 1 5, forbidden: 6 9, not_found: 8 10');
  assert.equal(await batch(bea, { op: 'classify', class_ids: ids('ris'), mode: 'replace' }), 'ok: , forbidden: 6 9, not_found: 8 10, validation: 1 2 3 4 5 7');
  assert.equal(await batch(bea, { op: 'trash' }), 'ok: 1 3 4 5, forbidden: 2 6 7 9, not_found: 8 10');
  assert.equal(await batch(ciro, { op: 'restore' }), 'ok: 1 5, not_found: 2 3 4 6 7 8 9 10');
  assert.equal(await batch(ciro, { op: 'trash' }), 'ok: 1 5, forbidden: 2 6 7 8 9 10, not_found: 3 4');
  assert.equal(await batch(ciro, { op: 'purge' }), 'ok: , forbidden: 1 5, not_found: 2 3 4 6 7 8 9 10');
  assert.equal(await batch(bea, { op: 'purge' }), 'ok: 1 3 4 5, not_found: 2 6 7 8 9 10');
  assert.equal(numbers(await readAll(bea, '/files')), '2 6 7 9');
});

test('tante modifiche insieme lasciano una traccia sola', async (t) => {
  const nass = await startNass(t);
  const { people: { ada, bea }, files, ids } = scenario(nass);
  const everyone = ['ada', 'bea', 'ciro', 'dina'];
  const folder = (await bea.ok(201, 'POST', '/folders', { name: 'Casa', parent_id: null })).id;
  const move = await traces(nass, () => bea.ok(200, 'POST', '/files/batch', { op: 'move', ids: [files[1], files[2], files[3]], folder_id: folder }));
  // Tre file, e la cartella di cui cambia il numero.
  assert.deepEqual(move, { journal: { bea: 4 }, activity: [], signals: [{ topics: 'files,folders', users: ['bea'], origin: bea.session }] });
  const classify = await traces(nass, () => ada.ok(200, 'POST', '/files/batch', { op: 'classify', ids: [files[1], files[2], files[6]], class_ids: ids('doc') }));
  assert.deepEqual(classify.journal, { ada: 2, bea: 2, ciro: 2, dina: 2 }, 'f1 era già così');
  assert.deepEqual(classify.signals, [{ topics: 'files', users: everyone, origin: ada.session }]);
  assert.deepEqual(classify.activity.map((row) => [row.action, row.target_id, row.detail]), [['file.classify', null, { count: 2 }]]);
  const trash = await traces(nass, () => ada.ok(200, 'POST', '/files/batch', { op: 'trash', ids: files.slice(1) }));
  assert.deepEqual(trash.signals, [{ topics: 'files', users: ['ada', 'ciro', 'dina'], origin: ada.session }, { topics: 'files,folders', users: ['bea'], origin: ada.session }]);
  assert.deepEqual(trash.activity.map((row) => row.detail), [{ count: 10 }]);
  const purge = await traces(nass, () => ada.ok(200, 'POST', '/files/batch', { op: 'purge', ids: files.slice(1) }));
  assert.deepEqual([purge.journal, purge.signals, purge.activity.map((row) => row.detail)], [{}, [], [{ count: 10 }]]);
});

test('le richieste sbagliate spiegano quale campo non va', async (t) => {
  const nass = await startNass(t);
  const { people: { bea }, files, ids } = scenario(nass);
  const id = files[1]!;
  const refused = async (method: string, path: string, body: unknown, field: string): Promise<void> => {
    const reply = await bea.send(method, path, body);
    assert.deepEqual([reply.status, reply.body.error.code], [422, 'validation'], JSON.stringify(body)?.slice(0, 80));
    assert.deepEqual(Object.keys(reply.body.error.details.fields), field.split(' '), JSON.stringify(body).slice(0, 80));
  };
  for (const [body, field] of [
    [{ name: 5 }, 'name'], [{ name: null }, 'name'], [{ class_ids: 'x' }, 'class_ids'], [{ class_ids: null }, 'class_ids'], [{ class_ids: [5] }, 'class_ids'], [{ class_ids: ['x'] }, 'class_ids'],
    [{ class_ids: [newId()] }, 'class_ids'], [{ modified_at: '2026-01-01' }, 'modified_at'], [{ modified_at: 1.5 }, 'modified_at'], [{ modified_at: null }, 'modified_at'],
    [{ modified_at: 1e18 }, 'modified_at'], [{ name: [], modified_at: true }, 'name modified_at'],
  ] as const) await refused('PATCH', `/files/${id}`, body, field);
  const calendar = nass.klass('calendar', 'Studio', { [bea.id]: 'va**' });
  await refused('PATCH', `/files/${id}`, { class_ids: [calendar] }, 'class_ids');
  for (const [body, field] of [
    [{ op: 'trash' }, 'ids'], [{ ids: [] }, 'op'], [{ op: 'delete', ids: [] }, 'op'], [{ op: 'trash', ids: 'x' }, 'ids'], [{ op: 'trash', ids: ['x'] }, 'ids'], [{ op: 'trash', ids: [null] }, 'ids'],
    [{ op: 'trash', ids: Array.from({ length: 501 }, newId) }, 'ids'], [{ op: 'move', ids: [id] }, 'folder_id'], [{ op: 'move', ids: [id], folder_id: 7 }, 'folder_id'],
    [{ op: 'classify', ids: [id] }, 'class_ids'], [{ op: 'classify', ids: [id], class_ids: ids('doc'), mode: 'x' }, 'mode'], [{ op: 'toString', ids: [id] }, 'op'], [{ op: '__proto__', ids: [id] }, 'op'],
  ] as const) await refused('POST', '/files/batch', body, field);
  assert.equal((await bea.post('/files/batch', { op: 'move', ids: [id], folder_id: newId() })).status, 404);
  // Chi scrive `null` in un campo che non serve non sbaglia: vale come non averlo scritto.
  assert.deepEqual(await bea.ok(200, 'POST', '/files/batch', { op: 'unplace', ids: [id], folder_id: null, class_ids: null, mode: null }), { ok: [id], failed: [] });
  assert.deepEqual(await bea.ok(200, 'POST', '/files/batch', { op: 'classify', ids: [id], class_ids: ids('doc'), mode: null }), { ok: [id], failed: [] });
  await refused('POST', '/files/batch', { op: 'classify', ids: [id], class_ids: null }, 'class_ids');
  assert.equal((await bea.fetch(`/files/${id}`, { method: 'PATCH', body: '{"name":' })).status, 400);
  assert.equal((await bea.ok(200, 'POST', '/files/batch', { op: 'trash', ids: Array.from({ length: 500 }, newId) })).failed.length, 500);
  for (const path of ['/files/x', '/files/..%2f..%2fetc', '/files/%00', `/files/${id.toUpperCase()}`]) assert.equal((await bea.get(path)).status, 404, path);
  assert.equal((await bea.ok(200, 'GET', `/files/${id}`)).name, 'f1.pdf');
});

test('un corpo che non è un oggetto è un errore di chi scrive, non del server', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const id = nass.file(bea.id, 'a.pdf');
  for (const body of [[], 'x', 5, null]) assert.equal((await bea.patch(`/files/${id}`, body)).status, 422, JSON.stringify(body));
});

test('un permesso tolto vale dalla richiesta dopo', async (t) => {
  const nass = await startNass(t);
  const { people: { bea, ciro }, files, classes, ids } = scenario(nass);
  const id = files[1]!;
  await ciro.ok(200, 'PATCH', `/files/${id}`, { name: 'Prima' });
  nass.grant(ciro.id, classes['doc']!, 'v---');
  assert.equal((await ciro.patch(`/files/${id}`, { name: 'Dopo' })).status, 403);
  assert.equal((await ciro.delete(`/files/${id}`)).status, 403);
  assert.deepEqual((await ciro.ok(200, 'GET', `/files/${id}`)).can, { edit: false, delete: false });
  nass.grant(ciro.id, classes['doc']!, '----');
  for (const [method, path, body] of [['GET', `/files/${id}`], ['PATCH', `/files/${id}`, { name: 'x' }], ['PUT', `/files/${id}/placement`, { folder_id: null }], ['DELETE', `/files/${id}`]] as const) {
    assert.equal((await ciro.send(method, path, body)).status, 404, method);
  }
  assert.deepEqual((await ciro.ok(200, 'GET', `/files?class=${classes['doc']}`)).items, []);
  // Dove non ha più il permesso di aggiungere non mette neanche i suoi.
  nass.grant(bea.id, classes['fat']!, 'v-o-');
  assert.equal((await bea.patch(`/files/${id}`, { class_ids: ids('doc,fat') })).status, 403);
});

test('un file senza classe prende il modello di nome quando entra nella prima, e poi mai più', async (t) => {
  const nass = await startNass(t);
  nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea');
  const at = new Date(2026, 1, 3, 12).getTime(); // il 3 febbraio dove si trova il server
  const klass = (name: string, template?: string): string => nass.klass('files', name, { [bea.id]: 'vaoo' }, template ? { template } : {});
  const [bills, plain, odd] = [klass('Bollette', '{data} {nome}'), klass('Varie'), klass('Casa / {nome}', '{classe} di {utente} {anno}{mese}')];
  const add = (name: string): string => nass.file(bea.id, name, [], { modifiedAt: at });
  const names = async (ids: string[]): Promise<string[]> => Promise.all(ids.map(async (id) => (await bea.ok<FileJson>(200, 'GET', `/files/${id}`)).name));

  // In blocco, come fa l'app dall'avviso "da classificare": un segnale e una riga sola, e il nome di prima non resta scritto.
  const some = [add('Luce.PDF'), add('Gas.pdf'), add('Acqua')];
  const { activity, signals, journal } = await traces(nass, () => bea.ok(200, 'POST', '/files/batch', { op: 'classify', ids: some, class_ids: [bills, plain] }));
  assert.deepEqual([await names(some), activity.length, signals.length, journal], [['2026-02-03 Luce.PDF', '2026-02-03 Gas.pdf', '2026-02-03 Acqua'], 1, 1, { ada: 3, bea: 3 }]);
  assert.deepEqual((await readAll(bea, '/files?query=2026-02-03+luce')).map((file) => file.id), [some[0]]);

  // Da qui in poi il nome è di chi lo scrive: cambiare classe, o tornare in quella, non lo tocca più.
  await bea.ok(200, 'PATCH', `/files/${some[0]}`, { name: 'Luce di febbraio' });
  for (const classes of [[plain], [bills], [odd, bills]]) assert.equal((await bea.ok(200, 'PATCH', `/files/${some[0]}`, { class_ids: classes })).name, 'Luce di febbraio.PDF');

  // Conta la classe principale, e il modello si applica al nome e alla data scelti nella stessa richiesta.
  const [a, b, c] = [add('a.txt'), add('b.txt'), add('c.txt')];
  assert.equal((await bea.ok(200, 'PATCH', `/files/${a}`, { class_ids: [plain, bills] })).name, 'a.txt');
  const told = await traces(nass, async () => {
    const changed = await bea.ok<FileJson>(200, 'PATCH', `/files/${b}`, { class_ids: [bills], name: 'Affitto', modified_at: new Date(2025, 11, 31, 23, 59).getTime() });
    assert.deepEqual([changed.name, changed.fs_name, changed.ext, changed.class_ids], ['2025-12-31 Affitto.txt', '2025-12-31 Affitto.txt', 'txt', [bills]]);
  });
  assert.deepEqual(told.activity.map((row) => row.action), ['file.rename', 'file.classify']);
  // Ciò che c'è dentro un segnaposto è solo testo: né una barra né un altro segnaposto fanno danni. Gli omonimi si distinguono come sempre.
  const quiet = await traces(nass, async () => assert.equal((await bea.ok(200, 'PATCH', `/files/${c}`, { class_ids: [odd] })).name, 'Casa - {nome} di Bea 202602.txt'));
  assert.deepEqual(quiet.activity.map((row) => row.action), ['file.classify'], 'il nome non l\'ha cambiato una persona');
  const d = add('d.txt');
  const twin = await bea.ok<FileJson>(200, 'POST', '/files/batch', { op: 'classify', ids: [d], class_ids: [odd], mode: 'add' }).then(() => bea.ok<FileJson>(200, 'GET', `/files/${d}`));
  assert.deepEqual([twin.name, twin.fs_name], ['Casa - {nome} di Bea 202602.txt', `Casa - {nome} di Bea 202602 (${d.slice(-4)}).txt`]);

  // Se una classe non va bene il nome resta quello di prima.
  const e = add('e.txt');
  await bea.ok(422, 'PATCH', `/files/${e}`, { class_ids: [bills, newId()], name: 'nuovo' });
  assert.deepEqual(await names([e]), ['e.txt']);
});

test('il giorno che finisce nel nome è quello di chi chiede, non quello del server', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const bills = nass.klass('files', 'Bollette', { [bea.id]: 'vaoo' }, { template: '{data} {nome} {anno}-{mese}' });
  const at = Date.UTC(2025, 11, 31, 23, 30);
  const here = templateName(nass.ctx, { name: 'a.txt', owner_id: bea.id, modified_at: at }, bills, Intl.DateTimeFormat().resolvedOptions().timeZone);
  for (const [zone, expected] of [
    ['Europe/Zurich', '2026-01-01 a 2026-01.txt'], ['America/New_York', '2025-12-31 a 2025-12.txt'], ['Pacific/Kiritimati', '2026-01-01 a 2026-01.txt'], ['UTC', '2025-12-31 a 2025-12.txt'],
    // Senza, o con uno che non esiste, vale il fuso del server.
    ['', here], ['Marte/Olympus', here], ['+02:00', here],
  ] as const) {
    const headers = { 'Content-Type': 'application/json', ...(zone && { 'Time-Zone': zone }) };
    const classified = await bea.fetch(`/files/${nass.file(bea.id, 'a.txt', [], { modifiedAt: at })}`, { method: 'PATCH', headers, body: JSON.stringify({ class_ids: [bills] }) });
    assert.equal(((await classified.json()) as FileJson).name, expected, `classificato da ${zone || 'chi non lo dice'}`);
    const wish = { client_ref: newId(), name: 'a.txt', size: 2, modified_at: at, class_ids: [bills] };
    const { id } = await bea.ok<{ id: string }>(201, 'POST', '/uploads', wish);
    const sent = await bea.fetch(`/uploads/${id}`, { method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/octet-stream', 'Upload-Offset': '0' }, body: 'ok' });
    assert.equal(((await sent.json()) as { file: FileJson }).file.name, expected, `caricato da ${zone || 'chi non lo dice'}`);
  }
});

test('il nome fatto con il modello tiene l\'estensione, resta entro duecento caratteri e non è mai vuoto', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const make = (template: string, name: string): string =>
    templateName(nass.ctx, { name, owner_id: bea.id, modified_at: new Date(2026, 1, 3, 12).getTime() }, nass.klass('files', newId(), {}, { template }), 'Europe/Zurich');
  for (const [template, name, expected] of [
    ['{nome}', 'a.b.pdf', 'a.b.pdf'], ['{nome}.pdf', 'a.pdf', 'a.pdf.pdf'], ['{nome}.pdf', 'a.jpg', 'a.pdf.jpg'], ['{nome}. ', 'a.pdf', 'a.pdf'], ['Rata {mese}.{anno}', 'a.pdf', 'Rata 02.2026.pdf'],
    ['Rata {mese}.{anno}', 'a', 'Rata 02.2026'], ['{nome} {', 'a.pdf', 'a {.pdf'], ['{{nome}}', 'a.pdf', '{a}.pdf'], ['..{nome}', 'a.pdf', 'a.pdf'], ['{data}{nome}', '👨‍👩‍👧.heic', '2026-02-03👨‍👩‍👧.heic'],
    ['{nome}', `${'x'.repeat(196)}.pdf`, `${'x'.repeat(196)}.pdf`], ['{nome} {anno}', `${'x'.repeat(196)}.pdf`, `${'x'.repeat(196)}.pdf`], ['{anno} {nome}', `${'x'.repeat(196)}.pdf`, `2026 ${'x'.repeat(191)}.pdf`],
  ] as const) assert.equal(make(template, name), expected, `${template} su ${name.slice(0, 30)}`);
  nass.ctx.db.run('UPDATE users SET display_name = ? WHERE id = ?', '...', bea.id);
  assert.equal(make('{utente}', 'a.pdf'), 'a.pdf');
});

test('chi perde il ruolo o l\'account mentre la sua richiesta sta arrivando non la porta a termine', async (t) => {
  const nass = await startNass(t);
  const { people: { ada, ciro }, files, ids } = scenario(nass);
  const { db } = nass.ctx;
  const role = (value: string) => (): unknown => db.run('UPDATE users SET role = ? WHERE id = ?', value, ada.id);
  const before = db.all('SELECT * FROM files ORDER BY id');
  for (const [method, path, body, status] of [
    ['PATCH', `/files/${files[3]}`, { name: 'preso.pdf' }, 404], ['PATCH', `/files/${files[1]}`, { class_ids: ids('ris') }, 404], ['PUT', `/files/${files[5]}/placement`, { folder_id: null }, 404],
    ['POST', '/files/batch', { op: 'trash', ids: files.slice(1) }, 200],
  ] as const) {
    assert.equal(await sendSlowly(nass, ada, method, path, body, role('member')), status, path);
    role('admin')();
  }
  assert.equal(await sendSlowly(nass, ciro, 'PATCH', `/files/${files[1]}`, { name: 'x' }, () => db.run('UPDATE users SET active = 0 WHERE id = ?', ciro.id)), 401);
  assert.deepEqual(db.all('SELECT * FROM files ORDER BY id'), before);
});

test('richieste nello stesso istante non si pestano i piedi', async (t) => {
  const nass = await startNass(t);
  const { people: { ada, bea, ciro }, files, ids, numbers } = scenario(nass);
  const id = files[1]!;
  const folders = await Promise.all(Array.from({ length: 5 }, async (_, i) => (await bea.ok(201, 'POST', '/folders', { name: `C${i}`, parent_id: null })).id as string));
  const replies = await Promise.all([
    ...folders.map((folder) => bea.put(`/files/${id}/placement`, { folder_id: folder })),
    ...Array.from({ length: 5 }, (_, i) => bea.patch(`/files/${id}`, { name: `Nome ${i}` })),
    ...Array.from({ length: 5 }, (_, i) => ciro.patch(`/files/${id}`, { class_ids: i % 2 ? ids('doc') : ids('doc,fat') })),
    ada.post('/files/batch', { op: 'trash', ids: files.slice(1) }), ada.post('/files/batch', { op: 'restore', ids: files.slice(1) }), bea.delete(`/files/${id}`), bea.post(`/files/${id}/restore`),
  ]);
  for (const { status, body } of replies) assert.ok([200, 204, 403, 404].includes(status), `${status} ${JSON.stringify(body)}`);
  await ada.ok(200, 'POST', '/files/batch', { op: 'restore', ids: files.slice(1) });
  assert.equal(numbers(await readAll(ada, `/files?owner=${bea.id}`)), '1 2 3 4 5 6 7');
  const counts = (await bea.ok<{ items: { file_count: number }[] }>(200, 'GET', '/folders')).items.map((folder) => folder.file_count);
  assert.equal(counts.reduce((a, b) => a + b), 1, 'il file sta in una cartella sola');
  assert.equal(nass.ctx.db.get<{ n: number }>('SELECT count(*) AS n FROM file_classes WHERE file_id = ?', id)!.n, (await ada.ok(200, 'GET', `/files/${id}`)).class_ids.length);
});
