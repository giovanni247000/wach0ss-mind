import { setImmediate as pause } from 'node:timers/promises';
import { grantedClasses, inLibrary, viewer } from '../access/grants.ts';
import type { Ctx } from '../core/context.ts';
import { jsonList, type Db, type Named } from '../core/db.ts';
import { forbidden } from '../core/errors.ts';
import { compare, searchKey, searchTerms, sortKey, splitExt } from '../core/names.ts';
import type { AuthUser, Req, Router } from '../core/router.ts';
import { check, id, oneOf, queryInt, str, type Check } from '../core/validate.ts';
import { sealCursor } from '../files/cursor.ts';
import { readCursor, type Page } from '../files/list.ts';
import { fileJson, selectFiles, type FileJson, type MediaInfo } from '../files/model.ts';

// Titolo, artista e album stanno nel JSON di `files.media`, e SQLite ignora maiuscole e accenti solo nelle lettere inglesi: ordinare e raggruppare da lì
// vorrebbe dire rileggere tutti i brani a ogni pagina. Qui ci sono le chiavi già pronte, in tabelle temporanee che vivono quanto il processo.
// I trigger segnano soltanto quali file riguardare, dentro la stessa transazione che li cambia: il lavoro vero si fa alla prima domanda sulla musica,
// e un errore qui non può impedire di salvare un file.
const mark = (which: string): string => `INSERT INTO stale_tracks SELECT ${which} WHERE NOT EXISTS (SELECT 1 FROM stale_tracks WHERE id = ${which});`;
const known = (which: string): string => `EXISTS (SELECT 1 FROM tracks WHERE id = ${which})`;
const INDEX = `
  CREATE TEMP TABLE tracks (
    id TEXT PRIMARY KEY, circle INTEGER NOT NULL, shelf INTEGER NOT NULL, title TEXT NOT NULL, artist TEXT NOT NULL, album TEXT NOT NULL, number INTEGER NOT NULL,
    dice INTEGER NOT NULL, added INTEGER NOT NULL, duration REAL NOT NULL, year INTEGER, cover TEXT, search TEXT NOT NULL
  );
  CREATE INDEX temp.tracks_title ON tracks(title, id, circle);
  CREATE INDEX temp.tracks_artist ON tracks(artist, album, number, title, id, circle);
  CREATE INDEX temp.tracks_album ON tracks(album, number, title, id, circle);
  CREATE INDEX temp.tracks_added ON tracks(added, id, circle);
  CREATE INDEX temp.tracks_shelf ON tracks(circle, shelf, duration, year, cover);
  CREATE TEMP TABLE circles (n INTEGER PRIMARY KEY, label TEXT NOT NULL UNIQUE);
  CREATE TEMP TABLE shelves (n INTEGER PRIMARY KEY, label TEXT NOT NULL UNIQUE);
  CREATE TEMP TABLE stale_tracks (id TEXT PRIMARY KEY) WITHOUT ROWID;
  INSERT INTO stale_tracks SELECT id FROM files WHERE kind = 'audio' AND trashed_at IS NULL;
  CREATE TEMP TRIGGER track_added AFTER INSERT ON main.files WHEN new.kind = 'audio' BEGIN ${mark('new.id')} END;
  CREATE TEMP TRIGGER track_changed AFTER UPDATE OF name, kind, owner_id, created_at, trashed_at, search, media, has_thumbnail ON main.files
    WHEN 'audio' IN (old.kind, new.kind) BEGIN ${mark('new.id')} END;
  CREATE TEMP TRIGGER track_removed AFTER DELETE ON main.files WHEN old.kind = 'audio' BEGIN ${mark('old.id')} END;
  CREATE TEMP TRIGGER track_class_added AFTER INSERT ON main.file_classes WHEN ${known('new.file_id')} BEGIN ${mark('new.file_id')} END;
  CREATE TEMP TRIGGER track_class_changed AFTER UPDATE OF class_id ON main.file_classes WHEN ${known('new.file_id')} BEGIN ${mark('new.file_id')} END;
  CREATE TEMP TRIGGER track_class_removed AFTER DELETE ON main.file_classes WHEN ${known('old.file_id')} BEGIN ${mark('old.file_id')} END;
`;
/** Quanti brani si riguardano di seguito. */
const CHUNK = 500;
/** Il numero con cui un brano partecipa all'ordine casuale: 32 bit tratti dal suo id (FNV-1a). */
const diceOf = (trackId: string): number => [...trackId].reduce((hash, letter) => Math.imul(hash ^ letter.charCodeAt(0), 16_777_619), 2_166_136_261) >>> 0;
/** Il posto di un brano nell'album: il disco, poi cinque cifre per la traccia. Chi non dice il disco sta nel primo. */
const placeOf = (info: MediaInfo | null): number => (info?.disc ?? 1) * 100_000 + (info?.track ?? 0);
/** Cifre di quel posto davanti all'id della copertina: così la prima in ordine è quella del primo brano. */
const DIGITS = 7;

const written = (text: string | null | undefined): string | null => text?.replace(/\s+/g, ' ').trim() || null;

/** Un numero per ogni etichetta, sempre lo stesso. */
function numbered(db: Db, table: 'circles' | 'shelves', labels: string[]): Map<string, number> {
  const all = jsonList(new Set(labels));
  db.run(`INSERT INTO ${table} (label) SELECT value FROM json_each(?) WHERE value NOT IN (SELECT label FROM ${table})`, all);
  const rows = db.all<{ label: string; n: number }>(`SELECT label, n FROM ${table} WHERE label IN (SELECT value FROM json_each(?))`, all);
  return new Map(rows.map((row) => [row.label, row.n]));
}

/** Uno scaffale: i brani con lo stesso artista e lo stesso album, scritti nello stesso modo. Prima le chiavi, poi i nomi. */
type ShelfLabel = [artist: string, album: string, artistName: string | null, albumName: string | null];

/** Riguarda i brani cambiati dall'ultima volta, al massimo CHUNK. Restituisce true se ce ne sono altri. */
function refreshSome({ db }: Ctx): boolean {
  const ids = db.all<{ id: string }>('SELECT id FROM stale_tracks LIMIT ?', CHUNK).map((row) => row.id);
  if (!ids.length) return false;
  db.tx(() => {
    const rows = db.all<{ id: string; name: string; created_at: number; search: string; media: string | null; has_thumbnail: number; circle: string }>(
      `SELECT f.id, f.name, f.created_at, f.search, f.media, f.has_thumbnail,
         f.owner_id || (SELECT json_group_array(class_id) FROM (SELECT class_id FROM file_classes WHERE file_id = f.id ORDER BY class_id)) AS circle
       FROM json_each(?) j CROSS JOIN files f ON f.id = j.value WHERE f.kind = 'audio' AND f.trashed_at IS NULL`,
      jsonList(ids),
    );
    const tracks = rows.map((row) => {
      const info = row.media ? (JSON.parse(row.media) as MediaInfo) : null;
      const [artist, album] = [written(info?.artist), written(info?.album)];
      const label: ShelfLabel = [sortKey(artist), sortKey(album), artist, album];
      return { ...row, info, label, shelf: JSON.stringify(label) };
    });
    const circles = numbered(db, 'circles', tracks.map((track) => track.circle));
    const shelves = numbered(db, 'shelves', tracks.map((track) => track.shelf));
    db.run('DELETE FROM tracks WHERE id IN (SELECT value FROM json_each(?))', jsonList(ids));
    for (const { id, name, created_at, search, has_thumbnail, circle, info, label, shelf } of tracks) {
      const number = placeOf(info);
      db.run(
        'INSERT INTO tracks (id, circle, shelf, title, artist, album, number, dice, added, duration, year, cover, search) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id, circles.get(circle)!, shelves.get(shelf)!, sortKey(written(info?.title) ?? splitExt(name).stem), label[0], label[1], number, diceOf(id), created_at,
        info?.duration ?? 0, info?.year ?? null, has_thumbnail ? String(number).padStart(DIGITS, '0') + id : null, search,
      );
    }
    db.run('DELETE FROM stale_tracks WHERE id IN (SELECT value FROM json_each(?))', jsonList(ids));
  });
  return ids.length === CHUNK;
}

/**
 * Prepara l'indice un po' per volta: con 30.000 brani, farlo tutto insieme fermerebbe un Raspberry per qualche secondo.
 * Di solito non c'è quasi nulla da fare e la risposta è immediata.
 */
export async function indexReady(ctx: Ctx): Promise<void> {
  while (ctx.db.raw.isOpen && refreshSome(ctx)) await pause();
}

/**
 * Le "cerchie" di brani che l'utente ha nei suoi elenchi, come elenco JSON per `circle IN (…)`. Una cerchia è l'insieme dei brani con lo stesso proprietario
 * e le stesse classi: chi li vede dipende solo da questo, quindi basta applicare la regola a un brano per cerchia invece che a tutti.
 */
export function circlesOf(ctx: Ctx, user: AuthUser, classId: string | null = null): string {
  while (refreshSome(ctx));
  // Una classe che l'utente non può conoscere si comporta come una che non esiste.
  if (classId && !grantedClasses(ctx.db, user, 'files').has(classId)) return '[]';
  const rows = ctx.db.all<{ n: number }>(
    `SELECT c.n FROM circles c CROSS JOIN files f ON f.id = (SELECT t.id FROM tracks t WHERE t.circle = c.n LIMIT 1)
     WHERE ${inLibrary()} AND (:class IS NULL OR EXISTS (SELECT 1 FROM file_classes x WHERE x.file_id = f.id AND x.class_id = :class))`,
    { ...viewer(user), class: classId },
  );
  return JSON.stringify(rows.map((row) => row.n));
}

export function needMusic(user: Pick<AuthUser, 'can_music'>): void {
  if (!user.can_music) throw forbidden('Non hai accesso alla musica.');
}

/** I file indicati, tra quelli che l'utente ha nei suoi elenchi. */
export function libraryFiles(ctx: Ctx, user: AuthUser, ids: string[]): Map<string, FileJson> {
  const rows = ctx.db.all(selectFiles(`f.id IN (SELECT value FROM json_each(?)) AND ${inLibrary()}`), viewer(user), jsonList(ids));
  return new Map(rows.map((row) => [row['id'] as string, fileJson(row)]));
}

// ---------------------------------------------------------------- Brani


/** A caso, ma sempre uguale per lo stesso seme: moltiplicare per un numero dispari e tenere 32 bit rimescola i numeri senza mai farne coincidere due. */
const DRAWN = '((t.dice * :odd) & 4294967295)';
const ORDER = { title: ['title'], artist: ['artist', 'album', 'number', 'title'], album: ['album', 'number', 'title'], recent: ['added'], random: ['draw'] } as const;
type Value = string | number;
/** Da dove riprendere: l'ultimo brano già dato e i valori per cui era in ordine. Se sono troppo lunghi l'ultimo è tagliato, e quelli dopo mancano. */
type Point = [id: string, values: Value[], cut?: true];
/** Quanti byte di testo stanno in un cursore, che in tutto non può superare i 300 caratteri. */
const ROOM = 120;

interface Filters {
  classId: string | null;
  artist: string | null;
  album: string | null;
  terms: string[];
  sort: keyof typeof ORDER;
  /** Solo per `sort=random`. */
  seed: number;
}

function readFilters(query: URLSearchParams): Filters {
  // Un parametro vuoto vale come assente.
  const one = <T, D>(name: string, rule: Check<T>, fallback: D): T | D => (query.get(name) ? check(name, rule, query.get(name)) : fallback);
  const key: Check<string> = (value) => sortKey(str()(value));
  return {
    classId: one('class', id, null), artist: one('artist', key, null), album: one('album', key, null),
    terms: searchTerms(one('query', str(), '')), sort: one('sort', oneOf('title', 'artist', 'album', 'recent', 'random'), 'title'),
    seed: queryInt(query, 'seed', 1, 1, 2 ** 31 - 1),
  };
}

function pointAfter(trackId: string, values: Value[]): Point {
  const kept: Value[] = [];
  let room = ROOM;
  for (const value of values) {
    let start = '';
    for (const letter of typeof value === 'string' ? value : '') {
      room -= Buffer.byteLength(JSON.stringify(letter)) - 2;
      if (room < 0) return [trackId, [...kept, start], true];
      start += letter;
    }
    kept.push(value);
  }
  return [trackId, kept];
}

/** Il punto da cui riprendere, di nuovo intero. */
function resume(ctx: Ctx, [trackId, values, cut]: Point, columns: readonly string[]): Value[] {
  if (!cut) return [...values, trackId];
  const row = ctx.db.get<Record<string, Value>>(`SELECT ${columns.join()} FROM tracks WHERE id = ?`, trackId);
  const now = columns.map((name) => row?.[name] ?? '');
  const last = values.length - 1;
  if (values.every((value, i) => (i < last ? now[i] === value : String(now[i]).startsWith(String(value))))) return [...now, trackId];
  // Il brano non c'è più o è cambiato: si riparte da tutti quelli che cominciano così. Meglio rivederne qualcuno che saltarne uno.
  return [...columns.map((name, i) => values[i] ?? (name === 'number' ? Number.MIN_SAFE_INTEGER : '')), ''];
}

/** `GET /music/tracks`. */
function listTracks(ctx: Ctx, user: AuthUser, query: URLSearchParams): Page<FileJson> {
  const filters = readFilters(query);
  const limit = queryInt(query, 'limit', 100, 1, 200);
  const scope = JSON.stringify(['tracks', user.id, filters]);
  const from = readCursor<Point>(ctx, query, scope);
  const { classId, artist, album, terms, sort, seed } = filters;
  const columns = ORDER[sort];
  const names = [...columns, 'id'];
  const keys = names.map((name) => (name === 'draw' ? DRAWN : `t.${name}`));
  const [than, way] = sort === 'recent' ? ['<', 'DESC'] : ['>', 'ASC'];

  // Il seme è un BigInt perché un numero normale arriva a SQLite con la virgola, e il prodotto perderebbe le ultime cifre.
  const params: Named = { circles: circlesOf(ctx, user, classId), artist, album, limit: limit + 1, odd: BigInt(seed | 1) };
  // Il + impedisce a SQLite di partire dalle cerchie e di ordinare tutto: conviene quasi sempre seguire l'indice dell'ordine richiesto.
  const rules = ['+t.circle IN (SELECT value FROM json_each(:circles))'];
  if (artist !== null) rules.push('t.artist = :artist');
  if (album !== null) rules.push('t.album = :album');
  terms.forEach((term, i) => {
    params[`term${i}`] = term;
    rules.push(`t.search LIKE :term${i} ESCAPE '\\'`);
  });
  if (from) {
    const point = resume(ctx, from, columns);
    point.forEach((value, i) => (params[`from${i}`] = value));
    rules.push(`(${keys.join()}) ${than} (${point.map((_, i) => `:from${i}`).join()})`);
  }
  // Per cercare una parola si guardano comunque tutti: scorrere la tabella e tenere i primi costa meno che seguire un indice saltando da una riga all'altra.
  const source = terms.length && artist === null && album === null ? 'tracks t NOT INDEXED' : 'tracks t';
  const rows = ctx.db.all<Record<string, Value> & { id: string }>(
    `SELECT ${keys.map((key, i) => `${key} AS ${names[i]}`).join()} FROM ${source} WHERE ${rules.join(' AND ')} ORDER BY ${keys.map((key) => `${key} ${way}`).join()} LIMIT :limit`,
    params,
  );
  const last = rows.length > limit ? rows[limit - 1]! : null;
  const ids = rows.slice(0, limit).map((row) => row.id);
  const files = libraryFiles(ctx, user, ids);
  return { items: ids.flatMap((trackId) => files.get(trackId) ?? []), next_cursor: last && sealCursor(ctx, scope, pointAfter(last.id, columns.map((name) => last[name]!))) };
}

// ---------------------------------------------------------------- Album e artisti

export interface AlbumJson {
  album: string;
  artist: string | null;
  year: number | null;
  track_count: number;
  duration: number;
  cover_file_id: string | null;
}
export interface ArtistJson {
  artist: string;
  track_count: number;
  album_count: number;
  cover_file_id: string | null;
}

/** Ciò che l'utente vede di uno scaffale. */
interface Shelf {
  artist: string;
  album: string;
  artistName: string | null;
  albumName: string | null;
  tracks: number;
  duration: number;
  year: number | null;
  /** Numero e id del primo brano con una copertina. */
  cover: string | null;
}

/** Un gruppo per cerchia, in ordine di artista e di album. */
function shelves(ctx: Ctx, user: AuthUser): Shelf[] {
  const rows = ctx.db.all<Pick<Shelf, 'tracks' | 'duration' | 'year' | 'cover'> & { label: string }>(
    `SELECT s.label, g.tracks, g.duration, g.year, g.cover FROM (
       SELECT t.shelf, count(*) AS tracks, sum(t.duration) AS duration, max(t.year) AS year, min(t.cover) AS cover
       FROM tracks t WHERE t.circle IN (SELECT value FROM json_each(?)) GROUP BY t.circle, t.shelf
     ) g JOIN shelves s ON s.n = g.shelf`,
    circlesOf(ctx, user),
  );
  rows.sort((a, b) => compare(a.label, b.label));
  return rows.map(({ label, ...rest }) => {
    const [artist, album, artistName, albumName] = JSON.parse(label) as ShelfLabel;
    return { artist, album, artistName, albumName, ...rest };
  });
}

/** Riunisce gli scaffali con la stessa chiave; quelli con la chiave vuota non sono di nessuno e restano fuori. */
function gather(all: Shelf[], key: (shelf: Shelf) => string): Shelf[][] {
  const groups = new Map<string, Shelf[]>();
  for (const shelf of all) {
    const name = key(shelf);
    const group = groups.get(name);
    if (group) group.push(shelf);
    else groups.set(name, [shelf]);
  }
  groups.delete('');
  return [...groups].sort(([a], [b]) => compare(a, b)).map(([, group]) => group);
}

const sum = (group: Shelf[], what: 'tracks' | 'duration'): number => group.reduce((total, shelf) => total + shelf[what], 0);

/** Tra i modi in cui è scritto lo stesso nome, quello di più brani: il server non ne inventa uno suo. */
function commonest(group: Shelf[], name: 'artistName' | 'albumName'): string | null {
  const votes = new Map<string | null, number>();
  for (const shelf of group) votes.set(shelf[name], (votes.get(shelf[name]) ?? 0) + shelf.tracks);
  return [...votes].reduce((best, next) => (next[1] > best[1] ? next : best))[0];
}

/** Un album è un titolo di un artista: due "Greatest Hits" sono due album. */
const albums = (ctx: Ctx, user: AuthUser): AlbumJson[] =>
  gather(shelves(ctx, user), ({ album, artist }) => album && `${album}\n${artist}`).map((group) => ({
    album: commonest(group, 'albumName')!,
    artist: commonest(group, 'artistName'),
    year: group.reduce<number | null>((latest, { year }) => (year === null || (latest !== null && latest >= year) ? latest : year), null),
    track_count: sum(group, 'tracks'),
    duration: sum(group, 'duration'),
    cover_file_id: group.flatMap((shelf) => shelf.cover ?? []).sort()[0]?.slice(DIGITS) ?? null,
  }));

const artists = (ctx: Ctx, user: AuthUser): ArtistJson[] =>
  gather(shelves(ctx, user), ({ artist }) => artist).map((group) => ({
    artist: commonest(group, 'artistName')!,
    track_count: sum(group, 'tracks'),
    album_count: new Set(group.flatMap((shelf) => shelf.album || [])).size,
    cover_file_id: group.find((shelf) => shelf.cover !== null)?.cover!.slice(DIGITS) ?? null,
  }));

export function register(router: Router, ctx: Ctx): void {
  ctx.db.raw.exec(INDEX);
  // All'avvio, prima che qualcuno chieda la musica.
  setImmediate(() => indexReady(ctx).catch((error: unknown) => ctx.log.warn("L'elenco dei brani non è pronto", error))).unref();

  const music = (path: string, answer: (req: Req) => object): void =>
    router.get(path, 'user', async (req) => {
      needMusic(req.user);
      await indexReady(ctx);
      return answer(req);
    });
  music('/music/tracks', (req) => listTracks(ctx, req.user, req.query));
  music('/music/albums', (req) => ({ items: albums(ctx, req.user) }));
  music('/music/artists', (req) => ({ items: artists(ctx, req.user) }));
}
