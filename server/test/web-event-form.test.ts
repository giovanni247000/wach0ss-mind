import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { check, control, dialog, fill, key, page, pause, press, read, set, until, type Element } from './web-dom.ts';
import { HOUR, START, at, block, detail, form, last, make, offline, openBoard, opened, refused, studio, type Board } from './web-event-board.ts';
import { byId, expected, network, shows, text, toast, writes } from './web-real.ts';

// Il modulo di un appuntamento: ciò che parte è proprio ciò che si è scritto, e ciò che si è scritto non si perde. Il server è vero.

const { document, window, location, history } = page;
const DAY = 24 * HOUR;
const value = (label: string): string => control(label, form()!).value;
/** Ciò che si è mandato, senza le letture. */
const sent = () => writes().map((call) => call.body);
const closed = () => until('il modulo si chiude', () => !form());
/** Apre il modulo per modificare una data; `done` si risolve quando si chiude. */
async function change(board: Board, event: any): Promise<{ done: Promise<void> }> {
  writes();
  const done = board.changes.edit(event);
  await opened();
  check();
  return { done };
}
/** Le voci di un menu dal suo pulsante. */
async function choose(button: string, entry: string): Promise<void> {
  press(button, form()!);
  await until('il menu', () => document.querySelector('.popup'));
  press(entry, document.querySelector('.popup')!);
  await until('il menu si chiude', () => !document.querySelector('.popup'));
  await pause(260); // per un momento premere di nuovo il suo pulsante non lo riapre
}
/** Le chiavi contro i doppioni delle scritture, in ordine. */
function keysOf(t: TestContext): string[] {
  const keys: string[] = [];
  const request = globalThis.fetch;
  globalThis.fetch = (path, options) => {
    const given = new Headers(options?.headers).get('Idempotency-Key');
    if (given) keys.push(given);
    return request(path, options);
  };
  t.after(() => void (globalThis.fetch = request));
  return keys;
}

test('uno nuovo: senza titolo non parte, e parte proprio ciò che si è scritto', async (t) => {
  const { nass, anna, marco, shared } = await studio(t);
  const site = nass.klass('calendar', 'Cantiere', { [anna.id]: 'va**', [marco.id]: 'vaoo' });
  const board = await openBoard(t, nass, marco);
  const done = board.changes.create({ start: START, end: START + HOUR });
  await opened();
  check();
  assert.equal(document.activeElement, control('Titolo'), 'si comincia dal titolo');
  assert.ok(control('Studio').checked, 'la prima classe');
  assert.ok(text().includes('Lo vedono gli altri.') && text().includes('Dura 1 h') && text().includes('Invitati Nessuno'));
  press('Aggiungi');
  await shows('Scrivi un titolo.');
  assert.equal(document.activeElement, control('Titolo'));
  assert.deepEqual(writes(), []);

  fill('Titolo', '  Sopralluogo ');
  assert.ok(!text().includes('Scrivi un titolo.'), 'scrivendo il rimprovero sparisce');
  fill('Luogo o collegamento', 'Via Nassa 3');
  fill('Note', 'Portare i disegni\n');
  fill('Cantiere');
  fill('Ora di inizio', '10:30');
  assert.equal(value('Ora di fine'), '11:30', 'la fine segue');
  await choose('Aggiungi promemoria', '30 minuti prima');
  press('Togli: 15 minuti prima');
  set(byId(`c-invitato-${anna.id}`), true);
  assert.ok(text().includes('Invitati 1 persona') && text().includes('L\'invito arriva quando la loro app si aggiorna: se è chiusa, anche ore dopo.'));
  check();
  press('Aggiungi');
  await done;
  assert.deepEqual(sent(), [{
    title: 'Sopralluogo', class_id: site, location: 'Via Nassa 3', notes: 'Portare i disegni', all_day: false, start: START + 1.5 * HOUR, end: START + 2.5 * HOUR, tz: 'Europe/Zurich', reminders: [30], guest_ids: [anna.id],
  }]);
  assert.equal(last(board).effect.kind, 'add');
  assert.equal(last(board).end, 'accettato');
  assert.deepEqual(board.visits, [['2027-02-09', 630]]);
  assert.equal(board.prefs.get('calendar.class'), site);

  // La volta dopo la classe è l'ultima usata; se i filtri lo nascondono lo si dice.
  board.hides = true;
  const again = board.changes.create({ start: at('2027-02-10T00:00:00+01:00'), end: at('2027-02-12T00:00:00+01:00'), all_day: true });
  await opened();
  assert.ok(control('Cantiere').checked && control('Tutto il giorno').checked);
  assert.ok(text().includes('Dura 2 giorni') && !text().includes('fuso orario'));
  fill('Titolo', 'Fiera');
  press('Aggiungi');
  await again;
  const [body] = sent();
  assert.deepEqual([body.all_day, body.start_date, body.end_date, body.reminders, 'start' in body], [true, '2027-02-10', '2027-02-11', [], false]);
  await toast('Aggiunto, ma i filtri attivi lo nascondono');
  void shared;
});

test('chi non ha una classe in cui aggiungere lo sa subito; una classe tolta mentre si scrive non porta via il resto', async (t) => {
  const { nass, anna, marco, shared } = await studio(t);
  const luca = nass.user('luca');
  nass.klass('calendar', 'Vetrina', { [luca.id]: 'v--' });
  const none = await openBoard(t, nass, luca);
  await none.changes.create();
  assert.ok(!form());
  await toast('Chi amministra il server non ti ha ancora dato una classe in cui aggiungere');

  const other = nass.klass('calendar', 'Cantiere', { [marco.id]: 'vaoo' });
  const board = await openBoard(t, nass, marco);
  const done = board.changes.create({ start: START, end: START + HOUR });
  await opened();
  fill('Titolo', 'Rilievo');
  await anna.ok(200, 'PATCH', `/admin/classes/${shared}/grants/${marco.id}`, { add: false }).catch(() => nass.grant(marco.id, shared, 'v-'));
  await board.rights();
  assert.ok(!read(form()!).includes('Studio') && read(form()!).includes('Cantiere'));
  assert.equal(value('Titolo'), 'Rilievo');
  press('Aggiungi');
  await shows('Scegli una classe per continuare.');
  assert.deepEqual(writes(), []);
  fill('Cantiere');
  press('Aggiungi');
  await done;
  assert.equal(sent()[0].class_id, other);
});

test('l\'inizio porta con sé la fine, e una fine prima dell\'inizio non passa', async (t) => {
  const { nass, marco, shared } = await studio(t);
  const board = await openBoard(t, nass, marco);
  const event = await make(marco, shared, { end: START + 1.5 * HOUR });
  const { done } = await change(board, event);
  // Scrivendo "18:30" una cifra alla volta il campo passa da altre ore: conta solo l'ultima.
  const start = control('Ora di inizio');
  for (const text of ['01:00', '18:00', '18:03', '18:30']) set(start, text);
  assert.equal(value('Ora di fine'), '20:00');
  // Un anno a metà non sposta niente.
  const day = control('Giorno di inizio');
  for (const text of ['0002-02-09', '0020-02-09', '', '2027-02-12']) set(day, text);
  assert.deepEqual([value('Giorno di fine'), value('Ora di fine')], ['2027-02-12', '20:00']);
  assert.ok(text().includes('venerdì') && text().includes('Dura 1 h 30 min'));
  // Lo stesso per la fine: passando dalle 2 non resta attaccata al giorno dopo.
  for (const text of ['02:00', '20:00', '21:00']) set(control('Ora di fine'), text);
  assert.deepEqual([value('Giorno di fine'), value('Ora di fine')], ['2027-02-12', '21:00']);
  fill('Ora di fine', '02:15');
  assert.equal(value('Giorno di fine'), '2027-02-13', 'dalle 18:30 alle 2:15 è la notte');
  assert.ok(text().includes('Dura 7 h 45 min'));
  fill('Giorno di fine', '2027-02-01');
  control('Titolo').focus();
  await shows('La fine non può venire prima dell\'inizio.');
  assert.equal(value('Giorno di fine'), '2027-02-13', 'resta quella di prima');
  press('Salva');
  await done;
  assert.deepEqual(sent(), [{ start: at('2027-02-12T18:30:00+01:00'), end: at('2027-02-13T02:15:00+01:00'), scope: 'all', rev: event.rev }]);
  assert.equal(last(board).effect.event.start, at('2027-02-12T18:30:00+01:00'));
});

test('da New York un appuntamento di Roma si scrive con l\'ora di Roma, e il fuso non parte', async (t) => {
  const { nass, marco, shared } = await studio(t);
  const board = await openBoard(t, nass, marco, { tz: 'America/New_York' });
  const event = await make(marco, shared, { tz: 'Europe/Rome', start: at('2027-02-09T02:00:00+01:00'), end: at('2027-02-09T03:00:00+01:00') });
  const { done } = await change(board, event);
  assert.deepEqual([value('Ora di inizio'), value('Ora di fine')], ['02:00', '03:00']);
  assert.ok(text().includes('Ora di Roma, GMT+1') && text().includes('Da te: lun 8 feb, 20:00–21:00'), text());
  fill('Ora di inizio', '15:00');
  assert.ok(text().includes('Dura 1 h. Da te: 9:00–10:00'));
  press('Salva');
  await done;
  assert.deepEqual(sent(), [{ start: at('2027-02-09T15:00:00+01:00'), end: at('2027-02-09T16:00:00+01:00'), scope: 'all', rev: event.rev }]);
});

test('il fuso si cerca per città; cambiandolo l\'ora scritta resta', async (t) => {
  const { nass, marco, shared } = await studio(t);
  const board = await openBoard(t, nass, marco);
  const event = await make(marco, shared);
  const { done } = await change(board, event);
  press('Scegli un altro fuso orario');
  const zones = await until('i fusi', () => (dialog()?.querySelector('h2')?.textContent === 'Fuso orario' ? dialog()! : null));
  check();
  const rows = () => zones.all('button').filter((row) => row.visible && row.getAttribute('aria-current') !== null || (row.visible && row.className.includes('event-zone')));
  assert.match(read(rows()[0]!), /Zurigo.*dove sei/);
  fill('Città', 'niente così');
  await shows('Nessuna città con questo nome.');
  fill('Città', 'toky');
  await until('una città', () => rows().length === 1);
  assert.match(read(rows()[0]!), /Tokyo.*GMT\+9/s);
  key('ArrowDown');
  assert.equal(document.activeElement, rows()[0]);
  document.activeElement.click();
  await shows('Ora di Tokyo, GMT+9');
  assert.equal(value('Ora di inizio'), '09:00');
  assert.ok(text().includes('Da te: 1:00–2:00'));
  press('Salva');
  await done;
  assert.deepEqual(sent(), [{ start: at('2027-02-09T09:00:00+09:00'), end: at('2027-02-09T10:00:00+09:00'), tz: 'Asia/Tokyo', scope: 'all', rev: event.rev }]);
});

test('tolto "Tutto il giorno" partono anche i promemoria; messo e tolto, niente', async (t) => {
  const { nass, marco, shared } = await studio(t);
  const board = await openBoard(t, nass, marco);
  const event = await make(marco, shared, { all_day: true, start: undefined, end: undefined, start_date: '2027-02-09', end_date: '2027-02-10', reminders: [-540] });
  const { done: first } = await change(board, event);
  assert.ok(text().includes('Il giorno stesso alle 9:00') || text().includes('alle 9'), text());
  fill('Tutto il giorno', false);
  assert.deepEqual([value('Giorno di inizio'), value('Ora di inizio'), value('Giorno di fine'), value('Ora di fine')], ['2027-02-09', '09:00', '2027-02-10', '10:00']);
  fill('Tutto il giorno', true);
  press('Salva');
  await first;
  assert.deepEqual(sent(), [], 'non è cambiato niente: non parte niente');
  const { done: second } = await change(board, event);
  fill('Tutto il giorno', false);
  press('Salva');
  await second;
  assert.deepEqual(sent(), [{ all_day: false, start: START, end: at('2027-02-10T10:00:00+01:00'), reminders: [15], scope: 'all', rev: event.rev }]);
});

test('la ripetizione: quelle pronte, quella personalizzata, e quando finisce', async (t) => {
  const { nass, marco } = await studio(t);
  const board = await openBoard(t, nass, marco);
  const rule = async (compose: () => void | Promise<void>) => {
    const done = board.changes.create({ start: START, end: START + HOUR });
    await opened();
    fill('Titolo', 'Serie');
    await compose();
    check();
    press('Aggiungi');
    await done;
    return sent()[0].recurrence;
  };
  const reloads = board.reloads;
  assert.deepEqual(await rule(() => {
    fill('Si ripete', 'Ogni due settimane');
    assert.ok(text().includes('Ogni due settimane di martedì'));
  }), { freq: 'weekly', interval: 2, weekdays: ['tu'] });
  assert.equal(board.reloads, reloads + 1, 'una serie compare rileggendo');
  assert.equal(board.shown.length, 0);
  assert.deepEqual(await rule(() => {
    fill('Si ripete', 'Personalizzata');
    fill('Ogni quanto', '3');
    fill('lunedì', true);
    fill('martedì', false);
    fill('lunedì', false);
    assert.ok(control('lunedì').checked, 'almeno un giorno resta');
    assert.ok(text().includes('La prima data sarà lunedì 15 febbraio.'), text());
    fill('giovedì', true);
    fill('Finisce', 'Dopo');
    fill('Quante volte', '6');
  }), { freq: 'weekly', interval: 3, weekdays: ['mo', 'th'], count: 6 });
  assert.deepEqual(await rule(async () => {
    fill('Si ripete', 'Personalizzata');
    fill('Ogni quanto', '0');
    fill('Ogni quanto', '');
    control('Titolo').focus();
    assert.equal(value('Ogni quanto'), '1', 'uscendo torna a dire ciò che vale');
    fill('Frequenza', 'mese');
    assert.ok(text().includes('Il 9 di ogni mese') && text().includes('Il secondo martedì di ogni mese') && !text().includes('L\'ultimo martedì'));
    fill('Il secondo martedì di ogni mese');
    fill('Finisce', 'Il giorno');
    assert.equal(value('Ultimo giorno'), '2028-02-09', 'un anno dopo');
    fill('Ultimo giorno', '2027-01-31');
    press('Aggiungi');
    await shows('L\'ultimo giorno viene prima dell\'inizio.');
    assert.equal(document.activeElement, control('Ultimo giorno'));
    assert.deepEqual(writes(), []);
    fill('Ultimo giorno', '2027-12-31');
  }), { freq: 'monthly', interval: 1, month_mode: 'nth_weekday', until: '2027-12-31' });
});

test('di una data spostata da sola si cambia il titolo, e la serie resta "di martedì"', async (t) => {
  const { nass, marco, shared } = await studio(t);
  const board = await openBoard(t, nass, marco);
  const series = await make(marco, shared, { title: 'Serie', recurrence: { freq: 'weekly', interval: 1, weekdays: ['tu'] } });
  await marco.ok(200, 'PATCH', `/calendar/events/${series.id}`, { start: START + DAY, end: START + DAY + HOUR, scope: 'one', occurrence: series.occurrence, rev: series.rev });
  const moved = await board.read(series.id, series.occurrence);
  const { done } = await change(board, moved);
  assert.equal(value('Giorno di inizio'), '2027-02-10');
  assert.ok(text().includes('Ogni settimana di martedì') && !text().includes('La prima data sarà'));
  fill('Titolo', 'Solo oggi');
  press('Salva');
  await shows('A quali date vuoi applicare le modifiche?');
  assert.deepEqual(dialog()!.all('button').map((button) => button.textContent), ['Solo questo', 'Questo e i successivi', 'Tutti', 'Annulla']);
  assert.ok(!text().includes('valgono per tutta la serie'));
  check();
  press('Solo questo');
  await done;
  assert.deepEqual(sent(), [{ title: 'Solo oggi', scope: 'one', occurrence: '2027-02-09T09:00', rev: moved.rev }]);
  assert.equal((await board.read(series.id, '2027-02-16T09:00')).title, 'Serie');
});

test('classe, invitati e ripetizione valgono per tutta la serie; il dettaglio segue la data anche se cambia nome', async (t) => {
  const { nass, anna, marco, shared } = await studio(t);
  const board = await openBoard(t, nass, marco);
  const series = await make(marco, shared, { title: 'Serie', recurrence: { freq: 'weekly', interval: 1, weekdays: ['tu'] } });
  const second = await board.read(series.id, '2027-02-16T09:00');
  board.look(second, await block());
  await until('il dettaglio', detail);
  press('Modifica', detail()!);
  await opened();
  writes();
  set(byId(`c-invitato-${anna.id}`), true);
  press('Salva');
  await shows('Classe, invitati e ripetizione valgono per tutta la serie: non si possono cambiare in una data sola.');
  assert.deepEqual(dialog()!.all('button').map((button) => button.textContent), ['Questo e i successivi', 'Tutti', 'Annulla']);
  press('Annulla', dialog()!);
  await until('si torna al modulo', () => dialog() === form());
  assert.deepEqual(writes(), []);
  assert.ok(byId(`c-invitato-${anna.id}`).checked, 'ciò che si era scelto resta');
  press('Salva');
  await shows('Questo e i successivi');
  press('Questo e i successivi');
  await closed();
  assert.deepEqual(sent(), [{ guest_ids: [anna.id], scope: 'following', occurrence: '2027-02-16T09:00', rev: series.rev }]);
  await until('l\'indirizzo ha il nome nuovo', () => board.open && board.open.id !== series.id);
  assert.ok(detail()!.textContent.includes('Anna'), 'resta aperto, con la data di adesso');

  // Con una ripetizione nuova quella data può non esserci più.
  press('Modifica', detail()!);
  await opened();
  fill('Si ripete', 'Personalizzata');
  fill('venerdì', true);
  fill('martedì', false);
  press('Salva');
  await shows('Tutti');
  press('Tutti');
  await closed();
  await toast('Salvato: con la nuova ripetizione questa data non c\'è più');
  await until('il dettaglio se ne va', () => !detail());
  assert.equal(board.open, null);
});

test('due schede sulla stessa data: la seconda ritrova le sue modifiche sulla versione nuova, e salva', async (t) => {
  const { nass, anna, marco, shared } = await studio(t);
  const board = await openBoard(t, nass, marco);
  const keys = keysOf(t);
  const event = await make(marco, shared, { location: 'Lugano' });
  const { done } = await change(board, event);
  fill('Titolo', 'Il mio titolo');
  fill('Ora di inizio', '11:00');
  const other = await anna.ok(200, 'PATCH', `/calendar/events/${event.id}`, { title: 'Il titolo di Anna', location: 'Bellinzona', reminders: [60], scope: 'all', rev: event.rev });
  expected.add('PATCH /calendar/events/… 409');
  const reloads = board.reloads;
  press('Salva');
  await shows('Ora vedi la sua versione con sopra le tue modifiche. Controlla e salva di nuovo.');
  assert.equal(document.activeElement.className, 'event-warning', 'chi non vede lo schermo lo sente subito');
  check();
  assert.ok(board.reloads > reloads);
  assert.deepEqual([value('Titolo'), value('Luogo o collegamento'), value('Ora di inizio')], ['Il mio titolo', 'Bellinzona', '11:00']);
  assert.ok(text().includes('1 ora prima'));
  writes();
  press('Salva');
  await done;
  assert.deepEqual(sent(), [{ title: 'Il mio titolo', start: START + 2 * HOUR, end: START + 3 * HOUR, scope: 'all', rev: other.events[0].rev }]);
  const now = await board.read(event.id);
  assert.deepEqual([now.title, now.location, now.start, now.reminders], ['Il mio titolo', 'Bellinzona', START + 2 * HOUR, [60]]);
  assert.equal(new Set(keys).size, 2, 'un altro contenuto, un\'altra chiave');
});

test('la serie cambia mentre se ne modifica una data: si ritrova la data, o la più vicina, e ciò che si è scritto resta', async (t) => {
  const { nass, anna, marco, shared } = await studio(t);
  const board = await openBoard(t, nass, marco);
  const weekly = { recurrence: { freq: 'weekly', interval: 1, by_weekday: [2] } };
  const first = await make(marco, shared, weekly);
  const second = await board.read(first.id, '2027-02-16T09:00');
  expected.add('PATCH /calendar/events/… 409').add('GET /calendar/events/…/occurrence?key=2027-02-16T09%3A00 404').add('GET /calendar/events/…/occurrence?key=2027-02-16T14%3A00 404');

  // Tutta la serie passa alle 14: la data è la stessa, con un altro nome.
  const { done } = await change(board, second);
  fill('Titolo', 'Portare le chiavi');
  const moved = await anna.ok(200, 'PATCH', `/calendar/events/${first.id}`, { start: second.start + 5 * HOUR, end: second.end + 5 * HOUR, scope: 'all', occurrence: second.occurrence, rev: second.rev });
  press('Salva');
  await shows('Solo questo');
  press('Solo questo');
  await shows('Ora vedi la sua versione con sopra le tue modifiche. Controlla e salva di nuovo.');
  check();
  assert.deepEqual([value('Titolo'), value('Ora di inizio')], ['Portare le chiavi', '14:00']);
  writes();
  press('Salva');
  await shows('Solo questo');
  press('Solo questo');
  await done;
  assert.deepEqual(sent(), [{ title: 'Portare le chiavi', scope: 'one', occurrence: '2027-02-16T14:00', rev: moved.events[0].rev }]);

  // Tolta proprio quella data: si vede la più vicina, e si dice che non è la stessa.
  const third = await board.read(first.id, '2027-02-23T14:00');
  const { done: later } = await change(board, third);
  fill('Titolo', 'Chiamare il geometra');
  expected.add('GET /calendar/events/…/occurrence?key=2027-02-23T14%3A00 404');
  await anna.ok(204, 'DELETE', `/calendar/events/${first.id}?scope=one&occurrence=2027-02-23T14:00`);
  press('Salva');
  await shows('Solo questo');
  press('Solo questo');
  await shows('La data che avevi aperto non c\'è più. Ora vedi la più vicina, con sopra le tue modifiche: controlla il giorno e salva di nuovo.');
  assert.equal(value('Titolo'), 'Chiamare il geometra');
  press('Annulla');
  await shows('Scartare le modifiche?');
  press('Scarta le modifiche');
  await later;
  assert.equal((await board.read(first.id, '2027-03-02T14:00')).title, 'Sopralluogo', 'finché non si salva non cambia niente');

  // Eliminata tutta la serie, invece, non c'è più niente da ritrovare.
  const last = await board.read(first.id, '2027-03-02T14:00');
  const { done: gone } = await change(board, last);
  fill('Titolo', 'Troppo tardi');
  expected.add('PATCH /calendar/events/… 404');
  await anna.ok(204, 'DELETE', `/calendar/events/${first.id}?scope=all`);
  press('Salva');
  await shows('Solo questo');
  press('Solo questo');
  await shows('Questo appuntamento non c\'è più');
  press('Chiudi');
  await gone;
});

test('la serie cambia in altri modi: il giorno è quello giusto, e gli orari scritti vanno con la data che si vede', async (t) => {
  const { nass, anna, marco, shared } = await studio(t);
  const board = await openBoard(t, nass, marco);
  const weekly = { recurrence: { freq: 'weekly', interval: 1 } };
  expected.add('PATCH /calendar/events/… 409').add('GET /calendar/events/…/occurrence?key=2027-02-16T09%3A00 404').add('GET /calendar/events/…/occurrence?key=2027-02-23T09%3A00 404');
  /** Si apre una data e la si cambia; intanto Anna fa altro, e salvando ci si accorge. Rende ciò che si legge, e come va a finire. */
  const clash = async (date: any, write: () => void, meanwhile: () => Promise<unknown>) => {
    const { done } = await change(board, date);
    write();
    await meanwhile();
    press('Salva');
    if (date.occurrence) {
      await shows('Solo questo');
      press('Solo questo');
    }
    await until('l\'avviso', () => !form()!.querySelector('.event-warning')!.hidden);
    check();
    writes();
    const seen = [value('Giorno di inizio'), value('Ora di inizio'), form()!.querySelector('.event-warning strong')!.textContent];
    return { seen, done };
  };
  const drop = async (done: Promise<void>) => {
    press('Annulla');
    await shows('Scartare le modifiche?');
    press('Scarta le modifiche');
    await done;
  };
  const [title, other, elsewhere] = [() => fill('Titolo', 'Portare le chiavi'), 'Intanto qualcuno lo ha modificato', 'Intanto qualcuno ha cambiato la serie'];

  // Tolta la data di cui si era cambiata l'ora: l'ora vale per quella che si vede, e «Tutti» non sposta la serie di una settimana.
  const first = await make(marco, shared, weekly);
  const third = await board.read(first.id, '2027-02-23T09:00');
  const one = await clash(third, () => fill('Ora di inizio', '10:30'), () => anna.ok(204, 'DELETE', `/calendar/events/${first.id}?scope=one&occurrence=2027-02-23T09:00`));
  assert.deepEqual(one.seen, ['2027-02-16', '10:30', elsewhere]);
  press('Salva');
  await shows('Tutti');
  press('Tutti');
  await one.done;
  const { items } = await marco.ok(200, 'GET', '/calendar/occurrences?from=2027-02-08&to=2027-03-10&tz=Europe/Zurich');
  assert.deepEqual(items.map(({ occurrence }: any) => occurrence), ['2027-02-09T10:30', '2027-02-16T10:30', '2027-03-02T10:30', '2027-03-09T10:30']);

  // Ogni giorno alle 9, e passa alle 22: è ancora la data dello stesso giorno, anche se quella del giorno prima è più vicina di ore.
  const daily = await make(marco, shared, { recurrence: { freq: 'daily', interval: 1 } });
  const date = await board.read(daily.id, '2027-02-16T09:00');
  const two = await clash(date, title, () => anna.ok(200, 'PATCH', `/calendar/events/${daily.id}`, { start: date.start + 13 * HOUR, end: date.end + 13 * HOUR, scope: 'all', occurrence: date.occurrence, rev: date.rev }));
  assert.deepEqual(two.seen, ['2027-02-16', '22:00', other]);
  await drop(two.done);

  // Non si ripete più, e ne resta un'altra.
  const ended = await make(marco, shared, weekly);
  const kept = await board.read(ended.id, '2027-03-09T09:00');
  const three = await clash(await board.read(ended.id, '2027-02-16T09:00'), title, () => anna.ok(200, 'PATCH', `/calendar/events/${ended.id}`, { recurrence: null, scope: 'all', occurrence: kept.occurrence, rev: kept.rev }));
  assert.deepEqual(three.seen, ['2027-03-09', '09:00', elsewhere]);
  await drop(three.done);

  // Uno solo, già passato, che adesso si ripete: si resta sul suo giorno.
  const past = await make(marco, shared, { start: at('2027-01-05T09:00:00+01:00'), end: at('2027-01-05T10:00:00+01:00') });
  const four = await clash(past, title, () => anna.ok(200, 'PATCH', `/calendar/events/${past.id}`, { ...weekly, scope: 'all', rev: past.rev }));
  assert.deepEqual(four.seen, ['2027-01-05', '09:00', other]);
  await drop(four.done);
});

test('ciò che si è scritto non si perde per un tasto o un gesto: si chiede sempre', async (t) => {
  const { nass, marco } = await studio(t);
  const board = await openBoard(t, nass, marco);
  const done = board.changes.create({ start: START, end: START + HOUR });
  await opened();
  fill('Titolo', 'Da non perdere');
  const asked = () => shows('Scartare questo appuntamento?');
  const kept = async () => {
    await asked();
    assert.equal(document.activeElement.textContent, 'Continua a scrivere');
    check();
    press('Continua a scrivere');
    await until('si torna al modulo', () => dialog() === form());
    assert.equal(value('Titolo'), 'Da non perdere');
  };
  assert.equal(key('Escape'), false, 'il tasto non arriva al browser');
  key('Escape');
  await kept();
  press('Annulla', form()!);
  await kept();
  form()!.fire('cancel');
  await kept();
  // Un collegamento: la pagina resta qui finché non si risponde.
  const address = location.hash;
  location.hash = '#/file';
  await kept();
  assert.equal(location.hash, address);
  assert.equal(window.fire('beforeunload'), false, 'chiudendo la scheda chiede il browser');
  location.hash = '#/file';
  await asked();
  press('Scarta l\'appuntamento');
  await done;
  assert.equal(location.hash, '#/file', 'e poi si va');
  assert.ok(!form());
  assert.deepEqual(writes(), []);
  assert.equal(window.fire('beforeunload'), true);
});

test('"indietro" chiude ciò che sta sopra, poi chiede, e alla fine la storia del browser è quella di prima', async (t) => {
  const { nass, marco, shared } = await studio(t);
  const board = await openBoard(t, nass, marco);
  const event = await make(marco, shared);
  location.hash = '#/profilo?evento=1';
  await pause();
  const past = (): number => history.past.length;
  const [address, before] = [location.hash, past()];
  const { done } = await change(board, event);
  press('Scegli un altro fuso orario');
  await shows('Ora dell');
  history.back();
  await until('si chiudono solo i fusi', () => dialog() === form());
  fill('Titolo', 'Da non perdere');
  for (let i = 0; i < 2; i++) {
    history.back();
    await shows('Scartare le modifiche?');
    press('Continua a scrivere');
    await until('si torna al modulo', () => dialog() === form());
  }
  // Mentre si chiede, "indietro" risponde di no: non si finisce alla pagina di prima.
  history.back();
  await shows('Scartare le modifiche?');
  history.back();
  await until('si torna al modulo', () => dialog() === form());
  assert.deepEqual([value('Titolo'), location.hash], ['Da non perdere', address]);
  // Anche dopo aver rifiutato un collegamento.
  location.hash = '#/file';
  await shows('Scartare le modifiche?');
  press('Continua a scrivere');
  await until('si torna al modulo', () => dialog() === form());
  press('Salva');
  await done;
  assert.equal(past(), before, 'chi viene dopo trova la storia com\'era');
  assert.equal(location.hash, address);
  // I passi tolti restano davanti: "avanti" non porta su uno di loro.
  history.forward();
  await until('si torna da soli', () => past() === before && !history.state?.steps);
  // Se non è cambiato niente si chiude e basta: la pagina resta. Lo stesso scartando, anche dopo averci ripensato.
  const { done: again } = await change(board, await board.read(event.id));
  history.back();
  await again;
  assert.deepEqual([past(), location.hash, form()], [before, address, null]);
  const { done: thrown } = await change(board, await board.read(event.id));
  fill('Titolo', 'Da buttare');
  for (const name of ['Continua a scrivere', 'Scarta le modifiche']) {
    history.back();
    await shows('Scartare le modifiche?');
    press(name);
    await until('la domanda si chiude', () => !document.querySelector('.event-question'));
  }
  await thrown;
  assert.deepEqual([past(), location.hash, form()], [before, address, null]);
  // La pagina sotto può correggere il suo indirizzo: chiudendo il modulo resta quello nuovo.
  const { done: moved } = await change(board, await board.read(event.id));
  history.replaceState(null, '', '#/profilo?evento=2');
  press('Annulla', form()!);
  await moved;
  assert.deepEqual([past(), location.hash], [before, '#/profilo?evento=2']);
  // Due volte di fila: prima il modulo, poi la pagina.
  const { done: last } = await change(board, await board.read(event.id));
  history.back();
  history.back();
  await last;
  await until('si torna alla pagina di prima', () => location.hash === '#/profilo');
  assert.deepEqual([past(), form()], [before - 1, null]);
});

test('se non è cambiato niente si chiude senza chiedere', async (t) => {
  const { nass, marco, shared } = await studio(t);
  const board = await openBoard(t, nass, marco);
  const event = await make(marco, shared);
  for (const leave of [() => key('Escape'), () => press('Annulla', form()!), () => press('Salva'), () => form()!.fire('cancel') && form()!.close()]) {
    const { done } = await change(board, event);
    fill('Titolo', 'Altro');
    fill('Titolo', 'Sopralluogo');
    leave();
    await done;
    await closed();
    assert.deepEqual(writes(), []);
  }
  const { done } = await change(board, event);
  fill('Titolo', 'Altro');
  key('Escape');
  await shows('Scartare le modifiche?');
  press('Scarta le modifiche');
  await done;
  assert.equal((await board.read(event.id)).title, 'Sopralluogo');
});

test('se il server non risponde il modulo resta, e riprovando non nascono doppioni', async (t) => {
  const { nass, marco } = await studio(t);
  const board = await openBoard(t, nass, marco);
  const keys = keysOf(t);
  const done = board.changes.create({ start: START, end: START + HOUR });
  await opened();
  fill('Titolo', 'Rilievo');
  // La richiesta arriva, la risposta si perde.
  network.intercept = async (method, path, options) => {
    if (method !== 'POST') return undefined;
    network.intercept = null;
    await fetch(`${nass.base}/api/v1${path}`, options);
    return offline();
  };
  press('Aggiungi');
  assert.ok(form()!.querySelector('fieldset')!.disabled, 'mentre si salva i campi sono fermi');
  assert.equal(document.activeElement.textContent, 'Aggiungi', 'il fuoco non cade nel vuoto');
  await shows('Non è stato salvato.');
  assert.ok(!form()!.querySelector('fieldset')!.disabled);
  assert.equal(document.activeElement, control('Titolo'), 'e torna dov\'era');
  assert.equal(value('Titolo'), 'Rilievo');
  check();
  press('Aggiungi');
  await done;
  assert.equal(new Set(keys).size, 1, 'lo stesso tentativo, la stessa chiave');
  const { items } = await marco.ok(200, 'GET', '/calendar/occurrences?from=2027-02-09&to=2027-02-09&tz=Europe/Zurich');
  assert.equal(items.length, 1);
});

test('"Annulla" mentre si salva smette di aspettare; se poi era partito, lo dice', async (t) => {
  const { nass, marco } = await studio(t);
  const board = await openBoard(t, nass, marco);
  const done = board.changes.create({ start: START, end: START + HOUR });
  await opened();
  fill('Titolo', 'Lento');
  let release = () => {};
  network.intercept = (method) => (method === 'POST' ? new Promise((resolve) => (release = () => resolve(undefined))) : undefined);
  press('Aggiungi');
  await pause();
  press('Annulla', form()!);
  await done;
  await closed();
  const reloads = board.reloads;
  release();
  await toast('L\'appuntamento era già partito: è stato aggiunto');
  assert.ok(board.reloads > reloads);
  // Se invece il server rifiuta non c'è niente da dire: si era già rinunciato.
  const event = (await marco.ok(200, 'GET', '/calendar/occurrences?from=2027-02-09&to=2027-02-09&tz=Europe/Zurich')).items[0];
  const { done: again } = await change(board, event);
  fill('Titolo', 'Altro');
  network.intercept = (method) => (method === 'PATCH' ? new Promise((resolve) => (release = () => resolve(undefined))) : undefined);
  press('Salva');
  await pause();
  press('Annulla', form()!);
  await again;
  await marco.ok(204, 'DELETE', `/calendar/events/${event.id}`);
  expected.add('PATCH /calendar/events/… 404');
  release();
  await pause(40);
  assert.equal(dialog(), null);
});

test('i rifiuti del server stanno accanto al campo di cui parlano, o in fondo al modulo', async (t) => {
  const { nass, marco, shared } = await studio(t);
  const board = await openBoard(t, nass, marco);
  const event = await make(marco, shared);
  const { done } = await change(board, event);
  fill('Titolo', 'x'.repeat(302));
  assert.ok(text().includes('Il titolo è troppo lungo: togli 2 caratteri.'));
  press('Salva');
  await pause();
  assert.deepEqual(writes(), []);
  fill('Titolo', 'Corto');
  // Quanto può durare lo sa il server: la pagina non rifà i suoi conti.
  fill('Si ripete', 'Ogni anno');
  fill('Giorno di fine', '2029-02-09');
  expected.add('PATCH /calendar/events/… 422');
  press('Salva');
  await shows('Un appuntamento che si ripete può durare al massimo un anno.');
  assert.ok(form()!.querySelector('.event-times')!.textContent.includes('al massimo un anno'), 'vicino agli orari');
  assert.equal(document.activeElement, control('Giorno di fine'));
  control('Titolo').focus();
  assert.ok(text().includes('al massimo un anno'), 'resta finché non si cambia un orario');
  assert.equal(value('Titolo'), 'Corto');
  check();
  fill('Si ripete', 'Mai');
  fill('Giorno di fine', '2027-02-09');
  network.intercept = (method) => (method === 'PATCH' ? refused() : undefined);
  expected.add('PATCH /calendar/events/… 500');
  press('Salva');
  await shows('Non è stato salvato. Qualcosa è andato storto sul server.');
  network.intercept = null;
  // Intanto l'hanno eliminato.
  await marco.ok(204, 'DELETE', `/calendar/events/${event.id}`);
  expected.add('PATCH /calendar/events/… 404');
  press('Salva');
  await shows('È stato eliminato, oppure non è più condiviso con te.');
  assert.equal(document.activeElement.textContent, 'Chiudi');
  press('Chiudi', dialog()!);
  await done;
  assert.ok(!form());
});

test('chi può modificare ma non eliminare non cambia la classe; una riservata non si dà agli appuntamenti altrui', async (t) => {
  const { nass, anna, marco, shared } = await studio(t);
  const [fixed, mine] = [nass.klass('calendar', 'Cantiere', { [anna.id]: 'va**', [marco.id]: 'v-*-' }), nass.klass('calendar', 'Privato', { [marco.id]: 'vaoo' }, { scope: 'busy' })];
  const board = await openBoard(t, nass, marco);
  const { done: first } = await change(board, await board.read((await make(anna, fixed)).id));
  assert.ok(text().includes('Per cambiarla devi poter eliminare questo appuntamento.'));
  assert.equal(form()!.all('input').filter((input) => input.type === 'radio').length, 0);
  press('Annulla', form()!);
  await first;
  const { done: second } = await change(board, await board.read((await make(anna, shared)).id));
  assert.ok(!read(form()!).includes('Privato'), 'metterci l\'appuntamento di un\'altra persona vorrebbe dire nasconderglielo');
  press('Annulla', form()!);
  await second;
  const own = await make(marco, shared, { guest_ids: [anna.id] });
  const { done: third } = await change(board, own);
  fill('Privato');
  assert.ok(text().includes('Gli altri vedono solo “Occupato” e l\'orario.') && text().includes('Chi inviti vede tutto lo stesso.'));
  press('Salva');
  await third;
  assert.deepEqual(sent(), [{ class_id: mine, scope: 'all', rev: own.rev }]);
});

test('le persone: molte si cercano, chi è già invitato resta anche se è stato disattivato, e oltre 50 non si va', async (t) => {
  const { nass, anna, marco, shared } = await studio(t);
  const many = Array.from({ length: 52 }, (_, i) => nass.user(`persona${String(i).padStart(2, '0')}`));
  const event = await make(marco, shared, { guest_ids: [anna.id, many[0]!.id] });
  for (const { id } of [many[0]!, many[51]!]) await anna.ok(200, 'PATCH', `/admin/users/${id}`, { active: false });
  await anna.ok(200, 'PATCH', `/admin/users/${many[8]!.id}`, { display_name: 'Niccolò D\'Angelo' });
  const board = await openBoard(t, nass, marco);
  const now = await board.read(event.id);
  const { done } = await change(board, now);
  const rows = () => form()!.all('.event-guest').filter((row) => row.visible);
  assert.equal(rows().length, 52, 'tutti tranne chi organizza e chi è disattivato senza essere già invitato');
  assert.ok(rows()[0]!.textContent.includes('Anna') && rows()[1]!.textContent.includes('Persona00') && rows()[1]!.textContent.includes('Non ha ancora risposto'), 'prima chi è già invitato');
  fill('Nome', 'PERSONA07');
  assert.equal(key('Enter'), false, 'Invio cerca, e non manda il modulo');
  await until('una persona', () => rows().length === 1);
  assert.equal(rows()[0]!.querySelector('input')!.id, `c-invitato-${many[7]!.id}`);
  fill('Nome', 'niccolo dangelo');
  await until('si trova anche senza accenti', () => rows().length === 1 && rows()[0]!.textContent.includes('Niccolò'));
  fill('Nome', '');
  await until('di nuovo tutti', () => rows().length === 52);
  for (const { id } of many.slice(1, 49)) set(byId(`c-invitato-${id}`), true);
  assert.ok(text().includes('Invitati 50 persone') && text().includes('Si possono invitare al massimo 50 persone.'));
  assert.ok(byId(`c-invitato-${many[50]!.id}`).disabled && !byId(`c-invitato-${many[3]!.id}`).disabled);
  set(byId(`c-invitato-${many[3]!.id}`), false);
  assert.ok(!byId(`c-invitato-${many[50]!.id}`).disabled);
  press('Annulla', form()!);
  await shows('Scartare le modifiche?');
  press('Scarta le modifiche');
  await done;
});

test('i promemoria: al massimo cinque, e uno che da qui non si può mettere resta', async (t) => {
  const { nass, marco, shared } = await studio(t);
  const board = await openBoard(t, nass, marco);
  const event = await make(marco, shared, { reminders: [45] });
  const { done } = await change(board, event);
  assert.ok(text().includes('45 minuti prima') && text().includes('Suonano sul telefono'));
  for (const name of ['All\'inizio', '5 minuti prima', '1 ora prima', '1 giorno prima']) await choose('Aggiungi promemoria', name);
  assert.ok(!text().includes('Aggiungi promemoria'));
  await until('il fuoco non si perde', () => document.activeElement.getAttribute('aria-label') === 'Togli: All\'inizio');
  document.activeElement.click();
  assert.equal(document.activeElement, control('Aggiungi promemoria'));
  press('Salva');
  await done;
  assert.deepEqual(sent(), [{ reminders: [5, 45, 60, 1440], scope: 'all', rev: event.rev }]);
});

test('salvato ma non più condiviso con chi l\'ha salvato: lo si dice, e il dettaglio si chiude', async (t) => {
  const { nass, anna, marco, shared } = await studio(t);
  const board = await openBoard(t, nass, marco);
  const event = await make(anna, shared);
  board.look(await board.read(event.id), await block());
  await until('il dettaglio', detail);
  press('Modifica', detail()!);
  await opened();
  fill('Titolo', 'Cambiato');
  expected.add('GET /calendar/events/…/occurrence 404');
  network.intercept = (method) => void (method === 'GET' && nass.grant(marco.id, shared, '-'));
  press('Salva');
  await closed();
  await toast('Salvato, ma questo appuntamento non è più condiviso con te');
  await until('il dettaglio se ne va', () => !detail());
  assert.equal((await anna.ok(200, 'GET', `/calendar/events/${event.id}/occurrence`)).title, 'Cambiato');
});

test('salvato è salvato, anche se la rete cade un momento dopo', async (t) => {
  const { nass, marco, shared } = await studio(t);
  const board = await openBoard(t, nass, marco);
  const event = await make(marco, shared);
  const { done } = await change(board, event);
  fill('Titolo', 'Cambiato');
  network.intercept = (method) => (method === 'GET' ? offline() : undefined);
  press('Salva');
  await done;
  assert.deepEqual([last(board).effect.event.title, last(board).effect.event.start], ['Cambiato', START]);
  assert.ok(last(board).effect.event.rev > event.rev);
});

test('su un telefono, modificando, la tastiera non copre subito tutto', async (t) => {
  const { nass, marco, shared } = await studio(t);
  const board = await openBoard(t, nass, marco);
  page.resize(true);
  t.after(() => page.resize(false));
  const { done } = await change(board, await make(marco, shared));
  assert.ok((document.activeElement as Element).className.includes('event-form'));
  press('Annulla', form()!);
  await done;
});
