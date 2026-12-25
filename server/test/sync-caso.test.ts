import { strict as assert } from 'node:assert';
import { test, type TestContext } from 'node:test';
import type { Change } from '../src/core/bus.ts';
import { newId } from '../src/core/ids.ts';
import { splitExt } from '../src/core/names.ts';
import { resetSync } from '../src/files/changes.ts';
import type { FolderJson } from '../src/files/folders.ts';
import type { FileJson } from '../src/files/model.ts';
import { addFile, assertUniqueNames, Phone, Random, readAll, sendText, sorted } from './file-help.ts';
import { startNass, type Client, type Nass } from './help.ts';

// Persone, permessi, classi, cartelle e operazioni a caso. Dopo ogni passo la copia che un telefono ricostruisce con la sincronizzazione deve essere
// uguale all'elenco vero, i numeri del riepilogo devono tornare, e nessuno deve sapere dell'esistenza di ciò che non può vedere.
// Per provare altri semi: SEMI=1-200 node --test test/sync-caso.test.ts

const NAMES = ['a.txt', 'A.txt', 'a', 'b.pdf', 'B.pdf', 'foto.jpg', 'FOTO.JPG', 'Nota', 'nota', 'è.txt', 'È.TXT', 'e.txt', 'c.tar.gz', 'Casa', 'casa'];
const GRANTS = ['----', 'v---', 'va--', 'vao-', 'vaoo', 'va*-', 'va**', 'v-*o', 'v-o*'];
// Nei semi pari l'archivio è affollato: pochi nomi, quasi tutti vedono tutto, e gli omonimi si scontrano di continuo.
const FEW_NAMES = ['a.txt', 'A.txt', 'a'];
const WIDE_GRANTS = ['va**', 'va**', 'va**', 'vaoo', '----'];
/** Finali degli id decisi a mano: due omonimi con le stesse ultime quattro lettere capitano una volta su un milione, qui spesso. */
const TAILS = ['aaaa', 'bbbb'];

class World {
  readonly nass: Nass;
  readonly random: Random;
  readonly crowded: boolean;
  readonly people: Client[] = [];
  readonly phones: Phone[] = [];
  readonly classes: string[] = [];
  /** Tutto ciò che ciascuno ha visto almeno una volta: solo di questo può sentir parlare. */
  readonly seen = new Map<string, Set<string>>();
  readonly signals: Change[] = [];
  lastSeq = 0;

  constructor(nass: Nass, seed: number) {
    this.nass = nass;
    this.random = new Random(seed);
    this.crowded = seed % 2 === 0;
    ['ada', 'bea', 'ciro', 'dina'].forEach((name, i) => this.people.push(nass.user(name, { role: i === 0 ? 'admin' : 'member' })));
    for (let i = 0; i < 5; i++) this.addClass(i > 2 ? 'personal' : 'shared');
    for (const person of this.people) {
      this.phones.push(new Phone(person));
      this.seen.set(person.id, new Set());
    }
    if (this.crowded) for (let i = 0; i < 20; i++) this.create(this.random.pick(this.people).id, {});
    this.lastSeq = nass.ctx.db.get<{ seq: number | null }>('SELECT max(seq) AS seq FROM changes')!.seq ?? 0;
    nass.ctx.bus.subscribe((change) => this.signals.push(change));
  }

  create(owner: string, placed: { folder?: string | null }): string {
    const { random, crowded, nass } = this;
    const middle = Array.from({ length: 12 }, () => random.pick([...'0123456789abcdef'])).join('');
    const id = random.chance(0.5) ? newId().slice(0, 10) + middle + (crowded ? TAILS[0]! : random.pick(TAILS)) : newId();
    const name = this.name();
    const classes = random.some(this.classes, crowded ? 0.7 : 0.4);
    addFile(nass, owner, name, classes, { id, ...placed });
    return `${owner} crea ${id} "${name}" in ${classes.length} classi, ${JSON.stringify(placed)}`;
  }

  addClass(scope: 'shared' | 'personal'): void {
    const grants = Object.fromEntries(this.people.slice(1).map((person) => [person.id, this.random.pick(this.crowded ? WIDE_GRANTS : GRANTS)]));
    const template = this.random.pick([null, null, 'Nota {mese}', '{nome} {utente}']);
    this.classes.push(this.nass.klass('files', `Classe ${newId()}`, grants, { scope, ...(template ? { template } : {}) }));
  }

  /** Nell'ordine in cui sono nati: gli id sono casuali, e con quelli lo stesso seme non rifarebbe le stesse cose. */
  ids(table: string, where = '1', ...params: string[]): string[] {
    return this.nass.ctx.db.all<{ id: string }>(`SELECT id FROM ${table} WHERE ${where} ORDER BY rowid`, ...params).map((row) => row.id);
  }

  /** Un nome qualunque, a volte costruito apposta per scontrarsi con quello che il server inventerebbe per un omonimo. */
  name(): string {
    const { random, nass } = this;
    const files = nass.ctx.db.all<{ id: string; name: string }>('SELECT id, name FROM files ORDER BY rowid');
    if (!files.length || random.chance(this.crowded ? 0.5 : 0.75)) return random.pick(this.crowded ? FEW_NAMES : NAMES);
    const file = random.pick(files);
    const { stem, ext } = splitExt(file.name);
    return `${stem} (${file.id.slice(-4)})${ext ? `.${ext}` : ''}`;
  }

  /** Un passo a caso. Le richieste possono anche essere rifiutate: basta che la risposta sia prevista. */
  async step(): Promise<string> {
    const { random, nass, classes } = this;
    const { ctx } = nass;
    const who = random.pick(this.people);
    const files = this.ids('files');
    const file = files.length ? random.pick(files) : newId();
    const folders = this.ids('folders', 'user_id = ?', who.id);
    const folder = folders.length && random.chance(0.8) ? random.pick(folders) : null;
    const some = random.shuffle(random.some(classes, 0.4));
    const ask = async (method: string, path: string, body?: unknown): Promise<string> => {
      const reply = await who.send(method, path, body);
      assert.ok([200, 201, 204, 403, 404, 409, 422].includes(reply.status), `${method} ${path}: ${reply.status} ${JSON.stringify(reply.body)}`);
      return `${nass.ctx.db.get('SELECT username FROM users WHERE id = ?', who.id)!['username']} ${method} ${path} ${JSON.stringify(body) ?? ''} → ${reply.status}`;
    };
    // Solo testi: foto, audio e PDF vengono analizzati dopo, per conto loro, e cambierebbero tra un confronto e l'altro.
    const upload = async (wish: Record<string, unknown>): Promise<string> => {
      const reply = await sendText(who, { modified_at: random.int(1e12), ...wish }, random.pick(['', 'a', 'due']));
      assert.ok([200, 201, 403, 404, 409, 422].includes(reply.status), `caricamento ${JSON.stringify(wish)}: ${reply.status} ${JSON.stringify(reply.body)}`);
      return `${who.id} carica ${JSON.stringify(wish)} → ${reply.status}`;
    };
    const texts = ctx.db.all<{ id: string; rev: number }>("SELECT id, rev FROM files WHERE ext NOT IN ('jpg', 'pdf') ORDER BY rowid");
    const everyone = this.people.map((person) => person.id);
    const actions: [weight: number, run: () => Promise<string> | string][] = [
      [10, () => this.create(who.id, random.chance(0.5) ? { folder } : {})],
      [5, () => upload({ name: this.name().replace(/\.(jpg|pdf)$/i, '.txt'), class_ids: some, folder_id: random.pick([folder, 'unplaced']) })],
      [8, () => {
        const { id, rev } = texts.length ? random.pick(texts) : { id: newId(), rev: 1 };
        return upload({ replace_file_id: id, base_rev: random.chance(0.8) ? rev : rev + 1 });
      }],
      [6, () => ask('PATCH', `/files/${file}`, { name: this.name() })],
      [6, () => ask('PATCH', `/files/${file}`, { class_ids: some })],
      [2, () => ask('PATCH', `/files/${file}`, { name: this.name(), class_ids: some, modified_at: random.int(1e12) })],
      [8, () => ask('PUT', `/files/${file}/placement`, { folder_id: folder })],
      [3, () => ask('DELETE', `/files/${file}/placement`)],
      [5, () => ask('DELETE', `/files/${file}`)],
      [5, () => ask('POST', `/files/${file}/restore`)],
      [2, () => ask('DELETE', `/trash/${file}`)],
      [this.crowded ? 2 : 6, () => ask('POST', '/folders', { name: this.name(), parent_id: folder, default_class_ids: some })],
      [5, () => ask('PATCH', `/folders/${random.pick([...folders, newId()])}`, { name: this.name(), ...(random.chance(0.5) ? { parent_id: folder } : {}) })],
      [3, () => ask('DELETE', `/folders/${random.pick([...folders, newId()])}`)],
      [8, () => {
        const op = random.pick(['move', 'unplace', 'classify', 'trash', 'restore', 'purge']);
        return ask('POST', '/files/batch', { op, ids: random.shuffle(random.some(files, 0.4)).slice(0, 500), folder_id: folder, class_ids: some, mode: random.pick(['replace', 'add', 'remove']) });
      }],
      [2, () => {
        const [person, classId, grant] = [random.pick(this.people), random.pick(classes), random.pick(GRANTS)];
        nass.grant(person.id, classId, grant);
        resetSync(ctx, null, [person.id], ['me', 'files']);
        return `permesso ${grant} su ${classId} a ${person.id}`;
      }],
      [1, () => {
        const classId = random.pick(classes);
        ctx.db.run("UPDATE classes SET scope = CASE scope WHEN 'shared' THEN 'personal' ELSE 'shared' END WHERE id = ?", classId);
        resetSync(ctx, null, everyone, ['me', 'files']);
        return `cambia visibilità ${classId}`;
      }],
      [1, () => {
        ctx.db.run("UPDATE users SET role = CASE role WHEN 'admin' THEN 'member' ELSE 'admin' END WHERE id = ?", who.id);
        resetSync(ctx, null, [who.id], ['me', 'files']);
        return `cambia ruolo ${who.id}`;
      }],
      [1, () => {
        const classId = classes.splice(random.int(classes.length), 1)[0]!;
        ctx.db.tx(() => {
          ctx.db.run('DELETE FROM file_classes WHERE class_id = ?', classId);
          ctx.db.run('DELETE FROM classes WHERE id = ?', classId);
          resetSync(ctx, null, everyone, ['classes', 'files']);
        });
        this.addClass(random.chance(0.7) ? 'shared' : 'personal');
        return `elimina la classe ${classId}`;
      }],
    ];
    let ticket = random.int(actions.reduce((sum, [weight]) => sum + weight, 0));
    return await actions.find(([weight]) => (ticket -= weight) < 0)![1]();
  }

  /** Confronta tutto. `label` finisce nel messaggio, così si capisce quale passo ha rotto qualcosa. */
  async check(label: string): Promise<void> {
    const { random, nass } = this;
    const before = new Map([...this.seen].map(([userId, ids]) => [userId, new Set(ids)]));
    await Promise.all(this.people.map(async (person, i) => {
      const sort = random.pick(['name', 'modified', 'created', 'size']);
      const [files, { items: folders }, summary] = await Promise.all([
        readAll(person, `/files?sort=${sort}`, 1 + random.int(200)),
        person.ok<{ items: FolderJson[] }>(200, 'GET', '/folders'),
        person.ok(200, 'GET', '/files/summary'),
      ]);
      const mine = this.seen.get(person.id)!;
      for (const item of [...files, ...folders]) mine.add(item.id);
      this.checkClasses(person, files, folders, label);
      if (random.chance(0.1)) await this.checkHidden(person, new Set(files.map((file) => file.id)), label);
      assertUniqueNames(files, folders, `${label}, ${person.id}`);
      this.checkNumbers(files, folders, summary, label);
      // Non tutti i telefoni sono sempre accesi.
      if (random.chance(0.6)) await this.checkPhone(this.phones[i]!, files, folders, label);
    }));
    this.checkJournal(before, label);
    assert.equal(nass.ctx.db.raw.isTransaction, false);
  }

  /** Nessuno legge l'id di una classe che non conosce, né se ne vede proporre una in cui non può aggiungere. */
  checkClasses(person: Client, files: FileJson[], folders: FolderJson[], label: string): void {
    const { db } = this.nass.ctx;
    if (db.get("SELECT 1 FROM users WHERE id = ? AND role = 'admin'", person.id)) return;
    const allowed = (column: string): Set<string> => new Set(db.all<{ id: string }>(`SELECT class_id AS id FROM grants WHERE user_id = ? AND ${column} = 1`, person.id).map((row) => row.id));
    const [known, addable] = [allowed('can_view'), allowed('can_add')];
    for (const file of files) assert.ok(file.class_ids.every((id) => known.has(id)), `${label}: ${person.id} legge una classe che non conosce in "${file.name}"`);
    for (const folder of folders) assert.ok(folder.default_class_ids.every((id) => addable.has(id)), `${label}: classe predefinita in cui ${person.id} non può aggiungere`);
  }

  /** Un file che la persona non vede risponde come uno che non esiste, a qualunque richiesta. */
  async checkHidden(person: Client, visible: Set<string>, label: string): Promise<void> {
    const { db } = this.nass.ctx;
    // Nel cestino può vederlo anche chi non l'ha più negli elenchi: di quelli si occupano le prove con i vettori.
    const hidden = this.ids('files', 'trashed_at IS NULL').filter((id) => !visible.has(id));
    if (!hidden.length || db.get("SELECT 1 FROM users WHERE id = ? AND role = 'admin'", person.id)) return;
    const answers = async (id: string): Promise<unknown[]> => {
      const out: unknown[] = [];
      for (const [method, path, body] of [
        ['GET', `/files/${id}`], ['PATCH', `/files/${id}`, { name: 'x' }], ['PUT', `/files/${id}/placement`, { folder_id: null }], ['DELETE', `/files/${id}/placement`], ['DELETE', `/files/${id}`],
        ['POST', `/files/${id}/restore`], ['DELETE', `/trash/${id}`], ...['move', 'unplace', 'classify', 'trash', 'restore', 'purge'].map((op) => ['POST', '/files/batch', { op, ids: [id], folder_id: null, class_ids: [] }] as const),
      ] as const) {
        const { status, body: reply } = await person.send(method, path, body);
        out.push([method, path.replace(id, '…'), status, JSON.stringify(reply).replaceAll(id, '…')]);
      }
      return out;
    };
    assert.deepEqual(await answers(this.random.pick(hidden)), await answers(newId()), `${label}: ${person.id} distingue un file nascosto da uno che non c'è`);
  }

  checkNumbers(files: FileJson[], folders: FolderJson[], summary: any, label: string): void {
    const count = (keys: string[]): Record<string, number> => {
      const out: Record<string, number> = {};
      for (const key of keys) out[key] = (out[key] ?? 0) + 1;
      return out;
    };
    const { trash: _, ...numbers } = summary;
    assert.deepEqual(numbers, {
      total: files.length, unplaced: files.filter((file) => !file.placed).length, unclassified: files.filter((file) => !file.class_ids.length).length,
      by_class: count(files.flatMap((file) => file.class_ids)), by_kind: count(files.map((file) => file.kind)),
    }, `${label}: riepilogo`);
    const inside = count(files.flatMap((file) => file.folder_id ?? []));
    for (const folder of folders) assert.equal(folder.file_count, inside[folder.id] ?? 0, `${label}: file in "${folder.name}"`);
  }

  async checkPhone(phone: Phone, files: FileJson[], folders: FolderJson[], label: string): Promise<void> {
    const pages = await phone.sync(1 + this.random.int(30));
    const known = this.seen.get(phone.client.id)!;
    for (const page of pages) {
      for (const id of [...page.files.deleted, ...page.folders.deleted]) assert.ok(known.has(id), `${label}: ${phone.client.id} sente parlare di ${id}, che non ha mai visto`);
    }
    assert.deepEqual(sorted(phone.files.values()), sorted(files), `${label}: file sul telefono di ${phone.client.id}`);
    assert.deepEqual(sorted(phone.folders.values()), sorted(folders), `${label}: cartelle sul telefono di ${phone.client.id}`);
  }

  /** Ogni riga del diario parla di qualcosa che quella persona vedeva prima o vede adesso, e chi ha righe nuove è stato avvisato una volta sola. */
  checkJournal(before: Map<string, Set<string>>, label: string): void {
    const rows = this.nass.ctx.db.all<{ seq: number; user_id: string; kind: string; entity_id: string }>('SELECT seq, user_id, kind, entity_id FROM changes WHERE seq > ? ORDER BY seq', this.lastSeq);
    this.lastSeq = rows.at(-1)?.seq ?? this.lastSeq;
    for (const row of rows) {
      if (row.kind === 'reset') continue;
      const known = this.seen.get(row.user_id)!.has(row.entity_id) || before.get(row.user_id)!.has(row.entity_id);
      assert.ok(known, `${label}: nel diario di ${row.user_id} c'è ${row.entity_id}, che non ha mai visto`);
    }
    const told = this.signals.splice(0).flatMap((signal) => signal.users ?? []);
    assert.equal(new Set(told).size, told.length, `${label}: qualcuno è stato avvisato due volte`);
    // La riga di partenza che `newest` dà a chi non ne ha non è una modifica.
    const touched = new Set(rows.filter((row) => row.kind !== 'reset').map((row) => row.user_id));
    for (const userId of touched) assert.ok(told.includes(userId), `${label}: ${userId} non è stato avvisato`);
  }
}

async function run(t: TestContext, seed: number, steps: number): Promise<void> {
  let clock = Date.UTC(2026, 11, 24);
  const world = new World(await startNass(t, { now: () => clock }), seed);
  await world.check(`seme ${seed}, all'inizio`);
  for (let i = 0; i < steps; i++) {
    // Ogni tanto due operazioni capitano nello stesso millisecondo.
    if (world.random.chance(0.8)) clock += 1000;
    const done = await world.step();
    await world.check(`seme ${seed}, passo ${i} (${done})`);
  }
  // Alla fine si accendono tutti i telefoni.
  for (const phone of world.phones) {
    const [files, folders] = [await readAll(phone.client, '/files'), await phone.client.ok<{ items: FolderJson[] }>(200, 'GET', '/folders')];
    await world.checkPhone(phone, files, folders.items, `seme ${seed}, alla fine`);
  }
}

const [from, to] = (process.env['SEMI'] ?? '1-4').split('-').map(Number);
for (let seed = from!; seed <= (to ?? from!); seed++) {
  test(`operazioni a caso, seme ${seed}: ogni telefono arriva allo stesso elenco del server`, async (t) => {
    await run(t, seed, 100);
  });
}
