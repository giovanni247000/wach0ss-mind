import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { eraseServer } from '../src/admin/server.ts';
import type { FileJson } from '../src/files/model.ts';
import type { AlbumJson, ArtistJson } from '../src/music/library.ts';
import { readAll } from './file-help.ts';
import { startNass, type Client, type Nass } from './help.ts';

interface Song {
  classes?: string[];
  artist?: string | null;
  album?: string | null;
  track?: number | null;
  disc?: number | null;
  year?: number | null;
  duration?: number | null;
  cover?: boolean;
  /** Il titolo scritto nel file; se manca, il nome del file. */
  title?: string | null;
}

function song(nass: Nass, owner: Client, name: string, { classes = [], cover = false, ...media }: Song = {}): string {
  const id = nass.file(owner.id, name, classes, { media: { ...media, has_cover: cover } });
  if (cover) nass.ctx.db.run('UPDATE files SET has_thumbnail = 1 WHERE id = ?', id);
  return id;
}

const names = (files: FileJson[]): string => files.map((file) => file.media?.title ?? file.name).join(', ');
const tracks = async (client: Client, query = ''): Promise<string> => names(await readAll(client, `/music/tracks${query && `?${query}`}`));
const albums = async (client: Client): Promise<AlbumJson[]> => (await client.ok<{ items: AlbumJson[] }>(200, 'GET', '/music/albums')).items;
const artists = async (client: Client): Promise<ArtistJson[]> => (await client.ok<{ items: ArtistJson[] }>(200, 'GET', '/music/artists')).items;

test('senza accesso alla musica ogni rotta risponde 403, e chi amministra ce l\'ha sempre', async (t) => {
  const nass = await startNass(t);
  const [ada, bea] = [nass.user('ada', { role: 'admin', music: false }), nass.user('bea', { music: false })];
  const none = '0'.repeat(26);
  const routes: [string, string, unknown?][] = [
    ['GET', '/music/tracks'], ['GET', '/music/albums'], ['GET', '/music/artists'], ['GET', '/playlists'], ['POST', '/playlists', { name: 'Prova' }], ['GET', `/playlists/${none}`],
    ['PATCH', `/playlists/${none}`, { name: 'x' }], ['DELETE', `/playlists/${none}`], ['POST', `/playlists/${none}/items`, { file_ids: [] }], ['PUT', `/playlists/${none}/items`, { item_ids: [] }],
    ['DELETE', `/playlists/${none}/items/${none}`],
  ];
  for (const [method, path, body] of routes) {
    assert.equal((await nass.stranger().send(method, path, body)).status, 401, `${method} ${path} senza accesso`);
    const refused = await bea.send(method, path, body);
    assert.deepEqual([refused.status, refused.body.error.code, refused.body.error.message], [403, 'forbidden', 'Non hai accesso alla musica.'], `${method} ${path}`);
    assert.notEqual((await ada.send(method, path, body)).status, 403, `${method} ${path} per chi amministra`);
  }
});

test('ognuno trova solo i brani che può vedere, e solo quelli', async (t) => {
  const nass = await startNass(t);
  const [ada, bea, ciro] = [nass.user('ada', { role: 'admin' }), nass.user('bea'), nass.user('ciro')];
  const casa = nass.klass('files', 'Casa', { [bea.id]: 'vaoo', [ciro.id]: 'v---' });
  const chiusa = nass.klass('files', 'Riservata', { [bea.id]: 'vaoo' });
  const mia = nass.klass('files', 'Personale', { [bea.id]: 'vaoo', [ciro.id]: 'vaoo' }, { scope: 'personal' });
  song(nass, bea, 'Tutti.mp3', { classes: [casa] });
  song(nass, bea, 'Pochi.mp3', { classes: [chiusa] });
  song(nass, bea, 'Suo.mp3', { classes: [mia, casa] });
  song(nass, bea, 'Senza classe.mp3');
  nass.file(bea.id, 'Testo.pdf', [casa]);
  nass.file(bea.id, 'Concerto.mp4', [casa]);
  assert.equal(await tracks(bea), 'Pochi.mp3, Senza classe.mp3, Suo.mp3, Tutti.mp3');
  assert.equal(await tracks(ada), 'Pochi.mp3, Tutti.mp3', 'i brani privati di Bea non compaiono a chi amministra');
  assert.equal(await tracks(ciro), 'Tutti.mp3');

  assert.equal(await tracks(bea, `class=${casa}`), 'Suo.mp3, Tutti.mp3');
  assert.equal(await tracks(ciro, `class=${casa}`), 'Tutti.mp3');
  // Una classe che Ciro non può conoscere è come una che non esiste.
  const hidden = await ciro.get(`/music/tracks?class=${chiusa}`);
  const missing = await ciro.get(`/music/tracks?class=${'0'.repeat(26)}`);
  assert.deepEqual([hidden.status, hidden.body], [200, { items: [], next_cursor: null }]);
  assert.deepEqual(missing.body, hidden.body);

  // Il file è lo stesso che si legge dalle altre rotte.
  const [first] = (await ciro.get('/music/tracks')).body.items;
  assert.deepEqual(first, (await ciro.get(`/files/${first.id}`)).body);
});

test('i brani si cercano e si filtrano senza badare a maiuscole, accenti e spazi', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  song(nass, bea, '01.mp3', { title: 'Prima', artist: 'Élan  Vital', album: 'Onde' });
  song(nass, bea, '02.mp3', { title: 'Seconda', artist: 'élan vital ', album: 'ONDE' });
  song(nass, bea, '03.mp3', { title: '100% mare_', artist: 'Altri', album: 'Onde corte' });
  song(nass, bea, '04.mp3', { title: 'Quarta' });
  assert.equal(await tracks(bea, 'query=elan+prima'), 'Prima');
  assert.equal(await tracks(bea, `query=${encodeURIComponent('ÉLAN')}`), 'Prima, Seconda');
  assert.equal(await tracks(bea, `artist=${encodeURIComponent(' ELAN vital')}`), 'Prima, Seconda');
  assert.equal(await tracks(bea, 'album=onde'), 'Prima, Seconda', 'il nome intero, non un pezzo');
  assert.equal(await tracks(bea, 'album=onde&artist=altri'), '');
  assert.equal(await tracks(bea, 'query=onde&artist=altri'), '100% mare_');
  assert.equal(await tracks(bea, `query=${encodeURIComponent('0% ')}`), '100% mare_', 'i segni di LIKE sono lettere come le altre');
  assert.equal(await tracks(bea, `query=${encodeURIComponent('%')}`), '100% mare_');
  assert.equal(await tracks(bea, 'query=e_'), '100% mare_');
  assert.equal(await tracks(bea, 'artist=&album=&query=&class=&sort='), '100% mare_, Prima, Quarta, Seconda', 'un parametro vuoto vale come assente');
  assert.equal(await tracks(bea, 'artist=nessuno'), '');
});

test('l\'ordine è quello che si aspetta chi legge, e a chi manca qualcosa tocca il primo posto', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const make = (name: string, title: string | null, artist: string | null, album: string | null, track: number | null): string => song(nass, bea, name, { title, artist, album, track });
  make('a.mp3', 'Zefiro', 'Blu', 'Mare', 10);
  make('b.mp3', 'Èlite', 'Blu', 'Mare', 2);
  make('c.mp3', 'Edera', 'Ambra', 'Terra 10', 1);
  make('d.mp3', 'Erba', 'Ambra', 'Terra 2', 1);
  make('Brano 10.mp3', null, null, null, null);
  make('brano 2.mp3', null, null, 'Mare', null);
  assert.equal(await tracks(bea), 'brano 2.mp3, Brano 10.mp3, Edera, Èlite, Erba, Zefiro');
  assert.equal(await tracks(bea, 'sort=artist'), 'Brano 10.mp3, brano 2.mp3, Erba, Edera, Èlite, Zefiro');
  assert.equal(await tracks(bea, 'sort=album'), 'Brano 10.mp3, brano 2.mp3, Èlite, Zefiro, Erba, Edera');
  assert.equal(await tracks(bea, 'sort=recent'), 'brano 2.mp3, Brano 10.mp3, Erba, Edera, Èlite, Zefiro');
  // Ciò che manca resta null: nessun nome inventato.
  const [first] = (await bea.get('/music/tracks?sort=artist&limit=1')).body.items;
  assert.deepEqual([first.media.title, first.media.artist, first.media.album, first.media.track], [null, null, null, null]);
});

test('un album su più dischi va in ordine di disco, e chi non dice il disco sta nel primo', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const make = (title: string, disc: number | null, track: number | null, cover = false): string => song(nass, bea, `${title}.mp3`, { title, artist: 'Blu', album: 'Dal vivo', disc, track, cover });
  make('Bis', 2, 1, true);
  make('Finale', 10, 1);
  make('Coda', 2, 99_999);
  make('Inizio', 1, 1);
  const cover = make('Strada', null, 2, true);
  make('Senza numero', 2, null);
  for (const query of ['sort=album', 'sort=artist', 'sort=album&album=dal+vivo', 'sort=artist&artist=blu']) assert.equal(await tracks(bea, query), 'Inizio, Strada, Senza numero, Bis, Coda, Finale', query);
  assert.deepEqual((await albums(bea)).map((album) => [album.track_count, album.cover_file_id]), [[6, cover]], 'la copertina è del primo brano che ne ha una');
  assert.equal((await artists(bea))[0]!.cover_file_id, cover);
  const last = song(nass, bea, 'Ultimo.mp3', { artist: 'Zeno', album: 'Opera completa', disc: 99, track: 99_999, cover: true });
  assert.deepEqual([(await albums(bea)).find((album) => album.artist === 'Zeno')!.cover_file_id, (await artists(bea))[1]!.cover_file_id], [last, last]);
});

test('a caso si pesca fra tutti i brani, e lo stesso seme dà lo stesso ordine su ogni pagina', async (t) => {
  const nass = await startNass(t);
  const [bea, ciro] = [nass.user('bea'), nass.user('ciro')];
  const shared = nass.klass('files', 'Musica', { [bea.id]: 'vaoo', [ciro.id]: 'v---' });
  const ids = Array.from({ length: 60 }, (_, i) => song(nass, bea, `${String(i).padStart(2, '0')}.mp3`, { classes: i % 2 ? [shared] : [], artist: i % 3 ? 'Blu' : 'Ambra' }));
  const read = async (client: Client, query: string, limit = 200): Promise<string[]> => (await readAll(client, `/music/tracks?sort=random${query}`, limit)).map((file) => file.id);
  const seeds = [1, 7, 1_234_567, 2 ** 30, 2 ** 31 - 2, 2 ** 31 - 1];
  const orders = await Promise.all(seeds.map((seed) => read(bea, `&seed=${seed}`)));
  for (const [i, order] of orders.entries()) {
    assert.deepEqual([...order].sort(), [...ids].sort(), 'tutti, una volta sola');
    for (const limit of [1, 7, 59]) assert.deepEqual(await read(bea, `&seed=${seeds[i]}`, limit), order, `${limit} alla volta`);
    // I primi dieci non sono sempre gli stessi, né quelli che l'elenco ha già mostrato.
    assert.ok(order.slice(0, 10).some((id) => ids.indexOf(id) >= 20), `seme ${seeds[i]}`);
    // Circa una volta su due un brano viene dopo uno arrivato prima di lui: se succede quasi sempre, è l'ordine di arrivo.
    const inOrder = order.filter((id, at) => at > 0 && ids.indexOf(id) > ids.indexOf(order[at - 1]!)).length;
    assert.ok(inOrder > 12 && inOrder < 47, `seme ${seeds[i]}: ${inOrder} coppie in ordine su 59`);
  }
  assert.equal(new Set(orders.map(String)).size >= 4, true, 'semi diversi, ordini diversi');
  assert.deepEqual(await read(bea, ''), orders[0], 'senza seme vale 1');
  // Valgono i soliti filtri e i soliti permessi, e chi vede di meno trova gli stessi brani nello stesso ordine.
  const some = orders[2]!.filter((id) => ids.indexOf(id) % 2);
  assert.deepEqual(await read(ciro, '&seed=1234567', 4), some);
  assert.deepEqual(await read(bea, `&seed=1234567&class=${shared}`, 4), some);
  assert.deepEqual(await read(bea, '&seed=1234567&artist=ambra', 4), orders[2]!.filter((id) => ids.indexOf(id) % 3 === 0));
  assert.equal((await read(bea, '&query=1', 3)).length, 15);
  // Un seme diverso è un altro elenco: il cursore non vale.
  const { next_cursor } = (await bea.get('/music/tracks?sort=random&seed=7&limit=5')).body;
  assert.equal((await bea.get(`/music/tracks?sort=random&seed=9&cursor=${next_cursor}`)).status, 422);
});

test('pagina per pagina arrivano tutti, una volta sola e nello stesso ordine', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const long = 'Lunghissimo '.repeat(16);
  for (let i = 0; i < 24; i++) {
    song(nass, bea, i % 5 ? `${i}.mp3` : `${long}${'🎧'.repeat(i)}.mp3`, {
      title: i % 5 ? (i % 2 ? 'Uguale' : `${long}${i % 4}`) : null, artist: i % 3 ? null : `${long}"\\${i % 2}`, album: i % 4 ? `${long}è` : null, track: i % 6 ? i % 7 : null,
    });
  }
  for (const sort of ['title', 'artist', 'album', 'recent']) {
    const whole = (await bea.get(`/music/tracks?sort=${sort}`)).body.items.map((file: FileJson) => file.id);
    assert.equal(whole.length, 24);
    for (const limit of [1, 5, 23, 24]) {
      const paged = (await readAll(bea, `/music/tracks?sort=${sort}`, limit)).map((file) => file.id);
      assert.deepEqual(paged, whole, `sort=${sort} limit=${limit}`);
    }
  }
});

test('un cursore vale solo per la richiesta da cui è nato, e se l\'ultimo brano sparisce non se ne salta nessuno', async (t) => {
  const nass = await startNass(t);
  const [bea, ciro] = [nass.user('bea'), nass.user('ciro')];
  const long = 'Lunghissimo '.repeat(20);
  const ids = Array.from({ length: 6 }, (_, i) => song(nass, bea, `${i}.mp3`, { title: `${long}${i}` }));
  const page = (await bea.get('/music/tracks?limit=3')).body;
  assert.deepEqual(page.items.map((file: FileJson) => file.id), ids.slice(0, 3));
  for (const [client, query] of [[ciro, 'limit=3'], [bea, 'sort=artist'], [bea, 'query=lunghissimo'], [bea, 'artist=x']] as const) {
    const refused = await client.get(`/music/tracks?${query}&cursor=${page.next_cursor}`);
    assert.deepEqual([refused.status, refused.body.error.code, Object.keys(refused.body.error.details.fields)], [422, 'validation', ['cursor']]);
  }
  assert.equal((await bea.get(`/music/tracks?cursor=${page.next_cursor.slice(0, -2)}AA`)).status, 422);

  // Il titolo non sta nel cursore: se il brano cambia nome o sparisce, si rilegge qualcuno in più.
  await bea.ok(204, 'DELETE', `/files/${ids[2]}`);
  const next = (await bea.get(`/music/tracks?limit=200&cursor=${page.next_cursor}`)).body.items.map((file: FileJson) => file.id);
  for (const id of ids.slice(3)) assert.ok(next.includes(id));
  assert.equal(new Set(next).size, next.length);
});

test('se il brano a cui si era arrivati cambia titolo tra una pagina e l\'altra, quelli in mezzo arrivano lo stesso', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  // Un titolo così lungo non sta intero nel cursore: per riprendere si rilegge quello del brano, che intanto può essere un altro.
  for (const title of [`Brano ${'lungo '.repeat(30)}`, 'Canto', 'Danza', 'Eco']) song(nass, bea, `${title.trim()}.mp3`, { title: title.trim() });
  const first = (await bea.get('/music/tracks?limit=1')).body;
  assert.equal(first.items[0].media.title.slice(0, 11), 'Brano lungo');
  await bea.ok(200, 'PATCH', `/files/${first.items[0].id}`, { name: 'Zeta.mp3' });
  nass.ctx.db.run("UPDATE files SET media = json_set(media, '$.title', 'Zeta') WHERE id = ?", first.items[0].id);
  const rest = (await bea.get(`/music/tracks?cursor=${first.next_cursor}`)).body;
  assert.equal(names(rest.items), 'Canto, Danza, Eco, Zeta');
});

test('parametri sbagliati: 422 con il nome del campo', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  for (const [query, field] of [['limit=0', 'limit'], ['limit=201', 'limit'], ['limit=dieci', 'limit'], ['sort=genere', 'sort'], ['sort=random&seed=0', 'seed'], ['sort=random&seed=2147483648', 'seed'], ['sort=random&seed=a', 'seed'], ['class=casa', 'class'], [`query=${'x'.repeat(501)}`, 'query'], ['cursor=boh', 'cursor']]) {
    const { status, body } = await bea.get(`/music/tracks?${query}`);
    assert.deepEqual([status, Object.keys(body.error.details.fields)], [422, [field]], query);
  }
});

test('gli album raccolgono i brani scritti in modi un po\' diversi, senza inventare nomi', async (t) => {
  const nass = await startNass(t);
  const [bea, ciro] = [nass.user('bea'), nass.user('ciro')];
  const casa = nass.klass('files', 'Casa', { [bea.id]: 'vaoo', [ciro.id]: 'v---' });
  const terza = song(nass, bea, '3.mp3', { classes: [casa], album: 'Onde', artist: 'Élan', track: 3, year: 2020, duration: 100, cover: true });
  const seconda = song(nass, bea, '2.mp3', { classes: [casa], album: 'ONDE ', artist: 'elan', track: 2, year: 2024, duration: 50.5, cover: true });
  song(nass, bea, '1.mp3', { classes: [casa], album: 'Onde', artist: 'Élan', track: 1, duration: null });
  song(nass, bea, '4.mp3', { album: 'Onde', artist: 'Élan', track: 1, year: 2030, duration: 1000, cover: true });
  song(nass, bea, '5.mp3', { classes: [casa], album: 'Onde', artist: 'Altri', track: 1, duration: 7 });
  song(nass, bea, '6.mp3', { classes: [casa], album: 'Onde', artist: null, track: 1, duration: 8 });
  song(nass, bea, '7.mp3', { classes: [casa], album: null, artist: 'Élan', duration: 9 });
  song(nass, bea, '8.mp3', { classes: [casa], album: '  ', artist: 'Élan', duration: 9 });
  assert.deepEqual(await albums(ciro), [
    { album: 'Onde', artist: null, year: null, track_count: 1, duration: 8, cover_file_id: null },
    { album: 'Onde', artist: 'Altri', year: null, track_count: 1, duration: 7, cover_file_id: null },
    { album: 'Onde', artist: 'Élan', year: 2024, track_count: 3, duration: 150.5, cover_file_id: seconda },
  ]);
  const [mine] = (await albums(bea)).filter((album) => album.artist === 'Élan');
  assert.deepEqual([mine!.track_count, mine!.duration, mine!.year], [4, 1150.5, 2030], 'Bea conta anche il suo brano privato');
  assert.notEqual(mine!.cover_file_id, seconda);

  assert.deepEqual(await artists(ciro), [
    { artist: 'Altri', track_count: 1, album_count: 1, cover_file_id: null },
    { artist: 'Élan', track_count: 5, album_count: 1, cover_file_id: seconda },
  ]);
  // Senza la seconda, la copertina è quella della terza.
  await bea.ok(204, 'DELETE', `/files/${seconda}`);
  assert.equal((await albums(ciro)).find((album) => album.artist === 'Élan')!.cover_file_id, terza);
});

test('tutto segue i cambiamenti: classi, permessi, cestino, nome, etichette', async (t) => {
  const nass = await startNass(t);
  const [ada, bea, ciro] = [nass.user('ada', { role: 'admin' }), nass.user('bea'), nass.user('ciro')];
  const casa = nass.klass('files', 'Casa', { [bea.id]: 'vaoo', [ciro.id]: 'v---' });
  const altra = nass.klass('files', 'Altra', { [bea.id]: 'vaoo' });
  const id = song(nass, bea, 'Alba.mp3', { classes: [casa], artist: 'Uno', album: 'Primo' });
  song(nass, bea, 'Bosco.mp3', { classes: [casa], artist: 'Uno', album: 'Primo' });
  const see = async (client: Client): Promise<string> => `${await tracks(client)} | ${(await albums(client)).map((a) => `${a.album} ${a.track_count}`)} | ${(await artists(client)).map((a) => `${a.artist} ${a.track_count}`)}`;
  assert.equal(await see(ciro), 'Alba.mp3, Bosco.mp3 | Primo 2 | Uno 2');

  await ada.ok(200, 'PATCH', `/files/${id}`, { class_ids: [altra] });
  assert.equal(await see(ciro), 'Bosco.mp3 | Primo 1 | Uno 1');
  await ada.ok(200, 'PATCH', `/files/${id}`, { class_ids: [altra, casa] });
  assert.equal(await see(ciro), 'Alba.mp3, Bosco.mp3 | Primo 2 | Uno 2');
  await bea.ok(200, 'PATCH', `/files/${id}`, { name: 'Zona.mp3' });
  assert.equal(await see(ciro), 'Bosco.mp3, Zona.mp3 | Primo 2 | Uno 2');

  await bea.ok(204, 'DELETE', `/files/${id}`);
  for (const client of [ada, bea, ciro]) assert.equal(await see(client), 'Bosco.mp3 | Primo 1 | Uno 1');
  await bea.ok(200, 'POST', `/files/${id}/restore`);
  assert.equal(await see(ciro), 'Bosco.mp3, Zona.mp3 | Primo 2 | Uno 2');

  // Il server ha finito di leggere le etichette del file.
  nass.ctx.db.run("UPDATE files SET media = json_set(media, '$.title', 'Aurora', '$.artist', 'Due', '$.album', 'Secondo') WHERE id = ?", id);
  assert.equal(await see(ciro), 'Aurora, Bosco.mp3 | Primo 1,Secondo 1 | Due 1,Uno 1');

  await ada.ok(200, 'PUT', `/admin/users/${ciro.id}/grants`, { grants: [{ class_id: casa, view: false }] });
  assert.equal(await see(ciro), ' |  | ');
  await ada.ok(200, 'PATCH', `/admin/users/${ciro.id}`, { role: 'admin' });
  assert.equal(await see(ciro), 'Aurora, Bosco.mp3 | Primo 1,Secondo 1 | Due 1,Uno 1');
  await ada.ok(200, 'PATCH', `/admin/users/${ciro.id}`, { role: 'member', can: { music: false } });
  assert.equal((await ciro.get('/music/tracks')).status, 403);
});

test('dopo aver cancellato tutto l\'archivio la musica riparte da zero', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  song(nass, bea, 'Prima.mp3', { artist: 'Uno', album: 'Primo' });
  assert.equal(await tracks(bea), 'Prima.mp3');
  nass.ctx.db.tx(() => eraseServer(nass.ctx));
  // I trigger dell'indice stanno in un database temporaneo: non devono disturbare chi compatta quello vero.
  nass.ctx.db.raw.exec('VACUUM');
  const nuova = nass.user('nuova');
  assert.equal(await tracks(nuova), '');
  assert.deepEqual([await albums(nuova), await artists(nuova)], [[], []]);
  song(nass, nuova, 'Dopo.mp3', { artist: 'Due' });
  assert.equal(await tracks(nuova), 'Dopo.mp3');
});
