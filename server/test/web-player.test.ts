import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { startNass, type Client } from './help.ts';
import { Card, hears, load, offline, openPlayerDesk, readies, refusing, tap, type PlayerDesk } from './web-player-desk.ts';
import { check, control, page, pause, until } from './web-dom.ts';
import { byId, calls, expected, network, toast } from './web-real.ts';

// Il lettore contro il server vero: che cosa suona, che cosa viene dopo, che cosa succede quando qualcosa va storto.

const { document } = page;
const quiet = () => assert.equal(byId('messaggi').textContent, '');

/** Chi amministra, una persona che può solo guardare, e dei brani: `song('Faro')` è il file `Faro.mp3`. */
async function studio(t: TestContext, names: string[] = []) {
  const nass = await startNass(t);
  const [anna, marco] = [nass.user('anna', { role: 'admin' }), nass.user('marco')];
  const klass = nass.klass('files', 'Musica', { [marco.id]: 'v---' });
  const song = (title: string, media: object = {}, name = `${title}.mp3`) =>
    nass.file(anna.id, name, [klass], { kind: 'audio', media: { title, artist: `Artista di ${title}`, duration: 180, ...media } });
  const ids = Object.fromEntries(names.map((name) => [name, song(name)]));
  return { nass, anna, marco, song, ids };
}
/** Marco con il lettore aperto, e i brani che può ascoltare. */
async function desk(t: TestContext, names: string[]) {
  const all = await studio(t, names);
  const one = await openPlayerDesk(t, all.nass, all.marco);
  return { ...all, desk: one, tracks: await one.tracks() };
}
const remove = (person: Client, id: string) => person.ok(204, 'DELETE', `/files/${id}`);
const bar = (one: PlayerDesk, label: string) => control(label, one.bar);

// ---------------------------------------------------------------- Riprodurre

test('si preme un brano: suona, la barra dice che cosa, e i comandi fanno ciò che dicono', async (t) => {
  const { desk: one, tracks } = await desk(t, ['Alba', 'Bruma', 'Cenere']);
  const { player, card } = one;
  assert.equal(one.bar.hidden, true, 'senza un brano la barra non c\'è');
  let heard = 0;
  player.on(() => void heard++, one.context.signal);
  player.press({ origin: 'brani', tracks }, 1);
  // Il titolo cambia subito, senza aspettare l'audio.
  await until('barra', () => !one.bar.hidden);
  assert.equal(one.said(), 'Bruma · Artista di Bruma');
  await hears(one, 'Bruma.mp3');
  assert.deepEqual([player.playing, player.current.name, player.state(tracks[1].id), player.state(tracks[0].id)], [true, 'Bruma.mp3', 'playing', null]);
  assert.equal(document.title, 'Bruma · Artista di Bruma');
  assert.equal(one.bar.getAttribute('aria-label'), 'In riproduzione');
  check();

  await tap('Pausa', one.bar);
  await until('fermo', () => card.playing === '');
  assert.deepEqual([player.playing, player.state(tracks[1].id), document.title], [false, 'paused', 'Il tuo profilo · Mind']);
  // Premuto di nuovo nello stesso elenco riprende da dov'era, non da capo.
  card.audios.find((audio) => audio.src)!.currentTime = 40;
  player.press({ origin: 'brani', tracks }, 1);
  await hears(one, 'Bruma.mp3');
  assert.equal(card.on.currentTime, 40);
  assert.equal(card.asked.length, 1);

  // Oltre i primi secondi «Indietro» ricomincia questo; subito dopo passa a quello prima.
  await tap('Indietro', one.bar);
  assert.deepEqual([card.playing, card.on.currentTime], ['Bruma.mp3', 0]);
  await tap('Indietro', one.bar);
  await hears(one, 'Alba.mp3');
  await tap('Avanti', one.bar);
  await tap('Avanti', one.bar);
  await hears(one, 'Cenere.mp3');
  assert.equal(bar(one, 'Avanti').getAttribute('aria-disabled'), 'true');
  await tap('Avanti', one.bar);
  assert.equal(card.playing, 'Cenere.mp3');
  // In pausa «Indietro» cambia brano ma non fa partire la musica.
  await tap('Pausa', one.bar);
  await tap('Indietro', one.bar);
  await until('Bruma', () => one.said().startsWith('Bruma'));
  assert.deepEqual([player.playing, card.playing], [false, '']);
  assert.ok(heard >= 6, `avvisi: ${heard}`);
  quiet();
});

test('il seguente si prepara da solo, e quando il brano finisce parte senza chiedere altro', async (t) => {
  const { desk: one, tracks } = await desk(t, ['Alba', 'Bruma', 'Cenere']);
  one.player.press({ origin: 'brani', tracks }, 0);
  await hears(one, 'Alba.mp3');
  assert.equal(one.card.ready, '', 'chi passa in fretta da un brano all\'altro non li scarica tutti');
  await readies(one, 'Bruma.mp3');
  const asked = one.card.asked.length;
  one.card.finish();
  assert.equal(one.card.playing, 'Bruma.mp3');
  await pause(1);
  assert.equal(one.said(), 'Bruma · Artista di Bruma');
  assert.equal(one.card.asked.length, asked);
  await readies(one, 'Cenere.mp3');
  // Cambia ciò che segue: cambia anche il brano pronto.
  one.player.next([tracks[0]]);
  await readies(one, 'Alba.mp3');
  await toast('Aggiunto alla coda');
  await tap('Ordine casuale', one.bar);
  await tap('Ripeti: spento', one.bar);
  await tap('Ripeti: tutta la coda', one.bar);
  await readies(one, 'Bruma.mp3');
});

test('finito l\'ultimo si torna al primo, in pausa, a 0:00', async (t) => {
  const { desk: one, tracks } = await desk(t, ['Alba', 'Bruma']);
  one.player.press({ origin: 'brani', tracks }, 1);
  await hears(one, 'Bruma.mp3');
  one.card.finish();
  await until('Alba', () => one.said().startsWith('Alba'));
  assert.deepEqual([one.player.playing, one.card.playing, one.bar.querySelector('.scrub-past')!.textContent], [false, '', '0:00']);
  await tap('Riproduci', one.bar);
  await hears(one, 'Alba.mp3');
});

test('«Questo brano» ricomincia da sé, ma «Avanti» passa oltre; «Tutta la coda» gira', async (t) => {
  const { desk: one, tracks } = await desk(t, ['Alba', 'Bruma']);
  one.player.press({ origin: 'brani', tracks }, 1);
  await hears(one, 'Bruma.mp3');
  await tap('Ripeti: spento', one.bar);
  await tap('Ripeti: tutta la coda', one.bar);
  assert.equal(bar(one, 'Ripeti: questo brano').getAttribute('aria-pressed'), 'true');
  one.card.at(170);
  one.card.finish();
  await hears(one, 'Bruma.mp3');
  assert.equal(one.card.on.currentTime, 0);
  await tap('Avanti', one.bar);
  await hears(one, 'Alba.mp3');
  assert.equal(one.prefs.get('player.repeat'), 'one', 'si ricorda');
});

test('450 brani: premuto il terzo arrivano tutti; con «Casuale» si pesca fra tutti e nessuno torna due volte', async (t) => {
  const { nass, marco, song } = await studio(t);
  const names = Array.from({ length: 450 }, (_, i) => `Brano ${String(i).padStart(3, '0')}`);
  nass.ctx.db.tx(() => names.forEach((name) => song(name)));
  const one = await openPlayerDesk(t, nass, marco);
  const list = await one.listing('brani');
  assert.equal(list.tracks.length, 200);
  one.player.press(list, 2);
  await hears(one, 'Brano 002.mp3');
  await tap('Mostra la coda', one.bar);
  const about = () => one.bar.querySelector('.queue-about')!.textContent;
  await until('447 brani', () => about().startsWith('447 brani · 22 h'));
  // Se ne disegnano pochi per volta, e gli altri quando servono.
  assert.ok(one.upcoming().length >= 100 && one.upcoming().length <= 447);
  assert.equal(one.upcoming()[0], 'Brano 003');

  one.player.play(list, { shuffle: true });
  await until('tutti', () => about().startsWith('449 brani') && bar(one, 'Ordine casuale').getAttribute('aria-pressed') === 'true');
  const first = [one.player.current.media.title, ...one.upcoming().slice(0, 20)];
  assert.ok(first.filter((name) => name >= 'Brano 200').length > 1, `tra i primi ci sono brani oltre la prima pagina: ${first}`);
  await until('tutte le righe', () => one.upcoming().length === 449);
  assert.equal(new Set([one.player.current.media.title, ...one.upcoming()]).size, 450);
  const now = one.player.current.media.title;
  await tap('Ordine casuale', one.bar);
  await until('in ordine', () => one.upcoming().join() === names.slice(names.indexOf(now) + 1).join());
});

test('lo stesso brano due volte in una playlist: conta la voce premuta, e togliendola resta l\'altra', async (t) => {
  const { desk: one, tracks: [alba, bruma], anna, nass } = await desk(t, ['Alba', 'Bruma']);
  const list = { origin: 'playlist/x', tracks: [alba, bruma, alba], places: ['v1', 'v2', 'v3'] };
  one.player.press(list, 2);
  await hears(one, 'Alba.mp3');
  assert.deepEqual(['v1', 'v2', 'v3'].map((place, i) => one.player.state(list.tracks[i].id, place)), [null, null, 'playing']);
  one.player.press(list, 0);
  await until('la prima voce', () => one.player.state(alba.id, 'v1') === 'playing');
  // Altrove le voci non esistono: basta il file.
  assert.deepEqual([one.player.state(alba.id), one.player.state(alba.id, 'altra')], ['playing', 'playing']);
  await tap('Mostra la coda', one.bar);
  await until('coda', () => one.upcoming().join() === 'Bruma,Alba');
  await tap('Togli Alba', one.bar);
  await until('tolta', () => one.upcoming().join() === 'Bruma');
  assert.equal(one.player.current.name, 'Alba.mp3');

  // Eliminato il file, al suo turno spariscono tutte le sue voci.
  one.player.append([alba, bruma, alba]);
  await toast('3 brani aggiunti alla coda');
  await remove(anna, bruma.id);
  expected.add('GET /files/…/content?playable=1 404').add('POST /files/…/link 404');
  await tap('Avanti', one.bar);
  await toast('“Bruma” non è più disponibile: tolto dalla coda');
  await until('niente Bruma', () => one.upcoming().join() === 'Alba');
  await hears(one, 'Alba.mp3');
});

test('a coda vuota «Riproduci dopo» aspetta in pausa; con «Casuale» acceso resta dopo quello in corso', async (t) => {
  const { desk: one, tracks: [alba, bruma, cenere, duna] } = await desk(t, ['Alba', 'Bruma', 'Cenere', 'Duna']);
  one.player.next([alba]);
  await toast('Aggiunto alla coda');
  assert.deepEqual([one.said(), one.player.playing, one.card.asked.length], ['Alba · Artista di Alba', false, 0]);
  await tap('Riproduci', one.bar);
  await hears(one, 'Alba.mp3');
  one.player.play({ origin: 'brani', tracks: [alba, bruma, cenere] }, { shuffle: true });
  await until('mescolata', () => bar(one, 'Ordine casuale').getAttribute('aria-pressed') === 'true');
  const now = one.player.current.name;
  one.player.next([duna]);
  await toast('Aggiunto alla coda');
  await tap('Mostra la coda', one.bar);
  await until('Duna è la prima', () => one.upcoming()[0] === 'Duna');
  await tap('Ordine casuale', one.bar);
  await until('ancora la prima', () => one.upcoming()[0] === 'Duna');
  assert.equal(one.player.current.name, now, 'il brano in corso non si interrompe');
  // «Riproduci» dall'elenco parte dal primo, in ordine.
  one.player.play({ origin: 'brani', tracks: [alba, bruma, cenere] });
  await hears(one, 'Alba.mp3');
  assert.equal(bar(one, 'Ordine casuale').getAttribute('aria-pressed'), 'false');
  one.player.play({ origin: 'vuoto', tracks: [] });
  assert.equal(one.player.current.name, 'Alba.mp3', 'un elenco vuoto non cambia niente');
});

// ---------------------------------------------------------------- Le attese e i guasti

test('un formato da convertire si aspetta, e parte da sé; se intanto si mette in pausa non parte', async (t) => {
  const { nass, marco, song } = await studio(t);
  for (const title of ['Nebbia', 'Rugiada']) song(title, {}, `${title}.ogg`);
  const one = await openPlayerDesk(t, nass, marco);
  const [nebbia, rugiada] = await one.tracks();
  let asked = 0;
  let isReady = false;
  network.intercept = (method, path) => {
    if (!path.includes('/content?')) return undefined;
    asked++;
    return isReady ? new Response('OgS', { status: 206 }) : refusing(503, 'not_ready', 'Il brano è in preparazione.', { retry_after: 2 });
  };
  expected.add('GET /files/…/content?playable=1 503');
  one.player.press({ origin: 'brani', tracks: [nebbia, rugiada] }, 0);
  await until('attesa', () => one.said() === 'Nebbia · Preparo il brano…');
  assert.equal(control('Pausa', one.bar).visible, true, 'è già «in riproduzione»');
  await until('richiede', () => asked > 3);
  assert.equal(one.card.asked.length, 0, 'l\'elemento non si carica finché non è pronto: al primo 503 darebbe errore');
  isReady = true;
  await hears(one, 'Nebbia.ogg');
  assert.deepEqual([one.said(), one.card.asked], ['Nebbia · Artista di Nebbia', ['Nebbia.ogg 1']]);
  // Un altro, che si mette in pausa mentre si prepara.
  isReady = false;
  await tap('Avanti', one.bar);
  await until('attesa', () => one.said() === 'Rugiada · Preparo il brano…');
  await tap('Pausa', one.bar);
  await until('niente attesa', () => one.said() === 'Rugiada · Artista di Rugiada');
  isReady = true;
  const before = asked;
  await pause(150);
  assert.deepEqual([asked, one.card.playing, one.card.asked.length], [before, '', 1]);
  await tap('Riproduci', one.bar);
  await hears(one, 'Rugiada.ogg');
  quiet();
});

test('ciò che questo browser non legge si chiede convertito: prima un indirizzo nuovo, poi un\'altra forma', async (t) => {
  const { desk: one, tracks } = await desk(t, ['Alba', 'Bruma', 'Cenere']);
  one.card.unreadable.set('Alba.mp3', 4).set('Cenere.mp3', 3);
  network.intercept = (method, path) => (path.includes('playable=aac') ? new Response('mp4', { status: 206 }) : undefined);
  const converted = one.card.audios[0]!;
  one.player.press({ origin: 'brani', tracks }, 0);
  await until('tre domande', () => one.card.asked.length === 3);
  assert.deepEqual(one.card.asked, ['Alba.mp3 1', 'Alba.mp3 1', 'Alba.mp3 aac']);
  assert.match(converted.src, /playable=aac/);
  // La volta dopo si sa già.
  await tap('Avanti', one.bar);
  await hears(one, 'Bruma.mp3');
  await tap('Indietro', one.bar);
  await until('subito convertito', () => one.card.asked.at(-1) === 'Alba.mp3 aac');
  assert.equal(one.card.asked.length, 5);
  quiet();
});

test('il server riparte a metà: la musica riprende da lì, con un indirizzo nuovo', async (t) => {
  const { desk: one, tracks } = await desk(t, ['Alba', 'Bruma']);
  one.player.press({ origin: 'brani', tracks }, 0);
  await hears(one, 'Alba.mp3');
  one.card.at(75);
  const before = one.card.on.src;
  one.card.expire();
  one.card.break(2);
  await hears(one, 'Alba.mp3');
  assert.notEqual(one.card.on.src, before);
  assert.equal(one.card.on.currentTime, 75);
  // Anche dove il punto si può dire solo quando si sa quanto dura il brano.
  one.card.isForgetful = true;
  one.card.expire();
  one.card.break(2);
  await hears(one, 'Alba.mp3');
  assert.equal(one.card.on.currentTime, 75);
  quiet();
});

test('server spento: ci si ferma lì, lo si dice, e «Riproduci» riparte da quel punto', async (t) => {
  const { desk: one, tracks } = await desk(t, ['Alba', 'Bruma']);
  one.player.press({ origin: 'brani', tracks }, 0);
  await hears(one, 'Alba.mp3');
  one.card.at(99);
  const intercept = (network.intercept = offline);
  one.card.isCut = true;
  one.card.break(2);
  await until('attesa', () => one.said() === 'Alba · In attesa del server');
  assert.equal(one.player.playing, true);
  await toast('Il server non risponde. La musica riparte da qui quando premi Riproduci');
  assert.deepEqual([one.player.playing, one.bar.querySelector('.scrub-past')!.textContent], [false, '1:39']);
  assert.equal(calls.filter(({ path }) => path.includes('content?playable=1')).length, 5, 'cinque domande, non di più');
  network.intercept = null;
  one.card.isCut = false;
  await tap('Riproduci', one.bar);
  await hears(one, 'Alba.mp3');
  assert.equal(one.card.on.currentTime, 99);
  // La rete che cade senza dirlo: otto secondi senza un dato sono un guasto; e se torna presto non serve premere niente.
  one.card.at(120);
  network.intercept = intercept;
  one.card.stall();
  await until('attesa', () => one.said() === 'Alba · In attesa del server');
  await until('se n\'è accorto', () => one.card.playing === '');
  network.intercept = null;
  await hears(one, 'Alba.mp3');
  assert.equal(one.card.on.currentTime, 120);
  quiet();
});

test('un brano che si interrompe sempre si lascia indietro, dopo tre tentativi', async (t) => {
  const { desk: one, tracks } = await desk(t, ['Alba', 'Bruma']);
  one.card.fragile.add('Alba.mp3');
  // Il server ci mette un po' a rispondere: il tempo passato ad aspettare non è musica, e non fa dimenticare i guasti.
  network.intercept = (method, path) => (path.endsWith('/content?playable=1') ? pause(150) : undefined);
  one.player.press({ origin: 'brani', tracks }, 0);
  await toast('“Alba” si interrompe sempre qui: passo oltre');
  await hears(one, 'Bruma.mp3');
  assert.equal(one.card.asked.filter((what) => what === 'Alba.mp3 1').length, 4);
  // «Indietro» salta quello che non va; sceglierlo nella coda gli dà un'altra possibilità.
  await tap('Indietro', one.bar);
  assert.equal(one.card.playing, 'Bruma.mp3');
});

test('cinque brani di fila che non si sentono: ci si ferma, invece di una raffica di avvisi', async (t) => {
  const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
  const { desk: one, tracks, ids } = await desk(t, names);
  const bad = new Set(names.slice(0, 5).map((name) => ids[name]));
  const message = 'Questo brano non si può riprodurre: il file è rovinato.';
  network.intercept = (method, path) => (bad.has(/^\/files\/(\w+)\/(?:content|link)/.exec(path)?.[1] ?? '') ? refusing(415, 'unsupported', message) : undefined);
  expected.add('GET /files/…/content?playable=1 415').add('POST /files/…/link 415');
  one.player.press({ origin: 'brani', tracks }, 3);
  await toast(message);
  await hears(one, 'F.mp3');
  one.player.press({ origin: 'altro', tracks }, 0);
  await toast('Gli ultimi brani non si possono riprodurre: la musica si è fermata');
  assert.deepEqual([one.player.playing, one.player.current.name], [false, 'E.mp3']);
  // Uno solo, senza nessuno dopo: il motivo è il suo.
  one.player.press({ origin: 'solo', tracks: [tracks[0]] }, 0);
  await toast(message);
  assert.equal(one.player.playing, false);
  await tap('Riproduci', one.bar);
  await toast(message);
});

test('il seguente che non si può leggere, o che non c\'è più, si scopre prima, e se ne prepara un altro', async (t) => {
  const { desk: one, tracks: [alba, bruma, cenere, duna], nass, anna } = await desk(t, ['Alba', 'Bruma', 'Cenere', 'Duna']);
  one.card.unreadable.set('Bruma.mp3', 4);
  network.intercept = (method, path) => (path.includes('playable=aac') ? refusing(415, 'unsupported', 'no') : undefined);
  expected.add('GET /files/…/content?playable=aac 415').add('GET /files/…/content?playable=1 404').add('POST /files/…/link 404');
  one.player.press({ origin: 'brani', tracks: [alba, bruma, duna] }, 0);
  await hears(one, 'Alba.mp3');
  await toast('“Bruma” non si può riprodurre in questo browser: lo salto');
  await readies(one, 'Duna.mp3');
  assert.equal(one.card.playing, 'Alba.mp3', 'intanto la musica non si è interrotta');
  one.card.finish();
  await hears(one, 'Duna.mp3');
  await tap('Indietro', one.bar);
  await hears(one, 'Alba.mp3');

  await remove(anna, cenere.id);
  one.player.press({ origin: 'album/x', tracks: [alba, cenere, duna] }, 0);
  await toast('“Cenere” non è più disponibile: tolto dalla coda');
  await readies(one, 'Duna.mp3');
  assert.equal(one.card.playing, 'Alba.mp3');
});

test('il browser non lascia partire la musica da sola: si resta in pausa, senza avvisi', async (t) => {
  const { desk: one, tracks } = await desk(t, ['Alba']);
  one.card.isStrict = true;
  one.player.press({ origin: 'brani', tracks }, 0);
  await until('in pausa', () => one.card.asked.length === 1 && !one.player.playing);
  quiet();
  one.card.isStrict = false;
  await tap('Riproduci', one.bar);
  await hears(one, 'Alba.mp3');
  // L'ha fermata il sistema: cuffie staccate, un'altra app, un tasto.
  one.card.on.pause();
  await until('se n\'è accorto', () => !one.player.playing);
});

// ---------------------------------------------------------------- Brani lunghi, timer, volume, tasti

test('un brano lungo: i salti di qualche secondo al posto di «Casuale», e la velocità che si ricorda', async (t) => {
  const { nass, marco, song } = await studio(t, ['Breve']);
  for (const title of ['Capitolo 1', 'Capitolo 2']) song(title, { duration: 3725 });
  const one = await openPlayerDesk(t, nass, marco);
  one.card.lengths.set('Capitolo 1.mp3', 3725).set('Capitolo 2.mp3', 3725);
  const [breve, first, second] = await one.tracks();
  one.player.press({ origin: 'audiolibro', tracks: [first, second, breve] }, 0);
  await hears(one, 'Capitolo 1.mp3');
  const shown = () => one.bar.querySelector('.transport')!.children.filter((button) => !button.hidden).map((button) => button.getAttribute('aria-label')).join(' · ');
  assert.equal(shown(), 'Brano precedente · Indietro di 15 secondi · Pausa · Avanti di 30 secondi · Brano seguente');
  one.card.at(100);
  await tap('Avanti di 30 secondi', one.bar);
  assert.equal(one.card.on.currentTime, 130);
  await tap('Indietro di 15 secondi', one.bar);
  assert.equal(one.card.on.currentTime, 115);
  one.card.at(3710);
  await tap('Avanti di 30 secondi', one.bar);
  assert.equal(one.card.on.currentTime, 3724, 'mai oltre l\'ultimo secondo');
  await tap('Velocità: 1×', one.bar);
  const menu = document.querySelector('.popup')!;
  assert.deepEqual(menu.children.map((entry) => entry.textContent), ['0,75×', '1×', '1,25×', '1,5×', '1,75×', '2×']);
  await tap('1,5×', menu);
  assert.deepEqual([one.card.on.playbackRate, one.prefs.get('player.speed')], [1.5, 1.5]);
  await tap('Brano seguente', one.bar);
  await hears(one, 'Capitolo 2.mp3');
  assert.equal(one.card.on.playbackRate, 1.5);
  await tap('Brano seguente', one.bar);
  await hears(one, 'Breve.mp3');
  assert.equal(one.card.on.playbackRate, 1, 'per gli altri torna normale');
  assert.equal(shown(), 'Ordine casuale · Indietro · Pausa · Avanti · Ripeti: spento');
  await tap('Mostra la coda', one.bar);
  check();
  one.player.press({ origin: 'audiolibro', tracks: [first, second, breve] }, 0);
  await hears(one, 'Capitolo 1.mp3');
  // Casuale e ripeti, nei brani lunghi, stanno nella testata della coda.
  await tap('Ordine casuale', one.bar.querySelector('.queue-head')!);
  assert.equal(control('Ordine casuale', one.bar.querySelector('.queue-head')!).getAttribute('aria-pressed'), 'true');
});

test('la durata vera corregge quella scritta nel file, e il tempo somma sempre alla durata', async (t) => {
  const { nass, marco, song } = await studio(t);
  song('Senza durata', { duration: null });
  const one = await openPlayerDesk(t, nass, marco);
  one.card.lengths.set('Senza durata.mp3', 161.7);
  one.player.press({ origin: 'brani', tracks: await one.tracks() }, 0);
  await pause(1);
  const times = () => ['.scrub-past', '.scrub-left'].map((name) => one.bar.querySelector(name)!.textContent).join(' ');
  assert.equal(times(), '0:00 --:--');
  await hears(one, 'Senza durata.mp3');
  await until('durata', () => times() === '0:00 -2:41');
  one.card.at(60.9);
  await until('il tempo passa', () => times() === '1:00 -1:41');
  const track = one.bar.querySelector('[role=slider]')!;
  await tap('Pausa', one.bar);
  assert.deepEqual([track.getAttribute('aria-valuetext'), track.getAttribute('aria-valuemax')], ['1 minuto di 2 minuti e 41 secondi', '161']);
  track.focus();
  track.fire('keydown', { key: 'ArrowRight' });
  await until('un ventesimo più in là', () => times() === '1:08 -1:33');
  track.fire('keydown', { key: 'End' });
  await until('l\'ultimo secondo', () => times() === '2:40 -0:01');
  track.fire('keydown', { key: 'Home' });
  await until('l\'inizio', () => times() === '0:00 -2:41');
});

test('il timer alla fine del brano: il seguente è già lì, ma in pausa', async (t) => {
  const { desk: one, tracks } = await desk(t, ['Alba', 'Bruma', 'Cenere']);
  one.player.press({ origin: 'brani', tracks }, 0);
  await readies(one, 'Bruma.mp3');
  await tap('Timer di spegnimento', one.bar);
  const menu = document.querySelector('.popup')!;
  assert.deepEqual([menu.getAttribute('aria-label'), menu.children.map((entry) => entry.textContent)], ['Ferma la musica', ['Tra 15 minuti', 'Tra 30 minuti', 'Tra 45 minuti', 'Tra 1 ora', 'Alla fine del brano']]);
  await tap('Alla fine del brano', menu);
  assert.equal(one.bar.querySelector('.player-left')!.textContent, 'Fine brano');
  await readies(one, '');
  one.card.finish();
  await until('Bruma', () => one.said().startsWith('Bruma'));
  assert.deepEqual([one.player.playing, one.card.playing, one.bar.querySelector('.player-left')!.textContent], [false, '', '']);
  await tap('Riproduci', one.bar);
  await hears(one, 'Bruma.mp3');
  // Tra un quarto d'ora: quanto manca, a che ora, e come si toglie. Un menu appena chiuso non si riapre subito.
  await pause(260);
  await tap('Timer di spegnimento', one.bar);
  await tap('Tra 15 minuti', document.querySelector('.popup')!);
  assert.match(one.bar.querySelector('.player-left')!.textContent, /^1[45]:\d\d$/);
  const button = one.bar.querySelector('.player-timer')!;
  assert.match(button.getAttribute('aria-label')!, /^Timer di spegnimento: si ferma alle \d\d:\d\d$/);
  await pause(260);
  button.click();
  await tap('Disattiva timer', document.querySelector('.popup')!);
  assert.equal(button.getAttribute('aria-label'), 'Timer di spegnimento: spento');
});

test('volume e muto valgono per il brano in corso e per i prossimi, e si ricordano', async (t) => {
  const { desk: one, tracks } = await desk(t, ['Alba', 'Bruma']);
  one.player.press({ origin: 'brani', tracks }, 0);
  await hears(one, 'Alba.mp3');
  const slider = control('Volume', one.bar);
  slider.value = '0.4';
  slider.fire('input');
  await pause(1);
  assert.deepEqual([one.card.audios.map(({ volume }) => volume), one.prefs.get('player.volume'), slider.getAttribute('aria-valuetext')], [[0.4, 0.4], 0.4, '40%']);
  await tap('Togli l\'audio', one.bar);
  assert.deepEqual([one.card.audios.map(({ muted }) => muted), slider.getAttribute('aria-valuetext')], [[true, true], '0%']);
  slider.value = '0.6';
  slider.fire('input');
  await pause(1);
  assert.equal(one.card.on.muted, false, 'chi muove il volume vuole sentire');
  await tap('Avanti', one.bar);
  await hears(one, 'Bruma.mp3');
  assert.equal(one.card.on.volume, 0.6);
  slider.value = '0';
  slider.fire('input');
  await pause(1);
  await tap('Riattiva l\'audio', one.bar);
  assert.deepEqual([one.card.on.volume, one.card.on.muted, slider.value], [0.5, false, '0.5'], 'portato a zero, torna a metà');
});

test('i tasti del computer: che cosa suona, e solo i comandi che hanno senso', async (t) => {
  const { nass, marco, song } = await studio(t, ['Alba', 'Bruma']);
  song('Capitolo', { duration: 3725, album: 'Il viaggio' });
  const one = await openPlayerDesk(t, nass, marco);
  one.card.lengths.set('Capitolo.mp3', 3725);
  const [alba, bruma, chapter] = await one.tracks();
  const session = (globalThis as any).navigator.mediaSession;
  const keys = () => [...page.media.keys()].sort().join();
  one.player.press({ origin: 'brani', tracks: [alba, bruma, chapter] }, 0);
  await hears(one, 'Alba.mp3');
  await until('durata', () => page.media.has('seekto'));
  assert.deepEqual([session.metadata.title, session.metadata.artist, session.playbackState, keys()], ['Alba', 'Artista di Alba', 'playing', 'nexttrack,pause,play,previoustrack,seekto']);
  page.media.get('seekto')!({ seekTime: 50 });
  assert.equal(one.card.on.currentTime, 50);
  page.media.get('pause')!({});
  await pause(1);
  assert.deepEqual([one.player.playing, session.playbackState], [false, 'paused']);
  page.media.get('play')!({});
  await hears(one, 'Alba.mp3');
  page.media.get('nexttrack')!({});
  page.media.get('nexttrack')!({});
  await hears(one, 'Capitolo.mp3');
  await pause(1);
  assert.deepEqual([session.metadata.album, keys()], ['Il viaggio', 'pause,play,seekbackward,seekforward,seekto']);
  page.media.get('seekforward')!({});
  assert.equal(one.card.on.currentTime, 30);
  await one.leave();
  assert.deepEqual([session.metadata, session.playbackState, keys(), document.title], [null, 'none', '', 'Il tuo profilo · Mind'], 'uscendo non resta il nome di niente');
});

test('la barra spaziatrice ferma e riprende, se non si sta scrivendo né su un pulsante', async (t) => {
  const { desk: one, tracks } = await desk(t, ['Alba']);
  const press = (target = document.activeElement) => target.fire('keydown', { key: ' ' });
  assert.equal(press(), true, 'senza musica la barra resta della pagina');
  one.player.press({ origin: 'brani', tracks }, 0);
  await hears(one, 'Alba.mp3');
  assert.equal(press(), false);
  assert.equal(one.player.playing, false);
  press();
  assert.equal(one.player.playing, true);
  const [line, tick] = ['text', 'checkbox'].map((type) => Object.assign(document.createElement('input'), { type }));
  document.querySelector('main')!.append(line!, tick!);
  for (const target of [line!, tick!, control('Cambia password')]) {
    target.focus();
    assert.equal(press(), true, target.textContent);
    assert.equal(one.player.playing, true);
  }
  assert.equal(document.activeElement.fire('keydown', { key: ' ', metaKey: true }), true);
});

test('due schede: quella che comincia a suonare mette in pausa l\'altra', async (t) => {
  const { desk: one, tracks } = await desk(t, ['Alba', 'Bruma']);
  const other = new BroadcastChannel('nass.musica');
  t.after(() => other.close());
  let heard = 0;
  other.onmessage = () => void heard++;
  one.player.press({ origin: 'brani', tracks }, 0);
  await hears(one, 'Alba.mp3');
  await until('l\'altra lo sa', () => heard === 1);
  one.card.at(30);
  other.postMessage('suona');
  await until('in pausa', () => !one.player.playing);
  quiet();
  await tap('Riproduci', one.bar);
  await until('l\'altra lo sa di nuovo', () => heard === 2);
  assert.equal(one.card.on.currentTime, 30);
});

// ---------------------------------------------------------------- Ciò che resta, e ciò che non deve restare

/** Ciò che resta nel browser: di ogni sessione la coda e il punto. */
const kept = () => [...(page.archives.get('musica')?.keys() ?? [])].filter((name) => name.includes('/'));

test('ricaricando la pagina si ritrova la coda, in pausa e nello stesso punto, senza chiedere niente al server', async (t) => {
  const { nass, marco } = await studio(t, ['Alba', 'Bruma', 'Cenere']);
  await t.test('prima', async (own) => {
    const one = await openPlayerDesk(own, nass, marco);
    one.player.press({ origin: 'brani', tracks: await one.tracks() }, 1);
    await hears(one, 'Bruma.mp3');
    await tap('Ripeti: spento', one.bar);
    one.card.at(61);
    page.window.fire('beforeunload');
    await until('conservata', () => kept().length === 2);
    await pause(30);
    // Chi ricarica non esce: ciò che c'è scritto resta. Qui lo si rimette, perché chiudendo la prova la persona esce davvero.
    const all = new Map(page.archives.get('musica'));
    own.after(async () => {
      await pause(50);
      for (const [name, value] of all) page.archives.get('musica')!.set(name, value);
    });
  });
  const one = await openPlayerDesk(t, nass, marco, { keep: true });
  await until('ritrovata', () => one.said() === 'Bruma · Artista di Bruma');
  assert.deepEqual([one.player.playing, one.bar.querySelector('.scrub-past')!.textContent, one.card.asked.length], [false, '1:01', 0]);
  assert.equal(calls.filter(({ path }) => /content|link/.test(path)).length, 0);
  assert.equal(one.player.state(one.player.current.id), 'paused');
  await tap('Riproduci', one.bar);
  await hears(one, 'Bruma.mp3');
  assert.equal(one.card.on.currentTime, 61);
  await tap('Mostra la coda', one.bar);
  assert.deepEqual(one.upcoming(), ['Cenere']);
});

test('un\'altra scheda della stessa sessione, aperta per altro, non cancella il punto; e chi riprende a suonare rimette la sua coda', async (t) => {
  const { desk: one, tracks } = await desk(t, ['Alba', 'Bruma']);
  const [{ Playback }, { h }] = await Promise.all([load('player/playback'), load('dom')]);
  const point = () => [...page.archives.get('musica')!].find(([name]) => name.endsWith('/punto'))![1] as { at: number };
  const another = () => new Playback({ audios: [h('audio'), h('audio')], cover: { show() {}, prepare() {} }, say() {}, context: one.context });
  one.player.press({ origin: 'brani', tracks }, 0);
  await hears(one, 'Alba.mp3');
  await until('conservata', () => kept().length === 2);
  const other = another();
  await other.restore();
  await pause(30);
  one.card.at(90);
  page.window.fire('beforeunload');
  await pause(30);
  assert.equal(point().at, 90);
  // L'altra scheda mette in coda qualcosa di suo; poi qui si riprende.
  await tap('Pausa', one.bar);
  other.append([tracks[1]]);
  await pause(50);
  await tap('Riproduci', one.bar);
  await pause(50);
  const last = another();
  await last.restore();
  assert.deepEqual([last.queue.entries.length, last.position], [2, 90]);
});

test('mentre si rilegge la coda di prima: «Riproduci» aspetta e poi suona, chi sceglie altro sente quello', async (t) => {
  const { desk: one, tracks, nass } = await desk(t, ['Alba', 'Bruma']);
  const [{ Playback }, { h }] = await Promise.all([load('player/playback'), load('dom')]);
  one.player.press({ origin: 'brani', tracks }, 1);
  await hears(one, 'Bruma.mp3');
  one.card.at(30);
  await until('conservata', () => kept().length === 2);
  // Un'altra pagina della stessa persona, che comincia adesso.
  const another = () => {
    const card = new Card([h('audio'), h('audio')], nass);
    return new Playback({ audios: card.audios, cover: { show() {}, prepare() {} }, say: assert.fail, context: one.context });
  };
  const first = another();
  const reading = first.restore();
  first.resume();
  assert.deepEqual([first.current, first.playing], [null, false]);
  await reading;
  assert.deepEqual([first.current.name, first.playing], ['Bruma.mp3', true]);
  const second = another();
  const late = second.restore();
  second.lists.from({ origin: 'album/x', tracks: [tracks[0]] }, 0);
  await late;
  assert.deepEqual([second.current.name, second.queue.entries.length, second.origin], ['Alba.mp3', 1, 'album/x']);
});

test('uscendo non resta niente: silenzio, memoria vuota, nessun nome', async (t) => {
  const { desk: one, tracks } = await desk(t, ['Alba', 'Bruma']);
  one.player.press({ origin: 'brani', tracks }, 0);
  await hears(one, 'Alba.mp3');
  await until('conservata', () => kept().length === 2);
  await one.leave();
  assert.deepEqual([one.card.playing, one.card.audios.map(({ src }) => src), document.title], ['', ['', ''], 'Il tuo profilo · Mind']);
  await until('memoria vuota', () => kept().length === 0);
});

test('tolta la musica mentre suona: silenzio, coda e memoria vuote, la barra sparisce', async (t) => {
  const { desk: one, tracks, nass, marco } = await desk(t, ['Alba', 'Bruma']);
  one.player.press({ origin: 'brani', tracks }, 0);
  await hears(one, 'Alba.mp3');
  bar(one, 'Pausa').focus();
  nass.ctx.db.run('UPDATE users SET can_music = 0 WHERE id = ?', marco.id);
  await one.rights();
  assert.deepEqual([one.bar.hidden, one.card.playing, one.player.current, one.player.playing], [true, '', null, false]);
  assert.equal(document.activeElement.tagName, 'H1', 'il fuoco non si perde con la barra');
  await until('memoria vuota', () => kept().length === 0);
  // Chi torna senza il permesso non ritrova la coda.
  assert.equal(calls.filter(({ path }) => path.startsWith('/music')).length, 1);
});

test('se il resto di un brano non arriva più Safari lo dice finito: si riprende da lì, e non si passa al seguente', async (t) => {
  const { desk: one, tracks } = await desk(t, ['Alba', 'Bruma']);
  one.player.press({ origin: 'brani', tracks }, 0);
  await hears(one, 'Alba.mp3');
  one.card.at(100);
  one.card.cut(100);
  await until('lo richiede', () => one.card.asked.filter((what) => what === 'Alba.mp3 1').length === 2);
  await hears(one, 'Alba.mp3');
  assert.equal(one.card.on.currentTime, 100);
  quiet();
});

test('un brano che dice di suonare e resta fermo si richiede da lì', async (t) => {
  const { desk: one, tracks } = await desk(t, ['Alba', 'Bruma']);
  one.player.press({ origin: 'brani', tracks }, 0);
  await hears(one, 'Alba.mp3');
  one.card.at(100);
  one.card.isStuck = true;
  await until('lo richiede', () => one.card.asked.filter((what) => what === 'Alba.mp3 1').length === 2);
  one.card.isStuck = false;
  await hears(one, 'Alba.mp3');
  assert.equal(one.card.on.currentTime, 100);
  quiet();
});
