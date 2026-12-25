import { strict as assert } from 'node:assert';
import { writeFileSync } from 'node:fs';
import test from 'node:test';
import { TIMES } from '../src/storage/import.ts';
import { CHUNK, Stop, type Folder } from '../src/storage/protocol.ts';
import { bench, DAY, TAKEN, type Bench } from './storage-import-help.ts';
import { noise, sameBytes, stored, until } from './upload-help.ts';

// Copiare in Mind i file di un disco quando qualcosa va storto. In ogni caso ciò che è entrato è intero, a metà non resta nulla, e rifacendola si continua da lì.

const six = { 'a.txt': 'a', 'b.txt': 'bb', 'c.txt': 'ccc', 'd.txt': 'dddd', 'e.txt': 'eeeee', 'f.txt': 'ffffff' };
const fail = (code: 'unreadable' | 'gone' | 'failed'): never => {
  throw new Stop(code);
};
/** Finge quanto spazio c'è. */
const roomFor = (b: Bench, free: () => number): void => void (b.nass.ctx.store.disk = async () => ({ total: 1e12, free: free() }));

test('il disco si stacca a metà: si dice, e ricollegandolo si continua', async (t) => {
  const b = await bench(t);
  const disk = b.stick(six);
  const hold = b.hold('d.txt');
  await b.start();
  await hold.reached();
  b.computer.yank(disk);
  hold.release();
  const cut = await b.finish();
  // Ciò che non si legge perché non c'è più il disco non è rovinato.
  assert.deepEqual([cut.state, cut.error, cut.done, cut.found, cut.skipped.unreadable], ['failed', { code: 'unplugged' }, { files: 3, bytes: 6 }, { files: 6, bytes: 21 }, 0]);
  assert.deepEqual((await b.anna.ok(200, 'GET', '/admin/activity')).items[0].detail, { count: 3, bytes: 6 });
  b.assertClean();

  b.computer.replug(disk);
  b.readNormally();
  const done = await b.copy();
  assert.deepEqual([done.state, done.done, done.skipped.already], ['done', { files: 3, bytes: 15 }, 3]);
  assert.equal((await b.names()).length, 6);
});

test('staccato in mezzo a un file grande, o prima di cominciare a copiare: nemmeno un disco vuoto inganna', async (t) => {
  const b = await bench(t);
  const disk = b.stick({ 'dentro/a.txt': 'a', 'film.bin': '' });
  writeFileSync(b.computer.inside(disk.parts[0]!, 'film.bin'), noise(3 * CHUNK));
  const hold = b.hold('film.bin', 2 * CHUNK);
  await b.start();
  await hold.reached();
  b.computer.yank(disk, true);
  hold.release();
  const cut = await b.finish();
  assert.deepEqual([cut.error, cut.done], [{ code: 'unplugged' }, { files: 0, bytes: 0 }]);
  b.assertClean();

  // Strappato tra il conteggio e la copia: al suo posto resta una cartella vuota, che si apre senza errori.
  const again = b.computer.replug(disk);
  b.readNormally();
  const { disk: room } = b.nass.ctx.store;
  b.nass.ctx.store.disk = async function yanked() {
    b.computer.yank(again, true);
    return room.call(this);
  };
  const empty = await b.copy({ names: ['film.bin'] });
  assert.deepEqual([empty.state, empty.error, empty.found.files, empty.done.files], ['failed', { code: 'unplugged' }, 1, 0]);
});

test('ciò che non si legge si conta, si riprova una volta, e si va avanti con gli altri', async (t) => {
  const b = await bench(t);
  b.stick({ ...six, 'rotta/x.txt': 'x', 'sana/y.txt': 'y' });
  let tries = 0;
  b.whenReading((path, _, read) => (path === 'c.txt' ? (tries++, fail('unreadable')) : read()));
  const { client } = b.nass.ctx.disks;
  client.ask = (async (op: string, ask: { path?: string[] }, signal: AbortSignal) => {
    if (op === 'folder' && ask.path?.[0] === 'rotta') fail('unreadable');
    const answer = await Object.getPrototypeOf(client).ask.call(client, op, ask, signal);
    // Tre nomi che il computer non riesce a leggere: in una cartella presa per intero, chi la vede sa che ci sono.
    if (op === 'folder' && ask.path?.[0] === 'sana') (answer as Folder).skipped = 3;
    return answer;
  }) as never;
  const done = await b.copy();
  assert.deepEqual([done.state, done.error, done.done, done.skipped, done.found], ['done', null, { files: 6, bytes: 19 }, { already: 0, trashed: 0, unreadable: 5 }, { files: 11, bytes: 19 }]);
  assert.equal(tries, 2);
  assert.deepEqual(await b.names(), ['Vacanze/a.txt', 'Vacanze/b.txt', 'Vacanze/d.txt', 'Vacanze/e.txt', 'Vacanze/f.txt', 'Vacanze/sana/y.txt']);
  b.assertClean();
  // Un errore di passaggio non fa perdere nulla: alla seconda prova si legge.
  let isFirst = true;
  b.whenReading((path, _, read) => {
    if (path !== 'c.txt' || !isFirst) return read();
    isFirst = false;
    return fail('gone');
  });
  assert.deepEqual((await b.copy({ names: ['c.txt'] })).done, { files: 1, bytes: 3 });
});

test('troppi errori di fila vogliono dire che il disco non funziona più, ma non se è il computer a non lasciar aprire quei file', async (t) => {
  const b = await bench(t);
  const many = Object.fromEntries(Array.from({ length: 130 }, (_, i) => [`f${i}.txt`, '']));
  b.stick({ ...many, 'z.txt': 'z' });
  TIMES.check = 60_000;
  b.whenReading(() => fail('unreadable'));
  const broken = await b.copy();
  assert.deepEqual([broken.state, broken.error, broken.done.files], ['failed', { code: 'unplugged' }, 0]);
  // Cifrati da Windows: ognuno dà errore, ma l'ultimo si legge.
  b.whenReading((path, _, read) => (path === 'z.txt' ? read() : fail('failed')));
  const locked = await b.copy();
  assert.deepEqual([locked.state, locked.done.files, locked.skipped.unreadable], ['done', 1, 130]);
});

test('un file che cambia mentre lo si legge si ricomincia: non entra mai metà vecchio e metà nuovo', async (t) => {
  const b = await bench(t);
  const disk = b.stick({ 'film.bin': '', 'sempre.bin': '' });
  const path = (name: string): string => b.computer.inside(disk.parts[0]!, name);
  const [old, fresh] = [noise(2 * CHUNK + 5), noise(2 * CHUNK + 5)];
  writeFileSync(path('film.bin'), old);
  writeFileSync(path('sempre.bin'), noise(2 * CHUNK));
  let changes = 0;
  b.whenReading((name, offset, read) => {
    if (name === 'film.bin' && offset === CHUNK && !changes++) writeFileSync(path(name), fresh);
    // C'è chi ci scrive di continuo: dopo un po' si lascia stare.
    if (name === 'sempre.bin' && offset === CHUNK) writeFileSync(path(name), noise(2 * CHUNK + ++changes));
    return read();
  });
  const done = await b.copy();
  assert.deepEqual([done.state, done.done, done.skipped.unreadable, done.found.files], ['done', { files: 1, bytes: fresh.length }, 1, 2]);
  const files = await b.tree();
  assert.deepEqual([...files.keys()], ['Vacanze/film.bin']);
  sameBytes(stored(b.nass, files.get('Vacanze/film.bin')!.id), fresh);
  b.assertClean();
});

test('non ci sta: si dice prima di cominciare quanto serve e quanto c\'è, e lo stesso se il posto finisce a metà', async (t) => {
  const b = await bench(t);
  b.stick(six);
  Object.assign(b.nass.ctx.config, { minFreeBytes: 1000 });
  roomFor(b, () => 1020);
  const before = await b.copy();
  assert.deepEqual([before.state, before.error, before.done.files, before.folder], ['failed', { code: 'no_space', needed: 21, room: 20 }, 0, null]);
  // Nessuna riga nel registro: non è entrato nulla.
  assert.deepEqual((await b.anna.ok(200, 'GET', '/admin/activity')).items, []);

  // Intanto un telefono riempie Mind.
  let free = 1e9;
  roomFor(b, () => free);
  const hold = b.hold('c.txt');
  await b.start();
  await hold.reached();
  free = 1001;
  hold.release();
  const halfway = await b.finish();
  assert.deepEqual([halfway.state, halfway.error, halfway.done], ['failed', { code: 'no_space', needed: 18, room: 1 }, { files: 2, bytes: 3 }]);
  b.assertClean();

  // I conti dicono che ci sta, e il disco dice di no.
  free = 1e9;
  b.readNormally();
  const { adopt } = b.nass.ctx.store;
  b.nass.ctx.store.adopt = async () => Promise.reject(Object.assign(new Error('pieno'), { code: 'ENOSPC' }));
  const full = await b.copy();
  assert.deepEqual([full.state, full.error?.code, full.done.files, full.skipped.already], ['failed', 'no_space', 0, 2]);
  b.assertClean();
  b.nass.ctx.store.adopt = adopt;
  // Lo stesso se a non avere più posto è il database.
  const { db } = b.nass.ctx;
  db.run = ((sql: string, ...values: never[]) => {
    if (sql.includes('INTO uploads')) throw Object.assign(new Error('database or disk is full'), { code: 'ERR_SQLITE_ERROR', errcode: 13 });
    return Object.getPrototypeOf(db).run.call(db, sql, ...values);
  }) as never;
  assert.deepEqual((await b.copy()).error, { code: 'no_space', needed: 18, room: 1e9 - 1000 });
  Reflect.deleteProperty(db, 'run');
  // Ciò che c'è già non conta: per il resto il posto basta.
  free = 1018;
  assert.deepEqual((await b.copy()).done, { files: 4, bytes: 18 });
});

test('lo spazio concesso a chi importa vale anche qui, e può cambiare mentre si copia', async (t) => {
  const b = await bench(t);
  b.stick(six);
  const carla = b.nass.user('carla', { role: 'admin' });
  b.nass.file(b.anna.id, 'suo.txt', [], { content: 'x'.repeat(10) });
  await carla.ok(200, 'PATCH', `/admin/users/${b.anna.id}`, { quota_bytes: 30 });
  assert.deepEqual((await b.copy()).error, { code: 'quota', needed: 21, room: 20 });
  await carla.ok(200, 'PATCH', `/admin/users/${b.anna.id}`, { quota_bytes: 31 });
  const hold = b.hold('c.txt');
  await b.start();
  await hold.reached();
  await carla.ok(200, 'PATCH', `/admin/users/${b.anna.id}`, { quota_bytes: 14 });
  hold.release();
  const { state, error, done } = await b.finish();
  assert.deepEqual([state, error, done], ['failed', { code: 'quota', needed: 18, room: 1 }, { files: 2, bytes: 3 }]);
  b.assertClean();
});

test('chi non amministra più, o non c\'è più, smette di importare; chi ha solo chiuso la pagina no', async (t) => {
  const b = await bench(t);
  const { nass } = b;
  const disk = b.stick(six);
  const carla = nass.user('carla', { role: 'admin' });
  const importer = b.anna;
  /** Anna comincia, a metà succede qualcosa, e Carla guarda com'è finita. */
  const story = async (person: typeof carla, happens: () => Promise<unknown>): Promise<[string, unknown, number]> => {
    b.anna = person;
    const hold = b.hold('c.txt');
    await b.start();
    await hold.reached();
    await happens();
    b.anna = carla;
    hold.release();
    const { state, error, done } = await b.finish();
    b.readNormally();
    b.assertClean();
    return [state, error, done.files];
  };
  const people = ['dora', 'elia', 'fede'].map((name) => nass.user(name, { role: 'admin' }));
  assert.deepEqual(await story(people[0]!, () => carla.ok(200, 'PATCH', `/admin/users/${people[0]!.id}`, { role: 'member' })), ['stopped', null, 2]);
  assert.deepEqual(await story(people[1]!, () => carla.ok(200, 'PATCH', `/admin/users/${people[1]!.id}`, { active: false })), ['stopped', null, 2]);
  assert.deepEqual(await story(people[2]!, () => carla.ok(204, 'DELETE', `/admin/users/${people[2]!.id}`, { transfer_to: carla.id })), ['stopped', null, 2]);
  assert.deepEqual(await story(importer, () => importer.ok(204, 'POST', '/auth/logout')), ['done', null, 6]);
  // In mezzo a un file grande lo si vede comunque prima di registrarlo.
  writeFileSync(b.computer.inside(disk.parts[0]!, 'c.txt'), noise(CHUNK + 1));
  const gino = nass.user('gino', { role: 'admin' });
  b.anna = gino;
  const hold = b.hold('c.txt', CHUNK);
  await b.start({ names: ['c.txt'] });
  await hold.reached();
  await carla.ok(200, 'PATCH', `/admin/users/${gino.id}`, { role: 'member' });
  b.anna = carla;
  hold.release();
  assert.deepEqual((await b.finish()).state, 'stopped');
  b.assertClean();
});

test('la cartella di arrivo si elimina, si rinomina o si sposta mentre si copia', async (t) => {
  const b = await bench(t);
  const { anna } = b;
  b.stick({ 'x/a.txt': 'a', 'x/b.txt': 'b', 'x/c.txt': 'c', 'x/d.txt': 'd', 'y/e.txt': 'e' });
  const folders = async (): Promise<any[]> => (await anna.ok(200, 'GET', '/folders')).items;
  const at = async (name: string, happens: () => Promise<unknown>): Promise<void> => {
    const hold = b.hold(name);
    await hold.reached();
    await happens();
    hold.release();
  };
  const hold = b.hold('b.txt');
  await b.start();
  await hold.reached();
  // Rinominata e messa dentro un'altra: è sempre lei, e il resto la segue.
  const other = await anna.ok(201, 'POST', '/folders', { name: 'Archivio', parent_id: null });
  const home = (await folders()).find(({ name }) => name === 'Vacanze');
  await anna.ok(200, 'PATCH', `/folders/${home.id}`, { name: 'Estate', parent_id: other.id });
  const next = at('d.txt', async () => {
    // Eliminata: i file già copiati tornano da sistemare, e per gli altri ne nasce una nuova.
    await anna.ok(204, 'DELETE', `/folders/${home.id}`);
  });
  hold.release();
  await next;
  const done = await b.finish();
  assert.deepEqual([done.state, done.done.files, done.folder?.name], ['done', 5, 'Vacanze']);
  assert.deepEqual(await b.names(), ['?/a.txt', '?/b.txt', '?/c.txt', 'Vacanze/x/d.txt', 'Vacanze/y/e.txt']);
  // Eliminata dopo: l'avviso non porta a una cartella che non c'è.
  await anna.ok(204, 'DELETE', `/folders/${done.folder!.id}`);
  assert.equal((await b.look()).import.folder, null);
});

test('una classe eliminata mentre si copia ferma tutto: con le altre soltanto, i file si vedrebbero dove nessuno ha scelto', async (t) => {
  const b = await bench(t);
  b.stick(six);
  const [mine, other] = [b.nass.klass('files', 'Mia', {}, { scope: 'personal' }), b.nass.klass('files', 'Altra', {}, { scope: 'personal' })];
  const hold = b.hold('c.txt');
  await b.start({ class_ids: [b.klass, mine] });
  await hold.reached();
  await b.anna.ok(204, 'DELETE', `/admin/classes/${mine}?reassign_to=${other}`);
  hold.release();
  const { state, error, done } = await b.finish();
  assert.deepEqual([state, error, done.files], ['failed', { code: 'failed', message: 'Una delle classi non esiste più.' }, 2]);
  b.assertClean();
});

test('si può fermare, anche in mezzo a un file grande, e poi chiudere l\'avviso', async (t) => {
  const b = await bench(t);
  const disk = b.stick({ 'a.txt': 'a', 'film.bin': '' });
  const film = noise(2 * CHUNK);
  writeFileSync(b.computer.inside(disk.parts[0]!, 'film.bin'), film);
  const hold = b.hold('film.bin', CHUNK);
  await b.start();
  await hold.reached();
  const stopped = await b.anna.ok(200, 'DELETE', '/admin/disks/import');
  assert.deepEqual([stopped.import.state, stopped.import.error, stopped.import.done, stopped.import.current], ['stopped', null, { files: 1, bytes: 1 }, null]);
  b.assertClean();
  assert.equal((await b.anna.ok(200, 'DELETE', '/admin/disks/import')).import, null);
  assert.equal((await b.anna.ok(200, 'DELETE', '/admin/disks/import')).import, null);
  b.readNormally();
  assert.deepEqual((await b.copy()).done, { files: 1, bytes: film.length });
  sameBytes(stored(b.nass, (await b.tree()).get('Vacanze/film.bin')!.id), film);
});

test('il server si spegne a metà di un file: non resta nulla, e rifacendola si continua', async (t) => {
  const b = await bench(t);
  const disk = b.stick({ 'a.txt': 'a', 'film.bin': '' });
  writeFileSync(b.computer.inside(disk.parts[0]!, 'film.bin'), noise(2 * CHUNK));
  const hold = b.hold('film.bin', CHUNK);
  await b.start();
  await hold.reached();
  await b.computer.stopServer();
  await b.computer.startServer();
  b.anna = b.nass.login(b.anna.id);
  assert.equal((await b.look()).import, null);
  assert.deepEqual(await b.names(), ['Vacanze/a.txt']);
  b.assertClean();
  const done = await b.copy();
  assert.deepEqual([done.state, done.done.files, done.skipped.already], ['done', 1, 1]);
});

test('ciò che resta di un file quando manca la corrente si butta appena lo si copia di nuovo', async (t) => {
  const b = await bench(t);
  const { ctx } = b.nass;
  b.stick({ 'a.txt': 'aaa' });
  const hold = b.hold('a.txt');
  await b.start();
  await hold.reached();
  hold.release();
  await b.finish();
  // Come se si fosse fermato tutto un attimo prima di registrare il file: la riga aperta, e qualche byte.
  const row = ctx.db.get<{ id: string; file_id: string }>('SELECT id, file_id FROM uploads')!;
  ctx.db.run('DELETE FROM files WHERE id = ?', row.file_id);
  ctx.db.run('UPDATE uploads SET file_id = NULL, updated_at = ? WHERE id = ?', ctx.now(), row.id);
  writeFileSync(ctx.store.part(row.id), 'a');
  const again = await b.copy();
  assert.deepEqual([again.state, again.done.files], ['done', 1]);
  assert.equal(ctx.db.get<{ n: number }>('SELECT count(*) AS n FROM uploads')!.n, 1);
  b.assertClean();
});

test('l\'aiutante si riavvia: si aspetta che torni, ma non per sempre', async (t) => {
  const b = await bench(t);
  b.stick(six);
  let hold = b.hold('c.txt');
  await b.start();
  await hold.reached();
  await b.door.close();
  hold.release();
  await new Promise((resolve) => setTimeout(resolve, 30));
  await b.door.open();
  assert.deepEqual(await b.finish().then(({ state, done, skipped }) => [state, done.files, skipped.unreadable]), ['done', 6, 0]);

  // Che cosa è successo sta nel registro del server.
  const said: string[] = [];
  b.nass.ctx.log.error = (message) => void said.push(message);
  b.put(b.computer.disks[1]!, { 'g.txt': 'g', 'h.txt': 'h' }, TAKEN + DAY);
  hold = b.hold('h.txt');
  await b.start();
  await hold.reached();
  await b.door.close();
  hold.release();
  await until('ci si arrende', () => !b.nass.ctx.disks.imports.isBusy());
  const { state, error, done, skipped } = b.nass.ctx.disks.imports.json!;
  assert.deepEqual([state, error, done.files, skipped.unreadable], ['failed', { code: 'failed' }, 1, 0]);
  assert.deepEqual(said, ['La copia da un disco si è fermata']);
  b.assertClean();
});
