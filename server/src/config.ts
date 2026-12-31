import { resolve } from 'node:path';

export interface Config {
  dataDir: string;
  /** Id dell'archivio che deve trovarsi in `dataDir`. Se è un altro, o manca, il server si ferma invece di crearne uno nuovo. */
  serverId: string | null;
  /** `null` = tutte le interfacce. */
  host: string | null;
  port: number;
  /** HTTP in chiaro, solo su 127.0.0.1: per un reverse proxy sullo stesso computer e per i test. */
  httpPort: number | null;
  /** Certificato pubblico in più, usato solo per i nomi che copre. */
  tlsCert: string | null;
  tlsKey: string | null;
  /** Indirizzi "host:porta" da annunciare al posto di quelli rilevati. */
  advertise: string[];
  /** Sito dell'app, senza barra finale: rende gli inviti toccabili in qualunque chat. */
  siteUrl: string | null;
  setupCode: string | null;
  /** Un altro indirizzo al posto del servizio di notifica di Apple: serve solo alle prove. */
  pushUrl: string | null;
  /** La copia su un altro disco parte da sola ogni notte. La fa `nass-copia.timer`: qui serve solo a dire quando qualcosa non va. */
  nightlyCopy: boolean;
  minFreeBytes: number;
  /** Millisecondi minimi tra due segnali dal vivo alla stessa connessione; 0 nei test. */
  liveEvery: number;
  logLevel: 'debug' | 'info' | 'warn' | 'error' | 'silent';
}

export function readConfig(env: Record<string, string | undefined> = process.env): Config {
  const port = (name: string, fallback: number | null): number | null => {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 0 || value > 65535) throw new Error(`${name}: porta non valida (${raw})`);
    return value;
  };
  const level = env['NASS_LOG']?.trim() || 'info';
  if (!['debug', 'info', 'warn', 'error', 'silent'].includes(level)) throw new Error(`NASS_LOG: livello non valido (${level})`);
  const minFree = Number(env['NASS_MIN_FREE_MB']?.trim() || 1024);
  if (!Number.isFinite(minFree) || minFree < 0) throw new Error('NASS_MIN_FREE_MB: numero non valido');
  const tlsCert = env['NASS_TLS_CERT']?.trim() || null;
  const tlsKey = env['NASS_TLS_KEY']?.trim() || null;
  if (Boolean(tlsCert) !== Boolean(tlsKey)) throw new Error('NASS_TLS_CERT e NASS_TLS_KEY vanno indicati insieme');
  const siteUrl = env['NASS_SITE_URL']?.trim().replace(/\/+$/, '') || null;
  if (siteUrl && !/^https:\/\/[^\s?#]+$/.test(siteUrl)) throw new Error('NASS_SITE_URL: serve un indirizzo https://');
  return {
    dataDir: resolve(env['NASS_DATA_DIR']?.trim() || './data'),
    serverId: env['NASS_SERVER_ID']?.trim() || null,
    host: env['NASS_HOST']?.trim() || null,
    port: port('NASS_PORT', 8443)!,
    httpPort: port('NASS_HTTP_PORT', null),
    tlsCert,
    tlsKey,
    advertise: (env['NASS_ADVERTISE'] ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    siteUrl,
    setupCode: env['NASS_SETUP_CODE']?.trim() || null,
    pushUrl: null,
    nightlyCopy: Boolean(env['NASS_COPIA']?.trim()),
    minFreeBytes: minFree * 1024 * 1024,
    liveEvery: 2000,
    logLevel: level as Config['logLevel'],
  };
}
