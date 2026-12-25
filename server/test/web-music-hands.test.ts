import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check, control, key, page, pause, press, until, type Element } from './web-dom.ts';
import {
  about, album, arrived, chosen, click, drag, find, focused, hears, hold, kept, list, menu, more, nameOf, numbered, openMusic, pick, play, playing, popup, row, rows, shut, sight, sounding, studio, tiles,
  titles, track, upcoming, visit,
} from './web-music-desk.ts';
import { byId, calls, network, openWeb, shows, toast, writes } from './web-real.ts';

// Che cosa si fa con i brani: ascoltarli, sceglierne più d'uno, muoversi con la tastiera, trascinarli. Con il server e il lettore veri.

const { document, location } = page;
const bar = () => document.querySelectorAll('.selection').find((one) => one.visible);
/** Ciò che si legge nella barra di chi sta scegliendo; tra parentesi i comandi spenti. */
const picking = () => {
  const one = bar();
  const commands = one?.all('.selection-commands button').filter((button) => button.visible).map((button) => (button.disabled ? `(${button.title})` : button.title)) ?? [];
  return one && [one.querySelector('.selection-title')!.textContent, ...commands].join(', ');
};
const right = (name: string) => row(name).querySelector('.track-main')!.fire('contextmenu', { clientX: 40, clientY: 40 });

test('premere un brano lo ascolta, con il resto dell\'elenco in coda; il brano in corso è segnato dappertutto', async (t) => {
  const one = await studio(t);
  album(one, 'Mare', 'Mina', ['Onda', 'Sale', 'Vento']);
  track(one, 'Altrove', { artist: 'Pino' });
  await openMusic(t, one, one.marco, '#/musica/brani');
  play('Onda');
  await hears('Onda');
  assert.deepEqual([sounding(), upcoming()], [['Onda playing'], ['Sale', 'Vento']], 'da lì in poi, nell\'ordine in cui si vedono');
  assert.equal(row('Onda').querySelector('.track-play')!.getAttribute('aria-current'), 'true');
  assert.equal(row('Onda').querySelector('.track-play')!.textContent, 'Onda, Mina, In riproduzione');
  check();

  press('Pausa', document.querySelector('.player-center')!);
  await until('in pausa', () => sounding()[0] === 'Onda paused');
  play('Onda');
  await until('riprende', () => sounding()[0] === 'Onda playing');
  assert.deepEqual(upcoming(), ['Sale', 'Vento'], 'non ricomincia da capo');
  // Premuto ancora mentre suona apre il lettore grande.
  play('Onda');
  await until('il lettore grande', () => document.querySelector('.stage')?.visible);
  page.history.back();
  await until('chiuso', () => !document.querySelector('.stage')?.visible);
  // Chi è abituato al doppio clic vuole solo ascoltarlo.
  await visit('#/musica/brani');
  for (const detail of [1, 2]) row('Sale').querySelector('.track-play')!.fire('click', { detail });
  row('Sale').querySelector('.track-play')!.fire('dblclick', { detail: 2 });
  await hears('Sale');
  await pause(20);
  assert.ok(!document.querySelector('.stage')?.visible, 'il lettore grande resta chiuso');

  // In un altro elenco lo stesso brano è segnato, ma premendolo si ascolta quell'elenco.
  await visit('#/musica/album/Mare/Mina');
  assert.deepEqual(sounding(), ['Sale playing']);
  play('Vento');
  await hears('Vento');
  assert.deepEqual([sounding(), upcoming()], [['Vento playing'], []]);
  press('Riproduci', document.querySelector('.title')!);
  await hears('Onda');
  assert.deepEqual(upcoming(), ['Sale', 'Vento']);
  await visit('#/musica');
  assert.deepEqual(sounding(), ['Onda playing'], 'la musica continua cambiando pagina');
});

test('tornando indietro con un menu aperto se ne va anche lui: parlava di ciò che si guardava prima', async (t) => {
  const one = await studio(t);
  const mine = await list(one.marco, 'La mia', [track(one, 'Onda')]);
  await openMusic(t, one, one.marco, '#/musica');
  await visit(`#/musica/playlist/${mine.id}`);
  more('Onda');
  assert.match(await menu(), /Togli dalla playlist/);
  page.history.back();
  await arrived('#/musica');
  assert.equal(document.querySelector('.popup'), null);
});

test('dal menu di un album o di un artista i brani si chiedono solo allora; se non ce ne sono più si dice', async (t) => {
  const one = await studio(t);
  album(one, 'Mare', 'Mina', ['Onda', 'Sale']);
  album(one, 'Terra', 'Mina feat. Pino', ['Sasso'], { year: 1990 });
  track(one, 'Sciolta', { artist: 'Mina' });
  await openMusic(t, one, one.marco, '#/musica/album');
  calls.length = 0;
  more('Mare');
  assert.equal(await menu(), 'Riproduci, Casuale, -, Riproduci dopo, Aggiungi in coda, Aggiungi a playlist, Scarica');
  assert.deepEqual(calls.map(({ path }) => path), []);
  await pick('Riproduci');
  await hears('Onda');
  assert.deepEqual(calls.filter(({ path }) => path.startsWith('/music')).map(({ path }) => path), ['/music/tracks?album=Mare&sort=album&limit=200']);
  const release = hold((path) => path.includes('album=Terra'));
  more('Terra');
  await pick('Riproduci dopo');
  await toast('Preparo i brani');
  release();
  await toast('Aggiunto alla coda');
  network.intercept = null;
  assert.deepEqual(upcoming(), ['Sasso', 'Sale']);
  await visit('#/musica/artisti');
  more('Mina');
  await pick('Aggiungi in coda');
  await toast('4 brani aggiunti alla coda');
  assert.deepEqual(upcoming(), ['Sasso', 'Sale', 'Sasso', 'Onda', 'Sale', 'Sciolta'], 'gli album dal più recente, poi i brani sciolti');

  // Un album finito nel cestino di un altro mentre il menu era aperto.
  await visit('#/musica/album');
  more('Mare');
  network.intercept = async (_, path) => (path.includes('album=Mare') ? new Response(JSON.stringify({ items: [], next_cursor: null })) : undefined);
  await pick('Riproduci');
  await toast('Qui non ci sono più brani');
  assert.equal(playing(), 'Onda');
  network.intercept = async (_, path) => {
    if (path.includes('album=Mare')) throw new TypeError('rete');
  };
  control('Mare, Mina', document.querySelector('main')!).fire('contextmenu', { clientX: 40, clientY: 40 });
  await pick('Aggiungi in coda');
  await until('un errore si dice', () => byId('messaggi').querySelector('.bad'));
});

test('di un elenco lungo arrivano tutti anche cambiando pagina; «Casuale» pesca anche oltre i primi duecento, mai due volte', async (t) => {
  const one = await studio(t);
  for (const name of numbered(450)) track(one, name);
  await openMusic(t, one, one.marco);
  // Le pagine seguenti non arrivano finché l'elenco è aperto: la musica le chiederà da sé.
  network.intercept = (_, path) => {
    if (path.includes('cursor=')) throw new TypeError('rete');
  };
  await visit('#/musica/brani');
  assert.deepEqual([rows().length, about()], [200, '450 brani']);
  await shows('Riprova');
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  network.intercept = async (_, path) => {
    if (path.includes('/music/tracks?sort=title')) await gate;
  };
  play('Brano 3');
  await hears('Brano 3');
  await visit('#/musica/artisti');
  release();
  await until('tutti in coda', () => document.querySelector('.player .queue-about')!.textContent.startsWith('447 brani') || (upcoming(), false));
  const wanted = numbered(447, 'Brano', 4);
  await until('disegnati', () => upcoming().length === 447);
  assert.deepEqual(upcoming(), wanted);

  await visit('#/musica/brani');
  await until('le altre pagine', () => rows().length === 450);
  press('Casuale', document.querySelector('.title')!);
  await until('l\'ordine casuale', () => upcoming().length === 449);
  const heard = [playing(), ...upcoming()];
  assert.equal(new Set(heard).size, 450, 'nessuno due volte');
  assert.ok(heard.slice(0, 200).some((name) => Number(name.split(' ')[1]) > 200), 'anche oltre i primi duecento');
  assert.notDeepEqual(heard, numbered(450));
});

test('scaricare: un brano com\'è, più d\'uno in un archivio; ciò che è due volte in una playlist, una volta sola', async (t) => {
  const one = await studio(t);
  const [onda, sale] = album(one, 'Mare', 'Mina', ['Onda', 'Sale']) as [string, string];
  await list(one.marco, 'Doppia', [onda, sale, onda]);
  await openMusic(t, one, one.marco, '#/musica/brani');
  writes();
  more('Onda');
  await pick('Scarica');
  await until('il suo indirizzo', () => calls.some(({ path, status }) => path === `/files/${onda}/link` && status < 300));
  await visit('#/musica/playlist');
  writes();
  more('Doppia');
  await pick('Scarica');
  await toast('2 file in un archivio ZIP');
  assert.deepEqual(writes().map(({ path, body }) => [path, body.file_ids]), [['/downloads', [onda, sale]]]);
});

test('scegliere più brani: caselle, Maiuscole, Comando, tutti insieme; la barra dice quanti sono e che cosa si può farne', async (t) => {
  const one = await studio(t);
  for (const name of numbered(6)) track(one, name, { artist: 'Mina' });
  await openMusic(t, one, one.marco, '#/musica/brani');
  assert.equal(bar(), undefined);
  click('Brano 1', { metaKey: true }, '.track-link');
  assert.equal(bar(), undefined, 'un collegamento si apre in un\'altra scheda, e basta');
  row('Brano 2').querySelector('input')!.click();
  assert.deepEqual([chosen(), picking()], [['Brano 2'], '1 brano scelto, Riproduci, Aggiungi a playlist, Altro'], 'da un elenco non si toglie nulla');
  click('Brano 4', { shiftKey: true });
  assert.deepEqual(chosen(), ['Brano 2', 'Brano 3', 'Brano 4']);
  click('Brano 3', { metaKey: true });
  assert.deepEqual(chosen(), ['Brano 2', 'Brano 4']);
  assert.deepEqual(rows().map((one) => one.querySelector('input')!.checked), [false, true, false, true, false, false]);
  click('Brano 6');
  assert.deepEqual([chosen(), playing()], [['Brano 2', 'Brano 4', 'Brano 6'], ''], 'mentre si sceglie un clic sceglie');
  check();

  // Il tasto destro su uno dei scelti vale per tutti; su un altro solo per lui.
  right('Brano 4');
  assert.equal(await menu(), 'Riproduci, Riproduci dopo, Aggiungi in coda, -, Aggiungi a playlist, Scarica');
  await shut();
  right('Brano 1');
  assert.match(await menu(), /Vai all'artista, Scarica, -, Seleziona$/);
  await shut();
  press('Altro', bar()!);
  assert.equal(await menu(), 'Riproduci dopo, Aggiungi in coda, -, Scarica');
  await pick('Aggiungi in coda');
  await toast('3 brani aggiunti alla coda');
  assert.deepEqual(['Brano 2', ...upcoming()], ['Brano 2', 'Brano 4', 'Brano 6']);
  press('Riproduci', bar()!);
  await hears('Brano 2');
  assert.deepEqual(upcoming(), ['Brano 4', 'Brano 6']);

  assert.equal(key('a', { metaKey: true }), true, 'dentro il lettore i tasti sono suoi');
  row('Brano 2').querySelector('.track-play')!.focus();
  assert.equal(key('a', { metaKey: true }), false);
  await until('tutti', () => chosen().length === 6);
  press('Deseleziona', bar()!);
  assert.deepEqual([chosen(), bar()], [[], undefined]);
  byId('ordine').focus();
  key('a', { metaKey: true });
  await until('tutti', () => chosen().length === 6);
  assert.equal(document.activeElement.textContent, 'Deseleziona', 'la barra copre il pulsante su cui si era');
  key('Escape');

  // Dal menu si comincia a scegliere apposta: anche senza nulla di scelto si continua, fino a «Fine» o a Esc.
  more('Brano 5');
  await pick('Seleziona');
  click('Brano 5');
  assert.deepEqual([chosen(), picking()], [[], 'Scegli i brani, (Riproduci), (Aggiungi a playlist), (Altro)']);
  press('Seleziona tutto', bar()!);
  await until('tutti', () => chosen().length === 6);
  key('Escape');
  assert.deepEqual([chosen(), bar()], [[], undefined]);

  // Ciò che sparisce non resta scelto.
  click('Brano 5', { metaKey: true });
  click('Brano 1', { metaKey: true });
  assert.deepEqual(chosen(), ['Brano 1', 'Brano 5']);
  await one.anna.ok(204, 'DELETE', `/files/${row('Brano 5').getAttribute('data-id')}`);
  await until('uno di meno', () => rows().length === 5);
  assert.deepEqual([chosen(), picking()!.split(',')[0]], [['Brano 1'], '1 brano scelto']);
  await one.anna.ok(204, 'DELETE', `/files/${row('Brano 1').getAttribute('data-id')}`);
  await until('due di meno', () => rows().length === 4);
  assert.equal(bar(), undefined, 'non resta nulla di scelto, e si smette');
  click('Brano 2', { metaKey: true });
  const end = control('Fine', bar()!);
  end.focus();
  end.click();
  assert.deepEqual([bar(), focused()], [undefined, 'Brano 2'], 'la barra sparisce, il segno no');
});

test('«Seleziona tutto» in un elenco lungo prende anche i brani non ancora arrivati', async (t) => {
  const one = await studio(t);
  for (const name of numbered(420)) track(one, name);
  await openMusic(t, one, one.marco);
  network.intercept = (_, path) => {
    if (path.includes('cursor=')) throw new TypeError('rete');
  };
  await visit('#/musica/brani');
  await shows('Riprova');
  key('a', { metaKey: true });
  await toast('Il server non risponde.');
  assert.match(picking()!, /^200 brani scelti/, 'non sono tutti, e si dice perché');
  network.intercept = null;
  key('a', { metaKey: true });
  await until('tutti', () => chosen().length === 420);
  assert.match(picking()!, /^420 brani scelti/);
});

test('con la tastiera: dalle frecce alle righe, dentro una riga con Tab, la ricerca con «/», il menu e ritorno', async (t) => {
  const one = await studio(t);
  for (const name of numbered(12)) track(one, name, { artist: 'Mina', album: 'Mare' });
  await openMusic(t, one, one.marco, '#/musica/brani');
  assert.equal(document.activeElement.tagName, 'H1');
  key('ArrowDown');
  assert.ok(focused(), 'si entra tra le righe che si vedono');
  key('Home');
  assert.equal(focused(), 'Brano 1');
  const reachable = () => rows().filter((one) => one.all('a, button, input').some((control) => control.tabIndex === 0)).map(nameOf);
  assert.deepEqual(reachable(), ['Brano 1'], 'con Tab si arriva a una riga sola');
  assert.deepEqual(row('Brano 1').all('a, button, input').map((control) => control.tabIndex), [0, 0, 0, 0, 0]);
  for (const [name, to] of [['ArrowDown', 'Brano 2'], ['End', 'Brano 12'], ['PageUp', 'Brano 2'], ['ArrowUp', 'Brano 1'], ['ArrowUp', 'Brano 1'], ['PageDown', 'Brano 11'], ['Home', 'Brano 1']] as const) {
    key(name);
    assert.deepEqual([focused(), reachable()], [to, [to]], name);
  }
  key('ArrowDown', { shiftKey: true });
  key('ArrowDown', { shiftKey: true });
  assert.deepEqual(chosen(), ['Brano 1', 'Brano 2', 'Brano 3']);
  key('ArrowUp', { shiftKey: true });
  assert.deepEqual(chosen(), ['Brano 1', 'Brano 2']);
  key('Escape');
  assert.deepEqual([chosen(), focused()], [[], 'Brano 2']);

  key('/');
  assert.equal(document.activeElement.id, 'cerca-musica');
  assert.equal(key('/'), true, 'nel campo è una lettera come le altre');
  key('ArrowDown');
  assert.equal(focused(), 'Brano 2', 'si riprende da dove si era');

  // Il menu si apre, si scorre e rende il fuoco.
  row('Brano 2').querySelector('.track-more button')!.focus();
  row('Brano 2').querySelector('.track-more button')!.click();
  const one_ = await popup();
  assert.equal(document.activeElement.textContent.trim(), 'Riproduci');
  key('ArrowDown');
  assert.equal(document.activeElement.textContent.trim(), 'Riproduci dopo');
  one_.hidePopover();
  await until('chiuso', () => !document.querySelector('.popup'));
  assert.equal(focused(), 'Brano 2');

  // Anche nelle griglie, e nel riquadro accanto.
  await visit('#/musica/album');
  key('ArrowDown');
  assert.equal(document.activeElement.getAttribute('aria-label'), 'Mare, Mina');
  byId('riquadro-home').focus();
  key('ArrowDown');
  key('ArrowDown');
  assert.equal(document.activeElement.id, 'riquadro-albums');
  key('ArrowUp');
  assert.equal(document.activeElement.id, 'riquadro-playlists');
});

test('di un elenco lungo stanno nella pagina solo le righe vicine; con la tastiera si arriva lo stesso dappertutto', async (t) => {
  const one = await studio(t);
  const mine = await list(one.marco, 'Lunga', numbered(230).map((name) => track(one, name)));
  const see = sight(t);
  await openMusic(t, one, one.marco, `#/musica/playlist/${mine.id}`);
  const blocks = document.querySelectorAll('.tracks tbody');
  const there = () => blocks.map((block) => block.children.length).join(' ');
  assert.equal(there(), '25 25 25 25 25 25 25 25 0 0', 'se ne disegnano duecento alla volta');
  row('Brano 1').querySelector('.track-play')!.focus();
  for (const block of blocks) see(block, false);
  assert.equal(there(), '25 0 0 0 0 0 0 0 0 0', 'dove c\'è il fuoco restano');
  const up = drag(row('Brano 1'));
  assert.equal(document.querySelector('main')!.fire('dragover', { dataTransfer: up.transfer, clientY: 900 }), true, 'l\'ultima riga è lontana: qui sotto non c\'è il fondo');
  row('Brano 1').fire('dragend');

  key('End');
  assert.deepEqual([focused(), row('Brano 230').getAttribute('aria-rowindex'), document.querySelector('.tracks')!.getAttribute('aria-rowcount')], ['Brano 230', '231', '231']);
  for (const block of blocks) see(block, false);
  assert.equal(there(), '0 0 0 0 0 0 0 0 0 5');
  key('PageUp');
  assert.deepEqual([focused(), there()], ['Brano 220', '0 0 0 0 0 0 0 0 25 5']);
  see(blocks[1]!, true);
  assert.equal(there(), '0 25 0 0 0 0 0 0 25 5');

  // Ciò che si ha in mano resta dov'è finché non lo si lascia.
  const held = drag(row('Brano 30'));
  see(blocks[1]!, false);
  assert.equal(there(), '0 25 0 0 0 0 0 0 25 5');
  held.drop(byId('riquadro-songs'));
  assert.equal(focused(), 'Brano 30');
  row('Brano 220').querySelector('.track-play')!.focus();
  see(blocks[1]!, false);
  assert.equal(there(), '0 0 0 0 0 0 0 0 25 5');
});

test('le copertine chieste e passate via, scorrendo in fretta un elenco lungo, si richiedono tornando lì', async (t) => {
  const one = await studio(t);
  const mine = await list(one.marco, 'Lunga', numbered(60).map((name) => track(one, name)));
  one.nass.ctx.db.run('UPDATE files SET has_thumbnail = 1');
  await openWeb(t, one.nass, one.marco, '#/profilo');
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  network.intercept = async (_, path) => {
    if (!path.includes('thumbnail')) return;
    await gate;
    return new Response('copertina', { status: 200 });
  };
  await visit('#/musica/playlist');
  // Che le copertine si vedono lo dice il browser finto; quali righe sono vicine, da qui in poi la prova.
  const see = sight(t);
  await visit(`#/musica/playlist/${mine.id}`);
  const [first, second] = document.querySelectorAll('.tracks tbody');
  see(second!, false);
  release();
  const pictures = (block: Element) => block.all('.thumb img').length;
  await until('quelle vicine', () => pictures(first!) === 25);
  assert.equal(second!.children.length, 0);
  see(second!, true);
  await until('anche le altre', () => pictures(second!) === 25);
});

test('trascinare brani, album e artisti su una playlist del riquadro: si illumina solo dove si può lasciare', async (t) => {
  const one = await studio(t);
  const { anna, marco } = one;
  const [onda] = album(one, 'Mare', 'Mina', ['Onda', 'Sale']);
  track(one, 'Altro', { artist: 'Pino' });
  const mine = await list(marco, 'La mia', [onda!]);
  const hers = await list(anna, 'Di Anna', [], { shared: true });
  await openMusic(t, one, marco, '#/musica/brani');
  const [spot, closed] = [byId(`riquadro-${mine.id}`), byId(`riquadro-${hers.id}`)];
  writes();

  const held = drag(row('Altro'));
  assert.deepEqual([held.transfer.picture, held.transfer.effectAllowed], ['Altro', 'copyMove']);
  assert.equal(held.over(closed), false, 'in quella di un altro non si può');
  assert.equal(closed.getAttribute('data-over'), null);
  assert.equal(held.over(spot.querySelector('.pane-label')!), true);
  assert.deepEqual([spot.getAttribute('data-over'), held.transfer.dropEffect], ['true', 'copy']);
  held.over(byId('riquadro-songs'));
  assert.equal(spot.getAttribute('data-over'), null);
  assert.equal(held.drop(spot), true);
  assert.equal(focused(), 'Altro');
  await toast('Aggiunto a “La mia”');
  assert.deepEqual([await kept(marco, mine), document.querySelector('.pane [data-over]')], [['Onda', 'Altro'], null]);
  assert.deepEqual(writes().map(({ method, path }) => `${method} ${path}`), [`POST /playlists/${mine.id}/items`]);

  // Con più righe scelte vengono tutte, nell'ordine in cui si vedono.
  click('Sale', { metaKey: true });
  click('Altro', { metaKey: true });
  const both = drag(row('Sale'));
  assert.equal(both.transfer.picture, '2 brani');
  both.drop(byId(`riquadro-${mine.id}`));
  await toast('2 brani aggiunti a “La mia”');
  assert.deepEqual(await kept(marco, mine), ['Onda', 'Altro', 'Altro', 'Sale']);

  // Un album: i brani si leggono solo lasciandolo.
  await visit('#/musica/album');
  calls.length = 0;
  const cover = drag(document.querySelector('.album')!);
  assert.deepEqual([cover.transfer.picture, calls.length], ['Mare', 0]);
  cover.drop(byId(`riquadro-${mine.id}`));
  await toast('2 brani aggiunti a “La mia”');
  assert.equal((await kept(marco, mine)).length, 6);

  // Una playlist su un'altra; su sé stessa no, e se intanto si è vuotata lo si dice.
  const other = await list(marco, 'Vuota');
  await visit('#/musica/playlist');
  await until('anche la nuova', () => tiles('playlist').length === 3);
  const tile = (name: string) => document.querySelectorAll('.playlist').find((one) => one.textContent.includes(name))!;
  const [from, to] = [tile('La mia'), tile('Vuota')];
  const whole = drag(from);
  assert.deepEqual([whole.over(from), whole.over(tile('Di Anna'))], [false, false]);
  assert.equal(whole.drop(to), true);
  await toast('6 brani aggiunti a “Vuota”');
  assert.equal((await kept(marco, other)).length, 6);
  drag(tile('Di Anna')).drop(tile('Vuota'));
  await toast('Qui non ci sono più brani');

  // Ciò che viene da un altro programma non è cosa nostra.
  to.fire('dragover', { dataTransfer: { types: ['Files'] }, clientY: 0 });
  assert.equal(to.getAttribute('data-over'), null);
});

test('su un telefono: un tocco ascolta, la ricerca sta nella pagina iniziale e nei risultati', async (t) => {
  const one = await studio(t);
  album(one, 'Mare', 'Mina', ['Onda', 'Sale']);
  await openMusic(t, one, one.marco);
  page.resize(true);
  await pause();
  assert.ok(document.querySelector('main')!.all('#cerca-musica').length === 1, 'il riquadro è chiuso, e il campo è nella pagina');
  check();
  find('Cerca nella musica', 'onda');
  await arrived('#/musica/cerca');
  assert.deepEqual([titles(), document.querySelector('main')!.all('#cerca-musica').length, document.activeElement.id], [['Onda'], 1, 'cerca-musica']);
  find('Cerca nella musica', '');
  await arrived('#/musica');
  await visit('#/musica/brani');
  assert.equal(document.querySelector('main')!.all('#cerca-musica').length, 0, 'negli elenchi c\'è il campo dell\'elenco');
  row('Sale').querySelector('.track-play')!.focus();
  key('/');
  assert.equal(document.activeElement.id, 'cerca-qui');
  key('ArrowDown');
  assert.equal(focused(), 'Sale', 'dal campo si torna dove si era');

  // Il campo è anche nel riquadro, che si chiude per mostrare i risultati e rende il fuoco a chi l'ha aperto: si continua a scrivere lo stesso.
  const [opener, drawer] = [document.querySelector('.pane-button')!, byId('riquadro')];
  const { hidePopover } = drawer;
  drawer.hidePopover = () => {
    if (drawer.contains(document.activeElement)) opener.focus();
    hidePopover.call(drawer);
  };
  opener.focus();
  opener.click();
  byId('cerca-musica').focus();
  find('Cerca nella musica', 'mina');
  await arrived('#/musica/cerca');
  assert.deepEqual([document.activeElement.id, drawer.visible, document.querySelector('main')!.all('#cerca-musica').length], ['cerca-musica', false, 1]);
  click('Sale', { pointerType: 'touch' });
  await hears('Sale');
  // Qualche browser il dito lo dice solo prima del clic.
  row('Onda').fire('pointerdown', { pointerType: 'touch' });
  click('Onda');
  await hears('Onda');
  click('Sale', { pointerType: 'touch' });
  await hears('Sale');
  more('Onda');
  await pick('Seleziona');
  click('Sale', { pointerType: 'touch' });
  assert.deepEqual([chosen(), playing()], [['Onda', 'Sale'], 'Sale'], 'mentre si sceglie un tocco sceglie');
});
