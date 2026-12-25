import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { Named } from '../src/core/db.ts';
import { newId } from '../src/core/ids.ts';
import { fileSortKey, nameKey, searchKey } from '../src/core/names.ts';
import { changeFiles } from '../src/files/changes.ts';
import type { FileJson } from '../src/files/model.ts';
import { addFile, Random, readAll, scenario } from './file-help.ts';
import { startNass, type Client, type Nass } from './help.ts';

interface Truth {
  id: string;
  search: string;
  sort: string;
  kind: string;
  size: number;
  created: number;
  modified: number;
  owner: string;
  classes: string[];
  trashed: boolean;
  /** Utente → cartella ('' = radice). */
  places: Map<string, string>;
}
interface Filters {
  folder?: string;
  class?: string[];
  class_match?: 'any' | 'all';
  unclassified?: '1';
  kind?: string[];
  owner?: string;
  query?: string;
  sort?: 'name' | 'modified' | 'created' | 'recent' | 'size';
  order?: 'asc' | 'desc';
}

const KINDS = ['image', 'video', 'audio', 'document', 'archive', 'other'];
const WORDS = ['Bolletta', 'bolletta', 'Perché', 'perche', 'Zebra', 'àncora', 'ANCORA', 'Foto', 'IMG_0001', 'contratto di affitto', 'Élite', '100%', 'a_b'];
const LONG = 'Verbale della riunione del consiglio di amministrazione straordinario del mese di ';

/** Un archivio grande quanto basta perché il server usi entrambe le strade: prendere tutti i file e ordinarli, o scorrere l'indice. */
class Archive {
  readonly people: Client[];
  readonly classes: string[] = [];
  readonly scopes = new Map<string, string>();
  readonly views = new Map<string, Set<string>>();
  readonly folders = new Map<string, string[]>();
  readonly files: Truth[] = [];
  readonly random = new Random(7);

  constructor(nass: Nass, count: number) {
    const { random } = this;
    const { db } = nass.ctx;
    this.people = [nass.user('ada', { role: 'admin' }), nass.user('bea'), nass.user('ciro'), nass.user('dina')];
    const [ada, bea, ciro, dina] = this.people as [Client, Client, Client, Client];
    // Bea vede quasi tutto, Ciro metà, Dina pochissimo.
    const grants: [string, 'shared' | 'personal', Client[]][] = [
      ['Grande', 'shared', [bea, ciro]], ['Media', 'shared', [bea, ciro]], ['Solo Bea', 'shared', [bea]], ['Rara', 'shared', [bea, dina]], ['Personale', 'personal', [bea, ciro, dina]], ['Nascosta', 'shared', []],
    ];
    for (const [name, scope, people] of grants) {
      const id = nass.klass('files', name, Object.fromEntries(people.map((person) => [person.id, 'va**'])), { scope });
      this.classes.push(id);
      this.scopes.set(id, scope);
      this.views.set(id, new Set([ada, ...people].map((person) => person.id)));
    }
    db.tx(() => {
      for (const person of this.people) {
        const ids = [newId(), newId(), newId()];
        ids.forEach((id, i) => db.run('INSERT INTO folders VALUES (?, ?, NULL, ?, ?, 0, 0)', id, person.id, `Cartella ${i}`, `cartella ${i}`));
        this.folders.set(person.id, ids);
      }
      for (let i = 0; i < count; i++) this.add(db, i);
    });
  }

  add(db: Nass['ctx']['db'], i: number): void {
    const { random, classes } = this;
    const [grande, media, soloBea, rara, personale, nascosta] = classes as [string, string, string, string, string, string];
    const name = random.chance(0.02) ? `${LONG}${random.int(3)}.pdf` : `${random.pick(WORDS)} ${random.int(400)}.${random.pick(['pdf', 'jpg', 'mp3'])}`;
    const title = random.chance(0.1) ? `Canzone ${random.pick(WORDS)}` : null;
    const file: Truth = {
      id: newId(), search: searchKey(name, title), sort: fileSortKey(name), kind: random.chance(0.9) ? random.pick(KINDS.slice(0, 2)) : random.pick(KINDS), size: random.int(60), created: 1000 + random.int(40), modified: 1000 + random.int(500) - 250,
      owner: random.chance(0.7) ? this.people[0]!.id : random.pick(this.people).id, trashed: random.chance(0.05), places: new Map(),
      classes: random.chance(0.03) ? [] : [
        ...(random.chance(0.6) ? [grande] : []), ...(random.chance(0.4) ? [media] : []), ...(random.chance(0.1) ? [soloBea] : []), ...(random.chance(0.01) ? [rara] : []),
        ...(random.chance(0.03) ? [personale] : []), ...(random.chance(0.05) ? [nascosta] : []),
      ],
    };
    this.files.push(file);
    db.run(
      `INSERT INTO files (id, name, name_key, sort_key, ext, mime, kind, size, sha256, object, owner_id, created_at, modified_at, updated_at, search, media_state, trashed_at) VALUES (?, ?, ?, ?, 'x', '', ?, ?, '', ?, ?, ?, ?, 0, ?, 'done', ?)`,
      file.id, name, nameKey(name), file.sort, file.kind, file.size, `o${i}`, file.owner, file.created, file.modified, file.search, file.trashed ? 1 : null,
    );
    file.classes.forEach((id, position) => db.run('INSERT INTO file_classes VALUES (?, ?, ?)', file.id, id, position));
    for (const person of this.people) {
      // Dina non ha mai sistemato niente, Ciro quasi tutto.
      if (!random.chance([0.2, 0.5, 0.99, 0][this.people.indexOf(person)]!)) continue;
      const folder = random.chance(0.3) ? '' : random.pick(this.folders.get(person.id)!);
      file.places.set(person.id, folder);
      db.run('INSERT INTO placements VALUES (?, ?, ?, 0)', person.id, file.id, folder || null);
    }
  }

  /** Le regole di docs/API.md scritte un'altra volta, senza guardare quelle del server. */
  expected(person: Client, filters: Filters): string[] {
    const admin = person === this.people[0];
    const knows = (classId: string): boolean => this.views.get(classId)?.has(person.id) ?? false;
    const visible = (file: Truth): boolean => {
      if (file.trashed) return false;
      if (admin && filters.owner) return true;
      const isPrivate = !file.classes.length || file.classes.some((id) => this.scopes.get(id) === 'personal');
      if (file.owner !== person.id) return !isPrivate && file.classes.some(knows);
      return !file.classes.length || file.classes.some(knows);
    };
    const words = searchKey(filters.query ?? '').split(' ').filter(Boolean);
    const found = this.files.filter((file) => {
      if (!visible(file)) return false;
      const place = file.places.get(person.id);
      if (filters.folder === 'unplaced' && place !== undefined) return false;
      if (filters.folder === 'root' && place !== '') return false;
      if (filters.folder && !['root', 'unplaced'].includes(filters.folder) && place !== filters.folder) return false;
      const has = (id: string): boolean => knows(id) && file.classes.includes(id);
      if (filters.class && !(filters.class_match === 'all' ? filters.class.every(has) : filters.class.some(has))) return false;
      if (filters.unclassified && file.classes.length) return false;
      if (filters.kind && !filters.kind.includes(file.kind)) return false;
      if (filters.owner && file.owner !== filters.owner) return false;
      return words.every((word) => file.search.includes(word));
    });
    const sort = filters.sort ?? 'name';
    const value = (file: Truth): number | string => ({ name: file.sort, size: file.size, created: file.created, modified: file.modified, recent: Math.max(file.created, file.modified) })[sort];
    const sign = (filters.order ?? (sort === 'name' ? 'asc' : 'desc')) === 'desc' ? -1 : 1;
    const compare = (a: string | number, b: string | number): number => (typeof a === 'string' ? Buffer.compare(Buffer.from(a), Buffer.from(b as string)) : a - (b as number));
    return found.sort((a, b) => sign * (compare(value(a), value(b)) || compare(a.id, b.id))).map((file) => file.id);
  }

  randomFilters(person: Client): Filters {
    const { random } = this;
    const out: Filters = {};
    if (random.chance(0.4)) out.folder = random.pick(['root', 'unplaced', ...this.folders.get(person.id)!]);
    if (random.chance(0.4)) out.class = random.some([...this.classes, newId()], 0.35);
    if (!out.class?.length) delete out.class;
    if (random.chance(0.5)) out.class_match = random.pick(['any', 'all']);
    if (random.chance(0.1)) out.unclassified = '1';
    if (random.chance(0.3)) out.kind = random.some(KINDS, 0.4);
    if (!out.kind?.length) delete out.kind;
    if (random.chance(0.3)) out.owner = random.pick([...this.people.map((one) => one.id), newId()]);
    if (random.chance(0.3)) out.query = random.pick(['BOLLETTA', 'perché 12', 'ancora', '0%', 'a_b', 'zebra jpg', 'canzone foto', 'riunione', 'niente', '1 2 3']);
    if (random.chance(0.8)) out.sort = random.pick(['name', 'modified', 'created', 'recent', 'size']);
    if (random.chance(0.6)) out.order = random.pick(['asc', 'desc']);
    return out;
  }
}

const address = (filters: Filters): string => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) for (const one of [value].flat()) query.append(key, one);
  return `/files?${query}`;
};

test('qualunque combinazione di filtri e ordine dà proprio quei file, senza buchi né doppioni tra una pagina e l\'altra', async (t) => {
  const nass = await startNass(t);
  const archive = new Archive(nass, 9000);
  const { random } = archive;
  let [walked, empty] = [0, 0];
  for (let i = 0; i < 120; i++) {
    const person = random.pick(archive.people);
    const filters = i < 5 ? { sort: (['name', 'modified', 'created', 'recent', 'size'] as const)[i]! } : archive.randomFilters(person);
    const expected = archive.expected(person, filters);
    if (!expected.length) empty++;
    const path = address(filters);
    const limit = random.pick([1, 7, 50, 200]);
    const found: string[] = [];
    let cursor: string | null = null;
    // Gli elenchi lunghi si seguono per qualche pagina.
    for (let page = 0; page < 4; page++) {
      const reply: { items: FileJson[]; next_cursor: string | null } = await person.ok(200, 'GET', `${path}&limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`);
      found.push(...reply.items.map((file) => file.id));
      cursor = reply.next_cursor;
      assert.equal(cursor === null, found.length === expected.length, `${path}: c'è un'altra pagina?`);
      if (!cursor) break;
      walked++;
    }
    assert.deepEqual(found, expected.slice(0, found.length), `${path}, colonna ${archive.people.indexOf(person)}`);
  }
  assert.ok(walked > 50 && empty < 60, `una prova che prova poco: ${walked} pagine, ${empty} elenchi vuoti`);
  // Un elenco intero, dalla prima all'ultima pagina.
  const bea = archive.people[1]!;
  assert.deepEqual((await readAll(bea, '/files?sort=size')).map((file) => file.id), archive.expected(bea, { sort: 'size' }));
  const { total, by_class: byClass, by_kind: byKind, unplaced } = await bea.ok(200, 'GET', '/files/summary');
  assert.equal(total, archive.expected(bea, {}).length);
  assert.equal(unplaced, archive.expected(bea, { folder: 'unplaced' }).length);
  for (const id of archive.classes) assert.equal(byClass[id] ?? 0, archive.expected(bea, { class: [id] }).length);
  for (const kind of KINDS) assert.equal(byKind[kind] ?? 0, archive.expected(bea, { kind: [kind] }).length);
});

test('l\'ordine alfabetico è quello che ci si aspetta in italiano', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  for (const name of ['Zucca', 'erba', 'Èlite', 'Edera', 'alba', 'Ábaco', 'été', 'Übung', 'uva', 'ÀNCORA', 'ancora 2', 'Ångström', '7 nani', 'ñandú', 'nave', '10 topi', 'Rata 10.pdf', 'rata.pdf', 'Rata 2 bis.pdf', 'Rata 2.pdf', 'Rata 009.pdf', `Rata ${'1'.repeat(12)}.pdf`, 'Rata 99999999.pdf', 'Rata 999999999.pdf', 'Rata uno.pdf']) nass.file(bea.id, name);
  const names = async (path: string): Promise<string[]> => (await readAll(bea, path, 4)).map((file) => file.name);
  const order = ['7 nani', '10 topi', 'Ábaco', 'alba', 'ÀNCORA', 'ancora 2', 'Ångström', 'Edera', 'Èlite', 'erba', 'été', 'ñandú', 'nave', 'rata.pdf', 'Rata 2.pdf', 'Rata 2 bis.pdf', 'Rata 009.pdf', 'Rata 10.pdf', 'Rata 99999999.pdf', 'Rata 999999999.pdf', `Rata ${'1'.repeat(12)}.pdf`, 'Rata uno.pdf', 'Übung', 'uva', 'Zucca'];
  assert.deepEqual(await names('/files'), order);
  assert.deepEqual(await names('/files?order=desc'), order.toReversed());
});

test('un cursore vale solo per la persona e i filtri con cui è nato', async (t) => {
  const nass = await startNass(t);
  const { people: { bea, ciro }, classes, ids } = scenario(nass);
  const [doc, fat] = ids('doc,fat');
  const path = `/files?class=${doc}&class=${fat}&sort=size`;
  const { next_cursor: cursor, items } = await bea.ok(200, 'GET', `${path}&limit=2`);
  assert.ok(typeof cursor === 'string' && !cursor.includes(items[1].id));
  const refused = async (person: Client, address: string): Promise<void> => {
    const { status, body } = await person.get(address);
    assert.deepEqual([status, body.error.code], [422, 'validation'], address);
    assert.match(JSON.stringify(body), /"cursor":/);
  };
  // Stessi filtri scritti in un altro modo, o un'altra lunghezza: è lo stesso elenco.
  const rest = (await bea.ok(200, 'GET', `${path}&limit=200&cursor=${cursor}`)).items;
  for (const same of [`/files?sort=size&class=${fat}&class=${doc}&order=desc&limit=200`, `${path}&class=${fat}&query=&folder=&limit=200`, `${path}&boh=1`]) {
    assert.deepEqual((await bea.ok(200, 'GET', `${same}&cursor=${cursor}`)).items, rest, same);
  }
  for (const other of [
    `/files?class=${doc}&sort=size`, `/files?class=${doc}&class=${fat}`, `${path}&order=asc`, `${path}&kind=image`, `${path}&owner=${ciro.id}`, `${path}&query=f`, `${path}&folder=root`,
    `${path}&folder=unplaced`, `${path}&unclassified=1`, `${path}&class_match=all`, `/files?class=${doc}&class=${classes['per']}&sort=size`,
  ]) await refused(bea, `${other}&cursor=${cursor}`);
  await refused(ciro, `${path}&cursor=${cursor}`);
  // Ogni carattere conta.
  for (let i = 0; i < cursor.length; i++) await refused(bea, `${path}&cursor=${cursor.slice(0, i)}${cursor[i] === 'A' ? 'B' : 'A'}${cursor.slice(i + 1)}`);
  for (const wrong of [cursor.slice(0, -1), `${cursor}A`, `${cursor}=`, `${cursor}.`, ` ${cursor}`, 'x', '0', 'null', '%00', '💥', 'A'.repeat(5000)]) await refused(bea, `${path}&cursor=${encodeURIComponent(wrong)}`);
  // Il cursore del cestino e quello della sincronizzazione sono un'altra cosa.
  await refused(bea, `${path}&cursor=${(await bea.ok(200, 'GET', '/sync/cursor')).cursor}`);
});

test('un cursore è corto anche quando i nomi sono lunghi, in qualunque scrittura', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  // iOS rifiuta pagine e ancore oltre i 500 byte: il contratto ne promette al massimo 300. Un'emoji ne occupa quattro, un carattere di controllo scritto in JSON sei.
  const names = ['字'.repeat(190), '💥'.repeat(98), '👨‍👩‍👧‍👦'.repeat(17), 'ﷺ'.repeat(190), 'ا'.repeat(190), '"'.repeat(190), 'a'.repeat(190), 'x'];
  const files = names.flatMap((name) => ['1', '2', '3'].map((n) => nass.file(bea.id, `${name}${n}.txt`)));
  files.push(nass.file(bea.id, 'y.mp3', [], { media: { title: '\u0001\\'.repeat(200), artist: '"'.repeat(200) } }), nass.file(bea.id, 'z.mp3'));
  for (const order of ['asc', 'desc']) {
    const found: string[] = [];
    for (let cursor = ''; ;) {
      const page = await bea.ok(200, 'GET', `/files?limit=1&order=${order}${cursor && `&cursor=${cursor}`}`);
      found.push(...page.items.map((file: FileJson) => file.id));
      if (!page.next_cursor) break;
      assert.match(page.next_cursor, /^[\w-]{1,300}$/, page.items[0].name);
      cursor = page.next_cursor;
    }
    assert.deepEqual(found.toSorted(), files.toSorted(), order);
  }
});

test('se l\'elenco cambia mentre lo si sfoglia nessun file resta fuori', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  // Nomi che si distinguono solo dopo 180 lettere: per intero, in un cursore di 300 caratteri, non ci stanno.
  const long = (n: number): string => `${'Relazione tecnica '.repeat(10)}${String(n).padStart(2, '0')}.pdf`;
  const files = Array.from({ length: 12 }, (_, i) => addFile(nass, bea.id, i < 6 ? long(i) : 'omonimo.txt'));
  for (const order of ['asc', 'desc']) {
    const plain = await readAll(bea, `/files?order=${order}`, 5);
    assert.deepEqual(plain.map((file) => file.id), order === 'asc' ? [...files.slice(6), ...files.slice(0, 6)] : files.slice(0, 6).toReversed().concat(files.slice(6).toReversed()));
  }
  for (const order of ['asc', 'desc']) {
    for (const change of ['rename', 'trash'] as const) {
      const seen = new Set<string>();
      const touched = new Set<string>();
      let cursor = '';
      for (let page = 0; page < 30; page++) {
        const reply = await bea.ok(200, 'GET', `/files?order=${order}&limit=2${cursor && `&cursor=${cursor}`}`);
        for (const file of reply.items) seen.add(file.id);
        // Sparisce proprio l'ultimo file della pagina, quello da cui il cursore riparte.
        const anchor = reply.items.at(-1);
        if (anchor && page % 2 === 0) {
          touched.add(anchor.id);
          if (change === 'trash') await bea.ok(204, 'DELETE', `/files/${anchor.id}`);
          else await bea.ok(200, 'PATCH', `/files/${anchor.id}`, { name: order === 'asc' ? 'AAA.txt' : 'ZZZ.txt' });
        }
        cursor = reply.next_cursor;
        if (!cursor) break;
      }
      assert.equal(cursor, null, 'l\'elenco non finisce mai');
      assert.deepEqual(files.filter((id) => !seen.has(id)), [], `${order}, ${change}`);
      for (const id of touched) {
        if (change === 'trash') await bea.ok(200, 'POST', `/files/${id}/restore`);
        else await bea.ok(200, 'PATCH', `/files/${id}`, { name: files.indexOf(id) < 6 ? long(files.indexOf(id)) : 'omonimo.txt' });
      }
    }
  }
});

test('i parametri sbagliati si spiegano, quelli vuoti non contano', async (t) => {
  const nass = await startNass(t);
  const { people: { bea, ciro } } = scenario(nass);
  for (const [query, field] of [
    ['folder=xyz', 'folder'], ['folder=ROOT', 'folder'], ['class=1', 'class'], [`class=${newId()}&class=no`, 'class'], ['class_match=some', 'class_match'], ['unclassified=si', 'unclassified'],
    ['kind=photo', 'kind'], ['kind=image&kind=', ''], ['owner=bea', 'owner'], ['sort=nome', 'sort'], ['order=su', 'order'], ['limit=0', 'limit'], ['limit=201', 'limit'], ['limit=-1', 'limit'],
    ['limit=1.5', 'limit'], ['limit=1e2', 'limit'], ['limit=dieci', 'limit'], ['include=tutto', 'include'], [`query=${'x'.repeat(501)}`, 'query'],
    [Array.from({ length: 101 }, () => `class=${newId()}`).join('&'), 'class'],
  ] as const) {
    const { status, body } = await bea.get(`/files?${query}`);
    assert.equal(status, field ? 422 : 200, query);
    if (field) assert.match(JSON.stringify(body), new RegExp(`"${field}":`), query);
  }
  const all = await bea.ok(200, 'GET', '/files');
  assert.deepEqual(await bea.ok(200, 'GET', '/files?folder=&class=&class_match=&unclassified=&kind=&owner=&query=%20&sort=&order=&limit=&cursor=&include=&altro=1'), all);
  assert.equal((await bea.ok(200, 'GET', '/files?unclassified=0')).items.length, all.items.length);
  // Una cartella di un altro è come una che non esiste.
  const theirs = (await ciro.ok(201, 'POST', '/folders', { name: 'Mia', parent_id: null })).id;
  const [a, b] = [await bea.get(`/files?folder=${theirs}`), await bea.get(`/files?folder=${newId()}`)];
  assert.deepEqual([a.status, a.body], [404, b.body]);
  assert.equal((await nass.stranger().get('/files')).status, 401);
  // Nomi pieni di segni che per il database vogliono dire qualcosa.
  addFile(nass, bea.id, `50% "sconto" 'oggi' \\_*.txt`);
  for (const query of ['50%', '"sconto"', '\'oggi\'', '\\_*', '0%', '_*']) assert.equal((await readAll(bea, `/files?query=${encodeURIComponent(query)}`)).length, 1, query);
  for (const query of ['5%o', '50_', '*', '%%', '__']) assert.equal((await readAll(bea, `/files?query=${encodeURIComponent(query)}`)).length, query === '*' ? 1 : 0, query);
});

test('chi amministra vede dove ognuno ha messo un file, gli altri no', async (t) => {
  const nass = await startNass(t);
  const { people: { ada, bea, ciro, dina }, files } = scenario(nass);
  const folder = async (person: Client, name: string, parent: string | null): Promise<string> => (await person.ok(201, 'POST', '/folders', { name, parent_id: parent })).id;
  const [home, id] = [await folder(bea, 'Casa', null), files[1]!];
  await bea.ok(200, 'PUT', `/files/${id}/placement`, { folder_id: await folder(bea, 'Bollette', home) });
  await ciro.ok(200, 'PUT', `/files/${id}/placement`, { folder_id: null });
  await dina.ok(200, 'PUT', `/files/${id}/placement`, { folder_id: await folder(dina, 'Varie', null) });
  const expected = [{ user_id: bea.id, path: 'Casa/Bollette' }, { user_id: ciro.id, path: '' }, { user_id: dina.id, path: 'Varie' }];
  assert.deepEqual(await ada.ok(200, 'GET', `/files/${id}/placements`), { items: expected });
  const listed: { id: string; placements?: unknown }[] = (await ada.ok(200, 'GET', '/files?include=placements')).items;
  assert.deepEqual(listed.map((file) => file.placements), listed.map((file) => (file.id === id ? expected : [])));
  assert.ok((await ada.ok(200, 'GET', '/files')).items.every((file: object) => !('placements' in file)));
  // Chi non lo vede più conserva il posto, ma per ora non ce l'ha.
  await bea.ok(200, 'PATCH', `/files/${id}`, { class_ids: [(await bea.ok(200, 'GET', `/files/${files[3]}`)).class_ids[0]] });
  assert.deepEqual((await ada.ok(200, 'GET', `/files/${id}/placements`)).items, expected.slice(0, 1));
  for (const path of [`/files/${id}/placements`, `/files/${newId()}/placements`]) assert.equal((await bea.get(path)).status, 403);
  assert.equal((await ada.get(`/files/${newId()}/placements`)).status, 404);
  assert.ok((await bea.ok(200, 'GET', '/files?include=placements')).items.every((file: object) => !('placements' in file)));
});

test('il riepilogo non rilegge l\'archivio ogni volta, ma non resta mai indietro', async (t) => {
  const nass = await startNass(t);
  const { people: { ada, bea, ciro }, classes, files } = scenario(nass);
  const { ctx } = nass;
  // Quante volte il server conta tutto da capo.
  let counts = 0;
  const all = ctx.db.all.bind(ctx.db);
  ctx.db.all = ((sql: string, ...params: []) => {
    if (sql.endsWith('GROUP BY 1, 2, 3')) counts++;
    return all(sql, ...params);
  }) as typeof ctx.db.all;
  const summary = async (person: Client): Promise<any> => {
    const [{ trash: _, ...numbers }, items] = [await person.ok(200, 'GET', '/files/summary'), await readAll(person, '/files')];
    assert.deepEqual([numbers.total, numbers.unplaced, numbers.unclassified], [items.length, items.filter((file) => !file.placed).length, items.filter((file) => !file.class_ids.length).length]);
    return numbers;
  };
  for (const person of [ada, bea, ciro]) await summary(person);
  assert.equal(counts, 3);
  await bea.ok(200, 'PATCH', `/files/${files[1]}`, { class_ids: [classes['doc'], classes['fat']] });
  await bea.ok(200, 'PUT', `/files/${files[1]}/placement`, { folder_id: null });
  await ciro.ok(204, 'DELETE', `/files/${files[1]}`).catch(() => {});
  await ada.ok(200, 'POST', '/files/batch', { op: 'trash', ids: files.slice(1, 5) });
  addFile(nass, bea.id, 'nuovo.txt', [classes['doc']!]);
  for (const person of [ada, bea, ciro]) await summary(person);
  assert.equal(counts, 3, 'le modifiche ai file correggono i numeri senza rileggere tutto');

  // Una modifica che non va in porto non lascia tracce nei numeri.
  const before = await summary(bea);
  const [trash, fail] = [() => ctx.db.run('UPDATE files SET trashed_at = 1 WHERE id = ?', files[7]!), () => { throw new Error('disco pieno'); }];
  const stop = ctx.bus.subscribe(() => assert.fail('nessuno deve essere avvisato'));
  assert.throws(() => changeFiles(ctx, null, [files[7]!], () => (trash(), fail())), /disco pieno/);
  assert.throws(() => ctx.db.tx(() => (changeFiles(ctx, null, [files[7]!], trash), fail())), /disco pieno/);
  stop();
  assert.deepEqual(await summary(bea), before);
  assert.equal(counts, 3);

  // Un permesso cambiato si vede subito, anche se nessuno ha avvisato.
  nass.grant(bea.id, classes['fat']!, '----');
  assert.equal((await summary(bea)).by_class[classes['fat']!], undefined);
  assert.equal(counts, 4);
  for (const topic of ['files', 'folders'] as const) {
    ctx.bus.emit({ topics: [topic], origin: null, users: [bea.id] });
    await summary(bea);
    await summary(ciro);
  }
  assert.equal(counts, 6, 'un segnale fa ricontare solo la persona a cui è rivolto');
  await ada.ok(200, 'PATCH', `/admin/classes/${classes['fat']}`, { name: 'Bollette', color: '#336699' });
  ctx.bus.emit({ topics: ['calendar', 'playlists', 'users', 'classes', 'me'], origin: null });
  for (const person of [ada, bea, ciro]) await summary(person);
  assert.equal(counts, 6, 'il nome o il colore di una classe non cambia nessun numero');
  ctx.bus.emit({ topics: ['files'], origin: null });
  for (const person of [ada, bea, ciro]) await summary(person);
  assert.equal(counts, 9);
});

test('sfogliare un archivio grande segue l\'indice: niente ordinamenti e niente pagine rilette, nemmeno dopo ANALYZE', async (t) => {
  const nass = await startNass(t);
  const { db } = nass.ctx;
  const archive = new Archive(nass, 8000);
  const ada = archive.people[0]!;
  const asked: [sql: string, params: Named][] = [];
  const all = db.all.bind(db);
  db.all = ((sql: string, ...params: [Named]) => {
    // Solo la domanda dell'elenco: intanto anche gli altri moduli leggono i file per conto loro.
    if (/^SELECT f\.id, f\.\w+ AS value FROM files f WHERE /.test(sql)) asked.push([sql, params[0]]);
    return all(sql, ...params);
  }) as typeof db.all;
  const planOf = async (path: string): Promise<string> => {
    asked.length = 0;
    await ada.ok(200, 'GET', path);
    const [sql, params] = asked[0]!;
    return all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, params).map((row) => row.detail).join('\n');
  };
  for (const analyzed of [false, true]) {
    if (analyzed) db.raw.exec('ANALYZE');
    const search = await planOf('/files?query=parolacheNonEsiste');
    assert.match(search, /SCAN f USING (COVERING )?INDEX files_search/, `ricerca${analyzed ? ' dopo ANALYZE' : ''}\n${search}`);
    for (const [sort, column] of [['name', 'sort_key'], ['modified', 'modified_at'], ['created', 'created_at'], ['recent', 'recent_at'], ['size', 'size']]) {
      for (const [order, sign] of [['asc', '>'], ['desc', '<']]) {
        const path = `/files?sort=${sort}&order=${order}&limit=50`;
        const { next_cursor: cursor } = await ada.ok(200, 'GET', path);
        const plan = await planOf(`${path}&cursor=${cursor}`);
        assert.ok(plan.includes(`((${column},id)${sign}(?,?))`), `${path}${analyzed ? ' dopo ANALYZE' : ''}\n${plan}`);
        assert.ok(!plan.includes('TEMP B-TREE'), `${path}\n${plan}`);
      }
      // Con i filtri si scartano migliaia di file: di quelli non si deve leggere la riga, e i permessi si guardano solo per chi li passa.
      const filtered = await planOf(`/files?sort=${sort}&${KINDS.map((kind) => `kind=${kind}`).join('&')}&${archive.classes.map((classId) => `class=${classId}`).join('&')}`);
      // `recent_at` è una colonna calcolata: la riga si legge lo stesso solo quando serve, ma SQLite non lo dice.
      const index = sort === 'name' ? 'COVERING INDEX files_sort' : sort === 'recent' ? 'INDEX files_recent' : `COVERING INDEX files_${sort}`;
      assert.ok(filtered.startsWith(`SCAN f USING ${index}\n`), `${sort}\n${filtered}`);
      assert.doesNotMatch(filtered, /EXISTS USING/, `SQLite ha scelto da solo l'ordine dei controlli\n${filtered}`);
    }
  }
});
