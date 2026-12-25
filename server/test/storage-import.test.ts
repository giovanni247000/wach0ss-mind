import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { landscape, song } from '../scripts/contenuti.ts';
import { cleanUploads } from '../src/files/uploads.ts';
import { CHUNK } from '../src/storage/protocol.ts';
import { bench, DAY, TAKEN } from './storage-import-help.ts';
import { noise, sameBytes, stored, until } from './upload-help.ts';

// Copiare in Mind i file di un disco: dove finiscono, con che nome, e che cosa succede se lo si rifà.

test('i file entrano con le loro cartelle, le date e le classi scelte, e sul disco non cambia nulla', async (t) => {
  const b = await bench(t);
  const { nass, anna, klass } = b;
  const second = nass.klass('files', 'Famiglia');
  const disk = b.stick({
    'Leggimi.txt': 'ciao', 'DCIM/100APPLE/uno.txt': 'uno', 'DCIM/100APPLE/due.txt': 'due', 'DCIM/101APPLE/uno.txt': 'un altro uno', 'Lavoro/Preventivi/vuoto.txt': '',
    // Ciò che nell'elenco del disco non si vede non si copia nemmeno.
    '.nascosto': 'x', '.Spotlight-V100/a': 'x', 'System Volume Information/b': 'x', 'DCIM/._uno.txt': 'x', 'DCIM/Thumbs.db': 'x',
  });
  const [live, before] = [await anna.live(), nass.ctx.now()];
  const started = await b.start({ class_ids: [klass, second] });
  assert.deepEqual([started.state, started.disk.title, started.disk.about, started.finished_at], ['counting', 'Vacanze', 'Chiavetta USB da 64 GB', null]);
  const done = await b.finish();

  const bytes = 'ciao'.length + 'uno'.length + 'due'.length + 'un altro uno'.length;
  const folder = (await anna.get('/folders')).body.items.find(({ name }: { name: string }) => name === 'Vacanze');
  assert.deepEqual({ ...done, started_at: 0, finished_at: 0 }, {
    id: started.id, user_id: anna.id, disk: started.disk, state: 'done', found: { files: 5, bytes }, done: { files: 5, bytes }, skipped: { already: 0, trashed: 0, unreadable: 0 },
    current: null, left: null, error: null, started_at: 0, finished_at: 0, folder: { id: folder.id, name: 'Vacanze' },
  });
  assert.ok(before <= done.started_at && done.started_at <= done.finished_at!);

  const files = await b.tree();
  assert.deepEqual([...files.keys()], ['Vacanze/DCIM/100APPLE/due.txt', 'Vacanze/DCIM/100APPLE/uno.txt', 'Vacanze/DCIM/101APPLE/uno.txt', 'Vacanze/Lavoro/Preventivi/vuoto.txt', 'Vacanze/Leggimi.txt']);
  const one = files.get('Vacanze/DCIM/101APPLE/uno.txt')!;
  assert.deepEqual([one.modified_at, one.class_ids, one.owner_id, one.kind, one.mime], [TAKEN, [klass, second], anna.id, 'document', 'text/plain']);
  assert.equal(stored(nass, one.id).toString(), 'un altro uno');
  b.assertClean();

  // Nel registro una riga sola, e non una per file. I segnali: file e cartelle mentre arrivano, `disks` quando comincia e quando finisce.
  const { items } = await anna.ok(200, 'GET', '/admin/activity');
  assert.deepEqual(items.map((item: any) => [item.action, item.user_id, item.target_type, item.target_name, item.detail]), [['disk.import', anna.id, 'disk', 'Vacanze', { count: 5, bytes }]]);
  const signals = await live.drain();
  assert.equal(signals.filter(({ topics }) => topics.includes('disks')).length, 2);
  assert.deepEqual([signals.at(-1)!.topics, signals.at(-1)!.origin], [['disks'], null]);
  assert.ok(signals.some(({ topics }) => topics.includes('files')) && signals.some(({ topics }) => topics.includes('folders')));

  assert.equal(readFileSync(b.computer.inside(disk.parts[0]!, 'DCIM/100APPLE/uno.txt'), 'utf8'), 'uno');
  assert.match(b.computer.ran.find((line) => line.startsWith('systemd-mount'))!, /--options=ro,/);
});

test('rifarla non fa doppioni, nemmeno dopo mesi: si salta ciò che c\'è, e torna solo ciò che è stato eliminato per sempre', async (t) => {
  const b = await bench(t);
  const { nass, anna } = b;
  const disk = b.stick({ 'a/uno.txt': 'uno', 'a/due.txt': 'due', 'tre.txt': 'tre', 'quattro.txt': 'quattro' });
  assert.equal((await b.copy()).done.files, 4);
  const files = await b.tree();
  const trashed = files.get('Vacanze/a/uno.txt')!;
  await anna.ok(204, 'DELETE', `/files/${trashed.id}`);
  for (const step of [['DELETE', '/files/'], ['DELETE', '/trash/']]) await anna.ok(204, step[0]!, `${step[1]}${files.get('Vacanze/tre.txt')!.id}`);
  // Uno l'ha spostato e rinominato chi lo usa: è sempre lui.
  await anna.ok(200, 'PATCH', `/files/${files.get('Vacanze/quattro.txt')!.id}`, { name: 'quarto.txt' });

  // Passano due mesi, e i caricamenti dei telefoni si dimenticano.
  const { now } = nass.ctx;
  (nass.ctx as { now: () => number }).now = () => now() + 60 * DAY;
  await cleanUploads(nass.ctx);
  // La chiavetta è stata staccata e riattaccata: per il computer è un altro disco.
  b.computer.yank(disk);
  const again = b.computer.replug(disk);

  const second = await b.copy();
  assert.deepEqual([second.state, second.found, second.done, second.skipped], ['done', { files: 4, bytes: 3 }, { files: 1, bytes: 3 }, { already: 2, trashed: 1, unreadable: 0 }]);
  assert.deepEqual(await b.names(), ['Vacanze/a/due.txt', 'Vacanze/quarto.txt', 'Vacanze/tre.txt']);

  // Cambiato sul disco: è un altro contenuto, e il primo resta com'è.
  b.put(again, { 'a/due.txt': ' cambiato' }, TAKEN + DAY);
  assert.deepEqual((await b.copy()).skipped, { already: 2, trashed: 1, unreadable: 0 });
  const both = [...(await b.tree()).values()].filter(({ name }) => name === 'due.txt');
  assert.deepEqual(both.map(({ id }) => stored(nass, id).toString()).sort(), ['due', 'due cambiato']);

  // Non c'è più niente da copiare: non è un errore, e il registro non ne parla.
  const last = await b.copy();
  assert.deepEqual([last.state, last.found, last.done, last.folder?.name], ['done', { files: 4, bytes: 0 }, { files: 0, bytes: 0 }, 'Vacanze']);
  assert.equal((await anna.ok(200, 'GET', '/admin/activity')).items.filter(({ action }: any) => action === 'disk.import').length, 3);
  // Chi importa per sé la stessa chiavetta ha i suoi.
  const bea = nass.user('bea', { role: 'admin' });
  await b.ask({}, bea);
  assert.equal((await b.finish()).done.files, 4);
});

test('una scheda si riconosce anche in un altro lettore, e nello stesso lettore non si confonde con un\'altra', async (t) => {
  const b = await bench(t);
  const files = { 'DCIM/IMG_0001.txt': 'mare', 'DCIM/IMG_0002.txt': 'neve' };
  let card = b.stick(files, 'CANON', { uuid: '1111-1111' });
  assert.equal((await b.copy()).done.files, 2);
  b.computer.yank(card);
  card = b.stick(files, 'CANON', { uuid: '1111-1111', serial: 'S2' });
  assert.deepEqual((await b.copy()).skipped, { already: 2, trashed: 0, unreadable: 0 });
  b.computer.yank(card);
  b.stick(files, 'CANON', { uuid: '2222-2222' });
  assert.equal((await b.copy()).done.files, 2);
});

test('un disco FAT32 non dice di quale fuso sono le date: valgono in quello di chi guarda, e un file resta lo stesso da ogni fuso', async (t) => {
  const b = await bench(t);
  const winter = Date.UTC(2024, 0, 14, 10, 30, 20);
  const disk = b.stick({ 'estate.txt': 'mare' }, 'Vacanze', { fstype: 'vfat' });
  b.put(disk, { 'inverno.txt': 'neve' }, winter);
  const from = async (zone: string, path: string, body?: object) => (await b.anna.fetch(path, { headers: { 'Time-Zone': zone, 'Content-Type': 'application/json' }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) })).json() as Promise<any>;
  const part = (await b.look()).disks[1].parts[0].id;
  const [hour, dates] = [60 * 60_000, [TAKEN - 2 * 60 * 60_000, winter - 60 * 60_000]];
  const listed = await from('Europe/Zurich', `/admin/disks/files?part=${part}`);
  assert.deepEqual(listed, { entries: [{ name: 'estate.txt', kind: 'file', size: 4, modified_at: dates[0] }, { name: 'inverno.txt', kind: 'file', size: 4, modified_at: dates[1] }], next: null, skipped: 0, hidden: 0, mind: false });
  assert.equal((await from('Asia/Tokyo', `/admin/disks/files?part=${part}`)).entries[0].modified_at, TAKEN - 9 * hour);

  const order = { part, path: [], names: null, class_ids: [b.klass] };
  await from('Europe/Zurich', '/admin/disks/import', order);
  assert.equal((await b.finish()).done.files, 2);
  assert.deepEqual([...(await b.tree()).values()].map(({ modified_at: at }) => at), dates);
  await from('Asia/Tokyo', '/admin/disks/import', order);
  assert.equal((await b.finish()).skipped.already, 2);
  // Gli altri formati lo dicono: la data è quella, da qualunque fuso.
  b.computer.yank(disk);
  b.stick({ 'estate.txt': 'mare' });
  const other = (await b.look()).disks[1].parts[0].id;
  assert.equal((await from('Asia/Tokyo', `/admin/disks/files?part=${other}`)).entries[0].modified_at, TAKEN);
});

test('si copiano le voci scelte, con tutto ciò che contengono, nella stessa cartella che hanno sul disco', async (t) => {
  const b = await bench(t);
  b.stick({ 'DCIM/uno/a.txt': 'a', 'DCIM/uno/dentro/b.txt': 'b', 'DCIM/due/c.txt': 'c', 'DCIM/d.txt': 'd', 'DCIM/e.txt': 'e', 'fuori.txt': 'f' });
  const done = await b.copy({ path: ['DCIM'], names: ['uno', 'd.txt', 'd.txt'] });
  assert.deepEqual([done.found, done.skipped.unreadable], [{ files: 3, bytes: 3 }, 0]);
  assert.deepEqual(await b.names(), ['Vacanze/DCIM/d.txt', 'Vacanze/DCIM/uno/a.txt', 'Vacanze/DCIM/uno/dentro/b.txt']);
  // Una voce che intanto è sparita si conta tra ciò che non si legge: chi l'ha scelta deve saperlo.
  const missing = await b.copy({ path: ['DCIM'], names: ['e.txt', 'sparito.txt'] });
  assert.deepEqual([missing.state, missing.done.files, missing.skipped, missing.found.files], ['done', 1, { already: 0, trashed: 0, unreadable: 1 }, 2]);
  // Una cartella sola, dalla sua pagina.
  assert.deepEqual((await b.copy({ path: ['DCIM', 'due'] })).done, { files: 1, bytes: 1 });
  assert.deepEqual((await b.names()).filter((name) => name.includes('due')), ['Vacanze/DCIM/due/c.txt']);
});

test('nomi difficili: accenti di un Mac, emoji, nomi che Mind cambia o che per Mind sono uguali, cartelle troppo profonde', async (t) => {
  const b = await bench(t);
  const nfd = 'Università'.normalize('NFD');
  const deep = Array.from({ length: 45 }, (_, i) => `c${i + 1}`);
  const long = `${'è'.repeat(120)}.txt`;
  b.stick({
    [`${nfd}/perché.txt`.normalize('NFD')]: 'accenti', 'Mare 🏖️/👨‍👩‍👧 noi.txt': 'emoji', 'fine. /nome \\ strano.txt ': 'pulito', '\u200e/\u200e': 'vuoto', [long]: 'lungo',
    'Foto/a.txt': '1', 'Foto\u200e/a.txt': '2', 'Foto/a\u200e.txt': '3', [`${deep.join('/')}/giù.txt`]: 'in fondo', [`${deep.slice(0, 41).join('/')}/quasi.txt`]: 'quasi',
  });
  // Il nome torna al disco com'è scritto lì, altrimenti non si troverebbe più.
  const { disks } = await b.look();
  const root = await b.anna.ok(200, 'GET', `/admin/disks/files?part=${disks[1].parts[0].id}`);
  assert.ok(root.entries.some(({ name }: { name: string }) => name === nfd));
  const inside = await b.anna.ok(200, 'GET', `/admin/disks/files?part=${disks[1].parts[0].id}&path=${encodeURIComponent(nfd)}`);
  assert.equal(inside.entries.length, 1);
  assert.equal((await b.copy({ path: [nfd] })).done.files, 1);
  assert.equal((await b.copy({ names: [nfd] })).skipped.already, 1);

  const done = await b.copy();
  assert.deepEqual([done.state, done.found.files, done.done.files, done.skipped], ['done', 10, 9, { already: 1, trashed: 0, unreadable: 0 }]);
  const files = await b.tree();
  const text = (name: string): string => stored(b.nass, files.get(name)!.id).toString();
  assert.deepEqual([text('Vacanze/Università/perché.txt'), text('Vacanze/Mare 🏖️/👨‍👩‍👧 noi.txt'), text('Vacanze/fine/nome - strano.txt'), text('Vacanze/Senza nome/Senza nome'), text(`Vacanze/${long.normalize('NFC')}`)], ['accenti', 'emoji', 'pulito', 'vuoto', 'lungo']);
  // Due cartelle con lo stesso nome per Mind diventano una, e i file ci stanno tutti e tre: l'app File li distingue da sola.
  const same = [...files].filter(([name]) => name.startsWith('Vacanze/Foto/'));
  assert.deepEqual([same.map(([, file]) => file.name), same.map(([, { id }]) => stored(b.nass, id).toString()).sort()], [['a.txt', 'a.txt', 'a.txt'], ['1', '2', '3']]);
  // Mind arriva a 40 cartelle una dentro l'altra, compresa quella con il nome del disco: ciò che sta più in fondo resta nell'ultima.
  const last = `Vacanze/${deep.slice(0, 39).join('/')}`;
  assert.deepEqual([text(`${last}/giù.txt`), text(`${last}/quasi.txt`)], ['in fondo', 'quasi']);
  b.assertClean();
});

test('una data che Mind non accetta diventa quella di oggi, e la volta dopo il file si riconosce lo stesso', async (t) => {
  const b = await bench(t);
  const disk = b.stick({});
  b.put(disk, { 'antico.txt': 'a' }, Date.UTC(1871, 0));
  // Il disco su cui girano le prove può non conoscere date così: ext4 le porta al 1901, e allora va bene quella.
  const oldest = statSync(b.computer.inside(disk.parts[0]!, 'antico.txt')).mtimeMs;
  b.put(disk, { 'futuro.txt': 'f' }, Date.UTC(2310, 5));
  b.put(disk, { 'nonni.txt': 'n' }, Date.UTC(1948, 5, 2));
  const before = b.nass.ctx.now();
  await b.copy();
  const files = await b.tree();
  const dateOf = (name: string): number => files.get(`Vacanze/${name}`)!.modified_at;
  assert.ok(oldest > Date.UTC(1900, 0) ? dateOf('antico.txt') === oldest : dateOf('antico.txt') >= before);
  assert.ok(dateOf('futuro.txt') >= before);
  assert.equal(dateOf('nonni.txt'), Date.UTC(1948, 5, 2));
  assert.equal((await b.copy()).skipped.already, 3);
});

test('una cartella con più di mille voci si legge a pagine, e i conti tornano', async (t) => {
  const b = await bench(t);
  const disk = b.stick({ 'tanti/a.txt': 'a', 'tanti/b.txt': 'b', 'tanti/cartella 7/x.txt': 'x', 'tanti/cartella 1001/y.txt': 'y' });
  for (let i = 0; i < 1003; i++) mkdirSync(b.computer.inside(disk.parts[0]!, `tanti/cartella ${i}`), { recursive: true });
  const { client } = b.nass.ctx.disks;
  const pages: string[] = [];
  client.ask = (async (op: 'folder', ask: { path: string[]; from: number }, signal: AbortSignal) => {
    if (op === 'folder' && ask.path.length === 1) pages.push(`${ask.from}`);
    return Object.getPrototypeOf(client).ask.call(client, op, ask, signal);
  }) as never;
  const done = await b.copy({ names: ['tanti'] });
  assert.deepEqual([done.state, done.found.files, done.done.files], ['done', 4, 4]);
  assert.deepEqual(pages, ['0', '1000', '0', '1000']);
  assert.deepEqual(await b.names(), ['Vacanze/tanti/a.txt', 'Vacanze/tanti/b.txt', 'Vacanze/tanti/cartella 1001/y.txt', 'Vacanze/tanti/cartella 7/x.txt']);
  // Le cartelle vuote in Mind non nascono.
  assert.equal((await b.anna.ok(200, 'GET', '/folders')).items.length, 4);
});

test('un file grande arriva un pezzo alla volta, e si vede a che punto è', async (t) => {
  const b = await bench(t);
  const disk = b.stick({ 'film.bin': '' });
  const film = noise(3 * CHUNK + 12_345);
  writeFileSync(b.computer.inside(disk.parts[0]!, 'film.bin'), film);
  const asked: number[] = [];
  const hold = b.hold('film.bin', 3 * CHUNK);
  const { read } = b.nass.ctx.disks.client;
  b.nass.ctx.disks.client.read = (part, path, offset, length, signal) => {
    asked.push(offset);
    assert.ok(length <= CHUNK);
    return read(part, path, offset, length, signal);
  };
  await b.start();
  await hold.reached();
  // Mentre si aspetta l'ultimo pezzo si finiscono di scrivere gli altri.
  await until('si scrivono i primi tre', async () => (await b.anna.ok(200, 'GET', '/admin/disks/pulse')).import.done.bytes === 3 * CHUNK);
  const { import: half } = await b.anna.ok(200, 'GET', '/admin/disks/pulse');
  assert.deepEqual([half.state, half.current, half.found, half.done], ['running', 'film.bin', { files: 1, bytes: film.length }, { files: 0, bytes: 3 * CHUNK }]);
  assert.ok(Number.isInteger(half.left) && half.left >= 0, `quanto manca: ${half.left}`);
  hold.release();
  assert.equal((await b.finish()).state, 'done');
  assert.deepEqual(asked, [0, CHUNK, 2 * CHUNK, 3 * CHUNK]);
  sameBytes(stored(b.nass, (await b.tree()).get('Vacanze/film.bin')!.id), film);
});

test('foto e musica si guardano come quelle arrivate da un telefono: misure, anteprima, titolo e durata', async (t) => {
  const b = await bench(t);
  if (!b.nass.ctx.media.features.media) return t.skip('manca ffprobe');
  const disk = b.stick({ 'lago.png': '', 'faro.wav': '' });
  const inside = (name: string): string => b.computer.inside(disk.parts[0]!, name);
  writeFileSync(inside('lago.png'), landscape(3, ['#2C5F8A', '#F2B880', '#2F5D50'], 60, 40));
  writeFileSync(inside('faro.wav'), song({ title: 'Il faro', artist: 'Onde', album: 'Bassa marea', track: 2 }, [[57, 60, 64]], 1));
  await b.copy();
  const files = await b.tree();
  const [photo, music] = ['lago.png', 'faro.wav'].map((name) => files.get(`Vacanze/${name}`)!.id);
  const media = async (id: string | undefined): Promise<any> => (await b.anna.ok(200, 'GET', `/files/${id}`)).media;
  await until('si guardano tutti e due', async () => (await media(photo))?.width && (await media(music))?.duration, 10_000);
  const { title, artist, album, track, duration } = await media(music);
  assert.deepEqual([(await media(photo)).height, title, artist, album, track, Math.round(duration)], [40, 'Il faro', 'Onde', 'Bassa marea', 2, 1]);
  const thumbnail = await b.anna.fetch(`/files/${photo}/thumbnail?size=small`);
  assert.deepEqual([thumbnail.status, thumbnail.headers.get('content-type')], [200, 'image/jpeg']);
});

test('ciò che è cambiato dopo il conteggio entra com\'è adesso, e ciò che non c\'è più si conta', async (t) => {
  const b = await bench(t);
  const disk = b.stick({ 'a.txt': 'a', 'b.txt': 'prima', 'c.txt': 'c', 'd.txt': 'd' });
  const inside = (name: string): string => b.computer.inside(disk.parts[0]!, name);
  const hold = b.hold('a.txt');
  await b.start();
  await hold.reached();
  b.put(disk, { 'b.txt': ' e dopo' }, TAKEN + DAY);
  rmSync(inside('c.txt'));
  hold.release();
  const done = await b.finish();
  assert.deepEqual([done.state, done.found, done.done, done.skipped.unreadable], ['done', { files: 4, bytes: 14 }, { files: 3, bytes: 14 }, 1]);
  const file = (await b.tree()).get('Vacanze/b.txt')!;
  assert.deepEqual([stored(b.nass, file.id).toString(), file.modified_at], ['prima e dopo', TAKEN + DAY]);
  assert.equal(statSync(inside('b.txt')).size, 12);
  // Ci si ricorda di com'era quando è entrato: la volta dopo non è nuovo.
  assert.deepEqual((await b.copy()).skipped, { already: 3, trashed: 0, unreadable: 0 });
  b.assertClean();
});
