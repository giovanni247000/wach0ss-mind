import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, type TestContext } from 'node:test';
import type { Param } from '../src/core/db.ts';
import { newId } from '../src/core/ids.ts';
import { startNass, type Client, type Listener, type Nass, type Reply } from './help.ts';

const DAY = 86_400_000;
const NOTHING = { view: false, add: false, edit: 'none', delete: 'none' };
const COLLABORATE = { view: true, add: true, edit: 'own', delete: 'own' };

const code = (reply: Reply): [number, string] => [reply.status, reply.body?.error?.code];
const fields = (reply: Reply): string[] => Object.keys(reply.body?.error?.details?.fields ?? {}).sort();
/** Codice e `details.count` di una classe ancora in uso. */
const inUse = (reply: Reply): [number, string, number] => [...code(reply), reply.body?.error?.details?.count];
const rows = (nass: Nass, sql: string, ...params: Param[]): Record<string, any>[] => nass.ctx.db.all(sql, ...params).map((row) => ({ ...row }));
/** Chi deve rileggere tutto da capo. */
const resets = (nass: Nass): string[] => rows(nass, "SELECT user_id FROM changes WHERE kind = 'reset' ORDER BY seq").map((row) => row['user_id']);
const classesOf = (nass: Nass, file: string): string[] =>
  rows(nass, 'SELECT class_id FROM file_classes WHERE file_id = ? ORDER BY position', file).map((row) => row['class_id']);
const eventClass = (nass: Nass, id: string): string | undefined => rows(nass, 'SELECT class_id FROM events WHERE id = ?', id)[0]?.['class_id'];

function event(nass: Nass, owner: Client, classId: string, deletedAt: number | null = null): string {
  const id = newId();
  nass.ctx.db.run(
    `INSERT INTO events (id, owner_id, class_id, title, all_day, start_date, end_date, tz, span_start, span_end, search, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, 'Impegno', 1, '2026-12-24', '2026-12-24', 'Europe/Rome', 0, 9007199254740991, '', 0, 0, ?)`,
    id, owner.id, classId, deletedAt,
  );
  return id;
}

function upload(nass: Nass, owner: Client, classIds: string[], extra: { fileId?: string; replaces?: string } = {}): string {
  const id = newId();
  nass.ctx.db.run(
    "INSERT INTO uploads (id, user_id, client_ref, name, size, class_ids, created_at, updated_at, file_id, replace_file_id) VALUES (?, ?, ?, 'x', 10, ?, 0, 0, ?, ?)",
    id, owner.id, id, JSON.stringify(classIds), extra.fileId ?? null, extra.replaces ?? null,
  );
  return id;
}
const uploadClasses = (nass: Nass, id: string): string[] => JSON.parse(rows(nass, 'SELECT class_ids FROM uploads WHERE id = ?', id)[0]!['class_ids']);

function folder(nass: Nass, owner: Client, name: string, classIds: string[]): string {
  const id = newId();
  nass.ctx.db.run('INSERT INTO folders VALUES (?, ?, NULL, ?, ?, 0, 0)', id, owner.id, name, name);
  classIds.forEach((classId, i) => nass.ctx.db.run('INSERT INTO folder_classes (folder_id, class_id, position) VALUES (?, ?, ?)', id, classId, i));
  return id;
}
const defaults = (nass: Nass, id: string): string[] =>
  rows(nass, 'SELECT class_id FROM folder_classes WHERE folder_id = ? ORDER BY position', id).map((row) => row['class_id']);

/** Gli argomenti arrivati a ognuno finora. L'ultimo segnale, finto, dice che non c'è altro in viaggio: così non serve aspettare "abbastanza". */
async function heard(nass: Nass, listeners: Record<string, Listener>): Promise<Record<string, string[]>> {
  const last = newId();
  nass.ctx.bus.emit({ topics: [], origin: last });
  const out: Record<string, string[]> = {};
  for (const [name, listener] of Object.entries(listeners)) {
    const topics = new Set<string>();
    for (let signal = await listener.next(2000); signal.origin !== last; signal = await listener.next(2000)) for (const topic of signal.topics) topics.add(topic);
    out[name] = [...topics].sort();
  }
  return out;
}

async function office(t: TestContext, now?: () => number) {
  const nass = await startNass(t, now ? { now } : {});
  const ada = nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea');
  const ciro = nass.user('ciro');
  return { nass, db: nass.ctx.db, ada, bea, ciro, everyone: (grant: string) => ({ [bea.id]: grant, [ciro.id]: grant }) };
}

// ---------------------------------------------------------------- Creazione

test('classe nuova: valori predefiniti, permesso iniziale a chi c\'è già, avvisato solo chi la vede', async (t) => {
  const { nass, ada, bea, ciro } = await office(t);
  const listeners = { ada: await ada.live(), bea: await bea.live() };
  const { id, ...plain } = await ada.ok(201, 'POST', '/admin/classes', { area: 'files', name: '  Contratti\t ', color: '#5b5bd6', icon: 'contract' });
  assert.deepEqual(plain, {
    area: 'files', name: 'Contratti', color: '#5B5BD6', icon: 'contract', description: '', scope: 'shared', position: 0, name_template: null,
    subclasses: [], default_grant: NOTHING, item_count: 0, grants: [],
  });
  assert.deepEqual(await heard(nass, listeners), { ada: ['classes', 'me'], bea: [] }, 'chi non la vede non sa che esiste');

  const open = await ada.ok(201, 'POST', '/admin/classes', {
    area: 'files', name: 'Foto', color: '#1F9D6B', icon: 'photo', description: 'Prima riga\nseconda', scope: 'personal', name_template: '{data} {nome}',
    default_grant: COLLABORATE,
  });
  assert.deepEqual([open.position, open.scope, open.description, open.name_template, open.default_grant], [1, 'personal', 'Prima riga\nseconda', '{data} {nome}', COLLABORATE]);
  assert.deepEqual(open.grants.map((g: any) => g.user_id).sort(), [ada.id, bea.id, ciro.id].sort());
  assert.deepEqual(await heard(nass, listeners), { ada: ['classes', 'me'], bea: ['classes', 'me'] });
  assert.deepEqual((await bea.ok(200, 'GET', '/bootstrap')).classes.map((c: any) => [c.id, c.grant]), [[open.id, COLLABORATE]]);
  assert.deepEqual(resets(nass), [], 'una classe vuota non cambia nessun file');

  const empty = await ada.ok(201, 'POST', '/admin/classes', {
    area: 'calendar', name: 'Contratti', color: '#5B5BD6', icon: 'calendar', description: null, scope: null, name_template: null,
    default_grant: { view: false, add: true, edit: 'all', delete: 'all' },
  });
  assert.deepEqual([empty.position, empty.scope, empty.default_grant, empty.grants], [0, 'shared', NOTHING, []], 'senza "vede" non resta nulla');
  assert.deepEqual((await ada.ok(200, 'GET', '/admin/classes')).items.map((c: any) => c.id), [empty.id, id, open.id], 'per area, poi per posto');
  const log = rows(nass, 'SELECT action, target_name AS name FROM activity ORDER BY id');
  assert.deepEqual(log, ['Contratti', 'Foto', 'Contratti'].map((name) => ({ action: 'class.create', name })));
  for (const listener of Object.values(listeners)) listener.close();
});

test('classe nuova: che cosa si accetta e che cosa no', async (t) => {
  const { ada } = await office(t);
  let n = 0;
  const make = (extra: object): Promise<Reply> => ada.post('/admin/classes', { area: 'files', name: `Classe ${n++}`, color: '#000000', icon: 'box', ...extra });
  const contract = readFileSync(new URL('../../docs/API.md', import.meta.url), 'utf8');
  const icons = /Chiavi `icon` ammesse[^`]*`([^`]+)`/.exec(contract)![1]!.split(/\s+/);
  assert.equal(icons.length, 40);
  for (const icon of icons) assert.equal((await make({ icon })).status, 201, icon);
  for (const [extra, field] of [
    [{ icon: 'dragon' }, 'icon'], [{ icon: 'document invoice' }, 'icon'], [{ icon: '' }, 'icon'], [{ icon: 3 }, 'icon'],
    [{ color: 'red' }, 'color'], [{ color: '#12345' }, 'color'], [{ color: '#1234567' }, 'color'],
    [{ name: '  ' }, 'name'], [{ name: 'x'.repeat(61) }, 'name'], [{ name: '\u200b' }, 'name'], [{ name: 7 }, 'name'], [{ description: 'x'.repeat(501) }, 'description'],
    [{ area: 'musica' }, 'area'], [{ scope: 'busy' }, 'scope'], [{ scope: 'privata' }, 'scope'], [{ area: 'calendar', name_template: '{nome}' }, 'name_template'],
    [{ default_grant: { add: true } }, 'default_grant.view'], [{ default_grant: { view: true, edit: 'tutti' } }, 'default_grant.edit'],
    [{ default_grant: 'tutto' }, 'default_grant'],
  ] as [object, string][]) {
    const reply = await make(extra);
    assert.deepEqual([code(reply), fields(reply)], [[422, 'validation'], [field]], JSON.stringify(extra));
  }
  assert.deepEqual(fields(await ada.post('/admin/classes', {})), ['area', 'color', 'icon', 'name']);
  for (const extra of [
    { area: 'calendar', scope: 'busy' }, { area: 'calendar', scope: 'personal' }, { scope: 'personal' }, { description: 'x'.repeat(500) }, { name: 'x'.repeat(60) },
  ]) {
    assert.equal((await make(extra)).status, 201, JSON.stringify(extra));
  }
  assert.equal((await make({ name: 'Città' })).status, 201);
  for (const name of ['Città', ' CITTÀ ', 'Citta\u0300']) assert.deepEqual(code(await make({ name })), [409, 'name_taken'], name);
  assert.equal((await make({ name: 'Citta' })).status, 201, 'un accento fa un altro nome');
  assert.equal((await make({ name: 'Città', area: 'calendar' })).status, 201, 'le due aree non si danno fastidio');
});

test('modello di nome: solo segnaposto conosciuti, almeno uno, niente percorsi', async (t) => {
  const { nass, ada } = await office(t);
  const klass = nass.klass('files', 'Fatture');
  const save = (name_template: unknown): Promise<Reply> => ada.patch(`/admin/classes/${klass}`, { name_template });
  // Una graffa mai chiusa, o chiusa senza essere stata aperta, è un carattere come gli altri.
  for (const good of [
    '{nome}', '{data} {nome}', 'Fattura {anno}-{mese}', '{utente} - {classe}', '{nome} {', '{nome}{nome', '} {nome}', '{{nome}}', '{nome} (copia) [1] à €',
  ]) {
    const reply = await save(good);
    assert.deepEqual([reply.status, reply.body.name_template], [200, good]);
  }
  for (const bad of ['fisso', '{cognome}', '{nome} {cognome}', '{Nome}', '{}', '{ nome }', '{nome}/{data}', '..\\{nome}', `{nome}${'x'.repeat(195)}`, 5, ['{nome}']]) {
    const reply = await save(bad);
    assert.deepEqual([code(reply), fields(reply)], [[422, 'validation'], ['name_template']], String(bad));
  }
  assert.equal((await save('  {nome}\n{data} ')).body.name_template, '{nome} {data}');
  for (const none of ['', '   ', null]) assert.deepEqual([(await save('{nome}')).body.name_template, (await save(none)).body.name_template], ['{nome}', null]);
});

// ---------------------------------------------------------------- Modifica

test('modificare una classe: cambia solo ciò che si manda, e lo sa solo chi la vede', async (t) => {
  const { nass, ada, bea, ciro } = await office(t);
  const klass = nass.klass('files', 'Documenti', { [bea.id]: 'vaoo' });
  nass.klass('files', 'Fatture');
  nass.file(bea.id, 'a.pdf', [klass]);
  const listeners = { ada: await nass.login(ada.id).live(), bea: await bea.live(), ciro: await ciro.live() };
  const seq = rows(nass, 'SELECT count(*) AS n FROM changes')[0];
  const patch = (body: object): Promise<any> => ada.ok(200, 'PATCH', `/admin/classes/${klass}`, body);

  const saved = await patch({ name: 'Carte', color: '#a24bc4', area: 'calendar', position: 9 });
  assert.deepEqual([saved.name, saved.color, saved.icon, saved.area, saved.position, saved.item_count], ['Carte', '#A24BC4', 'box', 'files', 0, 1]);
  assert.deepEqual(await heard(nass, listeners), { ada: ['classes'], bea: ['classes'], ciro: [] });
  assert.equal((await patch({ name: 'CARTE' })).name, 'CARTE', 'cambiare solo le maiuscole si può');
  assert.deepEqual([(await patch({ description: 'Ciao', icon: 'archive' })).description, (await patch({ description: null })).description], ['Ciao', '']);
  await heard(nass, listeners);

  // Il permesso iniziale vale per chi arriverà: chi c'è già non se ne accorge.
  const later = await patch({ default_grant: { view: true } });
  assert.deepEqual([later.default_grant, later.grants], [{ ...NOTHING, view: true }, [{ user_id: bea.id, ...COLLABORATE }]]);
  assert.deepEqual(await heard(nass, listeners), { ada: ['classes'], bea: [], ciro: [] });
  const { user } = await ada.ok(201, 'POST', '/admin/users', { username: 'dina', display_name: 'Dina' });
  assert.deepEqual(user.grants.filter((g: any) => g.class_id === klass), [{ class_id: klass, ...NOTHING, view: true }]);
  await heard(nass, listeners);

  const written = rows(nass, 'SELECT total_changes() AS n')[0];
  await patch({});
  await patch({ name: 'CARTE', description: '', scope: 'shared', name_template: null, default_grant: { view: true, add: false } });
  assert.deepEqual(rows(nass, 'SELECT total_changes() AS n')[0], written, 'senza cambiamenti non si scrive nulla');
  assert.deepEqual(await heard(nass, listeners), { ada: [], bea: [], ciro: [] });
  assert.deepEqual(rows(nass, 'SELECT count(*) AS n FROM changes')[0], seq, 'i file non sono cambiati: il telefono non deve rileggerli');

  assert.deepEqual(code(await ada.patch(`/admin/classes/${klass}`, { name: 'fatture' })), [409, 'name_taken']);
  assert.deepEqual(code(await ada.patch(`/admin/classes/${newId()}`, { name: 'X' })), [404, 'not_found']);
  const emptied = await ada.patch(`/admin/classes/${klass}`, { name: null, color: null, icon: null, scope: null, default_grant: null });
  assert.deepEqual(fields(emptied), ['color', 'default_grant', 'icon', 'name', 'scope']);
  assert.deepEqual(fields(await ada.patch(`/admin/classes/${klass}`, { scope: 'busy' })), ['scope']);
  assert.deepEqual(fields(await ada.patch(`/admin/classes/${nass.klass('calendar', 'Studio')}`, { name_template: '{nome}' })), ['name_template']);
  for (const listener of Object.values(listeners)) listener.close();
});

test('ordine delle classi: chi manca dall\'elenco resta in fondo', async (t) => {
  const { nass, ada, bea, ciro } = await office(t);
  const [a, b, c, d] = ['A', 'B', 'C', 'D'].map((name) => nass.klass('files', name, name === 'A' ? { [bea.id]: 'v---' } : {})) as [string, string, string, string];
  const other = nass.klass('calendar', 'Studio');
  const listeners = { ada: await nass.login(ada.id).live(), bea: await bea.live(), ciro: await ciro.live() };
  const order = async (): Promise<string[]> => (await ada.ok(200, 'GET', '/admin/classes')).items.filter((k: any) => k.area === 'files').map((k: any) => k.id);
  await ada.ok(204, 'PUT', '/admin/classes/order', { area: 'files', ids: [c, a] });
  assert.deepEqual(await order(), [c, a, b, d]);
  assert.deepEqual(await heard(nass, listeners), { ada: ['classes'], bea: ['classes'], ciro: [] });
  await ada.ok(204, 'PUT', '/admin/classes/order', { area: 'files', ids: [c, a, b, d] });
  await ada.ok(204, 'PUT', '/admin/classes/order', { area: 'files', ids: [] });
  assert.deepEqual(await heard(nass, listeners), { ada: [], bea: [], ciro: [] }, 'già in quest\'ordine');
  for (const ids of [[a, newId()], [other], ['boh'], 'x', null]) assert.deepEqual(fields(await ada.put('/admin/classes/order', { area: 'files', ids })), ['ids']);
  assert.deepEqual(fields(await ada.put('/admin/classes/order', { ids: [a] })), ['area']);
  assert.deepEqual(await order(), [c, a, b, d]);
  for (const listener of Object.values(listeners)) listener.close();
});

test('permessi di una classe: cambiano solo le persone inviate, e solo loro rileggono da capo', async (t) => {
  const { nass, ada, bea, ciro } = await office(t);
  const klass = nass.klass('files', 'Documenti', { [bea.id]: 'vaoo', [ciro.id]: 'v---' });
  const file = nass.file(ada.id, 'a.pdf', [klass]);
  const listeners = { ada: await nass.login(ada.id).live(), bea: await bea.live(), ciro: await ciro.live() };
  const put = (grants: object[]): Promise<any> => ada.ok(200, 'PUT', `/admin/classes/${klass}/grants`, { grants });
  assert.equal((await bea.get(`/files/${file}`)).status, 200);

  const saved = await put([{ user_id: bea.id, view: false, add: true, edit: 'all', delete: 'all' }, { user_id: ciro.id, ...NOTHING, view: true }]);
  assert.deepEqual(saved.grants, [{ user_id: ciro.id, ...NOTHING, view: true }]);
  assert.deepEqual(resets(nass), [bea.id], 'per Ciro non è cambiato nulla');
  assert.deepEqual(await heard(nass, listeners), { ada: ['classes', 'users'], bea: ['files', 'folders', 'me'], ciro: [] });
  assert.deepEqual(code(await bea.get(`/files/${file}`)), [404, 'not_found'], 'vale dalla richiesta successiva');

  await put([{ user_id: ada.id, view: true }]);
  assert.deepEqual(resets(nass), [bea.id], 'chi amministra vede già tutto');
  for (const [body, field] of [
    [{ grants: [{ user_id: ciro.id, view: false }, { user_id: newId(), view: true }] }, 'grants'],
    [{ grants: [{ user_id: ciro.id, view: false }, { user_id: ciro.id, view: true }] }, 'grants.user_id'],
    [{ grants: [{ class_id: klass, view: true }] }, 'grants.user_id'], [{}, 'grants'],
  ] as const) assert.deepEqual(fields(await ada.put(`/admin/classes/${klass}/grants`, body)), [field]);
  assert.deepEqual(code(await ada.put(`/admin/classes/${newId()}/grants`, { grants: [] })), [404, 'not_found']);
  assert.deepEqual(rows(nass, 'SELECT user_id FROM grants WHERE class_id = ? ORDER BY user_id', klass).map((r) => r['user_id']), [ada.id, ciro.id].sort());
  const logged = { target_name: 'Documenti', detail: '{"users":1}' };
  assert.deepEqual(rows(nass, "SELECT target_name, detail FROM activity WHERE action = 'class.grants'"), [logged, logged]);
  for (const listener of Object.values(listeners)) listener.close();
});

test('quanti elementi: senza il cestino, e senza contare gli impegni privati degli altri', async (t) => {
  const { nass, db, ada, bea, everyone } = await office(t);
  const doc = nass.klass('files', 'Documenti');
  const per = nass.klass('files', 'Personale', everyone('vaoo'), { scope: 'personal' });
  const stu = nass.klass('calendar', 'Studio');
  const pri = nass.klass('calendar', 'Privato', everyone('vaoo'), { scope: 'busy' });
  const dia = nass.klass('calendar', 'Diario', everyone('vaoo'), { scope: 'personal' });
  nass.file(ada.id, 'a', [doc]);
  nass.file(bea.id, 'b', [doc, per]);
  db.run('UPDATE files SET trashed_at = 1 WHERE id = ?', nass.file(bea.id, 'c', [doc]));
  for (const klass of [stu, pri, dia]) {
    event(nass, bea, klass);
    event(nass, bea, klass);
    event(nass, ada, klass);
    event(nass, ada, klass, nass.ctx.now());
  }
  const { items } = await ada.ok(200, 'GET', '/admin/classes');
  const counts = Object.fromEntries(items.map((c: any) => [c.id, c.item_count]));
  assert.deepEqual(counts, { [doc]: 2, [per]: 1, [stu]: 3, [pri]: 1, [dia]: 1 });
});

// ---------------------------------------------------------------- Ambito

test('ambito: restringere si può sempre, allargare solo se dentro non c\'è nulla di altri', async (t) => {
  const { nass, db, ada, bea, everyone } = await office(t);
  const RESERVE = { shared: 0, busy: 1, personal: 2 } as const;
  type Scope = keyof typeof RESERVE;
  const cases = [['files', ['shared', 'personal']], ['calendar', ['shared', 'busy', 'personal']]] as const;
  for (const [area, scopes] of cases) {
    for (const from of scopes as readonly Scope[]) {
      for (const to of scopes as readonly Scope[]) {
        if (from === to) continue;
        const put = (owner: Client, klass: string): string => (area === 'files' ? nass.file(owner.id, 'x', [klass]) : event(nass, owner, klass));
        const mine = nass.klass(area, `mia ${from} ${to}`, everyone('vaoo'), { scope: from });
        put(ada, mine);
        assert.equal((await ada.ok(200, 'PATCH', `/admin/classes/${mine}`, { scope: to })).scope, to, `${area} ${from} → ${to}`);

        const mixed = nass.klass(area, `di tutti ${from} ${to}`, everyone('vaoo'), { scope: from });
        put(ada, mixed);
        put(bea, mixed);
        put(bea, mixed);
        const reply = await ada.patch(`/admin/classes/${mixed}`, { scope: to, name: 'altro nome' });
        const stored = rows(nass, 'SELECT scope, name FROM classes WHERE id = ?', mixed)[0]!;
        if (RESERVE[to] > RESERVE[from]) {
          assert.deepEqual([reply.status, stored], [200, { scope: to, name: 'altro nome' }], `${area} ${from} → ${to}`);
          db.run('UPDATE classes SET name_key = id WHERE id = ?', mixed);
        } else {
          assert.deepEqual([inUse(reply), stored['scope']], [[409, 'class_in_use', 2], from], `${area} ${from} → ${to}`);
          assert.notEqual(stored['name'], 'altro nome', 'o tutto o niente');
        }
      }
    }
  }
});

test('ambito: contano anche il cestino, gli eventi che si possono ripristinare e i file in arrivo', async (t) => {
  let now = 1_766_566_800_000;
  const { nass, db, ada, bea, everyone } = await office(t, () => now);
  const widen = (klass: string): Promise<Reply> => ada.patch(`/admin/classes/${klass}`, { scope: 'shared' });
  const per = nass.klass('files', 'Personale', everyone('vaoo'), { scope: 'personal' });
  const trashed = nass.file(bea.id, 'x', [per]);
  db.run('UPDATE files SET trashed_at = 1 WHERE id = ?', trashed);
  assert.deepEqual(inUse(await widen(per)), [409, 'class_in_use', 1]);
  db.run('DELETE FROM files WHERE id = ?', trashed);
  const arriving = upload(nass, bea, [per]);
  assert.deepEqual(inUse(await widen(per)), [409, 'class_in_use', 1], 'chi lo sta mandando ha scelto una classe privata');
  // Un caricamento finito è già un file; uno che sostituisce un file ne tiene le classi.
  db.run('UPDATE uploads SET file_id = ? WHERE id = ?', newId(), arriving);
  upload(nass, bea, [per], { replaces: newId() });
  upload(nass, ada, [per]);
  assert.equal((await widen(per)).status, 200);

  const pri = nass.klass('calendar', 'Privato', everyone('vaoo'), { scope: 'busy' });
  const gone = event(nass, bea, pri, now);
  now += 30 * DAY - 1;
  assert.deepEqual(inUse(await widen(pri)), [409, 'class_in_use', 1]);
  now += 1;
  assert.equal((await widen(pri)).status, 200, 'dopo un mese non si può più ripristinare');
  assert.equal(eventClass(nass, gone), undefined, 'e quindi sparisce davvero, prima che la classe diventi condivisa');
});

test('restringere una classe toglie subito i file agli altri; chi li vedeva rilegge da capo', async (t) => {
  const { nass, ada, bea, ciro } = await office(t);
  const doc = nass.klass('files', 'Documenti', { [bea.id]: 'vaoo', [ciro.id]: 'v---' });
  const fat = nass.klass('files', 'Fatture', { [ciro.id]: 'v---' });
  const dina = nass.user('dina');
  const file = nass.file(bea.id, 'a.pdf', [doc, fat]);
  const home = folder(nass, ciro, 'casa', []);
  nass.ctx.db.run('INSERT INTO placements VALUES (?, ?, ?, 0)', ciro.id, file, home);
  const see = async (): Promise<number[]> => Promise.all([ada, bea, ciro, dina].map(async (who) => (await who.ok(200, 'GET', '/files')).items.length));
  const count = async (): Promise<number> => (await ciro.ok(200, 'GET', `/folders/${home}`)).file_count;
  assert.deepEqual([await see(), await count()], [[1, 1, 1, 0], 1]);
  const listeners = { ada: await nass.login(ada.id).live(), bea: await bea.live(), ciro: await ciro.live(), dina: await dina.live() };
  await ada.ok(200, 'PATCH', `/admin/classes/${doc}`, { scope: 'personal' });
  assert.deepEqual([await see(), await count()], [[0, 1, 0, 0], 0]);
  assert.deepEqual(code(await ciro.get(`/files/${file}`)), [404, 'not_found'], 'nemmeno passando dall\'altra classe');
  assert.deepEqual(resets(nass).sort(), [ada.id, bea.id, ciro.id].sort());
  const all = ['classes', 'files', 'folders'];
  assert.deepEqual(await heard(nass, listeners), { ada: all, bea: all, ciro: all, dina: [] }, 'cambia anche quanti file contano le cartelle');
  for (const listener of Object.values(listeners)) listener.close();
});

test('chi ha nel cestino i file di una classe lo sa quando la classe cambia', async (t) => {
  const { nass, ada, bea, ciro, everyone } = await office(t);
  const doc = nass.klass('files', 'Documenti', { [bea.id]: 'vaoo', [ciro.id]: 'va**' });
  const per = nass.klass('files', 'Personale', everyone('va**'), { scope: 'personal' });
  for (const file of [nass.file(bea.id, 'a.pdf', [doc]), nass.file(ada.id, 'b.pdf', [per])]) nass.ctx.db.run('UPDATE files SET trashed_at = 1 WHERE id = ?', file);
  const trash = async (): Promise<string[]> => (await ciro.ok(200, 'GET', '/trash')).items.map((file: any) => file.name);
  const listeners = { ciro: await ciro.live() };
  assert.deepEqual(await trash(), ['a.pdf']);
  await ada.ok(200, 'PATCH', `/admin/classes/${doc}`, { scope: 'personal' });
  assert.deepEqual([await trash(), await heard(nass, listeners)], [[], { ciro: ['classes', 'files'] }], 'prima lo vedeva');
  await ada.ok(200, 'PATCH', `/admin/classes/${per}`, { scope: 'shared' });
  assert.deepEqual([await trash(), await heard(nass, listeners)], [['b.pdf'], { ciro: ['classes', 'files'] }], 'lo vede da adesso');
  assert.deepEqual(resets(nass), [], 'il cestino non si sincronizza: nessuno deve rileggere l\'archivio');
});

test('allargare una classe non pubblica di nascosto ciò che si copierà nelle cartelle', async (t) => {
  const { nass, ada, bea } = await office(t);
  const per = nass.klass('files', 'Personale', { [bea.id]: 'vaoo' }, { scope: 'personal' });
  const doc = nass.klass('files', 'Documenti', { [bea.id]: 'vaoo' });
  const [secret, open] = [folder(nass, bea, 'segreta', [doc, per]), folder(nass, bea, 'aperta', [doc])];
  await ada.ok(200, 'PATCH', `/admin/classes/${per}`, { scope: 'shared' });
  assert.deepEqual([defaults(nass, secret), defaults(nass, open)], [[], [doc]]);
  assert.deepEqual(rows(nass, "SELECT user_id, entity_id FROM changes WHERE kind = 'folder'"), [{ user_id: bea.id, entity_id: secret }]);
});

// ---------------------------------------------------------------- Eliminazione

test('eliminare una classe vuota, o che i suoi file possono perdere', async (t) => {
  const { nass, ada, bea, ciro } = await office(t);
  const doc = nass.klass('files', 'Documenti', { [bea.id]: 'vaoo' });
  const fat = nass.klass('files', 'Fatture', { [bea.id]: 'vaoo', [ciro.id]: 'v---' });
  const empty = nass.klass('files', 'Vuota', { [ciro.id]: 'v---' });
  const file = nass.file(bea.id, 'a.pdf', [fat, doc]);
  const home = folder(nass, bea, 'casa', [fat, doc]);
  const listeners = { ada: await nass.login(ada.id).live(), bea: await bea.live(), ciro: await ciro.live() };
  await ada.ok(204, 'DELETE', `/admin/classes/${empty}`);
  assert.deepEqual(await heard(nass, listeners), { ada: ['classes'], bea: [], ciro: ['classes'] });
  assert.deepEqual(resets(nass), []);
  assert.deepEqual(code(await ada.delete(`/admin/classes/${empty}`)), [404, 'not_found']);

  const arriving = upload(nass, bea, [fat, doc]);
  await ada.ok(204, 'DELETE', `/admin/classes/${fat}?reassign_to=`);
  assert.deepEqual([classesOf(nass, file), uploadClasses(nass, arriving), defaults(nass, home)], [[doc], [doc], [doc]]);
  const all = ['classes', 'files', 'folders'];
  assert.deepEqual(await heard(nass, listeners), { ada: all, bea: all, ciro: all });
  assert.deepEqual(resets(nass).sort(), [ada.id, bea.id, ciro.id].sort());
  assert.deepEqual(code(await ciro.get(`/files/${file}`)), [404, 'not_found']);
  assert.deepEqual(rows(nass, 'SELECT count(*) AS n FROM grants WHERE class_id = ?', fat), [{ n: 0 }]);
  assert.deepEqual(rows(nass, 'SELECT target_name, detail FROM activity ORDER BY id'), [{ target_name: 'Vuota', detail: '{}' }, { target_name: 'Fatture', detail: '{}' }]);
  for (const listener of Object.values(listeners)) listener.close();
});

test('eliminare una classe ancora usata: serve dire dove spostare ciò che resterebbe senza', async (t) => {
  const { nass, db, ada, bea, ciro } = await office(t);
  const doc = nass.klass('files', 'Documenti', { [bea.id]: 'vaoo' });
  const fat = nass.klass('files', 'Fatture', { [ciro.id]: 'va**' });
  const foto = nass.klass('files', 'Foto');
  const cal = nass.klass('calendar', 'Studio');
  const only = nass.file(bea.id, 'solo.pdf', [doc]);
  const [first, last] = [nass.file(bea.id, 'prima.pdf', [doc, foto, fat]), nass.file(bea.id, 'dopo.pdf', [fat, foto, doc])];
  const trashed = nass.file(ada.id, 'buttato.pdf', [doc]);
  db.run('UPDATE files SET trashed_at = 1 WHERE id = ?', trashed);
  const [arriving, finished] = [upload(nass, bea, [doc]), upload(nass, bea, [doc], { fileId: only })];
  const remove = (query = ''): Promise<Reply> => ada.delete(`/admin/classes/${doc}${query}`);

  const refused = await remove();
  assert.deepEqual([inUse(refused), refused.body.error.message], [[409, 'class_in_use', 3], '3 elementi usano ancora questa classe: scegli dove spostarli.']);
  for (const bad of [doc, cal, newId(), 'boh']) assert.deepEqual(fields(await remove(`?reassign_to=${bad}`)), ['reassign_to'], bad);
  assert.equal(rows(nass, 'SELECT count(*) AS n FROM file_classes WHERE class_id = ?', doc)[0]!['n'], 4);

  await ada.ok(204, 'DELETE', `/admin/classes/${doc}?reassign_to=${fat}`);
  const moved = [only, first, last, trashed].map((file) => classesOf(nass, file));
  assert.deepEqual(moved, [[fat], [fat, foto], [fat, foto], [fat]], 'una volta sola, e chi era principale lo resta');
  assert.deepEqual([uploadClasses(nass, arriving), uploadClasses(nass, finished)], [[fat], [doc]]);
  assert.deepEqual((await ciro.ok(200, 'GET', '/files')).items.map((f: any) => f.id).sort(), [only, first, last].sort(), 'chi vede la nuova classe li trova');
  assert.deepEqual((await bea.ok(200, 'GET', '/files')).items, [], 'chi non la vede li perde');
  assert.deepEqual(resets(nass).sort(), [ada.id, bea.id, ciro.id].sort());
  assert.deepEqual(rows(nass, "SELECT detail FROM activity WHERE action = 'class.delete'"), [{ detail: '{"reassigned_to":"Fatture"}' }]);
  assert.deepEqual(rows(nass, 'PRAGMA foreign_key_check'), []);
});

test('eliminare una classe riservata non pubblica mai le cose degli altri', async (t) => {
  const { nass, ada, bea, ciro, everyone } = await office(t);
  const per = nass.klass('files', 'Personale', everyone('vaoo'), { scope: 'personal' });
  const other = nass.klass('files', 'Mie cose', everyone('vaoo'), { scope: 'personal' });
  const doc = nass.klass('files', 'Documenti', everyone('vaoo'));
  const file = nass.file(bea.id, 'diario.txt', [per, doc]);
  const home = folder(nass, bea, 'casa', [per, doc]);
  const missing = await ada.delete(`/admin/classes/${per}`);
  assert.deepEqual(inUse(missing), [409, 'class_in_use', 1], "anche se il file ne ha un'altra: resterebbe condiviso");
  assert.equal(missing.body.error.message, 'Un elemento usa ancora questa classe: scegli dove spostarlo.');
  assert.deepEqual(fields(await ada.delete(`/admin/classes/${per}?reassign_to=${doc}`)), ['reassign_to']);
  await ada.ok(204, 'DELETE', `/admin/classes/${per}?reassign_to=${other}`);
  assert.deepEqual([classesOf(nass, file), defaults(nass, home)], [[other, doc], [other, doc]]);
  assert.deepEqual([(await ciro.get(`/files/${file}`)).status, (await bea.get(`/files/${file}`)).status], [404, 200]);
  assert.ok(!resets(nass).includes(ciro.id), 'chi non lo vedeva non viene a sapere nulla');

  const calendar = (name: string, scope: 'shared' | 'busy' | 'personal'): string => nass.klass('calendar', name, everyone('vaoo'), { scope });
  const [shared, busy, again, personal] = [calendar('Studio', 'shared'), calendar('Privato', 'busy'), calendar('Visite', 'busy'), calendar('Diario', 'personal')];
  const visit = event(nass, bea, busy);
  assert.deepEqual(inUse(await ada.delete(`/admin/classes/${busy}`)), [409, 'class_in_use', 1]);
  assert.deepEqual(fields(await ada.delete(`/admin/classes/${busy}?reassign_to=${shared}`)), ['reassign_to']);
  await ada.ok(204, 'DELETE', `/admin/classes/${busy}?reassign_to=${again}`);
  assert.equal(eventClass(nass, visit), again);
  await ada.ok(204, 'DELETE', `/admin/classes/${again}?reassign_to=${personal}`);
  assert.equal(eventClass(nass, visit), personal);
  assert.deepEqual(fields(await ada.delete(`/admin/classes/${personal}?reassign_to=${shared}`)), ['reassign_to']);
});

test('eliminare una classe riservata che contiene solo cose di chi esegue: decide lui dove finiscono', async (t) => {
  const { nass, ada, bea, ciro, everyone } = await office(t);
  const per = nass.klass('files', 'Personale', everyone('vaoo'), { scope: 'personal' });
  const doc = nass.klass('files', 'Documenti', everyone('vaoo'));
  const file = nass.file(ada.id, 'mio.txt', [per]);
  const home = folder(nass, bea, 'casa', [per, doc]);
  await ada.ok(204, 'DELETE', `/admin/classes/${per}?reassign_to=${doc}`);
  assert.deepEqual(classesOf(nass, file), [doc]);
  assert.equal((await bea.get(`/files/${file}`)).status, 200);
  assert.deepEqual(resets(nass).sort(), [ada.id, bea.id, ciro.id].sort(), 'chi lo vede da adesso deve saperlo quanto chi lo vedeva');
  assert.deepEqual(defaults(nass, home), [], 'le cartelle di Bea assegnavano una classe privata: non ne assegnano una condivisa al suo posto');
});

test('le cartelle passano alla nuova classe solo se chi le usa può metterci dei file', async (t) => {
  const { nass, ada, bea, ciro } = await office(t);
  const dina = nass.user('dina');
  const per = nass.klass('files', 'Personale', { [bea.id]: 'vaoo', [ciro.id]: 'vaoo', [dina.id]: 'vaoo' }, { scope: 'personal' });
  const next = nass.klass('files', 'Nuova', { [bea.id]: 'vaoo', [ciro.id]: 'v-oo' }, { scope: 'personal' });
  const doc = nass.klass('files', 'Documenti', { [bea.id]: 'vaoo', [ciro.id]: 'vaoo', [dina.id]: 'vaoo' });
  const [ofBea, both] = [folder(nass, bea, 'a', [doc, per]), folder(nass, bea, 'b', [per, next])];
  const main = folder(nass, bea, 'c', [per, doc, next]);
  const [ofCiro, ofDina] = [folder(nass, ciro, 'a', [per, doc]), folder(nass, dina, 'a', [per, doc])];
  await ada.ok(204, 'DELETE', `/admin/classes/${per}?reassign_to=${next}`);
  // Per Ciro e Dina la nuova classe non conterebbe: con la sola "Documenti" ciò che copiano lì diventerebbe visibile a tutti.
  assert.deepEqual([ofBea, both, ofCiro, ofDina].map((id) => defaults(nass, id)), [[doc, next], [next], [], []]);
  assert.deepEqual(defaults(nass, main), [next, doc], 'dove quella eliminata era la principale lo diventa la nuova, anche se c\'era già in fondo');
  assert.deepEqual((await bea.ok(200, 'GET', '/folders')).items.map((f: any) => f.default_class_ids), [[doc, next], [next], [next, doc]]);
});

test('gli eventi eliminati da poco seguono la classe, quelli scaduti spariscono', async (t) => {
  const now = 1_766_566_800_000;
  const { nass, ada, bea, ciro } = await office(t, () => now);
  const stu = nass.klass('calendar', 'Studio', { [bea.id]: 'vaoo' });
  const lav = nass.klass('calendar', 'Lavoro', { [ciro.id]: 'v---' });
  const old = event(nass, bea, stu, now - 30 * DAY);
  const listeners = { bea: await bea.live(), ciro: await ciro.live() };
  const recent = event(nass, bea, stu, now - 30 * DAY + 1);
  assert.deepEqual(inUse(await ada.delete(`/admin/classes/${stu}`)), [409, 'class_in_use', 1]);
  const live = event(nass, bea, stu);
  await ada.ok(204, 'DELETE', `/admin/classes/${stu}?reassign_to=${lav}`);
  assert.deepEqual([eventClass(nass, old), eventClass(nass, recent), eventClass(nass, live)], [undefined, lav, lav]);
  assert.deepEqual(await heard(nass, listeners), { bea: ['calendar', 'classes'], ciro: ['calendar'] });
  assert.deepEqual(resets(nass), [], 'il diario riguarda solo i file');
  for (const listener of Object.values(listeners)) listener.close();
});

test('due amministratori eliminano due classi spostando l\'una nell\'altra: niente resta senza classe', async (t) => {
  const { nass, ada } = await office(t);
  const olga = nass.user('olga', { role: 'admin' });
  const [a, b] = [nass.klass('files', 'A'), nass.klass('files', 'B')];
  const files = [nass.file(ada.id, 'a', [a]), nass.file(ada.id, 'b', [b])];
  const replies = await Promise.all([ada.delete(`/admin/classes/${a}?reassign_to=${b}`), olga.delete(`/admin/classes/${b}?reassign_to=${a}`)]);
  assert.deepEqual(replies.map((r) => r.status).sort(), [204, 422]);
  const [left] = rows(nass, 'SELECT id FROM classes');
  assert.deepEqual(files.map((file) => classesOf(nass, file)), [[left!['id']], [left!['id']]]);
});
