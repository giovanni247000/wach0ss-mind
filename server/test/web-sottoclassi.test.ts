import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { startNass, type Client, type Nass } from './help.ts';
import { check, control, fill, key, page, pause, press, read, until, type Element } from './web-dom.ts';
import { byId, calls, expected, go, hides, openWeb, shows, text, toast, writes } from './web-real.ts';
import { carrying, fileOf, openDesk as openUploads, sendGiven, windowed, type Desk } from './web-uploads-desk.ts';
import { openDesk } from './web-viewer-desk.ts';

// Le sottoclassi dal browser: chi amministra le crea, chi carica deve sceglierne una, una cartella le può avere già. Il server è vero.

const { document } = page;

/** Fatture è divisa in due, Lavoro no; Marco le usa tutte e due. */
async function studio(t: TestContext) {
  const nass = await startNass(t);
  const [anna, marco] = [nass.user('anna', { role: 'admin' }), nass.user('marco')];
  const [bills, work] = [nass.klass('files', 'Fatture', { [marco.id]: 'vaoo' }), nass.klass('files', 'Lavoro', { [marco.id]: 'vaoo' })];
  const divided = await anna.ok(200, 'PATCH', `/admin/classes/${bills}`, { subclasses: { items: [{ name: 'Fornitori' }, { name: 'Utenze' }] } });
  const [suppliers, utilities] = divided.subclasses.map(({ id }: { id: string }) => id) as [string, string];
  return { nass, anna, marco, bills, work, suppliers, utilities };
}
const classed = async (client: Client) => (await client.ok(200, 'GET', '/files?sort=name')).items.map((file: any) => [file.name, file.class_ids, file.subclass_ids]);
const reason = () => byId('carica-motivo').textContent;
const arrived = (nass: Nass, count: number) => until(`${count} file nell'archivio`, () => nass.ctx.db.get('SELECT count(*) AS n FROM files')!['n'] === count);
async function sheetWith(desk: Desk, to: object, name: string): Promise<Element> {
  desk.uploads.receive(carrying(fileOf(name)), { folderId: null, ...to });
  const sheet = await windowed();
  await until('il foglio è pronto', () => !/Leggo|Preparo/.test(read(sheet)));
  return sheet;
}
const picked = (sheet: Element) => sheet.all('.class-option, .division label').filter((option) => option.querySelector('input')!.checked).map((option) => option.textContent);

test('chi amministra divide una classe: aggiunge, rinomina, riordina, elimina', async (t) => {
  const nass = await startNass(t);
  const anna = nass.user('anna', { role: 'admin' });
  const saved = async () => (await anna.ok(200, 'GET', '/bootstrap')).classes[0];
  const names = async () => (await saved()).subclasses.map(({ name }: any) => name);
  await openWeb(t, nass, anna, '#/classi/nuova?area=files');
  await until('il modulo', () => text().includes('Sottoclassi'));
  fill('Nome', 'Fatture');
  press('Aggiungi una sottoclasse');
  assert.equal(document.activeElement.id, 'sottoclasse-0');
  fill('Sottoclasse 1', 'Fornitori');
  key('Enter');
  assert.equal(document.activeElement.id, 'sottoclasse-1');
  fill('Sottoclasse 2', ' fornitori ');
  press('Crea classe');
  assert.ok(text().includes('Due sottoclassi hanno lo stesso nome.'));
  assert.deepEqual(writes(), []);
  fill('Sottoclasse 2', 'Utenze');
  // Una riga lasciata vuota non conta, e non se ne apre un'altra.
  press('Aggiungi una sottoclasse');
  press('Aggiungi una sottoclasse');
  assert.equal(document.body.all('.part-line').length, 3);
  check();
  press('Crea classe');
  await until('creata', () => page.location.hash === '#/classi');
  assert.deepEqual(await names(), ['Fornitori', 'Utenze']);
  await shows('Utenze');

  const { id, subclasses: [suppliers] } = await saved();
  await anna.upload('luce.pdf', 'x', { class_ids: [id], subclass_ids: [suppliers.id] });
  await go(`#/classi/${id}`);
  await until('i file di ognuna', () => document.body.all('.part-line')[0]?.textContent.includes('1 file'));
  fill('Sottoclasse 2', 'Utenze e affitto');
  byId('sposta-sottoclasse-1').focus();
  key('ArrowUp');
  await shows('1 modifica non salvata');
  press('Aggiungi una sottoclasse');
  fill('Sottoclasse 3', 'Tasse');
  press('Salva');
  await until('salvata', () => text().includes('Tasse') && !text().includes('non salvat'));
  assert.deepEqual(await names(), ['Utenze e affitto', 'Fornitori', 'Tasse']);

  // Eliminarne una con dei file si chiede; i file restano nella classe.
  await until('riletta', () => document.body.all('.part-line')[1]?.textContent.includes('1 file'));
  // Se intanto arriva una novità, la pagina non cambia sotto a chi sta per scrivere una riga o rispondere a una domanda.
  const news = async (description: string) => {
    await anna.ok(200, 'PATCH', `/admin/classes/${id}`, { description });
    await pause(700);
  };
  press('Aggiungi una sottoclasse');
  await news('Di casa');
  assert.equal(document.activeElement.id, 'sottoclasse-3');
  press('Elimina questa sottoclasse');
  const asked = async () => {
    press('Elimina Fornitori');
    const question = await windowed('Eliminare la sottoclasse “Fornitori”?');
    assert.ok(read(question).includes('Quando salvi, 1 file resta nella classe senza sottoclasse.'));
    return question;
  };
  const refused = await asked();
  await news('Di tutti');
  press('Annulla', refused);
  // Chi rinuncia vede la novità appena la finestra si chiude.
  await until('la novità', () => control('Descrizione').value === 'Di tutti');
  const accepted = await asked();
  await news('Dello studio');
  press('Elimina', accepted);
  await until('tolta', () => document.body.all('.part-line').length === 2);
  press('Elimina Tasse');
  await until('tolta senza chiedere', () => document.body.all('.part-line').length === 1);
  writes();
  press('Salva');
  await until('salvata', () => !text().includes('non salvat'));
  assert.deepEqual([await names(), await classed(anna)], [['Utenze e affitto'], [['luce.pdf', [id], []]]]);
});

test('caricando non c\'è niente di già scelto, e di una classe divisa serve anche la sottoclasse', async (t) => {
  const { nass, marco, bills, work, suppliers } = await studio(t);
  const desk = await openUploads(t, nass, marco);
  const sheet = await sheetWith(desk, {}, 'a.txt');
  assert.deepEqual([picked(sheet), reason()], [[], 'Scegli almeno una classe: decide chi vede ciò che carichi.']);
  assert.ok(!read(sheet).includes('Fornitori'), 'le sottoclassi si vedono solo dopo aver scelto la classe');
  fill('Fatture', true, sheet);
  assert.equal(reason(), 'Scegli una sottoclasse di “Fatture”.');
  press('Carica 1 file', sheet);
  assert.equal(document.activeElement.id, `c-class_ids-${suppliers}`);
  assert.deepEqual(writes(), []);
  fill('Utenze', true, sheet);
  fill('Lavoro', true, sheet);
  assert.ok(read(sheet).includes('Fatture è la classe principale: dà il colore al file.'));
  // Tolta la classe se ne va anche la sua sottoclasse: rimettendola si sceglie di nuovo.
  fill('Fatture', false, sheet);
  assert.deepEqual([picked(sheet), reason()], [['Lavoro'], '']);
  fill('Fatture', true, sheet);
  assert.equal(reason(), 'Scegli una sottoclasse di “Fatture”.');
  fill('Fornitori', true, sheet);
  check();
  // Le ha scelte una persona: non si chiede altro.
  press('Carica 1 file', sheet);
  await arrived(nass, 1);
  assert.deepEqual(await classed(marco), [['a.txt', [work, bills], [suppliers]]]);
});

test('una cartella con classe e sottoclasse: caricandoci si trovano già messe, e si chiede se sono giuste', async (t) => {
  const { nass, marco, bills, suppliers, utilities } = await studio(t);
  const folder = (await marco.ok(201, 'POST', '/folders', { name: 'Bollette' })).id;
  // Prima si assegnano alla cartella.
  const archive = await openDesk(t, nass, marco);
  await archive.reload();
  const editing = archive.actions.editFolder(archive.folders[0], 'classes');
  const box = await windowed('Classe automatica');
  fill('Fatture', true, box);
  assert.ok(read(box).includes('Senza una sottoclasse di “Fatture” la sceglierai a ogni caricamento.'));
  fill('Utenze', true, box);
  assert.ok(!read(box).includes('Senza una sottoclasse'));
  press('Salva', box);
  await editing;
  const [{ default_class_ids: classIds, default_subclass_ids: partIds }] = (await marco.ok(200, 'GET', '/folders')).items;
  assert.deepEqual([classIds, partIds], [[bills], [utilities]]);

  const desk = await openUploads(t, nass, marco);
  let sheet = await sheetWith(desk, { folderId: folder }, 'luce.txt');
  await until('le classi della cartella', () => picked(sheet).length === 2);
  assert.deepEqual([picked(sheet), reason()], [['Fatture', 'Utenze'], '']);
  writes();
  press('Carica 1 file', sheet);
  const question = await windowed('La classe è giusta?');
  for (const words of ['Fatture › Utenze', 'È quella della cartella “Bollette”.']) assert.ok(read(question).includes(words), read(question));
  check();
  press('Annulla', question);
  await windowed();
  assert.deepEqual(writes(), [], 'chi dice di no non carica niente');
  await sendGiven('Carica 1 file', sheet);
  await arrived(nass, 1);

  // Chi la cambia ha già scelto.
  sheet = await sheetWith(desk, { folderId: folder }, 'viti.txt');
  await until('le classi della cartella', () => picked(sheet).length === 2);
  fill('Utenze', false, sheet);
  fill('Fornitori', true, sheet);
  press('Carica 1 file', sheet);
  await arrived(nass, 2);
  assert.deepEqual(await classed(marco), [['luce.txt', [bills], [utilities]], ['viti.txt', [bills], [suppliers]]]);
});

test('in una classe si leggono le sottoclassi, e si guarda una sola di loro', async (t) => {
  const { nass, marco, bills, suppliers, utilities } = await studio(t);
  await marco.upload('viti.txt', 'x', { class_ids: [bills], subclass_ids: [suppliers] });
  await marco.upload('luce.txt', 'y', { class_ids: [bills], subclass_ids: [utilities] });
  await marco.upload('di prima.txt', 'z', { class_ids: [bills] });
  await openWeb(t, nass, marco, `#/file/classe/${bills}`);
  await shows('di prima.txt');
  check();
  const only = async (choice: string, there: string, away: string[]) => {
    byId('filtro-sottoclasse').click();
    press(choice);
    await shows(there);
    for (const name of away) await hides(name);
  };
  await only('Fornitori', 'viti.txt', ['luce.txt', 'di prima.txt']);
  assert.ok(page.location.hash.endsWith(`?sottoclasse=${suppliers}`));
  await only('Senza sottoclasse', 'di prima.txt', ['luce.txt', 'viti.txt']);
  await only('Tutte le sottoclassi', 'luce.txt', []);
  // Quelle che non esistono più si tolgono dall'indirizzo.
  page.location.hash = `#/file/classe/${bills}?sottoclasse=via`;
  await until('l\'indirizzo ripulito', () => page.location.hash === `#/file/classe/${bills}`);
  await shows('luce.txt');
  await shows('viti.txt');
});

test('le sottoclassi di più file insieme, e «Annulla» che le rimette', async (t) => {
  const { nass, marco, bills, work, suppliers, utilities } = await studio(t);
  await marco.upload('a.txt', 'x', { class_ids: [bills], subclass_ids: [suppliers] });
  await marco.upload('b.txt', 'y', { class_ids: [bills] });
  await marco.upload('c.txt', 'z', { class_ids: [work] });
  const desk = await openDesk(t, nass, marco);
  await desk.reload();
  const before = await classed(marco);
  writes();
  const done = desk.actions.classify(['a.txt', 'b.txt', 'c.txt'].map((name) => desk.item(name)));
  const box = await windowed('Classi');
  control('Fatture', box).fire('change');
  assert.ok(read(box).includes('Scegli una sottoclasse di “Fatture”.'), 'a c.txt mancherebbe');
  fill('Utenze', true, box);
  assert.ok(!read(box).includes('Scegli una sottoclasse'));
  check();
  press('Salva', box);
  await done;
  assert.deepEqual(await classed(marco), [['a.txt', [bills], [suppliers, utilities]], ['b.txt', [bills], [utilities]], ['c.txt', [work, bills], [utilities]]]);
  writes();
  const from = calls.length;
  press('Annulla', byId('messaggi'));
  await until('rimesse', () => calls.slice(from).filter(({ path, status }) => path === '/files/batch' && status === 200).length >= 4);
  assert.deepEqual(await classed(marco), before);

  // Chi la sottoclasse non l'aveva può tenere il file così, e cambiargli il resto.
  await desk.reload();
  const one = desk.actions.classify([desk.item('b.txt')]);
  const alone = await windowed('Classi');
  fill('Lavoro', true, alone);
  assert.ok(!read(alone).includes('Scegli una sottoclasse'));
  press('Salva', alone);
  await one;
  await toast('Classi aggiornate');
  assert.deepEqual((await classed(marco))[1], ['b.txt', [bills, work], []]);
  assert.equal(expected.size, 0);
});
