import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check, control, dialog, fill, key, page, pause, press, set, until } from './web-dom.ts';
import {
  about, actions, album, arrived, away, click, drag, enter, find, focused, hears, hold, kept, list, listed, load, menu, more, numbered, openMusic, pane, pick, play, playing, row, rows, settled, shut, sounding,
  stored, studio, tiles, title, titles, track, upcoming, visit, windowed,
} from './web-music-desk.ts';
import { byId, calls, expected, network, shows, text, toast, writes } from './web-real.ts';

// Le playlist con il server vero: crearle, riempirle, cambiarle, condividerle; anche in due insieme, e anche quando qualcosa va storto.

const { document, location } = page;
const at = ({ id }: { id: string }) => `#/musica/playlist/${id}`;
const sent = () => writes().map(({ method, path }) => `${method} ${path.replace(/[0-9a-z]{26}/g, '…')}`);
/** Apre il menu della playlist che si guarda. Premuto appena si è chiuso resterebbe chiuso. */
const options = async () => {
  await pause(260);
  enter('Altro', document.querySelector('.title')!);
  return menu();
};
const right = (name: string) => row(name).querySelector('.track-main')!.fire('contextmenu', { clientX: 40, clientY: 40 });
const offline = (): never => {
  throw new TypeError('rete');
};

test('una playlist nuova: il nome è già proposto e libero, si crea una volta sola, e si apre', async (t) => {
  const one = await studio(t);
  const { marco } = one;
  await list(marco, 'nuova playlist');
  await openMusic(t, one, marco, '#/musica/playlist');
  assert.deepEqual([tiles('playlist'), actions()], [['nuova playlist | 0 brani'], ['Nuova playlist']]);
  enter('Nuova playlist');
  const box = await windowed('Nuova playlist');
  const name = control('Nome', box);
  assert.equal(name.value, 'Nuova playlist 2');
  assert.match(text(), /Condividi con tutti\s*Chi usa questo server la può ascoltare, e trova solo i brani che può già vedere\. Modificarla resta a te e a chi amministra il server\./);
  check();
  fill('Nome', '   ', box);
  assert.equal(control('Crea', box).disabled, true);
  fill('Nome', '  Viaggio  ', box);
  assert.equal(control('Crea', box).disabled, false);
  writes();
  press('Crea', box);
  press('Crea', box);
  await settled();
  const [made, ...others] = await marco.ok(200, 'GET', '/playlists').then(({ items }: any) => items.filter((one: any) => one.name === 'Viaggio'));
  assert.equal(others.length, 0, 'un doppio clic ne crea una');
  await arrived(at(made));
  assert.deepEqual([sent(), title(), made.shared], [['POST /playlists'], 'Viaggio', false]);
  assert.match(text(), /Ancora nessun brano\nScegli dall'archivio quelli da ascoltare insieme\.\nAggiungi brani/);
  assert.deepEqual(actions(), ['(Riproduci)', '(Casuale)', 'Altro']);
  await until('anche nel riquadro', () => pane().slice(-2).join() === 'nuova playlist,Viaggio');
  assert.equal(await options(), 'Aggiungi brani, Rinomina, Condivisa con tutti, -, Elimina playlist');
  await shut();

  // Dal riquadro, già condivisa; e chi non può condividere non lo vede nemmeno.
  enter('Nuova playlist', byId('riquadro'));
  const again = await windowed('Nuova playlist');
  fill('Nome', 'Per tutti', again);
  fill('Condividi con tutti', true, again);
  press('Crea', again);
  await settled();
  await until('aperta', () => title() === 'Per tutti');
  assert.match(about(), /Creata da te.*Condivisa con tutti/);
  const quiet = one.nass.user('sofia', { sharedPlaylists: false });
  await openMusic(t, one, quiet, '#/musica/playlist');
  assert.deepEqual(tiles('playlist'), ['Per tutti | Marco · 0 brani']);
  enter('Nuova playlist');
  await windowed('Nuova playlist');
  assert.ok(!text().includes('Condividi con tutti'));
  press('Annulla', dialog()!);
  await settled();
  assert.equal(document.activeElement.id, 'nuova-playlist');
});

test('«Aggiungi brani»: si cerca, si sceglie, si cerca altro, e le scelte restano; «Annulla» li toglie', async (t) => {
  const one = await studio(t);
  const { marco } = one;
  const [onda] = album(one, 'Mare', 'Mina', ['Onda', 'Sale']);
  track(one, 'Terra', { artist: 'Pino', duration: 61 });
  const mine = await list(marco, 'La mia', [onda!]);
  await openMusic(t, one, marco, at(mine));
  assert.deepEqual([titles(), about()], [['Onda'], '1 brano · 3 min']);
  press('Aggiungi brani');
  const box = await windowed('Aggiungi brani');
  await until('gli ultimi arrivati', () => box.all('.pick').length === 3);
  const picks = () => box.all('.pick').map((one) => [one.querySelector('.pick-name'), one.querySelector('.hint')].map((part) => part!.textContent).join(' | '));
  assert.deepEqual(picks(), ['Terra | Pino · 1:01', 'Sale | Mina · 3:00', 'Onda | Già nella playlist · Mina · 3:00']);
  assert.equal(control('Aggiungi', box).disabled, true);
  check();
  set(box.all('.pick input')[0]!, true);
  assert.equal(control('Aggiungi 1', box).disabled, false);
  fill('Cerca un brano', 'mare', box);
  control('Cerca un brano', box).fire('keydown', { key: 'Enter' });
  await until('i risultati', () => box.all('.pick').length === 2);
  assert.deepEqual(box.all('.pick input').map((input) => input.tabIndex), [0, -1], 'con Tab o la freccia giù si va al primo risultato');
  set(box.all('.pick input')[0]!, true);
  assert.deepEqual([picks()[0]!.split(' ')[0], control('Aggiungi 2', box).disabled], ['Onda', false], 'anche uno che c\'è già');
  fill('Cerca un brano', '', box);
  control('Cerca un brano', box).fire('keydown', { key: 'Enter' });
  await until('di nuovo tutti', () => box.all('.pick').length === 3);
  assert.deepEqual(box.all('.pick input').map((input) => input.checked), [true, false, true]);

  // Con Esc si chiede, per non dover ricominciare.
  key('Escape');
  const question = await windowed('Chiudere senza aggiungerli?');
  assert.match(question.textContent, /2 brani scelti non sono ancora nella playlist\./);
  press('Annulla', question);
  await until('di nuovo la prima', () => dialog() === box);
  writes();
  press('Aggiungi 2', box);
  await settled();
  await listed('Onda', 'Terra', 'Onda');
  assert.deepEqual([sent(), about()], [['POST /playlists/…/items'], '3 brani · 7 min']);
  press('Annulla', byId('messaggi'));
  await listed('Onda');
  await stored(marco, mine, 'Onda');
  assert.deepEqual(sent(), ['DELETE /playlists/…/items/…', 'DELETE /playlists/…/items/…']);

  // Senza nulla di scelto non c'è niente da perdere, e non si chiede.
  press('Aggiungi brani');
  await windowed('Aggiungi brani');
  key('Escape');
  await settled();
});

test('togliere dei brani, e ripensarci anche dopo aver cambiato pagina; lo stesso brano due volte sono due voci', async (t) => {
  const one = await studio(t);
  const { marco } = one;
  const [a, b, c] = album(one, 'Mare', 'Mina', ['Alfa', 'Beta', 'Gamma']) as [string, string, string];
  const mine = await list(marco, 'La mia', [a, b, a, c]);
  await openMusic(t, one, marco, at(mine));
  assert.deepEqual([titles(), about()], [['Alfa', 'Beta', 'Alfa', 'Gamma'], '4 brani · 12 min']);

  // Premendo la seconda volta che c'è si parte da lì, e si segna solo quella.
  play('Alfa', 1);
  await hears('Alfa');
  assert.deepEqual([upcoming(), rows().map((one) => one.getAttribute('data-sound'))], [['Gamma'], [null, null, 'playing', null]]);
  writes();
  row('Alfa', 1).querySelector('.track-play')!.focus();
  key('Delete');
  assert.deepEqual(titles(), ['Alfa', 'Beta', 'Gamma'], 'si vede subito, prima del server');
  assert.equal(focused(), 'Gamma', 'il fuoco passa a chi ne prende il posto');
  await stored(marco, mine, 'Alfa', 'Beta', 'Gamma');
  await toast('“Alfa” tolto dalla playlist');
  assert.deepEqual(sent(), ['DELETE /playlists/…/items/…']);

  // Con più righe scelte, e poi altrove: ognuna torna dov'era.
  click('Alfa', { metaKey: true });
  click('Gamma', { metaKey: true });
  press('Togli', document.querySelectorAll('.selection').find((one) => one.visible)!);
  assert.deepEqual([titles(), about()], [['Beta'], '1 brano · 3 min']);
  await stored(marco, mine, 'Beta');
  await visit('#/musica/album');
  assert.match(byId('messaggi').textContent, /2 brani tolti dalla playlist/);
  press('Annulla', byId('messaggi'));
  await stored(marco, mine, 'Alfa', 'Beta', 'Gamma');
  await visit(at(mine));
  await listed('Alfa', 'Beta', 'Gamma');

  // Dal menu di una riga, e con ⌘Z.
  more('Beta');
  assert.equal(await menu(), 'Riproduci, Riproduci dopo, Aggiungi in coda, -, Aggiungi a playlist, Vai all\'album, Vai all\'artista, Scarica, -, Seleziona, -, Togli dalla playlist');
  await pick('Togli dalla playlist');
  await listed('Alfa', 'Gamma');
  assert.equal(key('z', { metaKey: true }), false);
  await listed('Alfa', 'Beta', 'Gamma');

  // Tolto l'ultimo resta la pagina di una playlist vuota.
  for (const name of ['Alfa', 'Beta', 'Gamma']) {
    row(name).querySelector('.track-play')!.focus();
    key('Backspace');
  }
  await shows('Ancora nessun brano');
  assert.equal(document.activeElement.tagName, 'H1');
  check();
  await stored(marco, mine);
});

test('«Annulla» rimette insieme i brani che erano vicini; se intanto uno è stato eliminato gli altri tornano lo stesso', async (t) => {
  const one = await studio(t);
  const { anna, marco } = one;
  const all = ['Alfa', 'Beta', 'Gamma', 'Delta', 'Epsilon'];
  const files = album(one, 'Mare', 'Mina', all);
  const mine = await list(marco, 'La mia', files);
  await openMusic(t, one, marco, at(mine));
  const remove = async (...names: string[]) => {
    for (const name of names) click(name, { metaKey: true });
    press('Togli', document.querySelectorAll('.selection').find((bar) => bar.visible)!);
    await stored(marco, mine, ...all.filter((name) => !names.includes(name)));
    writes();
  };
  const back = () => writes().filter(({ method }) => method === 'POST').map(({ body }) => body);
  await remove('Alfa', 'Beta', 'Delta');
  press('Annulla', byId('messaggi'));
  await stored(marco, mine, ...all);
  await listed(...all);
  assert.deepEqual(back(), [{ file_ids: files.slice(0, 2), at: 0 }, { file_ids: [files[3]], at: 3 }], 'una richiesta per ogni gruppo: chiudendo la pagina intanto non se ne perdono');

  await remove('Alfa', 'Beta', 'Delta');
  await anna.ok(204, 'DELETE', `/files/${files[1]}`);
  expected.add('POST /playlists/…/items 404');
  press('Annulla', byId('messaggi'));
  await stored(marco, mine, 'Alfa', 'Gamma', 'Delta', 'Epsilon');
  await listed('Alfa', 'Gamma', 'Delta', 'Epsilon');
  await toast('Uno dei brani non c\'è più.');
});

test('riordinare: trascinando, con la tastiera, e con «Riordina e togli»; più mosse di fila sono una richiesta sola', async (t) => {
  const one = await studio(t);
  const { marco } = one;
  const mine = await list(marco, 'La mia', numbered(5).map((name) => track(one, name)));
  await openMusic(t, one, marco, at(mine));
  const order = () => titles().map((name) => name.split(' ')[1]).join('');
  const saved = (wanted: string) => stored(marco, mine, ...[...wanted].map((one) => `Brano ${one}`));
  writes();
  assert.equal(drag(row('Brano 2')).drop(row('Brano 2')), true);
  await pause(30);
  assert.deepEqual([order(), sent()], ['12345', []], 'lasciata dov\'era non si chiede nulla');

  const held = drag(row('Brano 5'));
  assert.equal(held.over(row('Brano 2')), true);
  assert.deepEqual([row('Brano 2').getAttribute('data-edge'), held.transfer.dropEffect], ['before', 'move']);
  held.over(row('Brano 2'), true);
  assert.equal(row('Brano 2').getAttribute('data-edge'), 'after');
  held.drop(row('Brano 2'));
  assert.equal(order(), '15234');
  await saved('15234');
  assert.deepEqual(sent(), ['PUT /playlists/…/items']);

  // Nel vuoto sotto l'ultima riga si va in fondo; sopra la prima, tra il titolo e i comandi, non si lascia nulla.
  const low = drag(row('Brano 5'));
  const main = document.querySelector('main')!;
  const [above, under] = [0, 900].map((clientY) => ({ dataTransfer: low.transfer, clientY }));
  assert.deepEqual([main.fire('dragover', above), row('Brano 4').getAttribute('data-edge')], [true, null]);
  assert.deepEqual([main.fire('dragover', under), row('Brano 4').getAttribute('data-edge')], [false, 'after']);
  main.fire('drop', under);
  assert.equal(order(), '12345');
  drag(row('Brano 5')).drop(row('Brano 2'));
  await saved('15234');

  // Due righe scelte e non vicine: si spostano insieme, nel loro ordine; lasciandole su una di loro restano lì.
  click('Brano 1', { metaKey: true });
  click('Brano 3', { metaKey: true });
  drag(row('Brano 1')).drop(row('Brano 3'));
  assert.equal(order(), '52134');
  drag(row('Brano 3')).drop(row('Brano 4'), true);
  assert.equal(order(), '52413');
  await saved('52413');
  row('Brano 3').querySelector('.track-play')!.focus();
  for (const [arrow, wanted] of [['ArrowUp', '52134'], ['ArrowDown', '52413']] as const) {
    key(arrow, { altKey: true });
    assert.deepEqual([order(), focused()], [wanted, 'Brano 3'], 'insieme anche con la tastiera');
    await saved(wanted);
  }
  document.body.focus();
  key('Escape');

  // Con Alt e le frecce, tenendo il fuoco e dicendo dove si è finiti. Le mosse fatte mentre una è in viaggio partono insieme.
  sent();
  let release = () => {};
  network.intercept = async (method) => {
    if (method !== 'PUT') return;
    network.intercept = null;
    await new Promise<void>((resolve) => (release = resolve));
  };
  row('Brano 1').querySelector('.track-play')!.focus();
  key('ArrowUp', { altKey: true });
  await until('la prima è in viaggio', () => !network.intercept);
  for (let i = 0; i < 2; i++) key('ArrowUp', { altKey: true });
  assert.deepEqual([order(), focused()], ['15243', 'Brano 1']);
  assert.match(text() + document.querySelectorAll('.hidden-text').map((one) => one.textContent).join('\n'), /Brano 1, posizione 1 di 5/);
  key('ArrowUp', { altKey: true });
  assert.equal(order(), '15243', 'oltre la cima non si va');
  release();
  await saved('15243');
  await pause(60);
  assert.deepEqual(sent(), ['PUT /playlists/…/items', 'PUT /playlists/…/items']);

  // La schermata apposta: maniglie, frecce, «Togli», «Fine». Lì non si sceglie.
  const bar = () => document.querySelectorAll('.selection').some((one) => one.visible);
  click('Brano 2', { metaKey: true });
  assert.ok(bar());
  await options();
  await pick('Riordina e togli');
  assert.ok(!bar());
  assert.match(text(), /Trascina i brani nell'ordine che vuoi, o toglili\./);
  assert.equal(document.activeElement.id, 'fine');
  check();
  control('Togli Brano 4').focus();
  key('ArrowDown', { shiftKey: true });
  assert.ok(!bar());
  row('Brano 4').querySelector('.grip')!.focus();
  key('ArrowUp');
  key('ArrowUp');
  assert.equal(order(), '14523');
  assert.equal(document.activeElement.className, 'grip', 'la maniglia tiene il fuoco');
  press('Togli Brano 3');
  assert.equal(order(), '1452');

  // Ciò che fa un altro mentre si trascina si vede appena si lascia la riga.
  await saved('1452');
  const grip = row('Brano 4').querySelector('.grip')!;
  grip.fire('pointerdown', { button: 0, pointerId: 1 });
  calls.length = 0;
  await marco.ok(200, 'POST', `/playlists/${mine.id}/items`, { file_ids: [track(one, 'Brano 6')] });
  await until('è arrivato', () => calls.some(({ method, path, status }) => method === 'GET' && path === `/playlists/${mine.id}` && status === 200));
  await pause(30);
  assert.equal(order(), '1452');
  grip.fire('pointerup');
  assert.equal(order(), '14526');
  press('Fine', document.querySelector('.music-tools')!);
  assert.deepEqual([document.activeElement.id, rows()[0]!.querySelector('.grip')], ['altro', null]);
  await saved('14526');
});

test('in due sulla stessa playlist: ciò che uno aggiunge mentre l\'altro riordina o toglie non si perde', async (t) => {
  const one = await studio(t);
  const { anna, marco } = one;
  const [a, b, c, d, e] = ['Alfa', 'Beta', 'Gamma', 'Delta', 'Eco'].map((name) => track(one, name)) as [string, string, string, string, string];
  const mine = await list(marco, 'La nostra', [a, b, c], { shared: true });
  const add = (id: string, place?: number) => anna.ok(200, 'POST', `/playlists/${mine.id}/items`, { file_ids: [id], ...(place === undefined ? {} : { at: place }) });
  await openMusic(t, one, marco, at(mine));

  // Il brano arriva sul server quando qui l'ordine è già cambiato, e la richiesta sta per partire.
  let isFirst = true;
  network.intercept = async (method, path) => {
    if (method !== 'GET' || path !== `/playlists/${mine.id}` || !isFirst) return;
    isFirst = false;
    await add(d, 0);
  };
  row('Gamma').querySelector('.track-play')!.focus();
  key('ArrowUp', { altKey: true });
  assert.deepEqual(titles(), ['Alfa', 'Gamma', 'Beta']);
  await listed('Delta', 'Alfa', 'Gamma', 'Beta');
  await stored(marco, mine, 'Delta', 'Alfa', 'Gamma', 'Beta');
  assert.equal(focused(), 'Gamma');
  network.intercept = null;

  // Mentre si toglie: ciò che ha aggiunto l'altro compare, ciò che si è tolto non torna.
  let release = () => {};
  network.intercept = async (method) => {
    if (method === 'DELETE') await new Promise<void>((resolve) => (release = resolve));
  };
  key('Delete');
  assert.deepEqual(titles(), ['Delta', 'Alfa', 'Beta']);
  // Tornandoci la pagina aspetta la modifica, ma il server non è lento: dopo, ciò che fanno gli altri si deve leggere presto lo stesso.
  await visit('#/musica/playlist');
  await visit(at(mine));
  await add(e);
  await pause(1000);
  assert.deepEqual(titles(), ['Delta', 'Alfa', 'Beta'], 'finché la modifica è in viaggio il server direbbe com\'era prima');
  release();
  await listed('Delta', 'Alfa', 'Beta', 'Eco');
  network.intercept = null;

  // Una lettura partita prima di una modifica, e arrivata dopo, direbbe com'era.
  network.intercept = async (method, path, options) => {
    if (method !== 'GET' || path !== `/playlists/${mine.id}`) return;
    network.intercept = null;
    const old = await fetch(`${one.nass.base}/api/v1${path}`, options);
    await new Promise<void>((resolve) => (release = resolve));
    return old;
  };
  await anna.ok(200, 'PATCH', `/playlists/${mine.id}`, { name: 'Di tutti' });
  await until('la lettura è in viaggio', () => !network.intercept);
  await pause(20);
  row('Beta').querySelector('.track-play')!.focus();
  key('Delete');
  await stored(marco, mine, 'Delta', 'Alfa', 'Eco');
  release();
  await until('il nome nuovo', () => title() === 'Di tutti');
  assert.deepEqual(titles(), ['Delta', 'Alfa', 'Eco']);

  // Tolto da tutti e due: era ciò che si voleva, e non è un errore.
  byId('messaggi').replaceChildren();
  const { items } = await marco.ok(200, 'GET', `/playlists/${mine.id}`);
  expected.add('DELETE /playlists/…/items/… 404');
  network.intercept = async (method) => {
    if (method !== 'DELETE') return;
    network.intercept = null;
    await anna.ok(204, 'DELETE', `/playlists/${mine.id}/items/${items[0].id}`);
  };
  row('Delta').querySelector('.track-play')!.focus();
  key('Delete');
  await stored(marco, mine, 'Alfa', 'Eco');
  await until('di nuovo ferma', () => titles().join() === 'Alfa,Eco');
  assert.equal(byId('messaggi').querySelector('.bad'), null);

  // Cambiata da un altro mentre non la si guarda: ascoltandola dal suo menu vale com'è adesso.
  await visit('#/musica/playlist');
  await add(b);
  more('Di tutti');
  await pick('Riproduci');
  await hears('Alfa');
  assert.deepEqual(upcoming(), ['Eco', 'Beta']);
});

test('una lettura chiesta mentre si riordina aspetta anche ciò che si fa dopo: direbbe com\'era, e il server lo terrebbe', async (t) => {
  const one = await studio(t);
  const { marco } = one;
  const mine = await list(marco, 'La mia', numbered(3).map((name) => track(one, name)));
  await openMusic(t, one, marco);
  const { Edits } = await load('music/edits');
  const edits = new Edits(mine.id, new AbortController().signal, () => {});
  await edits.read();
  const [a, b, c] = edits.entries.map(({ id }: any) => id);
  const now = () => edits.entries.map(({ file }: any) => file.media.title);
  let release = () => {};
  network.intercept = async (method, path, options) => {
    if (method !== 'PUT') return;
    network.intercept = null;
    const done = await (await fetch(`${one.nass.base}/api/v1${path}`, options)).text();
    await new Promise<void>((resolve) => (release = resolve));
    return new Response(done);
  };
  edits.reorder([b, a, c]);
  await stored(marco, mine, 'Brano 2', 'Brano 1', 'Brano 3');
  // Chiesta più volte, dopo la modifica basta una: quella con cui si guarda com'è adesso.
  const reading = Promise.all([edits.read(), edits.read(), edits.read()]);
  edits.reorder([b, c, a]);
  calls.length = 0;
  release();
  await reading;
  assert.deepEqual([now(), calls.filter(({ path }) => path === `/playlists/${mine.id}`).length], [['Brano 2', 'Brano 3', 'Brano 1'], 2]);
  await stored(marco, mine, 'Brano 2', 'Brano 3', 'Brano 1');
});

test('la rete cade a metà di tre modifiche: un avviso solo, e si vede ciò che ha il server', async (t) => {
  const one = await studio(t);
  const { marco } = one;
  const mine = await list(marco, 'La mia', numbered(5).map((name) => track(one, name)));
  await openMusic(t, one, marco, at(mine));
  let count = 0;
  network.intercept = (method) => (method === 'DELETE' && ++count >= 2 ? offline() : undefined);
  const said: string[] = [];
  const region = byId('messaggi');
  const { replaceChildren } = region;
  region.replaceChildren = (...children: any[]) => {
    said.push(...children.map((child) => child.textContent));
    replaceChildren.apply(region, children);
  };
  t.after(() => void (region.replaceChildren = replaceChildren));
  row('Brano 1').querySelector('.track-play')!.focus();
  for (let i = 0; i < 3; i++) key('Delete');
  assert.deepEqual(titles(), ['Brano 4', 'Brano 5']);
  await listed('Brano 2', 'Brano 3', 'Brano 4', 'Brano 5');
  await stored(marco, mine, 'Brano 2', 'Brano 3', 'Brano 4', 'Brano 5');
  await pause(30);
  assert.deepEqual(said.filter((one) => !one.startsWith('“Brano')).length, 1, said.join('\n'));
  assert.equal(count, 3, 'quelle dopo si tentano lo stesso');

  // Senza rete del tutto, il nome e l'ordine tornano com'erano.
  let release = () => {};
  network.intercept = async (method) => {
    if (method === 'GET') return;
    await new Promise<void>((resolve) => (release = resolve));
    offline();
  };
  region.replaceChildren();
  assert.match(await options(), /Rinomina/);
  await pick('Rinomina');
  const box = await windowed('Rinomina playlist');
  fill('Nome', 'Un altro nome', box);
  press('Rinomina', box);
  await settled();
  assert.deepEqual([title(), pane().at(-1)], ['Un altro nome', 'La mia 4'], 'si vede subito');
  release();
  await until('torna', () => title() === 'La mia');
  assert.ok(region.querySelector('.bad'));
  row('Brano 5').querySelector('.track-play')!.focus();
  key('ArrowUp', { altKey: true });
  assert.deepEqual(titles(), ['Brano 2', 'Brano 3', 'Brano 5', 'Brano 4']);
  await until('la richiesta è partita', () => calls.some(({ method, path }) => method === 'PUT' && path.endsWith('/items')));
  release();
  await listed('Brano 2', 'Brano 3', 'Brano 4', 'Brano 5');
  assert.deepEqual([focused(), pane().at(-1)], ['Brano 5', 'La mia 4']);
});

test('quella di un altro si ascolta e basta; chi amministra la modifica; se non è più condivisa sparisce', async (t) => {
  const one = await studio(t);
  const { anna, marco } = one;
  const [onda, sale] = album(one, 'Mare', 'Mina', ['Onda', 'Sale']) as [string, string];
  const hidden = track(one, 'Lezione', { klass: one.nass.klass('files', 'Riservata', { [anna.id]: 'v---' }) });
  const hers = await list(anna, 'Di Anna', [onda, hidden, sale], { shared: true });
  await openMusic(t, one, marco, at(hers));
  assert.deepEqual([titles(), about()], [['Onda', 'Sale'], 'AAnna2 brani · 6 minCondivisa con tutti'], 'ognuno trova solo ciò che può ascoltare');
  assert.equal(await options(), 'Riproduci, Casuale, -, Riproduci dopo, Aggiungi in coda, Aggiungi a playlist, Scarica, -, Segnala a chi amministra');
  await shut();
  row('Onda').querySelector('.track-play')!.focus();
  writes();
  key('Delete');
  key('ArrowDown', { altKey: true });
  assert.equal(drag(row('Sale')).over(row('Onda')), false);
  assert.deepEqual([titles(), sent()], [['Onda', 'Sale'], []]);
  more('Onda');
  assert.ok(!(await menu()).includes('Togli'));
  await shut();
  await visit('#/musica/playlist');
  assert.deepEqual(tiles('playlist'), ['Di Anna | Anna · 2 brani · 6 min']);
  more('Di Anna');
  await pick('Segnala a chi amministra');
  assert.match((await until('la segnalazione', () => dialog())).textContent, /Di Anna/);
  press('Annulla', dialog()!);
  await settled();

  // La toglie a tutti mentre Marco la guarda.
  await visit(at(hers));
  await anna.ok(200, 'PATCH', `/playlists/${hers.id}`, { shared: false });
  await shows('Questa playlist non c\'è più');
  assert.match(text(), /È stata eliminata, o chi l'ha creata non la condivide più\./);
  assert.deepEqual([title(), actions(), rows().length], ['Playlist', [], 0]);
  check();
  await anna.ok(200, 'PATCH', `/playlists/${hers.id}`, { shared: true });
  await listed('Onda', 'Sale');

  // Chi amministra può cambiare anche quelle condivise degli altri, e non ha a chi segnalarle.
  const his = await list(marco, 'Di Marco', [onda, sale], { shared: true });
  await openMusic(t, one, anna, at(his));
  assert.equal(await options(), 'Aggiungi brani, Riordina e togli, Rinomina, ✓ Condivisa con tutti, -, Riproduci, Casuale, -, Riproduci dopo, Aggiungi in coda, Aggiungi a playlist, Scarica, -, Elimina playlist');
  assert.equal(document.activeElement.textContent, 'Aggiungi brani', 'dall\'interruttore acceso, premendo subito Invio, si smetterebbe di condividere');
  await shut();
  row('Onda').querySelector('.track-play')!.focus();
  key('Delete');
  await stored(marco, his, 'Sale');
  // Togliendo la condivisione torna di chi l'ha creata, e da qui sparisce.
  expected.add('GET /playlists/… 404');
  await options();
  await pick('Condivisa con tutti');
  await shows('Questa playlist non c\'è più');
  assert.equal(byId('messaggi').querySelector('.bad'), null);
  assert.equal((await marco.ok(200, 'GET', `/playlists/${his.id}`)).playlist.shared, false);
});

test('condividere: si dice che cosa vuol dire; tolto il permesso si può smettere ma non ricominciare', async (t) => {
  const one = await studio(t);
  const { anna, marco } = one;
  const mine = await list(marco, 'La mia', [track(one, 'Onda')]);
  await openMusic(t, one, marco, at(mine));
  assert.equal(about(), '1 brano · 3 min');
  assert.match(await options(), /, Condivisa con tutti, /);
  await pick('Condivisa con tutti');
  await toast('Ora la vedono tutti. Ognuno trova solo i brani che può già ascoltare');
  assert.match(about(), /Creata da te1 brano · 3 minCondivisa con tutti$/);
  await until('anche nel riquadro', () => byId(`riquadro-${mine.id}`).textContent.includes('Condivisa con tutti'));

  const allow = async (shared: boolean) => {
    calls.length = 0;
    await anna.ok(200, 'PATCH', `/admin/users/${marco.id}`, { can: { shared_playlists: shared } });
    await until('i permessi sono arrivati', () => calls.some(({ path, status }) => path === '/bootstrap' && status === 200));
  };
  await allow(false);
  assert.match(await options(), /✓ Condivisa con tutti/);
  await pick('Condivisa con tutti');
  await until('non più', () => !about().includes('Condivisa'));
  await until('confermato', () => !byId(`riquadro-${mine.id}`).textContent.includes('Condivisa'));
  assert.ok(!(await options()).includes('Condivisa'));
  await shut();

  // Il permesso tolto un attimo prima: il server rifiuta, e si torna a com'era.
  await allow(true);
  one.nass.ctx.db.run('UPDATE users SET can_shared_playlists = 0 WHERE id = ?', marco.id);
  expected.add('PATCH /playlists/… 403');
  await options();
  await pick('Condivisa con tutti');
  await toast('Non puoi condividere playlist.');
  await until('com\'era', () => about() === '1 brano · 3 min');
});

test('eliminarla: si chiede, si dice che i brani restano, e si torna all\'elenco; anche se intanto l\'ha eliminata un altro', async (t) => {
  const one = await studio(t);
  const { anna, marco } = one;
  const file = track(one, 'Onda');
  const [first, second, third] = [await list(marco, 'Prima', [file], { shared: true }), await list(marco, 'Seconda', [file]), await list(marco, 'Terza')];
  await openMusic(t, one, marco, at(first));
  await options();
  await pick('Elimina playlist');
  const box = await windowed('Eliminare “Prima”?');
  assert.match(box.textContent, /Sparisce anche per le persone con cui è condivisa\. I brani restano sul server\./);
  assert.equal(document.activeElement.textContent, 'Annulla', 'con Invio non si elimina');
  check();
  await anna.ok(204, 'DELETE', `/playlists/${first.id}`);
  expected.add('DELETE /playlists/… 404').add('GET /playlists/… 404');
  press('Elimina playlist', box);
  await settled();
  await arrived('#/musica/playlist');
  await toast('“Prima” eliminata');
  assert.deepEqual(tiles('playlist'), ['Seconda | 1 brano · 3 min', 'Terza | 0 brani']);

  // Dall'elenco: ci si resta, e il fuoco passa a quella accanto. Sparisce anche se l'elenco non è ancora stato riletto.
  control('Seconda, 1 brano · 3 min', document.querySelector('main')!).focus();
  more('Seconda');
  assert.equal(await menu(), 'Riproduci, Casuale, -, Riproduci dopo, Aggiungi in coda, Aggiungi a playlist, Scarica, -, Rinomina, Elimina playlist');
  await pick('Elimina playlist');
  assert.ok(!(await windowed('Eliminare “Seconda”?')).textContent.includes('Sparisce anche'));
  let release = hold((path, method) => method === 'GET' && path === '/playlists');
  press('Elimina playlist', dialog()!);
  await settled();
  await until('ne resta una', () => tiles('playlist').join() === 'Terza | 0 brani');
  await until('il segno su quella accanto', () => document.activeElement.getAttribute('aria-label') === 'Terza, 0 brani');
  network.intercept = null;
  release();
  assert.equal(location.hash, '#/musica/playlist');
  more('Terza');
  assert.equal(await menu(), 'Rinomina, Elimina playlist', 'vuota: non c\'è niente da ascoltare');
  await pick('Rinomina');
  const name = await windowed('Rinomina playlist');
  fill('Nome', 'Ultima', name);
  press('Rinomina', name);
  await until('rinominata', () => tiles('playlist').join() === 'Ultima | 0 brani');

  // Chi intanto è andato altrove ci resta.
  await visit(`#/musica/playlist/${third.id}`);
  await options();
  await pick('Elimina playlist');
  release = hold((_, method) => method === 'DELETE');
  press('Elimina playlist', await windowed('Eliminare “Ultima”?'));
  await visit('#/musica/brani');
  release();
  await toast('“Ultima” eliminata');
  assert.equal(location.hash, '#/musica/brani');
  network.intercept = null;

  // Il segnalibro di una che non c'è più: finché non si sa, la cima della pagina ha già la sua forma.
  release = hold((path) => path === `/playlists/${second.id}`);
  const isHero = () => document.querySelector('.music-room')!.hasAttribute('data-hero');
  location.hash = at(second);
  await until('la cima', isHero);
  assert.deepEqual([title(), actions()], ['Playlist', ['(Riproduci)', '(Casuale)']]);
  release();
  await shows('Questa playlist non c\'è più');
  assert.deepEqual([isHero(), actions()], [false, []]);
});

test('l\'elenco delle playlist: le mie e quelle degli altri, la ricerca anche per chi l\'ha creata', async (t) => {
  const one = await studio(t);
  const { anna, marco } = one;
  const files = numbered(3).map((name, i) => track(one, name, { duration: 1300 + i }));
  await list(marco, 'Corsa', files);
  await list(marco, 'Àlbe', [], { shared: true });
  await list(anna, 'Cena', files.slice(1), { shared: true });
  await list(anna, 'Privata', files);
  await openMusic(t, one, marco, '#/musica/playlist');
  const groups = () => document.querySelectorAll('.letter h2').filter((head) => head.visible).map((head) => head.textContent);
  assert.deepEqual([groups(), tiles('playlist')], [['Le mie', 'Condivise con me'], ['Àlbe | 0 brani', 'Corsa | 3 brani · 1 h 5 min', 'Cena | Anna · 2 brani · 43 min']]);
  assert.equal(control('Àlbe, 0 brani, Condivisa con tutti', document.querySelector('main')!).getAttribute('href')!.startsWith('#/musica/playlist/'), true);
  assert.deepEqual(document.querySelectorAll('.playlist').map((tile) => !!tile.querySelector('.playlist-shared')), [true, false, true]);
  find('Cerca una playlist', 'anna');
  assert.deepEqual([groups(), tiles('playlist')], [['Condivise con me'], ['Cena | Anna · 2 brani · 43 min']]);
  find('Cerca una playlist', 'zzz');
  assert.match(text(), /Nessun risultato per “zzz”/);
  check();
  find('Cerca una playlist', '');
  more('Cena');
  await pick('Riproduci');
  await hears('Brano 2');
  assert.deepEqual(upcoming(), ['Brano 3']);
  enter('Corsa, 3 brani · 1 h 5 min');
  await until('aperta', () => title() === 'Corsa');
  await listed(...numbered(3));
  assert.deepEqual(sounding(), ['Brano 2 playing'], 'da un\'altra playlist vale il brano');
  press('Casuale', document.querySelector('.title')!);
  await until('mescolata', () => new Set([playing(), ...upcoming()]).size === 3);
  assert.equal(sounding().length, 1);

  // Tornandoci un'altra volta il titolo c'è già mentre si aspetta: comparendo dopo sposterebbe l'elenco.
  await away();
  const release = hold((path) => path === '/playlists');
  location.hash = '#/musica/playlist';
  await until('l\'attesa', () => document.querySelectorAll('.playlist.music-grey').length === 6);
  assert.deepEqual(groups(), ['Le mie']);
  network.intercept = null;
  release();
  await arrived('#/musica/playlist');
  assert.deepEqual([groups(), tiles('playlist').length], [['Le mie', 'Condivise con me'], 3]);
});

test('«Aggiungi a playlist»: solo quelle che si possono cambiare, le ultime usate per prime; se la risposta si perde non si aggiunge due volte', async (t) => {
  const one = await studio(t);
  const { nass, anna, marco } = one;
  const [onda] = album(one, 'Mare', 'Mina', ['Onda', 'Sale']);
  const [first, second] = [await list(marco, 'Prima', [onda!]), await list(marco, 'Seconda')];
  await list(anna, 'Di Anna', [], { shared: true });
  nass.ctx.db.run('UPDATE playlists SET updated_at = updated_at + 1000 WHERE id = ?', first.id);
  await openMusic(t, one, marco, '#/musica/brani');
  enter('Azioni per Sale');
  await pick('Aggiungi a playlist');
  const box = await windowed('Aggiungi a playlist');
  await until('le playlist', () => box.all('.pick').length === 3);
  const picks = () => box.all('.pick').map((one) => one.textContent);
  assert.deepEqual(picks(), ['Nuova playlist', 'Prima1 brano · 3 min', 'Seconda0 brani'], 'quella di Anna non si può cambiare');
  assert.equal(box.querySelector('.dialog-about')!.textContent, 'Sale');
  check();
  fill('Cerca una playlist', 'sec', box);
  control('Cerca una playlist', box).fire('keydown', { key: 'Enter' });
  assert.deepEqual(picks(), ['Nuova playlist', 'Seconda0 brani']);
  control('Cerca una playlist', box).fire('keydown', { key: 'ArrowDown' });
  assert.ok(document.activeElement.className.includes('pick'));

  // Il server l'ha aggiunto, ma la risposta non arriva: riprovando non deve finirci due volte.
  network.intercept = async (method, path, options) => {
    if (method !== 'POST') return;
    network.intercept = null;
    await fetch(`${nass.base}/api/v1${path}`, options);
    offline();
  };
  control('Seconda0 brani', box).click();
  await until('l\'errore, dove si sta guardando', () => box.querySelector('.problem')!.visible);
  control('Seconda0 brani', box).click();
  await settled();
  await toast('Aggiunto a “Seconda”');
  assert.deepEqual(await kept(marco, second), ['Sale']);
  assert.equal(focused(), 'Sale');

  // Una nuova, con dentro un album intero: si propone il suo nome.
  await visit('#/musica/album');
  more('Mare');
  await pick('Aggiungi a playlist');
  await until('le playlist', () => dialog()?.all('.pick').length === 3);
  press('Nuova playlist', dialog()!);
  const made = await windowed('Nuova playlist');
  assert.equal(control('Nome', made).value, 'Mare');
  assert.match(made.textContent, /Contiene già 2 brani\./);
  check();
  press('Crea', made);
  await settled();
  await toast('2 brani aggiunti a “Mare”');
  assert.equal(location.hash, '#/musica/album', 'si resta dove si era');

  // Toglierne tanti, uno per uno, ci metterebbe troppo: «Annulla» non si offre.
  album(one, 'Tutto', 'Pino', numbered(21));
  await until('l\'album nuovo', () => tiles('album').includes('Tutto | Pino'));
  more('Tutto');
  await pick('Aggiungi a playlist');
  await until('le playlist', () => dialog()?.all('.pick').length === 4);
  control('Seconda1 brano · 3 min', dialog()!).click();
  await until('l\'avviso, senza «Annulla»', () => byId('messaggi').textContent === '21 brani aggiunti a “Seconda”');
  const all = (await marco.ok(200, 'GET', '/playlists')).items;
  assert.deepEqual(await kept(marco, all.find((one: any) => one.name === 'Mare')), ['Onda', 'Sale']);
});

test('se intanto un brano è sparito, o la playlist, si dice quale dei due; e il doppio clic aggiunge una volta', async (t) => {
  const one = await studio(t);
  const { anna, marco } = one;
  const [onda, sale] = [track(one, 'Onda'), track(one, 'Sale')];
  const [mine, other] = [await list(marco, 'La mia', [onda]), await list(marco, 'Altra')];
  await openMusic(t, one, marco, '#/musica/brani');
  const choose = async () => {
    const box = await windowed('Aggiungi a playlist');
    await until('le playlist', () => box.all('.pick').length > 1);
    return box;
  };
  // La pagina non lo sa ancora: gli avvisi dal server tardano.
  const late = { hold: true };
  network.intercept = (_, path) => (late.hold && path.startsWith('/music/tracks') ? offline() : undefined);
  right('Sale');
  await pick('Aggiungi a playlist');
  const box = await choose();
  await anna.ok(204, 'DELETE', `/files/${sale}`);
  expected.add('POST /playlists/…/items 404').add('POST /playlists 404').add('GET /playlists/… 404');
  control('La mia1 brano · 3 min', box).click();
  await until('il motivo', () => box.querySelector('.problem')!.textContent === 'Non è stato aggiunto nulla: almeno uno dei brani non è più disponibile');
  press('Nuova playlist', box);
  const made = await windowed('Nuova playlist');
  press('Crea', made);
  await until('il motivo', () => made.textContent.includes('Playlist non creata: almeno uno dei brani non è più disponibile'));
  press('Annulla', made);
  await until('di nuovo la prima', () => dialog() === box);
  press('Annulla', box);
  await settled();
  late.hold = false;

  right('Onda');
  await pick('Aggiungi a playlist');
  const again = await choose();
  await marco.ok(204, 'DELETE', `/playlists/${other.id}`);
  control('Altra0 brani', again).click();
  await until('il motivo', () => again.querySelector('.problem')!.textContent === 'Questa playlist non c\'è più');
  const pickOf = control('La mia1 brano · 3 min', again);
  pickOf.click();
  pickOf.click();
  await settled();
  await toast('Aggiunto a “La mia”');
  await stored(marco, mine, 'Onda', 'Onda');
});
