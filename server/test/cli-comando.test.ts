import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { AS_NODE, temp } from './cli-help.ts';

// Il comando unico con cui si installa dal repository, e gli script di deploy/ che non fanno parte dell'installazione.

const DEPLOY = join(import.meta.dirname, '../deploy');

function run(command: string, args: string[], env: Record<string, string> = {}): string {
  const { status, stdout, stderr } = spawnSync(command, args, { encoding: 'utf8', env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: '/', ...AS_NODE, ...env } });
  assert.equal(status, 0, `${command} ${args.join(' ')}\n${stdout}\n${stderr}`);
  return stdout + stderr;
}

test('dalla cartella scaricata con git si installa con un comando solo', () => {
  // Come il repository: install.sh in cima, il programma in server/ e la guida in docs/.
  const top = join(DEPLOY, '../..');
  const script = join(top, 'install.sh');
  assert.match(run('bash', [script, '--aiuto']), /sudo bash install\.sh --dati/);
  const refused = spawnSync('bash', [script, '--boh'], { encoding: 'utf8' });
  assert.deepEqual([refused.status, refused.stdout], [2, '']);
  assert.ok(existsSync(join(top, 'docs/INSTALLAZIONE.md')));
  // E con uno solo si elimina: chi non amministra il computer non ci riesce, e chi non risponde non perde nulla.
  const removed = spawnSync('bash', [join(top, 'elimina.sh')], { encoding: 'utf8', input: '' });
  assert.match(removed.stdout + removed.stderr, /Serve sudo: {2}sudo bash \S+\/install\.sh --elimina|Non ho toccato nulla/);
  for (const name of ['install.sh', 'nass', 'annuncio.sh', 'certificato.sh', 'ritorno.sh', 'ricollega.sh']) assert.ok(statSync(join(DEPLOY, name)).mode & 0o111, name);
  // Con lo stesso sito in tutti e due i modi di installare, gli inviti si aprono con un tocco.
  const site = /^NASS_SITE_URL=(https:\/\/\S+)$/m.exec(readFileSync(join(DEPLOY, 'nass.env'), 'utf8'))![1]!;
  assert.ok(readFileSync(join(DEPLOY, 'compose.yaml'), 'utf8').includes(`NASS_SITE_URL: \${NASS_SITE_URL:-${site}}`));
});

test('gli script non hanno errori di sintassi, e l\'annuncio nella rete di casa segue la configurazione', () => {
  for (const name of readdirSync(DEPLOY, { recursive: true, encoding: 'utf8' })) {
    const path = join(DEPLOY, name);
    if (statSync(path).isFile() && readFileSync(path, 'utf8').startsWith('#!/bin/')) run('bash', ['-n', path]);
  }

  const dir = temp();
  const services = join(dir, 'avahi/services');
  const announce = join(dir, 'annuncio.sh');
  writeFileSync(announce, readFileSync(join(DEPLOY, 'annuncio.sh'), 'utf8').replace('/etc/avahi', join(dir, 'avahi')));
  chmodSync(announce, 0o755);
  run('sh', [announce], { NASS_SERVER_ID: 'abc' }); // avahi non c'è
  assert.ok(!existsSync(services));

  mkdirSync(services, { recursive: true });
  // Il servizio gira con questa maschera, ma il file lo deve leggere avahi.
  const say = (env: Record<string, string>): string => run('sh', ['-c', 'umask 077; exec "$0"', announce], env);
  say({ NASS_SERVER_ID: 'abc', NASS_PORT: '' });
  const path = join(services, 'nass.service');
  assert.match(readFileSync(path, 'utf8'), /<type>_nass\._tcp<\/type>\s*<port>8443<\/port>\s*<txt-record>id=abc<\/txt-record>\s*<txt-record>v=1<\/txt-record>/);
  assert.equal(statSync(path).mode & 0o777, 0o644);
  const { ino } = statSync(path);
  say({ NASS_SERVER_ID: 'abc' });
  assert.equal(statSync(path).ino, ino, 'uguale a prima: non si riscrive');
  say({ NASS_SERVER_ID: 'abc', NASS_PORT: '443' });
  assert.match(readFileSync(path, 'utf8'), /<port>443</);
  assert.deepEqual(readdirSync(services), ['nass.service']);
});
