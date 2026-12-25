import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, test, type TestContext } from 'node:test';
import { createMedia, resumeMedia } from '../src/media/queue.ts';
import { LIMITS } from '../src/media/transcode.ts';
import { startNass, type Client, type Nass } from './help.ts';
import { analysed, cached, fakeTools, NO_FFMPEG, Samples, type Fakes } from './media-help.ts';
import { refused, sameBytes, until, wait } from './upload-help.ts';

// I brani che iPhone non sa leggere, convertiti con ffmpeg vero.

const skip = NO_FFMPEG;
const usual = { ...LIMITS };
const where = (program: string): string => spawnSync('/usr/bin/which', [program], { encoding: 'utf8' }).stdout.trim();
const [ffmpeg, ffprobe] = [where('ffmpeg'), where('ffprobe')];
let samples: Samples;
let opus: Buffer;
before(() => {
  if (skip) return;
  samples = new Samples();
  opus = song('brano.opus', 3);
});
after(() => samples?.remove());
afterEach(() => Object.assign(LIMITS, usual));

function song(name: string, seconds: number, frequency = 440): Buffer {
  return samples.make(name, '-f', 'lavfi', '-i', `sine=${frequency}:d=${seconds}:r=48000`, '-ac', '2', ...(name.endsWith('opus') ? ['-c:a', 'libopus'] : []));
}

/** ffmpeg vero, ma ogni chiamata resta scritta. Con `isHeld` ogni conversione si ferma prima di cominciare, finché la prova non lascia andare quel file. */
function traced(t: TestContext, isHeld = false): Fakes & { release(nass: Nass, id: string): void } {
  const fakes = fakeTools(t, { ffprobe: `exec '${ffprobe}' "$@"` });
  const gate = join(fakes.dir, 'via-');
  const hold = `for arg; do case "$arg" in */objects/*) object="\${arg##*/}";; esac; done
case "$*" in *ipod*) while [ ! -e '${gate}'"$object" ]; do /bin/sleep 0.01; done;; esac`;
  fakes.set('ffmpeg', `${isHeld ? hold : ''}\nexec '${ffmpeg}' "$@"`);
  return { ...fakes, release: (nass, id) => writeFileSync(gate + objectOf(nass, id), '') };
}
/** Quante richieste sono arrivate fino ad aspettare un brano: solo da quel momento ha senso cambiare qualcosa sotto di loro. */
function listeners(nass: Nass): () => number {
  let count = 0;
  const { playable } = nass.ctx.media;
  nass.ctx.media.playable = (file, always) => (count++, playable(file, always));
  return () => count;
}
const conversions = (fakes: Fakes): string[] => fakes.calls('ffmpeg').filter((call) => call.includes('-f ipod'));
const objectOf = (nass: Nass, id: string): string => nass.ctx.db.get<{ object: string }>('SELECT object FROM files WHERE id = ?', id)!.object;
const play = (client: Client, id: string, headers: Record<string, string> = {}): Promise<Response> => client.fetch(`/files/${id}/content?playable=1`, { headers });

test('un brano opus si ascolta in AAC; scaricato resta com\'è', { skip }, async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const file = await bea.upload('Città di notte.opus', opus);
  const whole = await play(bea, file.id);
  assert.equal(whole.status, 200);
  assert.deepEqual(
    ['content-type', 'etag', 'accept-ranges', 'content-disposition', 'cache-control'].map((name) => whole.headers.get(name)),
    ['audio/mp4', `"${file.id}-1-m4a"`, 'bytes', 'attachment; filename="Citt_ di notte.m4a"; filename*=UTF-8\'\'Citt%C3%A0%20di%20notte.m4a', 'private, no-cache'],
  );
  const bytes = Buffer.from(await whole.arrayBuffer());
  assert.equal(bytes.length, Number(whole.headers.get('content-length')));
  assert.ok(bytes.indexOf('moov') < bytes.indexOf('mdat'), 'l\'indice è all\'inizio: si comincia ad ascoltare subito');
  const seen = JSON.parse(spawnSync(ffprobe, ['-v', 'error', '-of', 'json', '-show_entries', 'stream=codec_name,channels,sample_rate:format=duration:format_tags=major_brand', '-i', 'pipe:0'], { input: bytes, encoding: 'utf8' }).stdout);
  assert.deepEqual([seen.streams.length, seen.streams[0].codec_name, seen.streams[0].channels, seen.streams[0].sample_rate, seen.format.tags.major_brand], [1, 'aac', 2, '48000', 'M4A ']);
  assert.ok(Math.abs(Number(seen.format.duration) - 3) < 0.2);

  const first = await play(bea, file.id, { Range: 'bytes=0-1' });
  assert.deepEqual([first.status, first.headers.get('content-range')], [206, `bytes 0-1/${bytes.length}`]);
  assert.deepEqual(Buffer.from(await first.arrayBuffer()), bytes.subarray(0, 2));
  assert.equal((await play(bea, file.id, { 'If-None-Match': `"${file.id}-1-m4a"` })).status, 304);

  const original = await bea.fetch(`/files/${file.id}/content`);
  assert.deepEqual([original.headers.get('content-type'), original.headers.get('etag')], ['audio/ogg', `"${file.id}-1"`]);
  sameBytes(Buffer.from(await original.arrayBuffer()), opus);
  // Un intervallo cominciato sull'originale non può continuare sulla copia convertita.
  const mixed = await play(bea, file.id, { Range: 'bytes=10-', 'If-Range': `"${file.id}-1"` });
  assert.equal(mixed.status, 200);
  await mixed.arrayBuffer();
});

test('ciò che iPhone sa leggere si riceve com\'è, e così ciò che non è un brano', { skip }, async (t) => {
  const fakes = traced(t);
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const files: [string, Buffer][] = [['a.mp3', song('a.mp3', 1)], ['a.m4a', song('a.m4a', 1)], ['a.flac', song('a.flac', 1)], ['a.wav', song('a.wav', 1)], ['note.txt', Buffer.from('ciao')]];
  for (const [name, bytes] of files) {
    const file = await analysed(nass, bea, (await bea.upload(name, bytes)).id);
    const response = await play(bea, file.id);
    assert.deepEqual([response.status, response.headers.get('content-type'), response.headers.get('etag')], [200, file.mime, `"${file.id}-1"`], name);
    sameBytes(Buffer.from(await response.arrayBuffer()), bytes);
  }
  assert.deepEqual([conversions(fakes), cached(nass, 'audio')], [[], []]);
});

test('un browser che non sa leggere un brano lo chiede convertito, anche se iPhone lo leggerebbe', { skip }, async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const flac = samples.make('intero.flac', '-f', 'lavfi', '-i', 'sine=440:d=2:r=44100', '-ac', '2');
  const file = await bea.upload('Intero.flac', flac);
  const { url } = await bea.ok(200, 'POST', `/files/${file.id}/link`);
  const listen = async (query: string): Promise<[number, string | null, string | null]> => {
    const reply = await fetch(`${nass.base}${url}${query}`);
    await reply.arrayBuffer();
    return [reply.status, reply.headers.get('content-type'), reply.headers.get('etag')];
  };
  assert.deepEqual(await listen('&playable=1'), [200, 'audio/flac', `"${file.id}-1"`]);
  assert.deepEqual(await listen('&playable=aac'), [200, 'audio/mp4', `"${file.id}-1-m4a"`]);
  // Un altro tipo di file non diventa mai un brano.
  const note = await bea.upload('nota.txt', 'ciao');
  assert.equal((await bea.fetch(`/files/${note.id}/content?playable=aac`)).headers.get('content-type'), 'text/plain');
});

test('wma e caf si convertono, anche in mono', { skip }, async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  for (const [name, ...args] of [['voce.wma'], ['voce.caf', '-c:a', 'pcm_s16le'], ['voce.wv']]) {
    const bytes = samples.make(name!, '-f', 'lavfi', '-i', 'sine=d=1:r=22050', ...args);
    const response = await play(bea, (await bea.upload(name!, bytes)).id);
    assert.deepEqual([response.status, response.headers.get('content-type')], [200, 'audio/mp4'], name);
    assert.ok((await response.arrayBuffer()).byteLength > 2000);
  }
});

test('la conversione parte da sola dopo l\'analisi, una volta sola anche se lo ascoltano in venti', { skip }, async (t) => {
  const fakes = traced(t, true);
  const nass = await startNass(t);
  const waiting = listeners(nass);
  const [bea, ciro] = [nass.user('bea'), nass.user('ciro')];
  const music = nass.klass('files', 'Musica', { [bea.id]: 'vaoo', [ciro.id]: 'v---' });
  const { id } = await bea.upload('brano.opus', opus, { class_ids: [music] });
  await until('la conversione comincia', () => conversions(fakes).length === 1);
  const asked = Array.from({ length: 20 }, (_, i) => play(i % 2 ? bea : ciro, id));
  await until('aspettano in venti', () => waiting() === 20);
  fakes.release(nass, id);
  const replies = await Promise.all(asked);
  assert.deepEqual(new Set(replies.map((reply) => reply.status)), new Set([200]));
  const bodies = await Promise.all(replies.map(async (reply) => Buffer.from(await reply.arrayBuffer())));
  assert.ok(bodies.every((body) => body.equals(bodies[0]!)));
  assert.equal(conversions(fakes).length, 1);
  assert.equal(cached(nass, 'audio').length, 1);
});

test('se ci vuole troppo si risponde di riprovare, e intanto la conversione va avanti', { skip }, async (t) => {
  LIMITS.wait = 100;
  const fakes = traced(t, true);
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const { id } = await bea.upload('lungo.opus', opus);
  const reply = await bea.get(`/files/${id}/content?playable=1`);
  refused(reply, 503, 'not_ready');
  assert.deepEqual([reply.body.error.details, reply.headers.get('retry-after')], [{ retry_after: 5 }, '5']);
  // Il telefono se n'è andato: il lavoro continua lo stesso.
  fakes.release(nass, id);
  await until('la conversione finisce', () => cached(nass, 'audio').length === 1);
  assert.equal((await play(bea, id)).status, 200);
  assert.equal(conversions(fakes).length, 1);
});

test('chi ascolta passa davanti a ciò che nessuno ha chiesto', { skip }, async (t) => {
  const fakes = traced(t, true);
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const slow = await bea.upload('primo.opus', opus);
  await until('comincia da solo il primo', () => conversions(fakes).length === 1);
  const asked = await bea.upload('secondo.opus', song('secondo.opus', 1, 300));
  fakes.release(nass, asked.id);
  assert.equal((await play(bea, asked.id)).status, 200);
  assert.deepEqual(cached(nass, 'audio').map((name) => name.includes(asked.id)), [true], 'il primo aspetta');
  fakes.release(nass, slow.id);
  await until('poi il primo ricomincia e finisce', () => cached(nass, 'audio').length === 2);
  assert.deepEqual(conversions(fakes).map((call) => [slow, asked].findIndex(({ id }) => call.includes(objectOf(nass, id)))), [0, 1, 0]);
});

test('un file rovinato: 415, e non ci si riprova a ogni ascolto', { skip }, async (t) => {
  const fakes = traced(t);
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const { id } = await bea.upload('rovinato.opus', Buffer.concat([opus.subarray(0, 60), Buffer.alloc(5000, 7)]));
  await analysed(nass, bea, id);
  for (let i = 0; i < 5; i++) refused(await bea.get(`/files/${id}/content?playable=1`), 415, 'transcode_unavailable');
  assert.ok(conversions(fakes).length <= 1);
  assert.ok(fakes.calls('ffprobe').length <= 2, 'una volta per l\'analisi e una per chi ascolta');
  // Rovinato o no, si può sempre scaricare.
  assert.equal((await bea.fetch(`/files/${id}/content`)).status, 200);
});

test('il permesso tolto mentre si aspetta vale subito', { skip }, async (t) => {
  const fakes = traced(t, true);
  const nass = await startNass(t);
  const waiting = listeners(nass);
  const [bea, ciro] = [nass.user('bea'), nass.user('ciro')];
  const music = nass.klass('files', 'Musica', { [bea.id]: 'vaoo', [ciro.id]: 'v---' });
  const { id } = await bea.upload('brano.opus', opus, { class_ids: [music] });
  const hidden = ciro.get(`/files/${id}/content?playable=1`);
  await until('Ciro aspetta', () => waiting() === 1);
  nass.grant(ciro.id, music, '----');
  fakes.release(nass, id);
  refused(await hidden, 404, 'not_found');
  refused(await ciro.get(`/files/${id}/content?playable=1`), 404, 'not_found');
  assert.equal((await play(bea, id)).status, 200);

  // Lo stesso per un telefono scollegato da un altro.
  const { id: next } = await bea.upload('altro.opus', song('altro.opus', 1, 250));
  const lost = nass.login(bea.id);
  const stolen = lost.get(`/files/${next}/content?playable=1`);
  await until('aspetta anche lui', () => waiting() === 3);
  nass.ctx.db.run('DELETE FROM sessions WHERE id = ?', lost.session);
  fakes.release(nass, next);
  refused(await stolen, 401, 'unauthorized');
});

test('sostituito mentre si aspetta: si ascolta il contenuto nuovo', { skip }, async (t) => {
  const fakes = traced(t, true);
  const nass = await startNass(t);
  const waiting = listeners(nass);
  const bea = nass.user('bea');
  const music = nass.klass('files', 'Musica', { [bea.id]: 'vaoo' });
  const { id } = await bea.upload('brano.opus', opus, { class_ids: [music] });
  const asked = play(bea, id);
  await until('Bea aspetta', () => waiting() === 1);
  await bea.upload('x', song('nuovo.opus', 1, 900), { replace_file_id: id, base_rev: 1 });
  fakes.release(nass, id);
  const response = await asked;
  assert.deepEqual([response.status, response.headers.get('etag')], [200, `"${id}-2-m4a"`]);
  await response.arrayBuffer();
  const copies = (rev: number): number => cached(nass, 'audio').filter((name) => name.includes(`${id}-${rev}.`)).length;
  assert.deepEqual([copies(1), copies(2)], [0, 1]);
  await bea.upload('x', song('ancora.opus', 1, 500), { replace_file_id: id, base_rev: 2 });
  await until('la copia del contenuto di prima se ne va con lui', () => copies(2) === 0);
});

test('eliminato durante la conversione: non resta nulla', { skip }, async (t) => {
  const fakes = traced(t, true);
  const nass = await startNass(t);
  const waiting = listeners(nass);
  const bea = nass.user('bea');
  const { id } = await bea.upload('brano.opus', opus);
  const asked = bea.get(`/files/${id}/content?playable=1`);
  await until('la conversione è cominciata, e Bea aspetta', () => conversions(fakes).length === 1 && waiting() === 1);
  await bea.ok(204, 'DELETE', `/files/${id}`);
  await bea.ok(204, 'DELETE', `/trash/${id}`);
  refused(await asked, 404, 'not_found');
  await until('non resta nulla', () => readdirSync(nass.ctx.store.cache('work')).length === 0);
  assert.deepEqual(cached(nass, 'audio'), []);
});

test('la cache ha un limite: si buttano i brani non ascoltati da più tempo', { skip }, async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const ids: string[] = [];
  const copy = (id: string): string => nass.ctx.store.cache('audio', join(id.slice(-2), `${id}-1.m4a`));
  for (let i = 0; i < 3; i++) {
    const { id } = await bea.upload(`${i}.opus`, song(`${i}.opus`, 2, 200 + i * 100));
    await (await play(bea, id)).arrayBuffer();
    utimesSync(copy(id), new Date(2020, 0, 1 + i), new Date(2020, 0, 1 + i));
    ids.push(id);
  }
  // Il più vecchio viene riascoltato: adesso tocca al secondo.
  await (await play(bea, ids[0]!)).arrayBuffer();
  const size = readFileSync(copy(ids[0]!)).length;
  LIMITS.cache = size * 3.2;
  const last = await bea.upload('ultimo.opus', song('ultimo.opus', 2, 700));
  assert.equal((await play(bea, last.id)).status, 200);
  await until('si fa posto', () => cached(nass, 'audio').length <= 3);
  const left = cached(nass, 'audio').join(' ');
  assert.deepEqual([...ids, last.id].map((id) => left.includes(id)), [true, false, true, true]);
  // Con la cache piena non si prepara più nulla da soli, ma chi ascolta è servito lo stesso.
  LIMITS.cache = size;
  const quiet = await analysed(nass, bea, (await bea.upload('silenzioso.opus', song('silenzioso.opus', 2, 800))).id);
  await wait(300);
  assert.ok(!cached(nass, 'audio').some((name) => name.includes(quiet.id)));
  LIMITS.cache = size * 1.5;
  assert.equal((await play(bea, quiet.id)).status, 200);
});

test('disco quasi pieno: lo si dice, e appena c\'è posto funziona', { skip }, async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const { id } = await bea.upload('brano.opus', opus);
  await analysed(nass, bea, id);
  await until('la cache è pronta', () => cached(nass, 'audio').length === 1);
  await nass.ctx.media.close();
  nass.ctx.media = createMedia(nass.ctx);
  const again = await bea.upload('altro.opus', song('altro.opus', 1, 500));
  nass.ctx.config.minFreeBytes = Number.MAX_SAFE_INTEGER;
  refused(await bea.get(`/files/${again.id}/content?playable=1`), 507, 'insufficient_storage');
  nass.ctx.config.minFreeBytes = 0;
  assert.equal((await play(bea, again.id)).status, 200);
});

test('spento a metà di una conversione: si ferma subito, e al riavvio la riprende', { skip }, async (t) => {
  const fakes = traced(t, true);
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const { id } = await bea.upload('brano.opus', opus);
  await until('la conversione è cominciata', () => conversions(fakes).length > 0);
  const started = Date.now();
  await nass.ctx.media.close();
  assert.ok(Date.now() - started < 1000);
  assert.deepEqual([cached(nass, 'audio'), cached(nass, 'work')], [[], []]);
  fakes.set('ffmpeg', `exec '${ffmpeg}' "$@"`);
  nass.ctx.media = createMedia(nass.ctx);
  await resumeMedia(nass.ctx);
  await until('la copia c\'è', () => cached(nass, 'audio').some((name) => name.includes(id)));
});
