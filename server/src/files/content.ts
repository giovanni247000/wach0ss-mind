import { open, type FileHandle } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { signedIn } from '../admin/users.ts';
import type { Ctx } from '../core/context.ts';
import { ApiError, notFound } from '../core/errors.ts';
import { signLink } from '../core/links.ts';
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
  /** Da mostrare nella pagina, se il tipo è tra quelli innocui. */
  inline?: boolean;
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

async function sendBytes(ctx: Ctx, { method, headers, query, res }: Req, sent: Sent): Promise<typeof HANDLED> {
  // Si apre prima di scrivere le intestazioni: se manca si può ancora rispondere con un errore. Il file aperto resta leggibile anche se intanto
  // viene sostituito o eliminato: chi sta scaricando finisce la versione che aveva cominciato.
  const file = await open(sent.path, 'r');
  try {
    const { size } = await file.stat();
    if (sent.size !== undefined && sent.size !== size) throw damaged(ctx, new Error(`${sent.path} è lungo ${size} byte invece di ${sent.size}`));
    const range = method === 'GET' && [undefined, sent.etag].includes(headers['if-range'] as string | undefined) ? parseRange(headers.range, size) : null;
    if (range === 'bad') {
      res.setHeader('Content-Range', `bytes */${size}`);
      throw new ApiError('range_not_satisfiable', 'Questa parte del file non esiste.');
    }
    const { start, end } = range ?? { start: 0, end: size - 1 };
    if (range) res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    if (sent.name !== undefined) res.setHeader('Content-Disposition', disposition(sent.name, sent.inline && SHOWN.has(sent.mime)));
    // Un PDF si guarda dentro la pagina di Mind, e in nessun'altra.
    res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
    res.writeHead(range ? 206 : 200, {
      // Con un indirizzo temporaneo lo chiede il browser da sé: senza `no-store` ne terrebbe una copia sul disco, anche dopo l'uscita.
      ETag: sent.etag, 'Cache-Control': query.has('ticket') ? 'private, no-store' : 'private, no-cache', 'Accept-Ranges': 'bytes', 'Content-Type': sent.mime, 'Content-Length': end - start + 1,
    });
    if (method !== 'HEAD' && size > 0) return await sendAll(ctx, res, bytesOf(file, start, end), sent.path);
    res.end();
    return HANDLED;
  } finally {
    await file.close().catch(() => {});
  }
}

/** Manda i byte fino in fondo: le intestazioni sono già partite. `what` è il nome da scrivere nel registro se qualcosa va storto. */
export async function sendAll(ctx: Ctx, res: ServerResponse, bytes: AsyncGenerator<Buffer>, what: string): Promise<typeof HANDLED> {
  try {
    // `pipeline` si ferma anche se il telefono sparisce; `.pipe()` lascerebbe il file aperto per sempre.
    await pipeline(bytes, res);
  } catch (error) {
    // Il telefono ha smesso di ascoltare: succede a ogni salto avanti in un brano.
    if (GONE.has((error as NodeJS.ErrnoException).code ?? '')) return HANDLED;
    // Un disco che non legge invece va saputo, e da qui in poi sembrerebbe un telefono sparito: la risposta è già interrotta.
    if (!(error instanceof ApiError)) ctx.log.error(`${what} non si riesce a leggere fino in fondo`, error);
    throw error;
  }
  return HANDLED;
}

/**
 * I byte da `start` a `end` compresi. Un disco che si guasta può darne meno di quelli promessi: l'errore chiude la connessione, perché tenendola
 * aperta la risposta successiva sembrerebbe la fine di questo file.
 */
export async function* bytesOf(file: FileHandle, start: number, end: number): AsyncGenerator<Buffer> {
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

/** Ciò che un browser può aprire da sé. Mai HTML, SVG o XML: girerebbero con l'indirizzo di Mind, e potrebbero agire al posto di chi li apre. */
const SHOWN = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif']);

/** Solo ASCII in `filename`, il nome vero in `filename*`. */
export function disposition(name: string, inline = false): string {
  const plain = name.replace(/[^\x20-\x7e]|["\\%]/gu, '_');
  const full = encodeURIComponent(name.toWellFormed()).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${inline ? 'inline' : 'attachment'}; filename="${plain}"; filename*=UTF-8''${full}`;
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
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    if (readableFile(ctx, req.user, file.id).rev === file.rev) throw damaged(ctx, error);
    return withFile(ctx, req, send);
  }
}

/** Può succedere a chi strappa un disco mentre ci si scrive. Riprovare non serve, e a chi legge va detto. */
function damaged(ctx: Ctx, error: unknown): ApiError {
  ctx.log.error('Il contenuto di un file manca, o è rovinato. Per l\'elenco: sudo nass controlla', error);
  return new ApiError('internal', 'Sul disco del server questo file è rovinato, o manca. Avvisa chi lo amministra.');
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
  router.get('/files/:id/content', 'link', (req) => {
    const one = <T extends string>(name: string, ...values: [T, ...T[]]): T | null => (req.query.has(name) ? check(name, oneOf(...values), req.query.get(name)) : null);
    const [player, inline] = [one('playable', '0', '1', 'aac') ?? '0', one('inline', '0', '1') === '1'];
    return withFile(ctx, req, async (file) => {
      const etag = `${file.id}-${file.rev}`;
      const original = { path: ctx.store.object(file.object), etag: `"${etag}"`, mime: file.mime, name: file.name, size: file.size, inline };
      if (player === '0') return sendFile(ctx, req, original);
      const { path, mime, size } = await prepared(ctx, req, file, ctx.media.playable(file, player === 'aac'));
      return sendFile(ctx, req, path === original.path ? original : { path, etag: `"${etag}-m4a"`, mime, name: `${splitExt(file.name).stem}.m4a`, size });
    });
  });

  router.post('/files/:id/link', 'user', (req) => signLink(`/files/${readableFile(ctx, req.user, req.params['id']!).id}/content`, req.session.id, ctx.now()));

  router.get('/files/:id/thumbnail', 'user', (req) => {
    const size = check('size', oneOf('small', 'large'), req.query.get('size') ?? 'small');
    return withFile(ctx, req, async (file) => {
      const path = await prepared(ctx, req, file, ctx.media.thumbnail(file, size));
      if (!path) throw notFound('Miniatura', 'trovata');
      return sendFile(ctx, req, { path, etag: `"${file.id}-${file.rev}"`, mime: 'image/jpeg' });
    });
  });
}
