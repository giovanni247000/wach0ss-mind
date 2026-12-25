import { mkdirSync } from 'node:fs';
import { open, rename, rm, stat, statfs } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { newId } from '../core/ids.ts';

/**
 * I contenuti su disco. Un oggetto non cambia mai dopo essere stato scritto: nome, classi e cartelle vivono solo nel database.
 * I percorsi derivano dagli id, mai da testo scritto dagli utenti.
 */
export class Store {
  readonly dir: string;
  /** Le cartelle di `objects/` il cui nome è già al sicuro sul disco. */
  #settled = new Set<string>();

  constructor(dataDir: string) {
    this.dir = dataDir;
    for (const sub of ['objects', 'uploads', 'cache/thumbs', 'cache/audio', 'backups', 'lost']) mkdirSync(join(dataDir, sub), { recursive: true, mode: 0o700 });
  }

  object(id: string): string {
    return join(this.dir, 'objects', id.slice(-2), id);
  }

  part(uploadId: string): string {
    return join(this.dir, 'uploads', `${uploadId}.part`);
  }

  /** Dove si mettono da parte gli oggetti senza riga: `day` è AAAAMMGG, il giorno in cui sono stati spostati. */
  lost(day = '', id = ''): string {
    return join(this.dir, 'lost', day, id);
  }

  /** Copie ricavate dai file: si possono sempre rifare. `work` è per quelle non ancora finite. */
  cache(kind: 'thumbs' | 'audio' | 'work', name = ''): string {
    return join(this.dir, 'cache', kind, name);
  }

  /**
   * Trasforma un caricamento finito in un oggetto definitivo e ne restituisce l'id.
   * L'ordine conta: prima i dati al sicuro sul disco, poi il nome. La riga nel database si scrive solo dopo.
   */
  async adopt(partPath: string, id = newId()): Promise<string> {
    const target = this.object(id);
    const folder = dirname(target);
    if (mkdirSync(folder, { recursive: true, mode: 0o700 })) this.#settled.delete(folder);
    const file = await open(partPath, 'r+');
    try {
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(partPath, target);
    await syncDir(folder);
    // Anche la cartella può essere appena nata: senza questo, un'interruzione di corrente la farebbe sparire con ciò che contiene.
    if (!this.#settled.has(folder)) {
      await syncDir(dirname(folder));
      this.#settled.add(folder);
    }
    return id;
  }

  /** Un oggetto che non c'è già più va bene lo stesso. */
  async remove(object: string): Promise<void> {
    await rm(this.object(object), { force: true });
  }

  async sizeOf(path: string): Promise<number | null> {
    try {
      return (await stat(path)).size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async disk(): Promise<{ total: number; free: number }> {
    const info = await statfs(this.dir);
    return { total: info.blocks * info.bsize, free: info.bavail * info.bsize };
  }
}

// Rende definitivo anche il cambio di nome, non solo il contenuto. Alcuni dischi di rete non lo permettono.
async function syncDir(path: string): Promise<void> {
  const dir = await open(path, 'r');
  try {
    await dir.sync();
  } catch (error) {
    if (!['EINVAL', 'ENOTSUP', 'EPERM', 'EISDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  } finally {
    await dir.close();
  }
}
