import { strict as assert } from 'node:assert';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { linux, type Linux } from './cli-linux.ts';

// Uno alla volta: la copia, il ripristino, l'installatore e chi lavora sui dischi per la pagina «Dischi» si dividono lo stesso turno.

const holder = (pi: Linux): string => pi.read('run/nass.lock').trim();
const state = (pi: Linux, unit: string, value: string): void => writeFileSync(join(pi.fake, `stato-${unit}`), `${value}\n`);

test('chi trova il turno occupato dice da chi, e non tocca nulla', async (t) => {
  const pi = await linux(t);
  const copy = pi.path('srv/copia');
  // Prima ancora che Mind ci sia.
  let release = await pi.hold('aggiornamento');
  assert.equal(typeof release, 'function', String(release));
  assert.match(await pi.install(1), /Qualcuno sta installando o aggiornando Mind\. Quando ha finito ripeti:\n {2}sudo bash \S+install\.sh\n$/);
  await (release as () => Promise<void>)();
  await pi.install(0);
  assert.equal(holder(pi), 'aggiornamento');
  const { pid } = pi;

  // Lo spostamento dei file, con il codice che lo fa davvero.
  release = (await pi.hold('dischi')) as () => Promise<void>;
  const moving = /Mind sta lavorando su un disco: a che punto è lo dice la pagina «Dischi»\./;
  assert.match(await pi.nass(75, 'copia', copy), moving);
  assert.match(await pi.nass(75, 'ripristina', copy), moving);
  assert.match(await pi.install(1), moving);
  assert.match(await pi.install(1, ['--disinstalla'], 's\n\n'), moving);
  assert.equal(await pi.hold('copia'), 'Mind sta lavorando su un disco: a che punto è lo dice la pagina «Dischi».');
  // Ciò che non tocca i file, e l'aiuto, non aspettano.
  await pi.nass(0, 'stato');
  await pi.nass(0, 'copia', '--help');
  assert.equal(pi.pid, pid, 'il server è rimasto acceso');
  await release();

  // La copia: chi lavora sui dischi legge la stessa parola, e chi aggiorna può fermarla.
  release = (await pi.hold('copia')) as () => Promise<void>;
  assert.equal(await pi.hold('dischi'), 'copia');
  assert.ok(!(await pi.install(1)).includes('systemctl stop'), 'non l\'ha avviata systemd');
  state(pi, 'nass-copia', 'activating');
  assert.match(await pi.install(1), /Mind sta facendo la copia di sicurezza\. Quando ha finito ripeti:\n.*\nSe non vuoi aspettare fermala, .*\n {2}sudo systemctl stop nass-copia\n$/);
  rmSync(join(pi.fake, 'stato-nass-copia'));
  await release();

  await pi.nass(0, 'copia', copy);
  assert.equal(holder(pi), 'copia');
  await pi.nass(0, 'ripristina', copy);
  assert.equal(holder(pi), 'ripristino');
  release = (await pi.hold('dischi')) as () => Promise<void>;
  assert.equal(typeof release, 'function', 'chi ha finito lascia il turno libero');
  await release();
});

test('un lavoro sui dischi interrotto ferma gli altri solo se sta per ripartire, e mentre i file passano al disco nuovo non si apre niente', async (t) => {
  const pi = await linux(t);
  const copy = pi.path('srv/copia');
  await pi.install(0);
  mkdirSync(pi.path('var/lib/nass-dischi'), { recursive: true });
  writeFileSync(pi.path('var/lib/nass-dischi/in-corso'), '{}');
  // Tra un tentativo e l'altro nessuno ha il turno.
  state(pi, 'nass-dischi-lavoro', 'activating');
  assert.match(await pi.nass(75, 'copia', copy), /Mind sta lavorando su un disco/);
  assert.match(await pi.install(1), /Mind sta lavorando su un disco/);
  // Si è arreso: aggiornare può essere proprio ciò che lo aggiusta.
  state(pi, 'nass-dischi-lavoro', 'failed');
  assert.match(await pi.install(0), /Da fare: Un lavoro sui dischi si è interrotto\. Nella pagina «Dischi» puoi riprenderlo/);
  await pi.nass(0, 'copia', copy);

  mkdirSync(pi.path('run/nass-dischi'));
  writeFileSync(pi.path('run/nass-dischi/fermo'), '');
  for (const command of [['stato'], ['copia', copy], ['ripristina', copy]]) assert.match(await pi.nass(75, ...command), /I file di Mind stanno passando al disco nuovo/);
  assert.match(await pi.nass(0, 'aiuto', 'copia'), /nass copia/);
  // Nemmeno systemd accende il server.
  await pi.stop();
  await pi.run('systemctl', ['start', 'nass']);
  assert.equal(pi.pid, null);
  rmSync(pi.path('run/nass-dischi/fermo'));
  await pi.run('systemctl', ['start', 'nass']);
  assert.ok(pi.pid);
});
