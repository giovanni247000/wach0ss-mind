import assert from 'node:assert/strict';
import { test } from 'node:test';
import { control, fill, key, page, pause, press, read, set, until, type Element } from './web-dom.ts';
import { arrived, chosen, click, commands, drag, entries, entry, focused, folder, link, listed, menu, move, names, openFiles, pane, popup, refuse, studio, title, verify, viewed, viewing, visit } from './web-files-desk.ts';
import { byId, expected, hides, shows, text, toast, writes } from './web-real.ts';
import { carrying, fileOf, folderOf } from './web-uploads-desk.ts';
import { settled, windowed } from './web-viewer-desk.ts';

// L'archivio con le mani: la tastiera, il mouse, il dito, il trascinamento, i file presi dal computer, uno schermo stretto. Il server è vero.

const { document } = page;
const ago = (days: number) => Date.now() - days * 86_400_000;
const shut = async () => {
  document.querySelector('.popup:popover-open')!.hidePopover();
  await settled();
};
/** Il tasto destro su una voce: che cosa propone. */
async function menuOf(name: string): Promise<string[]> {
  entry(name).fire('contextmenu', { clientX: 300, clientY: 200 });
  return menu();
}
const lit = () => document.querySelectorAll('[data-over]').map((one) => one.textContent || one.className);

// ---------------------------------------------------------------- La tastiera

test('con le frecce si gira tutto l\'elenco, e Tab vi si ferma una volta sola', async (t) => {
  const { nass, marco, work } = await studio(t);
  const home = await folder(marco, 'Casa');
  await folder(marco, 'Dentro', home);
  await move(marco, Array.from({ length: 25 }, (_, i) => nass.file(marco.id, `File ${i + 1}.txt`, [work])), home);
  await openFiles(t, nass, marco, `#/file/cartella/${home}`);
  const go = (...keys: string[]) => keys.map((name) => {
    assert.equal(key(name), false, `${name} non fa anche scorrere la pagina`);
    return focused();
  });
  document.querySelector('h1')!.focus();
  assert.ok(go('ArrowDown')[0], 'dal titolo si entra nell\'elenco');
  assert.deepEqual(go('Home', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp', 'ArrowUp'), ['Dentro', 'File 1.txt', 'File 2.txt', 'File 1.txt', 'Dentro', 'Dentro']);
  assert.deepEqual(go('PageDown', 'End', 'End', 'PageUp', 'Home'), ['File 10.txt', 'File 25.txt', 'File 25.txt', 'File 15.txt', 'Dentro']);
  assert.equal(key('ArrowRight'), true, 'in un elenco di righe a destra e a sinistra non c\'è nulla');
  go('ArrowDown');
  assert.deepEqual(document.querySelectorAll('.entry-link').filter((one) => one.tabIndex === 0).map((one) => one.getAttribute('aria-label')!.split(',')[0]), ['File 1.txt']);
  // Nel riquadro, nei menu e nei campi le stesse frecce sono loro.
  byId('riquadro-recent').focus();
  key('ArrowDown');
  assert.equal(focused(), null);
  set(control('Griglia'), true);
  await until('a riquadri', () => document.querySelector('.file-cards'));
  link('File 3.txt').focus();
  assert.deepEqual(go('ArrowRight', 'ArrowLeft', 'ArrowLeft'), ['File 4.txt', 'File 3.txt', 'File 2.txt']);
});

test('Spazio apre, F2 rinomina, Canc elimina, Cmd+Z ci ripensa', async (t) => {
  const { nass, anna, marco, work, seen } = await studio(t);
  const file = nass.file(marco.id, 'uno.txt', [work], { modifiedAt: ago(1) });
  nass.file(marco.id, 'due.txt', [work], { modifiedAt: ago(2) });
  nass.file(anna.id, 'bando.pdf', [seen]);
  await openFiles(t, nass, marco, `#/file/classe/${work}`);
  link('uno.txt').focus();
  key(' ');
  await viewing('uno.txt');
  // Ciò che sta davanti ha la sua tastiera: l'elenco sotto non si muove.
  key('End');
  key('a', { metaKey: true });
  assert.deepEqual(chosen(), []);
  key('Escape');
  await viewing(null);
  assert.equal(focused(), 'uno.txt');

  assert.equal(key('F2'), false);
  const sheet = await windowed('Rinomina');
  set(sheet.querySelector('input')!, 'primo.txt');
  sheet.querySelector('form')!.fire('submit');
  await listed('primo.txt', 'due.txt');
  await settled();
  assert.equal(focused(), 'primo.txt', 'il fuoco torna sulla sua riga');

  key('Delete');
  press('Elimina per tutti', await windowed('Eliminare “primo.txt”?'));
  await listed('due.txt');
  await settled();
  assert.equal(focused(), 'due.txt', 'e poi su quella che ne prende il posto');
  assert.deepEqual(writes().map(({ method, body }) => `${method} ${body.op ?? body.name}`), ['PATCH primo.txt', 'POST trash']);
  assert.equal(key('z', { metaKey: true }), false);
  await listed('primo.txt', 'due.txt');
  assert.equal((await marco.ok(200, 'GET', `/files/${file}`)).trashed_at, null);
  assert.equal(key('z', { ctrlKey: true }), true, 'non c\'è altro da annullare: il tasto resta del browser');
  // Annullare vale ovunque si sia, anche nel riquadro, dove le altre lettere non fanno nulla.
  key('Delete');
  press('Elimina per tutti', await windowed('Eliminare “due.txt”?').catch(() => windowed('Eliminare “primo.txt”?')));
  await until('uno solo', () => names().length === 1);
  await settled();
  byId('riquadro-recent').focus();
  key('a', { metaKey: true });
  assert.deepEqual(chosen(), []);
  assert.equal(key('z', { metaKey: true }), false);
  await listed('primo.txt', 'due.txt');
  writes();

  // Su un file che si può solo guardare non succede nulla.
  await visit(`#/file/classe/${seen}`);
  link('bando.pdf').focus();
  assert.equal(key('F2'), true);
  key('Backspace');
  const report = await until('perché no', () => document.querySelector('dialog') ?? (byId('messaggi').textContent ? byId('messaggi') : null));
  assert.match(read(report), /Non hai il permesso di eliminare questo file/);
  writes();
});

test('sulle cartelle: F2 cambia il nome, Canc chiede', async (t) => {
  const { nass, marco } = await studio(t);
  const home = await folder(marco, 'Casa');
  await openFiles(t, nass, marco, '#/file/cartelle');
  link('Casa').focus();
  key('F2');
  const sheet = await windowed('Rinomina cartella').catch(() => windowed('Cartella'));
  set(control('Nome', sheet), 'Appartamento');
  sheet.querySelector('form')!.fire('submit');
  await listed('Appartamento/');
  await settled();
  link('Appartamento').focus();
  key('Delete');
  press('Elimina cartella', await windowed('Eliminare la cartella “Appartamento”?'));
  await shows('Ancora niente qui');
  assert.equal(document.activeElement.tagName, 'H1', 'non resta nessuna voce: il fuoco va in cima');
  assert.deepEqual(writes().map(({ method }) => method), ['PATCH', 'DELETE']);
  assert.ok(home);
});

test('la riga da cui si è partiti sparisce mentre si risponde: il fuoco passa a quella che ne prende il posto', async (t) => {
  const { nass, marco, work } = await studio(t);
  const files = ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt', 'f.txt'].map((name, i) => nass.file(marco.id, name, [work], { modifiedAt: ago(i) }));
  await openFiles(t, nass, marco, `#/file/classe/${work}`);
  const trash = async (...ids: string[]) => {
    await marco.ok(200, 'POST', '/files/batch', { op: 'trash', ids });
    await until('sparite', () => ids.every((id) => !document.querySelector(`[data-id="${id}"]`)));
  };
  link('d.txt').focus();
  key('Delete');
  const question = await windowed('Eliminare “d.txt”?');
  await trash(files[3]!);
  refuse(question);
  await settled();
  await until('il fuoco', () => focused() === 'e.txt');
  // Lo stesso con un menu aperto, quando non ne resta nessuna.
  control('Azioni per e.txt').click();
  await popup();
  await trash(...files.filter((_, i) => i !== 3));
  document.querySelector('.popup:popover-open')?.hidePopover();
  await until('in cima', () => document.activeElement.tagName === 'H1');
});

test('/ porta a cercare, Cmd+A sceglie tutto, Esc smette', async (t) => {
  const { nass, marco, work } = await studio(t);
  const home = await folder(marco, 'Casa');
  await folder(marco, 'Dentro', home);
  await move(marco, ['a.txt', 'b.txt', 'c.txt', 'd.txt'].map((name) => nass.file(marco.id, name, [work])), home);
  await openFiles(t, nass, marco, `#/file/cartella/${home}`);
  assert.equal(key('/'), false);
  assert.equal(document.activeElement.id, 'cerca-file');
  assert.deepEqual([key('/'), key('a', { metaKey: true })], [true, true], 'mentre si scrive è una barra come le altre');
  key('ArrowDown');
  assert.equal(focused(), 'Dentro', 'dal campo si scende nell\'elenco');

  assert.equal(key('a', { ctrlKey: true }), false);
  await until('tutti', () => chosen().length === 4);
  assert.equal(document.querySelector('.selection-title')!.textContent, '4 file scelti', 'le cartelle non si scelgono');
  key('Escape');
  assert.deepEqual([chosen(), document.querySelector('.selection')!.visible], [[], false]);
  // Con Maiuscolo e le frecce la scelta si allunga, e tornando indietro si accorcia.
  link('b.txt').focus();
  key('ArrowDown', { shiftKey: true });
  key('ArrowDown', { shiftKey: true });
  assert.deepEqual(chosen(), ['b.txt', 'c.txt', 'd.txt']);
  key('ArrowUp', { shiftKey: true });
  assert.deepEqual([chosen(), focused()], [['b.txt', 'c.txt'], 'c.txt']);
  // I tasti agiscono su tutti gli scelti, anche da un'altra riga.
  link('a.txt').focus();
  key('Delete');
  refuse(await windowed('Eliminare 2 file?'));
  await settled();
  assert.equal(key('F2'), true, 'si rinomina un file alla volta');
  key('Escape');
  assert.deepEqual(chosen(), []);
  assert.equal(key('Escape'), true, 'finito lì, Esc torna del browser');
  verify();
});

// ---------------------------------------------------------------- Il mouse, il dito

test('un clic sul nome apre, altrove si ferma lì; con Cmd o Maiuscolo, o sulla casella, sceglie', async (t) => {
  const { nass, marco, work } = await studio(t);
  ['a.txt', 'b.txt', 'c.txt', 'd.txt'].forEach((name, i) => nass.file(marco.id, name, [work], { modifiedAt: ago(i) }));
  await openFiles(t, nass, marco, `#/file/classe/${work}`);
  click('b.txt');
  assert.deepEqual([focused(), chosen(), viewed()], ['b.txt', [], null]);
  entry('b.txt').querySelector('.entry-text')!.fire('dblclick');
  await viewing('b.txt');
  page.history.back();
  await viewing(null);

  click('d.txt', '.entry-text', { shiftKey: true });
  assert.deepEqual(chosen(), ['b.txt', 'c.txt', 'd.txt'], 'dalla riga su cui si era fino a qui');
  click('c.txt', '.entry-link', { metaKey: true });
  assert.deepEqual([chosen(), page.location.hash], [['b.txt', 'd.txt'], `#/file/classe/${work}`], 'un collegamento con Cmd non apre un\'altra scheda');
  // Scelti con le caselle, un clic su un nome apre ancora.
  click('a.txt', '.entry-link');
  await viewing('a.txt');
  page.history.back();
  await viewing(null);
  assert.deepEqual(chosen(), ['b.txt', 'd.txt']);
  // Con il dito, invece, si continua a scegliere.
  click('a.txt', '.entry-link', { pointerType: 'touch' });
  assert.deepEqual([chosen(), viewed()], [['a.txt', 'b.txt', 'd.txt'], null]);
  // Dopo il dito, Invio sul nome apre: il clic che produce non ha né un puntatore né un numero.
  entry('c.txt').fire('pointerdown', { pointerType: 'touch' });
  click('c.txt', '.entry-link', { pointerType: '', detail: 0 });
  await viewing('c.txt');
  page.history.back();
  await viewing(null);
  assert.deepEqual(chosen(), ['a.txt', 'b.txt', 'd.txt']);
  press('Fine');
  // Da «Seleziona» ogni clic sceglie.
  assert.ok((await menuOf('c.txt')).includes('Seleziona'));
  press('Seleziona', await popup());
  await settled();
  assert.deepEqual(chosen(), ['c.txt']);
  click('a.txt', '.entry-link');
  click('c.txt', '.entry-link');
  assert.deepEqual([chosen(), document.querySelector('.selection-title')!.textContent], [['a.txt'], '1 file scelto']);
  key(' ');
  assert.deepEqual(chosen(), ['a.txt', 'c.txt'], 'anche con la barra spaziatrice');
});

test('Maiuscolo e un clic: dalla riga su cui si era a quella premuta, su qualunque sua parte', async (t) => {
  const { nass, marco, work } = await studio(t);
  ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt'].forEach((name, i) => nass.file(marco.id, name, [work], { modifiedAt: ago(i) }));
  await openFiles(t, nass, marco, `#/file/classe/${work}`);
  /** Come fa il browser: il fuoco passa a ciò che si preme già prima del clic. */
  const clickOn = (name: string, part: string, more = {}): void => {
    const target = entry(name).querySelector(part)!;
    target.fire('pointerdown', { pointerType: 'mouse' });
    target.closest('a, input')?.focus();
    target.fire('pointerup', { pointerType: 'mouse' });
    click(name, part, more);
  };
  for (const part of ['.entry-text', '.entry-link', '.entry-check input', '.entry-icon, .thumb']) {
    clickOn('b.txt', '.entry-text');
    clickOn('d.txt', part, { shiftKey: true });
    assert.deepEqual(chosen(), ['b.txt', 'c.txt', 'd.txt'], part);
    clickOn('c.txt', part, { shiftKey: true });
    assert.deepEqual(chosen(), ['b.txt', 'c.txt'], `${part}: si accorcia`);
    key('Escape');
  }
});

test('la casella in cima all\'elenco dice com\'è la scelta, e la cambia', async (t) => {
  const { nass, marco, work } = await studio(t);
  ['a.txt', 'b.txt', 'c.txt'].forEach((name, i) => nass.file(marco.id, name, [work], { modifiedAt: ago(i) }));
  await openFiles(t, nass, marco, `#/file/classe/${work}`);
  const box = document.querySelector('thead input')! as Element & { indeterminate?: boolean };
  /** Il browser la segna da sé, e se il clic viene annullato la rimette com'era: allora non direbbe più il vero. */
  const pressBox = async (wanted: number): Promise<unknown[]> => {
    box.checked = !box.checked;
    assert.equal(box.fire('click'), true, 'il clic non va annullato');
    await until(`${wanted} scelti`, () => chosen().length === wanted);
    return [box.checked, !!box.indeterminate];
  };
  assert.deepEqual(await pressBox(3), [true, false]);
  assert.deepEqual(await pressBox(0), [false, false]);
  click('b.txt', '.entry-check input');
  assert.deepEqual([box.checked, box.indeterminate], [false, true]);
  assert.deepEqual(await pressBox(3), [true, false]);
  key('Escape');
  assert.deepEqual([box.checked, !!box.indeterminate], [false, false]);
  // Da lì le frecce entrano nell'elenco.
  box.focus();
  assert.equal(focused(), null);
  key('ArrowDown');
  assert.ok(focused());
});

test('muovendosi con i tasti si vede sempre dove si è, anche dopo aver usato il mouse', async (t) => {
  const { nass, marco, work } = await studio(t);
  ['a.txt', 'b.txt', 'c.txt'].forEach((name, i) => nass.file(marco.id, name, [work], { modifiedAt: ago(i) }));
  await folder(marco, 'Casa');
  await openFiles(t, nass, marco, '#/file');
  const moves = async (): Promise<void> => {
    entries()[0]!.querySelector('.entry-link')!.focus();
    for (const name of ['ArrowDown', 'End', 'Home']) {
      page.focus = {};
      key(name);
      assert.equal(page.focus.focusVisible, true, `${name}, ${page.location.hash}`);
    }
  };
  await moves();
  await visit(`#/file/classe/${work}`);
  await moves();
  click('b.txt');
  assert.ok(!page.focus.focusVisible, 'con il mouse decide il browser');
  await menuOf('a.txt');
  key('ArrowDown');
  assert.equal(page.focus.focusVisible, true, 'anche dentro un menu');
  await shut();
});

test('il tasto destro: ciò che si può fare con quella voce, o con tutti gli scelti', async (t) => {
  const { nass, anna, marco, work, seen } = await studio(t);
  const home = await folder(marco, 'Casa');
  const files = [nass.file(marco.id, 'mio.txt', [work]), nass.file(marco.id, 'altro.txt', [work]), nass.file(anna.id, 'bando.pdf', [seen])];
  await move(marco, files.slice(1), home);
  await openFiles(t, nass, marco, '#/file/recenti');
  assert.deepEqual(await menuOf('mio.txt'), ['Apri', 'Informazioni', 'Seleziona', '-', 'Rinomina', 'Cambia classi', 'Carica una nuova versione', 'Sposta', '-', 'Scarica', '-', 'Elimina']);
  assert.equal(document.querySelector('.popup:popover-open')!.style.values['--x'], '300px', 'il menu si apre dove si è premuto');
  await shut();
  assert.equal(focused(), 'mio.txt', 'e quella diventa la voce su cui si è');
  assert.deepEqual(await menuOf('bando.pdf'), ['Apri', 'Informazioni', 'Seleziona', '-', 'Sposta', 'Togli da “Casa”', '-', 'Scarica', '-', 'Segnala a chi amministra'], 'questo lo può solo guardare');
  await shut();
  click('altro.txt', '.entry-check input');
  click('bando.pdf', '.entry-check input');
  assert.deepEqual(await menuOf('altro.txt'), ['Sposta', 'Classi', 'Scarica', 'Rimetti in Da sistemare', '-', 'Elimina']);
  // Su uno che non è tra gli scelti si parla solo di lui, e la scelta resta.
  assert.ok((await menuOf('mio.txt')).includes('Rinomina'));
  assert.equal(chosen().length, 2);
  await shut();
  press('Fine');

  await visit('#/file/cartelle');
  assert.deepEqual(await menuOf('Casa'), ['Rinomina', 'Classe automatica', 'Sposta', 'Scarica', '-', 'Elimina cartella']);
  press('Sposta', await popup());
  const sheet = await windowed('Sposta “Casa”').catch(() => until('dove spostarla', () => document.querySelector('dialog')));
  assert.ok(read(sheet).includes('Le mie cartelle'));
  // Anche una cartella del riquadro ha il suo menu.
  await (await import('./web-files-desk.ts')).load('dialogs').then(({ closeDialogs }) => closeDialogs());
  await settled();
  byId(`riquadro-${home}`).fire('contextmenu', { clientX: 20, clientY: 90 });
  assert.ok((await menu()).includes('Elimina cartella'));
});

test('un doppio clic su «Scarica» scarica una volta sola', async (t) => {
  const { nass, marco, work } = await studio(t);
  await marco.upload('uno.txt', 'x', { class_ids: [work] });
  await openFiles(t, nass, marco, `#/file/classe/${work}`);
  let count = 0;
  const follow = (event: any) => { if (event.target.tagName === 'A' && event.target.hasAttribute('download')) count++; };
  document.addEventListener('click', follow, { capture: true });
  t.after(() => document.removeEventListener('click', follow));
  click('uno.txt', '.entry-text', { metaKey: true });
  const button = await until('il comando', () => document.querySelectorAll('.selection-commands button').find((one) => /Scarica/.test(`${one.textContent} ${one.getAttribute('aria-label')}`) && !one.disabled));
  for (const detail of [1, 2]) {
    for (const type of ['mousedown', 'mouseup', 'click']) button.fire(type, { detail });
    await until('è partito', () => count > 0 && !button.hasAttribute('aria-busy'));
  }
  await pause(50);
  assert.equal(count, 1);
});

// ---------------------------------------------------------------- Trascinare

test('i file si trascinano su una cartella, una classe, Da sistemare, il cestino: solo dove cambierebbe qualcosa', async (t) => {
  const { nass, anna, marco, work, photos, seen } = await studio(t);
  const home = await folder(marco, 'Casa');
  const bills = await folder(marco, 'Bollette', home);
  const [a, b] = [nass.file(marco.id, 'a.txt', [work], { modifiedAt: ago(1) }), nass.file(marco.id, 'b.txt', [work], { modifiedAt: ago(2) })];
  const shown = nass.file(anna.id, 'bando.pdf', [seen]);
  await move(marco, [a, b, shown], home);
  await openFiles(t, nass, marco, `#/file/cartella/${home}`);
  const spots = { bills: entry('Bollette'), root: byId('riquadro-folder'), work: byId(`riquadro-${work}`), photos: byId(`riquadro-${photos}`), seen: byId(`riquadro-${seen}`), unplaced: byId('riquadro-unplaced'), trash: byId('riquadro-trash'),
    here: document.querySelector('.files-scroll')!, recent: byId('riquadro-recent') };
  const allowed = (one: ReturnType<typeof drag>) => Object.entries(spots).filter(([, spot]) => one.over(spot)).map(([name]) => name);
  const one = drag(entry('a.txt'));
  assert.deepEqual([one.transfer.types, one.transfer.effectAllowed, one.transfer.picture], [['application/x-mind'], 'move', 'a.txt'], 'a un altro programma non dice nulla');
  assert.deepEqual(allowed(one), ['bills', 'root', 'photos', 'unplaced', 'trash'], 'non dove è già, e non in una classe in cui non può aggiungere');
  one.over(spots.bills);
  assert.deepEqual(lit(), [entry('Bollette').textContent]);
  assert.equal(one.drop(spots.recent), false);
  assert.deepEqual(lit(), [], 'finito, nulla resta illuminato');
  const other = drag(entry('bando.pdf'));
  assert.deepEqual(allowed(other), ['bills', 'root', 'unplaced'], 'un file che si può solo guardare si sistema, ma non cambia classe e non si elimina');
  other.drop(spots.recent);
  await pause();
  writes();

  // Due insieme, prendendone uno degli scelti.
  click('a.txt', '.entry-check input');
  click('b.txt', '.entry-check input');
  const both = drag(entry('b.txt'));
  assert.equal(both.transfer.picture, '2 file');
  assert.ok(both.drop(spots.bills));
  await listed('Bollette/', 'bando.pdf');
  await shows('2 file spostati in Bollette');
  assert.equal(key('z', { metaKey: true }), false);
  await listed('Bollette/', 'a.txt', 'b.txt', 'bando.pdf');
  assert.deepEqual(writes().map(({ body }) => [body.op, body.ids.length, body.folder_id]), [['move', 2, bills], ['move', 2, home]]);

  // Su una classe si aggiunge a quelle che ha: prima si legge chi lo vedrà.
  assert.ok(drag(entry('a.txt')).drop(byId(`riquadro-${photos}`)));
  const sheet = await windowed('Classi');
  assert.deepEqual(['Lavoro', 'Foto', 'Diario'].map((name) => control(name, sheet).checked), [true, true, false]);
  press('Salva', sheet);
  await until('la classe in più', () => read(entry('a.txt')).includes('Foto'));
  assert.deepEqual((await marco.ok(200, 'GET', `/files/${a}`)).class_ids.toSorted(), [work, photos].toSorted());
  // Sul cestino prima si chiede.
  drag(entry('b.txt')).drop(byId('riquadro-trash'));
  refuse(await windowed('Eliminare “b.txt”?'));
  await settled();
  // Sul percorso in alto, per farlo salire.
  assert.ok(drag(entry('a.txt')).drop(document.querySelector('.path')!.all('a').at(-1)!));
  await listed('Bollette/', 'b.txt', 'bando.pdf');
  assert.equal((await marco.ok(200, 'GET', `/files/${a}`)).folder_id, null);
  writes();
});

test('le cartelle si trascinano dentro altre, mai dentro sé stesse; restando sopra un ramo si apre', async (t) => {
  const { nass, marco, work } = await studio(t);
  const home = await folder(marco, 'Casa');
  const bills = await folder(marco, 'Bollette', home);
  const year = await folder(marco, '2026', bills);
  const office = await folder(marco, 'Ufficio');
  nass.file(marco.id, 'a.txt', [work]);
  await openFiles(t, nass, marco, '#/file/cartelle');
  assert.deepEqual(names(), ['Casa/', 'Ufficio/', ].concat(names().filter((name) => name === 'a.txt')));
  const one = drag(entry('Casa'));
  const tree = () => pane().slice(pane().indexOf('Le mie cartelle'), pane().indexOf('Cestino'));
  assert.deepEqual(tree(), ['Le mie cartelle', 'Casa', 'Ufficio']);
  assert.deepEqual([one.over(byId(`riquadro-${home}`)), one.over(byId('riquadro-folder')), one.over(byId(`riquadro-${work}`)), one.over(byId('riquadro-unplaced'))], [false, false, false, false]);
  assert.ok(one.over(entry('Ufficio')));
  // Fermandosi sopra il suo stesso ramo si apre: può servire una cartella che sta più dentro, ma non lei dentro di sé. Finché si tiene in mano qualcosa il browser lo ripete di continuo.
  await until('il ramo aperto', () => {
    one.over(byId(`riquadro-${home}`));
    return tree().includes('Bollette');
  });
  assert.equal(one.over(byId(`riquadro-${bills}`)), false);
  assert.ok(one.drop(byId(`riquadro-${office}`)));
  await listed('Ufficio/');
  await toast('Casa');
  const parents = async () => Object.fromEntries((await marco.ok(200, 'GET', '/folders')).items.map(({ id, parent_id: parent }: any) => [id, parent]));
  assert.deepEqual(await parents(), { [home]: office, [bills]: home, [year]: bills, [office]: null });
  // Dal riquadro, fino alla cartella aperta.
  await visit(`#/file/cartella/${office}`);
  press('Apri Ufficio');
  assert.ok(drag(byId(`riquadro-${bills}`)).drop(document.querySelector('.files-scroll')!), 'anche lo sfondo della cartella aperta è un posto');
  await listed('Bollette/', 'Casa/');
  assert.equal((await parents())[bills], office);
  // E nel cestino, che per una cartella vuol dire eliminarla.
  drag(entry('Casa')).drop(byId('riquadro-trash'));
  refuse(await windowed('Eliminare la cartella “Casa”?'));
  await settled();
  writes();
});

test('una cartella tenuta ferma sulla sua riga non si apre; ferma su un\'altra sì', async (t) => {
  const { nass, marco } = await studio(t);
  const [home, office] = [await folder(marco, 'Casa'), await folder(marco, 'Ufficio')];
  await openFiles(t, nass, marco, '#/file/cartelle');
  const one = drag(entry('Casa'));
  /** Finché si tiene in mano qualcosa il browser lo ripete di continuo. */
  const hold = async (target: Element, until: () => boolean): Promise<void> => {
    for (let i = 0; i < 25 && !until(); i++) {
      one.over(target);
      await pause(40);
    }
  };
  await hold(entry('Casa'), () => page.location.hash !== '#/file/cartelle');
  assert.equal(page.location.hash, '#/file/cartelle', 'è solo il punto di partenza');
  await hold(entry('Ufficio'), () => page.location.hash !== '#/file/cartelle');
  await arrived(`#/file/cartella/${office}`);
  entries()[0]?.fire('dragend');
  document.fire('dragend');
  assert.ok(home);
});

// ---------------------------------------------------------------- I file del computer

test('i file del computer lasciati sulla pagina vanno dove li si lascia; nel cestino e dove non si può si legge perché', async (t) => {
  const { nass, marco, work, seen } = await studio(t);
  const home = await folder(marco, 'Casa');
  await openFiles(t, nass, marco, `#/file/cartella/${home}`);
  const hint = () => {
    const found = document.querySelector('.drop-hint')!;
    return found.hidden ? null : found.textContent;
  };
  const over = (target: Element) => {
    const transfer = Object.assign(carrying(fileOf('x.txt')), { dropEffect: '' });
    assert.equal(target.fire('dragover', { dataTransfer: transfer }), false, 'altrimenti il browser aprirebbe il file al posto della pagina');
    return [transfer.dropEffect, hint()];
  };
  assert.deepEqual(over(document.querySelector('.files-scroll')!), ['copy', 'Rilascia per aggiungere in Casa']);
  assert.deepEqual(over(byId(`riquadro-${work}`)), ['copy', 'Rilascia per aggiungere in Lavoro']);
  assert.deepEqual(over(byId('riquadro-recent')), ['copy', 'Rilascia per aggiungere in Le mie cartelle']);
  assert.deepEqual(over(document.querySelector('.side')!), ['copy', 'Rilascia per aggiungere in Casa'], 'fuori dall\'elenco vale la cartella aperta');
  assert.deepEqual(over(byId(`riquadro-${seen}`)), ['none', 'Non puoi mettere file nella classe Bandi.']);
  assert.deepEqual(over(byId('riquadro-trash')), ['none', 'Nel cestino non si aggiunge nulla.']);
  byId('riquadro-trash').fire('drop', { dataTransfer: carrying(fileOf('x.txt')) });
  await toast('Nel cestino non si aggiunge nulla.');
  assert.equal(hint(), null);

  // Lasciati sulla pagina, si apre il foglio con la cartella già scelta.
  document.querySelector('.files-scroll')!.fire('drop', { dataTransfer: carrying(fileOf('foglio.txt'), fileOf('altro.txt')) });
  const sheet = await windowed('Carica');
  await until('i due file, e la cartella', () => ['Aggiungi altri 2 file', '[foglio]', 'Casa'].every((what) => read(sheet).includes(what)));
  assert.equal(document.querySelector('.files-scroll')!.fire('dragover', { dataTransfer: Object.assign(carrying(fileOf('x.txt')), { dropEffect: '' }) }), false);
  assert.equal(hint(), null, 'con una finestra aperta la pagina sotto non prende nulla');
  set(control('Lavoro', sheet), true);
  sheet.querySelector('form')!.fire('submit');
  await listed('altro.txt', 'foglio.txt');
  // Su una classe del riquadro la classe è già quella.
  byId(`riquadro-${work}`).fire('drop', { dataTransfer: carrying(folderOf('Vacanze', fileOf('mare.txt'))) });
  const second = await windowed('Carica');
  assert.equal(control('Lavoro', second).checked, true);
  writes();
});

test('incollare un file lo aggiunge qui; incollare in un campo resta incollare', async (t) => {
  const { nass, marco, photos } = await studio(t);
  const sofia = nass.user('sofia');
  await openFiles(t, nass, marco, `#/file/classe/${photos}`);
  const picture = () => {
    const file = fileOf('image.png', 'x', 'image/png', Date.now());
    return Object.assign(carrying(file), { files: [file] });
  };
  assert.equal(byId('cerca-file').fire('paste', { clipboardData: picture() }), true);
  assert.equal(document.body.fire('paste', { clipboardData: { files: [], items: [] } }), true, 'un testo copiato non riguarda l\'archivio');
  assert.equal(document.querySelector('h1')!.fire('paste', { clipboardData: picture() }), false);
  const sheet = await windowed('Carica');
  assert.equal(control('Foto', sheet).checked, true);
  await openFiles(t, nass, sofia, '#/file');
  document.querySelector('h1')!.fire('paste', { clipboardData: picture() });
  await toast('Chi amministra il server non ti ha ancora dato una classe in cui aggiungere.');
});

// ---------------------------------------------------------------- Le informazioni, uno schermo stretto

test('le informazioni accanto all\'elenco seguono la voce su cui si è, e la volta dopo sono ancora lì', async (t) => {
  const { nass, marco, work } = await studio(t);
  ['a.txt', 'b.txt'].forEach((name, i) => nass.file(marco.id, name, [work], { content: 'x'.repeat(40), modifiedAt: ago(i) }));
  await openFiles(t, nass, marco, `#/file/classe/${work}`);
  const column = document.querySelector('.files-info')!;
  assert.deepEqual([column.hidden, byId('informazioni').getAttribute('aria-pressed')], [true, 'false']);
  byId('informazioni').click();
  assert.deepEqual([column.hidden, byId('informazioni').getAttribute('aria-pressed')], [false, 'true']);
  link('b.txt').focus();
  await until('quelle di b', () => read(column).includes('b.txt'));
  key('ArrowUp');
  await until('quelle di a', () => read(column).includes('a.txt') && !read(column).includes('b.txt'));
  key('a', { metaKey: true });
  await until('di tutti e due', () => read(column).includes('2 file scelti, 80 byte'));
  key('Escape');
  verify();
  await visit('#/file/recenti');
  assert.equal(column.hidden || document.querySelector('.files-info')!.hidden, false);
  await visit('#/file/da-classificare');
  assert.ok(document.querySelector('.files-info')!.hidden && !document.getElementById('informazioni'), 'qui al suo posto ci sono le classi');
  await visit('#/file/recenti');
  press('Chiudi le informazioni');
  assert.deepEqual([document.querySelector('.files-info')!.hidden, document.activeElement.id], [true, 'informazioni']);
});

test('dalle informazioni si sposta un file dopo l\'altro: il fuoco passa a quello di cui si parla adesso', async (t) => {
  const { nass, marco, work } = await studio(t);
  await folder(marco, 'Casa');
  const all = Array.from({ length: 8 }, (_, i) => `File ${i}.txt`);
  all.forEach((name, i) => nass.file(marco.id, name, [work], { modifiedAt: ago(i) }));
  await openFiles(t, nass, marco, '#/file/da-sistemare');
  const column = document.querySelector('.files-info')!;
  if (column.hidden) byId('informazioni').click();
  link('File 5.txt').focus();
  await until('quelle del quinto', () => read(column).includes('File 5.txt'));
  for (const [name, next] of [['File 5.txt', 'File 6.txt'], ['File 6.txt', 'File 7.txt']] as const) {
    const move = control('Sposta', column);
    move.focus();
    move.click();
    const where = await windowed('Sposta il file');
    fill('Casa', true, where);
    press('Sposta qui', where);
    await until(`via ${name}`, () => !names().includes(name));
    await until(`si parla di ${next}`, () => read(column).includes(next));
    await until(`il fuoco su ${next}`, () => focused() === next);
  }
  writes();
});

test('uno schermo stretto: la ricerca in cima, ordine e aspetto nel menu, le informazioni in una finestra, e si arriva a tutto', async (t) => {
  const { nass, marco, work } = await studio(t);
  await folder(marco, 'Casa');
  const files = ['a.txt', 'b.txt'].map((name, i) => nass.file(marco.id, name, [work], { modifiedAt: ago(i) }));
  await move(marco, files, null);
  await openFiles(t, nass, marco);
  page.resize(true);
  await pause();
  const place = () => byId('cerca-file').closest('.files-find, .pane-search')!.className;
  assert.equal(place(), 'files-find', 'il riquadro è chiuso: la ricerca sta nella pagina');
  verify();
  await visit(`#/file/classe/${work}`);
  assert.equal(place(), 'pane-search');
  assert.ok(!byId('ordine').visible || document.getElementById('altro'), 'ci si arriva comunque');
  byId('altro').click();
  const all = await menu();
  assert.deepEqual(all.filter((one) => /Seleziona|Elenco|Griglia|Nome|Dimensione|crescente/i.test(one)), ['Seleziona', 'Elenco', 'Griglia', 'Nome', 'Dimensione', 'Crescente', 'Decrescente']);
  press('Griglia', await popup());
  await until('a riquadri', () => document.querySelector('.file-cards'));
  await settled();
  control('Azioni per a.txt').click();
  press('Informazioni', await popup());
  const sheet = await windowed('Informazioni').catch(() => until('le informazioni', () => document.querySelector('dialog')));
  assert.ok(read(sheet).includes('a.txt'));
  press('Chiudi', sheet);
  await settled();
  // Da un'altra schermata la barra di ricerca è a un tasto.
  key('/');
  await arrived('#/file/cerca');
  assert.deepEqual([document.activeElement.id, place()], ['cerca-file', 'files-find']);
  await hides('a.txt');
  verify();
  assert.equal(title(), 'Cerca');
  assert.ok(text().includes('Cerca in una classe'));
  assert.deepEqual(commands(), []);
  expected.clear();
});
