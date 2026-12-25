import { mkdirSync, renameSync } from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate as breathe } from 'node:timers/promises';
import type { Ctx } from '../core/context.ts';
import { jsonList } from '../core/db.ts';
import { isId } from '../core/ids.ts';
import { sweepCache } from '../media/cache.ts';
import { cancel, PATIENCE } from './arrivals.ts';
import { exclusive, forgetProgress, isActive } from './receive.ts';

// Pulizie notturne di ciò che i caricamenti lasciano: li chiama jobs.ts.

const DAY = 24 * 60 * 60_000;
/** Per quanto si ricorda un caricamento chiuso: chi non ha ricevuto la risposta può chiederla anche dopo settimane, e non nasce un doppione. */
const MEMORY = 30 * DAY;
/** Per quanto si tengono gli oggetti senza riga, dal giorno in cui sono stati messi da parte. */
const LOST_FOR = 30 * DAY;
const CHUNK = 500;

/** Butta i caricamenti fermi da 48 ore e i `.part` rimasti senza una riga. Restituisce quanti caricamenti ha annullato. */
export async function cleanUploads(ctx: Ctx): Promise<number> {
  const limit = ctx.now() - PATIENCE;
  let cancelled = 0;
  for (const { id } of ctx.db.all<{ id: string }>('SELECT id FROM uploads WHERE file_id IS NULL AND updated_at <= ?', limit)) {
    // Una PATCH lunga ore aggiorna la riga solo alla fine: se il file è cambiato da poco, qualcuno sta ancora inviando.
    if ((await changedAt(ctx.store.part(id), 'mtimeMs')) > limit || isActive(id)) continue;
    await exclusive(id, async () => {
      if (!cancel(ctx, id, limit)) return;
      cancelled++;
      forgetProgress(id);
      // Un contenuto già al suo posto definitivo resta senza riga, e quelli non si cancellano: ci pensa cleanOrphans.
      await rm(ctx.store.part(id), { force: true });
    });
  }
  const FORGET = `DELETE FROM uploads WHERE id IN (SELECT id FROM uploads WHERE file_id IS NOT NULL AND updated_at <= ? LIMIT ${CHUNK})`;
  while (ctx.db.run(FORGET, ctx.now() - MEMORY) === CHUNK) await breathe();
  for (const name of await readdir(join(ctx.store.dir, 'uploads'))) {
    const id = name.replace(/\.part$/, '');
    if (!isId(id) || ctx.db.get('SELECT 1 FROM uploads WHERE id = ? AND file_id IS NULL', id)) continue;
    if ((await changedAt(ctx.store.part(id), 'mtimeMs')) > limit || isActive(id)) continue;
    forgetProgress(id);
    await rm(ctx.store.part(id), { force: true });
  }
  return cancelled;
}

const ORPHANS = `SELECT j.value AS id FROM json_each(?) j WHERE NOT EXISTS (SELECT 1 FROM files WHERE object = j.value)
  AND NOT EXISTS (SELECT 1 FROM uploads WHERE id = j.value AND file_id IS NULL)`;

/**
 * Mette da parte in `lost/` i contenuti senza riga più vecchi di un giorno, e butta quelli messi da parte 30 giorni fa. Non si cancellano mai subito:
 * se qualcuno ha rimesso una copia più vecchia del database, sono l'unica copia di file veri. Restituisce quanti ne ha spostati.
 * Miniature e brani convertiti di file eliminati invece si buttano subito.
 */
export async function cleanOrphans(ctx: Ctx): Promise<number> {
  const now = ctx.now();
  const today = dayName(now);
  const root = join(ctx.store.dir, 'objects');
  let moved = 0;
  // Una cartella alla volta: con 100.000 file sono circa mille, da un centinaio di nomi l'una.
  for (const folder of await readdir(root, { withFileTypes: true })) {
    if (!folder.isDirectory()) continue;
    const ids = (await readdir(join(root, folder.name))).filter(isId);
    for (const { id } of ctx.db.all<{ id: string }>(ORPHANS, jsonList(ids))) {
      const path = join(root, folder.name, id);
      try {
        const at = await changedAt(path);
        // Dopo l'attesa si riguarda, senza più lasciare spazio in mezzo: nel frattempo la riga potrebbe essere nata.
        if (!at || at > now - DAY || !ctx.db.get(ORPHANS, jsonList([id]))) continue;
        mkdirSync(ctx.store.lost(today), { recursive: true, mode: 0o700 });
        renameSync(path, ctx.store.lost(today, id));
        moved++;
      } catch (error) {
        ctx.log.warn(`Non riesco a mettere da parte il contenuto senza riga ${id}`, error);
      }
    }
  }
  if (moved) ctx.log.warn(`Contenuti senza riga spostati in lost/${today}: ${moved}. Si eliminano tra 30 giorni; "nass controlla" li elenca.`);
  for (const day of await readdir(ctx.store.lost())) {
    if (/^\d{8}$/.test(day) && day <= dayName(now - LOST_FOR)) await rm(ctx.store.lost(day), { recursive: true, force: true });
  }
  await sweepCache(ctx);
  return moved;
}

/** AAAAMMGG, nel fuso orario del server. */
const calendar = new Intl.DateTimeFormat('sv-SE');
const dayName = (at: number): string => calendar.format(at).replaceAll('-', '');

/** Quando un file è stato toccato l'ultima volta, spostamenti compresi; con `mtimeMs`, solo il contenuto. Zero se non c'è. */
async function changedAt(path: string, only?: 'mtimeMs'): Promise<number> {
  try {
    const info = await stat(path);
    return only ? info[only] : Math.max(info.mtimeMs, info.ctimeMs);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }
}

/** L'orologio è saltato: ciò che è stato scritto da `since` con l'ora sbagliata si sposta di `delta`, come `shiftTrash`. Altrimenti risulterebbe fermo da giorni. */
export const shiftUploads = (ctx: Ctx, delta: number, since: number): number =>
  ctx.db.run('UPDATE uploads SET updated_at = updated_at + :delta WHERE updated_at BETWEEN :since AND :until', { delta, since, until: ctx.now() - delta });
