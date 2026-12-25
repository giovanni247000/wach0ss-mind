import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startNass } from './help.ts';
import { check, control, dialog, key, page, pause, press, read, until } from './web-dom.ts';
import { byId, go, openWeb, shows, text } from './web-real.ts';

// La cornice: chi vede che cosa nel menu, dove si torna, e che cosa succede quando i permessi cambiano mentre si guarda.

const { document } = page;
const address = (hash: string) => until(hash, () => page.location.hash === hash);

test('il menu dice ciò che si può aprire, e cambia con il ruolo e con i permessi', async (t) => {
  const nass = await startNass(t);
  const anna = nass.user('anna', { role: 'admin' });
  const marco = nass.user('marco');
  await openWeb(t, nass, marco, '');
  assert.equal(page.location.hash, '#/file', 'si comincia dai file');
  assert.equal(document.title, 'File · Mind');
  const side = document.querySelector('.side')!;
  for (const name of ['File', 'Calendario', 'Musica', 'Marco']) assert.ok(control(name, side), name);
  assert.ok(!text().includes('Amministrazione'));
  for (const hash of ['#/panoramica', '#/dischi', '#/utenti', '#/niente', '#/utenti/../file']) {
    page.location.hash = hash;
    await address('#/file');
  }
  await go('#/musica');
  assert.equal(control('Musica', side).getAttribute('aria-current'), 'page');
  assert.equal(control('File', side).getAttribute('aria-current'), null);
  // Chi amministra gli toglie la musica mentre la sta guardando: si torna ai file.
  await anna.ok(200, 'PATCH', `/admin/users/${marco.id}`, { can: { music: false } });
  await address('#/file');
  assert.ok(!text().includes('Musica'));
  const places = document.body.all('.side li, .tabs li').filter((place: any) => place.textContent === 'Musica');
  assert.deepEqual(places.map((place: any) => place.hidden), [true, true], 'il suo posto non resta vuoto, né di lato né in basso');
  await anna.ok(200, 'PATCH', `/admin/users/${marco.id}`, { role: 'admin' });
  await shows('Amministrazione');
  await go('#/panoramica');
  check();
});

test('su uno schermo stretto le sezioni stanno in basso e il resto si apre da "Altro"', async (t) => {
  const nass = await startNass(t);
  const anna = nass.user('anna', { role: 'admin' });
  page.resize(true);
  t.after(() => page.resize(false));
  await openWeb(t, nass, anna, '#/profilo');
  assert.ok(control('File').closest('.tabs'), 'il menu laterale è chiuso, si vede solo la barra in basso');
  assert.ok(!text().includes('Permessi'));
  press('Altro');
  await shows('Permessi');
  press('Permessi');
  await until('scegliendo una pagina il menu si chiude', () => !byId('menu').shownPopover);
  assert.equal(page.location.hash, '#/permessi');
  // Scegliendo la pagina che si sta già guardando l'indirizzo non cambia: il menu si chiude lo stesso.
  await until('la pagina', () => document.querySelector('h1')?.textContent === 'Permessi');
  press('Altro');
  press('Permessi', byId('menu'));
  assert.ok(!byId('menu').shownPopover);
  // Il velo intorno fa parte del menu: toccandolo lo si chiude, senza premere ciò che copre. Un punto vuoto del menu invece non lo chiude.
  press('Altro');
  const { right } = byId('menu').getBoundingClientRect();
  byId('menu').fire('click', { clientX: right - 10 });
  assert.ok(byId('menu').shownPopover);
  byId('menu').fire('click', { clientX: right + 40 });
  assert.ok(!byId('menu').shownPopover);
  page.resize(false);
  assert.ok(control('Permessi').visible);
  assert.ok(!document.querySelector('.tabs')!.visible);
});

test('un menu a comparsa si usa con la tastiera e restituisce il fuoco', async (t) => {
  const nass = await startNass(t);
  const anna = nass.user('anna', { role: 'admin' });
  await openWeb(t, nass, anna, '#/profilo');
  const { moreButton } = await import(new URL('../admin/js/controls.js', import.meta.url).href);
  const done: string[] = [];
  const button = moreButton(() => [{ label: 'Apri', icon: 'eye', run: () => done.push('apri') }, null, '-', { label: 'Sposta', disabled: 'Non puoi', run: () => done.push('mai') }, { label: 'Elimina', danger: true, run: () => done.push('elimina') }]);
  document.querySelector('main')!.append(button);
  button.focus();
  button.click();
  const menu = await until('menu', () => document.querySelector('.popup'));
  assert.equal(document.activeElement.textContent, 'Apri');
  check();
  key('ArrowUp');
  assert.equal(document.activeElement.textContent, 'Elimina');
  key('ArrowDown');
  key('ArrowDown');
  assert.match(read(document.activeElement), /Sposta\s*Non puoi/);
  document.activeElement.click();
  assert.ok(menu.shownPopover, 'ciò che non si può fare non chiude il menu');
  key('End');
  document.activeElement.click();
  await until('chiuso', () => !document.querySelector('.popup'));
  assert.deepEqual(done, ['elimina']);
  assert.equal(document.activeElement, button);
  assert.equal(button.getAttribute('aria-expanded'), null);
  await pause();
  assert.equal(dialog(), null);

  // Tra più voci il menu si apre su quella scelta; una sola che si accende e si spegne non è una scelta, e sotto Invio cambierebbe per sbaglio.
  for (const [entries, role, first] of [
    [[{ label: 'Nome', checked: false }, { label: 'Data', checked: true }], 'menuitemradio', 'Data'],
    [[{ label: 'Rinomina' }, { label: 'Per tutti', checked: true }], 'menuitemcheckbox', 'Rinomina'],
  ] as const) {
    const other = moreButton(() => entries);
    document.querySelector('main')!.append(other);
    other.click();
    const list = await until('menu', () => document.querySelector('.popup'));
    assert.deepEqual([document.activeElement.textContent, list.querySelector('[aria-checked=true]')!.getAttribute('role')], [first, role]);
    check();
    key('Escape');
    list.hidePopover();
    await until('chiuso', () => !document.querySelector('.popup'));
  }
});
