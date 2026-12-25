import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { newId } from '../src/core/ids.ts';
import { exportFiles } from '../src/export.ts';
import { envOf, expect, modeOf, objectOf, refuses, temp } from './cli-help.ts';
import { startNass } from './help.ts';
import { sha256 } from './upload-help.ts';

/** Tutti i file sotto una cartella, con il loro contenuto. */
const tree = (dir: string): Record<string, string> =>
  Object.fromEntries((readdirSync(dir, { recursive: true }) as string[]).filter((path) => statSync(join(dir, path)).isFile()).sort().map((path) => [path.normalize('NFC'), readFileSync(join(dir, path), 'utf8')]));

/** Un modulo da caricare prima del comando: finge un disco che non sa dare due nomi allo stesso file. */
function withoutLinks(dir: string): Record<string, string> {
  const path = join(dir, 'senza-collegamenti.mjs');
  writeFileSync(path, "import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\nfs.linkSync = () => { throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' }); };\nsyncBuiltinESMExports();\n");
  return { NODE_OPTIONS: `--import=${path}` };
}

test('per classe: i nomi veri, le date vere, e i file privati ognuno sotto il suo proprietario', async (t) => {
  const nass = await startNass(t);
  const [ada, bea] = [nass.user('ada', { role: 'admin' }), nass.user('bea')];
  const photos = nass.klass('files', 'Foto', { [ada.id]: 'va**', [bea.id]: 'va**' });
  const docs = nass.klass('files', 'Conti: 2026?', { [ada.id]: 'va**' });
  const secret = nass.klass('files', 'Personale', { [ada.id]: 'va**', [bea.id]: 'va**' }, { scope: 'personal' });
  const at = Date.UTC(2019, 4, 6, 7, 8, 9);
  const sea = nass.file(ada.id, 'Mare.JPG', [photos], { content: 'mare 1', modifiedAt: at });
  nass.file(bea.id, 'mare.jpg', [photos], { content: 'mare 2' });
  nass.file(bea.id, 'MARE.jpg', [photos, docs], { content: 'mare 3' });
  nass.file(ada.id, 'mare (2).jpg', [photos], { content: 'mare 4' });
  nass.file(ada.id, 'Bolletta 3/4 <luce>.pdf', [docs], { content: 'luce' });
  nass.file(ada.id, 'CON.txt', [docs], { content: 'dispositivo' });
  nass.file(bea.id, 'diario.txt', [photos, secret], { content: 'privato di bea' });
  nass.file(ada.id, 'diario.txt', [secret], { content: 'privato di ada' });
  nass.file(bea.id, 'senza.txt', [], { content: 'senza classe' });
  nass.ctx.db.run('UPDATE files SET trashed_at = 1 WHERE id = ?', nass.file(ada.id, 'buttato.txt', [photos]));

  const dir = join(temp(), 'fuori');
  const { out } = await expect(0, /ci sono 9 file/, ['esporta', dir], envOf(nass));
  assert.match(out, /Nel cestino di Mind ne restano 1/);
  assert.match(out, /non occupano altro spazio/);
  assert.deepEqual(tree(dir), {
    'Conti_ 2026_/Bolletta 3-4 _luce_.pdf': 'luce',
    'Conti_ 2026_/_CON.txt': 'dispositivo',
    'Foto/MARE (3).jpg': 'mare 3',
    'Foto/Mare.JPG': 'mare 1',
    'Foto/mare (2) (2).jpg': 'mare 4',
    'Foto/mare (2).jpg': 'mare 2',
    'Personale/Ada/diario.txt': 'privato di ada',
    'Personale/Bea/diario.txt': 'privato di bea',
    'Senza classe/Bea/senza.txt': 'senza classe',
  });
  const path = join(dir, 'Foto/Mare.JPG');
  assert.equal(statSync(path).mtimeMs, at);
  assert.equal(modeOf(dir), '700');

  // È lo stesso file dell'archivio: nessuno deve poterlo riscrivere da qui, e il server continua a usarlo.
  assert.equal(statSync(path).ino, statSync(nass.ctx.store.object(objectOf(nass, sea))).ino);
  assert.equal(modeOf(path), '444');
  assert.equal(await (await ada.fetch(`/files/${sea}/content`)).text(), 'mare 1');
  await ada.ok(204, 'DELETE', `/files/${sea}`);
  await ada.ok(204, 'DELETE', `/trash/${sea}`);
  assert.equal(readFileSync(path, 'utf8'), 'mare 1', 'eliminarlo da Mind non tocca ciò che si è esportato');
});

test('per utente: le cartelle di ognuno, e ciò che non ha ancora un posto', async (t) => {
  const nass = await startNass(t);
  const [ada, bea] = [nass.user('ada', { role: 'admin' }), nass.user('bea')];
  const work = await ada.ok(201, 'POST', '/folders', { name: 'Lavoro', parent_id: null });
  const inner = await ada.ok(201, 'POST', '/folders', { name: 'Da sistemare', parent_id: null });
  const deep = await ada.ok(201, 'POST', '/folders', { name: '2026', parent_id: work.id });
  const place = (person: string, file: string, folder: string | null): number => nass.ctx.db.run('INSERT INTO placements VALUES (?, ?, ?, 1)', person, file, folder);
  place(ada.id, nass.file(ada.id, 'radice.txt'), null);
  place(ada.id, nass.file(ada.id, 'relazione.txt'), deep.id);
  place(ada.id, nass.file(ada.id, 'sua.txt'), inner.id);
  nass.file(ada.id, 'nuovo.txt');
  const shared = nass.klass('files', 'Casa', { [ada.id]: 'va**', [bea.id]: 'va**' });
  // Il posto che gli dà Ada non conta: è di Bea, e lei non gliene ha dato uno.
  place(ada.id, nass.file(bea.id, 'lista.txt', [shared]), work.id);

  const home = temp();
  await expect(0, /ci sono 5 file/, ['esporta', join(home, 'tutti'), '--per', 'utente'], envOf(nass));
  const names = Object.keys(tree(join(home, 'tutti')));
  // Le due cartelle "Da sistemare" sono diverse: una è di Ada, l'altra di Mind.
  assert.deepEqual(names.map((name) => name.replace(' (2)', '')).sort(), ['Ada/Da sistemare/nuovo.txt', 'Ada/Da sistemare/sua.txt', 'Ada/Lavoro/2026/relazione.txt', 'Ada/radice.txt', 'Bea/Da sistemare/lista.txt'].sort());
  assert.equal(names.filter((name) => name.includes('Da sistemare (2)')).length, 1);

  await expect(0, /ci sono 1 file/, ['export', join(home, 'bea'), '--utente', 'BEA', '--per', 'utente'], envOf(nass));
  assert.deepEqual(tree(join(home, 'bea')), { 'Bea/Da sistemare/lista.txt': 'contenuto di lista.txt' });
  await expect(1, /nessun utente «carlo»/, ['esporta', join(home, 'carlo'), '--utente', 'carlo'], envOf(nass));
  await expect(2, /--per ci va {2}classe {2}oppure {2}utente/, ['esporta', join(home, 'boh'), '--per', 'data'], envOf(nass));
  assert.ok(!existsSync(join(home, 'carlo')) && !existsSync(join(home, 'boh')));
});

test('su un altro disco copia, controllando ogni file', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const docs = nass.klass('files', 'Documenti', { [ada.id]: 'va**' });
  const at = Date.UTC(2001, 1, 2, 3, 4, 5);
  nass.file(ada.id, 'buono.txt', [docs], { modifiedAt: at });
  const bad = nass.file(ada.id, 'rovinato.txt', [docs], { content: 'com\'era' });
  const lost = nass.file(ada.id, 'perso.txt', [docs]);
  writeFileSync(nass.ctx.store.object(objectOf(nass, bad)), 'com\'è');
  rmSync(nass.ctx.store.object(objectOf(nass, lost)));
  const home = temp();
  const { out } = await expect(1, /Per 2 file qualcosa non va/, ['esporta', join(home, 'fuori')], { ...envOf(nass), ...withoutLinks(home) });
  assert.match(out, /«perso.txt»: il contenuto manca/);
  assert.match(out, /«rovinato.txt»: il contenuto è rovinato/);
  assert.doesNotMatch(out, /non occupano altro spazio/);
  const path = join(home, 'fuori/Documenti/buono.txt');
  assert.deepEqual(tree(join(home, 'fuori')), { 'Documenti/buono.txt': 'contenuto di buono.txt', 'Documenti/rovinato.txt': 'com\'è' });
  assert.equal(statSync(path).nlink, 1);
  assert.equal(modeOf(path), '600', 'una copia si può anche modificare');
  assert.equal(statSync(path).mtimeMs, at);
});

test('intanto il server lavora: chi salva di nuovo esce con il testo nuovo, chi elimina non è un errore', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const docs = nass.klass('files', 'Documenti', { [ada.id]: 'va**' });
  const files = Array.from({ length: 20 }, (_, i) => nass.file(ada.id, `${i}.txt`, [docs]));
  const [saved, gone, lost] = files.slice(-3) as [string, string, string];
  const vanish = (id: string): void => rmSync(nass.ctx.store.object(objectOf(nass, id)));
  let isFirst = true;
  const done = await exportFiles(nass.dir, join(temp(), 'fuori'), 'class', null, () => {
    if (!isFirst) return;
    isFirst = false;
    // Il secondo salvataggio in pochi minuti toglie subito il contenuto di prima; chi elimina per sempre toglie anche la riga.
    vanish(saved);
    const object = newId();
    mkdirSync(dirname(nass.ctx.store.object(object)), { recursive: true });
    writeFileSync(nass.ctx.store.object(object), 'terza stesura');
    nass.ctx.db.run('UPDATE files SET object = ?, size = ?, sha256 = ? WHERE id = ?', object, 13, sha256('terza stesura'), saved);
    vanish(gone);
    nass.ctx.db.run('DELETE FROM files WHERE id = ?', gone);
    vanish(lost);
  });
  assert.deepEqual([done.files, done.missing, done.damaged], [18, ['19.txt'], []]);
});

test('un file eliminato da tempo si riprende da una copia, senza rimettere tutto il resto', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const docs = nass.klass('files', 'Documenti', { [ada.id]: 'va**' });
  const file = nass.file(ada.id, 'Contratto.pdf', [docs], { content: 'firmato' });
  const home = temp();
  await expect(0, /aggiornata/, ['copia', join(home, 'copia')], envOf(nass));
  await ada.ok(204, 'DELETE', `/files/${file}`);
  await ada.ok(204, 'DELETE', `/trash/${file}`);
  const env = { ...envOf(nass), NASS_SERVER_ID: nass.ctx.settings.get('server_id'), NASS_DATA_DIR: join(home, 'copia') };
  const readable = join(home, 'copia/leggibile');
  await expect(0, /ci sono 1 file[\s\S]*non occupano altro spazio/, ['esporta', readable], env);
  assert.deepEqual(tree(readable), { 'Documenti/Contratto.pdf': 'firmato' });
  // La copia resta una copia, che la volta dopo si aggiorna senza toccare ciò che si è esportato.
  await expect(0, /tolti 1 /, ['copia', join(home, 'copia')], envOf(nass));
  assert.deepEqual(tree(readable), { 'Documenti/Contratto.pdf': 'firmato' });
});

test('nomi lunghi, percorsi lunghissimi e cartelle già piene', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  // 200 lettere sono il massimo per Mind, ma queste occupano quattro byte l'una, e Linux ne accetta 255.
  for (let i = 0; i < 3; i++) nass.file(ada.id, `${'🌊'.repeat(98)}.jpeg`, [], { content: String(i) });
  nass.file(ada.id, `${'è'.repeat(195)}.jpeg`, [], { content: 'accenti' });
  let parent: string | null = null;
  const long = 'x'.repeat(200);
  for (let i = 0; i < 30; i++) parent = (await ada.ok(201, 'POST', '/folders', { name: `${i} ${long}`.slice(0, 200), parent_id: parent })).id;
  nass.ctx.db.run('INSERT INTO placements VALUES (?, ?, ?, 1)', ada.id, nass.file(ada.id, 'in fondo.txt', [], { content: 'eccomi' }), parent);

  const dir = join(temp(), 'fuori');
  const done = await exportFiles(nass.dir, dir, 'user', null);
  assert.deepEqual([done.files, done.missing], [5, []]);
  const files = tree(dir);
  const names = Object.keys(files).map((path) => path.split('/').at(-1)!);
  for (const name of names) assert.ok(Buffer.byteLength(name) <= 255, name);
  assert.deepEqual(Object.values(files).sort(), ['0', '1', '2', 'accenti', 'eccomi']);
  assert.ok(names.filter((name) => name.endsWith('.jpeg')).length === 4, 'l\'estensione resta intera');

  await refuses(exportFiles(nass.dir, dir, 'user', null), /c'è già qualcosa/);
  await refuses(exportFiles(nass.dir, join(nass.dir, 'fuori'), 'class', null), /dentro la cartella dei dati/);
  mkdirSync(join(dir, '..', 'chiusa'), { mode: 0o500 });
  await refuses(exportFiles(nass.dir, join(dir, '..', 'chiusa/fuori'), 'class', null), /Non ho i permessi/);
});

test('esportando non cambia nulla nell\'archivio', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  for (let i = 0; i < 30; i++) nass.file(ada.id, `${i}.txt`);
  const dump = (): unknown => {
    const db = new DatabaseSync(join(nass.dir, 'nass.db'), { readOnly: true });
    const all = db.prepare('SELECT * FROM files ORDER BY id').all();
    db.close();
    return all;
  };
  const before = dump();
  await exportFiles(nass.dir, join(temp(), 'fuori'), 'class', null);
  assert.deepEqual(dump(), before);
});
