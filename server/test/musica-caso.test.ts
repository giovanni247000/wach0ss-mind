import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { inLibrary, viewer } from '../src/access/grants.ts';
import { searchKey, sortKey, splitExt } from '../src/core/names.ts';
import type { MediaInfo } from '../src/files/model.ts';
import type { AlbumJson, ArtistJson } from '../src/music/library.ts';
import type { PlaylistDetail, PlaylistJson } from '../src/music/playlists.ts';
import { Random, readAll } from './file-help.ts';
import { startNass, type Client, type Nass } from './help.ts';

// Modifiche a caso, da tutte le strade che cambiano un file, una classe o un permesso: ciò che dice l'indice dei brani deve restare uguale
// a ciò che si ottiene rileggendo ogni file con le regole di grants.ts. Le playlist si confrontano con un elenco tenuto dalla prova.

interface Track {
  id: string;
  name: string;
  created_at: number;
  has_thumbnail: number;
  search: string;
  classes: string;
  media: string | null;
}
type Tags = Pick<MediaInfo, 'title' | 'artist' | 'album' | 'track' | 'disc' | 'year' | 'duration'>;
const EMPTY: Tags = { title: null, artist: null, album: null, track: null, disc: null, year: null, duration: null };
const tagsOf = (track: Track): Tags => ({ ...EMPTY, ...(JSON.parse(track.media ?? '{}') as Tags) });
const byKeys = (...pairs: [string | number, string | number][]): number => pairs.reduce((order, [a, b]) => order || (a < b ? -1 : a > b ? 1 : 0), 0);

/** I brani dell'utente, senza passare dall'indice. */
const library = (nass: Nass, client: Client): Track[] => {
  const { role } = nass.ctx.db.get<{ role: 'admin' | 'member' }>('SELECT role FROM users WHERE id = ?', client.id)!;
  return nass.ctx.db.all<Track>(
    `SELECT f.id, f.name, f.created_at, f.has_thumbnail, f.search, f.media, (SELECT group_concat(class_id) FROM file_classes WHERE file_id = f.id) AS classes
     FROM files f WHERE f.kind = 'audio' AND ${inLibrary()}`, viewer({ id: client.id, role }),
  );
};

const SORTS: Record<string, (track: Track) => (string | number)[]> = {
  title: (track) => [sortKey(tagsOf(track).title ?? splitExt(track.name).stem)],
  artist: (track) => [sortKey(tagsOf(track).artist), sortKey(tagsOf(track).album), tagsOf(track).disc ?? 1, tagsOf(track).track ?? 0, sortKey(tagsOf(track).title ?? splitExt(track.name).stem)],
  album: (track) => [sortKey(tagsOf(track).album), tagsOf(track).disc ?? 1, tagsOf(track).track ?? 0, sortKey(tagsOf(track).title ?? splitExt(track.name).stem)],
};
function inOrder(tracks: Track[], sort: string): string[] {
  const keys = new Map(tracks.map((track) => [track.id, [...(SORTS[sort]?.(track) ?? [track.created_at]), track.id]]));
  const ids = tracks.map((track) => track.id).sort((a, b) => byKeys(...keys.get(a)!.map((key, i): [string | number, string | number] => [key, keys.get(b)![i]!])));
  return sort === 'recent' ? ids.reverse() : ids;
}

const round = (seconds: number): number => Math.round(seconds * 1000) / 1000;
/** Quanti brani e quanti secondi per ogni album e per ogni artista, contati uno per uno. */
function expected(tracks: Track[]): { albums: string[]; artists: string[] } {
  const albums = new Map<string, Track[]>();
  const artists = new Map<string, Track[]>();
  const put = (map: Map<string, Track[]>, key: string, track: Track): void => void map.set(key, [...(map.get(key) ?? []), track]);
  for (const track of tracks) {
    const { artist, album } = tagsOf(track);
    if (searchKey(album)) put(albums, `${searchKey(album)}/${searchKey(artist)}`, track);
    if (searchKey(artist)) put(artists, searchKey(artist), track);
  }
  return {
    albums: [...albums].map(([key, all]) => {
      const years = all.flatMap((track) => tagsOf(track).year ?? []);
      return JSON.stringify([key, all.length, round(all.reduce((sum, track) => sum + (tagsOf(track).duration ?? 0), 0)), years.length ? Math.max(...years) : null, all.some((track) => track.has_thumbnail)]);
    }).sort(),
    artists: [...artists].map(([key, all]) => JSON.stringify([key, all.length, new Set(all.map((track) => searchKey(tagsOf(track).album)).filter(Boolean)).size, all.some((track) => track.has_thumbnail)])).sort(),
  };
}

async function check(nass: Nass, client: Client, random: Random, label: string): Promise<void> {
  const mine = library(nass, client);
  const byId = new Map(mine.map((track) => [track.id, track]));
  const sort = random.pick(['title', 'artist', 'album', 'recent']);
  const limit = random.pick([1, 7, 200]);
  assert.deepEqual((await readAll(client, `/music/tracks?sort=${sort}`, limit)).map((file) => file.id), inOrder(mine, sort), `${label}: per ${sort}, ${limit} alla volta`);
  const some = random.pick([...mine, null]);
  if (some) {
    const { artist } = tagsOf(some);
    const same = mine.filter((track) => searchKey(tagsOf(track).artist) === searchKey(artist));
    if (searchKey(artist)) assert.deepEqual((await readAll(client, `/music/tracks?sort=${sort}&artist=${encodeURIComponent(artist!)}`, 3)).map((file) => file.id), inOrder(same, sort), `${label}: di ${artist}`);
    const word = searchKey(some.name).slice(0, 2);
    const found = mine.filter((track) => searchKey(word).split(' ').every((part) => track.search.includes(part)));
    assert.deepEqual((await readAll(client, `/music/tracks?sort=${sort}&query=${encodeURIComponent(word)}`, 5)).map((file) => file.id), inOrder(found, sort), `${label}: cercando "${word}"`);
    const classId = random.pick((some.classes ?? '').split(','));
    if (classId) {
      const inClass = mine.filter((track) => (track.classes ?? '').split(',').includes(classId));
      const known = nass.ctx.db.get("SELECT 1 FROM users u LEFT JOIN grants g ON g.user_id = u.id AND g.class_id = ? WHERE u.id = ? AND (u.role = 'admin' OR g.can_view)", classId, client.id);
      assert.deepEqual((await readAll(client, `/music/tracks?sort=${sort}&class=${classId}`)).map((file) => file.id), known ? inOrder(inClass, sort) : [], `${label}: di una classe`);
    }
  }
  const { items: albums } = await client.ok<{ items: AlbumJson[] }>(200, 'GET', '/music/albums');
  const { items: artists } = await client.ok<{ items: ArtistJson[] }>(200, 'GET', '/music/artists');
  const want = expected(mine);
  assert.deepEqual(albums.map((a) => JSON.stringify([`${searchKey(a.album)}/${searchKey(a.artist)}`, a.track_count, round(a.duration), a.year, a.cover_file_id !== null])).sort(), want.albums, `${label}: album`);
  assert.deepEqual(artists.map((a) => JSON.stringify([searchKey(a.artist), a.track_count, a.album_count, a.cover_file_id !== null])).sort(), want.artists, `${label}: artisti`);
  for (const cover of [...albums, ...artists].flatMap((row) => row.cover_file_id ?? [])) assert.equal(byId.get(cover)?.has_thumbnail, 1, `${label}: copertina di un brano che non si vede`);
}

const SEEDS = (process.env['SEMI'] ?? '1,2,3').split(',').map(Number);
const STEPS = Number(process.env['PASSI'] ?? 200);

for (const seed of SEEDS) {
  test(`modifiche a caso: l'indice dei brani e le playlist non sbagliano mai (seme ${seed})`, async (t) => {
    let now = Date.UTC(2026, 11, 24, 12);
    const nass = await startNass(t, { now: () => now });
    const { ctx } = nass;
    const random = new Random(seed);
    const ada = nass.user('ada', { role: 'admin' });
    const people = [ada, nass.user('bea'), nass.user('ciro'), nass.user('dina')];
    const grant = (): string => random.pick(['vaoo', 'va**', 'v---', '-', 'vao-']);
    const classes: string[] = [];
    const addClass = (scope: 'shared' | 'personal'): void =>
      void classes.push(nass.klass('files', `Classe ${classes.length} ${newName()}`, Object.fromEntries(people.slice(1).map((client) => [client.id, grant()])), { scope }));
    let serial = 0;
    const newName = (): string => `${random.pick(['Mare', 'èlite', 'ELITE', 'Zefiro', 'brano', 'Brano'])} ${++serial}`;
    addClass('shared');
    addClass('shared');
    addClass('personal');

    const media = (): object => ({
      ...EMPTY, title: random.pick([null, 'Uno', 'uno', 'Due 2', 'Due 10', newName()]), artist: random.pick([null, 'Élan', 'elan', ' ELAN ', 'Bora Bora', 'bora  bora', '¨']),
      album: random.pick([null, '', 'Onde', 'ONDE', 'onde 2', 'Onde 10']), track: random.pick([null, 1, 2, 11]), disc: random.pick([null, 1, 2]),
      year: random.pick([null, 1999, 2024]), duration: random.pick([null, 10.25, 200]), has_cover: false,
    });
    const files: string[] = [];
    const anyFile = (): string => random.pick(files);

    // Le playlist come dovrebbero essere: tutti i brani in ordine, anche quelli che chi guarda non vede.
    const lists = new Map<string, { owner: Client; shared: boolean; items: { id: string; file: string }[] }>();
    const comparePlaylists = async (client: Client, label: string): Promise<void> => {
      const mine = new Map(library(nass, client).map((track) => [track.id, track]));
      const visible = [...lists].filter(([, list]) => list.owner.id === client.id || list.shared);
      const { items } = await client.ok<{ items: PlaylistJson[] }>(200, 'GET', '/playlists');
      assert.deepEqual(items.map((item) => item.id).sort(), visible.map(([id]) => id).sort(), `${label}: quali playlist`);
      for (const [id, list] of visible) {
        const detail = await client.ok<PlaylistDetail>(200, 'GET', `/playlists/${id}`);
        const shown = list.items.filter((item) => mine.has(item.file));
        assert.deepEqual(detail.items.map((item) => [item.id, item.file.id]), shown.map((item) => [item.id, item.file]), `${label}: brani`);
        assert.deepEqual(detail.playlist, items.find((item) => item.id === id), `${label}: l'elenco e la playlist dicono la stessa cosa`);
        assert.equal(detail.playlist.track_count, shown.length);
        assert.equal(round(detail.playlist.duration), round(shown.reduce((sum, item) => sum + (tagsOf(mine.get(item.file)!).duration ?? 0), 0)));
        const covers = new Map<string, string>();
        for (const { file } of shown) {
          const track = mine.get(file)!;
          const album = searchKey(tagsOf(track).album) || file;
          if (track.has_thumbnail && !covers.has(album)) covers.set(album, file);
        }
        assert.deepEqual(detail.playlist.cover_file_ids, [...covers.values()].slice(0, 4), `${label}: copertine`);
      }
    };
    const changeList = async (): Promise<void> => {
      const [id, list] = random.pick([...lists]);
      const client = list.shared && random.chance(0.3) ? ada : list.owner;
      const mine = new Map(library(nass, client).map((track) => [track.id, track]));
      const shown = list.items.filter((item) => mine.has(item.file));
      const what = random.int(4);
      if (what === 0 && mine.size) {
        const added = Array.from({ length: 1 + random.int(3) }, () => random.pick([...mine.keys()]));
        const at = random.chance(0.6) ? random.int(shown.length + 2) : null;
        const detail = await client.ok<PlaylistDetail>(200, 'POST', `/playlists/${id}/items`, { file_ids: added, ...(at === null ? {} : { at }) });
        const old = new Set(list.items.map((item) => item.id));
        const made = detail.items.filter((item) => !old.has(item.id)).map((item) => ({ id: item.id, file: item.file.id }));
        assert.deepEqual(made.map((item) => item.file), added);
        const next = at === null ? undefined : shown[at];
        list.items.splice(next ? list.items.indexOf(next) : list.items.length, 0, ...made);
      } else if (what === 1) {
        const hidden = anyFile();
        if (!mine.has(hidden)) assert.equal((await client.post(`/playlists/${id}/items`, { file_ids: [...[...mine.keys()].slice(0, 2), hidden] })).status, 404);
      } else if (what === 2) {
        const order = random.shuffle(shown).filter(() => random.chance(0.9));
        const strangers = list.items.filter((item) => !shown.includes(item)).slice(0, 1);
        await client.ok(200, 'PUT', `/playlists/${id}/items`, { item_ids: [...strangers, ...order].map((item) => item.id) });
        list.items = [...order, ...list.items.filter((item) => !shown.includes(item))];
      } else if (list.items.length) {
        const item = random.pick(list.items);
        const { status } = await client.delete(`/playlists/${id}/items/${item.id}`);
        assert.equal(status, shown.includes(item) ? 204 : 404);
        if (status === 204) list.items.splice(list.items.indexOf(item), 1);
      }
    };

    const steps: (() => unknown)[] = [
      () => {
        const owner = random.pick(people);
        files.push(nass.file(owner.id, `${newName()}.${random.pick(['mp3', 'mp3', 'm4a', 'pdf'])}`, random.some(classes, 0.4), random.chance(0.2) ? {} : { media: media() }));
      },
      () => random.pick(people).patch(`/files/${anyFile()}`, { name: `${newName()}.mp3` }),
      () => random.pick(people).patch(`/files/${anyFile()}`, { class_ids: random.some(classes, 0.4) }),
      () => random.pick(people).delete(`/files/${anyFile()}`),
      () => random.pick(people).post(`/files/${anyFile()}/restore`),
      async () => {
        const id = anyFile();
        if ((await random.pick(people).delete(`/trash/${id}`)).status !== 204) return;
        for (const list of lists.values()) list.items = list.items.filter((item) => item.file !== id);
      },
      // Il server ha letto le etichette, o il contenuto è stato sostituito con altro.
      () => ctx.db.run('UPDATE files SET media = ?, has_thumbnail = ? WHERE id = ?', random.chance(0.2) ? null : JSON.stringify(media()), random.int(2), anyFile()),
      () => ctx.db.run('UPDATE files SET kind = ? WHERE id = ?', random.pick(['audio', 'audio', 'document', 'video']), anyFile()),
      () => ctx.db.run('UPDATE files SET has_thumbnail = NOT has_thumbnail WHERE id = ?', anyFile()),
      // Cambi che oggi arrivano sempre insieme ad altri: l'indice deve accorgersene anche se arrivano da soli.
      () => ctx.db.run('UPDATE files SET owner_id = ? WHERE id = ?', random.pick(people).id, anyFile()),
      () => ctx.db.run('DELETE FROM file_classes WHERE file_id = ? AND class_id = ?', anyFile(), random.pick(classes)),
      () => ctx.db.run('INSERT OR REPLACE INTO file_classes SELECT id, ?, 9 FROM files WHERE id = ?', random.pick(classes), anyFile()),
      () => ctx.db.run('UPDATE OR IGNORE file_classes SET class_id = ? WHERE file_id = ?', random.pick(classes), anyFile()),
      () => {
        const id = anyFile();
        ctx.db.run('DELETE FROM files WHERE id = ?', id);
        for (const list of lists.values()) list.items = list.items.filter((item) => item.file !== id);
      },
      () => ada.ok(200, 'PUT', `/admin/users/${random.pick(people.slice(1)).id}/grants`, { grants: [{ class_id: random.pick(classes), view: random.chance(0.6), add: false, edit: 'none', delete: 'none' }] }),
      () => ada.ok(200, 'PATCH', `/admin/users/${random.pick(people.slice(1)).id}`, { role: random.pick(['member', 'member', 'admin']) }),
      () => ada.patch(`/admin/classes/${random.pick(classes)}`, { scope: random.pick(['shared', 'personal']) }),
      () => {
        if (classes.length < 6) addClass(random.pick(['shared', 'shared', 'personal']));
      },
      async () => {
        if (classes.length < 4) return;
        const [gone, target] = random.shuffle(classes);
        const { status } = await ada.delete(`/admin/classes/${gone}${random.chance(0.7) ? `?reassign_to=${target}` : ''}`);
        if (status === 204) classes.splice(classes.indexOf(gone!), 1);
      },
      // Una transazione che fallisce non lascia traccia neanche nell'indice.
      () => assert.throws(() => ctx.db.tx(() => {
        ctx.db.run("UPDATE files SET name = 'Fantasma.mp3', media = NULL, trashed_at = NULL WHERE kind = 'audio'");
        ctx.db.run('DELETE FROM file_classes WHERE file_id = ?', anyFile());
        throw new Error('annullata');
      }), /annullata/),
      async () => {
        const owner = random.pick(people);
        const shared = random.chance(0.5);
        const mine = library(nass, owner).slice(0, random.int(4)).map((track) => track.id);
        const list = await owner.ok<PlaylistJson>(201, 'POST', '/playlists', { name: newName(), shared, file_ids: mine });
        const { items } = await owner.ok<PlaylistDetail>(200, 'GET', `/playlists/${list.id}`);
        lists.set(list.id, { owner, shared, items: items.map((item) => ({ id: item.id, file: item.file.id })) });
      },
      ...Array.from({ length: 6 }, () => async () => {
        if (lists.size) await changeList();
      }),
    ];
    for (let i = 0; i < 25; i++) steps[0]!();
    for (let step = 1; step <= STEPS; step++) {
      now += 1000;
      await random.pick(steps)();
      if (step % 5) continue;
      const client = random.pick(people);
      const label = `passo ${step}, ${ctx.db.get('SELECT username FROM users WHERE id = ?', client.id)!['username']}`;
      await check(nass, client, random, label);
      await comparePlaylists(client, label);
    }
    // Chi se ne va lascia i suoi brani e le playlist condivise a un'altra persona.
    const gone = people.pop()!;
    await ada.ok(200, 'PATCH', `/admin/users/${gone.id}`, { role: 'member' });
    await ada.ok(204, 'DELETE', `/admin/users/${gone.id}`, { transfer_to: people[1]!.id });
    for (const [id, list] of lists) {
      if (list.owner !== gone) continue;
      if (list.shared) list.owner = people[1]!;
      else lists.delete(id);
    }
    for (const client of people) {
      await check(nass, client, random, 'dopo la partenza');
      await comparePlaylists(client, 'dopo la partenza');
    }
  });
}
