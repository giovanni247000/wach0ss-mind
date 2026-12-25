import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
let lastTime = 0;
let lastRandom = new Uint8Array(16);

/** ULID minuscolo: 10 caratteri di tempo e 16 casuali, crescente anche nello stesso millisecondo. */
export function newId(): string {
  const now = Date.now();
  if (now > lastTime) {
    lastTime = now;
    lastRandom = Uint8Array.from(randomBytes(16), (b) => b & 31);
  } else {
    // Stesso millisecondo, o orologio tornato indietro: si incrementa la parte casuale.
    let i = 15;
    while (i >= 0 && lastRandom[i] === 31) lastRandom[i--] = 0;
    if (i >= 0) lastRandom[i]!++;
    else lastTime++;
  }
  let time = '';
  let t = lastTime;
  for (let i = 0; i < 10; i++) {
    time = ALPHABET[t % 32]! + time;
    t = Math.floor(t / 32);
  }
  let random = '';
  for (const b of lastRandom) random += ALPHABET[b]!;
  return time + random;
}

export const isId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-hjkmnp-tv-z]{26}$/.test(value);

/** Codice da leggere e digitare: niente caratteri ambigui, gruppi separati da un trattino. */
export function newCode(groups: number, size: number): string {
  const alphabet = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
  const out: string[] = [];
  for (let g = 0; g < groups; g++) {
    let part = '';
    while (part.length < size) {
      const b = randomBytes(1)[0]!;
      if (b < 240) part += alphabet[b % 30]!; // 240 = 8 × 30: nessuna lettera è favorita
    }
    out.push(part);
  }
  return out.join('-');
}

export const normalizeCode = (code: string): string => code.toUpperCase().replace(/[^0-9A-Z]/g, '');
