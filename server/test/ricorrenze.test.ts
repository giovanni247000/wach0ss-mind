import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test, type TestContext } from 'node:test';
import { nextGuests, type GuestRow } from '../src/calendar/model.ts';
import {
  create, edit, expand, nearest, occurrenceAt, recurrenceInput, remove, startIn, windowOf, type Change, type Draft, type Occurrence, type Saved, type Time,
} from '../src/calendar/recurrence.ts';
import { ApiError } from '../src/core/errors.ts';
import { startNass, type Client, type Nass } from './help.ts';

// I casi di docs/RICORRENZE.md, sezione 14, eseguiti due volte: sulle funzioni pure e attraverso le rotte. Il formato è spiegato lì.

interface Given extends Partial<Omit<Time, 'start' | 'end'>> {
  title?: string;
  start?: string;
  end?: string;
  recurrence?: object;
  guests?: { user_id: string; status: string }[];
}
interface Step {
  metodo?: 'DELETE';
  id?: string;
  scope?: 'one' | 'following' | 'all';
  occurrence?: string;
  corpo?: Record<string, any>;
  errore?: number;
  eliminato?: boolean;
  eventi?: string[];
  guardata?: [string, string | null] | null;
  guests?: Record<string, string[]>;
}
type Shown = [id: string, key: string | null, start: string, end: string, title?: string, exception?: boolean];
interface Case {
  id: string;
  perche: string;
  evento: Given;
  altri?: Given[];
  errore?: number;
  passi?: Step[];
  serie?: {
    id: string; start?: string; end?: string; start_date?: string; end_date?: string; tz?: string; recurrence?: object; start_local?: string; end_local?: string;
    eccezioni?: Record<string, any>;
  }[];
  prove?: { from: string; to: string; tz?: string; date?: Shown[]; errore?: number }[];
  prossima?: { adesso: string; data: Shown }[];
}
const CASES = JSON.parse(readFileSync(new URL('ricorrenze.json', import.meta.url), 'utf8')) as Case[];
const ZURICH = 'Europe/Zurich';

/** Una data come la racconta un motore: con la lettera dell'evento al posto dell'id. */
type Dated = Time & { id: string; key: string | null; title: string; exception: boolean };
/** Com'è salvato un evento. */
type Stored = Time & { recurrence: object | null; start_local: string | null; end_local: string | null; exceptions: Record<string, unknown> };

/** Gli eventi si chiamano A, B, C… nell'ordine in cui nascono. Una richiesta rifiutata lancia `Refused`. */
interface Engine {
  create(event: Record<string, any>, guests: { user_id: string; status: string }[]): Promise<void>;
  /** Restituisce le lettere degli eventi toccati e la data guardata. */
  edit(letter: string, change: Record<string, any>): Promise<{ events: string[]; viewed: [string, string | null] | null }>;
  remove(letter: string, scope: string | undefined, key: string | undefined): Promise<void>;
  /** Null se l'evento non c'è più. */
  stored(letter: string): Promise<Stored | null>;
  guests(letter: string): Promise<string[]>;
  dates(from: string, to: string, tz: string): Promise<Dated[]>;
  next(now: number): Promise<Dated>;
  at(letter: string, key: string): Promise<Dated>;
  count(): Promise<number>;
}
class Refused extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Rifiutata con ${status}`);
    this.status = status;
  }
}
const LETTERS = 'ABCDEFGH';

// ---------------------------------------------------------------- Le funzioni pure

function pureEngine(): Engine {
  const archive = new Map<string, Saved & { guests: GuestRow[] }>();
  let born = 0;
  const refusing = <T>(work: () => T): T => {
    try {
      return work();
    } catch (error) {
      throw error instanceof ApiError ? new Refused(error.status) : error;
    }
  };
  const find = (letter: string): Saved & { guests: GuestRow[] } => {
    const found = archive.get(letter);
    if (!found) throw new Refused(404);
    return found;
  };
  const dated = (id: string, date: Occurrence): Dated => ({ ...date, id });
  // È il controllo che le rotte fanno mentre leggono il corpo.
  const checked = (body: Record<string, any>): Record<string, any> => (body['recurrence'] ? { ...body, recurrence: recurrenceInput(body['recurrence']) } : body);
  return {
    async create(event, guests) {
      const letter = LETTERS[born]!;
      const made = refusing(() => create(checked(event) as unknown as Draft, letter));
      archive.set(letter, { event: made, exceptions: new Map(), guests: guests.map((guest) => ({ ...guest, responded_at: null }) as GuestRow) });
      born++;
    },
    async edit(letter, change) {
      const now = find(letter);
      const edited = refusing(() => edit(now, checked(change) as Change, LETTERS[born]!));
      edited.events.forEach((saved, i) => {
        const guests = i === edited.events.length - 1 ? nextGuests(now.guests, change['guest_ids'], edited.rescheduled, 'u1') : now.guests;
        archive.set(saved.event.id, { ...saved, guests });
      });
      if (edited.events.length === 2) born++;
      return { events: edited.events.map(({ event }) => event.id), viewed: edited.occurrence && [edited.occurrence.id, edited.occurrence.occurrence] };
    },
    async remove(letter, scope, key) {
      const now = find(letter);
      const left = refusing(() => remove(now, (scope ?? 'all') as 'all', key ?? null));
      if (left) archive.set(letter, { ...left, guests: now.guests });
      else archive.delete(letter);
    },
    async stored(letter) {
      const found = archive.get(letter);
      if (!found) return null;
      return { ...found.event, exceptions: Object.fromEntries([...found.exceptions].map(([key, { cancelled, patch }]) => [key, cancelled ? 'eliminata' : patch])) };
    },
    async guests(letter) {
      return find(letter).guests.map(({ user_id, status }) => `${user_id}:${status}`);
    },
    async dates(from, to, tz) {
      const window = refusing(() => windowOf(from, to, tz));
      const all = [...archive].flatMap(([id, saved]) => expand(saved, window).map((date) => dated(id, date)));
      const order = (d: Dated): string => `${d.id}${d.key ?? ''}`;
      return all.sort((a, b) => startIn(a, tz) - startIn(b, tz) || Number(b.all_day) - Number(a.all_day) || (order(a) < order(b) ? -1 : 1));
    },
    async next(now) {
      return dated('A', nearest(find('A'), now)!);
    },
    async at(letter, key) {
      return dated(letter, refusing(() => occurrenceAt(find(letter), key)));
    },
    async count() {
      return archive.size;
    },
  };
}

// ---------------------------------------------------------------- Le rotte

/** Le persone e le classi dei casi, su un server vero. */
interface Stage {
  nass: Nass;
  clock: { now: number };
  owner: Client;
  names: Map<string, string>;
  guests: Map<string, Client>;
}

function httpEngine({ nass, clock, owner, names, guests }: Stage): Engine {
  nass.ctx.db.run('DELETE FROM events');
  const ids: string[] = [];
  const idOf = (letter: string): string => ids[LETTERS.indexOf(letter)]!;
  const letterOf = (id: string): string => {
    if (!ids.includes(id)) ids.push(id);
    return LETTERS[ids.indexOf(id)]!;
  };
  const real = (body: Record<string, any>): Record<string, any> => ({
    ...body, ...(body['class_id'] && { class_id: names.get(body['class_id']) }), ...(body['guest_ids'] && { guest_ids: body['guest_ids'].map((name: string) => names.get(name)) }),
  });
  const ask = async (client: Client, method: string, path: string, body?: unknown): Promise<any> => {
    const reply = await client.send(method, path, body);
    if (reply.status >= 400) throw new Refused(reply.status);
    return reply.body;
  };
  const dated = (item: any): Dated => ({ ...item, id: letterOf(item.id), key: item.occurrence });
  return {
    async create(event, invited) {
      const made = await ask(owner, 'POST', '/calendar/events', real({ ...event, guest_ids: invited.map((guest) => guest.user_id) }));
      letterOf(made.id);
      for (const { user_id, status } of invited) await ask(guests.get(user_id)!, 'POST', `/calendar/events/${made.id}/respond`, { status });
    },
    async edit(letter, change) {
      const { events, occurrence } = await ask(owner, 'PATCH', `/calendar/events/${idOf(letter)}`, real(change));
      return { events: events.map((event: any) => letterOf(event.id)), viewed: occurrence && [letterOf(occurrence.id), occurrence.occurrence] };
    },
    async remove(letter, scope, key) {
      await ask(owner, 'DELETE', `/calendar/events/${idOf(letter)}?${new URLSearchParams({ ...(scope && { scope }), ...(key && { occurrence: key }) })}`);
    },
    async stored(letter) {
      const id = idOf(letter);
      const reply = await owner.get(`/calendar/events/${id}`);
      if (reply.status === 404) return null;
      const row = nass.ctx.db.get('SELECT start_local, end_local FROM events WHERE id = ?', id)!;
      const exceptions = nass.ctx.db.all('SELECT occurrence, cancelled, patch FROM event_exceptions WHERE event_id = ?', id);
      return { ...reply.body, ...row, exceptions: Object.fromEntries(exceptions.map((e) => [e['occurrence'], e['cancelled'] ? 'eliminata' : JSON.parse(e['patch'])])) };
    },
    async guests(letter) {
      const nameOf = new Map([...names].map(([name, id]) => [id, name]));
      const { guests: list } = await ask(owner, 'GET', `/calendar/events/${idOf(letter)}`);
      return list.map((guest: any) => `${nameOf.get(guest.user_id)}:${guest.status}`);
    },
    async dates(from, to, tz) {
      return (await ask(owner, 'GET', `/calendar/occurrences?${new URLSearchParams({ from, to, tz })}`)).items.map(dated);
    },
    async next(now) {
      const back = clock.now;
      clock.now = now;
      // La sessione di prima potrebbe essere scaduta, o non essere ancora cominciata.
      const found = await ask(nass.login(owner.id), 'GET', `/calendar/events/${idOf('A')}/occurrence`);
      clock.now = back;
      return dated(found);
    },
    async at(letter, key) {
      return dated(await ask(owner, 'GET', `/calendar/events/${idOf(letter)}/occurrence?${new URLSearchParams({ key })}`));
    },
    async count() {
      return nass.ctx.db.get('SELECT count(*) AS n FROM events WHERE deleted_at IS NULL')!['n'];
    },
  };
}

// ---------------------------------------------------------------- Un caso

const instant = (text: string | undefined): number | null => (text ? Date.parse(text) : null);
const known = (o: object): object => Object.fromEntries(Object.entries(o).filter(([, value]) => value !== null));
const body = (change: Record<string, any>): Record<string, any> => {
  const out = { ...change };
  for (const field of ['start', 'end']) if (out[field]) out[field] = Date.parse(out[field]);
  return out;
};
const when = (time: Time): unknown[] => (time.all_day ? [time.start_date, time.end_date] : [time.start, time.end]);
const expected = (time: Time, start: string, end: string): unknown[] => (time.all_day ? [start, end] : [Date.parse(start), Date.parse(end)]);

async function refuses(work: Promise<unknown>, status: number): Promise<void> {
  await assert.rejects(work, (error: unknown) => {
    if (!(error instanceof Refused)) throw error;
    assert.equal(error.status, status);
    return true;
  });
}

async function run(given: Case, engine: Engine): Promise<void> {
  const add = (event: Given): Promise<void> => {
    const { guests = [], start, end, ...rest } = event;
    const whole = { title: 'T', class_id: 'c1', location: '', notes: '', reminders: [], tz: ZURICH, start_date: null, end_date: null, recurrence: null, ...rest };
    return engine.create({ ...whole, start: instant(start), end: instant(end) }, guests);
  };
  if (given.errore) return refuses(add(given.evento), given.errore);
  await add(given.evento);
  for (const other of given.altri ?? []) await add(other);

  for (const step of given.passi ?? []) {
    const letter = step.id ?? 'A';
    const change = { ...(step.scope && { scope: step.scope }), ...(step.occurrence && { occurrence: step.occurrence }), ...body(step.corpo ?? {}) };
    if (step.errore) {
      const before = [await engine.count(), await engine.stored(letter)];
      await refuses(step.metodo === 'DELETE' ? engine.remove(letter, step.scope, step.occurrence) : engine.edit(letter, change), step.errore);
      assert.deepEqual([await engine.count(), await engine.stored(letter)], before, 'una richiesta rifiutata non cambia niente');
      continue;
    }
    if (step.metodo === 'DELETE') {
      await engine.remove(letter, step.scope, step.occurrence);
      assert.equal((await engine.stored(letter)) === null, step.eliminato ?? false, 'evento eliminato per intero');
      continue;
    }
    const { events, viewed } = await engine.edit(letter, change);
    assert.deepEqual(events, step.eventi, 'eventi toccati');
    assert.deepEqual(viewed, step.guardata, 'data guardata');
    for (const [id, guests] of Object.entries(step.guests ?? {})) assert.deepEqual(await engine.guests(id), guests, `invitati di ${id}`);
  }

  for (const series of given.serie ?? []) {
    const stored = (await engine.stored(series.id))!;
    assert.deepEqual(when(stored), expected(stored, (series.start_date ?? series.start)!, (series.end_date ?? series.end)!), `prima data di ${series.id}`);
    assert.equal(stored.tz, series.tz ?? ZURICH);
    assert.deepEqual(stored.recurrence && known(stored.recurrence), series.recurrence ?? null, `ripetizione di ${series.id}`);
    if (series.start_local) assert.deepEqual([stored.start_local, stored.end_local], [series.start_local, series.end_local]);
    const exceptions = Object.entries(series.eccezioni ?? {}).map(([key, patch]) => [key, patch.time ? { ...patch, time: { tz: ZURICH, ...body(patch.time) } } : patch]);
    const found = Object.entries(stored.exceptions).map(([key, patch]: [string, any]) => [key, patch.time ? { ...patch, time: known(patch.time) } : patch]);
    assert.deepEqual(Object.fromEntries(found), Object.fromEntries(exceptions), `eccezioni di ${series.id}`);
  }
  if (given.serie) assert.equal(await engine.count(), given.serie.length, 'quanti eventi restano');

  for (const { from, to, tz = ZURICH, date = [], errore } of given.prove ?? []) {
    if (errore) {
      await refuses(engine.dates(from, to, tz), errore);
      continue;
    }
    const found = await engine.dates(from, to, tz);
    assert.deepEqual(
      found.map((d) => [d.id, d.key, ...when(d), d.title, d.exception]),
      date.map(([id, key, start, end, title = given.evento.title ?? 'T', exception = false], i) => [id, key, ...expected(found[i] ?? found[0]!, start, end), title, exception]),
      `dal ${from} al ${to}, ${tz}`,
    );
  }

  for (const { adesso, data } of given.prossima ?? []) {
    const next = await engine.next(Date.parse(adesso));
    assert.deepEqual([next.id, next.key, ...when(next)], [data[0], data[1], ...expected(next, data[2], data[3])], `la prossima, alle ${adesso}`);
    if (next.key) assert.deepEqual(await engine.at('A', next.key), next, 'la stessa data, chiesta con la sua chiave');
  }
}

test('i casi ci sono tutti', () => {
  assert.equal(CASES.length, 117);
  assert.equal(new Set(CASES.map(({ id }) => id)).size, 117);
});

test('casi di prova, funzioni pure', async (t: TestContext) => {
  for (const given of CASES) await t.test(`${given.id} ${given.perche}`, () => run(given, pureEngine()));
});

test('casi di prova, attraverso le rotte', async (t: TestContext) => {
  const clock = { now: Date.parse('2026-12-24T12:00+01:00') };
  const nass = await startNass(t, { now: () => clock.now });
  const owner = nass.user('u1');
  const guests = new Map(['u2', 'u3', 'u4'].map((name) => [name, nass.user(name)]));
  const names = new Map([...[...guests].map(([name, client]): [string, string] => [name, client.id])]);
  for (const name of ['c1', 'c2']) names.set(name, nass.klass('calendar', name, { [owner.id]: 'vaoo' }));
  for (const given of CASES) await t.test(`${given.id} ${given.perche}`, () => run(given, httpEngine({ nass, clock, owner, names, guests })));
});
