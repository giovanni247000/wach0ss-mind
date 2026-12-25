import { strict as assert } from 'node:assert';
import test from 'node:test';
import { hashPassword } from '../src/auth/passwords.ts';
import { DiskClient } from '../src/storage/client.ts';
import { work } from '../src/storage/job.ts';
import { Phone } from './file-help.ts';
import { watching } from './storage-desk.ts';
import { bench, TAKEN, type Bench } from './storage-import-help.ts';
import { refused, until } from './upload-help.ts';

// Le rotte per copiare in Mind i file di un disco: chi può chiederlo, quando si dice di no, che cosa vedono le altre pagine.

const PASSWORD = 'una password lunga';
const BUSY = { code: 'busy', by: 'import' };
const three = { 'a.txt': 'a', 'b.txt': 'b', 'c.txt': 'c' };

/** Il motivo di un rifiuto. */
const why = async (reply: ReturnType<Bench['ask']>): Promise<object> => refused(await reply, 409, 'disk_refused').body.error.details;

test('una alla volta, e intanto quel disco si può solo guardare', async (t) => {
  const b = await bench(t);
  const { anna, computer, nass } = b;
  nass.ctx.db.run('UPDATE users SET password_hash = ?', await hashPassword(PASSWORD));
  b.stick(three);
  computer.plug({ kernel: 'sdb', size: 1e12, serial: 'S2' }, [{ fstype: 'ext4', uuid: '55555555-5555-4555-8555-555555555555', label: 'Dati' }]);
  const free = (await b.look()).disks;
  assert.deepEqual([free[1].can.look.ok, free[1].can.eject.ok, free[1].can.erase.ok, free[2].can.archive.ok], [true, true, true, true]);

  const hold = b.hold('b.txt');
  const { id } = await b.start();
  await hold.reached();
  const { import: seen, disks: [, stick, other] } = await b.look();
  assert.deepEqual([seen.id, seen.state, seen.current, seen.disk], [id, 'running', 'b.txt', { id: stick.id, title: 'Vacanze', about: 'Chiavetta USB da 64 GB' }]);
  const no = { ok: false, ...BUSY };
  assert.deepEqual(stick.can, { look: { ok: true }, eject: no, erase: no, archive: no, backup: no, adopt: no });
  // Gli altri dischi restano liberi, ma non per i file di Mind: quelli che stanno arrivando finirebbero nell'archivio che si lascia.
  assert.deepEqual([other.can.eject, other.can.backup, other.can.erase], [free[2].can.eject, free[2].can.backup, free[2].can.erase]);
  assert.deepEqual(other.can.archive, no);
  assert.equal((await anna.get(`/admin/disks/files?part=${stick.parts[0].id}`)).body.entries.length, 3);

  assert.deepEqual(await why(anna.post(`/admin/disks/${stick.id}/eject`)), BUSY);
  assert.deepEqual(await why(anna.post(`/admin/disks/${stick.id}/use`, { as: 'archive', mark: stick.mark, erase: true, password: PASSWORD })), BUSY);
  assert.deepEqual(await why(anna.post(`/admin/disks/${stick.id}/use`, { as: 'backup', mark: stick.mark, erase: true, password: PASSWORD })), BUSY);
  for (const as of ['archive', 'adopt']) {
    assert.deepEqual(await why(anna.post(`/admin/disks/${other.id}/use`, { as, mark: other.mark, erase: false, password: PASSWORD })), BUSY);
  }
  assert.deepEqual(await why(b.ask()), BUSY);
  const carla = nass.user('carla', { role: 'admin' });
  assert.deepEqual(await why(b.ask({}, carla)), BUSY);
  assert.equal((await anna.post(`/admin/disks/${other.id}/eject`)).status, 200);

  // La vede chiunque amministri, e chiunque amministri la può fermare.
  assert.equal((await carla.ok(200, 'GET', '/admin/disks/pulse')).import.id, id);
  assert.equal((await carla.ok(200, 'DELETE', '/admin/disks/import')).import.state, 'stopped');
  const after = (await b.look()).disks[1];
  assert.deepEqual(after.can, free[1].can);
  assert.equal((await anna.post(`/admin/disks/${after.id}/eject`)).status, 200);
});

test('mentre si importa le copie si possono mettere su un altro disco, ma uno spostamento rimasto a metà non si riprende', async (t) => {
  const b = await bench(t);
  const { anna, computer, nass } = b;
  nass.ctx.db.run('UPDATE users SET password_hash = ?', await hashPassword(PASSWORD));
  computer.worker = () => work(computer, watching((step) => {
    if (step === 'check') throw new Error('guasto');
  }));
  const stick = b.stick({ 'a.txt': 'a', 'b.txt': 'b' });
  computer.plug({ kernel: 'sdb', size: 1e12, serial: 'SSD999' });
  computer.plug({ kernel: 'sdc', size: 2e12, serial: 'COPIE1' });
  const use = async (serial: string, as: string): Promise<void> => {
    const disk = (await b.look()).disks.find((disk: { serial: string }) => disk.serial === serial);
    await anna.ok(200, 'POST', `/admin/disks/${disk.id}/use`, { as, mark: disk.mark, erase: true, password: PASSWORD });
    await computer.rest();
  };
  let hold = b.hold('b.txt');
  await b.start();
  await hold.reached();
  await use('COPIE1', 'backup');
  await anna.ok(200, 'DELETE', '/admin/disks/job');
  hold.release();
  assert.equal((await b.finish()).state, 'done');
  await anna.ok(200, 'DELETE', '/admin/disks/import');

  await use('SSD999', 'archive');
  hold = b.hold('b.txt');
  b.put(stick, { 'a.txt': 'altro a', 'b.txt': 'altro b' });
  await b.start();
  await hold.reached();
  assert.deepEqual(await why(anna.post('/admin/disks/job/retry', {})), BUSY);
  hold.release();
  await b.finish();
  await anna.ok(200, 'POST', '/admin/disks/job/retry', {});
  await computer.rest();
});

test('chi non può, che cosa manca, e quando non c\'è niente da aprire', async (t) => {
  const b = await bench(t);
  const { anna, nass } = b;
  assert.deepEqual(await why(b.ask({ part: 'inventata' })), { code: 'changed' });
  b.stick({ 'Foto/a.txt': 'a' });
  const marco = nass.user('marco');
  refused(await b.ask({}, marco), 403, 'forbidden');
  refused(await marco.delete('/admin/disks/import'), 403, 'forbidden');
  refused(await b.ask({}, nass.stranger()), 401, 'unauthorized');

  assert.deepEqual(await why(b.ask({ path: ['Video'] })), { code: 'gone' });
  assert.deepEqual(await why(b.ask({ path: ['..'] })), { code: 'gone' });
  for (const [more, field] of [[{ part: undefined }, 'part'], [{ path: 'Foto' }, 'path'], [{ path: [''] }, 'path'], [{ names: [] }, 'names'], [{ names: ['x'.repeat(256)] }, 'names'], [{ class_ids: ['x'] }, 'class_ids'], [{ names: undefined }, 'names']] as const) {
    const { body } = refused(await b.ask(more), 422, 'validation');
    assert.ok(body.error.details.fields[field], `${field}: ${JSON.stringify(body.error.details)}`);
  }
  // Le classi: quelle di un caricamento qualunque.
  refused(await b.ask({ class_ids: ['0190a1b2-0000-7000-8000-000000000000'] }), 422, 'validation');
  refused(await b.ask({ class_ids: [nass.klass('calendar', 'Turni')] }), 422, 'validation');
  await anna.ok(200, 'PATCH', '/admin/settings', { allow_unclassified: false });
  refused(await b.ask({ class_ids: [] }), 422, 'class_required');
  await anna.ok(200, 'PATCH', '/admin/settings', { allow_unclassified: true });
  assert.equal((await b.look()).import, null);

  // Dalla scheda con i file di Mind non c'è nulla da copiare in Mind.
  const { disks: [card] } = await b.look();
  const mine = await why(b.ask({ part: card.parts.at(-1).id }));
  assert.deepEqual([card.uses.includes('archive'), mine], [true, (({ ok: _, ...reason }) => reason)(card.can.look)]);

  // Mentre i file di Mind cambiano disco non si comincia: alla fine il server si spegne.
  const { client } = nass.ctx.disks;
  let kind = 'adopt';
  client.ask = (async (op: 'list', what: never) => {
    const answer = await Object.getPrototypeOf(client).ask.call(client, op, what);
    return op === 'list' ? { ...answer, job: { kind, state: 'running', disk: { id: null, name: 'Casa', kind: 'disk', size: 1e12 } } } : answer;
  }) as never;
  for (kind of ['adopt', 'archive']) assert.deepEqual(await why(b.ask()), { code: 'busy', by: 'job' });
  Reflect.deleteProperty(client, 'ask');

  await b.door.close();
  const { status, body } = await anna.post('/admin/disks/import', { part: 'x', path: [], names: null, class_ids: [] });
  assert.deepEqual([status, body.error.code, body.error.details], [503, 'not_ready', { reason: new DiskClient().lack }]);
  // Senza l'aiutante non si parla di importazioni, ma l'avviso rimasto si può chiudere.
  assert.equal('import' in (await anna.ok(200, 'GET', '/admin/disks')), false);
  await anna.ok(200, 'DELETE', '/admin/disks/import');
  await b.door.open();
});

test('senza classi i file li vede solo chi li ha copiati, e il modello del nome della prima classe vale anche qui', async (t) => {
  const b = await bench(t);
  const marco = b.nass.user('marco');
  const team = b.nass.klass('files', 'Lavoro', { [marco.id]: 'v---' }, { template: '{data} {nome} di {utente}' });
  b.stick(three);
  await b.copy({ names: ['a.txt'], class_ids: [] });
  await b.copy({ names: ['b.txt'], class_ids: [team, b.klass] });
  assert.deepEqual(await b.names(), ['Vacanze/2024-08-14 b di Anna.txt', 'Vacanze/a.txt']);
  // Chi vede la classe trova il file da sistemare: la cartella è di chi l'ha importato.
  const seen = await b.tree(marco);
  assert.deepEqual([...seen.keys()], ['?/2024-08-14 b di Anna.txt']);
  assert.equal([...seen.values()][0]!.modified_at, TAKEN);
});

test('tanti file non sono altrettanti avvisi, e chi si sincronizza li trova tutti', async (t) => {
  const b = await bench(t);
  const { computer } = b;
  // Gli avvisi si raggruppano come con un server vero, solo più in fretta.
  const { config } = computer;
  computer.config = (...from) => ({ ...config.call(computer, ...from), liveEvery: 150 });
  await computer.stopServer();
  await computer.startServer();
  b.anna = b.nass.login(b.anna.id);
  const marco = b.nass.user('marco');
  b.nass.grant(marco.id, b.klass, 'v---');
  b.stick(Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`d${i % 5}/f${i}.txt`, `${i}`])));
  const phone = new Phone(marco);
  await phone.sync();

  const live = await marco.live();
  const at = performance.now();
  assert.equal((await b.copy()).done.files, 150);
  const took = performance.now() - at;
  const signals = await live.drain(400);
  assert.ok(signals.length >= 1 && signals.length <= 2 + took / 150, `${signals.length} avvisi in ${Math.round(took)} ms`);
  // Non viene da nessun dispositivo in particolare: anche quello di chi l'ha chiesta rilegge.
  assert.ok(signals.every(({ origin }) => origin === null));
  await phone.sync(40);
  assert.deepEqual([phone.files.size, phone.resets], [150, 0]);
});

test('la copia va avanti anche se chi l\'ha chiesta chiude la pagina, e nel frattempo il server risponde agli altri', async (t) => {
  const b = await bench(t);
  const marco = b.nass.user('marco');
  b.nass.grant(marco.id, b.klass, 'va--');
  b.stick(Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`f${i}.txt`, 'x'])));
  await b.start();
  await b.anna.ok(204, 'POST', '/auth/logout');
  // Intanto un telefono carica i suoi.
  await marco.upload('suo.txt', 'suo', { class_ids: [b.klass] });
  assert.equal((await marco.ok(200, 'GET', '/files?limit=5')).items.length > 0, true);
  const { imports } = b.nass.ctx.disks;
  await until('finisce da sola', () => !imports.isBusy(), 10_000);
  assert.deepEqual([imports.json!.state, imports.json!.done.files], ['done', 60]);
});
