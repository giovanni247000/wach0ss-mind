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
const urlOf = (file: string) => (file === 'index.html' ? '/' : `/${file}`);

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

test('il pannello arriva intero, con le intestazioni che lo chiudono al resto del web', async (t) => {
  const { base } = await startNass(t);
  for (const file of FILES) {
    const { status, headers, body } = await raw(base, urlOf(file));
    assert.equal(status, 200, file);
    assert.deepEqual(body, readFileSync(join(ROOT, file)), file);
    assert.equal(headers['content-security-policy'], "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'");
    assert.equal(headers['x-content-type-options'], 'nosniff');
    assert.equal(headers['referrer-policy'], 'no-referrer');
    assert.equal(headers['set-cookie'], undefined);
    assert.equal(headers['cache-control'], 'no-cache');
  }
  const types = Object.fromEntries(await Promise.all(['/', '/js/main.js', '/css/base.css', '/icon.png'].map(async (path) => [path, (await raw(base, path)).headers['content-type']])));
  assert.deepEqual(types, { '/': 'text/html; charset=utf-8', '/js/main.js': 'text/javascript; charset=utf-8', '/css/base.css': 'text/css; charset=utf-8', '/icon.png': 'image/png' });
});

test('il percorso richiesto non arriva mai al disco', async (t) => {
  const { base } = await startNass(t);
  for (const path of ['/../package.json', '/js/../../package.json', '/%2e%2e/package.json', '/..%2fpackage.json', '/js/..%5c..%5cpackage.json', '/js', '/js/', '/css', '/index.html', '/js/main.js/', '/JS/main.js', '/js//main.js',
    '/js/main.js%00', '/.DS_Store', '/admin/index.html', '/constructor', '/__proto__', '/favicon.ico']) {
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
  const file = readFileSync(join(ROOT, 'js/main.js'));
  const plain = await raw(base, '/js/main.js');
  const zipped = await raw(base, '/js/main.js', { headers: { 'Accept-Encoding': 'br, gzip;q=0.8' } });
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(zipped.headers['content-encoding'], 'gzip');
  assert.ok(zipped.body.length < file.length);
  assert.deepEqual(gunzipSync(zipped.body), file);
  assert.equal(zipped.headers['vary'], 'Accept-Encoding');
  assert.equal(plain.headers['vary'], 'Accept-Encoding');
  assert.notEqual(plain.headers['etag'], zipped.headers['etag'], 'byte diversi, versioni diverse');
  assert.equal((await raw(base, '/js/main.js', { headers: { 'Accept-Encoding': 'gzip;q=0, identity' } })).headers['content-encoding'], undefined);
  assert.equal((await raw(base, '/icon.png', { headers: { 'Accept-Encoding': 'gzip' } })).headers['content-encoding'], undefined);

  const etag = plain.headers['etag']!;
  for (const known of [etag, `W/${etag}`, `"altro", ${etag}`, '*']) {
    const again = await raw(base, '/js/main.js', { headers: { 'If-None-Match': known } });
    assert.equal(again.status, 304, known);
    assert.equal(again.body.length, 0);
    assert.equal(again.headers['etag'], etag);
  }
  assert.equal((await raw(base, '/js/main.js', { headers: { 'If-None-Match': '"altro"' } })).status, 200);
  const head = await raw(base, '/js/main.js', { method: 'HEAD' });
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
  assert.deepEqual([...named].filter((path) => !known.has(path)), []);
  assert.deepEqual([...known].filter((path) => !named.has(path)), []);
});

test('nel codice non c\'è modo di trasformare un testo in HTML, né nulla che la CSP bloccherebbe', () => {
  const html = source('index.html');
  assert.ok(!/ style=| on\w+=|<style|<script(?! type="module" src=)/.test(html), 'stili o script dentro la pagina');
  for (const file of FILES.filter((name) => name.endsWith('.js'))) {
    const code = source(file).replace(/\/\*[\s\S]*?\*\//g, ''); // nei commenti ci sono i tipi, con i loro `import`
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|\beval\(|new Function|srcdoc|localStorage|\.cookie|setAttribute\('style'/.test(code), file);
    assert.ok(!/from '[^.]|import\('/.test(code), `${file}: solo moduli propri`);
    // Una frase con un nome utente o un indirizzo dentro un link: gli unici indirizzi sono quelli interni.
    for (const [, target] of code.matchAll(/href: [`']([^`']*)/g)) assert.ok(/^#\//.test(target!), `${file}: ${target}`);
  }
  for (const file of FILES.filter((name) => name.endsWith('.css'))) {
    for (const [, target] of source(file).matchAll(/url\(["']?([^"')]*)/g)) assert.ok(target!.startsWith('data:'), `${file}: ${target}`);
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
  assert.deepEqual([...new Set([...css.matchAll(/var\((--[\w-]+)/g)].map((match) => match[1]!))].filter((name) => !variables.has(name)).sort(), ['--c', '--w'], 'le sole variabili che arrivano dal codice');
});
