import { strict as assert } from 'node:assert';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { dailyBackup, objectPath, restoreArchive, snapshot } from '../src/backup.ts';
import { copyArchive } from '../src/copy.ts';
import { archive, assertWhole, envOf, expect, modeOf, objectOf, refuses, rows, wake } from './cli-help.ts';
import { Client, startNass, type Reply } from './help.ts';
import { noise, sha256, until } from './upload-help.ts';

test('copia mentre gli altri caricano ed eliminano, poi ripristino: ogni file torna com\'era', async (t) => {
  const { nass, ada, bea, copy, home } = await archive(t);
  const { fingerprint } = nass.ctx.tls!;
  const { cursor } = await ada.ok(200, 'GET', '/sync/files');
  assert.equal((await ada.ok(200, 'GET', `/sync/files?cursor=${cursor}`)).reset, false);

  // Intanto due persone lavorano senza fermarsi.
  let working = true;
  const originals = new Map<string, Buffer>();
  const work = async (person: Client): Promise<void> => {
    for (let i = 0; working; i++) {
      const bytes = noise((i * 7919) % 200_000);
      const { id } = await person.upload(`${person.id}-${i}.bin`, bytes);
      originals.set(id, bytes);
      if (i % 3 === 0) {
        await person.ok(204, 'DELETE', `/files/${id}`);
        if (i % 6 === 0) await person.ok(204, 'DELETE', `/trash/${id}`);
      }
    }
  };
  const workers = [work(ada), work(bea)];
  await until('qualche file', () => originals.size > 10);
  for (let i = 0; i < 2; i++) {
    await expect(0, /La copia in .* è aggiornata/, ['copia', copy], envOf(nass));
    assert.ok(assertWhole(copy).length > 5);
  }
  working = false;
  await Promise.all(workers);

  await expect(0, /aggiornata/, ['copia', copy], envOf(nass));
  const saved = assertWhole(copy);
  assert.deepEqual(saved.map((file) => file.id), nass.ctx.db.all<{ id: string }>('SELECT id FROM files ORDER BY id').map((row) => row.id), 'ora che nessuno lavora, c\'è tutto');
  assert.deepEqual(readdirSync(join(nass.dir, 'backups')), ['copia.lock'], 'sul disco dei dati non restano avanzi');
  assert.equal(modeOf(join(copy, 'nass.db')), '600');
  assert.equal(modeOf(join(copy, 'tls/key.pem')), '600');

  const dir = join(home, 'nuovo');
  await expect(0, /Ho rimesso l'archivio di «Mind»/, ['ripristina', copy], { NASS_DATA_DIR: dir });
  assertWhole(dir);
  const again = await wake(t, dir);
  assert.equal(again.ctx.settings.get('server_id'), nass.ctx.settings.get('server_id'));
  assert.equal(again.ctx.tls!.fingerprint, fingerprint, 'gli iPhone non vanno ricollegati');
  // La stessa sessione, con lo stesso accesso di prima, ritrova gli stessi byte.
  const phone = Object.assign(Object.create(Object.getPrototypeOf(ada)), ada, { base: again.base }) as Client;
  let compared = 0;
  for (const { id, sha256: expected } of saved) {
    const reply = await phone.fetch(`/files/${id}/content`);
    if (reply.status === 404) continue; // nel cestino
    assert.equal(reply.status, 200);
    const bytes = Buffer.from(await reply.arrayBuffer());
    assert.equal(sha256(bytes), expected);
    if (originals.has(id)) assert.ok(bytes.equals(originals.get(id)!));
    compared++;
  }
  assert.ok(compared > 5);
  assert.equal((await phone.ok(200, 'GET', `/sync/files?cursor=${cursor}`)).reset, true, 'chi si sincronizzava riparte da capo');
});

test('dopo un ripristino nessuna revisione torna uguale a una già data', async (t) => {
  const { nass, ada, copy, home } = await archive(t);
  const studio = nass.klass('calendar', 'Studio', { [ada.id]: 'va**' });
  const still = await ada.upload('Mai toccato.txt', 'sempre uguale');
  const file = await ada.upload('Bilancio.txt', 'gennaio');
  const at = Date.UTC(2026, 11, 28, 9);
  const event = await ada.ok(201, 'POST', '/calendar/events', { class_id: studio, title: 'Riunione', all_day: false, start: at, end: at + 3_600_000, tz: 'Europe/Rome' });
  await copyArchive(nass.dir, copy);

  // Dopo la copia: una stesura e un titolo che andranno persi, ma che un telefono ha già visto.
  const save = (who: Client, content: string, base_rev: number): Promise<{ rev: number }> => who.upload('Bilancio.txt', content, { replace_file_id: file.id, base_rev });
  const rename = (who: Client, title: string, rev: number): Promise<Reply> => who.patch(`/calendar/events/${event.id}`, { title, rev });
  assert.equal((await save(ada, 'prima stesura', 1)).rev, 2);
  assert.equal((await rename(ada, 'Riunione spostata', 1)).body.events[0].rev, 2);
  const seen = (await ada.fetch(`/files/${file.id}/content`)).headers.get('etag')!;

  const dir = join(home, 'dischi/nuovo');
  await restoreArchive(copy, dir);
  const again = await wake(t, dir);
  const back = new Client(again.base, ada.id, ada.token, ada.session);
  assert.equal((await back.ok(200, 'GET', `/files/${still.id}`)).rev, 1, 'chi ha già i file che nessuno tocca non li riscarica');
  assert.ok((await save(back, 'stesura definitiva', 1)).rev > 2);
  const answer = await back.fetch(`/files/${file.id}/content`, { headers: { 'If-None-Match': seen } });
  assert.deepEqual([answer.status, await answer.text()], [200, 'stesura definitiva'], 'la stesura persa non passa per buona');
  await assert.rejects(save(back, 'scritto sopra quella persa', 2), /409.*conflict/);
  assert.ok((await rename(back, 'Riunione confermata', 1)).body.events[0].rev > 2);
  assert.equal((await rename(back, 'Titolo vecchio', 2)).body.error.code, 'conflict');
});

test('ripristinando una copia con contenuti rovinati, quelli che restano arrivano comunque', async (t) => {
  const { nass, ada, copy, home } = await archive(t);
  const bad = objectOf(nass, (await ada.upload('Rovinata.txt', 'vero')).id);
  writeFileSync(nass.ctx.store.object(bad), 'fint');
  await copyArchive(nass.dir, copy);
  const gone = objectOf(nass, (await ada.upload('Persa.txt', 'persa')).id);
  await copyArchive(nass.dir, copy);
  rmSync(objectPath(copy, gone));
  const dir = join(home, 'nuovo');
  const { out } = await expect(1, /di 2 file il contenuto manca o è rovinato/, ['ripristina', copy], { NASS_DATA_DIR: dir });
  assert.match(out, /un file privato di Ada/);
  assert.equal(readFileSync(objectPath(dir, bad), 'utf8'), 'fint', 'meglio un file rovinato di nessun file');
  assert.equal(rows(join(dir, 'nass.db')).length, 7);
});

test('ripristinare non sovrascrive mai un archivio, e vuole il server spento', async (t) => {
  const { nass, copy, home } = await archive(t);
  await copyArchive(nass.dir, copy);
  await expect(1, /c'è già un archivio, con 2 utenti e 5 file/, ['ripristina', copy], envOf(nass));
  await refuses(restoreArchive(nass.dir, nass.dir), /è la cartella dei dati/);
  for (const from of [home, join(home, 'non-esiste')]) await refuses(restoreArchive(from, join(home, 'altro')), /non c'è una copia di Mind/);

  // Quello vuoto che crea l'installazione invece si può sostituire, ma non mentre il server lo usa.
  const fresh = await startNass(t);
  await refuses(restoreArchive(copy, fresh.dir), /Il server è acceso/);
  assert.equal(rows(join(fresh.dir, 'nass.db')).length, 0);
  const dir = join(home, 'installato');
  await expect(0, /creato l'archivio/, ['crea'], { NASS_DATA_DIR: dir });
  const { out } = await expect(0, /Il database di prima è in/, ['ripristina', copy], { NASS_DATA_DIR: dir, NASS_SERVER_ID: 'quello-di-prima' });
  assert.match(out, new RegExp(`NASS_SERVER_ID=${nass.ctx.settings.get('server_id')}`));
  assert.equal((await wake(t, dir)).ctx.tls!.fingerprint, nass.ctx.tls!.fingerprint, 'il certificato è quello della copia, non quello appena creato');

  // Chi si è già configurato, per scegliere i dischi dal browser, non ha ancora nulla da perdere; chi ha scritto anche solo una spesa sì.
  const [blank, used, spent] = ['configurato', 'usato', 'speso'].map((name) => join(home, name)) as [string, string, string];
  for (const folder of [blank, used, spent]) {
    await expect(0, /creato l'archivio/, ['crea'], { NASS_DATA_DIR: folder });
    const young = await wake(t, folder);
    const boss = young.user('capo', { role: 'admin' });
    if (folder === used) await boss.ok(201, 'POST', '/playlists', { name: 'Estate' });
    const costs = young.klass('expenses', 'Casa', { [boss.id]: 'va**' });
    if (folder === spent) await boss.ok(201, 'POST', '/expenses', { title: 'Luce', class_id: costs, amount: 4990, currency: 'CHF', date: '2026-12-28' });
    await young.app.close();
  }
  assert.equal((await restoreArchive(copy, blank)).files, 5);
  for (const folder of [used, spent]) await refuses(restoreArchive(copy, folder), /c'è già un archivio, con 1 utente e 0 file/);

  const newer = join(home, 'futura');
  cpSync(copy, newer, { recursive: true });
  const db = new DatabaseSync(join(newer, 'nass.db'));
  db.exec('PRAGMA user_version = 999');
  db.close();
  await refuses(restoreArchive(newer, join(home, 'altro')), /versione più nuova di Mind/);
  assert.ok(!existsSync(join(home, 'altro/nass.db')));
});

test('un ripristino interrotto si riprende, e fino ad allora il server non parte', async (t) => {
  const { nass, copy, home } = await archive(t);
  await copyArchive(nass.dir, copy);
  const dir = join(home, 'nuovo');
  await assert.rejects(restoreArchive(copy, dir, () => { throw new Error('corrente staccata'); }), /corrente staccata/);
  assert.ok(!existsSync(join(dir, 'nass.db')));
  // Un pezzo del database di prima, rimasto solo: SQLite lo applicherebbe a quello nuovo.
  writeFileSync(join(dir, 'nass.db-wal'), noise(5000));
  const done = await restoreArchive(copy, dir);
  assert.deepEqual([done.files, done.missing, done.damaged, done.replaced, done.strays], [5, [], [], null, 0]);
  rmSync(join(dir, 'backups'), { recursive: true });
  assertWhole(dir);
});

test('si può ripristinare anche la cartella dei dati di un disco vecchio, con il suo server acceso', async (t) => {
  const { nass, home } = await archive(t);
  const dir = join(home, 'nuovo');
  const done = await restoreArchive(nass.dir, dir);
  assert.equal(done.files, 5);
  assert.equal(done.hasIdentity, true);
  assertWhole(dir);
});

test('anche le copie messe da parte per un aggiornamento o un ripristino durano due settimane', async (t) => {
  let now = Date.now();
  const nass = await startNass(t, { now: () => now });
  const dir = join(nass.dir, 'backups');
  const aside = ['prima-del-ripristino-20261225031500.db', 'versione-1.0.0.db', 'versione-1.0.0.db-wal'];
  for (const name of [...aside, 'mia.db']) {
    writeFileSync(join(dir, name), 'x');
    utimesSync(join(dir, name), 0, 0); // il database era fermo da anni: conta quando è finito lì
  }
  const left = (): string[] => readdirSync(dir).filter((name) => !name.startsWith('nass-')).sort();
  await dailyBackup(nass.ctx);
  now += 13 * 86_400_000;
  await dailyBackup(nass.ctx);
  assert.deepEqual(left(), ['mia.db', ...aside]);
  now += 2 * 86_400_000;
  await dailyBackup(nass.ctx);
  assert.deepEqual(left(), ['mia.db']);
});

test('se si rovina il database, una copia notturna rimette i nomi al loro posto', async (t) => {
  const { nass, ada, home } = await archive(t);
  const dir = join(home, 'dati');
  await dailyBackup(nass.ctx);
  const [night] = readdirSync(join(nass.dir, 'backups'));
  const late = await ada.upload('Arrivato dopo.txt', 'dopo');
  const object = objectOf(nass, late.id);
  // Lo stesso archivio, con il server spento e il database rovinato.
  cpSync(nass.dir, dir, { recursive: true });
  for (const suffix of ['-wal', '-shm']) rmSync(join(dir, `nass.db${suffix}`), { force: true });
  writeFileSync(join(dir, 'nass.db'), noise(50_000));
  await expect(1, /Il database è rovinato/, ['stato'], { NASS_DATA_DIR: dir });

  const { out } = await expect(0, /Ho rimesso l'archivio/, ['ripristina', join(dir, 'backups', night!)], { NASS_DATA_DIR: dir });
  assert.match(out, /Il database di prima è in .*prima-del-ripristino/);
  assert.match(out, /1 contenuti di cui questa copia non sa nulla/);
  assert.equal(rows(join(dir, 'nass.db')).length, 5);
  assert.ok(existsSync(objectPath(dir, object)));
  const again = await wake(t, dir);
  assert.equal(again.ctx.tls!.fingerprint, nass.ctx.tls!.fingerprint);

  // La pulizia mette da parte ciò che non riconosce. Se poi salta fuori una copia più recente, torna al suo posto.
  const later = join(home, 'più-recente.db');
  snapshot(join(nass.dir, 'nass.db'), later);
  mkdirSync(join(dir, 'lost/20261201'), { recursive: true });
  renameSync(objectPath(dir, object), join(dir, 'lost/20261201', object));
  await again.app.close();
  const newest = await restoreArchive(later, dir);
  assert.deepEqual([newest.files, newest.missing, newest.strays], [6, [], 0]);
  assert.equal(readFileSync(objectPath(dir, object), 'utf8'), 'dopo');

  const stranger = join(home, 'altro');
  await expect(0, /creato/, ['crea'], { NASS_DATA_DIR: stranger });
  await expect(1, /è di un altro archivio/, ['ripristina', join(dir, 'backups', night!)], { NASS_DATA_DIR: stranger });
});

