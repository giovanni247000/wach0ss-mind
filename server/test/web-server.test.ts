import { strict as assert } from 'node:assert';
import { after, before, test } from 'node:test';
import { newSetupCode } from '../src/auth/setup.ts';
import { startNass, type Nass } from './help.ts';
import { control, dialog, fill, installBrowser, page, pause, press, read, set, until, type Element } from './web-dom.ts';

// Lo stesso pannello contro il server vero, dalla prima configurazione in poi: qui si vede se i due parlano la stessa lingua.

const { document } = page;
const request = globalThis.fetch;
let nass: Nass;
let session: { end: () => void; onend: (message: string) => void };
/** Le risposte di errore ricevute: alla fine devono esserci solo quelle volute. */
let refused: string[] = [];

const text = () => read(document.body);
const shows = (what: string) => until(`"${what}"`, () => text().includes(what));
const byId = (id: string): Element => document.getElementById(id) ?? assert.fail(`manca #${id}\n${text()}`);
/** Aspetta il messaggio breve in basso, e lo toglie: il prossimo deve essere nuovo. */
const toast = async (what: string) => {
  await until(`messaggio "${what}"`, () => byId('messaggi').textContent.startsWith(what));
  byId('messaggi').replaceChildren();
};
async function go(hash: string): Promise<void> {
  page.location.hash = hash;
  await pause();
  await until(hash, () => page.location.hash === hash && document.querySelector('h1') && !document.querySelector('.skeleton'));
}
/** I rifiuti che non dovevano esserci. Chi smette di amministrare può aver chiesto dei dischi un momento prima di saperlo: è un rifiuto che non si vede. */
const unexpected = (): string[] => refused.filter((line) => !line.endsWith('401 unauthorized') && line !== 'GET /api/v1/admin/disks/pulse 403 forbidden');
const row = (sql: string, ...params: string[]): Record<string, any> => nass.ctx.db.get(sql, ...params) ?? assert.fail(sql);

before(async () => {
  installBrowser(async (path, options) => {
    if (/^http/.test(path)) return request(path, options); // il client di help.ts, cioè un'altra persona
    const response = await request(nass.base + path, options);
    if (!response.ok) refused.push(`${options.method} ${path.replace(/[0-9a-z]{26}/g, '…')} ${response.status} ${((await response.clone().json()) as any).error.code}`);
    return response;
  });
  ({ session } = await import(new URL('../admin/js/api.js', import.meta.url).href));
});

test('dalla prima configurazione a un server in uso', async (t) => {
  nass = await startNass(t);
  const { ctx } = nass;
  await import(new URL('../admin/js/main.js', import.meta.url).href);
  t.after(() => {
    session.end();
    session.onend('');
  });
  const { ICONS } = await import(new URL('../admin/js/classes.js', import.meta.url).href);
  await shows('Codice di configurazione');
  fill('Codice di configurazione', 'AAAA-AAAA');
  press('Continua');
  await shows('Passo 2 di 3');
  fill('Nome del server', 'Casa Ferri');
  fill('Il tuo nome', 'Anna Ferri');
  fill('Password', 'una frase lunga');
  fill('Ripeti la password', 'una frase lunga');
  press('Continua');
  await shows('Passo 3 di 3');
  const promised = text();
  press('Configura il server');
  await shows('Il codice di configurazione non è corretto.');
  fill('Codice di configurazione', newSetupCode(ctx).toLowerCase().replace('-', ' '));
  press('Continua');
  await shows('Passo 2 di 3');
  press('Continua');
  await shows('Passo 3 di 3');
  press('Configura il server');
  await shows('Il server è pronto');
  await until('codice QR', () => document.querySelector('.qr')?.querySelector('img'));
  assert.ok(text().includes(ctx.tls!.fingerprint.slice(0, 4).toUpperCase()));
  assert.deepEqual(refused, ['POST /api/v1/setup 403 invalid_code']);
  refused = [];
  for (const { name, icon } of ctx.db.all('SELECT name, icon FROM classes')) assert.ok(promised.includes(`${ICONS[icon][0]} ${name}\n`) || promised.includes(`${ICONS[icon][0]} ${name},`), `la configurazione prometteva ${name}`);
  press('Comincia');
  await until('dentro', () => document.querySelector('.shell'));
  await go('#/panoramica');
  await shows('liberi su');
  await until('codice QR', () => document.querySelector('.qr')?.querySelector('img'));
  const { id: anna } = row("SELECT id FROM users WHERE username = 'anna'");

  // Una classe con permessi scelti persona per persona, poi l'ordine.
  await go('#/classi/nuova?area=files');
  fill('Nome', 'Condominio');
  set(byId('c-icon-home'), true);
  fill('Modello del nome', '{data} {nome}');
  press('Crea classe');
  await toast('Classe creata');
  await shows('Classi dei file');
  const { id: condominio } = row("SELECT id FROM classes WHERE name = 'Condominio'");
  byId(`sposta-${condominio}`).focus();
  document.activeElement.fire('keydown', { key: 'ArrowUp' });
  await until('ordine salvato', () => row('SELECT position FROM classes WHERE id = ?', condominio)['position'] === 5);

  // Una persona nuova, con il suo invito.
  await go('#/utenti/nuovo');
  fill('Nome e cognome', 'Marco Rè');
  fill('Li scelgo classe per classe');
  set(control('Imposta tutte'), 'Nessun accesso');
  set(control('Permessi, Documenti'), 'Controllo completo');
  set(byId('c-quota_bytes'), '10 GB');
  press('Crea e prepara l\'invito');
  await shows('Invito per Marco Rè');
  await until('codice QR', () => document.querySelector('.qr')?.querySelector('img'));
  assert.match(byId('c-messaggio').value, /Ciao Marco Rè/);
  assert.match(text(), /https:\/\/\S+\/#\/invito\/[0-9A-Z]{5}-[0-9A-Z]{5}/, 'e l\'indirizzo per chi usa un computer');
  const { id: marco, quota_bytes } = row("SELECT id, quota_bytes FROM users WHERE username = 'marco'");
  assert.equal(quota_bytes, 1e10);
  assert.deepEqual(ctx.db.all('SELECT c.name, g.edit, g.del FROM grants g JOIN classes c ON c.id = g.class_id WHERE g.user_id = ?', marco).map((r) => ({ ...r })), [{ name: 'Documenti', edit: 2, del: 2 }]);

  // Il nome utente già preso si legge accanto al campo.
  await go('#/utenti/nuovo');
  fill('Nome e cognome', 'Marco');
  fill('Nome utente', 'Marco2');
  ctx.db.run("UPDATE users SET username = 'marco2' WHERE id = ?", marco);
  press('Crea e prepara l\'invito');
  await shows("C'è già una persona con questo nome utente. Scegline un altro.");
  assert.equal(document.activeElement.id, 'c-username');
  ctx.db.run("UPDATE users SET username = 'marco' WHERE id = ?", marco);
  fill('Nome utente', '');
  fill('Nome e cognome', '');

  // La tabella: si salvano le righe cambiate, e il server le scrive così.
  await go('#/permessi');
  const { id: foto } = row("SELECT id FROM classes WHERE name = 'Foto'");
  const { id: privato } = row("SELECT id FROM classes WHERE name = 'Privato'");
  const { id: documenti } = row("SELECT id FROM classes WHERE name = 'Documenti'");
  set(byId(`cella-${marco}-${foto}`), 'Modifica');
  set(byId(`cella-${marco}-${privato}`), 'Collabora');
  set(byId(`cella-${marco}-${documenti}`), 'Nessun accesso');
  press('Salva');
  await toast('Permessi salvati');
  assert.deepEqual(ctx.db.all('SELECT c.name, g.can_add, g.edit, g.del FROM grants g JOIN classes c ON c.id = g.class_id WHERE g.user_id = ? ORDER BY c.name', marco).map((r) => ({ ...r })), [
    { name: 'Foto', can_add: 1, edit: 2, del: 1 }, { name: 'Privato', can_add: 1, edit: 1, del: 1 },
  ]);
  await until('riletto', () => byId(`cella-${marco}-${foto}`).value === 'edit' && !text().includes('non salvat'));

  // Ciò che è nato privato non si apre, e quando si elimina la classe resta privato.
  const { id: personale } = row("SELECT id FROM classes WHERE name = 'Personale'");
  const secret = nass.file(marco, 'referto.pdf', [personale]);
  await go(`#/classi/${personale}`);
  fill('Condivisa');
  press('Salva');
  await shows('Contiene 1 file di altre persone, nati privati');
  press('Annulla modifiche');
  press('Elimina classe…');
  await until('finestra', dialog);
  assert.match(read(dialog()!), /Contiene 1 file\./);
  assert.match(read(dialog()!), /Non c'è un'altra classe altrettanto riservata/);
  press('Annulla');
  await go('#/classi/nuova?area=files');
  fill('Nome', 'Segreta');
  fill('Personale');
  press('Crea classe');
  await toast('Classe creata');
  const { id: segreta } = row("SELECT id FROM classes WHERE name = 'Segreta'");
  await go(`#/classi/${personale}`);
  press('Elimina classe…');
  await until('finestra', dialog);
  set(control('Dove mettere i file'), 'Segreta');
  press('Elimina classe');
  await toast('Classe eliminata');
  assert.deepEqual(ctx.db.all('SELECT class_id FROM file_classes WHERE file_id = ?', secret).map((r) => r['class_id']), [segreta]);
  assert.deepEqual(refused, ['POST /api/v1/admin/users 409 name_taken', 'PATCH /api/v1/admin/classes/… 409 class_in_use']);
  refused = [];

  // Il registro non dice come si chiama ciò che è privato.
  await go('#/attivita');
  await shows('Anna Ferri ha eliminato la classe Personale');
  await shows('Anna Ferri ha cambiato i permessi di Marco Rè');
  assert.ok(!text().includes('referto'));

  await go('#/impostazioni');
  fill('Indirizzo da fuori casa', 'Casa.Esempio.it:8443');
  fill('Giorni nel cestino', '7');
  press('Salva');
  await shows('Tenere i file nel cestino per 7 giorni?');
  press('Salva', dialog()!);
  await toast('Impostazioni salvate');
  await until('riletto', () => control('Indirizzo da fuori casa').value === 'https://casa.esempio.it:8443');
  assert.equal(ctx.settings.get('trash_days'), 7);

  // Il server ripulisce i nomi: ciò che torna indietro diverso da come si è scritto non è una modifica rimasta da salvare.
  await go(`#/utenti/${marco}`);
  fill('Nome e cognome', 'Marco  \u200bRè  De\u0301');
  press('Salva');
  await toast('Salvato');
  await until('il nome ripulito', () => control('Nome e cognome').value === 'Marco Rè Dé');
  assert.ok(!text().includes('non salvat'));
  await go(`#/classi/${condominio}`);
  fill('Nome', 'Condominio  Via Roma');
  fill('Descrizione', ' Spese  e verbali ');
  fill('Modello del nome', '{data}  {nome}');
  press('Salva');
  await toast('Salvato');
  await until('niente più da salvare', () => !text().includes('non salvat'));

  // Disattivare, riattivare, un nuovo invito, eliminare: i file privati passano a chi amministra.
  await go(`#/utenti/${marco}`);
  press('Disattiva…');
  press('Disattiva');
  await toast('Utente disattivato');
  await shows('Riattiva');
  assert.ok(!text().includes('Invito per Marco Rè'), 'l\'invito di una persona disattivata non vale più');
  press('Riattiva');
  await toast('Utente riattivato');
  await until('riletto', () => text().includes('Nuovo invito…'));
  press('Nuovo invito…');
  press('Prepara l\'invito');
  await toast('Invito pronto');
  await shows('Invito per Marco Rè');
  press('Elimina utente…');
  press('Elimina per sempre');
  await toast('Utente eliminato');
  assert.equal(row('SELECT owner_id FROM files WHERE id = ?', secret)['owner_id'], anna);
  await go('#/panoramica');
  await shows('Segreta');
  assert.match(text(), /1 file/);

  // La password: quella sbagliata non fa uscire, quella giusta sì cambia.
  await go('#/profilo');
  press('Cambia password');
  await until('finestra', dialog);
  fill('Password attuale', 'sbagliata');
  press('Avanti');
  await pause();
  fill('Nuova password', 'un\'altra frase');
  fill('Ripeti la password', 'un\'altra frase');
  press('Salva');
  await shows('La password attuale non è corretta.');
  fill('Password attuale', 'una frase lunga');
  press('Salva');
  await toast('Password cambiata.');
  assert.deepEqual(refused, ['POST /api/v1/me/password 401 invalid_credentials']);
  refused = [];

  // Chi non amministra ha un menu più corto, che cambia mentre lo sta diventando o smette.
  press('Esci', byId('menu'));
  await shows('Hai chiuso la sessione.');
  const { user: { id: luca }, invite } = await nass.login(anna).ok(201, 'POST', '/admin/users', { username: 'luca', display_name: 'Luca' });
  await nass.stranger().ok(200, 'POST', '/auth/invite/accept', { code: invite.code, password: 'frase di luca', device: { name: 'iPhone', platform: 'ios', app_version: '1.0' } });
  fill('Nome utente', ' LUCA ');
  fill('Password', 'frase di luca');
  press('Accedi');
  await shows('Luca');
  assert.ok(!text().includes('Panoramica'));
  nass.ctx.db.run("UPDATE users SET role = 'admin' WHERE id = ?", luca);
  await nass.login(anna).ok(200, 'PATCH', `/admin/users/${luca}`, { display_name: 'Luca B.' });
  await shows('Panoramica');
  await nass.login(anna).ok(200, 'PATCH', `/admin/users/${luca}`, { role: 'member' });
  await until('non amministra più', () => text().includes('Luca B.') && !text().includes('Panoramica'));
  await nass.login(anna).ok(200, 'PATCH', `/admin/users/${luca}`, { active: false });
  await until('di nuovo all\'accesso', () => document.getElementById('c-password'));
  assert.deepEqual(unexpected(), []);
  refused = [];
  fill('Nome utente', 'anna');
  fill('Password', 'un\'altra frase');
  press('Accedi');
  await until('dentro', () => document.querySelector('.shell'));

  // Un'altra persona cambia qualcosa: si vede senza ricaricare. Poi la sessione viene chiusa dal server.
  await go('#/utenti');
  const other = nass.login(anna);
  await other.ok(201, 'POST', '/admin/users', { username: 'sofia', display_name: 'Sofia' });
  await shows('Sofia');
  const mine = row("SELECT id FROM sessions WHERE platform = 'web' AND user_id = ?", anna)['id'];
  assert.equal((await other.delete(`/me/sessions/${mine}`)).status, 204);
  await until('di nuovo all\'accesso', () => document.getElementById('c-password'));
  fill('Nome utente', 'anna');
  fill('Password', 'un\'altra frase');
  press('Accedi');
  await shows('Sofia');
  assert.deepEqual(unexpected(), []);
});
