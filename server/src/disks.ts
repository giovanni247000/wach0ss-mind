import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

// Su quale disco sta una cartella, e se va bene per ciò che ci si vuole mettere. Lo usa il comando `nass`.

export interface Mount {
  /** Dove è collegato: "/mnt/copia". */
  point: string;
  /** "ext4", "exfat", "cifs"… */
  type: string;
  /** "/dev/sda1", "//nas/cartella". */
  source: string;
  /** "8:1". Per btrfs e per i dischi di rete comincia con 0 e non dice nulla. */
  device: string;
}

/** Legge `/proc/self/mountinfo`. */
export function parseMounts(text: string): Mount[] {
  const plain = (field = ''): string => field.replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8)));
  return text.split('\n').filter(Boolean).map((line) => {
    const [place = '', kind = ''] = line.split(' - ');
    const [, , device = '', , point] = place.split(' ');
    const [type = '', source] = kind.split(' ');
    return { point: plain(point), type, source: plain(source), device };
  });
}

/** I dischi collegati; vuoto dove il sistema non li elenca così (macOS). */
const mounts = (): Mount[] => (existsSync('/proc/self/mountinfo') ? parseMounts(readFileSync('/proc/self/mountinfo', 'utf8')) : []);

/** Il percorso vero della cartella, o della più vicina che esiste già. */
export function nearest(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    return nearest(dirname(resolve(path)));
  }
}

/** Il disco che contiene un percorso vero; null se non si può sapere. */
export function covering(place: string, all: Mount[]): Mount | null {
  let found: Mount | null = null;
  for (const mount of all) {
    const contains = mount.point === '/' || place === mount.point || place.startsWith(`${mount.point}/`);
    // A parità di percorso vale l'ultimo: un disco collegato sopra un altro lo nasconde.
    if (contains && mount.point.length >= (found?.point.length ?? 0)) found = mount;
  }
  return found;
}

/** Il disco su cui sta una cartella, anche se deve ancora nascere. */
export const mountOf = (path: string): Mount | null => covering(nearest(path), mounts());

/** Il disco vero e proprio: due partizioni, o due volumi cifrati, dello stesso disco si rompono insieme. */
export function diskBehind({ source, device, type }: Mount, sys = '/sys'): string {
  if (type === 'zfs') return source.split('/')[0]!;
  const node = existsSync(source) ? realpathSync(source) : source;
  const known = [...(node.startsWith('/dev/') ? [join(sys, 'class/block', basename(node))] : []), join(sys, 'dev/block', device)].find((path) => existsSync(path));
  return known ? whole(realpathSync(known)) : source;
}

function whole(path: string): string {
  if (existsSync(join(path, 'partition'))) return whole(dirname(path));
  // LUKS, LVM e RAID stanno sopra ad altri dischi.
  const [below] = existsSync(join(path, 'slaves')) ? readdirSync(join(path, 'slaves')) : [];
  return below ? whole(realpathSync(join(path, 'slaves', below))) : path;
}

export const disks = {
  /** In un oggetto perché le prove, su un computer solo, possano fingere un secondo disco. */
  same(a: string, b: string): boolean {
    const [one, two] = [a, b].map((path) => {
      const mount = mountOf(path);
      return mount ? diskBehind(mount) : String(statSync(nearest(path)).dev);
    });
    return one === two;
  },
};

/** Le cartelle che esistono per collegarci i dischi. */
const isDock = (path: string): boolean => /^\/(mnt|media|run\/media)\//.test(`${path}/`);

/**
 * `/mnt/copia` senza il suo disco è una cartella qualunque del disco di sistema: scriverci lo riempirebbe, e ciò che ci si mette non sarebbe dove si crede.
 * Il motivo per fermarsi, o null.
 */
export function unplugged(path: string, mount = mountOf(path)): string | null {
  if (!mount || isDock(mount.point) || !(isDock(resolve(path)) || isDock(nearest(path)))) return null;
  return `In ${path} non c'è nessun disco collegato. Collegalo e riprova. Per usare il disco di questo computer scegli una cartella fuori da /mnt e /media.`;
}

/** Ciò che si scrive qui non dura: perché, o null. */
export function fleeting(path: string, mount = mountOf(path)): string | null {
  if (mount?.type === 'overlay') return `${path} sta dentro il contenitore e sparirà insieme a lui: serve un volume in compose.yaml.`;
  return mount && ['tmpfs', 'ramfs'].includes(mount.type) ? `${path} sta nella memoria del computer e sparirà al prossimo riavvio.` : null;
}

const FOREIGN: Record<string, string> = { vfat: 'FAT', msdos: 'FAT', exfat: 'exFAT', ntfs: 'NTFS', ntfs3: 'NTFS', fuseblk: 'NTFS o exFAT', hfsplus: 'Mac' };

/** Perché un disco non va bene per i dati del server; null se va bene, o se non si può sapere. */
export function unfit(path: string, mount = mountOf(path)): string | null {
  if (!mount || /^(ext[234]|btrfs|xfs|zfs|f2fs|bcachefs|overlay|tmpfs)$/.test(mount.type)) return null;
  const format = FOREIGN[mount.type];
  if (format) return `Il disco di ${path} è in formato ${format}: non conosce i permessi dei file, e se manca la corrente si può rovinare. Per i dati serve un disco in formato ext4.`;
  return `${path} sta su un disco di rete, o di un tipo che non conosco (${mount.type}): il database si rovinerebbe. Serve un disco collegato a questo computer, in formato ext4.`;
}
