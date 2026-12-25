import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { copyArchive } from '../src/backup.ts';
import { SCHEMA_VERSION } from '../src/core/schema.ts';
import { archive, modeOf } from './cli-help.ts';
import { linux, type Linux } from './cli-linux.ts';

// deploy/install.sh e il comando `nass` che installa, su un Linux finto. I dischi e Node.js sono in cli-installazione-dischi.test.ts.

const HOME = 'var/lib/nass';
const idIn = (pi: Linux): string => /^NASS_SERVER_ID=(.*)$/m.exec(pi.read('etc/nass/nass.env'))![1]!;

/** Una richiesta al server acceso dal finto systemctl. */
function call(pi: Linux, method: string, path: string, body?: object): Promise<any> {
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port: pi.port, method, path: `/api/v1${path}`, rejectUnauthorized: false, headers: { 'Content-Type': 'application/json' } }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (chunk: string) => (text += chunk)).on('end', () => (res.statusCode === 200 ? done(JSON.parse(text)) : fail(new Error(`${res.statusCode} ${text}`))));
    });
    req.on('error', fail).end(body && JSON.stringify(body));
  });
}

/** Un server appena riacceso ci mette un momento a rispondere. */
async function answers(pi: Linux): Promise<{ version: string; server_id: string; name: string }> {
  for (let left = 200; ; left--) {
    try {
      return await call(pi, 'GET', '/info');
    } catch (error) {
      if (!left) throw error;
      await sleep(50);
    }
  }
}

// La copia del database fatta prima di un aggiornamento porta il nome della versione: se due versioni uguali avessero database diversi, tornando
// indietro quella buona andrebbe persa.
test('chi cambia il database cambia anche la versione', () => {
  const { version } = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8'));
  const schemas: Record<string, number> = { '1.0.0': 2 };
  assert.equal(schemas[version], SCHEMA_VERSION, 'alza la versione in package.json, e aggiungila qui');
});

describe('install.sh', { concurrency: 2 }, () => {
  test('installa tutto e mostra il codice QR; ripetuto non cambia nulla; un aggiornamento tiene una copia del database e non lascia il server spento', async (t) => {
    const pi = await linux(t);
    // Chi installa può avere una umask stretta: l'utente «nass» il programma deve leggerlo lo stesso.
    const said = await pi.install(0, [], '', '077');
    for (const path of ['opt/nass', 'opt/nass/src', 'opt/nass/node/bin', 'etc/nass', 'usr/local/bin/nass']) assert.equal(modeOf(pi.path(path)), '755', path);
    assert.match(said, /== Fatto\n[\s\S]*inquadra questo codice QR/);
    assert.ok(!said.includes('Da fare:'));
    assert.deepEqual(pi.asked('apt-get').map((line) => line.split(' ')[1]), ['update', 'install']);
    assert.match(pi.asked('apt-get install')[0]!, / libvips-tools .* libheif-plugin-libde265$/);
    assert.equal(pi.asked('useradd').length, 1);
    assert.equal(modeOf(pi.path(HOME)), '700');
    assert.equal(modeOf(pi.path('etc/nass/nass.env')), '640');
    assert.ok(existsSync(join(pi.fake, 'acceso-nass')), 'il servizio parte con il computer');
    assert.ok(!existsSync(join(pi.fake, 'acceso-nass-copia.timer')));
    const id = idIn(pi);
    assert.equal((await answers(pi)).server_id, id);

    // Con il codice stampato si fa la prima configurazione.
    const [, code] = /codice di configurazione {2}([A-Z0-9-]+)/.exec(said)!;
    const device = { name: 'Prova', platform: 'test' };
    await call(pi, 'POST', '/setup', { setup_code: code, server_name: 'Casa', username: 'ada', display_name: 'Ada', password: 'una password lunga', starter_classes: true, device });
    const about = await answers(pi);

    // Ripetuto: ciò che è stato cambiato a mano resta, e il server non si riavvia per niente.
    const config = `${pi.read('etc/nass/nass.env')}NASS_LOG=warn\n`;
    writeFileSync(pi.path('etc/nass/nass.env'), config);
    const { pid } = pi;
    assert.match(await pi.install(0), /Mind 1\.0\.0 è già installato[\s\S]*Mind 1\.0\.0 è acceso/);
    assert.equal(pi.read('etc/nass/nass.env'), config);
    assert.equal(pi.pid, pid);
    assert.equal(pi.asked('apt-get install').length, 1);

    // Un aggiornamento che si interrompe a metà.
    pi.release('1.1.0');
    pi.breaks('chown');
    const broken = await pi.install(1, ['--si']);
    assert.match(broken, /Aggiorno Mind dalla versione 1\.0\.0 alla 1\.1\.0/);
    assert.ok(broken.endsWith(`riparte da ciò che manca:\n  sudo bash ${pi.source}/deploy/install.sh --si\n`), broken);
    assert.notEqual(pi.pid, pid);
    assert.equal((await answers(pi)).version, '1.0.0', 'il server di prima è di nuovo acceso');

    pi.breaks('chown', false);
    assert.match(await pi.install(0), /Mind 1\.1\.0 è acceso/);
    assert.equal(idIn(pi), id);
    assert.deepEqual(readdirSync(pi.path('opt/nass')).sort(), ['admin', 'deploy', 'node', 'package.json', 'precedente', 'scripts', 'src']);

    // Tornare indietro: il programma di prima è rimasto lì, e se la versione nuova aveva cambiato il database c'è anche quello.
    await pi.stop();
    const db = new DatabaseSync(pi.path(`${HOME}/nass.db`));
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    db.close();
    pi.source = pi.path('opt/nass/precedente');
    const saved = pi.path(`${HOME}/backups/versione-1.0.0.db`);
    const back = await pi.install(1);
    assert.match(back, /dalla versione 1\.1\.0 alla 1\.0\.0/);
    assert.ok(back.includes(`sudo nass ripristina ${saved}\n`));
    // Chi ripete lo stesso comando torna avanti: la copia buona non si tocca. Della versione da cui si arriva invece non c'è, e lo script dice come rimetterla.
    assert.ok((await pi.install(1)).endsWith(`la copia di prima non c'è più. Per rimettere quella più nuova:\n  sudo bash ${pi.path('opt/nass/precedente/deploy/install.sh')}\n`));
    assert.ok((await pi.install(1)).includes(`sudo nass ripristina ${saved}\n`));
    assert.match(await pi.nass(0, 'ripristina', saved), /Spengo il server[\s\S]*Ho rimesso l'archivio di «Casa»[\s\S]*Riaccendo il server/);
    assert.deepEqual(await answers(pi), { ...about, version: '1.0.0' });

    // Anche da /opt/nass: se manca qualcosa lo rimette, e il server riparte perché se ne accorga.
    pi.source = pi.path('opt/nass');
    const without = pi.pid;
    pi.uninstalls('ffmpeg');
    // Nel frattempo qualcuno ha aggiunto il desktop, e con quello il computer si addormenta.
    mkdirSync(pi.path('sys/power'), { recursive: true });
    writeFileSync(pi.path('sys/power/state'), 'freeze mem disk\n');
    writeFileSync(pi.path('etc/systemd/system/display-manager.service'), '');
    assert.match(await pi.install(0), /Mind 1\.0\.0 è già installato[\s\S]*Installo con apt: ffmpeg\.[\s\S]*Mind 1\.0\.0 è acceso[\s\S]*Da fare: Questo computer può addormentarsi/);
    assert.notEqual(pi.pid, without);

    // Solo l'aiuto si può leggere senza essere amministratori.
    pi.env = { FAKE_UID: '1000' };
    assert.match(await pi.nass(0, 'aiuto'), /nass stato/);
  });

  test('nass ripristina rimette una copia su un computer nuovo; disinstallare lascia i file finché qualcuno non scrive il percorso', async (t) => {
    const { nass, copy } = await archive(t);
    await copyArchive(nass.dir, copy);
    const id = nass.ctx.settings.get('server_id');
    const pi = await linux(t);
    await pi.install(0);
    assert.notEqual(idIn(pi), id);
    assert.match(await pi.nass(0, 'ripristina', copy), /Ho rimesso l'archivio/);
    assert.equal(idIn(pi), id, 'la configurazione indica l\'archivio della copia');
    assert.equal((await answers(pi)).server_id, id);

    // Un uso sbagliato non spegne il server; un rifiuto lo riaccende, e non cambia nulla.
    const { pid } = pi;
    await pi.nass(2, 'ripristina');
    await pi.nass(0, 'ripristina', '--help');
    assert.equal(pi.pid, pid);
    assert.match(await pi.nass(1, 'ripristina', copy), /c'è già un archivio/);
    assert.equal(idIn(pi), id);
    assert.equal((await answers(pi)).server_id, id);

    const data = pi.path(HOME);
    assert.match(await pi.install(0, ['--disinstalla'], '\n'), /Non ho toccato nulla/);
    assert.ok(pi.pid);
    assert.match(await pi.install(0, ['--disinstalla'], 's\nsì\n'), /I file sono ancora in/);
    assert.equal(pi.pid, null);
    for (const path of ['opt/nass', 'usr/local/bin/nass', 'etc/systemd/system/nass.service']) assert.ok(!existsSync(pi.path(path)), path);

    // Reinstallando li ritrova da solo.
    assert.match(await pi.install(0), /5 file, /);
    assert.equal(idIn(pi), id);

    // I file non ci sono più, e nemmeno una copia: si può ricominciare.
    await pi.install(0, ['--disinstalla'], 's\n\n');
    renameSync(data, `${data}-via`);
    const lost = await pi.install(1);
    assert.match(lost, /Non trovo l'archivio/);
    assert.ok(!lost.includes('nass ripristina'), 'il comando non c\'è più');
    const [, config, again] = /togli la configurazione di prima e ripeti:\n {2}sudo rm (.*)\n {2}(.*)\n/.exec(lost)!;
    assert.equal(again, `sudo bash ${pi.source}/deploy/install.sh --dati ${data}`);
    const before = readFileSync(config!, 'utf8');
    rmSync(config!);
    await pi.install(0);
    assert.notEqual(idIn(pi), id);
    await pi.install(0, ['--disinstalla'], `s\n${data}\n`);
    mkdirSync(pi.path('etc/nass'), { recursive: true });
    writeFileSync(config!, before);
    renameSync(`${data}-via`, data);
    await pi.install(0);
    assert.equal(idIn(pi), id);

    mkdirSync(join(data, 'mie'));
    assert.match(await pi.install(0, ['--disinstalla'], `s\n${data}\n`), /Ho eliminato anche i file/);
    assert.deepEqual(readdirSync(data), ['mie'], 'ciò che non è di Mind resta');
    assert.ok(!existsSync(pi.path('etc/nass')));
    assert.match(await pi.install(1, ['--disinstalla'], 's\n'), /Mind non è installato/);
  });
});
