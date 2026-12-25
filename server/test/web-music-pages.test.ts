import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check, control, page, pause, press, set, until } from './web-dom.ts';
import {
  about, actions, album, arrived, away, back, enter, filters, find, focused, heads, hears, hold, line, list, listed, load, menu, more, numbered, openMusic, pane, parts, pick, play, row, rows, shut,
  studio, tiles, title, titles, track, upcoming, visit, windowed,
} from './web-music-desk.ts';
import { byId, calls, expected, hides, network, openWeb, shows, text } from './web-real.ts';

// Le pagine della musica con il server vero: che cosa si legge in ognuna, e come si passa dall'una all'altra.

const { document, location } = page;
/** Ciò che si è chiesto al server, senza ciò che serve alla cornice. */
const asked = () => calls.filter(({ method, path }) => method === 'GET' && /^\/(music|playlists|files)/.test(path)).map(({ path }) => path);
const link = (label: string) => control(label, document.querySelector('main')!).getAttribute('href');
const order = async (name: string) => {
  byId('ordine').click();
  await pick(name);
};
const offline = (): never => {
  throw new TypeError('rete');
};

test('l\'ingresso: le quattro voci, gli album e i brani appena arrivati, con cinque richieste sole', async (t) => {
  const one = await studio(t);
  album(one, 'Studio Uno', 'Mina', ['Un\'ora sola', 'Città vuota']);
  track(one, 'A due voci', { artist: 'Mina feat. Ornella', album: 'studio uno', track: 3 });
  for (const name of numbered(7, 'Sciolto')) track(one, name);
  track(one, 'Live 1', { album: 'Live', artist: 'Vasco', duration: 3725 });
  await list(one.marco, 'Domenica');
  await openMusic(t, one, one.marco);

  assert.deepEqual([title(), about(), actions()], ['Musica', '', ['Nuova playlist']]);
  const ways = document.querySelectorAll('.music-ways a').map((way) => `${way.textContent} ${way.getAttribute('href')}`);
  assert.deepEqual(ways, ['Playlist1 #/musica/playlist', 'Album2 #/musica/album', 'Artisti2 #/musica/artisti', 'Brani11 #/musica/brani']);
  assert.deepEqual(parts(), ['Aggiunti di recente', 'Ultimi brani']);
  assert.deepEqual(tiles('album'), ['Live | Vasco', 'Studio Uno | Mina'], 'gli ospiti non fanno un altro album');
  assert.deepEqual(titles(), ['Live 1', ...numbered(7, 'Sciolto').reverse()], 'gli ultimi otto');
  assert.equal(line('Live 1'), 'Live 1 | Vasco | Live | 1:02:05');
  assert.match(line('Sciolto 7'), /^Sciolto 7 \| \d+:\d\d \| 3:00$/, 'senza artista si legge quando è arrivato');
  assert.deepEqual([link('Mostra tutti: Aggiunti di recente'), link('Mostra tutti: Ultimi brani')], ['#/musica/album', '#/musica/brani?ordine=recenti']);
  assert.deepEqual(pane(), ['Musica', 'Playlist 1', 'Album 2', 'Artisti 2', 'Brani 11', 'Domenica']);
  assert.deepEqual(asked().sort(), ['/files/summary', '/music/albums', '/music/artists', '/music/tracks?sort=recent&limit=200', '/playlists']);

  // Premendone uno si ascoltano tutti i recenti da lì, anche quelli che qui non si vedono.
  play('Sciolto 2');
  await hears('Sciolto 2');
  assert.deepEqual(upcoming(), ['Sciolto 1', 'A due voci', 'Città vuota', 'Un\'ora sola']);

  // Tutto è a un clic, e tornando indietro non si richiede ciò che si sa già.
  calls.length = 0;
  enter('Studio Uno, Mina');
  await arrived('#/musica/album/Studio%20Uno/Mina');
  assert.deepEqual(asked(), ['/music/tracks?album=Studio+Uno&sort=album&limit=200']);
  assert.deepEqual([titles(), about()], [['Un\'ora sola', 'Città vuota', 'A due voci'], 'Mina3 brani · 9 min']);
  await back('#/musica');
  assert.equal(document.activeElement.getAttribute('aria-label'), 'Studio Uno, Mina', 'si ritrova la voce da cui si era partiti');
});

test('i brani: quanti sono, in che ordine, cercando tra le parole; l\'indirizzo ricorda l\'ordine ma non le parole', async (t) => {
  const one = await studio(t);
  track(one, 'Zoo', { artist: 'Alfa', album: 'Bestie', track: 1 });
  track(one, 'Àncora', { artist: 'Mina', album: 'Mare', track: 2, duration: 61 });
  track(one, 'Barca', { artist: 'Mina', album: 'Mare', track: 1 });
  track(one, 'Senza nulla');
  await openMusic(t, one, one.marco, '#/musica/brani');
  assert.deepEqual([title(), about(), actions(), titles()], ['Brani', '4 brani', ['Riproduci', 'Casuale'], ['Àncora', 'Barca', 'Senza nulla', 'Zoo']]);
  assert.equal(line('Àncora'), 'Àncora | Mina | Mare | 1:01');
  assert.equal(row('Barca').querySelector('.track-album a')!.getAttribute('href'), `#/musica/album/Mare/Mina?brano=${row('Barca').getAttribute('data-id')}`);
  assert.equal(document.querySelector('.tracks')!.getAttribute('aria-rowcount'), '5');
  assert.deepEqual(rows().map((one) => one.getAttribute('aria-rowindex')), ['2', '3', '4', '5']);

  enter('Ordina per: Titolo');
  assert.equal(await menu(), 'Ordina per, ✓ Titolo, Artista, Album, Aggiunti di recente');
  await pick('Artista');
  await arrived('#/musica/brani?ordine=artista');
  await listed('Senza nulla', 'Zoo', 'Barca', 'Àncora');
  await order('Aggiunti di recente');
  await listed('Senza nulla', 'Barca', 'Àncora', 'Zoo');
  assert.equal(location.hash, '#/musica/brani?ordine=recenti');

  find('Cerca un brano', '  mare MINA ');
  await listed('Barca', 'Àncora');
  assert.deepEqual([about(), location.hash], ['2 brani', '#/musica/brani?ordine=recenti'], 'le parole cercate non finiscono nell\'indirizzo');
  find('Cerca un brano', 'nulla di simile');
  await shows('Nessun risultato per “nulla di simile”');
  assert.deepEqual([rows().length, control('Cerca un brano').visible], [0, true]);
  check();

  // Andando altrove e tornando si ritrovano le parole, l'ordine e ciò che si vedeva.
  find('Cerca un brano', 'mare');
  await listed('Barca', 'Àncora');
  row('Barca').querySelector('.track-play')!.focus();
  row('Barca').querySelector('.track-album a')!.click();
  await arrived(`#/musica/album/Mare/Mina?brano=${row('Barca').getAttribute('data-id')}`);
  calls.length = 0;
  await back('#/musica/brani?ordine=recenti');
  assert.deepEqual([titles(), control('Cerca un brano').value, document.activeElement.textContent.trim()], [['Barca', 'Àncora'], 'mare', 'Barca, Mina']);
  press('Cancella la ricerca', document.querySelector('.music-tools')!);
  await listed('Senza nulla', 'Barca', 'Àncora', 'Zoo');
});

test('gli album: la griglia, l\'ordine che resta, la ricerca anche per artista', async (t) => {
  const one = await studio(t);
  album(one, 'Volts', 'AC/DC', ['Tuono'], { year: 1979 });
  album(one, 'Àlbero', 'Mina', ['Foglia', 'Ramo'], { year: 2020 });
  for (const artist of ['Uno', 'Due', 'Tre', 'Quattro']) track(one, `di ${artist}`, { artist, album: 'Sanremo' });
  album(one, 'Nastri', null, ['Lato A', 'Lato B']);
  track(one, 'Senza album', { artist: 'Mina' });
  await openMusic(t, one, one.marco, '#/musica/album');
  assert.deepEqual(tiles('album'), ['Àlbero | Mina', 'Nastri | Artisti vari', 'Sanremo | Artisti vari', 'Volts | AC/DC']);
  assert.equal(link('Volts, AC/DC'), '#/musica/album/Volts/AC%2FDC');
  await order('Anno');
  assert.deepEqual(tiles('album').map((name) => name.split(' ')[0]), ['Àlbero', 'Volts', 'Nastri', 'Sanremo']);
  await visit('#/musica/artisti');
  await visit('#/musica/album');
  assert.equal(byId('ordine').textContent.trim(), 'Anno', 'l\'ordine resta finché si è collegati');

  find('Cerca un album', 'vari');
  assert.deepEqual(tiles('album'), ['Nastri | Artisti vari', 'Sanremo | Artisti vari']);
  find('Cerca un album', 'zzz');
  assert.match(text(), /Nessun risultato per “zzz”/);
  check();
  press('Cancella la ricerca', document.querySelector('.music-tools')!);
  assert.equal(tiles('album').length, 4);

  // Chi non dice l'artista e una raccolta di artisti diversi: li distingue quanti brani hanno.
  await visit('#/musica/album/Nastri');
  assert.deepEqual([titles(), about()], [['Lato A', 'Lato B'], 'Artisti vari2 brani · 6 min']);
  await visit('#/musica/album/Sanremo');
  assert.deepEqual([titles().sort(), title()], [['di Due', 'di Quattro', 'di Tre', 'di Uno'], 'Sanremo']);
});

test('un album: i dischi, i numeri, gli ospiti; fra due con lo stesso titolo conta il brano da cui si arriva', async (t) => {
  const one = await studio(t);
  album(one, 'Doppio', 'Pino', ['Apertura', 'Seguito'], { year: 1977, duration: 250 });
  const guest = track(one, 'Insieme', { album: 'Doppio', artist: 'Pino feat. Ada', track: 1, disc: 2, year: 1978, duration: 200 });
  track(one, 'Fuori numero', { album: 'doppio ', artist: 'PINO', disc: 2 });
  const [queen] = album(one, 'Greatest Hits', 'Queen', ['Regina']);
  album(one, 'Greatest Hits', 'ABBA', ['Regina che balla', 'Denaro']);
  album(one, 'Prove', null, ['Una voce']);
  album(one, 'Prove', 'Ada', ['Un\'altra voce']);
  await openMusic(t, one, one.marco, '#/musica/album/Doppio/Pino');
  assert.deepEqual([title(), about(), actions()], ['Doppio', 'Pino1978 · 4 brani · 15 min', ['Riproduci', 'Casuale', 'Altro']]);
  assert.deepEqual([heads(), titles()], [['Disco 1', 'Disco 2'], ['Apertura', 'Seguito', 'Fuori numero', 'Insieme']]);
  assert.deepEqual(titles().map((name) => line(name)), ['1 | Apertura | 4:10', '2 | Seguito | 4:10', 'Fuori numero | 3:00', '1 | Insieme | Pino feat. Ada | 3:20'], 'l\'artista si ripete solo se è un altro');
  assert.equal(control('Pino', document.querySelector('.title')!).getAttribute('href'), '#/musica/artista/Pino');
  assert.deepEqual(document.querySelectorAll('.path a').map((one) => one.getAttribute('href')), ['#/musica', '#/musica/album']);
  assert.equal(byId('riquadro-albums').getAttribute('aria-current'), 'true');

  more('Insieme');
  assert.equal(await menu(), 'Riproduci, Riproduci dopo, Aggiungi in coda, -, Aggiungi a playlist, Vai all\'artista, Scarica, -, Seleziona', 'nell\'album non si propone di andare all\'album');
  await pick('Vai all\'artista');
  await arrived('#/musica/artista/Pino');

  press('Altro', document.querySelector('.title')!);
  assert.equal(await menu(), 'Riproduci, Casuale, -, Riproduci dopo, Aggiungi in coda, Aggiungi a playlist, Scarica');
  await shut();

  await visit('#/musica/album/Greatest%20Hits/Queen');
  assert.deepEqual(titles(), ['Regina']);
  await visit('#/musica/album/Greatest%20Hits/ABBA');
  assert.deepEqual(titles(), ['Regina che balla', 'Denaro']);
  await visit(`#/musica/album/Greatest%20Hits?brano=${queen}`);
  assert.deepEqual([titles(), about()], [['Regina'], 'Queen1 brano · 3 min'], 'l\'artista si ricava dai brani');

  // Di questo non si sa l'artista: quali brani siano lo dice l'elenco degli album, e finché non arriva si aspetta.
  await away();
  const release = hold((path) => path === '/music/albums');
  calls.length = 0;
  location.hash = '#/musica/album/Prove';
  await until('i brani con quel titolo', () => calls.some(({ path, status }) => path.includes('album=Prove') && status === 200));
  await pause(20);
  assert.deepEqual(titles(), []);
  release();
  await listed('Una voce');
  assert.equal(line('Una voce'), '1 | Una voce | 3:00', 'in un album non serve dire quando è arrivato');

  // Eliminati mentre li si guarda.
  await visit('#/musica/album/Doppio/Pino');
  await one.marco.ok(204, 'DELETE', `/files/${guest}`);
  await listed('Apertura', 'Seguito', 'Fuori numero');
  await visit('#/musica/album/Mai%20esistito/Nessuno');
  assert.match(text(), /Mai esistito\n[^]*Questo album non c'è più\nI suoi brani sono stati eliminati, o non li puoi più vedere\./);
  assert.deepEqual(actions(), ['(Riproduci)', '(Casuale)']);
});

test('gli artisti: per iniziale, con le lettere quando sono tanti; nella pagina di uno gli album dal più recente', async (t) => {
  const one = await studio(t);
  for (const name of numbered(31, 'Coro')) track(one, 'Canto', { artist: name });
  album(one, 'Primo', 'Mina', ['Uno'], { year: 1961 });
  album(one, 'Quarto', 'Mina feat. Ornella', ['Due'], { year: 1974 });
  album(one, 'Provini', 'MINA', ['Prova']);
  track(one, 'Sciolta', { artist: 'Mina; Pino', track: 7 });
  track(one, 'Altro', { artist: 'Minaccia' });
  track(one, 'Numeri', { artist: '99 Posse' });
  track(one, 'Di nessuno');
  await openMusic(t, one, one.marco, '#/musica/artisti');
  assert.deepEqual(document.querySelectorAll('.letter h2').map((head) => head.textContent), ['C', 'M', '#']);
  assert.deepEqual(tiles('artist').slice(-3), ['Mina | 3 album · 4 brani', 'Minaccia | 1 brano', '99 Posse | 1 brano']);
  assert.deepEqual(tiles('artist').slice(1, 3), ['Coro 2 | 1 brano', 'Coro 3 | 1 brano'], 'Coro 2 viene prima di Coro 10');
  assert.deepEqual(document.querySelectorAll('.letters button').map((letter) => letter.getAttribute('aria-label')), ['C', 'M', 'Numeri e simboli']);
  enter('Numeri e simboli');
  assert.equal(document.activeElement.getAttribute('aria-label'), '99 Posse, 1 brano');
  track(one, 'Zero', { artist: 'Zucchero' });
  await until('una lettera in più', () => document.querySelectorAll('.letters button').length === 4);
  const ninety = document.activeElement;
  assert.equal(ninety.getAttribute('aria-label'), '99 Posse, 1 brano');

  // Si scrive, e senza aspettare i risultati si passa all'elenco: la sezione in cui si era sparisce, e vale la voce più vicina.
  set(control('Cerca un artista'), 'coro');
  ninety.focus();
  await until('i trovati', () => tiles('artist').length === 31);
  assert.equal(document.querySelector('.letters')!.visible, false, 'cercando, le lettere non servono');
  assert.equal(document.activeElement.getAttribute('aria-label'), 'Coro 31, 1 brano');
  find('Cerca un artista', 'min');
  assert.deepEqual(tiles('artist'), ['Mina | 3 album · 4 brani', 'Minaccia | 1 brano']);
  enter('Mina, 3 album · 4 brani');
  await arrived('#/musica/artista/Mina');
  assert.deepEqual([title(), about()], ['Mina', '3 album · 4 brani · 12 min']);
  assert.deepEqual([heads(), titles()], [['Quarto', 'Primo', 'Provini', 'Altri brani'], ['Due', 'Uno', 'Prova', 'Sciolta']]);
  assert.deepEqual(['Due', 'Uno', 'Sciolta'].map((name) => line(name)), ['1 | Due | Mina feat. Ornella | 3:00', '1 | Uno | 3:00', 'Sciolta | Mina; Pino | 3:00'], 'fuori dagli album il numero non dice nulla');
  assert.match(document.querySelector('.album-head')!.getAttribute('href')!, /^#\/musica\/album\/Quarto\/Mina\?brano=[0-9a-z]{26}$/);
  more('Uno');
  assert.equal(await menu(), 'Riproduci, Riproduci dopo, Aggiungi in coda, -, Aggiungi a playlist, Vai all\'album, Scarica, -, Seleziona', 'dalla sua pagina non si propone di andarci');
  await shut();
  await back('#/musica/artisti');
  assert.deepEqual([tiles('artist').length, document.activeElement.getAttribute('aria-label')], [2, 'Mina, 3 album · 4 brani']);

  await visit('#/musica/artista/Nessuno');
  assert.match(text(), /Nessun brano di questo artista\nSono stati eliminati, o non li puoi più vedere\./);

  // Tornandoci un'altra volta le lettere hanno già il loro posto mentre si aspetta: comparendo dopo sposterebbero l'elenco.
  await away();
  const release = hold((path) => path === '/music/artists');
  page.location.hash = '#/musica/artisti';
  await until('l\'attesa', () => document.querySelectorAll('.artist.music-grey').length === 12);
  const letters = document.querySelector('.letters')!;
  assert.deepEqual([letters.visible, letters.children.length, letters.all('button').length], [true, 4, 0]);
  release();
  await arrived('#/musica/artisti');
  assert.deepEqual([letters.visible, letters.all('button').length, tiles('artist').length], [true, 4, 35]);

  // Con il filtro di una classe che ne ha pochi non si tiene il posto per tutte, e il numero di prima resta quello.
  track(one, 'Scala', { artist: 'Maestro', klass: one.lessons });
  await away();
  await visit(`#/musica/artisti?classe=${one.lessons}`);
  assert.deepEqual([document.querySelector('.letters')!.visible, tiles('artist').length], [false, 1]);
  await away();
  const again = hold((path) => path.startsWith('/music/artists'));
  page.location.hash = `#/musica/artisti?classe=${one.lessons}`;
  await until('l\'attesa', () => document.querySelectorAll('.artist.music-grey').length === 12);
  assert.equal(document.querySelector('.letters')!.children.length, 0);
  again();
  await arrived(`#/musica/artisti?classe=${one.lessons}`);
  await away();
  const last = hold((path) => path === '/music/artists');
  page.location.hash = '#/musica/artisti';
  await until('l\'attesa', () => document.querySelectorAll('.artist.music-grey').length === 12);
  assert.equal(document.querySelector('.letters')!.children.length, 4);
  last();
  await arrived('#/musica/artisti');
});

test('cercare in tutta la musica: playlist, artisti, album e brani insieme; svuotando il campo si torna a prima', async (t) => {
  const one = await studio(t);
  album(one, 'Mare fermo', 'Mina', ['Onda', 'Sale'], { year: 1970 });
  track(one, 'Il mare', { artist: 'Pino', album: 'Altro' });
  track(one, 'Terra', { artist: 'Marea' });
  await list(one.marco, 'Al mare');
  await list(one.marco, 'In città');
  await openMusic(t, one, one.marco, '#/musica/album');
  calls.length = 0;
  find('Cerca nella musica', 'mare');
  await arrived('#/musica/cerca');
  assert.deepEqual([title(), parts()], ['Risultati', ['Playlist', 'Artisti', 'Album', 'Brani']]);
  assert.deepEqual([tiles('playlist'), tiles('artist'), tiles('album'), titles()], [['Al mare | 0 brani'], ['Marea | 1 brano'], ['Mare fermo | Mina'], ['Il mare', 'Onda', 'Sale', 'Terra']]);
  assert.deepEqual(asked(), ['/music/tracks?query=mare&sort=title&limit=200'], 'il resto si sa già');
  assert.equal(document.activeElement.id, 'cerca-musica', 'si continua a scrivere');

  find('Cerca nella musica', 'mare fermo');
  await listed('Onda', 'Sale');
  assert.deepEqual([parts(), location.hash], [['Album', 'Brani'], '#/musica/cerca']);
  find('Cerca nella musica', 'niente così');
  await shows('Nessun risultato per “niente così”');
  assert.deepEqual([parts(), rows().length], [[], 0]);
  check();

  // Da un risultato e ritorno: le parole ci sono ancora.
  find('Cerca nella musica', 'mare');
  await until('i risultati', () => tiles('artist').length === 1);
  enter('Marea, 1 brano');
  await arrived('#/musica/artista/Marea');
  assert.equal(control('Cerca nella musica').value, '');
  await back('#/musica/cerca');
  assert.deepEqual([control('Cerca nella musica').value, tiles('artist'), document.activeElement.getAttribute('aria-label')], ['mare', ['Marea | 1 brano'], 'Marea, 1 brano']);
  find('Cerca nella musica', '');
  await arrived('#/musica/album');
  // Un indirizzo senza parole non ha nulla da mostrare.
  await visit('#/musica/cerca', '#/musica');
});

test('il filtro per classe vale dappertutto, si vede nell\'indirizzo, e se la classe sparisce si toglie da sé', async (t) => {
  const one = await studio(t);
  const { nass, anna, marco, lessons } = one;
  const empty = nass.klass('files', 'Documenti', { [marco.id]: 'v---' });
  const busy = nass.klass('calendar', 'Turni', { [marco.id]: 'v---' });
  album(one, 'Mare', 'Mina', ['Onda', 'Sale']);
  track(one, 'Canto dell\'onda', { artist: 'Mina', album: 'Mare', track: 3, klass: lessons });
  track(one, 'Scale', { artist: 'Maestra', album: 'Esercizi', klass: lessons });
  await list(marco, 'Onda su onda');
  await openMusic(t, one, marco);
  assert.deepEqual(filters(), ['(Tutte)', 'Musica', 'Lezioni'], 'le classi senza musica non si propongono');
  assert.ok(![empty, busy].some((id) => document.getElementById(`classe-${id}`)));

  enter('Lezioni');
  await arrived(`#/musica?classe=${lessons}`);
  assert.deepEqual([filters(), titles(), tiles('album')], [['Tutte', 'Musica', '(Lezioni)'], ['Scale', 'Canto dell\'onda'], ['Esercizi | Maestra', 'Mare | Mina']]);
  assert.equal(document.activeElement.id, `classe-${lessons}`);
  assert.equal(byId('vai-songs').textContent, 'Brani', 'di una classe sola non si sa quanti sono');
  byId('vai-songs').click();
  await arrived(`#/musica/brani?classe=${lessons}`);
  assert.deepEqual([titles(), about()], [['Canto dell\'onda', 'Scale'], '2 brani']);
  byId('riquadro-albums').click();
  await arrived(`#/musica/album?classe=${lessons}`);
  assert.deepEqual(tiles('album'), ['Esercizi | Maestra', 'Mare | Mina']);
  byId('riquadro-artists').click();
  await arrived(`#/musica/artisti?classe=${lessons}`);
  assert.deepEqual(tiles('artist'), ['Maestra | 1 album · 1 brano', 'Mina | 1 album · 1 brano']);
  /** Passando a «Musica»: ciò che si vedeva era di un'altra classe, sparisce subito e si aspetta. */
  const change = async (place: string, wanted: string[]) => {
    const release = hold((path) => path.includes(`class=${one.music}`));
    press('Musica', document.querySelector('.music-classes')!);
    await until('l\'indirizzo', () => location.hash === `${place}?classe=${one.music}` && filters().includes('(Musica)'));
    assert.deepEqual([titles(), tiles('album'), document.querySelectorAll('.skeleton').some((grey) => grey.visible)], [[], [], true]);
    network.intercept = null;
    release();
    await arrived(`${place}?classe=${one.music}`);
    assert.deepEqual(titles(), wanted);
  };
  find('Cerca nella musica', 'onda');
  await arrived(`#/musica/cerca?classe=${lessons}`);
  assert.deepEqual([titles(), parts()], [['Canto dell\'onda'], ['Brani']], 'le playlist non hanno una classe');
  await change('#/musica/cerca', ['Onda']);
  press('Lezioni', document.querySelector('.music-classes')!);
  await arrived(`#/musica/cerca?classe=${lessons}`);

  // Un album si vede intero comunque, e lì il filtro non c'è.
  row('Canto dell\'onda').querySelector('.track-album a')!.click();
  const whole = `#/musica/album/Mare/Mina?brano=${rows()[0]!.getAttribute('data-id')}`;
  await arrived(whole);
  assert.deepEqual([titles(), filters()], [['Onda', 'Sale', 'Canto dell\'onda'], []]);
  byId('riquadro-home').click();
  await arrived(`#/musica?classe=${lessons}`);
  // Tornando dove il filtro non c'è il fuoco che stava lì passa subito al titolo.
  byId(`classe-${lessons}`).focus();
  const show = hold((path) => path.includes('album='));
  page.history.back();
  await until('senza filtro', () => !filters().length);
  assert.equal(document.activeElement.tagName, 'H1');
  network.intercept = null;
  show();
  await arrived(whole);
  byId('riquadro-home').click();
  await arrived(`#/musica?classe=${lessons}`);
  await change('#/musica', ['Sale', 'Onda']);
  // Premendola di nuovo si torna a tutte.
  press('Musica', document.querySelector('.music-classes')!);
  await arrived('#/musica');
  await visit(`#/musica/brani?classe=${lessons}`);
  await change('#/musica/brani', ['Onda', 'Sale']);

  await visit(`#/musica/brani?classe=${lessons}&ordine=artista`);
  byId('classe-tutte').focus();
  await anna.ok(200, 'PUT', `/admin/users/${marco.id}/grants`, { grants: [{ class_id: lessons, view: false, add: false, edit: 'none', delete: 'none' }] });
  await arrived('#/musica/brani?ordine=artista');
  await listed('Onda', 'Sale');
  assert.deepEqual([filters(), document.activeElement.tagName], [[], 'H1'], 'con una classe sola non c\'è da scegliere');
  calls.length = 0;
  await visit(`#/musica/album?classe=${lessons}`, '#/musica/album');
  assert.ok(!calls.some(({ path }) => path.includes(lessons)), 'di una classe che non c\'è non si chiede nulla');
});

test('senza musica si dice perché, e si può caricare solo chi può; un filtro senza brani si toglie da lì', async (t) => {
  const one = await studio(t);
  const { nass, anna, marco, lessons } = one;
  const [watcher, nobody] = [nass.user('sofia'), nass.user('ospite')];
  nass.grant(watcher.id, one.music, 'v---');
  await openMusic(t, one, anna);
  assert.match(text(), /Ancora niente musica\nI file audio dell'archivio compaiono qui, con album, artisti e copertine\.\nCarica dei file/);
  assert.deepEqual([parts(), document.querySelector('.music-ways')!.visible, actions(), filters()], [[], false, ['Nuova playlist'], []]);
  await visit('#/musica/brani');
  assert.match(text(), /Ancora niente musica/);
  assert.deepEqual([actions(), byId('cerca-qui').visible], [['(Riproduci)', '(Casuale)'], false], 'non c\'è nulla da cercare');
  await visit('#/musica/album');
  assert.match(text(), /Nessun album\nCompaiono qui i brani che hanno il nome dell'album nei metadati\./);
  await visit('#/musica/artisti');
  assert.match(text(), /Nessun artista\nCompaiono qui i brani che hanno il nome dell'artista nei metadati\./);
  await visit('#/musica/playlist');
  assert.match(text(), /Nessuna playlist\nRaccogli i brani da ascoltare insieme, nell'ordine che vuoi tu\.\nNuova playlist/);

  // Se ci fossero delle playlist si vedrebbe altro: finché non si sa si aspetta.
  await away();
  const release = hold((path) => path === '/playlists');
  calls.length = 0;
  location.hash = '#/musica';
  await until('gli ultimi brani', () => calls.some(({ path, status }) => path.includes('sort=recent') && status === 200));
  await pause(20);
  assert.deepEqual([document.querySelectorAll('.skeleton').some((grey) => grey.visible), document.querySelector('.music-ways')!.visible], [true, true]);
  release();
  await shows('Ancora niente musica');
  assert.ok(!document.querySelector('.music-ways')!.visible);
  // Se le playlist non arrivano non si aspetta per sempre.
  await away();
  network.intercept = (_, path) => (path === '/playlists' ? offline() : undefined);
  await visit('#/musica');
  assert.deepEqual([parts(), document.querySelector('.music-ways')!.visible], [[], true]);
  network.intercept = null;

  // Chi guarda soltanto, e chi non ha classi, può creare playlist ma non caricare.
  for (const person of [watcher, nobody]) {
    await openMusic(t, one, person);
    assert.match(text(), /Ancora niente musica/);
    assert.deepEqual([actions(), text().includes('Carica dei file')], [['Nuova playlist'], false]);
  }

  // Con delle playlist le quattro voci restano.
  await list(marco, 'Vuota');
  await openMusic(t, one, marco);
  assert.deepEqual([document.querySelector('.music-ways')!.visible, parts()], [true, []]);
  await hides('Ancora niente musica');

  const only = track(one, 'Solo', { klass: lessons });
  track(one, 'Altro');
  await listed('Altro', 'Solo');
  await visit(`#/musica/brani?classe=${lessons}`);
  await listed('Solo');
  byId('cerca-qui').focus();
  await one.anna.ok(204, 'DELETE', `/files/${only}`);
  await shows('Nessun brano in “Lezioni”');
  assert.match(text(), /Stai vedendo solo questa classe\.\nMostra tutte le classi/);
  assert.ok(byId('cerca-qui').visible, 'a chi ci stava scrivendo il campo non sparisce');
  check();
  press('Mostra tutte le classi');
  await arrived('#/musica/brani');
  assert.deepEqual(titles(), ['Altro']);
});

test('indietro, avanti e ricarica riportano dove si era, anche se intanto sono arrivati altri brani più su', async (t) => {
  const one = await studio(t);
  for (const name of numbered(250, 'Brano')) track(one, name, { artist: 'Coro' });
  await openMusic(t, one, one.marco, '#/musica/brani');
  const main = document.querySelector('main')!;
  await until('tutti', () => rows().length === 250);
  main.scrollTop = 6000;
  row('Brano 180').querySelector('.track-play')!.focus();
  row('Brano 180').querySelector('.track-link')!.click();
  await arrived('#/musica/artista/Coro');
  assert.deepEqual([main.scrollTop, document.activeElement.tagName], [0, 'H1'], 'una pagina nuova parte dalla cima, e il titolo si legge');
  await back('#/musica/brani');
  assert.deepEqual([main.scrollTop, document.activeElement.closest('.track')?.querySelector('.track-title')!.textContent], [6000, 'Brano 180']);
  page.history.forward();
  await arrived('#/musica/artista/Coro');
  assert.equal(document.activeElement.tagName, 'H1', 'dove non si era su nessuna voce si riparte dal titolo');

  track(one, 'Aaa', { artist: 'Altri' });
  await until('sono 251', () => byId('riquadro-songs').textContent.includes('251'));
  await back('#/musica/brani');
  await until('la riga in più', () => rows().length === 251);
  assert.deepEqual([main.scrollTop, titles()[0]], [6050, 'Aaa'], 'la riga che stava in cima è ancora lì');

  // Anche uscendo dalla musica, quando dell'elenco non si ricorda più nulla.
  await away();
  track(one, 'Aab', { artist: 'Altri' });
  await back('#/musica/brani');
  assert.deepEqual([rows().length, main.scrollTop, document.activeElement.closest('.track')?.querySelector('.track-title')!.textContent], [252, 6100, 'Brano 180']);

  // Dopo una ricarica resta solo ciò che sa la cronologia: quante righe servono, a che punto, su quale; mai i nomi.
  main.scrollTop = 3000;
  main.fire('scroll');
  await until('il punto è scritto', () => page.history.state?.files?.at === 3000);
  const { rows: count, focus } = page.history.state.files;
  assert.deepEqual([count, focus], [252, row('Brano 180').getAttribute('data-id')]);
  assert.ok(!JSON.stringify(page.history.state).includes('Brano'));

  // Girando un tablet a scorrere è altro, che parte dalla cima: si ritrova il punto, e il fuoco resta dov'è.
  byId('ordine').focus();
  page.resize(true);
  main.scrollTop = 0;
  page.resize(false);
  await pause();
  assert.deepEqual([main.scrollTop, document.activeElement.id], [3000, 'ordine']);
});

test('ciò che fanno gli altri si vede da sé, senza perdere il posto; una lettura che torna tardi non cancella la più nuova', async (t) => {
  const one = await studio(t);
  track(one, 'Alfa', { artist: 'Mina' });
  const second = track(one, 'Beta', { artist: 'Mina' });
  const unnamed = one.nass.file(one.marco.id, 'Damo.mp3', [one.music], { media: { artist: 'Mina' } });
  await openMusic(t, one, one.marco, '#/musica/brani');
  assert.deepEqual(pane(), ['Musica', 'Playlist', 'Album', 'Artisti 1', 'Brani 3']);
  const spot = byId('riquadro-albums');
  spot.focus();
  await one.anna.ok(200, 'PATCH', `/files/${unnamed}`, { name: 'Dado.mp3' });
  await listed('Alfa', 'Beta', 'Dado');
  assert.equal(document.activeElement, spot, 'ciò che dice lo stesso non si riscrive');
  byId('riquadro-nuova').focus();
  const theirs = await list(one.anna, 'Di Anna', [], { shared: true });
  await until('la playlist di un altro', () => pane().includes('Di Anna'));
  assert.equal(document.activeElement.id, 'riquadro-nuova');
  await one.anna.ok(204, 'DELETE', `/playlists/${theirs.id}`);
  await until('non c\'è più', () => !pane().includes('Di Anna'));

  row('Beta').querySelector('.track-play')!.focus();
  const kept = row('Alfa');
  await one.anna.upload('Gamma.mp3', 'x', { class_ids: [one.music] });
  await listed('Alfa', 'Beta', 'Dado', 'Gamma');
  assert.equal(row('Alfa'), kept, 'le righe che non cambiano restano le stesse');
  assert.equal(document.activeElement.textContent.trim(), 'Beta, Mina');

  // Se la riga su cui si è sparisce, il fuoco passa a quella che ne prende il posto.
  await one.anna.ok(204, 'DELETE', `/files/${second}`);
  await listed('Alfa', 'Dado', 'Gamma');
  assert.equal(document.activeElement.closest('.track')?.getAttribute('data-id'), unnamed);

  let release = () => {};
  network.intercept = async (_, path) => {
    if (!path.includes('query=al')) return undefined;
    await new Promise<void>((resolve) => (release = resolve));
    return new Response(JSON.stringify({ items: [], next_cursor: null }));
  };
  find('Cerca un brano', 'al');
  assert.deepEqual([titles(), document.querySelector('.tracks')!.getAttribute('data-stale')], [['Alfa', 'Dado', 'Gamma'], ''], 'quelli di prima restano, e si vede che si aspetta');
  find('Cerca un brano', 'ga');
  await listed('Gamma');
  release();
  await pause(30);
  assert.deepEqual([titles(), document.querySelector('.tracks')!.getAttribute('data-stale')], [['Gamma'], null], 'la risposta alle parole di prima non vale più');

  // Anche delle playlist: l'elenco letto prima di crearne una arriva dopo quello che la contiene.
  let isHeld = false;
  network.intercept = async (_, path, options) => {
    if (path !== '/playlists') return undefined;
    network.intercept = null;
    const old = await (await fetch(`${one.nass.base}/api/v1${path}`, options)).text();
    isHeld = true;
    await new Promise<void>((resolve) => (release = resolve));
    return new Response(old);
  };
  await list(one.marco, 'Prima');
  await until('una lettura è in viaggio', () => isHeld);
  byId('riquadro-nuova').click();
  press('Crea', await windowed('Nuova playlist'));
  await until('ci sono tutte e due', () => pane().slice(-2).join() === 'Nuova playlist,Prima');
  release();
  await pause(30);
  assert.deepEqual(pane().slice(-2), ['Nuova playlist', 'Prima']);
});

test('ciò che non si può più vedere sparisce anche dagli elenchi letti prima', async (t) => {
  const one = await studio(t);
  const mine = await list(one.marco, 'La mia', [track(one, 'Onda'), track(one, 'Scale', { klass: one.lessons })]);
  await openMusic(t, one, one.marco, `#/musica/playlist/${mine.id}`);
  assert.deepEqual(titles(), ['Onda', 'Scale']);
  await visit('#/musica/brani');
  assert.deepEqual(titles(), ['Onda', 'Scale']);
  await visit('#/musica/artisti');
  assert.equal(filters().length, 3);
  await one.anna.ok(200, 'PUT', `/admin/users/${one.marco.id}/grants`, { grants: [{ class_id: one.lessons, view: false, add: false, edit: 'none', delete: 'none' }] });
  await until('una classe sola', () => !filters().length);
  const release = hold((path) => path.includes('sort=title') || path === `/playlists/${mine.id}`);
  for (const name of ['Brani', 'La mia']) {
    page.history.back();
    await until(name, () => title() === name);
    assert.deepEqual(titles(), [], name);
  }
  release();
  await listed('Onda');
  page.history.forward();
  await listed('Onda');
});

test('dopo tanti arrivi in una classe sola, delle altre si chiede se hanno almeno un brano; di nuovo solo se cambiano', async (t) => {
  const one = await studio(t);
  const { nass, marco, lessons } = one;
  const papers = nass.klass('files', 'Documenti', { [marco.id]: 'v---' });
  nass.file(marco.id, 'Verbale.pdf', [papers]);
  const scales = track(one, 'Scale', { klass: lessons });
  for (const name of numbered(200)) track(one, name);
  const checks = () => calls.splice(0).filter(({ path }) => path.includes('limit=1&')).map(({ path }) => path.slice(path.indexOf('class=') + 'class='.length));
  await openMusic(t, one, marco);
  await until('Lezioni', () => filters().length === 3);
  assert.deepEqual(filters(), ['(Tutte)', 'Musica', 'Lezioni']);
  await until('anche dei documenti', () => calls.some(({ path }) => path.endsWith(papers)));
  assert.deepEqual(checks(), [lessons, papers]);

  track(one, 'Ultimo');
  await until('il più recente', () => titles()[0] === 'Ultimo');
  await pause(50);
  assert.deepEqual([checks(), filters().length], [[], 3]);

  // Una classe è cambiata, ma la domanda non arriva: vale ancora ciò che si sapeva, e si riprova.
  network.intercept = (_, path) => (path.includes('limit=1&') ? offline() : undefined);
  nass.file(marco.id, 'Dispensa.pdf', [lessons]);
  await until('si chiede', () => calls.some(({ path }) => path.includes('limit=1&')));
  await pause(30);
  assert.deepEqual([checks(), filters().length], [[lessons], 3]);
  network.intercept = null;
  track(one, 'Ancora uno');
  await until('si richiede', () => calls.some(({ path }) => path.includes('limit=1&')));
  assert.deepEqual([checks(), filters().length], [[lessons], 3]);

  // Riaprendo la pagina le classi ci sono già prima dei brani: arrivando dopo, la riga sposterebbe tutto ciò che ha sotto. Se una non ha più musica, poi sparisce.
  await away();
  await one.anna.ok(204, 'DELETE', `/files/${scales}`);
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  network.intercept = async (_, path) => {
    if (path.startsWith('/music/')) await gate;
    return path === '/files/summary' ? offline() : undefined;
  };
  location.hash = '#/musica';
  await until('le classi di prima', () => filters().join() === '(Tutte),Musica,Lezioni');
  assert.deepEqual(titles(), []);
  release();
  await until('i brani', () => titles().length === 8);
  await arrived('#/musica');
  await list(marco, 'Intanto');
  await until('ciò che cambia intanto', () => pane().includes('Intanto'));
  assert.equal(filters().length, 3, 'senza sapere quanti file hanno le altre non si può dire che non ne hanno');
  network.intercept = null;
  track(one, 'Di nuovo');
  await until('una classe sola', () => !filters().length);
});

test('le copertine: grigie finché non si sa di quali album sono, del colore della classe dove mancano, quattro insieme per una playlist', async (t) => {
  const one = await studio(t);
  const files = numbered(5).map((name) => track(one, name, { album: `Di ${name}`, artist: 'Mina' }));
  for (const id of files) one.nass.ctx.db.run('UPDATE files SET has_thumbnail = 1 WHERE id = ?', id);
  track(one, 'Senza');
  await list(one.marco, 'Cinque', files);
  await list(one.marco, 'Tre', files.slice(2));
  await openWeb(t, one.nass, one.marco, '#/profilo');
  expected.add('GET /files/…/thumbnail?size=small 404');
  await visit('#/musica/playlist');
  assert.deepEqual(document.querySelectorAll('.playlist').map((tile) => [tile.querySelector('.playlist-name')!.textContent, tile.all('.thumb').length]), [['Cinque', 4], ['Tre', 1]]);

  await away();
  const release = hold((path) => /^\/(music\/albums|playlists)$/.test(path));
  location.hash = '#/musica';
  // Ogni parte compare appena arriva: i brani non aspettano le altre.
  await listed('Senza', ...numbered(5).reverse());
  const greys = () => document.querySelectorAll('.album.music-grey').filter((grey) => grey.visible).length;
  assert.deepEqual([tiles('album'), greys()], [[], 6]);
  release();
  await arrived('#/musica');
  assert.deepEqual([tiles('album').length, greys()], [5, 0]);
  assert.equal(row('Senza').querySelector('.thumb')!.style.values['--c'], '#0B6B74');
});

test('la rete che cade: aprendo si dice perché e si riprova; ciò che si vede già non sparisce', async (t) => {
  const one = await studio(t);
  album(one, 'Mare', 'Mina', ['Onda']);
  await list(one.marco, 'Estate');
  const down = (_: string, path: string) => (/^\/(music|playlists)/.test(path) ? offline() : undefined);
  await openMusic(t, one, one.marco, '#/musica/album');
  network.intercept = down;
  await visit('#/musica/brani');
  assert.match(text(), /Server non raggiungibile[^]*Riprova/);
  assert.equal(rows().length, 0);
  await visit('#/musica/album/Mare/Mina');
  assert.match(text(), /Server non raggiungibile[^]*Riprova/);
  assert.equal(title(), 'Mare');
  const again = control('Riprova');
  again.focus();
  page.resize(true);
  await pause();
  page.resize(false);
  assert.equal(document.activeElement, again, 'finché dice la stessa cosa il pulsante resta quello');
  network.intercept = null;
  again.click();
  assert.equal(document.activeElement.tagName, 'H1', 'il pulsante non c\'è più');
  await listed('Onda');
  await visit('#/musica/brani');
  await listed('Onda');

  // Aprendo tutto senza rete ogni pagina lo dice, e «Riprova» rilegge ciò che manca.
  await openWeb(t, one.nass, one.marco, '#/profilo');
  network.intercept = down;
  await visit('#/musica');
  assert.match(text(), /Server non raggiungibile[^]*Riprova/);
  assert.deepEqual([parts(), document.querySelector('.music-ways')!.visible], [[], true], 'le quattro voci portano altrove comunque');
  for (const place of ['album', 'artisti', 'playlist']) {
    await visit(`#/musica/${place}`);
    assert.match(text(), /Server non raggiungibile[^]*Riprova/, place);
  }
  network.intercept = null;
  enter('Riprova');
  await until('le playlist', () => tiles('playlist').length === 1);
  await visit('#/musica/album');
  assert.deepEqual([tiles('album'), pane()], [['Mare | Mina'], ['Musica', 'Playlist 1', 'Album 1', 'Artisti 1', 'Brani 1', 'Estate']]);

  // Riprovando da un elenco di brani arriva anche il resto.
  await openWeb(t, one.nass, one.marco, '#/profilo');
  network.intercept = down;
  await visit('#/musica/brani');
  assert.deepEqual(pane(), ['Musica', 'Playlist', 'Album', 'Artisti', 'Brani 1']);
  network.intercept = null;
  enter('Riprova');
  await listed('Onda');
  await until('i numeri e le playlist', () => pane().join() === 'Musica,Playlist 1,Album 1,Artisti 1,Brani 1,Estate');

  // Ciò che si vede già resta dov'è, anche se rileggere non riesce.
  await visit('#/musica');
  let count = 0;
  network.intercept = (method, path) => (/^\/(music|playlists)/.test(path) ? (count++, offline()) : undefined);
  await one.anna.upload('Nuovo.mp3', 'x', { class_ids: [one.music] });
  await until('ha provato a rileggere', () => count >= 4);
  await pause(30);
  assert.deepEqual([titles(), tiles('album'), pane().length], [['Onda'], ['Mare | Mina'], 6]);

  // Se mancano soltanto gli album, i recenti si ricavano dai brani, anche con un filtro: nessuna attesa resta lì per sempre.
  await openWeb(t, one.nass, one.marco, '#/profilo');
  network.intercept = (_, path) => (path === '/music/albums' ? offline() : undefined);
  for (const hash of ['#/musica', `#/musica?classe=${one.music}`]) {
    await visit(hash);
    assert.deepEqual(tiles('album'), ['Mare | Mina'], hash);
  }
});

test('una pagina che non arriva si chiede di nuovo da lì, e intanto si usa ciò che c\'è', async (t) => {
  const one = await studio(t);
  for (const name of numbered(230)) track(one, name);
  await openMusic(t, one, one.marco);
  network.intercept = (_, path) => (path.includes('cursor=') ? offline() : undefined);
  await visit('#/musica/brani');
  await shows('Riprova');
  assert.deepEqual([rows().length, about(), document.querySelector('.tracks')!.getAttribute('aria-rowcount')], [200, '230 brani', '201']);
  assert.equal(calls.filter(({ path }) => path.includes('cursor=')).length, 1, 'non si insiste');
  network.intercept = null;
  enter('Riprova');
  await until('tutti', () => rows().length === 230);
  await hides('Riprova');

  network.intercept = (_, path) => (path.includes('cursor=') ? offline() : undefined);
  find('Cerca un brano', 'brano');
  await shows('Riprova');
  assert.deepEqual([rows().length, about()], [200, ''], 'quanti sono quelli trovati non si sa finché non ci sono tutti');
  // Anche se con la riga se n'è andato tutto il suo gruppo, il fuoco passa alla più vicina che resta.
  set(control('Cerca un brano'), 'brano 23');
  row('Brano 160').querySelector('.track-play')!.focus();
  await listed('Brano 23', 'Brano 123', 'Brano 223', 'Brano 230');
  assert.equal(focused(), 'Brano 123');
});

test('di un elenco lunghissimo si rileggono solo le prime mille righe: più in basso resta tutto dov\'era', async (t) => {
  const one = await studio(t);
  for (const name of numbered(1450)) track(one, name);
  await openMusic(t, one, one.marco);
  const { Tracks } = await load('music/tracks');
  const tracks = new Tracks({ words: '', classId: '', sort: 'title' });
  t.after(() => tracks.leave());
  await tracks.read();
  for (let i = 0; i < 5; i++) await tracks.more();
  const names = () => tracks.items.map(({ media }: any) => media.title);
  assert.deepEqual([names(), tracks.hasMore], [numbered(1200), true]);

  track(one, 'Aaa');
  const [second, last] = [tracks.items[1].id, tracks.items.at(-1).id];
  for (const id of [second, last]) await one.marco.ok(204, 'DELETE', `/files/${id}`);
  calls.length = 0;
  await tracks.read();
  assert.equal(calls.filter(({ path }) => path.startsWith('/music/tracks?sort=title')).length, 5);
  assert.deepEqual(names(), ['Aaa', 'Brano 1', ...numbered(1198, 'Brano', 3)], 'l\'ultimo, eliminato, lì in fondo non si sa ancora');
  await tracks.more();
  assert.deepEqual([names().slice(-1), new Set(names()).size, tracks.hasMore], [['Brano 1400'], 1400, true]);

  // Un cursore che non vale più: si ricomincia da capo, senza perdere righe.
  const expire = (_: string, path: string) => {
    if (!path.includes('cursor=')) return undefined;
    network.intercept = null;
    expected.add(`GET ${path} 422`);
    return new Response(JSON.stringify({ error: { code: 'validation', message: 'Il cursore non vale più.', details: {} } }), { status: 422 });
  };
  network.intercept = expire;
  await tracks.more();
  await until('di nuovo tutti', () => tracks.items.length >= 1400 && !names().includes('Brano 1200'));
  track(one, 'Aab');
  network.intercept = expire;
  await tracks.read();
  assert.deepEqual([names().slice(0, 3), names().length >= 1400], [['Aaa', 'Aab', 'Brano 1'], true], 'anche rileggendolo');

  // Riletto mentre una lettura è in viaggio: la prima risposta, arrivando dopo, direbbe com'era.
  const few = new Tracks({ words: 'aaa', classId: '', sort: 'title' });
  t.after(() => few.leave());
  let [release, isHeld] = [() => {}, false];
  network.intercept = async (_, path, options) => {
    if (!path.includes('query=aaa')) return undefined;
    network.intercept = null;
    const old = await (await fetch(`${one.nass.base}/api/v1${path}`, options)).text();
    isHeld = true;
    await new Promise<void>((resolve) => (release = resolve));
    return new Response(old);
  };
  const slow = few.read();
  await until('è in viaggio', () => isHeld);
  track(one, 'Aaaa');
  await few.read();
  release();
  await slow;
  assert.deepEqual(few.items.map(({ media }: any) => media.title), ['Aaa', 'Aaaa']);
});

test('chi vuole tutto un elenco lo ha, anche se intanto lo si rilegge; se il server smette di rispondere non si insiste', async (t) => {
  const one = await studio(t);
  for (const name of numbered(450)) track(one, name);
  await openMusic(t, one, one.marco);
  const { Tracks } = await load('music/tracks');
  const open = async () => {
    const tracks = new Tracks({ words: '', classId: '', sort: 'title' });
    t.after(() => tracks.leave());
    await tracks.read();
    return tracks;
  };
  const tracks = await open();
  const names = () => tracks.items.map(({ media }: any) => media.title);
  // Chiesta mentre si rilegge due volte di fila, la pagina seguente aspetta la seconda, anche se ci mette tanto: in mezzo non devono mancare righe.
  track(one, 'Aaa');
  network.intercept = async (_, path) => void (path.includes('cursor=') || await pause(100));
  await Promise.all([tracks.read(), tracks.more(), tracks.read()]);
  network.intercept = null;
  assert.deepEqual(names(), ['Aaa', ...numbered(400)]);

  const other = await open();
  const everything = other.all();
  await other.read();
  await everything;
  assert.deepEqual([other.items.length, other.hasMore], [451, false]);

  // Il cursore non vale più, e intanto il server se n'è andato: si dice in fondo all'elenco.
  let tries = 0;
  network.intercept = (_, path) => {
    if (!path.includes('cursor=')) return offline();
    if (++tries === 5) network.intercept = null;
    expected.add(`GET ${path} 422`);
    return new Response(JSON.stringify({ error: { code: 'validation', message: 'Il cursore non vale più.', details: {} } }), { status: 422 });
  };
  await tracks.all();
  assert.deepEqual([tries, tracks.items.length, tracks.stuck?.code], [1, 401, 'offline']);
  network.intercept = null;
  await tracks.all();
  assert.deepEqual([names(), tracks.stuck], [['Aaa', ...numbered(450)], null]);
});

test('a chi si toglie la musica resta il resto: si va ai file, e della musica non si chiede più nulla', async (t) => {
  const one = await studio(t);
  track(one, 'Onda', { artist: 'Mina' });
  await openMusic(t, one, one.marco);
  await one.anna.ok(200, 'PATCH', `/admin/users/${one.marco.id}`, { can: { music: false } });
  await until('i file', () => location.hash === '#/file' && document.querySelector('.music-room') === null);
  await until('letto', () => !document.querySelector('.skeleton'));
  calls.length = 0;
  await one.anna.upload('Nuovo.mp3', 'x', { class_ids: [one.music] });
  await shows('Nuovo.mp3');
  location.hash = '#/musica/brani';
  await until('di nuovo ai file', () => location.hash === '#/file');
  await pause(30);
  assert.deepEqual(asked().filter((path) => /^\/(music|playlists)/.test(path)), []);
  assert.ok(!text().includes('Musica\n') || !document.querySelectorAll('.side a').some((one) => one.textContent.trim() === 'Musica'));
});
