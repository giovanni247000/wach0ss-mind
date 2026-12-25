import { strict as assert } from 'node:assert';
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { COPY_STATE, CopyReport } from '../src/copy-state.ts';
import { mountUnit } from '../src/storage/connect.ts';
import { linux } from './cli-linux.ts';

// Quando torna il disco delle copie se ne fa subito una: ritorno.sh, che systemd avvia per ogni disco che si collega.

const HOUR = 3600;

test('la copia riparte quando torna il suo disco, e solo se serve', async (t) => {
  const pi = await linux(t);
  const system: Parameters<typeof pi.mounts>[0] = ['/', 'ext4', 'uuid-sistema', 'defaults'];
  pi.mounts(system, ['/mnt/copia', 'ext4', 'uuid-copia', 'defaults,nofail']);
  const plug = (path: string): void => (mkdirSync(dirname(pi.path(path)), { recursive: true }), writeFileSync(pi.path(path), ''));
  plug('dev/disk/by-uuid/uuid-copia');
  plug('dev/uuid-copia');
  await pi.install(0, ['--copia', pi.path('mnt/copia/mind')]);
  assert.match(pi.read('etc/udev/rules.d/91-nass-copia.rules'), /^ACTION=="add", SUBSYSTEM=="block", .*nass-copia-ritorno\.service"$/m);
  const script = pi.path('opt/nass/deploy/ritorno.sh');
  assert.match(pi.read('etc/systemd/system/nass-copia-ritorno.service'), new RegExp(`^ExecStart=${script}$`, 'm'));

  // Come la avvia systemd: con la configurazione di Mind.
  pi.env = Object.fromEntries(pi.read('etc/nass/nass.env').split('\n').filter((line) => /^[A-Z]/.test(line)).map((line) => line.split(/=(.*)/).slice(0, 2)));
  const returns = async (...args: string[]): Promise<string[]> => {
    writeFileSync(join(pi.fake, 'log'), '');
    const { code, err } = await pi.run(script, args);
    assert.deepEqual([code, err], [0, '']);
    return [...pi.asked('umount'), ...pi.asked('systemctl start')];
  };
  const START = 'systemctl start --no-block nass-copia.service';
  // Non ne è mai stata fatta una.
  assert.deepEqual(await returns(), [START]);

  // In questo computer un secondo disco non c'è: com'è andata lo racconta comunque chi lo fa davvero.
  const report = new CopyReport(pi.path('var/lib/nass'));
  report.begin();
  report.end({ code: 'unplugged' });
  assert.deepEqual(await returns(), [START], 'l\'ultima non è riuscita');
  report.begin();
  report.end(null);
  assert.deepEqual(await returns(), [], 'è di adesso');
  const past = Date.now() / 1000 - 2 * HOUR;
  utimesSync(pi.path(join('var/lib/nass', COPY_STATE)), past, past);
  assert.deepEqual(await returns(), [START]);

  // Il disco che si è collegato è un altro.
  rmSync(pi.path('dev/disk/by-uuid/uuid-copia'));
  assert.deepEqual(await returns(), []);
  // È tornato quello delle copie, ma strappato via mentre lo si usava aveva un altro nome, ed è ancora in mezzo.
  plug('dev/disk/by-uuid/uuid-copia');
  rmSync(pi.path('dev/uuid-copia'));
  assert.deepEqual(await returns(), [`umount --lazy ${pi.path('mnt/copia')}`, START]);
  assert.deepEqual(await returns(), [START], 'il posto adesso è libero');
  // Con x-systemd.automount resta sempre la riga di systemd, che non è un disco.
  pi.mounts(system, ['/mnt/copia', 'autofs', '-', '-'], ['/mnt/copia', '-', 'uuid-copia', 'defaults,nofail,x-systemd.automount']);
  assert.deepEqual(await returns(), [START]);

  // Il disco è lì, ma il sistema se n'è dimenticato mentre lo controllava: prima glielo si fa guardare di nuovo.
  pi.mounts(system, ['/mnt/copia', '-', 'uuid-copia', 'defaults,nofail']);
  const device = 'dev/disk/by-uuid/uuid-copia';
  pi.forgets(device, ['sda1'], { sda: 'ID_PART_TABLE_TYPE=gpt', sda2: 'ID_PART_TABLE_TYPE=gpt\nID_FS_TYPE=exfat', sdb: 'ID_FS_TYPE=ext4' });
  assert.deepEqual(await returns(), [START]);
  assert.deepEqual(await returns(), [START], 'e adesso c\'è');

  // Una copia che comincia da sola, di notte, fa lo stesso: ma il disco lo collega lei, e non ne fa partire un'altra.
  assert.match(pi.read('etc/systemd/system/nass-copia.service'), new RegExp(`^ExecStartPre=-\\+${script} prima$`, 'm'));
  const mount = `systemctl start ${await mountUnit(pi.computer, pi.path('mnt/copia'))}`;
  rmSync(pi.path(device));
  assert.deepEqual(await returns('prima'), [mount]);
  assert.deepEqual(await returns('prima'), [], 'il sistema lo vede, e per collegarlo systemd ha già fatto ciò che poteva');
  plug('dev/uuid-copia');
  pi.mounts(system, ['/mnt/copia', 'ext4', 'uuid-copia', 'defaults,nofail']);
  assert.deepEqual(await returns('prima'), []);
  // Quello di prima è ancora in mezzo.
  rmSync(pi.path('dev/uuid-copia'));
  assert.deepEqual(await returns('prima'), [`umount --lazy ${pi.path('mnt/copia')}`, mount]);
  // Non c'è: lo dirà la copia.
  for (const path of [device, 'sys/class/block/sda1/partition']) rmSync(pi.path(path));
  assert.deepEqual([await returns(), await returns('prima')], [[], []]);

  // Chi non vuole più le copie di ogni notte, e chi non le ha mai volute.
  plug('dev/disk/by-uuid/uuid-copia');
  await pi.run('systemctl', ['disable', '--now', 'nass-copia.timer']);
  assert.deepEqual(await returns(), []);
  rmSync(pi.path(device));
  plug('sys/class/block/sda1/partition');
  assert.deepEqual(await returns('prima'), [mount], 'ma una la può sempre chiedere');
  await pi.run('systemctl', ['enable', '--now', 'nass-copia.timer']);
  pi.env = { ...pi.env, NASS_COPIA: '' };
  assert.deepEqual([await returns(), await returns('prima')], [[], []]);
});
