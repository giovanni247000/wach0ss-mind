import { createCipheriv, createDecipheriv, createHmac, hkdfSync } from 'node:crypto';
import type { Ctx } from '../core/context.ts';

// Un cursore dice solo "riparti da qui". È cifrato, così non racconta quante modifiche fanno gli altri, e legato a uno scopo
// (utente e filtri): ritoccato, o usato per un'altra richiesta, non si apre.

const NONCE = 12;
const TAG = 16;
const keys = new WeakMap<Ctx, { cipher: Buffer; nonce: Buffer }>();

function keysOf(ctx: Ctx): { cipher: Buffer; nonce: Buffer } {
  let pair = keys.get(ctx);
  if (!pair) {
    // L'identità del server non cambia mai: i cursori restano buoni anche dopo un riavvio.
    const bytes = Buffer.from(hkdfSync('sha256', ctx.tls!.key, '', 'nass cursor', 64));
    keys.set(ctx, (pair = { cipher: bytes.subarray(0, 32), nonce: bytes.subarray(32) }));
  }
  return pair;
}

export function sealCursor(ctx: Ctx, scope: string, value: unknown): string {
  const { cipher: key, nonce: secret } = keysOf(ctx);
  const text = Buffer.from(JSON.stringify(value));
  // Lo stesso punto dà sempre lo stesso cursore: chi ne confronta due capisce che non è cambiato nulla.
  const nonce = createHmac('sha256', secret).update(JSON.stringify([scope, text.toString()])).digest().subarray(0, NONCE);
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG }).setAAD(Buffer.from(scope));
  return Buffer.concat([nonce, cipher.update(text), cipher.final(), cipher.getAuthTag()]).toString('base64url');
}

/** Il valore dentro il cursore, o undefined se non è nato qui con lo stesso scopo. */
export function openCursor(ctx: Ctx, scope: string, cursor: string): unknown {
  const bytes = Buffer.from(cursor, 'base64url');
  // La decodifica salta i caratteri estranei: senza il confronto un cursore ritoccato passerebbe.
  if (bytes.length <= NONCE + TAG || bytes.toString('base64url') !== cursor) return undefined;
  try {
    const decipher = createDecipheriv('aes-256-gcm', keysOf(ctx).cipher, bytes.subarray(0, NONCE), { authTagLength: TAG });
    decipher.setAAD(Buffer.from(scope)).setAuthTag(bytes.subarray(-TAG));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(NONCE, -TAG)), decipher.final()]).toString());
  } catch {
    return undefined;
  }
}
