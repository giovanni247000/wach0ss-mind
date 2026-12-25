import { open, type FileHandle } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { signedIn } from '../admin/users.ts';
import type { Ctx } from '../core/context.ts';
import { ApiError, notFound } from '../core/errors.ts';
import { splitExt } from '../core/names.ts';
import { HANDLED, type Req, type Router } from '../core/router.ts';
import { check, oneOf } from '../core/validate.ts';
import { readableFile, type StoredFile } from './model.ts';

// I byte dei file: contenuto e miniature (docs/API.md, 5.5 e 5.6).

const BLOCK = 256 * 1024;

interface Sent {
  path: string;
  /** Con le virgolette: `"<id>-<rev>"`. */
  etag: string;
  mime: string;
  /** Il nome con cui salvarlo. Senza, è un'immagine da mostrare. */
  name?: string;
  /** Quanto deve essere lungo, se si sa: un contenuto troncato non va mai spacciato per intero. */
  size?: number;
}

/** Invia un file intero o l'intervallo chiesto. Il permesso va controllato PRIMA: anche un 304 direbbe che il file esiste. */
async function sendFile(ctx: Ctx, req: Req, sent: Sent): Promise<typeof HANDLED> {
  const { res, headers } = req;
  if (!isListed(headers['if-none-match'], sent.etag)) return sendBytes(ctx, req, sent);
  res.writeHead(304, { ETag: sent.etag, 'Cache-Control': 'private, no-cache' }).end();
  return HANDLED;
}

async function sendBytes(ctx: Ctx, { method, headers, res }: Req, sent: Sent): Promise<typeof HANDLED> {
  // Si apre prima di scrivere le intestazioni: se manca si può ancora rispondere con un errore. Il file aperto resta leggibile anche se intanto
  // viene sostituito o eliminato: chi sta scaricando finisce la versione che aveva cominciato.
  const file = await open(sent.path, 'r');
  try {
    const { size } = await file.stat();
    if (sent.size !== undefined && sent.size !== size) throw new Error(`${sent.path} è lungo ${size} byte invece di ${sent.size}`);
    const range = method === 'GET' && [undefined, sent.etag].includes(headers['if-range'] as string | undefined) ? parseRange(headers.range, size) : null;
    if (range === 'bad') {
      res.setHeader('Content-Range', `bytes */${size}`);
      throw new ApiError('range_not_satisfiable', 'Questa parte del file non esiste.');
    }
    const { start, end } = range ?? { start: 0, end: size - 1 };
    if (range) res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    if (sent.name !== undefined) res.setHeader('Content-Disposition', disposition(sent.name));
    res.writeHead(range ? 206 : 200, {
      ETag: sent.etag, 'Cache-Control': 'private, no-cache', 'Accept-Ranges': 'bytes', 'Content-Type': sent.mime, 'Content-Length': end - start + 1,
    });
    // `pipeline` si ferma anche se il telefono sparisce; `.pipe()` lascerebbe il file aperto per sempre.
    if (method === 'HEAD' || size === 0) res.end();
    else await pipeline(bytesOf(file, start, end), res);
  } catch (error) {
    // Il telefono ha smesso di ascoltare: succede a ogni salto avanti in un brano.
    if (GONE.has((error as NodeJS.ErrnoException).code ?? '')) return HANDLED;
    // Un disco che non legge invece va saputo, e da qui in poi sembrerebbe un telefono sparito: la risposta è già interrotta.
    if (res.headersSent) ctx.log.error(`${sent.path} non si riesce a leggere fino in fondo`, error);
    throw error;
  } finally {
    await file.close().catch(() => {});
  }
  return HANDLED;
}

/**
 * I byte da `start` a `end` compresi. Un disco che si guasta può darne meno di quelli promessi: l'errore chiude la connessione, perché tenendola
 * aperta la risposta successiva sembrerebbe la fine di questo file.
 */
async function* bytesOf(file: FileHandle, start: number, end: number): AsyncGenerator<Buffer> {
  for (let at = start; at <= end; ) {
    const size = Math.min(BLOCK, end - at + 1);
    const { bytesRead, buffer } = await file.read(Buffer.allocUnsafe(size), 0, size, at);
    if (bytesRead === 0) throw new Error('Il contenuto finisce prima del previsto');
    at += bytesRead;
    yield buffer.subarray(0, bytesRead);
  }
}

const GONE = new Set(['ERR_STREAM_PREMATURE_CLOSE', 'ERR_STREAM_DESTROYED', 'ERR_STREAM_UNABLE_TO_PIPE', 'ECONNRESET', 'EPIPE']);

/** `null` = tutto il file (intervallo assente, multiplo o scritto male: ignorarlo è sempre permesso), `'bad'` = 416. */
function parseRange(header: string | undefined, size: number): { start: number; end: number } | null | 'bad' {
  const [, first, last] = /^bytes=(\d*)-(\d*)$/i.exec(header ?? '') ?? [];
  if ((!first && !last) || size === 0) return null;
  if (!first) return Number(last) === 0 ? 'bad' : { start: Math.max(0, size - Number(last)), end: size - 1 };
  if (last && Number(last) < Number(first)) return null;
  return Number(first) >= size ? 'bad' : { start: Number(first), end: last ? Math.min(Number(last), size - 1) : size - 1 };
}

const isListed = (header: string | undefined, etag: string): boolean =>
  header?.trim() === '*' || (header ?? '').split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag);

/** Solo ASCII in `filename`, il nome vero in `filename*`. */
function disposition(name: string): string {
  const plain = name.replace(/[^\x20-\x7e]|["\\%]/gu, '_');
  const full = encodeURIComponent(name.toWellFormed()).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${plain}"; filename*=UTF-8''${full}`;
}

/**
 * Trova il file e lo invia. Tra la riga e il disco può passare una sostituzione, che butta il contenuto di prima:
 * se il contenuto non c'è più si rilegge la riga, che dirà qual è quello nuovo, o che il file è stato eliminato.
 */
async function withFile(ctx: Ctx, req: Req, send: (file: StoredFile) => Promise<typeof HANDLED>): Promise<typeof HANDLED> {
  const file = readableFile(ctx, req.user, req.params['id']!);
  try {
    return await send(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || readableFile(ctx, req.user, file.id).rev === file.rev) throw error;
    return withFile(ctx, req, send);
  }
}

/**
 * Aspetta una copia ricavata dal file. Intanto può essere cambiato tutto: sessione, permesso e contenuto si controllano di nuovo, comunque sia andata.
 * Anche un errore direbbe che il file esiste a chi non può più vederlo.
 */
async function prepared<T>(ctx: Ctx, req: Req, file: StoredFile, copy: Promise<T>): Promise<T> {
  const [outcome] = await Promise.allSettled([copy]);
  signedIn(ctx, req);
  if (readableFile(ctx, req.user, file.id).rev !== file.rev) throw Object.assign(new Error('Il contenuto è cambiato durante l\'attesa'), { code: 'ENOENT' });
  if (outcome.status === 'rejected') throw outcome.reason;
  return outcome.value;
}

export function register(router: Router, ctx: Ctx): void {
  router.get('/files/:id/content', 'user', (req) => {
    const isPlayer = req.query.has('playable') && check('playable', oneOf('0', '1'), req.query.get('playable')) === '1';
    return withFile(ctx, req, async (file) => {
      const etag = `${file.id}-${file.rev}`;
      const original = { path: ctx.store.object(file.object), etag: `"${etag}"`, mime: file.mime, name: file.name, size: file.size };
      if (!isPlayer) return sendFile(ctx, req, original);
      const { path, mime, size } = await prepared(ctx, req, file, ctx.media.playable(file));
      return sendFile(ctx, req, path === original.path ? original : { path, etag: `"${etag}-m4a"`, mime, name: `${splitExt(file.name).stem}.m4a`, size });
    });
  });

  router.get('/files/:id/thumbnail', 'user', (req) => {
    const size = check('size', oneOf('small', 'large'), req.query.get('size') ?? 'small');
    return withFile(ctx, req, async (file) => {
      const path = await prepared(ctx, req, file, ctx.media.thumbnail(file, size));
      if (!path) throw notFound('Miniatura', 'trovata');
      return sendFile(ctx, req, { path, etag: `"${file.id}-${file.rev}"`, mime: 'image/jpeg' });
    });
  });
}
