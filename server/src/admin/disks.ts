import { checkSubclasses } from '../access/grants.ts';
import { confirm, wrongPassword } from '../auth/confirm.ts';
import { fromWall, zoneOf } from '../calendar/tz.ts';
import type { Ctx } from '../core/context.ts';
import { ApiError, invalid, isDiskFailing, isDiskFull } from '../core/errors.ts';
import type { Req, Router } from '../core/router.ts';
import { bool, check, id, list, nullable, object, oneOf, optional, queryInt, str, type Check } from '../core/validate.ts';
import { checkClasses } from '../files/arrivals.ts';
import { Unavailable } from '../storage/client.ts';
import { held } from '../storage/desk.ts';
import { about, titleOf, titles } from '../storage/names.ts';
import { isActive, Stop, type Asks, type Disk, type Job, type Known, type Op, type Pulse, type Reason, type Storage } from '../storage/protocol.ts';
import { record, type Action } from './activity.ts';
import { admins, asAdmin, maybe, signedIn, tell } from './users.ts';

// I dischi del computer, per chi amministra. Qui si controlla chi chiede; che cosa si può fare lo decide l'aiutante, che è l'unico a toccarli.

const typed = maybe(str({ min: 1, max: 200, trim: false }));
const USE = object({ as: oneOf('archive', 'backup', 'adopt'), mark: str({ min: 1, max: 100 }), erase: bool, lose_mind_data: optional(bool), password: typed });
const PROOF = object({ password: typed });
const CLEANUP = object({ password: typed, forget: optional(bool) });
const RUN = object({ accept_removed: optional(bool), password: typed });
const RETRY = object({ accept_losses: optional(bool) });
/** Un nome com'è scritto sul disco. `str` cambierebbe la forma degli accenti, e sul disco di un Mac quel nome non si troverebbe più. */
const asWritten: Check<string> = (value) => {
  str({ min: 1, max: 255, trim: false })(value);
  return value as string;
};
const PATH = list(asWritten, { max: 64, unique: false });
const IMPORT = object({ part: str({ min: 1, max: 200 }), path: PATH, names: nullable(list(asWritten, { min: 1, max: 10_000 })), class_ids: list(id, { max: 100 }), subclass_ids: optional(list(id, { max: 100 })) });

const refused = (reason: Reason): ApiError => new ApiError('disk_refused', 'Con i dischi così come sono adesso non si può fare.', { ...reason });
/** Si stanno copiando in Mind dei file da un disco. */
const IMPORTING = { code: 'busy', by: 'import' } as const;

/** Alla fine di questo lavoro i file di Mind stanno su un altro disco, o sono quelli di un altro Mind: il server si spegne, e riparte da lì. */
const changesDisk = (job: Job | null): boolean => job?.kind === 'archive' || job?.kind === 'adopt';

/** Un disco non collegato, o che si vede: `title` è come chiamarlo, `about` che cos'è. */
const named = <T extends Known>(disk: T, title = titleOf(disk)): T & { title: string; about: string } => ({ ...disk, title, about: about(disk) });

export function register(router: Router, ctx: Ctx): void {
  const { disks } = ctx;
  const { imports } = disks;

  const ask = async <K extends Op>(op: K, ask: Asks[K]['ask']): Promise<Asks[K]['answer']> => {
    try {
      return await disks.client.ask(op, ask);
    } catch (error) {
      if (error instanceof Stop) throw refused(error.reason);
      if (!(error instanceof Unavailable)) ctx.log.error("L'aiutante dei dischi non risponde", error);
      throw new ApiError('not_ready', 'La gestione dei dischi non risponde. Riprova tra un minuto.', { reason: error instanceof Unavailable ? error.lack : 'broken' });
    }
  };

  /**
   * Un disco da cui si stanno copiando dei file si può solo guardare. E intanto i file di Mind non cambiano disco, su nessuno: alla fine il server si spegne, la copia
   * si fermerebbe a metà e nessuno lo saprebbe.
   */
  const canNow = ({ id, can }: Disk): Disk['can'] => {
    const no = { ok: false, ...IMPORTING } as const;
    if (imports.isBusy(id)) return { look: can.look, eject: no, erase: no, archive: no, backup: no, adopt: no };
    return imports.isBusy() ? { ...can, archive: can.archive.ok ? no : can.archive, adopt: can.adopt.ok ? no : can.adopt } : can;
  };

  const jobJson = (job: Job | null, title?: string) => job && { ...job, disk: named(job.disk, title) };
  const pulseJson = ({ job, looking, change }: Pulse) => ({ available: true, job: jobJson(job), looking, change, import: imports.json });

  const storageJson = (storage: Storage) => {
    const { job, backup, previous } = storage;
    const names = titles(storage.disks);
    return {
      available: true, ...storage,
      disks: storage.disks.map((disk) => ({ ...named(disk, names.get(disk.id)), can: canNow(disk) })),
      backup: backup && named(backup, names.get(backup.disk ?? '')),
      previous: previous && named(previous, names.get(previous.disk ?? '')),
      job: jobJson(job, names.get(job?.disk.id ?? '')),
      import: imports.json,
    };
  };

  /** Se i dischi da qui non si possono gestire si dice perché, e il resto c'è lo stesso. */
  const orLack = (error: unknown): { available: false; reason: string } => {
    if (error instanceof Unavailable) return { available: false, reason: error.lack };
    ctx.log.error("L'aiutante dei dischi non risponde", error);
    return { available: false, reason: 'broken' };
  };

  /** Tutto ciò che mostra la pagina. */
  const show = async (): Promise<object> => {
    // Intanto qualcuno può averlo sistemato.
    if (disks.isReadOnly) await disks.doubt();
    const common = { held: held(ctx), read_only: disks.isReadOnly, error_at: disks.errorAt, copy: disks.copy(), last_backup_at: lastBackup(ctx) };
    try {
      const storage = await disks.list();
      // Di una copia andata male su un disco che non serve più non importa a nessuno.
      const copy = !storage.backup && common.copy?.state === 'failed' ? null : common.copy;
      return { ...storageJson(storage), ...common, copy, nightly_backup: disks.isNightly };
    } catch (error) {
      return { ...orLack(error), ...common, nightly_backup: disks.isNightly };
    }
  };

  /** Prima di ciò che cancella, o che porta fuori i file di tutti, si chiede di nuovo la password: una pagina lasciata aperta non deve bastare. */
  const prove = async (req: Req, password: string | null | undefined): Promise<void> => {
    if (!password) throw invalid({ password: 'Scrivi la tua password.' });
    const stored = await confirm(ctx, req, password);
    asAdmin(ctx, req, () => {
      if (signedIn(ctx, req).password_hash !== stored) throw wrongPassword();
    });
  };

  const done = (req: Req, action: Action | null, disk: (Known & { key?: string; title?: string }) | null = null, detail: Record<string, unknown> = {}): Promise<object> => {
    const say = (): void => tell(ctx, req.session.id, ['disks'], admins(ctx));
    try {
      ctx.db.tx(() => {
        if (action) record(ctx, req.user.id, action, disk && { type: 'disk', id: disk.key ?? '', name: disk.title ?? titleOf(disk) }, detail);
        say();
      });
    } catch (error) {
      // Il disco dei file è pieno, o si sta rompendo: proprio per questo si va su un altro. Quel che si doveva fare è fatto; nel registro non ce ne sarà traccia.
      if (!isDiskFull(error) && !isDiskFailing(error)) throw error;
      ctx.log.error('Il registro delle attività non si riesce a scrivere', error);
      say();
    }
    return show();
  };

  /** Il disco di cui si parla, com'è adesso, e il lavoro in corso. Se intanto il disco è stato staccato, chi chiede deve riguardare l'elenco. */
  const find = async (isIt: (disk: Disk) => boolean): Promise<{ disk: Disk & { title: string; about: string }; job: Job | null }> => {
    const { disks: found, job } = storageJson(await ask('list', held(ctx)));
    const disk = found.find(isIt);
    if (!disk) throw refused({ code: 'changed' });
    return { disk, job };
  };

  router.get('/admin/disks', 'admin', show);

  /** Solo ciò che cambia mentre si lavora: la pagina lo chiede ogni pochi secondi finché c'è un lavoro in corso. */
  router.get('/admin/disks/pulse', 'admin', async () => ({ ...(await disks.pulse().then(pulseJson, orLack)), copy: disks.copy() }));

  router.get('/admin/disks/files', 'admin', async (req) => {
    const { query } = req;
    const { wall, entries, ...folder } = await ask('folder', { part: query.get('part') ?? '', path: check('path', PATH, query.getAll('path')), from: queryInt(query, 'from', 0, 0, Number.MAX_SAFE_INTEGER) });
    return { entries: wall ? entries.map((entry) => ({ ...entry, modified_at: fromWall(zoneOf(req), entry.modified_at) })) : entries, ...folder };
  });

  router.post('/admin/disks/:id/use', 'admin', async (req) => {
    const { as, mark, erase, lose_mind_data = false, password } = await req.body(USE);
    if (erase || as !== 'archive') await prove(req, password);
    const { disk } = await find(({ id }) => id === req.params['id']);
    if (as === 'backup' ? imports.isBusy(disk.id) : imports.isBusy()) throw refused(IMPORTING);
    await ask('use', { disk: disk.id, mark, as, erase, lose_mind_data, held: held(ctx) });
    return done(req, `disk.${as}`, disk, erase ? { erased: true } : {});
  });

  router.post('/admin/disks/:id/eject', 'admin', async (req) => {
    if (imports.isBusy(req.params['id'])) throw refused(IMPORTING);
    await ask('eject', { disk: req.params['id']! });
    return done(req, null);
  });

  router.post('/admin/disks/import', 'admin', async (req) => {
    const { part: partId, path, names, class_ids, subclass_ids } = await req.body(IMPORT);
    if (imports.isBusy()) throw refused(IMPORTING);
    const { disk, job } = await find(({ parts }) => parts.some((part) => part.id === partId));
    if (isActive(job) && changesDisk(job)) throw refused({ code: 'busy', by: 'job' });
    if (disk.uses.length && !disk.can.look.ok) {
      const { ok: _, ...reason } = disk.can.look;
      throw refused(reason);
    }
    // Se la cartella non si apre si dice subito, a chi ha premuto.
    await ask('folder', { part: partId, path });
    asAdmin(ctx, req, () => {
      checkClasses(ctx, req.user, class_ids);
      if (subclass_ids) checkSubclasses(ctx.db, req.user, class_ids, subclass_ids, class_ids);
    });
    const part = disk.parts.find((part) => part.id === partId)!;
    if (!imports.start({ user: req.user, tz: zoneOf(req), disk, part, path, names, class_ids, subclass_ids: subclass_ids ?? [] })) throw refused(IMPORTING);
    return done(req, null);
  });

  /** Ferma quella in corso; di una già finita chiude l'avviso. */
  router.delete('/admin/disks/import', 'admin', async (req) => {
    await imports.dismiss();
    return done(req, null);
  });

  router.post('/admin/disks/backup/run', 'admin', async (req) => {
    const { accept_removed = false, password } = await req.body(RUN);
    // Ciò che in Mind non c'è più sparisce anche dalla copia: è l'ultima che ne resta.
    if (accept_removed) await prove(req, password);
    await ask('copy', { accept_removed });
    return done(req, null);
  });

  router.delete('/admin/disks/backup', 'admin', async (req) => {
    await prove(req, (await req.body(PROOF)).password);
    const { backup } = await ask('list', held(ctx));
    await ask('no_backup', {});
    return done(req, 'disk.no_backup', backup);
  });

  router.delete('/admin/disks/previous', 'admin', async (req) => {
    const { password, forget = false } = await req.body(CLEANUP);
    await prove(req, password);
    const { previous } = await ask('list', held(ctx));
    await ask('cleanup', { forget });
    return done(req, forget ? null : 'disk.cleanup', previous);
  });

  router.post('/admin/disks/job/stop', 'admin', async (req) => {
    await ask('stop', {});
    return done(req, null);
  });

  router.post('/admin/disks/job/retry', 'admin', async (req) => {
    const { accept_losses = false } = await req.body(RETRY);
    const { job, archive } = await ask('list', held(ctx));
    // Se il passaggio c'è già stato, ormai il server lavora lì.
    if (changesDisk(job) && job!.disk.id !== archive) {
      if (imports.isBusy()) throw refused(IMPORTING);
      const { files, others } = held(ctx);
      // Per passare ai file di un altro Mind questo dev'essere vuoto: dopo il primo tentativo può essere arrivato qualcosa, che resterebbe indietro.
      if (job!.kind === 'adopt' && (files || others)) throw refused({ code: 'not_empty' });
    }
    await ask('retry', { accept_losses });
    return done(req, null);
  });

  router.delete('/admin/disks/job', 'admin', async (req) => {
    await ask('dismiss', {});
    return done(req, null);
  });
}

/** Lo scrive il comando `nass copia`, anche a server acceso: si rilegge ogni volta. */
export function lastBackup(ctx: Ctx): number | null {
  const row = ctx.db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'last_backup_at'");
  const value: unknown = row && JSON.parse(row.value);
  return typeof value === 'number' ? value : null;
}
