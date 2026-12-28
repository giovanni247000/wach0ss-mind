import { strict as assert } from 'node:assert';
import fs, { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';
import { copyArchive } from '../src/copy.ts';
import { Helper } from '../src/storage/helper.ts';
import { survey } from '../src/storage/list.ts';
import type { Storage } from '../src/storage/protocol.ts';
import { another, desk, empty } from './storage-desk.ts';
import { fakeComputer, fill, type FakeComputer } from './storage-help.ts';

// Che cosa si vede dei dischi, e che cosa se ne può fare.

const HELD = { files: 3, bytes: 1000, others: 0 };

/** L'elenco quando si è finito di guardare. */
export async function settled(helper: Helper, held = HELD): Promise<Storage> {
  for (;;) {
    const { value } = await helper.answer({ op: 'list', ...held });
    if (!(value as Storage).looking) return value as Storage;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const start = async (computer: FakeComputer): Promise<Helper> => {
  const helper = new Helper(computer, async () => null);
  await helper.start();
  return helper;
};

test('la scheda SD con il sistema e con i file di Mind', async (t) => {
  const computer = await fakeComputer(t);
  const { disks, isSure } = await survey(computer);
  assert.equal(isSure, true);
  assert.deepEqual(disks.map(({ kernel, uses, kind }) => [kernel, uses, kind]), [['mmcblk0', ['system', 'archive'], 'card']]);
  const { archive, backup, previous, job } = await settled(await start(computer));
  assert.deepEqual([archive, backup, previous, job], [disks[0]!.id, null, null, null]);
});

test('un disco appena collegato: si guarda da solo, e poi si sa che cosa se ne può fare', async (t) => {
  const computer = await fakeComputer(t);
  const disk = computer.plug({ kernel: 'sda', size: 1e12, vendor: 'WD', model: 'My Passport' }, [{ fstype: 'exfat', uuid: 'ABCD-1234', label: 'FOTO' }]);
  fill(disk.parts[0]!.store, { 'Vacanze/mare.jpg': 'x', 'note.txt': 'y', '.nascosto': 'z', '$RECYCLE.BIN/a': '' });
  const helper = await start(computer);
  const first = (await helper.answer({ op: 'list', ...HELD })).value as Storage;
  assert.equal(first.looking, true);
  assert.equal(first.disks[1]!.contents, null);
  assert.deepEqual(first.disks[1]!.can.erase, { ok: false, code: 'unseen' });

  const { disks } = await settled(helper);
  const [, usb] = disks;
  assert.equal(usb!.name, 'FOTO');
  assert.deepEqual({ ...usb!.contents, used: 0 }, { state: 'files', why: null, used: 0, names: ['Vacanze', 'note.txt'], more: 0, hidden: false, system: null, mind: null });
  assert.deepEqual([usb!.can.look.ok, usb!.can.eject.ok, usb!.can.erase.ok], [true, true, true]);
  // In exFAT i file di Mind non possono stare: si può solo cancellandolo. Le copie invece sì.
  assert.equal(usb!.can.archive.ok && usb!.can.archive.erase, true);
  assert.equal(usb!.can.backup.ok && usb!.can.backup.erase, false);

  // È stato aperto senza poterci scrivere, in una cartella di root, e quando non serve più si chiude.
  const [door] = computer.mounts.filter(({ point }) => point.startsWith('/run/nass-dischi/'));
  assert.match(door!.options, /^ro,nosuid,nodev,noexec,uid=0,gid=0,fmask=0177,dmask=0077,/);
});

test('un disco con dei file si cancella solo se è stato appena collegato', async (t) => {
  const computer = await fakeComputer(t);
  const files = (kernel: string, plugged: number) => {
    const disk = computer.plug({ kernel, size: 1e12, plugged }, [{ fstype: 'ext4', uuid: `${kernel}2222-2222-4222-8222-222222222222`.slice(-36), label: kernel }]);
    fill(disk.parts[0]!.store, { 'a.txt': 'a' });
  };
  files('sda', computer.uptime - 5 * 60e6);
  files('sdb', computer.uptime - 20 * 60e6);
  // Era già lì quando il computer si è acceso, cinque minuti fa.
  files('sdc', 20e6);
  computer.plug({ kernel: 'sdd', size: 1e12, plugged: 20e6 });
  const { disks } = await settled(await start(computer));
  assert.deepEqual(disks.slice(1).map(({ can }) => can.erase), [{ ok: true }, { ok: false, code: 'replug' }, { ok: false, code: 'replug' }, { ok: true }]);
});

test('i dischi che servono ad altro non si toccano e non si guardano', async (t) => {
  const computer = await fakeComputer(t);
  const film = computer.plug({ kernel: 'sda', size: 1e12 }, [{ fstype: 'ext4', uuid: '33333333-3333-4333-8333-333333333333' }]);
  computer.mount(film.parts[0]!, '/srv/film');
  const label = computer.plug({ kernel: 'sdb', size: 1e12 }, [{ fstype: 'ext4', uuid: '44444444-4444-4444-8444-444444444444', label: 'Dati vecchi' }]);
  // Scollegato, ma con la sua riga in /etc/fstab.
  writeFileSync(computer.at('/etc/fstab'), 'LABEL="Dati\\040vecchi"  /mnt/dati  ext4  defaults,nofail  0  2\n');
  const { disks } = await settled(await start(computer));
  for (const disk of disks.slice(1)) {
    assert.deepEqual(disk.uses, ['other']);
    assert.equal(disk.contents, null);
    assert.deepEqual([disk.can.look, disk.can.eject, disk.can.erase], [{ ok: false, code: 'used' }, { ok: false, code: 'used' }, { ok: false, code: 'used' }]);
  }
  // Se è collegato in /mnt e il formato va bene si può usare com'è, senza cancellarlo.
  assert.equal(disks[1]!.can.archive.ok, false);
  assert.equal(label.parts.length, 1);
});

test('un disco aperto dal desktop resta libero, in /media come in /run/media, dove lo aprono i sistemi più nuovi', async (t) => {
  // «nessuno» non è una persona di questo computer: lì l'ha collegato chi amministra.
  for (const [place, uses] of [['/media/anna/FOTO', []], ['/run/media/anna/FOTO', []], ['/run/media/nessuno/FOTO', ['other']]] as const) {
    const computer = await fakeComputer(t);
    const stick = computer.plug({ kernel: 'sda', size: 64e9 }, [{ fstype: 'exfat', uuid: '5E1F-9AB0' }]);
    computer.mount(stick.parts[0]!, place);
    const { disks } = await settled(await start(computer));
    assert.deepEqual([disks[1]!.uses, disks[1]!.can.eject.ok], [uses, !uses.length], place);
  }
});

test('un disco di Windows, anche dove manca il programma che lo apre', async (t) => {
  const files = { 'Windows/System32/a.dll': '', 'Documenti/b': '', 'Foto/c': '', 'Film/d': '' };
  const seen = async (hasProgram: boolean) => {
    const computer = await fakeComputer(t);
    if (!hasProgram) writeFileSync(computer.at('/proc/filesystems'), '\text4\n');
    fill(computer.plug({ kernel: 'sda', size: 2e12 }, [{ fstype: 'ntfs', uuid: '01D7F3A2B4C5D6E7', label: 'Elements', taken: 1.8e12 }]).parts[0]!.store, files);
    return (await settled(await start(computer))).disks[1]!;
  };
  const good = await seen(true);
  assert.deepEqual({ ...good.contents, used: 0 }, { state: 'files', why: null, used: 0, names: ['Documenti', 'Film', 'Foto'], more: 1, hidden: false, system: 'windows', mind: null });
  assert.equal(good.can.backup.ok && good.can.backup.erase, false);
  const bad = await seen(false);
  assert.deepEqual([bad.contents!.state, bad.contents!.why], ['unreadable', 'program']);
  // Ciò che non si riesce ad aprire non si può usare com'è: non perché sia piccolo.
  assert.equal(bad.can.backup.ok && bad.can.backup.erase, true);
});

test('un formato che questo computer non sa aprire non è un disco rovinato, e si apre appena lo impara', async (t) => {
  const computer = await fakeComputer(t);
  const known = readFileSync(computer.at('/proc/filesystems'), 'utf8');
  writeFileSync(computer.at('/proc/filesystems'), '\text4\n');
  const stick = computer.plug({ kernel: 'sda', size: 64e9 }, [{ fstype: 'exfat', uuid: 'A1B2-C3D4', label: 'Foto' }]);
  fill(stick.parts[0]!.store, { 'mare.jpg': 'x' });
  computer.plug({ kernel: 'sdb', size: 32e9 }, [{ fstype: 'f2fs', uuid: 'f2f2f2f2-5555-4555-8555-555555555555' }]);
  const desk = await start(computer);
  const seen = async () => Object.fromEntries((await settled(desk)).disks.slice(1).map(({ parts, contents }) => [parts[0]!.format, `${contents!.state} ${contents!.why}`]));
  assert.deepEqual(await seen(), { exfat: 'unreadable format', f2fs: 'unreadable format' });
  writeFileSync(computer.at('/proc/filesystems'), known);
  computer.yank(stick);
  computer.replug(stick);
  assert.deepEqual(await seen(), { exfat: 'files null', f2fs: 'unreadable format' });
});

test('l\'archivio di un altro Mind si riconosce da ciò che contiene, e non da un biglietto rimasto lì', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  empty(mind);
  let { disk } = await another(mind);
  const at = (name = ''): string => computer.inside(disk.parts[0]!, `nass/${name}`);
  const seen = async (): Promise<unknown[]> => {
    // Di un disco che resta collegato ciò che si è visto non si guarda più.
    computer.yank(disk);
    disk = computer.replug(disk);
    const { can, contents } = (await settled(new Helper(computer), { files: 0, bytes: 0, others: 0 })).disks.find(({ serial }) => serial === 'PRIMO1')!;
    return [contents!.mind!.what, can.adopt.ok];
  };
  assert.deepEqual(await seen(), ['archive', true]);
  // Un server ci ha lavorato: lo spostamento era finito, o quell'archivio è tornato in uso.
  for (const name of ['in-arrivo.json', 'spostato.json']) {
    writeFileSync(at(name), JSON.stringify({ server_id: 'x', server_name: 'Casa' }));
    assert.deepEqual(await seen(), ['archive', true], name);
    rmSync(at(name));
  }
  // Messo da parte davvero.
  writeFileSync(at('spostato.json'), JSON.stringify({ server_id: 'x', server_name: 'Casa', files: 1, moved_at: 1 }));
  renameSync(at('nass.db'), at('nass.db.spostato'));
  assert.deepEqual(await seen(), ['previous', false]);
  // Copiato a metà: quel database non l'ha ancora aperto nessuno.
  rmSync(at(), { recursive: true });
  await copyArchive(computer.at(mind.folder), at());
  renameSync(at('copia.json'), at('in-arrivo.json'));
  assert.deepEqual(await seen(), ['arriving', false]);
});

test('la cartella delle copie sulla rete non si tocca nemmeno per guardare, e un collegamento verso un disco di qui si segue', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  const env = computer.at('/etc/nass/nass.env');
  const copiesTo = (folder: string): void => writeFileSync(env, readFileSync(env, 'utf8').replace(/^NASS_COPIA=.*$/m, `NASS_COPIA=${folder}`));
  copiesTo('/mnt/nas/copia');
  mkdirSync(computer.at('/mnt/nas/copia'), { recursive: true });
  const nas = { point: '/mnt/nas', type: 'nfs4', source: 'nas:/mind', device: '0:60', options: 'rw', part: null };
  computer.mounts.push(nas);
  computer.remount(nas, 'rw');

  // Se dall'altra parte non c'è nessuno, chi la tocca aspetta per sempre.
  const touched: string[] = [];
  const calls = ['existsSync', 'statSync', 'lstatSync', 'readdirSync', 'openSync', 'realpathSync'] as const;
  const real = Object.fromEntries(calls.map((name) => [name, fs[name]]));
  t.after(() => {
    Object.assign(fs, real);
    syncBuiltinESMExports();
  });
  for (const name of calls) {
    const call = real[name] as (...args: unknown[]) => unknown;
    Object.assign(fs, { [name]: Object.assign((path: unknown, ...rest: unknown[]) => {
      if (String(path).includes('/mnt/nas/')) touched.push(`${name} ${String(path)}`);
      return call(path, ...rest);
    }, call) });
  }
  syncBuiltinESMExports();
  const { backup } = await mind.list();
  assert.deepEqual([backup!.elsewhere, touched], [true, []]);

  const own = computer.plug({ kernel: 'sdb', size: 2e12, serial: 'COPIE1', plugged: 5e6 }, [{ fstype: 'ext4', uuid: '33333333-3333-4333-8333-333333333333', label: 'Copie' }]);
  appendFileSync(computer.at('/etc/fstab'), 'UUID=33333333-3333-4333-8333-333333333333  /mnt/copie  ext4  defaults,nofail  0  2\n');
  computer.mount(own.parts[0]!, '/mnt/copie');
  mkdirSync(computer.at('/mnt/copie/mind'));
  symlinkSync(computer.at('/mnt/copie/mind'), computer.at('/var/copie'));
  copiesTo('/var/copie');
  assert.deepEqual((await mind.disk('COPIE1')).uses, ['backup']);
});
