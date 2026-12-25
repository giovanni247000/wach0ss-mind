import { strict as assert } from 'node:assert';
import { request } from 'node:http';
import { test, type TestContext } from 'node:test';
import { purgeDeletedEvents, searchEvents } from '../src/calendar/model.ts';
import { newId } from '../src/core/ids.ts';
import type { AuthUser } from '../src/core/router.ts';
import { startNass, type Client, type Nass } from './help.ts';

// Il calendario attraverso le rotte: che cosa si può mandare, che cosa torna, a chi arriva il segnale. Permessi e regole di ricorrenza hanno i loro test.

const ZURICH = 'Europe/Zurich';
const DAY = 86_400_000;
const HOUR = 3_600_000;
const at = (text: string): number => Date.parse(text);

interface Stage {
  nass: Nass;
  clock: { now: number };
  bea: Client;
  ciro: Client;
  dina: Client;
  studio: string;
  privato: string;
}
/** Bea e Ciro lavorano in Studio; Dina di Privato vede solo "Occupato". */
async function stage(t: TestContext): Promise<Stage> {
  const clock = { now: at('2026-12-24T12:00+01:00') };
  const nass = await startNass(t, { now: () => clock.now });
  const [bea, ciro, dina] = [nass.user('bea'), nass.user('ciro'), nass.user('dina')];
  const studio = nass.klass('calendar', 'Studio', { [bea.id]: 'va**', [ciro.id]: 'va**' });
  const privato = nass.klass('calendar', 'Privato', { [bea.id]: 'vaoo', [dina.id]: 'vaoo' }, { scope: 'busy' });
  return { nass, clock, bea, ciro, dina, studio, privato };
}
const meeting = (classId: string, more: object = {}): Record<string, any> => ({
  title: 'Riunione', class_id: classId, all_day: false, start: at('2026-12-24T15:00+01:00'), end: at('2026-12-24T16:00+01:00'), tz: ZURICH, ...more,
});
/** Tutti i giovedì alle 9 dal 3 dicembre. */
const weekly = (classId: string, more: object = {}): Record<string, any> => meeting(classId, {
  title: 'Punto', start: at('2026-12-03T09:00+01:00'), end: at('2026-12-03T10:00+01:00'), recurrence: { freq: 'weekly', interval: 1, weekdays: ['th'] }, ...more,
});
const make = (client: Client, body: object): Promise<any> => client.ok(201, 'POST', '/calendar/events', body);
const read = (client: Client, id: string): Promise<any> => client.ok(200, 'GET', `/calendar/events/${id}`);
const change = (client: Client, id: string, body: object): Promise<any> => client.ok(200, 'PATCH', `/calendar/events/${id}`, body);
const dates = async (client: Client, from: string, to: string, more = ''): Promise<any[]> =>
  (await client.ok(200, 'GET', `/calendar/occurrences?from=${from}&to=${to}&tz=${ZURICH}${more}`)).items;
const search = async (client: Client, query: string): Promise<any[]> => (await client.ok(200, 'GET', `/calendar/search?${new URLSearchParams({ query })}`)).items;
const fieldsOf = (reply: { status: number; body: any }): string[] => (assert.equal(reply.status, 422, JSON.stringify(reply.body)), Object.keys(reply.body.error.details.fields));

test('un evento nuovo: valori predefiniti, testi puliti, campi sconosciuti ignorati', async (t) => {
  const { clock, bea, studio } = await stage(t);
  const plain = await make(bea, { ...meeting(studio), owner_id: 'qualcun altro', id: newId(), rev: 40, can: { edit: false }, deleted_at: 1 });
  assert.deepEqual(plain, {
    id: plain.id, owner_id: bea.id, class_id: studio, title: 'Riunione', location: '', notes: '', all_day: false, start: at('2026-12-24T15:00+01:00'), end: at('2026-12-24T16:00+01:00'),
    start_date: null, end_date: null, tz: ZURICH, recurrence: null, reminders: [], guests: [], rev: 1, created_at: clock.now, updated_at: clock.now, can: { edit: true, delete: true },
  });
  assert.deepEqual(await read(bea, plain.id), plain);

  const odd = await make(bea, meeting(studio, {
    title: '  Cena\ncon\tnonna 👨‍👩‍👧‍👦\u0000 ', location: '‫בית קפה‬\u2028', notes: 'riga uno\n\n\triga due\u0000\u0007 ',
    reminders: [60, 10, 60], start: at('2026-12-24T15:00:42.700+01:00'), tz: 'europe/zurich',
  }));
  assert.deepEqual([odd.title, odd.location, odd.notes, odd.reminders], ['Cena con nonna 👨‍👩‍👧‍👦', '‫בית קפה‬', 'riga uno\n\n\triga due', [60, 10]]);
  assert.deepEqual([odd.start, odd.tz], [at('2026-12-24T15:00+01:00'), ZURICH], 'i secondi si tolgono, il fuso si scrive come va scritto');

  const day = await make(bea, meeting(studio, { all_day: true, start_date: '2026-12-24', end_date: '2026-12-26', reminders: [-540, 1440] }));
  // Gli orari di un evento di tutto il giorno si ignorano.
  assert.deepEqual([day.start, day.end, day.start_date, day.end_date, day.reminders], [null, null, '2026-12-24', '2026-12-26', [-540, 1440]]);
});

test('tipi sbagliati e limiti: 422 con il nome del campo, e non si salva niente', async (t) => {
  const { nass, bea, studio } = await stage(t);
  const event = await make(bea, meeting(studio));
  const wrong: [field: string, values: unknown[]][] = [
    ['title', [5, null, '', '   ', '\u0000\n', ['a'], 'x'.repeat(301)]],
    ['class_id', [5, null, '', 'x', newId(), "' OR 1=1 --"]],
    ['all_day', ['sì', 1, null]],
    ['tz', [null, 5, '', 'Marte/Olimpo', '+02:00', 'UTC+2', '../etc/passwd', 'x'.repeat(5000)]],
    ['location', [5, {}, 'x'.repeat(301)]],
    ['notes', [5, [], 'x'.repeat(10_001)]],
    ['start', ['2026-12-24', 1.5, true, null, 1e15, -1e15, at('1899-12-31T12:00Z'), at('2201-01-02T00:00Z')]],
    ['end', [at('2026-12-24T14:59+01:00'), {}, null]],
    ['reminders', [5, ['10'], [1.5], [null], [1, 2, 3, 4, 5, 6], [-10], [40_321]]],
    ['guest_ids', ['x', [5], ['x'], [newId()], [null]]],
    ['recurrence', [5, 'daily', []]],
  ];
  for (const [field, values] of wrong) {
    for (const value of values) {
      const why = `${field}: ${JSON.stringify(value)?.slice(0, 60)}`;
      assert.deepEqual(fieldsOf(await bea.post('/calendar/events', { ...meeting(studio), [field]: value })), [field], `nuovo, ${why}`);
      assert.deepEqual(fieldsOf(await bea.patch(`/calendar/events/${event.id}`, { [field]: value })), [field], `modifica, ${why}`);
    }
  }
  const rules: [object, string][] = [
    [{ freq: 'hourly', interval: 1 }, 'recurrence.freq'], [{ interval: 1 }, 'recurrence.freq'],
    [{ freq: 'daily', interval: 0 }, 'recurrence.interval'], [{ freq: 'daily', interval: 100 }, 'recurrence.interval'],
    [{ freq: 'daily', interval: '1' }, 'recurrence.interval'], [{ freq: 'weekly', weekdays: ['lun'] }, 'recurrence.weekdays'], [{ freq: 'weekly', weekdays: 'mo' }, 'recurrence.weekdays'],
    [{ freq: 'monthly', month_mode: 'x' }, 'recurrence.month_mode'], [{ freq: 'monthly', month_day: 32 }, 'recurrence.month_day'], [{ freq: 'monthly', month_day: 0 }, 'recurrence.month_day'],
    [{ freq: 'daily', until: '2027-02-30' }, 'recurrence.until'], [{ freq: 'daily', until: '2027-06-30T00:00:00Z' }, 'recurrence.until'], [{ freq: 'daily', until: 5 }, 'recurrence.until'],
    [{ freq: 'daily', count: 1000 }, 'recurrence.count'], [{ freq: 'daily', count: 0 }, 'recurrence.count'], [{ freq: 'daily', count: 3, until: '2027-01-01' }, 'recurrence.count'],
    [{ freq: 'daily', until: '2026-12-01' }, 'recurrence'],
  ];
  for (const [recurrence, field] of rules) {
    assert.deepEqual(fieldsOf(await bea.post('/calendar/events', meeting(studio, { recurrence }))), [field], JSON.stringify(recurrence));
    assert.deepEqual(fieldsOf(await bea.patch(`/calendar/events/${event.id}`, { recurrence })), [field], JSON.stringify(recurrence));
  }
  for (const [field, value] of [['start_date', '2026-12-32'], ['start_date', '24/12/2026'], ['end_date', '2026-12-23'], ['end_date', null], ['start_date', 5]] as const) {
    const body = meeting(studio, { all_day: true, start_date: '2026-12-24', end_date: '2026-12-24', [field]: value });
    assert.deepEqual(fieldsOf(await bea.post('/calendar/events', body)), [field], `${field}: ${value}`);
  }
  assert.deepEqual(fieldsOf(await bea.post('/calendar/events', {})), ['title', 'class_id', 'all_day', 'tz'], 'tutti gli errori insieme');
  assert.deepEqual(fieldsOf(await bea.patch(`/calendar/events/${event.id}`, { scope: 'tutto' })), ['scope']);
  assert.deepEqual(fieldsOf(await bea.patch(`/calendar/events/${event.id}`, { rev: '1' })), ['rev']);
  assert.deepEqual(await read(bea, event.id), event);
  assert.equal(nass.ctx.db.get('SELECT count(*) AS n FROM events')!['n'], 1);

  const long = await make(bea, meeting(studio, { title: '😀'.repeat(150), location: 'x'.repeat(300), notes: 'è'.repeat(10_000), reminders: [0, 1, 2, 3, 40_320] }));
  assert.deepEqual([long.title.length, long.location.length, long.notes.length, long.reminders.length], [300, 300, 10_000, 5]);
  const day = { all_day: true, start_date: '2026-12-24', end_date: '2026-12-24' };
  const year = { start: at('2026-01-01T09:00+01:00'), end: at('2027-01-02T09:00+01:00'), recurrence: { freq: 'yearly', interval: 2 } };
  for (const [more, status] of [
    [{ reminders: [-1] }, 422], [{ ...day, reminders: [-1439, 40_320] }, 201], [{ ...day, reminders: [-1440] }, 422], [{ ...day, reminders: [40_321] }, 422],
    [year, 201], [{ ...year, end: year.end + 60_000 }, 422], [{ ...year, end: year.end + 60_000, recurrence: null }, 201],
  ] as const) assert.equal((await bea.post('/calendar/events', meeting(studio, more))).status, status, JSON.stringify(more));
});

test('i parametri degli elenchi: obbligatori, controllati, al massimo 400 giorni', async (t) => {
  const { bea } = await stage(t);
  const ask = (query: string): Promise<any> => bea.get(`/calendar/occurrences?${query}`);
  const good = `from=2026-12-01&to=2026-12-31&tz=${ZURICH}`;
  assert.deepEqual((await ask(good)).body, { items: [] });
  assert.deepEqual((await ask(`${good}&class=&owner=`)).body, { items: [] }, 'un filtro vuoto è come se non ci fosse');
  for (const [query, field] of [
    ['', 'tz'], ['from=2026-12-01&to=2026-12-31', 'tz'], ['from=2026-12-01&to=2026-12-31&tz=%2B02:00', 'tz'],
    [`to=2026-12-31&tz=${ZURICH}`, 'from'], [`from=2026-12-01&tz=${ZURICH}`, 'to'], [`from=2026-12-01&to=2026-11-30&tz=${ZURICH}`, 'to'],
    [`from=2026-01-01&to=2027-02-05&tz=${ZURICH}`, 'to'], [`from=1899-12-31&to=1900-01-02&tz=${ZURICH}`, 'from'], [`${good}&class=x`, 'class'],
    [`${good}&class=${newId()}&class=x`, 'class'], [`${good}&owner=%00`, 'owner'], [`${good}&owner=${newId()}&owner=${newId()}`, 'owner'],
  ] as const) assert.deepEqual(fieldsOf(await ask(query)), [field], query);
  for (const id of ['x', '..%2F..', '%00', 'x'.repeat(4000), '%F0%9F%98%80']) {
    assert.equal((await bea.get(`/calendar/events/${id}`)).body.error.message, 'Appuntamento non trovato.', id.slice(0, 20));
  }
  for (const [from, to] of [['1900-01-01', '1900-12-31'], ['2200-01-01', '2200-12-31']]) assert.deepEqual(await dates(bea, from!, to!), [], 'ai bordi del calendario');
});

test('una modifica cambia solo i campi mandati; null svuota; ripetere ciò che c\'è non conta come modifica', async (t) => {
  const { nass, clock, bea, ciro, studio } = await stage(t);
  const event = await make(bea, meeting(studio, { location: 'Sala', notes: 'Portare i disegni', reminders: [10], guest_ids: [ciro.id] }));
  clock.now += 1000;
  const renamed = await change(bea, event.id, { title: 'Riunione lunga' });
  assert.deepEqual(renamed, { events: [{ ...event, title: 'Riunione lunga', rev: 2, updated_at: clock.now }], occurrence: { id: event.id, occurrence: null } });
  const emptied = (await change(bea, event.id, { location: null, notes: null, reminders: null, guest_ids: null })).events[0];
  assert.deepEqual([emptied.location, emptied.notes, emptied.reminders, emptied.guests, emptied.rev], ['', '', [], [], 3]);

  const live = await ciro.live();
  nass.ctx.db.run('DELETE FROM activity');
  clock.now += 1000;
  for (const same of [
    {}, { title: 'Riunione lunga' }, { start: event.start, end: event.end }, { start: event.start + 30_000, end: event.end }, { all_day: false, tz: ZURICH },
    { recurrence: null }, { guest_ids: [] }, { guest_ids: [bea.id] },
    { class_id: studio, notes: '', scope: 'one', occurrence: 'niente', guest_ids: [] },
  ]) assert.deepEqual((await change(bea, event.id, same)).events, [emptied], JSON.stringify(same));
  assert.deepEqual([await live.drain(), nass.ctx.db.get('SELECT count(*) AS n FROM activity')!['n']], [[], 0], 'né segnali né righe nel registro');
  live.close();
  // A Monrovia fino al 1972 l'ora aveva anche i secondi: nella notte del cambio le 0:15 diventarono le 0:59:30, e rimandarle non sposta la serie.
  const old = await make(bea, meeting(studio, {
    tz: 'Africa/Monrovia', start: at('1972-01-05T00:59:30Z'), end: at('1972-01-05T01:59:30Z'), recurrence: { freq: 'daily', interval: 1, count: 5 },
  }));
  const night = await bea.ok(200, 'GET', `/calendar/events/${old.id}/occurrence?key=1972-01-07T00:15`);
  assert.equal(night.start, at('1972-01-07T00:59:30Z'));
  assert.deepEqual((await change(bea, old.id, { scope: 'all', occurrence: night.occurrence, start: night.start, end: night.end })).events, [old]);

  const allDay = (await change(bea, event.id, { all_day: true, start_date: '2026-12-24', end_date: '2026-12-25', reminders: [-540] })).events[0];
  assert.deepEqual([allDay.start, allDay.end, allDay.start_date, allDay.end_date, allDay.reminders], [null, null, '2026-12-24', '2026-12-25', [-540]]);
  assert.deepEqual(fieldsOf(await bea.patch(`/calendar/events/${event.id}`, { all_day: false })), ['start'], 'tornando a un orario bisogna dire quale');
  assert.deepEqual(fieldsOf(await bea.patch(`/calendar/events/${event.id}`, { all_day: false, start: event.start, end: event.end, reminders: [-540] })), ['reminders']);
});

test('allungare la data slittata con l\'ora legale non sposta l\'inizio di tutte le altre', async (t) => {
  const { bea, studio } = await stage(t);
  const { id } = await make(bea, meeting(studio, { start: at('2026-03-27T02:30+01:00'), end: at('2026-03-27T03:30+01:00'), recurrence: { freq: 'daily', interval: 1 } }));
  const hours = async (day: string): Promise<string[]> => (await dates(bea, day, day)).map((date) =>
    [date.start, date.end].map((time) => new Date(time).toLocaleTimeString('it', { timeZone: ZURICH, timeStyle: 'short' })).join('-'));
  assert.deepEqual([await hours('2026-03-28'), await hours('2026-03-29')], [['02:30-03:30'], ['03:30-04:30']]);
  const night = { scope: 'all', occurrence: '2026-03-29T02:30' };
  // Sullo schermo si vede 3:30: si cambia solo la fine, alle 5.
  await change(bea, id, { ...night, start: at('2026-03-29T03:30+02:00'), end: at('2026-03-29T05:00+02:00') });
  assert.deepEqual([await hours('2026-03-28'), await hours('2026-03-29'), await hours('2026-03-30')], [['02:30-05:00'], ['03:30-05:00'], ['02:30-05:00']]);
  // E se si cambia solo l'inizio, resta la fine.
  await change(bea, id, { ...night, start: at('2026-03-29T04:00+02:00'), end: at('2026-03-29T05:00+02:00') });
  assert.deepEqual([await hours('2026-03-28'), await hours('2026-03-29'), await hours('2026-03-30')], [['04:00-05:00'], ['04:00-05:00'], ['04:00-05:00']]);
});

test('chi parte da una versione vecchia riceve un conflitto; due modifiche insieme non si sovrascrivono', async (t) => {
  const { bea, ciro, studio } = await stage(t);
  const { id } = await make(bea, weekly(studio));
  const patch = (client: Client, body: object): Promise<any> => client.patch(`/calendar/events/${id}`, body);
  assert.equal((await patch(bea, { title: 'Uno', rev: 1 })).status, 200);
  const late = await patch(ciro, { title: 'Due', rev: 1 });
  assert.deepEqual([late.status, late.body.error.code, late.body.error.details], [409, 'conflict', { current_rev: 2 }]);
  assert.equal((await patch(ciro, { title: 'Uno', rev: 1 })).status, 409, 'il conflitto viene prima di ogni altro controllo');
  assert.equal((await patch(ciro, { start: 5, end: 1, occurrence: 'x', rev: 1 })).status, 409);
  assert.equal((await patch(ciro, { location: 'Sala', rev: null })).status, 200, 'senza versione vale l\'ultimo che arriva');

  for (let round = 0; round < 5; round++) {
    const { rev } = await read(bea, id);
    const replies = await Promise.all([bea, ciro, bea, ciro].map((client, i) => patch(client, { title: `Giro ${round}.${i}`, rev })));
    assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 409, 409, 409]);
    assert.equal((await read(bea, id)).title, replies.find((reply) => reply.status === 200).body.events[0].title);
  }

  // La stessa divisione chiesta due volte (la prima risposta si è persa): la data non è più nella serie vecchia, e non ne nasce una terza.
  const split = { scope: 'following', occurrence: '2026-12-31T09:00', title: 'Da qui' };
  assert.deepEqual((await Promise.all([patch(bea, split), patch(bea, split)])).map((reply) => reply.status).sort(), [200, 404]);
  assert.deepEqual((await dates(bea, '2026-12-24', '2027-01-07')).map((date) => date.title), [(await read(bea, id)).title, 'Da qui', 'Da qui']);
});

test('una richiesta che si interrompe a metà non cambia niente', async (t) => {
  const { nass, bea, studio } = await stage(t);
  const event = await make(bea, meeting(studio));
  const url = new URL(`${nass.base}/api/v1/calendar/events/${event.id}`);
  await new Promise<void>((resolve) => {
    const half = request(url, { method: 'PATCH', headers: { Authorization: `Bearer ${bea.token}`, 'Content-Type': 'application/json', 'Content-Length': 1000 } });
    half.on('error', () => resolve());
    half.write('{"title":"Mai arrivato"');
    setTimeout(() => half.destroy(), 50);
  });
  assert.deepEqual(await read(bea, event.id), event);
});

test('gli invitati: solo persone attive, mai chi possiede l\'evento, al massimo 50', async (t) => {
  const { nass, bea, ciro, dina, studio } = await stage(t);
  const { id } = await make(bea, meeting(studio, { guest_ids: [ciro.id, bea.id, ciro.id] }));
  assert.deepEqual((await read(bea, id)).guests, [{ user_id: ciro.id, status: 'pending' }]);
  const refused = await bea.patch(`/calendar/events/${id}`, { guest_ids: [ciro.id, newId()] });
  nass.ctx.db.run('UPDATE users SET active = 0 WHERE id IN (?, ?)', dina.id, ciro.id);
  const disabled = await bea.patch(`/calendar/events/${id}`, { guest_ids: [ciro.id, dina.id] });
  assert.deepEqual(fieldsOf(refused), ['guest_ids']);
  assert.deepEqual(disabled.body, refused.body, 'chi è sospeso e chi non esiste danno la stessa risposta');
  const eva = nass.user('eva');
  const kept = (await change(bea, id, { guest_ids: [ciro.id, eva.id] })).events[0].guests.map((guest: any) => guest.user_id);
  assert.deepEqual(kept, [ciro.id, eva.id], "chi c'era già resta anche se ora è sospeso");

  const crowd = Array.from({ length: 51 }, (_, i) => nass.user(`p${i}`).id);
  assert.deepEqual(fieldsOf(await bea.patch(`/calendar/events/${id}`, { guest_ids: crowd })), ['guest_ids']);
  assert.equal((await change(bea, id, { guest_ids: [...crowd.slice(1), bea.id] })).events[0].guests.length, 50, 'il proprietario non conta');
});

test('le risposte: solo la propria, conservate finché non cambia l\'orario', async (t) => {
  const { nass, clock, bea, ciro, dina, studio } = await stage(t);
  const { id } = await make(bea, weekly(studio, { guest_ids: [ciro.id, dina.id] }));
  const answer = (client: Client, status: unknown): Promise<any> => client.post(`/calendar/events/${id}/respond`, { status });
  const guests = async (event = id): Promise<Record<string, string>> =>
    Object.fromEntries((await read(bea, event)).guests.map((guest: any) => [guest.user_id === ciro.id ? 'ciro' : 'dina', guest.status]));
  for (const wrong of ['sì', null, 5, undefined]) assert.deepEqual(fieldsOf(await answer(ciro, wrong)), ['status']);
  assert.equal((await answer(bea, 'accepted')).status, 403);
  for (const status of ['tentative', 'declined', 'pending', 'accepted']) {
    const reply = await answer(ciro, status);
    assert.deepEqual([reply.status, reply.body.rev, reply.body.guests.find((guest: any) => guest.user_id === ciro.id).status], [200, 1, status]);
  }
  assert.equal(nass.ctx.db.get('SELECT responded_at FROM event_guests WHERE event_id = ? AND user_id = ?', id, ciro.id)!['responded_at'], clock.now);
  await answer(dina, 'declined');
  assert.equal((await read(dina, id)).title, 'Punto', 'chi ha rifiutato lo vede ancora');

  const thursday = { scope: 'all', occurrence: '2026-12-31T09:00' };
  await change(bea, id, { ...thursday, title: 'Punto della settimana' });
  await change(bea, id, { scope: 'one', occurrence: '2026-12-31T09:00', start: at('2026-12-31T11:00+01:00'), end: at('2026-12-31T12:00+01:00') });
  assert.deepEqual(await guests(), { ciro: 'accepted', dina: 'declined' });
  // Ciro sposta tutta la serie: la sua risposta resta, gli altri devono rispondere di nuovo.
  await change(ciro, id, { scope: 'all', occurrence: '2026-12-24T09:00', start: at('2026-12-24T10:00+01:00'), end: at('2026-12-24T11:00+01:00') });
  assert.deepEqual(await guests(), { ciro: 'accepted', dina: 'pending' });
  await answer(dina, 'accepted');
  const { events } = await change(bea, id, { scope: 'following', occurrence: '2027-01-07T10:00', start: at('2027-01-08T10:00+01:00'), end: at('2027-01-08T11:00+01:00') });
  assert.deepEqual([await guests(), await guests(events[1].id)], [{ ciro: 'accepted', dina: 'accepted' }, { ciro: 'pending', dina: 'pending' }]);
  assert.equal(nass.ctx.db.get("SELECT count(*) AS n FROM event_guests WHERE (status = 'pending') <> (responded_at IS NULL)")!['n'], 0);
});

test('chi riceve un appuntamento a cui era invitato ne è il proprietario e basta', async (t) => {
  const { nass, bea, ciro, dina, studio } = await stage(t);
  const { id } = await make(bea, meeting(studio, { guest_ids: [ciro.id, dina.id] }));
  nass.ctx.db.run('UPDATE events SET owner_id = ? WHERE id = ?', ciro.id, id);
  assert.deepEqual((await read(ciro, id)).guests, [{ user_id: dina.id, status: 'pending' }]);
  assert.deepEqual((await ciro.ok(200, 'GET', '/calendar/invites')).items, []);
  assert.equal((await ciro.post(`/calendar/events/${id}/respond`, { status: 'accepted' })).status, 403);
});

test('gli inviti senza risposta, finché hanno una data non finita', async (t) => {
  const { nass, clock, bea, ciro, studio } = await stage(t);
  const invited = async (): Promise<any[]> => {
    const { items } = await nass.login(ciro.id).ok(200, 'GET', '/calendar/invites');
    return items.map((item: any) => [item.title, item.occurrence ?? item.start ?? item.start_date]);
  };
  const later = await make(bea, meeting(studio, { guest_ids: [ciro.id] }));
  await make(bea, meeting(studio, { title: 'Finita', start: at('2026-12-24T10:00+01:00'), end: at('2026-12-24T11:00+01:00'), guest_ids: [ciro.id] }));
  await make(bea, meeting(studio, { title: 'In corso', start: at('2026-12-24T11:00+01:00'), end: at('2026-12-24T13:00+01:00'), guest_ids: [ciro.id] }));
  await make(bea, meeting(studio, { title: 'Oggi', all_day: true, start_date: '2026-12-24', end_date: '2026-12-24', guest_ids: [ciro.id] }));
  const yesterday = { all_day: true, start_date: '2026-12-22', end_date: '2026-12-23', guest_ids: [ciro.id] };
  await make(bea, meeting(studio, { title: 'Ieri', ...yesterday }));
  await make(bea, meeting(studio, { title: 'Ieri, ma laggiù è ancora ieri', ...yesterday, tz: 'Etc/GMT+12' }));
  await make(bea, meeting(studio, { title: 'Adesso', start: clock.now, end: clock.now, guest_ids: [ciro.id] }));
  await make(bea, weekly(studio, { guest_ids: [ciro.id] }));
  await make(bea, meeting(studio, { title: 'Non per lui' }));
  const dropped = await make(bea, meeting(studio, { title: 'Annullata', guest_ids: [ciro.id] }));
  await bea.ok(204, 'DELETE', `/calendar/events/${dropped.id}`);
  assert.deepEqual(await invited(), [
    ['Ieri, ma laggiù è ancora ieri', '2026-12-22'], ['Oggi', '2026-12-24'], ['In corso', at('2026-12-24T11:00+01:00')], ['Adesso', clock.now], ['Riunione', later.start],
    ['Punto', '2026-12-31T09:00'],
  ]);
  await ciro.ok(200, 'POST', `/calendar/events/${later.id}/respond`, { status: 'tentative' });
  assert.equal((await invited()).length, 5);
  clock.now += 400 * DAY;
  assert.deepEqual(await invited(), [['Punto', '2028-02-03T09:00']]);
});

test('una data sola: con la chiave, senza, spostata, eliminata', async (t) => {
  const { nass, clock, bea, studio } = await stage(t);
  const { id } = await make(bea, weekly(studio, { recurrence: { freq: 'weekly', interval: 1, weekdays: ['th'], count: 6 } }));
  const one = (query = '', client = bea): Promise<any> => client.get(`/calendar/events/${id}/occurrence${query}`);
  assert.equal((await one()).body.occurrence, '2026-12-31T09:00');
  await change(bea, id, { scope: 'one', occurrence: '2026-12-31T09:00', start: at('2027-01-20T09:00+01:00'), end: at('2027-01-20T10:00+01:00'), title: 'Spostato' });
  await bea.ok(204, 'DELETE', `/calendar/events/${id}?scope=one&occurrence=2027-01-07T09:00`);
  const moved = (await one('?key=2026-12-31T09:00')).body;
  assert.deepEqual([moved.title, moved.start, moved.exception, moved.access, 'created_at' in moved], ['Spostato', at('2027-01-20T09:00+01:00'), true, 'full', false]);
  assert.deepEqual(moved, (await dates(bea, '2027-01-20', '2027-01-20'))[0]);
  assert.equal((await one('?key=')).body.occurrence, '2026-12-31T09:00', 'una chiave vuota è come nessuna: non finita resta solo quella spostata');
  for (const key of ['2027-01-07T09:00', '2027-01-08T09:00', '2027-01-14', 'x', '2027-01-14T09:00:00', '9999-99-99T99:99', '%00']) {
    const reply = await one(`?key=${key}`);
    assert.deepEqual([reply.status, reply.body.error.message], [404, 'Questa data non esiste più.'], key);
  }
  clock.now += 100 * DAY;
  assert.equal((await one('', nass.login(bea.id))).body.occurrence, '2026-12-31T09:00', 'tutte passate: l\'ultima, che è quella spostata');
  const single = await make(bea, meeting(studio));
  const found = await bea.ok(200, 'GET', `/calendar/events/${single.id}/occurrence?key=2020-01-01`);
  assert.deepEqual([found.occurrence, found.start], [null, single.start]);
});

test('eliminare una data, il seguito, tutto; ripristinare entro trenta giorni', async (t) => {
  const { nass, clock, bea, studio } = await stage(t);
  const { id } = await make(bea, weekly(studio, { recurrence: { freq: 'weekly', interval: 1, weekdays: ['th'], count: 4 } }));
  const remove = (query: string): Promise<any> => bea.delete(`/calendar/events/${id}${query}`);
  const keys = async (): Promise<string[]> => (await dates(bea, '2026-12-01', '2027-02-28')).map((date) => date.occurrence);
  for (const query of ['?scope=', '?scope=tutto', '?scope=one', '?scope=following', '?scope=one&occurrence=']) assert.equal((await remove(query)).status, 422, query);
  for (const query of ['?scope=one&occurrence=2026-12-25T09:00', '?scope=following&occurrence=x']) assert.equal((await remove(query)).status, 404, query);
  assert.equal((await keys()).length, 4);

  await change(bea, id, { scope: 'one', occurrence: '2026-12-10T09:00', title: 'Speciale' });
  assert.equal((await remove('?scope=one&occurrence=2026-12-03T09:00')).status, 204);
  assert.equal((await remove('?scope=one&occurrence=2026-12-03T09:00')).status, 404, 'già eliminata');
  assert.equal((await remove('?scope=following&occurrence=2026-12-17T09:00')).status, 204);
  assert.deepEqual(await keys(), ['2026-12-10T09:00']);
  const { rev } = await read(bea, id);
  // Eliminare l'ultima data elimina l'evento, che così si può ripristinare.
  assert.equal((await remove('?scope=one&occurrence=2026-12-10T09:00')).status, 204);
  assert.equal((await bea.get(`/calendar/events/${id}`)).status, 404);
  assert.equal((await remove('')).status, 404);
  assert.equal((await bea.patch(`/calendar/events/${id}`, { title: 'x' })).status, 404);
  assert.deepEqual([await keys(), await search(bea, 'speciale')], [[], []]);
  assert.equal((await bea.ok(200, 'POST', `/calendar/events/${id}/restore`)).rev, rev);
  assert.deepEqual((await dates(bea, '2026-12-01', '2027-02-28')).map((date) => date.title), ['Speciale']);
  assert.equal((await bea.ok(200, 'POST', `/calendar/events/${id}/restore`)).id, id, 'ripristinarlo due volte non è un errore');

  const other = await make(bea, meeting(studio));
  await bea.ok(204, 'DELETE', `/calendar/events/${id}`);
  clock.now += 30 * DAY - 1;
  assert.equal(purgeDeletedEvents(nass.ctx), 0);
  await bea.ok(200, 'POST', `/calendar/events/${id}/restore`);
  await bea.ok(204, 'DELETE', `/calendar/events/${id}`);
  clock.now += 30 * DAY;
  assert.equal((await bea.post(`/calendar/events/${id}/restore`)).status, 404);
  assert.equal(purgeDeletedEvents(nass.ctx), 1);
  assert.equal(nass.ctx.db.get('SELECT count(*) AS n FROM event_exceptions')!['n'], 0);
  assert.deepEqual((await read(bea, other.id)).id, other.id);

  // Se intanto la classe è diventata privata, il registro non torna a dire il titolo nemmeno quando l'evento non c'è più.
  const titles = (): unknown[] => nass.ctx.db.all('SELECT target_name FROM activity WHERE target_id = ? AND target_name IS NOT NULL', other.id);
  await bea.ok(204, 'DELETE', `/calendar/events/${other.id}`);
  assert.equal(titles().length, 2);
  nass.ctx.db.run("UPDATE classes SET scope = 'busy' WHERE id = ?", studio);
  clock.now += 30 * DAY;
  assert.equal(purgeDeletedEvents(nass.ctx), 1);
  assert.deepEqual(titles(), []);
});

test('gli elenchi: date spostate dentro e fuori, a cavallo, senza durata; ordine', async (t) => {
  const { bea, studio } = await stage(t);
  const { id } = await make(bea, weekly(studio));
  // Una data lontana finisce nella settimana di Natale; quella della vigilia va a cinque anni da lì.
  await change(bea, id, { scope: 'one', occurrence: '2028-06-15T09:00', start: at('2026-12-23T09:00+01:00'), end: at('2026-12-23T10:00+01:00') });
  await change(bea, id, { scope: 'one', occurrence: '2026-12-24T09:00', start: at('2031-12-24T09:00+01:00'), end: at('2031-12-24T10:00+01:00') });
  const seen = async (from: string, to = from): Promise<string[]> => (await dates(bea, from, to)).map((date) => date.occurrence ?? date.title);
  assert.deepEqual([await seen('2026-12-23'), await seen('2026-12-24'), await seen('2028-06-15'), await seen('2031-12-24')], [['2028-06-15T09:00'], [], [], ['2026-12-24T09:00']]);
  // Finita la serie, la data spostata oltre la fine resta dov'è.
  await change(bea, id, { scope: 'all', occurrence: '2026-12-31T09:00', recurrence: { freq: 'weekly', interval: 1, weekdays: ['th'], count: 10 } });
  assert.deepEqual([await seen('2031-12-24'), await seen('2026-12-23')], [['2026-12-24T09:00'], []]);

  await make(bea, meeting(studio, { title: 'Lungo', start: at('2026-11-01T00:00+01:00'), end: at('2027-03-01T00:00+01:00') }));
  await make(bea, meeting(studio, { title: 'Istante', start: at('2026-12-26T00:00+01:00'), end: at('2026-12-26T00:00+01:00') }));
  await make(bea, meeting(studio, { title: 'Mezzanotte', start: at('2026-12-25T22:00+01:00'), end: at('2026-12-26T00:00+01:00') }));
  await make(bea, meeting(studio, { title: 'Giornata', all_day: true, start_date: '2026-12-26', end_date: '2026-12-26' }));
  assert.deepEqual(await seen('2026-12-25'), ['Lungo', 'Mezzanotte']);
  assert.deepEqual(await seen('2026-12-26'), ['Lungo', 'Giornata', 'Istante'], 'a parità d\'inizio prima tutto il giorno');
  // Lo stesso giorno intero, chiesto da chi vive altrove.
  const elsewhere = async (tz: string): Promise<string[]> => {
    const { items } = await bea.ok(200, 'GET', `/calendar/occurrences?from=2026-12-26&to=2026-12-26&tz=${tz}`);
    return items.filter((date: any) => date.all_day).map((date: any) => date.title);
  };
  for (const tz of ['Pacific/Kiritimati', 'Pacific/Niue', 'Asia/Kathmandu', 'UTC']) assert.deepEqual(await elsewhere(tz), ['Giornata'], tz);
});

test('troppe date in una volta: un errore chiaro invece di una risposta enorme', async (t) => {
  const { nass, bea, studio } = await stage(t);
  const daily = { freq: 'daily', interval: 1 };
  const [from, to] = ['2026-01-01', '2027-02-04'];
  const ask = (last = to): Promise<any> => bea.get(`/calendar/occurrences?from=${from}&to=${last}&tz=${ZURICH}`);
  // Note lunghe, ripetute in ogni data: 12 serie bastano per 50 MB.
  const wordy = meeting(studio, { start: at('2020-01-01T09:00Z'), end: at('2020-01-01T10:00Z'), recurrence: daily, notes: 'x'.repeat(10_000) });
  const heavy = await Promise.all(Array.from({ length: 12 }, () => make(bea, wordy)));
  assert.deepEqual(fieldsOf(await ask()), ['to']);
  assert.equal((await ask('2026-02-28')).body.items.length, 12 * 59);
  for (const { id } of heavy) await change(bea, id, { notes: null });
  assert.equal((await ask()).body.items.length, 12 * 400);
  const columns = `owner_id, class_id, title, location, notes, all_day, start_at, end_at, start_date, end_date, tz, recurrence, start_local, end_local,
    span_start, span_end, reminders, search, created_at, updated_at`;
  const copy = (id: string, times: number): unknown => nass.ctx.db.run(
    `WITH RECURSIVE n(i) AS (VALUES (1) UNION ALL SELECT i + 1 FROM n WHERE i < ?)
     INSERT INTO events (id, ${columns}) SELECT lower(hex(randomblob(13))), ${columns} FROM n CROSS JOIN events WHERE id = ?`, times, id,
  );
  copy(heavy[0]!.id, 113);
  assert.equal((await ask()).body.items.length, 50_000);
  await make(bea, meeting(studio));
  const refused = await ask();
  assert.deepEqual([fieldsOf(refused), refused.body.error.message], [['to'], 'Ci sono troppi appuntamenti in questo periodo. Scegli meno giorni.']);
  // Serie senza date nel periodo, ma così tante da riempire l'elenco dei candidati: tagliarlo in silenzio nasconderebbe appuntamenti veri.
  const start = at('2020-06-01T09:00Z');
  copy((await make(bea, meeting(studio, { start, end: start + HOUR, recurrence: { freq: 'yearly', interval: 1 } }))).id, 50_000);
  assert.deepEqual(fieldsOf(await ask('2026-01-31')), ['to']);
});

test('la ricerca: senza accenti, su titolo, luogo e note, anche di una data sola', async (t) => {
  const { clock, bea, studio } = await stage(t);
  await make(bea, meeting(studio, { title: 'Perché no?', location: 'Caffè Città', notes: 'Portare il 100% dei disegni_finali' }));
  await make(bea, meeting(studio, { title: 'Vecchia riunione', start: clock.now - 40 * DAY, end: clock.now - 40 * DAY + HOUR }));
  const { id } = await make(bea, weekly(studio));
  await change(bea, id, { scope: 'one', occurrence: '2027-01-14T09:00', title: 'Punto con Berna' });
  await change(bea, id, { scope: 'one', occurrence: '2027-01-21T09:00', location: 'Ginevra' });
  const titles = async (query: string): Promise<string[]> => (await search(bea, query)).map((date) => date.title);
  assert.deepEqual(await titles('PERCHE'), ['Perché no?']);
  assert.deepEqual(await titles('citta caffe'), ['Perché no?']);
  assert.deepEqual(await titles('100% disegni_finali'), ['Perché no?']);
  for (const none of ['', '   ', '1%0', 'disegni%finali', '%', '_', '\\', 'assente', "' OR 1=1 --"]) {
    assert.deepEqual(await titles(none), none === '%' || none === '_' ? ['Perché no?'] : [], JSON.stringify(none));
  }
  assert.deepEqual((await search(bea, 'punto')).map((date) => date.occurrence), ['2026-12-31T09:00'], 'la prossima');
  assert.deepEqual((await search(bea, 'berna')).map((date) => [date.occurrence, date.title]), [['2027-01-14T09:00', 'Punto con Berna']], 'la data che lo dice, non la prossima');
  assert.deepEqual((await search(bea, 'punto ginevra')).map((date) => date.occurrence), ['2027-01-21T09:00']);
  assert.deepEqual(await search(bea, 'berna ginevra'), [], 'le parole stanno in due date diverse');
  assert.deepEqual(await titles('riunione'), ['Vecchia riunione']);
  assert.deepEqual(fieldsOf(await bea.get(`/calendar/search?query=${'x'.repeat(201)}`)), ['query']);
  // Se la data torna uguale alla serie, le sue parole non si trovano più.
  await change(bea, id, { scope: 'one', occurrence: '2027-01-14T09:00', title: 'Punto' });
  assert.deepEqual(await search(bea, 'berna'), []);
});

test('se trova troppo la ricerca tiene i prossimi, poi i passati più recenti', async (t) => {
  const { nass, clock, bea, studio } = await stage(t);
  for (const days of [-30, 40, -2, 3, 20, -10]) {
    await make(bea, meeting(studio, { title: `Riunione ${days}`, start: clock.now + days * DAY, end: clock.now + days * DAY + HOUR }));
  }
  await make(bea, weekly(studio, { title: 'Riunione fissa' }));
  const found = (limit: number): string[] =>
    searchEvents(nass.ctx.db, { id: bea.id, role: 'member' } as AuthUser, 'riunione', clock.now, limit).map(({ event }) => event.title);
  assert.deepEqual(found(2), ['Riunione fissa', 'Riunione 3']);
  assert.deepEqual(found(6), ['Riunione fissa', 'Riunione 3', 'Riunione 20', 'Riunione 40', 'Riunione -2', 'Riunione -10']);
});

test('il segnale dal vivo arriva a chi vedeva o vede l\'evento, e a nessun altro', async (t) => {
  const { nass, bea, ciro, dina, studio, privato } = await stage(t);
  // Chi rilegge appena avvisato deve trovare la modifica già salvata.
  nass.ctx.bus.subscribe(() => assert.equal(nass.ctx.db.raw.isTransaction, false));
  const [ada, eva] = [nass.user('ada', { role: 'admin' }), nass.user('eva')];
  const phone = nass.login(bea.id);
  const people = { bea: phone, ciro, dina, eva, ada };
  const listeners = Object.fromEntries(await Promise.all(Object.entries(people).map(async ([name, client]) => [name, await client.live()] as const)));
  t.after(() => Object.values(listeners).forEach((listener) => listener.close()));
  const heard = async (work: Promise<any>): Promise<[any, string]> => {
    const result = await work;
    const names: string[] = [];
    for (const [name, listener] of Object.entries(listeners)) {
      const signals = await listener.drain(25);
      for (const signal of signals) assert.deepEqual(signal, { topics: ['calendar'], origin: bea.session });
      if (signals.length) names.push(name);
      assert.ok(signals.length <= 1, `${name} ne ha ricevuti ${signals.length}`);
    }
    return [result, names.join(' ')];
  };
  const [event, created] = await heard(make(bea, meeting(studio)));
  assert.equal(created, 'bea ciro ada');
  const path = `/calendar/events/${event.id}`;
  assert.equal((await heard(bea.patch(path, { guest_ids: [eva.id] })))[1], 'bea ciro eva ada', 'chi entra');
  assert.equal((await heard(bea.patch(path, { class_id: privato })))[1], 'bea ciro dina eva ada', 'chi lo perde, chi lo vede come occupato');
  assert.equal((await heard(bea.patch(path, { title: 'Altro' })))[1], 'bea dina eva ada');
  assert.equal((await heard(bea.patch(path, { guest_ids: [] })))[1], 'bea dina eva ada', 'chi esce');
  assert.equal((await heard(bea.patch(path, { end: at('2026-12-24T14:00+01:00') })))[1], '', 'una modifica rifiutata');
  assert.equal((await heard(bea.delete(path)))[1], 'bea dina ada');
  assert.equal((await heard(bea.post(`${path}/restore`)))[1], 'bea dina ada');
  assert.equal((await heard(bea.post(`${path}/restore`)))[1], '', 'era già lì');

  // Una risposta la vede solo chi vede gli invitati.
  const { body: invite } = await dina.post('/calendar/events', meeting(privato, { guest_ids: [bea.id, eva.id] }));
  // L'avviso dell'invito qui non conta, ma su un computer carico arriva con calma: si aspetta che sia passato.
  for (const listener of Object.values(listeners)) await listener.drain(150);
  assert.equal((await heard(bea.post(`/calendar/events/${invite.id}/respond`, { status: 'accepted' })))[1], 'bea dina eva');
  assert.equal((await heard(bea.post(`/calendar/events/${invite.id}/respond`, { status: 'accepted' })))[1], '', 'la stessa risposta di prima');
});
