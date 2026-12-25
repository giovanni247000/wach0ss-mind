import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Content, Ctx } from '../core/context.ts';
import { jsonList } from '../core/db.ts';

// Le copie ricavate dai file, miniature e brani convertiti: si possono sempre rifare. Si chiamano `<id>-<rev>…`: un contenuto nuovo ha un nome nuovo,
// e nessuno può ricevere per sbaglio la copia di quello di prima. Come gli oggetti stanno in cartelle con le ultime due lettere dell'id.

type Version = Pick<Content, 'id' | 'rev'>;
const KINDS = ['thumbs', 'audio'] as const;

export const cachePath = (ctx: Ctx, kind: 'thumbs' | 'audio', { id, rev }: Version, suffix: string): string => ctx.store.cache(kind, join(id.slice(-2), `${id}-${rev}${suffix}`));

/** Il file c'è ancora, con lo stesso contenuto? */
export const isCurrent = (ctx: Ctx, { id, rev }: Version): boolean => ctx.db.get('SELECT 1 FROM files WHERE id = ? AND rev = ?', id, rev) !== undefined;

const STALE = `SELECT j.value AS name FROM json_each(?) j WHERE NOT EXISTS (
  SELECT 1 FROM files WHERE id = substr(j.value, 1, 26) AND rev = CAST(substr(j.value, 28) AS INTEGER))`;

async function sweep(ctx: Ctx, kind: 'thumbs' | 'audio', folder: string, id = ''): Promise<void> {
  const names = (await readdir(ctx.store.cache(kind, folder)).catch(() => [])).filter((name) => name.startsWith(id));
  if (!names.length) return;
  for (const { name } of ctx.db.all<{ name: string }>(STALE, jsonList(names))) await rm(ctx.store.cache(kind, join(folder, name)), { force: true });
}

/** Butta le copie di un file che non sono della versione di adesso: tutte, se il file non c'è più. */
export async function forgetCopies(ctx: Ctx, id: string): Promise<void> {
  for (const kind of KINDS) await sweep(ctx, kind, id.slice(-2), id);
}

/** Lo stesso per tutti i file: qualcuna resta indietro se il server si spegne subito dopo un'eliminazione. */
export async function sweepCache(ctx: Ctx): Promise<void> {
  for (const kind of KINDS) for (const folder of await readdir(ctx.store.cache(kind))) await sweep(ctx, kind, folder);
}
