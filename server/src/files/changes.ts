import { inLibrary, visibleClassIds } from '../access/grants.ts';
import type { Topic } from '../core/bus.ts';
import type { Ctx } from '../core/context.ts';
import { jsonList } from '../core/db.ts';
import { emitCounted, forgetCounts, LOOSE, placeOf, recount, type Recount, type Seen } from './summary.ts';

// Ogni modifica passa da qui: scrive il diario della sincronizzazione, corregge i numeri dei riepiloghi e avvisa i dispositivi collegati,
// ma solo quelli di chi vedeva l'elemento prima o lo vede dopo.

const ADMIN = "(w.role = 'admin')";
// Le regole di grants.ts parlano dell'utente che fa la richiesta; qui si applicano a ogni utente `w`.
const classesFor = visibleClassIds().replaceAll(':adm', ADMIN).replaceAll(':u', 'w.id');

/** Un file nell'albero di un utente. */
interface Position extends Seen {
  name: string;
  at: number;
}
type Snapshot = Map<string, Map<string, Position>>; // file → utente → posizione

function snapshot(ctx: Ctx, ids: string[], only: string | null): Snapshot {
  const rows = ctx.db.all<Position & { file_id: string; user_id: string }>(
    `SELECT f.id AS file_id, w.id AS user_id, f.name_key AS name, f.kind, ${placeOf()} AS place, coalesce(p.placed_at, 0) AS at, ${classesFor} AS classes
     FROM json_each(:ids) j CROSS JOIN files f ON f.id = j.value CROSS JOIN users w LEFT JOIN placements p ON p.user_id = w.id AND p.file_id = f.id
     WHERE (:only IS NULL OR w.id = :only) AND ${inLibrary('f', 'w.id', ADMIN)}`,
    { ids: jsonList(ids), only },
  );
  const out: Snapshot = new Map();
  for (const row of rows) {
    let users = out.get(row.file_id);
    if (!users) out.set(row.file_id, (users = new Map()));
    users.set(row.user_id, row);
  }
  return out;
}

/** Un nome che in un posto dell'albero di un utente è arrivato o se n'è andato. */
interface Spot {
  userId: string;
  place: string;
  name: string;
  /** Il più anziano tra i file che l'hanno preso o lasciato. */
  first: { at: number; id: string };
  tails: Set<string>;
}

const older = (a: Spot['first'], b: Spot['first']): boolean => a.at < b.at || (a.at === b.at && a.id < b.id);

// Una domanda sola per tutti i posti insieme: con una per posto, eliminare una cartella da 50.000 file fermerebbe il server per più di un minuto.
const SPOTS = `WITH spot AS MATERIALIZED (SELECT key AS n, value ->> 0 AS user_id, value ->> 1 AS place, value ->> 2 AS name, value ->> 3 AS tail FROM json_each(:spots))`;
// `s` è un altro file nello stesso posto dell'albero di `w`, che lo vede. CASE fa guardare prima il posto: costa molto meno del permesso.
const NEIGHBOUR = `files s LEFT JOIN placements q ON q.user_id = w.id AND q.file_id = s.id
  WHERE s.name_key = spot.name AND s.id NOT IN (SELECT value FROM json_each(:ids)) AND CASE ${placeOf('q')} WHEN spot.place THEN ${inLibrary('s', 'w.id', ADMIN)} END`;
const firstBy = (order: string): string => `${SPOTS} SELECT * FROM (SELECT spot.n, (SELECT json_array(coalesce(q.placed_at, 0), s.id) FROM ${NEIGHBOUR} ORDER BY ${order} LIMIT 1) AS first
  FROM spot CROSS JOIN users w ON w.id = spot.user_id) WHERE first IS NOT NULL`;
// Tra i file da sistemare conta solo l'id: seguendo l'indice basta leggere il primo.
const FIRST = { loose: firstBy('s.id'), placed: firstBy('q.placed_at, s.id') };
const SAME_TAIL = `${SPOTS} SELECT w.id AS user_id, s.id FROM spot CROSS JOIN users w ON w.id = spot.user_id CROSS JOIN ${NEIGHBOUR} AND substr(s.id, -4) = spot.tail`;

/**
 * Gli altri file che cambiano `fs_name` perché un nome è arrivato o se n'è andato. Avvisare tutti gli omonimi vorrebbe dire scrivere migliaia di righe
 * per ogni "IMG_0001.JPG" caricato, ma cambiano solo: il primo, che prende o perde il nome senza aggiunte, e chi con l'aggiunta si scontra
 * (stesse ultime quattro lettere, o un file che si chiama davvero "nome (xxxx).ext").
 */
function namesakes(ctx: Ctx, ids: string[], spots: Spot[], touch: (userId: string, id: string) => void): void {
  const known = jsonList(ids);
  const shared = new Set(
    ctx.db.all<{ name: string }>(
      'SELECT j.value AS name FROM json_each(?) j WHERE EXISTS (SELECT 1 FROM files s WHERE s.name_key = j.value AND s.id NOT IN (SELECT value FROM json_each(?)))',
      jsonList(new Set(spots.map((spot) => spot.name))), known,
    ).map((row) => row.name),
  );
  const crowded = spots.filter((spot) => shared.has(spot.name));
  for (const kind of ['loose', 'placed'] as const) {
    const here = crowded.filter((spot) => (spot.place === LOOSE) === (kind === 'loose'));
    if (!here.length) continue;
    const places = JSON.stringify(here.map((spot) => [spot.userId, spot.place, spot.name]));
    for (const { n, first } of ctx.db.all<{ n: number; first: string }>(FIRST[kind], { spots: places, ids: known })) {
      const [at, id] = JSON.parse(first) as [number, string];
      if (older(here[n]!.first, { at, id })) touch(here[n]!.userId, id);
    }
  }

  const clashes: [userId: string, place: string, name: string, tail: string][] = [];
  for (const { userId, place, name, tails } of crowded) for (const tail of tails) clashes.push([userId, place, name, tail]);
  for (const { userId, place, name } of spots) {
    const made = /^(.+) \(([0-9a-z]{4})\)(\.[a-z0-9_-]{1,16})?$/s.exec(name);
    if (made) clashes.push([userId, place, made[1]! + (made[3] ?? ''), made[2]!]);
  }
  if (!clashes.length) return;
  // Quasi sempre non ce n'è nessuno: prima si guarda se esistono, poi dove.
  const present = new Set(
    ctx.db.all<{ pair: string }>(
      `SELECT DISTINCT s.name_key || '/' || substr(s.id, -4) AS pair FROM json_each(?) j CROSS JOIN files s ON s.name_key = j.value
       WHERE substr(s.id, -4) IN (SELECT value FROM json_each(?)) AND s.id NOT IN (SELECT value FROM json_each(?))`,
      jsonList(new Set(clashes.map(([, , name]) => name))), jsonList(new Set(clashes.map(([, , , tail]) => tail))), known,
    ).map((row) => row.pair),
  );
  const real = clashes.filter(([, , name, tail]) => present.has(`${name}/${tail}`));
  if (real.length) for (const row of ctx.db.all<{ user_id: string; id: string }>(SAME_TAIL, { spots: JSON.stringify(real), ids: known })) touch(row.user_id, row.id);
}

type Touched = Map<string, Set<string>>; // utente → elementi

function touchIn(touched: Touched, userId: string, id: string): void {
  let set = touched.get(userId);
  if (!set) touched.set(userId, (set = new Set()));
  set.add(id);
}

function write(ctx: Ctx, kind: 'file' | 'folder' | 'reset', touched: Touched): void {
  const now = ctx.now();
  for (const [userId, ids] of touched) {
    for (const id of ids) ctx.db.run('INSERT INTO changes (user_id, kind, entity_id, at) VALUES (?, ?, ?, ?)', userId, kind, id, now);
  }
}

type Audience = Map<string, Set<Topic>>; // utente → argomenti
let gathering: Audience | null = null;

/** Tutto ciò che `work` cambia, in una transazione sola, arriva a ogni utente come un solo segnale. */
export function together<T>(ctx: Ctx, origin: string | null, work: () => T): T {
  if (gathering) return work();
  const audience: Audience = new Map();
  gathering = audience;
  try {
    return ctx.db.tx(() => {
      const result = work();
      emit(ctx, origin, audience);
      return result;
    });
  } finally {
    gathering = null;
  }
}

function signal(ctx: Ctx, topics: Topic[], origin: string | null, users: Iterable<string>): void {
  const audience: Audience = gathering ?? new Map();
  for (const userId of users) {
    const known = audience.get(userId);
    if (known) for (const topic of topics) known.add(topic);
    else audience.set(userId, new Set(topics));
  }
  if (!gathering) emit(ctx, origin, audience);
}

function emit(ctx: Ctx, origin: string | null, audience: Audience): void {
  const groups = new Map<string, { topics: Topic[]; users: string[] }>();
  for (const [userId, topics] of audience) {
    const key = [...topics].sort().join();
    const group = groups.get(key);
    if (group) group.users.push(userId);
    else groups.set(key, { topics: [...topics], users: [userId] });
  }
  for (const { topics, users } of groups.values()) ctx.db.afterCommit(() => emitCounted(ctx, { topics, origin, users }));
}

/**
 * Esegue `work`, che modifica i file indicati, e registra il cambiamento per ogni utente interessato.
 * `origin` è la sessione che ha fatto la richiesta. Con `only` cambia soltanto l'albero di quell'utente (sistemare in cartelle).
 * Per un file nuovo l'id va deciso prima, così può stare in `ids`.
 */
export function changeFiles<T>(ctx: Ctx, origin: string | null, ids: string[], work: () => T, only: string | null = null): T {
  return together(ctx, origin, () => {
    const before = snapshot(ctx, ids, only);
    const result = work();
    const after = snapshot(ctx, ids, only);
    const files: Touched = new Map();
    const folders: Touched = new Map();
    const recounts: Recount[] = [];
    const spots = new Map<string, Spot>();
    for (const id of new Set(ids)) {
      const [wasFor, isFor] = [before.get(id), after.get(id)];
      for (const userId of new Set([...(wasFor?.keys() ?? []), ...(isFor?.keys() ?? [])])) {
        const [was, is] = [wasFor?.get(userId), isFor?.get(userId)];
        touchIn(files, userId, id);
        recounts.push({ id, userId, was, is });
        // Un file che entra o esce da una cartella ne cambia anche il `file_count`.
        if (was?.place !== is?.place) for (const at of [was, is]) if (at?.place && at.place !== LOOSE) touchIn(folders, userId, at.place);
        if (was && is && was.place === is.place && was.name === is.name) continue;
        for (const at of [was, is]) {
          if (!at) continue;
          const key = `${userId}/${at.place}/${at.name}`;
          const spot = spots.get(key);
          const here = { at: at.at, id };
          if (!spot) spots.set(key, { userId, place: at.place, name: at.name, first: here, tails: new Set([id.slice(-4)]) });
          else {
            if (older(here, spot.first)) spot.first = here;
            spot.tails.add(id.slice(-4));
          }
        }
      }
    }
    if (spots.size) namesakes(ctx, ids, [...spots.values()], (userId, id) => touchIn(files, userId, id));
    write(ctx, 'file', files);
    write(ctx, 'folder', folders);
    // Prima i numeri, poi il segnale: chi rilegge appena avvisato trova già quelli nuovi.
    ctx.db.afterCommit(() => recount(ctx, recounts));
    signal(ctx, ['files'], origin, files.keys());
    signal(ctx, ['folders'], origin, folders.keys());
    return result;
  });
}

/** Cartelle create, rinominate, spostate o eliminate dall'utente. */
export function touchFolders(ctx: Ctx, origin: string | null, userId: string, ids: string[]): void {
  write(ctx, 'folder', new Map([[userId, new Set(ids)]]));
  signal(ctx, ['folders'], origin, [userId]);
}

/** Una cartella ha preso o lasciato un nome in un contenitore: i file con quel nome lì dentro cambiano `fs_name`. */
export function touchNamesakes(ctx: Ctx, origin: string | null, userId: string, parentId: string | null, nameKey: string): void {
  const files: Touched = new Map();
  // La cartella vince su qualunque file con lo stesso nome: è come se fosse arrivata prima di tutti.
  const spot: Spot = { userId, place: parentId ?? '', name: nameKey, first: { at: -Infinity, id: '' }, tails: new Set() };
  namesakes(ctx, [], [spot], (user, id) => touchIn(files, user, id));
  if (!files.size) return;
  write(ctx, 'file', files);
  signal(ctx, ['files'], origin, [userId]);
}

/** Permessi o classi cambiati: ciò che gli utenti hanno sul dispositivo va riletto da capo. */
export function resetSync(ctx: Ctx, origin: string | null, userIds: string[], topics: Topic[]): void {
  write(ctx, 'reset', new Map(userIds.map((id) => [id, new Set([''])])));
  ctx.db.afterCommit(() => forgetCounts(ctx, userIds));
  signal(ctx, topics, origin, userIds);
}
