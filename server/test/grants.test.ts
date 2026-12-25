import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  addableClasses, audience, canDelete, canDeleteEvent, canEdit, canEditEvent, canPurge, canSee, checkClassChange, checkEventClass, eventAccess, grantedClasses,
  inLibrary, inTrash, isPrivate, levelNumber, normalizeGrant, viewer, visibleClassIds, visibleEventClass, type Level, type Scope,
} from '../src/access/grants.ts';
import { Db } from '../src/core/db.ts';
import { ApiError } from '../src/core/errors.ts';
import { migrate } from '../src/core/schema.ts';

// Scenario comune: ada amministra, bea, ciro e dina hanno permessi diversi. Ogni grant è scritto "vede aggiunge modifica elimina":
// v/a = sì, - = no; per gli ultimi due - = no, o = solo i propri, * = tutti.
const CLASSES: [id: string, area: 'files' | 'calendar', scope: Scope, bea: string, ciro: string, dina: string][] = [
  ['doc', 'files', 'shared', 'vaoo', 'va**', 'v---'],
  ['fat', 'files', 'shared', 'vao-', 'va*-', '----'],
  ['ris', 'files', 'shared', '----', 'va--', '----'],
  ['per', 'files', 'personal', 'vaoo', 'va**', 'vaoo'],
  ['stu', 'calendar', 'shared', 'vaoo', 'va**', '----'],
  ['pri', 'calendar', 'busy', 'vaoo', 'va**', 'v---'],
  ['dia', 'calendar', 'personal', 'vaoo', 'va**', '----'],
];
const PEOPLE = ['ada', 'bea', 'ciro', 'dina'] as const;
type Person = (typeof PEOPLE)[number];
const who = (id: string) => ({ id, role: id === 'ada' ? ('admin' as const) : ('member' as const) });
const level = (c: string): number => ({ '-': 0, o: 1, '*': 2 })[c]!;

function setGrant(db: Db, user: string, classId: string, grant: string): void {
  db.run('DELETE FROM grants WHERE user_id = ? AND class_id = ?', user, classId);
  if (grant[0] === 'v') {
    db.run('INSERT INTO grants VALUES (?, ?, 1, ?, ?, ?)', user, classId, grant[1] === 'a' ? 1 : 0, level(grant[2]!), level(grant[3]!));
  }
}

function addFile(db: Db, id: string, owner: string, classes: string[]): void {
  db.run(
    `INSERT INTO files (id, name, name_key, sort_key, ext, mime, kind, size, sha256, object, owner_id, created_at, modified_at, updated_at, search)
     VALUES (?, ?, ?, ?, 'pdf', 'application/pdf', 'document', 1, '', ?, ?, 0, 0, 0, '')`,
    id, id, id, id, id, owner,
  );
  classes.forEach((c, i) => db.run('INSERT INTO file_classes VALUES (?, ?, ?)', id, c, i));
}

function addEvent(db: Db, id: string, owner: string, classId: string, guests: string[] = []): void {
  db.run(
    `INSERT INTO events (id, owner_id, class_id, title, all_day, start_at, end_at, tz, span_start, span_end, search, created_at, updated_at)
     VALUES (?, ?, ?, ?, 0, 0, 1, 'Europe/Zurich', 0, 1, '', 0, 0)`,
    id, owner, classId, id,
  );
  for (const g of guests) db.run('INSERT INTO event_guests (event_id, user_id) VALUES (?, ?)', id, g);
}

function scenario(): Db {
  const db = new Db(':memory:');
  migrate(db);
  for (const p of PEOPLE) {
    db.run(`INSERT INTO users (id, username, display_name, color, role, created_at, updated_at) VALUES (?, ?, ?, '#000000', ?, 0, 0)`, p, p, p, who(p).role);
  }
  CLASSES.forEach(([id, area, scope, ...grants], i) => {
    db.run(`INSERT INTO classes (id, area, name, name_key, color, icon, scope, position, default_grant, created_at, updated_at) VALUES (?, ?, ?, ?, '#000000', 'box', ?, ?, '{}', 0, 0)`, id, area, id, id, scope, i);
    grants.forEach((g, j) => setGrant(db, PEOPLE[j + 1]!, id, g));
  });
  return db;
}

const FILES: [id: string, owner: string, classes: string, ada: string, bea: string, ciro: string, dina: string][] = [
  // M = modifica, E = elimina, poi le classi che l'utente viene a sapere; 404 = non esiste; ° = non è nei suoi elenchi
  ['f1', 'bea', 'doc', 'ME doc', 'ME doc', 'ME doc', '-- doc'],
  ['f2', 'bea', 'doc,fat', 'ME doc,fat', 'M- doc,fat', 'M- doc,fat', '-- doc'],
  ['f3', 'bea', 'per', 'ME per°', 'ME per', '404', '404'],
  ['f4', 'bea', 'per,doc', 'ME per,doc°', 'ME per,doc', '404', '404'],
  ['f5', 'bea', '', 'ME °', 'ME ', '404', '404'],
  ['f6', 'bea', 'ris,doc', 'ME ris,doc', '-- doc', '-- ris,doc', '-- doc'],
  ['f7', 'bea', 'fat', 'ME fat', 'M- fat', 'M- fat', '404'],
  ['f8', 'ciro', 'ris', 'ME ris', '404', '-- ris', '404'],
  ['f9', 'dina', 'fat', 'ME fat', '-- fat', 'M- fat', '404'],
  ['f10', 'ciro', 'per,fat', 'ME per,fat°', '404', 'M- per,fat', '404'],
];

function withFiles(): Db {
  const db = scenario();
  for (const [id, owner, classes] of FILES) addFile(db, id, owner, classes.split(',').filter(Boolean));
  return db;
}

test('file: chi vede, modifica ed elimina, e quali classi viene a sapere', () => {
  const db = withFiles();
  for (const [id, , , ...expected] of FILES) {
    PEOPLE.forEach((person, i) => {
      const row = db.get(`SELECT ${canSee()} AS see, ${inLibrary()} AS library, ${canEdit()} AS edit, ${canDelete()} AS del, ${visibleClassIds()} AS classes FROM files f WHERE f.id = ?`, viewer(who(person)), id)!;
      const actual = row['see'] ? `${row['edit'] ? 'M' : '-'}${row['del'] ? 'E' : '-'} ${JSON.parse(row['classes']).join(',')}${row['library'] ? '' : '°'}` : '404';
      assert.equal(actual, expected[i], `${id} visto da ${person}`);
    });
  }
  // Chi deve ricevere gli aggiornamenti è esattamente chi ha il file nei suoi elenchi.
  const interested = audience(db, FILES.map((f) => f[0]));
  for (const [id, , , ...expected] of FILES) {
    const names = PEOPLE.filter((_, i) => expected[i] !== '404' && !expected[i]!.endsWith('°'));
    assert.deepEqual([...(interested.get(id) ?? [])].sort(), names, `interessati a ${id}`);
  }
});

test('file: privato con una sola classe personale, qualunque siano le altre', () => {
  const db = withFiles();
  const secret = db.all<{ id: string }>(`SELECT f.id FROM files f WHERE ${isPrivate()} ORDER BY length(f.id), f.id`).map((r) => r.id);
  assert.deepEqual(secret, ['f3', 'f4', 'f5', 'f10']);
});

test('file: tutte le combinazioni con una classe', () => {
  const rule = (l: string, own: boolean, scope: Scope): boolean => (own ? l !== '-' : l === '*' && scope === 'shared');
  let n = 0;
  for (const scope of ['shared', 'personal'] as const) {
    for (const own of [true, false]) {
      for (const grant of ['----', ...['-', 'o', '*'].flatMap((e) => ['-', 'o', '*'].map((d) => `v-${e}${d}`))]) {
        const db = scenario();
        db.run('UPDATE classes SET scope = ? WHERE id = ?', scope, 'doc');
        setGrant(db, 'bea', 'doc', grant);
        addFile(db, 'x', own ? 'bea' : 'ciro', ['doc']);
        const row = db.get(`SELECT ${canSee()} AS see, ${canEdit()} AS edit, ${canDelete()} AS del FROM files f`, viewer(who('bea')))!;
        const see = grant[0] === 'v' && (scope === 'shared' || own);
        const label = `${scope} ${own ? 'proprio' : 'altrui'} ${grant}`;
        assert.equal(Boolean(row['see']), see, `vede: ${label}`);
        assert.equal(Boolean(row['edit']), grant[0] === 'v' && rule(grant[2]!, own, scope), `modifica: ${label}`);
        assert.equal(Boolean(row['del']), grant[0] === 'v' && rule(grant[3]!, own, scope), `elimina: ${label}`);
        db.close();
        n++;
      }
    }
  }
  assert.equal(n, 40);
});

test('file: cambi di classe', () => {
  const db = withFiles();
  const cases: [Person, file: string, after: string, expected: string][] = [
    ['bea', 'f1', 'doc,per', 'ok'], ['bea', 'f1', 'doc,fat', 'ok'], ['bea', 'f1', 'doc,ris', 'validation'], ['bea', 'f1', '', 'class_required'],
    // Una classe personale nasconde il file agli altri: serve il permesso di eliminarlo da tutte le classi che ha.
    ['bea', 'f2', 'doc,fat,per', 'forbidden'], ['bea', 'f7', 'fat,per', 'forbidden'],
    ['bea', 'f2', 'doc', 'forbidden'], ['bea', 'f7', 'doc', 'forbidden'], ['bea', 'f4', 'per', 'ok'], ['bea', 'f3', 'per,doc', 'ok'], ['bea', 'f5', 'per', 'ok'],
    ['ciro', 'f1', 'doc,fat', 'ok'], ['ciro', 'f1', 'fat', 'ok'], ['ciro', 'f1', 'per', 'forbidden'], ['ciro', 'f1', 'doc,per', 'forbidden'],
    ['ciro', 'f2', 'doc', 'forbidden'], ['ciro', 'f7', 'doc', 'forbidden'], ['ciro', 'f4', 'doc', 'forbidden'], ['ciro', 'f10', 'per', 'forbidden'],
    ['dina', 'f1', 'doc,per', 'forbidden'], ['ada', 'f3', 'doc', 'ok'], ['ada', 'f6', 'doc', 'ok'], ['ada', 'f1', 'zzz', 'validation'], ['ada', 'f1', 'stu', 'validation'],
  ];
  for (const [person, id, after, expected] of cases) {
    const [, owner, before] = FILES.find((f) => f[0] === id)!;
    let actual = 'ok';
    try {
      checkClassChange(db, who(person), owner, before.split(',').filter(Boolean), after.split(',').filter(Boolean));
    } catch (error) {
      actual = (error as ApiError).code;
    }
    assert.equal(actual, expected, `${person} porta ${id} da ${before || '–'} a ${after || '–'}`);
  }
  // Chi non può più aggiungere in una classe condivisa non può nemmeno pubblicarci un file nato privato.
  setGrant(db, 'bea', 'doc', 'v-oo');
  assert.throws(() => checkClassChange(db, who('bea'), 'bea', ['per', 'doc'], ['doc']), { code: 'forbidden' });
  assert.deepEqual(addableClasses(db, who('dina'), ['doc', 'per', 'zzz']), ['per']);
  assert.deepEqual([...grantedClasses(db, who('dina'), 'files').keys()].sort(), ['doc', 'per']);
});

test('cestino: leggere, ripristinare, eliminare per sempre', () => {
  const db = withFiles();
  db.run('UPDATE files SET trashed_at = 1');
  const expected: Record<string, string[]> = {
    f1: ['LRP', 'LRP', 'LR', '404'], f2: ['LRP', '404', '404', '404'], f3: ['LRP', 'LRP', '404', '404'], f4: ['LRP', 'LRP', '404', '404'],
    f5: ['LRP', 'LRP', '404', '404'], f7: ['LRP', '404', '404', '404'], f8: ['LRP', '404', '404', '404'], f9: ['LRP', '404', '404', '404'],
  };
  for (const [id, cells] of Object.entries(expected)) {
    PEOPLE.forEach((person, i) => {
      const row = db.get(`SELECT ${inTrash()} AS trash, ${canPurge()} AS purge, ${canSee()} AS see, ${inLibrary()} AS library FROM files f WHERE f.id = ?`, viewer(who(person)), id)!;
      assert.equal(row['trash'] ? (row['purge'] ? 'LRP' : 'LR') : '404', cells[i], `${id} nel cestino, ${person}`);
      assert.equal(row['see'], 0, 'un file nel cestino non si apre dalle rotte normali');
      assert.equal(row['library'], 0);
    });
  }
  assert.equal(audience(db, ['f1']).size, 0);
});

test('eventi: tutte le combinazioni di classe, ruolo, invito e permesso', () => {
  let n = 0;
  for (const scope of ['shared', 'busy', 'personal'] as const) {
    for (const person of ['bea', 'ada'] as const) {
      for (const role of ['proprietario', 'invitato', 'altro'] as const) {
        for (const grant of person === 'ada' ? ['admin'] : ['----', 'v---', 'v-oo', 'v-**', 'v-*-', 'v--*']) {
          const db = scenario();
          db.run('UPDATE classes SET scope = ? WHERE id = ?', scope, 'stu');
          if (person === 'bea') setGrant(db, 'bea', 'stu', grant);
          addEvent(db, 'x', role === 'proprietario' ? person : 'ciro', 'stu', role === 'invitato' ? [person] : []);
          const row = db.get(`SELECT ${eventAccess} AS access, ${canEditEvent} AS edit, ${canDeleteEvent} AS del, ${visibleEventClass} AS class FROM events e`, viewer(who(person)))!;
          const own = role === 'proprietario';
          const view = person === 'ada' || grant[0] === 'v';
          const access = role === 'invitato' ? 2 : !view ? 0 : scope === 'shared' || own ? 2 : scope === 'busy' ? 1 : 0;
          const may = (l: string): boolean => access === 2 && (own ? l !== '-' : l === '*' && scope === 'shared');
          const label = `${scope} ${person} ${role} ${grant}`;
          assert.equal(row['access'], access, `accesso: ${label}`);
          assert.equal(Boolean(row['edit']), may(person === 'ada' ? '*' : grant[2]!), `modifica: ${label}`);
          assert.equal(Boolean(row['del']), may(person === 'ada' ? '*' : grant[3]!), `elimina: ${label}`);
          assert.equal(row['class'], view ? 'stu' : '', `classe: ${label}`);
          db.close();
          n++;
        }
      }
    }
  }
  assert.equal(n, 63);
});

test('eventi: classe scelta', () => {
  const db = scenario();
  const attempt = (person: Person, owner: string, classId: string): string => {
    try {
      checkEventClass(db, who(person), owner, classId);
      return 'ok';
    } catch (error) {
      return (error as ApiError).code;
    }
  };
  assert.equal(attempt('bea', 'bea', 'pri'), 'ok');
  assert.equal(attempt('ciro', 'bea', 'stu'), 'ok');
  assert.equal(attempt('ciro', 'bea', 'pri'), 'forbidden');
  assert.equal(attempt('ada', 'bea', 'pri'), 'forbidden');
  assert.equal(attempt('dina', 'dina', 'pri'), 'forbidden');
  assert.equal(attempt('dina', 'dina', 'stu'), 'validation');
  assert.equal(attempt('bea', 'bea', 'doc'), 'validation');
});

test('spegnere "vede" toglie ogni altro permesso', () => {
  const all: Level = 'all';
  assert.deepEqual(normalizeGrant({ view: false, add: true, edit: all, delete: all }), { view: false, add: false, edit: 'none', delete: 'none' });
  assert.equal(levelNumber('all'), 2);
});
