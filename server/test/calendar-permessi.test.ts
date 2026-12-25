import { strict as assert } from 'node:assert';
import { test, type TestContext } from 'node:test';
import type { Scope } from '../src/access/grants.ts';
import { newId } from '../src/core/ids.ts';
import { startNass, type Client, type Nass, type Reply } from './help.ts';

// Chi vede che cosa: la tabella e lo scenario dei permessi, eseguiti sulle rotte vere.

const ZURICH = 'Europe/Zurich';
const NOON = Date.parse('2026-12-24T12:00+01:00');
const DAY = 86_400_000;
const at = (text: string): number => Date.parse(text);
const DAYS = `from=2026-12-01&to=2026-12-31&tz=${ZURICH}`;
const meeting = (classId: string, more: object = {}): object => ({
  title: 'Riunione', class_id: classId, all_day: false, start: at('2026-12-24T09:00+01:00'), end: at('2026-12-24T10:00+01:00'), tz: ZURICH, ...more,
});
const start = (t: TestContext): Promise<Nass> => startNass(t, { now: () => NOON });
const make = (client: Client, body: object): Promise<any> => client.ok(201, 'POST', '/calendar/events', body);
const list = async (client: Client, more = ''): Promise<any[]> => (await client.ok(200, 'GET', `/calendar/occurrences?${DAYS}${more}`)).items;
/** Ciò che si riceve di un id che non è mai esistito. */
const nothing = async (client: Client, method = 'GET', suffix = '', body?: unknown): Promise<Reply> => client.send(method, `/calendar/events/${newId()}${suffix}`, body);
/** Nascosto e inesistente non si devono distinguere da niente. */
function sameReply(a: Reply, b: Reply, why: string): void {
  assert.deepEqual([a.status, a.body], [b.status, b.body], why);
  const headers = (reply: Reply): string[] => [...reply.headers].filter(([name]) => name !== 'date').map(([name, value]) => `${name}: ${value}`);
  assert.deepEqual(headers(a), headers(b), why);
}

// chi, scope, che cosa è per l'evento, vede, livello → accesso, può
const TABLE = `
E1 membro shared proprietario no - 404 404
E2 membro shared proprietario sì none full 403
E3 membro shared proprietario sì own full sì
E4 membro shared proprietario sì all full sì
E5 membro shared invitato no - full 403
E6 membro shared invitato sì none full 403
E7 membro shared invitato sì own full 403
E8 membro shared invitato sì all full sì
E9 membro shared altro no - 404 404
E10 membro shared altro sì none full 403
E11 membro shared altro sì own full 403
E12 membro shared altro sì all full sì
E13 membro busy proprietario no - 404 404
E14 membro busy proprietario sì none full 403
E15 membro busy proprietario sì own full sì
E16 membro busy proprietario sì all full sì
E17 membro busy invitato no - full 403
E18 membro busy invitato sì none full 403
E19 membro busy invitato sì own full 403
E20 membro busy invitato sì all full 403
E21 membro busy altro no - 404 404
E22 membro busy altro sì none busy 404
E23 membro busy altro sì own busy 404
E24 membro busy altro sì all busy 404
E25 membro personal proprietario no - 404 404
E26 membro personal proprietario sì none full 403
E27 membro personal proprietario sì own full sì
E28 membro personal proprietario sì all full sì
E29 membro personal invitato no - full 403
E30 membro personal invitato sì none full 403
E31 membro personal invitato sì own full 403
E32 membro personal invitato sì all full 403
E33 membro personal altro no - 404 404
E34 membro personal altro sì none 404 404
E35 membro personal altro sì own 404 404
E36 membro personal altro sì all 404 404
E37 admin shared proprietario - - full sì
E38 admin shared invitato - - full sì
E39 admin shared altro - - full sì
E40 admin busy proprietario - - full sì
E41 admin busy invitato - - full 403
E42 admin busy altro - - busy 404
E43 admin personal proprietario - - full sì
E44 admin personal invitato - - full 403
E45 admin personal altro - - 404 404
`.trim().split('\n').map((row) => row.split(' ') as [string, string, Scope, string, string, string, string, string]);

test('ogni riga della tabella dei permessi, per modificare e per eliminare', async (t) => {
  const nass = await start(t);
  const member = nass.user('membro');
  const admin = nass.user('admin', { role: 'admin' });
  const other = nass.user('altra');
  assert.equal(TABLE.length, 45);
  for (const [row, who, scope, role, view, level, access, can] of TABLE) {
    const me = who === 'admin' ? admin : member;
    const letter = { none: '-', own: 'o', all: '*' }[level] ?? '-';
    // Due volte: il livello vale una volta solo per modificare, e una solo per eliminare.
    for (const only of ['edit', 'delete'] as const) {
      const owner = role === 'proprietario' ? me : other;
      const classId = nass.klass('calendar', `${row} ${only}`, { [owner.id]: 'vaoo' }, { scope });
      const { id } = await make(owner, meeting(classId, { guest_ids: role === 'invitato' ? [me.id] : [] }));
      if (who === 'membro') nass.grant(me.id, classId, view === 'no' ? '' : only === 'edit' ? `v-${letter}-` : `v--${letter}`);
      const why = `${row}, livello solo per ${only}`;

      const shown = (await list(me)).filter((date) => date.id === id);
      assert.deepEqual(shown.map((date) => date.access), access === '404' ? [] : [access], why);
      const read = await me.get(`/calendar/events/${id}`);
      const readDate = await me.get(`/calendar/events/${id}/occurrence`);
      assert.deepEqual([read.status, readDate.status], access === 'full' ? [200, 200] : [404, 404], why);

      const allowed = (action: 'edit' | 'delete'): number => (can !== 'sì' ? Number(can) : who === 'admin' || only === action ? 200 : 403);
      const expected = { edit: allowed('edit') === 200, delete: allowed('delete') === 200 };
      if (access === 'full') {
        assert.deepEqual(read.body.can, expected, why);
        assert.deepEqual(readDate.body.can, expected, why);
        assert.deepEqual(shown[0].can, expected, why);
        assert.equal((await me.post(`/calendar/events/${id}/restore`)).status, allowed('delete'), `${why}: ripristina ciò che c'è già`);
      } else {
        sameReply(read, await nothing(me), why);
        sameReply(readDate, await nothing(me, 'GET', '/occurrence'), why);
      }
      const edited = await me.patch(`/calendar/events/${id}`, { title: 'Altro titolo' });
      assert.equal(edited.status, allowed('edit'), `${why}: modifica`);
      const deleted = await me.delete(`/calendar/events/${id}`);
      assert.equal(deleted.status, allowed('delete') === 200 ? 204 : allowed('delete'), `${why}: elimina`);
      if (access !== 'full') {
        sameReply(edited, await nothing(me, 'PATCH', '', { title: 'Altro titolo' }), why);
        sameReply(deleted, await nothing(me, 'DELETE'), why);
        sameReply(await me.post(`/calendar/events/${id}/respond`, { status: 'accepted' }), await nothing(me, 'POST', '/respond', { status: 'accepted' }), why);
        sameReply(await me.post(`/calendar/events/${id}/restore`), await nothing(me, 'POST', '/restore'), why);
      }
      // Chi non può eliminare non può nemmeno ripristinare, né sapere che è stato eliminato.
      nass.ctx.db.run('UPDATE events SET deleted_at = ? WHERE id = ?', NOON - DAY, id);
      const restored = await me.post(`/calendar/events/${id}/restore`);
      if (allowed('delete') === 200) assert.equal(restored.status, 200, why);
      else sameReply(restored, await nothing(me, 'POST', '/restore'), why);
      nass.ctx.db.run('DELETE FROM events');
    }
  }
});

interface Scene {
  nass: Nass;
  ada: Client;
  bea: Client;
  ciro: Client;
  dina: Client;
  classes: Record<'stu' | 'pri' | 'dia' | 'ris', string>;
  /** e1…e7 */
  id: Record<string, string>;
  /** Rimette gli eventi com'erano all'inizio. */
  reset(): Promise<void>;
}
async function scene(t: TestContext): Promise<Scene> {
  const nass = await start(t);
  const ada = nass.user('ada', { role: 'admin' });
  const [bea, ciro, dina] = [nass.user('bea'), nass.user('ciro'), nass.user('dina')];
  const classes = {
    stu: nass.klass('calendar', 'Studio', { [bea.id]: 'vaoo', [ciro.id]: 'va**' }),
    pri: nass.klass('calendar', 'Privato', { [bea.id]: 'vaoo', [ciro.id]: 'va**', [dina.id]: 'v---' }, { scope: 'busy' }),
    dia: nass.klass('calendar', 'Diario', { [bea.id]: 'vaoo', [ciro.id]: 'va**' }, { scope: 'personal' }),
    ris: nass.klass('files', 'Riservata', { [bea.id]: 'vaoo' }),
  };
  const id: Record<string, string> = {};
  const add = async (name: string, owner: Client, classId: string, guests: Client[] = []): Promise<void> => {
    const texts = { title: `Segreto ${name}`, notes: `Note di ${name}`, location: `Luogo di ${name}` };
    id[name] = (await make(owner, meeting(classId, { ...texts, guest_ids: guests.map((guest) => guest.id) }))).id;
  };
  const reset = async (): Promise<void> => {
    nass.ctx.db.run('DELETE FROM events');
    await add('e1', bea, classes.stu);
    await add('e2', bea, classes.pri);
    await add('e3', bea, classes.dia);
    await add('e4', bea, classes.stu, [dina]);
    await add('e5', bea, classes.pri, [ciro]);
    await add('e6', bea, classes.dia, [ada]);
    nass.grant(dina.id, classes.stu, 'vaoo');
    await add('e7', dina, classes.stu);
    nass.grant(dina.id, classes.stu, '');
  };
  await reset();
  return { nass, ada, bea, ciro, dina, classes, id, reset };
}

test('lo scenario: accesso, permessi e classe che ciascuno riceve', async (t) => {
  const { ada, bea, ciro, dina, classes, id } = await scene(t);
  const expected: Record<string, string[]> = {
    // evento: ada, bea, ciro, dina
    e1: ['full ME stu', 'full ME stu', 'full ME stu', '404'],
    e2: ['busy -- ""', 'full ME pri', 'busy -- ""', 'busy -- ""'],
    e3: ['404', 'full ME dia', '404', '404'],
    e4: ['full ME stu', 'full ME stu', 'full ME stu', 'full -- ""'],
    e5: ['busy -- ""', 'full ME pri', 'full -- pri', 'busy -- ""'],
    e6: ['full -- dia', 'full ME dia', '404', '404'],
    e7: ['full ME stu', 'full -- stu', 'full ME stu', '404'],
  };
  const nameOf = (classId: string): string => Object.entries(classes).find(([, value]) => value === classId)?.[0] ?? JSON.stringify(classId);
  for (const [i, client] of [ada, bea, ciro, dina].entries()) {
    const dates = await list(client);
    for (const [name, cells] of Object.entries(expected)) {
      const date = dates.find((d) => d.id === id[name]);
      const cell = date ? `${date.access} ${date.can.edit ? 'M' : '-'}${date.can.delete ? 'E' : '-'} ${nameOf(date.class_id)}` : '404';
      assert.equal(cell, cells[i], `${name} per ${['ada', 'bea', 'ciro', 'dina'][i]}`);
      if (date?.access === 'full') assert.equal(nameOf((await client.ok(200, 'GET', `/calendar/events/${id[name]}`)).class_id), nameOf(date.class_id));
    }
  }
  assert.equal((await list(bea)).length, 7);
});

test('"Occupato" dice soltanto chi, quando e quale data: tutto il resto è costante', async (t) => {
  const { nass, bea, dina, classes, id } = await scene(t);
  const busy = (date: object): object => ({
    owner_id: bea.id, access: 'busy', title: 'Occupato', class_id: '', location: '', notes: '', tz: 'Asia/Tokyo',
    all_day: false, start: null, end: null, start_date: null, end_date: null,
    occurrence: null, exception: false, recurrence: null, reminders: [], guests: [], rev: 0, updated_at: 0, can: { edit: false, delete: false }, ...date,
  });
  const read = async (): Promise<Map<string, any>> => {
    // Le 18 del 31 a Zurigo sono già il 1° gennaio a Tokyo.
    const items = (await dina.ok(200, 'GET', '/calendar/occurrences?from=2026-12-01&to=2027-01-01&tz=Asia/Tokyo')).items;
    return new Map(items.map((item: any) => [item.id + (item.occurrence ?? ''), item]));
  };
  assert.deepEqual((await read()).get(id['e2']!), { id: id['e2'], ...busy({ start: at('2026-12-24T09:00+01:00'), end: at('2026-12-24T10:00+01:00') }) });

  const day = await make(bea, { title: 'Dottoressa', class_id: classes.pri, all_day: true, start_date: '2026-12-10', end_date: '2026-12-11', tz: ZURICH, reminders: [-540] });
  assert.deepEqual((await read()).get(day.id), { id: day.id, ...busy({ all_day: true, start_date: '2026-12-10', end_date: '2026-12-11' }) });

  // Una serie con una data spostata, una ritoccata e una eliminata: si vede dove cadono, non che sono eccezioni.
  const recurrence = { freq: 'weekly', interval: 1, weekdays: ['th'] };
  const evening = { start: at('2026-12-03T18:00+01:00'), end: at('2026-12-03T19:00+01:00') };
  const series = await make(bea, meeting(classes.pri, { title: 'Terapia', ...evening, recurrence, reminders: [30], guest_ids: [] }));
  const path = `/calendar/events/${series.id}`;
  await bea.ok(200, 'PATCH', path, { scope: 'one', occurrence: '2026-12-10T18:00', start: at('2026-12-11T15:00+01:00'), end: at('2026-12-11T16:00+01:00') });
  await bea.ok(200, 'PATCH', path, { scope: 'one', occurrence: '2026-12-17T18:00', title: 'Terapia, ultima' });
  await bea.ok(204, 'DELETE', `${path}?scope=one&occurrence=2026-12-24T18:00`);
  const dates = [...(await read()).values()].filter((date) => date.id === series.id);
  const expected = (key: string, start: string, end: string): object => ({ id: series.id, ...busy({ occurrence: key, start: at(start), end: at(end) }) });
  assert.deepEqual(dates, [
    expected('2026-12-03T18:00', '2026-12-03T18:00+01:00', '2026-12-03T19:00+01:00'),
    expected('2026-12-10T18:00', '2026-12-11T15:00+01:00', '2026-12-11T16:00+01:00'),
    expected('2026-12-17T18:00', '2026-12-17T18:00+01:00', '2026-12-17T19:00+01:00'),
    expected('2026-12-31T18:00', '2026-12-31T18:00+01:00', '2026-12-31T19:00+01:00'),
  ]);
  const text = JSON.stringify(await Promise.all([dina.get(`/calendar/occurrences?${DAYS}`), dina.get('/calendar/invites'), dina.get('/calendar/search?query=a')]));
  for (const secret of ['Terapia', 'Dottoressa', 'Segreto e2', 'Segreto e3', 'Segreto e5', 'Note di e2', 'Luogo di e2', classes.pri, classes.dia]) {
    assert.ok(!text.includes(secret), `non deve uscire: ${secret}`);
  }
  assert.equal(nass.ctx.db.get('SELECT count(*) AS n FROM events')!['n'], 9);
});

test('cambiare classe, rispondere, ripristinare: gli esiti dello scenario', async (t) => {
  const recurrence = { freq: 'weekly', interval: 1, weekdays: ['th'] };
  const repeat = async ({ bea, classes }: Scene): Promise<string> => (await make(bea, meeting(classes.stu, { recurrence }))).id;
  const move = (who: 'ada' | 'bea' | 'ciro' | 'dina', event: string, to: 'stu' | 'pri' | 'dia' | 'ris') => (s: Scene): Promise<Reply> =>
    s[who].patch(`/calendar/events/${s.id[event]}`, { class_id: s.classes[to] });
  const cases: [name: string, status: number, code: string | null, (s: Scene) => Promise<Reply>][] = [
    ['V1', 200, null, move('bea', 'e1', 'pri')],
    ['V2', 200, null, move('bea', 'e2', 'stu')],
    ['V3', 422, 'validation', move('bea', 'e1', 'ris')],
    ['V4', 403, 'forbidden', move('ciro', 'e1', 'pri')],
    ['V5', 403, 'forbidden', move('ciro', 'e1', 'dia')],
    ['V6', 404, 'not_found', move('ciro', 'e2', 'stu')],
    ['V7', 403, 'forbidden', move('ciro', 'e5', 'stu')],
    ['V8', 403, 'forbidden', move('dina', 'e4', 'pri')],
    ['V9', 403, 'forbidden', move('ada', 'e1', 'pri')],
    ['V10', 404, 'not_found', move('ada', 'e2', 'stu')],
    ['V11', 403, 'forbidden', move('ada', 'e6', 'stu')],
    ['V12', 422, 'validation', async (s) => s.bea.patch(`/calendar/events/${await repeat(s)}`, { scope: 'one', occurrence: '2026-12-31T09:00', class_id: s.classes.pri })],
    ['V13', 422, 'validation', async (s) => s.bea.patch(`/calendar/events/${await repeat(s)}`, { scope: 'one', occurrence: '2026-12-31T09:00', guest_ids: [s.dina.id] })],
    ['V13, gli stessi', 422, 'validation', async (s) => s.bea.patch(`/calendar/events/${await repeat(s)}`, { scope: 'one', occurrence: '2026-12-31T09:00', guest_ids: [] })],
    ['V13, regola', 422, 'validation', async (s) =>
      s.bea.patch(`/calendar/events/${await repeat(s)}`, { scope: 'one', occurrence: '2026-12-31T09:00', recurrence: { freq: 'daily', interval: 1 } })],
    ['V15', 404, 'not_found', (s) => s.ciro.get(`/calendar/events/${s.id['e2']}`)],
    ['V19', 200, null, (s) => s.dina.post(`/calendar/events/${s.id['e4']}/respond`, { status: 'accepted' })],
    ['V20', 403, 'forbidden', (s) => s.ciro.post(`/calendar/events/${s.id['e1']}/respond`, { status: 'accepted' })],
    ['V21', 404, 'not_found', (s) => s.dina.post(`/calendar/events/${s.id['e2']}/respond`, { status: 'accepted' })],
    ['V22', 403, 'forbidden', (s) => s.dina.post('/calendar/events', meeting(s.classes.pri))],
    ['V23', 422, 'validation', (s) => s.dina.post('/calendar/events', meeting(s.classes.stu))],
    ['V24', 200, null, async (s) => (await s.bea.ok(204, 'DELETE', `/calendar/events/${s.id['e1']}`), s.ciro.post(`/calendar/events/${s.id['e1']}/restore`))],
    ['V25', 404, 'not_found', async (s) => (await s.bea.ok(204, 'DELETE', `/calendar/events/${s.id['e4']}`), s.dina.post(`/calendar/events/${s.id['e4']}/restore`))],
  ];
  const s = await scene(t);
  for (const [name, status, code, ask] of cases) {
    const reply = await ask(s);
    assert.deepEqual([reply.status, reply.body?.error?.code ?? null], [status, code], name);
    await s.reset();
  }

  // V23: una classe che non si può conoscere risponde come una che non esiste.
  sameReply(await s.dina.post('/calendar/events', meeting(s.classes.stu)), await s.dina.post('/calendar/events', meeting(newId())), 'V23');
  sameReply(await s.bea.patch(`/calendar/events/${s.id['e1']}`, { class_id: s.classes.ris }), await s.bea.patch(`/calendar/events/${s.id['e1']}`, { class_id: newId() }), 'V3');

  // V14: la serie che nasce da una divisione resta di chi era.
  const id = await repeat(s);
  const { events } = await s.ciro.ok(200, 'PATCH', `/calendar/events/${id}`, { scope: 'following', occurrence: '2026-12-31T09:00', title: 'Nuova' });
  assert.deepEqual(events.map((event: any) => [event.owner_id, event.title]), [[s.bea.id, 'Riunione'], [s.bea.id, 'Nuova']]);
});

test('per cambiare classe servono modifica ed eliminazione sulla vecchia, aggiunta sulla nuova', async (t) => {
  const nass = await start(t);
  const [bea, ciro] = [nass.user('bea'), nass.user('ciro')];
  const [from, to] = [nass.klass('calendar', 'Vecchia', { [bea.id]: 'vaoo' }), nass.klass('calendar', 'Nuova')];
  const { id } = await make(bea, meeting(from));
  const levels = ['-', 'o', '*'];
  for (const [who, enough] of [[bea, 'o*'], [ciro, '*']] as const) {
    for (const [edit, del, add] of levels.flatMap((e) => levels.flatMap((d) => ['', 'v---', 'va--'].map((a) => [e, d, a] as const)))) {
      nass.grant(who.id, from, `v-${edit}${del}`);
      nass.grant(who.id, to, add);
      const reply = await who.patch(`/calendar/events/${id}`, { class_id: to });
      const old = enough.includes(edit) && enough.includes(del);
      const why = `${who === bea ? 'suo' : "d'altri"}, vecchia v-${edit}${del}, nuova ${add || 'nessuno'}`;
      assert.equal(reply.status, !old ? 403 : add === '' ? 422 : add === 'v---' ? 403 : 200, why);
      assert.equal(nass.ctx.db.get('SELECT class_id FROM events WHERE id = ?', id)!['class_id'], reply.status === 200 ? to : from, why);
      nass.ctx.db.run('UPDATE events SET class_id = ? WHERE id = ?', from, id);
    }
  }
  // Rimandare la classe che c'è già non è cambiarla.
  nass.grant(ciro.id, from, 'v-*-');
  await ciro.ok(200, 'PATCH', `/calendar/events/${id}`, { class_id: from, title: 'Altro titolo' });
});

test('ricerca, inviti e filtro per classe non rivelano ciò che è coperto; il filtro per persona sì, perché chi è si vede già', async (t) => {
  const { ada, bea, ciro, dina, classes, id } = await scene(t);
  const names = (items: any[]): string[] => items.map((item) => Object.entries(id).find(([, value]) => value === item.id)![0]).sort();
  const search = async (client: Client, query: string): Promise<string[]> => names((await client.ok(200, 'GET', `/calendar/search?query=${encodeURIComponent(query)}`)).items);
  assert.deepEqual(await search(bea, 'segreto'), ['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e7']);
  assert.deepEqual(await search(ciro, 'segreto'), ['e1', 'e4', 'e5', 'e7']);
  assert.deepEqual(await search(ciro, 'e2'), [], 'V16');
  assert.deepEqual(await search(ada, 'segreto'), ['e1', 'e4', 'e6', 'e7']);
  assert.deepEqual(await search(dina, 'segreto'), ['e4']);
  assert.deepEqual(await search(dina, 'occupato'), [], 'la parola che copre non è una parola che si trova');

  assert.deepEqual(names(await list(ciro, `&class=${classes.pri}`)), ['e5'], 'V17');
  assert.deepEqual(names(await list(ciro)), ['e1', 'e2', 'e4', 'e5', 'e7'], 'V18');
  assert.deepEqual(names(await list(ada, `&class=${classes.pri}`)), []);
  assert.deepEqual(names(await list(ada, `&class=${classes.dia}`)), ['e6']);
  assert.deepEqual(names(await list(dina, `&class=${classes.pri}`)), []);
  assert.deepEqual(names(await list(dina, `&class=${classes.stu}`)), [], 'è invitata a e4, ma la classe non la conosce');
  assert.deepEqual(await list(dina, `&class=${newId()}`), []);
  assert.deepEqual(names(await list(bea, `&class=${classes.pri}`)), ['e2', 'e5']);
  assert.deepEqual(names(await list(ciro, `&class=${classes.pri}&class=${classes.stu}&class=${newId()}`)), ['e1', 'e4', 'e5', 'e7'], 'più classi insieme');

  assert.deepEqual(names(await list(ciro, `&owner=${bea.id}`)), ['e1', 'e2', 'e4', 'e5']);
  assert.deepEqual(names(await list(ciro, `&owner=${dina.id}`)), ['e7']);
  assert.deepEqual(names(await list(dina, `&owner=${bea.id}`)), ['e2', 'e4', 'e5']);
  assert.deepEqual(names(await list(dina, `&owner=${dina.id}`)), [], 'e7 è suo, ma la classe non la vede più');
  assert.deepEqual(names(await list(ciro, `&owner=${bea.id}&class=${classes.stu}`)), ['e1', 'e4']);

  const invites = async (client: Client): Promise<string[]> => names((await client.ok(200, 'GET', '/calendar/invites')).items);
  assert.deepEqual([await invites(ada), await invites(bea), await invites(ciro), await invites(dina)], [[], [], [], []], 'alle 12 gli appuntamenti delle 9 sono finiti');
  for (const name of ['e4', 'e5', 'e6']) await bea.ok(200, 'PATCH', `/calendar/events/${id[name]}`, { start: NOON, end: NOON + 3_600_000 });
  assert.deepEqual([await invites(ada), await invites(bea), await invites(ciro), await invites(dina)], [['e6'], [], ['e5'], ['e4']]);
});

test('perdere un permesso vale dalla richiesta dopo, e l\'invito resta', async (t) => {
  const { nass, bea, ciro, classes, id } = await scene(t);
  await ciro.ok(200, 'PATCH', `/calendar/events/${id['e1']}`, { title: 'Prima' });
  nass.grant(ciro.id, classes.stu, 'v---');
  assert.equal((await ciro.patch(`/calendar/events/${id['e1']}`, { title: 'Dopo' })).status, 403);
  nass.grant(ciro.id, classes.stu, '');
  sameReply(await ciro.get(`/calendar/events/${id['e1']}`), await nothing(ciro), 'classe tolta');
  assert.equal((await bea.ok(200, 'GET', `/calendar/events/${id['e1']}`)).title, 'Prima');
  nass.grant(ciro.id, classes.pri, '');
  const e5 = await ciro.ok(200, 'GET', `/calendar/events/${id['e5']}`);
  assert.deepEqual([e5.title, e5.class_id, e5.can], ['Segreto e5', '', { edit: false, delete: false }]);
  await bea.ok(200, 'PATCH', `/calendar/events/${id['e5']}`, { guest_ids: [] });
  sameReply(await ciro.get(`/calendar/events/${id['e5']}`), await nothing(ciro), 'invito tolto');
  assert.deepEqual(await list(ciro), []);
});

test('chi amministra e perde il ruolo mentre manda la modifica non la fa più', async (t) => {
  const { nass, ada, id } = await scene(t);
  let send!: (text: string) => void;
  const stream = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      controller.enqueue(encoder.encode('{"title":'));
      send = (text) => {
        controller.enqueue(encoder.encode(text));
        controller.close();
      };
    },
  });
  const reply = ada.fetch(`/calendar/events/${id['e1']}`, { method: 'PATCH', body: stream, duplex: 'half', headers: { 'Content-Type': 'application/json' } } as RequestInit);
  await new Promise((resolve) => setTimeout(resolve, 50));
  nass.ctx.db.run("UPDATE users SET role = 'member' WHERE id = ?", ada.id);
  send('"Rubato"}');
  assert.equal((await reply).status, 404);
  assert.equal(nass.ctx.db.get('SELECT title FROM events WHERE id = ?', id['e1']!)!['title'], 'Segreto e1');
});

test('il registro delle attività non racconta ciò che è, era o diventa privato', async (t) => {
  const { nass, bea, ciro, classes } = await scene(t);
  nass.ctx.db.run('DELETE FROM activity');
  const rows = (): unknown[] =>
    nass.ctx.db.all('SELECT action, target_id, target_name, detail FROM activity ORDER BY id').map((row) => [row['action'], row['target_name'], JSON.parse(row['detail'])]);
  const taken = (): unknown[] => {
    const found = rows();
    nass.ctx.db.run('DELETE FROM activity');
    return found;
  };
  const recurrence = { freq: 'weekly', interval: 1, weekdays: ['th'] };

  const open = await make(bea, meeting(classes.stu, { title: 'Aperta', recurrence }));
  const path = `/calendar/events/${open.id}`;
  assert.deepEqual(taken(), [['event.create', 'Aperta', {}]]);
  await ciro.ok(200, 'PATCH', path, { scope: 'one', occurrence: '2026-12-31T09:00', title: 'Solo questa' });
  assert.deepEqual(taken(), [['event.update', 'Aperta', { scope: 'one', occurrence: '2026-12-31T09:00' }]]);
  await bea.ok(200, 'PATCH', path, { title: 'Nome da non dire', class_id: classes.pri });
  assert.deepEqual(taken(), [['event.update', null, {}]], 'diventa privata');
  await bea.ok(200, 'PATCH', path, { title: 'Pubblicata' });
  assert.deepEqual(taken(), [['event.update', null, {}]], 'è privata');
  await bea.ok(200, 'PATCH', path, { class_id: classes.stu });
  assert.deepEqual(taken(), [['event.update', null, {}]], 'era privata');

  // Divisa in due: la parte nuova va in una classe privata, poi torna da una privata.
  const split = await bea.ok(200, 'PATCH', path, { scope: 'following', occurrence: '2027-01-14T09:00', class_id: classes.dia, title: 'Diario' });
  assert.deepEqual(taken(), [['event.update', null, {}]]);
  await bea.ok(200, 'PATCH', `/calendar/events/${split.events[1].id}`, { scope: 'following', occurrence: '2027-02-04T09:00', class_id: classes.stu, title: 'Fuori' });
  assert.deepEqual(taken(), [['event.update', null, {}]]);

  await bea.ok(204, 'DELETE', `/calendar/events/${split.events[1].id}?scope=one&occurrence=2027-01-21T09:00`);
  await bea.ok(204, 'DELETE', `/calendar/events/${split.events[1].id}`);
  await bea.ok(200, 'POST', `/calendar/events/${split.events[1].id}/restore`);
  assert.deepEqual(taken(), [['event.update', null, {}], ['event.delete', null, {}], ['event.update', null, {}]]);
  await bea.ok(204, 'DELETE', `${path}?scope=following&occurrence=2027-01-07T09:00`);
  await bea.ok(204, 'DELETE', path);
  await bea.ok(200, 'POST', `${path}/restore`);
  assert.deepEqual(taken(), [
    ['event.update', 'Pubblicata', { scope: 'following', occurrence: '2027-01-07T09:00', removed: true }], ['event.delete', 'Pubblicata', {}],
    ['event.update', 'Pubblicata', { restored: true }],
  ]);
});
