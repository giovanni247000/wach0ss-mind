import assert from 'node:assert/strict';
import { test } from 'node:test';
import { control, dialog, fill, key, page, pause, press, until, type Element } from './web-dom.ts';
import { byId, calls, expected, network, text, toast, writes } from './web-real.ts';
import { at, box, boxes, clock, found, ghost, grid, openCalendar, pointer, studio, visit, when } from './web-calendar-view.ts';

// Trascinare tra le ore: spostare, allungare, creare, con il mouse e con un dito, e lasciar perdere. Il server è vero; i giorni sono larghi 100 pixel e le ore alte 56.

const { document } = page;
/** Le modifiche mandate al server: che cosa, da quando a quando. */
const sent = () => writes().map(({ method, body }) => [method, body.start, body.end]);
/** Chiude una finestra con Esc, come fa il browser. */
function escape(): void {
  if (dialog()!.fire('cancel')) dialog()!.close();
}
/** Chiude il dettaglio, se lasciando il puntatore se n'è aperto uno. */
const closed = () => until('niente di aperto', () => {
  if (document.querySelector('.event-panel')) key('Escape');
  return !document.querySelector('.event-panel') && !page.location.hash.includes('evento');
});

test('con il mouse un appuntamento si sposta e si vede subito; "Annulla" lo rimette dov\'era', async (t) => {
  clock(t);
  const { nass, anna, make } = await studio(t);
  const event = await make('Riunione', when(13, '9:00'));
  await openCalendar(t, nass, anna);
  const block = await found('Riunione');
  const { point } = grid();
  const mouse = pointer();
  mouse.down(point(2, '9:30'), block);
  mouse.move({ ...point(2, '9:30'), clientX: point(2, '9:30').clientX + 2 });
  assert.equal(ghost(), '', 'finché quasi non ci si muove non è un trascinamento');
  mouse.move(point(3, '14:20'));
  await pause();
  assert.equal(ghost(), '13:45–14:45', 'al quarto d\'ora più vicino, tenendolo dove lo si è preso');
  assert.ok(document.querySelector('.cal-block[data-lifted]'), 'quello vero resta, più chiaro, al suo posto');
  assert.deepEqual(sent(), [], 'finché non si lascia non parte niente');
  // Il server ci mette un po': intanto l'appuntamento è già al posto nuovo, e la sagoma non c'è più.
  let release = () => {};
  network.intercept = (method) => (method === 'PATCH' ? new Promise<void>((resolve) => (release = resolve)) : undefined);
  mouse.up();
  await until('il riquadro è già là', () => box('Riunione, giovedì 14 gennaio, 13:45–14:45'));
  assert.equal(ghost(), '');
  assert.equal(document.querySelectorAll('.cal-columns .cal-block').length, 1);
  network.intercept = null;
  release();
  await toast('Giovedì 14 gennaio, 13:45–14:45');
  assert.deepEqual(sent(), [['PATCH', when(14, '13:45'), when(14, '14:45')]]);
  assert.equal(page.location.hash, '#/calendario/settimana/2027-01-13', 'il clic dopo il trascinamento non lo apre');
  // Dal messaggio si torna indietro.
  mouse.down(point(3, '14:00'), box('Riunione')!);
  mouse.move(point(1, '14:00'));
  mouse.up();
  await until('il messaggio', () => byId('messaggi').textContent.includes('Martedì 12 gennaio'));
  press('Annulla', byId('messaggi'));
  await until('tornato', () => box('Riunione, giovedì 14 gennaio, 13:45–14:45'));
  await until('sul server', () => calls.filter(({ method, status }) => method === 'PATCH' && status === 200).length === 2);
  assert.equal((await anna.ok(200, 'GET', `/calendar/events/${event.id}`)).start, when(14, '13:45'));
  // Con la tastiera, finché il messaggio è lì, è Ctrl+Z.
  mouse.down(point(3, '14:00'), box('Riunione')!);
  mouse.move(point(4, '14:00'));
  mouse.up();
  await until('il messaggio', () => byId('messaggi').textContent.includes('Venerdì 15 gennaio'));
  assert.equal(key('z', { ctrlKey: true }), false);
  await until('tornato ancora', () => box('Riunione, giovedì 14 gennaio, 13:45–14:45'));
  assert.equal(key('z', { ctrlKey: true }), true, 'senza un messaggio il tasto è del browser');
});

test('dai bordi si allunga e si accorcia, mai sotto un quarto d\'ora; Esc lascia perdere; fermi è un clic', async (t) => {
  clock(t);
  const { nass, anna, make } = await studio(t);
  const event = await make('Riunione', when(13, '9:00'), { end: when(13, '11:00') });
  await openCalendar(t, nass, anna);
  const { point } = grid();
  const mouse = pointer();
  const edge = async (which: string) => (await found('Riunione')).querySelector(`[data-edge=${which}]`)!;
  mouse.down(point(2, '11:00'), await edge('end'));
  mouse.move(point(3, '1:00'));
  await pause();
  assert.equal(ghost(), '9:00–1:00 + 9:00–1:00', 'nel giorno dopo: un pezzo per giorno');
  mouse.move(point(2, '12:30'));
  mouse.up();
  await toast('9:00–12:30');
  mouse.down(point(2, '9:00'), await edge('start'));
  mouse.move(point(2, '18:00'));
  await pause();
  assert.equal(ghost(), '12:15–12:30');
  key('Escape');
  await pause();
  assert.equal(ghost(), '');
  mouse.up();
  await pause(20);
  assert.deepEqual(sent(), [['PATCH', when(13, '9:00'), when(13, '12:30')]], 'dopo Esc non parte niente');
  assert.equal(document.querySelector('.cal-block[data-lifted]'), null);
  // Riportato dov'era: niente da salvare.
  mouse.down(point(2, '10:00'), await found('Riunione'));
  mouse.move(point(4, '15:00'));
  mouse.move(point(2, '10:03'));
  mouse.up();
  await pause(20);
  assert.deepEqual([sent(), ghost()], [[], '']);
  // Un clic lo apre.
  mouse.down(point(2, '10:00'), await found('Riunione'));
  mouse.up();
  await until('il dettaglio', () => document.querySelector('.event-panel'));
  assert.ok(page.location.hash.endsWith(`?evento=${event.id}`));
});

test('un turno di notte spostato sulla notte in cui cambia l\'ora finisce ancora alle 6', async (t) => {
  clock(t, at('2027-03-24T10:00:00+01:00'));
  const { nass, anna, make } = await studio(t);
  await make('Turno', at('2027-03-26T22:00:00+01:00'), { end: at('2027-03-27T06:00:00+01:00') });
  await openCalendar(t, nass, anna, '#/calendario/settimana/2027-03-24');
  const block = await found('Turno');
  assert.equal(document.querySelectorAll('.cal-columns .cal-block').length, 2, 'due giorni, due pezzi');
  const { point } = grid();
  const mouse = pointer();
  mouse.down(point(4, '22:30'), block);
  mouse.move(point(5, '22:30'));
  await pause();
  assert.equal(document.querySelectorAll('.cal-ghost').length, 2);
  mouse.up();
  await toast('22:00');
  assert.deepEqual(sent(), [['PATCH', at('2027-03-27T22:00:00+01:00'), at('2027-03-28T06:00:00+02:00')]]);
});

test('su uno spazio vuoto si preme per un\'ora, o si passa per scegliere quanto dura; la sagoma resta finché il modulo è aperto', async (t) => {
  clock(t);
  const { nass, anna } = await studio(t);
  await openCalendar(t, nass, anna);
  const { point } = grid();
  const mouse = pointer();
  mouse.down(point(3, '10:40'));
  mouse.up();
  await until('il modulo', () => dialog());
  assert.equal(ghost(), '10:30–11:30', 'dalla mezz\'ora premuta');
  assert.deepEqual([control('Ora di inizio').value, control('Ora di fine').value], ['10:30', '11:30']);
  escape();
  await until('chiuso', () => !dialog() && !ghost());
  mouse.down(point(4, '16:10'));
  mouse.move(point(4, '18:20'));
  await pause();
  assert.equal(ghost(), '16:00–18:15');
  mouse.up();
  await until('il modulo', () => dialog());
  assert.equal(ghost(), '16:00–18:15');
  fill('Titolo', 'Prove');
  press('Aggiungi');
  await until('al suo posto', () => box('Prove, venerdì 15 gennaio, 16:00–18:15'));
  assert.equal(ghost(), '');
  await until('chiuso', () => !dialog());
  assert.deepEqual(writes().map(({ method, path, body }) => [method, path, body.start, body.end]), [['POST', '/calendar/events', when(15, '16:00'), when(15, '18:15')]]);
  // Cambiando pagina ciò che si aveva in mano si lascia.
  mouse.down(point(1, '8:00'));
  mouse.move(point(1, '9:00'));
  key('t');
  press('Settimana dopo');
  await until('la settimana dopo', () => page.location.hash.endsWith('2027-01-20'));
  await pause();
  assert.equal(ghost(), '');
  mouse.up();
  await pause();
  assert.equal(dialog(), null);
});

test('con un dito si tiene premuto per sollevare, poi si sposta o si allunga con calma; scorrere resta scorrere', async (t) => {
  clock(t);
  const { nass, anna, make } = await studio(t);
  await make('Riunione', when(13, '9:00'));
  await openCalendar(t, nass, anna);
  const block = await found('Riunione');
  const { point } = grid();
  const finger = pointer('touch');
  // Un dito che si muove subito sta scorrendo.
  finger.down(point(2, '9:30'), block);
  finger.move(point(2, '11:00'));
  await pause(400);
  assert.equal(ghost(), '');
  finger.up();
  await pause();
  await closed();
  finger.down(point(2, '9:30'), await found('Riunione'));
  await until('sollevato', () => ghost());
  finger.up();
  await pause();
  assert.ok(document.querySelector('.cal-ghost[data-handles]'), 'lasciato dov\'era: restano le maniglie');
  assert.deepEqual(sent(), []);
  finger.down(point(2, '10:00'), document.querySelector('.cal-handle[data-edge=end]')!);
  await until('presa la maniglia', () => !document.querySelector('.cal-ghost[data-handles]'));
  finger.move(point(2, '11:30'));
  finger.up();
  await toast('9:00–11:30');
  assert.deepEqual(sent(), [['PATCH', when(13, '9:00'), when(13, '11:30')]]);
  // Tenendo premuto dove non c'è niente se ne crea uno di un'ora.
  finger.down(point(5, '15:10'));
  await until('la sagoma', () => ghost() === '15:00–16:00');
  finger.up();
  await until('il modulo', () => dialog());
  escape();
  await until('chiuso', () => !dialog() && !ghost());
  // Di lato si volta pagina.
  finger.down(point(4, '12:00'));
  finger.move(point(1, '12:05'));
  finger.up();
  await until('la settimana dopo', () => page.location.hash === '#/calendario/settimana/2027-01-20');
});

test('ciò che non si può cambiare non si muove, e chi non può aggiungere non crea niente', async (t) => {
  clock(t);
  const { nass, anna, marco, make, lavoro, privato } = await studio(t);
  const luca = nass.user('luca');
  nass.grant(luca.id, lavoro, 'v---');
  nass.grant(luca.id, privato, 'v---');
  await make('Riunione', when(13, '9:00'));
  await make('Segreto', when(13, '14:00'), { class_id: privato });
  for (const who of [marco, luca]) {
    await openCalendar(t, nass, who);
    const { point } = grid();
    const mouse = pointer();
    for (const [name, time] of [['Riunione', '9:30'], ['Occupato', '14:30']] as const) {
      mouse.down(point(2, time), await found(name));
      mouse.move(point(4, time));
      await pause();
      assert.equal(ghost(), '', name);
      mouse.up();
      await closed();
    }
    assert.deepEqual([boxes().length, writes()], [2, []]);
  }
  const { point } = grid();
  const mouse = pointer();
  mouse.down(point(3, '10:00'));
  mouse.move(point(3, '12:00'));
  mouse.up();
  mouse.down(point(3, '10:00'));
  mouse.up();
  await pause(20);
  assert.deepEqual([ghost(), dialog()], ['', null]);
});

test('se il server rifiuta torna al suo posto e si dice perché; se un altro ha cambiato solo il titolo lo spostamento vale', async (t) => {
  clock(t);
  const { nass, anna, marco, make } = await studio(t);
  const event = await make('Riunione', when(13, '9:00'));
  await openCalendar(t, nass, anna);
  const { point } = grid();
  const mouse = pointer();
  const lift = async (name: string, from: string) => {
    mouse.down(point(2, from), await found(name));
    mouse.move(point(3, from));
    await pause();
  };
  // Mentre lo si ha in mano cambia l'orario: è un altro appuntamento.
  await lift('Riunione', '9:30');
  const later = await anna.ok(200, 'PATCH', `/calendar/events/${event.id}`, { start: when(13, '11:00'), end: when(13, '12:00'), scope: 'all', rev: event.rev });
  await until('si vede già', () => document.querySelectorAll('.cal-block').some((one: Element) => one.getAttribute('aria-label')!.includes('11:00–12:00')));
  assert.equal(ghost(), '9:00–10:00', 'ciò che si ha in mano resta in mano');
  expected.add('PATCH /calendar/events/… 409');
  mouse.up();
  await toast('Intanto qualcuno lo ha modificato');
  assert.ok(await found('Riunione, mercoledì 13 gennaio, 11:00–12:00'));
  // Cambia solo il titolo.
  await lift('Riunione', '11:30');
  await anna.ok(200, 'PATCH', `/calendar/events/${event.id}`, { title: 'Riunione lunga', scope: 'all', rev: later.events[0].rev });
  await until('il titolo nuovo', () => box('Riunione lunga'));
  mouse.up();
  await toast('Giovedì 14 gennaio, 11:00–12:00');
  assert.ok(box('Riunione lunga, giovedì 14 gennaio'));
  // La rete cade.
  network.intercept = (method) => {
    if (method === 'PATCH') throw new TypeError('fetch failed');
  };
  mouse.down(point(3, '11:30'), await found('Riunione lunga'));
  mouse.move(point(0, '8:30'));
  mouse.up();
  await toast('Il server non risponde');
  assert.ok(box('Riunione lunga, giovedì 14 gennaio, 11:00–12:00'));
  assert.equal(ghost(), '');
  // Di una serie si chiede quali date: chi ci ripensa la ritrova dov'era.
  network.intercept = null;
  await make('Coro', when(13, '20:00'), { recurrence: { freq: 'weekly', interval: 1, weekdays: ['we'] } }, marco);
  await visit('#/calendario/settimana/2027-01-20');
  mouse.down(point(2, '20:30'), await found('Coro'));
  mouse.move(point(4, '20:30'));
  mouse.up();
  await until('la domanda', () => dialog());
  assert.ok(box('Coro, venerdì 22 gennaio'), 'intanto si vede dove andrebbe');
  escape();
  await until('com\'era', () => box('Coro, mercoledì 20 gennaio, 20:00–21:00'));
  assert.ok(!text().includes('venerdì 22'));
  assert.equal(writes().filter(({ status }) => status === 200).length, 1);
});

test('vicino al bordo le ore scorrono da sole, e tanto più in fretta quanto più ci si va dentro', async (t) => {
  clock(t);
  const { nass, anna, make } = await studio(t);
  await make('Riunione', when(13, '9:00'));
  await openCalendar(t, nass, anna);
  const { point } = grid();
  const mouse = pointer();
  const scroller = document.querySelector('.cal-hours')!;
  const bottom = point(2, '12:00').clientY;
  scroller.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, bottom, right: 700, width: 700, height: bottom });
  mouse.down(point(2, '9:30'), await found('Riunione'));
  mouse.move(point(2, '10:30'));
  scroller.scrollTop = 0;
  await pause(120);
  assert.equal(scroller.scrollTop, 0, 'lontano dai bordi resta fermo');
  const run = async (from: number) => {
    mouse.move({ clientX: 250, clientY: bottom - from });
    const before = scroller.scrollTop;
    await pause(250);
    return scroller.scrollTop - before;
  };
  const [slow, fast] = [await run(40), await run(5)];
  assert.ok(slow > 10 && fast > 1.5 * slow, `${slow} e ${fast} pixel`);
  key('Escape');
  const still = scroller.scrollTop;
  await pause(100);
  assert.equal(scroller.scrollTop, still);
  mouse.up();
});
