import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { FolderJson } from '../src/files/folders.ts';
import type { FileJson } from '../src/files/model.ts';
import { addFile, assertUniqueNames, Phone, readAll, sorted } from './file-help.ts';
import { startNass, type Nass } from './help.ts';

/** Un id con le ultime quattro lettere scelte: due omonimi con lo stesso finale sono rarissimi, ma non impossibili. */
const idOf = (n: number, tail: string): string => `01mam${String(n).padStart(17, '0')}${tail}`;
const whole = (id: string): string => `${id}\u200e`;

/** Bea con il suo telefono sempre aggiornato. `after` fa una cosa e restituisce ciò che il telefono ne ha saputo. */
async function table(nass: Nass) {
  const [bea, ciro] = [nass.user('bea'), nass.user('ciro')];
  const doc = nass.klass('files', 'Documenti', { [bea.id]: 'va**', [ciro.id]: 'va**' });
  const phone = new Phone(bea);
  const names = async (): Promise<Record<string, string>> => {
    const files = await readAll(bea, '/files');
    const folders = (await bea.ok<{ items: FolderJson[] }>(200, 'GET', '/folders')).items;
    assertUniqueNames(files, folders, 'nomi');
    assert.deepEqual(sorted(phone.files.values()), sorted(files));
    return Object.fromEntries(files.map((file) => [file.id, file.fs_name]));
  };
  const after = async (work: () => unknown): Promise<string[]> => {
    await phone.sync();
    await work();
    const pages = await phone.sync();
    return pages.flatMap((page) => [...page.files.upserted.map((file) => file.id), ...page.files.deleted]).sort();
  };
  return { bea, ciro, doc, names, after };
}

test('tra omonimi il primo tiene il nome, e quando se ne va lo prende il secondo', async (t) => {
  const nass = await startNass(t);
  const { bea, ciro, doc, names, after } = await table(nass);
  const [a, b, c] = [idOf(1, 'xxxx'), idOf(2, 'bbbb'), idOf(3, 'cccc')];
  assert.deepEqual(await after(() => addFile(nass, bea.id, 'Nota.txt', [doc], { id: a })), [a]);
  assert.deepEqual(await after(() => addFile(nass, ciro.id, 'NOTA.TXT', [doc], { id: b })), [b]);
  assert.deepEqual(await after(() => addFile(nass, bea.id, 'nota.txt', [doc], { id: c })), [c]);
  assert.deepEqual(await names(), { [a]: 'Nota.txt', [b]: 'NOTA (bbbb).TXT', [c]: 'nota (cccc).txt' });

  // Cambiano solo il primo e il secondo: il terzo non viene nemmeno nominato.
  assert.deepEqual(await after(() => bea.ok(204, 'DELETE', `/files/${a}`)), [a, b]);
  assert.deepEqual(await names(), { [b]: 'NOTA.TXT', [c]: 'nota (cccc).txt' });
  assert.deepEqual(await after(() => bea.ok(200, 'POST', `/files/${a}/restore`)), [a, b]);
  assert.deepEqual(await after(() => bea.ok(200, 'PATCH', `/files/${c}`, { name: 'Altro.txt' })), [c]);
  assert.deepEqual(await names(), { [a]: 'Nota.txt', [b]: 'NOTA (bbbb).TXT', [c]: 'Altro.txt' });
});

test('ognuno ha i suoi nomi: conta chi ha sistemato prima, e solo tra i file che vede lì', async (t) => {
  let clock = Date.UTC(2026, 11, 24);
  const nass = await startNass(t, { now: () => clock });
  const { bea, ciro, doc, names, after } = await table(nass);
  const [hidden, a, b] = [idOf(1, 'pppp'), idOf(2, 'aaaa'), idOf(3, 'bbbb')];
  addFile(nass, ciro.id, 'foto.jpg', [], { id: hidden });
  addFile(nass, ciro.id, 'foto.jpg', [doc], { id: a });
  addFile(nass, ciro.id, 'foto.jpg', [doc], { id: b });
  await after(() => {});
  assert.deepEqual(await names(), { [a]: 'foto.jpg', [b]: 'foto (bbbb).jpg' });
  const folder = (await bea.ok(201, 'POST', '/folders', { name: 'Mare', parent_id: null })).id;
  assert.deepEqual(await after(() => bea.ok(200, 'PUT', `/files/${b}/placement`, { folder_id: folder })), [b]);
  assert.deepEqual(await names(), { [a]: 'foto.jpg', [b]: 'foto.jpg' });
  clock += 1000;
  assert.deepEqual(await after(() => bea.ok(200, 'PUT', `/files/${a}/placement`, { folder_id: folder })), [a]);
  assert.deepEqual(await names(), { [a]: 'foto (aaaa).jpg', [b]: 'foto.jpg' });
  // Per Ciro non è cambiato niente, e il suo file privato è il più vecchio di tutti.
  assert.deepEqual((await readAll(ciro, '/files')).map((file) => file.fs_name).sort(), ['foto (aaaa).jpg', 'foto (bbbb).jpg', 'foto.jpg']);
});

test('se anche il nome con le quattro lettere è occupato si usa l\'id intero, e si torna indietro appena si libera', async (t) => {
  const nass = await startNass(t);
  const { bea, doc, names, after } = await table(nass);
  const [a, b, c, real] = [idOf(1, 'xxxx'), idOf(2, 'cccc'), idOf(3, 'cccc'), idOf(4, 'rrrr')];
  for (const id of [a, b, c]) addFile(nass, bea.id, 'nota.txt', [doc], { id, folder: null });
  await after(() => {});
  assert.deepEqual(await names(), { [a]: 'nota.txt', [b]: 'nota (cccc).txt', [c]: `nota (${whole(c)}).txt` });
  assert.deepEqual(await after(() => bea.ok(200, 'PATCH', `/files/${b}`, { name: 'altra.txt' })), [b, c]);
  assert.deepEqual(await names(), { [a]: 'nota.txt', [b]: 'altra.txt', [c]: 'nota (cccc).txt' });

  // Un file, poi una cartella, che si chiamano davvero così.
  const folder = async (name: string): Promise<string> => (await bea.ok(201, 'POST', '/folders', { name, parent_id: null })).id;
  assert.deepEqual(await after(() => addFile(nass, bea.id, 'NOTA (cccc).txt', [doc], { id: real, folder: null })), [c, real]);
  assert.deepEqual(await names(), { [a]: 'nota.txt', [b]: 'altra.txt', [c]: `nota (${whole(c)}).txt`, [real]: 'NOTA (cccc).txt' });
  assert.deepEqual(await after(() => bea.ok(200, 'DELETE', `/files/${real}/placement`)), [c, real]);
  assert.equal((await names())[c], 'nota (cccc).txt');
  let made = '';
  assert.deepEqual(await after(async () => (made = await folder('nota (cccc).txt'))), [c]);
  assert.equal((await names())[c], `nota (${whole(c)}).txt`);
  assert.deepEqual(await after(() => bea.ok(200, 'PATCH', `/folders/${made}`, { name: 'Nota.txt' })), [a, c]);
  assert.deepEqual(await names(), { [a]: 'nota (xxxx).txt', [b]: 'altra.txt', [c]: 'nota (cccc).txt', [real]: 'NOTA (cccc).txt' });
  assert.deepEqual(await after(() => bea.ok(204, 'DELETE', `/folders/${made}`)), [a]);
  assert.equal((await names())[a], 'nota.txt');
});

test('i nomi senza estensione, con due punti o con gli accenti', async (t) => {
  const nass = await startNass(t);
  const { bea, doc, names, after } = await table(nass);
  const list = ['Appunti', 'appunti', 'backup.tar.gz', 'Backup.tar.gz', 'Caffè.txt', 'CAFFE\u0300.txt', 'Caffe.txt', 'Città 😀.txt', 'CITTÀ 😀.TXT'];
  list.forEach((name, i) => addFile(nass, bea.id, name.normalize('NFC'), [doc], { id: idOf(i, `aaa${i}`) }));
  await after(() => {});
  assert.deepEqual(
    Object.entries(await names()).sort().map(([, name]) => name),
    ['Appunti', 'appunti (aaa1)', 'backup.tar.gz', 'Backup.tar (aaa3).gz', 'Caffè.txt', 'CAFFÈ (aaa5).txt', 'Caffe.txt', 'Città 😀.txt', 'CITTÀ 😀 (aaa8).TXT'],
  );
});

test('rinominando l\'estensione resta, a meno che la persona non ne scriva un\'altra', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const doc = nass.klass('files', 'Documenti', { [bea.id]: 'va**' });
  const rename = async (from: string, to: string): Promise<string> => {
    const { status, body } = await bea.patch<any>(`/files/${addFile(nass, bea.id, from, [doc])}`, { name: to });
    return status === 200 ? body.name : `${status} ${Object.keys(body.error.details.fields).join()}`;
  };
  for (const [from, to, expected] of [
    ['Bolletta.pdf', 'Nuova', 'Nuova.pdf'],
    ['Bolletta.pdf', 'Nuova.pdf', 'Nuova.pdf'],
    ['Bolletta.pdf', 'Nuova.PDF', 'Nuova.PDF'],
    ['Bolletta.PDF', 'Nuova', 'Nuova.PDF'],
    ['Bolletta.pdf', 'Bolletta 03.2024', 'Bolletta 03.2024.pdf'],
    ['Bolletta.pdf', 'Fattura n.5', 'Fattura n.5.pdf'],
    ['Bolletta.pdf', 'Rossi S.n.c', 'Rossi S.n.c.pdf'],
    ['Bolletta.pdf', 'Rossi S.r.l.', 'Rossi S.r.l.pdf'],
    ['Bolletta.pdf', 'Bolletta.txt', 'Bolletta.txt'],
    ['foto.jpg', 'foto.jpeg', 'foto.jpeg'],
    ['backup.tar.gz', 'copia', 'copia.gz'],
    ['Appunti', 'Appunti 2', 'Appunti 2'],
    ['Appunti', 'Appunti.txt', 'Appunti.txt'],
    ['dati.qqq', 'dati nuovi', 'dati nuovi.qqq'],
    ['dati.qqq', 'dati.www', 'dati.www'],
    ['a.pdf', '.nascosto', 'nascosto.pdf'],
    ['a.pdf', 'uno/due\\tre', 'uno-due-tre.pdf'],
    ['a.pdf', '../../etc/passwd', '-..-etc-passwd.pdf'],
    ['a.pdf', 'CON', 'CON.pdf'],
    ['a.pdf', 'nome...  ', 'nome.pdf'],
    ['a.pdf', 'riga\nuno\u0000', 'rigauno.pdf'],
    ['a.pdf', 'fattura\u202efdp.exe', 'fatturafdp.exe'],
    ['a.pdf', 'فاتورة', 'فاتورة.pdf'],
    ['a.pdf', 'e\u0300', 'è.pdf'],
    ['a.pdf', 'x'.repeat(300), `${'x'.repeat(196)}.pdf`],
    ['a.pdf', '😀'.repeat(150), `${'😀'.repeat(98)}.pdf`],
    ['a.pdf', '', '422 name'],
    ['a.pdf', '   ', '422 name'],
    ['a.pdf', '..', '422 name'],
    ['a.pdf', '\u202e\u200f', '422 name'],
    ['a.pdf', 'x'.repeat(501), '422 name'],
  ] as const) assert.equal(await rename(from, to), expected, JSON.stringify(to).slice(0, 60));
});

test('dopo aver rinominato si cerca con il nome nuovo, e il titolo del brano resta', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const doc = nass.klass('files', 'Musica', { [bea.id]: 'va**' });
  const song = nass.file(bea.id, 'traccia.mp3', [doc], { media: { title: 'Perché no', artist: 'Lucio' } });
  const file = await bea.ok<FileJson>(200, 'PATCH', `/files/${song}`, { name: 'Estate.flac' });
  assert.deepEqual([file.name, file.ext, file.rev, file.media?.title], ['Estate.flac', 'flac', 1, 'Perché no']);
  const found = async (query: string): Promise<number> => (await readAll(bea, `/files?query=${encodeURIComponent(query)}`)).length;
  assert.deepEqual([await found('estate perche'), await found('LUCIO'), await found('traccia'), await found('estate%'), await found('_state')], [1, 1, 0, 0, 0]);
});
