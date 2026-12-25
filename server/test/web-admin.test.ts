import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startNass } from './help.ts';
import { control, fill, page, press, read, set, until } from './web-dom.ts';
import { byId, network, openWeb, shows } from './web-real.ts';

// L'amministrazione contro il server vero: ciò che dipende da come risponde, e che con un server finto non si vedrebbe.

/** La prossima richiesta così arriva e viene eseguita, ma la risposta si perde per strada. */
function loseAnswer(base: string, wanted: string): void {
  network.intercept = async (method, path, options) => {
    if (`${method} ${path}` !== wanted) return undefined;
    network.intercept = null;
    await fetch(`${base}/api/v1${path}`, options);
    throw new TypeError('fetch failed');
  };
}

test('creare una persona o una classe quando la risposta si perde: riprovando non si raddoppia, e nessuno chiede di cambiare nome', async (t) => {
  const nass = await startNass(t);
  const anna = nass.user('anna', { role: 'admin' });
  const count = (table: string) => nass.ctx.db.get(`SELECT count(*) AS n FROM ${table}`)!['n'];
  await openWeb(t, nass, anna, '#/utenti/nuovo');
  fill('Nome e cognome', 'Luca Neri');
  loseAnswer(nass.base, 'POST /admin/users');
  press('Crea e prepara l\'invito');
  await shows('Il server non risponde');
  assert.equal(count('users'), 2, 'la persona c\'è già');
  press('Crea e prepara l\'invito');
  await shows('Invito per Luca Neri');
  assert.equal(count('users'), 2);
  // L'invito che si legge è quello buono.
  const code = /#\/invito\/([A-Z0-9]{5}-[A-Z0-9]{5})/.exec(read())![1]!;
  assert.equal((await anna.ok(200, 'POST', '/auth/invite/lookup', { code })).display_name, 'Luca Neri');

  page.location.hash = '#/classi/nuova?area=files';
  await shows('Crea classe');
  fill('Nome', 'Ricevute');
  fill('Scelgo persona per persona');
  set(control('Luca Neri, Nuova classe'), 'Controllo completo');
  const classes = count('classes') as number;
  loseAnswer(nass.base, 'POST /admin/classes');
  press('Crea classe');
  await shows('Il server non risponde');
  assert.equal(count('classes'), classes + 1);
  press('Crea classe');
  await until('creata, e si vede la sua pagina', () => /^#\/classi\/[0-9a-z]{26}$/.test(page.location.hash));
  await until('la classe', () => page.document.querySelector('h1')?.textContent === 'Ricevute');
  assert.equal(count('classes'), classes + 1);
  assert.equal(byId('c-name').value, 'Ricevute');
  const made = page.location.hash.split('/').at(-1)!;
  assert.equal(nass.ctx.db.get('SELECT count(*) AS n FROM grants WHERE class_id = ? AND can_view = 1', made)!['n'], 1, 'i permessi scelti si sono salvati');
});
