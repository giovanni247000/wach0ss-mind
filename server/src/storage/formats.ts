import { existsSync } from 'node:fs';
import { textOf, type Computer } from './computer.ts';
import type { Reason } from './protocol.ts';

// Come si apre ogni formato. Il driver è sempre scritto qui: lasciato scegliere a `mount`, un disco di Windows finirebbe a un programma che
// muore insieme a chi lo ha avviato. E le opzioni sono scritte per intero, perché quelle di serie cambiano da un sistema all'altro.

/** Come aprire un disco: il tipo e le opzioni da dare a systemd. */
export interface Way {
  type: string;
  options: string;
}

/** I formati senza i permessi di Linux: apre tutto solo root. Altrimenti ogni utente del computer leggerebbe la copia dei file di tutti. */
const ONLY_ROOT = 'uid=0,gid=0,fmask=0177,dmask=0077';

/** Per ogni formato, i driver dal migliore, con ciò che serve a leggere senza scrivere un solo byte: su un disco staccato male, `ro` da solo rifarebbe il journal. */
const READ: Record<string, [type: string, options: string][]> = {
  ext2: [['ext2', '']],
  ext3: [['ext3', 'noload']],
  ext4: [['ext4', 'noload']],
  btrfs: [['btrfs', 'rescue=nologreplay']],
  xfs: [['xfs', 'norecovery']],
  // Senza utf8, sul Raspberry le lettere accentate diventano punti interrogativi. Per tz vedi `hasWallDates`.
  vfat: [['vfat', `${ONLY_ROOT},utf8=1,tz=UTC`]],
  exfat: [['exfat', `${ONLY_ROOT},iocharset=utf8`]],
  ntfs: [['ntfs3', `${ONLY_ROOT},iocharset=utf8`], ['ntfs-3g', ONLY_ROOT]],
  hfsplus: [['hfsplus', 'uid=0,gid=0,umask=0077,nls=utf8']],
};

/** I formati su cui Mind può scrivere, e come. FAT32 no: non accetta file più grandi di 4 GB. */
const WRITE: Record<string, [type: string, options: string][]> = {
  // Al primo errore smette di accettare scritture, invece di continuare a rovinarsi.
  ext3: [['ext3', 'errors=remount-ro']],
  ext4: [['ext4', 'errors=remount-ro']],
  btrfs: [['btrfs', '']],
  xfs: [['xfs', '']],
  exfat: [['exfat', `noexec,${ONLY_ROOT},iocharset=utf8`]],
  ntfs: [['ntfs3', `noexec,${ONLY_ROOT},iocharset=utf8`], ['ntfs-3g', `noexec,${ONLY_ROOT}`]],
};

/** Conoscono i permessi di Linux, e non si rovinano se manca la corrente: solo qui possono stare i file di Mind. */
export const isForFiles = (format: string | null): boolean => ['ext3', 'ext4', 'btrfs', 'xfs'].includes(format ?? '');
export const isForCopies = (format: string | null): boolean => format !== null && format in WRITE;
export const isReadable = (format: string | null): boolean => format !== null && format in READ;
/** FAT scrive l'ora che segnava l'orologio, senza dire di quale fuso. Si legge come se fosse UTC, qualunque fuso abbia questo computer; quello giusto lo sa chi guarda. */
export const hasWallDates = (format: string | null): boolean => format === 'vfat';

/** Come aprire un formato su questo computer, o perché non si può. */
export async function wayTo(computer: Computer, format: string | null, mode: 'read' | 'write'): Promise<Way | Reason> {
  const ways = (mode === 'read' ? READ : WRITE)[format ?? ''];
  if (!ways) return { code: 'format', format };
  const common = mode === 'read' ? 'ro,nosuid,nodev,noexec' : 'noatime,nosuid,nodev';
  for (const [type, options] of ways) if (await knows(computer, type)) return { type, options: [common, options].filter(Boolean).join(',') };
  return format === 'ntfs' ? { code: 'missing_program', program: 'ntfs-3g', package: 'ntfs-3g' } : { code: 'format', format };
}

/** Questo computer sa aprire questo tipo: ce l'ha già il sistema, o lo può caricare; ntfs-3g è un programma. Si guarda ogni volta: può averlo appena aggiunto chi amministra. */
async function knows(computer: Computer, type: string): Promise<boolean> {
  if (type === 'ntfs-3g') return ['/sbin/mount.ntfs-3g', '/usr/sbin/mount.ntfs-3g'].some((path) => existsSync(computer.at(path)));
  const listed = (textOf(computer.at('/proc/filesystems')) ?? '').split('\n').some((line) => line.split('\t')[1] === type);
  return listed || (await computer.run('modprobe', ['-n', '-q', type]).catch(() => ({ code: 1 }))).code === 0;
}
