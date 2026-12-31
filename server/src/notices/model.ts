import { inLibrary, viewer } from '../access/grants.ts';
import { admins, tell } from '../admin/users.ts';
import type { Ctx } from '../core/context.ts';
import { jsonList } from '../core/db.ts';
import { newId } from '../core/ids.ts';
import type { AuthUser } from '../core/router.ts';

// Gli avvisi di chi amministra e le notizie dei caricamenti: ciò che ognuno trova nel proprio elenco (docs/API.md, sezione 14).

const DAY = 86_400_000;
const KEEP = { notice: 90 * DAY, upload: 30 * DAY };
/** Quanti se ne leggono: sono novità, non un archivio. */
const SHOWN = 100;
/** Di quanti file caricati insieme ci si ricorda. Per dire i nomi ne bastano tre: gli altri servono se i primi spariscono. */
const REMEMBERED = 20;

export type NoticeKind = 'notice' | 'upload';
export interface NoticeJson {
  id: string;
  kind: NoticeKind;
  sender_id: string | null;
  title: string;
  body: string;
  urgent: boolean;
  created_at: number;
  read_at: number | null;
  /** Solo per la notizia di un file solo, se lo si vede ancora. */
  file_id: string | null;
}
export interface SentNoticeJson {
  id: string;
  sender_id: string | null;
  text: string;
  urgent: boolean;
  /** Mandato a tutti, e non scegliendo le persone. */
  to_all: boolean;
  created_at: number;
  recipients: { user_id: string; read_at: number | null }[];
}

interface NoticeRow {
  id: string;
  kind: NoticeKind;
  sender_id: string | null;
  sender: string | null;
  text: string;
  urgent: number;
  files: string;
  count: number;
  created_at: number;
  read_at: number | null;
}

const clip = (text: string, max: number): string => ([...text].length > max ? `${[...text].slice(0, max - 1).join('')}…` : text);
const noticeTitle = (sender: string | null): string => (sender ? `Avviso da ${sender}` : 'Avviso');

/** «Anna ha caricato 12 file», «a.pdf, b.pdf, c.pdf e altri 9». Senza `names`, chi legge non vede più nessuno di quei file. */
export function uploadWords(sender: string, count: number, names: string[]): { title: string; body: string } {
  const title = `${sender} ha caricato ${count === 1 ? 'un file' : `${count} file`}`;
  if (!names.length) return { title, body: count === 1 ? 'Non è più tra i tuoi file.' : 'Non sono più tra i tuoi file.' };
  const shown = names.slice(0, 3).map((name) => clip(name, 80));
  const rest = count - shown.length;
  return { title, body: new Intl.ListFormat('it').format([...shown, ...(rest > 0 ? [rest === 1 ? 'un altro' : `altri ${rest}`] : [])]) };
}

// ---------------------------------------------------------------- Lettura

/** I propri, dal più nuovo. */
export function noticesOf(ctx: Ctx, user: AuthUser): NoticeJson[] {
  const rows = ctx.db.all<NoticeRow>(
    `SELECT n.*, r.read_at, u.display_name AS sender FROM notice_recipients r JOIN notices n ON n.id = r.notice_id LEFT JOIN users u ON u.id = n.sender_id
     WHERE r.user_id = ? AND (n.kind = 'notice' OR n.sender_id IS NOT NULL) ORDER BY n.id DESC LIMIT ?`,
    user.id, SHOWN,
  );
  return rows.map((row) => {
    const { id, kind, sender_id, created_at, read_at } = row;
    const common = { id, kind, sender_id, urgent: row.urgent === 1, created_at, read_at };
    if (kind === 'notice') return { ...common, title: noticeTitle(row.sender), body: row.text, file_id: null };
    // I nomi si leggono adesso: un file può essere diventato privato, o avere cambiato nome.
    const files = ctx.db.all<{ id: string; name: string }>(
      `SELECT f.id, f.name FROM json_each(:files) j JOIN files f ON f.id = j.value WHERE ${inLibrary()} ORDER BY j.key`, { ...viewer(user), files: row.files },
    );
    return { ...common, ...uploadWords(row.sender!, row.count, files.map((file) => file.name)), file_id: row.count === 1 ? (files[0]?.id ?? null) : null };
  });
}

/** Quelli mandati da chi amministra, con chi li ha letti. */
export function sentNotices(ctx: Ctx, only: string | null = null): SentNoticeJson[] {
  const rows = ctx.db.all<NoticeRow & { to_all: number; recipients: string }>(
    `SELECT n.*, (SELECT json_group_array(json_object('user_id', r.user_id, 'read_at', r.read_at)) FROM notice_recipients r WHERE r.notice_id = n.id) AS recipients
     FROM notices n WHERE n.kind = 'notice' AND (:only IS NULL OR n.id = :only) ORDER BY n.id DESC LIMIT :max`,
    { only, max: SHOWN },
  );
  return rows.map(({ id, sender_id, text, urgent, to_all, created_at, recipients }) => ({
    id, sender_id, text, urgent: urgent === 1, to_all: to_all === 1, created_at, recipients: JSON.parse(recipients) as SentNoticeJson['recipients'],
  }));
}

// ---------------------------------------------------------------- Scrittura

export interface Draft {
  kind: NoticeKind;
  sender: { id: string; display_name: string };
  text?: string;
  urgent?: boolean;
  toAll?: boolean;
  files?: { id: string; name: string }[];
  /** Quanti file, se sono più di quelli in `files`. */
  count?: number;
}

/** Mette l'avviso nell'elenco di queste persone, lo dice ai dispositivi collegati e lo manda agli iPhone. Va chiamata in una transazione. */
export function publish(ctx: Ctx, origin: string | null, { kind, sender, text = '', urgent = false, toAll = false, files = [], count = files.length }: Draft, users: string[]): string {
  const [id, now] = [newId(), ctx.now()];
  ctx.db.run(
    'INSERT INTO notices (id, kind, sender_id, text, urgent, to_all, files, count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id, kind, sender.id, text, urgent ? 1 : 0, toAll ? 1 : 0, jsonList(files.slice(0, REMEMBERED).map((file) => file.id)), count, now,
  );
  ctx.db.run('INSERT INTO notice_recipients (notice_id, user_id) SELECT ?, value FROM json_each(?)', id, jsonList(users));
  tell(ctx, origin, ['notices'], kind === 'notice' ? [...users, ...admins(ctx)] : users);
  const words = kind === 'notice' ? { title: noticeTitle(sender.display_name), body: text } : uploadWords(sender.display_name, count, files.map((file) => file.name));
  const link = kind === 'upload' && count === 1 ? `nass://file/${files[0]!.id}` : `nass://notice/${id}`;
  // Un avviso di ieri si legge ancora volentieri; che ieri sia arrivato un file si vede aprendo l'app.
  const expires_at = now + (kind === 'notice' ? 7 * DAY : DAY);
  ctx.db.afterCommit(() => ctx.push.deliver(users, { id, ...words, urgent, thread: kind === 'notice' ? 'avvisi' : 'caricamenti', link, expires_at }));
  return id;
}

/** Segna come letti quelli indicati, tra i propri. Va chiamata in una transazione. */
export function markRead(ctx: Ctx, origin: string, userId: string, noticeIds: string[]): void {
  const rows = ctx.db.all<{ id: string; kind: NoticeKind }>(
    `SELECT n.id, n.kind FROM json_each(?) j JOIN notice_recipients r ON r.notice_id = j.value AND r.user_id = ? AND r.read_at IS NULL JOIN notices n ON n.id = r.notice_id`,
    jsonList(noticeIds), userId,
  );
  if (!rows.length) return;
  ctx.db.run('UPDATE notice_recipients SET read_at = ? WHERE user_id = ? AND notice_id IN (SELECT value FROM json_each(?))', ctx.now(), userId, jsonList(rows.map((row) => row.id)));
  tell(ctx, origin, ['notices'], rows.some((row) => row.kind === 'notice') ? [userId, ...admins(ctx)] : [userId]);
}

/** Lo toglie dall'elenco di tutti. Va chiamata in una transazione; restituisce `false` se non c'era. */
export function withdraw(ctx: Ctx, origin: string, noticeId: string): boolean {
  const users = ctx.db.all<{ user_id: string }>('SELECT user_id FROM notice_recipients WHERE notice_id = ?', noticeId).map((row) => row.user_id);
  if (!ctx.db.run("DELETE FROM notices WHERE id = ? AND kind = 'notice'", noticeId)) return false;
  tell(ctx, origin, ['notices'], [...users, ...admins(ctx)]);
  return true;
}

/** Quelli vecchi, quelli che non ha più nessuno, e le notizie di chi non ha più un account. */
export const purgeNotices = (ctx: Ctx): number =>
  ctx.db.run(
    `DELETE FROM notices WHERE created_at < CASE kind WHEN 'upload' THEN :upload ELSE :notice END OR (kind = 'upload' AND sender_id IS NULL)
     OR NOT EXISTS (SELECT 1 FROM notice_recipients r WHERE r.notice_id = notices.id)`,
    { upload: ctx.now() - KEEP.upload, notice: ctx.now() - KEEP.notice },
  );
