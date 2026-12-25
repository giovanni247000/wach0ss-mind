import { strict as assert } from 'node:assert';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { mountUnit } from '../src/storage/connect.ts';
import { inhabited, SYSTEM, type Linux, type Row } from './cli-linux.ts';

// Chi ha la versione 1.0.0, di quando i dischi si collegavano solo a mano, la aggiorna con un comando e senza domande.
// Chi li ha poi scelti dalla pagina «Dischi» è in cli-aggiornamento-dischi.test.ts.

const UNITS = 'etc/systemd/system';
const ENV = 'etc/nass/nass.env';
const NEW = ['nass-copia-ritorno.service', 'nass-dischi.service', 'nass-dischi.socket', 'nass-dischi-lavoro.service'];

/** Come lascia il computer la versione 1.0.0: quale disco aspettare sta nel servizio, e di chi lavora sui dischi non c'è traccia. */
function rejuvenate(pi: Linux, disk = ''): void {
  const path = pi.path(join(UNITS, 'nass.service'));
  writeFileSync(path, readFileSync(path, 'utf8').replace('After=network.target', `After=network.target ${disk}`).replace(/^ConditionPathExists.*\n/m, ''));
  for (const name of [...NEW, 'nass.service.d', 'nass-copia.service.d']) rmSync(pi.path(join(UNITS, name)), { recursive: true, force: true });
  rmSync(pi.path('etc/udev'), { recursive: true });
  for (const name of readdirSync(pi.fake)) if (/^(acceso|stato)-nass-dischi/.test(name)) rmSync(join(pi.fake, name));
  writeFileSync(join(pi.fake, 'log'), '');
}

test('dalla 1.0.0, con i file sulla scheda SD: basta un comando, e poi la pagina «Dischi» funziona', async (t) => {
  const pi = await inhabited(t, 'var/lib/nass');
  await pi.install(0);
  rejuvenate(pi);
  const env = pi.read(ENV);
  pi.release('1.1.0');
  const said = await pi.install(0);
  assert.match(said, /^Aggiorno Mind dalla versione 1\.0\.0 alla 1\.1\.0\.\nI file restano in \S+\/var\/lib\/nass\.\n/);
  assert.match(said, /entra con il nome utente di chi amministra Mind, e apri «Dischi»/);
  assert.match(said, /Mind 1\.1\.0 è acceso[\s\S]*5 file, /);
  assert.ok(!said.includes('Continuo?') && !said.includes('Da fare:'), said);
  assert.equal(pi.read(ENV), env);
  for (const name of [...NEW, 'nass-copia.service', 'nass-copia.timer']) assert.ok(pi.read(join(UNITS, name)).includes('[Unit]'), name);
  assert.ok(pi.read(join(UNITS, 'nass.service')).includes(`\nConditionPathExists=!${pi.path('run/nass-dischi/fermo')}\n`));
  assert.ok(!existsSync(pi.path(join(UNITS, 'nass.service.d'))), 'il disco del sistema non si aspetta');
  assert.deepEqual(['nass-dischi.socket', 'nass-dischi-lavoro', 'nass-copia.timer'].map(pi.enabled), [true, true, false]);
  assert.deepEqual(pi.asked('systemctl enable --quiet --now'), ['systemctl enable --quiet --now nass-dischi.socket']);

  // Ripetuto non cambia nulla. Senza Internet un pacchetto di cui si può fare a meno non ferma nessuno.
  const { pid } = pi;
  pi.uninstalls('f3');
  pi.breaks('apt-get');
  const again = await pi.install(0);
  assert.match(again, /Manca f3, .*\nNon ci riesco, e vado avanti senza\.\n/);
  assert.ok(!again.includes('«Dischi»'));
  assert.equal(pi.pid, pid);
  pi.breaks('apt-get', false);
  // Chi ha spento l'aiutante lo ritrova spento; negli altri casi si riavvia, per usare il programma nuovo.
  pi.release('1.2.0');
  await pi.install(0);
  assert.equal(pi.asked('systemctl restart nass-dischi.socket').length, 1);
  assert.equal(pi.asked('apt-get install').at(-1)!.split(' ').at(-1), 'f3');
  await pi.run('systemctl', ['disable', '--now', 'nass-dischi.socket']);
  pi.release('1.3.0');
  await pi.install(0);
  assert.ok(!pi.enabled('nass-dischi.socket'));
  assert.equal(pi.asked('systemctl restart nass-dischi.socket').length, 1);
});

test('dalla 1.0.0, con un disco in fstab e la copia di ogni notte su un disco che adesso è altrove', async (t) => {
  // La riga che dicevano di scrivere le istruzioni della 1.0.0.
  const [disk, copy]: Row[] = [['/mnt/disco-dati', 'ext4', 'uuid-disco', 'defaults,noatime,nofail,x-systemd.device-timeout=30'], ['/mnt/copia', 'ext4', 'uuid-copia', 'defaults,nofail']];
  const pi = await inhabited(t, 'mnt/disco-dati/nass', disk!, copy!);
  await pi.install(0, ['--si', '--dati', pi.path('mnt/disco-dati/nass'), '--copia', pi.path('mnt/copia/mind')]);
  const units = await Promise.all(['mnt/disco-dati', 'mnt/copia'].map((path) => mountUnit(pi.computer, pi.path(path))));
  rejuvenate(pi, units[0]);
  const env = pi.read(ENV);
  pi.mounts(SYSTEM, disk!, ['/mnt/copia', '-', 'uuid-copia', 'defaults,nofail']);
  pi.release('1.1.0');
  const said = await pi.install(0);
  assert.match(said, /Da fare: Il disco in \S+\/mnt\/disco-dati deve fermarsi al primo errore grave, .*al posto di quella che c'è:\n {2}UUID=uuid-disco  \S+  ext4  defaults,noatime,errors=remount-ro,nofail,\S+  0  2\n/);
  assert.equal(said.split('Da fare:').length, 2, said);
  assert.equal(pi.read(ENV), env);
  assert.ok(pi.enabled('nass-copia.timer'));
  assert.ok(!pi.read(join(UNITS, 'nass.service')).includes(units[0]!));
  const waits = ['nass', 'nass-copia'].map((name) => join(UNITS, `${name}.service.d/50-dischi.conf`));
  assert.deepEqual(waits.map((path) => /^Wants=(.*)$/m.exec(pi.read(path))![1]), units);

  // Il disco delle copie si collega a mano: finché non c'è nessuno sa dove, e si tiene ciò che si sapeva.
  const before = pi.look(waits);
  pi.mounts(SYSTEM, ['/mnt/disco-dati', 'ext4', 'uuid-disco', 'defaults,noatime,errors=remount-ro,nofail']);
  assert.ok(!(await pi.install(0)).includes('Da fare:'));
  assert.deepEqual(pi.look(waits), before);
  // Due parti dello stesso disco: a chi aggiorna lo si dice, ma non ci si ferma.
  pi.mounts(SYSTEM, ['/mnt/disco-dati', 'ext4', 'uuid-disco-p1', 'defaults,nofail'], ['/mnt/copia', 'ext4', 'uuid-disco-p2', 'defaults,nofail']);
  assert.match(await pi.install(0), /Da fare: \S+\/mnt\/copia\/mind sta sullo stesso disco dei file: /);
});
