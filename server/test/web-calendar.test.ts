import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installBrowser, pause } from './web-dom.ts';

// Le regole del calendario nel browser, senza schermate: dove sta ogni appuntamento, che cosa si vede, che cosa si ricorda e quando si richiede. I casi sono quelli dell'app.

installBrowser(() => Promise.reject(new Error('qui non si chiede niente a nessuno')));
const load = (name: string): Promise<any> => import(new URL(`../admin/js/calendar/${name}.js`, import.meta.url).href);
const names = ['time', 'layout', 'agenda', 'filters', 'store', 'desk', 'drag', 'hours', 'month', 'search', 'week'];
const [time, layout, agendas, filters, stores, desks, drags, hours, months, searches, weeks] = await Promise.all(names.map(load));
const { DAY_MINUTES, HOUR, MINUTE, dayNumber, dayText, entry, instant, minuteOf } = time;

const ROME = 'Europe/Rome';
const [ME, BEA, LUCA] = ['me', 'bea', 'luca'];
const at = (text: string): number => Date.parse(text);
let serial = 0;
/** Un appuntamento come lo dà il server; senza orari dura un'ora dalle 9 del 13 gennaio 2027. */
const event = (more: Record<string, unknown> = {}): any => {
  const start = (more['start'] as number | undefined) ?? at('2027-01-13T09:00:00+01:00');
  return {
    id: `e${++serial}`, owner_id: ME, title: 'Riunione', class_id: 'lavoro', location: '', notes: '', all_day: false, start, end: start + HOUR, start_date: null, end_date: null, tz: ROME,
    recurrence: null, reminders: [], guests: [], rev: 1, updated_at: 0, can: { edit: true, delete: true }, occurrence: null, exception: false, access: 'full', ...more,
  };
};
const allDay = (from: string, to = from, more: Record<string, unknown> = {}): any => event({ all_day: true, start: null, end: null, start_date: from, end_date: to, ...more });
/** Da una stringa d'orario di Roma, d'inverno. */
const span = (from: string, to: string, more: Record<string, unknown> = {}): any => event({ start: at(`${from}:00+01:00`), end: at(`${to}:00+01:00`), ...more });

// ——— Dove sta ———

test('chi finisce a mezzanotte sta in una colonna sola; chi la supera in due, ma nel mese solo nel primo giorno', () => {
  const day = dayNumber('2027-01-13');
  const late = entry(span('2027-01-13T22:00', '2027-01-14T00:00'), ROME);
  assert.deepEqual([late.first, late.last, late.barLast, late.banner], [day, day, day, false]);
  assert.deepEqual(late.segments, [{ day, start: 1320, end: DAY_MINUTES, before: false, after: false }]);
  const night = entry(span('2027-01-13T22:00', '2027-01-14T02:00'), ROME);
  assert.deepEqual([night.first, night.last, night.barLast], [day, day + 1, day]);
  assert.deepEqual(night.segments.map(({ start, end, before, after }: any) => [start, end, before, after]), [[1320, DAY_MINUTES, false, true], [0, 120, true, false]]);
  // Ventiquattr'ore esatte, anche con un orario, stanno nella fascia in alto; un minuto in meno no.
  const whole = entry(span('2027-01-13T08:00', '2027-01-14T08:00'), ROME);
  assert.deepEqual([whole.banner, whole.segments, whole.barLast], [true, [], day + 1]);
  assert.equal(entry(span('2027-01-13T08:00', '2027-01-14T07:59'), ROME).banner, false);
  // Tutto il giorno vale per la data, in qualunque fuso si guardi.
  for (const tz of [ROME, 'America/New_York', 'Pacific/Auckland']) assert.deepEqual([entry(allDay('2027-01-13'), tz).first, entry(allDay('2027-01-13'), tz).last], [day, day], tz);
  // Lo stesso istante, da New York, è un'altra ora e può essere un altro giorno.
  assert.deepEqual([entry(late.event, 'America/New_York').segments[0].start, entry(span('2027-01-13T03:00', '2027-01-13T04:00'), 'America/New_York').first], [16 * 60, day - 1]);
});

test('tre, sei, dieci alla stessa ora: nessuno sopra un altro, e il "+N" dice quanti ne mancano', () => {
  const day = dayNumber('2027-01-13');
  const column = { index: 2, days: 7, width: 126, hour: 56, top: 0 };
  for (const [count, shown] of [[3, 3], [6, 6], [8, 8], [10, 7]] as const) {
    const all = Array.from({ length: count }, () => entry(event(), ROME));
    const { blocks, more } = layout.dayColumn(all, day, column);
    assert.equal(blocks.length, shown, `${count} insieme`);
    assert.deepEqual(more.map((one: any) => one.count), count > shown ? [count - shown] : [], `${count} insieme`);
    const boxes = [...blocks, ...more].sort((a: any, b: any) => a.x - b.x);
    boxes.forEach((box: any, i: number) => {
      assert.ok(box.x >= 2 * 126 && box.x + box.w <= 3 * 126, 'dentro la sua colonna');
      if (i) assert.ok(boxes[i - 1].x + boxes[i - 1].w <= box.x, `${count} insieme: ${i} copre quello prima`);
    });
  }
  // Uno lungo con accanto due corti di seguito: due colonne bastano, e chi ha posto a destra si allarga.
  const some = [['09:00', '12:00'], ['09:00', '10:00'], ['10:00', '11:00'], ['13:00', '14:00']].map(([from, to]) => entry(span(`2027-01-13T${from}`, `2027-01-13T${to}`), ROME));
  const { blocks } = layout.dayColumn(some, day, column);
  assert.deepEqual(blocks.map((box: any) => Math.round(box.w)), [61, 61, 61, 123]);
});

test('un turno di notte trascinato sulla notte in cui cambia l\'ora finisce ancora alle 6; il fuso è quello dell\'appuntamento', () => {
  const shift = { start: at('2027-03-26T22:00:00+01:00'), end: at('2027-03-27T06:00:00+01:00') };
  const first = dayNumber('2027-03-22');
  const view = { tz: ROME, eventTz: ROME, first, days: 7 };
  const from = 4 * DAY_MINUTES + 22 * 60;
  const moved = layout.dragged('body', shift, from, from + DAY_MINUTES, view);
  assert.deepEqual([minuteOf(ROME, moved.start), minuteOf(ROME, moved.end), (moved.end - moved.start) / HOUR], [22 * 60, 6 * 60, 7], 'la notte del 28 marzo dura un\'ora di meno');
  // Meno di mezzo quarto d'ora non è uno spostamento, e chi comincia alle 9:10 non salta alle 9:15.
  const odd = { start: at('2027-03-23T09:10:00+01:00'), end: at('2027-03-23T10:00:00+01:00') };
  assert.deepEqual(layout.dragged('body', odd, 1000, 1007, view), odd);
  assert.equal(minuteOf(ROME, layout.dragged('body', odd, 1000, 1010, view).start), 9 * 60 + 15);
  // Allungando non si scende sotto un quarto d'ora, da nessuno dei due lati.
  assert.equal(layout.dragged('end', odd, 2000, 0, view).end, odd.start + 15 * MINUTE);
  assert.equal(layout.dragged('start', odd, 2000, 5000, view).start, odd.end - 15 * MINUTE);
});

test('passando su uno spazio vuoto con il mouse si sceglie quanto dura', () => {
  assert.deepEqual(drags.stretched(610, 612), { start: 600, end: 630 }, 'mai meno di mezz\'ora');
  assert.deepEqual(drags.stretched(610, 738), { start: 600, end: 735 }, 'al quarto d\'ora più vicino');
  assert.deepEqual(drags.stretched(610, 500), { start: 495, end: 630 }, 'anche all\'indietro');
  assert.deepEqual(drags.stretched(DAY_MINUTES + 1430, 2 * DAY_MINUTES + 300), { start: DAY_MINUTES + 1410, end: 2 * DAY_MINUTES }, 'nello stesso giorno');
  assert.deepEqual(drags.stretched(DAY_MINUTES + 10, 20), { start: DAY_MINUTES, end: DAY_MINUTES + 30 });
});

test('che cosa si legge in un riquadro dipende da quanto è grande', () => {
  assert.deepEqual(hours.measures(120, 54.5, true), { lines: 2, letters: 0, upright: false, time: true });
  assert.equal(hours.measures(120, 26.5, true).time, false, 'mezz\'ora: solo il titolo');
  assert.equal(hours.measures(120, 19.5, true).lines, 1);
  assert.equal(hours.measures(61, 200, true).time, false, 'stretto: il titolo su più righe');
  assert.deepEqual(hours.measures(20, 60, true), { lines: 1, letters: 0, upright: true, time: false }, 'più stretto: in verticale');
  assert.deepEqual([26, 20, 14].map((w) => hours.measures(w, 30, true).letters), [3, 2, 1], 'e se è anche basso, le prime lettere');
  assert.equal(hours.measures(12, 60, true).lines, 0, 'poi solo il colore');
});

test('quante righe stanno in una settimana del mese', () => {
  assert.deepEqual(months.rowsIn(157, true), { most: 6, row: 21 });
  assert.deepEqual(months.rowsIn(60, false), { most: 2, row: 15 }, 'nelle caselle strette, come nell\'app');
  assert.deepEqual(months.rowsIn(66, false), { most: 3, row: 40 / 3 });
  assert.deepEqual(months.rowsIn(37, false), { most: 0, row: 0 }, 'troppo bassa: restano i pallini');
  for (let height = 40; height < 400; height++) for (const isWide of [true, false]) {
    const { most, row } = months.rowsIn(height, isWide);
    assert.ok(most * row <= height - 26 + .001, `${height}: le righe non escono dalla casella`);
  }
});

// ——— L'agenda ———

test('l\'agenda: i giorni vuoti di seguito sono una riga sola, oggi e il giorno scelto si vedono sempre', () => {
  const day = (text: string) => dayNumber(`2027-01-${text}`);
  const days = new Map<number, any[]>();
  const put = (...all: any[]) => {
    for (const one of all.map((some) => entry(some, ROME))) for (let i = one.first; i <= one.last; i++) days.set(i, [...(days.get(i) ?? []), one].sort(time.inDayOrder));
  };
  const date = (one: number) => dayText(one).slice(8);
  const read = (from: string, to: string, { focus = '13', now = '10:20' } = {}): string[] => {
    const sections = agendas.agenda(day(from), day(to), { today: day('13'), focus: day(focus), now: at(`2027-01-13T${now}:00+01:00`), events: (one: number) => days.get(one) ?? [] });
    return sections.map((one: any) => (one.kind === 'gap' ? `${date(one.from)}–${date(one.to)} vuoti, poi ${one.next === null ? 'niente' : date(one.next)}`
      : `${date(one.day)}: ${one.rows.map((entry: any) => (typeof entry === 'string' ? entry : entry.event.title)).join(', ')}`));
  };
  assert.deepEqual(read('11', '15'), ['11–12 vuoti, poi niente', '13: empty', '14–15 vuoti, poi niente'], 'oggi si vede anche vuoto, senza l\'ora');
  put(span('2027-01-13T09:00', '2027-01-13T10:00', { title: 'Mattina' }), span('2027-01-13T10:30', '2027-01-13T11:00', { title: 'Dopo' }));
  put(allDay('2027-01-13', '2027-01-14', { title: 'Fiera' }), span('2027-01-18T09:00', '2027-01-18T10:00', { title: 'Lontano' }));
  assert.deepEqual(read('11', '20'), ['11–12 vuoti, poi 13', '13: Fiera, Mattina, now, Dopo', '14: Fiera', '15–17 vuoti, poi 18', '18: Lontano', '19–20 vuoti, poi niente']);
  assert.deepEqual(read('13', '13', { now: '12:00' }), ['13: Fiera, Mattina, Dopo, now'], 'finiti tutti, l\'ora sta in fondo');
  assert.deepEqual(read('13', '13', { now: '08:00' }), ['13: Fiera, now, Mattina, Dopo'], 'ciò che dura tutto il giorno sta prima');
  assert.deepEqual(read('14', '18', { focus: '16' }), ['14: Fiera', '15–15 vuoti, poi niente', '16: empty', '17–17 vuoti, poi 18', '18: Lontano'], 'il giorno scelto divide i vuoti');
});

test('la ricerca divide per il giorno in cui comincia, dal passato al futuro', () => {
  const all = [span('2027-02-01T09:00', '2027-02-01T10:00', { title: 'c' }), allDay('2027-01-13', '2027-01-20', { title: 'a' }), span('2027-01-13T22:00', '2027-01-14T02:00', { title: 'b' })];
  assert.deepEqual(searches.byDay(all.map((one) => entry(one, ROME))).map(({ day, rows }: any) => [dayText(day), rows.map((one: any) => one.event.title).join()]), [['2027-01-13', 'a,b'], ['2027-02-01', 'c']]);
  assert.deepEqual(searches.byDay([]), []);
});

// ——— I filtri ———

test('una classe nascosta lascia gli "Occupato"; una persona spenta porta via i suoi, ma non quello a cui ha invitato me', () => {
  const guests = (...all: [string, string][]) => all.map(([user_id, status]) => ({ user_id, status }));
  const busy = event({ owner_id: BEA, class_id: '', access: 'busy', title: 'Occupato' });
  const theirs = event({ owner_id: BEA });
  const invited = event({ owner_id: BEA, guests: guests([ME, 'pending']) });
  const refused = event({ owner_id: BEA, guests: guests([ME, 'declined']) });
  const { NONE, shows, flipClass, flipPerson } = filters;
  const seen = (filter: any) => [busy, theirs, invited, refused].map((one) => shows(filter, one));
  assert.deepEqual(seen(NONE), [true, true, true, true]);
  assert.deepEqual(seen(flipClass(NONE, 'lavoro')), [true, false, false, false], 'di un "Occupato" la classe non si sa');
  assert.deepEqual(seen(flipPerson(NONE, BEA, [ME, BEA, LUCA])), [false, false, true, false], 'uno rifiutato non è più anche mio');
  assert.deepEqual(seen({ ...NONE, only: [ME] }), [false, false, true, false]);
  assert.deepEqual(seen({ ...NONE, only: [] }), [false, false, false, false]);
});

test('si ricorda chi è spento, e chi non c\'è più non resta nei filtri', () => {
  const { NONE, countOf, flipPerson, isActive, keepKnown, readFilter, showsPerson } = filters;
  const everyone = [ME, BEA, LUCA];
  const off = flipPerson(NONE, BEA, everyone);
  assert.deepEqual(off, { only: null, except: [BEA], classes: [] });
  assert.ok(showsPerson(off, 'nuova'), 'una persona nuova compare da sola');
  assert.deepEqual(flipPerson(off, BEA, everyone), NONE);
  // Da "Solo io", riaccendendoli uno per uno si torna a "tutti".
  const alone = { ...NONE, only: [ME] };
  assert.deepEqual([countOf(alone), isActive(alone), countOf({ only: null, except: [BEA, LUCA], classes: ['x'] })], [1, true, 3]);
  const two = flipPerson(alone, BEA, everyone);
  assert.deepEqual(two.only, [ME, BEA]);
  assert.deepEqual(flipPerson(two, LUCA, everyone), NONE);
  const known = keepKnown({ only: [LUCA], except: [], classes: ['via', 'lavoro'] }, [ME, BEA], ['lavoro']);
  assert.deepEqual(known, { only: null, except: [], classes: ['lavoro'] }, 'senza Luca, "solo Luca" sarebbe un calendario vuoto');
  assert.deepEqual(keepKnown({ only: [], except: [], classes: [] }, [ME], []).only, [], 'spenti tutti apposta: restano spenti');
  const broken = { only: 'me', except: [1, BEA], classes: null };
  for (const [saved, expected] of [[undefined, NONE], ['x', NONE], [broken, off], [{ only: [ME] }, alone]]) assert.deepEqual(readFilter(saved), expected);
});

// ——— Le parole e la settimana ———

test('il titolo di una settimana si accorcia solo quando attraversa un mese o un anno', () => {
  const title = (from: string, to: string) => desks.spanTitle(dayNumber(from), dayNumber(to));
  assert.equal(title('2026-12-21', '2026-12-27'), '21–27 dicembre 2026');
  assert.equal(title('2026-11-30', '2026-12-06'), '30 nov – 6 dic 2026');
  assert.equal(title('2026-12-28', '2027-01-03'), '28 dic 2026 – 3 gen 2027');
});

test('la settimana comincia quando comincia per chi guarda', () => {
  assert.deepEqual(weeks.ownWeek('it-IT'), { first: 1, weekend: new Set([6, 0]) });
  assert.equal(weeks.ownWeek('en-US').first, 0);
  assert.deepEqual([...weeks.ownWeek('ar-EG').weekend].sort(), [5, 6]);
  assert.deepEqual(weeks.ownWeek('non è una lingua'), { first: 1, weekend: new Set([6, 0]) });
});

// ——— La memoria ———

test('una modifica si vede in ogni mese, anche se cambia mese o serie', () => {
  const { applied } = stores;
  const series = ['2027-01-13T09:00', '2027-01-20T09:00', '2027-01-27T09:00'].map((occurrence) => event({ id: 'serie', occurrence }));
  const [one, two] = [event({ id: 'uno' }), event({ id: 'due', guests: [{ user_id: ME, status: 'pending' }, { user_id: BEA, status: 'pending' }] })];
  const ids = (events: any[]) => events.map(time.idOf);
  const all = [...series, one, two];
  assert.deepEqual(ids(applied(all, { kind: 'drop', id: 'serie@2027-01-20T09:00' }, ME)), ['serie@2027-01-13T09:00', 'serie@2027-01-27T09:00', 'uno@', 'due@']);
  assert.deepEqual(ids(applied(all, { kind: 'drop-from', eventId: 'serie', occurrence: '2027-01-20T09:00' }, ME)), ['serie@2027-01-13T09:00', 'uno@', 'due@']);
  assert.deepEqual(ids(applied(all, { kind: 'drop-all', eventId: 'serie' }, ME)), ['uno@', 'due@']);
  assert.deepEqual(applied([one], { kind: 'add', event: { ...one, title: 'doppio' } }, ME), [one], 'se è già arrivato non si raddoppia');
  assert.deepEqual(ids(applied([], { kind: 'add', event: one }, ME)), ['uno@']);
  // Sostituire aggiunge anche dove non c'era: una data spostata può essere arrivata in un altro mese.
  assert.deepEqual(applied([two], { kind: 'replace', id: 'uno@', event: { ...one, title: 'nuovo' } }, ME).map((some: any) => some.title), ['Riunione', 'nuovo']);
  assert.deepEqual(applied([two], { kind: 'answer', eventId: 'due', status: 'accepted' }, ME)[0].guests, [{ user_id: ME, status: 'accepted' }, { user_id: BEA, status: 'pending' }], 'cambia solo la mia');
});

interface Asked { from: string; to: string; tz: string; answer: (events: any[]) => Promise<void>; fail: () => Promise<void> }
/** Una memoria con le richieste in mano alla prova: si risponde quando si vuole, nell'ordine che si vuole. */
function memory(t: { after: (work: () => void) => void }) {
  const asked: Asked[] = [];
  const end = new AbortController();
  t.after(() => end.abort());
  let draws = 0;
  const store = stores.openStore({
    me: ME, tz: ROME, signal: end.signal, onchange: () => void draws++,
    read: (from: string, to: string, tz: string) => new Promise((resolve, reject) => {
      asked.push({ from, to, tz, answer: (events) => (resolve(events), pause(1)), fail: () => (reject(new Error('rete')), pause(1)) });
    }),
  });
  const titles = (day: string): string => store.day(dayNumber(day)).map((one: any) => one.event.title).join();
  return { store, asked, titles, draws: () => draws, windows: () => asked.splice(0).map(({ from, to }) => `${from} ${to}`) };
}
const month = (text: string): number => stores.monthOf(dayNumber(`${text}-01`));

test('si chiede prima il mese che si guarda, al più tre finestre insieme, e niente due volte', async (t) => {
  const { store, asked, titles } = memory(t);
  store.want(month('2027-01'));
  assert.deepEqual(asked.map(({ from, to, tz }) => [from, to, tz]), [['2026-12-01', '2027-01-31', ROME], ['2027-02-01', '2027-02-28', ROME]]);
  store.want(month('2027-01'), [month('2026-09'), month('2026-10'), month('2026-11'), month('2027-06')]);
  assert.deepEqual(asked.slice(2).map(({ from, to }) => [from, to]), [['2026-11-01', '2026-11-30']], 'la terza è la più vicina tra quelle che mancano');
  store.want(month('2027-01'), [month('2026-09'), month('2026-10'), month('2026-11'), month('2027-06')]);
  assert.equal(asked.length, 3, 'ciò che è in viaggio non si richiede');
  assert.ok(!store.isLoaded(month('2027-01')));
  // A cavallo di due mesi: sta in tutti e due, anche se è arrivato in una finestra sola.
  await asked[0]!.answer([allDay('2026-12-30', '2027-01-02', { title: 'Fiera' })]);
  assert.deepEqual([titles('2026-12-31'), titles('2027-01-02'), titles('2027-01-03')], ['Fiera', 'Fiera', '']);
  assert.ok(store.isLoaded(month('2027-01')) && store.isEmpty(month('2027-02')) === false, 'un mese che non è arrivato non è vuoto');
  assert.equal(asked.length, 4, 'finita una, parte la prossima');
});

test('lontano da ciò che si guarda si chiede anche un anno alla volta: un segnale non vale cento richieste', (t) => {
  const { store, windows } = memory(t);
  store.want(month('2027-01'), Array.from({ length: 40 }, (_, i) => month('2027-01') + i));
  const first = windows();
  assert.deepEqual(first.slice(0, 2), ['2026-12-01 2027-01-31', '2027-02-01 2027-03-31'], 'attorno due mesi alla volta, che arrivano subito');
  assert.deepEqual(first.slice(2), ['2027-04-01 2028-03-31'], 'poi un anno');
});

test('una risposta vecchia non prende il posto di una nuova, e ciò che si è appena fatto resta finché i dati lo comprendono', async (t) => {
  const { store, asked, titles, windows } = memory(t);
  store.want(month('2027-01'));
  const one = span('2027-01-13T09:00', '2027-01-13T10:00');
  await asked[0]!.answer([one]);
  await asked[1]!.answer([]);
  windows();
  const moved = { ...one, title: 'Spostata', start: one.start + 24 * HOUR, end: one.end + 24 * HOUR };
  const shown = store.show({ kind: 'replace', id: time.idOf(one), event: moved });
  assert.deepEqual([titles('2027-01-13'), titles('2027-01-14')], ['', 'Spostata'], 'si vede subito');
  store.refresh();
  const before = asked.splice(0);
  shown.accept();
  assert.equal(asked.length, 0, 'le finestre sono ancora in viaggio');
  // Era partita prima della modifica: non la comprende, e ciò che si vede non torna indietro.
  await before[0]!.answer([one]);
  await before[1]!.answer([]);
  assert.deepEqual([titles('2027-01-13'), titles('2027-01-14')], ['', 'Spostata']);
  await asked[0]!.answer([{ ...moved, title: 'Dal server' }]);
  assert.equal(titles('2027-01-14'), 'Dal server');
  // Se il server rifiuta, torna com'era.
  const gone = store.show({ kind: 'drop', id: time.idOf(one) });
  assert.equal(titles('2027-01-14'), '');
  gone.undo();
  assert.equal(titles('2027-01-14'), 'Dal server');
  assert.equal(store.find(one.id, null).title, 'Dal server');
  assert.equal(store.find('altro', null), undefined);
});

test('un mese non arrivato si dice, si riprova dopo un po\' o quando lo si chiede; ciò che c\'era resta', async (t) => {
  const real = Date.now;
  t.after(() => void (Date.now = real));
  let shift = 0;
  Date.now = () => real() + shift;
  const { store, asked, titles, windows } = memory(t);
  store.want(month('2027-01'));
  await asked[0]!.fail();
  await asked[1]!.answer([]);
  assert.match(store.failure(month('2027-01')).message, /rete/);
  assert.equal(store.failure(month('2027-02')), null);
  windows();
  store.wake();
  assert.deepEqual(windows(), [], 'non a ogni movimento');
  shift = 16_000;
  store.wake();
  assert.deepEqual(asked.map(({ from }) => from), ['2026-12-01'], 'dopo un quarto di minuto sì');
  await asked[0]!.answer([span('2027-01-13T09:00', '2027-01-13T10:00')]);
  assert.equal(store.failure(month('2027-01')), null);
  windows();
  // Un aggiornamento che non arriva non cancella ciò che si vede, e non è un mese mancante.
  store.refresh();
  for (const one of [...asked]) await one.fail();
  assert.deepEqual([titles('2027-01-13'), store.failure(month('2027-01'))], ['Riunione', null]);
  windows();
  store.refresh();
  assert.equal(windows().length, 2, '"Riprova" riprova subito');
  // Dopo cinque minuti senza risposte si rilegge tutto.
  const quiet = memory(t);
  quiet.store.want(month('2027-01'));
  for (const one of [...quiet.asked]) await one.answer([]);
  quiet.windows();
  quiet.store.wake();
  assert.deepEqual(quiet.windows(), []);
  shift += 5 * 60_000 + 1;
  quiet.store.wake();
  assert.equal(quiet.windows().length, 2);
});

test('la memoria non cresce per sempre, e in un altro fuso i giorni si rifanno', async (t) => {
  const { store, asked, titles, windows } = memory(t);
  for (let i = 0; i < 80; i += 3) {
    store.want(month('2027-01') + i);
    for (const one of asked.splice(0)) await one.answer([]);
  }
  assert.ok(!store.isLoaded(month('2027-01')) && store.isLoaded(month('2027-01') + 78), 'si lasciano andare i più lontani');
  store.want(month('2027-01'));
  await asked[0]!.answer([span('2027-01-13T03:00', '2027-01-13T04:00')]);
  await asked[1]!.answer([]);
  windows();
  store.move('America/New_York');
  assert.deepEqual([titles('2027-01-12'), titles('2027-01-13')], ['Riunione', ''], 'le stesse ore, contate da là');
  assert.ok(asked.length > 0 && asked.every(({ tz }) => tz === 'America/New_York'));
});

test('ciò che i filtri nascondono non si conta, e ciò che compare in più giorni si prende una volta', async (t) => {
  const { store, asked, titles } = memory(t);
  store.want(month('2027-01'));
  const night = span('2027-01-13T22:00', '2027-01-14T02:00', { title: 'Notte' });
  await asked[0]!.answer([night, allDay('2027-01-12', '2027-01-15', { title: 'Fiera', owner_id: BEA }), night]);
  assert.equal(titles('2027-01-14'), 'Fiera,Notte', 'nemmeno se il server lo ripete');
  assert.equal(store.between(dayNumber('2027-01-11'), dayNumber('2027-01-17')).length, 2);
  store.use({ only: [ME], except: [], classes: [] });
  assert.equal(titles('2027-01-14'), 'Notte');
  assert.ok(!store.isEmpty(month('2027-01')));
  store.use({ only: [LUCA], except: [], classes: [] });
  assert.ok(store.isEmpty(month('2027-01')));
  assert.equal(instant(ROME, dayNumber('2027-01-13'), 22 * 60), night.start);
});
