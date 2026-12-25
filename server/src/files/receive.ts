import { createHash, type Hash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { ApiError, diskFull, isDiskFull } from '../core/errors.ts';

// I byte di un caricamento, dalla rete o da un disco al file `.part`. Chi può caricare si decide in uploads.ts, che cosa ne nasce in arrivals.ts.

/** I pezzi TLS sono da 16 KiB: scriverli a blocchi da 1 MiB dimezza il lavoro del processore. */
const BLOCK = 1024 * 1024;
/** Ogni quanto si mettono i byte al sicuro sul disco e si ricontrolla se si può continuare. */
const SYNC_EVERY = 64 * 1024 * 1024;
/** Quanto può stare ferma una connessione fuori dal corpo di un caricamento, come in app.ts. */
const IDLE = 10 * 60_000;

/** In millisecondi; le prove li accorciano. */
export const TIMES = {
  /** Un telefono sparito a metà invio non deve tenere occupato il caricamento per dieci minuti. */
  silence: 60_000,
  /** Ogni quanto dire "sto ancora lavorando" a chi aspetta: dopo 60 secondi senza un segno iOS rimanderebbe da capo il file intero. */
  sign: 15_000,
};

// ---------------------------------------------------------------- Uno alla volta

interface Turn {
  giveUp: () => void;
  done: Promise<void>;
}
const active = new Map<string, Turn>();

/**
 * Un solo lavoro alla volta per caricamento, e vince l'ultimo arrivato: chiede al precedente di smettere, aspetta che abbia finito di scrivere
 * e solo allora comincia. `giveUp` interrompe questo lavoro; senza, chi arriva dopo aspetta la fine.
 */
export async function exclusive<T>(id: string, work: () => Promise<T>, giveUp: () => void = () => {}): Promise<T> {
  for (let before = active.get(id); before; before = active.get(id)) {
    before.giveUp();
    await before.done;
  }
  const { promise: done, resolve } = Promise.withResolvers<void>();
  active.set(id, { giveUp, done });
  try {
    return await work();
  } finally {
    active.delete(id);
    resolve();
  }
}

/** Qualcuno sta ricevendo o chiudendo questo caricamento. */
export const isActive = (id: string): boolean => active.has(id);

/** Aspetta che nessuno ci stia più lavorando, senza interrompere chi lo sta facendo. */
export async function idle(id: string): Promise<void> {
  for (let turn = active.get(id); turn; turn = active.get(id)) await turn.done;
}

/** Da aspettare allo spegnimento, dopo le connessioni e prima di chiudere il database: chi sta registrando un file finisce. */
export async function uploadsIdle(): Promise<void> {
  while (active.size) await Promise.all([...active.values()].map((turn) => turn.done));
}

// ---------------------------------------------------------------- Impronta

interface Progress {
  /** `null` se il server si è riavviato a metà: lo stato di un'impronta non si può salvare, e alla fine si rilegge il file. */
  hash: Hash | null;
  /** Fin dove è arrivata l'impronta. */
  position: number;
  /** Byte scritti e non ancora al sicuro sul disco. */
  unsynced: number;
}
const progress = new Map<string, Progress>();

export const forgetProgress = (id: string): void => void progress.delete(id);

/** L'impronta del file completo, che adesso sta in `path`: già pronta, oppure rileggendolo. */
export async function finalHash({ id, size }: { id: string; size: number }, path: string): Promise<string> {
  const known = progress.get(id);
  progress.delete(id);
  if (known?.hash && known.position === size) return known.hash.digest('hex');
  const hash = createHash('sha256');
  // A pezzi piccoli: tra l'uno e l'altro il server risponde agli altri.
  for await (const chunk of createReadStream(path, { highWaterMark: 256 * 1024 })) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

// ---------------------------------------------------------------- Byte

const tooLarge = (): ApiError => new ApiError('too_large', 'Il file è più grande di quanto dichiarato. Ricomincia il caricamento.');

export interface Incoming {
  id: string;
  size: number;
  /** Il file `.part`. */
  path: string;
  /** Quanti byte ci sono già. */
  start: number;
  /** Da quale byte del file cominciano quelli che arrivano: al massimo `start`. */
  offset: number;
}

/** I byte della richiesta di un telefono: come `storeBytes`, ma chi tace troppo a lungo si scollega. */
export async function receive(req: IncomingMessage, incoming: Incoming, mayContinue: (missing: number) => Promise<void>): Promise<number> {
  if (incoming.offset + Number(req.headers['content-length'] ?? 0) > incoming.size) throw tooLarge();
  // Letto tutto il corpo, `req` risulta già chiusa: il tempo massimo di silenzio si rimette a posto dalla connessione.
  const { socket } = req;
  socket.setTimeout(TIMES.silence);
  try {
    // Senza `destroyOnReturn: false` un errore a metà chiuderebbe la connessione prima che il telefono legga la risposta.
    return await storeBytes(req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>, incoming, mayContinue);
  } finally {
    socket.setTimeout(IDLE);
  }
}

/**
 * Aggiunge al `.part` i byte che arrivano e restituisce quanti ce ne sono adesso. Va chiamata dentro `exclusive`.
 * Se la rete cade o il disco si riempie, ciò che è arrivato resta valido e si riparte da lì. `mayContinue` riceve quanti byte mancano e lancia
 * un errore se non si può andare avanti: si chiama all'inizio e ogni 64 MB.
 */
export async function storeBytes(chunks: AsyncIterable<Buffer>, { id, size, path, start, offset }: Incoming, mayContinue: (missing: number) => Promise<void>): Promise<number> {
  await mayContinue(size - start);

  let now = progress.get(id);
  if (now?.position !== start) progress.set(id, (now = { hash: start === 0 ? createHash('sha256') : null, position: start, unsynced: now?.unsynced ?? 0 }));
  const { hash } = now;
  const file = await open(path, start === 0 ? 'w' : 'r+', 0o600);
  let position = start;
  let blocks: Buffer[] = [];
  let pending = 0;
  const flush = async (): Promise<void> => {
    const block = Buffer.concat(blocks, pending);
    blocks = [];
    pending = 0;
    await writeAll(file, block, position, (written) => {
      position += written;
      now.unsynced += written;
    });
    if (now.unsynced < SYNC_EVERY) return;
    await file.datasync();
    now.unsynced = 0;
    await mayContinue(size - position);
  };

  try {
    // iOS in background sa inviare solo il file intero: i byte che ci sono già si leggono e si scartano.
    let known = start - offset;
    for await (let chunk of chunks) {
      if (known > 0) {
        const skipped = Math.min(known, chunk.length);
        known -= skipped;
        chunk = chunk.subarray(skipped);
      }
      if (!chunk.length) continue;
      if (now.position + chunk.length > size) throw tooLarge();
      hash?.update(chunk);
      now.position += chunk.length;
      blocks.push(chunk);
      pending += chunk.length;
      if (pending >= BLOCK) await flush();
    }
    await flush();
    return position;
  } catch (error) {
    if (error instanceof ApiError && error.code === 'too_large') {
      // Tenendo i primi `size` byte sembrerebbe tutto arrivato, e nascerebbe un file troncato.
      forgetProgress(id);
      await file.truncate(start);
      throw error;
    }
    await flush().catch(() => {});
    throw isDiskFull(error) ? diskFull() : error;
  } finally {
    await file.close();
  }
}

async function writeAll(file: FileHandle, block: Buffer, position: number, onWritten: (bytes: number) => void): Promise<void> {
  for (let done = 0; done < block.length; ) {
    // Può scrivere meno del richiesto, tipicamente quando il disco si sta riempiendo.
    const { bytesWritten } = await file.write(block, done, block.length - done, position + done);
    if (bytesWritten === 0) throw Object.assign(new Error('Il disco non accetta altri byte'), { code: 'ENOSPC' });
    onWritten(bytesWritten);
    done += bytesWritten;
  }
}
