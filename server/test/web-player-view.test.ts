import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { startNass } from './help.ts';
import { hears, openPlayerDesk, refusing, tap, type PlayerDesk } from './web-player-desk.ts';
import { check, control, key, page, pause, until, type Element } from './web-dom.ts';
import { calls, expected, network } from './web-real.ts';

// Che cosa si vede del lettore: la coda, il lettore grande, le copertine. Con la tastiera, e mentre la musica va avanti.

const { document } = page;
const spoken = (element: Element) => element.getAttribute('aria-label') ?? element.textContent;
const focused = () => spoken(document.activeElement);

async function desk(t: TestContext, names: string[], media: object = {}) {
  const nass = await startNass(t);
  const marco = nass.user('marco');
  const klass = nass.klass('files', 'Musica', { [marco.id]: 'vaoo' });
  for (const title of names) nass.file(marco.id, `${title}.mp3`, [klass], { media: { title, artist: `Artista di ${title}`, duration: 180, ...media } });
  const one = await openPlayerDesk(t, nass, marco);
  const tracks = await one.tracks();
  const play = async (at = 0) => {
    one.player.press({ origin: 'brani', tracks }, at);
    await hears(one, tracks[at].name);
  };
  return { nass, marco, desk: one, tracks, play };
}
const queue = (one: PlayerDesk) => one.bar.querySelector('.queue')!;
const row = (one: PlayerDesk, name: string) => queue(one).all('.queue-row').find((element) => element.querySelector('.queue-name')!.textContent === name)!;
const stage = () => document.querySelector('.stage')!;
/** La pagina sotto il lettore grande non si può usare. */
const isInert = () => (document.getElementById('app') as any).inert;

test('la coda: si apre dalla barra, dice che cosa segue, e premendo un brano si salta lì', async (t) => {
  const { desk: one, play } = await desk(t, ['Alba', 'Bruma', 'Cenere', 'Duna']);
  await play();
  assert.deepEqual([queue(one).hidden, queue(one).all('.queue-row').length], [true, 0], 'chiusa non disegna nulla');
  await tap('Mostra la coda', one.bar);
  assert.equal(document.activeElement.textContent, 'In coda');
  assert.equal(control('Nascondi la coda', one.bar.querySelector('.player-extras')!).getAttribute('aria-expanded'), 'true');
  assert.deepEqual([one.upcoming(), queue(one).querySelector('.queue-about')!.textContent], [['Bruma', 'Cenere', 'Duna'], '3 brani · 9 min']);
  check();
  // Un salto suona anche se si era in pausa, e chi usa la tastiera resta nella coda.
  await tap('Pausa', one.bar);
  const pressed = row(one, 'Cenere').querySelector('.queue-track')!;
  pressed.focus();
  pressed.click();
  // Con un doppio clic il secondo trova al suo posto la riga che segue: non deve saltare anche quella.
  row(one, 'Duna').querySelector('.queue-track')!.fire('click', { detail: 2 });
  await hears(one, 'Cenere.mp3');
  await until('ciò che segue', () => one.upcoming().join() === 'Duna');
  assert.equal(document.activeElement, row(one, 'Duna').querySelector('.queue-track'));
  key('Escape');
  assert.deepEqual([queue(one).hidden, focused()], [true, 'Mostra la coda']);
  one.card.finish();
  await until('Duna', () => one.said().startsWith('Duna'));
  await tap('Mostra la coda', one.bar);
  assert.equal(queue(one).querySelector('.queue-ending')!.textContent, 'Dopo questo brano la musica si ferma');
  assert.equal(control('Altro', queue(one)).getAttribute('aria-disabled'), 'true');
  await tap('Ripeti: spento', one.bar);
  assert.equal(queue(one).querySelector('.queue-ending')!.textContent, 'Dopo questo brano si ricomincia dal primo');
  await tap('Ripeti: tutta la coda', one.bar);
  assert.equal(queue(one).querySelector('.queue-ending')!.textContent, 'Questo brano si ripete');
  await tap('Nascondi la coda', one.bar.querySelector('.player-extras')!);
  assert.equal(focused(), 'Mostra la coda');
});

test('togliere e spostare con la tastiera: il fuoco resta sullo stesso comando, e lo spostamento si sente', async (t) => {
  const { desk: one, play, tracks } = await desk(t, ['Alba', 'Bruma', 'Cenere', 'Duna', 'Eco']);
  await play();
  await tap('Mostra la coda', one.bar);
  control('Togli Cenere', queue(one)).focus();
  document.activeElement.click();
  assert.deepEqual([one.upcoming(), focused()], [['Bruma', 'Duna', 'Eco'], 'Togli Duna']);
  document.activeElement.click();
  document.activeElement.click();
  assert.deepEqual([one.upcoming(), focused()], [['Bruma'], 'Togli Bruma']);
  document.activeElement.click();
  assert.deepEqual([one.upcoming(), document.activeElement.textContent], [[], 'In coda']);
  one.player.press({ origin: 'album/x', tracks }, 0);
  await until('di nuovo tutti', () => one.upcoming().length === 4);
  const grip = row(one, 'Bruma').querySelector('.grip')!;
  assert.equal(spoken(grip), 'Sposta Bruma: frecce su e giù');
  grip.focus();
  key('ArrowDown');
  key('ArrowDown');
  await pause(1);
  assert.deepEqual([one.upcoming(), document.activeElement], [['Cenere', 'Duna', 'Bruma', 'Eco'], grip]);
  assert.equal(queue(one).querySelector('[role=status]')!.textContent, 'Bruma, posizione 3 di 4');
  key('ArrowUp');
  assert.deepEqual(one.upcoming(), ['Cenere', 'Bruma', 'Duna', 'Eco']);
  await tap('Avanti', one.bar);
  await hears(one, 'Cenere.mp3');
});

test('mentre si trascina la musica va avanti: la riga resta dove la si lascia', async (t) => {
  const { desk: one, play } = await desk(t, ['Alba', 'Bruma', 'Cenere', 'Duna', 'Eco']);
  await play();
  await tap('Mostra la coda', one.bar);
  const moving = row(one, 'Eco');
  const grip = moving.querySelector('.grip')!;
  grip.fire('pointerdown', { button: 0, pointerId: 1 });
  // Le righe finte sono alte 50: con il puntatore a 60 la riga è la seconda.
  for (let i = 0; i < 4; i++) grip.fire('pointermove', { clientY: 60 });
  assert.deepEqual(one.upcoming(), ['Bruma', 'Eco', 'Cenere', 'Duna']);
  one.card.finish();
  await hears(one, 'Bruma.mp3');
  assert.deepEqual(one.upcoming(), ['Bruma', 'Eco', 'Cenere', 'Duna'], 'sotto il puntatore non cambia niente');
  grip.fire('pointerup');
  assert.deepEqual(one.upcoming(), ['Eco', 'Cenere', 'Duna']);
  await tap('Avanti', one.bar);
  await hears(one, 'Eco.mp3');
});

test('riordinare e togliere, portare in cima, svuotare', async (t) => {
  const { desk: one, play } = await desk(t, ['Alba', 'Bruma', 'Cenere', 'Duna']);
  await play();
  await tap('Mostra la coda', one.bar);
  await tap('Altro', queue(one));
  await tap('Riordina e togli', document.querySelector('.popup')!);
  assert.equal(focused(), 'Fine');
  row(one, 'Cenere').querySelector('.queue-track')!.click();
  await pause(1);
  assert.equal(one.card.playing, 'Alba.mp3', 'riordinando, un tocco sul brano non lo fa partire');
  await tap('Togli Cenere', queue(one));
  await tap('Fine', queue(one));
  assert.deepEqual([one.upcoming(), focused()], [['Bruma', 'Duna'], 'Altro']);
  row(one, 'Duna').fire('contextmenu', { clientX: 10, clientY: 10 });
  await tap('Porta in cima alla coda', document.querySelector('.popup')!);
  assert.deepEqual(one.upcoming(), ['Duna', 'Bruma']);
  await until('menu chiuso', () => !document.querySelector('.popup'));
  await pause(260);
  await tap('Altro', queue(one));
  await tap('Svuota la coda', document.querySelector('.popup')!);
  assert.deepEqual([one.upcoming(), one.card.playing, one.bar.hidden], [[], 'Alba.mp3', false], 'il brano in corso resta');
});

test('il lettore grande: si apre dalla barra, il resto della pagina aspetta, ed Esc riporta dov\'era', async (t) => {
  const { desk: one, play } = await desk(t, ['Alba', 'Bruma']);
  await play();
  const opener = one.bar.querySelector('.player-open')!;
  assert.deepEqual([spoken(opener), opener.getAttribute('aria-description')], ['Alba, Artista di Alba', 'Apre il lettore']);
  opener.focus();
  opener.click();
  assert.equal(stage().getAttribute('role'), 'dialog');
  assert.equal(document.activeElement, stage());
  assert.equal(isInert(), true);
  assert.equal(stage().querySelector('.stage-title')!.textContent, 'Alba');
  assert.deepEqual(stage().all('.queue .queue-name').map((name) => name.textContent), ['Bruma'], 'su uno schermo largo la coda si vede subito');
  check();
  // Un brano premuto mentre suona, nel suo elenco, apre il lettore; aperto due volte resta uno solo.
  one.player.open();
  assert.equal(document.querySelectorAll('.stage').length, 1);
  await tap('Pausa', stage());
  assert.deepEqual([one.player.playing, stage().dataset['playing']], [false, 'false']);
  await tap('Avanti', stage());
  assert.equal(stage().querySelector('.stage-title')!.textContent, 'Bruma');
  // Esc chiude prima il menu, poi il lettore.
  await tap('Timer di spegnimento', stage());
  key('Escape');
  assert.ok(stage(), 'c\'era un menu aperto');
  document.querySelector('.popup')!.hidePopover();
  await until('menu chiuso', () => !document.querySelector('.popup'));
  key('Escape');
  assert.deepEqual([stage(), isInert(), document.activeElement], [null, false, opener]);

  // La coda nascosta resta nascosta la volta dopo; su un telefono si parte sempre dalla copertina.
  opener.click();
  await tap('Nascondi la coda', stage().querySelector('.stage-extras')!);
  await tap('Chiudi', stage());
  opener.click();
  assert.equal(stage().querySelector('.queue')!.hidden, true);
  await tap('Mostra la coda', stage());
  await tap('Chiudi', stage());
  page.resize(true);
  opener.click();
  assert.equal(stage().querySelector('.queue')!.hidden, true);
  await tap('Mostra la coda', stage());
  await tap('Chiudi', stage());
  page.resize(false);
  assert.equal(one.prefs.get('player.queue'), true);
});

test('dal lettore grande all\'artista e all\'album: si chiude; e si chiude da sé quando non c\'è più niente', async (t) => {
  const { desk: one, play } = await desk(t, ['Alba'], { album: 'Giornata' });
  await play();
  one.player.open();
  const artist = stage().querySelector('.stage-artist a')!;
  assert.deepEqual([artist.textContent, artist.title], ['Artista di Alba', 'Apre la pagina dell\'artista']);
  await tap('Altro', stage().querySelector('.stage-heading')!);
  const menu = document.querySelector('.popup')!;
  assert.deepEqual(menu.all('button').map((entry) => entry.textContent), ['Aggiungi a playlist', 'Vai all\'album', 'Vai all\'artista', 'Velocità']);
  const before = page.location.hash;
  await tap('Vai all\'album', menu);
  assert.equal(stage(), null);
  assert.notEqual(page.location.hash, before);
  assert.match(page.location.hash, /^#\/musica\//);
  await until('pagina', () => document.querySelector('h1'));
  one.player.open();
  one.player.stop();
  await until('chiuso', () => !stage());
  assert.deepEqual([one.bar.hidden, document.activeElement.tagName, isInert()], [true, 'H1', false]);
  one.player.open();
  assert.equal(stage(), null, 'senza un brano non c\'è niente da aprire');
});

test('il lettore si chiude dalla barra, e chi ci ripensa lo ritrova dov\'era, in pausa', async (t) => {
  const { desk: one, play, tracks } = await desk(t, ['Alba', 'Bruma', 'Cenere']);
  await play(1);
  one.card.at(42);
  await tap('Mostra la coda', one.bar);
  const close = () => tap('Chiudi il lettore', one.bar);
  control('Chiudi il lettore', one.bar).focus();
  await close();
  assert.deepEqual([one.bar.hidden, one.player.current, one.player.playing, document.activeElement.tagName], [true, null, false, 'H1']);
  assert.ok(document.getElementById('messaggi')!.textContent.includes('Lettore chiuso'));
  await tap('Annulla');
  assert.deepEqual([one.bar.hidden, one.player.current.id, one.player.playing], [false, tracks[1].id, false], 'non riparte da solo');
  assert.equal(queue(one).hidden, true);
  check();
  await tap('Riproduci', one.bar);
  await hears(one, 'Bruma.mp3');
  assert.equal(one.card.on.currentTime, 42);
  await tap('Mostra la coda', one.bar);
  assert.deepEqual(one.upcoming(), ['Cenere']);
  // Se intanto si è scelto altro, la coda di prima non torna.
  await close();
  await play(0);
  await tap('Annulla');
  assert.equal(one.player.current.id, tracks[0].id);
});

test('le copertine: la piccola nella barra, la grande solo nel lettore aperto, mai quella del brano prima', async (t) => {
  const { desk: one, tracks, play, nass } = await desk(t, ['Alba', 'Bruma', 'Cenere']);
  nass.ctx.db.run('UPDATE files SET has_thumbnail = 1 WHERE name <> ?', 'Bruma.mp3');
  tracks.splice(0, 3, ...(await one.tracks()));
  const asked = () => calls.splice(0).filter(({ path }) => path.includes('thumbnail')).map(({ path }) => `${tracks.find(({ id }) => path.includes(id)).name.slice(0, -4)} ${path.split('size=')[1]}`);
  /** Le grandi arrivano quando lo si dice. */
  let release: (() => void) | null = null;
  network.intercept = (method, path) => {
    if (!path.includes('thumbnail')) return undefined;
    if (path.includes('size=small')) return new Response('piccola', { status: 200 });
    return new Promise((resolve) => (release = () => resolve(new Response('grande', { status: 200 }))));
  };
  // Senza la coda, che ha le sue miniature.
  one.prefs.set('player.queue', false);
  await play();
  const small = await until('la copertina', () => one.bar.querySelector('.art img')?.src);
  assert.deepEqual(asked(), ['Alba small']);
  one.player.open();
  // La grande tarda: intanto si vede la piccola.
  await until('intanto la piccola', () => stage().querySelector('.art img')?.src === small);
  assert.deepEqual(asked(), ['Alba large']);
  release!();
  await until('la grande', () => stage().querySelector('.art img')?.src !== small);
  // Il seguente non ha copertina: subito il segno, e nessuna domanda.
  await tap('Avanti', stage());
  assert.deepEqual([one.bar.querySelector('.player-now .art img'), stage().querySelector('.art img')], [null, null]);
  await tap('Chiudi', stage());
  await hears(one, 'Bruma.mp3');
  // Il prossimo la prepara in anticipo; se il server non la dà resta il segno.
  await until('preparata', () => asked().join() === 'Cenere small');
  await tap('Avanti', one.bar);
  await until('Cenere', () => one.bar.querySelector('.player-now .art img'));
  assert.deepEqual(asked(), []);
  network.intercept = (method, path) => (path.includes('thumbnail') ? refusing(404, 'not_found', 'no') : undefined);
  expected.add('GET /files/…/thumbnail?size=large 404');
  one.player.open();
  await until('la piccola, in mancanza della grande', () => stage().querySelector('.art img')?.src === one.bar.querySelector('.player-now .art img')!.src);
});

test('chi può solo guardare ascolta lo stesso; chi non ha classi, o non ha la musica, non ha niente da ascoltare', async (t) => {
  const nass = await startNass(t);
  const [anna, marco, luca, sofia] = [nass.user('anna', { role: 'admin' }), nass.user('marco'), nass.user('luca'), nass.user('sofia', { music: false })];
  const klass = nass.klass('files', 'Musica', { [marco.id]: 'v---', [sofia.id]: 'va**' });
  nass.file(anna.id, 'Alba.mp3', [klass]);
  const one = await openPlayerDesk(t, nass, marco);
  one.player.press({ origin: 'brani', tracks: await one.tracks() }, 0);
  await hears(one, 'Alba.mp3');
  // Senza un titolo scritto nel file vale il nome, e dell'artista non si dice niente.
  assert.equal(one.said(), 'Alba');
  await one.leave();
  const other = await openPlayerDesk(t, nass, luca);
  assert.deepEqual([await other.tracks(), other.bar.hidden], [[], true]);
  await other.leave();
  const last = await openPlayerDesk(t, nass, sofia);
  assert.deepEqual([last.bar.hidden, last.player.current, calls.filter(({ path }) => /music|playlists/.test(path))], [true, null, []]);
});
