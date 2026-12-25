import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { register } from '../src/admin/disks.ts';
import { createApp, createArchive } from '../src/app.ts';
import { hashPassword } from '../src/auth/passwords.ts';
import { Router } from '../src/core/router.ts';
import { disks } from '../src/disks.ts';
import { DiskClient } from '../src/storage/client.ts';
import { COPY_STATE } from '../src/storage/desk.ts';
import { takeHand } from '../src/storage/hands.ts';
import { Helper, serve } from '../src/storage/helper.ts';
import { work } from '../src/storage/job.ts';
import { capacity, titles } from '../src/storage/names.ts';
import type { Disk } from '../src/storage/protocol.ts';
import type { Client } from './help.ts';
import { fakeComputer, fill, type FakeComputer } from './storage-help.ts';

// Le rotte dei dischi, dal browser all'aiutante e ritorno: chi può chiedere che cosa, e che cosa si risponde.

const PASSWORD = 'una password lunga';

interface Bench {
  computer: FakeComputer;
  helper: Helper;
  anna: Client;
}

async function bench(t: TestContext, isOpen = true, identify: ConstructorParameters<typeof Helper>[1] = async () => null): Promise<Bench> {
  const folder = mkdtempSync(join(tmpdir(), 'nass-porta-'));
  const socket = join(folder, 'porta');
  process.env['NASS_DISCHI'] = socket;
  const computer = await fakeComputer(t);
  computer.worker = () => work(computer, { takeHand, every: 1000, notice: 0 });
  const helper = new Helper(computer, identify);
  await helper.start();
  const door = serve(helper, computer);
  if (isOpen) await new Promise<void>((resolve) => door.listen(socket, resolve));
  t.after(() => {
    door.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const anna = computer.nass.user('anna', { role: 'admin' });
  computer.nass.ctx.db.run('UPDATE users SET password_hash = ? WHERE id = ?', await hashPassword(PASSWORD), anna.id);
  return { computer, helper, anna };
}

async function settled(client: Client): Promise<any> {
  for (;;) {
    const { status, body } = await client.get('/admin/disks');
    assert.equal(status, 200);
    if (!body.looking) return body;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('chi amministra vede i dischi con un nome, gli altri no', async (t) => {
  const { computer, anna } = await bench(t);
  const T7 = { size: 1_000_204_886_016, vendor: 'Samsung', model: 'PSSD T7' };
  computer.plug({ kernel: 'sda', ...T7, serial: 'S6WXNS0T14F2A' });
  computer.plug({ kernel: 'sdb', ...T7, serial: 'S6WXNS0T19B31' });
  computer.plug({ kernel: 'sdc', size: 61_530_439_680, rm: true, vendor: 'Generic', model: 'Flash Disk' }, [{ fstype: 'vfat', uuid: 'ABCD-1234', label: 'NO NAME' }]);
  const body = await settled(anna);
  assert.deepEqual(body.disks.map((disk: any) => [disk.title, disk.about]), [
    ['Scheda SD da 64 GB', 'Scheda SD da 64 GB'], ['Samsung PSSD T7 (…T14F2A)', 'Disco USB da 1 TB'], ['Samsung PSSD T7 (…T19B31)', 'Disco USB da 1 TB'], ['Chiavetta USB da 64 GB', 'Chiavetta USB da 64 GB'],
  ]);
  assert.deepEqual([body.available, body.backup, body.copy, body.last_backup_at, body.nightly_backup, body.held], [true, null, null, null, false, { files: 0, bytes: 0, others: 0 }]);
  const marco = computer.nass.user('marco');
  for (const [method, path] of [['GET', ''], ['GET', '/pulse'], ['GET', '/files?part=x'], ['POST', '/x/use'], ['POST', '/x/eject'], ['POST', '/backup/run'], ['DELETE', '/backup'], ['DELETE', '/previous'], ['POST', '/job/stop'], ['POST', '/job/retry'], ['DELETE', '/job']]) {
    assert.equal((await marco.send(method!, `/admin/disks${path}`, method === 'GET' ? undefined : {})).status, 403, `${method} ${path}`);
  }
});

test('la password si chiede per cancellare e per le copie, e si conta quante volte si sbaglia', async (t) => {
  const { computer, anna } = await bench(t);
  const part = { fstype: 'ext4', uuid: '55555555-5555-4555-8555-555555555555', label: 'Dati' };
  const old = computer.plug({ kernel: 'sda', size: 1e12 }, [part]);
  fill(old.parts[0]!.store, { 'a.txt': 'a' });
  const [, disk] = (await settled(anna)).disks;
  const use = (as: string, more: object = {}) => anna.post(`/admin/disks/${disk.id}/use`, { as, mark: disk.mark, erase: false, ...more });
  for (const more of [{ as: 'archive', erase: true }, { as: 'backup' }]) {
    const { status, body } = await use(more.as, more);
    assert.deepEqual([status, body.error.details.fields], [422, { password: 'Scrivi la tua password.' }]);
  }
  assert.deepEqual(await use('archive', { erase: true, password: 'sbagliata' }).then(({ status, body }) => [status, body.error.code]), [401, 'invalid_credentials']);
  // Spostare i file su un disco pronto non cancella nulla: basta essere chi amministra.
  const moved = await use('archive');
  assert.deepEqual([moved.status, moved.body.job.kind, moved.body.job.disk.title], [200, 'archive', 'Dati']);
  await computer.rest();
  const again = computer.nass.login(anna.id);
  const now = await settled(again);
  assert.deepEqual([now.job.state, now.disks[1].uses, now.previous.title], ['done', ['archive'], 'Scheda SD da 64 GB'], computer.said.join('\n'));
  const { items } = await again.ok(200, 'GET', '/admin/activity?kind=admin');
  assert.deepEqual([items[0].action, items[0].target_type, items[0].target_name, items[0].detail], ['disk.archive', 'disk', 'Dati', {}]);

  // Una copia da cui sparirebbe più di metà dei file li toglie dall'unico posto dove ci sono ancora: è come cancellarli.
  computer.plug({ kernel: 'sdb', size: 1e12, serial: 'COPIE1' }, [{ fstype: 'ext4', uuid: '66666666-6666-4666-8666-666666666666', label: 'Copie' }]);
  const copies = (await settled(again)).disks.find((disk: any) => disk.title === 'Copie');
  await again.ok(200, 'POST', `/admin/disks/${copies.id}/use`, { as: 'backup', mark: copies.mark, erase: false, password: PASSWORD });
  await computer.rest();
  const copy = async (body: object): Promise<unknown[]> => {
    computer.ran.length = 0;
    const { status, body: answer } = await again.post('/admin/disks/backup/run', body);
    return [status, answer.error?.code ?? null, computer.ran.some((line) => line.includes('--conferma'))];
  };
  assert.deepEqual(await copy({}), [200, null, false]);
  assert.deepEqual(await copy({ accept_removed: true }), [422, 'validation', false]);
  assert.deepEqual(await copy({ accept_removed: true, password: 'sbagliata' }), [401, 'invalid_credentials', false]);
  assert.deepEqual(await copy({ accept_removed: true, password: PASSWORD }), [200, null, true]);

  // Troppi tentativi, su qualunque rotta: si aspetta.
  for (let i = 0; i < 5; i++) await again.delete('/admin/disks/previous', { password: `sbagliata ${i}` });
  assert.equal((await again.delete('/admin/disks/previous', { password: PASSWORD })).status, 429);
  assert.equal((await again.post('/me/password', { current_password: PASSWORD, new_password: 'un\'altra password' })).status, 429);
});

test('riprovando a passare ai file di un altro Mind, quelli arrivati nel frattempo non restano indietro', async (t) => {
  let casa = '';
  const { computer, anna } = await bench(t, true, async () => ({ server_id: casa, server_name: 'Casa', files: 0, at: 1, is_newer: false }));
  const disk = computer.plug({ kernel: 'sda', size: 1e12 }, [{ fstype: 'ext4', uuid: '66666666-6666-4666-8666-666666666666', label: 'Casa' }]);
  const other = computer.config(join(disk.parts[0]!.store, 'nass'));
  createArchive(other);
  const app = createApp(other);
  casa = app.ctx.settings.get('server_id') as string;
  await app.close();

  computer.broken.set('mount', { code: 1, out: '', err: 'il disco non si apre' });
  const [, found] = (await settled(anna)).disks;
  await anna.ok(200, 'POST', `/admin/disks/${found.id}/use`, { as: 'adopt', mark: found.mark, erase: false, password: PASSWORD });
  await computer.rest();
  const { job } = await settled(anna);
  assert.deepEqual([job.kind, job.state, job.can_retry], ['adopt', 'failed', true], computer.said.join('\n'));
  computer.broken.delete('mount');

  const file = computer.nass.file(anna.id, 'arrivato dopo.txt');
  const { status, body } = await anna.post('/admin/disks/job/retry');
  assert.deepEqual([status, body.error.details], [409, { code: 'not_empty' }]);
  for (const place of ['files', 'trash']) await anna.ok(204, 'DELETE', `/${place}/${file}`);
  await anna.ok(200, 'POST', '/admin/disks/job/retry');
  await computer.rest();
  assert.equal(computer.nass.ctx.settings.get('server_id'), casa, computer.said.join('\n'));
});

test('il disco dei file ha dato un errore: ciò che c\'è si legge, la pagina avvisa, e i file si possono portare altrove', async (t) => {
  const { computer, anna } = await bench(t);
  const { nass } = computer;
  const fileId = nass.file(anna.id, 'Contratto.txt', [nass.klass('files', 'Studio')]);
  computer.plug({ kernel: 'sda', size: 1e12 }, [{ fstype: 'ext4', uuid: '55555555-5555-4555-8555-555555555555', label: 'Dati' }]);
  assert.equal((await settled(anna)).read_only, false);

  // Come quando Linux smette di scriverci.
  nass.ctx.db.raw.exec('PRAGMA query_only = 1');
  const real = disks.isReadOnly;
  disks.isReadOnly = () => true;
  t.after(() => void (disks.isReadOnly = real));
  const now = await settled(anna);
  assert.deepEqual([now.read_only, now.error_at], [true, null], 'chi amministra può aver collegato il disco così apposta');
  assert.deepEqual((await anna.ok(200, 'GET', '/files')).items.map(({ id }: { id: string }) => id), [fileId]);
  const { status, body } = await anna.post('/folders', { name: 'Nuova', parent_id: null });
  assert.deepEqual([status, body.error.code, body.error.message], [500, 'internal', 'Il disco del server dà errori. Avvisa subito chi lo amministra.']);

  const [, disk] = now.disks;
  const moved = await anna.ok(200, 'POST', `/admin/disks/${disk.id}/use`, { as: 'archive', mark: disk.mark, erase: false });
  assert.equal(moved.job.kind, 'archive');
  await computer.rest();
  const after = await settled(computer.nass.login(anna.id));
  assert.deepEqual([after.job.state, after.disks[1].uses], ['done', ['archive']], computer.said.join('\n'));
});

test('un rifiuto porta con sé il motivo', async (t) => {
  const { computer, anna } = await bench(t);
  const film = computer.plug({ kernel: 'sda', size: 1e12 }, [{ fstype: 'ext4', uuid: '33333333-3333-4333-8333-333333333333', label: 'Film' }]);
  computer.mount(film.parts[0]!, '/srv/film');
  const { disks } = await settled(anna);
  const eject = await anna.post(`/admin/disks/${disks[1].id}/eject`);
  assert.deepEqual([eject.status, eject.body.error.code, eject.body.error.details.code], [409, 'disk_refused', 'used']);
  assert.deepEqual(await anna.post('/admin/disks/inventato/use', { as: 'archive', mark: 'x', erase: false }).then(({ body }) => body.error.details), { code: 'changed' });
  assert.deepEqual(await anna.get('/admin/disks/files?part=inventata&path=a').then(({ status, body }) => [status, body.error.details]), [409, { code: 'gone' }]);
  assert.equal((await anna.get(`/admin/disks/files?part=x&path=${'a'.repeat(256)}`)).status, 422);
  assert.equal((await anna.post(`/admin/disks/${disks[1].id}/use`, { as: 'altro', mark: 'x', erase: false })).status, 422);
});

test('senza l\'aiutante la pagina dice perché, e il resto c\'è lo stesso', async (t) => {
  const { computer, anna } = await bench(t, false);
  writeFileSync(join(computer.nass.dir, COPY_STATE), JSON.stringify({ state: 'running', started_at: 1, at: 1, files: 3, of_files: 10, bytes: 30, of_bytes: 100, code: null }));
  const { status, body } = await anna.get('/admin/disks');
  assert.deepEqual([status, body.available, body.reason, body.held], [200, false, new DiskClient().lack, { files: 0, bytes: 0, others: 0 }]);
  // Chi faceva la copia non dà più notizie da un pezzo: si è fermato.
  assert.deepEqual([body.copy.state, body.copy.code, body.copy.files], ['failed', 'failed', 3]);
  assert.deepEqual((await anna.get('/admin/disks/pulse')).body, { available: false, reason: body.reason, copy: body.copy });
  assert.deepEqual(await anna.post('/admin/disks/x/eject').then(({ status, body }) => [status, body.error.code, body.error.details]), [503, 'not_ready', { reason: body.reason }]);
});

test('le pagine aperte sanno che è cambiato qualcosa', async (t) => {
  const { computer, anna } = await bench(t);
  await settled(anna);
  const [live, member] = [await anna.live(), await computer.nass.user('marco').live()];
  const disk = computer.plug({ kernel: 'sda', size: 1e12 }, [{ fstype: 'vfat', uuid: 'ABCD-1234', label: 'Foto' }]);
  fill(disk.parts[0]!.store, { 'a.txt': 'a' });
  process.env['NASS_TEST_ROOT'] = computer.root;
  try {
    assert.deepEqual((await live.next(6000)).topics, ['disks']);
    // Si guarda che cosa contiene, e quando si è finito arriva un altro segnale.
    assert.equal((await anna.get('/admin/disks')).body.looking, true);
    assert.deepEqual((await live.next(6000)).topics, ['disks']);
    const { disks } = (await anna.get('/admin/disks')).body;
    assert.equal(disks[1].contents.state, 'files');
    const { status } = await anna.post(`/admin/disks/${disks[1].id}/eject`);
    assert.equal(status, 200);
    assert.deepEqual(await member.drain(), []);
  } finally {
    delete process.env['NASS_TEST_ROOT'];
  }
});

test('il contratto racconta ogni rotta, ogni motivo e ogni campo', async (t) => {
  const { computer, anna } = await bench(t);
  const text = (path: string): string => readFileSync(join(import.meta.dirname, '../..', path), 'utf8');
  const chapter = text('docs/API.md').split('\n## 12. ')[1]!.split('\n## ')[0]!;
  const routes: string[] = [];
  class Listed extends Router {
    override add(method: string, path: string): void {
      routes.push(`${method} ${path.replace(':id', '{id}')}`);
    }
  }
  register(new Listed(), computer.nass.ctx);
  assert.deepEqual([...new Set(chapter.split('### ')[0]!.match(/(?<=`)(GET|POST|DELETE) [^`]+/g))].sort(), routes.sort());

  const codes = [...text('server/src/storage/protocol.ts').split('export type Code =')[1]!.split('\n\n')[0]!.matchAll(/\| '(\w+)'/g)].map(([, code]) => code!);
  assert.ok(codes.length > 30);
  const table = chapter.split('### 12.5 ')[1]!;
  for (const code of codes) assert.ok(table.includes(`\`${code}\``), `manca ${code}`);

  // Di ogni tipo del codice, i riquadri del capitolo che ne raccontano i campi.
  const types = {
    'storage/protocol.ts': { Storage: 'Disks', BackupDisk: 'Disks', Previous: 'Disks', Known: 'Known', Disk: 'Known Disk', Part: 'Disk', Contents: 'Contents', MindData: 'Contents', Job: 'Job', Folder: 'DiskFolder' },
    'storage/import.ts': { Import: 'Import' },
    'copy-state.ts': { Copy: 'Copy' },
  };
  const box = (name: string): string => chapter.split(`\ntype ${name} = `)[1]!.split('\n};')[0]!;
  const isTold = (key: string, where: string): void => assert.match(where.split(' ').map(box).join('\n'), new RegExp(`\\b${key}: `), `in ${where} manca ${key}`);
  for (const [file, shapes] of Object.entries(types)) {
    for (const [name, where] of Object.entries(shapes)) {
      const keys = [...text(`server/src/${file}`).split(`export interface ${name} `)[1]!.split('\n}')[0]!.matchAll(/^  (\w+)\??: /gm)].map(([, key]) => key!);
      assert.ok(keys.length > 1, name);
      for (const key of keys) isTold(key, where);
    }
  }
  const body = await settled(anna);
  for (const key of Object.keys(body)) isTold(key, 'Disks Common');
  for (const key of [...Object.keys(body.disks[0]), ...Object.keys(body.disks[0].can)]) isTold(key, 'Known Disk');
});

test('la misura di un disco è quella scritta sulla confezione', () => {
  const sizes: [number, string][] = [
    [61_530_439_680, '64 GB'], [31_914_983_424, '32 GB'], [15_931_539_456, '16 GB'], [500_107_862_016, '500 GB'], [240_057_409_536, '240 GB'], [256_060_514_304, '256 GB'], [1_000_204_886_016, '1 TB'],
    [2_000_398_934_016, '2 TB'], [1_500_301_910_016, '1,5 TB'], [18_000_207_937_536, '18 TB'], [512_000_000, '0,5 GB'], [700_000_000_000, '750 GB'], [90_000_000_000_000, '90 TB'],
  ];
  for (const [bytes, said] of sizes) assert.equal(capacity(bytes), said, String(bytes));
  const disk = (id: string, name: string | null, serial: string | null): Disk => ({ id, name, serial, kind: 'disk', size: 1e12 }) as Disk;
  assert.deepEqual([...titles([disk('a', 'T7', '14F2A'), disk('b', 'T7', null), disk('c', null, '1'), disk('d', 'Foto', '2')]).values()], ['T7 (…14F2A)', 'T7', 'Disco USB da 1 TB', 'Foto']);
});
