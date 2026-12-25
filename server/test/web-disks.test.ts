import { strict as assert } from 'node:assert';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { createApp, createArchive } from '../src/app.ts';
import { COPY_STATE, type Copy } from '../src/copy-state.ts';
import { Nass } from './help.ts';
import { fill as fillDisk } from './storage-help.ts';
import { check, dialog, fill, page, pause, press, set, type Element } from './web-dom.ts';
import { card, cards, closed, later, menu, openDisks, part, PASSWORD, plain, reads, said, STICK, studio, T7, tick } from './web-disks-help.ts';
import { byId, expected, go, text, toast, writes } from './web-real.ts';

// I dischi usati come farebbe una persona: il server e l'aiutante sono quelli veri, il computer è finto.

const { document } = page;
/** Il campo della password, nella finestra aperta. */
const field = (): Element => byId('c-password');

test('un disco nuovo: si sceglie, si conferma, si spostano i file, e quando Mind torna la pagina se ne accorge da sola', async (t) => {
  // Il server resta spento finché non lo si dice: si vede che cosa legge chi aspetta. E se la prova si ferma prima, riparte lo stesso.
  const wake = Promise.withResolvers<void>();
  t.after(() => wake.resolve());
  const bench = await studio(t);
  const { computer, anna } = bench;
  const [first] = [computer.nass.file(anna.id, 'preventivo.pdf', [], { content: 'x'.repeat(5000) })];
  const disk = computer.plug(T7);
  await openDisks(t, bench);
  await reads('Sembra nuovo: non ci trovo nulla.');
  check();
  assert.deepEqual(cards(), ['Samsung PSSD T7']);
  assert.match(text(), /Stanno sulla scheda SD del Raspberry, insieme al sistema\./);
  assert.match(text(), /Non c'è ancora una copia di sicurezza/);

  press('Usa questo disco…');
  check();
  assert.match(said(), /^Come vuoi usare Samsung PSSD T7\?/);
  // Il consigliato è già scelto. Ciò che si perde e ciò che succede si leggono prima del pulsante.
  assert.match(said(), /\(x\) Per i file di Mind \(consigliato\)[^]+\( \) Per la copia di sicurezza[^]+Un disco cifrato però può sembrare vuoto[^]+Mind si spegne e si riaccende da solo[^]+La tua password[^]+Cancella il disco e sposta i file/);
  set(byId('c-use-backup'), true);
  assert.match(said(), /La copia contiene i file di tutti, anche quelli privati[^]+Cancella il disco e usalo per le copie/);
  set(byId('c-use-archive'), true);
  writes();
  press('Cancella il disco e sposta i file');
  assert.match(said(), /Scrivi la tua password\./);
  assert.deepEqual(writes(), []);
  set(field(), 'sbagliata');
  press('Cancella il disco e sposta i file');
  await reads('Non è la password con cui entri in Mind.');

  const start = computer.startServer.bind(computer);
  computer.startServer = async () => {
    await wake.promise;
    return start();
  };
  set(field(), PASSWORD);
  press('Cancella il disco e sposta i file');
  await closed();
  assert.deepEqual(writes().map(({ path, body }) => [path.replace(/[0-9a-f]{16}/, '…'), body.as, body.erase, body.lose_mind_data]), Array(2).fill(['/admin/disks/…/use', 'archive', true, undefined]));
  await reads('Passo ai file su Samsung PSSD T7');
  check();
  assert.match(text(), /Mind si spegne e si riaccende da solo: ci vuole qualche minuto\. Questa pagina si aggiorna appena torna\.[^]+Non spegnere il Raspberry e non staccare il disco\./);
  assert.ok(document.querySelector('.disk-rest')!.hasAttribute('inert'), 'intanto non c\'è nulla da toccare');
  const why = 'Mind si è spento apposta: sta passando ai file sul disco nuovo.';
  await reads(why);
  // Lo dice un attimo prima di smettere di rispondere.
  while (await fetch(computer.nass.base).then(() => true, () => false)) await pause(5);
  const root = document.querySelector('.shell');
  // Lo si legge da qualunque pagina. E tornando qui prima che sia ripartito non si resta davanti a un errore.
  for (const [hash, title] of [['#/utenti', 'Utenti'], ['#/dischi', 'Dischi']]) {
    page.location.hash = hash!;
    await later(`${title} non si legge`, () => document.querySelector('h1')!.textContent === title && text().includes('Riprova'));
    assert.ok(text().includes(why));
  }
  assert.match(text(), /Appena Mind torna, questa pagina si aggiorna da sola\./);

  wake.resolve();
  await reads('Fatto: i file di Mind ora stanno su Samsung PSSD T7');
  assert.equal(document.querySelector('.shell'), root, 'la pagina non è stata ricaricata');
  await later('la striscia sparisce', () => !text().includes('Mind si è spento apposta'));
  check();
  assert.ok(!document.querySelector('.disk-rest')!.hasAttribute('inert'));
  assert.match(plain(text()), /Gli iPhone si ricollegano da soli\. Lascia Samsung PSSD T7 sempre collegato\.\nOra manca la copia di sicurezza: serve un secondo disco\./);
  assert.match(text(), /I file di prima occupano ancora 5 kB della scheda SD/);
  assert.equal(cards().length, 0, 'il disco dei file non è tra quelli da usare');
  assert.equal(computer.nass.ctx.db.get('SELECT id FROM files')!['id'], first);
  press('Ho capito');
  await later('l\'avviso si chiude', () => !document.querySelector('.disk-work'));

  // I file di prima: finché non li si elimina restano sulla scheda.
  press('Eliminali dalla scheda SD…');
  assert.match(said(), /Eliminare i file di prima\?[^]+ora usa quelli su Samsung PSSD T7\.[^]+Non si può annullare\./);
  set(field(), PASSWORD);
  press('Elimina i file di prima');
  await closed();
  // Se quanto si libera non si fa in tempo a contarlo, si dice soltanto che non ci sono più.
  await later('i file di prima sono eliminati', () => /Liberati .+ sulla scheda SD|I file di prima non ci sono più/.test(text()));
  assert.ok(!text().includes('I file di prima occupano ancora'));
  assert.ok(!existsSync(computer.at('/var/lib/nass')) || !readdirSync(computer.at('/var/lib/nass')).includes('objects'));
  assert.ok(computer.disks.includes(disk));
  press('Ho capito');
  await later('l\'avviso si chiude', () => !document.querySelector('.disk-work'));
});

test('una chiavetta con delle foto: si guarda, si sceglie che cosa copiare e chi lo vede, e poi si stacca', async (t) => {
  const bench = await studio(t);
  const { computer } = bench;
  const marco = computer.nass.user('marco');
  computer.nass.klass('files', 'Foto', { [marco.id]: 'v---' });
  computer.nass.klass('files', 'Diario', { [marco.id]: 'vaoo' }, { scope: 'personal' });
  const stick = computer.plug(STICK, [{ fstype: 'exfat', uuid: 'ABCD-1234', label: 'VACANZE' }]);
  fillDisk(stick.parts[0]!.store, { 'DCIM/mare.jpg': 'uno', 'DCIM/monte.jpg': 'due', 'DCIM/altre/lago.jpg': 'tre', 'Elenco.txt': 'quattro', 'Ultimo.pdf': 'cinque' });
  await openDisks(t, bench);
  await reads('occupati: DCIM, Elenco.txt e Ultimo.pdf.');
  // Su una chiavetta con dei file la prima cosa è guardarli. Il resto sta nel menu.
  assert.deepEqual(menu('Altro: VACANZE'), ['Usala per la copia di sicurezza…', 'Cancella tutto e usala per Mind…', 'Scollega']);
  press('Guarda che cosa c\'è');
  await reads('1 cartella e 2 file');
  check();
  assert.match(text(), /Qui puoi guardare e copiare: sulla chiavetta non cambia nulla\./);
  assert.match(page.location.hash, /^#\/dischi\/[0-9a-f]{16}$/);

  press('DCIM');
  await reads('1 cartella e 2 file');
  await reads('mare.jpg');
  assert.match(page.location.hash, /\/1\/DCIM$/);
  page.history.back();
  await later('si torna su', () => document.querySelector('h1')!.textContent === 'VACANZE' && document.querySelectorAll('.disk-entry').length === 3);

  // Con Maiuscole si sceglie tutto ciò che sta in mezzo; una cartella si sceglie dalla sua casella, un file dovunque.
  const boxes = () => document.querySelectorAll('.disk-entries input');
  tick(boxes()[0]!);
  assert.match(text(), /1 cartella scelta/);
  tick(boxes()[2]!, { shiftKey: true });
  assert.match(text(), /1 cartella e 2 file scelti/);
  assert.ok(byId('disco-tutto').checked);
  tick(boxes()[1]!);
  assert.match(text(), /1 cartella e 1 file scelti/);
  press('Copia in Mind…');
  await reads('Decide chi li vede.');
  check();
  assert.match(said(), /^Copiare 1 cartella e 1 file in Mind\?[^]+nella tua cartella “VACANZE”: dentro rifaccio le cartelle della chiavetta\. Quelli che hai già copiato non si ripetono\./);
  press('Copia in Mind', dialog()!);
  assert.match(said(), /Scegli almeno una classe/);
  fill('Diario', true, dialog()!);
  await reads('Li vedi solo tu.');
  fill('Diario', false, dialog()!);
  fill('Foto', true, dialog()!);
  await reads('Li vedrà anche Marco.');
  writes();
  press('Copia in Mind', dialog()!);
  await closed();
  assert.deepEqual(writes()[0]!.body.names, ['DCIM', 'Ultimo.pdf']);
  await reads('Fatto: 4 file sono in Mind, nella cartella “VACANZE”');
  check();

  // Tutto di nuovo: quelli già copiati non si ripetono.
  press('Copia tutto in Mind…');
  assert.match(said(), /^Copiare tutto in Mind\?/);
  fill('Foto', true, dialog()!);
  press('Copia in Mind', dialog()!);
  await closed();
  await reads('Fatto: 1 file è in Mind, nella cartella “VACANZE”');
  assert.match(text(), /4 c'erano già\./);
  press('Apri la cartella');
  await later('la cartella nell\'archivio', () => page.location.hash.startsWith('#/file/cartella/') && text().includes('Elenco') && text().includes('DCIM'));

  await go('#/dischi');
  press('Scollega la chiavetta');
  await reads('Ora puoi staccare VACANZE');
  check();
  assert.match(text(), /Per usarla di nuovo, staccala e ricollegala\./);
  assert.deepEqual(cards(), []);
  computer.yank(stick);
  press('Ho capito', document.querySelector('.notice')!);
  assert.ok(!text().includes('Ora puoi staccare'));
});

test('un disco staccato mentre lo si guarda, e riattaccato: si resta nella stessa cartella', async (t) => {
  const bench = await studio(t);
  const { computer } = bench;
  const stick = computer.plug(STICK, [{ fstype: 'exfat', uuid: 'ABCD-1234', label: 'VACANZE' }]);
  fillDisk(stick.parts[0]!.store, { 'DCIM/mare.jpg': 'uno' });
  await openDisks(t, bench);
  await reads('occupati: DCIM.');
  press('Guarda che cosa c\'è');
  await reads('1 cartella');
  press('DCIM');
  await reads('mare.jpg');
  const before = page.location.hash;
  computer.yank(stick);
  await reads('VACANZE non è più collegata.');
  assert.ok(!text().includes('Scollega'), 'ciò che non c\'è non si scollega');
  check();
  computer.replug(stick);
  await later('di nuovo la cartella', () => page.location.hash !== before && text().includes('mare.jpg'));
  assert.match(page.location.hash, /\/DCIM$/);
  check();
});

test('la copia di sicurezza: si sceglie il disco, si segue, e quando manca si dice', async (t) => {
  const bench = await studio(t);
  const { computer, anna } = bench;
  computer.nass.file(anna.id, 'contratto.pdf');
  const disk = computer.plug({ kernel: 'sdc', size: 2_000_398_934_016, vendor: 'WD', model: 'Elements' }, [{ fstype: 'ntfs', uuid: '01D7F3A2B4C5D6E7', label: 'Elements', taken: 1.2e12 }]);
  fillDisk(disk.parts[0]!.store, { 'Documenti/lettera.txt': 'ciao', 'Windows/System32/ntoskrnl.exe': 'x' });
  await openDisks(t, bench);
  await reads('1,2 TB occupati: Documenti e Windows.');
  assert.match(text(), /C'è anche Windows: forse è il disco di un computer\./);

  assert.deepEqual(menu('Altro: Elements', 'Usalo per la copia di sicurezza…').at(-1), 'Scollega');
  assert.match(said(), /^Usare Elements per la copia di sicurezza\?\nAggiungo una cartella “copia-mind”: ciò che c'è già resta com'è\./);
  check();
  set(field(), PASSWORD);
  writes();
  press('Usalo per le copie');
  await closed();
  assert.deepEqual(writes().map(({ body }) => [body.as, body.erase])[0], ['backup', false]);
  await reads('Le copie di sicurezza ora si fanno su Elements');
  press('Ho capito');
  await reads('Su Elements, ogni notte verso le quattro e mezza.');
  assert.match(text(), /Non ce n'è ancora una completa\./);
  assert.deepEqual(cards(), []);

  // La copia la fa un altro programma, che scrive a che punto è.
  const now = Date.now();
  const write = (copy: Copy) => writeFileSync(join(computer.nass.dir, COPY_STATE), JSON.stringify(copy));
  write({ state: 'running', step: 'copy', started_at: now - 60_000, at: now, files: 0, of_files: 1, bytes: 2e9, of_bytes: 8e9, code: null });
  press('Fai una copia adesso');
  await reads('Prima copia su Elements');
  await reads('2 di 8 GB. Restano circa 3 minuti.');
  check();
  assert.equal(part('Copia di sicurezza').querySelector('[role=progressbar]')!.getAttribute('aria-valuenow'), '25');
  write({ state: 'running', step: 'check', started_at: now - 60_000, at: now, files: 0, of_files: 1, bytes: 0, of_bytes: 8e9, code: null });
  await reads('Rileggo la copia per controllarla: 0 byte di 8 GB. Calcolo quanto ci vuole.');
  computer.nass.ctx.settings.set('last_backup_at', now);
  write({ state: 'done', step: 'check', started_at: now - 60_000, at: now, files: 1, of_files: 1, bytes: 4000, of_bytes: 4000, code: null });
  await reads(': 1 file, 4 kB.');
  check();

  // Un guasto dice che cosa fare, e che la copia di prima vale ancora.
  write({ state: 'failed', step: 'copy', started_at: now, at: now, files: 0, of_files: 0, bytes: 0, of_bytes: 0, code: 'disk_errors' });
  computer.nass.ctx.bus.emit({ topics: ['disks'], origin: null, users: [anna.id] });
  await reads('Elements dà errori mentre ci scrivo. Cambia cavo e riprova.');
  assert.match(part('Copia di sicurezza').textContent, /è ancora buona\./);

  // Si stacca, poi torna: la copia riparte da sola, e si dice perché.
  computer.yank(disk);
  await reads('Il disco delle copie non è collegato');
  assert.match(text(), /È Elements, disco USB da 2 TB\. L'ultima copia è di oggi alle [\d:]+: ciò che è arrivato dopo sta in un posto solo\.\nCollegalo al Raspberry: la copia parte da sola\./);
  check();
  write({ state: 'running', step: 'copy', started_at: Date.now(), at: Date.now(), files: 0, of_files: 0, bytes: 0, of_bytes: 0, code: null });
  computer.replug(disk);
  await reads('Elements è tornato: aggiorno la copia');
  write({ state: 'done', step: 'copy', started_at: now, at: now, files: 1, of_files: 1, bytes: 4000, of_bytes: 4000, code: null });
  await reads(': 1 file, 4 kB.');

  // Si smette: ciò che c'è resta.
  menu('Altro: il disco delle copie', 'Smetti di usarlo per le copie…');
  assert.match(said(), /^Smettere di usare Elements per la copia di sicurezza\?[^]+Ciò che c'è su Elements resta lì: vale ancora, ma non si aggiorna più\./);
  set(field(), PASSWORD);
  press('Smetti di usarlo');
  await closed();
  await later('il disco torna tra gli altri', () => cards().length === 1);
  assert.ok(card('Elements'));
});

test('uno spostamento si ferma, si riprende, si interrompe se il disco si stacca, e si può lasciar perdere', async (t) => {
  const bench = await studio(t);
  const { computer, anna } = bench;
  computer.nass.file(anna.id, 'preventivo.pdf');
  let disk = computer.plug(T7);
  computer.plug(STICK, [{ fstype: 'exfat', uuid: 'ABCD-1234' }]);
  await openDisks(t, bench);
  await reads('Sembra nuovo: non ci trovo nulla.');
  await reads('È vuota: non c\'è nessun file.');
  bench.hold = 'copy';
  press('Usa questo disco…');
  set(field(), PASSWORD);
  press('Cancella il disco e sposta i file');
  await closed();
  await reads('Sposto i file su Samsung PSSD T7');
  await later('si copia', () => document.querySelector('[aria-current=step]')?.textContent.includes('Copio'));
  check();
  assert.match(text(), /Non staccare Samsung PSSD T7 e non spegnere il Raspberry\./);
  assert.deepEqual(cards(), ['SanDisk Ultra'], 'del disco su cui si lavora si parla in cima');
  assert.match(card('SanDisk Ultra').textContent, /Aspetta che finisca: faccio un lavoro alla volta\./);

  press('Ferma lo spostamento…');
  assert.match(said(), /^Fermare lo spostamento\?\nI file restano sulla scheda SD, dove sono adesso, e Mind continua a usarli\.\n[^]+tolgo da Samsung PSSD T7 ciò che avevo copiato\./);
  press('Ferma', dialog()!);
  await closed();
  await reads('Lo spostamento è fermo');
  check();
  // Finché non si decide non si comincia altro, e lo si dice: sugli altri dischi non resta un pulsante che non serve.
  assert.match(card('SanDisk Ultra').textContent, /Prima decidi che cosa fare con il lavoro rimasto a metà: è qui sopra\./);
  assert.ok(!card('SanDisk Ultra').querySelector('.primary'));

  press('Riprendi');
  await later('di nuovo si copia', () => document.querySelector('[aria-current=step]')?.textContent.includes('Copio'));
  computer.yank(disk);
  await reads('Lo spostamento non è riuscito');
  check();
  assert.match(plain(text()), /I tuoi file sono al sicuro: Mind usa ancora quelli sulla scheda SD\.\nSamsung PSSD T7 si è scollegato a metà\. Ricollegalo, meglio in un'altra porta USB, e riprova: riparto da dove ero arrivato\./);
  disk = computer.replug(disk);

  press('Lascia perdere');
  await later('non resta nulla da decidere', () => !document.querySelector('.disk-work'));
  await reads('È vuoto: non c\'è nessun file.');
  assert.deepEqual(readdirSync(computer.inside(disk.parts[0]!)), []);
  assert.ok(card('Samsung PSSD T7').querySelector('.primary'), 'lo si può scegliere di nuovo');
  check();
});

test('se il disco cambia mentre la finestra è aperta lo si dice, e l\'elenco si aggiorna', async (t) => {
  const bench = await studio(t);
  const { computer, anna } = bench;
  const disk = computer.plug(T7);
  await openDisks(t, bench);
  await reads('Sembra nuovo: non ci trovo nulla.');
  const shown = (await anna.get('/admin/disks')).body.disks[1].id;
  const before = card('Samsung PSSD T7');
  press('Usa questo disco…');
  set(field(), PASSWORD);
  computer.yank(disk);
  computer.replug(disk);
  // L'identificativo è quello di prima: dopo un disco staccato e riattaccato non vale più.
  expected.add(`POST /admin/disks/${shown}/use 409`);
  press('Cancella il disco e sposta i file');
  await reads('Il disco è stato staccato o cambiato mentre questa finestra era aperta. Chiudila e controlla l\'elenco.');
  check();
  press('Annulla');
  await closed();
  assert.equal(computer.ran.some((line) => line.startsWith('mkfs')), false);
  // Dalla scheda nuova si può.
  await later('la scheda nuova', () => cards().length === 1 && card('Samsung PSSD T7') !== before && card('Samsung PSSD T7').querySelector('.primary'));
  press('Usa questo disco…');
  set(field(), PASSWORD);
  press('Cancella il disco e sposta i file');
  await closed();
  await reads('Fatto: i file di Mind ora stanno su Samsung PSSD T7');
});

test('i file di un altro Mind: ci si passa da un Mind vuoto, e dopo si sa con quale nome rientrare', async (t) => {
  let casa = '';
  const bench = await studio(t, async () => ({ server_id: casa, server_name: 'Casa', files: 3, at: Date.UTC(2025, 10, 28), is_newer: false }));
  const { computer } = bench;
  const disk = computer.plug({ kernel: 'sda', size: 1e12, vendor: 'WD', model: 'My Passport' }, [{ fstype: 'ext4', uuid: '66666666-6666-4666-8666-666666666666', label: null }]);
  const other = computer.config(join(disk.parts[0]!.store, 'nass'));
  createArchive(other);
  const app = createApp(other);
  casa = app.ctx.settings.get('server_id') as string;
  new Nass(app, other.dataDir, 0, 0).user('piero', { role: 'admin' });
  await app.close();
  await openDisks(t, bench);
  await reads('Qui ci sono i file di un altro Mind: “Casa”, usato l\'ultima volta il 28 novembre');
  check();
  assert.match(text(), /Passa a questi file…/);

  computer.broken.set('mount', { code: 1, out: '', err: 'il disco non si apre' });
  press('Passa a questi file…');
  assert.match(said(), /^Passare ai file di “Casa”\?[^]+Questo Mind è ancora vuoto\.[^]+Rientri con il nome utente e la password che usavi lì\.[^]+Quella con cui entri adesso, non quella di “Casa”\./);
  check();
  set(field(), PASSWORD);
  press('Passa a “Casa”');
  await closed();
  await reads('Il passaggio non è riuscito');
  assert.match(text(), /Non è cambiato nulla: Mind usa ancora i file che usava prima\./);
  check();
  computer.broken.delete('mount');

  press('Riprova');
  await reads('Mind ora usa i file dell\'altro disco. Entra con il nome utente e la password che usavi lì.');
  assert.ok(byId('c-username'));
  assert.equal(computer.nass.ctx.settings.get('server_id'), casa);
});
