import { chmodSync, chownSync, existsSync, linkSync, mkdirSync, realpathSync, rmSync, utimesSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { isPrivate } from './access/grants.ts';
import { Hold } from './anchor.ts';
import { asOwner, checkSpace, explained, inLanes, isBare, isCopy, isUnreadable, objectPath, peek, pour, Refusal, type Losses, type Progress } from './backup.ts';
import { Names } from './core/names.ts';
import { nearest, unplugged } from './disks.ts';

// `nass esporta`: cartelle normali con i nomi veri, per usare i file senza Mind.

/** In `missing` e `damaged` ci sono i nomi dei file. */
export interface Exported extends Losses {
  files: number;
  bytes: number;
  /** I file esportati sono gli stessi dell'archivio con un secondo nome: non occupano altro spazio. */
  linked: boolean;
  /** Quanti restano fuori perché sono nel cestino. */
  trashed: number;
}

interface Item {
  id: string;
  object: string;
  name: string;
  size: number;
  sha256: string;
  modified_at: number;
  owner_id: string;
  secret: 0 | 1;
  class_id: string | null;
  subclass_id: string | null;
  placed: 0 | 1;
  folder_id: string | null;
  /** Il nome già scelto, se il contenuto è da cercare di nuovo. */
  target?: string;
}

/** Una cartella da creare. Due con lo stesso nome restano due: le distingue l'id. */
interface Place {
  id: string;
  name: string;
  parent: Place | null;
}

/** Dove va ogni file. Per classe: Classe › Sottoclasse, se ce n'è una, › file, e quelli privati dentro una cartella con il nome della persona. Per utente: Persona › le sue cartelle › file. */
function layout(db: DatabaseSync, by: 'class' | 'user'): (item: Item) => Place {
  const table = (sql: string): Map<string, { name: string; parent_id?: string | null }> => new Map(db.prepare(sql).all().map((row) => [String(row['id']), row as { name: string }]));
  const classes = table('SELECT id, name FROM classes');
  const subclasses = table('SELECT id, name FROM subclasses');
  const people = table('SELECT id, display_name AS name FROM users');
  const folders = table('SELECT id, name, parent_id FROM folders');
  const folder = (id: string, root: Place): Place => {
    const { name, parent_id } = folders.get(id)!;
    return { id, name, parent: parent_id ? folder(parent_id, root) : root };
  };
  return (item) => {
    const owner = people.get(item.owner_id)!.name;
    if (by === 'user') {
      const root = { id: item.owner_id, name: owner, parent: null };
      if (!item.placed) return { id: `${root.id} da sistemare`, name: 'Da sistemare', parent: root };
      return item.folder_id === null ? root : folder(item.folder_id, root);
    }
    const klass: Place = { id: item.class_id ?? '', name: item.class_id === null ? 'Senza classe' : classes.get(item.class_id)!.name, parent: null };
    const place = item.subclass_id === null ? klass : { id: item.subclass_id, name: subclasses.get(item.subclass_id)!.name, parent: klass };
    return item.secret ? { id: `${place.id} ${item.owner_id}`, name: owner, parent: place } : place;
  };
}

const itemsOf = (db: DatabaseSync, username: string | null): Item[] =>
  db.prepare(
    `SELECT i.*, (SELECT s.id FROM file_subclasses y JOIN subclasses s ON s.id = y.subclass_id WHERE y.file_id = i.id AND s.class_id = i.class_id ORDER BY s.position LIMIT 1) AS subclass_id
     FROM (SELECT f.id, f.object, f.name, f.size, f.sha256, f.modified_at, f.created_at, f.owner_id, ${isPrivate()} AS secret, p.file_id IS NOT NULL AS placed, p.folder_id,
       (SELECT x.class_id FROM file_classes x JOIN classes c ON c.id = x.class_id WHERE x.file_id = f.id ORDER BY c.scope <> 'personal', x.position LIMIT 1) AS class_id
     FROM files f JOIN users u ON u.id = f.owner_id LEFT JOIN placements p ON p.file_id = f.id AND p.user_id = f.owner_id
     WHERE f.trashed_at IS NULL AND u.username = ifnull(?, u.username)) i ORDER BY i.created_at, i.id`,
  ).all(username) as unknown as Item[];

/** Il contenuto che questi file hanno adesso; quelli eliminati intanto non ci sono. */
const contentsOf = (dataDir: string, items: Item[]): Map<string, Partial<Item>> =>
  asOwner(dataDir, () => peek(join(dataDir, 'nass.db'), (db) => {
    const find = db.prepare('SELECT object, size, sha256, modified_at FROM files WHERE id = ? AND trashed_at IS NULL');
    return new Map(items.flatMap(({ id }) => { const row = find.get(id); return row ? [[id, row as Partial<Item>]] : []; }));
  }));

// ---------------------------------------------------------------- Esportazione

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? '';

/** Con `sudo`, cartelle e copie sono di chi ha dato il comando. Mai i collegamenti: hanno un proprietario solo, e il server non leggerebbe più l'originale. */
function give(path: string): void {
  const { SUDO_UID, SUDO_GID } = process.env;
  if (process.getuid?.() === 0 && SUDO_UID && SUDO_GID) chownSync(path, Number(SUDO_UID), Number(SUDO_GID));
}

/** La data di modifica torna quella vera. Se è fuori da ciò che il disco sa scrivere, pazienza. */
function date(path: string, at: number): void {
  try {
    utimesSync(path, at / 1000, at / 1000);
  } catch {
    // Il file c'è ed è intero.
  }
}

/** Sullo stesso disco un file può avere due nomi: l'esportazione è immediata e non occupa spazio. */
function canLink(source: string, folder: string): boolean {
  const probe = join(folder, '.nass');
  try {
    linkSync(source, probe);
    return true;
  } catch {
    return false;
  } finally {
    rmSync(probe, { force: true });
  }
}

export async function exportFiles(dataDir: string, folder: string, by: 'class' | 'user', username: string | null, progress: Progress = () => {}): Promise<Exported> {
  const hold = new Hold();
  const pulled = (which: string) => (): Refusal => new Refusal(`Il disco di ${which} si è staccato. Ricollegalo e ripeti il comando, con una cartella nuova.`);
  try {
    checkFolder(dataDir, folder);
    const { items, placeOf, trashed } = asOwner(dataDir, () => peek(join(dataDir, 'nass.db'), (db) => plan(db, by, username)));
    if (!existsSync(folder)) {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      give(folder);
    }
    hold.add(realpathSync(dataDir), pulled(dataDir));
    hold.add(realpathSync(folder), pulled(folder));
    const told: Progress = (...numbers) => {
      hold.check();
      progress(...numbers);
    };
    const sample = items.find((item) => existsSync(objectPath(dataDir, item.object)));
    const linked = sample !== undefined && canLink(objectPath(dataDir, sample.object), folder);
    if (!linked) await checkSpace(folder, items.map((item) => item.size));
    const result: Exported = { files: 0, bytes: 0, linked, trashed, missing: [], damaged: [] };

    const names = new Names();
    const paths = new Map<string, string>();
    /** La cartella vera di un posto: nasce la prima volta che serve. Se il percorso è troppo lungo per il disco ci si ferma a quella sopra. */
    const open = ({ id, name, parent }: Place): string => {
      const above = parent ? open(parent) : folder;
      while (!paths.has(id)) {
        const path = join(above, names.pick(above, name));
        try {
          mkdirSync(path, { mode: 0o700 });
          give(path);
          paths.set(id, path);
        } catch (error) {
          if (codeOf(error) === 'ENAMETOOLONG') paths.set(id, above);
          else if (codeOf(error) !== 'EEXIST') throw error;
        }
      }
      return paths.get(id)!;
    };

    const total = items.reduce((sum, item) => sum + item.size, 0);
    let [done, bytes] = [0, 0];
    let gone: Item[] = [];
    const bring = async (item: Item): Promise<void> => {
      const source = objectPath(dataDir, item.object);
      for (let parent = open(placeOf(item)); ; ) {
        const target = item.target ?? join(parent, names.pick(parent, item.name));
        delete item.target;
        try {
          if (linked) {
            linkSync(source, target);
            // Chi lo modificasse da qui rovinerebbe l'originale: si può leggere, copiare ed eliminare, ma non riscrivere.
            chmodSync(target, 0o444);
          } else {
            if ((await pour(source, target, 'wx')) !== item.sha256) result.damaged.push(item.name);
            give(target);
          }
          date(target, item.modified_at);
          result.files++;
          result.bytes += item.size;
          break;
        } catch (error) {
          // Il disco trova uguali due nomi che qui sembrano diversi: se ne prova un altro.
          if (codeOf(error) === 'EEXIST') continue;
          if (codeOf(error) === 'ENAMETOOLONG' && parent !== folder) {
            parent = dirname(parent);
            continue;
          }
          rmSync(target, { force: true });
          if (!isUnreadable(error, source)) throw error;
          item.target = target;
          gone.push(item);
          return;
        }
      }
      told(++done, items.length, (bytes += item.size), total);
    };
    // Intanto il server lavora: un file salvato di nuovo ha un altro contenuto, e si va a prendere quello. Si guarda a corsie ferme, perché `asOwner` vale per tutte.
    for (let queue = items; queue.length; ) {
      await inLanes(queue, bring);
      if (gone.length) await hold.doubt();
      const now = gone.length ? contentsOf(dataDir, gone) : new Map<string, Partial<Item>>();
      queue = [];
      for (const item of gone) {
        const row = now.get(item.id);
        if (row && row.object !== item.object) {
          queue.push(Object.assign(item, row));
          continue;
        }
        if (row) result.missing.push(item.name);
        told(++done, items.length, (bytes += item.size), total);
      }
      gone = [];
    }
    return result;
  } catch (error) {
    if (!(error instanceof Refusal)) await hold.doubt();
    throw explained(error, folder);
  } finally {
    hold.close();
  }
}

function checkFolder(dataDir: string, folder: string): void {
  const reason = unplugged(folder);
  if (reason) throw new Refusal(reason);
  // Dentro una copia sì: sta sullo stesso disco, quindi non occupa altro spazio, e alla copia non dà fastidio.
  const isInside = `${nearest(folder)}${sep}`.startsWith(`${realpathSync(dataDir)}${sep}`);
  if (isInside && !isCopy(dataDir)) throw new Refusal("Non si può esportare dentro la cartella dei dati: scegline un'altra.");
  if (!isBare(folder)) throw new Refusal(`In ${folder} c'è già qualcosa. Per non mescolare i file serve una cartella vuota, o che non esiste ancora.`);
}

/** Quali file, e dove vanno. `username` null: di tutti. */
function plan(db: DatabaseSync, by: 'class' | 'user', username: string | null): { items: Item[]; placeOf: (item: Item) => Place; trashed: number } {
  const user = username === null ? null : db.prepare('SELECT username FROM users WHERE username = ?').get(username);
  if (user === undefined) throw new Refusal(`Non c'è nessun utente «${username}».`);
  const name = user && String(user['username']);
  const { n } = db.prepare('SELECT count(*) AS n FROM files f JOIN users u ON u.id = f.owner_id WHERE f.trashed_at IS NOT NULL AND u.username = ifnull(?, u.username)').get(name)!;
  return { items: itemsOf(db, name), placeOf: layout(db, by), trashed: Number(n) };
}
