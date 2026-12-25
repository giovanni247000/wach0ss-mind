import { strict as assert } from 'node:assert';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { survey } from '../src/storage/list.ts';
import { recall } from '../src/storage/udev.ts';
import { backOn, blackout, desk, TOOLS, watching, type Desk } from './storage-desk.ts';
import { fakeComputer, fill, type FakeDisk } from './storage-help.ts';

// Udev, che dà un nome ai dischi, a volte li guarda mentre qualcuno ci sta scrivendo, e se ne dimentica. Il disco è lì, ma nessuno lo trova più: Mind lo fa guardare di nuovo.

const UUID = '33333333-3333-4333-8333-333333333333';
const NEW = { kernel: 'sda', size: 1e12, vendor: 'Samsung', model: 'PSSD T7', serial: 'PRIMO1' };
const SECOND = { kernel: 'sdb', size: 2e12, vendor: 'WD', model: 'My Passport', serial: 'SECOND' };
const asked = ({ computer }: Pick<Desk, 'computer'>): string[] => computer.ran.filter((line) => line.startsWith('udevadm trigger')).map((line) => line.replace('udevadm trigger --action=change ', ''));

test('un disco di cui il sistema si è dimenticato si fa guardare di nuovo, e uno vuoto davvero non si disturba per sempre', async (t) => {
  const computer = await fakeComputer(t);
  const disk = computer.plug(NEW, [{ fstype: 'ext4', uuid: UUID, label: 'Foto', parttype: '0x83' }]);
  const seen = async () => (await survey(computer)).disks.map(({ kernel, name, isMarked, slices }) => [kernel, name, isMarked, slices.map(({ uuid, format }) => [uuid, format])]);
  const known = await seen();
  assert.deepEqual(known[1], ['sda', 'Foto', true, [[UUID, 'ext4']]]);
  assert.deepEqual(asked({ computer }), []);
  for (let i = 0; i < 3; i++) {
    computer.forget(disk.parts[0]!);
    assert.deepEqual(await seen(), known, 'ogni volta che succede');
  }
  assert.deepEqual(asked({ computer }), Array(3).fill('/dev/sda1'));

  // Uno nuovo e uno con una partizione mai formattata: due volte, e poi ci si crede.
  const blank = computer.plug(SECOND);
  computer.plug({ ...SECOND, kernel: 'sdc', serial: 'TERZO1' }, [{ parttype: '0x83' }]);
  // Questa è di Windows, e vuota lo è sempre.
  computer.plug({ ...SECOND, kernel: 'sdd', serial: 'QUARTO' }, [{ parttype: 'e3c9e316-0b5c-4db8-817d-f92df00215ae' }]);
  computer.ran.length = 0;
  for (let i = 0; i < 3; i++) assert.deepEqual((await seen()).slice(2), [['sdb', 'WD My Passport', false, []], ['sdc', 'WD My Passport', true, [[null, null]]], ['sdd', 'WD My Passport', true, [[null, null]]]]);
  assert.deepEqual(asked({ computer }), Array(2).fill('/dev/sdb /dev/sdc1'));
  // Staccato e riattaccato può contenere altro.
  computer.yank(blank);
  computer.replug(blank);
  await seen();
  assert.deepEqual(asked({ computer }).slice(2), Array(2).fill('/dev/sdb'));
});

test('di un disco appena comparso non si dice nulla finché il sistema non sa che cos\'è', async (t) => {
  const computer = await fakeComputer(t);
  computer.plug({ ...NEW, late: 2 }, [{ fstype: 'ext4', uuid: UUID, label: 'Foto' }]);
  const [, first] = (await survey(computer)).disks;
  const [, later] = (await survey(computer)).disks;
  // Altrimenti per un attimo sarebbe un disco senza nome e senza file, da cancellare senza pensarci.
  assert.deepEqual([first!.serial, first!.slices.length, first!.id], ['PRIMO1', 1, later!.id]);
  assert.notEqual(first!.plugged, null);
  // Se udev non risponde mai, non si aspetta per sempre: ma quando sia stato collegato non si sa, e allora non si cancella.
  computer.plug({ ...SECOND, late: Infinity }, [{ fstype: 'ext4', uuid: null }]);
  const third = (await survey(computer)).disks.at(-1)!;
  assert.deepEqual([third.kernel, third.plugged], ['sdb', null]);
});

test('il sistema si dimentica del disco proprio mentre lo si collega: ci si riprova, e chi sposta i file non se ne accorge', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  const disk = computer.plug(NEW);
  computer.slips = 2;
  await mind.move('PRIMO1');
  assert.equal(computer.slips, 0);
  assert.equal(mind.folder, computer.mounts.find(({ part }) => part === disk.parts[0])!.point + '/nass');
  await mind.isWhole();
  // Così, quando il controllo ha finito di scriverci, udev non lo riguarda.
  const rule = `SUBSYSTEM=="block", ENV{ID_FS_UUID}=="${disk.parts[0]!.uuid}", ENV{UDISKS_IGNORE}="1", OPTIONS+="nowatch"\n`;
  assert.ok(readFileSync(computer.at('/etc/udev/rules.d/90-nass-dischi.rules'), 'utf8').includes(rule));

  // Se succede ogni volta non si insiste, e il disco torna com'era.
  await mind.ask('cleanup');
  await mind.ask('dismiss');
  computer.plug(SECOND);
  computer.slips = 100;
  await mind.use('SECOND', 'backup');
  await computer.rest();
  mind.is('failed', { code: 'unplugged' });
  computer.slips = 0;
  await mind.ask('retry');
  mind.is('done');
  assert.equal((await mind.disk('SECOND')).uses[0], 'backup');
});

/** Un disco preparato a mano, scritto in /etc/fstab: per lui non c'è la regola che lo protegge. */
function byHand({ computer }: Desk): FakeDisk {
  const disk = computer.plug({ ...NEW, plugged: 1e6 }, [{ fstype: 'ext4', uuid: UUID, label: 'dati' }]);
  appendFileSync(computer.at('/etc/fstab'), `UUID=${UUID}  /mnt/dati  ext4  defaults,nofail  0  2\n`);
  computer.mount(disk.parts[0]!, '/mnt/dati');
  return disk;
}

test('strappato e riattaccato, il sistema si dimentica del disco: riprovando si finisce', async (t) => {
  for (const prepare of [byHand, ({ computer }: Desk): FakeDisk => computer.plug(NEW)]) {
    const mind = await desk(t);
    const { computer } = mind;
    let disk = prepare(mind);
    mind.works(watching((step) => step === 'check' && computer.yank(disk)));
    await mind.use('PRIMO1', 'archive');
    await computer.rest();
    mind.is('failed', { code: 'unplugged' });
    mind.works(TOOLS);
    disk = mind.replug(disk);
    computer.forget(disk.parts[0]!);
    // Una volta tornando, e un'altra mentre il lavoro lo ricollega.
    computer.slips = 1;
    await mind.ask('retry');
    mind.is('done');
    await mind.isWhole();
  }
});

test('quando torna la corrente il sistema non trova più né il disco dei file né quello nuovo: il lavoro li fa tornare, e finisce', async (t) => {
  for (const moment of ['copy', 'complete']) {
    const mind = await desk(t);
    const { computer } = mind;
    const first = computer.plug(NEW);
    await mind.move('PRIMO1');
    await mind.ask('cleanup');
    await mind.ask('dismiss');
    const second = computer.plug(SECOND);
    blackout(mind, (what, when) => what === moment && when === 'dopo');
    await mind.use('SECOND', 'archive');
    await computer.rest();
    await backOn(mind, () => [first, second].forEach(({ parts }) => computer.forget(parts[0]!)));
    mind.is('done');
    assert.equal(mind.folder, computer.mounts.find(({ part }) => part === second.parts[0])!.point + '/nass');
    // Il server lo riaccende systemd; qui, che era partito senza trovare i suoi file, ci riprova.
    await computer.startServer();
    await mind.isWhole();
  }
});

test('chi cerca un disco per nome: se non c\'è davvero lo si sa subito, e non si disturba nessuno', async (t) => {
  const computer = await fakeComputer(t);
  const name = `/dev/disk/by-uuid/${UUID}`;
  computer.plug(SECOND, [{ fstype: 'exfat', uuid: 'ABCD-1234' }]);
  assert.equal(await recall(computer, name), false);
  assert.deepEqual(asked({ computer }), []);
  const disk = computer.plug(NEW, [{ fstype: 'ext4', uuid: UUID }]);
  assert.equal(await recall(computer, name), true);
  computer.forget(disk.parts[0]!);
  assert.ok(!existsSync(computer.at(name)));
  assert.equal(await recall(computer, name), true);
  assert.deepEqual(asked({ computer }), ['/dev/sda1']);
});
