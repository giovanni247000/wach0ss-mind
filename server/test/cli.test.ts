import { strict as assert } from 'node:assert';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { VERSION } from '../src/admin/server.ts';
import { copyArchive } from '../src/copy.ts';
import { newId } from '../src/core/ids.ts';
import { envOf, expect, modeOf, objectOf, run, start, temp, wake } from './cli-help.ts';
import { startNass } from './help.ts';

const device = { name: 'iPhone', platform: 'ios', app_version: '1.0' };

test('dalla cartella vuota al primo amministratore, passando solo dal terminale', async (t) => {
  const dir = join(temp(), 'dati');
  const env = { NASS_DATA_DIR: dir, NASS_PORT: '1' };
  await expect(78, /Non trovo l'archivio .*nass crea/, ['stato'], env);
  assert.ok(!existsSync(dir), 'guardare non crea nulla');
  const { out } = await expect(0, /Ho creato l'archivio/, ['crea'], env);
  const id = /NASS_SERVER_ID=(\w{26})\n/.exec(out)![1]!;
  assert.deepEqual([modeOf(dir), modeOf(join(dir, 'nass.db')), modeOf(join(dir, 'tls/key.pem'))], ['700', '600', '600']);
  assert.equal((await expect(0, /./, ['stato', '--id'], env)).out, `${id}\n`);
  await expect(1, /Il server è spento/, ['stato'], env);
  await expect(1, /c'è già un archivio/, ['crea'], env);
  await expect(1, /non ha ancora un amministratore.*nass codice/, ['invito', 'ada'], env);
  await expect(1, /non ha ancora un amministratore/, ['collega'], env);

  // Il codice nuovo vale subito, anche se il server era già acceso.
  const nass = await wake(t, dir);
  assert.equal(nass.ctx.settings.get('server_id'), id);
  const { out: page } = await expect(0, /inquadra questo codice QR/, ['codice'], envOf(nass));
  const setup_code = /codice di configurazione {2}([\w-]+)/.exec(page)![1]!;
  await nass.stranger().ok(200, 'POST', '/setup', { setup_code, server_name: 'Casa', username: 'ada', display_name: 'Ada', password: 'una password lunga', starter_classes: false, device });
  await expect(1, /già configurato.*nass invito/, ['codice'], envOf(nass));
  const { out: state } = await expect(0, new RegExp(`Mind ${VERSION} è acceso`), ['status'], envOf(nass));
  assert.match(state, /Casa/);
  assert.match(state, new RegExp(id));
});

test('un invito dal terminale funziona, e nel registro si vede', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea', { passwordHash: 'dimenticata' });
  const { out } = await expect(0, /Bea apre Mind sull'iPhone/, ['invito', 'Bea'], envOf(nass));
  const code = /[?&]c=([\w-]+)/.exec(out)![1]!;
  assert.match(out, /scegli una nuova password/);
  const found = await nass.stranger().ok(200, 'POST', '/auth/invite/lookup', { code });
  assert.equal(found.username, 'bea');
  await nass.stranger().ok(200, 'POST', '/auth/invite/accept', { code, password: 'nuova password lunga', device });
  assert.equal((await bea.get('/bootstrap')).status, 401, 'le sessioni di prima non valgono più');
  const log = await ada.ok(200, 'GET', '/admin/activity');
  const entry = log.items.find((item: { action: string }) => item.action === 'user.invite');
  assert.equal(entry.target_name ?? entry.target?.name, 'Bea');

  await expect(1, /nessun utente «carlo». Ci sono: ada, bea/, ['invite', 'carlo'], envOf(nass));
  nass.ctx.db.run('UPDATE users SET active = 0 WHERE id = ?', bea.id);
  await expect(1, /L'accesso di Bea è sospeso/, ['invito', 'bea'], envOf(nass));
});

test('collega e impronta dicono le stesse cose del server', async (t) => {
  const nass = await startNass(t, { config: { advertise: ['nas.local:8443'] } });
  nass.user('ada', { role: 'admin' });
  nass.ctx.settings.set('remote_address', 'https://casa.example.com');
  const env = { ...envOf(nass), NASS_ADVERTISE: 'nas.local:8443' };
  const { fingerprint } = nass.ctx.tls!;
  const short = fingerprint.slice(0, 16).toUpperCase().replace(/(.{4})(?=.)/g, '$1 ');
  const [pair, print] = await Promise.all([expect(0, /https:\/\/nas\.local:8443\n {2}https:\/\/casa\.example\.com/, ['pair'], env), expect(0, /SHA-256/, ['impronta'], env)]);
  assert.ok(pair.out.includes(short) && print.out.startsWith(`${short}\n`));
  assert.ok(print.out.endsWith(`\n${fingerprint}\n`));
});

test('stato riconosce un server spento, uno diverso e un archivio che non è quello giusto', async (t) => {
  const [nass, other] = [await startNass(t), await startNass(t)];
  await expect(1, /Il server è spento: alla porta \d+ risponde un altro programma/, ['stato'], { ...envOf(nass), NASS_PORT: String(other.httpsPort) });
  await expect(78, /non è quello indicato da NASS_SERVER_ID/, ['stato'], { ...envOf(nass), NASS_SERVER_ID: newId() });
  // L'id si può chiedere lo stesso: serve proprio a scoprire quale archivio c'è.
  await expect(0, new RegExp(nass.ctx.settings.get('server_id')), ['stato', '--id'], { ...envOf(nass), NASS_SERVER_ID: newId() });
  await expect(0, /mai\. Per farla: nass copia/, ['stato'], envOf(nass));
  // Chi lo chiede poi lo scrive nella configurazione, che leggono programmi di root: un nome che non è uno dei nostri non esce da qui.
  other.ctx.db.run('UPDATE settings SET value = ? WHERE key = ?', JSON.stringify('altro\nRIGA_IN_PIU=1'), 'server_id');
  const { out } = await expect(1, /non è uno dei nostri/, ['stato', '--id'], envOf(other));
  assert.ok(!out.includes('RIGA_IN_PIU'));
});

test('crea non mette mai un archivio nuovo sopra a qualcosa', async () => {
  const home = temp();
  const full = join(home, 'piena');
  mkdirSync(full);
  writeFileSync(join(full, 'tesi.docx'), 'x');
  await expect(1, /c'è già dell'altro/, ['crea'], { NASS_DATA_DIR: full });
  // I file ci sono e il database no: un archivio nuovo prima o poi li eliminerebbe.
  const orphaned = join(home, 'orfana');
  mkdirSync(join(orphaned, 'objects/ab'), { recursive: true });
  await expect(1, /ripristina .*backups\/nass-AAAAMMGG\.db/, ['crea'], { NASS_DATA_DIR: orphaned });
  await expect(1, /un archivio esiste già: è collegato il disco giusto/, ['crea'], { NASS_DATA_DIR: join(home, 'nuova'), NASS_SERVER_ID: newId() });
  assert.deepEqual([readdirSync(full), existsSync(join(orphaned, 'nass.db')), existsSync(join(home, 'nuova'))], [['tesi.docx'], false, false]);
});

test('chi non può scrivere nella cartella dei dati riceve una spiegazione, non un errore', async (t) => {
  const nass = await startNass(t);
  nass.user('ada', { role: 'admin' });
  chmodSync(nass.dir, 0o500);
  try {
    for (const args of [['stato'], ['invito', 'ada'], ['copia', '/tmp/x'], ['controlla']]) await expect(77, /bisogna poter scrivere in .*sudo/, args, envOf(nass));
  } finally {
    chmodSync(nass.dir, 0o700);
  }
});

test('un comando scritto male finisce con 2 e spiega come si scrive', async () => {
  const env = { NASS_DATA_DIR: '/non/esiste' };
  await expect(2, /nass copia <cartella>/, ['copia'], env);
  await expect(2, /nass copia <cartella>/, ['copia', '/a', '/b'], env);
  await expect(2, /nass copia <cartella>/, ['copia', '/a', '--tutto'], env);
  await expect(2, /nass copia <cartella>/, ['copia', ''], env); // NASS_COPIA vuota: non dev'essere la cartella in cui ci si trova
  await expect(2, /Non conosco il comando «cancella»/, ['cancella'], env);
  await expect(2, /nass stato/, [], env);
  await expect(0, /nass stato/, ['help'], env);
  const { out } = await expect(0, /\[--per classe\|utente\]/, ['aiuto', 'esporta'], env);
  assert.equal((await expect(0, /./, ['export', '--help'], env)).out, out);
  assert.equal((await expect(0, /./, ['--version'], env)).out, `${VERSION}\n`);
  // Una domanda non finisce con un punto; e il server, dove c'è systemd, lo spegne il comando.
  await expect(0, /\n\nOgni file ha il suo contenuto\?\nCon --sha256/, ['aiuto', 'controlla'], env);
  await expect(0, /\n\nRimette una copia di sicurezza\.\nIl server si spegne e si riaccende da solo; con Docker va spento prima\.\n/, ['aiuto', 'ripristina'], env);
});

test('controlla trova ciò che manca, ciò che è rovinato e ciò che nessuno usa', async (t) => {
  const nass = await startNass(t);
  const [ada, bea] = [nass.user('ada', { role: 'admin' }), nass.user('bea')];
  const docs = nass.klass('files', 'Documenti', { [ada.id]: 'va**' });
  for (let i = 0; i < 5; i++) nass.file(ada.id, `${i}.txt`, [docs]);
  // Un caricamento a metà non è un contenuto perso.
  await bea.ok(201, 'POST', '/uploads', { client_ref: 'a', name: 'a metà.bin', size: 100, class_ids: [] });
  await expect(0, /Tutto a posto: 5 file/, ['controlla', '--sha256'], envOf(nass));

  const path = (id: string): string => nass.ctx.store.object(objectOf(nass, id));
  const [lost, short, bad, secret] = [nass.file(ada.id, 'perso.txt', [docs]), nass.file(ada.id, 'corto.txt', [docs]), nass.file(ada.id, 'rovinato.txt', [docs], { content: 'com\'era' }), nass.file(bea.id, 'lettera.txt')];
  rmSync(path(lost));
  rmSync(path(secret));
  truncateSync(path(short), 3);
  writeFileSync(path(bad), 'com\'ero');
  const orphan = nass.ctx.store.object(newId());
  mkdirSync(dirname(orphan), { recursive: true });
  writeFileSync(orphan, Buffer.from('ffd8ffe000104a464946000101', 'hex'));
  utimesSync(orphan, 1_575_000_000, 1_575_000_000);
  const aside = nass.ctx.store.lost('20361101', newId());
  mkdirSync(dirname(aside), { recursive: true });
  writeFileSync(aside, '%PDF-1.7\n');

  const quick = await expect(1, /Per 3 file qualcosa non va/, ['controlla'], envOf(nass));
  assert.match(quick.out, /«perso\.txt»: il contenuto manca/);
  assert.match(quick.out, /un file privato di Bea: il contenuto manca/);
  assert.match(quick.out, /«corto\.txt»: la dimensione non è quella giusta/);
  assert.doesNotMatch(quick.out, /rovinato|lettera/);
  assert.match(quick.out, new RegExp(`29 novembre 2019, 13 byte, image/jpeg: ${orphan}`));
  assert.match(quick.out, new RegExp(`application/pdf: ${aside}`));
  const full = await expect(1, /Per 4 file qualcosa non va/, ['check', '--sha256'], envOf(nass));
  assert.match(full.out, /«rovinato\.txt»: il contenuto è rovinato/);
  assert.ok(existsSync(orphan) && existsSync(aside), 'controllare non cambia nulla');
});

test('controlla funziona anche su una copia, senza toccarla', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  const docs = nass.klass('files', 'Documenti', { [ada.id]: 'va**' });
  const id = nass.file(ada.id, 'conto.txt', [docs], { content: 'cento euro' });
  nass.file(ada.id, 'altro.txt', [docs]);
  const copy = join(temp(), 'copia');
  await copyArchive(nass.dir, copy);
  const before = readFileSync(join(copy, 'nass.db'));
  await expect(0, /Tutto a posto: 2 file/, ['controlla', copy, '--sha256'], envOf(nass));
  const object = objectOf(nass, id);
  writeFileSync(join(copy, 'objects', object.slice(-2), object), 'mille euro');
  await expect(1, /«conto\.txt»: il contenuto è rovinato/, ['controlla', copy, '--sha256'], envOf(nass));
  assert.deepEqual(readFileSync(join(copy, 'nass.db')), before);
  assert.deepEqual(readdirSync(copy).sort(), ['copia.json', 'nass.db', 'objects', 'tls']);
  await expect(78, /Non trovo l'archivio/, ['controlla', join(copy, 'objects')], envOf(nass));
});

test('dopo un aggiornamento il comando non tocca un archivio che il server non ha ancora aperto', async () => {
  const dir = join(temp(), 'dati');
  await expect(0, /creato/, ['crea'], { NASS_DATA_DIR: dir });
  const mark = (version: number): void => {
    const db = new DatabaseSync(join(dir, 'nass.db'));
    db.exec(`PRAGMA user_version = ${version}`);
    db.close();
  };
  mark(0);
  await expect(1, /non è ancora ripartito/, ['codice'], { NASS_DATA_DIR: dir });
  mark(99);
  await expect(1, /versione più nuova/, ['codice'], { NASS_DATA_DIR: dir });
});

test('un elenco interrotto a metà da chi lo legge non è un errore', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin' });
  for (let i = 0; i < 500; i++) rmSync(nass.ctx.store.object(objectOf(nass, nass.file(ada.id, `${i}.txt`))));
  const { child, ended } = start(['controlla'], envOf(nass));
  child.stdout!.destroy();
  assert.doesNotMatch((await ended).err, /EPIPE/);
});

test('due comandi insieme al server che scrive non si disturbano', async (t) => {
  const nass = await startNass(t);
  nass.user('ada', { role: 'admin' });
  let working = true;
  const writer = (async () => {
    for (let i = 0; working; i++) {
      nass.ctx.db.run('UPDATE users SET updated_at = ?', i);
      // Un server fa anche altro. Senza nemmeno una pausa SQLite, che non dà turni, potrebbe non lasciar mai passare un comando.
      await new Promise((done) => setTimeout(done, 1));
    }
  })();
  const all = await Promise.all(Array.from({ length: 4 }, () => run(['invito', 'ada'], envOf(nass))));
  working = false;
  await writer;
  for (const { code, err } of all) assert.equal(code, 0, err);
});
