import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test, type TestContext } from 'node:test';
import { crc32 } from 'node:zlib';
import { newId } from '../src/core/ids.ts';
import { openLink, signLink } from '../src/core/links.ts';
import { LIMITS, zip, zipSize, type Entry } from '../src/files/zip.ts';
import { scenario } from './file-help.ts';
import { startNass, type Client, type Nass } from './help.ts';
import { noise, refused, until, wait } from './upload-help.ts';

// Gli indirizzi preparati per il browser, che non sa mandare la sessione, e gli archivi ZIP (docs/API.md, 5.5).

const NOON = Date.UTC(2026, 0, 15, 11);
const usual = { ...LIMITS };
afterEach(() => Object.assign(LIMITS, usual));

interface Unzipped {
  path: string;
  bytes: Buffer;
  modifiedAt: number;
}

/** Legge un archivio partendo dalla fine, come fanno i programmi veri, e controlla che le intestazioni dicano la stessa cosa due volte. */
function unzip(zipped: Buffer): Unzipped[] {
  const u64 = (at: number): number => Number(zipped.readBigUInt64LE(at));
  const last = zipped.length - 22;
  assert.equal(zipped.readUInt32LE(last), 0x06054b50, 'fine dell\'archivio');
  let [count, size, start] = [zipped.readUInt16LE(last + 10), zipped.readUInt32LE(last + 12), zipped.readUInt32LE(last + 16)];
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff) {
    assert.equal(zipped.readUInt32LE(last - 20), 0x07064b50);
    const at = u64(last - 12);
    assert.deepEqual([zipped.readUInt32LE(at), at], [0x06064b50, last - 76]);
    [count, size, start] = [u64(at + 32), u64(at + 40), u64(at + 48)];
    assert.equal(start + size, at);
  } else assert.equal(start + size, last);
  const out: Unzipped[] = [];
  let at = start;
  while (out.length < count) {
    assert.equal(zipped.readUInt32LE(at), 0x02014b50);
    const [crc, name, extra] = [zipped.readUInt32LE(at + 16), zipped.readUInt16LE(at + 28), zipped.readUInt16LE(at + 30)];
    let [packed, whole, offset] = [zipped.readUInt32LE(at + 20), zipped.readUInt32LE(at + 24), zipped.readUInt32LE(at + 42)];
    const path = zipped.toString('utf8', at + 46, at + 46 + name);
    let modifiedAt = NaN;
    for (let e = at + 46 + name; e < at + 46 + name + extra; e += 4 + zipped.readUInt16LE(e + 2)) {
      if (zipped.readUInt16LE(e) === 0x5855) modifiedAt = zipped.readInt32LE(e + 8) * 1000;
      if (zipped.readUInt16LE(e) !== 1) continue;
      let next = e + 4;
      const big = (): number => u64((next += 8) - 8);
      if (whole === 0xffffffff) whole = big();
      if (packed === 0xffffffff) packed = big();
      if (offset === 0xffffffff) offset = big();
      assert.equal(next, e + 4 + zipped.readUInt16LE(e + 2), `${path}: nei campi grandi c'è solo ciò che serve`);
    }
    assert.equal(packed, whole);
    assert.equal(zipped.readUInt32LE(offset), 0x04034b50, path);
    assert.equal(zipped.toString('utf8', offset + 30, offset + 30 + zipped.readUInt16LE(offset + 26)), path);
    const from = offset + 30 + zipped.readUInt16LE(offset + 26) + zipped.readUInt16LE(offset + 28);
    const bytes = zipped.subarray(from, from + whole);
    assert.equal(crc32(bytes), crc, path);
    assert.deepEqual([zipped.readUInt32LE(from + whole), zipped.readUInt32LE(from + whole + 4)], [0x08074b50, crc], path);
    out.push({ path, bytes, modifiedAt });
    at += 46 + name + extra;
  }
  assert.equal(at, start + size);
  return out;
}

const objectOf = (nass: Nass, id: string): string => nass.ctx.store.object(nass.ctx.db.get<{ object: string }>('SELECT object FROM files WHERE id = ?', id)!.object);
/** Come un browser che segue un collegamento: senza gettone. */
const follow = (nass: Nass, url: string, init: RequestInit = {}): Promise<Response> => fetch(nass.base + url, init);
const paths = (items: Unzipped[]): string[] => items.map(({ path }) => path);

async function download(nass: Nass, client: Client, wish: { file_ids?: string[]; folder_ids?: string[] }): Promise<{ name: string; count: number; items: Unzipped[] }> {
  const { url, name, count, bytes } = await client.ok(201, 'POST', '/downloads', wish);
  const response = await follow(nass, url);
  assert.equal(response.status, 200);
  const body = Buffer.from(await response.arrayBuffer());
  assert.deepEqual([body.length, response.headers.get('content-length'), response.headers.get('content-type')], [bytes, String(bytes), 'application/zip']);
  return { name, count, items: unzip(body) };
}

// ---------------------------------------------------------------- Indirizzi

test('un indirizzo preparato apre quel file, a pezzi o intero, senza sessione', async (t) => {
  const nass = await startNass(t, { now: () => NOON });
  const bea = nass.user('bea');
  const bytes = noise(5000);
  const { id } = await bea.upload('Relazione.pdf', bytes);
  const { url, expires_at } = await bea.ok(200, 'POST', `/files/${id}/link`);
  assert.ok(url.startsWith(`/api/v1/files/${id}/content?ticket=`));
  assert.equal(expires_at, NOON + 12 * 3_600_000);
  const whole = await follow(nass, url);
  assert.equal(whole.status, 200);
  assert.ok(Buffer.from(await whole.arrayBuffer()).equals(bytes));
  assert.deepEqual(['content-disposition', 'content-security-policy', 'cross-origin-resource-policy'].map((name) => whole.headers.get(name)),
    ['attachment; filename="Relazione.pdf"; filename*=UTF-8\'\'Relazione.pdf', "frame-ancestors 'self'", 'same-origin']);
  // Lo chiede il browser da sé: non deve tenerne una copia sul disco.
  assert.equal(whole.headers.get('cache-control'), 'private, no-store');
  const part = await follow(nass, url, { headers: { Range: 'bytes=10-19' } });
  assert.deepEqual([part.status, part.headers.get('content-range')], [206, 'bytes 10-19/5000']);
  assert.ok(Buffer.from(await part.arrayBuffer()).equals(bytes.subarray(10, 20)));
  assert.equal((await follow(nass, url, { method: 'HEAD' })).status, 200);
});

test('nella pagina si aprono solo i tipi innocui', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const way = async (name: string): Promise<string> => {
    const { url } = await bea.ok(200, 'POST', `/files/${(await bea.upload(name, 'ciao')).id}/link`);
    const reply = await follow(nass, `${url}&inline=1`);
    assert.equal(reply.headers.get('x-content-type-options'), 'nosniff');
    return reply.headers.get('content-disposition')!.split(';')[0]!;
  };
  for (const name of ['a.pdf', 'a.png', 'a.jpg', 'a.gif', 'a.webp', 'a.avif']) assert.equal(await way(name), 'inline', name);
  for (const name of ['a.html', 'a.htm', 'a.xhtml', 'a.svg', 'a.xml', 'a.js', 'a.txt', 'a.mhtml', 'a', 'a.bin', 'a.pdf.html']) assert.equal(await way(name), 'attachment', name);
  const { id } = await bea.upload('b.pdf', 'ciao');
  assert.match((await bea.fetch(`/files/${id}/content?inline=0`)).headers.get('content-disposition')!, /^attachment/);
  refused(await bea.get(`/files/${id}/content?inline=forse`), 422, 'validation');
});

test('un indirizzo vale per un file solo, finché dura la sessione e il permesso', async (t) => {
  let now = NOON;
  const nass = await startNass(t, { now: () => now });
  const { people: { ada, bea, ciro, dina }, files, ids } = scenario(nass);
  const link = async (who: Client, id: string): Promise<string> => (await who.ok(200, 'POST', `/files/${id}/link`)).url;
  const status = async (url: string, init?: RequestInit): Promise<number> => (await follow(nass, url, init)).status;
  refused(await dina.post(`/files/${files[3]}/link`), 404, 'not_found');
  assert.equal((await nass.stranger().post(`/files/${files[1]}/link`)).status, 401);

  const mine = await link(dina, files[1]!);
  assert.equal(await status(mine), 200);
  // Su un altro file, ritoccato, o come se fosse una sessione, non apre nulla.
  const [path, ticket] = mine.split('?ticket=') as [string, string];
  const [session, end, seal] = ticket.split('.') as [string, string, string];
  for (const other of [
    `/api/v1/files/${files[2]}/content?ticket=${ticket}`, `/api/v1/files/${files[1]}/thumbnail?ticket=${ticket}`, `/api/v1/files/${files[1]}?ticket=${ticket}`, `/api/v1/bootstrap?ticket=${ticket}`,
    `${path}?ticket=`, `${path}?ticket=${session}.${end}`, `${path}?ticket=${bea.session}.${end}.${seal}`, `${path}?ticket=${session}.${(parseInt(end, 36) + 1).toString(36)}.${seal}`,
    `${path}?ticket=${session}.${end}.${seal.slice(0, -1)}${seal.endsWith('A') ? 'E' : 'A'}`, `${path}/?ticket=${ticket}`,
  ]) assert.equal(await status(other), 401, other);
  assert.equal(await status(`${path}?ticket=${ticket}`, { method: 'DELETE' }), 404);
  assert.equal(await status('/api/v1/bootstrap', { headers: { Authorization: `Bearer ${ticket}` } }), 401);

  // Il permesso si guarda ogni volta.
  nass.grant(dina.id, ids('doc')[0]!, '----');
  assert.equal(await status(mine), 404);
  // Un pezzo che si rifiuta si rifiuta con calma: Safari lo richiede subito.
  const start = performance.now();
  assert.equal(await status(mine, { headers: { Range: 'bytes=1-' } }), 404);
  assert.ok(performance.now() - start > 900);
  nass.grant(dina.id, ids('doc')[0]!, 'v---');
  assert.equal(await status(mine), 200);
  const [hers, his] = [await link(bea, files[1]!), await link(ciro, files[1]!)];
  await bea.ok(204, 'POST', '/auth/logout');
  assert.equal(await status(hers), 401);
  await ada.ok(200, 'PATCH', `/admin/users/${ciro.id}`, { active: false });
  assert.equal(await status(his), 401);
  now += 12 * 3_600_000;
  assert.equal(await status(mine), 401);
});

test('ogni avvio ha la sua chiave, e un biglietto non si indovina', () => {
  const [session, other] = [newId(), newId()];
  const { url } = signLink('/files/x/content', session, 1000, 500);
  const ticket = new URL(url, 'http://localhost').searchParams.get('ticket');
  assert.deepEqual([openLink('/files/x/content', ticket, 1499), openLink('/files/x/content', ticket, 1500), openLink('/files/y/content', ticket, 1000)], [session, null, null]);
  assert.equal(openLink('/files/x/content', ticket!.replace(session, other), 1000), null);
  for (const wrong of [null, '', '..', 'a.b.c', `${ticket}x`, ` ${ticket}`]) assert.equal(openLink('/files/x/content', wrong, 1000), null, String(wrong));
});

// ---------------------------------------------------------------- Archivi

/** `Casa` con dentro `Bollette` e `Vuota`; restituisce le cartelle e i file. */
async function house(bea: Client): Promise<Record<string, string>> {
  const folder = async (name: string, parent_id: string | null = null): Promise<string> => (await bea.ok(201, 'POST', '/folders', { name, parent_id })).id;
  const casa = await folder('Casa');
  const [bollette, vuota] = [await folder('Bollette', casa), await folder('Vuota', casa)];
  const put = async (name: string, text: string, folder_id: string | null, modified_at?: number): Promise<string> => (await bea.upload(name, text, { folder_id, ...(modified_at ? { modified_at } : {}) })).id;
  return {
    casa, bollette, vuota,
    piantina: await put('Piantina 10.pdf', 'dieci', casa), piantina2: await put('Piantina 2.pdf', 'due', casa, Date.UTC(2024, 1, 29, 12, 30, 41)),
    luce: await put('Città: luce?.txt', 'luce', bollette), nota: await put('nota.txt', '', null),
  };
}

test('una cartella si scarica intera, con dentro le sue', async (t) => {
  const nass = await startNass(t, { now: () => NOON });
  const bea = nass.user('bea');
  const all = await house(bea);
  const { name, count, items } = await download(nass, bea, { folder_ids: [all['casa']!] });
  assert.deepEqual([name, count], ['Casa.zip', 3]);
  assert.deepEqual(items.map(({ path, bytes }) => [path, bytes.toString()]),
    [['Casa/', ''], ['Casa/Piantina 2.pdf', 'due'], ['Casa/Piantina 10.pdf', 'dieci'], ['Casa/Bollette/', ''], ['Casa/Bollette/Città_ luce_.txt', 'luce'], ['Casa/Vuota/', '']]);
  assert.equal(items[1]!.modifiedAt, Date.UTC(2024, 1, 29, 12, 30, 41));
  // Una cartella scelta insieme a quella che la contiene, o un file insieme alla sua cartella, non compare due volte.
  const more = await download(nass, bea, { folder_ids: [all['bollette']!, all['casa']!], file_ids: [all['luce']!, all['nota']!, all['nota']!] });
  assert.deepEqual([more.name, more.count, paths(more.items).at(-1), more.items.length], ['Mind 2026-01-15.zip', 4, 'nota.txt', 7]);
  assert.deepEqual(paths((await download(nass, bea, { folder_ids: [all['bollette']!, all['vuota']!] })).items), ['Bollette/', 'Bollette/Città_ luce_.txt', 'Vuota/']);
});

test('più file con lo stesso nome restano tutti, anche per chi non distingue le maiuscole', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const folder = await bea.ok(201, 'POST', '/folders', { name: 'Foto' });
  const files = [];
  for (const [i, name] of ['foto', 'FOTO', 'IMG.JPG', 'img.jpg', 'img (2).jpg', 'con.txt'].entries()) files.push((await bea.upload(name, String(i))).id);
  const { items, name } = await download(nass, bea, { folder_ids: [folder.id], file_ids: files });
  assert.deepEqual(items.map(({ path, bytes }) => `${path} ${bytes}`), ['Foto/ ', 'foto (2) 0', 'FOTO (3) 1', 'IMG.JPG 2', 'img (2).jpg 3', 'img (2) (2).jpg 4', '_con.txt 5']);
  assert.match(name, /^Mind \d{4}-\d\d-\d\d\.zip$/);
});

test('nell\'archivio c\'è solo ciò che la persona può vedere, in quel momento', async (t) => {
  const nass = await startNass(t);
  const { people: { ada, bea, ciro, dina }, files, ids } = scenario(nass);
  const everything = files.slice(1);
  const seen = async (who: Client): Promise<string> => paths((await download(nass, who, { file_ids: everything })).items).map((path) => /\d+/.exec(path)![0]).join(' ');
  assert.deepEqual([await seen(ada), await seen(bea), await seen(ciro), await seen(dina)], ['1 2 3 4 5 6 7 8 9 10', '1 2 3 4 5 6 7 9', '1 2 6 7 8 9 10', '1 2 6']);
  // La cartella di un'altra persona non esiste; nella propria restano solo i file che si vedono ancora.
  const folder = await dina.ok(201, 'POST', '/folders', { name: 'Mie' });
  await dina.ok(200, 'POST', '/files/batch', { op: 'move', ids: [files[1], files[2]], folder_id: folder.id });
  refused(await bea.post('/downloads', { folder_ids: [folder.id] }), 404, 'not_found');
  const link = await dina.ok(201, 'POST', '/downloads', { folder_ids: [folder.id] });
  await bea.ok(200, 'PATCH', `/files/${files[1]}`, { class_ids: ids('fat') });
  const later = await follow(nass, link.url);
  assert.deepEqual(paths(unzip(Buffer.from(await later.arrayBuffer()))), ['Mie/', 'Mie/f2.pdf']);
  assert.notEqual(later.headers.get('content-length'), String(link.bytes));
  // Dal cestino lo scarica chi lo vede lì.
  await bea.ok(204, 'DELETE', `/files/${files[3]}`);
  assert.deepEqual(paths((await download(nass, bea, { file_ids: [files[3]!] })).items), ['f3.pdf']);
  refused(await dina.post('/downloads', { file_ids: [files[3]] }), 422, 'validation');
});

test('richieste sbagliate, e indirizzi di qualcun altro', async (t) => {
  let now = NOON;
  const nass = await startNass(t, { now: () => now });
  const [bea, ciro] = [nass.user('bea'), nass.user('ciro')];
  const { id } = await bea.upload('a.txt', 'ciao');
  const folder = await bea.ok(201, 'POST', '/folders', { name: 'Vuota' });
  for (const wish of [{}, { file_ids: [] }, { file_ids: [newId()] }, { folder_ids: [folder.id] }, { file_ids: ['x'] }, { file_ids: id }]) refused(await bea.post('/downloads', wish), 422, 'validation');
  refused(await bea.post('/downloads', { folder_ids: [newId()] }), 404, 'not_found');
  assert.equal((await nass.stranger().post('/downloads', { file_ids: [id] })).status, 401);
  const { url } = await bea.ok(201, 'POST', '/downloads', { file_ids: [id] });
  const path = url.split('?')[0]!.slice('/api/v1'.length);
  assert.equal((await follow(nass, `/api/v1${path}`)).status, 401);
  assert.equal((await ciro.fetch(path)).status, 404);
  assert.equal((await bea.fetch(path)).status, 200);
  const head = await follow(nass, url, { method: 'HEAD' });
  assert.deepEqual([head.status, head.headers.get('accept-ranges'), (await head.arrayBuffer()).byteLength], [200, 'none', 0]);
  // Se ne ricordano venti a persona, e per un'ora.
  for (let i = 0; i < 20; i++) await bea.ok(201, 'POST', '/downloads', { file_ids: [id] });
  assert.equal((await follow(nass, url)).status, 404);
  const last = await bea.ok(201, 'POST', '/downloads', { file_ids: [id] });
  now += 3_600_000;
  assert.equal((await follow(nass, last.url)).status, 401);
  assert.equal((await bea.fetch(last.url.split('?')[0]!.slice('/api/v1'.length))).status, 404);
});

test('se un file sparisce o si rovina a metà, lo scaricamento risulta interrotto', async (t) => {
  const nass = await startNass(t, { now: () => NOON });
  const bea = nass.user('bea');
  const files = [await bea.upload('a.bin', noise(300_000)), await bea.upload('b.bin', noise(300_000))];
  const errors: string[] = [];
  nass.ctx.log.error = (message: string) => void errors.push(message);
  const { url } = await bea.ok(201, 'POST', '/downloads', { file_ids: files.map(({ id }) => id) });
  truncateSync(objectOf(nass, files[1]!.id), 100_000);
  await assert.rejects(follow(nass, url).then((response) => response.arrayBuffer()));
  assert.deepEqual(errors, ['Mind 2026-01-15.zip non si riesce a leggere fino in fondo']);
  rmSync(objectOf(nass, files[1]!.id));
  await assert.rejects(follow(nass, url).then((response) => response.arrayBuffer()));
});

test('chi esce a metà non riceve il resto, e nessun file resta aperto', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const files = [];
  for (let i = 0; i < 6; i++) files.push((await bea.upload(`${i}.bin`, noise(8_000_000))).id);
  const open = (): number => readdirSync('/dev/fd').length;
  const before = open();
  const { url, bytes } = await bea.ok(201, 'POST', '/downloads', { file_ids: files });
  const reader = (await follow(nass, url)).body!.getReader();
  let received = (await reader.read()).value!.length;
  await wait(50);
  await bea.ok(204, 'POST', '/auth/logout');
  await assert.rejects(async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.length;
    }
  });
  assert.ok(received < bytes);
  await until('i file si chiudono', () => open() <= before + 2);
});

test('i numeri grandi: lunghezze e posizioni oltre i 4 GB, e più di 65.535 file', async (t) => {
  const at = Date.UTC(2026, 6, 1, 8, 30, 10);
  const source = [['Città è già/', ''], ['Città è già/perché no 😀.txt', 'ciao ciao\n'], ['Città è già/vuoto.txt', ''], ['Città è già/grande.bin', 'x'.repeat(7000)], ['ultimo.pdf', '%PDF-1.4\n']]
    .map(([path, text]) => ({ path: path!, size: Buffer.byteLength(text!), modifiedAt: at, bytes: Buffer.from(text!) }));
  const dir = mkdtempSync(join(tmpdir(), 'nass-zip-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [big, many] of [[0xffffffff, 0xffff], [100, 2], [6000, 0xffff], [0xffffffff, 2], [10, 0xffff]] as const) {
    Object.assign(LIMITS, { big, many });
    const blocks: Buffer[] = [];
    for await (const block of zip(source, async function* ({ bytes }) { for (let i = 0; i < bytes.length; i += 1000) yield bytes.subarray(i, i + 1000); })) blocks.push(block);
    const whole = Buffer.concat(blocks);
    assert.equal(whole.length, zipSize(source), `${big} ${many}`);
    assert.deepEqual(unzip(whole).map(({ path, bytes, modifiedAt }) => [path, bytes.toString(), modifiedAt]), source.map(({ path, bytes }) => [path, bytes.toString(), at]));
    // Gli stessi archivi li deve aprire un programma vero, se c'è.
    const file = join(dir, `${big}-${many}.zip`);
    writeFileSync(file, whole);
    const tested = spawnSync('unzip', ['-tq', file], { encoding: 'utf8' });
    if (!tested.error) assert.equal(tested.status, 0, tested.stdout + tested.stderr);
    if (process.platform !== 'darwin') continue;
    const out = join(dir, `${big}-${many}`);
    assert.equal(spawnSync('/usr/bin/ditto', ['-x', '-k', file, out]).status, 0);
    assert.equal(readFileSync(join(out, 'Città è già', 'grande.bin'), 'utf8').length, 7000);
    assert.equal(statSync(join(out, 'ultimo.pdf')).mtimeMs, at);
  }
});

test('la lunghezza si sa anche per archivi enormi, e chi legge meno byte del previsto se ne accorge', async () => {
  const entry = (path: string, size: number): Entry => ({ path, size, modifiedAt: 0 });
  const giant = [entry('a.mov', 5 * 1024 ** 3), entry('b.mov', 10), entry('c.mov', 4 * 1024 ** 3)];
  // Il primo ha bisogno di campi grandi per la misura, il secondo per la posizione, il terzo per tutte e due.
  const [local, central] = [30 + 5 + 12, 46 + 5 + 12];
  assert.equal(zipSize(giant), 9 * 1024 ** 3 + 10 + (local + 20 + 24) + (local + 16) + (local + 20 + 24) + (central + 20) + (central + 12) + (central + 28) + 76 + 22);
  const many = Array.from({ length: 65_535 }, (_, i) => entry(String(i).padStart(5, '0'), 0));
  assert.equal(zipSize(many) - zipSize(many.slice(1)), local + 16 + central + 76);
  const short = zip([entry('a.txt', 5)], async function* () { yield Buffer.from('ciao'); });
  await assert.rejects(async () => { for await (const _ of short); }, /4 byte invece di 5/);
});
