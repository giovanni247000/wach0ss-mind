import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { freePort, inhabited, linux, program, SYSTEM, type Linux } from './cli-linux.ts';

// Ciò che può andare storto mentre si installa, si aggiorna o si toglie Mind: la corrente che manca a metà, il disco staccato, una scelta fatta a mano.

const ENV = 'etc/nass/nass.env';
const PARTS = ['src', 'admin', 'deploy', 'scripts'];
/** Di che versione è ogni parte del programma in quella cartella. */
const versions = (dir: string): string[] => [...PARTS.map((part) => readFileSync(join(dir, part, 'versione.txt'), 'utf8')), /"version": "([^"]+)"/.exec(readFileSync(join(dir, 'package.json'), 'utf8'))![1]!];
function release(pi: Linux, version: string): void {
  pi.release(version);
  for (const part of PARTS) writeFileSync(join(pi.source, part, 'versione.txt'), version);
}
/** Come `sudo bash install.sh`, ma si ferma a metà: chi la ferma non le lascia dire né fare più nulla. */
async function dies(pi: Linux): Promise<void> {
  const { code } = await pi.run('bash', [join(pi.source, 'deploy/install.sh'), '--si']);
  assert.equal(code, null, 'doveva fermarsi a metà');
}
/** Cambia a mano una riga di nass.env. */
function rewrite(pi: Linux, name: string, line: string): void {
  writeFileSync(pi.path(ENV), `${pi.read(ENV).replace(new RegExp(`^#*${name}=.*\n`, 'gm'), '').trimEnd()}\n${line}\n`);
}

test('la cartella dei file scritta in un altro modo è sempre quella: nessuno propone di spostarla, o di eliminarla', async (t) => {
  const pi = await inhabited(t, 'mnt/disco/nass', ['/mnt/disco', 'ext4', 'uuid-disco-p1', 'defaults,nofail']);
  const data = pi.path('mnt/disco/nass');
  await pi.install(0, ['--si', '--dati', data]);
  const again = async (...args: string[]): Promise<void> => {
    for (const isOn of [true, false]) {
      if (!isOn) await pi.stop();
      assert.doesNotMatch(await pi.install(0, ['--si', ...args]), /rm -r|cp -aT|I file ora stanno/);
      assert.ok(existsSync(join(data, 'nass.db')) && pi.pid);
    }
  };
  rewrite(pi, 'NASS_DATA_DIR', `NASS_DATA_DIR=${data}/`);
  await again();
  // Lo stesso disco si vede anche da un'altra cartella: per esempio perché prima lo collegava il desktop.
  pi.mounts(SYSTEM, ['/mnt/disco', 'ext4', 'uuid-disco-p1', 'defaults,nofail'], ['/mnt/altrove', 'ext4', 'uuid-disco-p1', 'defaults,nofail']);
  symlinkSync(data, pi.path('mnt/altrove/nass'));
  await again('--dati', pi.path('mnt/altrove/nass'));
  assert.ok(pi.read(ENV).includes(`NASS_DATA_DIR=${pi.path('mnt/altrove/nass')}\n`));
});

test('togliendo Mind con il disco dei file staccato non si dice di averli eliminati', async (t) => {
  const pi = await inhabited(t, 'mnt/disco/nass', ['/mnt/disco', 'ext4', 'uuid-disco-p1', 'defaults,nofail']);
  const data = pi.path('mnt/disco/nass');
  await pi.install(0, ['--si', '--dati', data]);
  await pi.stop();
  renameSync(pi.path('mnt/disco'), pi.path('disco-staccato'));
  mkdirSync(pi.path('mnt/disco'));
  pi.mounts(SYSTEM);
  const said = await pi.install(0, ['--disinstalla'], `s\n${data}\n`);
  assert.match(said, /Adesso però lì non ci sono: forse il loro disco è scollegato\. Se vuoi eliminare anche loro rispondi di no, collega il disco e ripeti\./);
  assert.doesNotMatch(said, /eliminare per sempre|Ho eliminato/);
  assert.ok(said.includes(`I file sono ancora in ${data}, e la configurazione in`), said);
  assert.ok(existsSync(pi.path('disco-staccato/nass/nass.db')) && existsSync(pi.path(ENV)));
});

test('un aggiornamento interrotto mentre cambia il programma si riprende con lo stesso comando, e la versione di prima resta intera', async (t) => {
  const pi = await inhabited(t, 'var/lib/nass');
  release(pi, '1.0.0');
  await pi.install(0, ['--si']);
  const opt = pi.path('opt/nass');
  let next = 0;
  // Dopo il primo e dopo il nono spostamento, contando solo quelli dentro /opt/nass.
  for (const at of [1, 9]) {
    const [before, after] = [`1.${next}.0`, `1.${++next}.0`];
    release(pi, after);
    const heal = pi.replaces('mv', `vero "$@" || exit
case "$*" in *"$NASS_TEST_ROOT/opt/nass/"*) echo >>"$FAKE/spostamenti-${at}"; [ "$(wc -l <"$FAKE/spostamenti-${at}")" -ne ${at} ] || kill -9 $PPID ;; esac`);
    await dies(pi);
    heal();
    await pi.install(0, ['--si']);
    assert.deepEqual([versions(opt), versions(join(opt, 'precedente'))], [Array(5).fill(after), Array(5).fill(before)], `dopo lo spostamento ${at}`);
    assert.deepEqual(readdirSync(opt).filter((name) => ['nuovo', 'scambio'].includes(name)), []);
    assert.ok(pi.pid, 'e il server è acceso');
  }
  // Tornando alla versione di prima il comando sta proprio nella cartella che si scambia.
  const back = [join(opt, 'precedente/deploy/install.sh'), '--si'];
  const heal = pi.replaces('mv', `vero "$@" || exit
case "$*" in *"$NASS_TEST_ROOT/opt/nass/"*) echo >>"$FAKE/ritorno"; [ "$(wc -l <"$FAKE/ritorno")" -ne 3 ] || kill -9 $PPID ;; esac`);
  assert.equal((await pi.run('bash', back)).code, null, 'doveva fermarsi a metà');
  heal();
  const { code, out, err } = await pi.run('bash', back);
  assert.equal(code, 0, out + err);
  assert.deepEqual([versions(opt), versions(join(opt, 'precedente'))], [Array(5).fill('1.1.0'), Array(5).fill('1.2.0')]);
});

test('chi avvia install.sh due volte non butta via il Node.js che il primo sta scaricando', async (t) => {
  const pi = await linux(t);
  const good = readFileSync(join(pi.fake, 'bin/node'), 'utf8');
  await pi.install(0, ['--si']);
  // Quello del sistema è vecchio, e di quello scaricato da noi ne è uscito uno nuovo.
  program(join(pi.fake, 'bin/node'), '#!/bin/bash\n[ "$1" = --version ] && echo v20.1.0\nexit 1\n');
  rmSync(pi.path('opt/nass/node'), { recursive: true });
  program(pi.path('opt/nass/node/bin/node'), good.replace('exec ', '[ "$1" != --version ] || { echo v24.7.0; exit; }\nexec '));
  writeFileSync(join(pi.fake, 'SHASUMS256.txt'), `${'a'.repeat(64)}  node-v24.99.0-linux-arm64.tar.gz\n`);
  pi.replaces('curl', `[ "$1" != -fSL ] || { echo metà >"$4"; touch "$FAKE/scarica"; until [ -e "$FAKE/finisci" ]; do /bin/sleep 0.05; done; echo tutto >"$4"; cp "$4" "$FAKE/arrivato"; exit; }; vero "$@"`);
  const first = pi.run('bash', [join(pi.source, 'deploy/install.sh'), '--si']);
  for (let i = 0; i < 1000 && !existsSync(join(pi.fake, 'scarica')); i++) await sleep(20);
  const second = await pi.run('bash', [join(pi.source, 'deploy/install.sh'), '--si']);
  assert.match(second.err, /Qualcuno sta installando o aggiornando Mind/);
  assert.ok(existsSync(pi.path('opt/nass/node.nuovo')));
  writeFileSync(join(pi.fake, 'finisci'), '');
  const { out, err } = await first;
  assert.ok(existsSync(join(pi.fake, 'arrivato')), out + err);
});

test('interrotta prima di accendere l\'aiutante dei dischi, la volta dopo lo accende; chi poi l\'ha spento lo ritrova spento', async (t) => {
  const pi = await inhabited(t, 'var/lib/nass');
  const heal = pi.replaces('systemctl', 'if [ "$1" = daemon-reload ]; then kill -9 $PPID; exit 1; fi; vero "$@"');
  await dies(pi);
  heal();
  assert.ok(existsSync(pi.path('etc/systemd/system/nass-dischi.socket')) && !pi.enabled('nass-dischi.socket'), 'il file c\'è già, ma nessuno l\'ha acceso');
  assert.match(await pi.install(0, ['--si']), /apri «Dischi»/);
  assert.ok(pi.enabled('nass-dischi.socket'));
  await pi.run('systemctl', ['disable', '--now', 'nass-dischi.socket']);
  await pi.install(0, ['--si']);
  assert.ok(!pi.enabled('nass-dischi.socket'));
});

test('la copia di ogni notte spenta a mano resta spenta con un aggiornamento, e si riaccende se la si chiede', async (t) => {
  const pi = await inhabited(t, 'var/lib/nass', ['/mnt/copia', 'ext4', 'uuid-copia-p1', 'defaults,nofail']);
  const copy = ['--copia', pi.path('mnt/copia/nass')];
  const isOn = (): boolean => pi.enabled('nass-copia.timer');
  await pi.install(0, ['--si', ...copy]);
  assert.ok(isOn());
  await pi.run('systemctl', ['disable', '--now', 'nass-copia.timer']);
  pi.release('1.1.0');
  assert.match(await pi.install(0, ['--si']), /Quella di ogni notte è spenta, e la lascio così\. Per riaccenderla: {2}sudo systemctl enable --now nass-copia\.timer/);
  assert.ok(!isOn());
  await pi.install(0, ['--si', ...copy]);
  assert.ok(isOn());
  // Chi toglie Mind e poi lo rimette ritrova la configurazione, e con lei la copia.
  await pi.install(0, ['--disinstalla', '--si']);
  assert.ok(!isOn());
  await pi.install(0, ['--si']);
  assert.ok(isOn());
});

test('ciò che si è scritto a mano in nass.env resta, e vale da subito', async (t) => {
  const pi = await inhabited(t, 'var/lib/nass');
  await pi.install(0, ['--si']);
  // Chi non vuole passare dal sito di Mind per gli inviti toglie quell'indirizzo.
  for (const line of ['NASS_SITE_URL=', '#NASS_SITE_URL=https://esempio.it']) {
    rewrite(pi, 'NASS_SITE_URL', line);
    await pi.install(0, ['--si']);
    assert.deepEqual(pi.read(ENV).match(/^#*NASS_SITE_URL=.*$/gm), [line]);
  }
  // Una porta nuova: il server va riacceso, anche se il programma è lo stesso. La volta dopo non serve più.
  const install = join(pi.source, 'deploy/install.sh');
  rewrite(pi, 'NASS_PORT', `NASS_PORT=${await freePort()}`);
  const pids = [pi.pid];
  for (let i = 0; i < 2; i++) {
    const { code, out, err } = await pi.run('bash', ['-c', 'unset NASS_PORT; exec bash "$0" --si', install]);
    assert.equal(code, 0, out + err);
    pids.push(pi.pid);
  }
  assert.ok(pids[1] && pids[1] !== pids[0], 'riacceso con la porta nuova');
  assert.equal(pids[2], pids[1]);
});

test('se la corrente manca, o lo spazio finisce, mentre si crea l\'archivio, la volta dopo si crea', async (t) => {
  const pi = await linux(t);
  // Solo per `nass crea`: alla prima scrittura SQLite non trova spazio, alla terza manca la corrente.
  const preload = join(pi.fake, 'guasto.mjs');
  writeFileSync(preload, `import { DatabaseSync, StatementSync } from 'node:sqlite';
let count = 0;
const wrap = (proto, name) => {
  const real = proto[name];
  proto[name] = function (...args) {
    const now = ++count === Number(process.env.QUANDO);
    if (now && process.env.GUASTO === 'spazio') throw Object.assign(new Error('database or disk is full'), { code: 'ERR_SQLITE_ERROR', errcode: 13 });
    const result = real.apply(this, args);
    if (now) process.kill(process.pid, 'SIGKILL');
    return result;
  };
};
if (process.argv.includes('crea')) { wrap(DatabaseSync.prototype, 'exec'); wrap(StatementSync.prototype, 'run'); }
`);
  const data = pi.path('var/lib/nass');
  for (const [what, when] of [['spazio', '1'], ['corrente', '3']] as const) {
    pi.env = { NODE_OPTIONS: `--import=${preload}`, GUASTO: what, QUANDO: when };
    const { code, err } = await pi.run('bash', [join(pi.source, 'deploy/install.sh'), '--si']);
    assert.notEqual(code, 0);
    assert.match(err, /Quando hai rimediato scrivi questo/, what);
    assert.ok(!existsSync(join(data, 'nass.db')), 'un database a metà non deve sembrare un archivio');
  }
  pi.env = {};
  await pi.install(0, ['--si']);
  assert.ok(pi.pid);
  assert.deepEqual(readdirSync(data).filter((name) => /nuovo|tmp/.test(name)), []);
});
