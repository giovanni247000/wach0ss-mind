import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startNass } from './help.ts';
import { control, key, page, pause, press, read, set, until } from './web-dom.ts';
import { about, arrived, back, chosen, click, commands, entries, entry, focused, folder, link, listed, load, menu, move, nameOf, names, openFiles, pane, popup, refuse, spoken, studio, title, verify, viewed, viewing, visit } from './web-files-desk.ts';
import { byId, calls, expected, hides, network, shows, text, toast, writes } from './web-real.ts';
import { offline, refusing, settled, windowed } from './web-viewer-desk.ts';

// L'archivio come lo vede una persona: la schermata iniziale, gli elenchi, i filtri, l'ordine, la ricerca, ciò che cambia mentre si guarda, la rete che cade. Il server è vero.

const { document } = page;
const DAY = 86_400_000;
const ago = (days: number) => Date.now() - days * DAY;
/** Le letture di file partite dall'ultima volta, senza identificativi. */
const reads = () => calls.splice(0).filter(({ method, path }) => method === 'GET' && path.startsWith('/files?')).map(({ path }) => path.replace(/[0-9a-z]{26}/g, '…').replace(/cursor=[^&]+/, 'cursor=…'));
/** Sceglie una voce dal menu che si apre con un pulsante. Chiuso un menu, il suo pulsante per un attimo non lo riapre. */
async function pick(button: string, label: string): Promise<void> {
  const open = () => document.querySelector('.popup:popover-open');
  await until('il menu', () => open() ?? void byId(button).click());
  press(label, open()!);
  await until('il menu chiuso', () => !document.querySelector('.popup'));
}

// ---------------------------------------------------------------- La schermata «File»

test('la schermata iniziale: che cosa resta da fare, le classi, le proprie cartelle, ciò che è arrivato da poco', async (t) => {
  const { nass, anna, marco, work, photos } = await studio(t);
  const files = Array.from({ length: 8 }, (_, i) => nass.file(marco.id, `Appunto ${i + 1}.txt`, [work]));
  const home = await folder(marco, 'Casa');
  await folder(marco, 'Bollette', home);
  await folder(marco, 'auto 10');
  await folder(marco, 'Auto 2', null, { default_class_ids: [work, photos] });
  await move(marco, files, null);
  await move(marco, [nass.file(marco.id, 'Mutuo.pdf', [work])], home);
  nass.file(anna.id, 'Alba.jpg', [photos], { modifiedAt: ago(400) });
  nass.file(marco.id, 'Scontrino.pdf');
  await openFiles(t, nass, marco);

  assert.equal(title(), 'File');
  assert.equal(document.title, 'File · Mind');
  const note = document.querySelector('.home-note')!;
  assert.deepEqual([note.children[1]!.children.map((one) => read(one).trim()), note.getAttribute('href')], [['1 file da classificare', 'Finché non ha una classe è privato'], '#/file/da-classificare']);
  const tiles = document.querySelector('.class-tiles')!.all('a');
  assert.deepEqual(tiles.map((one) => one.getAttribute('aria-label')), ['Lavoro, 9 file', 'Foto, 1 file', 'Bandi, 0 file', 'Diario, 0 file, personale'], 'nell\'ordine deciso da chi amministra');
  assert.deepEqual([tiles[2]!.querySelector('.class-count')!.getAttribute('data-none'), tiles[0]!.querySelector('.class-count')!.getAttribute('data-none')], ['true', null]);
  assert.ok(read(byId('da-sistemare')).includes('Non ancora in una tua cartella'));
  assert.equal(byId('da-sistemare').querySelector('.class-count')!.textContent, '2');

  // Prima le cartelle, per nome naturale; poi i primi sei file della radice; poi i recenti, dal più nuovo.
  const [first, news] = [document.querySelector('.home-first')!, document.querySelector('.home-strip')!];
  assert.deepEqual(first.all('.entry').map(nameOf), ['Auto 2', 'auto 10', 'Casa', 'Appunto 1.txt', 'Appunto 2.txt', 'Appunto 3.txt', 'Appunto 4.txt', 'Appunto 5.txt', 'Appunto 6.txt']);
  assert.equal(spoken('Casa'), 'Cartella Casa, 1 cartella, 1 file');
  assert.equal(spoken('Auto 2'), 'Cartella Auto 2, Vuota, Classe automatica: Lavoro e Foto');
  assert.ok(text().includes('Mostra tutti i file'), 'ce ne sono altri due');
  assert.equal(news.all('.entry').length, 11);
  assert.deepEqual(new Set(news.all('.entry').slice(0, 2).map(nameOf)), new Set(['Alba.jpg', 'Scontrino.pdf']), 'conta quando sono arrivati, non solo quando sono cambiati');

  // Il menu di un file non ha «Seleziona»: qui non si sceglie.
  entry('Appunto 1.txt').querySelector('.icon-button')!.click();
  const all = await menu();
  assert.ok(all.includes('Apri') && !all.includes('Seleziona'), all.join());
  document.querySelector('.popup:popover-open')!.hidePopover();
  await settled();
  reads();
  control('Mostra tutti i file').click();
  await arrived('#/file/cartelle');
  assert.deepEqual([title(), names().length, reads()], ['Le mie cartelle', 11, ['/files?folder=root&sort=name&order=asc&limit=100']]);
  verify();
});

test('la schermata iniziale cambia da sola, e con le frecce si gira tutta', async (t) => {
  const { nass, anna, marco, work, photos } = await studio(t);
  await folder(marco, 'Casa');
  const loose = nass.file(marco.id, 'mio.txt', []);
  await move(marco, [loose], null);
  await openFiles(t, nass, marco);
  const numbers = () => document.querySelector('.class-tiles')!.all('.class-count').map((one) => one.textContent);
  assert.deepEqual([numbers(), names()], [['0', '0', '0', '0'], ['Casa/', 'mio.txt', 'mio.txt']]);
  // Si gira tra i gruppi come se fosse un elenco solo, e in ognuno Tab si ferma una volta.
  link('Casa').focus();
  const go = (name: string) => {
    document.activeElement.fire('keydown', { key: name });
    return [focused(), document.activeElement.closest('.home-first') ? 'cartelle' : 'recenti'].join(' ');
  };
  assert.deepEqual(['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowLeft', 'Home', 'End'].map(go), ['mio.txt cartelle', 'mio.txt recenti', 'mio.txt recenti', 'mio.txt cartelle', 'Casa cartelle', 'mio.txt recenti']);
  await anna.upload('sole.jpg', 'x', { class_ids: [photos] });
  await until('il file nuovo', () => numbers()[1] === '1' && names().includes('sole.jpg'));
  assert.equal(focused(), 'mio.txt', 'il fuoco resta suo');
  assert.equal(byId('da-sistemare').querySelector('.class-count')!.textContent, '1');
  await marco.ok(200, 'POST', '/files/batch', { op: 'classify', ids: [loose], class_ids: [work] });
  await until('non resta niente da classificare', () => !document.querySelector('.home-note') && numbers()[0] === '1');
  // Una classe in più, e una in meno.
  const grant = (more: object) => anna.ok(200, 'PUT', `/admin/users/${marco.id}/grants`, { grants: [{ class_id: photos, view: true, add: false, edit: 'none', delete: 'none', ...more }] });
  await grant({ view: false });
  await until('una classe in meno', () => numbers().length === 3 && !names().includes('sole.jpg'));
  await grant({});
  await until('di nuovo', () => numbers().length === 4 && names().includes('sole.jpg'));
  verify();
});

test('i recenti si nascondono, il computer se lo ricorda, e si rimettono da lì', async (t) => {
  const { nass, marco, work } = await studio(t);
  await folder(marco, 'Casa');
  nass.file(marco.id, 'Nota.txt', [work]);
  await openFiles(t, nass, marco);
  assert.deepEqual(names(), ['Casa/', 'Nota.txt']);
  const toggle = () => byId('recenti-si-no');
  const said = () => [read(toggle()).trim(), toggle().getAttribute('aria-expanded'), text().includes('Mostra tutti')];
  assert.deepEqual(said(), ['Nascondi', 'true', true]);
  toggle().focus();
  toggle().click();
  assert.deepEqual([names(), said(), document.activeElement === toggle()], [['Casa/'], ['Mostra', 'false', false], true], 'chi usa la tastiera resta sul pulsante');
  verify();
  // Con le frecce non si finisce su ciò che non si vede, e l'elenco intero è sempre accanto.
  link('Casa').focus();
  document.activeElement.fire('keydown', { key: 'End' });
  assert.equal(focused(), 'Casa');
  await visit('#/file/recenti');
  assert.deepEqual(names(), ['Nota.txt']);
  await visit('#/file');
  assert.deepEqual([names(), said()], [['Casa/'], ['Mostra', 'false', false]]);
  toggle().click();
  assert.deepEqual([names(), said()], [['Casa/', 'Nota.txt'], ['Nascondi', 'true', true]]);
  verify();
});

test('il riquadro accanto al menu: tutto l\'archivio a un clic, con quanti file ci sono', async (t) => {
  const { nass, marco, work, own } = await studio(t);
  const home = await folder(marco, 'Casa');
  const bills = await folder(marco, 'Bollette', home);
  const year = await folder(marco, '2026', bills);
  await move(marco, [nass.file(marco.id, 'Luce.pdf', [work]), nass.file(marco.id, 'Gas.pdf', [work, own])], bills);
  nass.file(marco.id, 'Sciolto.txt');
  await openFiles(t, nass, marco);
  assert.deepEqual(pane(), ['File', 'Da sistemare 1', 'Da classificare 1', 'Recenti', 'Lavoro 2', 'Foto', 'Bandi', 'Diario 1', 'Le mie cartelle', 'Casa', 'Cestino']);
  assert.ok(text().includes('usati'));
  // Un ramo si apre e si chiude senza andarci, e la volta dopo è come lo si è lasciato.
  byId(`ramo-${home}`).focus();
  press('Apri Casa');
  assert.ok(pane().includes('Bollette 2'));
  assert.equal(byId(`ramo-${home}`).getAttribute('aria-expanded'), 'true');
  assert.equal(document.activeElement.id, `ramo-${home}`, 'il fuoco resta sul pulsante');
  assert.equal(page.location.hash, '#/file');
  byId(`riquadro-${bills}`).click();
  await arrived(`#/file/cartella/${bills}`);
  assert.equal(byId(`riquadro-${bills}`).getAttribute('aria-current'), 'page');
  assert.equal(byId('riquadro-home').getAttribute('aria-current'), null);
  press('Chiudi Casa');
  assert.ok(!pane().includes('Bollette 2'));
  // Andando in una cartella dentro altre, i rami che ci portano si aprono.
  await visit(`#/file/cartella/${year}`);
  assert.ok(pane().includes('2026'));
  assert.deepEqual(document.querySelector('.path')!.all('a').map((one) => one.textContent), ['File', 'Le mie cartelle', 'Casa', 'Bollette']);

  // Con la tastiera: su e giù tra le voci, a destra si apre, a sinistra si chiude o si sale.
  const keys = (...all: string[]) => all.map((name) => {
    document.activeElement.fire('keydown', { key: name });
    return document.activeElement.querySelector('.pane-label')!.textContent;
  });
  byId(`riquadro-${home}`).focus();
  assert.deepEqual(keys('ArrowLeft', 'ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowLeft', 'ArrowUp', 'ArrowUp'),
    ['Casa', 'Cestino', 'Casa', 'Casa', 'Bollette', '2026', 'Bollette', 'Bollette', 'Casa', 'Le mie cartelle']);
  const kept = JSON.parse(page.lasting.get(`nass.preferenze.${marco.id}`)!);
  assert.ok(!JSON.stringify(kept).includes('Bollette'), 'sul browser restano solo identificativi');
});

test('un archivio vuoto, e chi non ha nessuna classe', async (t) => {
  const { nass, anna, marco } = await studio(t);
  const [sofia, solo] = [nass.user('sofia'), await startNass(t)];
  await t.test('chi può aggiungere legge da dove si comincia', async (t) => {
    await openFiles(t, nass, marco);
    await shows('Ancora nessun file');
    assert.ok(text().includes('Aggiungi il primo: scegli tu la classe, che decide chi lo vede.'));
    byId('aggiungi-primo').click();
    assert.deepEqual(await menu(), ['Carica file', 'Carica cartella', '-', 'Nuova cartella']);
  });
  await t.test('chi non ha classi legge perché, e le sue cartelle può farle lo stesso', async (t) => {
    await openFiles(t, nass, sofia);
    await shows('Ancora nessun file');
    assert.ok(text().includes('Chi amministra il server non ti ha ancora dato una classe in cui aggiungere.'));
    assert.ok(!document.getElementById('aggiungi-primo'));
    byId('aggiungi').click();
    const list = await popup();
    assert.match(read(list), /Carica file\s*Chi amministra il server non ti ha ancora dato una classe in cui aggiungere\.\s*Nuova cartella/);
    press('Nuova cartella', list);
    const sheet = await windowed('Nuova cartella');
    set(control('Nome', sheet), 'Mia');
    press('Crea', sheet);
    await listed('Mia/');
    assert.ok(text().includes('Quando chi amministra il server ti darà accesso a una classe, la troverai qui.'), 'ora che l\'archivio non è vuoto si dice dove saranno le classi');
    // Vede ciò che gli danno, anche se non può aggiungere: lo può tenere nelle sue cartelle.
    verify();
  });
  await t.test('chi amministra crea la prima', async (t) => {
    await openFiles(t, solo, solo.user('ada', { role: 'admin' }));
    await shows('Ancora nessun file');
    assert.ok(text().includes('Prima di aggiungere file crea una classe, in Amministrazione.'));
    byId('aggiungi').click();
    assert.equal(control('Crea una classe', await popup()).getAttribute('href'), '#/classi/nuova');
  });
  assert.ok(anna);
});

test('con tante classi i riquadri lasciano il posto a etichette', async (t) => {
  const { nass, marco } = await studio(t);
  for (let i = 0; i < 5; i++) nass.klass('files', `Classe ${i}`, { [marco.id]: 'v---' });
  nass.klass('calendar', 'Impegni', { [marco.id]: 'vaoo' });
  await openFiles(t, nass, marco);
  assert.equal(document.querySelector('.class-labels')!.all('a').length, 9, 'quelle del calendario qui non ci sono');
  assert.ok(!document.querySelector('.class-tiles'));
});

// ---------------------------------------------------------------- Gli elenchi

test('una cartella: prima le cartelle, poi i file; che cosa contiene si legge sotto il titolo', async (t) => {
  const { nass, anna, marco, work, photos, own } = await studio(t);
  const home = await folder(marco, 'Casa');
  for (const name of ['Foto 10', 'Foto 2']) await folder(marco, name, home);
  const [a, b, c, d] = [nass.file(marco.id, 'b.txt', [work, photos], { modifiedAt: ago(1) }), nass.file(anna.id, 'A.pdf', [work], { content: 'x'.repeat(2400), modifiedAt: ago(500) }), nass.file(marco.id, 'c 10.txt', [own]), nass.file(marco.id, 'c 9.txt')];
  await move(marco, [a, b, c, d], home);
  await openFiles(t, nass, marco, `#/file/cartella/${home}`);
  assert.deepEqual([title(), about()], ['Casa', ['2 cartelle, 4 file']]);
  assert.deepEqual(names(), ['Foto 2/', 'Foto 10/', 'A.pdf', 'b.txt', 'c 9.txt', 'c 10.txt'], 'i numeri contano come numeri');
  assert.match(spoken('A.pdf'), /^A\.pdf, Lavoro, 2,4 kB, \d+ \w+ \d{4}, di Anna$/, 'il posto qui non serve, di chi è solo se non è suo');
  assert.equal(spoken('b.txt'), 'b.txt, Lavoro e Foto, 18 byte, Ieri');
  assert.match(spoken('c 9.txt'), /^c 9\.txt, senza classe, 20 byte, \d\d:\d\d$/);
  assert.ok(read(entry('c 9.txt')).includes('Da classificare'));
  assert.equal(entry('A.pdf').all('.entry-owner').length, 1);
  assert.equal(entry('b.txt').all('.entry-owner').length, 0);
  assert.equal(link('A.pdf').getAttribute('href'), `#/file/cartella/${home}?vedi=${b}`);
  assert.equal(entry('Foto 2').querySelector('.entry-link')!.title || entry('Foto 2').querySelector('.entry-name')!.title, 'Foto 2');

  // Al contrario solo per nome: con un altro ordine le cartelle restano in ordine alfabetico.
  const heads = () => document.querySelector('thead')!.all('th').filter((one) => one.getAttribute('aria-sort')).map((one) => `${one.textContent} ${one.getAttribute('aria-sort')}`);
  assert.deepEqual(heads(), ['Nome ascending']);
  press('Nome', document.querySelector('thead')!);
  await listed('Foto 10/', 'Foto 2/', 'c 10.txt', 'c 9.txt', 'b.txt', 'A.pdf');
  assert.deepEqual(heads(), ['Nome descending']);
  control('Dimensione', document.querySelector('thead')!).focus();
  press('Dimensione', document.querySelector('thead')!);
  await listed('Foto 2/', 'Foto 10/', 'A.pdf', 'c 10.txt', 'c 9.txt', 'b.txt');
  assert.equal(document.activeElement.textContent, 'Dimensione', 'il fuoco resta sull\'intestazione');
  verify();

  // Una cartella che contiene solo cartelle non dice di essere vuota.
  const outer = await folder(marco, 'Fuori');
  await folder(marco, 'Dentro', outer);
  await visit(`#/file/cartella/${outer}`);
  await listed('Dentro/');
  assert.deepEqual(about(), ['1 cartella']);
  assert.ok(!text().includes('Ancora niente qui'));
  click('Dentro', '.entry-link');
  await until('dentro', () => title() === 'Dentro');
  await shows('Ancora niente qui');
  assert.ok(text().includes('Aggiungi un file, oppure sposta qui quelli che hai già.'));
});

test('due memorie dell\'ordine: una per le cartelle, una per tutto il resto; e l\'aspetto è uno solo', async (t) => {
  const { nass, marco, work, photos } = await studio(t);
  const sizes: [string, number, number][] = [['a.txt', 30, 3], ['b.txt', 10, 1], ['c.txt', 20, 2]];
  const files = sizes.map(([name, size, days]) => nass.file(marco.id, name, [work, photos], { content: 'x'.repeat(size), modifiedAt: ago(days) }));
  await openFiles(t, nass, marco, `#/file/classe/${work}`);
  assert.deepEqual(names(), ['b.txt', 'c.txt', 'a.txt'], 'si parte da ciò che è cambiato per ultimo');
  await pick('ordine', 'Dimensione');
  await listed('a.txt', 'c.txt', 'b.txt');
  assert.equal(byId('ordine').getAttribute('aria-label'), 'Ordina per: Dimensione, decrescente');
  await pick('ordine', 'Crescente');
  await listed('b.txt', 'c.txt', 'a.txt');
  for (const hash of [`#/file/classe/${photos}`, '#/file/da-sistemare']) {
    await visit(hash);
    assert.deepEqual(names(), ['b.txt', 'c.txt', 'a.txt'], `vale anche in ${hash}`);
  }
  await visit('#/file/recenti');
  assert.ok(!document.getElementById('ordine'), 'qui l\'ordine è sempre lo stesso');
  await move(marco, files, null);
  await visit('#/file/cartelle');
  assert.deepEqual(names(), ['a.txt', 'b.txt', 'c.txt'], 'le cartelle hanno il loro');
  await pick('ordine', 'Nome');
  await listed('c.txt', 'b.txt', 'a.txt');
  set(control('Griglia'), true);
  await until('a riquadri', () => document.querySelector('.file-cards') && !document.querySelector('.entries-table'));
  verify();
  await visit(`#/file/classe/${work}`);
  assert.deepEqual([names(), !!document.querySelector('.file-cards')], [['b.txt', 'c.txt', 'a.txt'], true]);
  // Ricaricando la pagina si ritrova tutto.
  await openFiles(t, nass, marco, '#/file/cartelle');
  assert.deepEqual([names(), !!document.querySelector('.file-cards')], [['c.txt', 'b.txt', 'a.txt'], true]);
});

test('i filtri di una classe: per tipo, in comune con un\'altra; il numero sotto il titolo non cambia', async (t) => {
  const { nass, marco, work, photos, own } = await studio(t);
  nass.file(marco.id, 'verbale.pdf', [work], { modifiedAt: ago(1) });
  nass.file(marco.id, 'cantiere.jpg', [photos, work], { modifiedAt: ago(2) });
  nass.file(marco.id, 'mio.jpg', [work, own], { modifiedAt: ago(3) });
  await openFiles(t, nass, marco, `#/file/classe/${work}`);
  assert.deepEqual([names(), about()], [['verbale.pdf', 'cantiere.jpg', 'mio.jpg'], ['3 file']]);
  assert.ok(!read(entry('verbale.pdf')).includes('Lavoro'), 'la classe aperta non si ripete su ogni riga');
  assert.ok(read(entry('cantiere.jpg')).includes('Foto'));
  assert.equal(byId('filtro-tipo').getAttribute('aria-label'), 'Filtra per tipo: Tutti i tipi');
  assert.ok(!document.getElementById('filtro-persona'), 'le persone le sceglie solo chi amministra');
  byId('filtro-tipo').click();
  assert.deepEqual(await menu(), ['Tutti i tipi', '-', 'Immagini', 'Video', 'Audio', 'Documenti', 'Archivi', 'Altro']);
  press('Immagini', await popup());
  await listed('cantiere.jpg', 'mio.jpg');
  assert.deepEqual([page.location.hash, about(), byId('filtro-tipo').textContent], [`#/file/classe/${work}?tipo=image`, ['3 file'], 'Immagini']);
  await pick('filtro-classe', 'Diario');
  await listed('mio.jpg');
  assert.equal(byId('filtro-classe').textContent, 'Anche in Diario');
  await pick('filtro-tipo', 'Video');
  await shows('Nessun file con questi filtri');
  assert.ok(text().includes('Senza filtri vedi tutta la classe.'));
  // Un filtro non è un passo in più: indietro si torna a dove si era prima della classe.
  control('Togli i filtri', document.querySelector('.blank')!).focus();
  press('Togli i filtri', document.querySelector('.blank')!);
  await listed('verbale.pdf', 'cantiere.jpg', 'mio.jpg');
  assert.equal(document.activeElement.tagName, 'H1', 'il pulsante se n\'è andato, il fuoco no');
  page.history.back();
  await until('indietro', () => page.location.hash === '#/profilo');
  // In un indirizzo scritto a mano ciò che non vale si toglie.
  await visit(`#/file/classe/${photos}?persona=${marco.id}&ognuno=1&classe=inventata`, `#/file/classe/${photos}`);
  assert.deepEqual(names(), ['cantiere.jpg']);
  await visit(`#/file/classe/${own}`);
  assert.deepEqual(about(), ['1 file', 'Diario: la vedi tu e chi amministra il server.']);
});

test('chi amministra: i file privati di una persona solo se la sceglie, e dove ha messo ogni file ognuno', async (t) => {
  const { nass, anna, marco, work, own } = await studio(t);
  const shared = nass.file(marco.id, 'Lavoro.txt', [work], { modifiedAt: ago(1) });
  ['Segreto.txt', 'Diario di viaggio.txt'].forEach((name, i) => nass.file(marco.id, name, [own], { modifiedAt: ago(2 + i) }));
  nass.file(anna.id, 'Mio.txt', [own], { modifiedAt: ago(3) });
  await move(marco, [shared], await folder(marco, 'Cose', await folder(marco, 'Mie')));
  await openFiles(t, nass, anna, `#/file/classe/${own}`);
  assert.deepEqual([names(), about()], [['Mio.txt'], ['1 file', 'Diario: la vedi tu e chi amministra il server.']]);
  byId('filtro-persona').click();
  assert.deepEqual(await menu(), ['Tutte le persone', '-', 'Anna', 'Marco']);
  press('Marco', await popup());
  await listed('Segreto.txt', 'Diario di viaggio.txt');
  // Il numero di una classe personale conta solo i propri file: qui si contano quelli che si vedono.
  assert.deepEqual([about(), byId('filtro-persona').textContent], [['2 file', 'Diario: la vedi tu e chi amministra il server.', 'Ci sono anche i file privati di Marco.'], 'MMarco']);
  await pick('filtro-persona', 'Anna');
  await listed('Mio.txt');
  assert.ok(!text().includes('Ci sono anche i file privati'), 'dei propri si sa già');

  await visit(`#/file/classe/${work}`);
  assert.ok(!read(entry('Lavoro.txt')).includes('Marco:'));
  await pick('altro', 'Dove l\'ha messo ognuno');
  assert.equal(page.location.hash, `#/file/classe/${work}?ognuno=1`);
  await until('si legge dove', () => read(entry('Lavoro.txt')).includes('Marco: Mie/Cose'));
  assert.ok(!read(entry('Lavoro.txt')).includes('Anna:'), 'di sé si sa già');
  await pick('altro', 'Dove l\'ha messo ognuno');
  await until('non si legge più', () => !read(entry('Lavoro.txt')).includes('Marco:'));
});

test('«Recenti», «Da sistemare» e ciò che dicono quando non c\'è nulla', async (t) => {
  const { nass, marco, seen } = await studio(t);
  await openFiles(t, nass, marco, '#/file/da-sistemare');
  assert.ok(text().includes('Tutto a posto') && text().includes('Qui trovi i file nuovi degli altri, finché non li metti in una tua cartella.'));
  await visit('#/file/recenti');
  assert.ok(text().includes('Ancora nessun file') && text().includes('Qui trovi gli ultimi file aggiunti o modificati, tuoi e degli altri.'));
  await visit(`#/file/classe/${seen}`);
  assert.ok(text().includes('Nessun file in Bandi') && text().includes('Qui compariranno i file che gli altri mettono in questa classe.'));
  assert.ok(!document.getElementById('aggiungi'), 'in Bandi non può aggiungere');
  await visit('#/file/cestino');
  assert.ok(text().includes('Il cestino è vuoto') && text().includes('I file eliminati restano qui per 30 giorni, poi spariscono.'));
  // Un tipo che non c'è.
  const file = nass.file(marco.id, 'uno.txt', []);
  await visit('#/file/recenti?tipo=video');
  await shows('Nessun file di questo tipo');
  press('Mostra tutti');
  await listed('uno.txt');
  assert.equal(page.location.hash, '#/file/recenti');
  assert.match(spoken('uno.txt'), /senza classe, in Da sistemare/);
  assert.ok(file);
});

test('indirizzi che non portano a niente', async (t) => {
  const { nass, marco, work } = await studio(t);
  nass.file(marco.id, 'uno.txt', [work]);
  await openFiles(t, nass, marco, '#/file/niente/di/niente', '#/file');
  await visit('#/file/cartella/01mapjbw3wqqrdfwvy9b89zk3b');
  assert.deepEqual([title(), !!document.getElementById('aggiungi'), !!document.querySelector('#altro')], ['Cartella', false, false]);
  assert.ok(text().includes('Questa cartella non c\'è più') && text().includes('Forse l\'hai eliminata da un altro dispositivo. I file che conteneva sono in Da sistemare. Se l\'indirizzo te l\'ha mandato qualcuno, la cartella è sua'));
  press('Vai a Da sistemare');
  await arrived('#/file/da-sistemare');
  await visit('#/file/classe/01mapjbw3wqqrdfwvy9b89zk3b');
  assert.equal(title(), 'Classe');
  assert.ok(text().includes('Questa classe non c\'è più') && text().includes('Chi amministra il server l\'ha tolta, oppure non hai più il permesso di vederla.'));
});

test('un nome fatto per ingannare si legge com\'è', async (t) => {
  const { nass, marco, work } = await studio(t);
  const nasty = '<img src=x onerror=alert(1)>.txt';
  const turned = 'fattura\u202Efdp.exe';
  for (const name of [nasty, turned]) nass.file(marco.id, name, [work]);
  await folder(marco, '<b>grassetto<b>');
  await openFiles(t, nass, marco, `#/file/classe/${work}`);
  assert.deepEqual(new Set(names()), new Set([nasty, turned]));
  assert.equal(entries()[0]!.all('img').length, 0);
  for (const one of entries()) assert.equal(one.querySelector('.entry-name')!.getAttribute('dir'), 'auto', 'la direzione di un nome non tocca ciò che gli sta accanto');
  assert.ok(pane().includes('<b>grassetto<b>'));
});

// ---------------------------------------------------------------- Aprire, e tornare indietro

test('aprire un file è un passo: indietro lo chiude, e si è di nuovo sulla sua riga', async (t) => {
  const { nass, marco, work } = await studio(t);
  const [a, b, c] = ['a.txt', 'b.txt', 'c.txt'].map((name, i) => nass.file(marco.id, name, [work], { modifiedAt: ago(i) }));
  await openFiles(t, nass, marco, `#/file/classe/${work}`);
  const list = `#/file/classe/${work}`;
  click('b.txt', '.entry-link');
  await viewing('b.txt');
  assert.equal(page.location.hash, `${list}?vedi=${b}`);
  document.activeElement.fire('keydown', { key: 'ArrowRight' });
  await viewing('c.txt');
  assert.equal(page.location.hash, `${list}?vedi=${c}`);
  page.history.back();
  await viewing(null);
  assert.equal(page.location.hash, list);
  assert.equal(focused(), 'c.txt', 'da dove si è arrivati sfogliando');
  page.history.forward();
  await viewing('c.txt');
  press('Chiudi', document.querySelector('.viewer')!);
  await viewing(null);
  await until('l\'indirizzo', () => page.location.hash === list);
  assert.equal(focused(), 'c.txt');

  // Arrivando da un collegamento non c'è un passo da rifare: chiudendo si resta nell'elenco.
  await visit('#/file/recenti');
  page.location.hash = `${list}?vedi=${a}`;
  await viewing('a.txt');
  press('Chiudi', document.querySelector('.viewer')!);
  await viewing(null);
  await until('l\'indirizzo', () => page.location.hash === list);
  await back('#/file/recenti');
});

test('tornando indietro si ritrova l\'elenco com\'era: quante righe, a che punto, su quale voce', async (t) => {
  const { nass, marco, work } = await studio(t);
  for (let i = 1; i <= 250; i++) nass.file(marco.id, `File ${i}.txt`, [work], { modifiedAt: Date.now() - i * 1000 });
  await openFiles(t, nass, marco, `#/file/classe/${work}`);
  // La fine si avvicina: arrivano anche gli altri, una pagina alla volta.
  await until('tutti', () => names().length === 250);
  const asked = reads().filter((path) => path.includes('class='));
  assert.ok(asked[0]!.endsWith('&sort=modified&order=desc&limit=100') && asked.length >= 3 && asked.length <= 6, asked.join('\n'));
  assert.equal(new Set(names()).size, 250);
  const scroller = document.querySelector('.files-scroll')!;
  link('File 180.txt').focus();
  scroller.scrollTop = 6000;
  scroller.fire('scroll');
  byId('riquadro-recent').click();
  await arrived('#/file/recenti');
  assert.equal(document.querySelector('.files-scroll')!.scrollTop, 0, 'un elenco nuovo parte dalla cima');
  assert.equal(document.activeElement.tagName, 'H1');
  await back(`#/file/classe/${work}`);
  assert.deepEqual([names().length, scroller.scrollTop, focused()], [250, 6000, 'File 180.txt']);
  // Anche ricaricando la pagina: la cronologia sa quante righe servono.
  const state = page.history.state;
  assert.deepEqual([state.files.rows, state.files.at, state.files.focus], [250, 6000, entry('File 180.txt').getAttribute('data-id')]);
  assert.ok(!JSON.stringify(state).includes('File 180'), 'nella cronologia non restano nomi');
  // Mentre si era altrove ne è arrivato uno in cima: ciò che si guardava resta dov'era, una riga più giù.
  byId('riquadro-recent').click();
  await arrived('#/file/recenti');
  await marco.upload('Nuovo.txt', 'x', { class_ids: [work] });
  await until('tra i recenti', () => names()[0] === 'Nuovo.txt');
  await back(`#/file/classe/${work}`);
  await until('quello nuovo', () => names()[0] === 'Nuovo.txt' && names().length === 251);
  assert.deepEqual([scroller.scrollTop, focused()], [6050, 'File 180.txt']);
});

test('tornando dove non si era su nessuna voce il fuoco va sul titolo', async (t) => {
  const { nass, marco, work } = await studio(t);
  nass.file(marco.id, 'a.txt', [work]);
  await openFiles(t, nass, marco, '#/file/recenti');
  await visit(`#/file/classe/${work}`);
  link('a.txt').focus();
  await back('#/file/recenti');
  assert.equal(document.activeElement.tagName, 'H1');
  // Verso la schermata iniziale è lo stesso.
  await visit('#/file');
  await visit('#/file/recenti');
  link('a.txt').focus();
  await back('#/file');
  assert.equal(document.activeElement.tagName, 'H1');
});

test('se il browser non accetta altre scritture nella cronologia si va lo stesso dove si è chiesto', async (t) => {
  const { nass, marco, work } = await studio(t);
  nass.file(marco.id, 'a.txt', [work]);
  await openFiles(t, nass, marco, '#/file/recenti');
  // Safari: più di cento in dieci secondi. L'indirizzo della cornice non passa da qui.
  const { replaceState } = page.history;
  page.history.replaceState = (state: any, ...rest) => {
    if (state?.files) throw new DOMException('Attempt to use history.replaceState() more than 100 times per 10 seconds', 'SecurityError');
    replaceState.call(page.history, state, ...rest);
  };
  t.after(() => void (page.history.replaceState = replaceState));
  link('a.txt').focus();
  key('End');
  byId('riquadro-trash').click();
  await arrived('#/file/cestino');
  await shows('Il cestino è vuoto');
});

test('aprendo da un segnalibro una cartella dentro un\'altra, il riquadro mostra dove si è', async (t) => {
  const { nass, marco } = await studio(t);
  const home = await folder(marco, 'Casa');
  const bills = await folder(marco, 'Bollette', home);
  const year = await folder(marco, '2026', bills);
  await openFiles(t, nass, marco, `#/file/cartella/${year}`);
  const tree = () => pane().slice(pane().indexOf('Le mie cartelle') + 1, pane().indexOf('Cestino'));
  assert.deepEqual(tree(), ['Casa', 'Bollette', '2026']);
  assert.equal(byId(`riquadro-${year}`).getAttribute('aria-current'), 'page');
  // Un ramo chiuso a mano resta chiuso, anche se intanto cambia altro.
  press('Chiudi Casa');
  await folder(marco, 'Ufficio');
  await until('la cartella nuova', () => tree().includes('Ufficio'));
  await folder(marco, 'Zoo');
  await until('e un\'altra', () => tree().includes('Zoo'));
  assert.deepEqual(tree(), ['Casa', 'Ufficio', 'Zoo']);
  // Se la cartella aperta va altrove, il riquadro la segue.
  await marco.ok(200, 'PATCH', `/folders/${year}`, { parent_id: null });
  await until('spostata', () => tree().includes('2026'));
  assert.deepEqual(tree(), ['2026', 'Casa', 'Ufficio', 'Zoo']);
});

test('creata una cartella dal riquadro, il fuoco torna sul suo «+»', async (t) => {
  const { nass, marco } = await studio(t);
  await openFiles(t, nass, marco, '#/file/recenti');
  const add = byId('nuova-cartella');
  add.focus();
  add.click();
  const sheet = await windowed('Nuova cartella');
  set(control('Nome', sheet), 'Casa');
  sheet.querySelector('form')!.fire('submit');
  await until('nel riquadro', () => pane().includes('Casa'));
  await settled();
  assert.equal(document.activeElement.id, 'nuova-cartella');
  assert.equal(document.querySelectorAll('#nuova-cartella').length, 1);
  writes();
});

test('le miniature che la rete non ha portato arrivano quando torna', async (t) => {
  const { nass, marco, photos } = await studio(t);
  nass.file(marco.id, 'mare.jpg', [photos]);
  nass.ctx.db.run('UPDATE files SET has_thumbnail = 1');
  // Si riprova dopo cinque secondi: qui dopo un attimo.
  const { setTimeout: later } = globalThis;
  globalThis.setTimeout = ((work: () => void, delay?: number, ...rest: []) => later(work, delay === 5000 ? 30 : delay, ...rest)) as typeof setTimeout;
  t.after(() => void (globalThis.setTimeout = later));
  await openFiles(t, nass, marco, '#/file/cartelle');
  let asked = 0;
  network.intercept = (_, path) => {
    if (!path.includes('/thumbnail')) return undefined;
    return ++asked < 3 ? offline() : new Response('foto');
  };
  await visit(`#/file/classe/${photos}`);
  await until('la miniatura', () => entry('mare.jpg').querySelector('.thumb img'));
  assert.equal(asked, 3);
});

test('un brano suona, con gli altri dell\'elenco; nel cestino e per chi non ha la musica si guarda', async (t) => {
  const { nass, marco, work } = await studio(t);
  const songs = Array.from({ length: 3 }, (_, i) => nass.file(marco.id, `Brano ${i}.mp3`, [work], { modifiedAt: ago(i) }));
  nass.file(marco.id, 'Testo.txt', [work], { modifiedAt: ago(0.5) });
  await openFiles(t, nass, marco, `#/file/classe/${work}`);
  // Anche con un doppio clic: il secondo non apre il lettore grande.
  for (const detail of [1, 2]) click('Brano 1.mp3', '.entry-link', { detail });
  await until('suona', () => entry('Brano 1.mp3').getAttribute('data-sound'));
  assert.ok(!document.querySelector('.stage')?.visible);
  assert.equal(link('Brano 1.mp3').getAttribute('aria-current'), 'true');
  assert.equal(page.location.hash, `#/file/classe/${work}`, 'l\'elenco resta dov\'era');
  assert.equal(viewed(), null);
  press('Avanti', document.querySelector('.player-center')!);
  await until('il seguente dell\'elenco', () => entry('Brano 2.mp3').getAttribute('data-sound'));
  assert.equal(entry('Brano 1.mp3').getAttribute('data-sound'), null);
  await marco.ok(200, 'POST', '/files/batch', { op: 'trash', ids: [songs[0]] });
  await visit('#/file/cestino');
  click('Brano 0.mp3', '.entry-link');
  await viewing('Brano 0.mp3');
  assert.equal(page.location.hash, `#/file/cestino?vedi=${songs[0]}`);
  // Chi non ha la musica lo ascolta nell'anteprima.
  const quiet = nass.user('sofia', { music: false });
  nass.grant(quiet.id, work, 'v---');
  await openFiles(t, nass, quiet, `#/file/classe/${work}`);
  click('Brano 2.mp3', '.entry-link');
  await viewing('Brano 2.mp3');
});

// ---------------------------------------------------------------- Scegliere più file

test('«Seleziona tutto» prende tutte le pagine, non solo ciò che si vede', async (t) => {
  const { nass, marco, work } = await studio(t);
  for (let i = 1; i <= 250; i++) nass.file(marco.id, `File ${i}.txt`, [work], { modifiedAt: Date.now() - i * 1000 });
  const hold = Promise.withResolvers<void>();
  await openFiles(t, nass, marco, '#/file/da-sistemare');
  await until('tutti', () => names().length === 250);
  await visit(`#/file/classe/${work}`);
  network.intercept = (_, path) => (path.includes('cursor') ? hold.promise : undefined);
  await pick('ordine', 'Nome');
  await until('la prima pagina', () => names().length === 100 && names()[0] === 'File 1.txt');
  await pick('altro', 'Seleziona');
  assert.equal(document.querySelector('.selection-title')!.textContent, 'Scegli i file');
  assert.deepEqual(commands(), ['(Sposta)', '(Classi)', '(Scarica)', '(Elimina)']);
  press('Seleziona tutto', document.querySelector('.selection')!);
  await pause(20);
  assert.equal(chosen().length, 0, 'finché non ci sono tutti non finge di averli scelti');
  hold.resolve();
  await shows('250 file scelti');
  assert.equal(chosen().length, 250);
  assert.deepEqual(commands(), ['Sposta', 'Classi', 'Scarica', 'Elimina']);
  press('Deseleziona');
  assert.deepEqual([chosen(), document.querySelector('.selection-title')!.textContent], [[], 'Scegli i file'], 'si continua a scegliere');
  press('Fine');
  assert.ok(!document.querySelector('.selection')!.visible);
  verify();
});

test('«Seleziona tutto» si ferma con Esc, e non copre ciò che si è scelto intanto', async (t) => {
  const { nass, marco, work } = await studio(t);
  for (let i = 1; i <= 150; i++) nass.file(marco.id, `File ${i}.txt`, [work], { modifiedAt: Date.now() - i * 1000 });
  await openFiles(t, nass, marco, '#/file/cartelle');
  let hold = Promise.withResolvers<void>();
  network.intercept = (_, path) => (path.includes('cursor') ? hold.promise : undefined);
  page.location.hash = `#/file/classe/${work}`;
  await until('la prima pagina', () => names().length === 100);
  link('File 1.txt').focus();
  key('a', { metaKey: true });
  await pause(20);
  assert.equal(key('Escape'), true, 'non c\'è ancora nulla di scelto: il tasto resta anche del browser');
  hold.resolve();
  await until('tutti arrivati', () => names().length === 150);
  await pause(50);
  assert.deepEqual(chosen(), [], 'si era rinunciato');

  hold = Promise.withResolvers();
  page.location.hash = '#/file/recenti';
  await until('la prima pagina', () => names().length === 100);
  const [first, , third] = names();
  link(first!).focus();
  key('a', { metaKey: true });
  await pause(20);
  click(third!, '.entry-check input');
  hold.resolve();
  await until('tutti arrivati', () => names().length === 150);
  await pause(50);
  assert.deepEqual(chosen(), [third], 'vale l\'ultima cosa fatta');
});

test('i comandi degli scelti sono spenti solo se non valgono per nessuno, e poi restano scelti i rifiutati', async (t) => {
  const { nass, anna, marco, work, seen } = await studio(t);
  const files = [nass.file(marco.id, 'mio.txt', [work], { modifiedAt: ago(1) }), nass.file(anna.id, 'bando.pdf', [seen], { modifiedAt: ago(2) }), nass.file(anna.id, 'altrui.txt', [work], { modifiedAt: ago(3) })];
  await openFiles(t, nass, marco, '#/file/recenti');
  click('bando.pdf', '.entry-check input');
  assert.deepEqual([chosen(), commands()], [['bando.pdf'], ['Sposta', '(Classi)', 'Scarica', '(Elimina)']], 'lo può solo guardare e tenere nelle sue cartelle');
  assert.equal(control('Elimina', document.querySelector('.selection')!).title, 'Non puoi eliminare questi file');
  click('mio.txt', '.entry-text', { metaKey: true });
  assert.deepEqual([chosen().sort(), commands()], [['bando.pdf', 'mio.txt'], ['Sposta', 'Classi', 'Scarica', 'Elimina']]);
  press('Elimina', document.querySelector('.selection')!);
  const question = await windowed('Eliminare “mio.txt”?');
  assert.ok(read(question).includes('1 altro non lo puoi eliminare e resta dov\'è.'), read(question));
  refuse(question);
  await settled();
  assert.equal(chosen().length, 2, 'ci si ripensa: la scelta resta');
  // Chi amministra gli toglie il file di mezzo proprio adesso: solo lui resta scelto, e resta dov'è.
  click('altrui.txt', '.entry-text', { ctrlKey: true });
  await folder(marco, 'Mie');
  await until('la cartella', () => pane().includes('Mie'));
  network.intercept = (method, path) => (method === 'POST' && path === '/files/batch' ? new Response(JSON.stringify({ ok: files.slice(0, 2), failed: [{ id: files[2], code: 'forbidden', message: 'Non hai il permesso di farlo.' }] })) : undefined);
  press('Sposta', document.querySelector('.selection')!);
  const sheet = await windowed('Sposta 3 file');
  sheet.all('.folder-option').find((one) => one.textContent.includes('Mie'))!.click();
  press('Sposta qui', sheet);
  const report = await until('chi non si è mosso', () => document.querySelectorAll('dialog').find((one) => read(one).includes('altrui.txt')));
  assert.ok(read(report).includes('Non hai il permesso di farlo.'));
  press('OK', report);
  await settled();
  network.intercept = null;
  await until('resta scelto il rifiutato', () => chosen().join() === 'altrui.txt');
  press('Fine');
  writes();
});

test('scegliendo, ciò che sparisce esce dalla scelta e gli altri restano', async (t) => {
  const { nass, marco, work } = await studio(t);
  const [a] = ['a.txt', 'b.txt', 'c.txt', 'd.txt'].map((name, i) => nass.file(marco.id, name, [work], { modifiedAt: ago(i) }));
  await openFiles(t, nass, marco, `#/file/classe/${work}`);
  click('a.txt', '.entry-check input');
  click('c.txt', '.entry-text', { shiftKey: true });
  assert.deepEqual(chosen(), ['a.txt', 'b.txt', 'c.txt']);
  assert.equal(document.querySelector('thead input')!.checked, false);
  await marco.ok(200, 'POST', '/files/batch', { op: 'trash', ids: [a] });
  await listed('b.txt', 'c.txt', 'd.txt');
  assert.deepEqual([chosen(), document.querySelector('.selection-title')!.textContent], [['b.txt', 'c.txt'], '2 file scelti']);
  // La casella in cima li prende tutti, e poi li lascia.
  const all = document.querySelector('thead input')!;
  all.click();
  await until('tutti', () => chosen().length === 3);
  assert.equal(all.checked, true);
  all.click();
  assert.deepEqual([chosen(), document.querySelector('.selection')!.visible], [[], false]);
});

// ---------------------------------------------------------------- Da classificare, cestino

test('da classificare: si scelgono i file, poi la classe che vale per tutti loro', async (t) => {
  const { nass, marco, work, photos, own } = await studio(t);
  const files = ['uno.txt', 'due.jpg', 'tre.jpg'].map((name) => nass.file(marco.id, name));
  await openFiles(t, nass, marco, '#/file/da-classificare');
  const go = () => document.querySelector('.assignment')!.querySelector('.primary')!;
  const reason = () => document.querySelector('.assignment')!.all('[role=status]')[0]!.textContent;
  assert.deepEqual([go().textContent, go().disabled, reason()], ['Assegna', true, 'Scegli i file da mettere nella stessa classe.']);
  assert.ok(!document.getElementById('altro') && !document.getElementById('aggiungi'));
  assert.ok(!read(entry('uno.txt')).includes('Da classificare'), 'ripeterlo su ogni riga non direbbe nulla');
  // Toccare una riga, ovunque, vuol dire sceglierla; l'occhio la apre senza cambiare la scelta.
  click('due.jpg', '.entry-link');
  click('tre.jpg');
  assert.deepEqual([chosen().sort(), go().textContent, reason()], [['due.jpg', 'tre.jpg'], 'Assegna a 2 file', 'Ora scegli la classe.']);
  control('Apri uno.txt').click();
  await viewing('uno.txt');
  page.history.back();
  await viewing(null);
  assert.equal(chosen().length, 2);
  const classes = document.querySelector('.assignment')!;
  assert.deepEqual(classes.all('.class-option').map((one) => one.textContent), ['Lavoro', 'Foto', 'Diario'], 'solo quelle in cui può aggiungere');
  set(control('Foto', classes), true);
  assert.deepEqual([go().disabled, reason()], [false, '']);
  go().click();
  go().click();
  await toast('2 file in Foto');
  await listed('uno.txt');
  assert.deepEqual(writes().map(({ body }) => [body.op, body.class_ids.length]), [['classify', 1]], 'due clic, una volta sola');
  assert.equal(classes.all('input').filter((one) => one.checked).length, 0, 'il gruppo seguente può volere altre classi');
  // Una personale: si legge chi lo vedrà.
  click('uno.txt');
  set(control('Diario', classes), true);
  assert.ok(read(classes).includes('Diario: la vedi tu e chi amministra il server.'));
  go().click();
  await shows('Tutto classificato');
  assert.ok(text().includes('I file che copi dall\'app File del telefono senza scegliere una classe arrivano qui.'));
  assert.ok(!document.querySelector('.assignment')!.visible, 'finito: le classi non servono più');
  press('Torna all\'archivio');
  await arrived('#/file');
  const kept = await Promise.all(files.map(async (id) => (await marco.ok(200, 'GET', `/files/${id}`)).class_ids[0]));
  assert.deepEqual(kept, [own, photos, photos]);
  assert.ok(work);
});

test('se intanto si perde una delle classi scelte non resta scelta nemmeno l\'altra', async (t) => {
  const { nass, anna, marco, own } = await studio(t);
  nass.file(marco.id, 'uno.txt');
  await openFiles(t, nass, marco, '#/file/da-classificare');
  const classes = document.querySelector('.assignment')!;
  const picked = () => classes.all('.class-option').filter((one) => one.querySelector('input')!.checked).map((one) => one.textContent);
  set(control('Diario', classes), true);
  set(control('Lavoro', classes), true);
  assert.deepEqual(picked(), ['Lavoro', 'Diario']);
  await anna.ok(200, 'PUT', `/admin/users/${marco.id}/grants`, { grants: [{ class_id: own, view: true, add: false, edit: 'none', delete: 'none' }] });
  await until('le classi di adesso', () => !read(classes).includes('Diario'));
  assert.deepEqual(picked(), [], 'senza la personale lo vedrebbero tutti');
  // Senza nessuna classe si legge perché.
  const none = (await anna.ok(200, 'GET', '/admin/classes')).items.map(({ id }: any) => ({ class_id: id, view: false, add: false, edit: 'none', delete: 'none' }));
  await anna.ok(200, 'PUT', `/admin/users/${marco.id}/grants`, { grants: none });
  await shows('Chi amministra il server non ti ha ancora dato una classe in cui aggiungere.');
  assert.ok(!classes.querySelector('.primary')!.visible);
  assert.deepEqual(names(), ['uno.txt'], 'il suo file lo vede ancora');
});

test('il cestino: chi ha eliminato, quando sparisce, riprendere, eliminare per sempre', async (t) => {
  const { nass, anna, marco, work, photos } = await studio(t);
  nass.grant(marco.id, photos, 'va**');
  const files = [nass.file(marco.id, 'mio.txt', [work]), nass.file(anna.id, 'suo.jpg', [photos]), nass.file(anna.id, 'solo di Anna.txt', [work])];
  const home = await folder(marco, 'Casa');
  await move(marco, [files[0]!], home);
  await marco.ok(200, 'POST', '/files/batch', { op: 'trash', ids: files.slice(0, 2) });
  await anna.ok(200, 'POST', '/files/batch', { op: 'trash', ids: files.slice(2) });
  await openFiles(t, nass, marco, '#/file/cestino');
  assert.deepEqual(names().sort(), ['mio.txt', 'suo.jpg'], 'solo ciò che avrebbe potuto eliminare');
  assert.equal(spoken('suo.jpg'), 'suo.jpg, eliminato da te, sparisce tra 30 giorni, 20 byte, di Anna');
  assert.ok(text().includes('Dopo 30 giorni i file spariscono da soli.'));
  assert.ok(!document.getElementById('svuota') && !document.getElementById('aggiungi'));
  entry('suo.jpg').all('.entry-more button').at(-1)!.click();
  const changes = async () => (await menu()).filter((one) => /Ripristina|sempre|Sposta|Classi|Rinomina/.test(one));
  assert.deepEqual(await changes(), ['Ripristina'], 'per sempre lo può eliminare solo chi l\'ha messo, o chi amministra');
  document.querySelector('.popup:popover-open')!.hidePopover();
  await settled();
  entry('mio.txt').all('.entry-more button').at(-1)!.click();
  assert.deepEqual(await changes(), ['Ripristina', 'Elimina per sempre']);
  document.querySelector('.popup:popover-open')!.hidePopover();
  await settled();
  // Più d'uno insieme.
  click('suo.jpg', '.entry-check input');
  assert.deepEqual(commands(), ['Ripristina', '(Elimina per sempre)']);
  click('mio.txt', '.entry-check input');
  assert.deepEqual(commands(), ['Ripristina', 'Elimina per sempre']);
  press('Fine');
  press('Ripristina mio.txt');
  await toast('“mio.txt” è tornato al suo posto');
  await listed('suo.jpg');
  assert.equal((await marco.ok(200, 'GET', `/files/${files[0]}`)).folder_id, home, 'nella cartella in cui era');
  writes();

  // Chi amministra vede tutto, e può svuotarlo.
  await openFiles(t, nass, anna, '#/file/cestino');
  assert.deepEqual(names().sort(), ['solo di Anna.txt', 'suo.jpg']);
  assert.match(spoken('suo.jpg'), /eliminato da Marco/);
  byId('svuota').click();
  const question = await windowed('Svuotare il cestino?');
  assert.ok(read(question).includes('2 file spariscono dal server per sempre, compresi quelli eliminati dagli altri. Non si può annullare.'));
  press('Svuota il cestino', question);
  await shows('Il cestino è vuoto');
  await until('il pulsante non serve più', () => !document.getElementById('svuota'));
  writes();
});

// ---------------------------------------------------------------- Cercare

test('la ricerca aperta senza cercare nulla: ciò che cambia intanto non la disturba, e poi segue le novità', async (t) => {
  const { nass, anna, marco, work } = await studio(t);
  const id = nass.file(marco.id, 'Casa.pdf', [work]);
  await openFiles(t, nass, marco, '#/file/cerca');
  await shows('Cerca in una classe');
  const rename = (name: string) => anna.ok(200, 'PATCH', `/files/${id}`, { name });
  await rename('Casa nuova.pdf');
  await pause(300);
  byId('cerca-file').focus();
  byId('cerca-file').value = 'casa';
  byId('cerca-file').fire('input');
  await listed('Casa nuova.pdf');
  await rename('Casa vecchia.pdf');
  await listed('Casa vecchia.pdf');
});

test('cercare: mentre si scrive si propongono filtri e cartelle, e le parole non restano nell\'indirizzo', async (t) => {
  const { nass, marco, work, photos } = await studio(t);
  const home = await folder(marco, 'Casa');
  await folder(marco, 'Fotocopie', home);
  nass.file(marco.id, 'Fotografia di casa.jpg', [photos]);
  nass.file(marco.id, 'Contratto casa.pdf', [work], { modifiedAt: Date.now() + DAY });
  await openFiles(t, nass, marco);
  const field = () => byId('cerca-file');
  const type = (value: string) => {
    field().focus();
    field().value = value;
    field().fire('input');
  };
  writes();
  for (const part of ['c', 'ca', 'cas', 'casa']) type(part);
  await until('la ricerca', () => page.location.hash === '#/file/cerca');
  await arrived('#/file/cerca');
  assert.deepEqual(names(), ['Casa/', 'Contratto casa.pdf', 'Fotografia di casa.jpg']);
  assert.deepEqual(reads().filter((path) => path.includes('query')), ['/files?query=casa&sort=recent&order=desc&limit=100'], 'una richiesta sola, quando ci si ferma');
  assert.deepEqual([title(), about(), document.activeElement.id], ['“casa”', ['2 file'], 'cerca-file']);
  assert.ok(!page.location.hash.includes('casa') && !document.title.includes('undefined'));
  assert.equal(spoken('Casa'), 'Cartella Casa, in Le mie cartelle, 1 cartella');

  type('foto');
  await listed('Fotocopie/', 'Fotografia di casa.jpg');
  const hints = () => document.querySelectorAll('.hint-groups button').map((one) => one.textContent);
  assert.deepEqual(hints(), ['Foto', 'Tipo: Immagini']);
  assert.equal(spoken('Fotocopie'), 'Cartella Fotocopie, in Casa, Vuota');
  // Un filtro prende il posto di ciò che si stava scrivendo, e si continua a scrivere.
  document.querySelector('.hint-groups')!.querySelector('button')!.click();
  await listed('Fotografia di casa.jpg');
  assert.deepEqual([page.location.hash, field().value, title(), document.activeElement.id, hints()], [`#/file/cerca?classe=${photos}`, '', 'Foto', 'cerca-file', []]);
  await pick('filtro-tipo', 'Documenti');
  await shows('Nessun file con questi filtri');
  assert.ok(text().includes('Hai cercato solo tra i file scelti dai filtri.'));
  press('Cerca in tutto l\'archivio', document.querySelector('.blank')!);
  await shows('Cerca in una classe');
  assert.equal(page.location.hash, '#/file/cerca');
  type('zebra');
  await shows('Nessun risultato per “zebra”');

  // Aperto un risultato, indietro si ritrova ciò che si cercava; ancora indietro, la schermata di prima.
  type('contratto');
  await listed('Contratto casa.pdf');
  click('Contratto casa.pdf', '.entry-link');
  await viewing('Contratto casa.pdf');
  page.history.back();
  await viewing(null);
  assert.deepEqual([field().value, title(), names()], ['contratto', '“contratto”', ['Contratto casa.pdf']]);
  byId('riquadro-recent').click();
  await arrived('#/file/recenti');
  assert.equal(field().value, '');
  await back('#/file/cerca');
  assert.deepEqual([field().value, names()], ['contratto', ['Contratto casa.pdf']]);
  await back('#/file');
  assert.equal(field().value, '');
});

test('tanti risultati di più tipi si dividono; scelto un ordine tornano insieme', async (t) => {
  const { nass, marco, work } = await studio(t);
  ['x 1.mp3', 'x 2.jpg', 'x 3.mp3', 'x 4.txt', 'x 5.jpg', 'x 6.txt', 'x 7.txt'].forEach((name, i) => nass.file(marco.id, name, [work], { modifiedAt: Date.now() + (10 - i) * 60_000 }));
  await openFiles(t, nass, marco, '#/file/cerca');
  set(byId('cerca-file'), 'x');
  await listed('x 1.mp3', 'x 3.mp3', 'x 2.jpg', 'x 5.jpg', 'x 4.txt', 'x 6.txt', 'x 7.txt');
  assert.deepEqual(document.querySelectorAll('.entries-title').filter((one) => one.visible).map((one) => one.textContent), ['Audio', 'Immagini', 'Documenti']);
  verify();
  await pick('ordine', 'Nome');
  await listed('x 1.mp3', 'x 2.jpg', 'x 3.mp3', 'x 4.txt', 'x 5.jpg', 'x 6.txt', 'x 7.txt');
  assert.equal(document.querySelectorAll('.entries-title').filter((one) => one.visible).length, 0);
  // Andando altrove e tornando si ritrova l'ordine scelto; con altre parole si riparte dai più recenti.
  byId('riquadro-recent').click();
  await arrived('#/file/recenti');
  await back('#/file/cerca');
  await listed('x 1.mp3', 'x 2.jpg', 'x 3.mp3', 'x 4.txt', 'x 5.jpg', 'x 6.txt', 'x 7.txt');
  set(byId('cerca-file'), 'txt');
  await listed('x 4.txt', 'x 6.txt', 'x 7.txt');
});

// ---------------------------------------------------------------- Ciò che cambia mentre si guarda

test('un altro aggiunge, rinomina, elimina: l\'elenco si aggiorna e non perde né il fuoco né la scelta', async (t) => {
  const { nass, anna, marco, work } = await studio(t);
  nass.grant(marco.id, work, 'va**');
  const files = ['a.txt', 'b.txt', 'c.txt', 'd.txt'].map((name, i) => nass.file(marco.id, name, [work], { modifiedAt: ago(i + 1) }));
  await openFiles(t, nass, marco, `#/file/classe/${work}`);
  click('d.txt', '.entry-check input');
  link('c.txt').focus();
  const kept = entry('c.txt');
  await anna.upload('nuovo.txt', 'x', { class_ids: [work] });
  await listed('nuovo.txt', 'a.txt', 'b.txt', 'c.txt', 'd.txt');
  assert.equal(entry('c.txt'), kept, 'chi non è cambiato resta lo stesso elemento');
  assert.deepEqual([focused(), chosen()], ['c.txt', ['d.txt']]);
  await until('il numero nuovo', () => about().join() === '5 file');
  // La riga su cui ci si trova cambia nome: il fuoco resta suo.
  await anna.ok(200, 'PATCH', `/files/${files[2]}`, { name: 'cambiato.txt' });
  await until('il nome nuovo', () => names().includes('cambiato.txt'));
  assert.equal(focused(), 'cambiato.txt');
  // La sua riga sparisce: il fuoco passa a quella che ne prende il posto.
  await anna.ok(200, 'POST', '/files/batch', { op: 'trash', ids: [files[2]] });
  await until('una in meno', () => names().length === 4);
  assert.deepEqual([focused(), chosen()], ['d.txt', ['d.txt']]);
  await anna.ok(200, 'POST', '/files/batch', { op: 'trash', ids: [files[3]] });
  await until('una in meno', () => names().length === 3);
  assert.deepEqual([focused(), document.querySelector('.selection')!.visible], ['b.txt', false], 'era l\'ultima: si torna alla precedente, e non resta nulla di scelto');
  verify();
});

test('la cartella che si guarda viene eliminata altrove, o cambia nome', async (t) => {
  const { nass, marco, work } = await studio(t);
  const home = await folder(marco, 'Casa');
  const bills = await folder(marco, 'Bollette', home);
  await move(marco, [nass.file(marco.id, 'luce.pdf', [work])], bills);
  await openFiles(t, nass, marco, `#/file/cartella/${bills}`);
  await marco.ok(200, 'PATCH', `/folders/${home}`, { name: 'Appartamento' });
  await until('il percorso nuovo', () => read(document.querySelector('.path')!).includes('Appartamento'));
  await marco.ok(200, 'PATCH', `/folders/${bills}`, { name: 'Fatture' });
  await until('il titolo nuovo', () => title() === 'Fatture');
  expected.add('GET /files?folder=…&sort=name&order=asc&limit=100 404');
  await marco.fetch(`/folders/${home}`, { method: 'DELETE' });
  await shows('Questa cartella non c\'è più');
  await until('qui non si aggiunge più nulla', () => !document.getElementById('aggiungi') && !document.getElementById('altro'));
  // Eliminata da qui, invece, si va dove stava.
  const outer = await folder(marco, 'Fuori');
  const inner = await folder(marco, 'Dentro', outer);
  await visit(`#/file/cartella/${inner}`);
  await until('la cartella', () => title() === 'Dentro');
  await pick('altro', 'Elimina cartella');
  press('Elimina cartella', await windowed('Eliminare la cartella “Dentro”?'));
  await arrived(`#/file/cartella/${outer}`);
  await toast('Cartella eliminata');
  assert.equal(title(), 'Fuori');
  writes();
});

test('cambiano i permessi: ciò che non si può più vedere sparisce, ciò che si può fare compare', async (t) => {
  const { nass, anna, marco, work, seen } = await studio(t);
  nass.file(anna.id, 'bando.pdf', [seen]);
  const grant = (id: string, more: object) => anna.ok(200, 'PUT', `/admin/users/${marco.id}/grants`, { grants: [{ class_id: id, view: true, add: false, edit: 'none', delete: 'none', ...more }] });
  await openFiles(t, nass, marco, `#/file/classe/${seen}`);
  assert.ok(!document.getElementById('aggiungi'));
  await grant(seen, { add: true, edit: 'all', delete: 'all' });
  await until('ora può aggiungere', () => document.getElementById('aggiungi'));
  click('bando.pdf', '.entry-check input');
  await until('e modificare', () => commands().join() === 'Sposta,Classi,Scarica,Elimina');
  await grant(seen, { view: false });
  await shows('Questa classe non c\'è più');
  assert.deepEqual([names(), title(), !!document.getElementById('aggiungi')], [[], 'Classe', false]);
  assert.ok(!pane().includes('Bandi'));
  // Un filtro con quella classe si toglie da solo.
  await grant(seen, {});
  await until('di nuovo', () => pane().includes('Bandi 1'));
  await visit(`#/file/classe/${work}?classe=${seen}`);
  await grant(seen, { view: false });
  await until('il filtro non c\'è più', () => page.location.hash === `#/file/classe/${work}`);
});

test('un file in più non fa rileggere tutto da capo, e tanti insieme fanno poche letture', async (t) => {
  const { nass, marco, work } = await studio(t);
  nass.file(marco.id, 'a.txt', [work]);
  await openFiles(t, nass, marco, `#/file/classe/${work}`);
  reads();
  await Promise.all(Array.from({ length: 30 }, (_, i) => marco.upload(`arrivato ${i}.txt`, 'x', { class_ids: [work] })));
  await until('tutti', () => names().length === 31);
  await pause(900);
  const count = reads().length;
  assert.ok(count >= 1 && count <= 4, `${count} letture per trenta file`);
});

// ---------------------------------------------------------------- La rete

test('il server non risponde: si dice, si può riprovare, e ciò che si vedeva resta', async (t) => {
  const { nass, marco, work, photos } = await studio(t);
  for (let i = 1; i <= 130; i++) nass.file(marco.id, `File ${i}.txt`, [work], { modifiedAt: Date.now() - i * 1000 });
  nass.file(marco.id, 'foto.jpg', [photos]);
  await openFiles(t, nass, marco);
  let isDown = true;
  network.intercept = (method, path) => (isDown && path.startsWith('/files?') ? offline() : undefined);
  page.location.hash = `#/file/classe/${work}`;
  await shows('Server non raggiungibile');
  assert.ok(text().includes('Il server non risponde. Controlla che sia acceso e che questo computer sia nella sua rete.'));
  assert.ok(!document.querySelector('.selection')!.visible);
  verify();
  control('Riprova').focus();
  isDown = false;
  press('Riprova');
  await until('la prima pagina', () => names().length >= 100);
  assert.notEqual(document.activeElement.tagName, 'BODY', 'il pulsante se n\'è andato, il fuoco no');

  // Manca la pagina seguente: ciò che è arrivato resta, e il motivo si legge in fondo.
  network.intercept = (method, path) => (isDown && path.includes('cursor') ? offline() : undefined);
  isDown = true;
  await pick('ordine', 'Nome');
  await shows('Riprova');
  assert.equal(names().length, 100);
  assert.ok(document.querySelector('.listing-rest')!.textContent.includes('Il server non risponde.'));
  isDown = false;
  press('Riprova', document.querySelector('.listing-rest')!);
  await until('anche gli altri', () => names().length === 130);

  // Con un elenco già a schermo, una rilettura che non riesce non lo tocca.
  network.intercept = (method, path) => (path.startsWith('/files?') ? offline() : undefined);
  await marco.upload('invisibile.txt', 'x', { class_ids: [work] });
  await until('ci ha provato', () => calls.some(({ path, status }) => path.startsWith('/files?class') && status === 0));
  await pause(50);
  assert.equal(names().length, 130);
  network.intercept = null;
});

test('un errore del server si legge com\'è, e le cartelle restano', async (t) => {
  const { nass, marco, work } = await studio(t);
  const home = await folder(marco, 'Casa');
  await folder(marco, 'Dentro', home);
  await move(marco, [nass.file(marco.id, 'uno.txt', [work])], home);
  await openFiles(t, nass, marco);
  expected.add('GET /files?folder=…&sort=name&order=asc&limit=100 500');
  let isBroken = true;
  network.intercept = (_, path) => (isBroken && path.startsWith(`/files?folder=${home}`) ? refusing(500, 'internal', 'Il server ha avuto un problema. Riprova tra poco.') : undefined);
  page.location.hash = `#/file/cartella/${home}`;
  await shows('Il server ha avuto un problema. Riprova tra poco.');
  assert.deepEqual(names(), ['Dentro/'], 'le cartelle si conoscono già: si può andare avanti');
  assert.ok(!text().includes('Qualcosa non va'), 'una riga, non una schermata');
  isBroken = false;
  press('Riprova');
  await listed('Dentro/', 'uno.txt');
});

test('cambiando filtro in fretta vince l\'ultimo, anche se il server risponde prima agli altri', async (t) => {
  const { nass, marco, work } = await studio(t);
  nass.file(marco.id, 'foto.jpg', [work]);
  nass.file(marco.id, 'testo.txt', [work]);
  await openFiles(t, nass, marco, `#/file/classe/${work}`);
  const slow = Promise.withResolvers<void>();
  network.intercept = (_, path) => (path.includes('kind=image') ? slow.promise : undefined);
  await pick('filtro-tipo', 'Immagini');
  assert.equal(names().length, 2, 'intanto restano quelli di prima');
  assert.equal(document.querySelector('.listing')!.hasAttribute('data-stale'), true, 'sbiaditi');
  await pick('filtro-tipo', 'Documenti');
  await listed('testo.txt');
  slow.resolve();
  await pause(60);
  assert.deepEqual([names(), document.querySelector('.listing')!.hasAttribute('data-stale')], [['testo.txt'], false]);
  await hides('foto.jpg');
});
