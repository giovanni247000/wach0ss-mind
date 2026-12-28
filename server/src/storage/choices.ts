import { createHash } from 'node:crypto';
import { isPlain, isUuid } from './connect.ts';
import { isForCopies, isForFiles, isReadable } from './formats.ts';
import { UNNUMBERED, type Found, type Slice, type Survey } from './list.ts';
import type { Seen } from './look.ts';
import type { Memory } from './memory.ts';
import type { Choice, Code, Disk, Held, Known, Use, Verdict } from './protocol.ts';

// Che cosa si può fare con ogni disco, e se non si può perché. Lo decide chi ha i permessi per farlo, e lo ricontrolla quando glielo chiedono.

export interface Situation {
  survey: Survey;
  /** Ciò che si è visto in ogni disco, per id. */
  seen: Map<string, Seen>;
  memory: Memory;
  held: Held;
  /** Da quanto è acceso il computer, in microsecondi. */
  awake: number;
  /** Il primo programma che manca per preparare un disco. */
  missing: { program: string; package: string } | null;
  /** `unfinished`: è andato male, e prima di cominciarne un altro va ripreso o lasciato perdere. */
  job: 'none' | 'running' | 'unfinished';
}

/** Un disco che contiene qualcosa si cancella solo entro un quarto d'ora da quando lo si è collegato. */
const FRESH = 15 * 60e6;
/** Ciò che c'era già all'accensione udev lo vede nei primi due minuti. */
const BOOT = 120e6;
/** Il GB che il server vuole sempre libero, e un altro per lavorare. */
const SPARE = 2e9;

type No = { ok: false; code: Code; [detail: string]: unknown };
const no = (code: Code, details: Record<string, unknown> = {}): No => ({ ok: false, code, ...details });
const yes = { ok: true } as const;

const isHot = (kind: Disk['kind']): boolean => kind !== 'internal' && kind !== 'memory';

/**
 * Una parte che si può usare com'è. Se è già collegata per scelta di chi amministra si usa dov'è, ma solo tra i dischi aggiunti, /mnt e /media, e se a ogni
 * accensione ci torna da sola: altrimenti un giorno Mind non troverebbe più i suoi file.
 */
const isSuited = (slice: Slice, isGood: (format: string | null) => boolean): boolean =>
  isGood(slice.format) && isUuid(slice.uuid) && !slice.hasTwin && (slice.point === null || (slice.isLasting && /^\/(mnt|media)\//.test(slice.point) && isPlain(slice.point)));

/** La parte più adatta, e quanto spazio ha. Una che non si è riusciti ad aprire non si può usare com'è. */
export function suited(disk: Found, seen: Seen | undefined, isGood: (format: string | null) => boolean): { slice: Slice; free: number } | null {
  const all = disk.slices.flatMap((slice) => (isSuited(slice, isGood) && seen?.room[slice.id] ? [{ slice, free: seen.room[slice.id]!.free }] : []));
  return all.sort((a, b) => b.free - a.free)[0] ?? null;
}

export function choicesFor(disk: Found, situation: Situation): Disk['can'] {
  const { survey, memory, held, awake, missing, job } = situation;
  const seen = situation.seen.get(disk.id);
  const contents = seen?.contents ?? null;
  const uses = new Set(disk.uses);

  const busy = job === 'none' ? null : no('busy', { by: 'job' });

  const erase = ((): Verdict => {
    if (busy) return busy;
    if (uses.has('system')) return no('system');
    if (uses.has('archive')) return no('archive_here');
    if (uses.has('backup')) return no('backup_here');
    if (uses.has('previous')) return no('previous');
    if (uses.has('other')) return no('used');
    if (disk.isReadOnly) return no('read_only');
    if (!survey.isSure) return no('unknown_system');
    if (missing) return no('missing_program', missing);
    if (disk.diskseq === UNNUMBERED) return no('old_linux');
    if (!contents) return no('unseen');
    if (disk.hasTwin) return no('twin');
    // Non c'è nulla da perdere.
    if (contents.state === 'blank' || contents.state === 'empty') return yes;
    if (!isHot(disk.kind)) return no('internal');
    const isFresh = disk.plugged !== null && disk.plugged > BOOT && awake - disk.plugged < FRESH;
    return isFresh ? yes : no('replug');
  })();

  /** Com'è, se il formato va bene e c'è posto; altrimenti cancellandolo. */
  const choose = (isGood: (format: string | null) => boolean, needed: number): Choice => {
    if (busy) return busy;
    if (uses.has('system')) return no('system');
    if (disk.isReadOnly) return no('read_only');
    const best = suited(disk, seen, isGood);
    if (uses.has('other') && !best?.slice.point) return no('used');
    if (!uses.has('other') && !contents) return no('unseen');
    if (best && best.free >= needed) return { ok: true, erase: false, room: best.free };
    const room = Math.floor(disk.size * 0.97);
    if (room < needed) return no('too_small', { needed, room });
    if (erase.ok) return { ok: true, erase: true, room };
    // Se non si può cancellare, il motivo che conta è perché com'è non va bene.
    if (best) return no('too_small', { needed, room: best.free });
    return uses.has('other') ? no('format', { format: disk.slices[0]?.format ?? null }) : erase;
  };

  const copy = contents?.mind?.what === 'copy' && contents.mind.ours ? contents.mind : null;
  return {
    look: disk.uses[0] ? no(TAKEN[disk.uses[0]], disk.uses[0] === 'job' ? { by: 'job' } : {}) : !contents ? no('unseen') : contents.state === 'files' && disk.slices.some((slice) => isReadable(slice.format)) ? yes : no('nothing'),
    eject: ((): Verdict => {
      for (const use of ['system', 'archive', 'other'] as const) if (uses.has(use)) return no(TAKEN[use]);
      // Dal disco delle copie si riprende ciò che da quello di prima non si legge più.
      if (job === 'running' && (uses.has('job') || uses.has('backup') || uses.has('previous'))) return no('busy', { by: 'job' });
      return isHot(disk.kind) ? yes : no('internal');
    })(),
    erase,
    archive: uses.has('archive') ? no('archive_here') : uses.has('backup') ? no('backup_here') : memory.previous ? no('previous') : choose(isForFiles, Math.ceil(held.bytes * 1.02 + SPARE)),
    // A una copia che c'è già manca poco: quanto, lo sa chi la fa.
    backup: uses.has('archive') ? no('archive_here') : uses.has('backup') ? no('backup_here') : choose(isForCopies, copy ? 0 : Math.ceil(held.bytes * 1.02 + 64e6)),
    adopt: ((): Verdict => {
      if (busy) return busy;
      const mind = contents?.mind;
      if (mind?.what !== 'archive' || mind.ours) return no('nothing');
      if (held.files || held.others) return no('not_empty');
      // C'è un archivio, ma non si riesce a leggere di chi è: il server non saprebbe di essere lui, e non partirebbe.
      if (!mind.server_id) return no('unreadable');
      if (mind.is_newer) return no('newer');
      const slice = disk.slices.find((slice) => slice.id === mind.part);
      if (slice?.hasTwin) return no('twin');
      if (!slice || !isSuited(slice, isForFiles)) return no('format', { format: slice?.format ?? null });
      return isPlain(`/${mind.path.join('/')}`) || !mind.path.length ? yes : no('folder');
    })(),
  };
}

/** Perché un disco che serve già a qualcosa non si tocca. */
const TAKEN: Record<Use, Code> = { system: 'system', archive: 'archive_here', backup: 'backup_here', previous: 'previous', job: 'busy', other: 'used' };

/** Riassume ciò che si vede di un disco. Quanto è pieno no: il desktop ci scrive da solo, e chi conferma dovrebbe ricominciare per niente. */
export function markOf(disk: Found, seen: Seen | undefined): string {
  const { used: _, ...contents } = seen?.contents ?? { used: null };
  return createHash('sha256').update(JSON.stringify([disk.id, disk.slices.map(({ uuid, label, format, size }) => [uuid, label, format, size]), contents])).digest('hex').slice(0, 16);
}

/** Un disco come lo vede chi amministra. */
export function toDisk(disk: Found, situation: Situation): Disk {
  const seen = situation.seen.get(disk.id);
  return {
    id: disk.id, key: disk.key, name: disk.name, serial: disk.serial, kind: disk.kind, size: disk.size, uses: disk.uses,
    parts: disk.slices.filter((slice) => !slice.isAccessory).map(({ id, uuid, label, format, size }) => ({
      id, key: uuid, label, format, size, used: seen?.room[id]?.used ?? null, free: seen?.room[id]?.free ?? null, readable: isReadable(format),
    })),
    contents: seen?.contents ?? null,
    mark: markOf(disk, seen),
    can: choicesFor(disk, situation),
  };
}

export const known = ({ name, kind, size }: Known): Known => ({ name, kind, size });
