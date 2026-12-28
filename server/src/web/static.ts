import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { joinModules } from './modules.ts';

// Mind nel browser: archivio, calendario, musica e amministrazione. La pagina si prepara all'avvio e resta in memoria: l'indirizzo richiesto è solo una chiave di questa tabella e
// non arriva mai al disco. È scritta in molti file, ma parte come uno solo di codice e uno di stile: con una rete lenta, da fuori casa, si aprirebbe in secondi e non in un attimo.

const ROOT = join(import.meta.dirname, '..', '..', 'admin');
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; media-src 'self'; frame-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";

interface Asset {
  type: string;
  tag: string;
  body: Buffer;
  /** Assente per ciò che è già compresso. */
  gzip: Buffer | null;
}

const tagOf = (bytes: string | Buffer): string => createHash('sha256').update(bytes).digest('base64url').slice(0, 22);

function assetOf(type: string, body: Buffer): Asset {
  return { type, tag: tagOf(body), body, gzip: type.startsWith('image/') ? null : gzipSync(body, { level: 9 }) };
}

interface Site {
  assets: Map<string, Asset>;
  /** Cambia se cambia qualunque cosa, e sta nell'indirizzo del codice e dello stile: così il browser li conserva senza richiederli, e dopo un aggiornamento del server ha quelli nuovi. */
  version: string;
}

function load(): Site {
  const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
  const files = readdirSync(join(ROOT, 'js'), { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.js'));
  const html = read('index.html');
  const sheets = [...html.matchAll(/^<link rel="stylesheet" href="([^"]+)">\n/gm)];
  const script = joinModules(new Map(files.map((file) => [`/js/${file}`, read(`js/${file}`)])), '/js/main.js');
  const style = sheets.map(([, path]) => read(path!)).join('\n');
  // Gli sfondi dei temi: li nomina lo stile, come se gli stessero accanto.
  const pictures = readdirSync(join(ROOT, 'sfondi')).filter((file) => /\.(jpg|svg)$/.test(file))
    .map((file): [string, Asset] => [`/${file}`, assetOf(file.endsWith('.svg') ? 'image/svg+xml' : 'image/jpeg', readFileSync(join(ROOT, 'sfondi', file)))]);
  const version = tagOf(html + script + style + pictures.map(([, { tag }]) => tag).join(''));
  const page = html.replace(sheets.map(([line]) => line).join(''), `<link rel="stylesheet" href="/${version}/mind.css">\n`).replace('"/js/main.js"', `"/${version}/mind.js"`);
  return {
    version,
    assets: new Map([
      ['/', assetOf('text/html; charset=utf-8', Buffer.from(page))],
      ['/mind.js', assetOf('text/javascript; charset=utf-8', Buffer.from(script))],
      ['/mind.css', assetOf('text/css; charset=utf-8', Buffer.from(style))],
      ['/icon.png', assetOf('image/png', readFileSync(join(ROOT, 'icon.png')))],
      ...pictures,
    ]),
  };
}

/** Null se un file della pagina è rovinato: i telefoni devono poter usare il server lo stesso. */
const SITE = ((): Site | null => {
  try {
    return load();
  } catch (error) {
    console.error('La pagina web non si può preparare:', error);
    return null;
  }
})();

const acceptsGzip = (header = ''): boolean =>
  header.toLowerCase().split(',').some((item) => {
    const [name, ...options] = item.split(';').map((part) => part.trim());
    return name === 'gzip' && !options.some((option) => /^q=0(\.0*)?$/.test(option));
  });
const knows = (header: string | undefined, etag: string): boolean =>
  header?.split(',').some((item) => item.trim() === '*' || item.trim().replace(/^W\//, '') === etag) ?? false;

export async function serveWeb(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
  res.setHeader('Content-Security-Policy', CSP);
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    // Il corpo non si legge: la connessione non si può riusare.
    res.writeHead(405, { Allow: 'GET, HEAD', Connection: 'close', 'Content-Type': 'text/plain; charset=utf-8' }).end('Questo indirizzo si può solo leggere.');
    return;
  }
  if (!SITE) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Un file di questa pagina è rovinato: installa di nuovo Mind sul server. L\'app sull\'iPhone funziona come prima.');
    return;
  }
  // Con la versione di prima, se intanto il server è stato aggiornato, si dà il file di adesso.
  const [, version, plain = path] = /^\/([\w-]{22})(\/[\w-]+\.(?:js|css|jpg|svg))$/.exec(path) ?? [];
  const asset = SITE.assets.get(plain);
  if (!asset) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end(req.method === 'HEAD' ? undefined : 'Questa pagina non esiste. Mind si apre dall\'indirizzo del server, senza nulla dopo la porta.');
    return;
  }
  const gzip = asset.gzip !== null && acceptsGzip(req.headers['accept-encoding'] as string | undefined);
  const etag = `"${asset.tag}${gzip ? '-gz' : ''}"`;
  // Senza la sua versione nell'indirizzo si conserva, ma si chiede sempre se è cambiato.
  res.setHeader('Cache-Control', version === SITE.version ? 'max-age=31536000, immutable' : 'no-cache');
  res.setHeader('ETag', etag);
  if (asset.gzip) res.setHeader('Vary', 'Accept-Encoding');
  if (knows(req.headers['if-none-match'], etag)) {
    res.writeHead(304).end();
    return;
  }
  const body = gzip ? asset.gzip! : asset.body;
  res.writeHead(200, { 'Content-Type': asset.type, 'Content-Length': body.length, ...(gzip ? { 'Content-Encoding': 'gzip' } : {}) });
  res.end(req.method === 'HEAD' ? undefined : body);
}
