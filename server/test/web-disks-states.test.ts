import { strict as assert } from 'node:assert';
import test, { type TestContext } from 'node:test';
import { startNass, type Client, type Nass } from './help.ts';
import { check, dialog, fill, page, pause, press, read, set } from './web-dom.ts';
import { answer, card, CARD, cards, closed, disk, job, known, lacking, later, menu, no, part, plain, pretend, reads, said, type Stage, tick } from './web-disks-help.ts';
import { byId, calls, expected, openWeb, text, toast, writes } from './web-real.ts';

// La pagina «Dischi» in tutti gli stati che su un computer, anche finto, è difficile provocare: le risposte sono inventate, e si guarda che cosa si legge e che cosa si chiede.

const { document } = page;
interface Room { nass: Nass; anna: Client; stage: Stage }
async function open(t: TestContext, first: any, hash?: string): Promise<Room> {
  const nass = await startNass(t);
  const anna = nass.user('anna', { role: 'admin' });
  const stage = await pretend(t, nass, anna, first, hash);
  check();
  writes();
  return { nass, anna, stage };
}
/** Ciò che si è chiesto al server, in breve. */
const asked = (): string[] => writes().map(({ method, path, body }) => `${method} ${path}${body && Object.keys(body).length ? ` ${JSON.stringify(body)}` : ''}`);
const strip = (): string => plain(read(document.querySelector('.disk-work')!));
const buttons = (within = document.querySelector('.disk-work')!): string[] => within.querySelectorAll('button, a').map((one) => plain(one.textContent));
/** Ciò che si è appena chiesto ha avuto risposta. */
const rested = () => later('la risposta', () => !document.querySelector('[aria-busy=true]'));
const said_ = (title: string): string => plain(read(card(title)));

const files = (names: string[], more: object = {}) => ({ state: 'files', used: 312e9, names, ...more });
const YES = { ok: true };
const free = (erase: boolean) => ({ ok: true, erase, room: 6e11 });
const photos = (more: Record<string, any> = {}) => disk({ id: 'f1', key: 'f1', name: 'Elements', size: 2e12, about: 'Disco USB da 2 TB', contents: files(['Documenti', 'Foto']), ...more, can: { look: YES, backup: free(false), ...more['can'] } });
const mindIn = (what: string, ours: boolean, more: object = {}) => ({ what, part: 'p', path: ['nass'], server_id: 'x', server_name: 'Casa', ours, files: 4120, at: new Date(2020, 10, 28).getTime(), is_newer: false, ...more });

test('dove i dischi non si gestiscono si dice perché, e la copia di sicurezza si vede lo stesso', async (t) => {
  const { stage } = await open(t, lacking('docker'));
  assert.match(text(), /I dischi si gestiscono dal computer che ospita Mind\nMind gira dentro Docker/);
  assert.match(text(), /I file di Mind\nDa qui non si vede su quale disco stanno\.[^]+Copia di sicurezza[^]+docker compose exec nass nass copia \/copia/);
  assert.ok(document.querySelectorAll('a').some((one) => one.getAttribute('href')?.endsWith('#con-docker')));
  await stage.show(lacking('system', { last_backup_at: Date.now() - 60_000 }));
  assert.match(text(), /I dischi di questo Mind si gestiscono dal terminale[^]+L'ultima copia è di oggi alle/);
  await stage.show(lacking('off'));
  assert.match(text(), /La gestione dei dischi è spenta\nMind funziona lo stesso, copie comprese\.[^]+sudo systemctl enable --now nass-dischi\.socket/);
  check();
  await stage.show(lacking('broken'));
  assert.match(text(), /Non riesco a leggere i dischi/);
  stage.answer = answer([disk()]);
  press('Riprova');
  await reads('Sembra nuovo: non ci trovo nulla.');
  assert.ok(!text().includes('Non riesco a leggere i dischi'));
  check();
});

test('chi non amministra i dischi non li vede, e non li chiede', async (t) => {
  const nass = await startNass(t);
  nass.user('anna', { role: 'admin' });
  await openWeb(t, nass, nass.user('marco'), '#/dischi');
  assert.notEqual(page.location.hash, '#/dischi');
  assert.doesNotMatch(text(), /Dischi/);
  // Nemmeno quando agli altri si dice che è cambiato qualcosa.
  nass.ctx.bus.emit({ topics: ['disks'], origin: null });
  await pause(260);
  assert.deepEqual(calls.filter(({ path }) => path.startsWith('/admin')), []);
});

test('se non si riesce a leggere nulla si può riprovare, e appena si può la pagina si riempie da sola', async (t) => {
  const { stage } = await open(t, answer([photos()]));
  for (const [hash, title] of [['#/dischi', 'I file di Mind'], ['#/dischi/f1', 'Qui puoi guardare e copiare']]) {
    page.location.hash = '#/utenti';
    await later('un\'altra pagina', () => document.querySelector('h1')!.textContent === 'Utenti');
    const fail = () => stage.refuse('GET /admin/disks', 'internal', {}, 500);
    fail();
    expected.add('GET /admin/disks 500');
    page.location.hash = hash!;
    await reads('Riprova');
    check();
    assert.ok(!text().includes(title!));
    assert.equal(document.querySelector('h1')!.textContent, 'Dischi');
    fail();
    press('Riprova');
    await later('un altro tentativo', () => !stage.next.size && document.querySelector('main')!.textContent.includes('Riprova'));
    await stage.show(stage.answer);
    await reads(title!);
    assert.ok(!text().includes('Riprova'));
  }
  // Anche passando dal disco all'elenco si riprova: non si resta ad aspettare nulla.
  page.location.hash = '#/utenti';
  await later('un\'altra pagina', () => document.querySelector('h1')!.textContent === 'Utenti');
  stage.refuse('GET /admin/disks', 'internal', {}, 500);
  page.location.hash = '#/dischi/f1';
  await reads('Riprova');
  page.location.hash = '#/dischi';
  await reads('I file di Mind');
});

test('fermare un lavoro che intanto è finito, o quasi: non è un guasto, e non lo si dice come se lo fosse', async (t) => {
  const own = disk({ uses: ['job'] });
  const going = answer([own], { job: job({ disk: own }) });
  const { stage } = await open(t, going);
  const stop = 'POST /admin/disks/job/stop';
  expected.add(`${stop} 409`);
  press('Ferma lo spostamento…');
  stage.refuse(stop, 'disk_refused', { code: 'busy', by: 'job' });
  press('Ferma');
  await reads('È troppo tardi per fermarmi: sto già finendo.');
  check();
  // Finito mentre ci si pensava: com'è andata si legge in cima.
  stage.refuse(stop, 'disk_refused', { code: 'gone' });
  stage.answer = answer([disk({ uses: ['archive'] })], { archive: 'd1', job: job({ disk: own, state: 'done', can_stop: false }) });
  press('Ferma');
  await closed();
  await reads('Fatto: i file di Mind ora stanno su Samsung PSSD T7');
  assert.doesNotMatch(text(), /è stato staccato/);
  await stage.show(going);
  press('Ferma lo spostamento…');
  press('Ferma');
  await closed();
  assert.deepEqual(asked(), Array(3).fill(stop));
});

test('un lavoro finito male: che cosa si può fare, e che cosa si chiede', async (t) => {
  const reason = { code: 'unreadable_files', count: 8, names: ['“IMG_2031.jpg”'] };
  const failed = (more: object = {}) => answer([disk({ uses: ['job'] })], { job: job({ state: 'failed', reason, can_stop: false, can_retry: true, ...more }) });
  const { stage } = await open(t, failed());
  assert.deepEqual(buttons(), ['Sposta tutti gli altri', 'Riprova', 'Lascia perdere']);
  assert.match(strip(), /8 file sulla scheda SD non si leggono più: “IMG_2031\.jpg” e altri 7\.\nGli altri li posso spostare lo stesso/);
  press('Sposta tutti gli altri');
  await rested();
  press('Riprova');
  await rested();
  assert.deepEqual(asked(), ['POST /admin/disks/job/retry {"accept_losses":true}', 'POST /admin/disks/job/retry']);
  // Un rifiuto si legge lì accanto.
  stage.refuse('POST /admin/disks/job/retry', 'disk_refused', { code: 'busy', by: 'update' });
  expected.add('POST /admin/disks/job/retry 409');
  press('Riprova');
  await reads('Mind si sta aggiornando: aspetta che finisca.');
  assert.ok(strip().includes('Mind si sta aggiornando'));

  // Eliminando i file di prima invece non c'è nulla che si possa lasciare indietro.
  await stage.show(failed({ kind: 'cleanup' }));
  assert.deepEqual(buttons(), ['Riprova', 'Lascia perdere']);
  await stage.show(failed({ reason: { code: 'erase_interrupted' }, can_retry: false }));
  assert.deepEqual([buttons(), strip().split('\n')[1]], [['Ho capito'], 'Samsung PSSD T7 non è pronto']);
  await stage.show(failed({ state: 'stopped', reason: null }));
  assert.deepEqual(buttons(), ['Riprendi', 'Lascia perdere']);
  await stage.show(answer([], { job: job({ state: 'done' }) }));
  assert.deepEqual(buttons(), ['Ho capito']);
  stage.answer = answer([disk()]);
  press('Ho capito');
  await later('non se ne parla più', () => !document.querySelector('.disk-work'));
  assert.deepEqual(asked().at(-1), 'DELETE /admin/disks/job');
});

test('a che punto è un lavoro si aggiorna da solo, senza ridisegnare nulla e senza tornare indietro', async (t) => {
  const own = disk({ uses: ['job'], title: 'Samsung PSSD T7 (…T14F2A)' });
  const at = (more: object) => ({ ...answer([own], { job: job({ disk: own, ...more }) }) });
  const { stage } = await open(t, at({ can_stop: true }));
  const heading = document.querySelector('.disk-work h2')!;
  const now = () => [document.querySelector('.disk-point')!.textContent, document.querySelector('[role=progressbar]')!.getAttribute('aria-valuenow'), document.querySelector('[aria-current=step]')!.textContent];
  assert.deepEqual(now(), ['7,2 di 12 GB. Restano circa 9 minuti.', '60', '2Copio']);
  // Chi chiede solo a che punto si è riceve il nome senza ciò che distingue due dischi uguali: vale quello dell'elenco.
  stage.answer = at({ done: 9e9, left: 60 });
  stage.answer.job.disk.title = 'Samsung PSSD T7';
  await reads('9 di 12 GB. Resta circa un minuto.');
  assert.deepEqual([now()[1], plain(heading.textContent), document.querySelector('.disk-work h2') === heading], ['75', 'Sposto i file su Samsung PSSD T7 (…T14F2A)', true]);

  stage.answer = { ...at({ step: 'check', done: 0, total: 0, left: null }), change: 2 };
  await reads('Controllo che sia arrivato tutto: calcolo quanto ci vuole.');
  assert.deepEqual(now().slice(1), [null, '3Controllo']);
  // Gli ultimi arrivi si copiano dopo il controllo: a chi guarda non deve sembrare che si ricominci.
  stage.answer = { ...at({ step: 'copy', done: 1e6, total: 2e6, left: null }), change: 3 };
  await reads('1 di 2 MB.');
  assert.equal(now()[2], '3Controllo');
  check();

  press('Ferma lo spostamento…');
  assert.match(said(), /Fermare lo spostamento\?/);
  press('Annulla');
  await closed();
  assert.deepEqual(asked(), []);
  await stage.show(answer([own], { job: job({ step: 'erase', can_stop: false }) }));
  assert.deepEqual(buttons(), [], 'mentre si cancella non ci si ferma');
});

test('ogni disco ha un solo pulsante principale, e dice perché ciò che ci si aspetta non si può fare', async (t) => {
  const disks = [
    disk({ id: 'a', key: 'a', serial: 'T14F2A', title: 'Samsung PSSD T7 (…T14F2A)' }),
    disk({ id: 'b', key: 'b', serial: 'T19B31', title: 'Samsung PSSD T7 (…T19B31)', contents: files(['Documenti', 'Foto']), can: { look: YES, backup: free(false) } }),
    disk({ id: 'c', key: 'c', name: 'SanDisk Ultra', kind: 'stick', contents: files(['DCIM']), about: 'Chiavetta USB da 64 GB', can: { look: YES, erase: no('replug'), archive: no('replug'), backup: free(false) } }),
    disk({ id: 'd', key: 'd', name: 'Kingston', contents: { state: 'unreadable', why: 'encrypted' }, can: { erase: no('replug'), archive: no('replug'), backup: no('replug') } }),
    disk({ id: 'e', key: 'e', name: 'STAMPE', kind: 'stick', contents: files(['Stampe']), can: { look: YES, erase: no('read_only'), archive: no('read_only'), backup: no('read_only') } }),
    disk({ id: 'f', key: 'f', name: 'Film', contents: null, uses: ['other'], can: { eject: no('used'), erase: no('used'), archive: no('used'), backup: no('used') } }),
    disk({ id: 'g', key: 'g', name: 'Piccolo', contents: { state: 'empty' }, can: { archive: no('too_small', { needed: 48e9, room: 7e9 }), backup: no('too_small', { needed: 40e9, room: 7e9 }) } }),
    disk({ id: 'h', key: 'h', name: 'Nuovo Mind', contents: files(['nass'], { mind: mindIn('archive', false) }), can: { adopt: no('newer') } }),
    disk({ id: 'i', key: 'i', name: 'Casa', contents: files(['nass'], { mind: mindIn('archive', false) }), can: { adopt: no('not_empty') } }),
    disk({ id: 'j', key: 'j', name: 'Copie', contents: files(['copia-mind'], { mind: mindIn('copy', true, { path: ['copia-mind'] }) }), can: { backup: free(false) } }),
    disk({ id: 'k', key: 'k', name: 'Dati', contents: null, uses: ['other'], can: { eject: no('used'), erase: no('used'), archive: free(false), backup: free(false) } }),
    disk({ id: 'l', key: 'l', name: 'Appena arrivato', contents: null, can: { erase: no('unseen'), archive: no('unseen'), backup: no('unseen') } }),
    disk({ id: 'm', key: 'm', name: 'Quasi nuovo', contents: files(['Samsung Software'], { used: 6e8 }), can: { look: YES } }),
  ];
  await open(t, answer(disks));
  const principal = Object.fromEntries(cards().map((title) => [title, card(title).querySelectorAll('.primary').map((one) => one.textContent)]));
  assert.deepEqual(principal, {
    'Samsung PSSD T7 (…T14F2A)': ['Usa questo disco…'], 'Samsung PSSD T7 (…T19B31)': ['Guarda che cosa c\'è'], 'SanDisk Ultra': ['Guarda che cosa c\'è'], Kingston: [], STAMPE: ['Guarda che cosa c\'è'], Film: [], Piccolo: [],
    'Nuovo Mind': [], Casa: ['Come riprendere questi file…'], Copie: ['Riprendi le copie su questo disco'], Dati: ['Usa questo disco…'], 'Appena arrivato': [], 'Quasi nuovo': ['Usa questo disco…'],
  });
  assert.match(said_('Samsung PSSD T7 (…T14F2A)'), /Hai due Samsung PSSD T7\. Il numero di serie di questo finisce con T14F2A/);
  assert.match(said_('Samsung PSSD T7 (…T19B31)'), /Questo è quello con Documenti e Foto\./);
  assert.match(said_('Kingston'), /È cifrato[^]+Per cancellarlo, staccalo e riattaccalo: così ho la certezza che è proprio questo\./);
  assert.match(said_('STAMPE'), /È protetta da scrittura/);
  assert.match(said_('Film'), /Lo usa già un altro programma: da qui non si tocca\./);
  assert.match(said_('Piccolo'), /Per la copia di sicurezza servono 40 GB e ne ha 7\./);
  assert.match(said_('Nuovo Mind'), /Questi file vengono da una versione più nuova di Mind/);
  assert.match(said_('Dati'), /Il computer su cui gira Mind lo usa già\. Ci posso aggiungere i file di Mind, o la copia di sicurezza/);
  assert.match(said_('Appena arrivato'), /L'ho trovato\. Guardo che cosa contiene…/);
  // Ciò che non si può resta nel menu, spento, con il motivo.
  const [, erase] = menu('Altro: SanDisk Ultra');
  assert.match(erase!, /^Cancella tutto e usala per Mind…\s*Per cancellarla, staccala e riattaccala/);
  assert.deepEqual(menu('Altro: Film'.replace('Film', 'Quasi nuovo')), ['Guarda che cosa c\'è', 'Scollega']);

  press('Come riprendere questi file…');
  assert.match(said(), /^Riprendere i file di “Casa”\nUn Mind usa un gruppo di file alla volta, e questo ne contiene già 9120\. Per tornare a “Casa” serve il terminale\.[^]+Intanto non cancellare questo disco\./);
  check();
  assert.ok(dialog()!.querySelector('a.primary')!.getAttribute('href')!.endsWith('#rimettere-una-copia'));
  press('Chiudi');
  await closed();
  assert.deepEqual(asked(), []);
});

test('un disco con dei file di Mind si cancella solo dopo averlo detto due volte', async (t) => {
  const old = disk({ name: 'Casa', contents: files(['nass', 'Foto'], { mind: mindIn('archive', false) }), can: { look: YES, adopt: no('not_empty'), archive: no('too_small', { needed: 1.2e12, room: 98e10 }) } });
  const { stage } = await open(t, answer([old]));
  const entries = menu('Altro: Casa', 'Cancella tutto e usalo per Mind…');
  assert.deepEqual(entries, ['Guarda che cosa c\'è', 'Cancella tutto e usalo per Mind…', 'Scollega']);
  check();
  assert.match(said(), /^Cancellare tutto su Casa\?[^]+Per i file di Mind servono 1,2 TB e ha posto per 980 GB\./);
  assert.match(said(), /Qui ci sono i file di Mind “Casa”\. Se non ne hai un'altra copia, vanno persi per sempre\.\nSpariscono anche Foto\./);
  const go = 'Cancella tutto e usalo per le copie';
  fill('La tua password', 'segreta');
  press(go);
  assert.match(said(), /Prima di cancellare spunta questa casella\./);
  assert.deepEqual(asked(), []);
  fill('Ho un\'altra copia di questi file, o non mi servono più');
  assert.doesNotMatch(said(), /Prima di cancellare spunta/);
  stage.refuse('POST /admin/disks/d1/use', 'disk_refused', { code: 'mind_data' });
  expected.add('POST /admin/disks/d1/use 409');
  press(go);
  await reads('Qui ci sono dei file di Mind che prima non si vedevano.');
  press(go);
  await closed();
  assert.deepEqual(asked(), Array(2).fill('POST /admin/disks/d1/use {"as":"backup","mark":"m1","erase":true,"lose_mind_data":true,"password":"segreta"}'));
});

test('la password: troppi tentativi si dicono, e ciò che si è scritto resta cambiando scelta', async (t) => {
  const { stage } = await open(t, answer([photos({ can: { archive: free(true), backup: free(false) } })]));
  menu('Altro: Elements', 'Cancella tutto e usalo per Mind…');
  fill('La tua password', 'segreta');
  fill('So che cosa c\'è e non mi serve più');
  set(byId('c-use-backup'), true);
  assert.deepEqual([byId('c-password').value, byId('c-consent').checked], ['segreta', true]);
  stage.refuse('POST /admin/disks/f1/use', 'rate_limited', { retry_after: 600 }, 429);
  expected.add('POST /admin/disks/f1/use 429');
  press('Cancella tutto e usalo per le copie');
  await later('si dice che cosa non va', () => dialog()!.querySelectorAll('.problem').some((one) => one.visible && one.textContent.length > 10));
  check();
  assert.ok(dialog(), 'la finestra resta aperta');
  press('Annulla');
  await closed();
});

test('lo spazio che finisce: si propone il disco che c\'è, e intanto si svuota il cestino', async (t) => {
  const full = { ...CARD, parts: [{ ...CARD.parts[0], used: 58e9, free: 3.2e9 }] };
  const first = answer([disk()], { last_backup_at: Date.now() });
  const { nass, anna, stage } = await open(t, { ...first, disks: [full, disk()] });
  stage.stats = { disk: { total: 63e9, free: 3.2e9 }, trash: { count: 41, bytes: 8.6e9 } };
  await stage.show({ ...first, disks: [full, disk()] });
  const home = () => plain(read(part('I file di Mind')));
  assert.match(home(), /La scheda SD è quasi piena\nRestano 3,2 GB\. Sotto 1 GB Mind non accetta più file nuovi\.[^]+Lo spazio passa da 61,2 GB a 1 TB\.\nIntanto puoi svuotare il cestino: libera 8,6 GB\.[^]+Mind ne occupa 12 GB, compresi 8,6 GB nel cestino\./);
  check();
  const file = nass.file(anna.id, 'vecchio.txt');
  await anna.ok(200, 'POST', '/files/batch', { op: 'trash', ids: [file] }).catch(() => anna.ok(204, 'DELETE', `/files/${file}`));
  press('Svuota il cestino…');
  assert.match(said(), /41 file spariscono per sempre, per tutti gli utenti \(8,6 GB\)/);
  stage.stats = { disk: { total: 63e9, free: 11.8e9 }, trash: { count: 0, bytes: 0 } };
  press('Svuota il cestino');
  await toast('Cestino svuotato');
  await later('il cestino è vuoto', () => !home().includes('cestino'));
  assert.equal(nass.ctx.db.get('SELECT count(*) AS n FROM files')!['n'], 0);

  press('Sposta i file su Samsung PSSD T7…');
  assert.match(said(), /^Spostare i file di Mind su Samsung PSSD T7\?\nPer usarlo devo prima cancellarlo\./);
  press('Annulla');
  await closed();
  await stage.show({ ...first, disks: [{ ...full, parts: [{ ...full.parts[0], used: 62e9, free: 6e8 }] }] });
  assert.match(home(), /Mind non accetta più file nuovi\nSulla scheda SD resta meno di 1 GB\.[^]+Collega un disco USB più grande: compare qui, e ci sposto i file\./);

  // Un disco che si usa com'è: conta ciò che ci resta, non quanto è grande.
  const half = photos({ can: { archive: { ok: true, erase: false, room: 668e9 } } });
  await stage.show({ ...first, disks: [full, half] });
  assert.match(home(), /Sposta i file su Elements…\s+Lì ci sono 668 GB liberi\./);
  press('Sposta i file su Elements…');
  assert.match(said(), /Ciò che c'è già su Elements resta com'è\./);
  press('Annulla');
  await closed();
  // Mentre si copia in Mind da un altro disco lo spostamento aspetta: e intanto quel disco non si propone per le copie.
  const busy = { archive: no('busy', { by: 'import' }) };
  const copying = { id: 'i1', user_id: anna.id, disk: { id: 'x', title: 'Vacanze', about: 'Chiavetta USB da 64 GB' }, state: 'running', found: { files: 9, bytes: 9e6 }, done: { files: 1, bytes: 1e6 }, skipped: { already: 0, trashed: 0, unreadable: 0 }, current: 'a.jpg', left: 60, error: null, started_at: 1, finished_at: null, folder: null };
  await stage.show({ ...first, last_backup_at: null, import: copying, disks: [full, disk({ can: busy })] });
  assert.doesNotMatch(home(), /Sposta i file|Collega un/);
  assert.doesNotMatch(plain(read(part('Copia di sicurezza'))), /Usa Samsung/);
  assert.doesNotMatch(said_('Samsung PSSD T7'), /Sto copiando dei file/, 'è un altro disco: questo si può staccare');
  press('Usa questo disco…');
  assert.match(said(), /Per spostare qui i file di Mind aspetta che finisca la copia in corso, o fermala\./);
  assert.doesNotMatch(said(), /Consigliato/);
  press('Annulla');
  await closed();
});

test('il disco dei file si rompe: se ne propone un altro, anche grande uguale, e niente che non riuscirebbe', async (t) => {
  const own = disk({ uses: ['archive'], contents: null, parts: [{ id: 'p', label: null, format: 'ext4', size: 1e12, used: 3e11, free: 7e11, readable: false }], can: { archive: no('archive_here'), backup: no('archive_here'), eject: no('archive_here'), erase: no('archive_here') } });
  const twin = disk({ id: 'd2', key: 'k2', title: 'Samsung PSSD T7 (…T19B31)', serial: 'T19B31' });
  const broken = (disks: any[]) => answer(disks, { archive: 'd1', read_only: true, last_backup_at: Date.now(), nightly_backup: true });
  const { stage } = await open(t, broken([own, twin]));
  stage.stats = { disk: { total: 1e12, free: 7e11 }, trash: { count: 41, bytes: 8.6e9 } };
  await stage.show(broken([own, twin]));
  const home = () => plain(read(part('I file di Mind')));
  assert.match(home(), /non si può più scrivere[^]+Sposta i file su Samsung PSSD T7 \(…T19B31\)…/);
  // Quanto spazio si guadagna non è il motivo, e il cestino su un disco che si lascia solo leggere non si svuota.
  assert.doesNotMatch(home(), /Lo spazio passa|cestino:/);
  check();
  await stage.show(broken([own]));
  assert.match(home(), /Collega un altro disco USB: compare qui, e ci sposto i file\./);
});

test('i file di prima: si eliminano, o si toglie l\'avviso se il disco non c\'è più', async (t) => {
  const old = disk({ id: 'v1', key: 'v1', name: 'My Passport', uses: ['previous'], contents: null });
  const previous = (can: object, more: object = {}) => answer([old], { previous: { ...known(old), bytes: 48e9, moved_at: new Date(2020, 11, 12).getTime(), can, ...more } });
  const { stage } = await open(t, previous(YES));
  const home = () => plain(read(part('I file di Mind')));
  assert.match(home(), /I file di prima occupano ancora 48 GB di My Passport\nSono quelli del 12 dicembre 2020, prima dello spostamento\. Non si aggiornano più: non valgono come copia di sicurezza\. Tienili finché non ne hai una\./);
  press('Eliminali da My Passport…');
  assert.match(said(), /Liberi 48 GB su My Passport\. Non si può annullare\./);
  fill('La tua password', 'segreta');
  press('Elimina i file di prima');
  await closed();
  // Il disco di adesso ha dato un errore: quelli di prima possono servire ancora.
  const ways = () => buttons(document.querySelector('main')!).filter((label) => /avviso|Elimina|My Passport/.test(label));
  await stage.show({ ...previous(YES), error_at: Date.now() });
  assert.match(home(), /Il disco che usi adesso ha dato un errore: per ora tienili\. Per spostare di nuovo i file togli questo avviso: questi restano dove sono\./);
  assert.deepEqual(ways(), ['Eliminali da My Passport…', 'Togli questo avviso…', 'Scollega My Passport']);
  // Se non ci si può più scrivere non li si può nemmeno eliminare: senza un'altra strada i file non si potrebbero più portare via da lì.
  await stage.show({ ...previous(YES), read_only: true });
  assert.match(home(), /decidi che cosa fare dei file di prima[^]+da qui non li elimino\. Per spostare i file su un altro disco togli questo avviso: questi restano dove sono\./);
  assert.deepEqual(ways(), ['Togli questo avviso…', 'Scollega My Passport']);
  await stage.show(previous(YES));
  assert.doesNotMatch(home(), /per ora tienili/);

  // Sta su un disco esterno: lo si può staccare senza decidere nulla.
  stage.next.set('POST /admin/disks/v1/eject', () => {
    stage.answer = { ...previous(no('gone'), { disk: null }), disks: [CARD] };
    return Response.json(stage.answer);
  });
  press('Scollega My Passport');
  await reads('Sto scollegando My Passport: non staccarlo ancora.');
  await reads('Ora puoi staccare My Passport');
  assert.equal(document.activeElement, document.querySelector('h1'), 'che si può staccare si legge in cima');
  assert.deepEqual(asked(), ['DELETE /admin/disks/previous {"password":"segreta"}', 'POST /admin/disks/v1/eject']);

  await stage.show(previous(no('unreadable_files')));
  assert.match(home(), /Qualcuno di quei file non si leggeva più, e non l'ho potuto spostare: esiste solo lì, quindi da qui non li elimino\./);
  check();
  await stage.show(previous(no('read_only')));
  assert.match(home(), /My Passport si può solo leggere, e da qui non riesco a eliminarli\. Per usarlo ancora togli questo avviso, staccalo e riattaccalo: poi lo puoi preparare da capo\./);
  assert.deepEqual(buttons(document.querySelector('main')!).filter((label) => /avviso|Elimina/.test(label)), ['Togli questo avviso…']);
  await stage.show({ ...previous(no('gone'), { disk: null }), disks: [CARD] });
  assert.match(home(), /I file di prima non si trovano più\nErano rimasti su My Passport dopo lo spostamento del 12 dicembre 2020\. Se quel disco è solo scollegato, ricollegalo/);
  press('Non ce l\'ho più…');
  assert.match(said(), /^Togliere questo avviso\?/);
  fill('La tua password', 'segreta');
  stage.answer = answer();
  press('Togli l\'avviso');
  await closed();
  assert.ok(!home().includes('file di prima'));
  assert.deepEqual(asked(), ['DELETE /admin/disks/previous {"password":"segreta","forget":true}']);
});

test('la copia che aspetta una risposta, e quella da riprendere su un disco che si era lasciato', async (t) => {
  const wd = photos({ uses: ['backup'], contents: null });
  const at = Date.now();
  const removed = answer([wd], { backup: known(wd), last_backup_at: at - 86_400_000, nightly_backup: true, copy: { state: 'failed', step: 'copy', started_at: at, at, files: 0, of_files: 0, bytes: 0, of_bytes: 0, code: 'many_removed', removed: 5210, of: 9120 } });
  const { stage } = await open(t, removed);
  const copies = () => plain(read(part('Copia di sicurezza')));
  assert.match(copies(), /La copia aspetta una tua risposta/);
  press('Non li ho eliminati io');
  assert.match(said(), /^Se non li hai eliminati tu\nNon cancellare nulla e lascia Elements com'è/);
  press('Chiudi');
  await closed();
  press('Li ho eliminati io…');
  assert.match(said(), /^Toglierli anche dalla copia\?\nDa Elements spariscono per sempre i 5210 file che in Mind non ci sono più\./);
  press('Aggiorna la copia');
  assert.match(said(), /Scrivi la tua password\./);
  fill('La tua password', 'segreta');
  press('Aggiorna la copia');
  await closed();
  assert.deepEqual(asked(), ['POST /admin/disks/backup/run {"accept_removed":true,"password":"segreta"}']);

  // Ci sono le copie di un altro Mind: riprovare non serve, e la sola cosa da fare è anche il solo pulsante.
  const taken = { state: 'failed', step: 'copy', started_at: at, at, files: 0, of_files: 0, bytes: 0, of_bytes: 0, code: 'taken' };
  await stage.show(answer([wd], { backup: known(wd), last_backup_at: null, nightly_backup: true, copy: taken }));
  assert.match(copies(), /Nella cartella delle copie c'è qualcos'altro, per esempio la copia di un altro Mind, e non la tocco\. Smetti di usarlo e poi sceglilo di nuovo/);
  assert.deepEqual(buttons(part('Copia di sicurezza')), ['Smetti di usarlo…']);
  press('Smetti di usarlo…');
  fill('La tua password', 'segreta');
  press('Smetti di usarlo');
  await closed();
  assert.deepEqual(asked(), ['DELETE /admin/disks/backup {"password":"segreta"}']);

  // Un altro disco al posto di questo: lo si dice una volta sola, da qualunque strada ci si arrivi.
  const other = photos({ id: 'n1', key: 'n1', name: 'Seagate' });
  await stage.show(answer([wd, other], { backup: known(wd), last_backup_at: at, nightly_backup: true }));
  menu('Altro: Seagate', 'Usalo per la copia di sicurezza…');
  assert.match(said(), /Prende il posto di Elements: la copia che c'è lì resta, ma non si aggiorna più\./);
  press('Annulla');
  await closed();
  await stage.show(answer([wd, disk()], { backup: known(wd), last_backup_at: at, nightly_backup: true }));
  press('Usa questo disco…');
  fill('Per la copia di sicurezza');
  assert.equal(said().split('Prende il posto').length, 2, said());
  press('Annulla');
  await closed();

  // In una cartella della rete: non è un disco staccato, e non ce n'è uno da scollegare.
  const away = { ...known(wd), disk: null, elsewhere: true, name: null, size: 0, title: 'Un disco', about: 'Un disco', folder: '/mnt/rete/mind' };
  await stage.show(answer([], { backup: away, last_backup_at: at - 3_600_000, nightly_backup: true }));
  assert.match(copies(), /Nella cartella delle copie \(\/mnt\/rete\/mind\), ogni notte verso le quattro e mezza\.[^]+Fai una copia adesso/);
  assert.deepEqual(menu('Altro: il disco delle copie'), ['Smetti di usarla per le copie…']);

  // Senza un disco per le copie, se ce n'è uno che ne ha già una si propone quello.
  const ours = photos({ id: 'o1', key: 'o1', contents: files(['copia-mind'], { mind: mindIn('copy', true, { path: ['copia-mind'], at: at - 3_600_000 }) }) });
  await stage.show(answer([disk(), ours], { last_backup_at: at - 3_600_000 }));
  press('Riprendi le copie su Elements…');
  assert.match(said(), /^Riprendere le copie su Elements\?\nAggiorno la copia che c'è già/);
  fill('La tua password', 'segreta');
  press('Riprendi le copie');
  await closed();
  assert.deepEqual(asked(), ['POST /admin/disks/o1/use {"as":"backup","mark":"m1","erase":false,"password":"segreta"}']);
  await stage.show(answer([disk()]));
  assert.match(copies(), /Non c'è ancora una copia di sicurezza[^]+Collega un secondo disco e sceglilo per le copie/);
  assert.ok(!copies().includes('Usa Samsung'), 'l\'unico disco serve prima ai file');
});

test('una copia in Mind che va avanti, si ferma o finisce male', async (t) => {
  const stick = photos({ kind: 'stick', about: 'Chiavetta USB da 64 GB' });
  const me = { id: '' };
  const work = (more: object = {}) => ({
    id: 'i1', user_id: me.id, disk: { id: 'f1', title: 'Elements', about: 'Chiavetta USB da 64 GB' }, state: 'running', found: { files: 1240, bytes: 9e9 }, done: { files: 318, bytes: 2e9 }, skipped: { already: 0, trashed: 0, unreadable: 0 }, current: 'IMG_1.jpg',
    left: 360, error: null, started_at: 1, finished_at: null, folder: { id: 'c'.repeat(26), name: 'Elements' }, ...more,
  });
  const busy = { look: YES, eject: no('busy', { by: 'import' }), erase: no('busy', { by: 'import' }), archive: no('busy', { by: 'import' }), backup: no('busy', { by: 'import' }) };
  const at = (more: object = {}, disks = [{ ...stick, can: { ...stick.can, ...busy } }]) => answer(disks, { import: work(more) });
  const { stage, anna, nass } = await open(t, at({ state: 'counting', found: { files: 800, bytes: 5e9 }, done: { files: 0, bytes: 0 }, left: null, folder: null }));
  assert.match(strip(), /Copio in Mind i file di Elements\nConto i file: per ora 800 file, 5 GB\./);
  assert.match(said_('Elements'), /Sto copiando dei file in Mind: non staccarla\./);
  me.id = anna.id;
  stage.answer = at();
  await reads('Copio 319 di 1240 file. Restano circa 6 minuti.');
  assert.equal(document.querySelector('[role=progressbar]')!.getAttribute('aria-valuenow'), '26');
  check();

  // Se finisce mentre ci si pensa, com'è andata si deve poter leggere: non la si ferma più.
  press('Ferma la copia…');
  assert.match(said(), /^Fermare la copia\?\nI file già copiati restano in Mind\./);
  stage.answer = at({ state: 'done', done: { files: 1100, bytes: 8e9 }, skipped: { already: 120, trashed: 3, unreadable: 1 }, left: null }, [stick]);
  press('Ferma', dialog()!);
  await closed();
  await reads('Fatto: 1100 file sono in Mind, nella cartella “Elements”');
  assert.deepEqual(asked(), []);
  assert.match(strip(), /120 c'erano già\.\n3 li avevi già copiati, e adesso sono nel cestino: li ho lasciati lì\.\n1 non si legge: il disco dà errore\./);
  assert.deepEqual(buttons(), ['Apri la cartella', 'Scollega la chiavetta', 'Ho capito']);
  assert.equal(document.querySelector('.disk-work a')!.getAttribute('href'), `#/file/cartella/${'c'.repeat(26)}`);
  check();

  // Se qualcosa non si è letto sta ancora solo sul disco: chi lo svuota deve saperlo.
  const isGood = () => document.querySelector('.disk-work')!.className.split(' ').includes('warn') === false;
  assert.ok(!isGood());
  await stage.show(at({ state: 'done', done: { files: 1100, bytes: 8e9 }, left: null }, [stick]));
  assert.ok(isGood());
  await stage.show(at({ state: 'done', done: { files: 0, bytes: 0 }, skipped: { already: 0, trashed: 0, unreadable: 12 }, left: null, folder: null }, [stick]));
  assert.match(strip(), /Non ho copiato nulla\n12 non si leggono: il disco dà errore\./);
  assert.deepEqual([isGood(), buttons()], [false, ['Scollega la chiavetta', 'Ho capito']]);
  await stage.show(at({ state: 'done', done: { files: 0, bytes: 0 }, skipped: { already: 12, trashed: 0, unreadable: 0 }, left: null, folder: null }, [stick]));
  assert.match(strip(), /Non c'era nulla di nuovo da copiare/);
  // I file li ha copiati qualcun altro: la cartella è sua, e da qui non si apre.
  const marco = nass.user('marco', { role: 'admin' });
  calls.length = 0;
  nass.ctx.bus.emit({ topics: ['users'], origin: null });
  await later('Marco è nell\'elenco', () => calls.some(({ path }) => path === '/bootstrap'));
  await pause(50);
  await stage.show(at({ state: 'done', user_id: marco.id, done: { files: 1100, bytes: 8e9 }, left: null }, [stick]));
  assert.match(strip(), /Fatto: 1100 file sono in Mind, nella cartella “Elements” di Marco/);
  assert.deepEqual(buttons(), ['Scollega la chiavetta', 'Ho capito']);

  const cause = async (error: object, disks = [stick]): Promise<string> => {
    await stage.show(at({ state: 'failed', error, left: null, finished_at: 2 }, disks));
    return strip().split('\n')[2]!;
  };
  assert.equal(await cause({ code: 'unplugged' }, []), 'La chiavetta si è staccata a metà. Ricollegala e riprova: i file già copiati non si ripetono.');
  assert.match(strip(), /318 file sono già in Mind, nella cartella “Elements”\./);
  assert.equal(await cause({ code: 'no_space', needed: 48e9, room: 12e9 }), 'Non ci stanno: servono 48 GB e in Mind ne restano 12.');
  assert.equal(await cause({ code: 'quota', needed: 48e9, room: 12e9 }), 'Non ci stanno nello spazio che hai: servono 48 GB e ne restano 12. Lo puoi cambiare in Utenti.');
  assert.match(await cause({ code: 'unreadable' }), /^Elements dà errori mentre leggo\. Prova un'altra porta USB/);
  assert.equal(await cause({ code: 'failed', message: 'Una regola di Mind.' }), 'Una regola di Mind.');
  assert.match(await cause({ code: 'failed' }), /^Si è fermata prima di finire\. Riprova/);
  await stage.show(at({ state: 'stopped', done: { files: 0, bytes: 0 }, folder: null }, [stick]));
  assert.match(strip(), /La copia in Mind è ferma\nSe la rifai, i file già copiati non si ripetono\./);
  stage.answer = answer([stick]);
  press('Ho capito');
  await later('non se ne parla più', () => !document.querySelector('.disk-work'));
  assert.deepEqual(asked(), ['DELETE /admin/disks/import']);
});

test('dentro a un disco: diviso in parti, lungo, con i file di Mind, o che non si apre', async (t) => {
  const pieces = [{ id: 'p1', label: 'Vacanze', format: 'exfat', size: 4e10, used: 1e10, free: 3e10, readable: true }, { id: 'p2', label: null, format: 'ext4', size: 2e10, used: null, free: null, readable: true }, { id: 'p3', label: 'EFI', format: null, size: 1e8, used: null, free: null, readable: false }];
  const { stage } = await open(t, answer([photos({ parts: pieces })]), '#/dischi/f1');
  const names = () => document.querySelectorAll('.disk-entries .disk-name').map((one) => one.textContent);
  assert.deepEqual(names(), ['Vacanze', 'Parte 2']);
  const entry = (name: string, more: object = {}) => ({ name, kind: 'file', size: 1000, modified_at: Date.now(), ...more });
  const pages: any[] = [{ entries: [entry('DCIM', { kind: 'folder' }), entry('a.jpg')], next: 2, skipped: 2, mind: true }, { entries: [entry('b.pdf')], next: null, skipped: 2, mind: true }];
  for (const from of [0, 2]) stage.next.set(`GET /admin/disks/files?part=p1&from=${from}`, () => Response.json(pages.shift()));
  press('Vacanze');
  await reads('1 cartella e 1 file, e altri');
  check();
  assert.match(text(), /Qui ci sono anche dei file di Mind\. Da qui non si aprono: ci sono dentro i file privati di tutti\.\n2 nomi non si riescono a leggere: quei file qui non si vedono\./);
  press('Mostra altri');
  await later('gli altri', () => names().length === 3);
  assert.match(text(), /1 cartella e 2 file/);
  tick(byId('disco-tutto'));
  byId('disco-tutto').fire('change');
  assert.match(text(), /1 cartella e 2 file scelti/);

  // Una cartella vuota, una che non c'è più, e un disco che dà errore: allora si riprova.
  stage.next.set('GET /admin/disks/files?part=p1&path=DCIM&from=0', () => Response.json({ entries: [], next: null, skipped: 0, mind: false }));
  press('DCIM');
  await reads('Questa cartella è vuota.');
  // Ciò che è nascosto non si elenca, ma chi guarda deve sapere che c'è.
  stage.next.set('GET /admin/disks/files?part=p1&path=Nascosta&from=0', () => Response.json({ entries: [], next: null, skipped: 0, hidden: 3, mind: false }));
  page.location.hash = '#/dischi/f1/1/Nascosta';
  await reads('Ci sono anche 3 cose nascoste: qui non si vedono, e non le copio.');
  assert.doesNotMatch(text(), /è vuota/);
  stage.refuse('GET /admin/disks/files?part=p1&path=Persa&from=0', 'disk_refused', { code: 'gone' });
  expected.add('GET /admin/disks/files?part=p1&path=Persa&from=0 409');
  page.location.hash = '#/dischi/f1/1/Persa';
  await reads('Questa cartella non c\'è più, o il disco è stato staccato.');
  check();
  stage.refuse('GET /admin/disks/files?part=p1&path=Rotta&from=0', 'disk_refused', { code: 'unreadable' });
  expected.add('GET /admin/disks/files?part=p1&path=Rotta&from=0 409');
  page.location.hash = '#/dischi/f1/1/Rotta';
  await reads('Dà errori mentre lo leggo. Prova un\'altra porta USB, o un altro cavo.');
  stage.next.set('GET /admin/disks/files?part=p1&path=Rotta&from=0', () => Response.json({ entries: [entry('salvo.txt')], next: null, skipped: 0, mind: false }));
  press('Riprova');
  await reads('salvo.txt');

  // Se non si vede più nessun disco non è colpa di questo: non si dice che è stato staccato.
  const before = stage.answer;
  await stage.show(lacking('broken'));
  assert.match(text(), /Adesso i dischi da qui non si vedono\./);
  assert.doesNotMatch(text(), /non è più collegato/);
  stage.next.set('GET /admin/disks/files?part=p1&path=Rotta&from=0', () => Response.json({ entries: [entry('di nuovo.txt')], next: null, skipped: 0, mind: false }));
  await stage.show(before);
  await reads('di nuovo.txt');

  page.location.hash = '#/dischi/altro';
  await reads('Questo disco non è collegato.');
  check();
  press('Torna ai dischi');
  await later('la pagina con tutti i dischi', () => page.location.hash === '#/dischi' && cards().length === 1);
});

test('una cartella con migliaia di file: scegliere tutto vale anche per ciò che non si vede ancora', async (t) => {
  const entry = (name: string) => ({ name, kind: 'file', size: 1000, modified_at: Date.now() });
  const many = (from: number, count: number) => Array.from({ length: count }, (_, i) => entry(`IMG_${from + i}.jpg`));
  const { stage } = await open(t, answer([photos({ parts: [{ id: 'p1', label: null, format: 'exfat', size: 4e10, used: 1e10, free: 3e10, readable: true }] })]));
  const folder = 'GET /admin/disks/files?part=p1&path=DCIM&from=';
  stage.next.set(`${folder}0`, () => Response.json({ entries: many(0, 30), next: 30, skipped: 0, hidden: 0, mind: false }));
  page.location.hash = '#/dischi/f1/1/DCIM';
  await reads('30 file, e altri');
  const names = () => document.querySelectorAll('.disk-entries .disk-name').map((one) => one.textContent);
  const boxes = () => document.querySelectorAll('.disk-entries input');
  const everything = () => {
    byId('disco-tutto').checked = !byId('disco-tutto').checked;
    byId('disco-tutto').fire('change');
  };
  everything();
  assert.match(text(), /Tutto: 30 file, e altri/);
  press('Copia tutto in Mind…');
  assert.match(said(), /^Copiare “DCIM” in Mind\?/);
  press('Annulla');
  await closed();

  // La rete che cade non toglie ciò che si vede già, né ciò che si è scelto.
  const lost = (): never => {
    stage.next.set(`${folder}30`, lost); // la pagina insiste da sola, un paio di volte
    throw new TypeError('fetch failed');
  };
  stage.next.set(`${folder}30`, lost);
  press('Mostra altri');
  await toast('Il server non risponde');
  assert.deepEqual([names().length, boxes().every((box) => box.checked)], [30, true]);
  // Due pressioni sono una richiesta sola.
  let count = 0;
  const gate = Promise.withResolvers<void>();
  const slow = (): any => {
    count++;
    stage.next.set(`${folder}30`, slow);
    return gate.promise.then(() => Response.json({ entries: many(30, 12), next: null, skipped: 0, hidden: 0, mind: false }));
  };
  stage.next.set(`${folder}30`, slow);
  press('Mostra altri');
  press('Mostra altri');
  gate.resolve();
  await later('gli altri', () => names().length === 42);
  assert.deepEqual([count, new Set(names()).size], [1, 42]);
  // Anche ciò che è arrivato dopo è scelto. Togliendone uno, partono gli altri.
  assert.match(text(), /42 file scelti/);
  tick(boxes()[40]!);
  assert.match(text(), /41 file scelti/);
  press('Copia in Mind…');
  assert.match(said(), /^Copiare 41 file in Mind\?/);
  check();
});

test('scollegare: finché non si può staccare lo si dice, e se non si riesce si dice perché', async (t) => {
  const { stage } = await open(t, answer([photos()]));
  stage.refuse('POST /admin/disks/f1/eject', 'disk_refused', { code: 'in_use' });
  expected.add('POST /admin/disks/f1/eject 409');
  menu('Altro: Elements', 'Scollega');
  assert.match(said_('Elements'), /Lo sto scollegando: non staccarlo ancora\./);
  await toast('Lo sta usando un altro programma: aspetta che finisca, e riprova.');
  assert.doesNotMatch(said_('Elements'), /scollegando/);
  menu('Altro: Elements', 'Scollega');
  await reads('Ora puoi staccare Elements');
  assert.equal(document.activeElement, document.querySelector('h1'), 'si legge in cima, e il pulsante premuto non c\'è più');
  check();
  assert.deepEqual(cards(), []);
  // Riattaccato è lo stesso disco con un numero nuovo: l'avviso non serve più.
  await stage.show(answer([photos({ id: 'f2' })]));
  assert.ok(!text().includes('Ora puoi staccare'));
  assert.deepEqual(cards(), ['Elements']);
  assert.match(text(), /Per usarl|Elements/);
});

test('mentre si guarda un disco appena attaccato non succede nulla a ciò che si sta facendo', async (t) => {
  const { stage } = await open(t, answer([disk()]));
  await pause(260);
  calls.length = 0;
  await pause(260);
  assert.deepEqual(calls.filter(({ path }) => path.startsWith('/admin')), [], 'se non va avanti nulla non si chiede nulla');
  menu('Altro: Samsung PSSD T7');
  const before = card('Samsung PSSD T7');
  stage.stats = { ...stage.stats, disk: { total: 63e9, free: 50e9 } };
  await stage.show(answer([disk()], { change: 5 }));
  assert.equal(card('Samsung PSSD T7'), before, 'la scheda non si ridisegna se non cambia');
  press('Usa questo disco…');
  fill('La tua password', 'segreta');
  await stage.show(answer([disk(), photos()], { change: 6 }));
  assert.deepEqual([byId('c-password').value, cards().length], ['segreta', 2]);
  press('Annulla');
  await closed();
  await pause();
});
