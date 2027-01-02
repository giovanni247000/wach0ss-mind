import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startNass, type Client, type Nass } from './help.ts';
import { check, control, key, page, pause, press, set, until, type Element } from './web-dom.ts';
import { byId, calls, expected, hides, network, shows, text, toast, writes } from './web-real.ts';
import { entries, load, offline, openDesk, refusing, settled, starter, windowed } from './web-viewer-desk.ts';

// L'anteprima: sfogliare, ciò che cambia mentre si guarda, i contenuti di ogni tipo, le informazioni. Il server è vero; immagini, video e audio li fa arrivare la prova, come farebbe il browser.

const { document } = page;
const messages = () => byId('messaggi');
const viewer = () => document.querySelector('.viewer');
const opened = () => until('l\'anteprima', viewer) as Promise<Element>;
/** Il file che si sta guardando. */
const title = () => byId('viewer-title').textContent;
const titled = (name: string) => until(`si guarda ${name}`, () => title() === name);
/** Un comando si vede ma non si può usare. */
const isBarred = (label: string) => control(label).getAttribute('aria-disabled') === 'true';
const gone = () => until('l\'anteprima si chiude', () => !viewer());

/** Uno studio con una classe che usano tutti e due. */
async function studio(t: Parameters<typeof startNass>[0]): Promise<{ nass: Nass; anna: Client; marco: Client; work: string }> {
  const nass = await startNass(t);
  const [anna, marco] = [nass.user('anna', { role: 'admin' }), nass.user('marco')];
  return { nass, anna, marco, work: nass.klass('files', 'Lavoro', { [marco.id]: 'vaoo' }) };
}
const texts = (client: Client, names: string[], classIds: string[]) => Promise.all(names.map((name) => client.upload(name, `contenuto di ${name}`, { class_ids: classIds })));
/** Dà una misura al riquadro dell'immagine: qui nulla viene disegnato. */
function spread(width = 1000, height = 800): Element {
  const room = document.querySelector('.viewer-room')!;
  Object.assign(room, { clientWidth: width, clientHeight: height });
  return room;
}

// ---------------------------------------------------------------- Le regole, da sole

test('un testo si legge comunque sia scritto, e un file che non è testo si riconosce', async (t) => {
  const { nass, marco } = await studio(t);
  await openDesk(t, nass, marco);
  const { decode, isText, hasColumns } = await load('files/text');
  const bytes = (...parts: (string | number[])[]) => new Uint8Array(Buffer.concat(parts.map((part) => Buffer.from(part as string))));
  assert.equal(decode(bytes('Perché no?\r\nCosì\rva bene')), 'Perché no?\nCosì\nva bene');
  assert.equal(decode(bytes([0xef, 0xbb, 0xbf], 'città')), 'città');
  assert.equal(decode(new Uint8Array(Buffer.from('\ufeffcittà €', 'utf16le'))), 'città €');
  assert.equal(decode(new Uint8Array(Buffer.from('\ufeffcittà', 'utf16le').swap16())), 'città');
  assert.equal(decode(bytes('Citt', [0xe0], ' ', [0x80], ' 5', [0x92])), 'Città € 5’', 'un vecchio file di Windows');
  assert.equal(decode(bytes('PK', [0, 1, 2])), null);
  assert.equal(decode(new Uint8Array()), '');
  // L'inizio di un file grande può fermarsi a metà di una lettera.
  const cut = bytes('perché').subarray(0, -1);
  assert.deepEqual([decode(cut, true), decode(cut)], ['perch', 'perchÃ']);
  for (const [mime, isReadable] of [['text/plain', true], ['text/html', true], ['text/csv', true], ['application/json', true], ['application/xml', true], ['message/rfc822', true], ['application/pdf', false], ['image/svg+xml', false], ['application/zip', false]] as const) assert.equal(isText({ mime }), isReadable, mime);
  assert.deepEqual(['', 'txt', 'MD', 'csv', 'log', 'py'].map((ext) => hasColumns({ ext })), [false, false, false, true, true, true]);
});

test('ingrandire tiene fermo il punto scelto, e l\'immagine non si trascina via', async () => {
  const { WHOLE, doubled, frame, held, zoomed } = await load('files/viewer-zoom');
  const room = { width: 1000, height: 800 };
  const wide = frame({ width: 4000, height: 2000 }, room, 1);
  assert.deepEqual([wide.box, wide.most], [{ width: 1000, height: 500 }, 8], 'intera, e fino al doppio dei suoi pixel');
  assert.deepEqual(frame({ width: 100, height: 50 }, room, 1).box, { width: 100, height: 50 }, 'una foto piccola non si gonfia');
  assert.deepEqual(frame({ width: 100, height: 50 }, room, 1, true).box, { width: 1000, height: 500 }, 'un disegno sì');
  const near = zoomed(WHOLE, 2, { x: 200, y: 0 }, wide);
  assert.deepEqual(near, { scale: 2, x: -200, y: 0 }, 'ciò che stava a 200 dal centro ci sta ancora: 200 · 2 − 200');
  const small = zoomed(near, 0.1, { x: 0, y: 0 }, wide);
  assert.ok(small.scale === 1 && small.x === 0 && small.y === 0, 'mai più piccola di intera, e allora sta nel mezzo');
  assert.equal(zoomed(WHOLE, 100, { x: 0, y: 0 }, wide).scale, 8);
  assert.deepEqual(held({ scale: 2, x: 9999, y: 9999 }, wide), { scale: 2, x: 500, y: 100 });
  const filled = doubled(WHOLE, { x: 0, y: 0 }, wide);
  assert.equal(filled.scale, 2.5);
  assert.deepEqual(doubled(filled, { x: 0, y: 0 }, wide), WHOLE);
});

// ---------------------------------------------------------------- Sfogliare

test('si sfoglia l\'elenco da cui si è partiti, con i pulsanti e con le frecce, e chiudendo il fuoco torna dov\'era', async (t) => {
  const { nass, marco, work } = await studio(t);
  await texts(marco, ['a.txt', 'c.txt', 'd.txt'], [work]);
  nass.file(marco.id, 'b.mp3', [work]);
  const desk = await openDesk(t, nass, marco);
  const button = await starter();
  const app = byId('app') as Element & { inert?: boolean };
  assert.equal(desk.viewer.id, null);
  desk.open('a.txt');
  const element = await opened();
  assert.deepEqual([title(), desk.viewer.id, app.inert, element.getAttribute('aria-modal')], ['a.txt', desk.item('a.txt').id, true, 'true']);
  await shows('contenuto di a.txt');
  await shows('Le mie cartelle');
  assert.deepEqual([isBarred('File precedente'), isBarred('File seguente'), desk.moved.length], [true, false, 0]);
  check();
  control('File seguente').focus();
  press('File seguente');
  await shows('contenuto di c.txt');
  assert.deepEqual(desk.moved, ['c.txt'], 'il brano lo suona il lettore: qui si salta');
  assert.ok(document.activeElement === control('File seguente'), 'chi preme il pulsante ci resta sopra');
  key('ArrowRight');
  await shows('contenuto di d.txt');
  assert.ok(isBarred('File seguente'));
  key('ArrowRight');
  assert.equal(title(), 'd.txt');
  key('ArrowLeft');
  assert.deepEqual([title(), desk.moved], ['c.txt', ['c.txt', 'd.txt', 'c.txt']]);
  // L'indirizzo, scritto da chi l'ha aperta, lo dice di nuovo: non cambia nulla.
  desk.viewer.show(desk.item('c.txt').id);
  assert.deepEqual([title(), desk.moved.length], ['c.txt', 3]);
  key('Escape');
  await gone();
  assert.deepEqual([desk.closed, desk.viewer.id, app.inert], [1, null, false]);
  assert.ok(document.activeElement === button);
  desk.open('a.txt');
  await opened();
  press('Chiudi');
  await gone();
  assert.equal(desk.closed, 2);
  // Chi la chiude da fuori, per esempio tornando indietro, non riceve l'avviso.
  desk.open('a.txt');
  desk.viewer.close();
  assert.deepEqual([viewer(), desk.closed], [null, 2]);
});

test('la tastiera è sua: l\'elenco sotto non sente nulla, un menu aperto sì', async (t) => {
  const { nass, marco, work } = await studio(t);
  await texts(marco, ['a.txt', 'b.txt'], [work]);
  const desk = await openDesk(t, nass, marco);
  const heard: string[] = [];
  const listen = ({ key: name }: any) => void heard.push(name);
  document.addEventListener('keydown', listen);
  t.after(() => document.removeEventListener('keydown', listen));
  desk.open('a.txt');
  await opened();
  for (const name of ['ArrowDown', 'ArrowRight', 'x', ' ']) key(name);
  assert.deepEqual(heard, []);
  assert.equal(title(), 'b.txt');
  // Con Cmd le frecce sono del browser.
  key('ArrowLeft', { metaKey: true });
  assert.equal(title(), 'b.txt');
  // Anche se il fuoco è finito fuori, per esempio perché un messaggio è sparito.
  document.activeElement.blur();
  key('ArrowLeft');
  assert.equal(title(), 'a.txt');
  press('Altro');
  key('ArrowDown');
  key('ArrowRight');
  assert.equal(title(), 'a.txt', 'nel menu le frecce scorrono le voci');
  document.querySelector('.popup')!.hidePopover();
  await settled();
  key('Delete');
  const box = await windowed('Eliminare “a.txt”?');
  key('Escape');
  assert.equal(title(), 'a.txt', 'Esc è della finestra');
  press('Annulla', box);
  await settled();
  assert.deepEqual([writes(), title()], [[], 'a.txt']);
});

test('vicino alla fine si chiede il resto dell\'elenco, e un file arrivato dall\'indirizzo trova i suoi vicini', async (t) => {
  const { nass, marco, work } = await studio(t);
  await texts(marco, ['a.txt', 'b.txt', 'c.txt'], [work]);
  const desk = await openDesk(t, nass, marco);
  const all = desk.items;
  let asked = 0;
  // Le pagine arrivano una alla volta.
  desk.source.more = async () => {
    asked++;
    if (desk.items.length === all.length) return false;
    desk.items = all.slice(0, desk.items.length + 1);
    return true;
  };
  desk.items = all.slice(0, 1);
  const { openViewer } = await load('files/viewer');
  const one = openViewer(desk.source);
  // Non è ancora nell'elenco: lo si chiede al server, e intanto si cerca dove sta.
  one.show(all[2].id);
  assert.equal(one.id, all[2].id, 'già mentre si aspetta: chi tiene l\'elenco deve sapere di quale si parla');
  await until('il file', () => title() === 'c.txt');
  await until('i vicini', () => control('File precedente').visible && !isBarred('File precedente'));
  await until('l\'elenco è finito', () => asked === 3);
  key('ArrowLeft');
  key('ArrowLeft');
  assert.equal(title(), 'a.txt');
  key('ArrowRight');
  assert.equal(asked, 3, 'non ce ne sono altri: non si chiede più');
  one.close();
});

test('chi arriva da un indirizzo che non vale più lo legge, e se manca la rete può riprovare', async (t) => {
  const { nass, marco, work } = await studio(t);
  const [file] = await texts(marco, ['a.txt'], [work]);
  const desk = await openDesk(t, nass, marco);
  desk.items = [];
  expected.add('GET /files/… 404');
  desk.viewer.show('0'.repeat(26));
  await toast('Questo file non c\'è più, o non hai più il permesso di vederlo');
  await gone();
  assert.equal(desk.closed, 1);
  network.intercept = offline;
  desk.viewer.show(file!.id);
  await shows('Il file non è arrivato');
  await shows('Il server non risponde.');
  check();
  network.intercept = null;
  press('Riprova');
  await shows('contenuto di a.txt');
});

// ---------------------------------------------------------------- Ciò che cambia mentre si guarda

test('un file spostato resta aperto, e accanto ha ancora chi c\'era prima', async (t) => {
  const { nass, marco, work } = await studio(t);
  await texts(marco, ['a.txt', 'b.txt', 'c.txt', 'd.txt'], [work]);
  const folder = (await marco.ok(201, 'POST', '/folders', { name: 'Casa' })).id;
  const desk = await openDesk(t, nass, marco);
  desk.open('b.txt');
  await shows('contenuto di b.txt');
  const { id } = desk.item('b.txt');
  await desk.actions.move([desk.item('b.txt')], folder);
  await desk.reload();
  desk.items = desk.items.filter((item) => item.id !== id);
  desk.signal('files');
  await until('il posto nuovo', () => viewer()!.querySelector('.viewer-name p')!.textContent === 'Casa');
  assert.deepEqual([title(), isBarred('File precedente'), isBarred('File seguente')], ['b.txt', false, false]);
  key('ArrowRight');
  assert.equal(title(), 'c.txt');
  key('ArrowLeft');
  assert.equal(title(), 'a.txt', 'chi è uscito dall\'elenco non torna');
  // Rinominare la cartella cambia il posto.
  await desk.actions.move([desk.item('a.txt')], folder);
  await desk.reload();
  desk.signal('files');
  await until('in Casa', () => viewer()!.querySelector('.viewer-name p')!.textContent === 'Casa');
  await marco.ok(200, 'PATCH', `/folders/${folder}`, { name: 'Ufficio' });
  await desk.reload();
  desk.signal('folders');
  await until('in Ufficio', () => viewer()!.querySelector('.viewer-name p')!.textContent === 'Ufficio');
  writes();
});

test('un altro elimina ciò che si guarda: lo si dice, e si passa al seguente; dopo l\'ultimo si chiude', async (t) => {
  const { nass, anna, marco, work } = await studio(t);
  const all = await texts(anna, ['a.txt', 'b.txt', 'c.txt'], [work]);
  const desk = await openDesk(t, nass, marco);
  desk.open('b.txt');
  await shows('contenuto di b.txt');
  const remove = async (i: number) => {
    await anna.ok(200, 'POST', '/files/batch', { op: 'trash', ids: [all[i]!.id] });
    desk.signal('files');
  };
  expected.add('GET /files/… 404');
  await remove(1);
  await toast('“b.txt” non c\'è più');
  assert.deepEqual([title(), desk.moved], ['c.txt', ['c.txt']]);
  await remove(2);
  await toast('“c.txt” non c\'è più');
  assert.equal(title(), 'a.txt', 'quello di prima era il solo rimasto: chi è sparito non torna, anche se l\'elenco non lo sa ancora');
  assert.throws(() => control('File seguente'), 'accanto non c\'è più nessuno');
  key('ArrowRight');
  assert.equal(title(), 'a.txt');
  // Se la rete cade resta tutto dov'è.
  network.intercept = offline;
  desk.signal('files');
  await pause(560);
  assert.equal(title(), 'a.txt');
  network.intercept = null;
  await remove(0);
  await gone();
  assert.equal(desk.closed, 1);
  assert.ok(messages().textContent.includes('“a.txt” non c\'è più'));
});

test('una versione nuova si vede da sola, con un indirizzo nuovo; nome e permessi si aggiornano', async (t) => {
  const { nass, anna, marco, work } = await studio(t);
  const [file] = await texts(marco, ['a.txt'], [work]);
  const desk = await openDesk(t, nass, marco);
  desk.open('a.txt');
  await shows('contenuto di a.txt');
  const before = document.querySelector('.viewer-text');
  await anna.ok(200, 'PATCH', `/files/${file!.id}`, { name: '<img src=x onerror=alert(1)> \u202egpj.txt' });
  desk.signal('files');
  await titled('<img src=x onerror=alert(1)> gpj.txt');
  assert.ok(document.querySelector('.viewer-text') === before, 'il testo non si rilegge');
  assert.equal(viewer()!.querySelector('img'), null, 'un nome è sempre un testo');
  assert.ok(control('Elimina').visible);
  nass.grant(marco.id, work, 'va--');
  await desk.rights();
  desk.signal('me');
  await until('i comandi', () => !byId('app').parent!.all('button').some((button) => button.title === 'Elimina' && button.visible));
  press('Altro');
  assert.deepEqual(document.querySelector('.popup')!.all('button').map((button) => button.textContent), ['Sposta', 'Rimetti in Da sistemare']);
  document.querySelector('.popup')!.hidePopover();
  await settled();
  const { rev } = (await marco.get(`/files/${file!.id}`)).body;
  await anna.upload('nuovo.txt', 'il testo nuovo', { replace_file_id: file!.id, base_rev: rev });
  desk.signal('files');
  await shows('il testo nuovo');
  check();
});

test('eliminare da qui: la domanda, il seguente, e «Annulla» che lo riporta nell\'elenco', async (t) => {
  const { nass, marco, work } = await studio(t);
  await texts(marco, ['a.txt', 'b.txt', 'c.txt'], [work]);
  const desk = await openDesk(t, nass, marco);
  desk.open('b.txt');
  await shows('contenuto di b.txt');
  press('Elimina');
  press('Annulla', await windowed('Eliminare “b.txt”?'));
  await settled();
  assert.equal(title(), 'b.txt', 'chi ci ripensa resta dov\'era');
  press('Elimina');
  const box = await windowed('Eliminare “b.txt”?');
  press('Elimina per tutti', box);
  // I segnali che arrivano intanto li ha provocati lui.
  desk.signal('files');
  await titled('c.txt');
  assert.ok(messages().textContent.includes('Nel cestino') && !messages().textContent.includes('non c\'è più'));
  key('ArrowLeft');
  assert.equal(title(), 'a.txt', 'l\'elenco non lo sa ancora, ma chi è sparito si salta');
  await desk.reload();
  key('z', { metaKey: true });
  await until('annullato', () => calls.some(({ body, status }) => body?.op === 'restore' && status === 200));
  await desk.reload();
  key('ArrowRight');
  assert.equal(title(), 'b.txt', 'ripreso, si ritrova al suo posto');
  writes();
  desk.leave();
  assert.equal(viewer(), null, 'cambiando pagina si chiude');
});

test('dal cestino: solo ripristinare ed eliminare per sempre, e poi il seguente', async (t) => {
  const { nass, anna, marco, work } = await studio(t);
  nass.grant(marco.id, work, 'va**');
  const all = [...await texts(marco, ['a.txt', 'b.txt'], [work]), ...await texts(anna, ['c.txt'], [work])];
  for (const { id } of all) await marco.ok(200, 'POST', '/files/batch', { op: 'trash', ids: [id] });
  const desk = await openDesk(t, nass, marco, '/trash?limit=200');
  desk.items.sort((a, b) => (a.name < b.name ? -1 : 1));
  desk.open('a.txt');
  await shows('contenuto di a.txt');
  for (const label of ['Elimina', 'Scarica', 'Informazioni', 'Altro']) assert.throws(() => control(label), `${label} nel cestino non serve`);
  check();
  press('Ripristina');
  await titled('b.txt');
  await toast('“a.txt” è tornato al suo posto');
  key('Delete');
  press('Elimina per sempre', await windowed('Eliminare per sempre “b.txt”?'));
  expected.add('GET /files/… 404');
  await titled('c.txt');
  assert.throws(() => control('Elimina per sempre'), 'è di Anna: lo può solo ripristinare');
  key('Delete');
  await settled();
  press('Ripristina');
  await gone();
  assert.deepEqual([desk.closed, (await marco.get('/trash')).body.items], [1, []]);
  writes();
});

// ---------------------------------------------------------------- I contenuti

test('i testi si leggono come testo, qualunque cosa contengano', async (t) => {
  const { nass, marco, work } = await studio(t);
  const page_ = '<!doctype html><script>alert(document.cookie)</script><h1>Ciao</h1>';
  await marco.upload('1 pagina.html', page_, { class_ids: [work] });
  await marco.upload('2 vuoto.txt', '', { class_ids: [work] });
  await marco.upload('3 finto.txt', new Uint8Array([80, 75, 0, 1]), { class_ids: [work] });
  await marco.upload('4 registro.log', 'riga\n'.repeat(700_000), { class_ids: [work] });
  await marco.upload('5 archivio.zip', 'PK', { class_ids: [work] });
  await marco.upload('6 dati.json', '{"a": 1}', { class_ids: [work] });
  const desk = await openDesk(t, nass, marco);
  desk.open('1 pagina.html');
  await until('il codice della pagina', () => document.querySelector('.viewer-text')?.textContent === page_);
  assert.equal(document.querySelector('.viewer iframe'), null);
  assert.throws(() => control('Apri in un\'altra scheda'), 'una pagina web non si apre mai');
  assert.ok(document.activeElement.className.includes('viewer-document'), 'si scorre subito con la tastiera');
  const next = async (what: string) => {
    key('ArrowRight');
    await shows(what);
    check();
  };
  await next('Il file è vuoto.');
  await next('Il browser non sa mostrare questo tipo di file. Scaricalo per aprirlo con un programma.');
  await next('Il file è grande: qui ne vedi l\'inizio.');
  assert.equal(document.querySelector('.viewer-text')!.textContent.length, 500_000);
  await next('5 archivio.zip');
  await shows('Il browser non sa mostrare questo tipo di file.');
  assert.ok(document.querySelector('.viewer-card')!.all('button').some((button) => button.textContent === 'Scarica'));
  // Un testo che non arriva si può richiedere.
  network.intercept = (_, path) => (path.endsWith('/content') ? offline() : undefined);
  await next('Il file non è arrivato');
  network.intercept = null;
  press('Riprova');
  await shows('{"a": 1}');
  assert.ok(document.querySelector('.viewer-text')!.className.includes('viewer-code'));
});

test('un PDF lo apre il browser, dal suo indirizzo e mai da un altro', async (t) => {
  const { nass, marco, work } = await studio(t);
  const file = await marco.upload('relazione.pdf', '%PDF-1.7', { class_ids: [work] });
  nass.file(marco.id, 'zz grande.pdf', [work]);
  nass.ctx.db.run('UPDATE files SET size = 70000000 WHERE name = ?', 'zz grande.pdf');
  const desk = await openDesk(t, nass, marco);
  desk.open('relazione.pdf');
  const frame = await until('le pagine', () => document.querySelector('.viewer iframe'));
  assert.match(frame.src, new RegExp(`^/api/v1/.*${file.id}.*&inline=1$`));
  const reply = await fetch(nass.base + frame.src);
  assert.deepEqual([reply.status, reply.headers.get('content-type'), reply.headers.get('content-disposition')?.startsWith('inline')], [200, 'application/pdf', true]);
  const link = control('Apri in un\'altra scheda');
  assert.deepEqual([link.href, link.getAttribute('target'), link.getAttribute('rel')], [frame.src, '_blank', 'noopener']);
  check();
  key('ArrowRight');
  await shows('È un file grande: può metterci un po\'.');
  assert.equal(document.querySelector('.viewer iframe'), null, 'senza chiederlo non si scarica');
  press('Apri qui');
  await until('le pagine', () => document.querySelector('.viewer iframe'));
  // Un browser che non li sa aprire.
  const { navigator } = globalThis as any;
  t.after(() => void delete navigator.pdfViewerEnabled);
  navigator.pdfViewerEnabled = false;
  key('ArrowLeft');
  await shows('Il browser non sa mostrare questo tipo di file.');
  // Se l'indirizzo non arriva lo si dice.
  navigator.pdfViewerEnabled = true;
  key('ArrowRight');
  key('ArrowLeft');
  desk.viewer.close();
  network.intercept = (method) => (method === 'POST' ? offline() : undefined);
  desk.open('relazione.pdf');
  await shows('Il file non è arrivato');
  network.intercept = null;
  press('Riprova');
  await until('le pagine', () => document.querySelector('.viewer iframe'));
});

test('una foto: prima la miniatura, poi l\'originale; se non arriva un altro indirizzo, e poi il motivo', async (t) => {
  const { nass, marco, work } = await studio(t);
  nass.file(marco.id, '1.jpg', [work], { media: { width: 4000, height: 2000 } });
  nass.file(marco.id, '2.jpg', [work], { media: { width: 4000, height: 2000 } });
  nass.file(marco.id, '3.heic', [work], { kind: 'image' });
  nass.ctx.db.run('UPDATE files SET mime = ? WHERE name = ?', 'image/heic', '3.heic');
  const desk = await openDesk(t, nass, marco);
  const images = await capture(t, 'img');
  desk.open('1.jpg');
  await opened();
  spread();
  assert.ok(document.querySelector('.viewer-canvas > .thumb'), 'intanto si vede la miniatura');
  const first = await until('l\'originale', () => images[0]);
  assert.match(first.src, /&inline=1$/);
  // Se l'attesa si nota la si dice.
  await shows('Scarico l\'originale');
  first.fire('error');
  const second = await until('un altro indirizzo', () => images[1]);
  assert.notEqual(second.src, first.src);
  Object.assign(second, { naturalWidth: 4000, naturalHeight: 2000 });
  second.fire('load');
  await until('l\'originale si vede', () => second.isConnected);
  await hides('Scarico l\'originale');
  check();

  // Ingrandire con la tastiera, i pulsanti e la rotella; ingrandita, le frecce la spostano.
  const canvas = document.querySelector('.viewer-canvas')!;
  const pose = () => canvas.style.values['transform'];
  assert.deepEqual([canvas.style.values['width'], canvas.style.values['height'], isBarred('Riduci')], ['1000px', '500px', true]);
  key('+');
  assert.equal(pose(), 'translate(-50%, -50%) translate(0px, 0px) scale(1.5)');
  key('ArrowRight');
  assert.equal(pose(), 'translate(-50%, -50%) translate(-200px, 0px) scale(1.5)');
  key('ArrowRight');
  key('ArrowRight');
  assert.deepEqual([title(), pose()], ['2.jpg', 'translate(-50%, -50%) translate(-250px, 0px) scale(1.5)'], 'arrivati in fondo si passa alla foto accanto');
  key('ArrowLeft');
  spread();
  await until('la prima', () => !isBarred('Ingrandisci'));
  assert.ok(isBarred('Riduci'), 'di nuovo intera');
  press('Ingrandisci');
  assert.ok(document.querySelector('.viewer-canvas')!.style.values['transform']!.endsWith('scale(1.5)') && !isBarred('Riduci'));
  key('0');
  assert.ok(isBarred('Riduci'));

  // Passando in fretta non si scarica nulla.
  const asked = images.length;
  for (let i = 0; i < 4; i++) key(i % 2 ? 'ArrowLeft' : 'ArrowRight');
  await pause(20);
  assert.equal(images.length, asked);
  // Il server ha un guaio: la miniatura resta, e il motivo si legge.
  network.intercept = (method, path) => (method === 'GET' && path.endsWith('/content') ? refusing(500, 'internal', 'Il server ha avuto un problema. Riprova tra poco.') : undefined);
  expected.add('GET /files/…/content 500');
  for (let i = 0; i < 2; i++) (await until('un tentativo', () => images[asked + i])).fire('error');
  const again = await until('riprova', () => viewer()!.all('button').find((button) => button.textContent === 'Originale non scaricato. Riprova'));
  assert.equal(again.title, 'Il server ha avuto un problema. Riprova tra poco.');
  assert.ok(document.querySelector('.viewer-canvas > .thumb'));
  network.intercept = null;
  again.click();
  const last = await until('un altro tentativo', () => images[asked + 2]);
  last.fire('load');
  await until('si vede', () => last.isConnected);

  // Un formato che questo browser non legge.
  key('ArrowRight');
  key('ArrowRight');
  await titled('3.heic');
  await shows('Il browser non riesce a leggere questo formato. Scaricalo per aprirlo con un programma.');
  assert.throws(() => control('Ingrandisci'));
  assert.equal(images.length, asked + 3, 'non lo si scarica nemmeno');
  check();
});

test('una foto con il mouse e con le dita: un clic nasconde i comandi, due ingrandiscono, trascinando si passa alla seguente', async (t) => {
  const { nass, marco, work } = await studio(t);
  for (const name of ['1.jpg', '2.jpg']) nass.file(marco.id, name, [work], { media: { width: 4000, height: 2000 } });
  const desk = await openDesk(t, nass, marco);
  desk.open('1.jpg');
  const element = await opened();
  let room = spread();
  await pause();
  const scale = () => Number(/scale\((.+)\)/.exec(document.querySelector('.viewer-canvas')!.style.values['transform']!)![1]);
  const touch = (type: string, x: number, more = {}) => room.fire(type, { pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: x, clientY: 25, ...more });
  const tap = (x = 150) => {
    touch('pointerdown', x);
    touch('pointerup', x);
  };
  tap();
  const first = performance.now();
  await until('i comandi spariscono', () => element.hasAttribute('data-bare'));
  key('Tab');
  assert.ok(!element.hasAttribute('data-bare'), 'chi usa la tastiera li ritrova');
  // Il timer può scattare un millisecondo prima dei 250 dell'orologio preciso: il clic dopo sarebbe ancora il secondo di due.
  await until('il primo clic è lontano', () => performance.now() - first > 300);
  tap();
  tap();
  assert.equal(scale(), 2.5);
  await pause(300);
  assert.ok(!element.hasAttribute('data-bare'), 'un clic doppio non è due clic');
  // Ingrandita si trascina; il mouse non sfoglia.
  touch('pointerdown', 200);
  touch('pointermove', 100);
  touch('pointerup', 100);
  assert.equal(title(), '1.jpg');
  key('0');
  room.fire('wheel', { deltaY: -500, deltaMode: 0, clientX: 150, clientY: 25 });
  assert.ok(scale() > 2.7 && scale() < 2.72, 'e^(500 · 0,002)');
  key('0');
  // Due dita che si allontanano.
  touch('pointerdown', 140, { pointerType: 'touch' });
  touch('pointerdown', 160, { pointerType: 'touch', pointerId: 2 });
  touch('pointermove', 180, { pointerType: 'touch', pointerId: 2 });
  assert.equal(scale(), 2);
  touch('pointerup', 180, { pointerType: 'touch', pointerId: 2 });
  touch('pointerup', 140, { pointerType: 'touch' });
  key('0');
  touch('pointerdown', 250, { pointerType: 'touch' });
  touch('pointermove', 150, { pointerType: 'touch' });
  touch('pointerup', 150, { pointerType: 'touch' });
  await titled('2.jpg');
  // Con i comandi nascosti si continua a sfogliare senza.
  room = spread();
  await pause();
  tap();
  await until('i comandi spariscono', () => element.hasAttribute('data-bare'));
  key('ArrowLeft');
  assert.deepEqual([title(), element.hasAttribute('data-bare')], ['1.jpg', true]);
});

test('con il dito si sfoglia da qualunque contenuto, ma non mentre serve ad altro', async (t) => {
  const { nass, marco, work } = await studio(t);
  for (const name of ['1.zip', '2.zip']) nass.file(marco.id, name, [work]);
  const desk = await openDesk(t, nass, marco);
  desk.open('1.zip');
  await opened();
  const selection = { isCollapsed: true };
  Object.assign(document, { getSelection: () => selection });
  const swipe = (from: number, to: number, { down = 0, fingers = 1, width = 0 } = {}) => {
    Object.assign(document.querySelector('.viewer-document')!, { scrollWidth: width });
    const card = document.querySelector('.viewer-card')!;
    card.fire('touchstart', { touches: Array(fingers).fill({ clientX: from, clientY: 100 }) });
    card.fire('touchend', { changedTouches: [{ clientX: to, clientY: 100 + down }] });
    return title();
  };
  assert.equal(swipe(300, 200), '2.zip');
  assert.equal(swipe(200, 300), '1.zip');
  assert.equal(swipe(200, 300), '1.zip', 'prima non c\'è nessuno');
  assert.equal(swipe(300, 250), '1.zip', 'troppo poco');
  assert.equal(swipe(300, 200, { down: 150 }), '1.zip', 'si sta scorrendo');
  assert.equal(swipe(300, 200, { fingers: 2 }), '1.zip', 'due dita ingrandiscono la pagina');
  assert.equal(swipe(300, 200, { width: 900 }), '1.zip', 'un testo largo scorre lui');
  selection.isCollapsed = false;
  assert.equal(swipe(300, 200), '1.zip', 'si stanno scegliendo delle parole');
  selection.isCollapsed = true;
  Object.assign(page.window, { visualViewport: { scale: 2 } });
  assert.equal(swipe(300, 200), '1.zip', 'la pagina è ingrandita, e il dito la sposta');
  Object.assign(page.window, { visualViewport: { scale: 1 } });
  assert.equal(swipe(300, 200), '2.zip');
  assert.equal(desk.moved.length, 3);
});

/** Gli elementi che la pagina crea senza metterli subito a schermo, per farli arrivare o fallire. */
async function capture(t: Parameters<typeof startNass>[0], tag: string): Promise<Element[]> {
  const made: Element[] = [];
  const create = document.createElement;
  document.createElement = (name: string) => {
    const element = create.call(document, name);
    // Le miniature arrivano come `blob:`, e non interessano.
    if (name === tag) queueMicrotask(() => element.src.startsWith('/') && made.push(element));
    return element;
  };
  t.after(() => void (document.createElement = create));
  return made;
}

test('un video parte da solo solo se è quello con cui si apre; se l\'indirizzo scade ne chiede un altro e riparte dallo stesso secondo', async (t) => {
  const { nass, marco, work } = await studio(t);
  for (const name of ['1.mp4', '2.mp4', '3.txt']) nass.file(marco.id, name, [work], { media: { width: 1920, height: 1080, duration: 60 } });
  const desk = await openDesk(t, nass, marco);
  const film = () => document.querySelector('.viewer video') as Element & { src: string } | null;
  desk.music();
  desk.open('1.mp4');
  const first = await until('il video', film);
  assert.deepEqual([first.paused, desk.context.player.playing, viewer()!.hasAttribute('data-dark')], [false, false, true], 'ferma la musica, e sta sul nero');
  assert.ok(!first.src.includes('inline'));
  check();
  Object.assign(first, { duration: 60, videoWidth: 1920 });
  first.fire('loadedmetadata');
  first.currentTime = 20;
  first.fire('timeupdate');
  key(' ');
  assert.equal(first.paused, true);
  key(' ');
  // Il server si è riavviato: gli indirizzi di prima non valgono più.
  first.fire('error');
  const second = await until('un altro video', () => film() !== first && film());
  assert.notEqual(second.src, first.src);
  assert.equal(first.src, '', 'quello di prima non scarica più');
  Object.assign(second, { duration: 60, videoWidth: 1920 });
  second.fire('loadedmetadata');
  assert.equal(second.currentTime, 20);
  // Il volume è di chi guarda, e vale anche la prossima volta.
  Object.assign(second, { volume: 0.3, muted: true });
  second.fire('volumechange');
  // Se la musica riparte dalla tastiera del computer, il video si ferma.
  desk.music();
  assert.equal(second.paused, true);

  // Il server non c'è più: la seconda volta nello stesso punto si dice, e si può riprovare.
  network.intercept = offline;
  second.fire('error');
  await shows('Il video si è interrotto');
  await shows('Il server ha smesso di inviarlo. Se riprovi, riparte da qui.');
  check();
  network.intercept = null;
  press('Riprova');
  const third = await until('il video', film);
  assert.deepEqual([third.volume, third.muted], [0.3, true]);
  Object.assign(third, { duration: 60, videoWidth: 1920 });
  third.fire('loadedmetadata');
  assert.equal(third.currentTime, 20);

  // Il secondo aspetta che lo si faccia partire, e ognuno ricorda il suo punto.
  key('ArrowRight');
  assert.equal(title(), '2.mp4');
  await pause(30);
  assert.equal(film(), null);
  assert.equal(third.src, '', 'passando oltre si ferma e non scarica più');
  press('Riproduci 2.mp4');
  await until('il secondo', film);
  key('ArrowLeft');
  press('Riproduci 1.mp4');
  const again = await until('il primo', film);
  Object.assign(again, { duration: 60, videoWidth: 0 });
  again.fire('loadedmetadata');
  assert.equal(again.currentTime, 20);
  // Si sentirebbe soltanto: il browser non sa disegnare quel video.
  await shows('Il browser non riesce a leggere questo formato.');
  key('ArrowRight');
  key('ArrowRight');
  assert.deepEqual([title(), viewer()!.hasAttribute('data-dark')], ['3.txt', false]);
});

test('se la connessione cade Safari dà il video per finito: si riprende da lì; finito davvero, si ricomincia', async (t) => {
  const { nass, marco, work } = await studio(t);
  for (const name of ['1.mp4', '2.txt']) nass.file(marco.id, name, [work], { media: { width: 1920, height: 1080, duration: 60 } });
  const desk = await openDesk(t, nass, marco);
  const film = () => document.querySelector('.viewer video') as Element & { src: string } | null;
  const arrived = async (old: Element | null) => {
    const one = await until('un video nuovo', () => film() !== old && film());
    Object.assign(one, { duration: 60, videoWidth: 1920 });
    one.fire('loadedmetadata');
    return one;
  };
  /** Il browser dice che è finito, quando era arrivato a `second`. */
  const ends = (one: Element, second: number) => {
    Object.assign(one, { currentTime: second });
    for (const what of ['timeupdate', 'ended']) one.fire(what);
  };
  desk.open('1.mp4');
  const first = await arrived(null);
  ends(first, 20);
  const second = await arrived(first);
  assert.deepEqual([second.currentTime, second.paused, first.src], [20, false, '']);
  ends(second, 59);
  await pause(30);
  assert.equal(film(), second, 'questa volta era la fine');
  key('ArrowRight');
  key('ArrowLeft');
  press('Riproduci 1.mp4');
  assert.equal((await arrived(second)).currentTime, 0);
});

test('un video che non parte dice perché, e se il browser vuole un clic aspetta', async (t) => {
  const { nass, marco, work } = await studio(t);
  for (const name of ['1.mp4', '2.mp4']) nass.file(marco.id, name, [work]);
  const desk = await openDesk(t, nass, marco);
  const film = () => document.querySelector('.viewer video');
  const media = Object.getPrototypeOf(document.createElement('video'));
  const { play } = media;
  t.after(() => void (media.play = play));
  media.play = async () => {
    throw new DOMException('serve un clic', 'NotAllowedError');
  };
  desk.open('1.mp4');
  await until('il pulsante', () => viewer()?.all('button').some((button) => button.getAttribute('aria-label') === 'Riproduci 1.mp4'));
  assert.equal(film(), null);
  media.play = play;
  network.intercept = (method) => (method === 'POST' ? offline() : undefined);
  key('ArrowRight');
  press('Riproduci 2.mp4');
  await shows('Il video non parte');
  await shows('Il server non risponde.');
  network.intercept = null;
  press('Riprova');
  const first = await until('il video', film);
  // Due errori nello stesso punto, e il server risponde: è il browser che non lo sa leggere.
  first.fire('error');
  const second = await until('un altro', () => (film() !== first ? film() : null));
  second.fire('error');
  await shows('Il browser non riesce a leggere questo formato. Scaricalo per aprirlo con un programma.');
  check();
});

test('un audio, per chi non ha la musica: com\'è, convertito se serve, e si aspetta che sia pronto', async (t) => {
  const { nass, marco, work } = await studio(t);
  nass.ctx.db.run('UPDATE users SET can_music = 0 WHERE id = ?', marco.id);
  nass.file(marco.id, '1.mp3', [work], { media: { title: 'Brano', artist: 'Chi canta' } });
  nass.file(marco.id, '2.mp3', [work]);
  const desk = await openDesk(t, nass, marco);
  const asked = () => calls.splice(0).filter(({ path }) => path.includes('playable')).map(({ path, status }) => `${path.split('?')[1]} ${status}`);
  asked();
  const sound = () => document.querySelector('.viewer audio');
  const ready = (end: string) => until(`l'indirizzo ${end}`, () => (sound()?.src.endsWith(end) ? sound() : null)) as Promise<Element>;
  desk.open('1.mp3');
  const first = await ready('&playable=1');
  const { src } = first;
  await shows('Brano');
  await shows('Chi canta');
  assert.deepEqual([asked(), first.paused], [['playable=1 206'], true], 'non parte da solo');
  check();
  // Questo browser non lo sa leggere: lo si chiede in AAC, che il server deve preparare.
  let turns = 0;
  network.intercept = (_, path) => {
    if (!path.endsWith('playable=aac')) return undefined;
    return turns++ ? new Response('x', { status: 206 }) : refusing(503, 'not_ready', 'Sto ancora preparando il brano.', { retry_after: 1 });
  };
  expected.add('GET /files/…/content?playable=aac 503');
  first.fire('error');
  await shows('Preparo il brano…');
  const second = await ready('&playable=aac');
  assert.deepEqual([asked(), text().includes('Preparo il brano')], [['playable=aac 503', 'playable=aac 206'], false]);
  second.duration = 200;
  second.fire('loadedmetadata');
  await pause();
  key(' ');
  assert.equal(second.paused, false);
  second.currentTime = 90;
  second.fire('timeupdate');
  // Interrotto a metà: un indirizzo nuovo, e riparte da lì.
  second.fire('error');
  const third = await ready('&playable=1');
  assert.notEqual(third.src, src);
  third.duration = 200;
  third.fire('loadedmetadata');
  await until('riparte', () => !third.paused);
  assert.equal(third.currentTime, 90);

  // Nessun modo funziona.
  network.intercept = (_, path) => (path.includes('playable') ? refusing(415, 'transcode_unavailable', 'Questo brano non si può convertire.') : undefined);
  expected.add('GET /files/…/content?playable=1 415').add('GET /files/…/content?playable=aac 415');
  key('ArrowRight');
  await shows('Il browser non riesce a leggere questo formato.');
  network.intercept = offline;
  key('ArrowLeft');
  await shows('L\'audio non parte');
  network.intercept = null;
  press('Riprova');
  await ready('&playable=1');
});

// ---------------------------------------------------------------- Le informazioni

test('un doppio clic per aprire non preme anche ciò che si apre, e uno su «Scarica» scarica una volta sola', async (t) => {
  const { nass, marco, work } = await studio(t);
  await texts(marco, ['archivio.zip'], [work]);
  const desk = await openDesk(t, nass, marco);
  const links: string[] = [];
  const follow = (event: any) => event.target.tagName === 'A' && event.target.hasAttribute('download') && links.push(event.target.href);
  document.addEventListener('click', follow, { capture: true });
  t.after(() => document.removeEventListener('click', follow));
  desk.open('archivio.zip');
  assert.ok(document.querySelector('.viewer-veil'), 'il secondo colpo di chi apre si ferma qui');
  await until('poi si può premere', () => !document.querySelector('.viewer-veil'));
  const buttons = await until('nella barra, e accanto al motivo per cui non si vede', () => {
    const both = viewer()!.querySelectorAll('button').filter((one) => (one.getAttribute('aria-label') ?? one.textContent) === 'Scarica');
    return both.length === 2 && both;
  });
  for (const [i, button] of buttons.entries()) {
    for (const detail of [1, 2]) {
      for (const type of ['mousedown', 'mouseup', 'click']) button.fire(type, { detail });
      await until('è partito', () => links.length === i + 1 && !button.hasAttribute('aria-busy'));
    }
    await pause(30);
    assert.equal(links.length, i + 1);
  }
});

test('una data si scrive senza anno solo finché l\'anno è quello di adesso', async () => {
  const { deadline } = await load('format');
  const giugno = new Date(2026, 5, 1, 14, 30).getTime();
  assert.equal(deadline(giugno, new Date(2026, 11, 31, 23, 59).getTime()), '1º giugno alle 14:30');
  assert.equal(deadline(giugno, new Date(2027, 0, 1).getTime()), '1º giugno 2026 alle 14:30');
});

test('le informazioni accanto: tutto ciò che si sa, i comandi permessi, e si aggiornano da sole', async (t) => {
  const { nass, anna, marco, work } = await studio(t);
  const own = nass.klass('files', 'Diario', { [marco.id]: 'vaoo' }, { scope: 'personal' });
  const media = { width: 4000, height: 3000, duration: 187, artist: 'Chi suona', album: 'Raccolta', taken_at: new Date(2025, 5, 1, 14, 30).getTime() };
  nass.file(marco.id, 'mare.jpg', [work, own], { media, content: 'x'.repeat(2_400_000), modifiedAt: new Date(2025, 5, 2, 9, 5).getTime() });
  nass.file(marco.id, 'nudo.xyz');
  nass.file(anna.id, 'zanna.txt', [work]);
  const desk = await openDesk(t, nass, marco);
  desk.open('mare.jpg');
  await opened();
  press('Informazioni');
  const side = document.querySelector('.viewer-details')!;
  await until('le informazioni', () => side.textContent.includes('Dimensione'));
  assert.equal(control('Informazioni').getAttribute('aria-pressed'), 'true');
  const facts = () => side.all('dl > div').map((row) => `${row.querySelector('dt')!.textContent}: ${row.querySelector('dd')!.textContent}`);
  assert.deepEqual(facts().slice(0, 9), ['Proprietario: MTu', 'Dimensione: 2,4 MB', 'Tipo: Immagine JPG', 'Risoluzione: 4000 × 3000', 'Durata: 3:07', 'Artista: Chi suona', 'Album: Raccolta', 'Scattato: 1º giugno 2025 alle 14:30', 'Modificato: 2 giugno 2025 alle 09:05']);
  assert.ok(facts()[9]!.startsWith('Aggiunto: oggi alle '), facts()[9]);
  assert.ok(side.textContent.includes('Diario: la vedi tu e chi amministra il server') && side.textContent.includes('Da sistemare'));
  assert.ok(!side.textContent.includes('Dove l\'hanno messo'), 'lo sa solo chi amministra');
  assert.equal(calls.filter(({ path }) => path.includes(desk.item('mare.jpg').id)).length, 0, 'si sapeva già tutto: niente da chiedere');
  check();
  press('Rinomina', side);
  set(control('Nome', await windowed('Rinomina')), 'lago');
  press('Salva');
  await until('il nome nuovo', () => side.querySelector('h2')!.textContent === 'lago.jpg' && title() === 'lago.jpg');

  // Il file seguente: le informazioni restano aperte, e sono le sue.
  key('ArrowRight');
  await titled('nudo.xyz');
  await until('il seguente', () => side.textContent.includes('nudo.xyz'));
  assert.ok(side.textContent.includes('Nessuna classe') && side.textContent.includes('Finché non ha una classe lo vedete solo tu e chi amministra il server.') && facts().includes('Tipo: XYZ'), side.textContent);
  assert.ok(control('Scegli le classi', side).visible);
  key('ArrowRight');
  await until('di un altro', () => facts()[0] === 'Proprietario: AAnna');
  assert.throws(() => control('Rinomina', side), 'può solo guardarlo');
  assert.throws(() => control('Cambia classi', side));
  assert.ok(control('Sposta', side).visible);
  // Un'altra persona lo cambia.
  await anna.ok(200, 'PATCH', `/files/${desk.item('zanna.txt').id}`, { name: 'zanzara.txt' });
  desk.signal('files');
  await until('il nome nuovo', () => side.querySelector('h2')!.textContent === 'zanzara.txt');
  press('Informazioni');
  assert.ok(side.hidden && side.children.length === 0);
  writes();
});

test('chi amministra vede anche dove l\'hanno messo gli altri', async (t) => {
  const { nass, anna, marco, work } = await studio(t);
  nass.user('sofia');
  const [file] = await texts(marco, ['nota.txt'], [work]);
  const folder = (await marco.ok(201, 'POST', '/folders', { name: 'Casa' })).id;
  await marco.ok(200, 'POST', '/files/batch', { op: 'move', ids: [file!.id], folder_id: folder });
  const desk = await openDesk(t, nass, anna);
  const { fileInfo } = await load('files/info');
  const stop = new AbortController();
  const element = fileInfo({ ...desk.source, signal: stop.signal }, file!.id);
  document.querySelector('main')!.append(element);
  t.after(() => element.remove());
  await until('le informazioni', () => element.textContent.includes('Dove l\'hanno messo'));
  assert.deepEqual(element.querySelector('.info-places')!.children.map((line: Element) => line.textContent), ['MMarcoCasa', 'ATuDa sistemare'], 'Sofia non lo vede, e non c\'entra');
  // Se la rete cade resta ciò che si vede; se il file non c'è più lo si dice.
  network.intercept = offline;
  desk.signal('files');
  await pause(720);
  assert.ok(element.textContent.includes('nota.txt'));
  network.intercept = null;
  await marco.ok(200, 'POST', '/files/batch', { op: 'trash', ids: [file!.id] });
  desk.signal('files');
  await until('non c\'è più', () => element.textContent.includes('Questo file non c\'è più') && element.textContent.includes('È stato eliminato, oppure non hai più il permesso di vederlo.'));
  // Fermate, non chiedono più nulla.
  stop.abort();
  calls.length = 0;
  desk.signal('files');
  await pause(720);
  assert.deepEqual(calls.filter(({ path }) => path.startsWith('/files')), []);
});

test('su uno schermo stretto le informazioni si aprono in una finestra', async (t) => {
  const { nass, marco, work } = await studio(t);
  await texts(marco, ['a.txt'], [work]);
  const desk = await openDesk(t, nass, marco);
  desk.open('a.txt');
  await opened();
  press('Informazioni');
  const side = document.querySelector('.viewer-details')!;
  assert.equal(side.hidden, false);
  page.resize(true);
  assert.equal(side.hidden, true, 'lì accanto non ci starebbero');
  press('Informazioni');
  const box = await windowed('Informazioni');
  await until('le informazioni', () => box.textContent.includes('Dimensione'));
  check();
  // Un messaggio sotto la finestra non si vedrebbe, e «Annulla» non si potrebbe premere.
  const isPlaced = async () => (await marco.get(`/files/${desk.item('a.txt').id}`)).body.placed;
  await desk.actions.unplace([desk.item('a.txt')]);
  assert.equal(await isPlaced(), false);
  assert.ok(box.contains(messages()), messages().textContent);
  press('Annulla', box);
  await until('annullato', () => desk.reloads === 2);
  assert.equal(await isPlaced(), true);
  key('Escape');
  assert.ok(viewer(), 'Esc è della finestra');
  press('Chiudi', box);
  await settled();
  assert.equal(title(), 'a.txt');
  assert.equal(messages().parent, document.body);
});

test('segnalare, nuova versione e il resto si trovano in «Altro», con ciò che è permesso', async (t) => {
  const { nass, anna, marco, work } = await studio(t);
  await texts(marco, ['a.txt'], [work]);
  await texts(anna, ['b.txt'], [work]);
  const desk = await openDesk(t, nass, marco);
  const { viewerEntries } = await load('files/action-menu');
  assert.deepEqual(entries(viewerEntries(desk.source, desk.item('a.txt'))), ['Rinomina', 'Cambia classi', 'Carica una nuova versione', 'Sposta', 'Rimetti in Da sistemare']);
  assert.deepEqual(entries(viewerEntries(desk.source, desk.item('b.txt'))), ['Sposta', '-', 'Segnala a chi amministra']);
  desk.open('a.txt');
  await opened();
  press('Altro');
  press('Carica una nuova versione');
  assert.deepEqual(desk.asked, ['nuova versione: a.txt']);
  await settled();
  // Toccare di nuovo il pulsante di un menu appena chiuso non lo riapre.
  await pause(260);
  // Dopo un'azione dal menu si vede subito com'è adesso.
  press('Altro');
  press('Rinomina');
  set(control('Nome', await windowed('Rinomina')), 'z');
  press('Salva');
  await titled('z.txt');
  writes();
});
