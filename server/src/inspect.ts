import { existsSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { isPrivate } from './access/grants.ts';
import { Hold } from './anchor.ts';
import { asOwner, DAMAGED, digestOf, lostObjects, objectNames, objectPath, peek, Refusal, sizeOf, type Progress } from './backup.ts';
import { isId } from './core/ids.ts';
import { typeOf } from './media/kinds.ts';

// `nass controlla`: ogni file ha il suo contenuto? E ogni contenuto il suo file? Legge soltanto, anche a server acceso.

export interface Broken {
  /** Il nome del file. Di quelli privati si dice solo di chi sono, come nel registro delle attività. */
  label: string;
  path: string;
  why: 'missing' | 'size' | 'content';
}

export interface Orphan {
  path: string;
  size: number;
  modifiedAt: number;
  mime: string;
}

export interface Findings {
  files: number;
  bytes: number;
  /** Errori nella struttura del database. */
  database: string[];
  broken: Broken[];
  /** Contenuti senza un file, in `objects/` e poi in `lost/`, dove la pulizia notturna li tiene 30 giorni. */
  orphans: Orphan[];
  lost: Orphan[];
}

/** `full`: rilegge ogni contenuto e ne ricalcola l'impronta. Senza, si guarda solo che ci sia e che la dimensione sia giusta. */
export async function inspect(dataDir: string, full: boolean, progress: Progress = () => {}): Promise<Findings> {
  const hold = new Hold();
  hold.add(realpathSync(dataDir), () => new Refusal(`Il disco di ${dataDir} si è staccato. Ricollegalo e ripeti il comando.`));
  try {
    return await compare(dataDir, full, (...numbers) => {
      hold.check();
      progress(...numbers);
    }, () => hold.doubt());
  } catch (error) {
    if (!(error instanceof Refusal)) await hold.doubt();
    throw error;
  } finally {
    hold.close();
  }
}

/** `doubt`: qualcosa non si legge, e prima di crederci si guarda se il disco c'è ancora. */
async function compare(dataDir: string, full: boolean, progress: Progress, doubt: () => Promise<void>): Promise<Findings> {
  const look = <T>(read: (db: DatabaseSync) => T): T => asOwner(dataDir, () => peek(join(dataDir, 'nass.db'), read));
  const { database, items } = look((db) => ({
    database: [
      ...db.prepare('PRAGMA quick_check').all().map((row) => String(row['quick_check'])).filter((line) => line !== 'ok'),
      ...db.prepare('PRAGMA foreign_key_check').all().map((row) => `una riga di "${String(row['table'])}" si riferisce a qualcosa che non c'è`),
    ],
    items: db.prepare('SELECT object, size, sha256 FROM files ORDER BY substr(object, -2), object').all() as unknown as { object: string; size: number; sha256: string }[],
  }));
  const total = items.reduce((sum, item) => sum + item.size, 0);
  const suspects: { object: string; why: Broken['why'] }[] = [];
  let [files, bytes] = [0, 0];
  for (const { object, size, sha256 } of items) {
    const at = objectPath(dataDir, object);
    const found = sizeOf(at);
    // In una copia ciò che è rovinato sta con un altro nome.
    if (found === null) suspects.push({ object, why: existsSync(at + DAMAGED) ? 'content' : 'missing' });
    else if (found !== size) suspects.push({ object, why: 'size' });
    else if (full && (await digestOf(at)) !== sha256) suspects.push({ object, why: 'content' });
    progress(++files, items.length, (bytes += size), total);
  }

  if (suspects.length) await doubt();

  const wanted = new Set(items.map((item) => item.object));
  // Intanto il server lavora: prima di dire che qualcosa non va si guarda com'è adesso.
  const { broken, strays } = look((db) => {
    const labelOf = labels(db);
    const known = db.prepare('SELECT 1 FROM files WHERE object = ? UNION ALL SELECT 1 FROM uploads WHERE id = ? AND file_id IS NULL');
    return {
      broken: suspects.flatMap(({ object, why }) => {
        const label = labelOf(object);
        return label ? [{ label, path: objectPath(dataDir, object), why }] : [];
      }),
      strays: objectNames(dataDir).filter((name) => isId(name) && !wanted.has(name) && !known.get(name, name)).map((id) => objectPath(dataDir, id)),
    };
  });
  return { files, bytes, database, broken, orphans: await describe(strays), lost: await describe(lostObjects(dataDir)) };
}

/** Come chiamare il file di un contenuto parlando con chi amministra; null se nessun file lo usa più. */
export function labels(db: DatabaseSync): (object: string) => string | null {
  const file = db.prepare(
    `SELECT CASE WHEN ${isPrivate()} THEN 'un file privato di ' || u.display_name ELSE '«' || f.name || '»' END AS label
     FROM files f JOIN users u ON u.id = f.owner_id WHERE f.object = ?`,
  );
  return (object) => (file.get(object)?.['label'] as string | undefined) ?? null;
}

/** Data, dimensione e tipo: quanto basta per capire che cos'è un contenuto di cui si è perso il nome. */
async function describe(paths: string[]): Promise<Orphan[]> {
  const found: Orphan[] = [];
  for (const path of paths) {
    const info = statSync(path, { throwIfNoEntry: false });
    if (info) found.push({ path, size: info.size, modifiedAt: info.mtimeMs, mime: (await typeOf(path, '', null)).mime });
  }
  return found;
}
