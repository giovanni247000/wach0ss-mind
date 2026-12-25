import { strict as assert } from 'node:assert';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { MediaInfo } from '../src/files/model.ts';
import { createLog } from '../src/core/log.ts';
import { createMedia, resumeMedia } from '../src/media/queue.ts';
import { ONLY_KNOWN, Tools } from '../src/media/tools.ts';
import { startNass, type Client, type Nass } from './help.ts';
import { analysed, cached, fakeJpeg, fakeTools, sizeOf, withExif, type Fakes } from './media-help.ts';
import { refused, until } from './upload-help.ts';

// I programmi esterni che cambiano da un computer all'altro, al loro posto script finti: quali si chiamano, con quali argomenti, e che cosa succede se
// mancano, si rompono o rispondono sciocchezze.

const heic = readFileSync(join(import.meta.dirname, 'media-verticale.heic'));
const photo = withExif(fakeJpeg(4000, 3000), 6, '2024:07:14 18:30:05');
const silent = createLog('silent');

/** Un comando che copia un JPEG di quelle misure nell'ultimo argomento, togliendo ciò che c'è dalla prima `[`. */
function writes(fakes: { dir: string } | string, width: number, height: number, target = '"${last%%\\[*}"'): string {
  const dir = typeof fakes === 'string' ? fakes : fakes.dir;
  const name = join(dir, `${width}x${height}`);
  writeFileSync(name, fakeJpeg(width, height));
  return `for last; do :; done\n/bin/cp '${name}' ${target}`;
}

const stateOf = (nass: Nass, id: string): string => nass.ctx.db.get<{ media_state: string }>('SELECT media_state FROM files WHERE id = ?', id)!.media_state;
async function thumbnail(client: Client, id: string, size = 'small'): Promise<[number, number]> {
  const response = await client.fetch(`/files/${id}/thumbnail?size=${size}`);
  assert.equal(response.status, 200);
  return sizeOf(new Uint8Array(await response.arrayBuffer()));
}
/** Aspetta che l'analisi abbia finito anche con i file che lascia in sospeso. */
async function rest(nass: Nass, client: Client): Promise<void> {
  const { id } = await client.upload('fine.jpg', fakeJpeg(1, 1));
  await until('l\'analisi arriva in fondo', () => nass.ctx.db.get<{ media: string | null }>('SELECT media FROM files WHERE id = ?', id)?.media != null);
}
/** Come un riavvio: i programmi si cercano solo all'accensione. */
async function restart(nass: Nass): Promise<void> {
  await nass.ctx.media.close();
  nass.ctx.media = createMedia(nass.ctx);
  await resumeMedia(nass.ctx);
}

test('senza nessun programma: il server funziona, dice ciò che non sa fare, e recupera quando arrivano', async (t) => {
  const fakes = fakeTools(t, {});
  const nass = await startNass(t);
  const bea = nass.user('bea');
  assert.deepEqual((await bea.get('/bootstrap')).body.server.features, { thumbnails: false, media: false, transcode: false });
  const image = await bea.upload('foto.jpg', photo);
  const pdf = await bea.upload('carta.pdf', '%PDF-1.4\n');
  const song = await bea.upload('canzone.opus', 'OggS');
  const mp3 = await bea.upload('canzone.mp3', 'ID3');
  await until('le misure arrivano lo stesso', async () => (await bea.get(`/files/${image.id}`)).body.media !== null);
  const seen = await bea.ok(200, 'GET', `/files/${image.id}`);
  assert.deepEqual([seen.media.width, seen.media.height, seen.media.taken_at !== null, seen.has_thumbnail], [3000, 4000, true, false]);
  for (const { id } of [image, pdf, song]) refused(await bea.get(`/files/${id}/thumbnail`), 404, 'not_found');
  refused(await bea.get(`/files/${song.id}/content?playable=1`), 415, 'transcode_unavailable');
  assert.equal((await bea.fetch(`/files/${mp3.id}/content?playable=1`)).status, 200, 'ciò che iPhone legge da solo si ascolta');
  assert.deepEqual([image, pdf, song, mp3].map(({ id }) => stateOf(nass, id)), ['pending', 'pending', 'pending', 'pending']);

  await restart(nass);
  await rest(nass, bea);
  assert.deepEqual(stateOf(nass, image.id), 'pending', 'un riavvio senza programmi nuovi non cambia nulla');
  fakes.set('vipsthumbnail', writes(fakes, 240, 320));
  fakes.set('pdftoppm', writes(fakes, 226, 320, '"$last.jpg"'));
  await restart(nass);
  assert.equal((await analysed(nass, bea, image.id)).has_thumbnail, true);
  assert.equal((await analysed(nass, bea, pdf.id)).has_thumbnail, true);
  assert.deepEqual([await thumbnail(bea, image.id), await thumbnail(bea, pdf.id)], [[240, 320], [226, 320]]);
  assert.equal(stateOf(nass, song.id), 'pending');
});

test('vipsthumbnail è il primo a provare: argomenti esatti, e mai il nome scelto da chi carica', async (t) => {
  const fakes = fakeTools(t, {});
  fakes.set('vipsthumbnail', `echo "$VIPS_BLOCK_UNTRUSTED $VIPS_CONCURRENCY" > '${fakes.dir}/ambiente'\n${writes(fakes, 240, 320)}`);
  fakes.set('ffmpeg', 'exit 1');
  fakes.set('nice', 'shift 2; exec "$@"');
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const file = await analysed(nass, bea, (await bea.upload('--help; $(rm -rf x) [Q=1] %s.jpg', photo)).id);
  assert.equal(file.has_thumbnail, true);
  const [call, ...others] = fakes.calls('vipsthumbnail');
  const object = nass.ctx.store.object(nass.ctx.db.get<{ object: string }>('SELECT object FROM files WHERE id = ?', file.id)!.object);
  assert.match(call!, /^vipsthumbnail (\S+) -s 320x320> -e srgb -o (\S+)\/cache\/work\/[0-9a-z]{26}\/out\.jpg\[Q=80,strip,background=255\]$/);
  assert.ok(call!.startsWith(`vipsthumbnail ${object} `));
  assert.deepEqual([others, fakes.calls('ffmpeg')], [[], []]);
  assert.deepEqual(fakes.calls('nice').map((line) => line.split(' ').slice(0, 3)), [['nice', '-n', '15']]);
  assert.equal(readFileSync(join(fakes.dir, 'ambiente'), 'utf8').trim(), '1 1');
  assert.ok(!fakes.calls().join('\n').includes('help'));
});

test('una HEIC che vips non sa leggere passa a heif-convert, e non viene girata due volte', async (t) => {
  const fakes = fakeTools(t, {});
  // La foto intera la scrive heif-convert; vips sa rimpicciolire solo quella.
  fakes.set('heif-convert', writes(fakes, 1000, 1600, '"${last%.jpg}-1.jpg"'));
  fakes.set('vipsthumbnail', `case "$1" in *whole*) ;; *) exit 1;; esac\n${writes(fakes, 200, 320)}`);
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const file = await analysed(nass, bea, (await bea.upload('IMG_1.HEIC', heic)).id);
  assert.deepEqual([file.has_thumbnail, await thumbnail(bea, file.id)], [true, [200, 320]]);
  assert.match(fakes.calls('heif-convert')[0]!, /^heif-convert -q 90 \S+ \S+\/whole\.jpg$/);
  assert.match(fakes.calls('vipsthumbnail')[1]!, /\/whole-1\.jpg -s 320x320> -e srgb --no-rotate -o /);
  assert.deepEqual(cached(nass, 'work'), []);
});

test('heif-convert senza vips: rimpicciolisce ffmpeg, di qualunque versione', async (t) => {
  const fakes = fakeTools(t, {});
  fakes.set('heif-dec', writes(fakes, 1000, 1600, '"$last"'));
  fakes.set('ffmpeg', `case "$*" in *-version*) echo 'ffmpeg version 5.1.6-0+deb12u1 Copyright'; exit;; *intera*) ;; *) exit 234;; esac\n${writes(fakes, 200, 320)}`);
  const nass = await startNass(t);
  const bea = nass.user('bea');
  assert.equal((await analysed(nass, bea, (await bea.upload('IMG_1.HEIC', heic)).id)).has_thumbnail, true);
  const call = fakes.calls('ffmpeg').find((line) => line.includes('intera'))!;
  assert.match(call, /-noautorotate -i \S+\/intera -filter_complex \[0:v:0\]scale=/);
});

test('un ffmpeg vecchio dà una tessera sola della foto: meglio nessuna miniatura', async (t) => {
  for (const version of ['5.1.6-0+deb12u1', '7.1.1-1+b1', '8.0', 'N-12345-gabcdef']) {
    const fakes = fakeTools(t, { ffprobe: 'exit 1' });
    // Come fanno davvero: prende la prima tessera, 512×512, la rimpicciolisce e finisce senza errori.
    fakes.set('ffmpeg', `case "$*" in *-version*) echo 'ffmpeg version ${version} Copyright'; exit;; esac\n${writes(fakes, 320, 320)}`);
    const nass = await startNass(t);
    const bea = nass.user('bea');
    const { id } = await bea.upload('IMG_1.HEIC', heic);
    await rest(nass, bea);
    const file = await bea.ok(200, 'GET', `/files/${id}`);
    assert.deepEqual([file.has_thumbnail, file.media.width, file.media.height, stateOf(nass, id)], [false, 1000, 1600, 'pending'], version);
    refused(await bea.get(`/files/${id}/thumbnail?size=large`), 404, 'not_found');
    assert.ok(!fakes.calls('ffmpeg').some((call) => call.includes('0:g:0')), 'il gruppo di tessere esiste solo dalla 8.1');
    const object = nass.ctx.db.get<{ object: string }>('SELECT object FROM files WHERE id = ?', id)!.object;
    const attempts = fakes.calls('ffmpeg').filter((call) => call.includes(object));
    assert.ok(attempts.length > 0 && attempts.every((call) => call.includes('[0:v:0]crop=1600:1000:0:0,transpose=1,')), attempts.join('\n'));
    assert.deepEqual(cached(nass, 'thumbs').filter((name) => name.includes(id)), []);
  }
});

test('ffmpeg 8.1 ricompone le tessere', async (t) => {
  const fakes = fakeTools(t, {});
  fakes.set('ffmpeg', `case "$*" in *-version*) echo 'ffmpeg version 8.1.2 Copyright'; exit;; *0:g:0*) ;; *) exit 234;; esac\n${writes(fakes, 200, 320)}`);
  const nass = await startNass(t);
  const bea = nass.user('bea');
  assert.equal((await analysed(nass, bea, (await bea.upload('IMG_1.HEIC', heic)).id)).has_thumbnail, true);
});

test('ffmpeg e ffprobe partono sempre con gli stessi limiti, prima del file', async (t) => {
  const fakes = fakeTools(t, { ffprobe: `echo '{"format":{"duration":"8"},"streams":[{"index":0,"codec_type":"audio","channels":2},{"index":1,"codec_type":"video","width":9,"height":9}]}'` });
  fakes.set('ffmpeg', writes(fakes, 9, 9));
  const nass = await startNass(t);
  const bea = nass.user('bea');
  await analysed(nass, bea, (await bea.upload('canzone.opus', 'OggS')).id);
  await analysed(nass, bea, (await bea.upload('film.mp4', 'film')).id);
  await analysed(nass, bea, (await bea.upload('foto.jpg', fakeJpeg(9, 9))).id);
  await until('anche la conversione', () => fakes.calls('ffmpeg').some((call) => call.includes('-f ipod')));
  const limits = ONLY_KNOWN.join(' ');
  assert.ok(!/concat|hls|dash|image2|svg|tty|lavfi/.test(limits));
  const calls = [...fakes.calls('ffmpeg'), ...fakes.calls('ffprobe')];
  assert.ok(calls.length >= 6);
  for (const call of calls) {
    assert.ok(call.includes(limits) && call.indexOf(limits) < call.indexOf(' -i /'), call);
    assert.equal(call.split(' -i ').length, 2, 'un file solo, con il percorso intero');
  }
});

test('un programma che risponde sciocchezze: misure sbagliate, niente file, testo a caso', async (t) => {
  const fakes = fakeTools(t, {});
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const nonsense = [writes(fakes, 320, 320), writes(fakes, 2400, 3200), writes(fakes, 0, 0), 'exit 0', `for last; do :; done\necho ciao > "\${last%%\\[*}"`, 'exit 3', 'kill -SEGV $$'];
  for (const [i, script] of nonsense.entries()) {
    fakes.set('vipsthumbnail', script);
    await restart(nass);
    const { id } = await bea.upload(`${i}.jpg`, photo);
    await until('misure', async () => (await bea.get(`/files/${id}`)).body.media !== null);
    assert.equal((await bea.get(`/files/${id}`)).body.has_thumbnail, false, script);
    refused(await bea.get(`/files/${id}/thumbnail`), 404, 'not_found');
  }
  assert.deepEqual([cached(nass, 'thumbs'), cached(nass, 'work')], [[], []]);
});

test('ffprobe che risponde sciocchezze non fa cadere nulla', async (t) => {
  const fakes = fakeTools(t, {});
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const replies = [
    'null', '[]', '{', '{"format":null,"streams":null}', '{"streams":[null]}', '{"streams":[{"codec_type":"audio","tags":null}]}', '{"streams":{"a":1}}',
    '{"format":{"duration":"N/A","tags":{"title":{"a":1},"track":"boh","date":99}},"streams":[{"index":0,"codec_type":"audio","channels":"x"}]}',
    '{"format":{"duration":1e300},"streams":[{"index":0,"codec_type":"audio","side_data_list":[null]}]}',
  ];
  for (const [i, reply] of replies.entries()) {
    fakes.set('ffprobe', `echo '${reply}'`);
    await restart(nass);
    const file = await analysed(nass, bea, (await bea.upload(`${i}.mp3`, 'ID3')).id);
    const media = file.media as MediaInfo | null;
    assert.ok(media === null || (media.duration === null && media.track === null && media.year === null), `${reply}: ${JSON.stringify(media)}`);
  }
});

test('un programma che non parte non fa segnare i file come rovinati', async (t) => {
  // 127 è anche ciò che risponde un programma a cui manca una libreria, per esempio a metà di un aggiornamento.
  const fakes = fakeTools(t, { ffprobe: 'exit 127', vipsthumbnail: 'exit 127' });
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const [song, image] = [await bea.upload('canzone.mp3', 'ID3'), await bea.upload('foto.jpg', photo)];
  await rest(nass, bea);
  assert.deepEqual([stateOf(nass, song.id), stateOf(nass, image.id)], ['pending', 'pending']);
  fakes.set('ffprobe', `echo '{"format":{"duration":"8","tags":{"TITLE":"Eccola"}},"streams":[{"index":0,"codec_type":"audio"}]}'`);
  fakes.set('vipsthumbnail', writes(fakes, 240, 320));
  await restart(nass);
  assert.equal((await analysed(nass, bea, song.id)).media!.title, 'Eccola');
  assert.equal((await analysed(nass, bea, image.id)).has_thumbnail, true);
});

test('sostituito durante l\'analisi: le notizie del contenuto di prima si buttano', async (t) => {
  // Il titolo è ciò che c'è scritto nel file; leggere quello vecchio richiede un po'.
  const fakes = fakeTools(t, { ffprobe: `for last; do :; done\nread -r title < "$last"\ncase "$title" in *vecchio*) /bin/sleep 0.3;; esac
    echo "{\\"format\\":{\\"tags\\":{\\"title\\":\\"$title\\"}},\\"streams\\":[{\\"index\\":0,\\"codec_type\\":\\"audio\\"}]}"` });
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const doc = nass.klass('files', 'Musica', { [bea.id]: 'vaoo' });
  const { id } = await bea.upload('brano.mp3', 'ID3 vecchio\n', { class_ids: [doc] });
  await until('la prima analisi è cominciata', () => fakes.calls('ffprobe').length === 1);
  await bea.upload('', 'ID3 nuovo\n', { replace_file_id: id, base_rev: 1 });
  assert.equal((await bea.get(`/files/${id}`)).body.media, null);
  const titles = new Set<string>();
  await until('arriva il titolo', async () => {
    const { media } = (await bea.get(`/files/${id}`)).body;
    if (media) titles.add(media.title);
    return stateOf(nass, id) === 'done';
  });
  titles.add((await bea.get(`/files/${id}`)).body.media.title);
  assert.deepEqual([...titles], ['ID3 nuovo']);
  assert.equal((await bea.get('/files?query=vecchio')).body.items.length, 0);
  // Il contenuto di prima, nel cestino, ha le sue.
  const [version] = (await bea.get('/trash')).body.items;
  assert.equal((await analysed(nass, bea, version.id)).media!.title, 'ID3 vecchio');

  // Al suo posto arriva qualcosa che non si analizza: non deve restargli il titolo di prima.
  const other = await bea.upload('altro.mp3', 'ID3 vecchio\n', { class_ids: [doc] });
  const before = fakes.calls('ffprobe').length;
  await until('l\'analisi è in corso', () => fakes.calls('ffprobe').some((call) => call.includes(nass.ctx.db.get<{ object: string }>('SELECT object FROM files WHERE id = ?', other.id)!.object)));
  await bea.upload('', 'PK\x03\x04', { replace_file_id: other.id, base_rev: 1 });
  await until('finisce', () => fakes.calls('ffprobe').length > before && nass.ctx.db.get("SELECT 1 FROM files WHERE media_state = 'pending'") === undefined);
  const now = (await bea.get(`/files/${other.id}`)).body;
  assert.deepEqual([now.kind, now.media], ['archive', null]);
});

test('venti richieste insieme per la stessa miniatura: un lavoro solo', async (t) => {
  const fakes = fakeTools(t, { ffprobe: `echo '{"format":{"duration":"8"},"streams":[{"index":0,"codec_type":"video","width":1920,"height":1080}]}'` });
  const [small, large] = [writes(fakes, 320, 180), writes(fakes, 1280, 720)];
  fakes.set('ffmpeg', `case "$*" in *1280*) /bin/sleep 0.2; ${large};; *) ${small};; esac`);
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const { id } = await analysed(nass, bea, (await bea.upload('film.mp4', 'film')).id);
  const before = [fakes.calls('ffprobe').length, fakes.calls('ffmpeg').length];
  const sizes = await Promise.all(Array.from({ length: 20 }, () => thumbnail(bea, id, 'large')));
  assert.ok(sizes.every(([width, height]) => width === 1280 && height === 720));
  assert.deepEqual([fakes.calls('ffprobe').length - before[0]!, fakes.calls('ffmpeg').length - before[1]!], [1, 1]);
});

// ---------------------------------------------------------------- Quanti alla volta, e per quanto

test('un programma bloccato si ferma, insieme a quelli che ha avviato', async (t) => {
  const fakes = fakeTools(t, { sonno: 'exec /bin/sleep 30' });
  fakes.set('blocco', `/bin/sleep 30 &\necho "$$ $!" > '${fakes.dir}/pid.tmp'\n/bin/mv '${fakes.dir}/pid.tmp' '${fakes.dir}/pid'\nwait`);
  const tools = new Tools(silent, 1);
  const outcome = await tools.run(join(fakes.dir, 'bin/sonno'), [], { timeout: 100 });
  assert.deepEqual([outcome.ok, outcome.isStopped, outcome.isPreempted], [false, true, false]);

  const stop = new AbortController();
  const running = tools.run(join(fakes.dir, 'bin/blocco'), [], { signal: stop.signal });
  await until('è partito', () => existsSync(join(fakes.dir, 'pid')));
  const pids = readFileSync(join(fakes.dir, 'pid'), 'utf8').trim().split(' ').map(Number);
  assert.equal(pids.length, 2);
  stop.abort();
  assert.equal((await running).isStopped, true);
  await until('sono spariti tutti e due', () => pids.every((pid) => {
    try {
      return !process.kill(pid, 0);
    } catch {
      return true;
    }
  }));
});

test('un programma che scrive senza fine si ferma', async (t) => {
  const fakes = fakeTools(t, { fiume: 'exec /usr/bin/yes' });
  const outcome = await new Tools(silent).run(join(fakes.dir, 'bin/fiume'), []);
  assert.equal(outcome.ok, false);
  assert.ok(outcome.stdout.length <= 4 * 1024 * 1024);
});

test('posti e precedenze: prima chi aspetta, poi l\'analisi, poi il resto', async (t) => {
  const fakes = fakeTools(t, {});
  fakes.set('lavoro', `echo + >> '${fakes.dir}/insieme'\n/bin/sleep 0.1\necho - >> '${fakes.dir}/insieme'`);
  const program = join(fakes.dir, 'bin/lavoro');
  const one = new Tools(silent, 1);
  await Promise.all([one.run(program, ['primo'], { rank: 'analysis' }), one.run(program, ['conversione'], { rank: 'spare' }), one.run(program, ['analisi'], { rank: 'analysis' }), one.run(program, ['richiesta'])]);
  assert.deepEqual(fakes.calls('lavoro').map((call) => call.split(' ')[1]), ['primo', 'richiesta', 'analisi', 'conversione']);

  const two = new Tools(silent, 2);
  await Promise.all(Array.from({ length: 6 }, () => two.run(program, ['x'], { rank: 'analysis' })));
  let [running, most] = [0, 0];
  for (const sign of readFileSync(join(fakes.dir, 'insieme'), 'utf8').trim().split('\n')) most = Math.max(most, (running += sign === '+' ? 1 : -1));
  assert.deepEqual([running, most <= 2], [0, true]);
});

test('con un posto solo chi aspetta ferma una conversione che nessuno ha chiesto', async (t) => {
  const fakes = fakeTools(t, { lavoro: '/bin/sleep "$1"' });
  const program = join(fakes.dir, 'bin/lavoro');
  const isRunning = (count: number): Promise<void> => until(`${count} partiti`, () => fakes.calls('lavoro').length === count);
  const tools = new Tools(silent, 1);
  const spare = tools.run(program, ['20'], { rank: 'spare' });
  await isRunning(1);
  assert.equal((await tools.run(program, ['0.05'], { rank: 'waited' })).ok, true);
  assert.deepEqual([(await spare).isStopped, (await spare).isPreempted], [true, true]);

  // Un'analisi invece non si interrompe: dura poco. E chi rinuncia mentre è in coda se ne va subito, senza aspettare il turno.
  const analysis = tools.run(program, ['0.5'], { rank: 'analysis' });
  const stop = new AbortController();
  const queued = tools.run(program, ['20'], { rank: 'spare', signal: stop.signal });
  const asked = tools.run(program, ['0.05'], { rank: 'waited' });
  stop.abort();
  assert.equal((await Promise.race([queued, analysis])).isStopped, true);
  assert.deepEqual([(await analysis).ok, (await asked).ok, fakes.calls('lavoro').length], [true, true, 4]);

  const [busy, waiting] = [tools.run(program, ['20']), tools.run(program, ['20'])];
  await isRunning(5);
  tools.close();
  assert.deepEqual([(await busy).isStopped, (await waiting).isStopped, (await tools.run(program, ['20'])).isStopped], [true, true, true]);
});
