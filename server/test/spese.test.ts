import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { AdminClass } from '../src/admin/classes.ts';
import { Db } from '../src/core/db.ts';
import { migrate, SCHEMA_VERSION } from '../src/core/schema.ts';
import { chargesBetween, nextFrom, repriced, type Cost } from '../src/expenses/charges.ts';
import { purgeDeletedExpenses, type ExpenseJson } from '../src/expenses/model.ts';
import { startNass, type Client, type Nass } from './help.ts';
import { refused } from './upload-help.ts';

const NOW = Date.UTC(2026, 11, 28, 12);
const DAY = 86_400_000;

const cost = (more: Partial<Cost>): Cost => ({ date: '2026-01-31', amount: 1290, repeat: { unit: 'month', every: 1 }, ends_on: null, past_prices: [], ...more });
const days = (what: Cost, from: string, to: string): string => chargesBetween(what, from, to).map((charge) => charge.date).join(' ');

test('i rinnovi: fine mese, anni bisestili, settimane, più mesi alla volta, e la fine', () => {
  assert.equal(days(cost({}), '2026-01-01', '2026-05-31'), '2026-01-31 2026-02-28 2026-03-31 2026-04-30 2026-05-31');
  assert.equal(days(cost({ repeat: { unit: 'month', every: 3 } }), '2026-02-01', '2027-02-01'), '2026-04-30 2026-07-31 2026-10-31 2027-01-31');
  assert.equal(days(cost({ date: '2024-02-29', repeat: { unit: 'year', every: 1 } }), '2025-01-01', '2028-12-31'), '2025-02-28 2026-02-28 2027-02-28 2028-02-29');
  assert.equal(days(cost({ date: '2026-12-01', repeat: { unit: 'week', every: 2 } }), '2026-12-10', '2027-01-12'), '2026-12-15 2026-12-29 2027-01-12');
  assert.equal(days(cost({ date: '1999-12-31' }), '2026-12-01', '2027-01-31'), '2026-12-31 2027-01-31', 'anche da molto tempo');
  assert.equal(days(cost({ ends_on: '2026-03-31' }), '2026-01-01', '2026-12-31'), '2026-01-31 2026-02-28 2026-03-31', 'il giorno della fine conta ancora');
  assert.equal(days(cost({ repeat: null }), '2026-01-31', '2026-12-31'), '2026-01-31');

  assert.equal(nextFrom(cost({}), '2026-02-28'), '2026-02-28', 'oggi compreso');
  assert.equal(nextFrom(cost({}), '2026-03-01'), '2026-03-31');
  assert.equal(nextFrom(cost({ ends_on: '2026-03-30' }), '2026-03-01'), null);
  assert.deepEqual([nextFrom(cost({ repeat: null }), '2026-01-31'), nextFrom(cost({ repeat: null }), '2026-02-01')], ['2026-01-31', null]);
});

test('un aumento non cambia ciò che si è già pagato', () => {
  const amounts = (what: Cost): string => chargesBetween(what, '2026-01-01', '2026-06-30').map((charge) => charge.amount).join(' ');
  const raised = { ...cost({}), ...repriced(cost({}), 1590, '2026-03-31') };
  assert.equal(amounts(raised), '1290 1290 1590 1590 1590 1590');
  const again = { ...raised, ...repriced(raised, 1790, '2026-05-01') };
  assert.equal(amounts(again), '1290 1290 1590 1590 1790 1790');
  assert.equal(amounts({ ...again, ...repriced(again, 1800, null) }), '1290 1290 1590 1590 1800 1800', 'una correzione vale per il prezzo di adesso');
  assert.equal(amounts({ ...again, ...repriced(again, 1000, '2026-02-01') }), '1290 1000 1000 1000 1000 1000', 'da prima di un altro cambio: vale da lì in poi');
  assert.deepEqual(repriced(again, 1290, again.date), { amount: 1290, past_prices: [] }, 'dall\'inizio: come se fosse sempre costato così');
  assert.deepEqual(repriced(cost({}), 1290, '2026-03-01'), { amount: 1290, past_prices: [] }, 'uguale a prima: nessun cambio');
});

// Ada amministra; Bea segna e corregge le sue spese di casa; Ciro le guarda; Dora non sa che ci sono.
async function bench(nass: Nass) {
  const [ada, bea, ciro, dora] = [nass.user('ada', { role: 'admin' }), nass.user('bea'), nass.user('ciro'), nass.user('dora')];
  const home = nass.klass('expenses', 'Casa', { [bea.id]: 'vaoo', [ciro.id]: 'v---' });
  const own = nass.klass('expenses', 'Mie', { [bea.id]: 'vaoo', [ciro.id]: 'vaoo' }, { scope: 'personal' });
  return { ada, bea, ciro, dora, home, own };
}
const add = (client: Client, class_id: string, more: object = {}): Promise<ExpenseJson> =>
  client.ok(201, 'POST', '/expenses', { title: 'Internet', class_id, amount: 4990, currency: 'CHF', date: '2026-10-15', repeat: { unit: 'month', every: 1 }, ...more });
const listed = async (client: Client, from = '2026-12-01', to = '2026-12-31'): Promise<ExpenseJson[]> => (await client.ok(200, 'GET', `/expenses?from=${from}&to=${to}`)).items;
const titles = async (client: Client): Promise<string> => (await listed(client)).map((item) => item.title).join(' ');

test('chi vede le spese lo decide chi amministra, classe per classe; quelle personali le vede solo chi le ha segnate', async (t) => {
  const nass = await startNass(t, { now: () => NOW });
  const { ada, bea, ciro, dora, home, own } = await bench(nass);
  const bill = await add(bea, home);
  const gift = await add(bea, own, { title: 'Regalo', repeat: null, date: '2026-12-20' });
  assert.deepEqual([await titles(ada), await titles(bea), await titles(ciro), await titles(dora)], ['Internet', 'Regalo Internet', 'Internet', '']);
  refused(await ada.get(`/expenses/${gift.id}`), 404, 'not_found');
  refused(await dora.get(`/expenses/${bill.id}`), 404, 'not_found');

  assert.deepEqual([bill.can, (await ciro.ok<ExpenseJson>(200, 'GET', `/expenses/${bill.id}`)).can], [{ edit: true, delete: true }, { edit: false, delete: false }]);
  refused(await ciro.patch(`/expenses/${bill.id}`, { amount: 1 }), 403, 'forbidden');
  refused(await ciro.delete(`/expenses/${bill.id}`), 403, 'forbidden');
  refused(await ciro.post('/expenses', { title: 'x', class_id: home, amount: 1, currency: 'CHF', date: '2026-12-01' }), 403, 'forbidden');
  refused(await dora.post('/expenses', { title: 'x', class_id: home, amount: 1, currency: 'CHF', date: '2026-12-01' }), 422, 'validation');
  refused(await ada.patch(`/expenses/${bill.id}`, { class_id: own }), 403, 'forbidden');

  // Tolto il permesso, la spesa sparisce anche a chi l'aveva segnata.
  const rows = [{ user_id: bea.id, view: false, add: false, edit: 'none', delete: 'none' }];
  const [before, after] = [await bea.live(), await ada.live()];
  await ada.ok(200, 'PUT', `/admin/classes/${home}/grants`, { grants: rows });
  assert.deepEqual((await before.next()).topics, ['me', 'expenses']);
  assert.deepEqual((await after.next()).topics, ['users', 'classes']);
  assert.equal(await titles(bea), 'Regalo');
});

test('le classi delle spese viaggiano a parte: le app di prima non le conoscono', async (t) => {
  const nass = await startNass(t, { now: () => NOW });
  const { ada, bea, dora, home, own } = await bench(nass);
  const files = nass.klass('files', 'Foto', { [bea.id]: 'v---' });
  const names = async (client: Client): Promise<string[][]> => {
    const { classes, expense_classes } = await client.ok(200, 'GET', '/bootstrap');
    return [classes, expense_classes].map((list: { name: string }[]) => list.map((item) => item.name));
  };
  assert.deepEqual([await names(ada), await names(bea), await names(dora)], [[['Foto'], ['Casa', 'Mie']], [['Foto'], ['Casa', 'Mie']], [[], []]]);
  const all = await ada.ok<{ items: AdminClass[]; expense_classes: AdminClass[] }>(200, 'GET', '/admin/classes');
  assert.deepEqual([all.items.map((item) => item.id), all.expense_classes.map((item) => item.id)], [[files], [home, own]]);

  refused(await ada.post('/admin/classes', { area: 'expenses', name: 'x', color: '#0B6B74', icon: 'car', scope: 'busy' }), 422, 'validation');
  refused(await ada.post('/admin/classes', { area: 'expenses', name: 'x', color: '#0B6B74', icon: 'car', subclasses: { items: [{ name: 'y' }] } }), 422, 'validation');
  const car = await ada.ok<AdminClass>(201, 'POST', '/admin/classes', { area: 'expenses', name: 'Auto', color: '#0B6B74', icon: 'car' });

  // Chi elimina la classe sceglie dove vanno le spese.
  await add(bea, home);
  assert.equal(refused(await ada.delete(`/admin/classes/${home}`), 409, 'class_in_use').body.error.details.count, 1);
  await ada.ok(204, 'DELETE', `/admin/classes/${home}?reassign_to=${car.id}`);
  assert.deepEqual((await listed(ada)).map((item) => item.class_id), [car.id]);
  assert.equal((await ada.ok(200, 'GET', '/admin/classes')).expense_classes.find((item: AdminClass) => item.id === car.id).item_count, 1);
});

test('un abbonamento: rinnovi nel periodo, prossima data, aumento, fine', async (t) => {
  const nass = await startNass(t, { now: () => NOW });
  const { bea, home } = await bench(nass);
  const bill = await add(bea, home, { reminder: 3 });
  assert.deepEqual([bill.next_on, bill.reminder, bill.charges.map((charge) => charge.date)], ['2027-01-15', 3, ['2026-10-15', '2026-11-15', '2026-12-15']]);
  assert.deepEqual((await listed(bea, '2026-12-01', '2027-02-28'))[0]!.charges, [
    { date: '2026-12-15', amount: 4990 }, { date: '2027-01-15', amount: 4990 }, { date: '2027-02-15', amount: 4990 },
  ]);
  assert.deepEqual((await listed(bea, '2020-01-01', '2020-12-31')).map((item) => item.charges), [[]], 'gli abbonamenti ci sono sempre, anche senza rinnovi nel periodo');

  const path = `/expenses/${bill.id}`;
  const raised = await bea.ok<ExpenseJson>(200, 'PATCH', path, { amount: 5990, amount_from: '2026-12-15', rev: bill.rev });
  assert.deepEqual([raised.amount, raised.charges.map((charge) => charge.amount), raised.past_prices], [5990, [4990, 4990, 5990], [{ until: '2026-12-15', amount: 4990 }]]);
  refused(await bea.patch(path, { title: 'Fibra', rev: bill.rev }), 409, 'conflict');
  assert.equal((await bea.ok<ExpenseJson>(200, 'PATCH', path, { title: 'Internet' })).rev, raised.rev, 'niente di nuovo: resta com\'è');

  const ended = await bea.ok<ExpenseJson>(200, 'PATCH', path, { ends_on: '2026-12-28' });
  assert.deepEqual([ended.next_on, ended.charges.length], [null, 3]);
  refused(await bea.patch(path, { ends_on: '2026-10-14' }), 422, 'validation');
  const once = await bea.ok<ExpenseJson>(200, 'PATCH', path, { repeat: null });
  assert.deepEqual([once.ends_on, once.past_prices, once.charges], [null, [], [{ date: '2026-10-15', amount: 5990 }]]);

  for (const [wrong, field] of [[{ amount: 0 }, 'amount'], [{ amount: 1.5 }, 'amount'], [{ currency: 'XXX' }, 'currency'], [{ date: '2026-02-31' }, 'date'], [{ title: ' ' }, 'title']] as const) {
    const reply = refused(await bea.post('/expenses', { title: 'x', class_id: home, amount: 1, currency: 'CHF', date: '2026-12-01', ...wrong }), 422, 'validation');
    assert.ok(field in reply.body.error.details.fields, field);
  }
  refused(await bea.get('/expenses?from=2020-01-01&to=2026-12-31'), 422, 'validation');
  refused(await bea.get('/expenses?from=2026-12-31&to=2026-12-01'), 422, 'validation');
});

test('ognuno decide i propri avvisi; una spesa eliminata si ripristina; la ricerca guarda anche le note', async (t) => {
  let now = NOW;
  const nass = await startNass(t, { now: () => now });
  const { ada, bea, ciro, dora, home } = await bench(nass);
  const bill = await add(bea, home, { reminder: 1, notes: 'Contratto Città' });
  const path = `/expenses/${bill.id}`;
  assert.equal((await ciro.ok<ExpenseJson>(200, 'GET', path)).reminder, null);
  assert.equal((await ciro.ok<ExpenseJson>(200, 'PUT', `${path}/reminder`, { days: 7 })).reminder, 7);
  assert.equal((await bea.ok<ExpenseJson>(200, 'GET', path)).reminder, 1);
  refused(await dora.put(`${path}/reminder`, { days: 7 }), 404, 'not_found');
  assert.equal((await ciro.ok<ExpenseJson>(200, 'PUT', `${path}/reminder`, { days: null })).reminder, null);

  const found = async (client: Client, words: string): Promise<number> => (await client.ok(200, 'GET', `/expenses?query=${encodeURIComponent(words)}`)).items.length;
  assert.deepEqual([await found(ciro, 'citta inter'), await found(ciro, 'gas'), await found(dora, 'internet'), await found(ciro, ' ')], [1, 0, 0, 0]);

  const heard = await ciro.live();
  await bea.ok(204, 'DELETE', path);
  assert.deepEqual((await heard.next()).topics, ['expenses']);
  refused(await bea.get(path), 404, 'not_found');
  refused(await ciro.post(`${path}/restore`), 404, 'not_found');
  assert.equal((await bea.ok<ExpenseJson>(200, 'POST', `${path}/restore`)).reminder, 1);
  assert.deepEqual((await ada.ok(200, 'GET', '/admin/activity?kind=expense')).items.map((item: { action: string }) => item.action), ['expense.update', 'expense.delete', 'expense.create']);
  await bea.ok(204, 'DELETE', path);
  now += 31 * DAY;
  assert.equal(purgeDeletedExpenses(nass.ctx), 1);
});

test('chi ha contribuito si sceglie tra le persone del server, e non per questo vede la spesa', async (t) => {
  const nass = await startNass(t, { now: () => NOW });
  const { ada, bea, ciro, dora, home, own } = await bench(nass);
  assert.deepEqual([(await add(bea, home)).people, (await add(bea, own)).former_people], [[], 0], 'si può anche non dire');
  const both = [bea.id, dora.id].sort();
  const bill = await add(bea, home, { people: both.toReversed() });
  const path = `/expenses/${bill.id}`;
  assert.deepEqual([bill.people, (await ciro.ok<ExpenseJson>(200, 'GET', path)).people], [both, both], 'sempre nello stesso ordine');
  refused(await dora.get(path), 404, 'not_found');
  assert.equal((await bea.ok<ExpenseJson>(200, 'PATCH', path, { people: both, rev: bill.rev })).rev, bill.rev, 'le stesse di prima: niente di nuovo');

  await ada.ok(200, 'PATCH', `/admin/users/${dora.id}`, { active: false });
  const three = [...both, ciro.id].sort();
  assert.deepEqual((await bea.ok<ExpenseJson>(200, 'PATCH', path, { people: three })).people, three, 'chi c\'era resta, anche se sospeso');
  assert.deepEqual((await bea.ok<ExpenseJson>(200, 'PATCH', path, { people: [] })).people, []);
  assert.deepEqual((await bea.ok<ExpenseJson>(200, 'PATCH', path, { people: [bea.id, bea.id] })).people, [bea.id]);
  for (const people of [[dora.id], ['nessuno'], 'x', null]) refused(await bea.patch(path, { people }), 422, 'validation');
});

test('se una persona se ne va, le spese condivise restano e quelle personali spariscono', async (t) => {
  const nass = await startNass(t, { now: () => NOW });
  const { ada, bea, home, own } = await bench(nass);
  const shared = await add(bea, home, { people: [ada.id, bea.id] });
  await add(bea, own, { title: 'Segreto' });
  await ada.ok(204, 'DELETE', `/admin/users/${bea.id}`, { transfer_to: ada.id });
  assert.deepEqual(nass.ctx.db.all('SELECT id, owner_id FROM expenses').map((row) => [row['id'], row['owner_id']]), [[shared.id, ada.id]]);
  assert.equal(JSON.stringify(nass.ctx.db.all('SELECT * FROM activity')).includes('Segreto'), false);
  const left = await ada.ok<ExpenseJson>(200, 'GET', `/expenses/${shared.id}`);
  assert.deepEqual([left.people, left.former_people], [[ada.id], 1], 'la sua parte non passa agli altri');
  assert.deepEqual((({ people, former_people }) => [people, former_people])(await ada.ok<ExpenseJson>(200, 'PATCH', `/expenses/${shared.id}`, { people: [] })), [[], 1]);
});

test('un archivio di prima delle spese si aggiorna senza perdere permessi, file o appuntamenti', () => {
  const db = new Db(':memory:');
  migrate(db, 2);
  db.raw.exec(`
    INSERT INTO users (id, username, display_name, color, role, password_hash, can_music, can_shared_playlists, created_at, updated_at) VALUES ('u', 'ada', 'Ada', '#0B6B74', 'admin', 'x', 1, 1, 0, 0);
    INSERT INTO classes VALUES ('c', 'files', 'Foto', 'foto', '#0B6B74', 'photo', 'note', 'shared', 3, '{nome}', '{}', 1, 2), ('k', 'calendar', 'Studio', 'studio', '#0B6B74', 'studio', '', 'busy', 0, NULL, '{}', 1, 2);
    INSERT INTO grants VALUES ('u', 'c', 1, 1, 2, 2), ('u', 'k', 1, 0, 0, 0);
    INSERT INTO events (id, owner_id, class_id, title, all_day, start_date, end_date, tz, span_start, span_end, search, created_at, updated_at) VALUES ('e', 'u', 'k', 'Riunione', 1, '2026-01-01', '2026-01-01', 'Europe/Zurich', 0, 1, '', 0, 0);
  `);
  const before = [db.all('SELECT * FROM classes ORDER BY id'), db.all('SELECT * FROM grants ORDER BY class_id')];
  migrate(db);
  assert.deepEqual([db.all('SELECT * FROM classes ORDER BY id'), db.all('SELECT * FROM grants ORDER BY class_id')], before);
  assert.equal(db.get('PRAGMA user_version')!['user_version'], SCHEMA_VERSION);
  assert.equal(db.get('PRAGMA foreign_keys')!['foreign_keys'], 1, 'i controlli sono di nuovo accesi');
  assert.deepEqual(db.all('PRAGMA foreign_key_check'), []);
  assert.throws(() => db.run("DELETE FROM classes WHERE id = 'k'"), /FOREIGN KEY/, 'un appuntamento tiene ancora ferma la sua classe');
  db.run("DELETE FROM classes WHERE id = 'c'");
  assert.equal(db.all('SELECT * FROM grants').length, 1, 'e i permessi se ne vanno ancora con la classe');
});
