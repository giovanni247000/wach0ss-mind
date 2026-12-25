import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check, control, dialog, key, page, pause, press, read, until, type Element } from './web-dom.ts';
import { HOUR, START, at, block, detail, last, make, offline, openBoard, refused, studio } from './web-event-board.ts';
import { expected, network, shows, text, toast, writes } from './web-real.ts';

// Un appuntamento: guardarlo, spostarlo, eliminarlo, rispondere agli inviti. Il calendario intorno è quello di web-event-board.ts; il server è vero.

const { document } = page;

test('il dettaglio dice tutto di una data, con i collegamenti riconosciuti ma sicuri', async (t) => {
  const { nass, anna, marco, shared } = await studio(t);
  const event = await make(anna, shared, {
    title: 'Riunione <b>del</b> lunedì', start: at('2027-02-08T09:00:00+01:00'), end: at('2027-02-08T10:30:00+01:00'), tz: 'Asia/Tokyo', recurrence: { freq: 'weekly', interval: 2, weekdays: ['mo'], count: 10 },
    location: 'Sala https://meet.example.com/abc.', notes: 'Vedi (www.example.com/a_(b)), javascript:alert(1) e banca.it@example.org/x\nChiama +41 91 000 10 10, scrivi a studio@example.com.', reminders: [1440, 0], guest_ids: [marco.id],
  });
  const board = await openBoard(t, nass, marco);
  const here = await board.read(event.id);
  const anchor = await block();
  board.look(here, anchor);
  const panel = await until('il dettaglio', detail);
  assert.ok(panel.className.includes('event-panel'), 'su uno schermo largo sta accanto a ciò che si è premuto');
  for (const words of ['Riunione <b>del</b> lunedì', 'Studio', 'Lunedì 8 febbraio, 9:00–10:30', '1 h 30 min', '17:00–18:30, ora di Tokyo', 'Ogni due settimane di lunedì per 10 volte', 'La tua risposta', 'Vale per tutte le date.', 'All\'inizio', '1 giorno prima',
    'Anna', 'Organizza', 'Tu', 'Non hai ancora risposto', 'I promemoria suonano a chi organizza e a chi non ha rifiutato.', 'Condividi come testo', 'Segnala a chi amministra']) assert.ok(text().includes(words), `manca "${words}":\n${text()}`);
  assert.deepEqual(panel.all('a').map((link) => [link.textContent, link.href]), [
    ['Sala https://meet.example.com/abc.', 'https://meet.example.com/abc'], ['www.example.com/a_(b)', 'https://www.example.com/a_(b)'], ['+41 91 000 10 10', 'tel:+41910001010'], ['studio@example.com', 'mailto:studio@example.com'],
  ], 'si apre solo ciò che si legge');
  assert.ok(panel.all('a').filter((link) => link.href.startsWith('http')).every((link) => link.getAttribute('rel') === 'noopener noreferrer' && link.getAttribute('target') === '_blank'));
  check();
  press('Condividi come testo');
  await toast('Copiato');
  assert.equal(page.copied.at(-1), 'Riunione <b>del</b> lunedì\nLunedì 8 febbraio, 9:00–10:30\n(17:00–18:30, ora di Tokyo)\nOgni due settimane di lunedì per 10 volte\nSala https://meet.example.com/abc.\n\n'
    + 'Vedi (www.example.com/a_(b)), javascript:alert(1) e banca.it@example.org/x\nChiama +41 91 000 10 10, scrivi a studio@example.com.');
  key('Escape');
  await until('chiuso', () => !detail());
  assert.equal(board.open, null, 'l\'indirizzo non lo dice più');
  assert.equal(document.activeElement, anchor, 'il fuoco torna dov\'era');
});

test('si aprono solo indirizzi web, posta e telefoni, e solo quelli che si leggono', async () => {
  const { linked, placeLink } = await import(new URL('../admin/js/calendar/event-links.js', import.meta.url).href);
  const links = (text: string): string[] => linked(text).filter((piece: any) => typeof piece !== 'string').map((piece: any) => `${piece.text} -> ${piece.href}`);
  for (const [text, ...expected] of [
    ['Vedi https://example.com/a?b=1#c.', 'https://example.com/a?b=1#c -> https://example.com/a?b=1#c'],
    ['Riunione:https://meet.example.com/x, poi «www.example.org»', 'https://meet.example.com/x -> https://meet.example.com/x', 'www.example.org -> https://www.example.org/'],
    ['(example.ch/orari) e example.com!', 'example.ch/orari -> https://example.ch/orari', 'example.com -> https://example.com/'],
    ['Scrivi a <anna.b+casa@example.com>.', 'anna.b+casa@example.com -> mailto:anna.b+casa@example.com'],
    ['Tel. +41 91 000 10 10 o 091/000.10.10, cell. 333 1234567', '+41 91 000 10 10 -> tel:+41910001010', '091/000.10.10 -> tel:0910001010', '333 1234567 -> tel:3331234567'],
    // Ciò che sembra e non è: altri schemi, un nome utente davanti, frasi senza spazio, date, importi, codici.
    ['javascript:alert(1) data:text/html,x file:///etc ftp://example.com vbscript:x'],
    ['https://banca.example@altro.example/ e www.banca.it:x@altro.it'],
    ['Portare pane,latte ecc.Poi si va. Versione 2.0.1, ore 9.30-10.30'],
    ['Il 03.02.2027 o 3/2/2027, fattura 12345678, CH93 0076 2011 6238 5295 7, 1.250,00'],
    ['https://'], [''],
  ] as string[][]) {
    assert.deepEqual(links(text!), expected, text);
    assert.equal(linked(text).map((piece: any) => piece.text ?? piece).join(''), text, 'il testo resta intero');
  }
  assert.deepEqual(placeLink('Sala 2, https://meet.example.com/abc'), { href: 'https://meet.example.com/abc', isMap: false });
  assert.deepEqual(placeLink('Via Nassa 3 & Co., Lugano'), { href: 'https://www.google.com/maps/search/?api=1&query=Via%20Nassa%203%20%26%20Co.%2C%20Lugano', isMap: true });
  assert.ok(placeLink('javascript:alert(1)').isMap);
});

test('il dettaglio si aggiorna mentre si guarda, e una risposta vecchia non rimette i dati di prima', async (t) => {
  const { nass, anna, marco, shared } = await studio(t);
  const event = await make(anna, shared);
  const board = await openBoard(t, nass, marco);
  const known = await board.read(event.id);
  board.look(known, await block());
  await until('il dettaglio', detail);
  const changed = await anna.ok(200, 'PATCH', `/calendar/events/${event.id}`, { title: 'Sopralluogo spostato', scope: 'all', rev: event.rev });
  board.signal();
  await shows('Sopralluogo spostato');
  // La prossima lettura resta in viaggio; intanto si salva da qui.
  let release = () => {};
  const old = JSON.stringify({ ...known, title: 'Vecchio' });
  network.intercept = (method, path) => {
    if (method !== 'GET' || !path.includes(event.id)) return undefined;
    network.intercept = null;
    return new Promise((resolve) => (release = () => resolve(new Response(old))));
  };
  board.signal();
  await until('la lettura è partita', () => network.intercept === null);
  const now = await board.read(event.id);
  assert.equal(now.rev, changed.events[0].rev);
  await board.changes.reschedule(now, { start: START + HOUR, end: START + 2 * HOUR });
  await shows('Martedì 9 febbraio, 10:00–11:00');
  release();
  await pause(30);
  assert.ok(!text().includes('Vecchio'));
  // Se la rete cade resta ciò che si vedeva; se l'appuntamento non c'è più lo si dice.
  network.intercept = offline;
  board.signal();
  await pause(260);
  assert.ok(text().includes('Sopralluogo spostato'));
  network.intercept = null;
  await anna.ok(204, 'DELETE', `/calendar/events/${event.id}`);
  expected.add('GET /calendar/events/…/occurrence 404');
  board.signal();
  await shows('Questo appuntamento non c\'è più');
  await shows('È stato eliminato o spostato, oppure non è più condiviso con te.');
  assert.ok(!/Modifica|Condividi/.test(read(detail()!)));
  check();
  press('Chiudi');
  assert.equal(board.open, null);
});

test('si vedono solo i comandi che si possono usare; di un "Occupato" non si apre niente', async (t) => {
  const { nass, anna, marco } = await studio(t);
  const [look, own] = [nass.klass('calendar', 'Vetrina', { [anna.id]: 'va**', [marco.id]: 'v-' }), nass.klass('calendar', 'Privato', { [anna.id]: 'vaoo', [marco.id]: 'vaoo' }, { scope: 'busy' })];
  const [seen, hidden, mine] = [await make(anna, look), await make(anna, own, { title: 'Dentista' }), await make(marco, own, { title: 'Corsa', location: 'Lungolago', start: START + 5 * HOUR, end: START + 6 * HOUR })];
  const board = await openBoard(t, nass, marco);
  const labels = (event: any) => board.changes.menu(event).filter(Boolean).map((entry: any) => entry.label ?? '-');
  assert.deepEqual(labels(await board.read(seen.id)), ['Condividi come testo']);
  assert.deepEqual(labels(mine), ['Modifica', 'Sposta un\'ora prima', 'Sposta un\'ora dopo', 'Condividi come testo', '-', 'Elimina']);
  board.look(await board.read(seen.id));
  const window = await until('una finestra, se non si sa accanto a che cosa', () => (detail()?.tagName === 'DIALOG' ? detail() : null));
  assert.ok(!control('Condividi come testo', window).hidden);
  assert.ok(!/Modifica|Elimina/.test(read(window)));
  press('Segnala a chi amministra');
  await shows('Perché lo segnali?');
  key('Escape');
  dialog()!.fire('cancel');
  dialog()!.close();
  await until('chiusa', () => dialog() === window);
  press('Chiudi');
  await until('chiuso', () => !detail());
  // Di ciò che è "Occupato" si sa solo l'orario: nessuna voce, e il server non dice altro.
  const busy = (await marco.ok(200, 'GET', '/calendar/occurrences?from=2027-02-09&to=2027-02-09&tz=Europe/Zurich')).items.find((one: any) => one.access === 'busy');
  assert.equal(busy.title, 'Occupato');
  assert.deepEqual(board.changes.menu(busy), []);
  expected.add('GET /calendar/events/…/occurrence 404');
  board.arrive(hidden.id);
  await shows('Questo appuntamento non c\'è più');
  // Chi amministra non segnala a sé stesso.
  press('Chiudi');
  const other = await openBoard(t, nass, anna);
  other.look(await other.read((await make(marco, nass.klass('calendar', 'Tutti', { [anna.id]: 'v-', [marco.id]: 'vaoo' }))).id));
  await until('il dettaglio', detail);
  assert.ok(!read(detail()!).includes('Segnala'));
});

test('stretto è una finestra; stringendo la finestra del browser il riquadro lo diventa', async (t) => {
  const { nass, anna, shared } = await studio(t);
  const event = await make(anna, shared);
  const board = await openBoard(t, nass, anna);
  const anchor = await block();
  board.look(event, anchor);
  await until('il riquadro', () => detail()?.className.includes('event-panel'));
  assert.equal(document.querySelectorAll('[role=dialog]').length, 1);
  page.resize(true);
  t.after(() => page.resize(false));
  const window = await until('la finestra', () => (detail()?.tagName === 'DIALOG' ? detail()! : null));
  assert.equal(document.querySelectorAll('.event-body').length, 1);
  check();
  window.close();
  await until('chiuso', () => !detail());
  assert.equal(board.open, null);
  assert.equal(document.activeElement, anchor);
  // Se la pagina se ne va, il dettaglio se ne va con lei senza dire niente all'indirizzo.
  board.look(event, anchor);
  await until('aperto', detail);
  board.leave();
  await until('andato', () => !detail());
  assert.deepEqual(board.open, { id: event.id, occurrence: null });
});

test('premere fuori chiude e basta; premere un comando fuori fa anche quello', async (t) => {
  const { nass, anna, shared } = await studio(t);
  const event = await make(anna, shared);
  const board = await openBoard(t, nass, anna);
  const [anchor, empty, seen] = [await block(), document.querySelector('main')!, [] as string[]];
  for (const type of ['pointerdown', 'click']) empty.addEventListener(type, () => seen.push(type));
  const tap = (target: Element) => {
    target.fire('pointerdown');
    target.fire('click', { detail: 1 });
  };
  const open = async () => {
    board.look(event, anchor);
    await until('aperto', detail);
  };
  await open();
  tap(detail()!.querySelector('.event-name')!);
  assert.ok(detail(), 'premere dentro non lo chiude');
  tap(empty);
  assert.ok(!detail());
  assert.deepEqual(seen, [], 'nel punto premuto non deve nascere un appuntamento');
  await open();
  tap(anchor);
  assert.ok(!detail());
  assert.deepEqual(seen, ['pointerdown', 'click']);
  // Il giro con Tab resta nel riquadro.
  await open();
  assert.equal(document.activeElement, detail());
  key('Tab', { shiftKey: true });
  assert.equal(document.activeElement.textContent, 'Elimina');
  key('Tab');
  assert.equal(document.activeElement.textContent, 'Modifica');
});

test('rispondere si vede subito, vale per la serie, e se il server rifiuta torna com\'era', async (t) => {
  const { nass, anna, marco, shared } = await studio(t);
  const event = await make(anna, shared, { guest_ids: [marco.id], recurrence: { freq: 'daily', interval: 1 } });
  const board = await openBoard(t, nass, marco);
  board.look(await board.read(event.id), await block());
  await until('il dettaglio', detail);
  const pressed = () => detail()!.all('[aria-pressed=true]').map((button) => button.textContent);
  assert.deepEqual(pressed(), []);
  press('Accetto');
  assert.deepEqual(pressed(), ['Accetto'], 'prima che il server risponda');
  assert.deepEqual(last(board).effect, { kind: 'answer', eventId: event.id, status: 'accepted' });
  await until('accettato', () => last(board).end === 'accettato');
  await shows('Hai accettato');
  assert.deepEqual(writes().map((call) => [call.method, call.path, call.body]), [['POST', `/calendar/events/${event.id}/respond`, { status: 'accepted' }]]);
  press('Accetto');
  await pause();
  assert.equal(writes().length, 0, 'la stessa risposta non si rimanda');
  network.intercept = (method) => (method === 'POST' ? refused() : undefined);
  expected.add('POST /calendar/events/…/respond 500');
  press('Rifiuto');
  assert.deepEqual(pressed(), ['Rifiuto']);
  await toast('Qualcosa è andato storto sul server.');
  assert.equal(last(board).end, 'tornato');
  assert.deepEqual(pressed(), ['Accetto']);
  network.intercept = null;
  press('Rifiuto');
  await until('rifiutato', () => last(board).end === 'accettato' && last(board).effect.status === 'declined');
  await until('il titolo è barrato', () => detail()!.querySelector('.event-refused'));
});

test('spostare: subito a schermo, si annulla, e di una serie si chiede quali date', async (t) => {
  const { nass, anna, marco, shared } = await studio(t);
  const board = await openBoard(t, nass, marco);
  const one = await make(marco, shared);
  await board.changes.reschedule(one, { start: one.start, end: one.end });
  assert.equal(board.shown.length, 0, 'rimesso dov\'era non chiede niente');
  writes();
  await board.changes.reschedule(one, { start: START + 2 * HOUR, end: START + 3 * HOUR });
  assert.deepEqual(writes().map((call) => [call.method, call.body]), [['PATCH', { start: START + 2 * HOUR, end: START + 3 * HOUR, scope: 'all', rev: one.rev }]], 'partono solo gli orari');
  assert.equal(last(board).end, 'accettato');
  assert.ok(text().includes('Martedì 9 febbraio, 11:00–12:00'));
  press('Annulla');
  await until('rimesso a posto', () => board.shown.length === 2 && last(board).end === 'accettato');
  assert.equal((await board.read(one.id)).start, START);

  const series = await make(marco, shared, { title: 'Serie', recurrence: { freq: 'weekly', interval: 1, weekdays: ['tu'] } });
  const wanted = { start: START + 24 * HOUR, end: START + 25 * HOUR };
  const first = board.changes.reschedule(series, wanted);
  await shows('Quali date vuoi spostare?');
  assert.equal(last(board).end, 'attesa', 'intanto è già dove lo si è lasciato');
  press('Annulla');
  await first;
  assert.equal(last(board).end, 'tornato');
  writes();
  const second = board.changes.reschedule(series, wanted);
  await shows('Quali date vuoi spostare?');
  assert.deepEqual(dialog()!.all('button').map((button) => button.textContent), ['Solo questo', 'Questo e i successivi', 'Tutti', 'Annulla']);
  press('Solo questo');
  await second;
  assert.deepEqual(writes().map((call) => call.body), [{ ...wanted, scope: 'one', occurrence: '2027-02-09T09:00', rev: series.rev }]);
  const moved = await board.read(series.id, '2027-02-09T09:00');
  assert.ok(moved.exception && moved.start === wanted.start);
  assert.equal((await board.read(series.id, '2027-02-16T09:00')).start, START + 7 * 24 * HOUR, 'le altre restano');
  press('Annulla');
  await until('rimesso a posto', async () => (await board.read(series.id, '2027-02-09T09:00')).start === START);
  // Più date insieme non si annullano: quelle spostate da sole non si saprebbe dove rimetterle.
  const third = board.changes.reschedule(await board.read(series.id, '2027-02-16T09:00'), { start: START + 8 * 24 * HOUR, end: START + 8 * 24 * HOUR + HOUR });
  await shows('Quali date vuoi spostare?');
  press('Questo e i successivi');
  await third;
  assert.ok(text().includes('Mercoledì 17 febbraio, 9:00–10:00') && !text().includes('Annulla'));
  // Chi non può modificare non sposta niente.
  const shown = board.shown.length;
  await board.changes.shift({ ...one, can: { edit: false, delete: false } }, 60);
  assert.equal(board.shown.length, shown);
  void anna;
});

test('tre volte "un\'ora dopo" fanno tre ore, e la modifica di un altro si dice', async (t) => {
  const { nass, anna, marco, shared } = await studio(t);
  const board = await openBoard(t, nass, marco);
  const one = await make(marco, shared);
  // Come da tastiera: ogni volta si parte da ciò che si vede, che ha ancora la revisione vecchia.
  const seen = (i: number) => ({ ...one, start: START + i * HOUR, end: START + (i + 1) * HOUR });
  await Promise.all([0, 1, 2].map((i) => board.changes.shift(seen(i), 60)));
  assert.deepEqual(board.shown.map((item) => item.end), ['accettato', 'accettato', 'accettato']);
  const now = await board.read(one.id);
  assert.equal(now.start, START + 3 * HOUR);

  await anna.ok(200, 'PATCH', `/calendar/events/${one.id}`, { title: 'Di Anna', scope: 'all', rev: now.rev });
  expected.add('PATCH /calendar/events/… 409').add('PATCH /calendar/events/… 404');
  const reloads = board.reloads;
  await board.changes.shift(seen(3), 60);
  await toast('Intanto qualcuno lo ha modificato: ora vedi la versione aggiornata');
  assert.equal(last(board).end, 'tornato');
  assert.ok(board.reloads > reloads, 'si rilegge');
  await anna.ok(204, 'DELETE', `/calendar/events/${one.id}`);
  await board.changes.shift(seen(3), -60);
  await toast('Questo appuntamento non c\'è più');
  network.intercept = offline;
  await board.changes.shift(seen(3), -60);
  await toast('Il server non risponde.');
  assert.equal(last(board).end, 'tornato');
});

test('un turno di notte trascinato sulla notte in cui cambia l\'ora finisce ancora alle 6', async (t) => {
  const { nass, marco, shared } = await studio(t);
  const board = await openBoard(t, nass, marco);
  const { sameLength } = await import(new URL('../admin/js/calendar/time.js', import.meta.url).href);
  const [start, end] = [at('2027-03-26T22:00:00+01:00'), at('2027-03-27T06:00:00+01:00')];
  const shift = await make(marco, shared, { title: 'Turno', start, end });
  const moved = at('2027-03-27T22:00:00+01:00');
  await board.changes.reschedule(shift, { start: moved, end: sameLength('Europe/Zurich', moved, start, end) });
  assert.equal((await board.read(shift.id)).end, at('2027-03-28T06:00:00+02:00'));
  assert.ok(text().includes('Da sabato 27 marzo, 22:00 a domenica 28 marzo, 6:00'));
});

test('eliminare: dice chi se ne accorge, si annulla, e di una serie si sceglie', async (t) => {
  const { nass, anna, marco, shared } = await studio(t);
  const [busy, personal] = [nass.klass('calendar', 'Privato', { [marco.id]: 'vaoo' }, { scope: 'busy' }), nass.klass('calendar', 'Diario', { [marco.id]: 'vaoo' }, { scope: 'personal' })];
  const board = await openBoard(t, nass, marco);
  const asks = async (event: any, words: string) => {
    const done = board.changes.remove(event);
    await shows(words);
    assert.equal(document.activeElement.textContent, 'Annulla', 'Invio non deve bastare');
    check();
    press('Annulla');
    await done;
  };
  await asks(await make(marco, shared), 'Elimina “Sopralluogo”?');
  await asks(await make(marco, shared), 'Sparisce anche per chi vede questa classe.');
  await asks(await board.read((await make(anna, shared)).id), 'Sparisce anche dal calendario delle altre persone.');
  await asks(await make(marco, busy), 'Gli altri non vedranno più “Occupato” in quell\'orario.');
  await asks(await make(marco, personal), 'Lo vedi solo tu.');
  await asks(await make(marco, personal, { guest_ids: [anna.id] }), 'Sparisce anche dal calendario delle altre persone.');
  assert.equal(board.shown.length, 0);

  const one = await make(marco, shared);
  board.look(one, await block());
  await until('il dettaglio', detail);
  press('Elimina');
  await shows('Elimina “Sopralluogo”?');
  press('Elimina', dialog()!);
  await until('il dettaglio si chiude subito', () => !detail());
  assert.deepEqual(last(board).effect, { kind: 'drop-all', eventId: one.id });
  await until('eliminato', () => text().includes('Appuntamento eliminato'));
  const reloads = board.reloads;
  press('Annulla');
  await until('ripristinato', () => board.reloads > reloads);
  assert.equal((await board.read(one.id)).title, 'Sopralluogo');

  const series = await make(marco, shared, { recurrence: { freq: 'daily', interval: 1 } });
  const dates = async () => (await marco.ok(200, 'GET', '/calendar/occurrences?from=2027-02-09&to=2027-02-14&tz=Europe/Zurich')).items.filter((event: any) => event.id === series.id).map((event: any) => event.occurrence.slice(8, 10));
  const pick = async (day: string, name: string, words: string) => {
    const done = board.changes.remove(await board.read(series.id, `2027-02-${day}T09:00`));
    await shows('Questo appuntamento si ripete');
    await shows('Solo “Elimina tutti” si può annullare.');
    press(name);
    await done;
    await toast(words);
  };
  await pick('10', 'Elimina solo questo', 'Data eliminata');
  assert.deepEqual(last(board).effect, { kind: 'drop', id: `${series.id}@2027-02-10T09:00` });
  assert.deepEqual(await dates(), ['09', '11', '12', '13', '14']);
  await pick('12', 'Elimina questo e i successivi', 'Date eliminate');
  assert.deepEqual(last(board).effect, { kind: 'drop-from', eventId: series.id, occurrence: '2027-02-12T09:00' });
  assert.deepEqual(await dates(), ['09', '11']);
  await pick('11', 'Elimina tutti', 'Appuntamento eliminato');
  assert.deepEqual(await dates(), []);
});

test('eliminare ciò che non c\'è già più resta fatto; se la rete cade torna', async (t) => {
  const { nass, anna, marco, shared } = await studio(t);
  const board = await openBoard(t, nass, marco);
  const [gone, kept] = [await make(marco, shared), await make(marco, shared, { title: 'Resta' })];
  await anna.ok(204, 'DELETE', `/calendar/events/${gone.id}`);
  expected.add('DELETE /calendar/events/…?scope=all 404');
  const remove = async (event: any) => {
    const done = board.changes.remove(event);
    await shows(`Elimina “${event.title}”?`);
    press('Elimina', dialog()!);
    await done;
  };
  await remove(gone);
  await toast('Questo appuntamento non c\'è più');
  assert.equal(last(board).end, 'accettato');
  network.intercept = offline;
  await remove(kept);
  await toast('Il server non risponde.');
  assert.equal(last(board).end, 'tornato');
});

test('gli inviti: il primo con i pulsanti, gli altri in una finestra, e spariscono appena si risponde', async (t) => {
  const { nass, anna, marco, shared } = await studio(t);
  for (const [i, title] of ['Primo', 'Secondo', 'Terzo'].entries()) await make(anna, shared, { title, guest_ids: [marco.id], start: START + i * 24 * HOUR, end: START + i * 24 * HOUR + HOUR });
  const board = await openBoard(t, nass, marco);
  const [card, line] = [board.changes.invites('card'), board.changes.invites('line')];
  assert.equal(board.changes.invites('card'), card, 'tornando a una vista si riusa');
  document.querySelector('main')!.append(card, line);
  assert.ok(card.hidden && line.hidden);
  await shows('Primo');
  assert.ok(text().includes('Anna ti invita: martedì 9 febbraio, 9:00–10:00'), text());
  assert.ok(text().includes('Ci sono altri 2 inviti') && text().includes('3 inviti aspettano la tua risposta'));
  check();
  writes();
  control('Accetta', card).focus();
  press('Accetta', card);
  assert.ok(!text().includes('Primo') && text().includes('Secondo') && text().includes('C\'è un altro invito') && text().includes('2 inviti aspettano la tua risposta'), 'subito, senza aspettare il server');
  press('Accetta', card);
  await until('risposto', () => last(board).end === 'accettato');
  assert.equal(writes().length, 1, 'un doppio clic non accetta anche il prossimo');
  // Premuto, apre il dettaglio con ciò che se ne sa già.
  card.querySelector('.event-invite-about')!.click();
  await until('il dettaglio', () => detail()?.textContent.includes('Secondo'));
  press('Chiudi');

  press('2 inviti aspettano la tua risposta');
  const window = await until('la finestra', dialog);
  assert.ok(text().includes('La risposta vale per tutte le date di una serie.'));
  assert.equal(window.all('.event-invite').length, 2);
  check();
  // Se il server rifiuta, l'invito torna.
  network.intercept = (method) => (method === 'POST' ? refused() : undefined);
  expected.add('POST /calendar/events/…/respond 500');
  press('Rifiuta', window.all('.event-invite')[0]!);
  assert.equal(window.all('.event-invite').length, 1);
  await until('tornato', () => window.all('.event-invite').length === 2);
  network.intercept = null;
  await pause(400);
  press('Forse', window.all('.event-invite')[0]!);
  await until('resta l\'ultimo', () => window.all('.event-invite').length === 1 && last(board).end === 'accettato');
  await pause(400);
  press('Rifiuta', window);
  await until('risposto all\'ultimo si chiude', () => !dialog());
  assert.ok(card.hidden && line.hidden);
  // Un invito nuovo arriva da solo.
  await make(anna, shared, { title: 'Quarto', guest_ids: [marco.id] });
  board.signal();
  await shows('Un invito aspetta la tua risposta');
  assert.ok(!card.hidden);
});
