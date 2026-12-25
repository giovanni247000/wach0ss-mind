import { strict as assert } from 'node:assert';
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { copyArchive } from '../src/copy.ts';
import { attach, disconnect, mountUnit, pointFor } from '../src/storage/connect.ts';
import { readMemory, remember, writeEnv, type Chosen } from '../src/storage/memory.ts';
import { Mover, retire, settleIn } from '../src/storage/move.ts';
import { archive } from './cli-help.ts';
import { call, inhabited, SYSTEM, type Linux, type Row } from './cli-linux.ts';

// install.sh e i dischi scelti dalla pagina «Dischi»: non tocca e non contraddice ciò che ha scritto lei. E se uno di quei dischi si rompe, si rimette la copia.

const UNITS = 'etc/systemd/system';
const ENV = 'etc/nass/nass.env';
const idIn = (pi: Linux): string => /^NASS_SERVER_ID=(.*)$/m.exec(pi.read(ENV))![1]!;
const [ARCHIVE, BACKUP, SPARE] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];

/** Dalla pagina «Dischi» si sono scelti un disco per i file e uno per le copie: è lo stesso codice a lasciare gli stessi file. */
async function choose(pi: Linux, uuid = ARCHIVE): Promise<{ data: string; copies: string; written: string[] }> {
  const from = pi.path('var/lib/nass');
  const { computer } = pi;
  const take = async (uuid: string, name: string, folder: string): Promise<{ chosen: Chosen; unit: string }> => {
    const point = pi.path(pointFor(uuid));
    const unit = join(UNITS, await mountUnit(computer, point));
    writeFileSync(pi.path(unit), `[Unit]\nDescription=Disco di Mind\n\n[Mount]\nWhat=/dev/disk/by-uuid/${uuid}\nWhere=${point}\n`);
    return { unit, chosen: { name, kind: 'disk', size: 1e12, uuid, point, folder: join(point, folder), managed: true, last_seen_at: null } };
  };
  const [archive, backup] = [await take(uuid, 'SSD', 'nass'), await take(BACKUP, 'USB', 'copia-mind')];
  const [data, copies] = [archive.chosen.folder, backup.chosen.folder];
  await pi.run('systemctl', ['stop', 'nass']);
  mkdirSync(data);
  const plan = { from, to: data, server_id: idIn(pi), job: 'lavoro' };
  const mover = new Mover(plan);
  await mover.begin();
  for (const step of ['copy', 'check', 'close', 'check'] as const) await mover[step]();
  const state = await mover.complete([]);
  mover.release();
  await attach(computer, 'nass', [pi.path(pointFor(uuid))], [data]);
  await attach(computer, 'nass-copia', [pi.path(pointFor(BACKUP))]);
  const about = { moved_at: 1, complete: true };
  await settleIn(data);
  await retire(plan, about, state);
  writeEnv(computer, { NASS_DATA_DIR: data, NASS_COPIA: copies });
  remember(computer, { archive: archive.chosen, backup: backup.chosen, previous: { name: null, kind: 'card', size: 3e10, uuid: null, point: '/', folder: from, managed: false, bytes: 5, job: 'lavoro', state, ...about } });
  await pi.run('systemctl', ['enable', '--now', 'nass-copia.timer']);
  await pi.run('systemctl', ['start', 'nass']);
  return { data, copies, written: [archive.unit, backup.unit, ENV, `${UNITS}/nass.service.d/50-dischi.conf`, `${UNITS}/nass-copia.service.d/50-dischi.conf`, 'var/lib/nass-dischi/dischi.json'] };
}

test('dopo aver scelto i dischi dalla pagina, un aggiornamento non tocca e non contraddice ciò che ha scritto lei', async (t) => {
  const rows: Row[] = [[pointFor(ARCHIVE), 'ext4', ARCHIVE, '-'], [pointFor(BACKUP), 'ext4', BACKUP, '-'], ['/mnt/altro', 'ext4', 'uuid-altro-p1', '-'], ['/mnt/stesso', 'ext4', `${ARCHIVE}-p2`, '-']];
  const pi = await inhabited(t, 'var/lib/nass', ...rows);
  await pi.install(0);
  const old = pi.path('var/lib/nass');
  const { data, copies, written } = await choose(pi);
  const before = pi.look(written);
  pi.release('1.1.0');
  const said = await pi.install(0);
  assert.match(said, new RegExp(`Aggiorno Mind dalla versione 1\\.0\\.0 alla 1\\.1\\.0\\.\nI file restano in ${data}\\.\n`));
  assert.match(said, /Mind 1\.1\.0 è acceso[\s\S]*5 file, /);
  assert.ok(!said.includes('Da fare:') && !said.includes('fstab'), said);
  assert.deepEqual(pi.look(written), before);
  assert.ok(pi.read(join(UNITS, 'nass.service')).includes(`\nReadWritePaths=-${data}\n`));

  // Chi riprende dalla cronologia il comando della prima volta non torna indietro, e non sposta nulla.
  const refused = await pi.install(1, ['--dati', old]);
  assert.ok(refused.endsWith(`I file di Mind non sono più in ${old}: li ha spostati la pagina «Dischi», e ora stanno in ${data}. Ripeti senza --dati:\n  sudo bash ${pi.source}/deploy/install.sh\n`), refused);
  renameSync(old, `${old}-via`);
  assert.match(await pi.install(1, ['--si', '--dati', old]), new RegExp(`I file di Mind sono in ${data}\\. Se devono restare lì:\n {2}sudo bash \\S+ --si\n`));
  renameSync(`${old}-via`, old);
  // Una configurazione di prima, rimessa da una copia della scheda SD.
  const env = pi.read(ENV);
  writeFileSync(pi.path(ENV), env.replace(data, old));
  assert.ok((await pi.install(1)).endsWith(`I file di Mind non sono più in ${old}: la pagina «Dischi» li ha spostati in ${data}. Ripeti così:\n  sudo bash ${pi.source}/deploy/install.sh --dati ${data}\n`));
  // Senza la riga della cartella non si tira a indovinare.
  writeFileSync(pi.path(ENV), env.replace(/^NASS_DATA_DIR=.*\n/m, ''));
  assert.match(await pi.install(1), /nass\.env non dice più dove stanno i file di Mind\./);
  assert.ok(pi.pid, 'e il server resta acceso');
  writeFileSync(pi.path(ENV), env);

  // Le copie su un altro disco, a mano: quello di prima la pagina non lo considera più suo, e scollegarlo lo può fare solo chi amministra.
  assert.match(await pi.install(1, ['--copia', pi.path('mnt/stesso/copia')]), /sta sullo stesso disco dei file/);
  const other = pi.path('mnt/altro/copia');
  assert.match(await pi.install(0, ['--copia', other]), /Da fare: Il disco in \S+ si scollega da solo appena apri la pagina «Dischi»/);
  assert.match(pi.read(`${UNITS}/nass-copia.service.d/50-dischi.conf`), /^Wants=\S+-mnt-altro\.mount$/m);
  assert.deepEqual([readMemory(pi.computer).archive?.folder, readMemory(pi.computer).backup], [data, null]);
  await pi.install(0, ['--copia', copies]);
  assert.equal(readMemory(pi.computer).backup?.folder, copies);

  // Il disco dei file è scollegato: non è da preparare, e il comando di prima non basta.
  pi.mounts(SYSTEM, ...rows.slice(1));
  assert.match(await pi.install(1), /non c'è nessun disco collegato\. Collegalo e ripeti:\n[\s\S]*non prepararlo di nuovo: li cancelleresti\.\nSe si è rotto, INSTALLAZIONE\.md spiega .*«Rimettere una copia»\.\n$/);
  pi.mounts(SYSTEM, ...rows);

  // Si toglie Mind e si rimette: i dischi restano collegati, e si sa come scollegarli.
  const bye = await pi.install(0, ['--disinstalla'], 's\n\n');
  for (const unit of written.slice(0, 2)) assert.ok(bye.includes(`'${pi.path(unit)}'`), bye);
  assert.deepEqual(readdirSync(pi.path(UNITS)).sort(), written.slice(0, 2).map((path) => path.slice(UNITS.length + 1)).sort());
  assert.deepEqual(readdirSync(pi.path('etc/udev/rules.d')), []);
  assert.deepEqual(['nass', 'nass-dischi.socket', 'nass-dischi-lavoro', 'nass-copia.timer'].map(pi.enabled), [false, false, false, false]);
  assert.match(await pi.install(0), /5 file, /);
  assert.deepEqual(['nass', 'nass-dischi.socket', 'nass-dischi-lavoro', 'nass-copia.timer'].map(pi.enabled), [true, true, true, true]);
  assert.deepEqual(readMemory(pi.computer).archive?.folder, data);
});

test('se il disco dei file si rompe si ricomincia da vuoto, si sceglie quello nuovo dalla pagina, e si rimette la copia', async (t) => {
  const rows: Row[] = [[pointFor(ARCHIVE), 'ext4', ARCHIVE, '-'], [pointFor(BACKUP), 'ext4', BACKUP, '-']];
  const pi = await inhabited(t, 'var/lib/nass', ...rows);
  await pi.install(0);
  const id = idIn(pi);
  const { data: broken, copies } = await choose(pi);
  await pi.nass(0, 'copia', copies);
  await pi.stop();
  pi.mounts(SYSTEM, rows[1]!, [pointFor(SPARE), 'ext4', SPARE, '-']);
  rmSync(broken, { recursive: true });
  rmSync(pi.path(ENV));
  // Chi non aveva ancora eliminato i file di prima li ha ancora lì: non sono un archivio vuoto, e non lo diventano.
  const refused = await pi.install(1, ['--si', '--copia', copies]);
  const [again, anew] = [broken, '/var/lib/mind'].map((folder) => `\n  sudo bash ${pi.source}/deploy/install.sh --si --copia ${copies} --dati ${folder}\n`);
  assert.ok(refused.includes(`ci sono ancora i file che la pagina «Dischi» ha spostato in ${broken}. Se quel disco funziona collegalo e ripeti così:${again}`), refused);
  assert.ok(refused.endsWith(`serve invece un'altra cartella, per esempio:${anew}`), refused);
  rmSync(pi.path('var/lib/nass'), { recursive: true });
  const [, code] = /codice di configurazione {2}([A-Z0-9-]+)/.exec(await pi.install(0, ['--si', '--copia', copies]))!;
  const device = { name: 'Prova', platform: 'test' };
  await call(pi, 'POST', '/setup', { setup_code: code, server_name: 'Per ora', username: 'chiunque', display_name: 'Chiunque', password: 'una password lunga', starter_classes: true, device });
  assert.match(await pi.nass(1, 'copia', copies), /c'è la copia di un altro server/, 'la copia buona non si sovrascrive con un archivio vuoto');
  assert.match(await pi.nass(0, 'stato'), new RegExp(`Copia su un altro disco +mai\\. Per farla: nass copia ${copies}\n +Copia di ogni notte +${copies}\n`));
  // La pagina non parla più dei file di prima, che impedirebbero di spostare questi, e il computer non aspetta più il disco rotto.
  assert.deepEqual([readMemory(pi.computer).previous, existsSync(pi.path(pointFor(ARCHIVE))), existsSync(pi.path(pointFor(BACKUP)))], [null, false, true]);
  const { data } = await choose(pi, SPARE);

  assert.match(await pi.nass(0, 'ripristina', copies), /Ho rimesso l'archivio/);
  assert.equal(idIn(pi), id, 'gli iPhone lo riconoscono');
  assert.match(await pi.install(0), new RegExp(`I file restano in ${data}\\.[\\s\\S]*5 file, `));
  await pi.nass(0, 'copia', copies);
  const { archive, backup } = readMemory(pi.computer);
  assert.deepEqual([archive?.folder, backup?.folder], [data, copies]);
});

test('con tre comandi i file tornano sulla scheda SD, anche se la pagina li aveva spostati da lì', async (t) => {
  const pi = await inhabited(t, 'var/lib/nass', [pointFor(ARCHIVE), 'ext4', ARCHIVE, '-'], [pointFor(BACKUP), 'ext4', BACKUP, '-']);
  await pi.install(0);
  const home = pi.path('var/lib/nass');
  const { data } = await choose(pi);
  await pi.run('systemctl', ['stop', 'nass']);
  cpSync(data, home, { recursive: true, preserveTimestamps: true });
  const said = await pi.install(0, ['--dati', home]);
  assert.match(said, /5 file, /);
  assert.ok(said.includes(`puoi eliminare la cartella di prima:  sudo rm -r ${data}\n`), said);
  assert.match(said, /Da fare: Il disco in \S+ si scollega da solo appena apri la pagina «Dischi»/);
  assert.ok(!existsSync(pi.path(`${UNITS}/nass.service.d/50-dischi.conf`)));
  // Né il biglietto che li fa sembrare file da eliminare, né il database messo da parte, con i nomi e le password di tutti.
  assert.deepEqual(readdirSync(home).filter((name) => name.includes('spostato')), []);
  // Quelli «di prima» sono di nuovo quelli in uso: la pagina non deve proporre di eliminarli.
  const { archive: chosen, previous, backup } = readMemory(pi.computer);
  assert.deepEqual([chosen, previous, backup?.uuid], [null, null, BACKUP]);

  // Un disco che la configurazione nomina non si scollega, nemmeno se chi lavora sui dischi crede che non serva più.
  const unit = pi.path(join(UNITS, await mountUnit(pi.computer, pointFor(ARCHIVE))));
  writeFileSync(unit, '');
  const env = pi.read(ENV);
  writeEnv(pi.computer, { NASS_COPIA: join(pointFor(ARCHIVE), 'copia') });
  await disconnect(pi.computer, ARCHIVE);
  assert.ok(existsSync(unit));
  writeFileSync(pi.path(ENV), env);
  await disconnect(pi.computer, ARCHIVE);
  assert.ok(!existsSync(unit));
  await pi.install(0, ['--disinstalla'], `s\n${home}\n`);
  assert.deepEqual(existsSync(home) ? readdirSync(home) : [], []);
});

test('un disco con i file di un altro Mind prende il posto di quelli che ci sono, che restano dove stanno', async (t) => {
  const pi = await inhabited(t, 'var/lib/nass', ['/mnt/disco', 'ext4', 'uuid-disco-p1', 'defaults,noatime,nofail']);
  await pi.install(0);
  const [data, old] = [pi.path('mnt/disco/nass'), pi.path('var/lib/nass')];
  const other = (await archive(t)).nass;
  await copyArchive(other.dir, data);
  const [before, id] = [idIn(pi), other.ctx.settings.get('server_id')];
  await pi.run('systemctl', ['stop', 'nass']);
  assert.ok((await pi.install(1, ['--dati', data])).endsWith(`In ${data} c'è un altro archivio, non quello che sta in ${old}.\n`));
  await pi.run('systemctl', ['start', 'nass']);
  await pi.run('systemctl', ['enable', '--now', 'nass-copia.timer']);
  // Come dice la guida, in «Rimettere una copia».
  for (const [folder, server] of [[data, id], [old, before]] as const) {
    rmSync(pi.path(ENV));
    assert.match(await pi.install(0, ['--dati', folder]), new RegExp(`Mind .* è acceso[\\s\\S]*Cartella dei dati +${folder}\n +Id dell'archivio +${server}\n`));
  }
  assert.ok(!pi.enabled('nass-copia.timer'), 'dove vanno le copie di questi file va scelto di nuovo');
});
