import { strict as assert } from 'node:assert';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { objectNames } from '../src/backup.ts';
import { COPY_STATE, CopyReport, type Copy } from '../src/copy-state.ts';
import { archive, assertWhole, elsewhere, envOf, expect, modeOf, objectOf, start, temp } from './cli-help.ts';
import { noise, until } from './upload-help.ts';

// Ciò che `nass copia` racconta alla pagina «Dischi», e la copia di un archivio in cui non si può più scrivere.

const stateIn = (dir: string): Copy => JSON.parse(readFileSync(join(dir, COPY_STATE), 'utf8')) as Copy;

/** Un modulo da caricare prima del comando, che cambia qualche funzione di node:fs. Dà le variabili d'ambiente per usarlo, insieme a quelle di `elsewhere`. */
function pretending(home: string, change: string, isElsewhere = true): Record<string, string> {
  const path = join(home, 'finto.mjs');
  writeFileSync(path, `import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\n${change}\nsyncBuiltinESMExports();\n`);
  return { NODE_OPTIONS: `--import=${path} ${isElsewhere ? elsewhere(home)['NODE_OPTIONS'] : ''}`.trim() };
}

/** Un disco che si può solo leggere: qui mancano i permessi, e a chi li chiede si risponde come farebbe lui. */
const READ_ONLY = `const { accessSync } = fs;
fs.accessSync = (path, mode) => {
  try {
    return accessSync(path, mode);
  } catch (error) {
    throw error.code === 'EACCES' ? Object.assign(new Error('EROFS'), { code: 'EROFS', path }) : error;
  }
};`;

/** Per un po' in quell'archivio non può scrivere nessuno. */
async function frozen(dir: string, work: () => Promise<void>): Promise<void> {
  const paths = [dir, ...readdirSync(dir, { recursive: true, encoding: 'utf8' }).map((name) => join(dir, name))];
  const modes = paths.map((path) => [path, statSync(path).mode] as const);
  for (const [path, mode] of modes.toReversed()) chmodSync(path, mode & 0o500);
  try {
    await work();
  } finally {
    for (const [path, mode] of modes) chmodSync(path, mode);
  }
}

test('racconta a che punto è senza lasciare mai un file a metà, e dopo la fine non scrive più', async (t) => {
  const dir = temp();
  const folder = join(dir, 'backups');
  const report = new CopyReport(dir, { every: 20, pulse: 150 });
  report.advance(1, 2, 3, 4); // non è ancora cominciata
  assert.ok(!existsSync(folder));
  report.begin();
  t.after(() => report.end(null));
  const { started_at, at, ...rest } = stateIn(dir);
  assert.deepEqual(rest, { state: 'running', step: 'copy', files: 0, of_files: 0, bytes: 0, of_bytes: 0, code: null });
  assert.ok(started_at <= at && at <= Date.now());
  assert.deepEqual([modeOf(folder), modeOf(join(dir, COPY_STATE))], ['700', '600']);

  const { ino } = statSync(join(dir, COPY_STATE));
  report.advance(10, 40, 1000, 4000);
  report.advance(11, 40, 1100, 4000);
  await until('i numeri nuovi', () => stateIn(dir).files === 11);
  assert.notEqual(statSync(join(dir, COPY_STATE)).ino, ino, 'un file nuovo, e poi il suo nome');
  // Un file grande: per molto tempo i numeri non cambiano, ma chi guarda deve sapere che si lavora ancora.
  const { at: before } = stateIn(dir);
  await until('un segno di vita', () => stateIn(dir).at > before);
  assert.equal(stateIn(dir).files, 11);

  report.step('check');
  assert.deepEqual([stateIn(dir).step, stateIn(dir).files, stateIn(dir).of_bytes], ['check', 0, 0], 'rileggendo si ricomincia da zero');
  report.end(null, { files: 45, bytes: 5000 });
  const last = stateIn(dir);
  assert.deepEqual([last.state, last.files, last.of_files, last.bytes, last.of_bytes, last.code, last.started_at], ['done', 45, 45, 5000, 5000, null, started_at]);
  report.advance(1, 2, 3, 4);
  report.end({ code: 'failed' });
  await sleep(60);
  assert.deepEqual(stateIn(dir), last);
  assert.deepEqual(readdirSync(folder), ['su-un-altro-disco.json']);
});

test('se nell\'archivio non si può scrivere tace, e non scrive mai attraverso un collegamento', () => {
  const home = temp();
  const [whole, linked, outside] = ['intero', 'collegato', 'fuori'].map((name) => join(home, name)) as [string, string, string];
  mkdirSync(join(whole, 'backups'), { recursive: true });
  mkdirSync(linked);
  mkdirSync(outside);
  writeFileSync(join(outside, 'importante'), 'non toccare');
  symlinkSync(outside, join(linked, 'backups'));
  const closed = new CopyReport(linked);
  closed.begin();
  closed.end({ code: 'unplugged' });
  assert.deepEqual(readdirSync(outside), ['importante']);

  // Chi può scrivere nell'archivio ha messo un collegamento dove root sta per scrivere.
  symlinkSync(join(outside, 'importante'), join(whole, `${COPY_STATE}.tmp`));
  symlinkSync(join(outside, 'importante'), join(whole, COPY_STATE));
  const report = new CopyReport(whole);
  report.begin();
  report.end({ code: 'many_removed', removed: 30, of: 40 });
  assert.equal(readFileSync(join(outside, 'importante'), 'utf8'), 'non toccare');
  const { state, code, removed, of } = stateIn(whole);
  assert.deepEqual([state, code, removed, of], ['failed', 'many_removed', 30, 40]);
});

test('la pagina sa com\'è andata: bene, e riletta la prima volta; o male, e perché', async (t) => {
  const { nass, ada, copy, home } = await archive(t);
  // Sullo stesso disco: se si rompe quello, si perdono i file e la copia. Per la pagina è come se non ci fosse.
  await expect(0, /aggiornata/, ['copia', join(home, 'qui')], envOf(nass));
  assert.ok(!existsSync(join(nass.dir, COPY_STATE)));

  const env = { ...envOf(nass), ...elsewhere(home) };
  await expect(0, /ora la rileggo da cima a fondo[\s\S]*aggiornata: 5 file/, ['copia', copy], env);
  const done = stateIn(nass.dir);
  assert.deepEqual([done.state, done.step, done.files, done.of_files, done.code], ['done', 'check', 5, 5, null]);
  assert.equal(done.bytes, 3_300_001 + 'caro diario'.length);
  assert.doesNotMatch((await expect(0, /aggiornata/, ['copia', copy], env)).out, /rileggo/);
  assert.equal(stateIn(nass.dir).step, 'copy');

  // Di un file il contenuto è perso: la copia c'è, ma chi amministra lo deve sapere.
  const bad = await ada.upload('Rovinato.txt', 'contenuto vero', { class_ids: [nass.klass('files', 'Foto', { [ada.id]: 'va**' })] });
  rmSync(nass.ctx.store.object(objectOf(nass, bad.id)));
  await expect(1, /di 1 file il contenuto manca/, ['copia', copy], env);
  const { state, code, count, names, files } = stateIn(nass.dir);
  assert.deepEqual([state, code, count, names, files], ['failed', 'unreadable_files', 1, ['«Rovinato.txt»'], 6]);

  // Dall'archivio è sparito quasi tutto.
  const folder = nass.klass('files', 'Vecchie', { [ada.id]: 'va**' });
  const many = Array.from({ length: 30 }, (_, i) => nass.file(ada.id, `${i}.jpg`, [folder]));
  await expect(1, /di 1 file/, ['copia', copy], env);
  nass.ctx.db.run(`DELETE FROM files WHERE id IN (${many.map(() => '?').join()})`, ...many);
  await expect(1, /Nell'archivio mancano 30 dei 35 file[\s\S]*--conferma/, ['copia', copy], env);
  const refused = stateIn(nass.dir);
  assert.deepEqual([refused.state, refused.code, refused['removed'], refused['of']], ['failed', 'many_removed', 30, 35]);
  await expect(1, /tolti 30/, ['copia', copy, '--conferma'], env);

  // Lì c'è già la copia di un altro Mind, o tutt'altro: non si tocca, e la via d'uscita è un'altra cartella.
  const marker = join(copy, 'copia.json');
  const mine = readFileSync(marker, 'utf8');
  for (const [other, says] of [[JSON.stringify({ ...JSON.parse(mine), server_id: '01maq6ytwqea7j9nxh609zy7dm' }), /c'è la copia di un altro server/], ['non si legge', /copia/]] as const) {
    writeFileSync(marker, other);
    await expect(1, says, ['copia', copy], env);
    assert.deepEqual([stateIn(nass.dir).state, stateIn(nass.dir).code], ['failed', 'taken'], other);
    assert.equal(readFileSync(marker, 'utf8'), other);
  }
});

test('il disco delle copie non è collegato: non si scrive in quella cartella, e la pagina lo sa', async (t) => {
  const { nass, home } = await archive(t);
  // Un computer con il disco del sistema; e quello delle copie, che è stato appena strappato: risulta ancora collegato, e a chi lo guarda dà solo errori.
  const mounts = '29 1 8:2 / / rw,noatime shared:1 - ext4 /dev/mmcblk0p2 rw\n30 29 999:1 / /mnt/copia-strappata rw,noatime shared:2 - exfat /dev/sd-strappato1 rw\n';
  const env = { ...envOf(nass), ...pretending(home, `const { existsSync, readFileSync, realpathSync } = fs;
fs.existsSync = (path) => path === '/proc/self/mountinfo' || existsSync(path);
fs.readFileSync = (path, ...rest) => (path === '/proc/self/mountinfo' ? ${JSON.stringify(mounts)} : readFileSync(path, ...rest));
fs.realpathSync = (path) => {
  if (String(path).startsWith('/mnt/copia-strappata')) throw Object.assign(new Error('EIO'), { code: 'EIO', path });
  return realpathSync(path);
};`, false) };
  const ended = (): (string | null)[] => [stateIn(nass.dir).state, stateIn(nass.dir).code];
  await expect(1, /In \/mnt\/copia-che-non-c-e non c'è nessun disco collegato/, ['copia', '/mnt/copia-che-non-c-e'], env);
  assert.ok(!existsSync('/mnt/copia-che-non-c-e'));
  assert.deepEqual(ended(), ['failed', 'unplugged']);
  rmSync(join(nass.dir, COPY_STATE));
  await expect(1, /Il disco della copia in \/mnt\/copia-strappata\/nass si è staccato/, ['copia', '/mnt/copia-strappata/nass'], env);
  assert.deepEqual(ended(), ['failed', 'unplugged']);
});

test('chi interrompe la copia lo fa sapere alla pagina, e la volta dopo si riprende', async (t) => {
  const { nass, ada, copy, home } = await archive(t);
  const folder = nass.klass('files', 'Foto', { [ada.id]: 'va**' });
  for (let i = 0; i < 200; i++) nass.file(ada.id, `${i}.jpg`, [folder], { content: noise(20_000) });
  const env = { ...envOf(nass), ...elsewhere(home) };
  const { child, ended } = start(['copia', copy], env);
  await until('venti file copiati', () => objectNames(copy).length > 20, 10_000);
  assert.equal(stateIn(nass.dir).state, 'running');
  child.kill('SIGTERM');
  assert.equal((await ended).code, null, 'finisce per il segnale, come se nessuno lo ascoltasse');
  assert.equal(child.signalCode, 'SIGTERM');
  assert.deepEqual([stateIn(nass.dir).state, stateIn(nass.dir).code], ['failed', 'failed']);
  await expect(0, /aggiornata: 205 file/, ['copia', copy], env);
  assert.equal(stateIn(nass.dir).state, 'done');
  assertWhole(copy);
});

test('se il disco dei file si può solo leggere la copia si fa lo stesso', async (t) => {
  const { nass, copy, home } = await archive(t);
  const env = { ...envOf(nass), ...pretending(home, READ_ONLY) };
  await frozen(nass.dir, async () => {
    const { err } = await expect(0, /aggiornata: 5 file/, ['copia', copy], env);
    assert.match(err, /si può solo leggere: spesso vuol dire che si sta rompendo/);
    assert.match(err, /La copia è a posto, ma in Mind non posso segnarlo/);
    assertWhole(copy);
    assert.ok(!existsSync(join(nass.dir, COPY_STATE)));
    await expect(0, /Tutto a posto: 5 file/, ['controlla'], env);
    await expect(0, /ci sono 5 file/, ['esporta', join(home, 'esportati')], env);
    // Gli altri comandi vogliono scrivere, e dicono che cosa fare.
    await expect(1, /si può solo leggere[\s\S]*Prima di tutto fai una copia: {2}nass copia/, ['invito', 'ada'], env);
  });
});

test('anche a server spento, quando accanto al database non c\'è più nulla', async (t) => {
  const { nass, copy, home } = await archive(t);
  await nass.app.close();
  nass.app.close = async () => {};
  const databases = (): string[] => readdirSync(nass.dir).filter((name) => name.startsWith('nass.db'));
  assert.deepEqual(databases(), ['nass.db']);
  await frozen(nass.dir, async () => {
    await expect(0, /aggiornata: 5 file/, ['copia', copy], { ...envOf(nass), ...pretending(home, READ_ONLY) });
    assertWhole(copy);
    assert.deepEqual(databases(), ['nass.db']);
  });
});
