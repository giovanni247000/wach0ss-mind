import { strict as assert } from 'node:assert';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { covering, diskBehind, disks, fleeting, mountOf, nearest, parseMounts, unfit, unplugged, type Mount } from '../src/disks.ts';
import { temp } from './cli-help.ts';

/** Come lo scrive un Raspberry con due dischi USB, uno condiviso in rete e uno con uno spazio nel nome. */
const MOUNTINFO = `22 27 0:21 / /sys rw,nosuid,nodev,noexec,relatime shared:7 - sysfs sysfs rw
27 1 179:2 / / rw,noatime shared:1 - ext4 /dev/mmcblk0p2 rw
25 27 0:23 / /run rw,nosuid,nodev shared:11 - tmpfs tmpfs rw,size=786432k,mode=755
41 27 8:1 / /mnt/disco rw,noatime shared:22 - ext4 /dev/sda1 rw
43 27 8:17 / /media/pi/CHIAVETTA\\040BLU rw,nosuid,nodev,relatime shared:24 - exfat /dev/sdb1 rw,uid=1000
44 27 0:52 / /mnt/rete rw,relatime shared:25 - cifs //nas.local/copie rw,vers=3.1.1
45 27 0:53 / /srv/pool rw - zfs vasca/dati rw
46 45 0:54 /nass /srv/pool/nass rw master:3 - btrfs /dev/sdc1 rw,subvol=/nass
`;
const all = parseMounts(MOUNTINFO);
const on = (path: string): Mount | null => covering(path, all);

test('di ogni cartella si sa su quale disco sta', () => {
  assert.equal(all.length, 8);
  assert.deepEqual(on('/mnt/disco/nass'), { point: '/mnt/disco', type: 'ext4', source: '/dev/sda1', device: '8:1', isReadOnly: false });
  assert.equal(on('/mnt/disco')!.source, '/dev/sda1');
  assert.equal(on('/mnt/discoteca')!.point, '/', 'un nome che comincia uguale non basta');
  assert.equal(on('/media/pi/CHIAVETTA BLU/copia')!.type, 'exfat', 'gli spazi sono scritti in ottale');
  assert.equal(on('/srv/pool/nass/objects')!.source, '/dev/sdc1', 'vale il più vicino, non il primo');
  assert.equal(on('/var/lib/nass')!.source, '/dev/mmcblk0p2');
  assert.equal(covering('/x', []), null);
  // Un disco collegato sopra un altro lo nasconde.
  assert.equal(covering('/mnt/disco/x', [...all, { point: '/mnt/disco', type: 'xfs', source: '/dev/sdz1', device: '9:9', isReadOnly: false }])!.type, 'xfs');
});

test('un disco che ha dato un errore si può solo leggere, e si vede', () => {
  const one = (point: string, disk: string): boolean => parseMounts(`41 27 8:1 / /mnt/disco ${point} shared:22 - ext4 /dev/sda1 ${disk}\n`)[0]!.isReadOnly;
  assert.equal(one('rw,noatime', 'rw,errors=remount-ro'), false);
  assert.equal(one('ro,noatime', 'rw,errors=remount-ro'), false, 'chiuso solo per questo servizio');
  assert.equal(one('rw,noatime', 'ro,errors=remount-ro'), true);
  assert.equal(one('rw,noatime', 'rw,emergency_ro'), true, 'come lo dice Linux dalla versione 6.15');
});

test('una cartella senza il suo disco si riconosce, e non ci si scrive', () => {
  const look = (path: string): string | null => unplugged(path, on(path));
  assert.equal(look('/mnt/disco/nass'), null);
  assert.equal(look('/media/pi/CHIAVETTA BLU'), null);
  assert.equal(look('/mnt/rete/copia'), null);
  assert.equal(look('/var/lib/nass'), null, 'il disco di sistema va bene, se lo si sceglie apposta');
  assert.match(look('/mnt/copia')!, /In \/mnt\/copia non c'è nessun disco collegato/);
  assert.match(look('/mnt/copia/nass')!, /nessun disco/);
  assert.match(look('/media/pi/ALTRA')!, /nessun disco/);
  assert.match(look('/run/media/ada/DISCO')!, /nessun disco/, 'qui la cartella sopra sta in memoria');
  assert.equal(unplugged('/mnt/copia', null), null, 'dove non si può sapere non si inventa');
});

test('per i dati servono dischi che reggono un\'interruzione di corrente', () => {
  const look = (type: string): string | null => unfit('/mnt/x', { point: '/mnt/x', type, source: '/dev/sda1', device: '8:1', isReadOnly: false });
  for (const type of ['ext4', 'ext3', 'btrfs', 'xfs', 'zfs', 'f2fs', 'overlay', 'tmpfs']) assert.equal(look(type), null, type);
  assert.match(look('vfat')!, /formato FAT:/);
  assert.match(look('exfat')!, /formato exFAT:.*ext4/);
  for (const type of ['ntfs', 'ntfs3']) assert.match(look(type)!, /formato NTFS:/);
  assert.match(look('fuseblk')!, /NTFS o exFAT/);
  for (const type of ['cifs', 'nfs4', 'fuse.sshfs', '9p']) assert.match(look(type)!, /disco di rete/);
  assert.equal(unfit('/x', null), null);
});

test('si avvisa se ciò che si scrive non dura', () => {
  const look = (type: string): string | null => fleeting('/dati', { point: '/', type, source: type, device: '0:1', isReadOnly: false });
  assert.match(look('overlay')!, /contenitore.*volume/);
  assert.match(look('tmpfs')!, /prossimo riavvio/);
  assert.equal(look('ext4'), null);
  assert.equal(fleeting('/dati', null), null);
});

test('due partizioni dello stesso disco non sono due dischi', () => {
  // Una /sys in miniatura: ogni disco è una cartella con dentro le sue partizioni, e `class/block` e `dev/block` ci puntano.
  const sys = temp();
  const make = (path: string, number: string, options: { isPartition?: boolean; over?: string[] } = {}): void => {
    const dir = join(sys, 'devices', path);
    mkdirSync(dir, { recursive: true });
    if (options.isPartition) writeFileSync(join(dir, 'partition'), '1\n');
    mkdirSync(join(dir, 'slaves'), { recursive: true });
    for (const below of options.over ?? []) symlinkSync(join(sys, 'devices', below), join(dir, 'slaves', below.split('/').at(-1)!));
    for (const [folder, name] of [['class/block', path.split('/').at(-1)!], ['dev/block', number]] as const) {
      mkdirSync(join(sys, folder), { recursive: true });
      symlinkSync(dir, join(sys, folder, name));
    }
  };
  make('mmc/mmcblk0', '179:0');
  make('mmc/mmcblk0/mmcblk0p2', '179:2', { isPartition: true });
  make('usb1/sda', '8:0');
  make('usb1/sda/sda1', '8:1', { isPartition: true });
  make('usb1/sda/sda2', '8:2', { isPartition: true });
  make('usb2/sdb', '8:16');
  make('usb2/sdb/sdb1', '8:17', { isPartition: true });
  make('virtual/dm-0', '254:0', { over: ['usb1/sda/sda2'] });
  make('virtual/dm-1', '254:1', { over: ['virtual/dm-0'] });
  const behind = (source: string, device: string, type = 'ext4'): string => diskBehind({ point: '/x', type, source, device, isReadOnly: false }, sys);
  const sda = behind('/dev/sda1', '8:1');
  assert.ok(sda.endsWith('usb1/sda'), sda);
  assert.equal(behind('/dev/sda2', '8:2'), sda);
  assert.equal(behind('/dev/dm-0', '254:0'), sda, 'un volume cifrato');
  assert.equal(behind('/dev/mapper/vg-dati', '254:1'), sda, 'LVM dentro un volume cifrato, trovato dal numero');
  assert.equal(behind('/dev/sda1', '0:54', 'btrfs'), sda, 'btrfs ha un numero suo, e vale il nome');
  assert.notEqual(behind('/dev/sdb1', '8:17'), sda);
  assert.ok(behind('/dev/root', '179:2').endsWith('mmc/mmcblk0'), 'su certi sistemi il disco di avvio si chiama così');
  assert.equal(behind('//nas.local/copie', '0:52', 'cifs'), '//nas.local/copie');
  assert.equal(behind('vasca/dati', '0:53', 'zfs'), behind('vasca/copie', '0:60', 'zfs'));
});

test('di una cartella che non esiste ancora conta la prima che c\'è', () => {
  const dir = temp();
  mkdirSync(join(dir, 'vera'));
  symlinkSync(join(dir, 'vera'), join(dir, 'collegamento'));
  writeFileSync(join(dir, 'file'), '');
  assert.equal(nearest(join(dir, 'collegamento/a/b/c')), join(dir, 'vera'));
  assert.equal(nearest(join(dir, 'file/a')), join(dir, 'file'));
  assert.equal(nearest('/non/esiste/di/sicuro'), '/');
  assert.equal(disks.same(dir, join(dir, 'altra/cartella')), true);
  assert.equal(mountOf(dir)?.type ?? null, process.platform === 'linux' ? mountOf(dirname(dir))!.type : null);
});
