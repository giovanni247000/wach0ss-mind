import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { objectPath } from '../src/backup.ts';
import { newId } from '../src/core/ids.ts';
import { readMemory } from '../src/storage/memory.ts';
import { breaking, desk, here, refuses, watching } from './storage-desk.ts';

// Di solito si cambia disco perché quello di prima si sta rompendo. Ciò che ancora si legge deve arrivare tutto, e di ciò che non si legge più si deve sapere il nome.

const NEW = { kernel: 'sda', size: 1e12, serial: 'NUOVO1' };

// Con un ext4 rovinato gli errori sono questi. Node non conosce il nome degli ultimi due.
for (const [name, code, errno] of [['EIO', 'EIO', -5], ['EBADMSG', 'Unknown system error -74', -74], ['EUCLEAN', 'Unknown system error -117', -117]] as const) {
  test(`un contenuto che dà ${name} si conta, e senza di lui si va avanti solo se chi amministra lo dice`, async (t) => {
    const mind = await desk(t);
    const { computer } = mind;
    const bad = objectPath(computer.at(mind.folder), mind.objectOf(await mind.upload('rovinato.txt')));
    breaking(t, 'open', (path) => path === bad, code, errno);
    computer.plug(NEW);
    mind.works(here);
    await mind.use('NUOVO1', 'archive');
    await computer.rest();
    mind.is('failed', { code: 'unreadable_files', count: 1, names: ['«rovinato.txt»'] });
    assert.equal(mind.folder, '/var/lib/nass');
    await mind.isWhole('rovinato.txt');
    await mind.ask('retry');
    mind.is('done');
    await mind.isWhole('rovinato.txt');
    assert.equal(readMemory(computer).previous!.complete, false);
    assert.deepEqual((await mind.list()).previous!.can, { ok: false, code: 'unreadable_files' });
  });
}

test('un disco collegato solo per leggere: i file si portano via, e poi si può preparare da capo', { skip: process.getuid!() === 0 && 'chi può tutto scrive anche lì' }, async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  const old = computer.plug(NEW);
  await mind.move('NUOVO1');
  await mind.ask('cleanup');
  await mind.ask('dismiss');
  // Il controllo del disco non è riuscito: ricollega.sh lo ha collegato così.
  const mount = computer.mounts.find(({ part }) => part && old.parts.includes(part))!;
  computer.remount(mount, 'ro');
  const folder = computer.at(mind.folder);
  chmodSync(folder, 0o500);
  computer.plug({ kernel: 'sdb', size: 1e12, serial: 'NUOVO2' });
  await mind.move('NUOVO2').finally(() => chmodSync(folder, 0o700));
  await mind.isWhole();
  assert.ok(existsSync(join(folder, 'nass.db')) && !existsSync(join(folder, 'spostato.json')));
  assert.deepEqual((await mind.list()).previous!.can, { ok: false, code: 'read_only' });
  await assert.rejects(mind.ask('cleanup'), refuses('read_only'));
  assert.deepEqual((await mind.disk('NUOVO1')).can.erase, { ok: false, code: 'previous' });
  // Se non se ne parla più si scollega, e riattaccandolo è un disco come un altro.
  await mind.helper.answer({ op: 'cleanup', forget: true });
  const { previous } = await mind.list();
  assert.deepEqual([previous, computer.mounts.includes(mount)], [null, false]);
  computer.yank(old);
  const { parts } = mind.replug(old);
  // Com'è non si collega, perché il controllo non riesce ancora a ripararlo: va cancellato, e per farlo c'è ancora.
  computer.damaged.add(parts.find(({ fstype }) => fstype === 'ext4')!);
  await mind.use('NUOVO1', 'backup');
  await computer.rest();
  mind.is('failed', { code: 'damaged' });
  await mind.ask('dismiss');
  assert.deepEqual((await mind.disk('NUOVO1')).can.erase, { ok: true });
  await mind.isWhole();
});

test('le anteprime e gli avanzi che non si leggono non fermano nulla', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  const from = computer.at(mind.folder);
  const put = (path: string, text = 'x'): string => {
    mkdirSync(dirname(join(from, path)), { recursive: true });
    writeFileSync(join(from, path), text);
    return join(from, path);
  };
  const small = put('cache/thumbs/ab/foto-small.jpg');
  const folder = dirname(put('cache/thumbs/cd/altra.jpg'));
  put('cache/thumbs/ef/buona.jpg', 'si legge');
  // Un contenuto senza il suo file: ne resta uno se manca la corrente mentre arriva.
  const orphan = objectPath(from, newId());
  put(orphan.slice(from.length + 1), 'orfano');
  breaking(t, 'stat', (path) => path === small);
  breaking(t, 'readdir', (path) => path === folder);
  breaking(t, 'open', (path) => path === orphan);
  computer.plug(NEW);
  mind.works(here);
  await mind.move('NUOVO1');
  await mind.isWhole();
  const thumbs = computer.at(join(mind.folder, 'cache/thumbs'));
  assert.deepEqual([existsSync(join(thumbs, 'ab/foto-small.jpg')), readFileSync(join(thumbs, 'ef/buona.jpg'), 'utf8')], [false, 'si legge']);
});

test('il disco di prima passa in sola lettura mentre si copia: ci si sposta lo stesso', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  computer.plug({ ...NEW, serial: 'PRIMO1' });
  await mind.move('PRIMO1');
  await mind.ask('cleanup');
  computer.plug({ ...NEW, kernel: 'sdb' });
  const old = computer.at(mind.folder);
  const allow = (what: string): void => void execFileSync('chmod', ['-R', what, old]);
  try {
    // Linux smette di scrivere su un disco che dà errori: succede proprio mentre lo si legge tutto.
    mind.works(watching((step) => step === 'check' && allow('a-w')));
    await mind.use('NUOVO1', 'archive');
    await computer.rest();
    mind.is('done');
    assert.notEqual(computer.at(mind.folder), old);
    await mind.isWhole();
  } finally {
    allow('u+w');
  }
});

test('ciò che non si legge più torna dalla copia di sicurezza, e ciò che nemmeno lì si legge si conta', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  const objects = [];
  for (const name of ['nella copia.txt', 'da nessuna parte.txt']) objects.push([mind.objectOf(await mind.upload(name)), mind.files.get(name)!] as const);
  const copies = computer.at('/media/copie/mind');
  const [there, nowhere] = objects.map(([object]) => objectPath(copies, object)) as [string, string];
  mkdirSync(dirname(there), { recursive: true });
  writeFileSync(there, objects[0]![1]);
  // Una cartella al posto di un contenuto dà errore quando la si legge, come un disco rovinato.
  mkdirSync(nowhere, { recursive: true });
  for (const [object, text] of objects) writeFileSync(objectPath(computer.at(mind.folder), object), 'x'.repeat(text.length));
  const env = computer.at('/etc/nass/nass.env');
  writeFileSync(env, readFileSync(env, 'utf8').replace('NASS_COPIA=', 'NASS_COPIA=/media/copie/mind'));

  computer.plug(NEW);
  await mind.use('NUOVO1', 'archive');
  await computer.rest();
  mind.is('failed', { code: 'unreadable_files', count: 1, names: ['«da nessuna parte.txt»'] });
  // Chi lavorava deve poter finire: un processo dimenticato terrebbe acceso il servizio, e il lavoro dopo non partirebbe.
  await new Promise((resolve) => setTimeout(resolve, 100));
  const { getActiveResourcesInfo } = process as unknown as { getActiveResourcesInfo(): string[] };
  assert.deepEqual(getActiveResourcesInfo().filter((name) => name === 'ProcessWrap'), []);
  await mind.ask('retry');
  mind.is('done');
  await mind.isWhole('da nessuna parte.txt');
});

test('dire di sì a un contenuto perso non vale per quelli che si rompono dopo', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  const ruin = async (name: string): Promise<void> => {
    const object = mind.objectOf(await mind.upload(name));
    writeFileSync(objectPath(computer.at(mind.folder), object), 'x'.repeat(mind.files.get(name)!.length));
  };
  await ruin('ricevuta.pdf');
  computer.plug(NEW);
  await mind.use('NUOVO1', 'archive');
  await computer.rest();
  mind.is('failed', { code: 'unreadable_files', count: 1, names: ['«ricevuta.pdf»'] });
  const wedding = ['nozze 1.jpg', 'nozze 2.jpg'];
  for (const name of wedding) await ruin(name);
  await mind.ask('retry');
  const { reason, can_retry } = mind.is('failed', { code: 'unreadable_files', count: 3, names: [...wedding, 'ricevuta.pdf'].map((name) => `«${name}»`) });
  assert.deepEqual([reason!['count'], can_retry, mind.folder], [3, true, '/var/lib/nass']);
  await mind.ask('retry');
  mind.is('done');
  await mind.isWhole('ricevuta.pdf', ...wedding);
});

test('un contenuto torna leggibile e un altro smette: sono sempre uno, ma non lo stesso, e si chiede di nuovo', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  const put = (id: string, text: string): void => writeFileSync(objectPath(computer.at(mind.folder), mind.objectOf(id)), text);
  const first = await mind.upload('uno.pdf', 'giusto');
  put(first, 'guasto');
  computer.plug(NEW);
  await mind.use('NUOVO1', 'archive');
  await computer.rest();
  mind.is('failed', { code: 'unreadable_files', count: 1, names: ['«uno.pdf»'] });
  put(first, 'giusto');
  put(await mind.upload('due.pdf', 'giusto'), 'guasto');
  await mind.ask('retry');
  mind.is('failed', { code: 'unreadable_files', count: 1, names: ['«due.pdf»'] });
  await mind.ask('retry');
  mind.is('done');
  await mind.isWhole('due.pdf');
});

test('quando uno dei due dischi dà errori si dice quale', async (t) => {
  const mind = await desk(t);
  const { computer } = mind;
  computer.plug(NEW);
  mind.works(here);
  let bad = '';
  breaking(t, 'open', (path) => bad !== '' && path.startsWith(bad));
  // Il database non si può contare tra i contenuti persi: senza, non resta nulla.
  bad = computer.at('/var/lib/nass/nass.db');
  await mind.use('NUOVO1', 'archive');
  await computer.rest();
  mind.is('failed', { code: 'disk_errors', from: true });
  await mind.isWhole();
  bad = computer.at('/mnt/');
  await mind.ask('retry');
  mind.is('failed', { code: 'disk_errors' });
  await mind.isWhole();
  bad = '';
  await mind.ask('retry');
  mind.is('done');
  await mind.isWhole();
});
