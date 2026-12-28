import { strict as assert } from 'node:assert';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { objectPath } from '../src/backup.ts';
import { copyArchive } from '../src/copy.ts';
import { held } from '../src/storage/desk.ts';
import { Helper } from '../src/storage/helper.ts';
import { work } from '../src/storage/job.ts';
import { hasOrder, readMemory, readProgress, writeEnv } from '../src/storage/memory.ts';
import { Steps } from '../src/storage/move.ts';
import { another, backOn, blackout, contentsIn, desk, empty, refuses, settled, TOOLS, tree, watching, type Desk } from './storage-desk.ts';
import type { FakeDisk } from './storage-help.ts';

// Ciò che può andare storto attorno a uno spostamento: dopo, quando si eliminano i file di prima; nel mezzo, se manca la corrente o un disco torna tardi; e
// mentre si aspetta il proprio turno.

const DAY = 86_400_000;
const NEW = { kernel: 'sda', size: 1e12, serial: 'PRIMO1' };
const isErasing = (line: string): boolean => /^(wipefs|sfdisk|mkfs)/.test(line);

/** I file sono già su un primo disco USB, e ce n'è un secondo. */
async function twoDisks(t: TestContext): Promise<{ mind: Desk; first: FakeDisk; second: FakeDisk; old: string }> {
  const mind = await desk(t);
  const first = mind.computer.plug(NEW);
  await mind.move('PRIMO1');
  await mind.ask('cleanup');
  mind.is('done');
  await mind.ask('dismiss');
  return { mind, first, second: mind.computer.plug({ ...NEW, kernel: 'sdb', serial: 'ALTRO2' }), old: mind.computer.at(mind.folder) };
}

const usesOf = async (mind: Desk, serial: string): Promise<string[]> => (await mind.disk(serial)).uses;

// ---------------------------------------------------------------- Eliminare i file di prima

test('se il disco nuovo non risponde più, i file di prima non si eliminano: sono gli ultimi rimasti', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  const disk = computer.plug(NEW);
  await mind.move('PRIMO1');
  computer.worker = () => {
    computer.yank(disk, true);
    return work(computer, TOOLS);
  };
  await mind.ask('cleanup');
  mind.is('failed', { code: 'unplugged' });
  assert.equal(contentsIn(computer.at('/var/lib/nass')), 3);

  // Torna, ma un contenuto si è rovinato: si dice quale, e quelli di prima restano dove sono.
  await computer.stopServer();
  mind.replug(disk);
  await computer.startServer();
  const id = (computer.nass.ctx.db.get('SELECT id FROM files WHERE name = ?', 'b.txt') as { id: string }).id;
  const path = objectPath(computer.at(mind.folder), mind.objectOf(id));
  const content = readFileSync(path);
  rmSync(path);
  mind.works(TOOLS);
  await mind.ask('retry');
  mind.is('failed', { code: 'unreadable_files', count: 1, names: ['«b.txt»'] });
  assert.equal(contentsIn(computer.at('/var/lib/nass')), 3);
  writeFileSync(path, content);
  await mind.ask('retry');
  mind.is('done');
  assert.equal(existsSync(computer.at('/var/lib/nass')), false);
  await mind.isWhole();
});

test('ciò che si scrive tra le cose del sistema lo legge chiunque, come il resto', async (t) => {
  const mind = await desk(t);
  // Come nel servizio che lavora sui dischi.
  const before = process.umask(0o077);
  t.after(() => process.umask(before));
  mind.computer.plug(NEW);
  await mind.move('PRIMO1');
  const units = mind.computer.at('/etc/systemd/system');
  const folders = [join(units, 'nass.service.d'), ...readdirSync(units).filter((name) => /mnt-mind.*\.mount\.d$/.test(name)).map((name) => join(units, name))];
  const files = readdirSync(units).filter((name) => /mnt-mind.*\.mount$/.test(name)).map((name) => join(units, name));
  assert.ok(folders.length > 0 && files.length > 0);
  for (const path of folders) assert.equal(statSync(path).mode & 0o777, 0o755, path);
  for (const path of [...files, ...folders.flatMap((path) => readdirSync(path).map((name) => join(path, name)))]) assert.equal(statSync(path).mode & 0o777, 0o644, path);
});

test('un disco morto che sembra ancora vivo: prima di eliminare i file di prima ci si scrive', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  computer.plug(NEW);
  await mind.move('PRIMO1');
  // Le cartelle e le misure il computer se le ricorda, ma scrivere non si può più: come fa ext4 quando il disco sotto smette di rispondere.
  const uploads = computer.at(`${mind.folder}/uploads`);
  chmodSync(uploads, 0o500);
  await mind.ask('cleanup');
  assert.equal(mind.is('failed', { code: 'disk_errors' }).can_retry, true);
  assert.equal(contentsIn(computer.at('/var/lib/nass')), 3);
  chmodSync(uploads, 0o700);
  await mind.ask('retry');
  mind.is('done');
  assert.deepEqual([contentsIn(computer.at('/var/lib/nass')), readdirSync(uploads)], [0, []]);
  await mind.isWhole();
});

test('senza il disco di prima non si dice fatto; quando torna si finisce, e poi quel disco è libero', async (t) => {
  const { mind, first, old } = await twoDisks(t);
  const { computer } = mind;
  await mind.move('ALTRO2');
  await mind.isWhole();
  computer.worker = () => {
    computer.yank(first);
    return work(computer, TOOLS);
  };
  await mind.ask('cleanup');
  mind.is('failed', { code: 'unplugged' });
  assert.ok(readMemory(computer).previous, 'si ricorda ancora che i file privati di tutti sono lì');
  mind.replug(first);
  mind.works(TOOLS);
  await mind.ask('retry');
  mind.is('done');
  assert.equal(existsSync(old), false);
  assert.equal(readMemory(computer).previous, null);
  const { can, uses } = await mind.disk('PRIMO1');
  assert.deepEqual([uses, can.archive.ok, can.backup.ok, can.eject.ok], [[], true, true, true]);
  assert.equal(readdirSync(computer.at('/etc/systemd/system')).filter((name) => name.endsWith('.mount')).length, 1, 'resta solo quello dei file');
});

test('il disco di prima non risponde più proprio alla fine: ci si è spostati lo stesso, e il biglietto si scrive quando torna', async (t) => {
  const { mind, first, old } = await twoDisks(t);
  const { computer } = mind;
  mind.works(watching((step) => step === 'retire' && computer.yank(first, true)));
  await mind.use('ALTRO2', 'archive');
  await computer.rest();
  mind.is('done');
  await mind.isWhole();
  mind.replug(first);
  assert.deepEqual([existsSync(join(old, 'nass.db')), existsSync(join(old, 'spostato.json'))], [true, false]);
  assert.deepEqual((await mind.list()).previous!.can, { ok: true });
  mind.works(TOOLS);
  await mind.ask('cleanup');
  mind.is('done');
  assert.equal(existsSync(old), false);
});

test('un disco che non si riesce a scollegare si riprova più tardi', async (t) => {
  const { mind, old } = await twoDisks(t);
  const { computer } = mind;
  await mind.move('ALTRO2');
  const point = computer.mounts.find((mount) => old.startsWith(computer.at(mount.point)) && mount.point !== '/')!.point;
  // Qualcuno ci sta ancora guardando dentro, da un terminale.
  const { run } = computer;
  let isBusy = true;
  computer.run = async (program, args, options) => {
    if (isBusy && program === 'systemctl' && args.includes('stop') && args.at(-1)!.endsWith('.mount')) return { code: 1, out: '', err: 'target is busy' };
    if (isBusy && program === 'systemctl' && args.includes('disable') && args.includes('--now')) return run.call(computer, program, args.filter((arg) => arg !== '--now'), options);
    return run.call(computer, program, args, options);
  };
  computer.busy.add(point);
  await mind.ask('cleanup');
  mind.is('done');
  assert.deepEqual(await usesOf(mind, 'PRIMO1'), ['other']);
  isBusy = false;
  computer.busy.delete(point);
  computer.shift += 61_000;
  await mind.list();
  assert.deepEqual(await usesOf(mind, 'PRIMO1'), [], computer.said.join('\n'));
});

// ---------------------------------------------------------------- Manca la corrente

test('la corrente manca mentre si dice al server dove sono i file: riparte con quelli di prima, e ci può scrivere', async (t) => {
  const { mind } = await twoDisks(t);
  const { computer } = mind;
  const before = mind.folder;
  const writable = (): string[] => /^ReadWritePaths=(.*)$/m.exec(computer.unit('nass.service.d/50-dischi.conf'))![1]!.split(' ').map((path) => path.slice(1));
  blackout(mind, (what, when) => when === 'dopo' && what === 'systemctl daemon-reload' && writable().length > 1);
  await mind.use('ALTRO2', 'archive');
  await computer.rest();
  assert.equal(mind.folder, before);
  assert.ok(writable().includes(before), 'senza, si accenderebbe senza poter ricevere nulla');
  await backOn(mind);
  mind.is('done');
  assert.notEqual(mind.folder, before);
  assert.deepEqual(writable(), [mind.folder]);
  await mind.isWhole();
});

test('dopo il passaggio manca la corrente, e il disco nuovo torna tardi: Mind lo aspetta, e riparte da solo', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  const disk = computer.plug(NEW);
  blackout(mind, (what, when) => what === 'settle' && when === 'prima');
  await mind.use('PRIMO1', 'archive');
  await computer.rest();
  const { folder } = mind;
  assert.notEqual(folder, '/var/lib/nass');
  await backOn(mind, () => computer.yank(disk));
  const job = mind.is('failed', { code: 'unplugged' });
  assert.deepEqual([job.can_retry, computer.app, mind.folder], [true, null, folder]);
  // Il collegamento del disco resta: appena c'è di nuovo, systemd lo collega e il server riparte senza che nessuno prema nulla.
  mind.replug(disk);
  await computer.startServer();
  await mind.upload('dopo.txt');
  await mind.isWhole();
  await mind.ask('retry');
  mind.is('done');
  await mind.isWhole();
  assert.deepEqual((await mind.list()).previous!.can, { ok: true });
});

test('un lavoro caduto, a cui si rinuncia: ciò che aveva copiato si toglie, e il disco torna libero', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  computer.plug(NEW);
  blackout(mind, (what, when) => what === 'check' && when === 'prima');
  await mind.use('PRIMO1', 'archive');
  await computer.rest();
  const arrived = computer.at(`${computer.mounts.at(-1)!.point}/nass`);
  assert.equal(contentsIn(arrived), 3);
  // Nessuno ha potuto dire che è andata male: ce ne si accorge perché non si muove più.
  computer.shift += 20_000;
  const { job } = await mind.list();
  assert.deepEqual([job!.state, job!.can_retry], ['failed', true]);
  mind.works(TOOLS);
  await mind.ask('dismiss');
  assert.deepEqual([tree(arrived), hasOrder(computer), readProgress(computer)], [null, false, null], computer.said.join('\n'));
  assert.deepEqual((await mind.disk('PRIMO1')).uses, []);
  await mind.isWhole();
});

test('la corrente è mancata mentre si scriveva che cosa fare: il file vuoto non tiene occupati i dischi', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  computer.plug(NEW);
  mkdirSync(computer.at('/var/lib/nass-dischi'), { recursive: true });
  writeFileSync(computer.at('/var/lib/nass-dischi/in-corso'), '');
  await backOn(mind);
  assert.equal(hasOrder(computer), false);
  assert.ok((await mind.disk('PRIMO1')).can.archive.ok);
});

// ---------------------------------------------------------------- Mentre si lavora

test('ciò che arriva mentre si rilegge si porta di là a server acceso', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  for (let i = 0; i < 55; i++) await mind.upload(`prima ${i}`);
  computer.plug(NEW);
  const steps: string[] = [];
  // Rileggere un disco grande dura ore. Qui dura quanto basta perché arrivino altri sessanta file.
  mind.works(watching(async (step) => {
    steps.push(step);
    if (step === 'check' && steps.length === 3) for (let i = 0; i < 60; i++) await mind.upload(`durante ${i}`);
  }));
  await mind.use('PRIMO1', 'archive');
  await computer.rest();
  mind.is('done');
  assert.deepEqual(steps.slice(0, 8), ['begin', 'copy', 'check', 'copy', 'check', 'copy', 'check', 'close']);
  await mind.isWhole();
});

test('manca la corrente mentre si rilegge: ricominciando non c\'è nulla da copiare, ma da rileggere sì, e intanto arrivano altri file', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  for (let i = 0; i < 55; i++) await mind.upload(`prima ${i}`);
  computer.plug(NEW);
  blackout(mind, (what, when) => what === 'check' && when === 'prima');
  await mind.use('PRIMO1', 'archive');
  await computer.rest();
  await computer.reboot();
  const steps: string[] = [];
  await work(computer, watching(async (step) => {
    if (step === 'check' && !steps.includes('check')) for (let i = 0; i < 60; i++) await mind.upload(`durante ${i}`);
    steps.push(step);
  }));
  mind.is('done');
  assert.deepEqual(steps.slice(0, 8), ['begin', 'copy', 'check', 'copy', 'check', 'copy', 'check', 'close']);
  await mind.isWhole();
});

test('un «Ferma» rimasto lì non ferma un passaggio già avvenuto', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  computer.plug(NEW);
  blackout(mind, (what, when) => what === 'settle' && when === 'prima');
  await mind.use('PRIMO1', 'archive');
  await computer.rest();
  writeFileSync(computer.at('/var/lib/nass-dischi/ferma'), '');
  await backOn(mind);
  assert.equal(mind.is('done').kind, 'archive');
  assert.deepEqual([mind.folder.startsWith('/mnt/mind-'), readMemory(computer).previous?.folder, existsSync(computer.at(`${mind.folder}/in-arrivo.json`))], [true, '/var/lib/nass', false]);
  await mind.isWhole();
});

test('le anteprime contano nella barra: sono poca cosa, ma possono essere moltissime', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  const thumbs = computer.at(`${mind.folder}/cache/thumbs/ab`);
  mkdirSync(thumbs, { recursive: true });
  for (let i = 0; i < 40; i++) writeFileSync(join(thumbs, `${i}.jpg`), 'x'.repeat(1000));
  const to = computer.at('/mnt/altro');
  mkdirSync(to, { recursive: true });
  const seen: [number, number][] = [];
  const steps = new Steps((done, total) => seen.push([done, total]));
  const server_id = computer.env()['NASS_SERVER_ID']!;
  assert.deepEqual(await steps.answer('begin', { from: computer.at(mind.folder), to, server_id, job: 'prova' }), { result: null });
  assert.ok('result' in (await steps.answer('copy', {})));
  const total = [...mind.files.values()].reduce((sum, text) => sum + text.length, 0) + 40_000;
  assert.deepEqual(new Set(seen.map(([, total]) => total)), new Set([total]));
  assert.deepEqual(seen.at(-1), [total, total]);
  assert.ok(seen.filter(([done]) => done > total - 40_000 && done < total).length >= 38, 'la barra si muove anche per loro');
});

test('quanto manca non dipende dall\'ora del computer, che può saltare di mesi appena trova la rete', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  computer.plug(NEW);
  let left: number | null = null;
  mind.works({
    every: 0, notice: 0,
    takeHand: async () => ({
      async ask(step, _args, onProgress) {
        if (step !== 'copy') return null as never;
        onProgress!(100, 1000);
        computer.uptime += 10e6;
        computer.shift += 90 * DAY;
        onProgress!(200, 1000);
        left = readProgress(computer)!.job.left;
        throw new Error('basta così');
      },
      stop() {},
    }),
  });
  await mind.use('PRIMO1', 'archive');
  await computer.rest();
  mind.is('failed', { code: 'failed' });
  assert.ok(left !== null && left >= 78 && left <= 82, `${left} secondi`);
});

test('mentre un disco si prepara, nessuno lo apre per guardarci dentro', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  const { kernel } = computer.plug(NEW, [{ fstype: 'vfat', uuid: 'ABCD-1234' }]);
  await mind.list();
  const { run } = computer;
  const opened: string[] = [];
  let isErasingNow = false;
  computer.run = async (program, args, options) => {
    if (program === 'systemd-mount' && isErasingNow) opened.push(args.join(' '));
    if (isErasing(program) && !isErasingNow) {
      isErasingNow = true;
      assert.deepEqual((await settled(mind.helper)).disks.find((disk) => disk.serial === 'PRIMO1')!.uses, ['job']);
    }
    const ran = await run.call(computer, program, args, options);
    if (program === 'mkfs.ext4') {
      await settled(mind.helper);
      isErasingNow = false;
    }
    return ran;
  };
  await mind.use('PRIMO1', 'archive');
  await computer.rest();
  mind.is('done');
  assert.deepEqual([opened, computer.ran.some((line) => line.includes(`wipefs`) && line.includes(kernel))], [[], true]);
});

test('«Ferma» vale anche mentre si aspetta che finisca la copia: il disco resta com\'è', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  computer.plug(NEW);
  computer.holder = 'copia';
  await mind.use('PRIMO1', 'archive');
  assert.deepEqual((({ state, step, can_stop }) => [state, step, can_stop])(readProgress(computer)!.job), ['running', 'wait', true]);
  await mind.helper.answer({ op: 'stop' });
  // La copia finisce in quell'istante: il turno è libero, ma chi amministra ha già detto di no.
  computer.holder = null;
  await computer.rest();
  mind.is('stopped');
  assert.deepEqual(computer.ran.filter(isErasing), []);
  assert.deepEqual((await mind.disk('PRIMO1')).uses, []);
});

test('la copia della notte che ha trovato il turno occupato si rifà, comunque sia andato il lavoro', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  const object = mind.objectOf(await mind.upload('rovinato.txt'));
  writeFileSync(objectPath(computer.at(mind.folder), object), 'x'.repeat(mind.files.get('rovinato.txt')!.length));
  const env = computer.at('/etc/nass/nass.env');
  writeFileSync(env, readFileSync(env, 'utf8').replace('NASS_COPIA=', 'NASS_COPIA=/media/copie/mind'));
  computer.plug(NEW);
  const starts = (): number => computer.ran.filter((line) => line === 'systemctl start --no-block nass-copia.service').length;
  await mind.use('PRIMO1', 'archive');
  await computer.rest();
  mind.is('failed', { code: 'unreadable_files', count: 1, names: ['«rovinato.txt»'] });
  assert.equal(starts(), 0);
  computer.copied = 75;
  computer.worker = () => work(computer, watching(() => assert.fail('rovinato anche questo')));
  await mind.ask('retry');
  mind.is('failed', { code: 'failed' });
  assert.equal(starts(), 1);
});

test('NASS_DATA_DIR con la barra in fondo: arriva tutto al posto giusto, anche il certificato', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  const env = computer.at('/etc/nass/nass.env');
  writeFileSync(env, readFileSync(env, 'utf8').replace('NASS_DATA_DIR=/var/lib/nass\n', 'NASS_DATA_DIR=/var/lib/nass/\n'));
  const certificate = tree(computer.at('/var/lib/nass/tls'))!;
  assert.ok(certificate.length > 0);
  computer.plug(NEW);
  await mind.move('PRIMO1');
  assert.deepEqual(tree(computer.at(`${mind.folder}/tls`)), certificate);
  assert.deepEqual(readdirSync(computer.at(mind.folder)).filter((name) => /^\d|^ls$/.test(name)), []);
  await mind.isWhole();
  await mind.ask('cleanup');
  mind.is('done');
  assert.equal(existsSync(computer.at('/var/lib/nass')), false);
});

test('un disco scritto in /etc/fstab, staccato e riattaccato, lo ricollega il lavoro', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  const uuid = '33333333-3333-4333-8333-333333333333';
  const disk = computer.plug({ ...NEW, plugged: 1e6 }, [{ fstype: 'ext4', uuid, label: 'dati' }]);
  appendFileSync(computer.at('/etc/fstab'), `UUID=${uuid}  /mnt/dati  ext4  defaults,nofail  0  2\n`);
  computer.mount(disk.parts[0]!, '/mnt/dati');
  mind.works(watching((step) => step === 'check' && computer.yank(disk, true)));
  await mind.use('PRIMO1', 'archive');
  await computer.rest();
  assert.equal(mind.is('failed', { code: 'unplugged' }).can_retry, true);
  // Per chi non ha un'unità sua il sistema non fa nulla.
  mind.replug(disk);
  assert.ok(!computer.mounts.some(({ point }) => point === '/mnt/dati'));
  mind.works(TOOLS);
  await mind.ask('retry');
  mind.is('done');
  assert.equal(mind.folder, '/mnt/dati/nass');
  await mind.isWhole();
});

// ---------------------------------------------------------------- I file di un altro Mind

test('passando ai file di un altro Mind non resta indietro nulla di ciò che è arrivato intanto', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  empty(mind);
  const { id } = await another(mind);
  const mine = held(computer.nass.ctx);
  assert.deepEqual({ ...mine }, { files: 0, bytes: 0, others: 0 });
  const found = (await settled(mind.helper, mine)).disks.find(({ serial }) => serial === 'PRIMO1')!;
  assert.deepEqual([found.contents!.mind!.server_id, found.contents!.mind!.what, found.can.adopt], [id, 'archive', { ok: true }]);

  // Il telefono di Anna carica una foto mentre si prova se con quei file si parte.
  mind.works(watching((step) => step === 'try' && mind.upload('foto.jpg')));
  await mind.use('PRIMO1', 'adopt', mine);
  await computer.rest();
  mind.is('failed', { code: 'not_empty' });
  assert.equal(mind.folder, '/var/lib/nass');
  await mind.isWhole();

  // Lo stesso vale per un appuntamento.
  await mind.helper.answer({ op: 'dismiss' });
  empty(mind);
  const calendar = computer.nass.klass('calendar', 'Famiglia', { [mind.anna.id]: 'va**' });
  const at = Date.now();
  mind.works(watching(async (step) => {
    if (step !== 'try') return;
    const { status } = await computer.nass.login(mind.anna.id).post('/calendar/events', { title: 'Dentista', class_id: calendar, all_day: false, start: at, end: at + 3_600_000, tz: 'Europe/Zurich' });
    assert.equal(status, 201);
  }));
  await mind.use('PRIMO1', 'adopt', mine);
  await computer.rest();
  mind.is('failed', { code: 'not_empty' });
  assert.equal(held(computer.nass.ctx).others, 1);

  // E per una spesa.
  await mind.helper.answer({ op: 'dismiss' });
  empty(mind);
  const costs = computer.nass.klass('expenses', 'Casa', { [mind.anna.id]: 'va**' });
  mind.works(watching(async (step) => {
    if (step !== 'try') return;
    const { status } = await computer.nass.login(mind.anna.id).post('/expenses', { title: 'Luce', class_id: costs, amount: 4990, currency: 'CHF', date: '2026-12-28' });
    assert.equal(status, 201);
  }));
  await mind.use('PRIMO1', 'adopt', mine);
  await computer.rest();
  mind.is('failed', { code: 'not_empty' });
  assert.equal(held(computer.nass.ctx).others, 1);

  // E se non è arrivato nulla ci si passa.
  await mind.helper.answer({ op: 'dismiss' });
  empty(mind);
  mind.works(TOOLS);
  await mind.use('PRIMO1', 'adopt', mine);
  await computer.rest();
  mind.is('done');
  assert.deepEqual([computer.env()['NASS_SERVER_ID'], computer.nass.ctx.db.all('SELECT name FROM files').map((file) => (file as { name: string }).name)], [id, ['di casa.txt']]);
});

test('rifatta la scheda SD: passando ai file di prima, anche la copia che sta sull\'altro disco torna sua', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  empty(mind);
  const { disk } = await another(mind);
  const copies = computer.plug({ kernel: 'sdb', size: 2e12, serial: 'COPIE2' }, [{ fstype: 'ext4', uuid: '33333333-3333-4333-8333-333333333333', label: 'copie' }]);
  await copyArchive(join(disk.parts[0]!.store, 'nass'), join(copies.parts[0]!.store, 'copia-mind'));
  const isOurs = async (): Promise<boolean> => (await settled(mind.helper, held(computer.nass.ctx))).disks.find(({ serial }) => serial === 'COPIE2')!.contents!.mind!.ours;
  assert.equal(await isOurs(), false);
  await mind.use('PRIMO1', 'adopt', held(computer.nass.ctx));
  await computer.rest();
  mind.is('done');
  assert.equal(await isOurs(), true);
  // E se dal terminale si passa ad altri file, non è più sua.
  writeEnv(computer, { NASS_SERVER_ID: 'un-altro' });
  assert.equal(await isOurs(), false);
});

test('i file di un altro Mind non si adottano se qui c\'è già qualcosa', async (t) => {
  const mind = await desk(t);
  await another(mind);
  const mine = held(mind.computer.nass.ctx);
  const found = (await settled(mind.helper, mine)).disks.find(({ serial }) => serial === 'PRIMO1')!;
  assert.deepEqual(found.can.adopt, { ok: false, code: 'not_empty' });
  await assert.rejects(mind.use('PRIMO1', 'adopt', mine), refuses('not_empty'));
  assert.equal(hasOrder(mind.computer), false);
});
