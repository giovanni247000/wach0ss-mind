import { createPrivateKey, createSign, generateKeyPairSync, randomBytes, X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { createSecureContext, type SecureContext } from 'node:tls';

// Certificato autofirmato creato qui, senza dipendere dal comando openssl (manca in molte immagini Docker).
// L'app non lo valida per nome o scadenza: ne confronta l'impronta con quella del QR.

const tlv = (tag: number, ...parts: Uint8Array[]): Buffer => {
  const body = Buffer.concat(parts);
  let length: number[];
  if (body.length < 0x80) length = [body.length];
  else if (body.length < 0x100) length = [0x81, body.length];
  else length = [0x82, body.length >> 8, body.length & 0xff];
  return Buffer.concat([Uint8Array.from([tag, ...length]), body]);
};
const seq = (...parts: Uint8Array[]): Buffer => tlv(0x30, ...parts);
const octets = (...parts: Uint8Array[]): Buffer => tlv(0x04, ...parts);
const bits = (body: Uint8Array, unused = 0): Buffer => tlv(0x03, Uint8Array.from([unused]), body);
const utf8 = (text: string): Buffer => tlv(0x0c, Buffer.from(text, 'utf8'));
const TRUE = Uint8Array.from([0x01, 0x01, 0xff]);

function oid(dotted: string): Buffer {
  const [a, b, ...rest] = dotted.split('.').map(Number) as [number, number, ...number[]];
  const bytes = [a * 40 + b];
  for (const n of rest) {
    const chunk = [n & 0x7f];
    for (let v = n >>> 7; v > 0; v >>>= 7) chunk.unshift((v & 0x7f) | 0x80);
    bytes.push(...chunk);
  }
  return tlv(0x06, Uint8Array.from(bytes));
}

function ipBytes(ip: string): Buffer {
  if (isIP(ip) === 4) return Buffer.from(ip.split('.').map(Number));
  const [head = '', tail = ''] = ip.split('::');
  const groups = (part: string): number[] => (part ? part.split(':').map((g) => parseInt(g, 16)) : []);
  const start = groups(head);
  const end = groups(tail);
  const all = ip.includes('::') ? [...start, ...Array<number>(8 - start.length - end.length).fill(0), ...end] : start;
  return Buffer.from(all.flatMap((g) => [g >> 8, g & 0xff]));
}

export function selfSigned(commonName: string, hosts: string[]): { cert: string; key: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const algorithm = seq(oid('1.2.840.10045.4.3.2')); // ecdsa-with-SHA256
  const name = seq(tlv(0x31, seq(oid('2.5.4.3'), utf8(commonName))));
  const serial = randomBytes(16);
  serial[0] = (serial[0]! & 0x7f) | 0x40;
  // Inizio nel passato: al primo avvio l'orologio di un Raspberry può essere indietro di mesi.
  const validity = seq(tlv(0x17, Buffer.from('200101000000Z')), tlv(0x17, Buffer.from('491231235959Z')));
  const altNames = hosts.map((h) => (isIP(h) ? tlv(0x87, ipBytes(h)) : tlv(0x82, Buffer.from(h, 'ascii'))));
  const extension = (id: string, critical: boolean, value: Uint8Array): Buffer => seq(oid(id), ...(critical ? [TRUE] : []), octets(value));
  const extensions = seq(
    extension('2.5.29.19', true, seq()), // non è un'autorità
    extension('2.5.29.15', true, bits(Uint8Array.from([0x80]), 7)), // digitalSignature
    extension('2.5.29.37', false, seq(oid('1.3.6.1.5.5.7.3.1'))), // serverAuth
    extension('2.5.29.17', false, seq(...altNames)),
  );
  const tbs = seq(
    tlv(0xa0, tlv(0x02, Uint8Array.from([2]))),
    tlv(0x02, serial),
    algorithm,
    name,
    validity,
    name,
    publicKey.export({ type: 'spki', format: 'der' }) as Buffer,
    tlv(0xa3, extensions),
  );
  const signature = createSign('sha256').update(tbs).sign(privateKey);
  const der = seq(tbs, algorithm, bits(signature));
  const base64 = der.toString('base64').replace(/.{1,64}/g, '$&\n');
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${base64}-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
  };
}

export interface TlsMaterial {
  cert: string;
  key: string;
  /** SHA-256 del certificato, esadecimale minuscolo. */
  fingerprint: string;
}

export const fingerprintOf = (certPem: string): string => new X509Certificate(certPem).fingerprint256.replaceAll(':', '').toLowerCase();

export function loadTls(certPath: string, keyPath: string): TlsMaterial {
  const cert = readFileSync(certPath, 'utf8');
  const key = readFileSync(keyPath, 'utf8');
  if (!new X509Certificate(cert).checkPrivateKey(createPrivateKey(key))) throw new Error(`La chiave ${keyPath} non corrisponde al certificato ${certPath}`);
  return { cert, key, fingerprint: fingerprintOf(cert) };
}

/**
 * Certificato pubblico (Let's Encrypt, Tailscale) **in più** rispetto a quello del server: vale solo per i nomi che copre.
 * Chi si collega per indirizzo IP o con un nome `.local` continua a ricevere quello del server, di cui conosce l'impronta:
 * così rinnovare o aggiungere un certificato pubblico non scollega nessun telefono in casa.
 */
export class PublicCertificate {
  readonly fingerprint: string;
  #context: SecureContext;
  #x509: X509Certificate;

  constructor(certPath: string, keyPath: string) {
    const { cert, key, fingerprint } = loadTls(certPath, keyPath);
    this.fingerprint = fingerprint;
    this.#context = createSecureContext({ cert, key, minVersion: 'TLSv1.2' });
    this.#x509 = new X509Certificate(cert);
  }

  contextFor(name: string): SecureContext | undefined {
    return this.#x509.checkHost(name) ? this.#context : undefined;
  }
}

/** Certificato del server: lo crea al primo avvio e poi non lo cambia più, altrimenti ogni iPhone andrebbe ricollegato. */
export function ownTls(dataDir: string, commonName: string, hosts: string[]): TlsMaterial {
  const dir = join(dataDir, 'tls');
  const certPath = join(dir, 'cert.pem');
  const keyPath = join(dir, 'key.pem');
  if (!existsSync(certPath) || !existsSync(keyPath)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const made = selfSigned(commonName, hosts);
    writeFileSync(`${keyPath}.new`, made.key, { mode: 0o600 });
    writeFileSync(`${certPath}.new`, made.cert, { mode: 0o644 });
    renameSync(`${keyPath}.new`, keyPath);
    renameSync(`${certPath}.new`, certPath);
  }
  return loadTls(certPath, keyPath);
}
