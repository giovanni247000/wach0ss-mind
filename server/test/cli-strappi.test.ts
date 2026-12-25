import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Refusal, restoreArchive, type Progress } from '../src/backup.ts';
import { copyArchive } from '../src/copy.ts';
import { exportFiles } from '../src/export.ts';
import { inspect } from '../src/inspect.ts';
import { archive, assertWhole, refuses } from './cli-help.ts';
import { noise } from './upload-help.ts';

// Si strappa un disco mentre `nass` ci lavora. I file che da lì non si leggono più non sono persi: ci si ferma, si dice quale disco è, e quando torna si ricomincia. Dalla parte
// della copia che si sta scrivendo ne parla cli-copia-dischi.test.ts.

const FILES = 45;
async function full(t: TestContext): ReturnType<typeof archive> {
  const all = await archive(t);
  const folder = all.nass.klass('files', 'Foto', { [all.ada.id]: 'va**' });
  for (let i = 5; i < FILES; i++) all.nass.file(all.ada.id, `${i}.jpg`, [folder], { content: noise(20_000) });
  return all;
}

/** Dopo tanti file si strappa il disco di una cartella: al suo posto resta quella in cui era collegato, vuota. */
function yank(folder: string, after: number): { progress: Progress; replug: () => void } {
  let left = after;
  return {
    progress() {
      if (left-- !== 0) return;
      renameSync(folder, `${folder}-via`);
      mkdirSync(folder);
    },
    replug() {
      // Su Linux la cartella si tiene aperta, e ciò che si stava scrivendo finisce sul disco giusto anche in quell'istante.
      if (existsSync('/proc/self/fd')) assert.deepEqual(readdirSync(folder), []);
      rmSync(folder, { recursive: true });
      renameSync(`${folder}-via`, folder);
    },
  };
}

test('mentre si ripristina: un archivio a metà non prende il posto di quello intero, e quando il disco torna si finisce', async (t) => {
  const { nass, copy, home } = await full(t);
  await copyArchive(nass.dir, copy);
  // Dopo l'ultimo file manca ancora il certificato: senza, tutti gli iPhone andrebbero ricollegati.
  for (const after of [0, 20, FILES - 1]) {
    for (const which of ['copia', 'dati']) {
      const dir = join(home, `nuovo-${which}-${after}`);
      mkdirSync(dir);
      const { progress, replug } = yank(which === 'copia' ? copy : dir, after);
      const why = which === 'copia' ? `Il disco della copia in ${copy} si è staccato.` : `Il disco di ${dir} si è staccato.`;
      await refuses(restoreArchive(copy, dir, progress), new RegExp(`^${why} Ricollegalo e ripeti il comando: riprendo da dove ero arrivato\\.$`));
      replug();
      assert.ok(!existsSync(join(dir, 'nass.db')), 'il server non deve partire');
      const done = await restoreArchive(copy, dir);
      assert.deepEqual([done.files, done.missing, done.damaged, done.hasIdentity, done.replaced], [FILES, [], [], true, null]);
      assertWhole(dir);
    }
  }
});

test('mentre si copia si strappa il disco dei file: la copia non si dichiara finita senza ciò che manca', async (t) => {
  const { nass, home } = await full(t);
  for (const after of [0, 20, FILES - 1]) {
    const copy = join(home, `copia-${after}`);
    const { progress, replug } = yank(nass.dir, after);
    const error = await copyArchive(nass.dir, copy, { progress }).then(() => null, (why: unknown) => why);
    assert.ok(error instanceof Refusal);
    assert.match(error.message, /^Il disco dei file di Mind, in .*, si è staccato\. Ricollegalo/);
    assert.equal(error.reason, null, 'alla pagina non si dice che è quello delle copie');
    replug();
    assert.ok(!existsSync(join(copy, 'nass.db')));
    await copyArchive(nass.dir, copy);
    assertWhole(copy);
  }
});

test('mentre si esporta, e mentre si controlla: non sono i file a mancare, è il disco', async (t) => {
  const { nass, home } = await full(t);
  for (const after of [0, 20]) {
    const [out, other] = [join(home, `fuori-${after}`), join(home, `altrove-${after}`)];
    for (const folder of [out, other]) mkdirSync(folder);
    const theirs = yank(out, after);
    await refuses(exportFiles(nass.dir, out, 'class', null, theirs.progress), new RegExp(`^Il disco di ${out} si è staccato\\. Ricollegalo e ripeti il comando, con una cartella nuova\\.$`));
    theirs.replug();
    const ours = yank(nass.dir, after);
    await refuses(exportFiles(nass.dir, other, 'class', null, ours.progress), new RegExp(`^Il disco di ${nass.dir} si è staccato\\.`));
    ours.replug();
    for (const isFull of [false, true]) {
      const again = yank(nass.dir, after);
      await refuses(inspect(nass.dir, isFull, again.progress), new RegExp(`^Il disco di ${nass.dir} si è staccato\\. Ricollegalo e ripeti il comando\\.$`));
      again.replug();
    }
  }
  assert.deepEqual((await inspect(nass.dir, true)).broken, []);
});
