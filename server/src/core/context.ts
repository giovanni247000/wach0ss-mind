import type { Config } from '../config.ts';
import type { Settings } from '../admin/settings.ts';
import type { Store } from '../files/store.ts';
import type { Live } from '../live/sse.ts';
import type { Push } from '../notices/push.ts';
import type { UploadNews } from '../notices/uploads.ts';
import type { Desk } from '../storage/desk.ts';
import type { TlsMaterial } from '../net/tls.ts';
import type { Bus } from './bus.ts';
import type { Db } from './db.ts';
import type { Log } from './log.ts';

/** Il minimo che serve per lavorare sul contenuto di un file. */
export interface Content {
  id: string;
  rev: number;
  object: string;
  kind: string;
  mime: string;
  ext: string;
  size: number;
}

/** Ciò che dipende da ffmpeg e simili. Senza quei programmi il server funziona lo stesso, con meno funzioni. */
export interface Media {
  readonly features: { thumbnails: boolean; media: boolean; transcode: boolean };
  /** Mette in coda l'analisi di un file nuovo o cambiato (durata, titolo, dimensioni, miniatura). */
  enqueue(fileId: string): void;
  /** Percorso di un JPEG, creato se manca; null se per quel file non si può. */
  thumbnail(file: Content, size: 'small' | 'large'): Promise<string | null>;
  /** Percorso di un audio che iOS sa leggere, convertito se serve. `always`: convertito comunque, per chi ne legge meno. */
  playable(file: Content, always?: boolean): Promise<{ path: string; mime: string; size: number }>;
  /** Butta le copie ricavate dal file. */
  forget(fileId: string): void;
  close(): Promise<void>;
}

/** Tutto ciò che serve ai moduli: lo riceve `register(router, ctx)`. */
export interface Ctx {
  config: Config;
  log: Log;
  db: Db;
  bus: Bus;
  live: Live;
  settings: Settings;
  store: Store;
  media: Media;
  disks: Desk;
  /** Gli iPhone a cui si scrive attraverso Apple. */
  push: Push;
  /** Chi vuole sapere dei file che arrivano. */
  news: UploadNews;
  /** Il certificato in uso; null finché il server non è partito. */
  tls: TlsMaterial | null;
  /** L'ora corrente; i test la possono spostare. */
  now(): number;
}
