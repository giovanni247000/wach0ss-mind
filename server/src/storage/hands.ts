import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fstatSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { must, type Computer } from './computer.ts';
import type { Identify } from './look.ts';
import type { Answer, Outcome } from './move.ts';
import { Stop, type Code, type MindData } from './protocol.ts';

// I processi che lavorano con i permessi del server. Root li avvia e li comanda, e nelle cartelle del server non mette mai mano.

/** Chi sposta i file: un passo alla volta, dicendo a che punto è. */
export interface Hand {
  ask<T>(step: string, args?: object, onProgress?: (done: number, total: number) => void): Promise<T>;
  /** Lo ferma dov'è. Ciò che stava facendo si può sempre riprendere. */
  stop(): void;
}

/** Che cosa dice una risposta: un risultato, oppure l'errore di chi lavorava. */
export function open(answer: Outcome): unknown {
  if ('result' in answer) return answer.result;
  if ('error' in answer) throw Object.assign(new Error(answer.error.message), { code: answer.error.code, from: answer.error.from });
  const { code, ...details } = answer.stop;
  throw new Stop(code as Code, details);
}

const MOVE = fileURLToPath(new URL('./move.ts', import.meta.url));
const NODE = ['--disable-warning=ExperimentalWarning', MOVE];

/** Con quale utente gira il server. */
async function serverUser(computer: Computer): Promise<{ uid: number; gid: number } | {}> {
  // Nelle prove non c'è nessun utente «nass», e non si è root.
  if (process.getuid?.() !== 0) return {};
  const [uid, gid] = [await must(computer, 'id', ['-u', 'nass']), await must(computer, 'id', ['-g', 'nass'])].map(Number);
  if (!uid || !gid) throw new Error('Non trovo l\'utente «nass»');
  return { uid, gid };
}

const ENV = { PATH: '/usr/bin:/bin', LC_ALL: 'C', NODE_ENV: 'production' };

/** Avvia un processo che resta acceso e risponde a un passo per volta. `files`: file già aperti da passargli, a partire dal numero 3. */
export async function takeHand(computer: Computer, files: number[] = []): Promise<Hand> {
  const child = spawn(process.execPath, NODE, { cwd: '/', env: ENV, stdio: ['pipe', 'pipe', 'inherit', ...files], ...(await serverUser(computer)) });
  let current: { resolve: (value: never) => void; reject: (error: Error) => void; onProgress?: (done: number, total: number) => void } | null = null;
  let ending: Error | null = null;
  const fail = (error: Error): void => {
    ending ??= error;
    current?.reject(ending);
    current = null;
  };
  child.on('error', fail);
  child.on('close', (code, signal) => fail(new Error(`Chi spostava i file si è fermato: ${signal ?? `uscita ${code}`}`)));
  child.stdin!.on('error', () => {});
  createInterface({ input: child.stdout! }).on('line', (line) => {
    const answer = JSON.parse(line) as Answer;
    if ('done' in answer) return current?.onProgress?.(answer.done, answer.total);
    const waiting = current;
    current = null;
    try {
      waiting?.resolve(open(answer) as never);
    } catch (error) {
      waiting?.reject(error as Error);
    }
  });
  return {
    ask: (step, args = {}, onProgress) =>
      new Promise((resolve, reject) => {
        if (ending) return reject(ending);
        current = { resolve, reject, ...(onProgress && { onProgress }) };
        child.stdin!.write(`${JSON.stringify({ step, args })}\n`);
      }),
    stop: () => void child.kill('SIGKILL'),
  };
}

/** Dove si copia un database per leggerlo. Non in /tmp, che spesso sta in memoria: quello di un archivio grande non ci starebbe. */
const DESK = '/var/tmp';
/** Una risposta è una riga corta. */
const MOST = 4096;
/** Quanto si aspetta, oltre al tempo di copiarlo da un disco lento. */
const PATIENCE = 30_000;

/**
 * Di chi è un archivio trovato su un disco; null se non si capisce. SQLite non è fatto per aprire come root un database scritto da chissà chi, e chi l'ha scritto
 * può averci messo di tutto: qualcosa che non finisce mai, o una risposta senza fine.
 */
export const identifier = (computer: Computer, patience = PATIENCE): Identify => async (database, log) => {
  const files = log === null ? [database] : [database, log];
  const size = files.reduce((sum, file) => sum + fstatSync(file).size, 0);
  const { bavail, bsize } = await statfs(DESK);
  if (bavail * bsize < size * 1.1 + 1e9) return null;
  const user = await serverUser(computer);
  const folder = `${DESK}/mind-${randomUUID()}`;
  const text = await new Promise<string | null>((resolve) => {
    const child = spawn(process.execPath, [...NODE, 'identify', folder, ...(log === null ? [] : ['log'])], { cwd: '/', env: ENV, stdio: ['ignore', 'pipe', 'inherit', ...files], ...user });
    const timer = setTimeout(() => child.kill('SIGKILL'), patience + size / 10_000);
    let text = '';
    child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
      text += chunk;
      if (text.length > MOST) child.kill('SIGKILL');
    });
    child.on('error', () => resolve(null));
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0 ? text : null);
    });
  });
  // La sua cartella la toglie da sé; se lo si è dovuto fermare, no. Anche qui con i suoi permessi: chi gira con lo stesso utente può averci messo mano.
  if (text === null) await computer.run('rm', ['-rf', folder], { ...('uid' in user ? { as: user } : {}) }).catch(() => {});
  return text === null ? null : (JSON.parse(text) as Omit<MindData, 'what' | 'part' | 'path' | 'ours'>);
};
