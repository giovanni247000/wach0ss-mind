import { strict as assert } from 'node:assert';
import fs, { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { objectNames, objectPath, restoreArchive } from '../src/backup.ts';
import { copyArchive } from '../src/copy.ts';
import { disconnect, pointFor } from '../src/storage/connect.ts';
import { held } from '../src/storage/desk.ts';
import { Helper } from '../src/storage/helper.ts';
import { readMemory, readProgress } from '../src/storage/memory.ts';
import { Mover, settleIn } from '../src/storage/move.ts';
import { archive } from './cli-help.ts';
import type { Nass } from './help.ts';
import { another, backOn, blackout, contentsIn, desk, empty, here, settled, TOOLS, tree, watching, type Desk } from './storage-desk.ts';
import { fill, type FakeComputer, type FakeDisk } from './storage-help.ts';

// Ciò che un lavoro interrotto lascia in giro: un biglietto in un archivio che è tornato in uso, un avviso rimasto aperto, la cartella delle copie di un altro Mind.
// Nessuno di questi avanzi deve far perdere dei file, né togliere a chi amministra il modo di andare avanti.

const NEW = { kernel: 'sda', size: 1e12, serial: 'PRIMO1' };

/** L'avviso che resta aperto, e com'è finito. */
const jobOf = ({ computer }: Desk): unknown[] => {
  const { job } = readProgress(computer) ?? {};
  return job ? [job.kind, job.state, job.reason] : [];
};

function setEnv(computer: FakeComputer, changes: Record<string, string>): void {
  const env = computer.at('/etc/nass/nass.env');
  writeFileSync(env, Object.entries(changes).reduce((text, [name, value]) => text.replace(new RegExp(`^${name}=.*$`, 'm'), `${name}=${value}`), readFileSync(env, 'utf8')));
}

/** I file stanno su PRIMO1, che colleghiamo noi, e c'è un secondo disco. */
async function twoDisks(t: TestContext): Promise<{ mind: Desk; first: FakeDisk }> {
  const mind = await desk(t);
  mind.works(here);
  const first = mind.computer.plug(NEW);
  await mind.move('PRIMO1');
  await mind.ask('cleanup');
  await mind.ask('dismiss');
  mind.computer.plug({ ...NEW, kernel: 'sdb', serial: 'ALTRO2' });
  return { mind, first };
}

// ---------------------------------------------------------------- Il biglietto dell'arrivo

/**
 * La corrente manca subito dopo il passaggio, e il disco torna tardi. Mind riparte da solo, ma nella cartella c'è ancora scritto che i file stanno arrivando.
 * Mesi dopo la scheda SD si rompe: chi amministra la rifà, ci rimette la copia, e vuole di nuovo i file sul disco. Quello che c'era arrivato intanto sta solo lì.
 */
for (const [when, next] of [
  ['si chiude l\'avviso', async (mind: Desk) => {
    // Il disco è tornato: prima si finisce, e poi si dice che è fatto.
    await mind.ask('dismiss');
    mind.is('done');
    await mind.ask('dismiss');
  }],
  ['con l\'avviso ancora aperto si sceglie un disco per le copie', async (mind: Desk) => {
    mind.computer.plug({ kernel: 'sdb', size: 2e12, serial: 'COPIE1' });
    await mind.move('COPIE1', 'backup');
  }],
] as const) {
  test(`un archivio con un biglietto rimasto lì non si scambia per roba da buttare: ${when}`, async (t) => {
    const mind = await desk(t);
    const { computer } = mind;
    const disk = computer.plug(NEW);
    blackout(mind, (what, when) => what === 'settle' && when === 'prima');
    await mind.use('PRIMO1', 'archive');
    await computer.rest();
    await backOn(mind, () => computer.yank(disk));
    mind.is('failed', { code: 'unplugged' });
    const back = mind.replug(disk);
    await computer.startServer();
    await next(mind);
    assert.deepEqual(jobOf(mind), []);

    const [live, copy, old] = [computer.at(mind.folder), join(computer.at('/'), 'copia-di-prova'), computer.at('/var/lib/nass')];
    await computer.stopServer();
    await copyArchive(live, copy);
    await computer.startServer();
    const object = mind.objectOf(await mind.upload('foto di dopo.txt'));
    await computer.stopServer();
    rmSync(old, { recursive: true });
    cpSync(copy, old, { recursive: true });
    rmSync(join(old, 'copia.json'));
    for (const file of ['lavoro.json', 'dischi.json']) rmSync(computer.at(`/var/lib/nass-dischi/${file}`), { force: true });
    setEnv(computer, { NASS_DATA_DIR: '/var/lib/nass', NASS_COPIA: '' });
    await disconnect(computer, back.parts[0]!.uuid!);
    computer.yank(back);
    const again = mind.replug(back);
    await computer.startServer();
    mind.helper = new Helper(computer);

    const mine = held(computer.nass.ctx);
    const seen = (await settled(mind.helper, mine)).disks.find(({ serial }) => serial === 'PRIMO1')!;
    assert.deepEqual([seen.contents!.mind!.what, seen.contents!.mind!.ours], ['archive', true]);
    await mind.use('PRIMO1', 'archive', mine);
    await computer.rest();
    mind.is('done');
    assert.ok(tree(computer.inside(again.parts[0]!))!.some((path) => path.endsWith(object)), 'la foto arrivata dopo la copia c\'è ancora');
  });
}

test('il server che parte toglie i biglietti dalla cartella dei suoi file, e nient\'altro', async (t) => {
  const mind = await desk(t);
  const folder = mind.computer.at(mind.folder);
  const before = tree(folder);
  for (const name of ['in-arrivo.json', 'spostato.json']) writeFileSync(join(folder, name), '{}');
  await settleIn(folder);
  await settleIn(folder);
  assert.deepEqual(tree(folder), before);
});

test('ci si ferma mentre si scrive il primo biglietto: si riprende, e si può rinunciare', async (t) => {
  await t.test('si riprende', async (t) => {
    const mind = await desk(t);
    const disk = mind.computer.plug(NEW);
    blackout(mind, (what, when) => what === 'begin' && when === 'prima');
    await mind.use('PRIMO1', 'archive');
    await mind.computer.rest();
    writeFileSync(mind.computer.inside(disk.parts[0]!, 'nass/in-arrivo.json.tmp'), '');
    await backOn(mind);
    mind.is('done');
    await mind.isWhole();
  });
  await t.test('si rinuncia', async (t) => {
    const mind = await desk(t);
    const disk = mind.computer.plug(NEW);
    const inside = (): string => mind.computer.inside(disk.parts[0]!);
    mind.works(watching((step) => {
      if (step !== 'begin') return;
      writeFileSync(join(inside(), 'nass/in-arrivo.json.tmp'), '');
      throw new Error('guasto');
    }));
    await mind.use('PRIMO1', 'archive');
    await mind.computer.rest();
    mind.works(TOOLS);
    await mind.ask('dismiss');
    assert.deepEqual([jobOf(mind), tree(inside())], [[], []]);
  });
});

// ---------------------------------------------------------------- Chiudere l'avviso

test('chiudere l\'avviso toglie ciò che si era copiato anche se il disco va ricollegato, e un gemello non lo impedisce', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  const disk = computer.plug(NEW);
  blackout(mind, (what, when) => what === 'check' && when === 'prima');
  await mind.use('PRIMO1', 'archive');
  await computer.rest();
  await backOn(mind, () => computer.yank(disk));
  mind.is('failed', { code: 'unplugged' });
  const back = mind.replug(disk);
  await mind.ask('dismiss');
  assert.deepEqual([jobOf(mind), contentsIn(computer.inside(back.parts[0]!, 'nass'))], [[], 0]);

  // Uno con i file di qualcuno, che si usa com'è; e poi si attacca la sua copia esatta.
  const about = { fstype: 'ext4', uuid: '22222222-2222-4222-8222-222222222222', label: 'Dati' };
  const own = computer.plug({ ...NEW, kernel: 'sdb', serial: 'SUO2' }, [about]);
  fill(own.parts[0]!.store, { 'Foto/mare.jpg': 'mare' });
  mind.works(watching((step) => {
    if (step === 'check') throw new Error('guasto');
  }));
  await mind.use('SUO2', 'archive');
  await computer.rest();
  mind.works(TOOLS);
  computer.plug({ ...NEW, kernel: 'sdc', serial: 'GEMELLO' }, [about]);
  await mind.ask('dismiss');
  assert.deepEqual([jobOf(mind), tree(computer.inside(own.parts[0]!))], [[], ['Foto/mare.jpg']]);
});

test('ci si è spostati, ma finire non riesce: l\'avviso si può chiudere lo stesso', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  computer.plug(NEW);
  mind.works(watching((step) => {
    if (step === 'settle') throw new Error('guasto');
  }));
  await mind.use('PRIMO1', 'archive');
  await computer.rest();
  assert.deepEqual(jobOf(mind), ['archive', 'failed', { code: 'failed' }]);
  await mind.ask('dismiss');
  assert.deepEqual(jobOf(mind), []);
  await mind.isWhole();
});

test('tolto l\'avviso dei file di prima non resta un «Riprova» che non può riuscire', async (t) => {
  const { mind, first } = await twoDisks(t);
  await mind.move('ALTRO2');
  mind.works(watching((step) => {
    if (step === 'clean') throw Object.assign(new Error('EIO'), { code: 'EIO' });
  }, undefined, here.takeHand));
  await mind.ask('cleanup');
  assert.deepEqual(jobOf(mind).slice(0, 2), ['cleanup', 'failed']);
  await mind.helper.answer({ op: 'cleanup', forget: true });
  assert.deepEqual([jobOf(mind), readMemory(mind.computer).previous, contentsIn(mind.computer.inside(first.parts[0]!, 'nass'))], [[], null, 3]);
});

// ---------------------------------------------------------------- Ciò che era arrivato a metà

const sizeIn = (folder: string): number => (existsSync(folder) ? readdirSync(folder, { recursive: true, withFileTypes: true }).reduce((sum, one) => sum + (one.isFile() ? statSync(join(one.parentPath, one.name)).size : 0), 0) : 0);

/** Comincia, e rende come andare avanti. */
type Begin = (nass: Nass, copy: string, to: string) => Promise<() => Promise<unknown>>;
for (const [what, spare, begin] of [
  ['copiando', 64e6, async (nass, copy, to) => {
    cpSync(join(copy, 'copia.json'), join(to, 'copia.json'));
    return () => copyArchive(nass.dir, to);
  }],
  ['ripristinando', 64e6, async (_nass, copy, to) => () => restoreArchive(copy, to)],
  ['spostando', 2e9, async (nass, _copy, to) => {
    const mover = new Mover({ from: nass.dir, to, server_id: nass.ctx.settings.get('server_id')!, job: 'lavoro' });
    await mover.begin();
    return () => mover.copy();
  }],
] as [string, number, Begin][]) {
  test(`${what}, ciò che la volta prima era arrivato a metà non toglie il posto a chi ricomincia`, async (t) => {
    const { nass, copy, home } = await archive(t);
    const to = join(home, 'arrivo');
    await copyArchive(nass.dir, copy);
    mkdirSync(to);
    const goOn = await begin(nass, copy, to);
    // Un disco dove ci sta tutto una volta sola, con otto MB rimasti lì da quando si è interrotto.
    const total = spare + sizeIn(join(nass.dir, 'objects')) + 4 * statSync(join(nass.dir, 'nass.db')).size + 1e6;
    for (const name of objectNames(nass.dir).slice(0, 2)) {
      const path = `${objectPath(to, name)}.4321.tmp`;
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, Buffer.alloc(4e6));
    }
    const { statfs } = fs.promises;
    const measure = (value: unknown): void => {
      Object.assign(fs.promises, { statfs: value });
      syncBuiltinESMExports();
    };
    t.after(() => measure(statfs));
    measure(async () => ({ bsize: 1, bavail: total - sizeIn(to) }));
    await goOn();
    assert.deepEqual(objectNames(to).sort(), objectNames(nass.dir).sort());
  });
}

test('riportati i file sul disco del sistema dal terminale, quello di prima si scollega appena si guardano i dischi', async (t) => {
  const { mind, first } = await twoDisks(t);
  const { computer, folder } = mind;
  const point = pointFor(first.parts[0]!.uuid!);
  await computer.stopServer();
  cpSync(computer.at(folder), computer.at('/var/lib/nass'), { recursive: true, preserveTimestamps: true });
  setEnv(computer, { NASS_DATA_DIR: '/var/lib/nass' });
  await computer.startServer();
  const isThere = (): boolean[] => [computer.mounts.some((one) => one.point === point), existsSync(computer.at(point))];
  assert.deepEqual(isThere(), [true, true]);
  await mind.list();
  await mind.list();
  assert.deepEqual(isThere(), [false, false]);
  await mind.isWhole();
});

// ---------------------------------------------------------------- La corrente manca alla fine

test('la corrente manca dopo aver eliminato i file di prima: il lavoro risulta finito', async (t) => {
  const { mind, first } = await twoDisks(t);
  await mind.move('ALTRO2');
  blackout(mind, (what, when) => what === `umount ${pointFor(first.parts[0]!.uuid!)}` && when === 'prima');
  await mind.ask('cleanup');
  await backOn(mind);
  assert.deepEqual([jobOf(mind), readMemory(mind.computer).previous], [['cleanup', 'done', null], null]);
});

test('la corrente manca mentre si scollega un disco: si finisce dopo, e di lui non resta scritto nulla', async (t) => {
  const { mind, first } = await twoDisks(t);
  const { computer } = mind;
  const uuid = first.parts[0]!.uuid!;
  const [point, rules] = [pointFor(uuid), computer.at('/etc/udev/rules.d/90-nass-dischi.rules')];
  await mind.move('ALTRO2');
  blackout(mind, (what, when) => what === `chattr -i ${point}` && when === 'prima');
  await mind.ask('cleanup');
  await backOn(mind);
  for (let i = 0; i < 2; i++) {
    computer.shift += 61_000;
    await mind.list();
  }
  assert.deepEqual([existsSync(computer.at(point)), existsSync(rules) && readFileSync(rules, 'utf8').includes(uuid)], [false, false]);
});

test('alla riaccensione manca il disco da cui si copiava: si dice che è quello', async (t) => {
  const { mind, first } = await twoDisks(t);
  const { computer } = mind;
  blackout(mind, (what, when) => what === 'check' && when === 'prima');
  await mind.use('ALTRO2', 'archive');
  await computer.rest();
  await backOn(mind, () => computer.yank(computer.disks.find(({ serial }) => serial === first.serial)!));
  mind.is('failed', { code: 'unplugged', from: true });
});

// ---------------------------------------------------------------- Le copie di chi passa ai file di un altro Mind

for (const [there, isOld] of [['vuoto', false], ['con le copie di quel Mind', true]] as const) {
  test(`passando ai file di un altro Mind le copie continuano, su un disco ${there}`, async (t) => {
    const mind = await desk(t);
    const { computer } = mind;
    empty(mind);
    const { id, disk } = await another(mind);
    const copies = computer.plug({ kernel: 'sdb', size: 2e12, serial: 'COPIE2' }, [{ fstype: 'ext4', uuid: '33333333-3333-4333-8333-333333333333', label: 'copie' }]);
    if (isOld) await copyArchive(join(disk.parts[0]!.store, 'nass'), join(copies.parts[0]!.store, 'copia-mind'));
    const copyNow = async (): Promise<[string, number]> => {
      const { NASS_DATA_DIR, NASS_COPIA } = computer.env();
      const { files } = await copyArchive(computer.at(NASS_DATA_DIR!), computer.at(NASS_COPIA!));
      return [NASS_COPIA!.split('/').at(-1)!, files];
    };

    // Il disco delle copie si sceglie quando in questo Mind non c'è ancora nulla.
    await mind.move('COPIE2', 'backup');
    assert.deepEqual(await copyNow(), [isOld ? 'copia-mind-2' : 'copia-mind', 0]);
    const mine = held(computer.nass.ctx);
    await settled(mind.helper, mine);
    // E la corrente manca proprio mentre si cambia.
    if (isOld) blackout(mind, (what, when) => what === 'systemctl daemon-reload' && when === 'dopo' && computer.app === null);
    await mind.use('PRIMO1', 'adopt', mine);
    await computer.rest();
    if (isOld) await backOn(mind);
    mind.is('done');
    assert.equal(computer.env()['NASS_SERVER_ID'], id);
    const { backup } = readMemory(computer);
    assert.equal(backup!.folder, computer.env()['NASS_COPIA']);
    assert.deepEqual([await copyNow(), await copyNow()], Array(2).fill([isOld ? 'copia-mind' : 'copia-mind-2', 1]));
  });
}

test('il disco delle copie non c\'è mentre si passa ai file di un altro Mind: resta scelto, e la copia dice perché non può', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  empty(mind);
  await another(mind);
  const copies = computer.plug({ kernel: 'sdb', size: 2e12, serial: 'COPIE2' }, [{ fstype: 'ext4', uuid: '33333333-3333-4333-8333-333333333333', label: 'copie' }]);
  await mind.move('COPIE2', 'backup');
  const run = (): Promise<unknown> => copyArchive(computer.at(mind.folder), computer.at(computer.env()['NASS_COPIA']!));
  await run();
  computer.yank(copies);
  const mine = held(computer.nass.ctx);
  await settled(mind.helper, mine);
  await mind.use('PRIMO1', 'adopt', mine);
  await computer.rest();
  mind.is('done');
  const back = mind.replug(copies);
  const before = tree(computer.inside(back.parts[0]!));
  await assert.rejects(run(), (error: { reason?: object }) => (assert.deepEqual(error.reason, { code: 'taken' }), true));
  assert.deepEqual(tree(computer.inside(back.parts[0]!)), before);
  // La via d'uscita che dice la pagina.
  await mind.helper.answer({ op: 'no_backup' });
  await mind.move('COPIE2', 'backup');
  await run();
  assert.equal(computer.env()['NASS_COPIA']!.split('/').at(-1), 'copia-mind-2');
});
