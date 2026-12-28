import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { createApp, createArchive } from '../src/app.ts';
import { hashPassword } from '../src/auth/passwords.ts';
import { readConfig } from '../src/config.ts';
import { Db, truly } from '../src/core/db.ts';
import { codeOf } from '../src/core/errors.ts';
import { disks, errorsOf, troubleIn, type Mount, type Stuck } from '../src/disks.ts';
import { Desk } from '../src/storage/desk.ts';
import { attach, mountUnit } from '../src/storage/connect.ts';
import { linux, SYSTEM, type Row } from './cli-linux.ts';
import { Client, startNass } from './help.ts';

// Il disco con i file di Mind dà un errore grave, e Linux non lo lascia più usare finché non lo si ricollega: il server se ne accorge, lo fa ricollegare, e lo dice a
// chi amministra. Con dischi veri lo prova .github/prova-dischi.ts.

const DAY = 86_400_000;

function temp(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'nass-errori-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Per tutta la prova il disco dà queste risposte. */
function pretend(t: TestContext, answers: Partial<Pick<typeof disks, 'stuck' | 'errors'>>): void {
  const real = { stuck: disks.stuck, errors: disks.errors };
  Object.assign(disks, answers);
  t.after(() => void Object.assign(disks, real));
}

test('un database che il disco non lascia leggere non è rovinato: SQLite li dice uguali', (t) => {
  const dir = temp(t);
  const path = join(dir, 'nass.db');
  const malformed = Object.assign(new Error('database disk image is malformed'), { code: 'ERR_SQLITE_ERROR', errcode: 11 });
  const db = new Db(path);
  t.after(() => db.close());
  assert.equal(truly(malformed, path), malformed, 'il file si legge: è proprio rovinato');
  assert.equal(truly(malformed, ':memory:'), malformed);

  db.raw.prepare = () => { throw malformed; };
  assert.throws(() => db.get('SELECT 1'), malformed);
  // Al suo posto c'è qualcosa che non si riesce a leggere.
  rmSync(path);
  mkdirSync(path);
  for (const ask of [() => db.get('SELECT 2'), () => db.all('SELECT 3'), () => db.run('DELETE FROM x')]) assert.throws(ask, { code: 'EISDIR' });
  const other = new Error('un altro errore');
  assert.equal(truly(other, path), other);
});

test('gli errori di un disco: quanti, quando, e se ci si può ancora scrivere', async (t) => {
  const sys = temp(t);
  const node = join(sys, 'devices/usb1/sda/sda1');
  for (const folder of [node, join(sys, 'dev/block'), join(sys, 'fs/ext4/sda1')]) mkdirSync(folder, { recursive: true });
  symlinkSync(node, join(sys, 'dev/block/8:1'));
  const mount: Mount = { point: '/mnt/disco', type: 'ext4', source: '/dev/non-qui', device: '8:1', isReadOnly: false };
  const none = { count: 0, at: 0 };
  assert.deepEqual(errorsOf('/mnt/disco/nass', { sys, mount }), none);
  writeFileSync(join(sys, 'fs/ext4/sda1/errors_count'), '3\n');
  writeFileSync(join(sys, 'fs/ext4/sda1/last_error_time'), '1766683860\n');
  assert.deepEqual(errorsOf('/mnt/disco/nass', { sys, mount }), { count: 3, at: 1_766_683_860_000 });
  assert.deepEqual(errorsOf('/mnt/rete/nass', { sys, mount: { ...mount, device: '0:52' } }), none);
  assert.deepEqual(errorsOf('/mnt/rete/nass', { sys, mount: null }), none);

  const archive = temp(t);
  assert.equal(codeOf(await troubleIn(archive)), 'ENOENT');
  assert.equal(await disks.stuck(archive), null, 'l\'archivio non c\'è: il disco non ha colpa');
  mkdirSync(join(archive, 'uploads'));
  assert.equal(await troubleIn(archive), null);
  assert.deepEqual(readdirSync(join(archive, 'uploads')), [], 'la prova non lascia nulla');
  if (process.getuid!() !== 0) {
    chmodSync(join(archive, 'uploads'), 0o500);
    assert.equal(codeOf(await troubleIn(archive)), 'EACCES');
    assert.equal(await disks.stuck(archive), null);
  }
});

test('dopo un errore il server prova il disco, chiede una volta sola di ricollegarlo, e chi amministra lo sa per un mese', async (t) => {
  let now = Date.now();
  let how: Stuck | null = null;
  pretend(t, { stuck: async () => how });
  const nass = await startNass(t, { now: () => now });
  const { ctx } = nass;
  const anna = nass.user('anna', { role: 'admin' });
  const seen = async (): Promise<[boolean, number | null]> => anna.ok(200, 'GET', '/admin/disks').then(({ read_only, error_at }) => [read_only, error_at]);
  const asked: Stuck[] = [];
  ctx.disks.onStuck = (stuck) => void asked.push(stuck);
  assert.deepEqual(await seen(), [false, null]);

  // Una richiesta che va male: può essere solo un file rovinato, e il resto del disco sta bene.
  const { tx } = ctx.db;
  ctx.db.tx = () => {
    throw Object.assign(new Error('attempt to write a readonly database'), { code: 'ERR_SQLITE_ERROR', errcode: 8 });
  };
  const fail = async (): Promise<void> => {
    const { status, body } = await anna.post('/folders', { name: 'Nuova', parent_id: null });
    assert.deepEqual([status, body.error.message], [500, 'Il disco del server dà errori. Avvisa subito chi lo amministra.']);
    await pause(20);
  };
  await fail();
  assert.deepEqual([asked, await seen()], [[], [false, null]]);

  how = 'write';
  await fail();
  await fail();
  const at = now;
  assert.deepEqual([asked, await seen()], [['write'], [true, at]]);
  // Sul disco non si scrive, ma si entra ancora: per leggere i file, e per portarli altrove.
  ctx.db.tx = tx;
  const count = (table: string): number => ctx.db.get(`SELECT count(*) AS n FROM ${table}`)!['n'];
  const before = count('main.sessions');
  assert.equal((await nass.login(anna.id).get('/me/sessions')).status, 200);
  assert.deepEqual([count('main.sessions'), count('sessions')], [before, before + 1]);
  // Qualcuno lo ha rimesso a posto.
  how = null;
  now += DAY;
  assert.deepEqual(await seen(), [false, at]);

  const again = (): Desk => {
    const desk = new Desk(ctx);
    t.after(() => desk.close());
    return desk;
  };
  assert.equal(again().errorAt, at, 'se ne ricorda anche dopo una riaccensione');
  now = at + 30 * DAY - 1;
  assert.equal(again().errorAt, at);
  now = at + 30 * DAY;
  assert.deepEqual([again().errorAt, await seen()], [null, [false, null]]);
});

test('su un disco che si può solo leggere il server parte: si entra, i file si aprono, e ciò che non si può cambiare dà errore', { skip: process.getuid!() === 0 && 'chi può tutto scrive anche lì' }, async (t) => {
  const nass = await startNass(t);
  const password = 'quattro parole a caso';
  const anna = nass.user('anna', { role: 'admin', passwordHash: await hashPassword(password) });
  const file = nass.file(anna.id, 'Contratto.txt', [nass.klass('files', 'Studio')]);
  const all = (dir: string): string[] => [dir, ...readdirSync(dir, { recursive: true, encoding: 'utf8' }).map((name) => join(dir, name))];
  for (const isClosed of [true, false]) {
    const dir = join(temp(t), 'nass');
    if (isClosed) nass.ctx.db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    else assert.ok(existsSync(join(nass.dir, 'nass.db-wal')));
    cpSync(nass.dir, dir, { recursive: true });
    // Un server chiuso bene non lascia nulla accanto al suo database.
    if (isClosed) for (const suffix of ['-wal', '-shm']) rmSync(join(dir, `nass.db${suffix}`));
    const paths = all(dir);
    for (const path of paths) chmodSync(path, statSync(path).isDirectory() ? 0o500 : 0o400);
    const app = createApp({ ...readConfig({ NASS_DATA_DIR: dir, NASS_HOST: '127.0.0.1', NASS_LOG: 'silent' }), port: 0, httpPort: 0 });
    try {
      const base = `http://127.0.0.1:${(await app.start()).httpPort}`;
      const [stranger, device] = [new Client(base, '', '', ''), { name: 'Prova', platform: 'test' }];
      const { token, session_id } = await stranger.ok(200, 'POST', '/auth/login', { username: 'anna', password, device });
      const inside = new Client(base, anna.id, token, session_id);
      assert.equal(await (await inside.fetch(`/files/${file}/content`)).text(), 'contenuto di Contratto.txt');
      assert.equal((await inside.ok(200, 'GET', '/admin/activity')).items[0].action, 'auth.login');
      // Chi era già dentro ci resta.
      assert.equal((await new Client(base, anna.id, anna.token, anna.session).get('/files')).body.items.length, 1);
      const { status, body } = await inside.post('/folders', { name: 'Nuova', parent_id: null });
      assert.deepEqual([status, body.error.message], [500, 'Il disco del server dà errori. Avvisa subito chi lo amministra.']);
      // Un telefono perso si chiude subito, ma solo finché il server resta acceso: chi lo fa lo viene a sapere. Di uno entrato adesso, invece, non resta nulla.
      const [lost, other] = [new Client(base, anna.id, anna.token, anna.session), await stranger.ok(200, 'POST', '/auth/login', { username: 'anna', password, device })];
      assert.deepEqual([(await inside.delete(`/me/sessions/${lost.session}`)).status, (await lost.get('/files')).status], [500, 401]);
      assert.deepEqual([(await inside.delete(`/me/sessions/${other.session_id}`)).status, (await inside.get('/me/sessions')).body.items.length], [204, 1]);
      // Uscire vuol dire uscire.
      await inside.ok(204, 'POST', '/auth/logout');
      assert.equal((await inside.get('/files')).status, 401);
    } finally {
      await app.close();
      for (const path of paths) chmodSync(path, 0o700);
    }
  }
});

test('di un errore che il disco ha dato mentre il server era fermo, o al sistema, il server si accorge da solo', async (t) => {
  let errors = { count: 2, at: Date.now() - 5000 };
  let tries = 0;
  pretend(t, { errors: () => errors, stuck: async () => (tries++, null) });
  const nass = await startNass(t);
  const anna = nass.user('anna', { role: 'admin' });
  const errorAt = async (): Promise<number | null> => (await anna.ok(200, 'GET', '/admin/disks')).error_at;
  assert.equal(await errorAt(), errors.at);
  const abort = new AbortController();
  t.after(() => abort.abort());
  const reader = (await anna.fetch('/live', { signal: abort.signal })).body!.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  const told = (async () => {
    while (!text.includes('"disks"')) text += (await reader.read()).value ?? '';
  })();
  await pause(2100);
  errors = { count: 3, at: Date.now() };
  await told;
  assert.equal(await errorAt(), errors.at);
  assert.equal(tries, 1, 'si prova se ci si può ancora scrivere');

  // deploy/ricollega.sh lo ha appena fatto ricollegare, e il controllo ha cancellato ogni traccia.
  errors = { count: 0, at: 0 };
  const root = temp(t);
  process.env['NASS_TEST_ROOT'] = root;
  t.after(() => void delete process.env['NASS_TEST_ROOT']);
  const desk = (): Desk => {
    const one = new Desk(nass.ctx);
    t.after(() => one.close());
    return one;
  };
  assert.equal(desk().isBack, false);
  mkdirSync(join(root, 'run'));
  writeFileSync(join(root, 'run/nass-errore'), '');
  const later = Math.floor(Date.now() / 1000) + 5;
  utimesSync(join(root, 'run/nass-errore'), later, later);
  assert.deepEqual([desk().isBack, desk().errorAt], [true, later * 1000]);
  rmSync(join(root, 'run/nass-errore'));
  assert.deepEqual([desk().isBack, desk().errorAt], [false, later * 1000]);
});

/** Il server vero, in un altro processo, con un disco che dà le risposte indicate. Dice con che codice si è fermato; null se dopo `patience` secondi è ancora acceso. */
async function serve(t: TestContext, { stuck, back = false, locked = false, loose = true, archive = true, job = null, patience = 9 }: { stuck: Stuck; back?: boolean; locked?: boolean; loose?: boolean; archive?: boolean; job?: object | null; patience?: number }): Promise<[code: number | null, said: string]> {
  const dir = temp(t);
  const data = join(dir, 'mnt/disco/nass');
  mkdirSync(join(dir, 'run'), { recursive: true });
  // L'aiutante, che dice solo quale lavoro è in corso.
  const helper = createServer((socket) => socket.on('error', () => {}).once('data', () => socket.end(`${JSON.stringify({ ok: true, job, looking: false, change: 1 })}\n`)));
  if (job) await new Promise<void>((done) => helper.listen(join(dir, 'porta'), done));
  t.after(() => helper.close());
  if (back) writeFileSync(join(dir, 'run/nass-errore'), '');
  if (archive) createArchive(readConfig({ NASS_DATA_DIR: data }));
  const fake = join(dir, 'finto.mjs');
  writeFileSync(fake, `import { disks } from ${JSON.stringify(join(import.meta.dirname, '../src/disks.ts'))};
let count = 0;
Object.assign(disks, { same: () => false, isReadOnly: () => ${locked}, errors: () => ({ count: count++, at: Date.now() }), stuck: async () => ${JSON.stringify(stuck)} });\n`);
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', fake, join(import.meta.dirname, '../src/main.ts')], {
    env: { PATH: process.env['PATH'], NASS_DATA_DIR: data, NASS_HOST: '127.0.0.1', NASS_PORT: '0', NASS_TEST_ROOT: dir, ...(job && { NASS_DISCHI: join(dir, 'porta') }), ...(loose ? { NASS_RICOLLEGA: `/mnt/altro ${join(dir, 'mnt/disco')}` } : {}) },
  });
  let said = '';
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (chunk: string) => (said += chunk));
  const ended = new Promise<number | null>((done) => child.on('close', done));
  const code = await Promise.race([ended, pause(patience * 1000, null, { ref: false })]);
  child.kill('SIGKILL');
  await ended;
  return [code, said];
}

test('il server si ferma con il codice che lo fa ricollegare, se serve e se qualcuno lo può fare', async (t) => {
  // Chi deve fermarsi ha tutto il tempo: su un computer carico ci mette di più. Gli altri si aspettano fino in fondo.
  const patience = 40;
  const [dead, frozen, again, locked, deadAgain, alone, start, moving, moved] = await Promise.all([
    serve(t, { stuck: 'all', patience }),
    serve(t, { stuck: 'write', patience }),
    // Lo hanno appena ricollegato: finché si legge si resta accesi, altrimenti ci si riprova.
    serve(t, { stuck: 'write', back: true }),
    // Era già così quando il server è partito.
    serve(t, { stuck: 'write', locked: true }),
    serve(t, { stuck: 'all', back: true, patience }),
    // In un contenitore, o sul disco del sistema.
    serve(t, { stuck: 'all', loose: false }),
    // Non riesce nemmeno a partire.
    serve(t, { stuck: 'all', archive: false, patience }),
    // I file si stanno già portando su un altro disco: fermandosi si perderebbe ciò che si è fatto, e da questo si legge ancora.
    serve(t, { stuck: 'write', job: { kind: 'archive', state: 'running' }, patience: 12 }),
    serve(t, { stuck: 'write', job: { kind: 'archive', state: 'done' }, patience }),
  ]);
  for (const [code, said] of [dead, frozen, deadAgain, moved]) {
    assert.equal(code, 74, said);
    assert.match(said, /Il disco con i file di Mind ha dato un errore, e il sistema non ci lascia più (né leggere né )?scrivere\.[^]*Mi fermo, lo faccio controllare e ricollegare, e riparto\./);
  }
  for (const [code, said] of [again, locked, alone, moving]) assert.deepEqual([code, /Mi fermo/.test(said)], [null, false], said);
  assert.deepEqual(start, [74, 'Il disco con i file di Mind dà errori: lo faccio controllare e ricollegare, e ci riprovo.\n']);
});

test('chi ricollega il disco: solo quello dei file, solo se il server lo ha chiesto, e facendolo controllare di nuovo', async (t) => {
  const pi = await linux(t);
  pi.mounts(['/', 'ext4', 'uuid-sistema', 'defaults'], ['/mnt/disco', 'ext4', 'uuid-disco', 'defaults,noatime,nofail,x-systemd.device-timeout=30']);
  const [point, other] = [pi.path('mnt/disco'), pi.path('mnt/altro')];
  await pi.install(0, ['--si', '--dati', join(point, 'nass')]);
  const script = pi.path('opt/nass/deploy/ricollega.sh');
  const service = pi.read('etc/systemd/system/nass.service');
  assert.ok(service.includes(`\nExecStartPre=-+${script} prima\n`) && service.includes(`\nExecStopPost=-+${script}\n`));
  assert.ok(pi.read('etc/systemd/system/nass.service.d/50-dischi.conf').endsWith(`\nEnvironment="NASS_RICOLLEGA=${point}"\n`));

  const seen = pi.path('run/nass-errore');
  const [unit, wrong] = [await mountUnit(pi.computer, point), await mountUnit(pi.computer, other)];
  const ends = async (EXIT_STATUS: string, more: object = {}, args: string[] = []): Promise<string[]> => {
    writeFileSync(join(pi.fake, 'log'), '');
    pi.env = { EXIT_STATUS, NASS_DATA_DIR: join(point, 'nass'), NASS_RICOLLEGA: `${other} ${point}`, ...more };
    const { code, err } = await pi.run(script, args);
    pi.env = {};
    assert.deepEqual([code, err], [0, '']);
    return pi.asked('systemctl stop');
  };
  for (const status of ['0', '1', '78', 'KILL']) assert.deepEqual([await ends(status), existsSync(seen)], [[], false], status);
  // Collegato da una riga di /etc/fstab, senza il controllo.
  assert.deepEqual(await ends('74'), [`systemctl stop --no-block ${unit}`]);
  assert.ok(Date.now() - statSync(seen).mtimeMs < 10_000);
  // Con il controllo, che va fermato anche lui: altrimenti per systemd è già fatto.
  const check = 'systemd-fsck@dev-disk-by\\x2duuid-disco.service';
  mkdirSync(pi.path('etc/systemd/system'), { recursive: true });
  writeFileSync(pi.path(`etc/systemd/system/${unit}`), `[Unit]\nRequires=${check}\nAfter=${check}\n[Mount]\nWhere=${point}\n`);
  assert.deepEqual(await ends('74'), [`systemctl stop --no-block ${unit} ${check}`]);
  assert.deepEqual(await ends('74', { NASS_DATA_DIR: join(other, 'nass') }).catch(() => ['non c\'è']), ['non c\'è'], 'un disco di cui systemd non sa nulla');
  assert.notEqual(unit, wrong);
  assert.deepEqual(await ends('74', { NASS_DATA_DIR: pi.path('var/lib/nass') }), []);
  assert.deepEqual(await ends('74', { NASS_RICOLLEGA: '' }), []);

  // Finché non lo si spegne apposta, il server che riparte sa che era successo.
  assert.deepEqual([await ends('78'), existsSync(seen)], [[], true]);
  assert.deepEqual([await ends('0'), existsSync(seen)], [[], false]);

  // Prima di partire: se il controllo del disco non è riuscito systemd non lo collega, e allora lo si collega perché si possa almeno leggere.
  const starts = async (state: string, row: Row = ['/mnt/disco', '-', 'uuid-disco', '-']): Promise<string[]> => {
    pi.mounts(SYSTEM, row);
    writeFileSync(join(pi.fake, `stato-${check.replace(/\.service$/, '')}`), `${state}\n`);
    await ends('', {}, ['prima']);
    return pi.asked('systemd-run');
  };
  writeFileSync(pi.path(`etc/systemd/system/${unit}`), `[Unit]\nRequires=${check}\nAfter=${check}\n[Mount]\nWhat=/dev/disk/by-uuid/disco\nWhere=${point}\n`);
  const device = pi.path('dev/disk/by-uuid/disco');
  assert.deepEqual(await starts('failed'), [], 'il disco è staccato, e non c\'è nulla da collegare');
  mkdirSync(dirname(device), { recursive: true });
  writeFileSync(device, '');
  assert.deepEqual(await starts('failed'), [`systemd-run --quiet --collect --wait --pipe mount -o ro /dev/disk/by-uuid/disco ${point}`]);
  assert.deepEqual(await starts('inactive'), [], 'il controllo è riuscito, o non c\'è ancora stato');
  assert.deepEqual(await starts('failed', ['/mnt/disco', 'ext4', 'uuid-disco', '-']), [], 'è già collegato');
  assert.equal(existsSync(seen), false);
  // Il disco è lì, ma il sistema se n'è dimenticato mentre lo controllava: glielo si fa guardare di nuovo, e lo si collega.
  const attached = (): string[] => pi.asked('systemctl start');
  pi.forgets('dev/disk/by-uuid/disco', ['sda1'], { sda: 'ID_PART_TABLE_TYPE=gpt', mmcblk0: 'ID_PART_TABLE_TYPE=dos', mmcblk0p2: 'ID_PART_TABLE_TYPE=dos\nID_FS_TYPE=ext4' });
  assert.deepEqual([await starts('inactive'), attached()], [[], [`systemctl start ${unit}`]]);
  assert.deepEqual([await starts('inactive'), attached()], [[], []], 'c\'è, e a collegarlo ci pensa systemd');
  // Il controllo ci scrive ancora, e il sistema se ne dimentica un'altra volta.
  rmSync(device);
  const calm = pi.replaces('systemctl', `vero "$@"; code=$?\nif [ "$1" = start ] && [ ! -e "$FAKE/ancora" ]; then touch "$FAKE/ancora"; rm '${device}'; fi\nexit $code`);
  assert.deepEqual([await starts('inactive'), attached()], [[], Array(2).fill(`systemctl start ${unit}`)]);
  calm();
  // Se poi il controllo non riesce, almeno si legge.
  rmSync(device);
  assert.deepEqual([await starts('failed'), attached()], [[`systemd-run --quiet --collect --wait --pipe mount -o ro /dev/disk/by-uuid/disco ${point}`], [`systemctl start ${unit}`]]);

  // Un disco del sistema non si scollega mai, e in un'unità di systemd non entrano nomi che direbbero altro.
  await attach(pi.computer, 'nass', ['/var', '/mnt/a b', '/mnt/uno', '/mnt/due'], ['/mnt/uno/nass']);
  assert.match(pi.read('etc/systemd/system/nass.service.d/50-dischi.conf'), /^ReadWritePaths=-\/mnt\/uno\/nass\nEnvironment="NASS_RICOLLEGA=\/mnt\/uno \/mnt\/due"\n$/m);
  await attach(pi.computer, 'nass', ['/var'], ['/var/lib/nass']);
  assert.doesNotMatch(pi.read('etc/systemd/system/nass.service.d/50-dischi.conf'), /Environment/);
});
