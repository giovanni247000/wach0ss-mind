import { strict as assert } from 'node:assert';
import { test, type TestContext } from 'node:test';
import { hashPassword } from '../src/auth/passwords.ts';
import { startNass, type Client, type Nass } from './help.ts';
import { check, control, dialog, fill, page, pause, press, set, until } from './web-dom.ts';
import { byId, calls, expected, go, network, openWeb, shows, text, toast } from './web-real.ts';

// Entrare: l'accesso, il codice o il collegamento di un invito, e ciò che resta in questo browser. Contro il server vero.

const PASSWORD = 'mare tavolo lampada';
const TOKEN = 'nass.token';
const { document } = page;
const title = () => document.querySelector('h1')?.textContent;
const field = (id: string) => byId(`c-${id}`);
const problem = (id: string) => byId(`c-${id}-errore`).textContent;

/** Un server con chi lo amministra e con Luca, che non è ancora entrato. */
async function start(t: TestContext) {
  const nass = await startNass(t);
  const hash = await hashPassword(PASSWORD);
  const anna = nass.user('anna', { role: 'admin', passwordHash: hash });
  const marco = nass.user('marco', { passwordHash: hash });
  return { nass, anna, marco, invite: await guest(anna, 'luca', 'Luca') };
}
const guest = async (anna: Client, username: string, display_name: string): Promise<{ code: string; message: string; id: string }> => {
  const { user, invite } = await anna.ok(201, 'POST', '/admin/users', { username, display_name });
  return { ...invite, id: user.id };
};
const sessions = (nass: Nass, id: string) => nass.ctx.db.all('SELECT device_name, platform FROM sessions WHERE user_id = ?', id).map((row) => ({ ...row }));

async function login(username: string, stay = false): Promise<void> {
  await until('accesso', () => document.getElementById('c-username'));
  fill('Nome utente', username);
  set(field('password'), PASSWORD);
  set(field('stay'), stay);
  press('Accedi');
  await until('dentro', () => document.querySelector('.shell') && !document.querySelector('.skeleton'));
}
/** La password nuova e la sua ripetizione. */
function choose(password: string, again = password): void {
  set(field('password'), password);
  set(field('repeat'), again);
}

// Questa prova deve restare la prima: è la sola in cui la pagina parte con il suo indirizzo già scritto, come aprendo un collegamento.
test('il collegamento di un invito dice per chi è, fa scegliere la password e fa entrare; il codice non resta scritto da nessuna parte', async (t) => {
  const { nass, invite } = await start(t);
  await openWeb(t, nass, null, `#/invito/${invite.code}`);
  await shows('Ciao Luca');
  assert.match(text(), /Hai un invito per Mind\. Scegli la password con cui entrerai, anche da altri dispositivi\./);
  assert.equal(page.location.hash, '#/file');
  assert.ok(!JSON.stringify([page.history.past, page.history.future]).includes(invite.code));
  assert.equal(document.activeElement.id, 'c-password');
  assert.equal(field('username').value, 'luca');
  assert.equal(field('username').getAttribute('autocomplete'), 'username', 'chi conserva le password deve sapere di chi è');
  check();

  press('Entra');
  assert.equal(problem('password'), 'Scrivi la password nuova.');
  choose('luca2026');
  assert.match(text(), /Debole: aggiungi una o due parole\./, 'il proprio nome non vale niente');
  choose(PASSWORD, 'mare tavolo');
  press('Entra');
  assert.equal(problem('repeat'), 'Le due password sono diverse.');
  assert.equal(document.activeElement.id, 'c-repeat');
  set(field('repeat'), PASSWORD);
  assert.equal(problem('repeat'), '');
  press('Entra');
  await until('dentro', () => title() === 'File');
  assert.ok(page.storage.get(TOKEN), 'l\'accesso vale per questa scheda');
  assert.ok(!page.lasting.has(TOKEN), 'e non resta nel browser, se non lo si è chiesto');
  assert.deepEqual(sessions(nass, invite.id), [{ device_name: 'Safari su Mac', platform: 'web' }]);
});

test('accesso: resta nel browser solo se lo si chiede, e dopo si va alla pagina che si voleva aprire', async (t) => {
  const { nass, marco } = await start(t);
  await openWeb(t, nass, null, '#/calendario');
  assert.equal(field('stay').checked, false);
  assert.match(text(), /Conviene se lo usi solo tu\. Altrimenti l'accesso finisce quando chiudi la scheda\./);
  fill('Nome utente', 'marco');
  press('Accedi');
  assert.equal(problem('password'), 'Scrivi la password.');
  await login(' MARCO ');
  await until('la pagina voluta', () => page.location.hash.startsWith('#/calendario'));
  assert.deepEqual([page.storage.has(TOKEN), page.lasting.has(TOKEN)], [true, false]);

  // Uscendo si dimentica anche dove si era: chi entra dopo può essere un'altra persona.
  await go('#/profilo');
  press('Esci', byId('menu'));
  await shows('Hai chiuso la sessione.');
  assert.equal(page.location.hash, '#/file');
  assert.deepEqual([page.storage.has(TOKEN), page.lasting.has(TOKEN)], [false, false]);
  await login('marco', true);
  assert.deepEqual([page.storage.has(TOKEN), page.lasting.has(TOKEN)], [false, true]);

  // Una sessione finita da sola, invece, riporta dove si era.
  await go('#/profilo');
  nass.ctx.db.run('DELETE FROM sessions WHERE user_id = ?', marco.id);
  page.location.hash = '#/calendario';
  await until('di nuovo all\'accesso', () => document.getElementById('c-username'));
  assert.equal(page.lasting.has(TOKEN), false);
  await login('marco');
  await until('dove si era', () => page.location.hash.startsWith('#/calendario') && title() !== 'File');
});

test('chi non riesce a entrare trova che cosa fare anche senza un telefono; l\'occhio mostra la password e si chiude da solo', async (t) => {
  const { nass } = await start(t);
  await openWeb(t, nass, null);
  assert.match(text(), /lo apri qui con “Ho un codice d'invito”, o nell'app Wach0ss - Mind sull'iPhone/);
  assert.match(text(), /Un invito dura 7 giorni e si usa una volta sola\./);
  assert.match(text(), /scrivi nel suo terminale: nass invito nome-utente/);
  set(field('password'), 'prova');
  press('Mostra la password');
  assert.equal(field('password').type, 'text');
  assert.equal(field('password').getAttribute('spellcheck'), 'false', 'ciò che si vede non deve finire a un correttore ortografico');
  document.hidden = true;
  document.fire('visibilitychange');
  document.hidden = false;
  assert.equal(field('password').type, 'password');
  press('Ho un codice d\'invito');
  assert.equal(title(), 'Apri il tuo invito');
  assert.equal(document.activeElement.id, 'c-code');
  check();
  press('Ho già una password');
  assert.equal(document.activeElement.id, 'c-username');
  check();
});

test('un codice si scrive a mano, o si incolla con tutto il messaggio; quello sbagliato resta da correggere', async (t) => {
  const { nass, invite } = await start(t);
  await openWeb(t, nass, null);
  press('Ho un codice d\'invito');
  press('Avanti');
  assert.equal(problem('code'), 'Scrivi il codice.');
  fill('Codice d\'invito', 'AAAAA-BBBBB');
  expected.add('POST /auth/invite/lookup 403');
  press('Avanti');
  await until('rifiutato', () => problem('code').startsWith('Questo invito non è valido o è scaduto.'));
  assert.equal(document.activeElement.id, 'c-code');
  fill('Codice d\'invito', 'Ciao Luca, ci vediamo domani alle nove davanti alla stazione');
  press('Avanti');
  assert.equal(problem('code'), 'Qui non c\'è un invito. Copia di nuovo tutto il messaggio e riprova.');
  // In una riga sola gli a capo del messaggio spariscono, e il codice resta attaccato a ciò che segue.
  fill('Codice d\'invito', invite.message.replaceAll('\n', ''));
  assert.equal(field('code').value, invite.code);
  await pause();
  press('Avanti');
  await shows('Ciao Luca');
  press('Indietro');
  assert.equal(field('code').value, invite.code);
  await pause();
  press('Avanti');
  await shows('Ciao Luca');
  choose(PASSWORD);
  set(field('stay'), true);
  press('Entra');
  await until('dentro', () => title() === 'File');
  assert.deepEqual([page.storage.has(TOKEN), page.lasting.has(TOKEN)], [false, true]);

  // Le altre forme in cui può arrivare lo stesso codice.
  const { codeIn } = await import(new URL('../admin/js/profile/invite.js', import.meta.url).href) as { codeIn: (text: string) => string };
  for (const [written, code] of [
    ['https://192.168.1.20:8443/#/invito/K7QF2-M9XPA', 'K7QF2-M9XPA'], ['https://sito.esempio/i#h=1.2.3.4%3A8443&n=Casa&c=k7qf2-m9xpaL\'invito è solo per te', 'k7qf2-m9xpa'],
    [' k7qf2 m9xpa ', 'k7qf2 m9xpa'], ['K7QF2M9XPA', 'K7QF2M9XPA'],
  ] as const) assert.equal(codeIn(written), code);
});

test('un invito aperto da chi è già dentro: si dice per chi è e si sceglie, senza lasciare la pagina', async (t) => {
  const { nass, anna, marco, invite } = await start(t);
  await openWeb(t, nass, marco, '#/profilo');
  expected.add('POST /auth/invite/lookup 403');
  page.location.hash = '#/invito/AAAAA-BBBBB';
  await toast('Questo invito non è valido o è scaduto.');
  assert.deepEqual([page.location.hash, title(), dialog()], ['#/profilo', 'Il tuo profilo', null]);

  page.location.hash = `#/invito/${invite.code}`;
  await shows('Usare questo invito?');
  check();
  assert.match(text(), /È per Luca, nome utente luca\.\nQuesto browser è collegato a “Mind” con l'account di Marco\. Continuando esci da quell'account\./);
  assert.equal(page.location.hash, '#/profilo');
  assert.ok(!JSON.stringify([page.history.past, page.history.future]).includes(invite.code));
  press('Annulla');
  await until('chiusa', () => !dialog());
  assert.equal(title(), 'Il tuo profilo');

  // Un invito rifiutato non deve tornare fuori più tardi, uscendo per un altro motivo.
  press('Esci', byId('menu'));
  await shows('Hai chiuso la sessione.');
  assert.ok(document.getElementById('c-username'));
  await login('marco');

  page.location.hash = `#/invito/${invite.code}`;
  await shows('Usare questo invito?');
  press('Esci e usa l\'invito');
  await shows('Ciao Luca');
  assert.equal(page.location.hash, '#/file');
  choose(PASSWORD);
  press('Entra');
  await until('dentro con l\'altro account', () => document.querySelector('.person-name')?.textContent === 'Luca');

  // Un invito per sé stessi: è il modo di cambiare una password dimenticata.
  const again = await anna.ok(200, 'POST', `/admin/users/${invite.id}/invite`);
  page.location.hash = `#/invito/${again.code}`;
  await shows('È per te: serve a scegliere una password nuova.');
  press('Annulla');
  await until('chiusa', () => !dialog());
});

test('con modifiche non salvate l\'invito aspetta: se si resta, si resta anche con il proprio account', async (t) => {
  const { nass, anna, invite } = await start(t);
  await openWeb(t, nass, anna, '#/impostazioni');
  fill('Giorni nel cestino', '12');
  page.location.hash = `#/invito/${invite.code}`;
  await shows('Usare questo invito?');
  press('Esci e usa l\'invito');
  await shows('Uscire senza salvare?');
  press('Annulla');
  await until('chiusa', () => !dialog());
  assert.equal(control('Giorni nel cestino').value, '12');
  assert.equal(title(), 'Impostazioni');
  press('Annulla modifiche');
  press('Esci', byId('menu'));
  await shows('Hai chiuso la sessione.');
  assert.ok(document.getElementById('c-username'), 'all\'accesso, non all\'invito di prima');
});

test('se si perde la risposta che accetta l\'invito si entra lo stesso, con la password appena scelta', async (t) => {
  const { nass, invite } = await start(t);
  await openWeb(t, nass, null);
  page.location.hash = `#/invito/${invite.code}`;
  await shows('Ciao Luca');
  expected.add('POST /auth/invite/accept 403');
  network.intercept = async (method, path, options) => {
    if (path !== '/auth/invite/accept') return;
    network.intercept = null;
    const response = await nass.stranger().fetch(path, { ...options, method });
    assert.equal(response.status, 200);
    throw new TypeError('fetch failed');
  };
  choose(PASSWORD);
  press('Entra');
  await shows('Il server non risponde.');
  assert.equal(field('password').value, PASSWORD, 'ciò che si è scritto resta');
  await until('si può riprovare', () => !control('Entra').hasAttribute('aria-disabled'));
  press('Entra');
  await until('dentro', () => title() === 'File');
  assert.deepEqual(calls.filter(({ method }) => method === 'POST').map(({ path, status }) => [path, status]).slice(-3), [['/auth/invite/accept', 0], ['/auth/invite/accept', 403], ['/auth/login', 200]]);
});

test('un invito senza rete: l\'errore si legge, il codice resta scritto e si riprova', async (t) => {
  const { nass, invite } = await start(t);
  await openWeb(t, nass, null);
  network.intercept = (_, path) => {
    if (path === '/auth/invite/lookup') throw new TypeError('fetch failed');
  };
  page.location.hash = `#/invito/${invite.code}`;
  await until('errore', () => document.getElementById('c-code') && problem('code').startsWith('Il server non risponde.'));
  assert.equal(field('code').value, invite.code);
  check();
  network.intercept = null;
  press('Avanti');
  await shows('Ciao Luca');
});
