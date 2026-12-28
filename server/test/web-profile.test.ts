import { strict as assert } from 'node:assert';
import { test, type TestContext } from 'node:test';
import { hashPassword } from '../src/auth/passwords.ts';
import { createSession } from '../src/auth/sessions.ts';
import { startNass, type Client, type Nass } from './help.ts';
import { check, control, dialog, fill, key, page, pause, press, read, set, until, type Element } from './web-dom.ts';
import { byId, calls, expected, go, hides, network, openWeb, shows, text, toast, writes } from './web-real.ts';
import { choose, fileOf, settled, windowed } from './web-uploads-desk.ts';

// Il proprio profilo contro il server vero: nome e colore, password, dispositivi, uscire, eliminare l'account con tutte le sue strade.

const PASSWORD = 'mare tavolo lampada';
const HASH = await hashPassword(PASSWORD);
const TOKEN = 'nass.token';
const { document } = page;
const field = (id: string) => byId(`c-${id}`);
const problem = (id: string) => byId(`c-${id}-errore`).textContent;
const said = () => read(dialog() ?? assert.fail(`nessuna finestra\n${text()}`));
const main = () => document.querySelector('main')!;
const isInside = () => page.storage.has(TOKEN) && document.querySelector('.shell') !== null;
const row = (nass: Nass, sql: string, ...params: string[]): Record<string, any> | undefined => nass.ctx.db.get(sql, ...params);
const lost = () => { throw new TypeError('fetch failed'); };

/** Anna amministra, Marco no. */
async function start(t: TestContext): Promise<{ nass: Nass; anna: Client; marco: Client }> {
  const nass = await startNass(t);
  return { nass, anna: nass.user('anna', { role: 'admin', passwordHash: HASH }), marco: nass.user('marco', { passwordHash: HASH }) };
}
/** Un altro dispositivo della stessa persona, usato `ago` minuti fa. */
function device(nass: Nass, person: Client, name: string, platform: string, ago = 0): string {
  const { session_id: id } = createSession(nass.ctx, person.id, { name, platform }, '192.168.1.30');
  nass.ctx.db.run('UPDATE sessions SET last_used_at = last_used_at - ? WHERE id = ?', ago * 60_000, id);
  return id;
}
/** Con il mouse o con la tastiera un pulsante premuto ha anche il fuoco: chiusa la finestra che apre, si torna lì. */
function open(label: string): void {
  control(label).focus();
  press(label);
}
/** Esegue davvero la richiesta, ma la risposta non torna. */
function losing(person: Client, wanted: string): void {
  network.intercept = async (method, path, options) => {
    if (`${method} ${path}` !== wanted) return;
    network.intercept = null;
    await person.fetch(path, { ...options, method });
    lost();
  };
}

// ---------------------------------------------------------------- Le regole

test('quanto è robusta una password: gli stessi giudizi dell\'app, e che cosa si legge', async () => {
  const { strength, verdict } = await import(new URL('../admin/js/profile/strength.js', import.meta.url).href);
  for (const [level, ...passwords] of [
    ['short', '', 'corta', 'sette77', '😀😀😀😀'],
    ['weak', 'password', 'Password1', 'ciaociaociao', '12345678', 'aaaaaaaaaaaaaaaaaaaaaaaa', 'abcdefghijklmnop', 'Marco2026', 'màRCO marco 1', 'un cavallo', 'IloveYou!!', '8472619305'],
    ['fair', 'mare tavolo lampada', 'una frase lunga'],
    ['strong', 'un cavallo sul tetto verde', 'correct horse battery staple', 'Xk9$mQ2!vB7&', 'x'.repeat(200)],
    ['long', 'x'.repeat(201)],
  ] as const) for (const password of passwords) assert.equal(strength(password, ['marco']), level, password);
  for (const [password, says] of [
    ['', 'Almeno 8 caratteri. Quattro parole a caso sono facili da ricordare e difficili da indovinare.'], ['mare', 'Mancano ancora 4 caratteri.'], ['mare e ', 'Manca ancora un carattere.'],
    ['x'.repeat(201), 'Troppo lunga: al massimo 200 caratteri.'], ['password', 'Debole: aggiungi una o due parole.'], [PASSWORD, 'Discreta.'], ['un cavallo sul tetto verde', 'Robusta.'],
  ] as const) assert.equal(verdict(password, []).text, says);
});

test('chi se ne va: chi resta ad amministrare, che cosa sparisce, che cosa si legge', async (t) => {
  // Le regole stanno accanto a ciò che conta i file, e quello vuole una pagina aperta.
  const { nass, marco } = await start(t);
  await openWeb(t, nass, marco);
  const { departureOf, isSameName, losses, sharedNote, summary, waiting } = await import(new URL('../admin/js/profile/departure.js', import.meta.url).href);
  const user = (id: string, more = {}) => ({ id, display_name: id, active: true, has_password: true, role: 'member', ...more });
  const me = user('io', { role: 'admin' });
  const [sofia, guest, off] = [user('sofia'), user('ospite', { has_password: false }), user('fermo', { active: false })];
  const kind = (...others: object[]) => { const { kind: name, people = [] } = departureOf('io', [me, ...others]); return [name, ...people.map((one: { id: string }) => one.id)]; };
  assert.deepEqual(kind(sofia, user('anna', { role: 'admin' })), ['simple']);
  assert.deepEqual(kind(sofia, guest, off), ['heir', 'sofia']);
  assert.deepEqual(kind(user('anna', { role: 'admin', has_password: false }), sofia), ['heir', 'sofia'], 'chi non è mai entrato non può amministrare');
  assert.deepEqual(kind(off, guest), ['blocked', 'ospite', 'fermo']);
  assert.deepEqual(kind(), ['only']);

  const files = { hidden: 12040, shared: 12 };
  assert.deepEqual(losses({ files, playlists: { hidden: 1, shared: 3 } }).filter((_: string, i: number) => i !== 1), ['I tuoi file privati: 12.040', 'Le tue cartelle e 1 playlist privata']);
  assert.deepEqual(losses({ files: { hidden: 0, shared: 0 }, playlists: { hidden: 2, shared: 0 } }).filter((_: string, i: number) => i !== 1), ['I tuoi file privati: ora non ne hai', 'Le tue cartelle e 2 playlist private']);
  for (const count of [null, { files: null, playlists: null }, { files: { ...files, isPartial: true }, playlists: null }]) assert.equal(losses(count)[0], 'I tuoi file privati', 'un numero incerto non si dice');
  assert.deepEqual([0, 1, 3].map((n) => waiting(n)[0]), [undefined, 'Un file che aspetta ancora di essere caricato da questo browser', '3 file che aspettano ancora di essere caricati da questo browser']);

  assert.equal(sharedNote(null), 'Conto i tuoi file…');
  assert.equal(sharedNote({ files: null, playlists: null }), 'Sono i file, gli appuntamenti, le spese e le playlist che vedono anche altri.');
  assert.equal(sharedNote({ files: { hidden: 5, shared: 0 }, playlists: { hidden: 1, shared: 0 } }), 'Ora non hai file condivisi: la scelta vale per gli appuntamenti e le spese che vedono anche altri.');
  assert.equal(sharedNote({ files, playlists: { hidden: 0, shared: 3 } }), 'In questo momento: 12 file e 3 playlist, oltre agli appuntamenti e alle spese che vedono anche altri.');
  assert.equal(sharedNote({ files: { ...files, isPartial: true }, playlists: null }), 'In questo momento: più di 12 file, oltre agli appuntamenti e alle spese che vedono anche altri.');

  const said_ = (more: object) => summary({ username: 'io', server: 'Casa', shared: 'transfer', ...more });
  assert.equal(said_({ kind: 'simple' }), 'Stai per eliminare l\'account io da Casa. I contenuti condivisi restano a chi amministra il server.');
  assert.equal(said_({ kind: 'heir', heir: 'Sofia' }), 'Stai per eliminare l\'account io da Casa. I contenuti condivisi passano a Sofia. Da quel momento lo amministra Sofia.');
  assert.equal(said_({ kind: 'heir', heir: 'Sofia', shared: 'delete' }), 'Stai per eliminare l\'account io da Casa. Anche i contenuti condivisi verranno eliminati. Da quel momento lo amministra Sofia.');
  assert.equal(said_({ kind: 'only' }), 'Stai per eliminare l\'account io e tutto l\'archivio di Casa.');
  assert.ok(isSameName('  casa perù ', 'Casa Peru'));
  assert.ok(!isSameName('Casa', 'Casa Perù'));
});

// ---------------------------------------------------------------- La pagina

test('il profilo di chi non amministra: chi è, quanto spazio usa, dove risponde il server', async (t) => {
  const { nass, marco } = await start(t);
  nass.ctx.db.run('UPDATE users SET quota_bytes = 1000 WHERE id = ?', marco.id);
  nass.file(marco.id, 'uno.txt', [], { content: 'x'.repeat(850) });
  await openWeb(t, nass, marco, '#/profilo');
  assert.equal(document.title, 'Il tuo profilo · Mind');
  assert.match(text(), /M Marco\nNome utente\nmarco\nRuolo\nUtente\n/);
  assert.ok(!text().includes('La tua scheda tra gli utenti'), 'quella pagina è di chi amministra');
  assert.match(text(), /850 byte di 1 kB/);
  const bar = () => main().querySelector('.bar i')!;
  assert.equal(bar().className, 'files');
  assert.match(text(), /Chi lo gestisce può attivare l'accesso da fuori\./);
  assert.ok(text().includes(nass.ctx.tls!.fingerprint.slice(0, 4).toUpperCase()));
  for (const title of ['Privacy', 'Assistenza', 'Licenze']) assert.ok(main().all('summary').some((summary) => summary.textContent === title), title);
  assert.match(text(), /in fondo a un appuntamento o a una spesa, scegli “Segnala a chi amministra”/);

  // Arriva altro da un altro dispositivo: lo spazio si aggiorna da solo.
  nass.file(marco.id, 'due.txt', [], { content: 'x'.repeat(100) });
  await until('quasi pieno', () => bar().className === 'nearly-full');
  assert.ok(!text().includes('Non puoi caricare altro.'));
  nass.file(marco.id, 'tre.txt', [], { content: 'x'.repeat(100) });
  await shows('Non puoi caricare altro. Chi amministra il server può darti più spazio.');
  assert.match(text(), /1,1 kB di 1 kB/);
  check();
});

test('il profilo di chi amministra porta alla sua scheda e alle impostazioni; senza un limite non c\'è una barra', async (t) => {
  const { nass, anna } = await start(t);
  nass.ctx.settings.set('remote_address', 'http://nass.prova');
  await openWeb(t, nass, anna, '#/profilo');
  assert.match(text(), /Ruolo\nAmministra\n/);
  assert.equal(control('La tua scheda tra gli utenti').getAttribute('href'), `#/utenti/${anna.id}`);
  assert.equal(main().querySelector('.bar'), null);
  assert.match(text(), /http:\/\/nass\.prova In uso/, 'l\'indirizzo da cui si sta guardando');
  assert.ok(!text().includes('Da un\'altra rete questo server non è raggiungibile'));
  nass.ctx.settings.set('remote_address', null);
  await anna.ok(200, 'PATCH', '/admin/settings', { server_name: 'Casa' });
  await shows('Puoi attivare l\'accesso da fuori in Impostazioni.');
  assert.match(text(), /Amministri tu questo server/);
});

// ---------------------------------------------------------------- Nome e colore

test('nome e colore: l\'avatar cambia mentre si sceglie, e si salva solo ciò che è cambiato e va bene', async (t) => {
  const { nass, marco } = await start(t);
  nass.ctx.db.run("UPDATE users SET color = '#123456' WHERE id = ?", marco.id);
  await openWeb(t, nass, marco, '#/profilo');
  writes();
  open('Modifica');
  check();
  const name = field('display_name');
  assert.deepEqual([document.activeElement.id, name.value], ['c-display_name', 'Marco']);
  assert.deepEqual([name.selectionStart, name.selectionEnd], [0, 5], 'già selezionato: per cambiarlo si scrive e basta');
  assert.ok(dialog()!.all('.swatch').every((swatch) => !swatch.checked), 'un colore fuori dall\'elenco resta finché non se ne sceglie un altro');
  const save = control('Salva');
  const face = () => dialog()!.querySelector('.avatar')!;
  assert.equal(save.disabled, true);
  set(name, 'Marco Bassi');
  assert.deepEqual([face().textContent, save.disabled], ['MB', false]);
  set(name, '   ');
  assert.deepEqual([problem('display_name'), save.disabled], ['', true], 'vuoto non si può salvare, ma chi sta per scrivere non ha sbagliato');
  set(name, 'x'.repeat(61));
  assert.deepEqual([problem('display_name'), save.disabled], ['Troppo lungo: al massimo 60 caratteri.', true]);
  set(name, ' Marco ');
  assert.equal(save.disabled, true, 'gli spazi ai lati non sono una modifica');
  control('Arancio').click();
  control('Arancio').checked = true;
  control('Arancio').fire('change');
  assert.equal(save.disabled, false);
  set(name, 'Marco Bassi');
  assert.match(said(), /Il nome utente, marco, lo può cambiare solo chi amministra\./);
  press('Salva');
  await toast('Profilo aggiornato');
  assert.deepEqual(writes().map(({ method, path, body }) => [method, path, body]), [['PATCH', '/me', { display_name: 'Marco Bassi', color: '#E07A1F' }]]);
  assert.equal(main().querySelector('h2')!.textContent, 'Marco Bassi');
  assert.equal(document.querySelector('.person-name')!.textContent, 'Marco Bassi');
  assert.equal(document.activeElement.textContent, 'Modifica', 'si torna dove si era');

  // Con qualcosa da perdere Esc chiede.
  press('Modifica');
  assert.equal(control('Arancio').checked, true);
  set(field('display_name'), 'Marcolino');
  key('Escape');
  await shows('Scartare le modifiche?');
  press('Annulla', dialog()!);
  await until('si continua', () => dialog()?.querySelector('h2')!.textContent === 'Modifica profilo');
  assert.equal(field('display_name').value, 'Marcolino');
  network.intercept = (method) => (method === 'PATCH' ? lost() : undefined);
  press('Salva');
  await until('l\'errore nel modulo', () => said().includes('Il server non risponde.'));
  network.intercept = null;
  key('Escape');
  await shows('Scartare le modifiche?');
  press('Scarta le modifiche');
  await settled();
  assert.equal(row(nass, 'SELECT display_name FROM users WHERE id = ?', marco.id)!['display_name'], 'Marco Bassi');
  press('Modifica');
  key('Escape');
  await settled();
});

// ---------------------------------------------------------------- La password

async function typing(current: string, next: string): Promise<void> {
  press('Cambia password');
  set(field('current_password'), current);
  press('Avanti');
  await pause();
  set(field('new_password'), next);
  set(field('repeat'), next);
}

test('rinominarsi con una rete lenta: chiusa la finestra il nome è già quello nuovo, anche se un\'altra lettura è in viaggio o si perde', async (t) => {
  const { nass, marco } = await start(t);
  await openWeb(t, nass, marco, '#/profilo');
  const old = await marco.ok(200, 'GET', '/bootstrap');
  /** Cambia nome. La prima lettura è quella di chi salva, la seconda quella dell'avviso dal vivo: `answers` dice come rispondono. */
  const rename = async (name: string, ...answers: (() => Promise<Response | undefined>)[]) => {
    let asked = 0;
    network.intercept = async (method, path) => (method === 'GET' && path === '/bootstrap' ? answers[asked++]?.() : undefined);
    press('Modifica');
    set(field('display_name'), name);
    press('Salva');
    await toast('Profilo aggiornato');
    return () => asked;
  };
  const shown = () => [main().querySelector('h2')!.textContent, document.querySelector('.person-name')!.textContent];
  let isSecond = false;
  const afterSecond = async () => void (await until('la seconda', () => isSecond));
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  await rename('Marco Bassi', afterSecond, async () => ((isSecond = true), void (await gate)));
  assert.deepEqual(shown(), ['Marco Bassi', 'Marco Bassi']);
  release();
  await pause(50);

  isSecond = false;
  await rename('Marco Verdi', afterSecond, async () => ((isSecond = true), lost()));
  await pause(50);
  assert.deepEqual(shown(), ['Marco Verdi', 'Marco Verdi']);

  // Se arrivano al contrario, quella di prima non riporta indietro ciò che si vede.
  const count = await rename('Marco Neri', async () => {
    await until('la seconda è già sullo schermo', () => document.querySelector('.person-name')!.textContent === 'Marco Neri');
    return Response.json(old);
  });
  await until('le due letture', () => count() > 1);
  await pause(50);
  assert.deepEqual(shown(), ['Marco Neri', 'Marco Neri']);
});

test('cambiare la password: quella sbagliata non fa uscire, quella giusta scollega gli altri dispositivi', async (t) => {
  const { nass, marco } = await start(t);
  const other = nass.login(marco.id);
  await openWeb(t, nass, marco, '#/profilo');
  open('Cambia password');
  check();
  assert.equal(document.activeElement.id, 'c-current_password');
  assert.deepEqual([field('username').value, field('username').readOnly], ['marco', true]);
  press('Avanti');
  assert.equal(problem('current_password'), 'Scrivi la password che usi adesso.');
  set(field('current_password'), 'sbagliata');
  await pause();
  press('Avanti');
  await pause();
  assert.equal(document.activeElement.id, 'c-new_password');
  check();
  const level = () => dialog()!.querySelector('.strength')!.dataset['level'];
  assert.equal(level(), 'none');
  set(field('new_password'), 'marco12');
  assert.match(said(), /Manca ancora un carattere\./);
  press('Salva');
  assert.equal(problem('new_password'), 'Almeno 8 caratteri.');
  set(field('new_password'), 'marco2026');
  assert.deepEqual([level(), said().includes('Debole: aggiungi una o due parole.')], ['weak', true]);

  // Mentre si scrive la seconda, finché coincide non c'è niente di sbagliato.
  set(field('new_password'), 'un cavallo sul tetto verde');
  assert.equal(level(), 'strong');
  set(field('repeat'), 'un caval');
  assert.equal(problem('repeat'), '');
  set(field('repeat'), 'un cavolo');
  assert.equal(problem('repeat'), 'Le due password sono diverse.');
  set(field('repeat'), 'un cavallo');
  assert.equal(problem('repeat'), '');
  field('current_password').focus();
  assert.equal(problem('repeat'), 'Le due password sono diverse.', 'andando via sì');
  set(field('repeat'), 'un cavallo sul tetto verde');

  // Un occhio solo per tutte e due quelle nuove.
  control('Mostra la password', dialog()!.querySelector('.group')!).click();
  assert.deepEqual([field('new_password').type, field('repeat').type, field('current_password').type], ['text', 'text', 'password']);
  control('Nascondi la password').click();
  assert.deepEqual([field('new_password').type, field('repeat').type], ['password', 'password']);

  press('Salva');
  await until('rifiutata', () => problem('current_password') === 'La password attuale non è corretta.');
  assert.equal(document.activeElement.id, 'c-current_password');
  assert.ok(isInside(), 'si resta dentro');
  set(field('current_password'), PASSWORD);
  assert.equal(problem('current_password'), '', 'sparisce appena la si corregge');
  press('Salva');
  await toast('Password cambiata. Gli altri dispositivi sono stati scollegati.');
  assert.equal(dialog(), null);
  assert.equal(document.activeElement.textContent, 'Cambia password');
  await shows('Nessun altro dispositivo');
  assert.equal((await other.get('/bootstrap')).status, 401);
  assert.ok(isInside());
  assert.equal((await nass.stranger().post('/auth/login', { username: 'marco', password: 'un cavallo sul tetto verde', device: { name: 'x', platform: 'web', app_version: null } })).status, 200);
});

test('troppi tentativi: si legge quanto manca, e il pulsante aspetta con lui', async (t) => {
  const { nass, marco } = await start(t);
  await openWeb(t, nass, marco, '#/profilo');
  expected.add('POST /me/password 429');
  let asked = 0;
  network.intercept = (_, path) => {
    if (path !== '/me/password') return undefined;
    asked++;
    return Response.json({ error: { code: 'rate_limited', message: 'Troppi tentativi. Riprova tra 2 secondi.', details: { retry_after: 2 } } }, { status: 429 });
  };
  await typing(PASSWORD, 'un cavallo sul tetto verde');
  press('Salva');
  await until('conto alla rovescia', () => said().includes('Troppi tentativi. Puoi riprovare tra 0:02'));
  assert.equal(control('Salva').getAttribute('aria-disabled'), 'true');
  press('Salva');
  await until('scende', () => said().includes('Puoi riprovare tra 0:01'));
  await until('si può riprovare', () => !control('Salva').hasAttribute('aria-disabled'));
  assert.ok(!said().includes('Troppi tentativi'));
  assert.equal(asked, 1);
  network.intercept = null;
  press('Salva');
  await toast('Password cambiata.');
});

test('se si perde la risposta la password può essere già cambiata: riprovando lo si scopre da soli', async (t) => {
  const { nass, marco } = await start(t);
  await openWeb(t, nass, marco, '#/profilo');
  await typing(PASSWORD, 'un cavallo sul tetto verde');
  losing(marco, 'POST /me/password');
  press('Salva');
  await until('non si sa', () => said().includes('Il server non risponde.'));
  await until('si può riprovare', () => !control('Salva').hasAttribute('aria-disabled'));
  press('Salva');
  await toast('Password cambiata.');
  assert.deepEqual(calls.filter(({ path }) => path === '/me/password').map(({ status, body }) => [status, body.current_password]), [[0, PASSWORD], [401, PASSWORD], [204, 'un cavallo sul tetto verde']]);
});

// ---------------------------------------------------------------- I dispositivi

test('dispositivi: prima questo, poi gli ultimi usati; scollegandone uno sparisce subito, e un rifiuto lo riporta', async (t) => {
  const { nass, marco } = await start(t);
  const phone = device(nass, marco, 'iPhone di Marco', 'ios', 5);
  const [old, older] = [device(nass, marco, 'Firefox su Windows', 'web', 60), device(nass, marco, 'Safari su Mac', 'web', 70)];
  for (const [i, name] of ['Edge su Windows', 'iPad', 'Vecchio iPhone'].entries()) device(nass, marco, name, 'ios', 2000 + i);
  await openWeb(t, nass, marco, '#/profilo');
  const names = () => main().querySelector('.devices')!.all('.row-name').map((one) => one.textContent);
  assert.deepEqual(names(), ['Questo browser', 'iPhone di Marco', 'Firefox su Windows', 'Safari su Mac', 'Edge su Windows']);
  assert.match(text(), /Questo browser Prova Collegato oggi alle/);
  assert.match(text(), /iPhone di Marco Ultimo uso: (oggi|ieri) alle \d\d:\d\d 192\.168\.1\.30 Collegato oggi alle/);
  press('Mostra tutti (6)');
  assert.equal(names().length, 7);
  assert.equal(document.activeElement.getAttribute('aria-label'), 'Scollega iPad', 'dalla tastiera si continua da dove si era');
  check();

  press('Scollega iPhone di Marco');
  assert.match(said(), /Scollegare iPhone di Marco\?\nPer usare Mind da lì servirà di nuovo la password\. Sul server non si cancella nulla\./);
  press('Scollega', dialog()!);
  assert.ok(!names().includes('iPhone di Marco'), 'subito, senza aspettare il server');
  await settled();
  assert.equal(document.activeElement.getAttribute('aria-label'), 'Scollega Firefox su Windows', 'il fuoco passa alla riga seguente');
  assert.equal(row(nass, 'SELECT 1 FROM sessions WHERE id = ?', phone), undefined);

  // Già scollegato da un altro: era ciò che si voleva.
  nass.ctx.db.run('DELETE FROM sessions WHERE id = ?', old);
  expected.add('DELETE /me/sessions/… 404');
  press('Scollega Firefox su Windows');
  press('Scollega', dialog()!);
  await settled();
  assert.ok(!names().includes('Firefox su Windows'));

  network.intercept = (method) => (method === 'DELETE' ? lost() : undefined);
  press('Scollega Safari su Mac');
  press('Scollega', dialog()!);
  await until('l\'avviso', () => said().includes('Il server non risponde.'));
  assert.ok(names().includes('Safari su Mac'));
  network.intercept = null;
  press('Annulla');
  await settled();
  assert.ok(row(nass, 'SELECT 1 FROM sessions WHERE id = ?', older));
});

test('dispositivi: una risposta partita prima non fa ricomparire chi si è appena scollegato', async (t) => {
  const { nass, marco } = await start(t);
  device(nass, marco, 'iPhone di Marco', 'ios');
  await openWeb(t, nass, marco, '#/profilo');
  const late = Promise.withResolvers<void>();
  let isRead = false;
  network.intercept = async (method, path, options) => {
    if (`${method} ${path}` !== 'GET /me/sessions') return undefined;
    network.intercept = null;
    const response = await marco.fetch(path, { ...options, method });
    await late.promise;
    isRead = true;
    return response;
  };
  document.fire('visibilitychange');
  await pause(20);
  press('Scollega iPhone di Marco');
  press('Scollega', dialog()!);
  await settled();
  late.resolve();
  await until('riletto', () => isRead);
  await pause(20);
  assert.ok(!text().includes('iPhone di Marco'));
  assert.match(text(), /Nessun altro dispositivo/);
  assert.equal(document.activeElement.textContent, 'Collega un altro dispositivo');
});

test('collegare un altro dispositivo: il codice QR è per tutti, e chi entra compare nell\'elenco', async (t) => {
  const { nass, marco } = await start(t);
  await openWeb(t, nass, marco, '#/profilo');
  press('Collega un altro dispositivo');
  const image = await until('codice QR', () => dialog()?.querySelector('.qr img'));
  assert.equal(image.getAttribute('alt'), 'Codice QR per collegare un altro dispositivo a Mind');
  assert.match(document.activeElement.textContent, /^Scansiona da un altro telefono/, 'su uno schermo piccolo si apre dall\'inizio');
  assert.ok(calls.some(({ path, status }) => path === '/server/qr' && status === 200));
  assert.match(said(), /Accedi con marco e la tua password/);
  assert.match(said(), /l'altro telefono dev'essere nella stessa rete del server\./);
  assert.match(said(), /Da un altro computer basta il browser: apri https:\/\/\S+ e accedi\./);
  check();
  device(nass, marco, 'iPhone nuovo', 'ios');
  press('Fine');
  await shows('iPhone nuovo');

  expected.add('GET /server/qr 500');
  network.intercept = (_, path) => (path === '/server/qr' ? Response.json({ error: { code: 'internal', message: 'Il server ha avuto un problema. Riprova.', details: {} } }, { status: 500 }) : undefined);
  press('Collega un altro dispositivo');
  await until('perché manca', () => said().includes('Il server ha avuto un problema. Riprova.'));
  press('Fine');
  await settled();
});

// ---------------------------------------------------------------- Uscire

test('uscire dal profilo: si legge che cosa sparisce, e se il server non risponde', async (t) => {
  const { nass, marco } = await start(t);
  await openWeb(t, nass, marco, '#/profilo');
  press('Esci', main());
  assert.match(said(), /Uscire da Mind\?\nDa questo browser spariscono l'accesso e la coda di ascolto\. Sul server resta tutto\./);
  await pause(20);
  assert.ok(!said().includes('Adesso il server non risponde'));
  press('Annulla');
  await settled();
  network.intercept = (_, path) => (path === '/info' ? lost() : undefined);
  press('Esci', main());
  await until('lo si dice', () => said().includes('Adesso il server non risponde: questo browser resterà tra i dispositivi collegati finché non lo scolleghi da un altro.'));
  network.intercept = null;
  press('Esci', dialog()!);
  await shows('Hai chiuso la sessione.');
  assert.equal(page.storage.has(TOKEN), false);
  await until('chiusa anche sul server', () => !row(nass, 'SELECT 1 FROM sessions WHERE user_id = ?', marco.id));
});

test('uscire con un file a metà: si dice che cosa resta qui, e una volta sola', async (t) => {
  const { nass, marco } = await start(t);
  const work = nass.klass('files', 'Lavoro', { [marco.id]: 'vaoo' });
  await openWeb(t, nass, marco, '#/file');
  (await until('il pulsante «Aggiungi»', () => document.getElementById('aggiungi'))).click();
  press('Carica file');
  choose(fileOf('film.bin', 'x'.repeat(5000)));
  const sheet = await windowed();
  await until('il foglio è pronto', () => !/Leggo|Preparo/.test(read(sheet)));
  set(byId(`c-class_ids-${work}`), true);
  // Il server non risponde più: il file resta in attesa.
  network.intercept = (method, path) => (path.startsWith('/uploads') && method !== 'DELETE' ? new Promise(() => {}) : undefined);
  press('Carica 1 file', sheet);
  await settled();
  await go('#/profilo');
  press('Esci', main());
  assert.match(said(), /1 file non è ancora arrivato al server: uscendo resta solo su questo computer\./);
  press('Annulla');
  await settled();
  press('Elimina account');
  await until('contato', () => said().includes('Un file che aspetta ancora di essere caricato da questo browser'));
  press('Annulla');
  await settled();
  press('Esci', main());
  press('Esci lo stesso');
  await shows('Hai chiuso la sessione.');
  assert.equal(dialog(), null, 'la cornice non lo chiede di nuovo');
});

// ---------------------------------------------------------------- Eliminare l'account

/** Dal profilo al secondo passo. */
async function toConfirm(): Promise<void> {
  press('Elimina account');
  await until('primo passo', () => dialog()?.all('button').some((button) => button.textContent === 'Continua'));
  press('Continua');
  await until('secondo passo', () => said().includes('Conferma'));
}
async function erase(password = PASSWORD): Promise<void> {
  set(field('password'), password);
  press('Elimina il mio account');
  await shows('Non si può annullare.');
  press('Elimina', dialog()!);
}

test('eliminare l\'account: prima si legge che cosa sparisce e che cosa resta, poi serve la password', async (t) => {
  const { nass, anna, marco } = await start(t);
  const work = nass.klass('files', 'Lavoro', { [marco.id]: 'vaoo' });
  const own = nass.klass('files', 'Diario', { [marco.id]: 'vaoo' }, { scope: 'personal' });
  const secret = nass.file(marco.id, 'uno.txt');
  nass.file(marco.id, 'due.txt', [own]);
  nass.file(marco.id, 'tre.txt', [work, own]);
  const shared = nass.file(marco.id, 'quattro.txt', [work]);
  nass.file(marco.id, 'cinque.txt', [work]);
  nass.file(anna.id, 'di-anna.txt', [work]);
  await marco.ok(201, 'POST', '/playlists', { name: 'Mia' });
  await marco.ok(201, 'POST', '/playlists', { name: 'Di tutti', shared: true });
  await openWeb(t, nass, marco, '#/profilo');
  press('Elimina account');
  assert.match(said(), /Conto i tuoi file…/);
  await until('contati', () => said().includes('In questo momento: 2 file e 1 playlist, oltre agli appuntamenti e alle spese che vedono anche altri.'));
  assert.match(said(), /I tuoi file privati: 3\n/);
  assert.match(said(), /Le tue cartelle e 1 playlist privata\n/);
  assert.match(said(), /I file restano 30 giorni nel cestino di chi amministra\./);
  assert.equal(document.activeElement.textContent, 'Spariscono subito, senza cestino', 'si comincia a leggere da lì');
  check();
  press('Continua');
  await pause();
  check();
  assert.match(said(), /Stai per eliminare l'account marco da Mind\. I contenuti condivisi restano a chi amministra il server\./);
  press('Indietro');
  fill('Elimina anche quelli');
  press('Continua');
  await pause();
  assert.match(said(), /Anche i contenuti condivisi verranno eliminati\./);
  press('Indietro');
  assert.equal(control('Elimina anche quelli').checked, true, 'la scelta resta');
  fill('Lasciali a chi amministra il server');
  press('Continua');
  await pause();
  press('Elimina il mio account');
  assert.equal(problem('password'), 'Scrivi la tua password.');
  await erase('sbagliata');
  await until('rifiutata', () => problem('password') === 'La password non è corretta.');
  assert.ok(isInside());
  writes();
  await erase();
  await shows('Account eliminato');
  assert.ok(document.getElementById('c-username'), 'si torna all\'accesso');
  assert.deepEqual([page.location.hash, page.storage.has(TOKEN)], ['#/file', false]);
  assert.deepEqual(writes().map(({ method, path, body }) => [method, path, body]), [['DELETE', '/me', { password: PASSWORD, shared: 'transfer' }]]);
  assert.equal(row(nass, "SELECT 1 FROM users WHERE username = 'marco'"), undefined);
  assert.equal(row(nass, 'SELECT owner_id FROM files WHERE id = ?', shared)!['owner_id'], anna.id);
  assert.equal(row(nass, 'SELECT 1 FROM files WHERE id = ?', secret), undefined);
});

test('chi è il solo ad amministrare sceglie chi prende il suo posto', async (t) => {
  const { nass, anna, marco } = await start(t);
  await anna.ok(201, 'POST', '/admin/users', { username: 'ospite', display_name: 'Ospite' });
  await openWeb(t, nass, anna, '#/profilo');
  press('Elimina account');
  await shows('Chi amministrerà il server?');
  check();
  assert.ok(!said().includes('Ospite'), 'chi non è mai entrato non può amministrare');
  assert.equal(control('Marco').checked, false, 'nessuno è già scelto');
  press('Continua');
  await until('serve una scelta', () => said().includes('Scegli chi prenderà il tuo posto.'));
  fill('Marco');
  await pause();
  press('Continua');
  await until('secondo passo', () => said().includes('Conferma'));
  assert.match(said(), /I contenuti condivisi passano a Marco\. Da quel momento lo amministra Marco\./);
  press('Indietro');
  assert.equal(control('Marco').checked, true, 'la scelta resta');
  press('Continua');
  await until('secondo passo', () => said().includes('Conferma'));
  await erase();
  await shows('Account eliminato');
  assert.equal(row(nass, 'SELECT role FROM users WHERE id = ?', marco.id)!['role'], 'admin');
});

test('se restano solo persone che non possono amministrare, prima vanno eliminate', async (t) => {
  const { nass, anna, marco } = await start(t);
  nass.ctx.db.run('UPDATE users SET active = 0 WHERE id = ?', marco.id);
  await anna.ok(201, 'POST', '/admin/users', { username: 'ospite', display_name: 'Ospite' });
  await openWeb(t, nass, anna, '#/profilo');
  press('Elimina account');
  await shows('Prima elimina questi account');
  check();
  assert.match(said(), /Ospite Non ha ancora accettato l'invito/);
  assert.match(said(), /Marco Account disattivato/);
  assert.ok(!said().includes('Continua'));
  press('Amministrazione › Utenti');
  await until('gli utenti', () => document.querySelector('h1')!.textContent === 'Utenti' && !dialog());
});

test('l\'unica persona svuota il server: va scritto il suo nome, e si torna alla prima configurazione', async (t) => {
  const nass = await startNass(t);
  const anna = nass.user('anna', { role: 'admin', passwordHash: HASH });
  await anna.ok(200, 'PATCH', '/admin/settings', { server_name: 'Casa Perù' });
  await openWeb(t, nass, anna, '#/profilo');
  await toConfirm();
  assert.match(said(), /Stai per eliminare l'account anna e tutto l'archivio di Casa Perù\./);
  assert.equal(document.activeElement.id, 'c-server_name');
  check();
  set(field('server_name'), 'Casa');
  set(field('password'), PASSWORD);
  press('Elimina il mio account');
  assert.equal(problem('server_name'), 'Non è il nome di questo server.');
  set(field('server_name'), ' casa peru ');
  await erase();
  await shows('Codice di configurazione');
  await toast('Account eliminato');
  assert.equal(row(nass, 'SELECT count(*) AS n FROM users')!['n'], 0);
});

test('se intanto cambia chi può amministrare, si torna al primo passo e lo si dice; anche a chi prima non amministrava', async (t) => {
  const { nass, anna, marco } = await start(t);
  const sofia = nass.user('sofia', { passwordHash: HASH });
  await openWeb(t, nass, marco, '#/profilo');
  await toConfirm();
  nass.ctx.db.run("UPDATE users SET role = CASE id WHEN ? THEN 'admin' ELSE 'member' END", marco.id);
  expected.add('DELETE /me 409');
  await erase();
  await shows('Nel frattempo è cambiato chi può amministrare il server. Controlla di nuovo.');
  check();
  assert.ok(control('Sofia') && control('Anna'));
  fill('Sofia');
  await until('si può andare avanti', () => dialog()!.all('button').some((button) => button.textContent === 'Continua'));
  press('Continua');
  await until('secondo passo', () => said().includes('Conferma'));

  // E se la persona scelta intanto non può più.
  nass.ctx.db.run('UPDATE users SET active = 0 WHERE id = ?', sofia.id);
  expected.add('DELETE /me 422');
  await erase();
  await until('di nuovo al primo passo', () => said().includes('Nel frattempo è cambiato'));
  assert.ok(!said().includes('Sofia'));
  fill('Anna');
  press('Continua');
  await until('secondo passo', () => said().includes('Conferma'));
  await erase();
  await shows('Account eliminato');
  assert.equal(row(nass, 'SELECT role FROM users WHERE id = ?', anna.id)!['role'], 'admin');
});

test('eliminato, ma la risposta si è persa: lo si capisce, invece di dire che la sessione è scaduta', async (t) => {
  const { nass, marco } = await start(t);
  await openWeb(t, nass, marco, '#/profilo');
  await toConfirm();
  losing(marco, 'DELETE /me');
  await erase();
  await shows('Account eliminato');
  assert.ok(document.getElementById('c-username'));
  assert.equal(row(nass, 'SELECT 1 FROM users WHERE id = ?', marco.id), undefined);
});

test('la richiesta non è mai arrivata: si resta dentro e si può riprovare', async (t) => {
  const { nass, marco } = await start(t);
  await openWeb(t, nass, marco, '#/profilo');
  await toConfirm();
  network.intercept = (method, path) => (`${method} ${path}` === 'DELETE /me' ? lost() : undefined);
  await erase();
  await until('non si sa', () => dialog()!.querySelector('h2')!.textContent === 'Elimina account' && said().includes('Il server non risponde.'));
  assert.ok(isInside());
  assert.ok(row(nass, 'SELECT 1 FROM users WHERE id = ?', marco.id));
  network.intercept = null;
  await until('si può riprovare', () => !control('Elimina il mio account').hasAttribute('aria-disabled'));
  await erase();
  await shows('Account eliminato');
  assert.equal(row(nass, 'SELECT 1 FROM users WHERE id = ?', marco.id), undefined);
});

test('la risposta si perde e qualcuno scollega questo browser: l\'account c\'è ancora, e lo si dice', async (t) => {
  const { nass, marco } = await start(t);
  await openWeb(t, nass, marco, '#/profilo');
  await toConfirm();
  network.intercept = (method, path) => (`${method} ${path}` === 'DELETE /me' ? lost() : undefined);
  await erase();
  await until('non si sa', () => said().includes('Il server non risponde.'));
  network.intercept = null;
  const other = nass.login(marco.id);
  await other.ok(204, 'DELETE', `/me/sessions/${marco.session}`);
  await until('all\'accesso', () => document.getElementById('c-username'));
  assert.ok(!text().includes('Account eliminato'));
  assert.ok(row(nass, 'SELECT 1 FROM users WHERE id = ?', marco.id));
  await until('la sessione di prova è chiusa', () => row(nass, 'SELECT count(*) AS n FROM sessions WHERE user_id = ?', marco.id)!['n'] === 1);
  assert.equal(page.storage.has(TOKEN), false);
});
