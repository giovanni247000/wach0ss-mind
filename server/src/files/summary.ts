import { inLibrary, inTrash, viewer, visibleClassIds } from '../access/grants.ts';
import type { Change, Topic } from '../core/bus.ts';
import type { Ctx } from '../core/context.ts';
import { jsonList } from '../core/db.ts';
import type { AuthUser } from '../core/router.ts';

// I numeri dell'archivio di un utente: totale, per cartella, per classe, per tipo. Contarli vuol dire guardare ogni file, e con 100.000 file un
// Raspberry Pi ci mette un paio di secondi: si fa una volta sola, poi `changeFiles` li corregge con i soli file che cambiano.

/** "Da sistemare", dove negli altri casi c'è l'id di una cartella o '' per la radice. */
export const LOOSE = '-';
/** Fino a questo numero di file conviene prenderli tutti e metterli in ordine; oltre, scorrere l'indice già ordinato. */
export const MANY = 5000;

/** Il posto del file nell'albero dell'utente, dalla sua riga `p` di placements. */
export const placeOf = (p = 'p'): string => `CASE WHEN ${p}.file_id IS NULL THEN '${LOOSE}' ELSE ifnull(${p}.folder_id, '') END`;

/** Tutto ciò che un utente può vedere sta qui dentro, insieme ad altro: la regola vera va sempre applicata dopo. Serve a chi vede poco di un archivio grande. */
export const REACH = `SELECT id FROM files WHERE owner_id = :u
  UNION ALL SELECT x.file_id FROM grants g CROSS JOIN file_classes x ON x.class_id = g.class_id WHERE g.user_id = :u AND g.can_view`;

/** Come un file conta per un utente che lo vede. */
export interface Seen {
  kind: string;
  place: string;
  /** Le classi che l'utente conosce, come elenco JSON. */
  classes: string;
}

export interface Summary {
  total: number;
  unplaced: number;
  unclassified: number;
  by_class: Record<string, number>;
  by_kind: Record<string, number>;
  trash: number;
}

type Few = 'unplaced' | 'unclassified';
interface Tally {
  rules: string | null;
  total: number;
  unclassified: number;
  places: Map<string, number>;
  classes: Map<string, number>;
  kinds: Map<string, number>;
  /** Gli id di questi file, cercati la prima volta che servono e tenuti finché sono pochi. */
  few: Partial<Record<Few, Set<string>>>;
}

const FEW: Record<Few, { is: (seen: Seen) => boolean; sql: string }> = {
  unplaced: { is: (seen) => seen.place === LOOSE, sql: 'NOT EXISTS (SELECT 1 FROM placements p WHERE p.user_id = :u AND p.file_id = f.id)' },
  // Senza classi il file lo vede solo il proprietario: basta cercare tra i suoi.
  unclassified: { is: (seen) => seen.classes === '[]', sql: 'f.owner_id = :u AND NOT EXISTS (SELECT 1 FROM file_classes x WHERE x.file_id = f.id)' },
};

const caches = new WeakMap<Ctx, Map<string, Tally>>();
const counted = new WeakSet<Change>();
// Classi e permessi no: quelli li confronta `tallyOf`, e un colore cambiato non deve far ricontare l'archivio di tutti.
const TOPICS: readonly Topic[] = ['files', 'folders'];

function cacheOf(ctx: Ctx): Map<string, Tally> {
  const known = caches.get(ctx);
  if (known) return known;
  const cache = new Map<string, Tally>();
  caches.set(ctx, cache);
  ctx.bus.subscribe((change) => {
    if (!counted.has(change) && change.topics.some((topic) => TOPICS.includes(topic))) for (const id of change.users ?? [...cache.keys()]) cache.delete(id);
  });
  return cache;
}

/** Avvisa di una modifica già compresa nei numeri, che quindi restano buoni. */
export function emitCounted(ctx: Ctx, change: Change): void {
  counted.add(change);
  ctx.bus.emit(change);
}

export function forgetCounts(ctx: Ctx, userIds: string[]): void {
  for (const id of userIds) cacheOf(ctx).delete(id);
}

export interface Recount {
  id: string;
  userId: string;
  was: Seen | undefined;
  is: Seen | undefined;
}

/** Corregge i numeri già pronti con i file appena cambiati. Solo a transazione conclusa: se fallisse, resterebbero sbagliati. */
export function recount(ctx: Ctx, changes: Recount[]): void {
  const cache = cacheOf(ctx);
  for (const { id, userId, was, is } of changes) {
    const tally = cache.get(userId);
    if (!tally) continue;
    if (was) add(tally, was, -1);
    if (is) add(tally, is, 1);
    for (const which of Object.keys(tally.few) as Few[]) {
      if (is && FEW[which].is(is)) tally.few[which]!.add(id);
      else tally.few[which]!.delete(id);
    }
  }
}

function add(tally: Tally, seen: Seen, n: number): void {
  tally.total += n;
  bump(tally.places, seen.place, n);
  bump(tally.kinds, seen.kind, n);
  const classes = JSON.parse(seen.classes) as string[];
  if (!classes.length) tally.unclassified += n;
  for (const id of classes) bump(tally.classes, id, n);
}

function bump(map: Map<string, number>, key: string, n: number): void {
  const value = (map.get(key) ?? 0) + n;
  if (value) map.set(key, value);
  else map.delete(key);
}

function tallyOf(ctx: Ctx, user: AuthUser): Tally {
  // Da qui dipende chi vede cosa: se cambia senza che nessuno avvisi, i numeri di prima non valgono più.
  const rules = ctx.db.get<{ rules: string | null }>(
    `SELECT :adm || group_concat(c.id || c.scope || coalesce(g.can_view, 0) ORDER BY c.id) AS rules
     FROM classes c LEFT JOIN grants g ON g.class_id = c.id AND g.user_id = :u WHERE c.area = 'files'`,
    viewer(user),
  )!.rules;
  // Durante una transazione si vedono anche modifiche che potrebbero essere annullate: quei numeri non si conservano.
  const inside = ctx.db.raw.isTransaction;
  const known = inside ? undefined : cacheOf(ctx).get(user.id);
  if (known && known.rules === rules) return known;
  const tally: Tally = { rules, total: 0, unclassified: 0, places: new Map(), classes: new Map(), kinds: new Map(), few: {} };
  const rows = ctx.db.all<Seen & { n: number }>(
    `SELECT f.kind, ${placeOf()} AS place, ${visibleClassIds()} AS classes, count(*) AS n
     FROM files f LEFT JOIN placements p ON p.user_id = +:u AND p.file_id = f.id WHERE ${inLibrary()} GROUP BY 1, 2, 3`,
    viewer(user),
  );
  for (const row of rows) add(tally, row, row.n);
  if (!inside) cacheOf(ctx).set(user.id, tally);
  return tally;
}

/** Quanti file vede l'utente in ogni posto del suo albero. */
export const placeCounts = (ctx: Ctx, user: AuthUser): ReadonlyMap<string, number> => tallyOf(ctx, user).places;

export function summary(ctx: Ctx, user: AuthUser): Summary {
  const { total, unclassified, places, classes, kinds } = tallyOf(ctx, user);
  // Il cestino si conta ogni volta: è piccolo, e chi lo vede non sempre riceve un segnale quando cambia.
  const trash = ctx.db.get<{ n: number }>(`SELECT count(*) AS n FROM files f WHERE ${inTrash()}`, viewer(user))!.n;
  return { total, unplaced: places.get(LOOSE) ?? 0, unclassified, by_class: Object.fromEntries(classes), by_kind: Object.fromEntries(kinds), trash };
}

/** Gli id dei file da sistemare o da classificare, come elenco JSON; null se sono tanti. Nessun indice può trovare "ciò che manca". */
export function fewFiles(ctx: Ctx, user: AuthUser, which: Few): string | null {
  const tally = tallyOf(ctx, user);
  if ((which === 'unplaced' ? (tally.places.get(LOOSE) ?? 0) : tally.unclassified) > MANY) {
    delete tally.few[which];
    return null;
  }
  tally.few[which] ??= new Set(ctx.db.all<{ id: string }>(`SELECT f.id FROM files f WHERE ${FEW[which].sql} AND ${inLibrary()}`, viewer(user)).map((row) => row.id));
  return jsonList(tally.few[which]);
}
