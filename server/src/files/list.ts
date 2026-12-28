import { canSee, grantedClasses, inLibrary, viewer } from '../access/grants.ts';
import type { Ctx } from '../core/context.ts';
import { jsonList, type Named } from '../core/db.ts';
import { invalid } from '../core/errors.ts';
import { searchTerms } from '../core/names.ts';
import type { AuthUser } from '../core/router.ts';
import { check, id, list, oneOf, queryInt, str, type Check } from '../core/validate.ts';
import { openCursor, sealCursor } from './cursor.ts';
import { requireFolder } from './folders.ts';
import { readFiles, type FileJson, type Kind } from './model.ts';
import { fewFiles, LOOSE, MANY, REACH } from './summary.ts';

export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}
export interface Placement {
  user_id: string;
  /** "Casa/Bollette"; '' è la radice. */
  path: string;
}

const KINDS: readonly Kind[] = ['image', 'video', 'audio', 'document', 'archive', 'other'];
// Con `sort_key` "Èlite" sta tra "Edera" e "Erba", e "Foto 2" prima di "Foto 10"; con `name_key` la prima finirebbe dopo "Zucca".
const COLUMN = { name: 'sort_key', modified: 'modified_at', created: 'created_at', recent: 'recent_at', size: 'size' } as const;

/** Al posto di una sottoclasse, nell'indirizzo: i file rimasti senza. */
const BARE = 'none';

interface Filters {
  /** Id di una cartella, '' per la radice, LOOSE per "Da sistemare"; null = ovunque. */
  place: string | null;
  classes: string[];
  match: 'any' | 'all';
  unclassified: boolean;
  /** Sottoclassi, e `BARE` per i file che di quelle classi non ne hanno nessuna. */
  subclasses: string[];
  kinds: string[];
  owner: string | null;
  terms: string[];
  sort: keyof typeof COLUMN;
  desc: boolean;
}

// Un parametro vuoto vale come assente.
function one<T, D>(query: URLSearchParams, name: string, rule: Check<T>, fallback: D): T | D {
  const value = query.get(name);
  return value ? check(name, rule, value) : fallback;
}
const many = <T>(query: URLSearchParams, name: string, rule: Check<T>): T[] => check(name, list(rule, { max: 100 }), query.getAll(name).filter(Boolean)).sort();

function readFilters(query: URLSearchParams): Filters {
  const folder = query.get('folder');
  const sort = one(query, 'sort', oneOf('name', 'modified', 'created', 'recent', 'size'), 'name');
  return {
    place: folder === 'root' ? '' : folder === 'unplaced' ? LOOSE : one(query, 'folder', id, null),
    classes: many(query, 'class', id),
    match: one(query, 'class_match', oneOf('any', 'all'), 'any'),
    unclassified: one(query, 'unclassified', oneOf('0', '1'), '0') === '1',
    subclasses: many(query, 'subclass', (value) => (value === BARE ? BARE : id(value))),
    kinds: many(query, 'kind', oneOf(...KINDS)),
    owner: one(query, 'owner', id, null),
    terms: searchTerms(one(query, 'query', str(), '')),
    sort,
    desc: one(query, 'order', oneOf('asc', 'desc'), sort === 'name' ? 'asc' : 'desc') === 'desc',
  };
}

/** Da dove riprendere: valore e id dell'ultimo file già dato. */
type Point = [value: string | number, id: string, cut?: true];
/** Quanti byte del valore stanno in un cursore, che in tutto non può superare i 300 caratteri. */
const ROOM = 128;

// La chiave di un nome può essere molto più lunga del nome, un cursore no: se ne tiene l'inizio.
function pointAfter(value: string | number, fileId: string): Point {
  let [start, room] = ['', ROOM];
  for (const letter of typeof value === 'string' ? value : '') {
    room -= Buffer.byteLength(JSON.stringify(letter)) - 2;
    if (room < 0) return [start, fileId, true];
    start += letter;
  }
  return [value, fileId];
}

function resume(ctx: Ctx, point: Point, desc: boolean): { value: string | number; after: string } {
  const [value, after, cut] = point;
  if (!cut) return { value, after };
  const now = ctx.db.get<{ sort_key: string }>('SELECT sort_key FROM files WHERE id = ?', after)?.sort_key;
  if (now?.startsWith(value as string)) return { value: now, after };
  // Il file non c'è più o si chiama in un altro modo: si riparte da tutti quelli che cominciano così. Meglio rivederne qualcuno che saltarne uno.
  return desc ? { value: `${value}\u{10ffff}`, after: '~' } : { value, after: '' };
}

/** La fonte più piccola, se dà pochi file: allora conviene prenderli tutti. Contarne al massimo MANY costa poco anche in un archivio enorme. */
export function smallest(ctx: Ctx, sources: string[], params: Named): string | null {
  let best: string | null = null;
  let least = MANY + 1;
  for (const source of sources) {
    const { n } = ctx.db.get<{ n: number }>(`SELECT count(*) AS n FROM (${source} LIMIT :least)`, { ...params, least })!;
    if (n < least) [best, least] = [source, n];
  }
  return best;
}

/** Gli id di una pagina, in ordine, e il punto da cui parte la prossima. */
function pageOf(ctx: Ctx, user: AuthUser, filters: Filters, from: Point | null, limit: number): { ids: string[]; next: Point | null } {
  const { place, classes, match, kinds, owner, terms, desc } = filters;
  const known = grantedClasses(ctx.db, user, 'files');
  // La classe che l'utente non può conoscere si comporta come una che non esiste: nessun file ce l'ha.
  const wanted = classes.filter((classId) => known.has(classId));
  if (classes.length && (match === 'all' ? wanted.length < classes.length : !wanted.length)) return { ids: [], next: null };

  // Lo stesso per le sottoclassi. Senza una classe, "nessuna sottoclasse" non dice niente.
  const isBare = filters.subclasses.includes(BARE) && wanted.length > 0;
  const parts = !filters.subclasses.length ? [] : ctx.db
    .all<{ id: string; class_id: string }>('SELECT id, class_id FROM subclasses WHERE id IN (SELECT value FROM json_each(?))', jsonList(filters.subclasses))
    .flatMap((row) => (known.has(row.class_id) ? [row.id] : []));
  if (filters.subclasses.length && !isBare && !parts.length) return { ids: [], next: null };

  // Solo chiedendo i file di una persona l'amministratore trova anche quelli privati.
  const others = user.role === 'admin' && owner !== null;
  const params: Named = { ...viewer(user), folder: place || null, classes: jsonList(wanted), wanted: wanted.length, parts: jsonList(parts), kinds: jsonList(kinds), owner, limit: limit + 1 };
  terms.forEach((term, i) => (params[`term${i}`] = term));
  const matches = terms.map((_, i) => `f.search LIKE :term${i} ESCAPE '\\'`);

  // Il + davanti a una colonna impedisce a SQLite di sceglierne l'indice: qui si decide a mano, perché le statistiche ingannano.
  const rules: string[] = [];
  const sources: string[] = [];
  if (kinds.length) {
    rules.push('+f.kind IN (SELECT value FROM json_each(:kinds))');
    sources.push('SELECT id FROM files WHERE kind IN (SELECT value FROM json_each(:kinds)) AND trashed_at IS NULL');
  }
  if (owner !== null) {
    rules.push('+f.owner_id = :owner');
    sources.push('SELECT id FROM files WHERE owner_id = :owner');
  }
  if (place === LOOSE) rules.push('NOT EXISTS (SELECT 1 FROM placements p WHERE p.user_id = :u AND p.file_id = f.id)');
  else if (place !== null) {
    rules.push('EXISTS (SELECT 1 FROM placements p WHERE p.user_id = :u AND p.file_id = f.id AND p.folder_id IS :folder)');
    sources.push('SELECT file_id FROM placements WHERE user_id = :u AND folder_id IS :folder');
  }
  if (filters.unclassified) rules.push('NOT EXISTS (SELECT 1 FROM file_classes x WHERE x.file_id = f.id)');
  if (wanted.length) {
    const has = 'FROM file_classes x WHERE x.file_id = f.id AND x.class_id IN (SELECT value FROM json_each(:classes))';
    rules.push(match === 'all' ? `(SELECT count(*) ${has}) = :wanted` : `EXISTS (SELECT 1 ${has})`);
    wanted.forEach((classId, i) => (params[`class${i}`] = classId));
    // Con "tutte" servono i file in comune, che possono essere pochi anche tra classi enormi.
    sources.push(wanted.map((_, i) => `SELECT file_id FROM file_classes WHERE class_id = :class${i}`).join(match === 'all' ? ' INTERSECT ' : ' UNION ALL '));
  }
  if (isBare || parts.length) {
    const has = 'EXISTS (SELECT 1 FROM file_subclasses y WHERE y.file_id = f.id AND y.subclass_id IN (SELECT value FROM json_each(:parts)))';
    const none = `EXISTS (SELECT 1 FROM file_classes x WHERE x.file_id = f.id AND x.class_id IN (SELECT value FROM json_each(:classes))
      AND NOT EXISTS (SELECT 1 FROM file_subclasses y JOIN subclasses s ON s.id = y.subclass_id WHERE y.file_id = f.id AND s.class_id = x.class_id))`;
    rules.push(isBare ? `(${has} OR ${none})` : has);
    if (!isBare) sources.push('SELECT file_id FROM file_subclasses WHERE subclass_id IN (SELECT value FROM json_each(:parts))');
  }
  if (user.role !== 'admin') sources.push(REACH);
  // "Da sistemare" e "Da classificare" sono ciò che manca, e nessun indice lo trova: se sono pochi gli id sono già pronti.
  for (const which of ['unplaced', 'unclassified'] as const) {
    if (others || !(which === 'unplaced' ? place === LOOSE : filters.unclassified)) continue;
    const few = fewFiles(ctx, user, which);
    if (few === null) continue;
    params[which] = few;
    sources.push(`SELECT value FROM json_each(:${which})`);
  }
  // Cercare una parola vuol dire leggere tutti i nomi: solo se non c'è di meglio. Chiederli in ordine fa leggere l'indice invece delle righe intere.
  const named = `SELECT f.id FROM files f WHERE f.trashed_at IS NULL AND ${matches.join(' AND ')} ORDER BY f.search, f.id`;
  const few = smallest(ctx, sources, params) ?? (terms.length ? smallest(ctx, [named], params) : null);

  const f = few ? '+f.' : 'f.';
  const column = f + COLUMN[filters.sort];
  const path = ['f.trashed_at IS NULL'];
  if (few) path.push(`f.id IN (${few})`);
  if (from) {
    const { value, after } = resume(ctx, from, desc);
    Object.assign(params, { value, after });
    path.push(`(${column}, ${f}id) ${desc ? '<' : '>'} (:value, :after)`);
  }
  const allowed = others ? canSee() : inLibrary();
  // I file da scartare possono essere quasi tutti: prima i filtri, che si leggono dall'indice, poi i permessi, e solo alla fine le parole, che stanno nella riga.
  // Senza CASE l'ordine lo sceglie SQLite, che guarda i permessi per primi e ci mette fino a dieci volte tanto.
  const wantedFile = rules.length ? `CASE WHEN ${rules.join(' AND ')} THEN ${[allowed, ...matches].join(' AND ')} ELSE 0 END` : [allowed, ...matches].join(' AND ');
  const way = desc ? 'DESC' : 'ASC';
  const rows = ctx.db.all<{ id: string; value: string | number }>(
    `SELECT f.id, f.${COLUMN[filters.sort]} AS value FROM files f WHERE ${path.join(' AND ')} AND ${wantedFile} ORDER BY ${column} ${way}, ${f}id ${way} LIMIT :limit`,
    params,
  );
  const last = rows.length > limit ? rows[limit - 1]! : null;
  return { ids: rows.slice(0, limit).map((row) => row.id), next: last && pointAfter(last.value, last.id) };
}

/** `GET /files`: i filtri si sommano tutti, e un cursore vale solo con quelli con cui è nato. */
export function listFiles(ctx: Ctx, user: AuthUser, query: URLSearchParams): Page<FileJson & { placements?: Placement[] }> {
  const filters = readFilters(query);
  const limit = queryInt(query, 'limit', 100, 1, 200);
  const detailed = one(query, 'include', oneOf('placements'), null) !== null && user.role === 'admin';
  if (filters.place && filters.place !== LOOSE) requireFolder(ctx, user, filters.place);
  const scope = JSON.stringify(['files', user.id, filters]);
  const from = readCursor<Point>(ctx, query, scope);
  const { ids, next } = pageOf(ctx, user, filters, from, limit);
  const items: (FileJson & { placements?: Placement[] })[] = readFiles(ctx, user, ids);
  if (detailed) {
    const all = placementsOf(ctx, ids);
    for (const item of items) item.placements = all.get(item.id) ?? [];
  }
  return { items, next_cursor: next && sealCursor(ctx, scope, next) };
}

/** Il punto dentro `cursor`, null se manca; 422 se è stato ritoccato o nasce da un'altra richiesta. */
export function readCursor<T>(ctx: Ctx, query: URLSearchParams, scope: string): T | null {
  const cursor = query.get('cursor');
  if (!cursor) return null;
  const point = openCursor(ctx, scope, cursor);
  if (point === undefined) throw invalid({ cursor: "L'elenco è cambiato. Ricaricalo dall'inizio." });
  return point as T;
}

/** Dove ogni persona ha messo i file, per chi amministra. Conta solo chi il file lo vede ancora. */
export function placementsOf(ctx: Ctx, fileIds: string[]): Map<string, Placement[]> {
  const paths = new Map<string, string>();
  const pathOf = (folderId: string | null): string => {
    if (folderId === null) return '';
    let path = paths.get(folderId);
    if (path === undefined) {
      const folder = ctx.db.get<{ parent_id: string | null; name: string }>('SELECT parent_id, name FROM folders WHERE id = ?', folderId)!;
      const above = pathOf(folder.parent_id);
      paths.set(folderId, (path = above ? `${above}/${folder.name}` : folder.name));
    }
    return path;
  };
  const rows = ctx.db.all<{ file_id: string; user_id: string; folder_id: string | null }>(
    `SELECT f.id AS file_id, p.user_id, p.folder_id FROM json_each(?) j CROSS JOIN files f ON f.id = j.value
       CROSS JOIN placements p ON p.file_id = f.id CROSS JOIN users w ON w.id = p.user_id
     WHERE ${inLibrary('f', 'w.id', "(w.role = 'admin')")} ORDER BY w.username`,
    jsonList(fileIds),
  );
  const out = new Map<string, Placement[]>();
  for (const { file_id, user_id, folder_id } of rows) {
    const placement = { user_id, path: pathOf(folder_id) };
    const known = out.get(file_id);
    if (known) known.push(placement);
    else out.set(file_id, [placement]);
  }
  return out;
}
