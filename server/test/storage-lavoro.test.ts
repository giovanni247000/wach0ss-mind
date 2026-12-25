import { strict as assert } from 'node:assert';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { objectPath } from '../src/backup.ts';
import { takeHand } from '../src/storage/hands.ts';
import { Helper } from '../src/storage/helper.ts';
import { work, type Tools } from '../src/storage/job.ts';
import { readMemory, readProgress } from '../src/storage/memory.ts';
import { Stop, type Disk, type Storage } from '../src/storage/protocol.ts';
import type { Client } from './help.ts';
import { fakeComputer, fill, type FakeComputer, type FakeDisk } from './storage-help.ts';
import { sha256 } from './upload-help.ts';

// I lavori lunghi: preparare un disco, spostarci i file, tornare indietro quando qualcosa va storto. Il server è vero, e intanto riceve file.

const HELD = { files: 3, bytes: 5e6, others: 0 };

async function settled(helper: Helper): Promise<Storage> {
  for (;;) {
    const { value } = await helper.answer({ op: 'list', ...HELD });
    if (!(value as Storage).looking) return value as Storage;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function ready(computer: FakeComputer): Promise<Helper> {
  const helper = new Helper(computer, async () => null);
  computer.worker = () => work(computer, { takeHand, every: 1000, notice: 0 });
  await helper.start();
  return helper;
}

const use = async (helper: Helper, disk: Disk, as: 'archive' | 'backup' | 'adopt', more: { erase?: boolean; lose_mind_data?: boolean; mark?: string } = {}): Promise<void> => {
  const choice = disk.can[as];
  await helper.answer({ op: 'use', disk: disk.id, mark: disk.mark, as, erase: choice.ok && 'erase' in choice && choice.erase, lose_mind_data: false, held: HELD, ...more });
};

const refuses = (code: string, details: object = {}) => (error: unknown): boolean => {
  assert.ok(error instanceof Stop, String(error));
  assert.deepEqual({ ...error.reason, ok: undefined }, { code, ...details, ok: undefined });
  return true;
};

/** Ogni file che il server conosce si scarica, ed è giusto. */
async function isWhole(computer: FakeComputer, client: Client, files: Record<string, string>): Promise<void> {
  const { body } = await client.get('/files?limit=200');
  const found = Object.fromEntries(body.items.map((file: { name: string; sha256?: string }) => [file.name, file]));
  assert.deepEqual(Object.keys(found).sort(), Object.keys(files).sort());
  for (const [name, digest] of Object.entries(files)) {
    const response = await client.fetch(`/files/${found[name].id}/content`);
    assert.equal(response.status, 200, name);
    assert.equal(sha256(new Uint8Array(await response.arrayBuffer())), digest, name);
  }
}

const usb = (computer: FakeComputer, more: Partial<FakeDisk> = {}): FakeDisk => computer.plug({ kernel: 'sda', size: 1e12, vendor: 'WD', model: 'My Passport', ...more });

test('i file si spostano su un disco nuovo, e il server riparte da lì', async (t) => {
  const computer = await fakeComputer(t);
  const anna = computer.nass.user('anna', { role: 'admin' });
  const klass = computer.nass.klass('files', 'Documenti', { [anna.id]: 'va**' });
  const files: Record<string, string> = {};
  for (let i = 0; i < 12; i++) {
    const content = `contenuto ${i} `.repeat(1000 * (i + 1));
    await anna.upload(`file ${i}.txt`, content, { class_ids: [klass] });
    files[`file ${i}.txt`] = sha256(content);
  }
  const disk = usb(computer);
  const helper = await ready(computer);
  const [, found] = (await settled(helper)).disks;
  assert.deepEqual([found!.contents!.state, found!.can.archive.ok && found!.can.archive.erase], ['blank', true]);
  await use(helper, found!, 'archive');
  await computer.rest();

  const progress = readProgress(computer)!;
  assert.deepEqual([progress.job.state, progress.job.reason], ['done', null], computer.said.join('\n'));
  const [uuid] = disk.parts.map((part) => part.uuid!);
  const folder = `/mnt/mind-${uuid!.slice(0, 8)}/nass`;
  assert.equal(computer.env()['NASS_DATA_DIR'], folder);
  assert.equal(computer.nass.dir, computer.at(folder));
  const again = computer.nass.login(anna.id);
  await isWhole(computer, again, files);
  await again.upload('dopo.txt', 'dopo', { class_ids: [klass] });
  files['dopo.txt'] = sha256('dopo');
  await isWhole(computer, again, files);

  // I file di prima restano dov'erano, ma nessuno li può scambiare per l'archivio.
  assert.deepEqual(readdirSync(computer.at('/var/lib/nass')).filter((name) => name.startsWith('nass.db')), ['nass.db.spostato']);
  assert.ok(existsSync(computer.at('/var/lib/nass/spostato.json')));
  assert.ok(!existsSync(computer.at(`${folder}/in-arrivo.json`)));
  assert.equal(readMemory(computer).previous!.folder, '/var/lib/nass');
  assert.match(computer.unit('nass.service.d/50-dischi.conf'), new RegExp(`ReadWritePaths=-${folder}\n`));

  const { disks, archive, previous, job } = await settled(helper);
  assert.equal(archive, disks[1]!.id);
  assert.deepEqual([disks[0]!.uses, disks[1]!.uses], [['system', 'previous'], ['archive']]);
  assert.deepEqual([previous!.can, job!.state], [{ ok: true }, 'done']);

  // Quando si vuole, si eliminano.
  await helper.answer({ op: 'dismiss' });
  await helper.answer({ op: 'cleanup', forget: false });
  await computer.rest();
  assert.equal(readProgress(computer)!.job.state, 'done', computer.said.join('\n'));
  assert.ok(!existsSync(computer.at('/var/lib/nass')));
  assert.equal(readMemory(computer).previous, null);
  await isWhole(computer, again, files);
});

test('ciò che arriva mentre si copia non si perde', async (t) => {
  const computer = await fakeComputer(t);
  const anna = computer.nass.user('anna', { role: 'admin' });
  const files: Record<string, string> = {};
  const add = async (client: Client, name: string): Promise<void> => {
    const content = `${name} `.repeat(20_000);
    await client.upload(name, content);
    files[name] = sha256(content);
  };
  for (let i = 0; i < 20; i++) await add(anna, `prima ${i}`);
  usb(computer);
  const helper = await ready(computer);
  const [, found] = (await settled(helper)).disks;
  await use(helper, found!, 'archive');
  // Si continua a caricare finché il server risponde.
  let count = 0;
  while (computer.app && computer.env()['NASS_DATA_DIR'] === '/var/lib/nass' && count < 200) {
    const name = `durante ${count++}`;
    await add(anna, name).catch(() => delete files[name]);
  }
  await computer.rest();
  assert.equal(readProgress(computer)!.job.state, 'done', computer.said.join('\n'));
  assert.ok(count > 0);
  const again = computer.nass.login(anna.id);
  const { body } = await again.get('/files?limit=200');
  // L'ultimo può essere arrivato senza che si facesse in tempo a rispondere.
  for (const { name } of body.items) files[name] ??= sha256(`${name} `.repeat(20_000));
  await isWhole(computer, again, files);
});

test('un disco per le copie', async (t) => {
  const computer = await fakeComputer(t);
  const disk = computer.plug({ kernel: 'sda', size: 1e12 }, [{ fstype: 'exfat', uuid: 'ABCD-1234', label: 'Copie' }]);
  fill(disk.parts[0]!.store, { 'copia-mind/altro.txt': 'di qualcun altro' });
  const helper = await ready(computer);
  const [, found] = (await settled(helper)).disks;
  await use(helper, found!, 'backup');
  await computer.rest();
  assert.equal(readProgress(computer)!.job.state, 'done', computer.said.join('\n'));
  // Ciò che c'era resta, e la cartella che si chiamava già così non si tocca.
  assert.equal(computer.env()['NASS_COPIA'], '/mnt/mind-abcd1234/copia-mind-2');
  assert.equal(readFileSync(computer.inside(disk.parts[0]!, 'copia-mind/altro.txt'), 'utf8'), 'di qualcun altro');
  assert.ok(computer.enabled.has('nass-copia.timer'));
  assert.ok(computer.ran.includes('systemctl start --no-block nass-copia.service'));
  const { backup, disks } = await settled(helper);
  assert.deepEqual([backup!.disk, backup!.name, backup!.managed], [disks[1]!.id, 'Copie', true]);

  // Si stacca, e quando torna si ricollega da solo.
  await helper.answer({ op: 'eject', disk: disks[1]!.id });
  assert.equal(computer.mounts.some(({ point }) => point === '/mnt/mind-abcd1234'), false);
  assert.equal(readFileSync(computer.at(`/sys/devices/${disk.diskseq}/remove`), 'utf8'), '1');
  computer.yank(disk);
  assert.equal((await settled(helper)).backup!.disk, null);
  computer.replug(disk);
  const back = await settled(helper);
  assert.deepEqual(back.disks[1]!.uses, ['backup']);

  // Non serve più: si scollega, e le copie restano.
  await helper.answer({ op: 'no_backup' });
  assert.equal(computer.env()['NASS_COPIA'], '');
  assert.deepEqual((await settled(helper)).disks[1]!.uses, []);
  assert.deepEqual(readdirSync(computer.at('/etc/systemd/system')).filter((name) => name.includes('mind')), []);
});

test('chi conferma una cosa e intanto ne trova un\'altra non cancella nulla', async (t) => {
  const computer = await fakeComputer(t);
  const disk = computer.plug({ kernel: 'sda', size: 1e12 }, [{ fstype: 'vfat', uuid: 'ABCD-1234', label: 'A' }]);
  fill(disk.parts[0]!.store, { 'a.txt': 'a' });
  const helper = await ready(computer);
  const [, found] = (await settled(helper)).disks;
  // Intanto ci si aggiunge un file.
  await helper.answer({ op: 'folder', part: found!.parts[0]!.id, path: [] });
  writeFileSync(computer.inside(disk.parts[0]!, 'b.txt'), 'b');
  await assert.rejects(use(helper, found!, 'archive'), refuses('changed'));
  // O si stacca e si riattacca: è un altro disco, finché qualcuno non lo guarda.
  computer.yank(disk);
  computer.replug(disk);
  await assert.rejects(use(helper, found!, 'archive'), refuses('changed'));
  assert.deepEqual(computer.ran.filter((line) => /^(wipefs|sfdisk|mkfs)/.test(line)), []);
});

test('un disco con dei dati di Mind si cancella solo dopo averlo detto', async (t) => {
  const computer = await fakeComputer(t);
  const disk = computer.plug({ kernel: 'sda', size: 1e12 }, [{ fstype: 'vfat', uuid: 'ABCD-1234' }]);
  fill(disk.parts[0]!.store, { 'copia/copia.json': JSON.stringify({ server_id: 'un-altro', server_name: 'Casa', finished_at: 5, files: 10 }), 'copia/nass.db': 'x', 'copia/objects/AB/AB': 'x' });
  const helper = await ready(computer);
  const [, found] = (await settled(helper)).disks;
  assert.deepEqual(found!.contents!.mind, { what: 'copy', server_id: 'un-altro', server_name: 'Casa', files: 10, at: 5, is_newer: false, part: found!.parts[0]!.id, path: ['copia'], ours: false });
  // Nella cartella di Mind non si guarda: ci sono i file privati di tutti.
  const { value } = await helper.answer({ op: 'folder', part: found!.parts[0]!.id, path: ['copia'] });
  assert.deepEqual(value, { entries: [], next: null, skipped: 0, hidden: 0, mind: true, wall: true });
  await assert.rejects(helper.answer({ op: 'folder', part: found!.parts[0]!.id, path: ['copia', 'objects'] }), refuses('gone'));
  await assert.rejects(helper.answer({ op: 'read', part: found!.parts[0]!.id, path: ['copia', 'nass.db'], offset: 0, length: 10 }), refuses('gone'));
  await assert.rejects(use(helper, found!, 'archive'), refuses('mind_data'));
  await use(helper, found!, 'archive', { lose_mind_data: true });
  await computer.rest();
  assert.equal(readProgress(computer)!.job.state, 'done', computer.said.join('\n'));
});

test('se il disco si stacca mentre si copia, il server continua con i file di prima', async (t) => {
  const computer = await fakeComputer(t);
  const anna = computer.nass.user('anna', { role: 'admin' });
  const files: Record<string, string> = {};
  for (let i = 0; i < 8; i++) {
    await anna.upload(`f${i}`, `testo ${i}`);
    files[`f${i}`] = sha256(`testo ${i}`);
  }
  const disk = usb(computer);
  const helper = await ready(computer);
  const [, found] = (await settled(helper)).disks;
  // Si stacca appena è collegato.
  const { run } = computer;
  computer.run = async (program, args, options) => {
    const ran = await run.call(computer, program, args, options);
    if (program === 'sync') computer.yank(disk, true);
    return ran;
  };
  await use(helper, found!, 'archive');
  await computer.rest();
  const { job } = readProgress(computer)!;
  assert.deepEqual([job.state, job.reason, job.can_retry], ['failed', { code: 'unplugged' }, true], computer.said.join('\n'));
  assert.equal(computer.env()['NASS_DATA_DIR'], '/var/lib/nass');
  await isWhole(computer, anna, files);

  // Si riattacca e si riprova: ciò che era già arrivato non si ricopia.
  computer.run = run;
  for (const mount of [...computer.mounts]) if (mount.part === null) computer.mounts.splice(computer.mounts.indexOf(mount), 1);
  computer.replug(disk);
  assert.deepEqual((await settled(helper)).disks[1]!.uses, ['job']);
  // Chi ha premuto «Riprova» non deve rivedere l'errore di prima, nemmeno se chi lavora ci mette un po' a partire.
  const { worker } = computer;
  let start = (): void => {};
  computer.worker = () => new Promise<void>((resolve) => (start = resolve)).then(worker!);
  await helper.answer({ op: 'retry', accept_losses: false });
  const { job: again } = (await helper.answer({ op: 'pulse' })).value as Storage;
  assert.deepEqual([again!.id, again!.state, again!.step, again!.reason, again!.can_retry], [job.id, 'running', 'wait', null, false]);
  start();
  await computer.rest();
  assert.equal(readProgress(computer)!.job.state, 'done', computer.said.join('\n'));
  await isWhole(computer, computer.nass.login(anna.id), files);
});

test('se si stacca il disco da cui si copia, i file non risultano rovinati', async (t) => {
  const computer = await fakeComputer(t);
  const anna = computer.nass.user('anna', { role: 'admin' });
  const files: Record<string, string> = {};
  for (let i = 0; i < 4; i++) {
    await anna.upload(`f${i}`, `testo ${i}`);
    files[`f${i}`] = sha256(`testo ${i}`);
  }
  // Prima i file vanno su un disco USB, e da lì su un altro.
  const first = usb(computer);
  const helper = await ready(computer);
  await use(helper, (await settled(helper)).disks[1]!, 'archive');
  await computer.rest();
  await helper.answer({ op: 'cleanup', forget: false });
  await computer.rest();
  const home = computer.env()['NASS_DATA_DIR']!;
  usb(computer, { kernel: 'sdb', serial: 'ALTRO' });
  const pulling: Tools['takeHand'] = async (...args) => {
    const hand = await takeHand(...args);
    return {
      stop: () => hand.stop(),
      ask: (step, ...rest) => {
        if (step === 'copy') computer.yank(first, true);
        return hand.ask(step, ...rest);
      },
    };
  };
  computer.worker = () => work(computer, { takeHand: pulling, every: 1000, notice: 0 });
  await use(helper, (await settled(helper)).disks[2]!, 'archive');
  await computer.rest();
  const { job } = readProgress(computer)!;
  assert.deepEqual([job.state, job.reason, job.can_retry], ['failed', { code: 'unplugged', from: true }, true], computer.said.join('\n'));
  assert.equal(computer.env()['NASS_DATA_DIR'], home, 'l\'archivio resta quello di prima');
});

test('un contenuto rovinato: ci si ferma, e chi amministra decide', async (t) => {
  const computer = await fakeComputer(t);
  const anna = computer.nass.user('anna', { role: 'admin' });
  const klass = computer.nass.klass('files', 'Documenti', { [anna.id]: 'va**' });
  await anna.upload('buono.txt', 'buono', { class_ids: [klass] });
  const lost = await anna.upload('rovinato.txt', 'rovinato', { class_ids: [klass] });
  const { object } = computer.nass.ctx.db.get('SELECT object FROM files WHERE id = ?', lost.id) as { object: string };
  writeFileSync(objectPath(computer.nass.dir, object), 'rovinatO');
  usb(computer);
  const helper = await ready(computer);
  const [, found] = (await settled(helper)).disks;
  await use(helper, found!, 'archive');
  await computer.rest();
  const { job } = readProgress(computer)!;
  assert.deepEqual([job.state, job.reason], ['failed', { code: 'unreadable_files', count: 1, names: ['«rovinato.txt»'] }], computer.said.join('\n'));
  assert.equal(computer.nass.dir, computer.at('/var/lib/nass'));

  await helper.answer({ op: 'retry', accept_losses: true });
  await computer.rest();
  assert.equal(readProgress(computer)!.job.state, 'done', computer.said.join('\n'));
  // I file di prima non si eliminano: lì c'è ancora ciò che non si è riusciti a leggere.
  assert.deepEqual((await settled(helper)).previous!.can, { ok: false, code: 'unreadable_files' });
  assert.ok(existsSync(join(computer.nass.dir, 'objects')));
});

test('rinunciare: ciò che era arrivato si toglie, e il disco torna libero', async (t) => {
  const computer = await fakeComputer(t);
  const anna = computer.nass.user('anna', { role: 'admin' });
  await anna.upload('a', 'a');
  const disk = usb(computer);
  const helper = await ready(computer);
  const [, found] = (await settled(helper)).disks;
  computer.broken.set('sync', { code: 1, out: '', err: '' });
  const { stopServer } = computer;
  computer.stopServer = async () => Promise.reject(new Error('non si spegne'));
  await use(helper, found!, 'archive');
  await computer.rest();
  computer.stopServer = stopServer;
  assert.deepEqual([readProgress(computer)!.job.state, readProgress(computer)!.job.reason], ['failed', { code: 'failed' }]);
  assert.equal((await anna.get('/files')).status, 200);
  // Prima di usarlo per altro bisogna dire che cosa fare di ciò che ci è già arrivato.
  await assert.rejects(use(helper, (await settled(helper)).disks[1]!, 'backup'), refuses('busy', { by: 'job' }));

  await helper.answer({ op: 'dismiss' });
  await computer.rest();
  assert.equal(readProgress(computer), null, computer.said.join('\n'));
  assert.deepEqual(readdirSync(computer.inside(disk.parts[0]!)), []);
  assert.deepEqual((await settled(helper)).disks[1]!.uses, []);
  assert.deepEqual(readdirSync(computer.at('/etc/systemd/system')).filter((name) => name.includes('mind')), []);
  assert.equal(existsSync(computer.at('/etc/udev/rules.d/90-nass-dischi.rules')), false);
});
