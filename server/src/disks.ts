import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { codeOf, DAMAGE, isDiskFull } from './core/errors.ts';
import { newId } from './core/ids.ts';

// Su quale disco sta una cartella, e se va bene per ciò che ci si vuole mettere: lo usa il comando `nass`. E se quel disco c'è ancora: lo guarda il server.

export interface Mount {
  /** Dove è collegato: "/mnt/copia". */
  point: string;
  /** "ext4", "exfat", "cifs"… */
  type: string;
  /** "/dev/sda1", "//nas/cartella". */
  source: string;
  /** "8:1". Per btrfs e per i dischi di rete comincia con 0 e non dice nulla. */
  device: string;
  /** Si può solo leggere: l'ha voluto chi l'ha collegato, oppure il disco ha dato un errore e il sistema ha smesso di scriverci. */
  isReadOnly: boolean;
}

/** Legge `/proc/self/mountinfo`. */
export function parseMounts(text: string): Mount[] {
  const plain = (field = ''): string => field.replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8)));
  return text.split('\n').filter(Boolean).map((line) => {
    const [place = '', kind = ''] = line.split(' - ');
    const [, , device = '', , point] = place.split(' ');
    // Le ultime parole valgono per tutto il disco. Quelle prima, per questo punto solo: a un servizio systemd può lasciar scrivere in poche cartelle.
    const [type = '', source, how = ''] = kind.split(' ');
    return { point: plain(point), type, source: plain(source), device, isReadOnly: how.split(',').some((word) => ['ro', 'emergency_ro', 'shutdown'].includes(word)) };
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
export function diskBehind(mount: Mount, sys = '/sys'): string {
  if (mount.type === 'zfs') return mount.source.split('/')[0]!;
  const node = nodeOf(mount, sys);
  return node ? whole(node) : mount.source;
}

/** Dove il sistema descrive ciò che è collegato: "/sys/devices/…/sda/sda1". Null se non è su un disco di questo computer. */
function nodeOf({ source, device }: Mount, sys: string): string | null {
  const node = existsSync(source) ? realpathSync(source) : source;
  const known = [...(node.startsWith('/dev/') ? [join(sys, 'class/block', basename(node))] : []), join(sys, 'dev/block', device)].find((path) => existsSync(path));
  return known ? realpathSync(known) : null;
}

/** LUKS, LVM e RAID stanno sopra ad altri dischi. */
const below = (node: string): string[] => (existsSync(join(node, 'slaves')) ? readdirSync(join(node, 'slaves')).map((name) => realpathSync(join(node, 'slaves', name))) : []);

function whole(node: string): string {
  if (existsSync(join(node, 'partition'))) return whole(dirname(node));
  const [first] = below(node);
  return first ? whole(first) : node;
}

/**
 * Avvisa quando si stacca il disco che contiene un file. Chi lo stava usando da solo non ne esce: riceve errori anche dopo che il disco è tornato, perché ciò che
 * aveva aperto resta di un disco che non c'è più. Dove il sistema non lo sa dire (macOS, dischi di rete) non avvisa mai. Dà come smettere.
 */
export function watchDisk(path: string, onGone: () => void, { every = 3000, sys = '/sys', mount = mountOf(path) } = {}): () => void {
  let node = mount && nodeOf(mount, sys);
  // Un volume cifrato resta anche senza il suo disco: si guarda il disco. Un RAID invece va avanti con uno in meno.
  for (let one = node ? below(node) : []; one.length === 1; one = below(node)) node = one[0]!;
  if (!node) return () => {};
  const timer = setInterval(() => {
    if (existsSync(node)) return;
    clearInterval(timer);
    onGone();
  }, every);
  timer.unref();
  return () => clearInterval(timer);
}

/**
 * Il disco di una cartella è stato strappato via? Per un po' risulta ancora collegato, e a chi la guarda dà solo errori: qui non la si tocca. Dove non si può sapere
 * (macOS, dischi di rete) è no.
 */
export function isGone(path: string, { sys = '/sys', mount = covering(resolve(path), mounts()) } = {}): boolean {
  if (!mount) return false;
  return (mount.source.startsWith('/dev/') && !nodeOf(mount, sys)) || (isDock(resolve(path)) && !isDock(mount.point));
}

/**
 * Quanti errori ha dato un disco, e quando l'ultimo. Li annota ext4 sul disco stesso, e ce li lascia finché un controllo non lo trova a posto: di solito alla prossima
 * accensione. Per gli altri formati, e dove non si può sapere, non ne risulta nessuno.
 */
export function errorsOf(path: string, { sys = '/sys', mount = mountOf(path) } = {}): { count: number; at: number } {
  const node = mount && nodeOf(mount, sys);
  const read = (name: string): number => {
    const file = node && join(sys, 'fs/ext4', basename(node), name);
    return file && existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0;
  };
  return { count: read('errors_count'), at: read('last_error_time') * 1000 };
}

/**
 * Si può ancora scrivere in un archivio? Se no, l'errore. Di un disco che non risponde più il computer ricorda molte cose, e le racconta come se ci fosse ancora: per
 * sapere se è vivo bisogna scriverci.
 */
export async function troubleIn(archive: string): Promise<unknown> {
  // Ha il nome di un caricamento: se la corrente manca proprio adesso, un giorno lo butta il server.
  const trial = join(archive, 'uploads', `${newId()}.part`);
  try {
    const file = await open(trial, 'wx', 0o600);
    try {
      await file.write(trial);
      await file.sync();
    } finally {
      await file.close();
    }
    await rm(trial);
    return null;
  } catch (error) {
    // Pieno non vuol dire guasto.
    return isDiskFull(error) ? null : error;
  }
}

/** Che cosa non lascia più fare un disco: scrivere, o nemmeno leggere. */
export type Stuck = 'write' | 'all';

export const disks = {
  /** In un oggetto perché le prove, su un computer solo, possano fingere un secondo disco. */
  same(a: string, b: string): boolean {
    const [one, two] = [a, b].map((path) => {
      const mount = mountOf(path);
      return mount ? diskBehind(mount) : String(statSync(nearest(path)).dev);
    });
    return one === two;
  },
  /** Il disco che contiene una cartella non lascia più scrivere. */
  isReadOnly: (path: string): boolean => mountOf(path)?.isReadOnly ?? false,
  errors: (path: string): { count: number; at: number } => errorsOf(path),
  /**
   * Dopo un errore grave Linux non lascia più usare un disco finché non lo si ricollega, e l'elenco dei dischi non sempre lo dice. Uno collegato apposta in sola lettura è
   * un'altra cosa.
   */
  async stuck(archive: string): Promise<Stuck | null> {
    const code = codeOf(await troubleIn(archive));
    if (DAMAGE.includes(code)) return 'all';
    return code === 'EROFS' && (!this.isReadOnly(archive) || this.errors(archive).count > 0) ? 'write' : null;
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
