import { strict as assert } from 'node:assert';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { objectPath, Refusal, type Trouble } from '../src/backup.ts';
import { copyArchive, type CopyOptions } from '../src/copy.ts';
import type { Nass } from './help.ts';
import { archive, assertWhole, objectOf, refuses, rows, temp } from './cli-help.ts';
import { noise } from './upload-help.ts';

// La copia e il suo disco: pieno, staccato, guasto, o che non conserva ciò che riceve. E ciò che con sudo non si deve leggere.

interface Marker {
  finished_at: number | null;
  checked_at?: number;
}
const markerIn = (copy: string): Marker => JSON.parse(readFileSync(join(copy, 'copia.json'), 'utf8')) as Marker;

/** Il motivo che arriva alla pagina «Dischi». */
async function reasonOf(work: Promise<unknown>): Promise<Trouble | null> {
  const error = await work.then(() => null, (error: unknown) => error);
  assert.ok(error instanceof Refusal, `non è un motivo spiegato a parole: ${String(error)}`);
  return error.reason;
}

/** Copia, e dice quali passi ha fatto. `onCheck`: appena prima di rileggere. */
async function stepsOf(nass: Nass, copy: string, onCheck: (time: number) => void = () => {}, options: CopyOptions = {}): Promise<string[]> {
  const steps: string[] = [];
  await copyArchive(nass.dir, copy, { ...options, onStep: (step) => steps.push(step) && step === 'check' && onCheck(steps.length) });
  return steps;
}

/** Cambia un file senza cambiarne la dimensione, come un disco difettoso. */
const spoil = (path: string): void => writeFileSync(path, Buffer.alloc(statSync(path).size, 'x'));

test('la prima copia si rilegge tutta, e ciò che il disco non ha conservato si copia di nuovo', async (t) => {
  const { nass, copy } = await archive(t);
  const big = rows(join(nass.dir, 'nass.db')).sort((a, b) => b.size - a.size)[0]!;
  const steps = await stepsOf(nass, copy, (time) => {
    if (time === 1) spoil(objectPath(copy, big.object));
  });
  assert.deepEqual(steps, ['check', 'copy', 'check']);
  assertWhole(copy);
  assert.equal(markerIn(copy).checked_at, markerIn(copy).finished_at);

  // Dalla seconda volta arrivano solo le novità, e rileggere tutto ogni notte consumerebbe il disco per niente.
  assert.deepEqual(await stepsOf(nass, copy), []);
  const { checked_at, finished_at } = markerIn(copy);
  assert.ok(checked_at! <= finished_at!);

  // Le copie cominciate con la versione 1.0.0 vanno avanti com'erano.
  const { checked_at: _, ...before } = markerIn(copy);
  writeFileSync(join(copy, 'copia.json'), JSON.stringify(before));
  assert.deepEqual(await stepsOf(nass, copy), []);
  assert.equal(markerIn(copy).checked_at, undefined);
});

test('un disco che non conserva ciò che riceve non va bene per le copie', async (t) => {
  const { nass, copy, home } = await archive(t);
  const one = rows(join(nass.dir, 'nass.db')).find(({ size }) => size > 0)!;
  const steps: string[] = [];
  const reason = await reasonOf(copyArchive(nass.dir, copy, { onStep: (step) => steps.push(step) && step === 'check' && spoil(objectPath(copy, one.object)) }));
  assert.deepEqual(reason, { code: 'disk_errors' });
  assert.deepEqual(steps, ['check', 'copy', 'check']);
  assert.equal(markerIn(copy).finished_at, null, 'non è una copia di cui fidarsi');
  assert.ok(!existsSync(objectPath(copy, one.object)));

  // Vale anche per il database; e la volta dopo, con un altro cavo, si riprende.
  assert.deepEqual(await reasonOf(copyArchive(nass.dir, join(home, 'altra'), { onStep: (step) => step === 'check' && spoil(join(home, 'altra', 'nass.db')) })), { code: 'disk_errors' });
  assert.deepEqual(await stepsOf(nass, copy), ['check']);
  assertWhole(copy);
});

test('il disco si stacca durante la copia: ci si ferma, non si scrive in ciò che c\'è al suo posto, e quando torna si riprende', async (t) => {
  const { nass, ada, copy } = await archive(t);
  const folder = nass.klass('files', 'Foto', { [ada.id]: 'va**' });
  for (let i = 0; i < 100; i++) nass.file(ada.id, `${i}.jpg`, [folder], { content: noise(20_000) });
  let left = 30;
  const yank = (): void => {
    if (left-- !== 0) return;
    renameSync(copy, `${copy}-staccato`);
    mkdirSync(copy);
  };
  assert.deepEqual(await reasonOf(copyArchive(nass.dir, copy, { progress: yank })), { code: 'unplugged' });
  // Su Linux la cartella si tiene aperta, e ciò che si stava scrivendo finisce sul disco giusto anche in quell'istante.
  if (existsSync('/proc/self/fd')) assert.deepEqual(readdirSync(copy), []);
  rmSync(copy, { recursive: true });
  renameSync(`${copy}-staccato`, copy);
  const { added } = await copyArchive(nass.dir, copy);
  assert.ok(added < 105 && added > 0, String(added));
  assertWhole(copy);
});

test('ogni guaio del disco ha il suo motivo', async (t) => {
  const { nass, copy, home } = await archive(t);
  await copyArchive(nass.dir, copy);
  const failing = (code: string, path?: string): never => {
    throw Object.assign(new Error(code), { code, ...(path ? { path } : {}) });
  };
  const during = (name: string, progress: () => void): Promise<Trouble | null> => reasonOf(copyArchive(nass.dir, join(home, name), { progress }));
  assert.deepEqual(await during('pieno', () => failing('ENOSPC')), { code: 'no_space' });
  assert.deepEqual(await during('guasto', () => failing('EIO')), { code: 'disk_errors' });
  assert.deepEqual(await during('chiuso', () => failing('EROFS')), { code: 'read_only' });
  // Gli stessi errori li dà un disco strappato via, prima che il sistema se ne accorga.
  const pulled = join(home, 'via');
  assert.deepEqual(await during('via', () => {
    renameSync(pulled, `${pulled}-staccato`);
    failing('EIO');
  }), { code: 'unplugged' });
  assert.equal(await during('nostro', () => failing('EIO', join(nass.dir, 'objects', 'aa', 'un contenuto'))), null, 'questo è il disco dei file, non quello della copia');

  // Lo spazio si controlla prima di cominciare: servono numeri veri.
  nass.ctx.db.run('UPDATE files SET size = ? WHERE id = (SELECT min(id) FROM files)', 5e15);
  const { code, needed, room } = (await reasonOf(copyArchive(nass.dir, copy)))!;
  assert.equal(code, 'no_space');
  assert.ok(Number(needed) >= 5e15 && Number(room) > 0 && Number(room) < 5e15, `${String(needed)} ${String(room)}`);
});

test('con sudo non si legge attraverso un collegamento: porterebbe nella copia qualunque file del computer', async (t) => {
  const { nass, ada, copy, home } = await archive(t);
  const secret = join(home, 'segreto');
  writeFileSync(secret, 'la password di root');
  const file = await ada.upload('Foto.txt', 'la password di boot', { class_ids: [nass.klass('files', 'Foto', { [ada.id]: 'va**' })] });
  const object = objectOf(nass, file.id);
  const inside = nass.ctx.store.object(object);
  renameSync(inside, `${inside}.vero`);
  symlinkSync(secret, inside);
  assert.deepEqual((await copyArchive(nass.dir, copy)).missing, [object]);
  assert.ok(!existsSync(objectPath(copy, object)));

  rmSync(inside);
  renameSync(`${inside}.vero`, inside);
  // Il contrario: nella copia, al posto di un contenuto, un collegamento a un file lungo uguale.
  symlinkSync(secret, objectPath(copy, object));
  assert.equal((await copyArchive(nass.dir, copy)).added, 1);
  assert.ok(lstatSync(objectPath(copy, object)).isFile());
  assert.equal(readFileSync(secret, 'utf8'), 'la password di root');
  assertWhole(copy);

  const key = join(nass.dir, 'tls', 'key.pem');
  renameSync(key, `${key}.vera`);
  symlinkSync(secret, key);
  await refuses(copyArchive(nass.dir, copy), /key\.pem è un collegamento/);
  assert.notEqual(readFileSync(join(copy, 'tls', 'key.pem'), 'utf8'), 'la password di root');
  rmSync(key);
  renameSync(`${key}.vera`, key);

  // Il biglietto di una copia preparata da qualcun altro.
  const trap = join(temp(), 'trappola');
  mkdirSync(trap);
  symlinkSync(join(copy, 'copia.json'), join(trap, 'copia.json'));
  await refuses(copyArchive(nass.dir, trap), /copia\.json non si legge/);
});
