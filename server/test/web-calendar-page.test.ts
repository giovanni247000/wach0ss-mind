import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startNass } from './help.ts';
import { control, dialog, key, page, pause, press, set, until } from './web-dom.ts';
import { byId, calls, expected, go, hides, network, shows, text, toast, writes } from './web-real.ts';
import { DAY, arrived, box, boxes, choose, clock, dayId, found, measured, openCalendar, stretch, studio, tap, title, verify, visit, when } from './web-calendar-view.ts';

// Il calendario com'è per chi lo usa: le viste e i loro indirizzi, i filtri, la ricerca, la tastiera, i permessi, ciò che cambiano gli altri, la rete che cade.
// Il server è vero, l'orologio è fermo a mercoledì 13 gennaio 2027, le 10:20.

const { document } = page;
const DETAIL = '.event-panel, .event-window';
const history = () => (globalThis as any).history as { back: () => void; forward: () => void };
/** Esc: a una finestra il browser manda "cancel", e se nessuno dice di no la chiude. */
function escape(): void {
  const last = dialog();
  if (!last) key('Escape');
  else if (last.fire('cancel')) last.close();
}
const offline = () => {
  throw new TypeError('fetch failed');
};
/** Le letture degli appuntamenti: di quali giorni. */
const reads = () => calls.filter(({ path }) => path.startsWith('/calendar/occurrences')).map(({ path }) => new URLSearchParams(path.split('?')[1]));

test('ogni vista ha il suo indirizzo e il suo titolo; "indietro" torna a ciò che si guardava, e la vista scelta si ricorda', async (t) => {
  clock(t);
  const { nass, anna, make } = await studio(t);
  await make('Riunione', when(13, '9:00'));
  await openCalendar(t, nass, anna, '#/calendario', '#/calendario/agenda/2027-01-13');
  assert.equal(title(), 'Gennaio 2027');
  assert.ok(text().includes('Oggi · mercoledì 13 gennaio'), text());
  choose('giorno');
  await arrived('#/calendario/giorno/2027-01-13');
  assert.equal(title(), 'Mercoledì 13 gennaio');
  assert.deepEqual(boxes(), ['Riunione, mercoledì 13 gennaio, 9:00–10:00, Lavoro']);
  choose('3-giorni');
  await arrived('#/calendario/3-giorni/2027-01-13');
  assert.equal(title(), '13–15 gennaio 2027');
  choose('settimana');
  await arrived('#/calendario/settimana/2027-01-13');
  assert.equal(title(), '11–17 gennaio 2027');
  press('Settimana dopo');
  await arrived('#/calendario/settimana/2027-01-20');
  assert.equal(title(), '18–24 gennaio 2027');
  choose('mese');
  await arrived('#/calendario/mese/2027-01-20');
  // Un giorno nella stessa pagina cambia l'indirizzo ma non è un passo da cui tornare.
  byId(dayId('m', '2027-01-28')).click();
  await arrived('#/calendario/mese/2027-01-28');
  history().back();
  await arrived('#/calendario/settimana/2027-01-20');
  assert.equal(title(), '18–24 gennaio 2027');
  history().back();
  await arrived('#/calendario/settimana/2027-01-13');
  history().forward();
  await arrived('#/calendario/settimana/2027-01-20');
  press('Oggi');
  await arrived('#/calendario/settimana/2027-01-13');
  // Tornando al calendario da un'altra pagina c'è l'ultima vista scelta, a oggi.
  await go('#/profilo');
  await visit('#/calendario', '#/calendario/mese/2027-01-13');
  // Un indirizzo che non vuol dire niente porta a oggi.
  await visit('#/calendario/settimana/2027-02-31', '#/calendario/settimana/2027-01-13');
  await visit('#/calendario/boh/9999-01-01', '#/calendario/settimana/2027-01-13');
  await visit('#/calendario/giorno', '#/calendario/giorno/2027-01-13');
});

test('un appuntamento aperto sta nell\'indirizzo: si riapre, si chiude con "indietro", e un collegamento senza giorno porta dove sta', async (t) => {
  clock(t);
  const { nass, anna, make } = await studio(t);
  const one = await make('Dentista', when(20, '15:00'), { location: 'Via Nassa' });
  const series = await make('Coro', when(6, '20:00'), { recurrence: { freq: 'weekly', interval: 1, weekdays: ['we'] } });
  await openCalendar(t, nass, anna, '#/calendario/settimana/2027-01-20');
  const block = await found('Dentista');
  tap(block);
  await arrived(`#/calendario/settimana/2027-01-20?evento=${one.id}`);
  const panel = await until('il dettaglio', () => document.querySelector(DETAIL));
  assert.ok(panel.textContent.includes('Via Nassa'));
  history().back();
  await arrived('#/calendario/settimana/2027-01-20');
  assert.equal(document.querySelector(DETAIL), null);
  assert.equal(document.activeElement, block, 'il fuoco torna dov\'era');
  // Chiudendolo da qui si torna indietro allo stesso modo: il passo non resta.
  history().forward();
  await until('di nuovo aperto', () => document.querySelector(DETAIL));
  escape();
  await arrived('#/calendario/settimana/2027-01-20');
  assert.equal(document.querySelector(DETAIL), null);
  // Da un'altra pagina, senza dire quando: si va al suo giorno.
  await go('#/profilo');
  await visit(`#/calendario?evento=${one.id}`, `#/calendario/agenda/2027-01-20?evento=${one.id}`);
  await until('il dettaglio', () => document.querySelector(DETAIL));
  const date = '2027-01-27T20:00';
  await visit(`#/calendario?evento=${series.id}&data=${encodeURIComponent(date)}`, `#/calendario/agenda/2027-01-27?evento=${series.id}&data=${encodeURIComponent(date)}`);
  await until('il dettaglio', () => document.querySelector(DETAIL)?.textContent.includes('27 gennaio'));
  // Una data che non c'è più: si apre la prossima, e lo si dice.
  expected.add('GET /calendar/events/…/occurrence?key=2027-01-28T20%3A00 404');
  await visit(`#/calendario?evento=${series.id}&data=2027-01-28T20%3A00`, `#/calendario/agenda/2027-01-13?evento=${series.id}&data=2027-01-13T20%3A00`);
  await toast('Quella data è stata spostata o eliminata');
  // Mentre si cerca dov'è si va altrove: la risposta, arrivando, non riporta indietro.
  const held: (() => void)[] = [];
  network.intercept = (_, path) => (path.includes('/occurrence') && path.includes(one.id) ? new Promise<void>((resolve) => void held.push(resolve)) : undefined);
  page.location.hash = `#/calendario?evento=${one.id}`;
  await until('la domanda è partita', () => held.length);
  await visit('#/calendario/settimana/2027-03-10');
  network.intercept = null;
  held[0]!();
  await pause(50);
  assert.deepEqual([page.location.hash, document.querySelector(DETAIL)], ['#/calendario/settimana/2027-03-10', null]);
  await go('#/profilo');
  expected.add('GET /calendar/events/…/occurrence 404');
  await visit('#/calendario?evento=01arz3ndektsv4rrffq69g5fav', '#/calendario/agenda/2027-01-13');
  await toast('Appuntamento non trovato');
  assert.equal(document.querySelector(DETAIL), null);
});

test('la settimana: gli affiancati, il "+3" che apre il giorno, la fascia di ciò che dura tutto il giorno, l\'ora di adesso', async (t) => {
  clock(t);
  const { nass, anna, make } = await studio(t);
  for (let i = 1; i <= 10; i++) await make(`Insieme ${i}`, when(14, '9:00'));
  for (let i = 1; i <= 4; i++) await make(`Fiera ${i}`, 0, { all_day: true, start_date: '2027-01-12', end_date: '2027-01-14' });
  await make('Turno', when(15, '8:00'), { end: when(16, '8:00') });
  await openCalendar(t, nass, anna);
  const inHours = document.querySelectorAll('.cal-columns .cal-block');
  assert.equal(inHours.length, 7, 'dieci alla stessa ora: sette e il resto si dice');
  const sides = inHours.map((one) => [Number.parseFloat(one.style.values['left']!), Number.parseFloat(one.style.values['width']!)]).sort((a, b) => a[0]! - b[0]!);
  sides.forEach(([x], i) => assert.ok(!i || sides[i - 1]![0]! + sides[i - 1]![1]! <= x!, 'uno copre l\'altro'));
  // Nella fascia: due righe, con quanti ne mancano; ventiquattr'ore esatte stanno qui.
  const bars = () => document.querySelectorAll('.cal-band .cal-bar').map((one) => one.textContent);
  assert.deepEqual(bars(), ['Fiera 1', 'Turno']);
  assert.deepEqual(document.querySelectorAll('.cal-band .cal-more').map((one) => one.textContent), ['+3', '+3', '+3']);
  tap(control('Mostra tutti gli appuntamenti di tutto il giorno'));
  assert.deepEqual(bars(), ['Fiera 1', 'Fiera 2', 'Fiera 3', 'Fiera 4', 'Turno']);
  assert.equal(document.activeElement.id, 'fascia', 'il fuoco resta sul pulsante');
  press('Riduci gli appuntamenti di tutto il giorno');
  assert.equal(bars().length, 2);
  // L'ora di adesso, nella colonna di oggi e tra le altre.
  assert.equal(document.querySelector('.cal-now')!.style.values['top'], `${(10 + 20 / 60) * 56}px`);
  assert.equal(document.querySelector('.cal-labels > b')!.textContent, '10:20');
  press('Altri 3 appuntamenti, giovedì 14 gennaio', document.querySelector('.cal-columns')!);
  await arrived('#/calendario/giorno/2027-01-14');
  assert.equal(document.querySelectorAll('.cal-columns .cal-block').length, 10, 'in un giorno solo ci stanno tutti');
  // La testa di un giorno: la prima volta lo sceglie, la seconda lo apre.
  await visit('#/calendario/settimana/2027-01-13');
  byId(dayId('t', '2027-01-15')).click();
  await arrived('#/calendario/settimana/2027-01-15');
  assert.equal(byId(dayId('t', '2027-01-15')).getAttribute('aria-pressed'), 'true');
  byId(dayId('t', '2027-01-15')).click();
  await arrived('#/calendario/giorno/2027-01-15');
  // Dove i giorni sono stretti di un orario si legge quando comincia, piuttosto che un pezzo; per intero lo dice chi legge a voce.
  const face = () => box('Da solo')!.querySelector('.cal-face')!.children.map((one) => one.textContent);
  await make('Da solo', when(19, '9:00'));
  await visit('#/calendario/settimana/2027-01-20');
  await found('Da solo');
  assert.deepEqual(face(), ['Da solo', '9:00–10:00']);
  document.querySelector('.cal-columns')!.clientWidth = 7 * 70;
  tap(byId(dayId('t', '2027-01-21')));
  await until('solo l\'inizio', () => face()[1] === '9:00');
  assert.ok(box('Da solo, martedì 19 gennaio, 9:00–10:00'));
});

test('il mese: chi passa la mezzanotte sta solo nel primo giorno, le barre attraversano le settimane, accanto c\'è il giorno scelto', async (t) => {
  clock(t);
  const { nass, anna, make } = await studio(t);
  await make('Notte', when(15, '22:00'), { end: when(16, '2:00') });
  await make('Domenica', when(17, '22:00'), { end: when(18, '2:00') });
  await make('Trasferta', 0, { all_day: true, start_date: '2027-01-15', end_date: '2027-01-19' });
  await openCalendar(t, nass, anna, '#/calendario/mese/2027-01-13');
  const chips = (name: string) => document.querySelectorAll('.cal-month .cal-chip').filter((one) => one.getAttribute('aria-label')!.startsWith(name));
  assert.deepEqual([chips('Notte').length, chips('Notte')[0]!.style.values['width'], chips('Domenica').length], [1, `calc(${(1 / 7) * 100}% - 4px)`, 1]);
  assert.deepEqual(chips('Trasferta').map((one) => [one.getAttribute('data-before'), one.getAttribute('data-after')]), [[null, ''], ['', null]], 'due settimane, due pezzi');
  assert.ok(text().includes('Oggi · mercoledì 13 gennaio') && text().includes('Nessun appuntamento'));
  byId(dayId('m', '2027-01-16')).click();
  await shows('Sabato 16 gennaio');
  // Nell'elenco del giorno dopo la notte c'è, con l'ora in cui finisce.
  assert.deepEqual(boxes('.cal-list'), ['Trasferta, tutto il giorno, giorno 2 di 5, Lavoro', 'Notte, fino alle 2:00, Lavoro']);
  // Frecce, Pagina su e giù; Invio porta all'elenco.
  byId(dayId('m', '2027-01-16')).focus();
  key('ArrowDown');
  await arrived('#/calendario/mese/2027-01-23');
  assert.equal(document.activeElement.id, dayId('m', '2027-01-23'));
  key('PageDown');
  await arrived('#/calendario/mese/2027-02-01');
  assert.equal(document.activeElement.id, dayId('m', '2027-02-01'));
  key('PageUp');
  await arrived('#/calendario/mese/2027-01-13');
  key('ArrowRight');
  key('ArrowRight');
  await arrived('#/calendario/mese/2027-01-15');
  key('Enter');
  assert.ok(document.activeElement.getAttribute('aria-label')!.startsWith('Trasferta'));
  // Il tasto destro su un giorno.
  byId(dayId('m', '2027-01-14')).fire('contextmenu', { clientX: 5, clientY: 5 });
  press('Apri il giorno', document.querySelector('.popup')!);
  await arrived('#/calendario/giorno/2027-01-14');
});

test('l\'agenda va avanti e indietro, unisce i giorni vuoti e dice quando non c\'è proprio niente', async (t) => {
  clock(t);
  const { nass, anna, marco, make, privato } = await studio(t);
  await openCalendar(t, nass, anna, '#/calendario/agenda/2027-01-13');
  stretch();
  await shows('Qui compaiono i tuoi appuntamenti e quelli che gli altri condividono con te.');
  verify();
  press('Nuovo appuntamento', document.querySelector('.cal-state')!);
  await until('il modulo', () => dialog());
  escape();
  await until('chiuso', () => !dialog());
  await make('Riunione', when(13, '9:00'));
  await make('Occupato in realtà', when(13, '11:00'), { class_id: privato }, marco);
  await make('Consegna', when(18, '9:00'));
  await shows('Consegna');
  verify();
  const groups = document.querySelectorAll('.cal-agenda [data-day]').map((one) => one.textContent);
  const now = groups.find((one) => one.startsWith('Oggi · mercoledì 13 gennaio'));
  assert.match(now ?? '', /Riunione[\s\S]*Adesso, 10:20[\s\S]*Occupato/, groups.join('\n'));
  assert.ok(!text().includes('Occupato in realtà'), 'di ciò che è privato si sa solo l\'orario');
  assert.ok(text().includes('Nessun appuntamento fino a lunedì 18'), 'i giorni vuoti di seguito sono una riga sola');
  press('Mese dopo', document.querySelector('.title')!);
  await arrived('#/calendario/agenda/2027-02-01');
  assert.equal(title(), 'Febbraio 2027');
});

test('con tre appuntamenti all\'anno l\'agenda si apre su oggi, con poche richieste, e ciò che si aggiunge sopra non muove ciò che si legge', async (t) => {
  clock(t);
  const { nass, marco, make } = await studio(t);
  for (const [name, date] of [['Bea', '2015-03-04'], ['Luca', '2015-07-20'], ['Sofia', '2015-11-11']]) {
    await make(`Compleanno di ${name}`, 0, { all_day: true, start_date: date, end_date: date, recurrence: { freq: 'yearly', interval: 1 } }, marco);
  }
  const top = measured(t);
  await openCalendar(t, nass, marco, '#/calendario/agenda/2027-01-13');
  stretch();
  const days = () => document.querySelectorAll('.cal-agenda [data-day]').length;
  await until('abbastanza da scorrere da tutte e due le parti', () => days() > 40);
  await pause(100);
  assert.equal(top('2027-01-13'), 0, 'oggi è rimasto in cima');
  assert.ok(reads().length < 25, `${reads().length} richieste`);
  // Fino in cima, dove c'è la riga dei giorni vuoti: se ne aggiungono altri sopra, ma ciò che si legge resta dov'è, e il giorno scelto lo segue.
  const scroller = document.querySelector('.cal-agenda')!;
  scroller.scrollTop = 0;
  const reading = document.querySelector('.cal-agenda section')!;
  const [day, place, before] = [Number(reading.dataset['day']), reading.getBoundingClientRect().top, days()];
  scroller.fire('scroll');
  await until('altri mesi', () => days() > before);
  await pause(50);
  assert.equal(top(new Date(day * DAY).toISOString().slice(0, 10)), place);
  await until('l\'indirizzo segue', () => /agenda\/202[0-6]-/.test(page.location.hash));
  verify();
});

test('i filtri valgono subito, si contano e si ricordano', async (t) => {
  clock(t);
  const { nass, anna, marco, make, lavoro, privato } = await studio(t);
  await make('Mio', when(13, '9:00'));
  await make('Di Marco', when(13, '11:00'), {}, marco);
  await make('Con me', when(13, '13:00'), { guest_ids: [anna.id] }, marco);
  await make('Segreto', when(13, '15:00'), { class_id: privato }, marco);
  await openCalendar(t, nass, anna);
  await found('Occupato');
  const names = () => boxes().map((one) => one.split(',')[0]);
  assert.deepEqual(names(), ['Mio', 'Di Marco', 'Con me', 'Occupato']);
  calls.length = 0;
  set(byId(`f-${lavoro}`), false);
  await pause();
  assert.deepEqual(names(), ['Occupato'], 'la sua classe non si sa: resta');
  press('Tutte');
  await pause();
  set(byId(`f-${marco.id}`), false);
  await pause();
  assert.deepEqual(names(), ['Mio', 'Con me'], 'quello a cui sono invitato è anche mio');
  assert.ok(calls.every(({ method, path }) => method === 'GET' && !/class|owner/.test(path)), 'il server dei filtri non sa niente');
  // Con il riquadro chiuso si vede quanti sono, e da lì si torna ai filtri.
  press('Nascondi il riquadro');
  press('Filtri: 1');
  assert.equal(document.activeElement.id, 'f-tutti');
  tap(control('Solo io'));
  await pause();
  assert.deepEqual(names(), ['Mio', 'Con me']);
  assert.equal(document.activeElement.id, 'f-io', 'il fuoco resta');
  // Tornando, i filtri sono quelli lasciati; dove non resta niente si tolgono da lì.
  set(byId(`f-${anna.id}`), false);
  await go('#/profilo');
  await visit('#/calendario/settimana/2027-01-13');
  assert.deepEqual([names(), byId(`f-${marco.id}`).checked], [[], false]);
  choose('agenda');
  await arrived('#/calendario/agenda/2027-01-13');
  stretch();
  await shows('Con i filtri attivi non c\'è niente da mostrare.');
  press('Togli i filtri');
  await until('tutto torna', () => names().length === 4);
  verify();
});

test('si cerca in tutto, anche in ciò che i filtri nascondono, e una risposta vecchia non copre quella nuova', async (t) => {
  clock(t);
  const { nass, anna, marco, make } = await studio(t);
  await make('Dentista', when(6, '9:00'));
  await make('Dentista di controllo', when(27, '9:00'), {}, marco);
  await openCalendar(t, nass, anna);
  set(byId(`f-${marco.id}`), false);
  key('/');
  await arrived('#/calendario/cerca');
  assert.equal(title(), 'Cerca');
  assert.equal(document.activeElement.id, 'cerca-appuntamenti');
  const type = (value: string) => set(byId('cerca-appuntamenti'), value);
  type('denti');
  await shows('Dentista di controllo');
  await arrived('#/calendario/cerca?testo=denti');
  assert.deepEqual(boxes().map((one) => one.split(',')[0]), ['Dentista', 'Dentista di controllo'], 'dal passato al futuro');
  type('niente di simile');
  await shows('Nessun appuntamento con “niente di simile”');
  // La risposta di prima arriva tardi.
  let release = () => {};
  network.intercept = (_, path) => {
    if (!path.includes('query=controllo')) return undefined;
    return new Promise((resolve) => (release = () => resolve(new Response(JSON.stringify({ items: [] })))));
  };
  type('controllo');
  await until('la richiesta è partita', () => calls.some(({ path }) => path.includes('query=controllo')));
  type('dentista');
  await shows('Dentista di controllo');
  release();
  await pause(20);
  assert.equal(boxes().length, 2);
  // La rete cade: lo si dice, e si riprova da lì.
  network.intercept = (_, path) => (path.includes('/search') ? offline() : undefined);
  type('coro');
  await shows('Riprova');
  verify();
  network.intercept = null;
  press('Riprova');
  await shows('Nessun appuntamento con “coro”');
  // Aprendo un risultato e chiudendolo si ritrova la ricerca; "indietro" torna alla settimana.
  type('controllo');
  const result = await found('Dentista di controllo');
  tap(result);
  await until('il dettaglio', () => document.querySelector(DETAIL));
  key('Escape');
  await arrived('#/calendario/cerca?testo=controllo');
  assert.ok(box('Dentista di controllo'));
  byId('cerca-appuntamenti').focus();
  type('');
  await shows('Di quelli che si ripetono vedi la prossima data.');
  key('Escape');
  await arrived('#/calendario/settimana/2027-01-13');
});

test('un tasto per ogni vista; le frecce passano da un appuntamento all\'altro; Alt e una freccia spostano di un\'ora', async (t) => {
  clock(t);
  const { nass, anna, make } = await studio(t);
  const early = await make('Prima', when(13, '9:00'));
  await make('Dopo', when(13, '14:00'));
  await make('Domani', when(14, '14:30'));
  await openCalendar(t, nass, anna, '#/calendario/agenda/2027-01-13');
  for (const [letter, view] of [['g', 'giorno'], ['3', '3-giorni'], ['m', 'mese'], ['a', 'agenda'], ['s', 'settimana']] as const) {
    key(letter);
    await arrived(`#/calendario/${view}/2027-01-13`);
  }
  byId(dayId('t', '2027-01-13')).focus();
  key('ArrowDown');
  assert.equal(document.activeElement, box('Prima'));
  key('ArrowDown');
  assert.equal(document.activeElement, box('Dopo'));
  key('ArrowRight');
  assert.equal(document.activeElement, box('Domani'), 'nel giorno accanto, quello più vicino come ora');
  key('ArrowLeft');
  assert.equal(document.activeElement, box('Dopo'));
  assert.equal(document.querySelectorAll('.cal-view button').filter((one) => one.tabIndex === 0).length, 1, 'con Tab si entra una volta sola');
  key('ArrowUp');
  writes();
  key('ArrowDown', { altKey: true });
  await toast('Mercoledì 13 gennaio, 10:00–11:00');
  assert.deepEqual(writes().map(({ method, body }) => [method, body.start, body.end, body.scope]), [['PATCH', when(13, '10:00'), when(13, '11:00'), 'all']]);
  assert.equal(document.activeElement, box('Prima'), 'il fuoco resta su ciò che si è spostato');
  assert.equal((await anna.ok(200, 'GET', `/calendar/events/${early.id}`)).start, when(13, '10:00'));
  // Oltre il bordo si volta pagina, e il fuoco ci va.
  byId(dayId('t', '2027-01-17')).focus();
  key('ArrowRight');
  await arrived('#/calendario/settimana/2027-01-18');
  assert.equal(document.activeElement.id, dayId('t', '2027-01-18'));
  key('t');
  await arrived('#/calendario/settimana/2027-01-13');
  document.querySelector('h1')!.focus();
  key('ArrowRight');
  await arrived('#/calendario/settimana/2027-01-20');
  // Con il modulo aperto una lettera è una lettera.
  key('n');
  await until('il modulo', () => dialog());
  key('g');
  assert.equal(page.location.hash, '#/calendario/settimana/2027-01-20');
  escape();
  await until('chiuso', () => !dialog());
});

test('chi guarda soltanto non trova comandi che il server rifiuterebbe; senza classi il calendario lo dice', async (t) => {
  clock(t);
  const { nass, anna, marco, make, lavoro } = await studio(t);
  const [luca, sofia] = [nass.user('luca'), nass.user('sofia')];
  nass.grant(luca.id, lavoro, 'v---');
  await make('Riunione', when(13, '9:00'), { guest_ids: [luca.id] });
  await openCalendar(t, nass, luca);
  const block = await found('Riunione');
  assert.ok(block.getAttribute('aria-label')!.endsWith('di Anna, invito senza risposta'));
  assert.equal(block.querySelector('.cal-grip'), null, 'niente bordi da trascinare');
  assert.ok(!text().includes('Nuovo'));
  await shows('Chi amministra il server non ti ha ancora dato una classe in cui aggiungere.');
  key('n');
  block.focus();
  key('ArrowDown', { altKey: true });
  await pause(20);
  assert.deepEqual([dialog(), writes()], [null, []]);
  // Un permesso dato mentre si guarda arriva da solo.
  nass.grant(luca.id, lavoro, 'vaoo');
  await anna.ok(200, 'PATCH', `/admin/classes/${lavoro}`, { color: '#884411' });
  await until('il comando', () => text().includes('Nuovo appuntamento'));
  assert.ok(!text().includes('non ti ha ancora dato'));
  verify();
  await openCalendar(t, nass, sofia, '#/calendario/agenda/2027-01-13');
  stretch();
  await shows('Qui compaiono quelli che gli altri condividono con te.');
  assert.ok(!text().includes('Riunione') && !text().includes('Classi'));
  await openCalendar(t, nass, marco);
  assert.equal((await found('Riunione')).querySelector('.cal-grip'), null, 'può cambiare solo i suoi');
  await openCalendar(t, nass, anna);
  assert.equal((await found('Riunione')).querySelectorAll('.cal-grip').length, 2);
});

test('senza nessuna classe del calendario, a chi amministra si dice dove si crea', async (t) => {
  clock(t);
  const nass = await startNass(t);
  const anna = nass.user('anna', { role: 'admin' });
  await openCalendar(t, nass, anna);
  await shows('Prima di aggiungere appuntamenti crea una classe del calendario, in Amministrazione.');
  assert.equal(control('Creala adesso').getAttribute('href'), '#/classi/nuova?area=calendar');
  verify();
  const lavoro = nass.klass('calendar', 'Lavoro', { [anna.id]: 'vaoo' });
  await anna.ok(200, 'PATCH', `/admin/classes/${lavoro}`, { color: '#884411' });
  await until('il comando', () => text().includes('Nuovo appuntamento'));
  assert.ok(!text().includes('Creala adesso'));
});

test('ciò che cambia un altro arriva mentre si guarda, senza spostare nulla', async (t) => {
  clock(t);
  const { nass, anna, marco, make } = await studio(t);
  const event = await make('Riunione', when(13, '9:00'));
  const other = await make('Ferma', when(14, '9:00'));
  await openCalendar(t, nass, marco);
  const still = await found('Ferma');
  still.focus();
  document.querySelector('.cal-hours')!.scrollTop = 123;
  document.querySelector('.cal-hours')!.fire('scroll');
  await anna.ok(200, 'PATCH', `/calendar/events/${event.id}`, { title: 'Riunione spostata', start: when(15, '9:00'), end: when(15, '10:00'), scope: 'all', rev: event.rev });
  await found('Riunione spostata');
  assert.equal(box('Riunione,'), undefined);
  assert.equal(box('Ferma'), still, 'chi non è cambiato resta lo stesso elemento');
  assert.equal(document.activeElement, still);
  assert.equal(document.querySelector('.cal-hours')!.scrollTop, 123);
  await anna.ok(204, 'DELETE', `/calendar/events/${other.id}`);
  await until('sparisce', () => !box('Ferma'));
  verify();
});

test('se la rete cade si vede ciò che c\'era, e di un mese che non è arrivato lo si dice', async (t) => {
  clock(t);
  const { nass, anna, make } = await studio(t);
  await make('Riunione', when(13, '9:00'));
  await openCalendar(t, nass, anna);
  await found('Riunione');
  await until('i mesi vicini', () => reads().length > 1 && calls.every(({ path, status }) => status === 200 || !path.startsWith('/calendar/occurrences')));
  network.intercept = (_, path) => (path.startsWith('/calendar/occurrences') ? offline() : undefined);
  press('Settimana dopo');
  await arrived('#/calendario/settimana/2027-01-20');
  assert.ok(!text().includes('non sono arrivati'));
  page.location.hash = '#/calendario/settimana/2027-06-16';
  await shows('Gli appuntamenti di questo mese non sono arrivati');
  verify();
  choose('agenda');
  await shows('Gli appuntamenti non sono arrivati');
  verify();
  network.intercept = null;
  press('Riprova');
  await hides('non sono arrivati');
  await visit('#/calendario/settimana/2027-01-13');
  assert.ok(box('Riunione'), 'ciò che era arrivato non è sparito');
  // Se a tornare è la rete non c'è niente da premere.
  network.intercept = (_, path) => (path.startsWith('/calendar/occurrences') ? offline() : undefined);
  page.location.hash = '#/calendario/settimana/2028-06-14';
  await shows('Gli appuntamenti di questo mese non sono arrivati');
  network.intercept = null;
  page.window.fire('online');
  await hides('non sono arrivati');
});

test('la mezzanotte passa a pagina aperta: chi guardava oggi si ritrova nel giorno nuovo, chi guardava altro resta lì', async (t) => {
  const move = clock(t, when(13, '23:59') + 58_500);
  const { nass, anna, make } = await studio(t);
  await make('Colazione', when(14, '7:00'));
  await openCalendar(t, nass, anna, '#/calendario/giorno/2027-01-13');
  await arrived('#/calendario/giorno/2027-01-14');
  assert.equal(title(), 'Giovedì 14 gennaio');
  assert.ok(box('Colazione'));
  assert.ok(document.querySelector('.cal-now'), 'l\'ora di adesso è nella colonna nuova');
  await visit('#/calendario/giorno/2027-01-20');
  move(when(15, '8:00'));
  document.fire('visibilitychange');
  await pause(20);
  assert.equal(page.location.hash, '#/calendario/giorno/2027-01-20');
  press('Oggi');
  await arrived('#/calendario/giorno/2027-01-15');
});

test('da New York un appuntamento di Roma sta alla sua ora di là; i giorni interi restano al loro posto', async (t) => {
  clock(t, when(13, '10:20'), 'America/New_York');
  const { nass, anna, make } = await studio(t);
  await make('Riunione', when(13, '9:00'));
  await make('Festa', 0, { all_day: true, start_date: '2027-01-13', end_date: '2027-01-13' });
  await openCalendar(t, nass, anna);
  const block = await found('Riunione');
  assert.ok(block.getAttribute('aria-label')!.includes('mercoledì 13 gennaio, 3:00–4:00'), block.getAttribute('aria-label')!);
  assert.deepEqual(reads().map((query) => query.get('tz')), reads().map(() => 'America/New_York'));
  assert.ok(box('Festa')!.getAttribute('aria-label')!.includes('13 gennaio'));
  writes();
  block.focus();
  key('ArrowDown', { altKey: true });
  await toast('4:00–5:00');
  const [sent] = writes();
  assert.deepEqual([sent!.body.start, sent!.body.end, sent!.body.tz], [when(13, '10:00'), when(13, '11:00'), undefined], 'il fuso dell\'appuntamento non cambia');
});

test('il mese piccolo si sfoglia senza spostare la vista; una data lontana si scrive', async (t) => {
  clock(t);
  const { nass, anna, make } = await studio(t);
  await make('Lontano', when(13, '9:00') + 28 * DAY);
  await openCalendar(t, nass, anna);
  const mini = document.querySelector('.cal-mini')!;
  press('Mese dopo', mini);
  await shows('Febbraio 2027');
  assert.equal(page.location.hash, '#/calendario/settimana/2027-01-13');
  await until('il pallino', () => byId(dayId('g', '2027-02-10')).querySelector('.cal-dots i'));
  byId(dayId('g', '2027-02-10')).focus();
  key('ArrowDown');
  assert.equal(document.activeElement.id, dayId('g', '2027-02-17'));
  byId(dayId('g', '2027-02-10')).click();
  await arrived('#/calendario/settimana/2027-02-10');
  assert.ok(box('Lontano'));
  press('Vai a una data');
  const input = await until('il campo', () => dialog()?.querySelector('input'));
  assert.equal(input.value, '2027-02-10');
  set(input, '2031-05-04');
  dialog()!.querySelector('form')!.fire('submit');
  await arrived('#/calendario/settimana/2031-05-04');
  assert.equal(title(), '28 apr – 4 mag 2031');
});

test('chi è invitato lo trova accanto, risponde, e l\'appuntamento diventa certo', async (t) => {
  clock(t);
  const { nass, anna, marco, make } = await studio(t);
  await make('Riunione', when(14, '9:00'), { guest_ids: [marco.id] });
  await openCalendar(t, nass, marco);
  await shows('Anna ti invita');
  assert.equal((await found('Riunione')).getAttribute('data-kind'), 'waiting');
  verify();
  press('Accetta', byId('riquadro'));
  await until('certo', () => box('Riunione')?.getAttribute('data-kind') === 'firm');
  await hides('Anna ti invita');
  assert.deepEqual((await anna.ok(200, 'GET', '/calendar/occurrences?from=2027-01-14&to=2027-01-14&tz=Europe/Rome')).items[0].guests.map((one: any) => one.status), ['accepted']);
  // Con uno schermo stretto l'invito sta sopra l'agenda, e nelle altre viste è una riga.
  await make('Un altro', when(15, '9:00'), { guest_ids: [marco.id] });
  await shows('Anna ti invita');
  t.after(() => page.resize(false));
  page.resize(true);
  await pause();
  assert.ok(document.querySelector('.cal-strip .event-invites')!.textContent.includes('Anna ti invita'));
});
