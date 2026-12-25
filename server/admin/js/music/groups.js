import { compare } from '../format.js';
import { key, leadKey, leadName } from './names.js';

// Riunire album e artisti. Il server dà una riga per ogni coppia titolo-artista così com'è scritta nei file: ospiti, raccolte e maiuscole diverse si mettono insieme qui.
// Sono le stesse regole dell'app, provate sugli stessi casi: album e artisti devono essere gli stessi da tutte e due le parti.

/** @typedef {import('../archive.js').Item} Item */
/** Senza `artist` è una raccolta: «Artisti vari». @typedef {{ album: string, artist: string | null, year: number | null, track_count: number, duration: number, cover_file_id: string | null }} Album */
/** @typedef {{ artist: string, album_count: number, track_count: number, cover_file_id: string | null }} Artist */
/** Un album con i suoi brani. @typedef {Album & { tracks: Item[] }} Group */

/** Gruppi nell'ordine in cui compaiono. @template T @param {T[]} items @param {(item: T) => string} by @returns {T[][]} */
export const gather = (items, by) => [...Map.groupBy(items, by).values()];
/** @template T @param {T[]} items @param {(item: T) => number} of */
export const sum = (items, of) => items.reduce((total, item) => total + of(item), 0);

export const albumOf = (/** @type {Item} */ { media }) => media?.album ?? null;
export const artistOf = (/** @type {Item} */ { media }) => media?.artist ?? null;
export const durationOf = (/** @type {Item} */ { media }) => media?.duration ?? 0;
/** La copertina di un gruppo di brani: quella del primo che ce l'ha. */
export const firstCover = (/** @type {Item[]} */ tracks) => tracks.find(({ has_thumbnail: hasCover }) => hasCover)?.id ?? null;

/** Il più recente tra gli anni che si sanno. */
const latest = (/** @type {(number | null | undefined)[]} */ years) => years.reduce((/** @type {number | null} */ a, b) => (b == null || (a !== null && a >= b) ? a : b), null);
/** Lo stesso artista è scritto in più modi: si tiene il più corto. */
function shortest(/** @type {(string | null)[]} */ names) {
  const known = names.flatMap((name) => name || []);
  return known.length ? leadName(known.reduce((a, b) => ([...b].length < [...a].length ? b : a))) : null;
}

/** Una raccolta: almeno tanti artisti, con meno di tanti brani ciascuno. */
const [MANY, FEW] = [4, 3];
/**
 * Un album è lo stesso titolo con lo stesso artista principale. Tanti artisti con pochi brani ciascuno sono una raccolta.
 * @template T
 * @param {T[]} items
 * @param {(item: T) => string | null} title
 * @param {(item: T) => string | null} artist
 * @param {(item: T) => number} count quanti brani vale una voce
 * @returns {{ own: T[], artist: string | null }[]}
 */
function divide(items, title, artist, count) {
  return gather(items.filter((item) => key(title(item))), (item) => key(title(item))).flatMap((named) => {
    const leads = gather(named, (item) => leadKey(artist(item)));
    if (leads.length >= MANY && sum(named, count) < leads.length * FEW) return [{ own: named, artist: null }];
    return leads.map((own) => ({ own, artist: shortest(own.map(artist)) }));
  });
}

/** Gli album che ci sono dentro un elenco di brani. @returns {Group[]} */
export const groups = (/** @type {Item[]} */ tracks) => divide(tracks, albumOf, artistOf, () => 1).map(({ own, artist }) => ({
  album: albumOf(own[0]) ?? '', artist, tracks: own, year: latest(own.map(({ media }) => media?.year)), track_count: own.length, duration: sum(own, durationOf), cover_file_id: firstCover(own),
}));

/** I brani di un artista come si trovano nella sua pagina, e come si ascoltano: gli album dal più recente, in fondo chi non dice l'anno, e poi i brani senza album. */
export function discography(/** @type {Item[]} */ tracks) {
  const albums = groups(tracks).sort((a, b) => (b.year ?? -Infinity) - (a.year ?? -Infinity) || 0);
  const loose = tracks.filter((track) => !key(albumOf(track)));
  return { albums, loose, tracks: [...albums.flatMap((album) => album.tracks), ...loose] };
}

/** Le righe di `/music/albums`, riunite. Una riga sola resta com'è. @returns {Album[]} */
export function mergeAlbums(/** @type {Album[]} */ rows) {
  const count = (/** @type {Album} */ { track_count: tracks }) => tracks;
  return divide(rows, ({ album }) => album, ({ artist }) => artist, count).map(({ own, artist }) => (own.length === 1 ? own[0] : {
    album: own[0].album, artist, year: latest(own.map(({ year }) => year)), track_count: sum(own, count), duration: sum(own, ({ duration }) => duration),
    cover_file_id: own.find(({ cover_file_id: id }) => id)?.cover_file_id ?? null,
  }));
}

/** Un album si riconosce così, mai dal testo. */
export const albumId = (/** @type {Pick<Album, 'album' | 'artist'>} */ { album, artist }) => `${key(album)}\u001f${leadKey(artist)}`;

/**
 * I brani di un album, tra quelli con quel titolo.
 * @param {Pick<Album, 'album' | 'artist' | 'track_count'>} album
 * @param {Item[]} candidates
 * @param {string} [trackId] il brano da cui ci si è arrivati: fra due album con lo stesso titolo dice qual è
 */
export function tracksOf({ album, artist, track_count: count }, candidates, trackId) {
  const named = candidates.filter((track) => key(albumOf(track)) === key(album));
  const around = trackId && groups(named).find(({ tracks }) => tracks.some(({ id }) => id === trackId));
  if (around) return around.tracks;
  if (artist) {
    const own = named.filter((track) => leadKey(artistOf(track)) === leadKey(artist));
    return own.length ? own : named;
  }
  // Una raccolta, oppure brani che non dicono l'artista: quale dei due lo dice il numero.
  const unsigned = named.filter((track) => !key(artistOf(track)));
  return unsigned.length && unsigned.length === count ? unsigned : named;
}

/** L'album di un brano, quando se ne sa solo quello che dice il brano. @returns {Album | null} */
function bareAlbum(/** @type {Item} */ track) {
  const [album, artist] = [albumOf(track), artistOf(track)];
  if (!album || !key(album)) return null;
  return { album, artist: artist === null ? null : leadName(artist), year: track.media?.year ?? null, track_count: 0, duration: 0, cover_file_id: track.has_thumbnail ? track.id : null };
}
/** Gli album di alcuni brani, nello stesso ordine e senza ripetizioni. @param {Item[]} tracks @param {Album[]} merged tutti quelli che ci sono, riuniti */
export function albumsOf(tracks, merged) {
  const byTitle = Map.groupBy(merged, ({ album }) => key(album));
  /** @type {Map<string, Album>} */
  const found = new Map();
  for (const track of tracks) {
    const named = byTitle.get(key(albumOf(track))) ?? [];
    const artist = artistOf(track);
    const album = named.find((one) => key(one.artist) === key(artist)) ?? named.find((one) => leadKey(one.artist) === leadKey(artist)) ?? named.find((one) => !one.artist)
      ?? (named.length === 1 ? named[0] : bareAlbum(track));
    if (album && !found.has(albumId(album))) found.set(albumId(album), album);
  }
  return [...found.values()];
}

const byName = (/** @type {Artist[]} */ artists) => artists.sort((a, b) => compare(a.artist, b.artist));
/** Gli artisti che ci sono in un elenco di brani. */
export const artistsIn = (/** @type {Item[]} */ tracks) => byName(gather(tracks.filter((track) => leadKey(artistOf(track))), (track) => leadKey(artistOf(track))).map((own) => ({
  artist: shortest(own.map(artistOf)) ?? '', track_count: own.length, album_count: new Set(own.map((track) => key(albumOf(track))).filter(Boolean)).size, cover_file_id: firstCover(own),
})));
/** Le righe di `/music/artists`, riunite. `merged`: gli album, già riuniti. */
export const mergeArtists = (/** @type {Artist[]} */ rows, /** @type {Album[]} */ merged) => byName(gather(rows.filter(({ artist }) => leadKey(artist)), ({ artist }) => leadKey(artist)).map((own) => ({
  artist: shortest(own.map(({ artist }) => artist)) ?? '', track_count: sum(own, ({ track_count: count }) => count),
  cover_file_id: own.toSorted((a, b) => b.track_count - a.track_count).find(({ cover_file_id: id }) => id)?.cover_file_id ?? null,
  album_count: own.length === 1 ? own[0].album_count : Math.max(...own.map(({ album_count: count }) => count), merged.filter(({ artist }) => leadKey(artist) === leadKey(own[0].artist)).length),
})));
