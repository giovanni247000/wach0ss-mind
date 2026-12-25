import { chmodSync, existsSync, mkdirSync, rmdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { covering, parseMounts, type Mount } from '../disks.ts';
import { must, replaceFile, textOf, type Computer, type Ran } from './computer.ts';
import { wayTo } from './formats.ts';
import { PLACES, readEnv } from './memory.ts';
import { Stop } from './protocol.ts';
import { recall, settle } from './udev.ts';

// Collegare per sempre un disco scelto per Mind. Al posto di una riga in /etc/fstab c'è un'unità di systemd nostra: un errore lì dentro non tocca i dischi degli
// altri, e se il disco si stacca e torna si ricollega da solo.

const MINUTE = 60_000;

/** Come sono fatti gli UUID di ext4 e simili, di exFAT, e di NTFS. È l'unico dato del disco che finisce in un'unità: tutto il resto potrebbe contenere istruzioni. */
const UUID = /^([0-9A-F]{4}-[0-9A-F]{4}|[0-9A-F]{16}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
export const isUuid = (uuid: string | null): uuid is string => UUID.test(uuid ?? '');

/** Un percorso che si può scrivere in nass.env e in un'unità di systemd senza che voglia dire altro. */
export const isPlain = (path: string): boolean => /^(\/[A-Za-z0-9._-]+)+$/.test(path) && !path.includes('/..');

/** Dove si collega: il nome viene dall'UUID, mai dall'etichetta, che può contenere anche un percorso. */
export const pointFor = (uuid: string): string => `/mnt/mind-${uuid.replaceAll('-', '').slice(0, 8).toLowerCase()}`;

const escape = async (computer: Computer, path: string, suffix?: string): Promise<string> => (await must(computer, 'systemd-escape', ['-p', ...(suffix ? [`--suffix=${suffix}`] : []), path])).trim();
const unitPath = (computer: Computer, name: string): string => computer.at(join(PLACES.units, name));
const nameOf = (uuid: string): string => `/dev/disk/by-uuid/${uuid}`;

/** I file che servono a un disco: l'unità che lo collega, quanto aspettarlo, e quando controllarlo. */
async function filesFor(computer: Computer, uuid: string, point: string): Promise<{ mount: string; device: string; patience: string; check: string; fsck: string }> {
  const name = nameOf(uuid);
  const [mount, device, plain] = [await escape(computer, point, 'mount'), await escape(computer, name, 'device'), await escape(computer, name)];
  return { mount, device, patience: `${device}.d/50-mind.conf`, fsck: `systemd-fsck@${plain}.service`, check: `systemd-fsck@${plain}.service.d/50-mind.conf` };
}

export const mountUnit = (computer: Computer, point: string): Promise<string> => escape(computer, point, 'mount');

/** Collega un disco e fa in modo che si ricolleghi da solo. Dà il punto in cui si trova. */
export async function connect(computer: Computer, uuid: string, format: string): Promise<string> {
  if (!isUuid(uuid)) throw new Stop('format', { format });
  const point = pointFor(uuid);
  const way = await wayTo(computer, format, 'write');
  if ('code' in way) throw new Stop(way.code, way);
  const files = await filesFor(computer, uuid, point);
  await hide(computer, uuid);
  replaceUnit(computer, files.mount, `# Scritto da Mind: collega un disco scelto dalla pagina «Dischi». Si toglie da lì.
[Unit]
Description=Disco di Mind
Requires=${files.fsck}
After=${files.fsck}

[Mount]
What=${nameOf(uuid)}
Where=${point}
Type=${way.type}
Options=${way.options},nofail
# Se il disco viene strappato via mentre qualcuno lo usa: senza, resterebbe collegato quello che non c'è più, e quando torna non si ricollegherebbe.
LazyUnmount=yes

[Install]
# Con il dispositivo: quando si stacca e torna, si ricollega.
WantedBy=multi-user.target ${files.device}
`);
  // Se il disco manca, il computer si accende lo stesso e non lo aspetta a lungo.
  replaceUnit(computer, files.patience, '[Unit]\nJobRunningTimeoutSec=30\n');
  // Con il systemd di Ubuntu 22.04 un controllo che finisce troppo presto, su un disco rovinato, fermerebbe l'accensione.
  replaceUnit(computer, files.check, '[Unit]\nAfter=basic.target\n');
  await dock(computer, point);
  await must(computer, 'systemctl', ['daemon-reload']);
  const { code, err } = await bring(computer, files.mount, point, nameOf(uuid), ['enable', '--now']);
  if (code !== 0 || !isOn(computer, point)) {
    const { out } = await computer.run('journalctl', ['-u', files.mount, '-n', '20', '--no-pager', '-o', 'cat']);
    computer.say(`${point} non si collega: ${err.trim()} ${out.trim()}`);
    const { code: sound } = await computer.run('systemctl', ['is-failed', files.fsck]);
    await disconnect(computer, uuid);
    // Il driver di Windows si rifiuta di scrivere su un disco che Windows non ha chiuso bene.
    throw new Stop(format === 'ntfs' ? 'dirty' : sound === 0 ? 'damaged' : 'unreadable');
  }
  return point;
}

/**
 * Fa collegare a systemd il disco con questo nome. Prima lo si controlla, e se è stato strappato via il controllo ci scrive: se intanto udev se ne dimentica, si ricomincia. Quanto
 * aspettare un disco che non c'è lo dice la sua unità.
 */
export async function bring(computer: Computer, unit: string, point: string, name: string, verb = ['start']): Promise<Ran> {
  let ran: Ran | null = null;
  for (let tries = 0; tries < 4; tries++) {
    // Uno che non c'è davvero si aspetta una volta sola.
    if (!(await recall(computer, name)) && ran) continue;
    ran = await computer.run('systemctl', [...verb, unit], { timeout: 10 * MINUTE });
    // Udev lo riguarda appena il controllo ha finito: se il nome sparisce adesso, tra un attimo systemd lo scollega di nuovo.
    if (isOn(computer, point)) await settle(computer, 10);
    if (existsSync(computer.at(name))) break;
  }
  return ran!;
}

/** La cartella in cui si collega il disco. Vuota e bloccata: senza il disco lì dentro non scrive più nessuno, e non si riempie per sbaglio quello del sistema. */
async function dock(computer: Computer, point: string): Promise<void> {
  if (isOn(computer, point)) return;
  makeFolder(computer.at(point));
  // Alcuni file system non lo permettono: allora si fa senza.
  await computer.run('chattr', ['+i', point]);
}

/**
 * Il disco non serve più a Mind: si scollega e non torna da solo. Ciò che contiene resta. Ma se la configurazione dice che lì ci sono i file o le copie non si tocca,
 * nemmeno se adesso il disco manca: può averlo scritto chi amministra con install.sh, o un lavoro interrotto subito dopo il passaggio.
 */
export async function disconnect(computer: Computer, uuid: string): Promise<void> {
  if (!isUuid(uuid)) return;
  const point = pointFor(uuid);
  const env = readEnv(computer);
  if ([env['NASS_DATA_DIR'], env['NASS_COPIA']].some((folder) => `${folder}/`.startsWith(`${point}/`))) return;
  const files = await filesFor(computer, uuid, point);
  await unmount(computer, point);
  if (existsSync(unitPath(computer, files.mount))) await computer.run('systemctl', ['disable', '--now', files.mount], { timeout: 2 * MINUTE });
  for (const name of [files.patience, files.check]) {
    rmSync(unitPath(computer, name), { force: true });
    removeEmpty(computer.at(join(PLACES.units, name, '..')));
  }
  if (existsSync(computer.at(point)) && !isOn(computer, point)) {
    await computer.run('chattr', ['-i', point]);
    removeEmpty(computer.at(point));
  }
  await show(computer, uuid);
  // Per ultima: è da lei che si riconosce un disco di Mind. Se la corrente manca prima, più tardi si finisce di scollegarlo.
  rmSync(unitPath(computer, files.mount), { force: true });
  await computer.run('systemctl', ['daemon-reload']);
}

/** Scollega, finendo di scrivere. Se qualcuno lo sta usando si rifiuta, e non cambia nulla. */
export async function unmount(computer: Computer, point: string): Promise<void> {
  if (!isOn(computer, point)) return;
  const { err } = await computer.run('umount', [point], { timeout: 10 * MINUTE });
  if (isOn(computer, point)) throw new Stop('in_use', {}, { cause: new Error(err.trim()) });
}

/** Come le altre cartelle del sistema: chi lavora sui dischi ne farebbe una che legge solo root, e `systemctl cat nass` non andrebbe senza sudo. */
function makeFolder(path: string): void {
  if (mkdirSync(path, { recursive: true })) chmodSync(path, 0o755);
}

const replaceUnit = (computer: Computer, name: string, text: string): void => {
  const path = unitPath(computer, name);
  makeFolder(dirname(path));
  replaceFile(path, text);
};

/** Una cartella che contiene altro resta dov'è. */
function removeEmpty(path: string): void {
  try {
    rmdirSync(path);
  } catch (error) {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST', 'EBUSY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
}

const mountsOf = (computer: Computer): Mount[] => parseMounts(textOf(computer.at('/proc/self/mountinfo')) ?? '');

/** In questo punto adesso c'è un disco. */
export const isOn = (computer: Computer, point: string): boolean => mountsOf(computer).some((mount) => mount.point === point);

/** Il disco collegato in un punto; null se non c'è, o se è stato strappato via e ne resta solo il ricordo. Se cambia, ciò che si scrive lì finirebbe altrove. */
export const deviceAt = (computer: Computer, point: string): string | null => present(computer, mountsOf(computer).findLast((mount) => mount.point === point));

/** Come `deviceAt`, per il disco che contiene una cartella. */
export const deviceUnder = (computer: Computer, folder: string): string | null => present(computer, covering(folder, mountsOf(computer)));

/** Dove è collegato il disco che contiene una cartella. */
export const pointOver = (computer: Computer, folder: string): string => covering(folder, mountsOf(computer))?.point ?? '/';

const present = (computer: Computer, mount: Mount | null | undefined): string | null =>
  mount && (mount.device.startsWith('0:') || existsSync(computer.at(`/sys/dev/block/${mount.device}`))) ? `${mount.device} ${mount.source}` : null;

// ---------------------------------------------------------------- Il desktop

/**
 * Il desktop del computer non deve aprire da solo i dischi di Mind, né proporre di formattarli. E udev non deve riguardarli ogni volta che qualcuno ha finito di scriverci: lo farebbe mentre
 * li si collega, e a volte se li dimenticherebbe (udev.ts).
 */
const rule = (uuid: string): string => `SUBSYSTEM=="block", ENV{ID_FS_UUID}=="${uuid}", ENV{UDISKS_IGNORE}="1", OPTIONS+="nowatch"`;

async function rules(computer: Computer, uuid: string, change: (lines: string[]) => string[]): Promise<void> {
  const path = computer.at(PLACES.rules);
  const before = (textOf(path) ?? '').split('\n').filter((line) => line && !line.startsWith('#'));
  const after = change(before);
  if (after.join('\n') === before.join('\n')) return;
  if (after.length) {
    makeFolder(dirname(path));
    replaceFile(path, `# Scritto da Mind: i suoi dischi il desktop non li apre.\n${after.join('\n')}\n`);
  } else {
    rmSync(path, { force: true });
  }
  await computer.run('udevadm', ['control', '--reload']);
  // Un disco già collegato va guardato di nuovo, altrimenti la regola varrebbe solo dalla prossima volta. E si aspetta: subito dopo, di solito, lo si collega.
  if (!existsSync(computer.at(nameOf(uuid)))) return;
  await computer.run('udevadm', ['trigger', '--action=change', nameOf(uuid)]);
  await settle(computer, 10);
}

/** Va detto prima di formattare: il desktop apre un disco appena vede che ha un formato. */
export const hide = (computer: Computer, uuid: string): Promise<void> => rules(computer, uuid, (lines) => [...lines.filter((line) => line !== rule(uuid)), rule(uuid)]);
const show = (computer: Computer, uuid: string): Promise<void> => rules(computer, uuid, (lines) => lines.filter((line) => line !== rule(uuid)));

// ---------------------------------------------------------------- Chi aspetta il disco

/**
 * Ciò che i servizi di Mind devono sapere dei loro dischi: `points`, quali aspettare; `folders`, dove possono scrivere. Al server anche quali far ricollegare dopo un
 * errore grave (deploy/ricollega.sh). install.sh, per quelli collegati a mano, scrive lo stesso file con le stesse parole (`wait_for`).
 */
export async function attach(computer: Computer, service: 'nass' | 'nass-copia', points: string[], folders: string[] = []): Promise<void> {
  const name = `${service}.service.d/50-dischi.conf`;
  for (const point of points) await loosen(computer, point);
  if (points.length) {
    const units = (await Promise.all(points.map((point) => mountUnit(computer, point)))).join(' ');
    // Wants e non Requires: se il disco manca il servizio parte lo stesso, e spiega che cosa non trova. A ogni tentativo si prova anche a ricollegarlo.
    const loose = points.filter((point) => isLoose(point) && isPlain(point));
    const again = loose.length ? `Environment="NASS_RICOLLEGA=${loose.join(' ')}"\n` : '';
    const places = folders.length ? `\n[Service]\nReadWritePaths=${folders.map((folder) => `-${folder}`).join(' ')}\n${again}` : '';
    replaceUnit(computer, name, `# Scritto da Mind: quale disco aspettare.\n[Unit]\nWants=${units}\nAfter=${units}\n${places}`);
  } else {
    rmSync(unitPath(computer, name), { force: true });
    removeEmpty(computer.at(join(PLACES.units, name, '..')));
  }
  await must(computer, 'systemctl', ['daemon-reload']);
}

/** I dischi del sistema non si scollegano mai. */
const isLoose = (point: string): boolean => !/^\/(usr|var|home|boot|opt)?(\/|$)/.test(point);

/**
 * Un disco collegato da una riga di /etc/fstab e strappato via mentre qualcuno lo usa per il sistema resta collegato: quando torna, il suo posto è ancora occupato.
 * Alle unità scritte da noi lo dice già `connect`. install.sh scrive lo stesso file.
 */
async function loosen(computer: Computer, point: string): Promise<void> {
  if (!isLoose(point)) return;
  const unit = await mountUnit(computer, point);
  if (!existsSync(unitPath(computer, unit))) replaceUnit(computer, `${unit}.d/50-mind.conf`, '# Scritto da Mind: se il disco viene strappato via, il suo posto si libera.\n[Mount]\nLazyUnmount=yes\n');
}
