import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import { request, type IncomingHttpHeaders } from 'node:http';
import { dirname, join, posix } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { startNass } from './help.ts';

const ROOT = join(import.meta.dirname, '../admin');
const FILES = readdirSync(ROOT, { recursive: true, encoding: 'utf8' }).filter((file) => /\.\w+$/.test(file)).sort();
const source = (file: string) => readFileSync(join(ROOT, file), 'utf8');
/** Ciò che il browser chiede: la pagina, e i file che la pagina nomina. */
const NAMED = ['/', '/mind.js', '/mind.css', '/icon.png'];

/** Richiesta senza le cortesie di `fetch`, che accorcia i percorsi con ".." e decomprime da sé. */
function raw(base: string, path: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }> {
  const { hostname, port } = new URL(base);
  return new Promise((resolve, reject) => {
    const sent = request({ hostname, port, path, method: options.method ?? 'GET', headers: options.headers ?? {}, agent: false }, async (res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of res) chunks.push(chunk as Buffer);
      resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) });
    });
    sent.on('error', reject);
    sent.end(options.body);
  });
}

test('la pagina arriva in quattro pezzi, con le intestazioni che la chiudono al resto del web', async (t) => {
  const { base } = await startNass(t);
  const pieces = new Map<string, string>();
  const types: Record<string, unknown> = {};
  for (const path of NAMED) {
    const { status, headers, body } = await raw(base, path);
    assert.equal(status, 200, path);
    pieces.set(path, body.toString());
    types[path] = headers['content-type'];
    assert.equal(headers['content-security-policy'], "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; media-src 'self'; frame-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'");
    assert.equal(headers['x-content-type-options'], 'nosniff');
    assert.equal(headers['referrer-policy'], 'no-referrer');
    assert.equal(headers['set-cookie'], undefined);
    assert.equal(headers['cache-control'], 'no-cache');
  }
  assert.deepEqual(types, { '/': 'text/html; charset=utf-8', '/mind.js': 'text/javascript; charset=utf-8', '/mind.css': 'text/css; charset=utf-8', '/icon.png': 'image/png' });
  // Dentro c'è tutto ciò che è scritto in server/admin, una volta sola; i fogli di stile nell'ordine della pagina.
  const modules = [...pieces.get('/mind.js')!.matchAll(/^\/\/ \/(js\/.+\.js)$/gm)].map((match) => match[1]!);
  assert.deepEqual(modules.sort(), FILES.filter((file) => file.endsWith('.js')));
  const sheets = [...source('index.html').matchAll(/href="\/(css\/[^"]+)"/g)].map((match) => match[1]!);
  assert.deepEqual([...sheets].sort(), FILES.filter((file) => file.endsWith('.css')));
  assert.equal(pieces.get('/mind.css'), sheets.map(source).join('\n'));
  assert.equal(pieces.get('/')!.replace(/\/[\w-]{22}\//g, '/'), source('index.html').replace(/(?:<link rel="stylesheet" .*\n)+/, '<link rel="stylesheet" href="/mind.css">\n').replace('/js/main.js', '/mind.js'));
});

test('i file che la pagina nomina si conservano: a ogni versione hanno un altro indirizzo', async (t) => {
  const { base } = await startNass(t);
  const named = [...(await raw(base, '/')).body.toString().matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1]!);
  const [version] = [...new Set(named.map((path) => /^\/([\w-]{22})\//.exec(path)?.[1]).filter(Boolean))];
  assert.deepEqual([...new Set(named)].sort(), [`/${version}/mind.css`, `/${version}/mind.js`, '/icon.png'].sort());
  for (const file of ['mind.js', 'mind.css']) {
    const { status, headers, body } = await raw(base, `/${version}/${file}`);
    assert.equal(status, 200, file);
    assert.equal(headers['cache-control'], 'max-age=31536000, immutable');
    assert.deepEqual(body, (await raw(base, `/${file}`)).body);
  }
  // Lo stile nomina gli sfondi come se gli stessero accanto, quindi con la sua versione.
  for (const [file, type] of [['aurora.jpg', 'image/jpeg'], ['logo.svg', 'image/svg+xml']] as const) {
    const { status, headers, body } = await raw(base, `/${version}/${file}`);
    assert.deepEqual([status, headers['content-type'], headers['cache-control']], [200, type, 'max-age=31536000, immutable'], file);
    assert.deepEqual(body, readFileSync(join(ROOT, 'sfondi', file)));
  }
  // Una pagina rimasta aperta durante un aggiornamento: il file è quello di adesso, e non si conserva con il nome di prima.
  const old = await raw(base, `/${'x'.repeat(22)}/mind.js`);
  assert.deepEqual([old.status, old.headers['cache-control']], [200, 'no-cache']);
  for (const path of [`/${version}/`, `/${version}/icon.png`, `/${version}/js/main.js`, `/${version}/${version}/mind.js`, `/${version}/mind.js/../../package.json`, `/${version}/index.html`]) assert.equal((await raw(base, path)).status, 404, path);
});

test('il percorso richiesto non arriva mai al disco', async (t) => {
  const { base } = await startNass(t);
  for (const path of ['/../package.json', '/js/../../package.json', '/%2e%2e/package.json', '/..%2fpackage.json', '/js/..%5c..%5cpackage.json', '/js', '/js/', '/js/main.js', '/css', '/index.html', '/mind.js/', '/MIND.js', '/js//main.js',
    '/mind.js%00', '/.DS_Store', '/admin/index.html', '/constructor', '/__proto__', '/favicon.ico']) {
    const { status, body, headers } = await raw(base, path);
    assert.equal(status, 404, path);
    assert.match(body.toString(), /Questa pagina non esiste/);
    assert.ok(headers['content-security-policy']);
  }
  const posted = await raw(base, '/', { method: 'POST', body: 'x'.repeat(100_000) });
  assert.equal(posted.status, 405);
  assert.equal(posted.headers['allow'], 'GET, HEAD');
});

test('compressione, versione e richieste ripetute', async (t) => {
  const { base } = await startNass(t);
  const plain = await raw(base, '/mind.js');
  const file = plain.body;
  const zipped = await raw(base, '/mind.js', { headers: { 'Accept-Encoding': 'br, gzip;q=0.8' } });
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(zipped.headers['content-encoding'], 'gzip');
  assert.ok(zipped.body.length < file.length);
  assert.deepEqual(gunzipSync(zipped.body), file);
  assert.equal(zipped.headers['vary'], 'Accept-Encoding');
  assert.equal(plain.headers['vary'], 'Accept-Encoding');
  assert.notEqual(plain.headers['etag'], zipped.headers['etag'], 'byte diversi, versioni diverse');
  assert.equal((await raw(base, '/mind.js', { headers: { 'Accept-Encoding': 'gzip;q=0, identity' } })).headers['content-encoding'], undefined);
  assert.equal((await raw(base, '/icon.png', { headers: { 'Accept-Encoding': 'gzip' } })).headers['content-encoding'], undefined);

  const etag = plain.headers['etag']!;
  for (const known of [etag, `W/${etag}`, `"altro", ${etag}`, '*']) {
    const again = await raw(base, '/mind.js', { headers: { 'If-None-Match': known } });
    assert.equal(again.status, 304, known);
    assert.equal(again.body.length, 0);
    assert.equal(again.headers['etag'], etag);
  }
  assert.equal((await raw(base, '/mind.js', { headers: { 'If-None-Match': '"altro"' } })).status, 200);
  const head = await raw(base, '/mind.js', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers['content-length'], String(file.length));
  assert.equal(head.body.length, 0);
});

test('ogni file nominato dal pannello esiste, e nessuno resta senza chi lo usa', () => {
  const known = new Set(FILES.map((file) => `/${file}`));
  const named = new Set(['/index.html']);
  for (const [, path] of source('index.html').matchAll(/(?:src|href)="([^"]+)"/g)) named.add(path!);
  for (const file of FILES.filter((name) => name.endsWith('.js'))) {
    for (const [, path] of source(file).matchAll(/(?:from|import) '(\.[^']+)'/g)) named.add(posix.join('/', dirname(file), path!));
    for (const [, path] of source(file).matchAll(/src: '(\/[^']+)'/g)) named.add(path!);
  }
  for (const file of FILES.filter((name) => name.endsWith('.css'))) for (const [, name] of source(file).matchAll(/url\('([\w-]+\.\w+)'\)/g)) named.add(`/sfondi/${name}`);
  assert.deepEqual([...named].filter((path) => !known.has(path)), []);
  assert.deepEqual([...known].filter((path) => !named.has(path)), []);
});

test('nel codice non c\'è modo di trasformare un testo in HTML, né nulla che la CSP bloccherebbe', () => {
  const html = source('index.html');
  assert.ok(!/ style=| on\w+=|<style|<script(?! type="module" src=)/.test(html), 'stili o script dentro la pagina');
  for (const file of FILES.filter((name) => name.endsWith('.js'))) {
    const code = source(file).replace(/\/\*[\s\S]*?\*\//g, ''); // nei commenti ci sono i tipi, con i loro `import`
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|\beval\(|new Function|srcdoc|\.cookie|setAttribute\('style'/.test(code), file);
    // Nel browser restano solo il gettone, se una persona lo sceglie, e le preferenze: sempre passando da questi due.
    assert.ok(/^js\/(api|keep)\.js$/.test(file) || !code.includes('localStorage'), file);
    assert.ok(file === 'js/api.js' || !code.includes('sessionStorage'), file);
    assert.ok(!/from '[^.]|import\('/.test(code), `${file}: solo moduli propri`);
    // Una frase con un nome utente o un indirizzo dentro un link: gli unici indirizzi sono quelli interni.
    for (const [, target] of code.matchAll(/href: [`']([^`']*)/g)) assert.ok(/^#\//.test(target!), `${file}: ${target}`);
  }
  for (const file of FILES.filter((name) => name.endsWith('.css'))) {
    // Gli sfondi dei temi li serve lo stesso server; altro da fuori non arriva.
    for (const [, target] of source(file).matchAll(/url\(["']?([^"')]*)/g)) assert.ok(target!.startsWith('data:') || FILES.includes(`sfondi/${target}`), `${file}: ${target}`);
    assert.ok(!source(file).includes('@import'), file);
  }
});

test('ogni classe usata dal codice è definita nei fogli di stile, e viceversa', () => {
  const code = FILES.filter((name) => /\.(js|html)$/.test(name)).map(source).join('\n');
  const css = FILES.filter((name) => name.endsWith('.css')).map(source).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
  const defined = new Set([...css.replace(/\{[^{}]*\}/g, '{}').matchAll(/\.([a-z][\w-]*)/g)].map((match) => match[1]!));
  // `class: 'a b'`, `class: condizione ? 'a' : 'b'`, `className = 'a'`, `class="a"`
  const used = new Set([...code.matchAll(/(?:class: (?:[\w.]+ \? )?|className = )['`]([^'`]*)['`](?: : ['`]([^'`]*)['`])?|class="([^"]*)"/g)]
    .flatMap((match) => match.slice(1)).flatMap((names) => (names ?? '').replace(/\$\{[^}]*\}/g, ' ').split(/\s+/)).filter(Boolean));
  assert.ok(used.size > 60, `riconosciute solo ${used.size}`);
  assert.deepEqual([...used].filter((name) => !defined.has(name)), [], 'usate ma non definite');
  assert.deepEqual([...defined].filter((name) => !new RegExp(`['"\`\\s]${name}['"\`\\s]`).test(code)), [], 'definite ma mai usate');
  const variables = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]!));
  const fromCode = [...new Set([...css.matchAll(/var\((--[\w-]+)/g)].map((match) => match[1]!))].filter((name) => !variables.has(name));
  assert.deepEqual(fromCode.filter((name) => !['--c', '--h', '--n', '--w', '--x', '--y'].includes(name)), [], 'le sole variabili che arrivano dal codice');
});
