import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { ApiError } from '../core/errors.ts';

// Argon2id con i parametri minimi consigliati da OWASP: circa 100 ms su un Raspberry Pi 4 e solo 19 MiB di memoria.
const MEMORY = 19456;
const PASSES = 2;
const LANES = 1;
const LENGTH = 32;

// `argon2` usa gli stessi quattro thread della lettura dei file: una raffica di accessi fermerebbe musica e caricamenti per tutti.
const AT_ONCE = 2;
const QUEUE = 16;
let running = 0;
const waiting: (() => void)[] = [];

async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (running < AT_ONCE) running++;
  else {
    if (waiting.length >= QUEUE) throw new ApiError('rate_limited', 'Troppi accessi insieme. Riprova tra qualche secondo.', { retry_after: 5 });
    await new Promise<void>((resolve) => waiting.push(resolve)); // chi finisce cede il proprio posto
  }
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

function derive(password: string, salt: Uint8Array, memory: number, passes: number, parallelism: number, tagLength: number): Promise<Buffer> {
  return inTurn(
    () =>
      new Promise((resolve, reject) => {
        argon2('argon2id', { message: Buffer.from(password.normalize('NFC'), 'utf8'), nonce: salt, memory, passes, parallelism, tagLength }, (error, key) =>
          error ? reject(error) : resolve(key),
        );
      }),
  );
}

const b64 = (data: Uint8Array): string => Buffer.from(data).toString('base64').replace(/=+$/, '');

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, MEMORY, PASSES, LANES, LENGTH);
  return `$argon2id$v=19$m=${MEMORY},t=${PASSES},p=${LANES}$${b64(salt)}$${b64(key)}`;
}

/** Hash di nessuna password: tiene uguale il tempo di risposta quando l'utente non esiste. */
const NOBODY = `$argon2id$v=19$m=${MEMORY},t=${PASSES},p=${LANES}$${b64(Buffer.alloc(16, 7))}$${b64(Buffer.alloc(LENGTH))}`;

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  const match = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([^$]+)\$([^$]+)$/.exec(stored ?? NOBODY);
  if (!match) return false;
  const expected = Buffer.from(match[5]!, 'base64');
  const key = await derive(password, Buffer.from(match[4]!, 'base64'), Number(match[1]), Number(match[2]), Number(match[3]), expected.length);
  return timingSafeEqual(key, expected) && stored !== null;
}
