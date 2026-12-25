import { open } from 'node:fs/promises';
import { canSee, inLibrary, inTrash, viewer } from '../access/grants.ts';
import { signedIn } from '../admin/users.ts';
import { dayIn, zoneOf } from '../calendar/tz.ts';
import type { Ctx } from '../core/context.ts';
import { jsonList } from '../core/db.ts';
import { invalid, notFound } from '../core/errors.ts';
import { newId } from '../core/ids.ts';
import { signLink } from '../core/links.ts';
import { Names } from '../core/names.ts';
import { created, HANDLED, type AuthUser, type Req, type Router } from '../core/router.ts';
import { id, list, object, optional } from '../core/validate.ts';
import { bytesOf, disposition, sendAll } from './content.ts';
import { readableFile } from './model.ts';
import { zip, zipSize, type Entry } from './zip.ts';

// Più file, o intere cartelle, in un archivio ZIP solo (docs/API.md, 5.5). Non si prepara nulla sul disco: l'archivio si scrive mentre si scarica.

/** Oltre, aprire l'archivio su un computer richiederebbe un'eternità. */
const MOST = 20_000;
const LIFETIME = 60 * 60_000;
/** Quante richieste si ricordano per ogni persona. */
const KEPT = 20;

interface Wanted {
  user_id: string;
  name: string;
  file_ids: string[];
  folder_ids: string[];
  until: number;
}
interface Found {
  id: string;
  name: string;
  size: number;
  object: string;
  modified_at: number;
}
/** Una cartella ha solo il percorso. */
type Item = Entry & { file?: Found };
interface Folder {
  id: string;
  parent_id: string | null;
  name: string;
  updated_at: number;
}

const COLUMNS = 'f.id, f.name, f.size, f.object, f.modified_at';

/** Che cosa finisce nell'archivio, con i permessi di adesso. */
function contents(ctx: Ctx, user: AuthUser, { file_ids, folder_ids }: Pick<Wanted, 'file_ids' | 'folder_ids'>): Item[] {
  const names = new Names();
  const items: Item[] = [];
  const add = (path: string, file: Found): void => void items.push({ path: path + names.pick(path, file.name), size: file.size, modifiedAt: file.modified_at, file });

  const all = ctx.db.all<Folder>('SELECT id, parent_id, name, updated_at FROM folders WHERE user_id = ? ORDER BY name_key, id', user.id);
  const known = new Map(all.map((folder) => [folder.id, folder]));
  const inside = Map.groupBy(all, (folder) => folder.parent_id);
  const chosen = new Set(folder_ids);
  /** Una cartella scelta insieme a quella che la contiene c'è già. */
  const isNested = ({ parent_id }: Folder): boolean => {
    const above = parent_id === null ? undefined : known.get(parent_id);
    return above !== undefined && (chosen.has(above.id) || isNested(above));
  };
  const tops = [...chosen].map((folderId) => known.get(folderId) ?? null);
  if (tops.includes(null)) throw notFound('Cartella', 'trovata');

  const within = (folder: Folder): Folder[] => [folder, ...(inside.get(folder.id) ?? []).flatMap(within)];
  const roots = (tops as Folder[]).filter((folder) => !isNested(folder));
  const placed = Map.groupBy(
    ctx.db.all<Found & { folder_id: string }>(
      `SELECT ${COLUMNS}, p.folder_id FROM placements p CROSS JOIN files f ON f.id = p.file_id
       WHERE p.user_id = :u AND p.folder_id IN (SELECT value FROM json_each(:folders)) AND ${inLibrary()} ORDER BY f.sort_key, f.id LIMIT ${MOST + 1}`,
      { ...viewer(user), folders: jsonList(roots.flatMap(within).map((folder) => folder.id)) },
    ),
    (file) => file.folder_id,
  );
  const fill = (folder: Folder, above: string): void => {
    const path = `${above}${names.pick(above, folder.name)}/`;
    items.push({ path, size: 0, modifiedAt: folder.updated_at });
    for (const file of placed.get(folder.id) ?? []) add(path, file);
    for (const next of inside.get(folder.id) ?? []) fill(next, path);
  };
  for (const folder of roots) fill(folder, '');

  const already = new Set(items.map((item) => item.file?.id));
  const single = ctx.db.all<Found>(
    `SELECT ${COLUMNS} FROM json_each(?) j CROSS JOIN files f ON f.id = j.value WHERE (${canSee()} OR ${inTrash()}) ORDER BY j.key`, viewer(user), jsonList(file_ids),
  );
  for (const file of single) if (!already.has(file.id)) add('', file);
  return items;
}

const WANTED = object({ file_ids: optional(list(id, { max: MOST })), folder_ids: optional(list(id, { max: MOST })) });

export function register(router: Router, ctx: Ctx): void {
  const prepared = new Map<string, Wanted>();
  /** Chi fa la richiesta, com'è adesso: uno scaricamento può durare ore, e chi intanto perde la sessione o il ruolo non riceve il resto. */
  const asked = (req: Req): AuthUser => ({ ...req.user, role: signedIn(ctx, req).role });

  async function* read(req: Req, { id: fileId, object: stored, size }: Found): AsyncGenerator<Buffer> {
    readableFile(ctx, asked(req), fileId);
    const file = await open(ctx.store.object(stored), 'r');
    try {
      yield* bytesOf(file, 0, size - 1);
    } finally {
      await file.close().catch(() => {});
    }
  }

  router.post('/downloads', 'user', async (req) => {
    const { file_ids = [], folder_ids = [] } = await req.body(WANTED);
    const [user, now] = [asked(req), ctx.now()];
    const items = contents(ctx, user, { file_ids, folder_ids });
    const files = items.filter((item) => item.file);
    if (!files.length) throw invalid({ file_ids: 'Qui non c\'è nessun file da scaricare.' });
    if (files.length > MOST) throw invalid({ file_ids: `In un archivio solo stanno al massimo ${MOST.toLocaleString('it')} file. Scaricali una parte alla volta.` });

    const [first] = items;
    const isOneFolder = first!.path.endsWith('/') && items.every((item) => item.path.startsWith(first!.path));
    const name = `${isOneFolder ? first!.path.slice(0, -1) : `Mind ${dayIn(zoneOf(req), now)}`}.zip`;
    for (const [old, { until }] of prepared) if (until <= now) prepared.delete(old);
    const mine = [...prepared].filter(([, one]) => one.user_id === user.id);
    for (const [old] of mine.slice(0, Math.max(0, mine.length - KEPT + 1))) prepared.delete(old);
    const downloadId = newId();
    prepared.set(downloadId, { user_id: user.id, name, file_ids, folder_ids, until: now + LIFETIME });
    return created({ ...signLink(`/downloads/${downloadId}`, req.session.id, now, LIFETIME), name, count: files.length, bytes: zipSize(items) });
  });

  router.get('/downloads/:id', 'link', async (req) => {
    const wanted = prepared.get(req.params['id']!);
    if (!wanted || wanted.user_id !== req.user.id || wanted.until <= ctx.now()) throw notFound('Archivio');
    const items = contents(ctx, req.user, wanted);
    req.res.writeHead(200, {
      'Content-Type': 'application/zip', 'Content-Length': zipSize(items), 'Content-Disposition': disposition(wanted.name),
      // Nasce mentre lo si scarica: non si può riprendere da metà.
      'Accept-Ranges': 'none', 'Cache-Control': 'private, no-store',
    });
    if (req.method !== 'HEAD') return sendAll(ctx, req.res, zip(items, ({ file }) => read(req, file!)), wanted.name);
    req.res.end();
    return HANDLED;
  });
}
