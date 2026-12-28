import { createHash } from 'node:crypto';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { covering, parseMounts } from '../disks.ts';
import { bootOf, must, sys, textOf, type Computer } from './computer.ts';
import { pointFor } from './connect.ts';
import { PLACES, readEnv, readMemory, readOrder, readProgress } from './memory.ts';
import type { Disk, Use } from './protocol.ts';
import { known, lookAgain, settle } from './udev.ts';

// Quali dischi ci sono e chi li usa. Si guarda ciò che è collegato adesso e anche ciò che lo è di solito: il disco delle copie resta tale anche quando
// non si riesce ad aprire, ed è proprio il momento in cui qualcuno viene qui a provare i pulsanti.

/** Un disco com'è adesso, con ciò che serve a lavorarci. */
export interface Found {
  id: string;
  key: string;
  name: string | null;
  serial: string | null;
  kind: Disk['kind'];
  size: number;
  /** "sda" e "/dev/sda": valgono finché il disco resta collegato. */
  kernel: string;
  device: string;
  /** Il numero che il sistema dà a ogni disco che compare: con lui un altro disco che prende lo stesso nome si riconosce. */
  diskseq: string;
  isReadOnly: boolean;
  /** Si toglie da una presa che resta lì, come una scheda dal suo lettore; o almeno lo dichiara, come le chiavette. */
  isRemovable: boolean;
  /** Ha una tabella delle partizioni, o un formato: qualcuno l'ha già preparato. */
  isMarked: boolean;
  uses: Use[];
  slices: Slice[];
  /** Quando è stato collegato, in microsecondi dall'accensione; null se non si sa. */
  plugged: number | null;
  /** Ce n'è un altro uguale in tutto. */
  hasTwin: boolean;
  /** L'UUID di una sua parte che collega Mind, a cui però non serve più: qualcuno la teneva occupata, e non si era riusciti a scollegarla. */
  left: string | null;
}

/** Una partizione; una chiavetta senza partizioni è la sola parte di sé stessa. */
export interface Slice {
  id: string;
  kernel: string;
  device: string;
  uuid: string | null;
  partuuid: string | null;
  label: string | null;
  format: string | null;
  size: number;
  /** Dove l'ha aperta il desktop di questo computer. */
  desktop: string | null;
  /** Dov'è collegata, se non dal desktop né da noi per guardarci. */
  point: string | null;
  /** Ci tornerà da sola quando il computer si riaccende: lo dice /etc/fstab, o un'unità. Se l'ha collegata qualcuno a mano, no. */
  isLasting: boolean;
  /** Un'altra parte ha lo stesso UUID, per esempio perché un disco è la copia dell'altro: chiedendo questa si può ottenere quella. */
  hasTwin: boolean;
  /** Non contiene file di nessuno: serve solo ad avviare il computer da cui viene il disco. */
  isAccessory: boolean;
}

export interface Survey {
  disks: Found[];
  /** Si sa su quale disco sta il sistema. Altrimenti non se ne cancella nessuno. */
  isSure: boolean;
}

/** Ciò che lsblk dice di un disco o di una sua parte. Da una versione all'altra i numeri diventano testo, e viceversa. */
interface Row {
  kname: string;
  'maj:min': string;
  size: number | string;
  ro: boolean | string | number;
  rm: boolean | string | number;
  tran?: string | null;
  vendor?: string | null;
  model?: string | null;
  serial?: string | null;
  wwn?: string | null;
  pttype?: string | null;
  ptuuid?: string | null;
  parttype?: string | null;
  partuuid?: string | null;
  partlabel?: string | null;
  fstype?: string | null;
  label?: string | null;
  uuid?: string | null;
  children?: Row[];
}
// Con NAME la risposta è un albero: le partizioni stanno dentro al loro disco.
const COLUMNS = 'NAME,KNAME,MAJ:MIN,SIZE,RO,RM,TRAN,VENDOR,MODEL,SERIAL,WWN,PTTYPE,PTUUID,PARTTYPE,PARTUUID,PARTLABEL,FSTYPE,LABEL,UUID';

/** Nelle prove i dischi sono finti: file che il sistema tratta come dischi, o memoria. */
const isTrial = process.env['NASS_DISCHI_PROVA'] === '1';
/** I dischi veri. Il tipo che dichiarano non basta: per lsblk è un disco anche la memoria compressa del Raspberry. */
const isDisk = (name: string): boolean => /^(sd[a-z]+|nvme\d+n\d+|mmcblk\d+|vd[a-z]+)$/.test(name) || (isTrial && /^loop\d+$/.test(name));
const isOn = (value: unknown): boolean => value === true || value === 1 || value === '1';
const clean = (text: string | null | undefined): string | null => text?.replace(/[\p{Cc}\p{Cf}\s_]+/gu, ' ').trim().slice(0, 60) || null;
const digest = (...values: unknown[]): string => createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 16);

/** Quante volte si è già aspettato di sapere qualcosa di ogni disco e di ogni parte, da quando sono collegati. */
const doubts = new WeakMap<Computer, Map<string, number>>();

/**
 * I dischi, dopo che udev li ha guardati, e quando è comparso ognuno e ogni sua parte. Uno appena collegato lsblk per un attimo lo vede già, ma vuoto: e lo sembra anche uno di cui
 * udev si è dimenticato. Prima di crederci si torna a chiedere. Due volte: poi è vuoto davvero.
 */
async function readRows(computer: Computer): Promise<{ rows: Row[]; plugged: Map<string, number> }> {
  const asked = doubts.get(computer) ?? new Map<string, number>();
  doubts.set(computer, asked);
  for (;;) {
    await settle(computer);
    const { blockdevices } = JSON.parse(await must(computer, 'lsblk', ['-J', '-b', '-o', COLUMNS])) as { blockdevices: Row[] };
    // Un lettore senza la sua scheda ha un disco grande zero.
    const rows = blockdevices.filter((row) => isDisk(row.kname) && Number(row.size));
    const plugged = new Map<string, number>();
    const [late, blank]: [string[], string[]] = [[], []];
    // Quello che si sta cancellando è vuoto, e non va disturbato.
    const doomed = readOrder(computer)?.erase?.device;
    for (const row of rows) {
      for (const node of [row, ...(row.children ?? [])]) {
        const at = (await known(computer, node.kname)).get('USEC_INITIALIZED');
        if (at) plugged.set(node.kname, Number(at));
        const isPart = sys(computer, node.kname, 'partition') !== null;
        const isBare = !node.fstype && (isPart ? !isAccessory(node) : node === row && !node.pttype);
        const key = `${node.kname}-${diskseqOf(computer, row)}`;
        if (at && !isBare) asked.delete(key);
        if ((at && !isBare) || `/dev/${row.kname}` === doomed || (asked.get(key) ?? 0) >= 2) continue;
        asked.set(key, (asked.get(key) ?? 0) + 1);
        (at ? blank : late).push(node.kname);
      }
    }
    if (!late.length && !blank.length) return { rows, plugged };
    if (late.length) await pause(200);
    if (blank.length) await lookAgain(computer, blank);
  }
}

/** Da Linux 5.15 il sistema dà un numero nuovo a ogni disco che compare. Prima non lo dice, e un disco non si distingue da quello che ne ha preso il posto. */
export const UNNUMBERED = '0';
const diskseqOf = (computer: Computer, row: Row): string => sys(computer, row.kname, 'diskseq') ?? UNNUMBERED;

export async function survey(computer: Computer): Promise<Survey> {
  const { rows, plugged } = await readRows(computer);
  const disks: Found[] = [];
  for (const row of rows) {
    const diskseq = diskseqOf(computer, row);
    const slice = (part: Row): Slice => ({
      id: `${part.kname}-${diskseq}`,
      kernel: part.kname,
      device: `/dev/${part.kname}`,
      uuid: part.uuid ?? null,
      partuuid: part.partuuid ?? null,
      label: clean(part.label),
      format: part.fstype ?? null,
      size: Number(part.size),
      desktop: null,
      point: null,
      isLasting: false,
      hasTwin: false,
      isAccessory: isAccessory(part),
    });
    const parts = row.children?.length ? row.children : row.fstype ? [row] : [];
    const serial = clean(row.serial);
    disks.push({
      id: digest(row.kname, diskseq, row.size, serial, row.wwn),
      key: digest(serial ?? row.wwn ?? row.ptuuid ?? row.uuid ?? row.model, row.size),
      name: nameOf(row, parts),
      serial: serial && serial.length > 3 ? serial.slice(-6) : null,
      kind: kindOf(computer, row),
      size: Number(row.size),
      kernel: row.kname,
      device: `/dev/${row.kname}`,
      diskseq,
      isReadOnly: isOn(row.ro),
      isRemovable: isOn(row.rm) || row.kname.startsWith('mmcblk'),
      isMarked: Boolean(row.pttype ?? row.fstype) || parts.length > 0,
      uses: [],
      slices: parts.map(slice),
      // Di una scheda in un lettore dicono qualcosa solo le sue parti: il disco è il lettore.
      plugged: [row, ...parts].flatMap(({ kname }) => plugged.get(kname) ?? []).reduce<number | null>((last, at) => Math.max(last ?? 0, at), null),
      hasTwin: false,
      left: null,
    });
  }
  const look = (row: Row): string => digest(row.vendor, row.model, row.size, row.serial);
  for (const [i, disk] of disks.entries()) {
    const row = rows.find((row) => row.kname === disk.kernel)!;
    disk.hasTwin = disks.some((other, j) => j !== i && look(rows.find((row) => row.kname === other.kernel)!) === look(row));
  }
  const isSure = assignUses(computer, disks, rows);
  const slices = disks.flatMap((disk) => disk.slices);
  for (const slice of slices) {
    // Un volume btrfs può stare su più dischi, e per forza hanno tutti lo stesso UUID: se è già collegato si sa qual è.
    const isWhole = slice.format === 'btrfs' && slice.point !== null;
    slice.hasTwin = slice.uuid !== null && !isWhole && slices.some((other) => other !== slice && other.uuid === slice.uuid);
  }
  return { disks, isSure };
}

function kindOf(computer: Computer, { kname, tran, rm }: Row): Disk['kind'] {
  if (kname.startsWith('mmcblk')) return sys(computer, kname, 'device/type') === 'MMC' ? 'memory' : 'card';
  if (tran !== 'usb') return isTrial ? 'disk' : 'internal';
  return isOn(rm) ? 'stick' : 'disk';
}

/** Nomi che ha già di fabbrica, o che gli abbiamo dato noi (la guida, per chi lo prepara a mano, usa «nass»), e che non dicono nulla. */
const PLAIN = /^(nass|no name|untitled|senza nome|usb( ?(drive|disk|flash|device|stick|key))*|(new|nuovo) volume|volume|data|disk|disco|mind-[0-9a-f]{8}|(mass|usb) ?storage.*|generic.*|(external|flash|portable) disk|storage device|sd\/mmc.*|card reader|ata|usb3?\.?\d?|(root|boot)(fs)?|system-boot|writable|.*-rootfs)$/i;

/** Come lo chiama chi lo usa, oppure marca e modello. */
function nameOf(row: Row, parts: Row[]): string | null {
  const labels = parts.filter((part) => !isAccessory(part)).sort((a, b) => Number(b.size) - Number(a.size)).map((part) => clean(part.label));
  const label = labels.find((label) => label && !PLAIN.test(label));
  if (label) return label;
  const [vendor, model] = [clean(row.vendor), clean(row.model)].map((text) => (text && !PLAIN.test(text) ? text : null));
  if (!model) return null;
  return vendor && !model.toLowerCase().startsWith(vendor.toLowerCase()) ? `${vendor} ${model}` : model;
}

/** Le parti che servono ad avviare un computer o a Windows per sé, e il contenitore delle partizioni logiche: non contengono file di nessuno. */
function isAccessory({ parttype, fstype, size, partlabel }: Row): boolean {
  const type = parttype?.toLowerCase() ?? '';
  if (['e3c9e316-0b5c-4db8-817d-f92df00215ae', '21686148-6449-6e6f-744e-656564454649', '0x5', '0xf', '0x85'].includes(type)) return true;
  return fstype === 'vfat' && Number(size) < 1.1e9 && (type === 'c12a7328-f81f-11d2-ba4b-00a0c93ec93b' || partlabel === 'EFI System Partition');
}

// ---------------------------------------------------------------- A che cosa serve ognuno

/** Un punto in cui è, o dovrebbe essere, collegato qualcosa, e i dischi su cui sta. */
interface Place {
  point: string;
  disks: string[];
  slice: string | null;
}

interface Named extends Place {
  /** Si ricollega da solo a ogni accensione. */
  isLasting: boolean;
}

const isSystem = (point: string): boolean => /^\/(usr|var|efi|boot(\/.*)?)?$/.test(point) || point === '[SWAP]';
const isInside = (path: string, point: string): boolean => point === '/' || path === point || path.startsWith(`${point}/`);
const isDock = (path: string): boolean => /^\/(mnt|media)\//.test(`${path}/`);

/** Dove porta un percorso, anche se la sua fine non c'è ancora. Una cartella può essere un collegamento a un'altra, su un altro disco. */
function trueOf(computer: Computer, path: string): string {
  const full = computer.at(path);
  if (existsSync(full)) return realpathSync(full).slice(computer.at('').length) || '/';
  return path === '/' ? path : join(trueOf(computer, dirname(path)), basename(path));
}

/** Dà a ogni disco il suo ruolo. Falso se non si capisce su quale sta il sistema. */
function assignUses(computer: Computer, disks: Found[], rows: Row[]): boolean {
  const mounted = mountedPlaces(computer);
  const named = namedPlaces(computer, disks, rows, mounted);
  const all: Place[] = [...mounted, ...named];
  const people = (textOf(computer.at('/etc/passwd')) ?? '').split('\n').map((line) => line.split(':')[0]!);
  /** Il desktop apre da solo ciò che si collega, in /media/<utente>/<etichetta>, o in /run/media nei sistemi più nuovi. */
  const isDesktop = (point: string): boolean => {
    const [, user] = /^(?:\/run)?\/media\/([^/]+)\/./.exec(point) ?? [];
    return Boolean(user) && people.includes(user!) && !named.some((place) => place.point === point);
  };
  const find = (kernel: string): Found | undefined => disks.find((disk) => disk.kernel === kernel);
  for (const { point, slice } of mounted) {
    const part = disks.flatMap((disk) => disk.slices).find((part) => part.kernel === slice);
    if (!part || !point.startsWith('/') || point.startsWith(`${PLACES.run}/`)) continue;
    const isLasting = named.some((place) => place.point === point && place.slice === slice && place.isLasting);
    if (isDesktop(point)) part.desktop ??= point;
    else if (part.point === null || (isLasting && !part.isLasting)) Object.assign(part, { point, isLasting });
  }

  const mounts = parseMounts(textOf(computer.at('/proc/self/mountinfo')) ?? '');
  /** Non sta su un disco di questo computer. Se è sulla rete e di là non risponde nessuno, anche solo guardare se c'è fermerebbe tutto. */
  const isAway = (folder: string): boolean => {
    const mount = covering(folder, mounts);
    return mount !== null && mount.point !== '/' && !nodesOf(computer, mount.source, mount.device).length;
  };

  /** Il punto che contiene una cartella. In /mnt e /media senza il suo disco non è nessuno: il disco del sistema non c'entra. */
  const holding = (folder: string | undefined): Place | null => {
    if (!folder) return null;
    const path = isAway(folder) ? folder : trueOf(computer, folder);
    const best = all.filter(({ point }) => point.startsWith('/') && isInside(path, point)).reduce<Place | null>((best, place) => (place.point.length > (best?.point.length ?? 0) ? place : best), null);
    return best && (isDock(best.point) || !isDock(path)) ? best : null;
  };
  const env = readEnv(computer);
  const memory = readMemory(computer);
  const unfinished = readProgress(computer);
  const chosen: [Use, Place | null, string | null | undefined][] = [
    ['archive', holding(env['NASS_DATA_DIR']), memory.archive?.uuid],
    ['backup', holding(env['NASS_COPIA']), memory.backup?.uuid],
    ['previous', holding(memory.previous?.folder), memory.previous?.uuid],
    // Dopo un lavoro non riuscito il disco resta collegato, per poter riprovare.
    ...(unfinished && unfinished.job.state !== 'done' && unfinished.order.kind !== 'cleanup' ? [['job', all.find(({ point }) => point === pointFor(unfinished.order.uuid)) ?? null, unfinished.order.uuid] as [Use, Place | null, string]] : []),
  ];
  const add = (use: Use, disk: Found | undefined): void => {
    if (disk && !disk.uses.includes(use)) disk.uses.push(use);
  };
  for (const { point, disks: names } of all) if (isSystem(point)) for (const name of names) add('system', find(name));
  for (const [use, place, uuid] of chosen) {
    for (const name of place?.disks ?? []) add(use, find(name));
    // Se non si sa dove sta, lo si riconosce dall'UUID. Se invece si sa no: ce l'ha uguale anche una sua copia.
    if (uuid && !place) add(use, disks.find((disk) => disk.slices.some((slice) => slice.uuid === uuid)));
  }
  // Di uno ancora da cancellare l'UUID non c'è: è quello che era quando lo si è scelto. Finché aspetta il suo turno nessuno lo apra, nemmeno per guardarlo.
  const doomed = readOrder(computer)?.erase;
  if (doomed?.boot === bootOf(computer)) add('job', disks.find(({ device, diskseq }) => device === doomed.device && diskseq === doomed.diskseq));
  const ours = new Set(chosen.map(([, place]) => place));
  for (const place of all) {
    if (isSystem(place.point) || isDesktop(place.point) || place.point.startsWith(`${PLACES.run}/`)) continue;
    // Un disco scelto per Mind può stare in più di un elenco: tra quelli collegati e in /etc/fstab.
    if ([...ours].some((one) => one?.point === place.point)) continue;
    for (const disk of place.disks.flatMap((name) => find(name) ?? [])) {
      add('other', disk);
      disk.left ??= disk.slices.find(({ uuid }) => uuid && pointFor(uuid) === place.point)?.uuid ?? null;
    }
  }
  for (const disk of disks) {
    // Se lo usa qualcuno che non si vede (un volume su più dischi, un contenitore), lo dice il kernel.
    const isOpen = disk.slices.some((slice) => slice.desktop) || mounted.some((place) => place.disks.includes(disk.kernel));
    if (!disk.uses.length && !isOpen && computer.isInUse(disk.device)) disk.uses.push('other');
  }
  return disks.some((disk) => disk.uses.includes('system')) && mounted.filter(({ point }) => isSystem(point)).every(({ disks }) => disks.length > 0);
}

/** Ciò che è collegato adesso, swap compreso. */
function mountedPlaces(computer: Computer): Place[] {
  const mounts = parseMounts(textOf(computer.at('/proc/self/mountinfo')) ?? '').map(({ point, source, device }) => ({ point, nodes: nodesOf(computer, source, device) }));
  const swaps = (textOf(computer.at('/proc/swaps')) ?? '').split('\n').filter((line) => line.startsWith('/dev/')).map((line) => ({ point: '[SWAP]', nodes: nodesOf(computer, line.split(/\s/)[0]!, '') }));
  return [...mounts, ...swaps].flatMap(({ point, nodes }) => {
    // Il resto (proc, tmpfs, dischi di rete) non sta su un disco di questo computer. Il sistema però deve stare da qualche parte.
    if (!nodes.length) return point === '/' ? [{ point, disks: [], slice: null }] : [];
    const disks = [...new Set(nodes.flatMap(disksUnder))];
    return disks.some(isDisk) || point === '/' ? [{ point, disks: disks.filter(isDisk), slice: nodes.length === 1 ? basename(nodes[0]!) : null }] : [];
  });
}

/** Il dispositivo di un mount, come percorso in /sys. Per numero, e se comincia con 0 (btrfs, ntfs-3g) per nome. */
function nodesOf(computer: Computer, source: string, device: string): string[] {
  const known = [device && !device.startsWith('0:') ? computer.at(`/sys/dev/block/${device}`) : null, source.startsWith('/dev/') ? computer.at(`/sys/class/block/${kernelName(computer, source)}`) : null];
  const path = known.find((path) => path && existsSync(path));
  return path ? [realpathSync(path)] : [];
}

/** "/dev/mapper/dati" → "dm-0". */
function kernelName(computer: Computer, device: string): string {
  const path = computer.at(device);
  return basename(existsSync(path) ? realpathSync(path) : path);
}

/** I dischi veri sotto un dispositivo. LUKS, LVM e RAID stanno sopra ad altri, anche a più d'uno. */
function disksUnder(node: string): string[] {
  if (existsSync(join(node, 'partition'))) return disksUnder(dirname(node));
  const below = existsSync(join(node, 'slaves')) ? readdirSync(join(node, 'slaves')) : [];
  return below.length ? below.flatMap((name) => disksUnder(realpathSync(join(node, 'slaves', name)))) : [basename(node)];
}

/** Ciò che dovrebbe essere collegato: /etc/fstab, /etc/crypttab e le unità di systemd, nostre e di altri. */
function namedPlaces(computer: Computer, disks: Found[], rows: Row[], mounted: Place[]): Named[] {
  const lines = (path: string): string[][] =>
    (textOf(computer.at(path)) ?? '').split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#')).map((line) => line.split(/\s+/));
  const folder = computer.at(PLACES.units);
  const units = existsSync(folder) ? readdirSync(folder, { withFileTypes: true }) : [];
  // Un'unità si accende da sola se la vuole qualcun altro: allora c'è un collegamento in una di queste cartelle.
  const wanted = new Set(units.filter((entry) => entry.isDirectory() && /\.(wants|requires)$/.test(entry.name)).flatMap(({ name }) => readdirSync(join(folder, name))));
  const named: [what: string, where: string, isLasting: boolean][] = [
    ...lines('/etc/fstab').map(([what = '', where = '', type, options = '']) => [what, type === 'swap' ? '[SWAP]' : plain(where), !/(^|,)noauto(,|$)/.test(options) || options.includes('x-systemd.automount')] as [string, string, boolean]),
    ...lines('/etc/crypttab').map(([, what = '']) => [what, '[cifrato]', true] as [string, string, boolean]),
    ...units.filter((entry) => entry.isFile() && entry.name.endsWith('.mount')).map(({ name }) => {
      const text = textOf(join(folder, name)) ?? '';
      return [/^What=(.*)$/m.exec(text)?.[1] ?? '', /^Where=(.*)$/m.exec(text)?.[1] ?? '', wanted.has(name) || wanted.has(name.replace(/mount$/, 'automount'))] as [string, string, boolean];
    }),
  ];
  return named.flatMap(([what, where, isLasting]) => {
    const point = where.replace(/(.)\/$/, '$1');
    const matches = matcher(computer, plain(what));
    const found = rows.filter((row) => disks.some((disk) => disk.kernel === row.kname)).flatMap((row) => [row, ...(row.children ?? [])].filter(matches).map((part) => ({ disk: row.kname, slice: part.kname })));
    // La copia di un disco risponde agli stessi nomi: se uno dei due è collegato proprio lì, si parla di quello. Se no potrebbe essere l'uno o l'altro.
    const here = found.filter(({ slice }) => mounted.some((place) => place.point === point && place.slice === slice));
    const those = here.length ? here : found;
    return those.length ? [{ point, disks: [...new Set(those.map(({ disk }) => disk))], slice: those.length === 1 ? those[0]!.slice : null, isLasting }] : [];
  });
}

/** Uno spazio in /etc/fstab si scrive \040. */
const plain = (field: string): string => field.replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8)));

/** Riconosce un disco da come lo si può nominare: UUID=…, LABEL="…", /dev/disk/by-uuid/…, /dev/disk/by-id/…, /dev/sda1. */
function matcher(computer: Computer, what: string): (row: Row) => boolean {
  const [, tag = '', value = ''] = /^(UUID|LABEL|PARTUUID|PARTLABEL)="?([^"]*)"?$/.exec(what) ?? /^\/dev\/disk\/by-(uuid|label|partuuid|partlabel)\/(.*)$/.exec(what) ?? [];
  if (!tag) return (row) => what.startsWith('/dev/') && row.kname === kernelName(computer, what);
  const key = tag.toLowerCase() as 'uuid' | 'label' | 'partuuid' | 'partlabel';
  // Nei nomi di /dev/disk uno spazio è \x20.
  const wanted = value.replace(/\\x([0-9a-f]{2})/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16))).toLowerCase();
  return (row) => Boolean(wanted) && row[key]?.toLowerCase() === wanted;
}
