import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { attach, mountUnit, pointFor } from '../src/storage/connect.ts';
import { remember } from '../src/storage/memory.ts';
import { sha256 } from './upload-help.ts';
import { linux, program } from './cli-linux.ts';

// deploy/install.sh e i dischi: quelli che rifiuta, quello esterno, quello delle copie. E Node.js, quando manca.

test('ciò che non va bene si rifiuta prima di toccare qualcosa', async (t) => {
  const pi = await linux(t);
  pi.mounts(['/', 'ext4', 'uuid-sistema', 'defaults'], ['/mnt/chiavetta', 'exfat', 'AA-BB', '-'], ['/mnt/rete', 'cifs', '-', '-'], ['/media/pi/win', 'fuseblk', 'CC', '-']);
  mkdirSync(pi.path('srv/foto/vecchie'), { recursive: true });
  mkdirSync(pi.path('mnt/scollegato'), { recursive: true });
  const refusals: [string, RegExp][] = [
    ['dati', /percorso completo/], ['/mnt/disco esterno', /percorso completo/], [`${pi.root}/mnt/../etc`, /percorso completo/], ['/', /percorso completo/],
    [pi.path('home/pi/nass'), /cartelle personali/], [pi.path('etc/nass'), /cartella del sistema/], [pi.path('opt/nass/dati'), /cartella del sistema/],
    [pi.path('mnt/chiavetta/nass'), /formato exfat[\s\S]*ext4/], [pi.path('media/pi/win/nass'), /formato fuseblk/], [pi.path('mnt/rete/nass'), /disco di rete/],
    [pi.path('mnt/scollegato/nass'), /nessun disco collegato/], [pi.path('srv/foto'), /c'è già dell'altro/],
  ];
  for (const [data, reason] of refusals) assert.match(await pi.install(1, ['--dati', data]), reason, data);
  assert.match(await pi.install(1, ['--copia', pi.path('srv/copia')]), /stesso disco/);
  assert.match(await pi.install(2, ['--dati']), /sudo bash install\.sh/);
  assert.match(await pi.install(2, ['--tutto']), /Non conosco «--tutto»/);
  pi.env = { FAKE_ARCH: 'armhf' };
  assert.match(await pi.install(1), /sistema a 64 bit/);
  pi.env = { FAKE_UID: '1000' };
  assert.match(await pi.install(1), /Serve sudo/);

  pi.env = {};
  assert.match(await pi.install(0, [], 'n\n'), /Non ho toccato nulla/);
  for (const path of ['opt', 'etc', 'usr', 'var']) assert.ok(!existsSync(pi.path(path)), path);
  assert.deepEqual([...pi.asked('apt-get'), ...pi.asked('useradd'), ...pi.asked('install')], []);
});

test('su un disco esterno il servizio lo aspetta, fstab si spiega, le copie vanno sul secondo disco; poi i file si spostano altrove', async (t) => {
  const pi = await linux(t);
  const system: Parameters<typeof pi.mounts>[0] = ['/', 'ext4', 'uuid-sistema', 'defaults'];
  // Un disco con il trattino nel nome, che si collega quando serve (x-systemd.automount): compare due volte.
  pi.mounts(system, ['/mnt/disco-dati', 'autofs', '-', '-'], ['/mnt/disco-dati', 'ext4', 'uuid-disco', '-'], ['/mnt/copia', 'exfat', 'uuid-copia', '-'], ['/mnt/nuovo', 'xfs', 'uuid-nuovo', 'defaults,nofail']);
  pi.env = { FAKE_UFW: 'active' };
  // È un portatile.
  mkdirSync(pi.path('sys/class/power_supply/BAT0'), { recursive: true });
  mkdirSync(pi.path('sys/power'));
  writeFileSync(pi.path('sys/power/state'), 'freeze mem disk\n');
  const [disk, copy, next] = [pi.path('mnt/disco-dati/nass'), pi.path('mnt/copia'), pi.path('mnt/nuovo/nass')];
  const said = await pi.install(0, ['--si', '--dati', disk, '--copia', copy]);
  assert.match(said, /Da fare: Il disco in .*\/mnt\/disco-dati deve ricollegarsi.*\n {2}UUID=uuid-disco .*\/mnt\/disco-dati {2}ext4 {2}defaults,noatime,errors=remount-ro,nofail,x-systemd\.device-timeout=30 {2}0 {2}2\n/);
  assert.match(said, /Da fare: Il firewall .* 8443\/tcp/);
  const [, awake] = /Da fare: Questo computer può addormentarsi.*\n {2}sudo (systemctl mask .*)\n/.exec(said)!;
  assert.equal((await pi.run('bash', ['-c', awake!])).code, 0);
  assert.ok(pi.read('etc/systemd/system/nass.service').includes(`\nReadWritePaths=-${disk}\n`));
  // Quale disco aspettare sta accanto ai servizi, scritto come lo scrive la pagina «Dischi»: dopo di lei non c'è nulla da cambiare, e viceversa.
  const waits = ['nass', 'nass-copia'].map((service) => pi.read(`etc/systemd/system/${service}.service.d/50-dischi.conf`));
  assert.match(waits[0]!, /^\[Unit\]\nWants=(\S+-mnt-disco\\x2ddati\.mount)\nAfter=\1\n\n\[Service\]\nReadWritePaths=-(\S+\/mnt\/disco-dati)\/nass\nEnvironment="NASS_RICOLLEGA=\2"\n$/m);
  assert.match(waits[1]!, /^\[Unit\]\nWants=(\S+-mnt-copia\.mount)\nAfter=\1\n$/m);
  // Questi dischi li collega /etc/fstab: se vengono strappati via, il loro posto si deve liberare.
  const units = await Promise.all(['mnt/disco-dati', 'mnt/copia'].map((point) => mountUnit(pi.computer, pi.path(point))));
  const loose = (): string[] => units.map((unit) => pi.read(`etc/systemd/system/${unit}.d/50-mind.conf`));
  const [first, second] = loose();
  assert.match(first!, /^\[Mount\]\nLazyUnmount=yes\n$/m);
  await attach(pi.computer, 'nass', [pi.path('mnt/disco-dati')], [disk]);
  await attach(pi.computer, 'nass-copia', [copy]);
  assert.deepEqual(['nass', 'nass-copia'].map((service) => pi.read(`etc/systemd/system/${service}.service.d/50-dischi.conf`)), waits);
  assert.deepEqual(loose(), [first, second]);
  assert.ok(pi.enabled('nass-copia.timer'));
  assert.ok(pi.read('etc/nass/nass.env').includes(`\nNASS_COPIA=${copy}\n`));
  await pi.nass(0, 'copia', copy);

  // Chi disinstalla tenendo i file, e poi reinstalla, ritrova anche la copia di ogni notte senza ripetere --copia.
  assert.match(await pi.install(0, ['--disinstalla'], 's\n\n'), /I file sono ancora in/);
  assert.ok(!pi.enabled('nass-copia.timer'));
  assert.deepEqual(readdirSync(pi.path('etc/systemd/system')), []);
  assert.match(await pi.install(0, ['--si']), /La copia di sicurezza, in /);
  assert.ok(pi.enabled('nass-copia.timer'));

  // Il disco non c'è: ci si ferma subito, senza spegnere nulla e senza creare un altro archivio.
  renameSync(disk, `${disk}-via`);
  assert.match(await pi.install(1), /Non trovo l'archivio .* il disco è collegato\?[\s\S]*sudo nass ripristina/);
  assert.match(await pi.install(1, ['--dati', next]), /Non trovo l'archivio in .*\/mnt\/disco-dati\/nass/);
  assert.ok(!existsSync(disk));
  renameSync(`${disk}-via`, disk);
  // Un disco che si collega quando serve, se manca, lascia solo la riga di systemd: non è un disco da formattare.
  const mounts = readFileSync(join(pi.fake, 'mounts'), 'utf8');
  writeFileSync(join(pi.fake, 'mounts'), mounts.replace(/^.*disco-dati ext4.*\n/m, ''));
  assert.match(await pi.install(1), /In .*\/mnt\/disco-dati\/nass non c'è nessun disco collegato\. Collegalo e ripeti:\n {2}sudo bash .*install\.sh\n/);
  writeFileSync(join(pi.fake, 'mounts'), mounts);

  // Cambiare disco: lo script dice come, e controlla che i file ci siano davvero.
  assert.match(await pi.install(1, ['--dati', next, '--copia', copy]), /systemctl stop nass\n.*cp -aT .*\/mnt\/disco-dati\/nass .*\/mnt\/nuovo\/nass\n {2}sudo bash .*install\.sh --dati \S+\/mnt\/nuovo\/nass --copia \S+\/mnt\/copia\n/);
  cpSync(disk, next, { recursive: true });
  assert.match(await pi.install(1, ['--dati', next]), /Il server è acceso/);
  await pi.stop();
  rmSync(next, { recursive: true });
  cpSync(disk, next, { recursive: true });
  const moved = await pi.install(0, ['--si', '--dati', next]);
  assert.match(moved, /Da fare: I file ora stanno in .*\/mnt\/nuovo\/nass\./);
  assert.ok(!moved.includes('/etc/fstab'), 'questo disco si ricollega già da solo');
  assert.ok(!moved.includes('addormentarsi'), 'e il computer non dorme più');
  assert.ok(pi.read('etc/nass/nass.env').includes(`\nNASS_DATA_DIR=${next}\n`));
  assert.match(await pi.nass(0, 'stato'), new RegExp(`Cartella dei dati +${next}`));
});

test('un\'installazione interrotta non obbliga a tenere la cartella scelta la prima volta, e ZFS non va in fstab', async (t) => {
  const pi = await linux(t);
  pi.mounts(['/', 'ext4', 'uuid-sistema', 'defaults'], ['/mnt/disco', 'ext4', 'uuid-disco', '-'], ['/mnt/tank', 'zfs', '-', '-']);
  mkdirSync(pi.path('etc/nass'), { recursive: true });
  writeFileSync(pi.path('etc/nass/nass.env'), `NASS_DATA_DIR=${pi.path('mnt/disco/nass')}\n`);
  const said = await pi.install(0, ['--si', '--dati', pi.path('mnt/tank/nass')]);
  assert.ok(!said.includes('/etc/fstab'), said);
  assert.ok(pi.read('etc/nass/nass.env').includes(`NASS_DATA_DIR=${pi.path('mnt/tank/nass')}\n`));
});

test('chi toglie Mind insieme ai file libera il loro disco; quello delle copie resta, e si dice dove sono anche i file di prima', async (t) => {
  const pi = await linux(t);
  const [uuid, other] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
  pi.mounts(['/', 'ext4', 'uuid-sistema', 'defaults'], [pointFor(uuid), 'ext4', uuid, '-'], [pointFor(other), 'ext4', other, '-']);
  const [data, copies, previous] = [`${pointFor(uuid)}/nass`, `${pointFor(other)}/copia-mind`, '/srv/di-prima'].map(pi.path) as [string, string, string];
  await pi.install(0, ['--si', '--dati', data, '--copia', copies]);
  // Come li collega la pagina «Dischi».
  const units = pi.path('etc/systemd/system');
  const files = ['mnt-mind\\x2d11111111.mount', `dev-disk-by\\x2duuid-${uuid.replaceAll('-', '\\x2d')}.device.d/50-mind.conf`, `systemd-fsck@dev-disk-by\\x2duuid-${uuid.replaceAll('-', '\\x2d')}.service.d/50-mind.conf`, 'mnt-mind\\x2d22222222.mount'];
  for (const name of files) {
    mkdirSync(join(units, name, '..'), { recursive: true });
    writeFileSync(join(units, name), `[Mount]\nWhere=${pointFor(other)}\n`);
  }
  mkdirSync(previous, { recursive: true });
  const disk = { name: 'SSD', kind: 'disk', size: 1e12, managed: true, state: '{}' } as const;
  remember(pi.computer, { archive: { ...disk, uuid, point: pi.path(pointFor(uuid)), folder: data, last_seen_at: null }, previous: { ...disk, uuid: null, point: '/', folder: previous, bytes: 5, moved_at: 1, complete: true, job: 'lavoro' } });
  const bye = await pi.install(0, ['--disinstalla'], `s\n${data}\n`);
  assert.match(bye, /Ho eliminato anche i file/);
  assert.ok(bye.includes(`sudo rm -r ${previous}\n`) && bye.includes(`In ${copies} c'è ancora la copia di sicurezza.`), bye);
  assert.match(bye, /Il disco in \/mnt\/mind-22222222 resta collegato.*\n {2}sudo systemctl disable --now 'mnt-mind\\x2d22222222\.mount' && sudo rm '\S+'\n/);
  assert.ok(!bye.includes('mind-11111111 resta collegato'), bye);
  assert.deepEqual(readdirSync(units), ['mnt-mind\\x2d22222222.mount']);
  for (const path of ['var/lib/nass-dischi', 'etc/nass', 'opt/nass']) assert.ok(!existsSync(pi.path(path)), path);
  assert.ok(!existsSync(pi.path(pointFor(uuid))), 'nemmeno la cartella in cui si collegava');
});

test('se Node.js manca si scarica da nodejs.org, e si usa solo se l\'impronta è giusta', async (t) => {
  const pi = await linux(t);
  // Quello del sistema è vecchio, o non sa fare Argon2.
  const good = readFileSync(join(pi.fake, 'bin/node'), 'utf8');
  program(join(pi.fake, 'bin/node'), '#!/bin/bash\n[ "$1" = --version ] && echo v20.1.0\nexit 1\n');
  // Ci si ferma subito dopo Node: il resto è già provato.
  pi.breaks('useradd');
  assert.match(await pi.install(1), /serve Internet/);
  // Quello di snap funziona per chi installa, ma non per il servizio.
  program(pi.path('usr/bin/snap'), good);
  rmSync(join(pi.fake, 'bin/node'));
  symlinkSync(pi.path('usr/bin/snap'), join(pi.fake, 'bin/node'));
  assert.match(await pi.install(1), /serve Internet/);

  const name = `node-${process.version}-linux-arm64`;
  const archive = join(pi.fake, `${name}.tar.gz`);
  program(join(pi.fake, 'pacco', name, 'bin/node'), good);
  assert.equal(spawnSync('tar', ['czf', archive, '-C', join(pi.fake, 'pacco'), name]).status, 0);
  const sums = (hash: string): void => writeFileSync(join(pi.fake, 'SHASUMS256.txt'), `${'0'.repeat(64)}  node-${process.version}-linux-x64.tar.gz\n${hash}  ${name}.tar.gz\n${'1'.repeat(64)}  ${name}.tar.xz\n`);
  sums('f'.repeat(64));
  assert.match(await pi.install(1), /non è quello pubblicato/);
  assert.ok(!existsSync(pi.path('opt/nass/node')) && !existsSync(pi.path('opt/nass/node.nuovo')));

  // Lo spazio finisce mentre lo si scarica: ciò che è arrivato si butta, o a mancare sarebbe proprio quello spazio.
  const heal = pi.replaces('curl', '[ "$1" != -fSL ] || { echo mezzo >"$4"; echo "curl: (23) Failure writing output to destination" >&2; exit 23; }; vero "$@"');
  assert.match(await pi.install(23), /curl: \(23\)/);
  assert.ok(!existsSync(pi.path('opt/nass/node.nuovo')));
  heal();

  sums(sha256(readFileSync(archive)));
  assert.match(await pi.install(1), new RegExp(`Scarico la ${process.version}`));
  assert.equal((await pi.run(pi.path('opt/nass/node/bin/node'), ['--version'])).out.trim(), process.version);
  assert.match(await pi.install(1), /C'è già l'ultima versione/);
  // Senza rete basta quello che c'è.
  rmSync(join(pi.fake, 'SHASUMS256.txt'));
  assert.match(await pi.install(1), /tengo quello che c'è/);
});
