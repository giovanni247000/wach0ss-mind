import { strict as assert } from 'node:assert';
import { closeSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { asOwner, objectNames, objectPath } from '../src/backup.ts';
import { copyArchive } from '../src/copy.ts';
import { archive, assertWhole, contents, elsewhere, envOf, expect, objectOf, refuses, rows, start, temp } from './cli-help.ts';
import { startNass } from './help.ts';
import { noise, sha256, until } from './upload-help.ts';

test('la seconda volta copia solo le novità, e toglie ciò che in Mind non c\'è più', async (t) => {
  const { nass, ada, copy } = await archive(t);
  const first = await copyArchive(nass.dir, copy);
  assert.deepEqual([first.files, first.added, first.removed], [5, 5, 0]);
  const kept = objectOf(nass, (await ada.upload('Resta.txt', 'resta')).id);
  const gone = await ada.upload('Sparisce.txt', 'sparisce');
  const trashed = await ada.upload('Nel cestino.txt', 'nel cestino');
  await copyArchive(nass.dir, copy);
  const before = statSync(objectPath(copy, kept));
  const object = objectOf(nass, gone.id);

  for (const { id } of [gone, trashed]) await ada.ok(204, 'DELETE', `/files/${id}`);
  await ada.ok(204, 'DELETE', `/trash/${gone.id}`);
  const news = await ada.upload('Nuovo.txt', 'nuovo!');
  const again = await copyArchive(nass.dir, copy);
  assert.deepEqual([again.files, again.added, again.addedBytes, again.removed], [8, 1, 6, 1]);
  assert.ok(!existsSync(objectPath(copy, object)));
  assert.equal(statSync(objectPath(copy, kept)).ino, before.ino, 'ciò che c\'era già non si ricopia');
  assert.ok(assertWhole(copy).some((file) => file.id === trashed.id), 'il cestino fa parte della copia');
  assert.ok(existsSync(objectPath(copy, objectOf(nass, news.id))));
  assert.deepEqual([(await copyArchive(nass.dir, copy)).added], [0]);
});

test('una copia interrotta non rovina quella di prima, e la volta dopo riprende da dove era arrivata', async (t) => {
  const { nass, ada, copy } = await archive(t);
  const folder = nass.klass('files', 'Foto', { [ada.id]: 'va**' });
  for (let i = 0; i < 150; i++) nass.file(ada.id, `${i}.jpg`, [folder], { content: noise(20_000) });

  // La prima di tutte, uccisa a metà: non sembra una copia finita.
  const { child, ended } = start(['copia', copy], envOf(nass));
  await until('quaranta file copiati', () => objectNames(copy).length > 40, 10_000);
  child.kill('SIGKILL');
  await ended;
  assert.ok(!existsSync(join(copy, 'nass.db')));
  assert.equal(JSON.parse(readFileSync(join(copy, 'copia.json'), 'utf8')).finished_at, null);
  await expect(1, /non c'è una copia di Mind/, ['ripristina', copy], { NASS_DATA_DIR: join(copy, '..', 'nuovo') });
  const arrived = [...contents(copy).keys()].filter((name) => name.length === 26);
  const inodes = new Map(arrived.map((object) => [object, statSync(objectPath(copy, object)).ino]));
  writeFileSync(`${objectPath(copy, arrived[0]!)}.1234.tmp`, 'mezzo file');

  // Il blocco è sparito con il processo.
  const second = await copyArchive(nass.dir, copy);
  assert.equal(second.added, 155 - arrived.length);
  for (const [object, ino] of inodes) assert.equal(statSync(objectPath(copy, object)).ino, ino);
  assertWhole(copy);

  // Una successiva, interrotta da un errore: resta valida quella di prima.
  const saved = rows(join(copy, 'nass.db'));
  for (let i = 0; i < 20; i++) nass.file(ada.id, `nuovo ${i}.jpg`, [folder]);
  let left = 5;
  await assert.rejects(copyArchive(nass.dir, copy, { progress: () => { if (!left--) throw new Error('corrente staccata'); } }), /corrente staccata/);
  assert.deepEqual(rows(join(copy, 'nass.db')), saved);
  for (const { object, sha256: expected } of saved) assert.equal(sha256(readFileSync(objectPath(copy, object))), expected);
  assert.ok((await copyArchive(nass.dir, copy)).added <= 15);
  assert.equal(assertWhole(copy).length, 175);
});

test('un file eliminato proprio durante la copia non la rovina', async (t) => {
  const { nass, ada, copy } = await archive(t);
  const extra: { id: string }[] = [];
  for (let i = 0; i < 12; i++) extra.push(await ada.upload(`${i}.bin`, noise(1000)));
  let isFirst = true;
  const done = await copyArchive(nass.dir, copy, {
    progress: () => {
      if (!isFirst) return;
      isFirst = false;
      // Come fa il cestino: prima la riga, poi il contenuto.
      for (const { id } of extra) {
        const object = objectOf(nass, id);
        nass.ctx.db.run('DELETE FROM files WHERE id = ?', id);
        rmSync(nass.ctx.store.object(object));
      }
    },
  });
  assert.deepEqual([done.files, done.missing, done.damaged], [5, [], []]);
  assertWhole(copy);
});

test('ciò che nell\'archivio manca o è rovinato si dice per nome, e nella copia non prende il posto di quello buono', async (t) => {
  const { nass, ada, bea, copy } = await archive(t);
  const docs = nass.klass('files', 'Foto', { [ada.id]: 'va**' });
  const [good, bad, lost] = [await ada.upload('Buona.jpg', 'contenuto buono', { class_ids: [docs] }), await ada.upload('Rovinata.jpg', 'contenuto vero', { class_ids: [docs] }), await bea.upload('Lettera privata.txt', 'cara')];
  await copyArchive(nass.dir, copy, {});
  rmSync(objectPath(copy, objectOf(nass, bad.id)));
  rmSync(objectPath(copy, objectOf(nass, lost.id)));

  writeFileSync(nass.ctx.store.object(objectOf(nass, good.id)), 'contenuto matto');
  writeFileSync(nass.ctx.store.object(objectOf(nass, bad.id)), 'contenuto fint');
  rmSync(nass.ctx.store.object(objectOf(nass, lost.id)));
  const env = { ...envOf(nass), ...elsewhere(join(copy, '..')) };
  const { out } = await expect(1, /di 2 file il contenuto manca o è rovinato/, ['copia', copy], env);
  assert.match(out, /«Rovinata\.jpg»/);
  assert.match(out, /un file privato di Bea/);
  assert.doesNotMatch(out, /Lettera/, 'di un file privato non si dice il nome');
  assert.equal(nass.ctx.settings.fresh('last_backup_at'), null, 'una copia incompleta non conta come fatta');
  assert.equal(readFileSync(objectPath(copy, objectOf(nass, good.id)), 'utf8'), 'contenuto buono', 'la copia buona resta');
  assert.equal(readFileSync(`${objectPath(copy, objectOf(nass, bad.id))}.danneggiato`, 'utf8'), 'contenuto fint');

  // Il disco si riprende, o qualcuno rimette il file: il pezzo rovinato sparisce.
  writeFileSync(nass.ctx.store.object(objectOf(nass, bad.id)), 'contenuto vero');
  writeFileSync(nass.ctx.store.object(objectOf(nass, lost.id)), 'cara');
  await expect(0, /aggiornata/, ['copia', copy], env);
  assertWhole(copy);
  assert.ok(Date.now() - nass.ctx.settings.fresh('last_backup_at')! < 60_000);
});

test('un contenuto che si rovina nella copia: controlla lo trova, e la copia dopo lo riprende', async (t) => {
  const { nass, ada, copy } = await archive(t);
  const docs = nass.klass('files', 'Foto', { [ada.id]: 'va**' });
  const [bad, short] = [await ada.upload('Rovinata.jpg', 'contenuto vero', { class_ids: [docs] }), await ada.upload('Corta.jpg', 'contenuto intero', { class_ids: [docs] })].map(({ id }) => objectOf(nass, id)) as [string, string];
  await copyArchive(nass.dir, copy);
  // Lungo uguale: dalle dimensioni non si vede.
  writeFileSync(objectPath(copy, bad), 'contenuto fint');
  writeFileSync(objectPath(copy, short), 'contenuto');
  assert.equal((await copyArchive(nass.dir, copy)).added, 1, 'da sola si accorge soltanto di quella corta');

  const env = envOf(nass);
  const { out } = await expect(1, /«Rovinata\.jpg»: il contenuto è rovinato \(.*\.danneggiato\)/, ['controlla', copy, '--sha256'], env);
  assert.match(out, /Per rimettere a posto la copia: {2}nass copia /);
  await expect(1, /«Rovinata\.jpg»: il contenuto è rovinato/, ['controlla', copy], env);
  await expect(0, /Aggiunti 1 /, ['copia', copy], env);
  await expect(0, /Tutto a posto/, ['controlla', copy, '--sha256'], env);
  assertWhole(copy);
  assert.deepEqual(objectNames(copy).filter((name) => name.length > 26), [], 'il pezzo rovinato è sparito');

  // Nell'archivio vero non si rinomina nulla: lì il file, anche rovinato, si deve poter aprire.
  writeFileSync(nass.ctx.store.object(bad), 'contenuto fint');
  const live = await expect(1, /«Rovinata\.jpg»: il contenuto è rovinato/, ['controlla', '--sha256'], env);
  assert.doesNotMatch(live.out, /danneggiato|rimettere a posto la copia/);
  assert.ok(existsSync(nass.ctx.store.object(bad)));
});

test('se si rovina il database della copia, non si consiglia di toccare quello del server', async (t) => {
  const { nass, copy, home } = await archive(t);
  await copyArchive(nass.dir, copy);
  const env = envOf(nass);
  // Anche il byte che direbbe se ci ha lavorato un server.
  const damage = (): void => writeFileSync(join(copy, 'nass.db'), noise(50_000).fill(2, 18, 20));
  const isCopyOnly = new RegExp(`Il database della copia in ${copy} è rovinato\\. Per rifarla: {2}nass copia ${copy}`);
  damage();
  for (const args of [['controlla', copy], ['controlla', copy, '--sha256']]) {
    const { err } = await expect(1, isCopyOnly, args, env);
    assert.doesNotMatch(err, /copie notturne/);
  }
  await expect(1, isCopyOnly, ['esporta', join(home, 'fuori')], { ...env, NASS_DATA_DIR: copy });
  await expect(1, /Il database in .* è rovinato: da lì non si può ripristinare/, ['ripristina', copy], { NASS_DATA_DIR: join(home, 'nuovo') });
  assert.ok(!existsSync(join(home, 'nuovo', 'nass.db')));
  await expect(0, /è aggiornata/, ['copia', copy], env);
  assertWhole(copy);
});

test('una copia su cui ora lavora un server si tratta da archivio vero', async (t) => {
  const { nass, ada, copy } = await archive(t);
  const { id } = await ada.upload('Rovinata.jpg', 'contenuto vero', { class_ids: [nass.klass('files', 'Foto', { [ada.id]: 'va**' })] });
  await copyArchive(nass.dir, copy);
  // Il disco dei file si è rotto, e il server è ripartito direttamente da qui.
  const db = new DatabaseSync(join(copy, 'nass.db'));
  db.exec('PRAGMA journal_mode = WAL');
  db.close();
  const env = { NASS_DATA_DIR: copy };
  const path = objectPath(copy, objectOf(nass, id));
  writeFileSync(path, 'contenuto fint');
  const { out } = await expect(1, /«Rovinata\.jpg»: il contenuto è rovinato/, ['controlla', '--sha256'], env);
  assert.doesNotMatch(out, /rimettere a posto la copia/);
  assert.ok(existsSync(path), 'anche rovinato, il file si deve poter aprire');

  const file = openSync(join(copy, 'nass.db'), 'r+');
  writeSync(file, noise(40_000), 0, 40_000, 4096);
  closeSync(file);
  await expect(1, /rimetti una delle copie notturne/, ['controlla'], env);
});

test('un archivio svuotato non svuota la copia', async (t) => {
  const { nass, ada, copy } = await archive(t);
  const many = Array.from({ length: 40 }, (_, i) => nass.file(ada.id, `${i}.txt`));
  await copyArchive(nass.dir, copy);
  for (const id of many) nass.ctx.db.run('DELETE FROM files WHERE id = ?', id);
  await expect(1, /mancano 40 dei 45 file che la copia contiene.*--conferma/, ['copia', copy], envOf(nass));
  assert.equal(assertWhole(copy).length, 45);
  await expect(0, /tolti 40/, ['copia', copy, '--conferma'], envOf(nass));
  assert.equal(assertWhole(copy).length, 5);
});

test('la cartella della copia dev\'essere vuota, o una copia di questo stesso server', async (t) => {
  const { nass, copy, home } = await archive(t);
  const photos = join(home, 'foto');
  mkdirSync(photos);
  writeFileSync(join(photos, 'vacanze.jpg'), 'x');
  await expect(1, /c'è già dell'altro/, ['copia', photos], envOf(nass));
  assert.deepEqual(readdirSync(photos), ['vacanze.jpg']);
  await refuses(copyArchive(nass.dir, join(nass.dir, 'copia')), /stessa cartella dei dati/);
  await refuses(copyArchive(nass.dir, nass.dir), /stessa cartella dei dati/);
  assert.ok(!existsSync(join(nass.dir, 'copia')));

  // Un disco appena formattato non è proprio vuoto.
  mkdirSync(join(copy, 'lost+found'), { recursive: true });
  await copyArchive(nass.dir, copy);
  const other = await startNass(t);
  await refuses(copyArchive(other.dir, copy), /copia di un altro server/);
  assertWhole(copy);

  // Chi ha acceso un server sulla copia, per prova, può averci caricato file che non stanno da nessun'altra parte.
  const used = join(home, 'usata');
  cpSync(copy, used, { recursive: true });
  new DatabaseSync(join(used, 'nass.db')).exec('PRAGMA journal_mode = WAL; CREATE TABLE prova (a)');
  await refuses(copyArchive(nass.dir, used), /Un server ha lavorato sulla copia/);
  writeFileSync(join(copy, 'copia.json'), '{');
  await refuses(copyArchive(nass.dir, copy), /non si legge/);

  const locked = join(home, 'chiusa');
  mkdirSync(locked, { mode: 0o500 });
  await refuses(copyArchive(nass.dir, join(locked, 'copia')), /Non ho i permessi per .*sudo/);
});

test('una copia per volta', async (t) => {
  const { nass, copy } = await archive(t);
  let second: Promise<unknown> | undefined;
  await copyArchive(nass.dir, copy, { progress: () => (second ??= assert.rejects(copyArchive(nass.dir, `${copy}2`), /già una copia in corso/)) });
  await second;
  await copyArchive(nass.dir, `${copy}2`);
});

test('il pannello mostra solo le copie su un altro disco', async (t) => {
  const { nass, ada, copy, home } = await archive(t);
  const { err } = await expect(0, /aggiornata/, ['copia', copy], envOf(nass));
  assert.match(err, /sta sullo stesso disco dei dati/);
  assert.equal(nass.ctx.settings.fresh('last_backup_at'), null);
  const before = Date.now();
  assert.equal((await expect(0, /aggiornata/, ['copia', copy], { ...envOf(nass), ...elsewhere(home) })).err, '');
  assert.ok(nass.ctx.settings.fresh('last_backup_at')! >= before);
  assert.ok((await ada.ok(200, 'GET', '/admin/stats')).server.last_backup_at >= before, 'il server acceso se ne accorge');
});

test('con sudo l\'archivio si apre con i permessi del suo proprietario, e poi si torna indietro', (t) => {
  const dir = temp();
  const { uid, gid } = statSync(dir);
  const calls: string[] = [];
  const real = { getuid: process.getuid, seteuid: process.seteuid, setegid: process.setegid };
  t.after(() => void Object.assign(process, real));
  Object.assign(process, { getuid: () => 0, seteuid: (id: number) => calls.push(`utente ${id}`), setegid: (id: number) => calls.push(`gruppo ${id}`) });
  assert.equal(asOwner(dir, () => calls.push('lavoro')), 3);
  // Il gruppo va cambiato per primo e rimesso per ultimo: senza essere root non si può più.
  assert.deepEqual(calls, [`gruppo ${gid}`, `utente ${uid}`, 'lavoro', 'utente 0', 'gruppo 0']);
  calls.length = 0;
  assert.throws(() => asOwner(dir, () => { throw new Error('no'); }), /no/);
  assert.deepEqual(calls.slice(-2), ['utente 0', 'gruppo 0']);
});
