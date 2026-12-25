import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createApp, createArchive } from '../src/app.ts';
import { hashPassword } from '../src/auth/passwords.ts';
import { readConfig } from '../src/config.ts';
import type { Param } from '../src/core/db.ts';
import { newId } from '../src/core/ids.ts';
import { Client, startNass, type Listener, type Nass, type Reply } from './help.ts';

const DEVICE = { name: 'iPhone', platform: 'ios' };
const PASSWORD = 'password-di-prova';
const passwordHash = await hashPassword(PASSWORD);

const code = (reply: Reply): [number, string] => [reply.status, reply.body?.error?.code];
const fields = (reply: Reply): string[] => Object.keys(reply.body?.error?.details?.fields ?? {});

/** SQLite restituisce oggetti senza prototipo, che `deepEqual` distingue dagli altri. */
const rows = (nass: Nass, sql: string, ...params: Param[]): Record<string, unknown>[] => nass.ctx.db.all(sql, ...params).map((row) => ({ ...row }));

/** Un appuntamento già nel calendario, senza passare dalle rotte. */
function event(nass: Nass, owner: Client, classId: string, title: string, guests: Client[] = [], deletedAt: number | null = null): string {
  const id = newId();
  nass.ctx.db.run(
    `INSERT INTO events (id, owner_id, class_id, title, all_day, start_date, end_date, tz, span_start, span_end, search, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, ?, 1, '2026-12-24', '2026-12-24', 'Europe/Rome', 0, 9007199254740991, '', 0, 0, ?)`,
    id, owner.id, classId, title, deletedAt,
  );
  for (const guest of guests) nass.ctx.db.run('INSERT INTO event_guests (event_id, user_id) VALUES (?, ?)', id, guest.id);
  return id;
}

function playlist(nass: Nass, owner: Client, name: string, shared: boolean, files: string[]): string {
  const id = newId();
  nass.ctx.db.run('INSERT INTO playlists VALUES (?, ?, ?, ?, 0, 0)', id, owner.id, name, Number(shared));
  files.forEach((file, i) => nass.ctx.db.run('INSERT INTO playlist_items VALUES (?, ?, ?, ?)', newId(), id, file, i));
  return id;
}

function upload(nass: Nass, owner: Client, classIds: string[] = []): string {
  const id = newId();
  nass.ctx.db.run(
    "INSERT INTO uploads (id, user_id, client_ref, name, size, class_ids, created_at, updated_at) VALUES (?, ?, ?, 'x', 10, ?, 0, 0)",
    id, owner.id, id, JSON.stringify(classIds),
  );
  writeFileSync(nass.ctx.store.part(id), 'a metà');
  return id;
}

/** Bea sta per andarsene e lascia un po' di tutto: cose condivise, cose sue, cose nel cestino. */
async function household(t: TestContext) {
  const nass = await startNass(t);
  const { db } = nass.ctx;
  const ada = nass.user('ada', { role: 'admin', passwordHash });
  const olga = nass.user('olga', { role: 'admin', passwordHash });
  const bea = nass.user('bea', { passwordHash });
  const ciro = nass.user('ciro', { passwordHash });
  const dina = nass.user('dina', { passwordHash, music: false });
  const all = (grant: string): Record<string, string> => ({ [bea.id]: grant, [ciro.id]: grant, [dina.id]: grant });
  const doc = nass.klass('files', 'Documenti', { ...all('v---'), [bea.id]: 'vaoo', [ciro.id]: 'va**' });
  const fat = nass.klass('files', 'Fatture', { [bea.id]: 'vaoo' });
  const per = nass.klass('files', 'Personale', all('vaoo'), { scope: 'personal' });
  const stu = nass.klass('calendar', 'Studio', { [bea.id]: 'vaoo', [ciro.id]: 'va**' });
  const pri = nass.klass('calendar', 'Privato', all('vaoo'), { scope: 'busy' });
  const dia = nass.klass('calendar', 'Diario', all('vaoo'), { scope: 'personal' });
  const trash = (file: string, by: Client): string => {
    db.run('UPDATE files SET trashed_at = 5, trashed_by = ? WHERE id = ?', by.id, file);
    return file;
  };
  const files = {
    shared: nass.file(bea.id, 'condiviso.pdf', [doc]),
    office: nass.file(bea.id, 'fattura.pdf', [fat]),
    trashed: trash(nass.file(bea.id, 'cestinato.pdf', [doc]), ciro),
    secret: nass.file(bea.id, 'segreto.pdf', [per]),
    mixed: nass.file(bea.id, 'misto.pdf', [per, doc]),
    loose: nass.file(bea.id, 'senza classe.txt'),
    secretTrash: trash(nass.file(bea.id, 'segreto buttato.pdf', [per]), bea),
    foreign: trash(nass.file(ciro.id, 'di ciro.pdf', [doc]), bea),
  };
  const events = {
    meeting: event(nass, bea, stu, 'Riunione', [ciro]),
    visit: event(nass, bea, pri, 'Visita'),
    diary: event(nass, bea, dia, 'Diario'),
    cancelled: event(nass, bea, stu, 'Annullata', [], nass.ctx.now()),
    dinner: event(nass, ciro, stu, 'Cena', [bea, ada]),
  };
  const lists = {
    shared: playlist(nass, bea, 'Per tutti', true, [files.shared]), secret: playlist(nass, bea, 'Per me', false, [files.shared]),
    ciro: playlist(nass, ciro, 'Per Ciro', false, [files.shared]),
  };
  // Come se ogni cosa fosse nata condivisa: il registro ne ha scritto il nome, anche di quelle che poi sono diventate private.
  for (const [type, table, name] of [['file', 'files', 'name'], ['event', 'events', 'title'], ['playlist', 'playlists', 'name']]) {
    for (const row of db.all(`SELECT id, ${name} AS name FROM ${table}`)) {
      db.run("INSERT INTO activity VALUES (?, 0, ?, 'prova', ?, ?, ?, '{\"size\":3}')", newId(), bea.id, type!, row['id'], row['name']);
    }
  }
  const folder = (owner: Client): string => {
    const id = newId();
    db.run("INSERT INTO folders VALUES (?, ?, NULL, 'Casa', 'casa', 0, 0)", id, owner.id);
    db.run('INSERT INTO placements VALUES (?, ?, ?, 0)', owner.id, files.shared, id);
    return id;
  };
  const folders = { bea: folder(bea), ciro: folder(ciro) };
  const part = upload(nass, bea);
  const objects = Object.fromEntries(Object.entries(files).map(([key, id]) => [key, nass.ctx.store.object(db.get('SELECT object FROM files WHERE id = ?', id)!['object'])]));
  return { nass, db, ada, olga, bea, ciro, dina, files, events, lists, folders, part, objects, seq: db.get('SELECT max(seq) AS n FROM changes')!['n'] as number };
}
type Household = Awaited<ReturnType<typeof household>>;

const owners = ({ db, files }: Household): Record<string, string | undefined> =>
  Object.fromEntries(Object.entries(files).map(([key, id]) => [key, db.get('SELECT owner_id FROM files WHERE id = ?', id)?.['owner_id']]));

/** Chi ha ricevuto nel diario notizia di quali file. */
function news(home: Household): Record<string, string[]> {
  const names = Object.entries({ ada: home.ada, olga: home.olga, ciro: home.ciro, dina: home.dina });
  return Object.fromEntries(
    names.map(([name, { id }]) => [
      name,
      home.db.all("SELECT DISTINCT entity_id AS id FROM changes WHERE user_id = ? AND seq > ? AND kind = 'file'", id, home.seq)
        .map((row) => Object.entries(home.files).find(([, file]) => file === row['id'])![0]).sort(),
    ]),
  );
}

/** I segnali arrivati finora. L'ultimo, finto, dice che non c'è altro in viaggio: così non serve aspettare "abbastanza". */
async function heard(nass: Nass, listener: Listener): Promise<string[][]> {
  const last = newId();
  nass.ctx.bus.emit({ topics: [], origin: last });
  const out: string[][] = [];
  for (;;) {
    const { topics, origin } = await listener.next(2000);
    if (origin === last) return out;
    if (topics.length) out.push(topics);
  }
}

/** Gli argomenti arrivati a ognuno, uno per uno. */
async function topics(nass: Nass, listeners: Record<string, Listener>): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const [name, listener] of Object.entries(listeners)) out[name] = [...new Set((await heard(nass, listener)).flat())].sort();
  for (const listener of Object.values(listeners)) listener.close();
  return out;
}

const eventually = async (check: () => boolean): Promise<void> => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(check(), check.toString());
};

/** Ciò che sparisce con la persona, comunque la si elimini. */
async function checkGone({ nass, db, ada, bea, events, lists, folders, part, files, ciro }: Household): Promise<void> {
  for (const table of ['sessions', 'grants', 'folders', 'placements', 'uploads', 'changes', 'event_guests', 'invites']) {
    assert.equal(db.get(`SELECT count(*) AS n FROM ${table} WHERE user_id = ?`, bea.id)!['n'], 0, table);
  }
  assert.equal(db.get('SELECT count(*) AS n FROM users WHERE id = ?', bea.id)!['n'], 0);
  assert.deepEqual(rows(nass, 'SELECT id FROM events WHERE id IN (?, ?)', events.visit, events.diary), []);
  assert.deepEqual(rows(nass, 'SELECT id FROM playlists WHERE id = ?', lists.secret), []);
  const placed = db.get('SELECT folder_id FROM placements WHERE user_id = ? AND file_id = ?', ciro.id, files.shared)!;
  assert.equal(placed['folder_id'], folders.ciro, 'le cartelle degli altri restano come sono');
  assert.deepEqual(rows(nass, 'SELECT user_id FROM event_guests WHERE event_id = ?', events.dinner).length, 1);
  assert.equal(db.get('SELECT trashed_by FROM files WHERE id = ?', files.foreign)!['trashed_by'], null);
  assert.equal(db.get('SELECT owner_id FROM files WHERE id = ?', files.foreign)!['owner_id'], ciro.id);
  await eventually(() => !existsSync(nass.ctx.store.part(part)));
  const log: any[] = (await ada.ok(200, 'GET', `/admin/activity?user=${bea.id}`)).items.filter((row: any) => row.action === 'prova');
  assert.deepEqual(log.filter((row) => row.target_name).map((row) => row.target_name).sort(), [
    'Annullata', 'Cena', 'Per tutti', 'Riunione', 'cestinato.pdf', 'condiviso.pdf', 'di ciro.pdf', 'fattura.pdf',
  ], 'il registro non racconta ciò che era privato, nemmeno adesso che non c\'è più');
  assert.ok(log.every((row) => row.target_name || !Object.keys(row.detail).length));
  assert.deepEqual(code(await bea.get('/bootstrap')), [401, 'unauthorized']);
  assert.deepEqual(rows(nass, 'PRAGMA foreign_key_check'), []);
}

// ---------------------------------------------------------------- Un amministratore elimina una persona

test('eliminare una persona: ciò che è condiviso passa a chi si sceglie, ciò che è privato solo a chi esegue', async (t) => {
  const home = await household(t);
  const { nass, ada, olga, bea, ciro, dina, files, events, lists, objects } = home;
  const listeners = { ada: await nass.login(ada.id).live(), olga: await olga.live(), ciro: await ciro.live(), dina: await dina.live() };
  const beaLive = await bea.live();
  await ada.ok(204, 'DELETE', `/admin/users/${bea.id}`, { transfer_to: ciro.id });

  assert.deepEqual(owners(home), {
    shared: ciro.id, office: ciro.id, trashed: ciro.id, secret: ada.id, mixed: ada.id, loose: ada.id, secretTrash: ada.id, foreign: ciro.id,
  });
  assert.ok(Object.values(objects).every((path) => existsSync(path!)), 'nessun contenuto va perso');
  const inTrash = rows(nass, 'SELECT id FROM files WHERE trashed_at IS NOT NULL ORDER BY id').map((row) => row['id']);
  assert.deepEqual(inTrash, [files.trashed, files.secretTrash, files.foreign].sort());
  assert.deepEqual(rows(nass, 'SELECT owner_id FROM events WHERE id = ?', events.meeting), [{ owner_id: ciro.id }]);
  assert.deepEqual(rows(nass, 'SELECT user_id FROM event_guests WHERE event_id = ?', events.meeting), [], 'il nuovo proprietario non resta tra i propri invitati');
  assert.deepEqual(rows(nass, 'SELECT owner_id, deleted_at IS NOT NULL AS gone FROM events WHERE id = ?', events.cancelled), [{ owner_id: ciro.id, gone: 1 }]);
  assert.deepEqual(rows(nass, 'SELECT owner_id FROM playlists WHERE id = ?', lists.shared), [{ owner_id: ciro.id }]);
  await checkGone(home);

  // Le cose private di Bea non lasciano traccia da nessuno, tranne che da chi le riceve. Ciro diventa proprietario anche della fattura, ma senza
  // il permesso di vedere quella classe continua a non saperne nulla.
  assert.deepEqual(news(home), { ada: ['loose', 'mixed', 'office', 'secret', 'shared'], olga: ['office', 'shared'], ciro: ['shared'], dina: ['shared'] });
  assert.deepEqual(await topics(nass, listeners), {
    ada: ['calendar', 'classes', 'files', 'playlists', 'users'], olga: ['calendar', 'classes', 'files', 'playlists', 'users'],
    ciro: ['calendar', 'files', 'playlists', 'users'], dina: ['calendar', 'files', 'users'],
  });
  await eventually(() => beaLive.closed);
  assert.deepEqual(rows(nass, "SELECT user_id, target_id, target_name FROM activity WHERE action = 'user.delete'"), [
    { user_id: ada.id, target_id: bea.id, target_name: 'Bea' },
  ]);
  assert.deepEqual((await ada.ok(200, 'GET', '/admin/users')).items.map((u: any) => u.username).sort(), ['ada', 'ciro', 'dina', 'olga']);
});

test('eliminare una persona: ogni rifiuto', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin', passwordHash });
  const bea = nass.user('bea', { passwordHash });
  const ciro = nass.user('ciro', { passwordHash });
  nass.ctx.db.run('UPDATE users SET active = 0 WHERE id = ?', ciro.id);
  const remove = (id: string, body?: unknown): Promise<Reply> => ada.delete(`/admin/users/${id}`, body);
  assert.deepEqual([code(await remove(ada.id, { transfer_to: bea.id })), fields(await remove(ada.id, { transfer_to: bea.id }))], [[422, 'validation'], ['id']]);
  for (const transfer_to of [bea.id, ciro.id, newId(), 'boh', null, 7]) {
    const reply = await remove(bea.id, { transfer_to });
    assert.deepEqual([code(reply), fields(reply)], [[422, 'validation'], ['transfer_to']], String(transfer_to));
  }
  assert.deepEqual(fields(await remove(bea.id)), ['transfer_to']);
  assert.deepEqual(code(await remove(newId(), { transfer_to: bea.id })), [404, 'not_found']);
  assert.deepEqual(code(await remove('..%2F..', { transfer_to: bea.id })), [404, 'not_found']);
  assert.equal(nass.ctx.db.get('SELECT count(*) AS n FROM users')!['n'], 3);
  // Chi è disattivato si può eliminare, e così un amministratore, se ne resta un altro.
  await ada.ok(204, 'DELETE', `/admin/users/${ciro.id}`, { transfer_to: bea.id });
  const olga = nass.user('olga', { role: 'admin', passwordHash });
  await ada.ok(204, 'DELETE', `/admin/users/${olga.id}`, { transfer_to: ada.id });
});

test('due amministratori si eliminano a vicenda: ne resta uno', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin', passwordHash });
  const olga = nass.user('olga', { role: 'admin', passwordHash });
  const bea = nass.user('bea', { passwordHash });
  const replies = await Promise.all([ada.delete(`/admin/users/${olga.id}`, { transfer_to: bea.id }), olga.delete(`/admin/users/${ada.id}`, { transfer_to: bea.id })]);
  assert.deepEqual(replies.map((r) => r.status).sort(), [204, 401]);
  assert.equal(nass.ctx.db.get("SELECT count(*) AS n FROM users WHERE role = 'admin'")!['n'], 1);
});

test('chi lascia migliaia di file non riempie il diario: chi li vedeva, o li vede da adesso, rilegge l\'elenco da capo', async (t) => {
  const nass = await startNass(t);
  const { db } = nass.ctx;
  const ada = nass.user('ada', { role: 'admin', passwordHash });
  const [bea, elio, fede] = [nass.user('bea', { passwordHash }), nass.user('elio', { passwordHash }), nass.user('fede', { passwordHash })];
  const ciro = nass.user('ciro', { passwordHash });
  const dina = nass.user('dina', { passwordHash });
  const doc = nass.klass('files', 'Documenti', { [bea.id]: 'vaoo', [elio.id]: 'vaoo', [ciro.id]: 'v---' });
  const leave = (owner: Client, classes: string[]): void => db.tx(() => {
    for (let i = 0; i < 2500; i++) {
      const id = newId();
      db.run(
        `INSERT INTO files (id, name, name_key, sort_key, ext, mime, kind, size, sha256, object, owner_id, created_at, modified_at, updated_at, search)
         VALUES (?, 'a', 'a', 'a', '', '', 'other', 1, '', ?, ?, 0, 0, 0, '')`,
        id, id, owner.id,
      );
      for (const klass of classes) db.run('INSERT INTO file_classes VALUES (?, ?, 0)', id, klass);
    }
    db.run('DELETE FROM changes');
  });
  const journal = (): object[] => rows(nass, 'SELECT user_id, kind, count(*) AS n FROM changes GROUP BY 1, 2 ORDER BY 1');
  const reset = (who: Client): object => ({ user_id: who.id, kind: 'reset', n: 1 });

  leave(elio, [doc]);
  await elio.ok(204, 'DELETE', '/me', { password: PASSWORD, shared: 'delete' });
  assert.deepEqual(journal(), [reset(ada), reset(bea), reset(ciro)], 'dal cestino non li vede più nessuno, ma prima sì');
  leave(fede, []);
  await ada.ok(204, 'DELETE', `/admin/users/${fede.id}`, { transfer_to: ciro.id });
  assert.deepEqual(journal(), [reset(ada)], 'privati: prima li vedeva solo lui, adesso solo chi ha eliminato il suo account');
  leave(bea, [doc]);
  await ada.ok(204, 'DELETE', `/admin/users/${bea.id}`, { transfer_to: ciro.id });
  assert.deepEqual(journal(), [reset(ada), reset(ciro)]);
  assert.equal(db.get('SELECT count(*) AS n FROM files WHERE owner_id = ?', ciro.id)!['n'], 2500);
  assert.deepEqual(rows(nass, 'SELECT 1 FROM changes WHERE user_id = ?', dina.id), []);
});

// ---------------------------------------------------------------- Una persona elimina il proprio account

test('eliminare il proprio account lasciando ciò che è condiviso: il resto sparisce davvero, anche dal disco', async (t) => {
  const home = await household(t);
  const { nass, db, ada, olga, bea, ciro, dina, files, events, lists, objects } = home;
  const listeners = { ada: await ada.live(), olga: await olga.live(), ciro: await ciro.live(), dina: await dina.live() };
  const before = db.get('SELECT total_changes() AS n')!['n'];
  assert.deepEqual(code(await bea.delete('/me', { password: 'sbagliata', shared: 'transfer' })), [401, 'invalid_credentials']);
  const wrong = await bea.delete('/me', { password: 5, shared: 'boh', new_admin_id: 'x', erase_server: 'sì' });
  assert.deepEqual(fields(wrong).sort(), ['erase_server', 'new_admin_id', 'password', 'shared']);
  assert.deepEqual(fields(await bea.delete('/me')).sort(), ['password', 'shared']);
  assert.equal(db.get('SELECT total_changes() AS n')!['n'], before, 'finché qualcosa non torna non si scrive nulla');
  await bea.ok(204, 'DELETE', '/me', { password: PASSWORD, shared: 'transfer', erase_server: true });

  const gone = ['secret', 'mixed', 'loose', 'secretTrash'];
  assert.deepEqual(owners(home), {
    shared: ada.id, office: ada.id, trashed: ada.id, secret: undefined, mixed: undefined, loose: undefined, secretTrash: undefined, foreign: ciro.id,
  });
  await eventually(() => gone.every((key) => !existsSync(objects[key]!)));
  for (const [key, path] of Object.entries(objects)) assert.equal(existsSync(path!), !gone.includes(key), key);
  assert.deepEqual(rows(nass, 'SELECT trashed_at FROM files WHERE id = ?', files.shared), [{ trashed_at: null }]);
  assert.deepEqual(rows(nass, 'SELECT owner_id FROM events WHERE id = ?', events.meeting), [{ owner_id: ada.id }]);
  assert.deepEqual(rows(nass, 'SELECT user_id FROM event_guests WHERE event_id = ?', events.meeting), [{ user_id: ciro.id }]);
  assert.deepEqual(rows(nass, 'SELECT owner_id FROM playlists WHERE id = ?', lists.shared), [{ owner_id: ada.id }]);
  await checkGone(home);
  assert.deepEqual(news(home), { ada: ['office', 'shared'], olga: ['office', 'shared'], ciro: ['shared'], dina: ['shared'] });
  const heard = await topics(nass, listeners);
  assert.deepEqual(heard['ciro'], ['calendar', 'files', 'playlists', 'users']);
  assert.deepEqual(heard['dina'], ['calendar', 'files', 'users']);
  assert.deepEqual(rows(nass, "SELECT target_name FROM activity WHERE action = 'user.delete'"), [{ target_name: 'Bea' }]);
});

test('di chi se ne va il registro dimentica dispositivi, indirizzi e nome utente', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin', passwordHash });
  nass.user('bea', { passwordHash });
  const login = (password: string) => nass.stranger().post('/auth/login', { username: 'bea', password, device: { ...DEVICE, name: 'iPhone di Bea' } });
  assert.equal((await login('sbagliata-davvero')).status, 401);
  const entered = await login(PASSWORD);
  assert.equal(entered.status, 200);
  assert.equal(rows(nass, "SELECT id FROM activity WHERE detail LIKE '%iPhone di Bea%'").length, 2);
  const bea = new Client(nass.base, entered.body.user.id, entered.body.token, entered.body.session_id);
  await bea.ok(204, 'DELETE', '/me', { password: PASSWORD, shared: 'transfer' });
  const log = (await ada.ok(200, 'GET', '/admin/activity')).items;
  assert.deepEqual(log.map((entry: any) => [entry.action, entry.target_name, entry.detail]), [['user.delete', 'Bea', {}], ['auth.login', null, {}], ['auth.login_failed', null, {}]]);
});

test('eliminare il proprio account portando via tutto: i file condivisi finiscono nel cestino, da cui si possono salvare', async (t) => {
  const home = await household(t);
  const { nass, db, ada, olga, bea, ciro, files, events, lists, objects } = home;
  const watching = { olga: await olga.live() };
  await bea.ok(204, 'DELETE', '/me', { password: PASSWORD, shared: 'delete' });
  assert.deepEqual([owners(home)['shared'], owners(home)['trashed'], owners(home)['secret']], [ada.id, ada.id, undefined]);
  const shared = db.get('SELECT trashed_at, trashed_by FROM files WHERE id = ?', files.shared)!;
  assert.ok(shared['trashed_at'] > 5);
  assert.equal(shared['trashed_by'], null);
  assert.equal(db.get('SELECT trashed_at FROM files WHERE id = ?', files.trashed)!['trashed_at'], 5, 'ciò che era già nel cestino non ricomincia da capo');
  assert.ok(existsSync(objects['shared']!) && existsSync(objects['trashed']!));
  assert.deepEqual(rows(nass, 'SELECT id FROM events'), [{ id: events.dinner }]);
  assert.deepEqual(rows(nass, 'SELECT id FROM playlists'), [{ id: lists.ciro }]);
  await checkGone(home);
  assert.deepEqual(news(home), { ada: ['office', 'shared'], olga: ['office', 'shared'], ciro: ['shared'], dina: ['shared'] });
  assert.deepEqual((await topics(nass, watching))['olga'], ['calendar', 'classes', 'files', 'playlists', 'users']);
  assert.equal((await ciro.get('/bootstrap')).status, 200);
});

test('chi riceve un file che è nel cestino lo trova lì, e lo viene a sapere', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin', passwordHash });
  const [bea, ciro] = [nass.user('bea'), nass.user('ciro')];
  const doc = nass.klass('files', 'Documenti', { [bea.id]: 'vaoo', [ciro.id]: 'vaoo' });
  const file = nass.file(bea.id, 'a.pdf', [doc]);
  nass.ctx.db.run('UPDATE files SET trashed_at = 5, trashed_by = ? WHERE id = ?', bea.id, file);
  const trash = async (): Promise<unknown[]> => (await ciro.ok(200, 'GET', '/trash')).items.map((item: any) => [item.id, item.owner_id, item.trashed_by]);
  assert.deepEqual(await trash(), [], 'nelle cose degli altri non può eliminare nulla, quindi non le vede nemmeno lì');
  const member = await ciro.live();
  await ada.ok(204, 'DELETE', `/admin/users/${bea.id}`, { transfer_to: ciro.id });
  assert.deepEqual(await topics(nass, { member }), { member: ['files', 'users'] });
  assert.deepEqual(await trash(), [[file, ciro.id, null]]);
});

test('se nel cestino di chi se ne va ci sono solo file privati, chi amministra li vede sparire', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin', passwordHash });
  const bea = nass.user('bea', { passwordHash });
  const ciro = nass.user('ciro', { passwordHash });
  const file = nass.file(bea.id, 'privato.txt');
  nass.ctx.db.run('UPDATE files SET trashed_at = 5 WHERE id = ?', file);
  const [admin, member] = [await ada.live(), await ciro.live()];
  await bea.ok(204, 'DELETE', '/me', { password: PASSWORD, shared: 'transfer' });
  assert.deepEqual(await topics(nass, { admin, member }), { admin: ['classes', 'files', 'users'], member: ['users'] });
});

// ---------------------------------------------------------------- Ultimo amministratore

test('l\'ultimo amministratore sceglie chi prende il suo posto', async (t) => {
  const nass = await startNass(t);
  const { db } = nass.ctx;
  const ada = nass.user('ada', { role: 'admin', passwordHash });
  const bea = nass.user('bea', { passwordHash });
  const ciro = nass.user('ciro', { passwordHash });
  const never = nass.user('mai', { role: 'admin' });
  const off = nass.user('spento', { role: 'admin', passwordHash });
  db.run('UPDATE users SET password_hash = NULL WHERE id = ?', never.id);
  db.run('UPDATE users SET active = 0 WHERE id = ?', off.id);
  const doc = nass.klass('files', 'Documenti');
  const file = nass.file(ada.id, 'condiviso.pdf', [doc]);
  const leave = (extra: object = {}): Promise<Reply> => ada.delete('/me', { password: PASSWORD, shared: 'transfer', ...extra });

  const asked = await leave();
  assert.deepEqual([code(asked), asked.body.error.details], [[409, 'last_admin'], { candidates: [bea.id, ciro.id] }]);
  assert.deepEqual((await leave({ erase_server: true })).body, asked.body, 'finché c\'è qualcuno non si cancella nulla');
  for (const new_admin_id of [ada.id, never.id, off.id, newId()]) assert.deepEqual(fields(await leave({ new_admin_id })), ['new_admin_id']);
  assert.equal(db.get('SELECT role FROM users WHERE id = ?', ada.id)!['role'], 'admin');
  assert.equal(db.get("SELECT count(*) AS n FROM activity WHERE action <> 'auth.login'")!['n'], 0, 'un rifiuto non lascia tracce');

  const live = await ciro.live();
  const seq = db.get('SELECT coalesce(max(seq), 0) AS n FROM changes')!['n'];
  await ada.ok(204, 'DELETE', '/me', { password: PASSWORD, shared: 'transfer', new_admin_id: ciro.id });
  assert.deepEqual(rows(nass, 'SELECT owner_id FROM files WHERE id = ?', file), [{ owner_id: ciro.id }]);
  const { me, classes } = await ciro.ok(200, 'GET', '/bootstrap');
  assert.equal(me.role, 'admin');
  assert.deepEqual(classes.map((c: any) => c.id), [doc]);
  assert.ok((await heard(nass, live)).flat().includes('me'));
  live.close();
  assert.deepEqual(rows(nass, "SELECT DISTINCT user_id FROM changes WHERE kind = 'reset' AND seq > ?", seq), [{ user_id: ciro.id }]);
});

test('se restano solo persone mai entrate o disattivate, prima vanno eliminate', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin', passwordHash });
  const never = nass.user('mai', {});
  nass.ctx.db.run('UPDATE users SET password_hash = NULL WHERE id = ?', never.id);
  const reply = await ada.delete('/me', { password: PASSWORD, shared: 'transfer', new_admin_id: never.id });
  assert.deepEqual([code(reply), reply.body.error.details], [[409, 'last_admin'], { candidates: [] }]);
  await ada.ok(204, 'DELETE', `/admin/users/${never.id}`, { transfer_to: ada.id });
  const alone = await ada.delete('/me', { password: PASSWORD, shared: 'transfer' });
  assert.deepEqual([code(alone), alone.body.error.details], [[409, 'last_admin'], { only_user: true }]);
});

test('chi non amministra se ne va sempre, e non può nominare nessuno', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin', passwordHash });
  const bea = nass.user('bea', { passwordHash });
  const ciro = nass.user('ciro', { passwordHash });
  // Dalle rotte non può succedere: solo qualcuno che scrive a mano nel database lascia il server senza un amministratore che possa entrare.
  nass.ctx.db.run('UPDATE users SET password_hash = NULL WHERE id = ?', ada.id);
  await bea.ok(204, 'DELETE', '/me', { password: PASSWORD, shared: 'transfer', new_admin_id: ciro.id });
  assert.equal(nass.ctx.db.get('SELECT role FROM users WHERE id = ?', ciro.id)!['role'], 'member');
});

test('due amministratori si cancellano insieme: il secondo deve scegliere un successore', async (t) => {
  const nass = await startNass(t);
  const ada = nass.user('ada', { role: 'admin', passwordHash });
  const olga = nass.user('olga', { role: 'admin', passwordHash });
  const bea = nass.user('bea', { passwordHash });
  const replies = await Promise.all([ada, olga].map((who) => who.delete('/me', { password: PASSWORD, shared: 'transfer' })));
  assert.deepEqual(replies.map((r) => r.status).sort(), [204, 409]);
  assert.deepEqual(replies.find((r) => r.status === 409)!.body.error.details, { candidates: [bea.id] });
});

// ---------------------------------------------------------------- Cancellare il server

test('l\'unica persona cancella il server: non resta nulla, tranne l\'identità, e si può ricominciare', async (t) => {
  const written: string[] = [];
  t.mock.method(process.stderr, 'write', (text: string) => written.push(text) > 0);
  const nass = await startNass(t, { config: { logLevel: 'info' } });
  const { db, store, settings } = nass.ctx;
  const ada = nass.user('ada', { role: 'admin', passwordHash });
  const { server_id } = await ada.ok(200, 'GET', '/info');
  const { fingerprint } = await ada.ok(200, 'GET', '/admin/connection');
  await ada.ok(200, 'PATCH', '/admin/settings', { server_name: 'Casa Rossi', remote_address: 'https://casa.example', trash_days: 5, allow_unclassified: false });
  const doc = nass.klass('files', 'Documenti');
  const file = nass.file(ada.id, 'segretissimo.pdf', [doc], { content: 'contenuto da non ritrovare' });
  const stu = nass.klass('calendar', 'Studio');
  event(nass, ada, stu, 'Appuntamento');
  playlist(nass, ada, 'Lista segreta', true, [file]);
  upload(nass, ada);
  writeFileSync(store.cache('thumbs', 'miniatura.jpg'), 'x');
  writeFileSync(join(nass.dir, 'backups', 'nass-2026-12-23.db'), 'x');
  db.run("INSERT INTO settings VALUES ('last_backup_at', '5')");
  const live = await ada.live();

  assert.deepEqual((await ada.delete('/me', { password: PASSWORD, shared: 'delete' })).body.error.details, { only_user: true });
  assert.deepEqual((await ada.delete('/me', { password: PASSWORD, shared: 'delete', erase_server: false })).body.error.details, { only_user: true });
  assert.deepEqual(code(await ada.delete('/me', { password: 'sbagliata', shared: 'delete', erase_server: true })), [401, 'invalid_credentials']);
  assert.equal(db.get('SELECT count(*) AS n FROM files')!['n'], 1);
  await ada.ok(204, 'DELETE', '/me', { password: PASSWORD, shared: 'delete', erase_server: true });

  await eventually(() => live.closed);
  assert.deepEqual(code(await ada.get('/bootstrap')), [401, 'unauthorized']);
  const tables = db.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((row) => row['name'] as string);
  for (const table of tables) assert.equal(db.get(`SELECT count(*) AS n FROM ${table}`)!['n'], table === 'settings' ? 2 : 0, table);
  assert.deepEqual(rows(nass, 'SELECT key FROM settings ORDER BY key').map((row) => row['key']), ['server_id', 'setup_code_hash']);
  await eventually(() => !readdirSync(nass.dir).some((name) => name.startsWith('cancellati-')));
  for (const folder of ['objects', 'uploads', 'cache/thumbs', 'cache/audio', 'backups']) assert.deepEqual(readdirSync(join(nass.dir, folder)), [], folder);
  for (const name of readdirSync(nass.dir).filter((n) => n.startsWith('nass.db'))) {
    assert.ok(!readFileSync(join(nass.dir, name)).includes('segretissimo'), `${name} non conserva i nomi dei file`);
  }

  const nobody = nass.stranger();
  assert.deepEqual(await nobody.ok(200, 'GET', '/info'), { product: 'nass', api: 1, version: '1.1.0', server_id, name: 'Mind', needs_setup: true });
  assert.deepEqual([settings.get('trash_days'), settings.get('allow_unclassified'), settings.get('remote_address')], [30, true, null]);
  assert.deepEqual(code(await nobody.post('/auth/login', { username: 'ada', password: PASSWORD, device: DEVICE })), [409, 'setup_required']);
  const setup_code = /usa il codice ([0-9A-Z]{4}-[0-9A-Z]{4})\n/.exec(written.join(''))?.[1];
  assert.ok(setup_code, written.join(''));
  const { user, token, session_id } = await nobody.ok(200, 'POST', '/setup', {
    setup_code, server_name: 'Di nuovo', username: 'eva', display_name: 'Eva', password: 'password-di-eva', device: DEVICE,
  });
  const eva = new Client(nass.base, user.id, token, session_id);
  const boot = await eva.ok(200, 'GET', '/bootstrap');
  assert.deepEqual([boot.server.id, boot.server.fingerprint, boot.server.name, boot.classes, boot.users.length], [server_id, fingerprint, 'Di nuovo', [], 1]);
  assert.ok(existsSync(store.object(db.get('SELECT object FROM files WHERE id = ?', nass.file(eva.id, 'nuovo.txt'))!['object'])));
});

test('una cancellazione interrotta a metà si conclude alla partenza successiva, senza toccare altro', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nass-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [doomed, other] = [join(dir, `cancellati-${newId()}`), join(dir, 'cancellati-foto delle vacanze')];
  for (const folder of [doomed, other]) {
    mkdirSync(join(folder, 'objects'), { recursive: true });
    writeFileSync(join(folder, 'objects', 'a'), 'x');
  }
  const config = { ...readConfig({ NASS_DATA_DIR: dir, NASS_HOST: '127.0.0.1', NASS_LOG: 'error' }), port: 0 };
  createArchive(config);
  const app = createApp(config);
  await eventually(() => !existsSync(doomed));
  assert.ok(existsSync(join(other, 'objects', 'a')));
  await app.close();
});
