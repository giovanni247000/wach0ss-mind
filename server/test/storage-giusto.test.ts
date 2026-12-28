import { strict as assert } from 'node:assert';
import { appendFileSync, existsSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import type { Ran } from '../src/storage/computer.ts';
import { takeHand } from '../src/storage/hands.ts';
import { Helper } from '../src/storage/helper.ts';
import { work } from '../src/storage/job.ts';
import { readProgress } from '../src/storage/memory.ts';
import { Stop, type Disk, type Storage } from '../src/storage/protocol.ts';
import { fakeComputer, fill, type FakeComputer, type FakeDisk } from './storage-help.ts';

// Il disco giusto: quello che chi amministra ha visto e scelto, e non un altro che gli somiglia, o che ne ha preso il posto.

const HELD = { files: 3, bytes: 1000, others: 0 };
const DATA = '55555555-5555-4555-8555-555555555555';
const PHOTOS = '66666666-6666-4666-8666-666666666666';
const T7 = { size: 1e12, vendor: 'Samsung', model: 'PSSD T7' };

async function settled(helper: Helper): Promise<Storage> {
  for (;;) {
    const { value } = await helper.answer({ op: 'list', ...HELD });
    if (!(value as Storage).looking) return value as Storage;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function bench(t: TestContext): Promise<{ computer: FakeComputer; helper: Helper; seen: () => Promise<Disk[]> }> {
  const computer = await fakeComputer(t);
  computer.worker = () => work(computer, { takeHand, every: 1000, notice: 0 });
  const helper = new Helper(computer, async () => null);
  await helper.start();
  return { computer, helper, seen: async () => (await settled(helper)).disks };
}

const use = (helper: Helper, disk: Disk, as: 'archive' | 'backup', erase = false) => helper.answer({ op: 'use', disk: disk.id, mark: disk.mark, as, erase, lose_mind_data: false, held: HELD });
const refuses = (code: string) => (error: unknown): boolean => error instanceof Stop && error.reason.code === code;
const erased = (computer: FakeComputer): string[] => computer.ran.filter((line) => /^(wipefs|sfdisk|mkfs)/.test(line));

test('chi aspettava di cancellare un disco non ricomincia da solo dopo una riaccensione', async (t) => {
  const { computer, helper, seen } = await bench(t);
  const photos = computer.plug({ kernel: 'sda', ...T7, plugged: 5e6 }, [{ fstype: 'ext4', uuid: PHOTOS, label: 'Foto' }]);
  fill(photos.parts[0]!.store, { 'Nozze/1.jpg': 'unica copia' });
  const old = computer.plug({ kernel: 'sdb', ...T7 }, [{ fstype: 'ext4', uuid: DATA, label: 'Vecchio' }]);
  fill(old.parts[0]!.store, { 'da buttare.txt': 'a' });
  // Una copia dura ore, e intanto ha il turno: chi lavora sui dischi aspetta.
  computer.holder = 'copia';
  const { worker } = computer;
  computer.worker = async () => {};
  await use(helper, (await seen()).find(({ name }) => name === 'Vecchio')!, 'archive', true);
  // Finché aspetta, quel disco nessuno lo apre più nemmeno per guardarlo.
  computer.ran.length = 0;
  assert.deepEqual((await seen()).find(({ name }) => name === 'Vecchio')!.uses, ['job']);
  assert.deepEqual(computer.ran.filter((line) => line.startsWith('systemd-mount')), []);

  // Manca la corrente, e quando torna i due dischi compaiono nell'altro ordine: nome e numero sono quelli dell'altro.
  await computer.reboot(() => {
    for (const disk of [photos, old]) computer.yank(disk);
    computer.plug({ ...old, kernel: 'sda', diskseq: photos.diskseq }, [{ ...old.parts[0]! }]);
    computer.plug({ ...photos, kernel: 'sdb', diskseq: old.diskseq }, [{ ...photos.parts[0]! }]);
  });
  await worker!();
  assert.deepEqual(erased(computer), []);
  const { job } = readProgress(computer)!;
  assert.deepEqual([job.state, job.reason, job.can_retry], ['failed', { code: 'changed' }, false], computer.said.join('\n'));
  // Si può scegliere di nuovo, dopo aver rivisto qual è.
  const again = new Helper(computer, async () => null);
  await again.start();
  const { disks } = await settled(again);
  assert.deepEqual(disks.map(({ name, uses }) => [name, uses]), [[null, ['system', 'archive']], ['Vecchio', []], ['Foto', []]]);
});

const STICK = { size: 64e9, vendor: 'USB', model: 'Flash-Disk', rm: true };

test('dove Linux non numera i dischi non se ne cancella nessuno, e lo si dice prima: non si potrebbe essere certi di quale sia', async (t) => {
  const { computer, helper, seen } = await bench(t);
  computer.plug({ kernel: 'sda', ...STICK });
  computer.plug({ kernel: 'sdb', ...T7 }, [{ fstype: 'ext4', uuid: DATA, label: 'Pronto' }]);
  for (const kernel of ['sda', 'sdb']) rmSync(computer.at(`/sys/class/block/${kernel}/diskseq`));
  const disks = await seen();
  const blank = disks.find(({ contents }) => contents?.state === 'blank')!;
  const no = { ok: false, code: 'old_linux' };
  assert.deepEqual([blank.can.erase, blank.can.archive, blank.can.backup], [no, no, no]);
  await assert.rejects(use(helper, blank, 'archive', true), refuses('old_linux'));
  // Uno preparato dal terminale si usa com'è: lì non c'è niente da cancellare.
  const ready = disks.find(({ name }) => name === 'Pronto')!;
  assert.deepEqual([ready.can.erase, ready.can.archive.ok && !ready.can.archive.erase], [no, true]);
  await use(helper, ready, 'archive');
  await computer.rest();
  assert.equal(readProgress(computer)!.job.state, 'done', computer.said.join('\n'));
  assert.deepEqual(erased(computer), []);
});

/** Ciò che f3probe scrive di una chiavetta che non va. `cache`: più di zero solo se ha preso dei dati e poi, riletti, non c'erano più. */
const verdict = (code: number, usable: number, cache: number): Ran => ({ code, err: '', out: [
  `Bad news: The device \`/dev/sda' is ${code === 101 ? 'damaged' : 'a counterfeit of type limbo'}`, '', 'Device geometry:',
  `\t         *Usable* size: ${(usable / 2 ** 21).toFixed(2)} GB (${usable} blocks)`, '\t        Announced size: 59.60 GB (125000000 blocks)', '\t                Module: 64.00 GB (2^36 Bytes)',
  `\tApproximate cache size: ${(cache / 2 ** 11).toFixed(2)} MB (${cache} blocks), need-reset=no`, '\t   Physical block size: 512.00 Byte (2^9 Bytes)', '', 'Probe time: 2\'39"',
].join('\n') });
const ERRORS = verdict(101, 0, 0);

/** Che cosa ha fatto la chiavetta, intanto che la si controllava. */
const MOVES: Record<string, (computer: FakeComputer, stick: FakeDisk) => void> = {
  'è rimasta collegata': () => {},
  'si è staccata un istante': (computer) => writeFileSync(computer.at('/sys/class/block/sda/diskseq'), '99'),
  'si è staccata': (computer, stick) => computer.yank(stick),
};

async function probed(t: TestContext, answer: Ran, move: string) {
  const { computer, helper, seen } = await bench(t);
  const stick = computer.plug({ kernel: 'sda', ...STICK });
  const { diskseq: before } = stick;
  const { run } = computer;
  computer.run = async (program, args, options) => {
    if (program !== 'f3probe') return run.call(computer, program, args, options);
    MOVES[move]!(computer, stick);
    return answer;
  };
  await use(helper, (await seen()).find(({ kind }) => kind === 'stick')!, 'archive', true);
  await computer.rest();
  const { job } = readProgress(computer)!;
  assert.deepEqual([job.state, job.can_retry], ['failed', false], computer.said.join('\n'));
  // Non la si formatta, e i file restano dove sono.
  assert.deepEqual(erased(computer).filter((line) => !line.startsWith('wipefs')), []);
  assert.equal(computer.env()['NASS_DATA_DIR'], '/var/lib/nass');
  return { reason: job.reason, said: computer.said, before };
}

test('una chiavetta che dà errori mentre la si controlla, o che perde il contatto: sono due guasti diversi, e il registro dice quale', async (t) => {
  assert.deepEqual((await probed(t, ERRORS, 'è rimasta collegata')).reason, { code: 'disk_errors' });
  for (const [move, now] of [['si è staccata un istante', '99'], ['si è staccata', 'non c\'è più']] as const) {
    const { reason, said, before } = await probed(t, ERRORS, move);
    assert.deepEqual(reason, { code: 'unplugged' }, move);
    assert.ok(said.includes(`/dev/sda: era il disco numero ${before}, adesso ${now}`), said.join('\n'));
  }
});

test('una chiavetta che perde ciò che riceve, o ne tiene solo una parte: lo si dice anche se intanto si è staccata, perché riattaccarla non serve', async (t) => {
  for (const move of Object.keys(MOVES)) {
    assert.deepEqual((await probed(t, verdict(101, 0, 63_488), move)).reason, { code: 'fake', claimed: STICK.size, real: 0 }, move);
    assert.deepEqual((await probed(t, verdict(102, 16_477_879, 0), move)).reason, { code: 'fake', claimed: STICK.size, real: 16_477_879 * 512 }, move);
  }
});

/** Un disco fatto con la stessa immagine della scheda, o copiato da lei: le sue parti hanno gli stessi nomi. */
const clone = (computer: FakeComputer, more: Partial<FakeDisk> = {}): FakeDisk => {
  const [card] = computer.disks;
  const disk = computer.plug({ kernel: 'sda', ...T7, plugged: computer.uptime, ...more }, card!.parts.map(({ store: _, kernel: __, ...part }) => ({ ...part })));
  fill(disk.parts[0]!.store, { 'cmdline.txt': 'root=PARTUUID=aaaa-02', 'config.txt': '' });
  fill(disk.parts[1]!.store, { 'etc/fstab': '', 'usr/bin/ls': '', 'var/log/a': '', 'home/anna/tesi.txt': 'tesi' });
  // Per lsblk viene prima della scheda.
  computer.disks.unshift(computer.disks.pop()!);
  return disk;
};

test('la copia del disco del sistema non è il sistema, e non si usa com\'è: il suo nome può portare all\'altro', async (t) => {
  const { computer, helper, seen } = await bench(t);
  clone(computer);
  const [copy, card] = await seen();
  assert.deepEqual([copy!.uses, card!.uses], [[], ['system', 'archive']]);
  // Una scheda di Raspberry ha anche una parte con Linux, che è la più grande.
  assert.equal(copy!.contents!.system, 'raspberry');
  // Si può solo cancellandola: allora riceve un nome nuovo.
  assert.deepEqual([copy!.can.erase.ok, copy!.can.archive.ok && copy!.can.archive.erase, copy!.can.backup.ok && copy!.can.backup.erase], [true, true, true]);
  await use(helper, copy!, 'backup', true);
  await computer.rest();
  assert.equal(readProgress(computer)!.job.state, 'done', computer.said.join('\n'));
  assert.deepEqual((await seen()).map(({ uses }) => uses), [['backup'], ['system', 'archive']]);
});

test('una copia arrivata dopo che si è scelto un disco: ci si ferma, perché non si sa più quale si collegherebbe', async (t) => {
  const { computer, helper, seen } = await bench(t);
  const one = computer.plug({ kernel: 'sda', ...T7 }, [{ fstype: 'ext4', uuid: DATA, label: 'Dati' }]);
  const [, disk] = await seen();
  const { worker } = computer;
  computer.worker = async () => {};
  await use(helper, disk!, 'archive');
  computer.plug({ kernel: 'sdb', ...T7 }, [{ fstype: 'ext4', uuid: DATA, label: 'Dati' }]);
  await worker!();
  assert.deepEqual([readProgress(computer)!.job.state, readProgress(computer)!.job.reason], ['failed', { code: 'twin' }], computer.said.join('\n'));
  assert.equal(computer.env()['NASS_DATA_DIR'], '/var/lib/nass');
  assert.equal(computer.mounts.some(({ part }) => part === one.parts[0]), false);
});

test('un disco si usa dov\'è collegato solo se ci torna da solo quando il computer si riaccende', async (t) => {
  const { computer, helper, seen } = await bench(t);
  const disk = computer.plug({ kernel: 'sda', ...T7 }, [{ fstype: 'ext4', uuid: DATA, label: 'Dati' }]);
  const can = async () => {
    const [, { uses, can, parts }] = (await seen()) as [Disk, Disk];
    return [uses, can.archive.ok ? can.archive.erase : can.archive.code, can.eject.ok || can.eject.code, parts[0]!.free !== null];
  };
  // L'ha collegato qualcuno a mano: al prossimo riavvio Mind non troverebbe più i suoi file.
  computer.mount(disk.parts[0]!, '/mnt/disco');
  assert.deepEqual(await can(), [['other'], 'used', 'used', true]);
  const fstab = readFileSync(computer.at('/etc/fstab'), 'utf8');
  const write = (options: string): void => writeFileSync(computer.at('/etc/fstab'), `${fstab}UUID=${DATA}  /mnt/disco  ext4  ${options}  0  2\n`);
  write('noauto');
  assert.deepEqual(await can(), [['other'], 'used', 'used', true]);
  write('noauto,x-systemd.automount');
  assert.deepEqual(await can(), [['other'], false, 'used', true]);
  write('defaults,nofail');
  assert.deepEqual(await can(), [['other'], false, 'used', true]);

  await use(helper, (await seen())[1]!, 'archive');
  await computer.rest();
  assert.equal(readProgress(computer)!.job.state, 'done', computer.said.join('\n'));
  assert.equal(computer.env()['NASS_DATA_DIR'], '/mnt/disco/nass');
  await computer.reboot();
  assert.ok(computer.app, 'il server ritrova i suoi file');
});

test('un disco scritto in /etc/fstab ma non collegato adesso non si offre con lo spazio di un altro', async (t) => {
  const { computer, seen } = await bench(t);
  computer.plug({ kernel: 'sda', ...T7 }, [{ fstype: 'ext4', uuid: DATA, label: 'Film' }]);
  symlinkSync(computer.at('/dev/sda1'), computer.at('/dev/disk/by-id/usb-Samsung_PSSD_T7-0:0-part1'));
  const fstab = readFileSync(computer.at('/etc/fstab'), 'utf8');
  for (const what of [`UUID=${DATA}`, '/dev/disk/by-id/usb-Samsung_PSSD_T7-0:0-part1', '/dev/sda1']) {
    writeFileSync(computer.at('/etc/fstab'), `${fstab}${what}  /mnt/film  ext4  defaults,nofail  0  2\n`);
    const [, disk] = await seen();
    assert.deepEqual([disk!.uses, disk!.parts[0]!.free, disk!.can.archive, disk!.can.eject], [['other'], null, { ok: false, code: 'used' }, { ok: false, code: 'used' }], what);
  }
});

test('se la cartella dei file è un collegamento, il disco è quello a cui porta', async (t) => {
  const { computer, seen } = await bench(t);
  const disk = computer.plug({ kernel: 'sda', ...T7, plugged: 5e6 }, [{ fstype: 'ext4', uuid: DATA, label: 'Dati' }]);
  appendFileSync(computer.at('/etc/fstab'), `UUID=${DATA}  /mnt/disco  ext4  defaults,nofail  0  2\n`);
  computer.mount(disk.parts[0]!, '/mnt/disco');
  await computer.stopServer();
  renameSync(computer.at('/var/lib/nass'), computer.at('/mnt/disco/nass'));
  symlinkSync(computer.at('/mnt/disco/nass'), computer.at('/var/lib/nass'));
  await computer.startServer();
  const [card, usb] = await seen();
  assert.deepEqual([card!.uses, usb!.uses], [['system'], ['archive']]);
  assert.deepEqual(usb!.can.backup, { ok: false, code: 'archive_here' });
});

test('un disco dato intero a una macchina virtuale non è libero, e uno che non risponde non nasconde gli altri', async (t) => {
  const { computer, seen } = await bench(t);
  computer.plug({ kernel: 'sda', ...T7 }, [{ fstype: 'ext4', uuid: DATA, label: 'Macchina' }]);
  computer.held.add('sda');
  const [, machine] = await seen();
  assert.deepEqual([machine!.uses, machine!.can.eject, machine!.can.erase], [['other'], { ok: false, code: 'used' }, { ok: false, code: 'used' }]);
});

test('una scheda in un lettore: rimetterla vale come riattaccarla, e scollegandola non si spegne il lettore', async (t) => {
  const { computer, helper, seen } = await bench(t);
  // Il lettore è lì da un'ora. Del disco il sistema ricorda quello, qualunque scheda ci sia dentro; delle sue parti no.
  const insert = (minutes: number): FakeDisk => {
    const card = computer.plug({ kernel: 'sda', size: 32e9, rm: true, vendor: 'Generic', model: 'MassStorageClass', plugged: 5e6 }, [{ fstype: 'vfat', uuid: 'ABCD-1234', label: 'CANON', plugged: computer.uptime - minutes * 60e6 }]);
    fill(card.parts[0]!.store, { 'DCIM/1.jpg': 'a' });
    return card;
  };
  const card = insert(40);
  const [, before] = await seen();
  assert.deepEqual(before!.can.erase, { ok: false, code: 'replug' });

  await helper.answer({ op: 'eject', disk: before!.id });
  assert.equal(readFileSync(computer.at(`/sys/devices/${card.diskseq}/remove`), 'utf8'), '', 'il lettore resta acceso');
  // È ancora infilata, ma per chi la usa non c'è più: e nessuno la riapre, nemmeno dopo che l'aiutante si è riposato.
  computer.ran.length = 0;
  assert.equal((await seen()).length, 1);
  const rested = new Helper(computer, async () => null);
  await rested.start();
  assert.equal((await settled(rested)).disks.length, 1);
  assert.deepEqual(computer.ran.filter((line) => line.startsWith('systemd-mount')), []);
  await assert.rejects(helper.answer({ op: 'folder', part: before!.parts[0]!.id, path: [] }), refuses('gone'));

  computer.yank(card);
  assert.equal((await seen()).length, 1);
  insert(1);
  const [, after] = await seen();
  assert.deepEqual([after!.name, after!.can.erase], ['CANON', { ok: true }]);
});

test('la chiavetta delle copie, scollegata ma ancora infilata, torna se la copia della notte la ricollega', async (t) => {
  const { computer, helper, seen } = await bench(t);
  const stick = computer.plug({ kernel: 'sda', size: 64e9, rm: true }, [{ fstype: 'exfat', uuid: 'ABCD-1234', label: 'Copie' }]);
  await use(helper, (await seen())[1]!, 'backup');
  await computer.rest();
  await helper.answer({ op: 'eject', disk: (await seen())[1]!.id });
  assert.deepEqual([(await settled(helper)).backup!.disk, (await seen()).length], [null, 1]);
  await computer.run('systemctl', ['start', 'mnt-mind\\x2dabcd1234.mount']);
  assert.ok(computer.mounts.some(({ part }) => part === stick.parts[0]));
  assert.deepEqual((await seen())[1]!.uses, ['backup']);
});

test('le copie su un altro computer della rete: non è un disco che manca', async (t) => {
  const { computer, helper } = await bench(t);
  writeFileSync(computer.at('/etc/nass/nass.env'), readFileSync(computer.at('/etc/nass/nass.env'), 'utf8').replace('NASS_COPIA=', 'NASS_COPIA=/mnt/nas/mind'));
  const backup = async () => {
    const { disk, elsewhere } = (await settled(helper)).backup!;
    return [disk, elsewhere];
  };
  assert.deepEqual(await backup(), [null, false]);
  appendFileSync(computer.at('/proc/self/mountinfo'), '90 1 0:60 / /mnt/nas rw - cifs //nas/mind rw\n');
  assert.deepEqual(await backup(), [null, true]);
  assert.ok(!existsSync(computer.at('/mnt/nas/mind')));
});
