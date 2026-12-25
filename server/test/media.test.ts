import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { FileJson } from '../src/files/model.ts';
import { resumeMedia } from '../src/media/queue.ts';
import { startNass, type Client } from './help.ts';
import { analysed, cached, NO_FFMPEG, NO_HEIC, NO_TILES, NO_VIPS, pixels, quarters, Samples, sizeOf, turned, withExif } from './media-help.ts';
import { open, refused, send, until } from './upload-help.ts';

// Analisi e miniature con ffmpeg vero. I programmi che qui non ci sono si provano in media-programmi.test.ts, la conversione dei brani in media-audio.test.ts.

const skip = NO_FFMPEG;
let samples: Samples;
let photo: Buffer;
before(() => {
  if (skip) return;
  samples = new Samples();
  photo = samples.photo('foto.jpg', 1600, 1000, '-q:v', '2');
});
after(() => samples?.remove());

async function thumbnail(client: Client, id: string, size = 'small'): Promise<Buffer> {
  const response = await client.fetch(`/files/${id}/thumbnail?size=${size}`);
  assert.equal(response.status, 200, `${size}: ${response.status}`);
  assert.equal(response.headers.get('content-type'), 'image/jpeg');
  return Buffer.from(await response.arrayBuffer());
}
const noThumbnail = async (client: Client, id: string): Promise<void> => {
  for (const size of ['small', 'large']) refused(await client.get(`/files/${id}/thumbnail?size=${size}`), 404, 'not_found');
};

test('una foto: misure, data e miniatura arrivano insieme, e i telefoni vengono avvisati', { skip }, async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  assert.deepEqual((await bea.get('/bootstrap')).body.server.features, { thumbnails: true, media: true, transcode: true });
  const live = await bea.live();
  await live.drain();
  const file = await bea.upload('mare.jpg', withExif(photo, 1, '2024:07:14 18:30:05', '+09:00'));
  assert.deepEqual([file.media, file.has_thumbnail], [null, false], 'la risposta al caricamento non aspetta');
  const seen = await analysed(nass, bea, file.id);
  assert.deepEqual(seen.media, {
    duration: null, title: null, artist: null, album: null, track: null, disc: null, year: null, genre: null, width: 1600, height: 1000, taken_at: Date.UTC(2024, 6, 14, 9, 30, 5), has_cover: false,
  });
  assert.deepEqual([seen.has_thumbnail, seen.rev, seen.updated_at], [true, 1, file.updated_at]);
  assert.deepEqual((await live.drain(200)).map(({ topics, origin }) => [topics, origin]), [[['files'], bea.session], [['files'], null]], 'il secondo lo sente anche chi ha caricato');
  live.close();

  assert.deepEqual(sizeOf(await thumbnail(bea, file.id)), [320, 200]);
  assert.equal(quarters(pixels(await thumbnail(bea, file.id))), 'rosso verde blu giallo');
  assert.deepEqual(sizeOf(await thumbnail(bea, file.id, 'large')), [1280, 800]);
  refused(await bea.get(`/files/${file.id}/thumbnail?size=enorme`), 422, 'validation');

  const first = await bea.fetch(`/files/${file.id}/thumbnail`);
  assert.equal(first.headers.get('etag'), `"${file.id}-1"`);
  assert.equal(first.headers.get('content-disposition'), null);
  await first.arrayBuffer();
  assert.equal((await bea.fetch(`/files/${file.id}/thumbnail`, { headers: { 'If-None-Match': `"${file.id}-1"` } })).status, 304);
});

test('le foto si vedono dritte, in tutti gli otto versi di EXIF', { skip }, async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const expected = [
    'rosso verde blu giallo', 'verde rosso giallo blu', 'giallo blu verde rosso', 'blu giallo rosso verde',
    'rosso blu verde giallo', 'blu rosso giallo verde', 'giallo verde blu rosso', 'verde giallo rosso blu',
  ];
  const uploaded = await Promise.all(expected.map((_, i) => bea.upload(`verso ${i + 1}.jpg`, withExif(photo, i + 1))));
  for (const [i, colors] of expected.entries()) {
    const file = await analysed(nass, bea, uploaded[i]!.id);
    const isTurned = i >= 4;
    assert.deepEqual([file.media!.width, file.media!.height], isTurned ? [1000, 1600] : [1600, 1000]);
    const seen = pixels(await thumbnail(bea, file.id));
    assert.equal(`${quarters(seen)} ${seen.width}x${seen.height}`, `${colors} ${isTurned ? '200x320' : '320x200'}`, `verso ${i + 1}`);
  }
});

test('la trasparenza diventa bianca', { skip }, async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const box = 'color=c=red@0.0:s=400x300,format=rgba[a];color=c=blue:s=100x100,format=rgba[b];[a][b]overlay=100:100:format=rgb,format=rgba';
  const files = {
    'logo.png': samples.make('logo.png', '-f', 'lavfi', '-i', box, '-frames:v', '1'),
    'logo16.png': samples.make('logo16.png', '-i', 'logo.png', '-pix_fmt', 'rgba64be'),
    'logo.gif': samples.make('logo.gif', '-i', 'logo.png', '-filter_complex', 'split[a][b];[a]palettegen=reserve_transparent=1[p];[b][p]paletteuse', '-frames:v', '1'),
  };
  for (const [name, bytes] of Object.entries(files)) {
    const file = await analysed(nass, bea, (await bea.upload(name, bytes)).id);
    const seen = pixels(await thumbnail(bea, file.id));
    assert.deepEqual([seen.at(0.02, 0.02), seen.at(0.35, 0.5), seen.at(0.9, 0.9)], ['bianco', 'blu', 'bianco'], name);
  }
});

test('forme estreme: né ingrandite né ridotte a niente', { skip }, async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  for (const [shape, expected] of [['8000x3', [320, 1]], ['3x9000', [1, 320]], ['1x1', [1, 1]], ['300x200', [300, 200]]] as const) {
    const bytes = samples.make(`${shape}.png`, '-f', 'lavfi', '-i', `color=c=red:s=${shape},format=yuv444p`, '-frames:v', '1');
    const file = await analysed(nass, bea, (await bea.upload(`${shape}.png`, bytes)).id);
    assert.deepEqual(sizeOf(await thumbnail(bea, file.id)), expected, shape);
  }
});

test('una foto di iPhone è divisa in tessere: la miniatura è intera e dritta', { skip: skip || (NO_VIPS && NO_TILES) }, async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const file = await analysed(nass, bea, (await bea.upload('IMG_0001.HEIC', readFileSync(join(import.meta.dirname, 'media-verticale.heic')))).id);
  assert.deepEqual([file.mime, file.media!.width, file.media!.height, file.has_thumbnail], ['image/heic', 1000, 1600, true]);
  const seen = pixels(await thumbnail(bea, file.id));
  assert.equal(`${quarters(seen)} ${seen.width}x${seen.height}`, 'blu rosso giallo verde 200x320');
  assert.deepEqual(sizeOf(await thumbnail(bea, file.id, 'large')), [800, 1280]);
});

test('una HEIC piccola, senza tessere, si legge anche con ffmpeg 7', { skip: skip || (NO_VIPS && NO_HEIC) }, async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const file = await analysed(nass, bea, (await bea.upload('adesivo.heic', readFileSync(join(import.meta.dirname, 'media-piccola.heic')))).id);
  assert.deepEqual([file.media!.width, file.media!.height], [250, 400]);
  const seen = pixels(await thumbnail(bea, file.id));
  assert.equal(`${quarters(seen)} ${seen.width}x${seen.height}`, 'blu rosso giallo verde 200x320');
});

test('brani: etichette, durata e copertina', { skip }, async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const tags = Object.entries({ title: 'Il titolo', artist: 'Lei', album: 'Il disco', track: '3/12', disc: '2/3', date: '2024-05-01', genre: 'Jazz' }).flatMap(([key, value]) => ['-metadata', `${key}=${value}`]);
  const sound = ['-f', 'lavfi', '-i', 'sine=440:d=2:r=48000'];
  const cover = ['-i', 'foto.jpg', '-map', '0', '-map', '1', '-c:v', 'copy', '-disposition:v', 'attached_pic'];
  const songs: [string, string[]][] = [
    ['brano.m4a', cover], ['brano.mp3', cover], ['brano.flac', cover], ['brano.wav', []], ['brano.opus', ['-ac', '2', '-c:a', 'libopus']], ['brano.wma', []],
  ];
  for (const [name, args] of songs) {
    const file = await analysed(nass, bea, (await bea.upload(name, samples.make(name, ...sound, ...args, ...tags))).id);
    const { duration, ...media } = file.media!;
    assert.ok(Math.abs(duration! - 2) < 0.2, `${name}: ${duration}`);
    const hasCover = args.includes('copy');
    // In un WAV il numero del disco non ha un posto dove stare.
    const expected = { title: 'Il titolo', artist: 'Lei', album: 'Il disco', track: 3, disc: name.endsWith('wav') ? null : 2, year: 2024, genre: 'Jazz' };
    assert.deepEqual(media, { ...expected, width: null, height: null, taken_at: null, has_cover: hasCover }, name);
    assert.deepEqual([file.kind, file.has_thumbnail], ['audio', hasCover], name);
    if (hasCover) assert.deepEqual(sizeOf(await thumbnail(bea, file.id)), [320, 200], name);
    else await noThumbnail(bea, file.id);
  }
  assert.equal((await bea.get('/files?query=il%20disco%20lei')).body.items.length, songs.length, 'si cercano anche per album e artista');
});

test('etichette scritte male', { skip }, async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const title = `  riga uno\n\triga\u202e due ${'lungo '.repeat(200)}`;
  const bytes = samples.make('strano.flac', '-f', 'lavfi', '-i', 'sine=d=1', '-metadata', `title=${title}`, '-metadata', 'artist=   ', '-metadata', 'track=boh', '-metadata', 'disc=0', '-metadata', 'date=0000');
  const { media } = await analysed(nass, bea, (await bea.upload('strano.flac', bytes)).id);
  assert.match(media!.title!, /^riga uno riga due lungo/);
  assert.ok(media!.title!.length <= 300);
  assert.deepEqual([media!.artist, media!.track, media!.disc, media!.year], [null, null, null, null]);
});

test('video: durata, data, e il verso in cui si guarda', { skip }, async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  samples.make('film.mp4', '-f', 'lavfi', '-i', 'color=c=black:s=640x360:d=1:r=10', '-f', 'lavfi', '-i', 'color=c=red:s=640x360:d=3:r=10', '-filter_complex', '[0][1]concat=n=2[v]', '-map', '[v]',
    '-c:v', 'mpeg4', '-g', '5', '-metadata', 'creation_time=2023-08-09T10:11:12Z');
  const cases: [string, string[], number, number, [number, number]][] = [
    ['film.mp4', [], 640, 360, [320, 180]],
    ['verticale.mp4', [...turned('film.mp4'), '-metadata', 'creation_time=2023-08-09T10:11:12Z'], 360, 640, [180, 320]],
    ['cassetta.mp4', ['-i', 'film.mp4', '-c', 'copy', '-aspect', '4:3', '-metadata', 'creation_time=2023-08-09T10:11:12Z'], 480, 360, [320, 240]],
  ];
  for (const [name, args, width, height, small] of cases) {
    const bytes = args.length ? samples.make(name, ...args) : readFileSync(samples.path(name));
    const file = await analysed(nass, bea, (await bea.upload(name, bytes)).id);
    assert.ok(Math.abs(file.media!.duration! - 4) < 0.2);
    assert.deepEqual([file.kind, file.media!.width, file.media!.height, file.media!.taken_at], ['video', width, height, Date.UTC(2023, 7, 9, 10, 11, 12)], name);
    assert.deepEqual(sizeOf(await thumbnail(bea, file.id)), small, name);
  }
});

// ---------------------------------------------------------------- File ostili

test('una playlist travestita non fa uscire il file di un altro', { skip }, async (t) => {
  const nass = await startNass(t);
  const [bea, luca] = [nass.user('bea'), nass.user('luca')];
  const mine = nass.klass('files', 'Mie', { [bea.id]: 'vaoo' }, { scope: 'personal' });
  const secret = await bea.upload('segreto.m4a', samples.make('segreto.m4a', '-f', 'lavfi', '-i', 'sine=d=2'), { class_ids: [mine] });
  const picture = await bea.upload('segreto.jpg', photo, { class_ids: [mine] });
  const where = (id: string): string => nass.ctx.store.object(nass.ctx.db.get<{ object: string }>('SELECT object FROM files WHERE id = ?', id)!.object);
  refused(await luca.get(`/files/${secret.id}/content`), 404, 'not_found');

  const traps = [where(secret.id), where(picture.id)].flatMap((path) => [
    `ffconcat version 1.0\nfile ${path}\nduration 2\n`,
    `ffconcat version 1.0\nfile ${path.split('/').at(-1)}\n`,
    `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nfile://${path}\n#EXT-X-ENDLIST\n`,
    `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\n${path}\n#EXT-X-ENDLIST\n`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><image href="file://${path}" width="100" height="100"/></svg>`,
    `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static"><Period><AdaptationSet><Representation id="1"><BaseURL>${path}</BaseURL></Representation></AdaptationSet></Period></MPD>`,
  ]);
  const sent = await Promise.all(traps.flatMap((text) => ['canzone.ogg', 'foto.jpg', 'foto.heic', 'film.mp4', 'canzone.mp3'].map(async (name) => ({ name, text, id: (await luca.upload(name, text)).id }))));
  for (const { name, text, id } of sent) {
    const file = await analysed(nass, luca, id);
    assert.deepEqual([file.media, file.has_thumbnail], [null, false], `${name}: ${text}`);
    await noThumbnail(luca, id);
    if (name.endsWith('ogg')) refused(await luca.get(`/files/${id}/content?playable=1`), 415, 'transcode_unavailable');
  }
  assert.deepEqual(cached(nass, 'audio'), []);
  assert.deepEqual(cached(nass, 'thumbs').filter((name) => !name.includes(picture.id)), []);
});

test('immagini che dichiarano miliardi di punti: rifiutate senza nemmeno aprirle', { skip }, async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const bomb = Buffer.from(samples.make('piccola.png', '-f', 'lavfi', '-i', 'color=c=red:s=16x16', '-frames:v', '1'));
  bomb.writeUInt32BE(60_000, 16);
  bomb.writeUInt32BE(60_000, 20);
  const started = Date.now();
  const file = await analysed(nass, bea, (await bea.upload('bomba.png', bomb)).id);
  assert.deepEqual([file.media!.width, file.media!.height, file.has_thumbnail], [60_000, 60_000, false]);
  await noThumbnail(bea, file.id);
  assert.ok(Date.now() - started < 1500);
});

test('un file rovinato non si riprova a ogni richiesta', { skip }, async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const broken = Buffer.concat([photo.subarray(0, 700), Buffer.alloc(3000, 0x55)]);
  const file = await analysed(nass, bea, (await bea.upload('rovinata.jpg', broken)).id);
  assert.equal(nass.ctx.db.get<{ media_state: string }>('SELECT media_state FROM files WHERE id = ?', file.id)!.media_state, 'done');
  const started = Date.now();
  for (let i = 0; i < 40 && !file.has_thumbnail; i++) await noThumbnail(bea, file.id);
  assert.ok(Date.now() - started < 1500);
});

// ---------------------------------------------------------------- La vita di una miniatura

test('sostituire un file cambia la miniatura; eliminarlo la fa sparire dal disco', { skip }, async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const doc = nass.klass('files', 'Foto', { [bea.id]: 'vaoo' });
  const file = await analysed(nass, bea, (await bea.upload('foto.jpg', photo, { class_ids: [doc] })).id);
  await thumbnail(bea, file.id, 'large');
  const turned = await bea.upload('ignorato', withExif(photo, 6), { replace_file_id: file.id, base_rev: 1 });
  assert.deepEqual([turned.id, turned.rev, turned.media, turned.has_thumbnail], [file.id, 2, null, false]);
  const now = await analysed(nass, bea, file.id);
  assert.deepEqual([now.media!.width, now.media!.height, now.has_thumbnail], [1000, 1600, true]);
  assert.deepEqual(sizeOf(await thumbnail(bea, file.id)), [200, 320]);
  const response = await bea.fetch(`/files/${file.id}/thumbnail`, { headers: { 'If-None-Match': `"${file.id}-1"` } });
  assert.deepEqual([response.status, response.headers.get('etag')], [200, `"${file.id}-2"`]);
  await response.arrayBuffer();
  await until('le miniature di prima spariscono', () => cached(nass, 'thumbs').every((name) => !name.includes(`${file.id}-1-`)));

  // La versione di prima, nel cestino, ha ancora la sua.
  const [version] = (await bea.get('/trash')).body.items as FileJson[];
  assert.equal(version!.has_thumbnail, true);
  assert.deepEqual(sizeOf(await thumbnail(bea, version!.id)), [320, 200]);

  await bea.ok(204, 'DELETE', `/files/${file.id}`);
  assert.deepEqual(sizeOf(await thumbnail(bea, file.id)), [200, 320], 'nel cestino si vede ancora');
  await bea.ok(204, 'DELETE', `/trash/${file.id}`);
  await until('le miniature spariscono', () => cached(nass, 'thumbs').every((name) => !name.includes(file.id)));
  await noThumbnail(bea, file.id);
});

test('chi non vede il file non vede la miniatura, nemmeno se ne conosce l\'ETag', { skip }, async (t) => {
  const nass = await startNass(t);
  const [bea, ciro] = [nass.user('bea'), nass.user('ciro')];
  const doc = nass.klass('files', 'Foto', { [bea.id]: 'vaoo', [ciro.id]: 'v---' });
  const file = await analysed(nass, bea, (await bea.upload('foto.jpg', photo, { class_ids: [doc] })).id);
  const headers = { 'If-None-Match': `"${file.id}-1"` };
  assert.equal((await ciro.fetch(`/files/${file.id}/thumbnail`, { headers })).status, 304);
  nass.grant(ciro.id, doc, '----');
  const [hidden, never] = [await ciro.fetch(`/files/${file.id}/thumbnail`, { headers }), await ciro.fetch(`/files/${file.id.slice(0, -4)}0000/thumbnail`, { headers })];
  assert.deepEqual([hidden.status, await hidden.json()], [404, await never.json()]);
});

test('ciò che uno spegnimento ha interrotto riparte da solo', { skip }, async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const ids = Array.from({ length: 5 }, (_, i) => nass.file(bea.id, `vecchia ${i}.jpg`, [], { content: withExif(photo, 6) }));
  nass.ctx.db.run("UPDATE files SET media_state = 'pending', media = NULL");
  await resumeMedia(nass.ctx);
  for (const id of ids) assert.equal((await analysed(nass, bea, id)).media!.width, 1000);
});

test('il nome cambia durante l\'analisi: resta quello nuovo, e si cerca con quello', { skip }, async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const doc = nass.klass('files', 'Musica', { [bea.id]: 'vaoo' });
  const file = await bea.upload('vecchio.flac', samples.make('nome.flac', '-f', 'lavfi', '-i', 'sine=d=1', '-metadata', 'title=Canzone'), { class_ids: [doc] });
  await bea.ok(200, 'PATCH', `/files/${file.id}`, { name: 'nuovo.flac' });
  assert.equal((await analysed(nass, bea, file.id)).name, 'nuovo.flac');
  assert.equal((await bea.get('/files?query=nuovo%20canzone')).body.items.length, 1);
  assert.equal((await bea.get('/files?query=vecchio')).body.items.length, 0);
});

test('eliminare un file mentre lo si analizza non lascia nulla nella cache', { skip }, async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  for (let i = 0; i < 6; i++) {
    const { id } = await bea.upload('fuggitiva.jpg', photo);
    await bea.ok(204, 'DELETE', `/files/${id}`);
    await bea.ok(204, 'DELETE', `/trash/${id}`);
  }
  await until('il lavoro finisce', async () => {
    const { id } = await bea.upload('ultima.txt', 'x');
    return cached(nass, 'thumbs').length === 0 && cached(nass, 'work').length === 0 && id;
  });
  assert.equal(nass.ctx.db.get<{ n: number }>("SELECT count(*) AS n FROM files WHERE media_state = 'pending'")!.n, 0);
});

test('spegnere il server durante un\'analisi non lascia processi né righe a metà', { skip }, async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  for (let i = 0; i < 4; i++) await bea.upload(`${i}.jpg`, photo);
  const { id } = (await open(bea, 3)).body;
  await send(bea, id, 0, Buffer.from('abc'));
  await nass.app.close();
  nass.app.close = async () => {};
  assert.deepEqual(cached(nass, 'work'), []);
});
