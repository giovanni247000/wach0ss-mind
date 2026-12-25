import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { createInvite } from '../src/auth/invites.ts';
import { newId } from '../src/core/ids.ts';
import { TIMES } from '../src/jobs.ts';
import { startNass, type Nass } from './help.ts';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
TIMES.every = 10;
TIMES.first = 0;
process.umask(0o077); // come in main.ts

interface Night {
  nass: Nass;
  start: number;
  /** Corregge l'ora. */
  at(now: number): void;
  /** Il computer dorme: il tempo passa, e nessuno corregge nulla. */
  sleep(time: number): void;
  round(n: number): Promise<void>;
  rounds(): number;
}

/** Un server di cui si sposta l'orologio. Parte alle 3 di notte del 10 novembre 2036, ora di qui, su un computer acceso da un'ora, e fa subito i lavori. */
async function nightly(t: TestContext, options: { log?: 'silent' } = {}): Promise<Night> {
  const start = new Date(2036, 10, 10, 3, 0).getTime();
  let base = start - performance.now();
  let boot = performance.now() - HOUR;
  TIMES.sinceBoot = () => performance.now() - boot;
  // Come un orologio vero, va avanti da solo.
  const nass = await startNass(t, { now: () => Math.round(base + performance.now()), ...(options.log ? { config: { logLevel: options.log } } : {}) });
  let done = 0;
  nass.ctx.log.info = (message) => void (message.endsWith('fatto') && done++);
  return {
    nass, start,
    at: (now) => void (base = now - performance.now()),
    sleep: (time) => void ((base += time), (boot -= time)),
    round: (n) => until(`il giro ${n}`, () => done >= n),
    rounds: () => done,
  };
}

async function until(what: string, check: () => unknown): Promise<void> {
  for (const end = performance.now() + 8000; performance.now() < end; await wait(5)) if (check()) return;
  throw new Error(`Non è mai successo: ${what}`);
}

const copies = (nass: Nass): string[] => readdirSync(join(nass.dir, 'backups')).sort();
const lastRun = (nass: Nass): number => Number(nass.ctx.db.get("SELECT value FROM settings WHERE key = 'jobs_at'")?.['value'] ?? 0);
const has = (nass: Nass, table: string, id: string): boolean => nass.ctx.db.get(`SELECT 1 FROM ${table} WHERE id = ?`, id) !== undefined;

test('ogni notte: pulizie, poi una copia sana del database', async (t) => {
  const { nass, at, start, round, rounds } = await nightly(t);
  const { ctx } = nass;
  const ada = nass.user('ada', { role: 'admin' });
  const bea = nass.user('bea');
  await round(1);

  const old = nass.file(ada.id, 'Vecchio.txt');
  const recent = nass.file(ada.id, 'Recente.txt');
  const { object } = ctx.db.get('SELECT object FROM files WHERE id = ?', old)!;
  ctx.db.run('UPDATE files SET trashed_at = ? WHERE id = ?', start - 30 * DAY, old);
  ctx.db.run('UPDATE files SET trashed_at = ? WHERE id = ?', start - 29 * DAY, recent);
  createInvite(ctx, ada.id, null);
  createInvite(ctx, bea.id, null);
  ctx.db.run('UPDATE invites SET expires_at = ? WHERE user_id = ?', start - 1, bea.id);
  const idle = nass.login(bea.id);
  ctx.db.run('UPDATE sessions SET last_used_at = ? WHERE id = ?', start - 181 * DAY, idle.session);
  const note = (days: number): string => {
    const id = newId();
    ctx.db.run("INSERT INTO activity (id, at, action) VALUES (?, ?, 'file.upload')", id, start - days * DAY);
    return id;
  };
  const notes = [...Array.from({ length: 1200 }, () => note(401)), note(399)];
  const orphan = ctx.store.object(newId());
  mkdirSync(join(orphan, '..'), { recursive: true });
  writeFileSync(orphan, 'senza riga');
  utimesSync(orphan, 0, 0);

  at(start + 29 * 60_000);
  await wait(60);
  assert.equal(rounds(), 1, 'prima dell\'ora giusta non succede nulla');
  at(start + 31 * 60_000);
  await round(2);
  assert.ok(!has(nass, 'files', old) && has(nass, 'files', recent));
  assert.deepEqual([copyHas(nass, 'nass-20361110.db', old), copyHas(nass, 'nass-20361110.db', recent)], [false, true]);
  assert.ok(!existsSync(ctx.store.object(object)), 'il contenuto eliminato non occupa più posto');
  assert.deepEqual(ctx.db.all('SELECT user_id FROM invites').map((row) => row['user_id']), [ada.id]);
  assert.ok(!has(nass, 'sessions', idle.session) && has(nass, 'sessions', bea.session));
  assert.ok(!notes.slice(0, -1).some((id) => has(nass, 'activity', id)) && has(nass, 'activity', notes.at(-1)!));
  assert.ok(!existsSync(orphan) && existsSync(ctx.store.lost('20361110', orphan.slice(-26))), 'il contenuto senza riga è da parte, non perso');

  at(start + HOUR);
  await wait(60);
  assert.equal(rounds(), 2, 'una volta sola per notte');
  at(start + DAY + 31 * 60_000);
  await round(3);
  assert.deepEqual(copies(nass), ['nass-20361110.db', 'nass-20361111.db']);
});

const copyHas = (nass: Nass, name: string, fileId: string): boolean => {
  const db = new DatabaseSync(join(nass.dir, 'backups', name), { readOnly: true });
  try {
    return db.prepare('SELECT 1 FROM files WHERE id = ?').get(fileId) !== undefined;
  } finally {
    db.close();
  }
};

test('la copia notturna è un file solo, sano, e chi si sincronizza la riconosce come diversa', async (t) => {
  const { nass, at, start, round } = await nightly(t);
  const ada = nass.user('ada', { role: 'admin' });
  nass.file(ada.id, 'Uno.txt');
  const cursor = (await ada.get('/sync/cursor')).body.cursor as string;
  nass.ctx.db.run("INSERT INTO uploads (id, user_id, client_ref, name, size, class_ids, created_at, updated_at) VALUES (?, ?, 'a', 'Metà', 10, '[]', ?, ?)", newId(), ada.id, nass.ctx.now(), nass.ctx.now());
  await round(1);
  at(start + 31 * 60_000);
  await round(2);
  assert.equal(statSync(join(nass.dir, 'backups/nass-20361110.db')).mode & 0o077, 0, 'la può leggere solo il server');
  const db = new DatabaseSync(join(nass.dir, 'backups/nass-20361110.db'), { readOnly: true });
  t.after(() => db.close());
  assert.equal(db.prepare('PRAGMA integrity_check').get()!['integrity_check'], 'ok');
  assert.equal(db.prepare('PRAGMA journal_mode').get()!['journal_mode'], 'delete');
  assert.equal(db.prepare('SELECT count(*) AS n FROM files').get()!['n'], 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM uploads').get()!['n'], 0);
  const epoch = db.prepare("SELECT value FROM settings WHERE key = 'sync_epoch'").get()!['value'] as string;
  assert.match(epoch, /^"[0-9a-f]{16}"$/);
  assert.equal(nass.ctx.db.get("SELECT value FROM settings WHERE key = 'sync_epoch'"), undefined, 'il server acceso non cambia');
  assert.equal((await ada.get(`/sync/files?cursor=${cursor}`)).body.reset, false);
  nass.ctx.db.run("INSERT INTO settings VALUES ('sync_epoch', ?)", epoch);
  assert.equal((await ada.get(`/sync/files?cursor=${cursor}`)).body.reset, true);
});

test('restano le ultime 14 copie, e una copia non riuscita non tocca le altre', async (t) => {
  const { nass, at, start, round } = await nightly(t, { log: 'silent' });
  await round(1);
  const dir = join(nass.dir, 'backups');
  for (let day = 1; day <= 20; day++) writeFileSync(join(dir, `nass-203610${String(day).padStart(2, '0')}.db`), 'vecchia');
  writeFileSync(join(dir, 'mia.db'), 'non è una copia notturna');
  writeFileSync(join(dir, 'nass-20361101.db.tmp-journal'), 'avanzo');

  // La cartella dei caricamenti sparita fa fallire un lavoro in mezzo agli altri; il disco quasi pieno, la copia.
  renameSync(join(nass.dir, 'uploads'), join(nass.dir, 'altrove'));
  nass.ctx.config.minFreeBytes = Number.MAX_SAFE_INTEGER;
  const before = copies(nass).filter((name) => !name.includes('.tmp'));
  at(start + DAY + 31 * 60_000);
  await round(2);
  assert.deepEqual(copies(nass), before);
  assert.equal((await nass.stranger().get('/info')).status, 200, 'il server risponde lo stesso');

  nass.ctx.config.minFreeBytes = 0;
  at(start + 2 * DAY + 31 * 60_000);
  await round(3);
  const kept = copies(nass).filter((name) => name !== 'mia.db');
  assert.deepEqual([kept.length, kept[0], kept.at(-1)], [14, 'nass-20361009.db', 'nass-20361112.db']);
  assert.ok(existsSync(join(dir, 'mia.db')));
  renameSync(join(nass.dir, 'altrove'), join(nass.dir, 'uploads'));
});

test('di giorno i lavori partono solo se l\'ultima volta è di più di un giorno fa', async (t) => {
  const { nass, at, round, rounds, start } = await nightly(t);
  await round(1);
  const noon = start + 9 * HOUR;
  at(noon);
  await wait(60);
  assert.equal(rounds(), 1);
  at(start + 26 * HOUR + 60_000); // le cinque della notte dopo
  await round(2);
  at(start + 26 * HOUR + 25 * HOUR + 60_000); // le sei di mattina: la notte è passata, ma da poco
  await wait(60);
  assert.equal(rounds(), 2);
  at(start + 26 * HOUR + 26 * HOUR + 2 * 60_000);
  await round(3);
  // Un'ultima volta nel futuro, di quando l'orologio era sbagliato, non ferma i lavori per giorni.
  at(noon - 30 * DAY);
  await round(4);
  assert.ok(lastRun(nass) < noon);
});

test('se l\'ora salta in avanti, ciò che è stato scritto dall\'avvio non risulta vecchio, e nel dubbio si aspetta una notte', async (t) => {
  const { nass, at, sleep, start, round } = await nightly(t);
  const { ctx } = nass;
  const ada = nass.user('ada', { role: 'admin' });
  await round(1);
  const before = nass.file(ada.id, 'Prima.txt');
  const now = nass.file(ada.id, 'Adesso.txt');
  ctx.db.run('UPDATE files SET trashed_at = ? WHERE id = ?', start - 40 * DAY + HOUR, before);
  await ada.ok(204, 'DELETE', `/files/${now}`);
  const invite = createInvite(ctx, ada.id, null);
  const upload = newId();
  ctx.db.run("INSERT INTO uploads (id, user_id, client_ref, name, size, class_ids, created_at, updated_at) VALUES (?, ?, 'a', 'Metà', 10, '[]', ?, ?)", upload, ada.id, ctx.now(), ctx.now());
  writeFileSync(ctx.store.part(upload), 'metà');
  const diary = nass.klass('calendar', 'Diario', { [ada.id]: 'vaoo' });
  // Anche ai due estremi: prima che Mind si riavviasse, e proprio mentre l'ora cambia.
  const events = [start - HOUR / 2, ctx.now() + 1000].map((deletedAt) => {
    const id = newId();
    ctx.db.run(
      `INSERT INTO events (id, owner_id, class_id, title, all_day, start_date, end_date, tz, span_start, span_end, search, created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, 'x', 1, '2026-11-10', '2026-11-10', 'Europe/Rome', 0, 0, 'x', 0, 0, ?)`,
      id, ada.id, diary, deletedAt,
    );
    return id;
  });
  // Il Raspberry era spento da 200 giorni. L'orologio si corregge di giorno, e intanto i lavori risultano da fare: partono solo dopo la correzione.
  at(start + 200 * DAY + 9 * HOUR);
  await round(2);
  const left = ctx.db.get('SELECT expires_at FROM invites WHERE user_id = ?', ada.id)!['expires_at'] - ctx.now();
  assert.ok(Math.abs(left - 7 * DAY) < HOUR && invite.expires_at < ctx.now());
  assert.ok(has(nass, 'files', before), 'subito dopo un salto così lungo non si elimina nulla: potrebbe essere sbagliata l\'ora');
  sleep(27 * HOUR);
  await round(3);
  assert.ok(!has(nass, 'files', before), 'la notte dopo, ciò che era davvero vecchio si elimina');
  assert.ok(has(nass, 'files', now), 'ciò che è stato cestinato adesso no');
  assert.deepEqual(events.map((id) => has(nass, 'events', id)), [true, true]);
  assert.ok(has(nass, 'sessions', ada.session));
  assert.equal(ctx.db.get('SELECT file_id FROM uploads WHERE id = ?', upload)!['file_id'], null, 'il caricamento è ancora aperto');
  assert.equal((await ada.get('/bootstrap')).status, 200, 'chi era collegato lo è ancora');

  // Una seconda volta: si sposta solo ciò che è stato scritto dall'avvio, non quello che era nel cestino da prima.
  const trashed = (): number => ctx.db.get('SELECT trashed_at AS at FROM files WHERE id = ?', now)!['at'];
  const earlier = nass.file(ada.id, 'Di prima.txt');
  ctx.db.run('UPDATE files SET trashed_at = ? WHERE id = ?', ctx.now() - 29 * DAY, earlier);
  at(ctx.now() + 20 * DAY);
  await round(4);
  assert.ok(!has(nass, 'files', earlier));
  assert.ok(ctx.now() - trashed() < 2 * DAY);

  // Piccoli aggiustamenti non contano, e all'indietro non si sposta nulla.
  const was = trashed();
  at(ctx.now() + 90_000);
  await wait(40);
  assert.equal(trashed(), was);
  at(ctx.now() - 3 * DAY);
  await wait(40);
  assert.equal(trashed(), was);
});

test('le ore passate a dormire non sono un orologio sbagliato', async (t) => {
  const { nass, at, sleep, round } = await nightly(t);
  const { ctx } = nass;
  const ada = nass.user('ada', { role: 'admin' });
  await round(1);
  const file = nass.file(ada.id, 'Nel cestino.txt');
  await ada.ok(204, 'DELETE', `/files/${file}`);
  sleep(31 * DAY);
  await round(2);
  sleep(27 * HOUR);
  await round(3);
  assert.ok(!has(nass, 'files', file), 'è rimasto nel cestino più di trenta giorni veri');

  // L'ora va indietro per sbaglio e poi torna giusta: ciò che era stato scritto prima dello sbaglio non si tocca.
  const right = nass.file(ada.id, 'Giusto.txt');
  const trashedAt = ctx.now() - 5 * DAY;
  ctx.db.run('UPDATE files SET trashed_at = ? WHERE id = ?', trashedAt, right);
  for (const error of [-3 * DAY, 3 * DAY]) {
    at(ctx.now() + error);
    await wait(40);
  }
  assert.equal(ctx.db.get('SELECT trashed_at AS at FROM files WHERE id = ?', right)!['at'], trashedAt);
});

test('spegnere il server durante i lavori non lascia errori', async (t) => {
  const { nass } = await nightly(t);
  const ada = nass.user('ada', { role: 'admin' });
  for (let i = 0; i < 300; i++) nass.file(ada.id, `${i}.txt`);
  const errors: unknown[] = [];
  const { error } = nass.ctx.log;
  nass.ctx.log.error = (message, data) => errors.push(message, data);
  t.after(() => (nass.ctx.log.error = error));
  await until('l\'inizio dei lavori', () => lastRun(nass) > 0);
  await nass.app.close();
  await wait(200);
  assert.deepEqual(errors, []);
  // `startNass` chiude il server una seconda volta: un database chiuso si può richiudere solo se è aperto.
  nass.ctx.db.close = () => {};
});

test('spegnere il server mentre copia il database lascia finire la copia', async (t) => {
  const { nass } = await nightly(t);
  nass.user('ada', { role: 'admin' });
  await until('l\'inizio della copia', () => copies(nass).length > 0);
  await nass.app.close();
  assert.deepEqual(copies(nass), ['nass-20361110.db'], 'intera: quella notte risulta fatta, e non si riprova');
  nass.ctx.db.close = () => {};
});
