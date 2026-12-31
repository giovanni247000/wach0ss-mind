import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Element } from './web-dom.ts';
import { check, control, dialog, fill, installBrowser, key, page, pause, press, read, set, until } from './web-dom.ts';
import { CONTRIBUTE, FakeServer, FINGERPRINT, READ } from './web-fake.ts';

// L'amministrazione usata come farebbe una persona, contro un server finto che rispetta il contratto e annota ogni richiesta.

const NOTHING = { view: false, add: false, edit: 'none', delete: 'none' };
const EDIT = { view: true, add: true, edit: 'all', delete: 'own' };
const FULL = { view: true, add: true, edit: 'all', delete: 'all' };

let server = new FakeServer();
let session: { end: () => void; onend: (message: string) => void };
const { document } = page;
const text = () => read(document.body);
const shows = (what: string) => until(`"${what}"`, () => text().includes(what));
const byId = (id: string): Element => document.getElementById(id) ?? assert.fail(`manca #${id}\n${text()}`);
const toast = () => byId('messaggi').textContent;

/** Apre una pagina e aspetta che abbia finito di leggere. */
async function go(hash: string): Promise<void> {
  page.location.hash = hash;
  await pause();
  await until(hash, () => page.location.hash === hash && document.querySelector('h1') && !document.querySelector('.skeleton'));
  check();
}

/** Un archivio di prova, e la sessione di `username`. */
async function enter(username = 'anna') {
  server.dropStreams();
  server = new FakeServer();
  const anna = server.addUser('Anna Ferri', { username: 'anna', role: 'admin' });
  const marco = server.addUser('Marco Bassi', { username: 'marco' });
  const sofia = server.addUser('Sofia', { has_password: false, last_seen_at: null, session_count: 0, invite_expires_at: Date.now() + 2 * 86_400_000 });
  const documents = server.addClass('Documenti');
  const invoices = server.addClass('Fatture', { color: '#D9483B', default_grant: READ });
  const personal = server.addClass('Personale', { scope: 'personal', icon: 'lock' });
  const busy = server.addClass('Privato', { area: 'calendar', scope: 'busy', icon: 'person' });
  page.location.value = '#/panoramica';
  byId('messaggi').replaceChildren();
  session.end();
  session.onend('');
  await login(username);
  await until('dentro', () => document.querySelector('.shell') && !document.querySelector('.skeleton'));
  server.writes();
  return { anna, marco, sofia, documents, invoices, personal, busy };
}
async function login(username: string, password = 'password-lunga'): Promise<void> {
  await until('accesso', () => document.getElementById('c-password'));
  check();
  fill('Nome utente', username);
  fill('Password', password);
  press('Accedi');
}

before(async () => {
  installBrowser((path, options) => server.fetch(path, options));
  ({ session } = await import(new URL('../admin/js/api.js', import.meta.url).href));
  await import(new URL('../admin/js/main.js', import.meta.url).href);
});
after(() => {
  session.end();
  session.onend('');
  server.dropStreams();
});

test('accesso: gli errori restano nel modulo, poi si entra; uscendo il gettone sparisce', async () => {
  await enter();
  assert.match(text(), /400 GB liberi su 1 TB/);
  assert.equal(page.storage.get('nass.token'), [...server.tokens.keys()][0]);
  press('Esci');
  await shows('Hai chiuso la sessione.');
  assert.equal(page.storage.size, 0);
  await until('sessione chiusa sul server', () => server.tokens.size === 0);
  await login('anna', 'sbagliata');
  await shows('Nome utente o password non corretti.');
  assert.equal(control('Password').value, 'sbagliata', 'ciò che si è scritto resta');
  assert.equal(server.tokens.size, 0);
});

test('ogni pagina si apre, ha un titolo e comandi con un nome', async () => {
  const { anna, marco, sofia, documents, busy } = await enter();
  for (const hash of ['#/utenti', '#/utenti/nuovo', `#/utenti/${marco.id}`, `#/utenti/${anna.id}`, `#/utenti/${sofia.id}`, '#/classi', '#/classi/nuova?area=files', '#/classi/nuova?area=calendar',
    `#/classi/${documents.id}`, `#/classi/${busy.id}`, '#/permessi', '#/avvisi', '#/attivita', '#/impostazioni', '#/profilo', '#/panoramica']) {
    await go(hash);
    assert.match(page.document.title, /^.+ · Casa$/, hash);
  }
  await go('#/utenti/sparito');
  assert.match(text(), /Questo utente non c'è più/);
  await go('#/classi/sparita');
  assert.match(text(), /Questa classe non c'è più/);
  page.location.hash = '#/non/esiste';
  await until('si torna ai file', () => page.location.hash === '#/file' && page.document.title === 'File · Casa');
});

test('permessi: si salvano solo le righe cambiate, tornare indietro non è una modifica', async () => {
  const { marco, sofia, documents, invoices, personal } = await enter();
  await go('#/permessi');
  const cell = (user: { id: string }, klass: { id: string }) => byId(`cella-${user.id}-${klass.id}`);
  set(cell(marco, documents), 'Controllo completo');
  set(cell(sofia, documents), 'Modifica');
  set(cell(sofia, invoices), 'Nessun accesso');
  set(cell(marco, personal), 'Solo lettura');
  assert.match(text(), /4 modifiche non salvate/);
  set(cell(marco, personal), 'Collabora');
  assert.match(text(), /3 modifiche non salvate/);
  assert.equal(cell(marco, documents).parent!.dataset['changed'], 'true');
  assert.equal(cell(marco, documents).getAttribute('aria-label'), 'Marco Bassi, Documenti, da salvare');
  press('Salva');
  await until('salvato', () => toast() === 'Permessi salvati');
  assert.deepEqual(server.writes().map(({ method, path, body }) => ({ method, path, body })), [
    { method: 'PUT', path: `/admin/users/${marco.id}/grants`, body: { grants: [{ class_id: documents.id, ...FULL }] } },
    { method: 'PUT', path: `/admin/users/${sofia.id}/grants`, body: { grants: [{ class_id: documents.id, ...EDIT }, { class_id: invoices.id, ...NOTHING }] } },
  ]);
  await until('la barra sparisce', () => !text().includes('non salvat'));
  assert.equal(cell(marco, documents).value, 'full');
});

test('permessi: tastiera, intestazioni e personalizzazione', async () => {
  const { marco, sofia, documents, invoices, personal, busy } = await enter();
  await go('#/permessi');
  const first = byId(`cella-${marco.id}-${documents.id}`);
  assert.equal(document.body.all('table')[0]!.all('button, select').filter((item) => item.tabIndex === 0).length, 1, 'una sola fermata del tasto Tab');
  first.focus();
  key('ArrowRight');
  assert.equal(document.activeElement.id, `cella-${marco.id}-${invoices.id}`);
  key('ArrowDown');
  assert.equal(document.activeElement.id, `cella-${sofia.id}-${invoices.id}`);
  key('End');
  assert.equal(document.activeElement.id, `cella-${sofia.id}-${busy.id}`);
  key('4');
  assert.equal(document.activeElement.value, 'contribute', 'in una classe "Occupato" non si va oltre');
  key('Home');
  assert.equal(document.activeElement.id, `utente-${sofia.id}`);
  key('ArrowUp');
  key('ArrowUp');
  assert.equal(document.activeElement.id, `utente-${marco.id}`, 'la riga di chi amministra e l\'angolo si saltano');
  key('End', { ctrlKey: true });
  assert.equal(document.activeElement.id, `cella-${sofia.id}-${busy.id}`);
  key('Home', { ctrlKey: true });
  assert.equal(document.activeElement.id, first.id);
  assert.equal(document.activeElement.tabIndex, 0);
  key('ArrowUp');
  key('ArrowUp');
  assert.equal(document.activeElement.id, `classe-${documents.id}`);

  document.activeElement.click();
  await until('finestra', dialog);
  check();
  press('Solo letturaVede tutto, senza aggiungere né cambiare nulla.');
  await until('due modifiche', () => text().includes('2 modifiche non salvate'));
  press('Annulla modifiche');
  assert.ok(!text().includes('non salvat'));
  assert.equal(byId(first.id).value, 'contribute');

  set(byId(`cella-${marco.id}-${documents.id}`), 'Personalizza…');
  await until('finestra', dialog);
  check();
  assert.match(read(dialog()!), /Vede i file di tutti, ne aggiunge, modifica ed elimina soltanto i propri\./);
  fill('Aggiunge', false);
  fill('Quelli di tutti', true, dialog()!.all('fieldset').find((group) => group.querySelector('legend')?.textContent === 'Modifica' && group.className === 'field')!);
  assert.match(read(dialog()!), /non ne aggiunge, modifica quelli di tutti ed elimina soltanto i propri\./);
  press('Fatto');
  await until('una modifica', () => text().includes('1 modifica non salvata'));
  assert.equal(control('Marco Bassi, Documenti, da salvare').value, 'custom');
  key('s', { ctrlKey: true });
  await until('salvato', () => toast() === 'Permessi salvati');
  assert.deepEqual(server.writes().map((call) => call.body), [{ grants: [{ class_id: documents.id, view: true, add: false, edit: 'all', delete: 'own' }] }]);

  set(byId(`cella-${marco.id}-${personal.id}`), 'Personalizza…');
  await until('finestra', dialog);
  assert.ok(!read(dialog()!).includes('Quelli di tutti'), 'in una classe personale non esistono "quelli di tutti"');
  press('Annulla');
  await until('chiusa', () => !dialog());
  assert.ok(!text().includes('non salvat'));
});

test('permessi: ciò che il server rifiuta resta da salvare, il resto no; gli aggiornamenti degli altri non cancellano le modifiche', async () => {
  const { marco, sofia, documents, invoices } = await enter();
  await go('#/permessi');
  set(byId(`cella-${marco.id}-${documents.id}`), 'Modifica');
  set(byId(`cella-${sofia.id}-${invoices.id}`), 'Collabora');
  server.users.find((user) => user.id === sofia.id)!['display_name'] = 'Sofia Bianchi';
  server.signal(['users']);
  await shows('Sofia Bianchi');
  assert.match(text(), /2 modifiche non salvate/);
  server.refuse(`PUT /admin/users/${sofia.id}`, 500, 'internal', 'Il server ha avuto un problema. Riprova.');
  press('Salva');
  await shows('Il server ha avuto un problema. Riprova.');
  assert.match(text(), /1 modifica non salvata/);
  assert.equal(byId(`cella-${marco.id}-${documents.id}`).parent!.dataset['changed'], 'false');
  assert.equal(byId(`cella-${sofia.id}-${invoices.id}`).parent!.dataset['changed'], 'true');
  server.users = server.users.filter((user) => user.id !== sofia.id);
  server.signal(['users']);
  await until('niente più da salvare', () => !text().includes('non salvat'));
});

test('uscire da una pagina con modifiche chiede conferma', async () => {
  const { marco, documents } = await enter();
  await go('#/permessi');
  set(byId(`cella-${marco.id}-${documents.id}`), 'Modifica');
  page.location.hash = '#/utenti';
  await shows('Uscire senza salvare?');
  assert.equal(page.location.hash, '#/permessi');
  assert.equal(document.activeElement.textContent, 'Annulla', 'il tasto Invio non deve bastare');
  press('Annulla');
  await until('chiusa', () => !dialog());
  assert.match(text(), /1 modifica non salvata/);
  let kept = true;
  page.window.fire('beforeunload', { preventDefault: () => { kept = false; } });
  assert.equal(kept, false);
  page.location.hash = '#/utenti';
  await shows('Uscire senza salvare?');
  press('Esci senza salvare');
  await until('utenti', () => document.querySelector('h1')?.textContent === 'Utenti');
  assert.equal(server.writes().length, 0);
});

test('utenti: chi crea sceglie i permessi, poi trova invito, messaggio e codice QR', async () => {
  const { marco, documents, personal } = await enter();
  await go('#/utenti/nuovo');
  press('Crea e prepara l\'invito');
  assert.match(text(), /Scrivi come si chiama\./);
  assert.equal(server.writes().length, 0);
  fill('Nome e cognome', 'Marco Rè');
  assert.equal(control('Nome utente').value, 'marco.re', 'il nome utente proposto non è già preso');
  fill('Li scelgo classe per classe');
  set(control('Permessi, Documenti'), 'Controllo completo');
  set(control('Permessi, Fatture'), 'Nessun accesso');
  set(control('Permessi, Privato'), 'Nessun accesso');
  fill('Può condividere playlist', false);
  set(byId('c-quota_bytes'), 'Altro…');
  set(byId('c-quota-gb'), 'tanti');
  press('Crea e prepara l\'invito');
  assert.match(text(), /Scrivi quanti GB/);
  for (const wrong of ['25 GB', '-3', '1e3', '0.000', '', '1.50.000']) {
    set(byId('c-quota-gb'), wrong);
    press('Crea e prepara l\'invito');
    assert.match(text(), /Scrivi quanti GB/, wrong);
  }
  set(byId('c-quota-gb'), '2,5');
  press('Crea e prepara l\'invito');
  await shows('Invito per Marco Rè');
  check();
  assert.deepEqual(server.writes(), [{ method: 'POST', path: '/admin/users', body: {
    username: 'marco.re', display_name: 'Marco Rè', role: 'member', quota_bytes: 2.5e9, can: { music: true, shared_playlists: false },
    grants: [{ class_id: documents.id, ...FULL }, { class_id: personal.id, ...CONTRIBUTE }],
  } }]);
  press('Copia il messaggio');
  await until('copiato', () => page.copied.at(-1)?.startsWith('Ciao Marco Rè, apri il link'));
  press('Copia solo il link');
  await until('copiato', () => page.copied.at(-1) === 'https://nass.example/i#c=ABCD-EFGH');
  await until('codice QR', () => document.querySelector('.qr')?.querySelector('img'));
  assert.ok(server.calls.length === 0 || server.calls.every((call) => call.method === 'GET'));
  // Chi ha solo un computer: lo stesso invito, da aprire nel browser.
  assert.match(text(), /Da un computer\nMarco Rè apre questo indirizzo nel browser e sceglie la password\. Funziona solo nella rete del server\./);
  assert.match(text(), /l'impronta SHA-256 del certificato comincia con 22BD D931 2E63 7791/);
  press('Copia');
  await until('copiato', () => page.copied.at(-1) === 'https://192.168.1.20:8443/#/invito/ABCD-EFGH');

  server.settings.remote_address = 'https://casa.esempio.it:8443';
  server.calls = [];
  server.signal(['me']);
  await until('riletto', () => server.calls.some((call) => call.path === '/bootstrap'));
  server.writes();
  await go('#/utenti/nuovo');
  fill('Nome e cognome', '李雷');
  assert.equal(control('Nome utente').value, '', 'da un nome senza lettere latine non si propone nulla');
  fill('Nome utente', 'marco');
  press('Crea e prepara l\'invito');
  assert.match(text(), /Questo nome utente c'è già/);
  fill('Nome utente', 'Li.Lei');
  fill('Gli stessi di un\'altra persona');
  set(byId('c-copy_grants_from'), 'Marco Bassi');
  press('Crea e prepara l\'invito');
  await shows('Invito per 李雷');
  const { body } = server.writes()[0]!;
  assert.equal(body.username, 'li.lei');
  assert.equal(body.copy_grants_from, marco.id);
  assert.equal(body.grants, undefined);
  assert.match(text(), /https:\/\/casa\.esempio\.it:8443\/#\/invito\/ABCD-EFGH/, 'da fuori, se si può');
  assert.ok(!text().includes('Funziona solo nella rete del server'));
});

test('utenti: si manda solo ciò che è cambiato, e ciò che si sta scrivendo sopravvive agli aggiornamenti', async () => {
  const { marco, invoices } = await enter();
  await go(`#/utenti/${marco.id}`);
  fill('Nome e cognome', 'Marco B.');
  set(control('Marco Bassi, Fatture'), 'Collabora');
  assert.match(text(), /2 modifiche non salvate/);
  server.users.find((user) => user.id === marco.id)!['session_count'] = 3;
  control('Elimina utente…').focus();
  server.signal(['users']);
  await shows('Scollega 3 dispositivi…');
  assert.equal(document.activeElement.textContent, 'Elimina utente…');
  assert.ok(document.activeElement.isConnected);
  assert.equal(control('Nome e cognome').value, 'Marco B.');
  press('Salva');
  await until('salvato', () => toast() === 'Salvato');
  assert.deepEqual(server.writes(), [
    { method: 'PUT', path: `/admin/users/${marco.id}/grants`, body: { grants: [{ class_id: invoices.id, ...CONTRIBUTE }] } },
    { method: 'PATCH', path: `/admin/users/${marco.id}`, body: { display_name: 'Marco B.' } },
  ]);
  await until('titolo', () => document.querySelector('h1')?.textContent === 'Marco B.');

  // Ciò che si scrive mentre il server risponde non è ancora salvato, e non si perde.
  server.traps.push({ match: `PATCH /admin/users/${marco.id}`, work: () => pause(30) });
  byId('messaggi').replaceChildren();
  fill('Nome e cognome', 'Marco C.');
  press('Salva');
  await pause();
  fill('Nome e cognome', 'Marco C. D.');
  await until('salvato', () => toast() === 'Salvato');
  await until('riletto', () => document.querySelector('h1')?.textContent === 'Marco C.');
  assert.equal(control('Nome e cognome').value, 'Marco C. D.');
  assert.match(text(), /1 modifica non salvata/);
  press('Salva');
  await until('salvato', () => document.querySelector('h1')?.textContent === 'Marco C. D.');
  await until('la barra sparisce', () => !text().includes('non salvat'));
  assert.deepEqual(server.writes().map((call) => call.body), [{ display_name: 'Marco C.' }, { display_name: 'Marco C. D.' }]);

  fill('Nome utente', 'M!');
  press('Salva');
  assert.match(text(), /Da 2 a 32 caratteri/);
  assert.equal(document.activeElement.id, 'c-username');
  press('Annulla modifiche');
  await until('com\'era', () => control('Nome utente').value === 'marco');
  server.refuse(`PATCH /admin/users/${marco.id}`, 409, 'name_taken', 'Questo nome utente esiste già.');
  fill('Nome utente', 'sofia');
  press('Salva');
  await shows('Questo nome utente esiste già.');
  assert.equal(control('Nome utente').getAttribute('aria-invalid'), 'true', 'il rifiuto si legge accanto al campo');
  assert.match(text(), /1 modifica non salvata/);
});

test('utenti: il punto delle migliaia si capisce, e resta quello dei decimali dove lo è', async () => {
  const { marco } = await enter();
  for (const [written, gigabytes] of [['2.000', 2000], ['1.500,5', 1500.5], ['0.500', 0.5], ['1.5', 1.5], ['1,5', 1.5], [' 2000 ', 2000], ['1.234.567', 1_234_567]] as const) {
    await go('#/utenti');
    await go(`#/utenti/${marco.id}`);
    set(byId('c-quota_bytes'), 'Altro…');
    set(byId('c-quota-gb'), written);
    byId('messaggi').replaceChildren();
    press('Salva');
    await until('salvato', () => toast() === 'Salvato');
    assert.deepEqual(server.writes().map(({ body }) => body), [{ quota_bytes: gigabytes * 1e9 }], written);
    await until('la barra sparisce', () => !text().includes('non salvat'));
    server.users.find((user) => user.id === marco.id)!['quota_bytes'] = null;
  }
});

test('salvare con la tastiera: il fuoco non si perde, e chi sta scrivendo continua da dov\'era', async () => {
  const { marco } = await enter();
  await go(`#/utenti/${marco.id}`);
  const saved = async () => {
    await until('salvato', () => toast() === 'Salvato');
    await until('la barra sparisce', () => !text().includes('non salvat'));
    byId('messaggi').replaceChildren();
  };
  fill('Nome e cognome', 'Marco B.');
  control('Salva').focus();
  press('Salva');
  await saved();
  assert.equal(document.activeElement.tagName, 'H1', 'la barra con il pulsante non c\'è più');
  // Con la scorciatoia si resta nel campo, e nel punto in cui si stava scrivendo.
  fill('Nome e cognome', 'MarXco B.');
  const field = control('Nome e cognome');
  field.selectionStart = field.selectionEnd = 4;
  key('s', { metaKey: true });
  await saved();
  await until('riletto', () => document.querySelector('h1')?.textContent === 'MarXco B.');
  assert.deepEqual([document.activeElement.id, document.activeElement.selectionStart, document.activeElement.selectionEnd], ['c-display_name', 4, 4]);
});

test('con una rete lenta si salva di nuovo senza aspettare che la pagina si rilegga', async () => {
  const { marco, documents } = await enter();
  /** La prossima risposta arriva quando lo si dice. */
  const holds = (match: string): (() => void) => {
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    server.traps.push({ match, work: () => held });
    return () => answer();
  };
  const saves = async (label: string, value: string, done: string) => {
    fill(label, value);
    assert.ok(text().includes('1 modifica non salvata'), 'conta solo ciò che resta da salvare');
    key('s', { metaKey: true });
    await until(done, () => toast() === done);
    byId('messaggi').replaceChildren();
  };
  await go(`#/utenti/${marco.id}`);
  const user = holds('GET /admin/users');
  // Intanto un'altra persona che amministra ha cambiato altro: la risposta lo dice, ma non è una modifica fatta qui da rimandare com'era.
  marco['username'] = 'marco.bassi';
  await saves('Nome e cognome', 'Marco B.', 'Salvato');
  await saves('Nome e cognome', 'Marco C.', 'Salvato');
  user();
  await until('riletto', () => document.querySelector('h1')?.textContent === 'Marco C.');
  assert.deepEqual(server.writes().map(({ body }) => body), [{ display_name: 'Marco B.' }, { display_name: 'Marco C.' }]);
  await go('#/impostazioni');
  const settings = holds('GET /admin/settings');
  server.settings.remote_address = 'https://studio.esempio.it';
  await saves('Nome', 'Ufficio', 'Impostazioni salvate');
  await saves('Giorni nel cestino', '60', 'Impostazioni salvate');
  settings();
  assert.deepEqual(server.writes().map(({ body }) => body), [{ server_name: 'Ufficio' }, { trash_days: 60 }]);
  await go(`#/classi/${documents.id}`);
  const klass = holds('GET /admin/classes');
  documents['name'] = 'Carte';
  await saves('Descrizione', 'Uno', 'Salvato');
  await saves('Descrizione', 'Due', 'Salvato');
  klass();
  assert.deepEqual(server.writes().map(({ body }) => body), [{ description: 'Uno' }, { description: 'Due' }]);

  // Un permesso dato per sbaglio e tolto subito dopo è una modifica anche quello.
  await go('#/permessi');
  const cell = () => byId(`cella-${marco.id}-${documents.id}`);
  const [before, label] = [cell().value, cell().querySelectorAll('option').find((one) => one.value === cell().value)!.textContent];
  const users = holds('GET /admin/users');
  for (const level of ['Controllo completo', label]) {
    set(cell(), level);
    assert.ok(text().includes('1 modifica non salvata'), level);
    key('s', { metaKey: true });
    await until('salvato', () => toast() === 'Permessi salvati');
    byId('messaggi').replaceChildren();
  }
  users();
  await pause(50);
  assert.deepEqual([server.writes().length, cell().value], [2, before]);
});

test('utenti: disattivare, scollegare, nuovo invito, eliminare; prima si legge che cosa succede', async () => {
  const { anna, marco, sofia } = await enter();
  marco['used_bytes'] = 2.4e9;
  await go(`#/utenti/${marco.id}`);
  press('Disattiva…');
  await shows('Non potrà più entrare');
  press('Disattiva');
  await shows('Riattiva');
  press('Riattiva');
  await until('attivo', () => toast() === 'Utente riattivato' && !dialog());
  await shows('Scollega 1 dispositivo…');
  press('Scollega 1 dispositivo…');
  press('Scollega');
  await until('scollegato', () => !text().includes('Scollega 1'));
  press('Password dimenticata: nuovo invito…');
  await shows('Quella attuale vale finché l\'invito non viene accettato');
  document.querySelector('main')!.scrollTop = 900;
  press('Prepara l\'invito');
  await shows('Invito per Marco Bassi');
  await until('in cima, dove c\'è l\'invito', () => document.querySelector('main')!.scrollTop === 0 && document.activeElement.tagName === 'H1');
  assert.deepEqual(server.writes().map(({ method, path, body }) => [method, path, body]), [
    ['PATCH', `/admin/users/${marco.id}`, { active: false }], ['PATCH', `/admin/users/${marco.id}`, { active: true }],
    ['DELETE', `/admin/users/${marco.id}/sessions`, undefined], ['POST', `/admin/users/${marco.id}/invite`, {}],
  ]);
  press('Elimina utente…');
  await until('finestra', dialog);
  check();
  const said = () => read(dialog()!);
  assert.equal(document.activeElement.textContent, 'Annulla');
  assert.match(said(), /Passano a te i file, gli appuntamenti, le spese e le playlist condivisi, compresi quelli nel cestino\./);
  set(control('A chi passano le cose condivise'), 'Sofia');
  assert.match(said(), /Passano a Sofia i file, gli appuntamenti, le spese e le playlist condivisi/);
  assert.match(said(), /Passano a te i suoi file privati, che potevi già aprire\./);
  assert.match(said(), /Spariscono per sempre i suoi appuntamenti nelle classi personali e “Occupato”, le sue spese nelle classi personali, le sue cartelle \(non i file che contengono\), le playlist non condivise e i caricamenti a metà\./);
  assert.match(said(), /I 2,4 GB che occupa conteranno nello spazio di chi li riceve\./);
  press('Elimina per sempre');
  await until('elenco', () => page.location.hash === '#/utenti' && !text().includes('Marco Bassi') && text().includes('Sofia'));
  assert.deepEqual(server.writes(), [{ method: 'DELETE', path: `/admin/users/${marco.id}`, body: { transfer_to: sofia.id } }]);
  await go(`#/utenti/${anna.id}`);
  for (const hidden of ['Disattiva…', 'Elimina utente…', 'Nuovo invito…']) assert.ok(!text().includes(hidden), `a sé stessi non si propone "${hidden}"`);
  assert.equal(control('tuo profilo').getAttribute('href'), '#/profilo', 'il proprio account si elimina da lì');
});

test('utenti: chi rinuncia ad amministrare perde il menu dell\'amministrazione e torna ai file', async () => {
  const { anna } = await enter();
  await go(`#/utenti/${anna.id}`);
  fill('Utente');
  assert.match(text(), /Appena salvi non potrai più aprire l'amministrazione\./);
  press('Salva');
  await until('di nuovo ai file', () => page.location.hash === '#/file');
  check();
  assert.ok(!text().includes('Permessi'));
  page.location.hash = '#/permessi';
  await until('una pagina che non si può più aprire', () => page.location.hash === '#/file');
});

test('classi: una classe nuova parte con "Tutti vedono e aggiungono"; le persone si possono scegliere una per una', async () => {
  const { marco, sofia } = await enter();
  await go('#/classi/nuova?area=files');
  fill('Nome', 'Condominio');
  set(byId('c-icon-home'), true);
  fill('Modello del nome', '{data} {cosa}');
  assert.match(text(), /“\{cosa\}” non è un segnaposto/);
  press('Crea classe');
  assert.equal(server.writes().length, 0);
  // I segnaposto si separano da soli, ma dove uno spazio c'è già non se ne aggiunge un altro.
  fill('Modello del nome', '');
  for (const token of ['{classe}', '{data}', '{nome}']) press(token);
  assert.equal(control('Modello del nome').value, '{classe} {data} {nome}');
  fill('Modello del nome', '{anno} ');
  press('{nome}');
  assert.match(text(), new RegExp(`Esempio: ${new Date().getFullYear()} Bolletta luce\\.pdf`));
  press('Crea classe');
  await until('creata', () => page.location.hash === '#/classi' && text().includes('Condominio'));
  const [first] = server.writes();
  assert.deepEqual(first!.body, { area: 'files', name: 'Condominio', color: '#0B6B74', icon: 'home', description: '', scope: 'shared', name_template: '{anno} {nome}', default_grant: CONTRIBUTE });

  await go('#/classi/nuova?area=calendar');
  fill('Nome', 'Turni');
  fill('Scelgo persona per persona');
  set(control('Marco Bassi, Nuova classe'), 'Controllo completo');
  fill('Personale');
  assert.deepEqual(control('Marco Bassi, Turni').options.map((option) => option.textContent), ['Nessun accesso', 'Solo lettura', 'Collabora', 'Personalizza…']);
  assert.equal(control('Marco Bassi, Turni').value, 'contribute');
  set(control('Sofia, Turni'), 'Nessun accesso');
  press('Crea classe');
  await until('creata', () => /^#\/classi\/c\d+$/.test(page.location.hash));
  const [create, grants] = server.writes();
  assert.deepEqual(create!.body.default_grant, NOTHING);
  assert.equal(grants!.method, 'PUT');
  assert.deepEqual(grants!.body.grants.map((grant: any) => [grant.user_id, grant.view, grant.add]), [[marco.id, true, true]]);
  assert.ok(sofia);
});

test('classi: allargare una classe piena si spiega a parole, e ciò che era privato non si apre', async () => {
  const { marco, personal, documents } = await enter();
  personal['item_count'] = 12;
  await go(`#/classi/${personal.id}`);
  assert.match(text(), /Ognuno vede soltanto i propri(?! file)/);
  fill('Condivisa');
  assert.match(text(), /Appena salvi, chi può usarla vedrà anche i file che ci hai messo tu\. Se contiene qualcosa di altre persone non si può aprire: è nato privato\./);
  set(control('Marco Bassi, Personale'), 'Controllo completo');
  press('Salva');
  await shows('Contiene 12 file di altre persone, nati privati');
  // I permessi passano prima dell'apertura: se la classe si fosse aperta, nessuno avrebbe visto più del voluto.
  assert.deepEqual(server.writes().map((call) => `${call.method} ${call.path}`), [`PUT /admin/users/${marco.id}/grants`, `PATCH /admin/classes/${personal.id}`]);
  assert.match(text(), /1 modifica non salvata/);
  press('Annulla modifiche');

  await go(`#/classi/${documents.id}`);
  fill('Personale');
  assert.match(text(), /Appena salvi ognuno vedrà soltanto i propri file; quelli degli altri li potrà aprire solo chi amministra il server\. Poi si potrà riaprire solo se non contiene nulla di altre persone\./);
  set(control('Nuovi utenti, Documenti'), 'Solo lettura');
  press('Salva');
  await until('salvato', () => toast() === 'Salvato');
  assert.deepEqual(server.writes().map((call) => call.body), [{ scope: 'personal', default_grant: READ }]);
});

test('classi: eliminare chiede dove mettere il contenuto, e mai in una classe più aperta', async () => {
  const { marco, sofia, documents, invoices, personal } = await enter();
  const secret = server.addClass('Segreta', { scope: 'personal' });
  sofia.grants = sofia.grants.filter((grant) => grant.class_id !== documents.id);
  marco.grants = marco.grants.filter((grant) => grant.class_id !== invoices.id);
  documents['item_count'] = 3;
  personal['item_count'] = 2;
  await go(`#/classi/${documents.id}`);
  press('Elimina classe…');
  await until('finestra', dialog);
  check();
  assert.match(read(dialog()!), /Contiene 3 file\./);
  assert.match(read(dialog()!), /I file restano nell'archivio\./);
  assert.match(read(dialog()!), /Chi non può vedere le altre classi di un file non lo vedrà più, nemmeno se è suo\./);
  press('Elimina classe');
  await shows('3 file resterebbero senza classe, cestino compreso: scegli dove metterli.');
  assert.ok(!read(dialog()!).includes('Chi non può vedere'), 'non lasciarli da nessuna parte non è più una scelta');
  set(control('Dove mettere i file'), 'Personale');
  assert.match(read(dialog()!), /“Personale” è più riservata\. Ognuno vede soltanto i propri file/);
  set(control('Dove mettere i file'), 'Fatture');
  assert.match(read(dialog()!), /Sofia comincerà a vedere questi file\./);
  assert.match(read(dialog()!), /Marco Bassi non vedrà più questi file, nemmeno i propri, tranne quelli che hanno anche un'altra classe che può vedere\./);
  assert.ok(!read(dialog()!).includes('più riservata'));
  check();
  press('Elimina classe');
  await until('eliminata', () => page.location.hash === '#/classi' && !text().includes('Documenti'));
  assert.deepEqual(server.writes().map((call) => call.path), [`/admin/classes/${documents.id}`, `/admin/classes/${documents.id}?reassign_to=${invoices.id}`]);

  await go(`#/classi/${personal.id}`);
  press('Elimina classe…');
  await until('finestra', dialog);
  assert.deepEqual(control('Dove mettere i file').options.map((option) => option.textContent), ['Scegli una classe…', 'Segreta']);
  press('Elimina classe');
  await shows('Scegli dove metterli.');
  await pause();
  assert.equal(server.writes().length, 0);
  set(control('Dove mettere i file'), 'Segreta');
  press('Elimina classe');
  await until('eliminata', () => page.location.hash === '#/classi');
  assert.deepEqual(server.writes().map((call) => call.path), [`/admin/classes/${personal.id}?reassign_to=${secret.id}`]);
});

test('classi: l\'ordine si cambia con le frecce o trascinando, e un rifiuto lo riporta com\'era', async () => {
  const { documents, invoices, personal } = await enter();
  await go('#/classi');
  const order = () => document.body.all('.sortable').map((item) => item.dataset['id']);
  const grip = byId(`sposta-${documents.id}`);
  grip.focus();
  key('ArrowDown');
  key('ArrowDown');
  key('ArrowDown');
  assert.deepEqual(order().slice(0, 3), [invoices.id, personal.id, documents.id]);
  assert.equal(document.activeElement.id, grip.id, 'chi usa la tastiera non perde il posto');
  await until('salvato due volte', () => server.calls.filter((call) => call.path.endsWith('/order')).length === 2);
  await pause();
  assert.deepEqual(server.writes().at(-1)!.body, { area: 'files', ids: [invoices.id, personal.id, documents.id] });
  assert.match(document.querySelector('.hidden-text')!.textContent, /Documenti, posizione 3 di 3/);

  const held = byId(`sposta-${documents.id}`);
  held.fire('pointerdown', { pointerId: 1 });
  held.fire('pointermove', { clientY: 60 });
  held.fire('pointermove', { clientY: 5 });
  held.fire('pointerup');
  await until('salvato', () => server.calls.some((call) => call.path.endsWith('/order')));
  assert.deepEqual(server.writes()[0]!.body.ids, [documents.id, invoices.id, personal.id]);
  await pause();
  server.refuse('PUT /admin/classes/order', 422, 'validation', 'L\'elenco delle classi è cambiato.');
  byId(`sposta-${personal.id}`).focus();
  key('ArrowUp');
  await until('rifiutato', () => toast() === 'L\'elenco delle classi è cambiato.');
  await until('com\'era', () => order().slice(0, 3).join() === [documents.id, invoices.id, personal.id].join());
});

test('segnalazioni: la panoramica mostra l\'ultima per una settimana, e da lì si aprono tutte', async () => {
  const { marco } = await enter();
  const report = (days: number, more: object = {}) => ({
    id: server.id('a'), at: Date.now() - days * 86_400_000 - 60_000, user_id: marco.id, action: 'report.file', target_type: 'file', target_id: 'f', target_name: 'Festa.jpg', detail: { reason: 'privacy', note: 'Si vede la targa', owner_id: marco.id }, ...more,
  });
  server.activity = [report(0), { ...report(1), action: 'file.upload', detail: {} }, report(2, { action: 'report.event', target_name: null, detail: { reason: 'other', owner_id: 'andata-via' } }), report(9, { action: 'report.playlist', target_name: 'Mare', detail: { reason: 'other' } })];
  await go('#/utenti');
  await go('#/panoramica');
  const said = 'Marco Bassi ha segnalato Festa.jpg, di Marco Bassi: mostra dati o immagini di qualcuno senza permesso. “Si vede la targa”';
  assert.ok(text().includes(said), text().slice(0, 900));
  assert.ok(text().includes('L\'ultima segnalazione'));
  await go('#/attivita?tipo=report');
  assert.equal(control('Che cosa').value, 'report');
  for (const line of [said, 'Marco Bassi ha segnalato un appuntamento privato di una persona eliminata: altro motivo', 'Marco Bassi ha segnalato la playlist Mare: altro motivo']) assert.ok(text().includes(line), `manca: ${line}`);
  // Si apre ciò che chi amministra può vedere: di un appuntamento privato no.
  assert.deepEqual(document.body.all('.log li').map((line) => line.querySelector('a')?.getAttribute('href') ?? null), ['#/file?vedi=f', null, '#/musica/playlist/f']);
  assert.ok(!text().includes('ha caricato'));
  server.activity = [report(8)];
  await go('#/panoramica');
  assert.ok(!text().includes('ha segnalato'), 'dopo una settimana resta solo nel registro');
});

test('attività: frasi, elementi privati senza nome, filtri e pagine più vecchie', async () => {
  const { anna, marco } = await enter();
  const entry = (action: string, more: object = {}) => ({ id: server.id('a'), at: Date.now() - 60_000, user_id: marco.id, action, target_type: null, target_id: null, target_name: null, detail: {}, ...more });
  server.activity = [
    entry('file.upload', { target_name: '<b>Bolletta</b>.pdf' }), entry('file.trash'), entry('event.update'), entry('event.create', { target_name: 'Dentista' }), entry('file.trash', { detail: { count: 12 } }),
    entry('user.grants', { user_id: anna.id, target_name: 'Marco Bassi' }), entry('auth.login_failed', { user_id: null, target_name: 'marco' }), entry('file.purge', { user_id: null }), entry('file.rename', { user_id: 'sparito', target_name: 'a.txt' }),
    ...Array.from({ length: 120 }, (_, i) => entry(i === 110 ? 'playlist.create' : 'auth.login', { at: Date.now() - 3 * 86_400_000 })),
  ];
  await go('#/attivita');
  for (const said of ['Marco Bassi ha caricato <b>Bolletta</b>.pdf', 'Marco Bassi ha messo nel cestino un file privato', 'Marco Bassi ha modificato un appuntamento privato', 'Marco Bassi ha creato l\'appuntamento Dentista',
    'Marco Bassi ha messo nel cestino 12 file', 'Anna Ferri ha cambiato i permessi di Marco Bassi', 'Accesso non riuscito come marco', 'Il cestino ha eliminato un file privato', 'Una persona eliminata ha rinominato a.txt']) {
    assert.ok(text().includes(said), `manca: ${said}\n${text().slice(0, 1500)}`);
  }
  assert.match(text(), /Oggi/);
  // Andando indietro con la tastiera il pulsante non perde il fuoco, nemmeno se intanto arriva una novità.
  const lines = () => document.querySelectorAll('.log li').length;
  for (const count of [100, 129]) {
    control('Mostra le precedenti').focus();
    press('Mostra le precedenti');
    await until(`${count} righe`, () => lines() === count);
    if (count === 100) assert.equal(document.activeElement.textContent, 'Mostra le precedenti');
  }
  await go('#/panoramica');
  await go('#/attivita');
  fill('Che cosa', 'Playlist');
  await until('trovata tra le più vecchie', () => text().includes('ha creato una playlist privata') && !text().includes('ha caricato'));
  assert.ok(!text().includes('Mostra le precedenti'), 'non c\'è altro da leggere');
  fill('Che cosa', 'Tutto');
  server.calls = [];
  fill('Persona', 'Anna Ferri');
  await until('solo Anna', () => !document.querySelector('.skeleton') && !text().includes('ha caricato'));
  assert.match(text(), /Anna Ferri ha cambiato i permessi/);
  assert.match(server.calls.filter((call) => call.path.startsWith('/admin/activity')).at(-1)!.path, new RegExp(`user=${anna.id}`));
  fill('Persona', 'Marco Bassi');
  await until('solo Marco', () => !document.querySelector('.skeleton') && text().includes('ha caricato') && !text().includes('Anna Ferri ha cambiato'));
  server.users = server.users.filter((person) => person !== marco); // lo elimina un altro amministratore
  const { setTimeout: later } = globalThis;
  globalThis.setTimeout = ((work: () => void, ms?: number) => later(work, ms === 3000 ? 10 : ms)) as typeof setTimeout; // il registro si rilegge al massimo ogni tre secondi
  try {
    server.signal(['users']);
    await until('di nuovo tutti', () => control('Persona').value === '' && text().includes('Anna Ferri ha cambiato i permessi') && text().includes('ha caricato'));
  } finally {
    globalThis.setTimeout = later;
  }
  assert.deepEqual(control('Persona').options.map((option) => option.textContent), ['Tutti', 'Anna Ferri', 'Sofia']);
});

test('impostazioni: si manda solo ciò che cambia; accorciare il cestino si conferma', async () => {
  await enter();
  await go('#/impostazioni');
  fill('Indirizzo da fuori casa', 'http://casa.esempio.it');
  press('Salva');
  assert.match(text(), /Deve cominciare con https:\/\//);
  await pause();
  fill('Indirizzo da fuori casa', ' casa.esempio.it:8443/ ');
  press('Salva');
  await until('salvato', () => toast() === 'Impostazioni salvate');
  assert.deepEqual(server.writes().map((call) => call.body), [{ remote_address: 'https://casa.esempio.it:8443' }]);
  await until('riletto', () => control('Indirizzo da fuori casa').value === 'https://casa.esempio.it:8443');
  fill('Giorni nel cestino', '7');
  press('Salva');
  await shows('Tenere i file nel cestino per 7 giorni?');
  check();
  press('Annulla');
  await until('chiusa', () => !dialog());
  assert.equal(server.writes().length, 0);
  assert.match(text(), /1 modifica non salvata/);
  fill('Giorni nel cestino', '0');
  press('Salva');
  assert.match(text(), /Scrivi un numero da 1 a 365/);
  await pause();
  fill('Giorni nel cestino', '30');
  fill('Nome', 'Casa Ferri');
  press('Salva');
  await until('nome nuovo ovunque', () => document.querySelector('.brand')!.textContent === 'Casa Ferri');
  assert.deepEqual(server.writes().map((call) => call.body), [{ server_name: 'Casa Ferri' }]);

  // Intanto un altro amministratore cambia le stesse impostazioni: ciò che si sta scrivendo resta, il resto si aggiorna quando si può.
  await until('riletto', () => !text().includes('non salvat'));
  fill('Nome', 'Casa Bassi');
  server.settings.trash_days = 90;
  server.calls = [];
  server.signal(['me']);
  await until('riletto', () => server.calls.some((call) => call.path === '/admin/settings'));
  await pause();
  assert.equal(control('Nome').value, 'Casa Bassi');
  press('Annulla modifiche');
  assert.equal(control('Nome').value, 'Casa Ferri');
  assert.equal(control('Giorni nel cestino').value, '90');
});

test('panoramica: la copia di sicurezza, il cestino, l\'archivio diviso per classe, per tipo e per persona', async () => {
  const { marco, documents } = await enter();
  assert.match(text(), /Non c'è ancora nessun file\./);
  assert.equal(control('File', document.querySelector('main')!).getAttribute('href'), '#/file', 'si comincia da lì');
  Object.assign(server.stats, {
    files: { count: 3, bytes: 3e9 }, trash: { count: 1, bytes: 5e6 }, by_kind: [{ kind: 'video', count: 2, bytes: 2.9e9 }, { kind: 'document', count: 1, bytes: 1e8 }, { kind: 'other', count: 0, bytes: 0 }],
    by_class: [{ class_id: documents.id, count: 3, bytes: 3e9 }, { class_id: 'sparita', count: 9, bytes: 9 }], by_user: [{ user_id: marco.id, count: 3, bytes: 3e9 }],
  });
  await go('#/utenti');
  await go('#/panoramica');
  assert.match(text(), /Non c'è ancora una copia su un altro disco/);
  assert.match(text(), /nass copia/);
  assert.match(text(), /Documenti\s*3 file, 3 GB/);
  assert.match(text(), /Per tipo\s*Video\s*2 file, 2,9 GB\s*Documenti\s*1 file, 100 MB\s*Per persona/);
  assert.match(text(), /22BD D931 2E63 7791/);
  press('Svuota…');
  await shows('1 file sparisce per sempre, per tutti gli utenti (5 MB). Non si può annullare.');
  assert.equal(control('apri il cestino').getAttribute('href'), '#/file/cestino');
  press('Svuota il cestino');
  await until('vuoto', () => toast() === 'Cestino svuotato');
  assert.deepEqual(server.writes().map((call) => `${call.method} ${call.path}`), ['DELETE /trash']);
  server.stats.server.last_backup_at = Date.now() - 40 * 86_400_000;
  await go('#/utenti');
  await go('#/panoramica');
  assert.match(text(), /L'ultima copia su un altro disco è di 40 giorni fa/);
  server.stats.server.last_backup_at = Date.now() - 3 * 86_400_000;
  await go('#/utenti');
  await go('#/panoramica');
  assert.ok(!text().includes('nass copia'), 'quando va tutto bene non c\'è nessun avviso');
  assert.match(text(), /è di 3 giorni fa/);

  // Quella che parte da sola ogni notte si aspetta molto prima, e chi legge deve sapere perché si è fermata.
  Object.assign(server.stats.server, { nightly_backup: true, last_backup_at: Date.now() - 4 * 86_400_000 });
  await go('#/utenti');
  await go('#/panoramica');
  assert.match(text(), /da allora non ce n'è un'altra completa.*sudo systemctl status nass-copia/s);
  server.stats.server.last_backup_at = null;
  await go('#/utenti');
  await go('#/panoramica');
  assert.match(text(), /Non c'è ancora una copia su un altro disco.*Parte da sola ogni notte.*sudo systemctl status nass-copia/s);
  server.stats.server.last_backup_at = Date.now() - 2 * 86_400_000;
  await go('#/utenti');
  await go('#/panoramica');
  assert.ok(!text().includes('nass-copia'));
  assert.match(text(), /è di 2 giorni fa/);
});

test('sessione finita: si torna all\'accesso con un messaggio, e dopo si riparte da dove si era', async () => {
  await enter();
  server.tokens.clear();
  page.location.hash = '#/utenti';
  await shows('La sessione è finita. Accedi di nuovo.');
  assert.equal(page.storage.size, 0);
  await login('anna');
  await until('si riparte da dove si era', () => document.querySelector('h1')?.textContent === 'Utenti');
});

test('il server non risponde: errore con "Riprova", poi tutto riprende', async () => {
  await enter();
  server.down = true;
  page.location.hash = '#/utenti';
  await shows('Il server non risponde.');
  server.down = false;
  press('Riprova');
  await shows('Marco Bassi');
  // Con qualcosa già sullo schermo un aggiornamento fallito non cancella nulla.
  server.traps.push({ match: 'GET /admin/users', work: () => { throw new TypeError('fetch failed'); } });
  server.signal(['users']);
  await until('riletto', () => server.traps.length === 0);
  await pause(20);
  assert.match(text(), /Marco Bassi/);
});

test('il server si ferma per un motivo che conosce: la pagina lo dice finché non torna', async () => {
  await enter();
  const lost = document.querySelector('.lost')!;
  for (const [away, why] of [['disk', /si è staccato\. Quando lo ricolleghi, Mind riparte da solo\.$/], ['disk_error', /ha dato un errore\. Mind lo controlla e riparte da solo/], [undefined, /^Il server non risponde\./]] as const) {
    if (away) server.leave(away);
    // Prima arriva il motivo, poi si chiude.
    await pause(20);
    server.down = true;
    server.dropStreams();
    await until('se ne accorge', () => !lost.hidden);
    assert.match(lost.textContent, why);
    server.down = false;
    // Chi torna sulla pagina non aspetta: si riprova subito.
    document.dispatchEvent(new Event('visibilitychange'));
    await until('è tornato', () => lost.hidden);
  }
});

test('la rete del computer torna: ci si ricollega senza aspettare il prossimo tentativo', async () => {
  await enter();
  const lost = document.querySelector('.lost')!;
  server.down = true;
  server.dropStreams();
  await until('se ne accorge', () => !lost.hidden);
  server.down = false;
  page.window.fire('online');
  await until('è tornato', () => lost.hidden && server.listeners === 1);
  // Anche una connessione che sembra ancora buona si rifà: con la rete di prima se n'è andata anche lei.
  const before = server.calls.filter(({ path }) => path === '/live').length;
  page.window.fire('online');
  await until('un\'altra', () => server.calls.filter(({ path }) => path === '/live').length > before && server.listeners === 1);
  assert.ok(lost.hidden);
});

test('la rete torna mentre un tentativo è già in viaggio: si riprova subito, non dopo venti secondi', async () => {
  await enter();
  const lost = document.querySelector('.lost')!;
  server.down = true;
  server.dropStreams();
  await until('se ne accorge', () => !lost.hidden);
  // Dopo cinque tentativi falliti ne passano venti prima del prossimo.
  for (let i = 0; i < 5; i++) {
    document.dispatchEvent(new Event('visibilitychange'));
    await pause(10);
  }
  server.down = false;
  let isAsked = false;
  server.traps.push({ match: 'GET /live', work: () => new Promise((resolve) => (isAsked = true, setTimeout(resolve, 200))) });
  document.dispatchEvent(new Event('visibilitychange'));
  await until('un tentativo', () => isAsked);
  page.window.fire('online');
  await until('è tornato', () => lost.hidden && server.listeners === 1);
});

test('aggiornamenti dal vivo: si vedono tutti, anche quelli di una scheda duplicata, dopo un\'interruzione si recupera', async () => {
  const { marco } = await enter();
  await go('#/utenti');
  byId(`utente-${marco.id}`).focus();
  // Una scheda duplicata ha la stessa sessione: un segnale con la propria `origin` può raccontare ciò che ha fatto l'altra.
  marco['display_name'] = 'Marco Rosso';
  server.signal(['users'], `sessione-${page.storage.get('nass.token')}`);
  await shows('Marco Rosso');
  marco['display_name'] = 'Marco Verdi';
  server.signal(['users']);
  await shows('Marco Verdi');
  assert.equal(document.activeElement.id, `utente-${marco.id}`, 'chi usa la tastiera non perde il posto');
  marco['display_name'] = 'Marco Neri';
  server.dropStreams();
  await until('ricollegato e riletto', () => server.listeners === 1 && text().includes('Marco Neri'));
  server.users[0]!['role'] = 'member';
  server.signal(['me']);
  await until('non amministra più', () => page.location.hash === '#/file' && !text().includes('Permessi'));
});

test('prima configurazione: tre passi, gli errori riportano dove correggere, alla fine il codice QR', async () => {
  page.location.value = '';
  server = new FakeServer();
  server.needsSetup = true;
  session.end();
  session.onend('');
  await shows('Codice di configurazione');
  check();
  press('Continua');
  assert.match(text(), /Scrivi il codice\./);
  fill('Codice di configurazione', 'sbagliato');
  press('Continua');
  await shows('Passo 2 di 3');
  check();
  fill('Il tuo nome', 'Giò');
  assert.equal(control('Nome utente').value, 'gio');
  fill('Password', 'una frase lunga');
  fill('Ripeti la password', 'una frase lunga');
  press('Continua');
  await shows('Passo 3 di 3');
  check();
  assert.match(text(), /📄 Documenti/);
  press('Configura il server');
  await shows('Il codice non è valido.');
  assert.match(text(), /Passo 1 di 3/);
  fill('Codice di configurazione', ' k7qf-2m9x ');
  press('Continua');
  await shows('Passo 2 di 3');
  assert.equal(control('Il tuo nome').value, 'Giò', 'ciò che si è scritto resta');
  press('Continua');
  await shows('Passo 3 di 3');
  press('Configura il server');
  await shows('Il server è pronto');
  await shows(FINGERPRINT.slice(0, 4).toUpperCase());
  assert.match(text(), /puoi usare tutto da qui, nel browser\./);
  check();
  assert.deepEqual(server.writes().at(-1)!.body, {
    setup_code: 'K7QF-2M9X', server_name: 'Casa', display_name: 'Giò', username: 'gio', password: 'una frase lunga', starter_classes: true, device: { name: 'Safari su Mac', platform: 'web', app_version: null },
  });
  press('Comincia');
  await until('dentro, dai file', () => page.location.hash === '#/file' && document.querySelector('.shell h1')?.textContent === 'File');

  server = new FakeServer();
  server.needsSetup = true;
  session.end();
  session.onend('');
  await shows('Codice di configurazione');
  fill('Codice di configurazione', 'K7QF-2M9X');
  press('Continua');
  fill('Il tuo nome', 'Luca');
  fill('Password', 'una frase lunga');
  fill('Ripeti la password', 'una frase lunga');
  press('Continua');
  server.needsSetup = false;
  await shows('Passo 3 di 3');
  press('Configura il server');
  await shows('Il server è già stato configurato. Accedi con il tuo account.');
});
