import assert from 'node:assert/strict';
import { File } from 'node:buffer';
import { test, type TestContext } from 'node:test';
import { sendText } from './file-help.ts';
import { startNass, type Client, type Nass } from './help.ts';
import { noise, onDisk, stored } from './upload-help.ts';
import { check, control, dialog, fill, key, page, pause, press, read, set, until, type Element } from './web-dom.ts';
import { byId, expected, go, network, openWeb, shows, text, toast, writes } from './web-real.ts';
import { carrying, choose, fileOf, folderOf, hurry, LATE, openDesk, sendGiven, settled, unreadable, windowed, type Desk } from './web-uploads-desk.ts';

// Caricare dal computer come lo fa una persona: il foglio «Carica», la capsula e il riquadro, «Carica una nuova versione». Il server è vero.

const { document } = page;
const MB = 2 ** 20;

interface Studio {
  nass: Nass;
  anna: Client;
  marco: Client;
  /** Le classi di Marco: due in cui può aggiungere, una che può solo guardare, una personale. */
  work: string;
  home: string;
  seen: string;
  own: string;
}
async function studio(t: TestContext): Promise<Studio> {
  const nass = await startNass(t);
  const [anna, marco] = [nass.user('anna', { role: 'admin' }), nass.user('marco')];
  return {
    nass, anna, marco, work: nass.klass('files', 'Lavoro', { [marco.id]: 'vaoo' }), home: nass.klass('files', 'Casa', { [marco.id]: 'vaoo' }), seen: nass.klass('files', 'Bandi', { [marco.id]: 'v---' }),
    own: nass.klass('files', 'Diario', { [marco.id]: 'vaoo' }, { scope: 'personal' }),
  };
}
const list = async (client: Client) => (await client.ok(200, 'GET', '/files?sort=name&limit=200')).items as any[];
const named = async (client: Client) => (await list(client)).map(({ name }) => name);
const folder = async (client: Client, name: string, more = {}) => (await client.ok(201, 'POST', '/folders', { name, ...more })).id as string;
/** Aspetta che nell'archivio ci siano tanti file. */
const arrived = (nass: Nass, count: number) => until(`${count} file nell'archivio`, () => nass.ctx.db.get('SELECT count(*) AS n FROM files')!['n'] === count);

/** Porta dei file nel foglio, e aspetta che siano pronti. */
async function sheetWith(desk: Desk, to: object, ...files: (File | ReturnType<typeof folderOf>)[]): Promise<Element> {
  desk.uploads.receive(carrying(...files), { folderId: null, ...to });
  const sheet = await windowed();
  await ready(sheet);
  return sheet;
}
const ready = (sheet: Element) => until('il foglio è pronto', () => !/Leggo|Preparo/.test(read(sheet)) && sheet);
const reason = () => byId('carica-motivo').textContent;
const go_ = (sheet: Element) => sheet.querySelector('.primary')!;
const isOff = (sheet: Element) => go_(sheet).getAttribute('aria-disabled') === 'true';
const chosen = (sheet: Element) => sheet.all('.class-option').filter((option) => option.querySelector('input')!.checked).map((option) => option.textContent);
const rows = (sheet: Element) => sheet.all('.upload-draft');
/** Ferma i pezzi finché non lo si dice: così si guarda ciò che succede a metà. */
function holding(from = 0): () => void {
  const hold = Promise.withResolvers<void>();
  network.intercept = (method, path, { headers, signal }: any) => (method !== 'PATCH' || !path.startsWith('/uploads') || Number(headers['Upload-Offset']) < from ? undefined
    : Promise.race([hold.promise, new Promise<void>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))]));
  return () => {
    network.intercept = null;
    hold.resolve();
  };
}

// ---------------------------------------------------------------- Il foglio «Carica»

test('si scelgono i file, si dà una classe, e arrivano dove si è detto', async (t) => {
  const { nass, marco, work, home } = await studio(t);
  const desk = await openDesk(t, nass, marco);
  const folderId = await folder(marco, 'Bollette');
  desk.uploads.pick({ folderId });
  choose(fileOf('Bolletta luce.pdf', 'x'.repeat(2400), 'application/pdf'), fileOf('foto.png', 'y', 'image/png'));
  const sheet = await windowed();
  await ready(sheet);
  await until('la cartella si legge', () => read(sheet).includes('Bollette'));
  check();
  assert.ok(read(sheet).includes('2 file, 2,4 kB'), read(sheet));
  assert.ok(read(sheet).includes('PDF · 2,4 kB'));
  assert.deepEqual([chosen(sheet), isOff(sheet), reason()], [[], true, 'Scegli almeno una classe: decide chi vede ciò che carichi.']);
  // Il pulsante spento porta a ciò che manca, e non parte nulla.
  press('Carica 2 file', sheet);
  assert.equal(document.activeElement.id, `c-class_ids-${work}`);
  assert.deepEqual(writes(), []);
  fill('Casa', true, sheet);
  fill('Lavoro', true, sheet);
  assert.ok(read(sheet).includes('Casa è la classe principale: dà il colore al file.'));
  assert.ok(read(sheet).includes('La cartella vale solo per te: agli altri arriva in Da sistemare.'));
  assert.deepEqual([isOff(sheet), reason()], [false, '']);
  press('Carica 2 file', sheet);
  await pause(0);
  sheet.querySelector('form')!.fire('submit');
  await settled();
  await arrived(nass, 2);
  assert.equal(writes().filter(({ method }) => method === 'POST').length, 2, 'con un doppio clic non partono due volte');
  assert.deepEqual((await list(marco)).map((file) => [file.name, file.class_ids, file.folder_id, file.modified_at]), [['Bolletta luce.pdf', [home, work], folderId, LATE], ['foto.png', [home, work], folderId, LATE]]);
  await shows('2 file caricati');
  check();
  // Neanche la volta dopo si propone qualcosa.
  assert.deepEqual(chosen(await sheetWith(desk, {}, fileOf('altro.txt'))), []);
  press('Annulla');
  await settled();
  assert.equal(desk.uploads.active(), 0);
});

test('una classe personale con una condivisa: si legge che il file resta privato', async (t) => {
  const { nass, marco, work, own } = await studio(t);
  const desk = await openDesk(t, nass, marco);
  const sheet = await sheetWith(desk, { classIds: [work] }, fileOf('diario.txt'));
  assert.deepEqual(chosen(sheet), ['Lavoro'], 'quella della pagina da cui si parte');
  fill('Diario', true, sheet);
  for (const words of ['Lavoro è la classe principale: dà il colore al file.', 'Diario: la vedi tu e chi amministra il server.', 'Con una classe personale il file resta privato, anche se ne ha altre.', 'La cartella vale solo per te.']) assert.ok(read(sheet).includes(words), words);
  assert.ok(!read(sheet).includes('agli altri arriva'));
  press('Carica 1 file', sheet);
  await arrived(nass, 1);
  assert.deepEqual((await list(marco))[0].class_ids, [work, own]);
});

test('una classe si può perdere mentre si sceglie: allora non ne resta nessuna, neanche le altre', async (t) => {
  const { nass, marco, work, home, own } = await studio(t);
  const desk = await openDesk(t, nass, marco);
  const [mixed, good] = [await folder(marco, 'Miste', { default_class_ids: [own, work] }), await folder(marco, 'Buone', { default_class_ids: [home] })];
  const sheet = await sheetWith(desk, {}, fileOf('a.txt'));
  fill('Diario', true, sheet);
  fill('Lavoro', true, sheet);
  nass.grant(marco.id, own, 'v---');
  await desk.rights();
  assert.deepEqual([chosen(sheet), isOff(sheet)], [[], true]);
  assert.ok(read(sheet).includes('Una delle classi che avevi scelto non si può più usare: scegli di nuovo.'));
  assert.ok(!sheet.all('.class-option').some((option) => option.textContent === 'Diario'));
  check();
  fill('Casa', true, sheet);
  assert.ok(!read(sheet).includes('non si può più usare'));
  press('Annulla', sheet);
  await settled();

  // Una cartella con classi automatiche, di cui una non si può usare: nessuna proposta, neanche a metà.
  const again = await sheetWith(desk, { folderId: mixed }, fileOf('a.txt'));
  await until('la cartella si legge', () => read(again).includes('Miste'));
  assert.deepEqual(chosen(again), []);
  // Cambiando cartella si rifà la proposta; se le classi le ha scelte una persona, non più.
  const move = async (name: string) => {
    byId('carica-cartella').click();
    const picker = await windowed('Cartella');
    fill(name, true, picker);
    press('Scegli questa cartella', picker);
    await until(name, () => byId('carica-cartella').textContent.includes(name));
  };
  await move('Buone');
  assert.deepEqual(chosen(again), ['Casa']);
  fill('Casa', false, again);
  fill('Lavoro', true, again);
  await move('Miste');
  await move('Buone');
  assert.deepEqual(chosen(again), ['Lavoro']);
  // La cartella viene eliminata: si torna alla radice.
  await marco.ok(204, 'DELETE', `/folders/${good}`);
  desk.signal('folders');
  await until('la radice', () => byId('carica-cartella').textContent.includes('Le mie cartelle'));
  press('Carica 1 file', again);
  await arrived(nass, 1);
  assert.deepEqual((await list(marco)).map((file) => [file.placed, file.folder_id]), [[true, null]]);
});

test('chi non può aggiungere legge perché, e non gli si chiede nulla', async (t) => {
  const { nass, anna, marco, seen } = await studio(t);
  const sofia = nass.user('sofia');
  await t.test('nessuna classe', async (t) => {
    const desk = await openDesk(t, nass, sofia);
    desk.uploads.pick({ folderId: null });
    assert.equal(document.getElementById('scelta-file'), null);
    assert.ok(read(await windowed()).includes('Chi amministra il server non ti ha ancora dato una classe in cui aggiungere.'));
    check();
    press('Chiudi');
    await settled();
    desk.uploads.receive(carrying(fileOf('a.txt')), { folderId: null });
    await windowed();
  });
  await t.test('una classe che si può solo guardare', async (t) => {
    const desk = await openDesk(t, nass, marco);
    desk.uploads.receive(carrying(fileOf('a.txt')), { folderId: null, classIds: [seen] });
    await toast('Non puoi mettere file nella classe Bandi.');
    assert.equal(dialog(), null);
    // Un testo trascinato non è un file.
    desk.uploads.receive({ types: ['text/plain'], items: [{ kind: 'string', getAsFile: () => null }], files: [] }, { folderId: null });
    assert.equal(dialog(), null);
  });
  await t.test('chi amministra, senza ancora nessuna classe', async (t) => {
    const empty = await startNass(t);
    const desk = await openDesk(t, empty, empty.user('anna', { role: 'admin' }));
    desk.uploads.pick({ folderId: null });
    const why = await windowed();
    assert.ok(read(why).includes('Prima di aggiungere file crea una classe, in Amministrazione.'));
    assert.equal(control('Amministrazione', why).getAttribute('href'), '#/classi/nuova');
  });
  await t.test('chi amministra può tutto', async (t) => {
    const sheet = await sheetWith(await openDesk(t, nass, anna), { classIds: [seen] }, fileOf('a.txt'));
    assert.deepEqual([chosen(sheet), sheet.all('.class-option').length], [['Bandi'], 4]);
  });
});

test('il nome previsto dal modello è quello che dà il server, anche per un file delle 23:30', async (t) => {
  const { nass, marco } = await studio(t);
  const desk = await openDesk(t, nass, marco);
  const names = ['Bolletta.pdf', 'senza estensione', '{data} {nome}.txt', `${'lungo '.repeat(40)}.tar.gz`, 'Perché no 🏝️.jpeg'];
  for (const [i, template] of ['{data} {nome}', '{classe}/{utente} {anno}-{mese} {nome} {altro}', '..{nome}..', '{data}'].entries()) {
    const id = nass.klass('files', `Classe ${i}`, { [marco.id]: 'vaoo' }, { template });
    await desk.rights();
    for (const name of template === '{data}' ? names.slice(0, 1) : names) {
      const sheet = await sheetWith(desk, { classIds: [id] }, fileOf(name));
      // Se non c'è scritto altro, il nome è quello che si legge nel campo.
      const said = /Verrà salvato come “(.+)”/.exec(read(rows(sheet)[0]!))?.[1] ?? rows(sheet)[0]!.querySelector('input')!.value + (/\.\w+$/.exec(name)?.[0] ?? '');
      await sendGiven('Carica 1 file', sheet);
      await settled();
      await until('arrivato', () => desk.uploads.active() === 0);
      const file = nass.ctx.db.get<{ name: string }>('SELECT name FROM files ORDER BY created_at DESC, id DESC LIMIT 1')!;
      assert.equal(said, file.name, `${template} per ${name}`);
    }
  }
  assert.ok((await named(marco)).includes('2027-01-31 Bolletta.pdf'));
});

test('i nomi: l\'estensione non si perde e non raddoppia, i doppi si distinguono, senza nome non si parte', async (t) => {
  const { nass, marco, work } = await studio(t);
  const desk = await openDesk(t, nass, marco);
  const sheet = await sheetWith(desk, { classIds: [work] }, fileOf('a.pdf'), fileOf('A.PDF'), fileOf('c.txt'), fileOf('d.txt'));
  const field = (at: number) => rows(sheet)[at]!.querySelector('input')!;
  const note = (at: number) => rows(sheet)[at]!.querySelector('.hint')!.textContent;
  assert.deepEqual([field(0).value, note(0), note(1)], ['a', 'PDF · 18 byte', 'Verrà salvato come “A (2).PDF”']);
  set(field(0), 'b.pdf');
  set(field(1), ' .bilancio/2026. ');
  assert.deepEqual([note(0), note(1)], ['Verrà salvato come “b.pdf”', 'Verrà salvato come “bilancio-2026.PDF”']);
  set(field(3), ' .. ');
  assert.deepEqual([isOff(sheet), reason()], [true, 'Dai un nome a ogni file.']);
  press('Carica 4 file', sheet);
  assert.equal(document.activeElement, field(3));
  press('Togli d.txt', sheet);
  await sendGiven('Carica 3 file', sheet);
  await arrived(nass, 3);
  assert.deepEqual(await named(marco), ['b.pdf', 'bilancio-2026.PDF', 'c.txt']);
});

test('un nome fatto per ingannare si legge com\'è, dopo la pulizia', async (t) => {
  const { nass, marco, work } = await studio(t);
  const desk = await openDesk(t, nass, marco);
  const evil = '<img src=x onerror=alert(1)>';
  const sheet = await sheetWith(desk, { classIds: [work] }, fileOf(`${evil}.txt`), fileOf('fattura\u202efdp.exe'));
  assert.equal(sheet.all('img').length, 0);
  assert.deepEqual(sheet.all('input[type=text]').map(({ value }) => value), [evil, 'fatturafdp']);
  await sendGiven('Carica 2 file', sheet);
  await arrived(nass, 2);
  await shows('2 file caricati');
  byId('caricamenti-apri').click();
  assert.ok(read(byId('caricamenti')).includes(`${evil}.txt`));
  assert.deepEqual([desk.place.all('img').length, await named(marco)], [0, [`${evil}.txt`, 'fatturafdp.exe'].sort()]);
});

test('una cartella: si rifà uguale nell\'archivio, e la volta dopo si riusa', async (t) => {
  const { nass, marco, work } = await studio(t);
  const desk = await openDesk(t, nass, marco);
  const inside = await folder(marco, 'Foto');
  const tree = () => folderOf('Vacanze', fileOf('elenco.txt'), fileOf('.DS_Store'), folderOf('Mare', fileOf('1.jpg'), fileOf('2.jpg')), folderOf('Città è bella 🏝️', fileOf('1.jpg')), folderOf('Progetto.logicx', fileOf('x')), folderOf('Vuota'));
  const bring = async (count: number) => {
    const sheet = await sheetWith(desk, { folderId: inside, classIds: [work] }, tree());
    check();
    for (const words of ['4 file, ', 'JPG · 18 byte · Vacanze/Mare', 'Qui dentro ritrovi le stesse cartelle del computer: Vacanze e altre 2.', 'Non aggiunti', 'Progetto.logicx È una cartella: comprimila e scegli il file .zip.', '.DS_Store File nascosti o di sistema: servono solo al computer.']) {
      assert.ok(read(sheet).includes(words), `${words}\n${read(sheet)}`);
    }
    press('Nascondi', sheet);
    assert.ok(!read(sheet).includes('Non aggiunti'));
    writes();
    await sendGiven('Carica 4 file', sheet);
    await arrived(nass, count);
    return writes().filter(({ path }) => path === '/folders').map(({ body }) => body.name);
  };
  assert.deepEqual(await bring(4), ['Vacanze', 'Città è bella 🏝️', 'Mare']);
  await until('finito', () => desk.uploads.active() === 0);
  assert.deepEqual(await bring(8), []);
  const folders = (await marco.ok(200, 'GET', '/folders')).items as any[];
  const path = (id: string): string => {
    const one = folders.find((folder) => folder.id === id);
    return one ? `${one.parent_id ? `${path(one.parent_id)}/` : ''}${one.name}` : '';
  };
  assert.deepEqual([...new Set((await list(marco)).map((file) => `${path(file.folder_id)}/${file.name}`))].sort(), ['Foto/Vacanze/Città è bella 🏝️/1.jpg', 'Foto/Vacanze/Mare/1.jpg', 'Foto/Vacanze/Mare/2.jpg', 'Foto/Vacanze/elenco.txt']);
  assert.equal(folders.length, 4);
});

test('se le cartelle non si riescono a creare si legge perché, e riprovando non ne nascono di doppie', async (t) => {
  const { nass, marco, work } = await studio(t);
  const desk = await openDesk(t, nass, marco);
  const sheet = await sheetWith(desk, { classIds: [work] }, folderOf('A', folderOf('B', fileOf('1.txt'))));
  network.intercept = (method, path, { body }) => {
    if (method === 'POST' && path === '/folders' && String(body).includes('"B"')) throw new TypeError('rete');
  };
  await sendGiven('Carica 1 file', sheet);
  await until('il motivo', () => read(sheet).includes('Il server non risponde.'));
  assert.deepEqual([desk.uploads.active(), isOff(sheet)], [1, false]);
  network.intercept = null;
  press('Carica 1 file', sheet);
  await arrived(nass, 1);
  assert.deepEqual((await marco.ok(200, 'GET', '/folders')).items.map(({ name }: any) => name).sort(), ['A', 'B']);
});

test('tanti file: se ne vedono quattro, poi tutti; nel riquadro cento per volta', async (t) => {
  const { nass, marco, work } = await studio(t);
  const desk = await openDesk(t, nass, marco);
  const sheet = await sheetWith(desk, { classIds: [work] }, ...Array.from({ length: 300 }, (_, i) => fileOf(`${String(i).padStart(3, '0')}.txt`, 'x')));
  assert.equal(rows(sheet).length, 4);
  press('Mostra 200 file su 300', sheet);
  assert.deepEqual([rows(sheet).length, document.activeElement], [200, rows(sheet)[4]!.querySelector('input')]);
  press('Mostra tutti i 300 file', sheet);
  assert.equal(rows(sheet).length, 300);
  check();
  press('Togli 299.txt', sheet);
  assert.equal(document.activeElement.getAttribute('aria-label'), 'Togli 298.txt', 'chi toglie l\'ultimo passa a quello prima');
  const release = holding();
  await sendGiven('Carica 299 file', sheet);
  await settled();
  await shows('Carico 299 file');
  byId('caricamenti-apri').click();
  assert.deepEqual([byId('caricamenti').all('.upload-job').length, read(byId('caricamenti')).includes('E altri 197.')], [102, true]);
  check();
  press('Rinuncia a tutti', byId('caricamenti'));
  press('Rinuncia', await windowed('Rinunciare a 299 file?'));
  release();
  await until('non resta nulla', () => desk.place.hidden && !onDisk(nass).parts.length);
});

test('lo spazio che non basta si dice prima, ma non impedisce di provare', async (t) => {
  const { nass, marco, work } = await studio(t);
  nass.ctx.db.run('UPDATE users SET quota_bytes = 5000 WHERE id = ?', marco.id);
  const desk = await openDesk(t, nass, marco);
  const sheet = await sheetWith(desk, { classIds: [work] }, fileOf('grande.bin', noise(4000)), fileOf('medio.bin', noise(2000)));
  assert.ok(read(sheet).includes('Non c\'è abbastanza spazio: ti restano 5 kB e ne servono 6 kB.'), read(sheet));
  assert.equal(isOff(sheet), false);
  press('Togli medio.bin', sheet);
  assert.ok(!read(sheet).includes('abbastanza spazio'));
  await sendGiven('Carica 1 file', sheet);
  await arrived(nass, 1);
  // Quanto ne resta lo si chiede ogni volta che si apre il foglio.
  const again = await sheetWith(desk, { classIds: [work] }, fileOf('medio.bin', noise(2000)));
  await until('lo spazio di adesso', () => read(again).includes('ti restano 1 kB e ne servono 2 kB.'));
  expected.add('POST /uploads 413');
  await sendGiven('Carica 1 file', again);
  await shows('Un file non caricato');
});

test('ciò che non si legge resta fuori, e si dice; il foglio vuoto chiede che cosa caricare', async (t) => {
  const { nass, marco } = await studio(t);
  const desk = await openDesk(t, nass, marco);
  const sheet = await sheetWith(desk, {}, unreadable('chiavetta.txt'));
  await until('il motivo', () => read(sheet).includes('chiavetta.txt Non si riesce a leggere.'));
  for (const words of ['Che cosa vuoi caricare?', 'Scegli i file', 'Una cartella intera', 'Scegli che cosa caricare.']) assert.ok(read(sheet).includes(words), words);
  assert.ok(!read(sheet).includes('Classi'));
  check();
  press('Carica', sheet);
  assert.equal(document.activeElement.textContent, 'Scegli i file');
  press('Una cartella intera', sheet);
  const input = byId('scelta-file') as any;
  assert.deepEqual([input.webkitdirectory, input.closest('dialog')], [true, sheet]);
  choose(fileOf('a.txt'));
  await until('c\'è', () => rows(sheet).length === 1);
});

test('«Carica» premuto nell\'istante in cui un file risulta illeggibile: nessuno prende il nome di un altro', async (t) => {
  const { nass, marco } = await studio(t);
  const desk = await openDesk(t, nass, marco);
  const late = Promise.withResolvers<never>();
  desk.uploads.receive(carrying(Object.assign(fileOf('a chiuso.docx'), { slice: () => ({ arrayBuffer: () => late.promise }) }), fileOf('b.txt'), fileOf('c.txt')), { folderId: null });
  const sheet = await windowed();
  fill('Lavoro', true, sheet);
  await until('resta solo quello', () => reason() === 'Preparo 3 di 3');
  late.reject(new Error('NotReadableError'));
  // Il disegno segue di sessanta millesimi, un tasto Invio tenuto premuto no.
  for (let i = 0; i < 50; i++) {
    go_(sheet).click();
    await Promise.resolve();
  }
  await arrived(nass, 2);
  const contents = await Promise.all((await list(marco)).map(async ({ id, name }) => [name, await (await marco.fetch(`/files/${id}/content`)).text()]));
  assert.deepEqual(contents, [['b.txt', 'contenuto di b.txt'], ['c.txt', 'contenuto di c.txt']]);
});

test('da tastiera: Esc non butta via ciò che si è scelto, e il fuoco non si perde', async (t) => {
  const { nass, marco, work } = await studio(t);
  const desk = await openDesk(t, nass, marco);
  page.resize(true);
  const sheet = await sheetWith(desk, { classIds: [work] }, fileOf('a.txt'), fileOf('b.txt'), fileOf('c.txt'));
  check();
  assert.equal(sheet.getAttribute('closedby'), 'none');
  const escape = async () => {
    sheet.fire('cancel');
    await pause(20);
  };
  await escape();
  assert.ok(sheet.isConnected);
  for (const [gone, next] of [['a', 'b'], ['b', 'c']]) {
    const button = control(`Togli ${gone}.txt`, sheet);
    button.focus();
    button.click();
    assert.equal(document.activeElement.getAttribute('aria-label'), `Togli ${next}.txt`);
  }
  press('Togli c.txt', sheet);
  assert.equal(document.activeElement.textContent, 'Scegli i file');
  assert.deepEqual([desk.uploads.active(), sheet.getAttribute('closedby')], [0, 'closerequest']);
  await escape();
  await settled();
});

test('sul foglio aperto si lasciano e si incollano altri file; il testo incollato in un nome resta testo', async (t) => {
  const { nass, marco, work } = await studio(t);
  const desk = await openDesk(t, nass, marco);
  const sheet = await sheetWith(desk, { classIds: [work] }, fileOf('a.txt'));
  const over: any = { types: ['Files'], dropEffect: '' };
  assert.deepEqual([sheet.fire('dragover', { dataTransfer: over }), over.dropEffect], [false, 'copy']);
  assert.equal(sheet.fire('drop', { dataTransfer: carrying(fileOf('b.txt')) }), false);
  await until('due', () => rows(sheet).length === 2);
  sheet.fire('paste', { clipboardData: carrying(fileOf('image.png', 'x', 'image/png', Date.now())) });
  await until('tre', () => rows(sheet).length === 3);
  assert.match(rows(sheet)[2]!.querySelector('input')!.value, /^Immagine \d\d-\d\d-\d{4} \d\d\.\d\d$/);
  const cells = { ...carrying(fileOf('image.png', 'x', 'image/png')), types: ['text/plain', 'Files'] };
  assert.equal(rows(sheet)[0]!.querySelector('input')!.fire('paste', { clipboardData: cells }), true);
  press('Aggiungi altri', sheet);
  press('File', sheet.querySelector('.popup')!);
  choose(fileOf('d.txt'));
  await until('quattro', () => rows(sheet).length === 4);
  check();
});

test('un file lasciato dove nessuno lo aspetta non fa aprire quel file al browser', async (t) => {
  const { nass, marco } = await studio(t);
  await openDesk(t, nass, marco);
  const transfer = { types: ['Files'], dropEffect: 'copy' };
  assert.deepEqual([document.querySelector('.side')!.fire('dragover', { dataTransfer: transfer }), transfer.dropEffect, document.querySelector('.side')!.fire('drop', { dataTransfer: transfer })], [false, 'none', false]);
  assert.equal(document.querySelector('.side')!.fire('drop', { dataTransfer: { types: ['text/plain'] } }), true, 'il testo in un campo si lascia come sempre');
});

// ---------------------------------------------------------------- La capsula e il riquadro

test('mentre si carica: la capsula, il riquadro, la pausa di uno e di tutti, la rinuncia', async (t) => {
  const { nass, marco, work } = await studio(t);
  const desk = await openDesk(t, nass, marco);
  const release = holding(MB);
  assert.equal(desk.place.hidden, true);
  await sendGiven('Carica 4 file', await sheetWith(desk, { classIds: [work] }, fileOf('film.bin', noise(4 * MB)), fileOf('disco.bin', noise(4 * MB)), fileOf('a.txt'), fileOf('b.txt')));
  await settled();
  const capsule = byId('caricamenti-apri');
  await until('metà strada', () => read(capsule).includes('25%') || read(capsule).includes('24%'));
  assert.ok(read(capsule).includes('Carico 4 file'));
  assert.equal(desk.uploads.active(), 4);
  capsule.click();
  const card = byId('caricamenti');
  assert.deepEqual([capsule.visible, document.activeElement.textContent], [false, 'Caricamenti']);
  check();
  const section = (title: string) => card.all('section').find((one) => one.visible && one.querySelector('h3')!.textContent === title);
  assert.deepEqual(section('In corso')!.all('.upload-job').map((row) => row.querySelector('.hint')!.textContent), ['1 MB di 4,2 MB', '1 MB di 4,2 MB']);
  assert.deepEqual(section('In attesa')!.all('.upload-job').map((row) => row.querySelector('.hint')!.textContent), ['In attesa · 18 byte', 'In attesa · 18 byte']);
  assert.ok(read(card).includes('2,1 MB di 8,4 MB'), read(card));

  // In pausa uno: il posto passa al prossimo.
  press('Metti in pausa film.bin', card);
  await until('arrivano gli altri', () => section('Caricati')?.all('.upload-job').length === 2);
  assert.ok(read(section('In attesa')!).includes('In pausa · 1 MB di 4,2 MB'));
  // In pausa tutti: lo dice il titolo, e si riprende con un comando solo.
  press('Metti in pausa', card);
  await until('in pausa', () => card.querySelector('.hint')!.textContent === 'In pausa');
  assert.equal(document.activeElement.textContent, 'Caricamenti', 'il pulsante premuto non c\'è più: il fuoco resta nel riquadro');
  key('Escape');
  assert.ok(read(capsule).includes('In pausa, 2 file') && document.activeElement === capsule);
  capsule.click();
  press('Riprendi', card);
  await until('ripartiti', () => section('In corso')?.all('.upload-job').length === 2);

  // A uno si rinuncia, con la domanda; all'altro no.
  press('Rinuncia a film.bin', card);
  let question = await windowed('Rinunciare a “film.bin”?');
  assert.ok(read(question).includes('Il file resta sul computer: puoi caricarlo di nuovo quando vuoi.'));
  check();
  press('Continua a caricarlo', question);
  await settled();
  press('Rinuncia a film.bin', card);
  question = await windowed('Rinunciare a “film.bin”?');
  press('Rinuncia', question);
  await settled();
  await until('non c\'è più', () => !read(card).includes('film.bin'));
  release();
  await arrived(nass, 3);
  await until('niente resta a metà', () => !onDisk(nass).parts.length);
  assert.deepEqual(await named(marco), ['a.txt', 'b.txt', 'disco.bin']);
  assert.equal((await marco.ok(200, 'GET', '/bootstrap')).me.used_bytes, 4 * MB + 36);
});

test('ciò che è arrivato resta in vista un poco, poi la capsula se ne va', async (t) => {
  const { nass, marco, work } = await studio(t);
  const desk = await openDesk(t, nass, marco);
  const waits = hurry(t, 20);
  await sendGiven('Carica 1 file', await sheetWith(desk, { classIds: [work] }, fileOf('a.txt')));
  await until('caricato', () => read(desk.place).includes('Caricato'));
  byId('caricamenti-apri').click();
  await until('tutto caricato', () => read(desk.place).includes('Tutto caricato'));
  assert.ok(read(desk.place).includes('Qui vedi i file mentre arrivano sul server.'));
  assert.equal(waits.filter((ms) => ms === 4000).length, 1);
  assert.equal(desk.place.hidden, false, 'chi guarda l\'elenco lo chiude quando vuole');
  press('Riduci', desk.place);
  assert.deepEqual([desk.place.hidden, document.activeElement.tagName], [true, 'H1']);
});

test('non riusciti: il perché accanto a ognuno, si riprova tutti insieme, si danno altre classi', async (t) => {
  const { nass, marco, work, home, own } = await studio(t);
  const desk = await openDesk(t, nass, marco);
  nass.ctx.db.run('UPDATE users SET quota_bytes = 100 WHERE id = ?', marco.id);
  expected.add('POST /uploads 413');
  await sendGiven('Carica 2 file', await sheetWith(desk, { classIds: [work] }, fileOf('a.bin', noise(500)), fileOf('b.bin', noise(500))));
  await shows('2 file non caricati');
  byId('caricamenti-apri').click();
  const card = byId('caricamenti');
  assert.equal(card.all('.problem').filter((one) => one.textContent === 'Non hai più abbastanza spazio per questo file.').length, 2);
  check();
  nass.ctx.db.run('UPDATE users SET quota_bytes = NULL WHERE id = ?', marco.id);
  // La classe viene tolta mentre partono: ne servono altre, e la domanda è una sola per tutti e due.
  const release = holding();
  press('Riprova tutti', card);
  await until('ripartiti', () => card.all('.upload-bar').filter((bar) => bar.visible).length === 2);
  nass.grant(marco.id, work, 'v---');
  await desk.rights();
  await until('fermi', () => read(card).includes('Non puoi più mettere file nella classe Lavoro.'));
  assert.ok(!read(card).includes('Riprova'), 'riprovare così com\'è non servirebbe');
  release();
  card.all('button').find((button) => button.visible && button.textContent === 'Cambia classi')!.click();
  const dialogue = await windowed('Scegli altre classi');
  check();
  assert.ok(read(dialogue).includes('Vale per tutti i 2 file fermi per lo stesso motivo.'));
  assert.deepEqual(chosen(dialogue), [], 'si riparte da nessuna: le altre da sole potrebbero farlo vedere a tutti');
  press('Carica', dialogue);
  assert.ok(read(dialogue).includes('Scegli almeno una classe: decide chi vede ciò che carichi.'));
  fill('Diario', true, dialogue);
  assert.ok(read(dialogue).includes('Diario: la vedi tu e chi amministra il server.'));
  fill('Casa', true, dialogue);
  press('Carica', dialogue);
  await settled();
  await arrived(nass, 2);
  assert.deepEqual((await list(marco)).map((file) => file.class_ids), [[own, home], [own, home]]);
  await until('niente resta a metà', () => !onDisk(nass).parts.length);
});

test('si rinuncia a tutto con una domanda sola, e il riquadro se ne va', async (t) => {
  const { nass, marco, work } = await studio(t);
  const desk = await openDesk(t, nass, marco);
  const release = holding();
  await sendGiven('Carica 3 file', await sheetWith(desk, { classIds: [work] }, ...['a', 'b', 'c'].map((name) => fileOf(`${name}.bin`, noise(MB)))));
  await settled();
  await until('partiti', () => nass.ctx.db.get('SELECT count(*) AS n FROM uploads')!['n'] === 2);
  byId('caricamenti-apri').click();
  press('Rinuncia a tutti', byId('caricamenti'));
  const question = await windowed('Rinunciare a 3 file?');
  assert.ok(read(question).includes('I file restano sul computer: puoi caricarli di nuovo quando vuoi.'));
  press('Rinuncia', question);
  await until('il riquadro se ne va', () => desk.place.hidden);
  assert.deepEqual([desk.uploads.active(), document.activeElement.tagName], [0, 'H1']);
  release();
  await until('niente resta a metà', () => !onDisk(nass).parts.length);
  assert.equal((await marco.ok(200, 'GET', '/bootstrap')).me.used_bytes, 0);
});

test('il server non risponde: la capsula lo dice, e appena torna si riprende da soli', async (t) => {
  const { nass, marco, work } = await studio(t);
  const desk = await openDesk(t, nass, marco);
  let isDown = true;
  network.intercept = (_, path) => {
    if (isDown && path.startsWith('/uploads')) throw new TypeError('rete');
  };
  await sendGiven('Carica 1 file', await sheetWith(desk, { classIds: [work] }, fileOf('a.txt')));
  await shows('In attesa del server, 1 file');
  byId('caricamenti-apri').click();
  assert.ok(read(desk.place).includes('In attesa del server: riprendono da soli'));
  isDown = false;
  desk.signal();
  await arrived(nass, 1);
  await shows('Caricato · 18 byte');
});

test('chi esce non lascia nulla a metà sul server, e non aspetta un server che non risponde', async (t) => {
  const { nass, marco, work } = await studio(t);
  await t.test('risponde', async (t) => {
    const desk = await openDesk(t, nass, marco);
    const release = holding(MB);
    await sendGiven('Carica 2 file', await sheetWith(desk, { classIds: [work] }, fileOf('a.bin', noise(2 * MB)), fileOf('b.txt')));
    await until('uno è a metà', () => desk.uploads.active() === 1 && onDisk(nass).parts.length === 1);
    await desk.uploads.stop();
    assert.deepEqual([desk.uploads.active(), onDisk(nass).parts], [0, []]);
    release();
  });
  await t.test('non risponde', async (t) => {
    const desk = await openDesk(t, nass, marco);
    const release = holding(MB);
    await sendGiven('Carica 1 file', await sheetWith(desk, { classIds: [work] }, fileOf('a.bin', noise(2 * MB))));
    await until('a metà', () => onDisk(nass).parts.length === 1);
    network.intercept = (method) => (method === 'DELETE' ? new Promise(() => {}) : undefined);
    const waits = hurry(t);
    await desk.uploads.stop();
    assert.deepEqual([waits.includes(3000), onDisk(nass).parts.length], [true, 1]);
    release();
    // Resta segnato: la volta dopo si cancella.
    assert.equal(JSON.parse(page.lasting.get(`nass.preferenze.${marco.id}`)!).caricamenti.length, 1);
  });
});

// ---------------------------------------------------------------- «Carica una nuova versione»

test('una nuova versione: si dice prima che cosa succede a quella di adesso', async (t) => {
  const { nass, marco, work, own } = await studio(t);
  const desk = await openDesk(t, nass, marco);
  const file = await marco.upload('Preventivo.pdf', 'prima', { class_ids: [work] });
  const pick = (one: File) => {
    desk.uploads.replace(file);
    assert.equal((byId('scelta-file') as any).multiple, false);
    choose(one);
    return windowed('Carica una nuova versione');
  };
  const sheet = await pick(fileOf('Preventivo nuovo.docx', 'dopo'));
  check();
  for (const words of ['Preventivo nuovo.docx', 'Prende il posto di “Preventivo.pdf” per tutti quelli che lo vedono. Nome, classi e cartella non cambiano.', 'La versione di adesso va nel cestino, e ci resta 30 giorni.',
    'Il file di adesso è un PDF, questo è un DOCX. Il nome resta “Preventivo.pdf”: potrebbe non aprirsi più.']) assert.ok(read(sheet).includes(words), `${words}\n${read(sheet)}`);
  press('Scegli un altro file', sheet);
  choose(fileOf('Preventivo nuovo.pdf', 'dopo'));
  await until('l\'avviso sparisce', () => !read(sheet).includes('potrebbe non aprirsi più'));
  assert.deepEqual(writes(), [], 'finché non si conferma non parte nulla');
  press('Carica', sheet);
  await until('sostituito', () => stored(nass, file.id).toString() === 'dopo');
  const trash = (await marco.ok(200, 'GET', '/trash')).items as any[];
  assert.match(trash[0].name, /^Preventivo \(versione del \d+\.\d+\.\d{4}\)\.pdf$/);

  // Quella che si stava guardando non è più l'ultima: non si sovrascrive, e riprovare non servirebbe.
  expected.add('POST /uploads 409');
  press('Carica', await pick(fileOf('tardi.pdf', 'tardi')));
  await shows('Un file non caricato');
  byId('caricamenti-apri').click();
  const card = byId('caricamenti');
  assert.ok(read(card).includes('Nel frattempo il file è cambiato. Guarda la versione nuova prima di sostituirla.'));
  assert.ok(!card.all('button').some((button) => button.visible && ['Riprova', 'Cambia classi'].includes(button.textContent)));
  press('Rinuncia a Preventivo.pdf', card);
  await until('senza domande', () => desk.place.hidden);
  assert.equal(stored(nass, file.id).toString(), 'dopo');

  // Un file privato: non si parla degli altri.
  const secret = await marco.upload('Diario.txt', 'mio', { class_ids: [own, work] });
  desk.uploads.replace(secret);
  choose(fileOf('Diario.txt', 'nuovo'));
  assert.ok(read(await windowed('Carica una nuova versione')).includes('Prende il posto di “Diario.txt”. Nome'));
});

// ---------------------------------------------------------------- Nella pagina vera

test('mentre si sceglie la classe arrivano altri file: lo spazio si aggiorna, ciò che si sta cercando resta', async (t) => {
  const { nass, marco, work } = await studio(t);
  nass.ctx.db.run('UPDATE users SET quota_bytes = 5000 WHERE id = ?', marco.id);
  for (let i = 0; i < 15; i++) nass.klass('files', `Progetto ${i}`, { [marco.id]: 'vaoo' });
  await openWeb(t, nass, marco, '#/file');
  (await until('il pulsante «Aggiungi»', () => document.getElementById('aggiungi'))).click();
  press('Carica file');
  choose(fileOf('grande.bin', noise(4000)));
  const sheet = await windowed();
  await ready(sheet);
  const search = byId('c-class_ids-cerca');
  set(search, 'progetto 1');
  const found = () => sheet.all('.class-option').filter((option) => !option.hidden).length;
  await until('ne restano sei', () => found() === 6);
  await sendText(marco, { name: 'altro.txt', class_ids: [work] }, 'x'.repeat(2000));
  await until('lo spazio', () => read(sheet).includes('Non c\'è abbastanza spazio: ti restano 3 kB e ne servono 4 kB.'));
  assert.ok(byId('c-class_ids-cerca') === search && search.isConnected);
  assert.deepEqual([search.value, found()], ['progetto 1', 6]);
  assert.match(text(), /2 kB usati di 5 kB/);
});

test('la sessione finisce mentre si carica: si dice quanti file non sono arrivati', async (t) => {
  const { nass, marco } = await studio(t);
  await openWeb(t, nass, marco, '#/file');
  (await until('il pulsante «Aggiungi»', () => document.getElementById('aggiungi'))).click();
  press('Carica file');
  choose(fileOf('a.bin', noise(MB)), fileOf('b.bin', noise(MB)));
  const sheet = await windowed();
  await ready(sheet);
  fill('Lavoro', true, sheet);
  const release = holding();
  press('Carica 2 file', sheet);
  await shows('Carico 2 file');
  nass.ctx.db.run('DELETE FROM sessions WHERE user_id = ?', marco.id);
  page.location.hash = '#/profilo';
  await shows('2 file non sono arrivati al server: dopo l\'accesso caricali di nuovo.');
  assert.ok(document.getElementById('c-username'), 'si è tornati all\'accesso');
  release();
});

test('dalla pagina «File»: si carica, si cambia pagina, e uscendo si chiede', async (t) => {
  const { nass, anna, work } = await studio(t);
  await openWeb(t, nass, anna, '#/profilo');
  page.location.hash = '#/file';
  (await until('il pulsante «Aggiungi»', () => document.getElementById('aggiungi'))).click();
  press('Carica file');
  choose(fileOf('film.bin', noise(3 * MB)));
  const sheet = await windowed();
  await ready(sheet);
  // Un foglio con dei file dentro vale quanto un caricamento a metà: il browser chiede prima di chiudere.
  assert.equal(page.window.fire('beforeunload'), false);
  fill('Lavoro', true, sheet);
  const release = holding(MB);
  press('Carica 1 file', sheet);
  await shows('Carico 1 file');
  await go('#/panoramica');
  await shows('33%');
  assert.equal(page.window.fire('beforeunload'), false);
  press('Esci');
  const question = await windowed('Interrompere i caricamenti?');
  assert.ok(read(question).includes('1 file non è ancora arrivato al server: uscendo si ferma.'));
  press('Annulla', question);
  await settled();
  release();
  await arrived(nass, 1);
  assert.deepEqual((await list(anna)).map((file) => [file.name, file.class_ids, file.folder_id, file.placed]), [['film.bin', [work], null, true]]);
  await shows('Caricato');
  assert.equal(page.window.fire('beforeunload'), true);
  assert.ok(text().includes('Panoramica'));
});
