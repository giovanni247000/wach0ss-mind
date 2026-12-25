import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { hashPassword } from '../src/auth/passwords.ts';
import type { Change } from '../src/core/bus.ts';
import { newId } from '../src/core/ids.ts';
import { resetSync } from '../src/files/changes.ts';
import { addFile, Phone, Random, readAll, sorted } from './file-help.ts';
import { startNass, type Client, type Nass, type Reply } from './help.ts';

// Operazioni di amministrazione a caso su un archivio che mescola cose condivise e cose private. Dopo ognuna: niente di privato è diventato visibile
// ad altri, niente è andato perso, resta qualcuno che amministra, chi vede qualcosa di diverso è stato avvisato e un telefono che segue solo le novità
// arriva alla stessa copia. Una richiesta rifiutata non lascia tracce.
// Per provare altri semi: SEMI=1-100 node --test test/admin-caso.test.ts

const PASSWORD = 'password-di-prova';
const passwordHash = await hashPassword(PASSWORD);
const LEVELS = ['none', 'own', 'all'] as const;
/** Dalla più aperta alla più riservata. */
const SCOPES = ['shared', 'busy', 'personal'];
const CAPABLE = "role = 'admin' AND active = 1 AND password_hash IS NOT NULL";

interface Item {
  owner: string;
  /** Il più riservato tra gli ambiti delle sue classi, come posto in SCOPES. */
  scope: number;
  /** Nel cestino, o eliminato ma ancora ripristinabile. */
  hidden: boolean;
  classes: string[];
}
interface State {
  files: Map<string, Item>;
  events: Map<string, Item>;
  playlists: Map<string, Item>;
  /** Le classi che una cartella assegna da sola: `secret` se ciò che ci si copia nasce privato, `empty` se non ne ha nessuna. */
  folders: Map<string, { owner: string; secret: boolean; empty: boolean }>;
}
type View = Record<string, unknown>;

interface Request {
  who: Client;
  kind: string;
  method: string;
  path: string;
  body?: Record<string, any>;
  /** La persona o la classe di cui si parla. */
  about: string;
  /** Dove spostare ciò che contiene la classe eliminata. */
  target?: string | null | undefined;
}

class World {
  readonly nass: Nass;
  readonly random: Random;
  readonly people = new Map<string, Phone>();
  views = new Map<string, View>();
  signals: Change[] = [];

  constructor(nass: Nass, seed: number) {
    this.nass = nass;
    this.random = new Random(seed);
    ['ada', 'olga', 'bea', 'ciro', 'dina'].forEach((name, i) => this.enter(nass.user(name, { role: i < 2 ? 'admin' : 'member', passwordHash })));
    for (const scope of ['shared', 'shared', 'personal', 'personal']) this.klass('files', scope);
    for (const scope of ['shared', 'shared', 'busy', 'personal']) this.klass('calendar', scope);
    for (let i = 0; i < 5; i++) this.grow();
    nass.ctx.bus.subscribe((change) => this.signals.push(change));
  }

  enter(client: Client): void {
    this.people.set(client.id, new Phone(client));
  }

  /** Arriva qualcosa di nuovo e tutti ripartono da lì, con un telefono appena collegato. */
  async refresh(): Promise<void> {
    this.grow();
    for (const { client } of [...this.people.values()]) this.enter(client);
    await Promise.all([...this.people.values()].map((phone) => phone.sync()));
    this.views = await this.lookAll("all'inizio");
  }

  klass(area: 'files' | 'calendar', scope: string): void {
    const grants = Object.fromEntries([...this.people.keys()].map((id) => [id, this.random.pick(['----', 'v---', 'va--', 'vaoo', 'va**'])]));
    this.nass.klass(area, newId(), grants, { scope: scope as 'shared' });
  }

  ids(sql: string, ...params: string[]): string[] {
    return this.nass.ctx.db.all<{ id: string }>(sql, ...params).map((row) => row.id);
  }
  classes = (area: string): string[] => this.ids('SELECT id FROM classes WHERE area = ? ORDER BY rowid', area);

  /** Qualcosa di nuovo, scritto di nascosto: le rotte che lo creano davvero le provano gli altri. */
  grow(): void {
    const { random, nass: { ctx: { db } } } = this;
    const people = this.ids('SELECT id FROM users ORDER BY rowid');
    const [kinds, calendars] = [this.classes('files'), this.classes('calendar')];
    for (let i = 0; i < 5; i++) {
      const owner = random.pick(people);
      const file = addFile(this.nass, owner, `file ${i}`, random.shuffle(random.some(kinds, 0.4)));
      if (random.chance(0.2)) db.run('UPDATE files SET trashed_at = ?, trashed_by = ? WHERE id = ?', this.nass.ctx.now(), random.pick(people), file);
    }
    const folder = newId();
    const owner = random.pick(people);
    db.run('INSERT INTO folders VALUES (?, ?, NULL, ?, ?, 0, 0)', folder, owner, folder, folder);
    random.some(kinds, 0.5).forEach((klass, i) => db.run('INSERT INTO folder_classes VALUES (?, ?, ?)', folder, klass, i));
    for (const file of random.some(this.ids('SELECT id FROM files ORDER BY rowid'), 0.2)) db.run('INSERT OR IGNORE INTO placements VALUES (?, ?, ?, 0)', owner, file, folder);
    db.run('INSERT INTO playlists VALUES (?, ?, ?, ?, 0, 0)', newId(), random.pick(people), 'Playlist', random.int(2));
    db.run(
      "INSERT INTO uploads (id, user_id, client_ref, name, size, class_ids, created_at, updated_at) VALUES (?, ?, ?, 'x', 1, ?, 0, 0)",
      newId(), random.pick(people), newId(), JSON.stringify(random.some(kinds, 0.5)),
    );
    for (let i = 0; calendars.length && i < 3; i++) {
      const [event, host] = [newId(), random.pick(people)];
      db.run(
        `INSERT INTO events (id, owner_id, class_id, title, all_day, start_date, end_date, tz, span_start, span_end, search, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, 'Un titolo', 1, '2026-12-24', '2026-12-24', 'Europe/Rome', 0, 9007199254740991, '', 0, 0, ?)`,
        event, host, random.pick(calendars), random.chance(0.2) ? this.nass.ctx.now() : null,
      );
      for (const guest of random.some(people, 0.2)) if (guest !== host) db.run('INSERT INTO event_guests (event_id, user_id) VALUES (?, ?)', event, guest);
    }
    resetSync(this.nass.ctx, null, people, ['me', 'files']);
  }

  // -------------------------------------------------------------- Com'è l'archivio, letto dal database

  state(): State {
    const { db } = this.nass.ctx;
    const scopes = new Map(db.all<{ id: string; scope: string }>('SELECT id, scope FROM classes').map((row) => [row.id, SCOPES.indexOf(row.scope)]));
    const read = (sql: string): Map<string, Item> =>
      new Map(db.all<{ id: string; owner: string; hidden: number; classes: string }>(sql).map((row) => {
        const classes: string[] = JSON.parse(row.classes);
        // Un elemento senza classi è privato come quelli con una classe personale.
        return [row.id, { owner: row.owner, hidden: row.hidden === 1, classes, scope: classes.length ? Math.max(...classes.map((id) => scopes.get(id) ?? 0)) : 2 }];
      }));
    const listed = (table: string, key: string, id: string): string =>
      `(SELECT json_group_array(class_id) FROM (SELECT class_id FROM ${table} WHERE ${key} = ${id} ORDER BY position))`;
    const folders = read(`SELECT id, user_id AS owner, 0 AS hidden, ${listed('folder_classes', 'folder_id', 'folders.id')} AS classes FROM folders`);
    return {
      files: read(`SELECT id, owner_id AS owner, trashed_at IS NOT NULL AS hidden, ${listed('file_classes', 'file_id', 'files.id')} AS classes FROM files`),
      events: read('SELECT id, owner_id AS owner, deleted_at IS NOT NULL AS hidden, json_array(class_id) AS classes FROM events'),
      // Le playlist non hanno classi: una finta dice che sono condivise.
      playlists: read(`SELECT id, owner_id AS owner, 0 AS hidden, iif(shared, '["condivisa"]', '[]') AS classes FROM playlists`),
      folders: new Map([...folders].map(([id, { owner, classes, scope }]) => [id, { owner, secret: classes.length > 0 && scope === 2, empty: !classes.length }])),
    };
  }

  // -------------------------------------------------------------- Che cosa vede ognuno, chiesto al server

  async look(client: Client, said: string): Promise<View> {
    const read = (path: string): Promise<any> => client.ok(200, 'GET', path);
    const [files, trash, folders, numbers, calendar, bootstrap] = await Promise.all([
      readAll(client, '/files'), readAll(client, '/trash'), read('/folders'), read('/files/summary'),
      read('/calendar/occurrences?from=2026-12-01&to=2026-12-31&tz=Europe/Rome'), read('/bootstrap'),
    ]);
    // I numeri il server li tiene pronti: dopo ogni operazione devono essere quelli che si ottengono contando le righe.
    const count = (keys: string[]): object => Object.fromEntries([...Map.groupBy(keys, (key) => key)].map(([key, same]) => [key, same.length]));
    assert.deepEqual(numbers, {
      total: files.length, unplaced: files.filter((file) => !file.placed).length, unclassified: files.filter((file) => !file.class_ids.length).length,
      by_class: count(files.flatMap((file) => file.class_ids)), by_kind: count(files.map((file) => file.kind)), trash: trash.length,
    }, `${said}: i numeri di ${client.id}`);
    for (const { id, file_count: known } of folders.items) assert.equal(known, files.filter((file) => file.folder_id === id).length, `${said}: file nella cartella ${id}`);
    const { me: { used_bytes: _, ...me }, users, classes } = bootstrap;
    const view: View = { files: sorted(files), trash: sorted(trash), folders: sorted(folders.items), calendar: sorted(calendar.items), me, users, classes };
    if (me.role !== 'admin') return view;
    const quiet = ({ last_seen_at: _seen, session_count: _sessions, ...rest }: any): object => rest;
    return { ...view, admin_users: (await read('/admin/users')).items.map(quiet), admin_classes: (await read('/admin/classes')).items };
  }

  async lookAll(said: string): Promise<Map<string, View>> {
    return new Map(await Promise.all([...this.people.values()].map(async ({ client }) => [client.id, await this.look(client, said)] as const)));
  }

  // -------------------------------------------------------------- Un'operazione

  grant(): object {
    return { view: this.random.chance(0.7), add: this.random.chance(0.5), edit: this.random.pick(LEVELS), delete: this.random.pick(LEVELS) };
  }

  /** Chi chiede di solito amministra, ma non sempre: gli altri devono essere rifiutati. */
  request(): Request {
    const { random } = this;
    const all = [...this.people.values()].map(({ client }) => client);
    const admins = all.filter(({ id }) => (this.views.get(id)!['me'] as any).role === 'admin');
    const [who, leaving] = [random.pick(random.chance(0.9) ? admins : all), random.pick(all)];
    const users = this.ids('SELECT id FROM users ORDER BY rowid');
    const area = random.pick(['files', 'calendar']);
    const classes = this.classes(area);
    const [user, klass, target] = [random.pick(users), random.pick(classes) ?? newId(), random.chance(0.7) ? random.pick(classes) : null];
    const scope = random.pick(area === 'files' ? ['shared', 'personal'] : SCOPES);
    const rights = (key: string, ids: string[]): object => ({ grants: random.some(ids, 0.4).map((id) => ({ [key]: id, ...this.grant() })) });
    const fresh = { area, name: newId(), color: '#0B6B74', icon: 'box', scope, default_grant: this.grant() };
    const person = { username: `n${newId().slice(-12)}`, display_name: 'Nuovo', ...(random.chance(0.3) ? { copy_grants_from: user } : {}) };
    const farewell = { password: PASSWORD, shared: random.pick(['transfer', 'delete']), new_admin_id: random.chance(0.5) ? random.pick(users) : null };
    const kinds: [weight: number, request: Omit<Request, 'who'> & { who?: Client }][] = [
      [6, { kind: 'permessi', method: 'PUT', path: `/admin/users/${user}/grants`, body: rights('class_id', this.ids('SELECT id FROM classes ORDER BY rowid')), about: user }],
      [5, { kind: 'permessi', method: 'PUT', path: `/admin/classes/${klass}/grants`, body: rights('user_id', users), about: klass }],
      [8, { kind: 'ambito', method: 'PATCH', path: `/admin/classes/${klass}`, body: { scope }, about: klass }],
      [6, { kind: 'elimina classe', method: 'DELETE', path: `/admin/classes/${klass}${target ? `?reassign_to=${target}` : ''}`, target, about: klass }],
      [4, { kind: 'classe', method: 'POST', path: '/admin/classes', body: fresh, about: '' }],
      [3, { kind: 'persona', method: 'PATCH', path: `/admin/users/${user}`, body: { role: random.pick(['admin', 'member']) }, about: user }],
      [3, { kind: 'persona', method: 'PATCH', path: `/admin/users/${user}`, body: { active: random.chance(0.6) }, about: user }],
      [3, { kind: 'nuova persona', method: 'POST', path: '/admin/users', body: person, about: '' }],
      [2, { kind: 'elimina persona', method: 'DELETE', path: `/admin/users/${user}`, body: { transfer_to: random.pick(users) }, about: user }],
      [2, { kind: 'se ne va', method: 'DELETE', path: '/me', body: farewell, about: leaving.id, who: leaving }],
    ];
    let ticket = random.int(kinds.reduce((sum, [weight]) => sum + weight, 0));
    return { who, ...kinds.find(([weight]) => (ticket -= weight) < 0)![1] };
  }

  async step(label: string): Promise<string> {
    const request = this.request();
    const { who, kind, method, path, body, about } = request;
    const before = this.state();
    this.signals = [];
    const reply: Reply = await who.send(method, path, body);
    const said = `${label}: ${method} ${path} ${JSON.stringify(body) ?? ''} → ${reply.status}`;
    assert.ok([200, 201, 204, 403, 404, 409, 422].includes(reply.status), `${said} ${JSON.stringify(reply.body)}`);
    const after = this.state();
    if (reply.status >= 400) {
      assert.deepEqual(after, before, `${said}: rifiutata, ma qualcosa è cambiato`);
      assert.deepEqual(this.signals, [], `${said}: rifiutata, ma ha avvisato qualcuno`);
      return kind + reply.status;
    }
    if (kind === 'nuova persona') {
      this.nass.ctx.db.run('UPDATE users SET password_hash = ? WHERE id = ?', passwordHash, reply.body.user.id);
      this.enter(this.nass.login(reply.body.user.id));
    }
    if (kind === 'elimina persona' || kind === 'se ne va') this.people.delete(about);
    if (body?.['active'] === false) this.people.delete(about);
    if (body?.['active'] === true && !this.people.has(about)) this.enter(this.nass.login(about));
    this.compare(before, after, request, said);
    await this.checkViews(after, said);
    return kind;
  }

  // -------------------------------------------------------------- Che cosa non deve mai succedere

  compare(before: State, after: State, { who, kind, body, about, target }: Request, said: string): void {
    const { db } = this.nass.ctx;
    const gone = kind === 'elimina persona' || kind === 'se ne va' ? about : null;
    const thrown = body?.['shared'] === 'delete';
    // Solo chi esegue può aprire ciò che è suo, cambiando o eliminando una classe.
    const mayOpen = kind === 'ambito' || kind === 'elimina classe';
    const heirs = new Set<string>();
    for (const what of ['files', 'events', 'playlists'] as const) {
      for (const [id, was] of before[what]) {
        const is = after[what].get(id);
        const at = `${said}: ${what} ${id}`;
        const [secret, orphan] = [was.scope > 0, was.owner === gone];
        if (!is) {
          // I file condivisi non spariscono mai: al massimo finiscono nel cestino. Quelli privati solo se è il proprietario ad andarsene.
          assert.ok(orphan && (what === 'files' ? secret && kind === 'se ne va' : secret || thrown), `${at} è sparito`);
          continue;
        }
        if (is.scope < was.scope) assert.ok(mayOpen && was.owner === who.id, `${at} era più riservato`);
        if (!orphan) assert.equal(is.owner, was.owner, `${at} ha cambiato proprietario`);
        else if (!secret) heirs.add(is.owner);
        else assert.ok(what === 'files' && is.owner === who.id && kind === 'elimina persona', `${at}, privato, è di qualcun altro`);
        assert.equal(is.hidden, was.hidden || (orphan && thrown), `${at}: cestino`);
        const classes = kind === 'elimina classe' ? was.classes.flatMap((klass) => (klass === about ? (target ?? []) : klass)) : was.classes;
        assert.deepEqual(is.classes, [...new Set(classes)], `${at}: classi`);
      }
    }
    assert.ok(heirs.size <= 1, `${said}: ciò che è condiviso è finito a ${heirs.size} persone`);
    const mayInherit = kind === 'elimina persona' ? 'SELECT id FROM users WHERE id = ?' : `SELECT id FROM users WHERE id = ? AND ${CAPABLE}`;
    for (const heir of heirs) assert.ok(db.get(mayInherit, heir) && (body?.['transfer_to'] ?? heir) === heir, `${said}: eredita la persona sbagliata`);
    for (const [id, folder] of after.folders) {
      const safe = !before.folders.get(id)!.secret || folder.secret || folder.empty;
      assert.ok(safe, `${said}: ciò che si copia nella cartella ${id} era privato, adesso verrebbe pubblicato`);
    }
    assert.ok(db.get(`SELECT 1 FROM users WHERE ${CAPABLE}`), `${said}: nessuno può più amministrare`);
    assert.deepEqual(db.all('PRAGMA foreign_key_check'), [], said);
    const lost = db.get('SELECT count(*) AS n FROM uploads u, json_each(u.class_ids) c WHERE c.value NOT IN (SELECT id FROM classes)')!['n'];
    assert.equal(lost, 0, `${said}: caricamenti con una classe che non c'è`);
  }

  async checkViews(state: State, said: string): Promise<void> {
    const views = await this.lookAll(said);
    for (const [id, view] of views) {
      for (const file of view['files'] as any[]) {
        const real = state.files.get(file.id)!;
        assert.ok(!real.hidden && (real.owner === id || real.scope === 0), `${said}: ${id} vede il file privato ${file.id}`);
      }
      const isAdmin = (view['me'] as any).role === 'admin'; // nel cestino, e solo lì, chi amministra vede tutto
      for (const file of view['trash'] as any[]) {
        const real = state.files.get(file.id)!;
        assert.ok(real.hidden && (isAdmin || real.owner === id || real.scope === 0), `${said}: ${id} vede nel cestino il file privato ${file.id}`);
      }
      for (const event of view['calendar'] as any[]) {
        const real = state.events.get(event.id)!;
        const open = real.owner === id || real.scope === 0 || event.guests.some((guest: any) => guest.user_id === id);
        const veiled = real.scope === 1 && event.access === 'busy' && event.title === 'Occupato';
        assert.ok(!real.hidden && (open || veiled), `${said}: ${id} vede l'impegno privato ${event.id}`);
      }
      this.checkSignals(id, this.views.get(id), view, said);
      const phone = this.people.get(id)!;
      if (this.random.chance(0.7)) continue; // non tutti i telefoni sono sempre accesi
      await phone.sync(1 + this.random.int(40));
      assert.deepEqual(sorted(phone.files.values()), view['files'], `${said}: file sul telefono di ${id}`);
      assert.deepEqual(sorted(phone.folders.values()), view['folders'], `${said}: cartelle sul telefono di ${id}`);
    }
    this.views = views;
  }

  /** Chi vede qualcosa di diverso da prima deve aver ricevuto almeno un argomento che glielo faccia rileggere. */
  checkSignals(id: string, was: View | undefined, is: View, said: string): void {
    const told = new Set(this.signals.filter((change) => change.users?.includes(id)).flatMap((change) => change.topics));
    const wake: Record<string, string[]> = {
      files: ['files'], trash: ['files'], folders: ['folders'], calendar: ['calendar'], me: ['me'], users: ['users'], classes: ['classes', 'me'],
      admin_users: ['users', 'classes', 'me', 'files'], admin_classes: ['classes', 'users', 'files', 'calendar'],
    };
    for (const [part, topics] of Object.entries(wake)) {
      if (!was || !(part in was) || !(part in is) || JSON.stringify(was[part]) === JSON.stringify(is[part])) continue;
      assert.ok(topics.some((topic) => told.has(topic as 'me')), `${said}: a ${id} è cambiato "${part}", ma ha saputo solo di [${[...told]}]`);
    }
  }
}

async function run(t: TestContext, seed: number, steps: number): Promise<Map<string, number>> {
  const world = new World(await startNass(t), seed);
  const done = new Map<string, number>();
  for (let i = 0; i < steps; i++) {
    if (i % 5 === 0) await world.refresh();
    const kind = await world.step(`seme ${seed}, passo ${i}`);
    done.set(kind, (done.get(kind) ?? 0) + 1);
  }
  return done;
}

const [first = 1, last = first + 2] = (process.env['SEMI'] ?? '').split('-').filter(Boolean).map(Number);

test('operazioni di amministrazione a caso: niente si perde e niente di privato diventa visibile', async (t) => {
  const done = new Map<string, number>();
  for (let seed = first; seed <= last; seed++) {
    await t.test(`seme ${seed}`, async (t) => {
      for (const [kind, n] of await run(t, seed, 40)) done.set(kind, (done.get(kind) ?? 0) + n);
    });
  }
  if (process.env['SEMI']) t.diagnostic(JSON.stringify(Object.fromEntries([...done].sort())));
  else assert.ok(done.size >= 12, `le operazioni provate sono abbastanza varie: ${[...done.keys()]}`);
});
