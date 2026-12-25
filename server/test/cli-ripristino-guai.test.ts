import { strict as assert } from 'node:assert';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { copyArchive } from '../src/copy.ts';
import { archive } from './cli-help.ts';
import { linux, type Linux } from './cli-linux.ts';

// `sudo nass ripristina` interrotto da chi lo ha chiesto, o dalla corrente: il server non deve restare spento, né non riconoscere più i suoi file.

const idIn = (pi: Linux): string => /^NASS_SERVER_ID=(.*)$/m.exec(pi.read('etc/nass/nass.env'))![1]!;
async function until(what: string, isTrue: () => boolean): Promise<void> {
  for (let i = 0; !isTrue(); i++) {
    if (i > 1500) throw new Error(`non è mai successo: ${what}`);
    await sleep(20);
  }
}

for (const signal of ['SIGINT', 'SIGKILL'] as const) {
  test(signal === 'SIGINT' ? 'Ctrl-C quando la copia è già al suo posto: il server riparte, con i file rimessi' : 'la corrente manca quando la copia è già al suo posto: il server la riconosce', async (t) => {
    const { nass, copy } = await archive(t);
    await copyArchive(nass.dir, copy);
    const pi = await linux(t);
    await pi.install(0, ['--si']);
    const right = nass.ctx.settings.get('server_id')!;
    assert.notEqual(idIn(pi), right, 'la copia è di un altro archivio');
    // Dare i file a chi fa girare il server può richiedere minuti: è lì che ci si interrompe.
    const heal = pi.replaces('chown', `if [ "$1" = -Rh ]; then echo >"$FAKE/adesso"; /bin/sleep 2; fi; vero "$@"`);
    const { press, said, ended } = pi.terminal('ripristina', copy);
    await until('chown lavora', () => existsSync(join(pi.fake, 'adesso')));
    press(signal);
    await ended;
    heal();
    assert.equal(idIn(pi), right, said());
    if (signal === 'SIGKILL') await pi.run('systemctl', ['start', 'nass']); // il computer si riaccende
    await until('il server risponde', () => pi.pid !== null);
    let last = await pi.run(pi.path('usr/local/bin/nass'), ['stato']);
    for (let i = 0; i < 50 && last.code !== 0; i++) {
      await sleep(100);
      last = await pi.run(pi.path('usr/local/bin/nass'), ['stato']);
    }
    assert.equal(last.code, 0, last.out + last.err);
    assert.match(last.out, /Contenuto +5 file/);
  });
}

test('Ctrl-C mentre il server si spegne lo fa riaccendere', async (t) => {
  const pi = await linux(t);
  await pi.install(0, ['--si']);
  const before = pi.pid;
  const heal = pi.replaces('systemctl', 'vero "$@"; code=$?; if [ "$*" = "stop nass" ]; then echo >"$FAKE/adesso"; /bin/sleep 2; fi; exit $code');
  const { press, said, ended } = pi.terminal('ripristina', '/una/copia');
  await until('spento', () => existsSync(join(pi.fake, 'adesso')));
  press('SIGINT');
  await ended;
  heal();
  assert.match(said(), /Riaccendo il server/);
  await until('riacceso', () => pi.pid !== null && pi.pid !== before);
});
