import type { Db } from '../core/db.ts';
import type { PushKey } from '../notices/apns.ts';

export interface SettingValues {
  server_id: string;
  server_name: string;
  /** Indirizzo per collegarsi da fuori casa, "https://…". */
  remote_address: string | null;
  trash_days: number;
  allow_unclassified: boolean;
  /** Impronta del codice di configurazione, finché il server non ha un amministratore. */
  setup_code_hash: string | null;
  /** Ultima `nass copia` finita su un altro disco. */
  last_backup_at: number | null;
  /** Diverso in ogni copia di sicurezza: fa ripartire da capo chi si sincronizzava con un archivio più nuovo di quello rimesso. */
  sync_epoch: string | null;
  /** Da dove ripartono le revisioni di file e appuntamenti: lo scrive chi fa una copia, e conta solo se la si rimette (`NEXT_REV`). */
  rev_floor: number | null;
  /** La chiave con cui Apple consegna le notifiche. Non esce mai da qui: si può solo cambiarla o toglierla. */
  push_key: PushKey | null;
}

const DEFAULTS: SettingValues = {
  server_id: '',
  server_name: 'Mind',
  remote_address: null,
  trash_days: 30,
  allow_unclassified: true,
  setup_code_hash: null,
  last_backup_at: null,
  sync_epoch: null,
  rev_floor: null,
  push_key: null,
};

/** Impostazioni nel database, lette una volta e tenute in memoria. */
export class Settings {
  #db: Db;
  #cache = new Map<string, unknown>();

  constructor(db: Db) {
    this.#db = db;
    for (const row of db.all<{ key: string; value: string }>('SELECT key, value FROM settings')) this.#cache.set(row.key, JSON.parse(row.value));
  }

  get<K extends keyof SettingValues>(key: K): SettingValues[K] {
    return (this.#cache.has(key) ? this.#cache.get(key) : DEFAULTS[key]) as SettingValues[K];
  }

  /** Rilegge dal database: serve per ciò che il comando `nass` può cambiare mentre il server è acceso. */
  fresh<K extends keyof SettingValues>(key: K): SettingValues[K] {
    const row = this.#db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key);
    if (row) this.#cache.set(key, JSON.parse(row.value));
    else this.#cache.delete(key);
    return this.get(key);
  }

  set<K extends keyof SettingValues>(key: K, value: SettingValues[K]): void {
    this.#db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
    // La memoria cambia solo se la transazione va a buon fine.
    this.#db.afterCommit(() => this.#cache.set(key, value));
  }
}
