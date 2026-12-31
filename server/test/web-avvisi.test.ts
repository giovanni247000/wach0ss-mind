import { strict as assert } from 'node:assert';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { startNass } from './help.ts';
import { control, dialog, fill, page, press, read, set, until } from './web-dom.ts';
import { byId, expected, go, hides, openWeb, shows, text, toast, writes } from './web-real.ts';

// Gli avvisi dalla pagina web, contro il server vero: scriverli, vedere chi li ha letti, ritirarli, leggerli, e la chiave di Apple.

const { document } = page;
const sentRows = () => [...document.querySelectorAll('.sent > li')].map(read);

test('chi amministra scrive a tutti o a chi sceglie, vede chi ha letto e può ritirare', async (t) => {
  const nass = await startNass(t);
  const [anna, marco, sofia] = [nass.user('anna', { role: 'admin' }), nass.user('marco'), nass.user('sofia')];
  await openWeb(t, nass, anna, '#/avvisi');
  await shows('Non c\'è ancora nessun avviso.');
  press('Invia avviso');
  await shows('Scrivi il testo dell\'avviso.');
  assert.deepEqual(writes(), []);

  fill('Testo', 'Sabato lo studio è chiuso.');
  press('Invia avviso');
  await toast('Avviso inviato a tutti');
  assert.deepEqual(writes().map(({ path, body }) => ({ path, body })), [{ path: '/admin/notices', body: { text: 'Sabato lo studio è chiuso.', urgent: false, user_ids: null } }]);
  assert.equal(control('Testo').value, '');
  await until('nell\'elenco', () => sentRows().length === 1);
  assert.match(sentRows()[0]!, /Sabato lo studio è chiuso\..*Oggi alle .*, a tutti\. Nessuno lo ha ancora letto\./s);

  set(byId('c-notice-to-some'), true);
  fill('Testo', 'Porta le chiavi');
  press('Invia avviso');
  await shows('Scegli almeno una persona.');
  set(byId(`c-avviso-${marco.id}`), true);
  set(byId('c-notice-urgent'), true);
  press('Invia avviso');
  await toast('Avviso inviato a Marco');
  assert.deepEqual(writes().map(({ body }) => body), [{ text: 'Porta le chiavi', urgent: true, user_ids: [marco.id] }]);
  await until('il secondo', () => sentRows().length === 2);
  assert.match(sentRows()[0]!, /a Marco, urgente\. Nessuno/);

  const [first] = (await marco.ok(200, 'GET', '/notices')).items;
  await marco.ok(204, 'POST', '/notices/read', { ids: [first.id] });
  await until('letto', () => sentRows()[0]!.includes('Letto.'));
  press('Ritira l\'avviso «Porta le chiavi»');
  assert.match(read(dialog()!), /Ritirare questo avviso\?/);
  press('Ritira');
  await toast('Avviso ritirato');
  await until('ritirato', () => sentRows().length === 1);
  assert.equal((await marco.ok(200, 'GET', '/notices')).items.length, 1);
  assert.equal((await sofia.ok(200, 'GET', '/notices')).items.length, 1);
});

test('chi usa Mind dal computer legge l\'avviso in cima alla pagina, finché non preme «Ho letto»', async (t) => {
  const nass = await startNass(t);
  const [anna, marco] = [nass.user('anna', { role: 'admin' }), nass.user('marco')];
  await anna.ok(201, 'POST', '/admin/notices', { text: 'Il server si spegne\nalle 20', user_ids: null, urgent: true });
  await openWeb(t, nass, marco, '#/file');
  await shows('Avviso da Anna');
  assert.match(text(), /Il server si spegne\s+alle 20/);
  await go('#/profilo');
  assert.match(text(), /Avviso da Anna/, 'resta cambiando pagina');
  press('Ho letto');
  await hides('Avviso da Anna');
  assert.ok((await marco.ok(200, 'GET', '/notices')).items[0].read_at);

  assert.equal(control('Quando qualcuno carica un file').checked, false);
  set(byId('c-notify-uploads'), true);
  await until('scelta salvata', async () => nass.ctx.db.get('SELECT notify_uploads AS n FROM users WHERE id = ?', marco.id)!['n'] === 1);
  await anna.ok(201, 'POST', '/admin/notices', { text: 'Di nuovo', user_ids: [marco.id] });
  await shows('Di nuovo');
});

test('la chiave di Apple: un file sbagliato si rifiuta, quella giusta si salva e si può togliere', async (t) => {
  const nass = await startNass(t);
  const anna = nass.user('anna', { role: 'admin' });
  await openWeb(t, nass, anna, '#/avvisi');
  await shows('Perché arrivino sempre subito serve una chiave di Apple');
  press('Usa questa chiave');
  await shows('Scegli il file della chiave.');
  const choose = (name: string, content: string) => {
    const input = byId('c-push-file');
    Object.assign(input, { files: [new File([content], name)] });
    input.dispatchEvent(new Event('change'));
  };
  choose('AuthKey_ABCDE12345.p8', 'ciao');
  assert.equal(control('Key ID').value, 'ABCDE12345', 'si ricava dal nome del file');
  expected.add('PUT /admin/push 422');
  press('Usa questa chiave');
  await shows('Questo file non è una chiave di Apple');
  const pem = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  choose('chiave.p8', pem);
  press('Usa questa chiave');
  await shows('La chiave c\'è. Manca l\'iPhone');
  assert.deepEqual(nass.ctx.settings.get('push_key'), { id: 'ABCDE12345', pem: pem.trim() });
  press('Togli la chiave…');
  press('Togli');
  await shows('Perché arrivino sempre subito serve una chiave di Apple');
  assert.equal(nass.ctx.settings.get('push_key'), null);
});
