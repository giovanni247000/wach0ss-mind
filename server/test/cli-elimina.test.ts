import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { pointFor } from '../src/storage/connect.ts';
import { remember } from '../src/storage/memory.ts';
import { linux, type Linux } from './cli-linux.ts';

// elimina.sh, per chi cambia computer e su quello vecchio non vuole lasciare niente.

/** La cartella che si scarica da GitHub, con dentro il pacchetto di questo Linux finto. */
function download(pi: Linux): string {
  const top = join(dirname(pi.source), 'wach0ss-mind');
  mkdirSync(top);
  for (const name of ['install.sh', 'elimina.sh']) cpSync(join(import.meta.dirname, '../..', name), join(top, name));
  cpSync(pi.source, join(top, 'server'), { recursive: true });
  for (const args of [['init', '-q'], ['add', '-A'], ['-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-qm', 'x']]) assert.equal(spawnSync('git', ['-C', top, ...args]).status, 0);
  return top;
}
async function eliminate(pi: Linux, top: string, answers: string): Promise<string> {
  const ran = await pi.run('bash', [join(top, 'elimina.sh')], answers);
  assert.equal(ran.code, 0, ran.out + ran.err);
  return ran.out + ran.err;
}
const put = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
/** Tutto ciò che ha a che fare con Mind, a cominciare dal nome. */
const traces = (pi: Linux): string[] => readdirSync(pi.root, { recursive: true, encoding: 'utf8' }).filter((path) => /nass|mind/i.test(path)).sort();

test('elimina.sh non lascia niente, tranne la copia di sicurezza e ciò che non è di Mind; e prima lo si deve scrivere', async (t) => {
  const pi = await linux(t);
  const [uuid, other] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
  pi.mounts(['/', 'ext4', 'uuid-sistema', 'defaults'], [pointFor(uuid), 'ext4', uuid, '-'], [pointFor(other), 'ext4', other, '-']);
  const [data, copies, previous] = [`${pointFor(uuid)}/nass`, `${pointFor(other)}/copia-mind`, '/srv/di-prima'].map(pi.path) as [string, string, string];
  await pi.install(0, ['--si', '--dati', data, '--copia', copies]);
  put(join(copies, 'nass.db'), 'la copia');
  // Come li collega la pagina «Dischi».
  const disk = { name: 'SSD', kind: 'disk', size: 1e12, managed: true, state: '{}', last_seen_at: null } as const;
  for (const id of [uuid, other]) put(pi.path(`etc/systemd/system/${pointFor(id).slice(1).replaceAll('-', '\\x2d').replace('/', '-')}.mount`), `[Mount]\nWhere=${pointFor(id)}\n`);
  remember(pi.computer, {
    archive: { ...disk, uuid, point: pi.path(pointFor(uuid)), folder: data }, backup: { ...disk, uuid: other, point: pi.path(pointFor(other)), folder: copies },
    previous: { ...disk, uuid: null, point: '/', folder: previous, bytes: 5, moved_at: 1, complete: true, job: 'lavoro' },
  });
  put(join(previous, 'objects/ab/abc'), 'un file di prima');
  put(join(previous, 'mie.txt'), 'non è di Mind');
  put(pi.path('var/lib/systemd/timers/stamp-nass-copia.timer'), '');
  put(pi.path('etc/passwd-'), 'root:x:0:0\nnass:x:997:997\npi:x:1000:1000\n');
  put(pi.path('var/log/syslog'), 'Started nass.service - Mind\n');
  put(pi.path('var/log/messages'), 'altri programmi\n');
  put(pi.path('var/log/apt/history.log'), 'Commandline: apt-get install -y -o DPkg::Lock::Timeout=600 ffmpeg poppler-utils curl\nCommandline: apt install f3\n');
  writeFileSync(join(pi.fake, 'orfani'), 'libvecchia\n');
  const top = download(pi);

  const before = traces(pi);
  const asked = await eliminate(pi, top, 'sì\n');
  assert.match(asked, /Per continuare scrivi ELIMINA: Non ho toccato nulla\. Per ricominciare: {2}sudo bash \S+\/wach0ss-mind\/install\.sh --elimina\n/);
  for (const line of [` in ${data}\n`, `spostasse, in ${previous}\n`, 'se non servono ad altro: ffmpeg poppler-utils\n', `GitHub, ${top}\n`, `La copia di sicurezza, in ${copies}, non la tocco.`]) assert.ok(asked.includes(line), `${line}\n${asked}`);
  assert.deepEqual(traces(pi), before);
  assert.ok(pi.pid && existsSync(top));

  const said = await eliminate(pi, top, 'elimina\nn\n');
  assert.equal(pi.pid, null);
  const kept = traces(pi).filter((path) => !path.startsWith(`${pointFor(other).slice(1)}`));
  assert.deepEqual(kept, [], said);
  assert.equal(readFileSync(join(copies, 'nass.db'), 'utf8'), 'la copia');
  assert.deepEqual(readdirSync(previous), ['mie.txt']);
  assert.ok(!existsSync(top), 'nemmeno la cartella scaricata');
  assert.equal(pi.read('etc/passwd-'), 'root:x:0:0\npi:x:1000:1000\n');
  assert.deepEqual([pi.read('var/log/syslog'), pi.read('var/log/messages')], ['', 'altri programmi\n']);
  // Di ciò che c'era già, o che ha voluto chi usa il computer, non si toglie nulla.
  assert.deepEqual([pi.asked('apt-mark'), pi.asked('apt-get purge')], [['apt-mark auto ffmpeg poppler-utils'], ['apt-get purge -y -o DPkg::Lock::Timeout=600 ffmpeg poppler-utils']]);
  assert.deepEqual(pi.asked('journalctl'), ['journalctl --quiet --rotate', 'journalctl --quiet --vacuum-time=1s']);
  assert.deepEqual(pi.asked('dd'), [], 'lo spazio libero si riscrive solo se lo si chiede');
});

test('elimina.sh finisce il lavoro anche se Mind era già stato tolto, o se il disco dei file non c\'è, e lascia ciò che qualcuno ha aggiunto', async (t) => {
  const pi = await linux(t);
  const top = download(pi);
  const data = pi.path('var/lib/nass');
  await pi.install(0, ['--si']);
  renameSync(data, `${data}-altrove`);
  put(join(top, 'appunti.txt'), 'miei');
  const lost = await eliminate(pi, top, 'ELIMINA\ns\n');
  assert.match(lost, /adesso lì non ci sono: forse il loro disco è scollegato\. Quelli restano come sono\./);
  assert.ok(lost.includes(`In ${top} c'è qualcosa di tuo: l'ho lasciata.\n`), lost);
  assert.deepEqual(pi.asked('dd'), ['dd if=/dev/zero bs=4M status=progress', 'dd if=/dev/zero bs=4k']);
  assert.ok(existsSync(join(`${data}-altrove`, 'nass.db')));
  assert.ok(traces(pi).every((path) => path.startsWith('var/lib/nass-altrove')), traces(pi).join('\n'));
  assert.deepEqual(readdirSync(pi.path('var/lib')).filter((name) => name.startsWith('.')), []);

  const again = await eliminate(pi, top, 'ELIMINA\nn\n');
  assert.ok(!again.includes('i file di tutte le persone') && again.includes("di Mind non c'è più niente"), again);
});
