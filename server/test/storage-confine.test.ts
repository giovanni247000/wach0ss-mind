import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { createArchive } from '../src/app.ts';
import { objectPath } from '../src/backup.ts';
import { copyArchive } from '../src/copy.ts';
import { newId } from '../src/core/ids.ts';
import { identifier } from '../src/storage/hands.ts';
import { Helper } from '../src/storage/helper.ts';
import { readEnv, writeEnv } from '../src/storage/memory.ts';
import type { Disk, MindData } from '../src/storage/protocol.ts';
import { desk, HELD, refuses, settled } from './storage-desk.ts';
import { fakeComputer, fill, type FakeComputer, type FakeDisk } from './storage-help.ts';

// L'aiutante ha i permessi di root, e legge dischi che ha preparato chissà chi. Ciò che ci trova non deve arrivare da nessuna parte dove conta, né fermarlo; e
// ciò che chi amministra legge prima di cancellare un disco deve essere vero.

const NOTHING = { files: 0, bytes: 0, others: 0 };
const PART = { fstype: 'ext4', uuid: '22222222-2222-4222-8222-222222222222', label: 'altro' };

/** Un disco con questi file, visto dalla pagina. */
async function seen(t: TestContext, files: Record<string, string>, { part = PART, folders = [], size = 1e12, taken }: { part?: { fstype: string; uuid: string }; folders?: string[]; size?: number; taken?: number } = {}): Promise<Disk> {
  const computer = await fakeComputer(t);
  // Collegato da ore: per cancellarlo va prima staccato e riattaccato, a meno che non sia vuoto.
  const { parts: [only] } = computer.plug({ kernel: 'sda', size, plugged: 1e6 }, [{ ...part, ...(taken && { taken }) }]);
  for (const folder of folders) mkdirSync(join(only!.store, folder), { recursive: true });
  fill(only!.store, files);
  return (await settled(new Helper(computer, async () => null))).disks[1]!;
}
const summary = ({ contents, can }: Disk): unknown[] => [contents!.state, contents!.names, contents!.more, can.erase.ok || can.erase.code, can.look.ok];

test('ciò che è nascosto, o si è salvato riparando il disco, si vede prima di cancellare', async (t) => {
  const NTFS = { fstype: 'ntfs', uuid: '0123456789ABCDEF' };
  assert.deepEqual(summary(await seen(t, { 'FOUND.000/FILE0000.CHK': 'x', 'System Volume Information/a': 'x' }, { part: NTFS })), ['files', ['FOUND.000'], 0, 'replug', true]);
  assert.deepEqual(summary(await seen(t, { 'lost+found/#1234/IMG_1.jpg': 'x' })), ['files', ['lost+found'], 0, 'replug', true]);
  assert.deepEqual(summary(await seen(t, { '.archivio/2019/IMG_1.jpg': 'x' }, { folders: ['lost+found'] })), ['files', ['.archivio'], 0, 'replug', true]);
  // Ciò che ci mettono i sistemi non è di nessuno.
  assert.deepEqual(summary(await seen(t, { '.DS_Store': 'x', 'System Volume Information/WPSettings.dat': 'x', '.Spotlight-V100/a': 'x' }, { folders: ['lost+found', '.Trashes'] })), ['empty', [], 0, true, false]);
  // Pieno, ma non si vede di che cosa.
  const full = await seen(t, {}, { taken: 400e9 });
  assert.deepEqual([full.contents!.state, full.contents!.why, full.can.erase.ok], ['unreadable', 'unknown', false]);
});

test('una radice con migliaia di file si racconta in due parole', async (t) => {
  const { contents } = await seen(t, Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`IMG_${i}.jpg`, ''])));
  assert.deepEqual([contents!.state, contents!.names.length, contents!.names.length + contents!.more], ['files', 3, 3000]);
});

test('un disco che non si è aperto si riguarda dopo un minuto, e intanto degli altri si sa tutto', async (t) => {
  const computer = await fakeComputer(t);
  computer.plug({ kernel: 'sda', size: 64e9, serial: 'LENTO1' }, [{ fstype: 'exfat', uuid: 'ABCD-1234' }]);
  computer.plug({ kernel: 'sdb', size: 1e12, serial: 'SANO01' }, [{ fstype: 'exfat', uuid: 'ABCD-5678' }]);
  const { run } = computer;
  let giveUp = (): void => {};
  let tries = 0;
  // Uno che si sta rompendo può metterci minuti, e poi si rinuncia.
  computer.run = async (program, args, options) => {
    if (program === 'systemd-mount' && args.includes('/dev/sda1') && ++tries === 1) {
      await new Promise<void>((resolve) => (giveUp = resolve));
      return { code: 1, out: '', err: 'Input/output error' };
    }
    return run.call(computer, program, args, options);
  };
  const helper = new Helper(computer, async () => null, 50);
  const both = async (): Promise<unknown[]> => ['LENTO1', 'SANO01'].map((serial) => found.find((disk) => disk.serial === serial)!.contents).map((contents) => [contents!.state, contents!.why]);
  let { disks: found } = await settled(helper);
  assert.deepEqual(await both(), [['unreadable', 'broken'], ['empty', null]]);
  giveUp();
  found = (await settled(helper)).disks;
  assert.deepEqual([(await both())[0], tries], [['unreadable', 'broken'], 1], 'non a ogni richiesta');
  computer.shift += 61_000;
  found = (await settled(helper)).disks;
  assert.deepEqual([(await both())[0], tries], [['empty', null], 2]);
});

test('il programma che mancava si può aggiungere senza staccare il disco', async (t) => {
  const computer = await fakeComputer(t);
  writeFileSync(computer.at('/proc/filesystems'), '\text4\n\tvfat\n');
  const disk = computer.plug({ kernel: 'sda', size: 1e12 }, [{ fstype: 'ntfs', uuid: '0123456789ABCDEF' }]);
  fill(disk.parts[0]!.store, { 'uno.jpg': 'x' });
  const helper = new Helper(computer, async () => null);
  const contents = async (): Promise<unknown[]> => (({ state, why, names }) => [state, why, names])((await settled(helper)).disks[1]!.contents!);
  assert.deepEqual(await contents(), ['unreadable', 'program', []]);
  fill(computer.at('/usr/sbin'), { 'mount.ntfs-3g': '' });
  computer.shift += 61_000;
  assert.deepEqual(await contents(), ['files', null, ['uno.jpg']]);
});

// ---------------------------------------------------------------- Di chi è un archivio

/** Un disco con l'archivio di un altro Mind, a cui si cambia qualcosa. */
async function foreign(t: TestContext, change: (db: DatabaseSync) => void): Promise<{ computer: FakeComputer; disk: FakeDisk; path: string; look: (patience?: number) => Promise<{ mind: MindData; can: Disk['can'] }> }> {
  const computer = await fakeComputer(t);
  const disk = computer.plug({ kernel: 'sda', size: 1e12 }, [PART]);
  const folder = join(disk.parts[0]!.store, 'nass');
  createArchive(computer.config(folder));
  const path = join(folder, 'nass.db');
  const db = new DatabaseSync(path);
  change(db);
  db.close();
  return {
    computer, disk, path,
    async look(patience) {
      const { contents, can } = (await settled(new Helper(computer, identifier(computer, patience)), NOTHING)).disks[1]!;
      return { mind: contents!.mind!, can };
    },
  };
}
const put = (db: DatabaseSync, key: string, value: string): unknown => db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
const leftovers = (): string[] => readdirSync('/var/tmp').filter((name) => /^mind-[0-9a-f-]{36}$/.test(name));

test('di un archivio trovato su un disco si crede solo ciò che può essere vero', async (t) => {
  const good = await foreign(t, (db) => put(db, 'server_name', `Casa\n${'x'.repeat(5000)}`));
  const { mind, can } = await good.look();
  assert.deepEqual([mind.what, mind.server_name.length, /\p{Cc}/u.test(mind.server_name), can.adopt], ['archive', 80, false, { ok: true }]);

  // Il nome del server finisce in nass.env, che leggono programmi di root: un a capo aggiungerebbe una riga scelta da chi ha preparato il disco.
  const bad = await foreign(t, (db) => put(db, 'server_id', 'altro\nRIGA_IN_PIU=1'));
  const { mind: other, can: verdict } = await bad.look();
  assert.deepEqual([other.what, other.server_id, verdict.adopt], ['archive', '', { ok: false, code: 'unreadable' }]);
  assert.throws(() => writeEnv(bad.computer, { NASS_SERVER_ID: 'altro\nRIGA_IN_PIU=1' }));
  assert.deepEqual(Object.keys(readEnv(bad.computer)), ['NASS_DATA_DIR', 'NASS_SERVER_ID', 'NASS_COPIA']);
});

test('riconoscere un archivio non dura per sempre, e non lascia copie in giro', async (t) => {
  const before = leftovers();
  // Una domanda che non finisce mai: contare i file di questo archivio.
  const endless = await foreign(t, (db) => db.exec('DROP TABLE files; CREATE VIEW files AS WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT x AS id FROM c'));
  assert.deepEqual((await endless.look(1500)).can.adopt, { ok: false, code: 'unreadable' });
  // Il suo diario non finisce mai nemmeno lui: 100 GB, tutti vuoti.
  const huge = await foreign(t, () => {});
  writeFileSync(`${huge.path}-wal`, '');
  truncateSync(`${huge.path}-wal`, 100e9);
  assert.deepEqual((await huge.look()).can.adopt, { ok: false, code: 'unreadable' });
  assert.deepEqual(leftovers().filter((name) => !before.includes(name)), []);
});

test('le ultime cose di un archivio staccato mentre il server lavorava stanno nel suo diario', async (t) => {
  const { computer, path } = await foreign(t, () => {});
  const id = newId();
  const live = new DatabaseSync(path);
  live.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0');
  put(live, 'server_id', id);
  const [database, log] = [openSync(path, 'r'), openSync(`${path}-wal`, 'r')];
  assert.equal((await identifier(computer)(database, null))?.server_id === id, false, 'senza il diario non si saprebbe');
  assert.equal((await identifier(computer)(database, log))?.server_id, id);
  live.close();
});

// ---------------------------------------------------------------- Ciò che è di tutti, e ciò che è privato

test('nella copia di sicurezza di un altro Mind i file privati non si aprono, nemmeno scritti in un altro modo', async (t) => {
  const computer = await fakeComputer(t);
  const disk = computer.plug({ kernel: 'sda', size: 1e12 }, [{ fstype: 'exfat', uuid: 'ABCD-1234' }]);
  const object = newId();
  const secret = `copia-mind/objects/${object.slice(-2)}/${object}`;
  fill(disk.parts[0]!.store, { 'copia-mind/copia.json': JSON.stringify({ server_id: newId() }), 'copia-mind/nass.db': 'x', 'copia-mind/tls/key.pem': 'la chiave', [secret]: 'privato', 'copia-mind/appunti.txt': 'miei', 'altro/OBJECTS/uno.txt': 'miei' });
  const helper = new Helper(computer, async () => null);
  const part = (await settled(helper)).disks[1]!.parts[0]!.id;
  const read = async (path: string): Promise<string> => (await helper.answer({ op: 'read', part, path: path.split('/'), offset: 0, length: 100 })).bytes!.toString();
  const list = (path: string): Promise<unknown> => helper.answer({ op: 'folder', part, path: path.split('/') });
  // exFAT non distingue le maiuscole, come il disco di un Mac: «OBJECTS» apre «objects».
  for (const path of [secret, secret.replace('objects', 'OBJECTS'), secret.replace('copia-mind', 'COPIA-MIND').replace('objects', 'Objects'), 'copia-mind/nass.db', 'copia-mind/NASS.DB', 'copia-mind/TLS/key.pem']) {
    await assert.rejects(read(path), refuses('gone'), path);
    await assert.rejects(list(dirname(path) === 'copia-mind' ? path : dirname(path)), refuses('gone'), path);
  }
  assert.deepEqual([await read('copia-mind/appunti.txt'), await read('altro/OBJECTS/uno.txt')], ['miei', 'miei']);
});

test('il nome di un contenuto non è un percorso', async (t) => {
  assert.throws(() => objectPath('/dati', '../../../etc/shadow'));
  // Il database lo scrive il server, che parla con tutta la rete; la copia della notte gira come root.
  const mind = await desk(t);
  const { computer } = mind;
  const outside = computer.at('/etc/riservato');
  writeFileSync(outside, 'di root');
  computer.nass.ctx.db.run('UPDATE files SET object = ? WHERE name = ?', '../../../../etc/riservato', 'a.txt');
  const copies = computer.at('/mnt/copie');
  mkdirSync(copies);
  await assert.rejects(copyArchive(computer.nass.dir, copies));
  const { finished_at } = JSON.parse(readFileSync(join(copies, 'copia.json'), 'utf8')) as { finished_at: number | null };
  assert.deepEqual([readFileSync(outside, 'utf8'), finished_at, readdirSync(copies).includes('riservato')], ['di root', null, false]);
});

test('sul disco delle copie i collegamenti non si seguono', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  const id = computer.env()['NASS_SERVER_ID'];
  const outside = computer.at('/etc/altri');
  const target = join(outside, 'importante');
  /** Una cartella che si dichiara la copia di questo Mind: il suo nome lo sa chiunque sia nella rete di casa. */
  const prepare = (link: string, to: string): string => {
    rmSync(outside, { recursive: true, force: true });
    fill(outside, { importante: 'di qualcun altro' });
    const folder = mkdtempSync(join(tmpdir(), 'nass-copie-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    fill(folder, { 'copia.json': JSON.stringify({ server_id: id, finished_at: 1, files: 0 }) });
    mkdirSync(dirname(join(folder, link)), { recursive: true });
    symlinkSync(to, join(folder, link));
    return folder;
  };
  for (const link of ['objects', 'tls', 'objects/00']) {
    await assert.rejects(copyArchive(computer.nass.dir, prepare(link, outside)), /collegamento/, link);
    assert.deepEqual(readdirSync(outside), ['importante'], link);
  }
  for (const link of ['copia.json.tmp', 'tls/key.pem.tmp']) {
    const folder = prepare(link, target);
    await copyArchive(computer.nass.dir, folder);
    assert.equal(readFileSync(target, 'utf8'), 'di qualcun altro', link);
    assert.ok(statSync(join(folder, 'nass.db')).size > 0);
  }
});

// ---------------------------------------------------------------- La scheda che accende il computer

test('la scheda da cui un Raspberry si accende non si cancella, anche se il sistema sta su un SSD', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  const line = 'console=tty1 root=PARTUUID=9e9e9e9e-02 rootfstype=ext4 fsck.repair=yes rootwait';
  writeFileSync(computer.at('/proc/cmdline'), `${line}\n`);
  const card = (kernel: string, partuuid: string): Partial<FakeDisk>[] => [{ kernel, size: 32e9, vendor: 'Generic', model: 'STORAGE', serial: kernel.toUpperCase() + '00' }, { partuuid } as object];
  const [reader, { partuuid }] = card('sdc', 'cccccccc-02') as [FakeDisk, { partuuid: string }];
  const boot = computer.plug(reader, [{ fstype: 'vfat', uuid: 'CCCC-0001', label: 'bootfs', size: 512e6 }, { fstype: 'ext4', uuid: '44444444-4444-4444-8444-444444444444', label: 'rootfs', size: 31e9, partuuid }]);
  fill(boot.parts[0]!.store, { 'cmdline.txt': line, 'config.txt': '', 'kernel8.img': 'x' });
  fill(boot.parts[1]!.store, { 'etc/fstab': '', 'usr/bin/a': '', 'var/log/a': '' });
  const { uses, can } = await mind.disk('SDC00');
  assert.deepEqual([uses, can.erase, can.eject, can.archive], [['system'], { ok: false, code: 'system' }, { ok: false, code: 'system' }, { ok: false, code: 'system' }]);

  // Questa invece dice di partire dalla sua stessa parte: è la scheda di prima, da cui si è fatta la copia sull'SSD.
  const old = computer.plug({ ...reader, kernel: 'sdd', serial: 'VECCHIA' }, [{ fstype: 'vfat', uuid: 'DDDD-0001', label: 'bootfs', size: 512e6 }, { fstype: 'ext4', uuid: '77777777-7777-4777-8777-777777777777', label: 'rootfs', size: 31e9, partuuid: '9e9e9e9e-02' }]);
  fill(old.parts[0]!.store, { 'cmdline.txt': line, 'config.txt': '' });
  assert.deepEqual((await mind.disk('ECCHIA')).uses, []);
});
