import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startNass } from './help.ts';
import { installBrowser } from './web-dom.ts';

// Le regole della musica, senza schermate: come si riuniscono album e artisti, in che ordine stanno, che cosa dice un indirizzo. Dove si può, confrontate con ciò che risponde il server.

const request = globalThis.fetch;
installBrowser((path, options) => request(path, options));
const load = (file: string): Promise<any> => import(new URL(`../admin/js/music/${file}.js`, import.meta.url).href);
const [groups, order, names, address, edits, dialogs, menus, { keyring }] = await Promise.all(['groups', 'order', 'names', 'address', 'edits', 'playlist-dialogs', 'menus', '../api'].map(load));

let serial = 0;
/** Un brano come lo dà il server. */
const song = (title: string, artist: string | null, album: string | null, more: any = {}) => ({
  id: `b${String(++serial).padStart(4, '0')}`, name: `${title}.mp3`, has_thumbnail: false, created_at: serial, ...more,
  media: { title, artist, album, year: null, duration: 60, track: null, disc: null, ...more.media },
});
const said = ({ album, artist, track_count: count }: any) => `${album} | ${artist ?? 'Artisti vari'} | ${count}`;
const titles = (tracks: any[]) => tracks.map(({ media }) => media.title).join(', ');
const shuffled = <T>(list: T[]): T[] => list.map((item, i) => [(i * 7919) % 104729, item] as const).sort(([a], [b]) => a - b).map(([, item]) => item);

test('gli ospiti stanno nell\'album di chi lo firma, gli omonimi restano divisi, tanti artisti insieme sono una raccolta', async (t) => {
  const nass = await startNass(t);
  const marco = nass.user('marco');
  const klass = nass.klass('files', 'Musica', { [marco.id]: 'vaoo' });
  const add = (count: number, artist: string | null, album: string | null, more = {}) => {
    for (let i = 1; i <= count; i++) nass.file(marco.id, `${artist} ${album} ${i}.mp3`, [klass], { media: { title: `Brano ${i}`, artist, album, track: i, duration: 100, ...more } });
  };
  add(8, 'Mina', 'Studio Uno', { year: 1965 });
  add(2, 'Mina feat. Ornella', 'Studio Uno', { year: 1966 });
  add(1, 'MINA', 'studio  uno');
  add(17, 'Queen', 'Greatest Hits');
  add(19, 'ABBA', 'Greatest Hits');
  for (let i = 1; i <= 29; i++) add(1, `Cantante ${i}`, 'Sanremo 2025');
  for (const artist of ['Alfa', 'Beta', 'Gamma', 'Delta']) add(3, artist, 'Duetti');
  add(1, 'feat. Nessuno', 'Da solo');
  add(2, 'AC/DC', 'Volts');
  add(3, null, 'Nastri');
  add(2, 'Minaccia', null);
  add(1, null, null);

  const read = async (path: string) => (await marco.ok(200, 'GET', path)).items;
  const merged = groups.mergeAlbums(await read('/music/albums'));
  assert.deepEqual(merged.map(said).sort(), [
    'Da solo | feat. Nessuno | 1', 'Duetti | Alfa | 3', 'Duetti | Beta | 3', 'Duetti | Delta | 3', 'Duetti | Gamma | 3', 'Greatest Hits | ABBA | 19', 'Greatest Hits | Queen | 17', 'Nastri | Artisti vari | 3',
    'Sanremo 2025 | Artisti vari | 29', 'Studio Uno | Mina | 11', 'Volts | AC/DC | 2',
  ].sort());
  const studio = merged.find(({ album }: any) => album === 'Studio Uno');
  assert.deepEqual([studio.year, studio.duration], [1966, 1100], 'l\'anno più recente, la durata di tutti');

  // Con il filtro per classe gli stessi album si ricavano dai brani: devono essere quelli.
  const tracks = await read('/music/tracks?limit=200');
  const about = (album: any) => [groups.albumId(album), said(album), album.year, album.duration].join(' ');
  assert.deepEqual(groups.groups(tracks).map(about).sort(), merged.map(about).sort());
  // E nella pagina di ognuno ci sono i brani che l'elenco promette.
  for (const album of merged) {
    const own = groups.tracksOf(album, await read(`/music/tracks?album=${encodeURIComponent(album.album)}&sort=album&limit=200`));
    assert.equal(own.length, album.track_count, said(album));
    assert.deepEqual(groups.groups(own).length === 1 ? groups.groups(own).map(groups.albumId) : [groups.albumId(album)], [groups.albumId(album)]);
  }

  const artists = groups.mergeArtists(await read('/music/artists'), merged);
  const known = ({ artist, album_count: albums, track_count: count }: any) => `${artist} ${albums} ${count}`;
  assert.deepEqual(artists.map(known), groups.artistsIn(tracks).map(known));
  assert.deepEqual(artists.filter(({ artist }: any) => /^(mina|feat|ac)/i.test(artist)).map(known), ['AC/DC 1 2', 'feat. Nessuno 1 1', 'Mina 1 11', 'Minaccia 0 2']);
});

test('dello stesso titolo conta il brano da cui si arriva, poi l\'artista, poi quanti sono', () => {
  const collection = ['Uno', 'Due', 'Tre', 'Quattro'].map((artist) => song(`di ${artist}`, artist, 'Estate'));
  const solo = [song('primo', 'Vasco', 'estate'), song('secondo', 'Vasco', 'Estate'), song('terzo', 'Vasco feat. Uno', 'Estate')];
  const own = (album: any, among: any[], from?: string) => titles(groups.tracksOf({ track_count: 0, artist: null, ...album }, among, from));
  assert.equal(own({ album: 'ESTATE', artist: 'vasco' }, [...collection, ...solo]), 'primo, secondo, terzo');
  assert.equal(own({ album: 'Estate', artist: 'Vasco' }, collection), 'di Uno, di Due, di Tre, di Quattro', 'di quell\'artista non c\'è più nulla: resta ciò che ha lo stesso titolo');
  const [a, b] = [[song('A1', 'Anna', 'Live'), song('A2', 'Anna', 'Live')], [song('B1', 'Bea', 'Live')]];
  assert.equal(own({ album: 'Live' }, [...a, ...b], b[0]!.id), 'B1');
  assert.equal(own({ album: 'Live' }, [...a, ...b], 'eliminato'), 'A1, A2, B1');
  const unsigned = [song('nastro 1', null, 'Live'), song('nastro 2', '  ', 'Live')];
  assert.equal(own({ album: 'Live', track_count: 2 }, [...a, ...unsigned]), 'nastro 1, nastro 2', 'chi non dice l\'artista: il numero li distingue da una raccolta');
  assert.equal(own({ album: 'Live', track_count: 4 }, [...a, ...unsigned]), 'A1, A2, nastro 1, nastro 2');
});

test('«Aggiunti di recente»: gli album degli ultimi brani, una volta sola, nell\'ordine in cui sono arrivati', () => {
  const last = song('solo', 'Pino', 'Mai visto', { has_thumbnail: true, media: { year: 1980 } });
  const all = [song('x', 'Mina', 'Studio Uno'), song('senza album', 'Mina', null), song('y', 'Mina feat. Ornella', 'STUDIO UNO'), song('z', 'Zucchero', 'Live'), last];
  const merged = [{ album: 'Live', artist: 'Vasco', track_count: 12 }, { album: 'live', artist: null, track_count: 40 }, { album: 'Studio Uno', artist: 'Mina', track_count: 11 }];
  assert.deepEqual(groups.albumsOf(all, merged).map(said), ['Studio Uno | Mina | 11', 'live | Artisti vari | 40', 'Mai visto | Pino | 0']);
  assert.deepEqual(groups.albumsOf([last], []), [{ album: 'Mai visto', artist: 'Pino', year: 1980, track_count: 0, duration: 0, cover_file_id: last.id }]);
});

test('la pagina di un artista: gli album dal più recente, chi non dice l\'anno in fondo, poi i brani sciolti', () => {
  const at = (year: number | null, album: string | null, title: string) => song(title, 'Lucio', album, { media: { year } });
  const { albums, loose, tracks } = groups.discography([at(null, 'Provini', 'p'), at(1971, 'Primo', 'a'), at(null, null, 's'), at(1980, 'Terzo', 'c'), at(null, 'Inediti', 'i'), at(1971, 'Primo', 'b')]);
  assert.deepEqual([albums.map(({ album }: any) => album).join(), titles(loose), titles(tracks)], ['Terzo,Primo,Provini,Inediti', 's', 'c, a, b, p, i, s'], 'si ascolta nell\'ordine in cui si legge');
});

test('un elenco già arrivato sta nell\'ordine che gli darebbe il server', async (t) => {
  let clock = Date.UTC(2026, 0, 1);
  const nass = await startNass(t, { now: () => (clock += 1000) });
  const marco = nass.user('marco');
  const klass = nass.klass('files', 'Musica', { [marco.id]: 'vaoo' });
  const words = ['Brano 10', 'brano 9', 'Àlbero', 'albero', 'Zoo', '1999', '99 Luftballons', 'Élan', 'Straße', 'Strasse', 'l\'aria', 'L aria', 'ñu', '東京', 'L’aria', '“Aria”', '…e poi', '(Intro)', 'Perché?', 'Perché no', '007', '7', '7 bis', '0', '123456789', 'ﬁne', 'Brano  2'];
  for (const [i, title] of words.entries()) for (const album of [null, 'Raccolta', 'raccolta 2', 'Raccolta 10']) {
    nass.file(marco.id, `${title} ${i}.mp3`, [klass], { media: { title: i % 4 ? title : null, artist: [null, 'Björk', 'AC/DC', 'björk'][i % 4], album, track: i % 3 ? 20 - i : null, disc: i % 5 ? null : 2 } });
  }
  for (const sort of ['title', 'artist', 'album', 'recent']) {
    const { items } = await marco.ok(200, 'GET', `/music/tracks?sort=${sort}&limit=200`);
    assert.equal(items.length, words.length * 4);
    const said = (list: any[]) => list.map(({ id, name, media }) => `${media.artist} ${media.album} ${media.disc} ${media.track} ${media.title ?? name} ${id}`);
    assert.deepEqual(said(order.ordered(shuffled(items), sort)), said(items), sort);
  }
});

test('cercare tra ciò che si sa già: tutte le parole, in qualunque ordine e campo, senza badare a maiuscole e accenti', () => {
  assert.ok(order.matches('orn mina', 'Studio Uno', 'Mina feat. Ornella', null));
  assert.ok(order.matches('PERCHE', 'Perché no'));
  assert.ok(order.matches('', 'qualunque'));
  assert.ok(!order.matches('mina battisti', 'Mina'));
  const album = (name: string, artist: string | null, year: number | null) => ({ album: name, artist, year });
  const all = [album('Zeta', 'Bea', 2001), album('alfa', null, null), album('Beta', 'àlice', 2020), album('Beta', 'Zoe', 1999)];
  const sorted = (sort: string) => order.orderedAlbums(all, sort).map(({ album: name, artist }: any) => `${name} ${artist}`).join(', ');
  assert.equal(sorted('title'), 'alfa null, Beta àlice, Beta Zoe, Zeta Bea');
  assert.equal(sorted('artist'), 'Beta àlice, alfa null, Zeta Bea, Beta Zoe', 'chi non ha un artista sta sotto «Artisti vari»');
  assert.equal(sorted('year'), 'Beta àlice, Zeta Bea, Beta Zoe, alfa null', 'dal più recente, e in fondo chi non dice l\'anno');
  assert.deepEqual(['Élan', 'àlbero', '99 Posse', '(Untitled)', '  mina', 'Ωmega', '東京'].map(order.initialOf), ['E', 'A', '#', '#', 'M', 'Ω', '東']);
});

test('ogni schermata ha il suo indirizzo, e rileggendolo si torna lì', () => {
  const read = (hash: string) => {
    const [path, query = ''] = hash.slice('#/musica'.length).split('?');
    return address.viewOf(path!.split('/').slice(1).map(decodeURIComponent), new URLSearchParams(query));
  };
  for (const hash of [
    '#/musica', '#/musica/brani', '#/musica/brani?ordine=recenti', '#/musica/brani?classe=abc&ordine=artista', '#/musica/album', '#/musica/album?classe=abc', '#/musica/artisti',
    '#/musica/playlist', '#/musica/playlist/01ab', '#/musica/cerca', names.artistLink('Caffè & 50% / Sosta?'),
    names.albumLink({ album: 'Vol. 1/2 #uno', artist: 'AC/DC' }, '01cd'), names.albumLink({ album: 'Artisti?', artist: null }), names.albumLink({ album: 'Uno', artist: null }, '01cd'),
  ]) {
    assert.equal(address.hrefOf(read(hash)), hash);
  }
  assert.deepEqual([read('#/musica/album/Uno/Mina?brano=01').trackId, read('#/musica/album/Uno').artist, read('#/musica/artista/Mina').place], ['01', null, 'artist']);
  assert.deepEqual([read('#/musica/altrove'), read('#/musica/brani/altro')], [null, null]);
  assert.equal(read('#/musica/brani?ordine=boh').sort, 'title', 'un ordine che non c\'è è quello di sempre');
  assert.equal(names.artistLink('Mina feat. Ornella'), '#/musica/artista/Mina');
});

test('ciò che risponde il server a metà di una fila di modifiche non cancella quelle fatte dopo', () => {
  const entry = (id: string) => ({ id, file: { id } });
  const merge = (local: string, server: string, removed = '') => edits.mergeItems([...local].map(entry), [...server].map(entry), new Set(removed)).map(({ id }: any) => id).join('');
  assert.equal(merge('cba', 'abc'), 'cba', 'l\'ordine è quello di qui');
  assert.equal(merge('cba', 'abXc'), 'cbXa', 'un brano aggiunto da un altro compare al suo posto');
  assert.equal(merge('cb', 'abc', 'a'), 'cb', 'tolto qui, e il server ancora non lo sa');
  assert.equal(merge('cba', 'bc'), 'cb', 'tolto da un altro');
  assert.equal(merge('', 'XY'), 'XY');
  assert.equal(merge('ab', 'abX'), 'abX');
});

test('il nome proposto per una playlist nuova non è mai quello di un\'altra', () => {
  assert.equal(dialogs.freeName('Estate', ['Inverno']), 'Estate');
  assert.equal(dialogs.freeName('Estate', ['ESTATE', 'estate  2', 'Estate 4']), 'Estate 3');
  const keyFor = keyring();
  const first = keyFor({ name: 'a' });
  assert.equal(keyFor({ name: 'a' }), first, 'ripetendo la stessa richiesta il server non la fa due volte');
  assert.notEqual(keyFor({ name: 'b' }), first);
});

test('nei menu un gruppo senza voci non lascia una riga di troppo', () => {
  const [a, b] = [{ label: 'a' }, { label: 'b' }];
  assert.deepEqual(menus.grouped([a, null], [false], [], [b]), [a, '-', b]);
  assert.deepEqual(menus.grouped([null], [b]), [b]);
  assert.deepEqual(menus.grouped([], []), []);
});
