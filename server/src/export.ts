import { chmodSync, chownSync, existsSync, linkSync, mkdirSync, realpathSync, rmSync, utimesSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { isPrivate } from './access/grants.ts';
import { asOwner, checkSpace, explained, inLanes, isBare, isCopy, isUnreadable, objectPath, peek, pour, Refusal, type Losses, type Progress } from './backup.ts';
import { cleanName, nameKey, splitExt } from './core/names.ts';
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

/** Dove va ogni file. Per classe: Classe › file, e quelli privati in Classe › Persona › file. Per utente: Persona › le sue cartelle › file. */
function layout(db: DatabaseSync, by: 'class' | 'user'): (item: Item) => Place {
  const table = (sql: string): Map<string, { name: string; parent_id?: string | null }> => new Map(db.prepare(sql).all().map((row) => [String(row['id']), row as { name: string }]));
  const classes = table('SELECT id, name FROM classes');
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
    const klass = { id: item.class_id ?? '', name: item.class_id === null ? 'Senza classe' : classes.get(item.class_id)!.name, parent: null };
    return item.secret ? { id: `${klass.id} ${item.owner_id}`, name: owner, parent: klass } : klass;
  };
}

const itemsOf = (db: DatabaseSync, username: string | null): Item[] =>
  db.prepare(
    `SELECT f.id, f.object, f.name, f.size, f.sha256, f.modified_at, f.owner_id, ${isPrivate()} AS secret, p.file_id IS NOT NULL AS placed, p.folder_id,
       (SELECT x.class_id FROM file_classes x JOIN classes c ON c.id = x.class_id WHERE x.file_id = f.id ORDER BY c.scope <> 'personal', x.position LIMIT 1) AS class_id
     FROM files f JOIN users u ON u.id = f.owner_id LEFT JOIN placements p ON p.file_id = f.id AND p.user_id = f.owner_id
     WHERE f.trashed_at IS NULL AND u.username = ifnull(?, u.username) ORDER BY f.created_at, f.id`,
  ).all(username) as unknown as Item[];

/** Il contenuto che questi file hanno adesso; quelli eliminati intanto non ci sono. */
const contentsOf = (dataDir: string, items: Item[]): Map<string, Partial<Item>> =>
  asOwner(dataDir, () => peek(join(dataDir, 'nass.db'), (db) => {
    const find = db.prepare('SELECT object, size, sha256, modified_at FROM files WHERE id = ? AND trashed_at IS NULL');
    return new Map(items.flatMap(({ id }) => { const row = find.get(id); return row ? [[id, row as Partial<Item>]] : []; }));
  }));

// ---------------------------------------------------------------- Nomi

/** Quanto può essere lungo un nome su Linux, in byte. Un emoji ne occupa quattro. */
const LONGEST = 255;

/** Un nome che si può scrivere su qualunque disco, anche di Windows. */
function portable(name: string): string {
  const clean = cleanName(name).replace(/[<>:"|?*]/g, '_') || 'Senza nome';
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean) ? `_${clean}` : clean;
}

function shorten(stem: string, end: string): string {
  const letters = [...new Intl.Segmenter('it', { granularity: 'grapheme' }).segment(stem)].map(({ segment }) => segment);
  while (Buffer.byteLength(letters.join('') + end) > LONGEST) letters.pop();
  return letters.join('').trimEnd() + end;
}

/** Sceglie nomi mai uguali nella stessa cartella, neanche per un Mac o per Windows, che non distinguono le maiuscole. */
class Names {
  #taken = new Set<string>();
  #next = new Map<string, number>();

  pick(folder: string, wanted: string): string {
    const { stem, ext } = splitExt(portable(wanted));
    const first = `${folder}/${nameKey(wanted)}`;
    for (let n = this.#next.get(first) ?? 1; ; n++) {
      const name = shorten(stem, `${n > 1 ? ` (${n})` : ''}${ext && `.${ext}`}`);
      const key = `${folder}/${nameKey(name)}`;
      if (this.#taken.has(key)) continue;
      this.#taken.add(key);
      this.#next.set(first, n + 1);
      return name;
    }
  }
}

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
  try {
    checkFolder(dataDir, folder);
    const { items, placeOf, trashed } = asOwner(dataDir, () => peek(join(dataDir, 'nass.db'), (db) => plan(db, by, username)));
    if (!existsSync(folder)) {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      give(folder);
    }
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
      progress(++done, items.length, (bytes += item.size), total);
    };
    // Intanto il server lavora: un file salvato di nuovo ha un altro contenuto, e si va a prendere quello. Si guarda a corsie ferme, perché `asOwner` vale per tutte.
    for (let queue = items; queue.length; ) {
      await inLanes(queue, bring);
      const now = gone.length ? contentsOf(dataDir, gone) : new Map<string, Partial<Item>>();
      queue = [];
      for (const item of gone) {
        const row = now.get(item.id);
        if (row && row.object !== item.object) {
          queue.push(Object.assign(item, row));
          continue;
        }
        if (row) result.missing.push(item.name);
        progress(++done, items.length, (bytes += item.size), total);
      }
      gone = [];
    }
    return result;
  } catch (error) {
    throw explained(error, folder);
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
