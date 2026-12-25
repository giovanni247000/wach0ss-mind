import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, sep } from 'node:path';
import { gzipSync } from 'node:zlib';

// Il pannello di amministrazione. I file si leggono tutti all'avvio: l'indirizzo richiesto è solo una chiave di questa tabella e non arriva mai al disco.

const ROOT = join(import.meta.dirname, '..', '..', 'admin');
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png',
};
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";

interface Asset {
  type: string;
  tag: string;
  body: Buffer;
  /** Assente per ciò che è già compresso. */
  gzip: Buffer | null;
}

function load(): Map<string, Asset> {
  const assets = new Map<string, Asset>();
  for (const file of readdirSync(ROOT, { recursive: true, encoding: 'utf8' })) {
    const type = TYPES[extname(file)];
    if (!type) continue;
    const body = readFileSync(join(ROOT, file));
    const path = `/${file.split(sep).join('/')}`;
    const tag = createHash('sha256').update(body).digest('base64url').slice(0, 22);
    assets.set(path === '/index.html' ? '/' : path, { type, tag, body, gzip: type.startsWith('image/png') ? null : gzipSync(body, { level: 9 }) });
  }
  return assets;
}
const ASSETS = load();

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
  const asset = ASSETS.get(path);
  if (!asset) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end(req.method === 'HEAD' ? undefined : 'Questa pagina non esiste. Il pannello di Mind si apre dall\'indirizzo del server, senza nulla dopo la porta.');
    return;
  }
  const gzip = asset.gzip !== null && acceptsGzip(req.headers['accept-encoding'] as string | undefined);
  const etag = `"${asset.tag}${gzip ? '-gz' : ''}"`;
  // Si conserva, ma si chiede sempre se è cambiato: dopo un aggiornamento del server il pannello deve essere quello nuovo.
  res.setHeader('Cache-Control', 'no-cache');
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
