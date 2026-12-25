import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { createApp, createArchive, type App } from '../src/app.ts';
import { readConfig } from '../src/config.ts';
import type { Computer, Ran, Room, RunOptions } from '../src/storage/computer.ts';
import type { Order } from '../src/storage/memory.ts';
import { Nass } from './help.ts';

// Un computer finto per le prove sui dischi: una cartella al posto della radice, dischi inventati, e al posto dei programmi di Linux qualche riga che ne
// imita gli effetti. Collegare un disco qui vuol dire spostare la sua cartella nel punto in cui lo si collega. Ciò che fa Linux davvero lo si prova altrove,
// con dischi virtuali (.github/workflows/prove.yml).

const ok = (out = ''): Ran => ({ code: 0, out, err: '' });
const bad = (err: string, code = 1): Ran => ({ code, out: '', err });

export interface Part {
  kernel: string;
  size: number;
  fstype: string | null;
  uuid: string | null;
  label?: string | null;
  parttype?: string | null;
  partlabel?: string | null;
  partuuid?: string | null;
  /** Quando è comparsa, se non insieme al suo disco: per esempio una scheda in un lettore. */
  plugged?: number;
  /** La cartella con ciò che contiene, quando non è collegata da nessuna parte. */
  store: string;
  /** Quanto dichiara di essere pieno, oltre a ciò che contiene davvero. */
  taken?: number;
}

export interface FakeDisk {
  kernel: string;
  size: number;
  tran: string;
  rm: boolean;
  ro: boolean;
  vendor: string | null;
  model: string | null;
  serial: string | null;
  diskseq: number;
  parts: Part[];
  /** Quando è stato collegato, in microsecondi dall'accensione. */
  plugged: number;
  isMarked: boolean;
  /** È appena comparso: quante volte bisogna ancora aspettare udev perché sappia che cos'è. */
  late?: number;
}

interface Mounted {
  point: string;
  type: string;
  source: string;
  device: string;
  options: string;
  part: Part | null;
}

const weight = (folder: string): number => readdirSync(folder, { recursive: true, withFileTypes: true }).reduce((sum, entry) => sum + (entry.isFile() ? statSync(join(entry.parentPath, entry.name)).size : 0), 0);

/** Come fa systemd-escape. */
const escaped = (path: string): string => (path.replace(/^\/+|\/+$/g, '') || '-').replace(/[^A-Za-z0-9:_./]|(^\.)/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`).replaceAll('/', '-');

export class FakeComputer implements Computer {
  readonly root: string;
  readonly disks: FakeDisk[] = [];
  readonly mounts: Mounted[] = [];
  /** Ciò che è stato chiesto ai programmi, e ciò che è finito nel registro. */
  readonly ran: string[] = [];
  readonly said: string[] = [];
  readonly enabled = new Set<string>(['nass.service']);
  /** Com'è finita l'ultima copia di sicurezza: 75 se ha trovato qualcun altro al lavoro. */
  copied = 0;
  /** I punti che qualcuno sta usando: non si riesce a scollegarli. */
  readonly busy = new Set<string>();
  /** I dischi che un programma tiene aperti senza averli prenotati, come una macchina virtuale: "sda". */
  readonly held = new Set<string>();
  /** I programmi che non ci sono, e la risposta di quelli che si vogliono far fallire. */
  readonly absent = new Set<string>();
  readonly broken = new Map<string, Ran>();
  /** Le parti che il controllo non riesce a riparare: non si collegano. */
  readonly damaged = new Set<Part>();
  /** Le parti di cui udev si è dimenticato: il disco è collegato, ma per il sistema lì non c'è nulla. */
  readonly #forgotten = new Set<Part>();
  /** Quante volte ancora udev si dimentica di un disco mentre lo si controlla e lo si collega. */
  slips = 0;
  /** Chi fa partire il servizio dei lavori: di solito la prova stessa. */
  worker: (() => Promise<void>) | null = null;
  /** Chi ha il turno, se non è nessuno di noi. */
  holder: string | null = null;
  uptime = 3600e6;
  readonly #since = performance.now();
  shift = 0;
  app: App | null = null;
  #seq = 10;
  #working: Promise<void> | null = null;

  constructor(root: string) {
    this.root = root;
    for (const folder of ['/run', '/var/lib', '/mnt', '/media', '/etc/nass', '/etc/systemd/system', '/etc/udev/rules.d', '/sys/block', '/sys/class/block', '/sys/dev/block', '/dev/disk/by-uuid', '/dev/disk/by-id', '/proc/self', '/proc/sys/kernel/random']) mkdirSync(this.at(folder), { recursive: true });
    this.#wake();
    writeFileSync(this.at('/etc/passwd'), 'root:x:0:0::/root:/bin/bash\nanna:x:1000:1000::/home/anna:/bin/bash\n');
    writeFileSync(this.at('/etc/fstab'), 'PARTUUID=aaaa-01  /boot/firmware  vfat  defaults  0  2\nPARTUUID=aaaa-02  /  ext4  defaults,noatime  0  1\n');
    writeFileSync(this.at('/proc/filesystems'), 'nodev\tsysfs\n\text3\n\text2\n\text4\n\tvfat\n\texfat\n\tntfs3\n\tbtrfs\n');
    // La scheda SD con il sistema.
    const card = this.plug({ kernel: 'mmcblk0', size: 64e9, tran: '', vendor: null, model: null, serial: '0x12345678', plugged: 3e6 }, [
      { size: 512e6, fstype: 'vfat', uuid: 'AAAA-0001', label: 'bootfs', parttype: '0xc', partuuid: 'aaaa-01' },
      { size: 63e9, fstype: 'ext4', uuid: '11111111-1111-4111-8111-111111111111', label: 'rootfs', parttype: '0x83', partuuid: 'aaaa-02' },
    ]);
    this.mounts.push(this.#row(card.parts[1]!, '/', 'ext4', 'rw'), this.#row(card.parts[0]!, '/boot/firmware', 'vfat', 'rw'));
    this.#writeMounts();
  }

  at = (path: string): string => this.root + path;
  awake = (): number => this.uptime + (performance.now() - this.#since) * 1000;
  now = (): number => Date.now() + this.shift;
  say = (text: string): void => void this.said.push(text);
  has = (program: string): boolean => !this.absent.has(program);
  #wake = (): void => writeFileSync(this.at('/proc/sys/kernel/random/boot_id'), `${randomUUID()}\n`);

  isInUse = (device: string): boolean => {
    const kernel = device.slice('/dev/'.length);
    const disk = this.disks.find((disk) => disk.kernel === kernel || disk.parts.some((part) => part.kernel === kernel));
    if (!disk) return false;
    return this.held.has(disk.kernel) || this.mounts.some(({ part }) => part && (part.kernel === kernel || (disk.kernel === kernel && disk.parts.includes(part))));
  };

  room = async (path: string): Promise<Room> => {
    const [mount] = this.mounts.filter(({ point }) => `${path}/`.startsWith(point === '/' ? this.at(point) : `${this.at(point)}/`)).sort((a, b) => b.point.length - a.point.length);
    if (!mount?.part) throw new Error(`${path}: il disco non risponde`);
    const { size, taken = 0 } = mount.part;
    const used = taken + (mount.point === '/' ? 0 : weight(this.at(mount.point)));
    return { used, free: Math.max(0, Math.floor(size * 0.98) - used) };
  };

  takeTurn = (): (() => void) | string => {
    if (this.holder) return this.holder;
    this.holder = 'dischi';
    return () => (this.holder = null);
  };

  // ---------------------------------------------------------------- I dischi

  /** Collega un disco. Le parti che non hanno una cartella ne ricevono una vuota. */
  plug(about: Partial<FakeDisk> & { kernel: string; size: number }, parts: Partial<Part>[] = []): FakeDisk {
    const disk: FakeDisk = {
      tran: 'usb', rm: false, ro: false, vendor: 'ACME', model: 'Portable', serial: `SN${this.#seq}00`, isMarked: parts.length > 0, plugged: this.uptime - 60e6, diskseq: this.#seq++, ...about, parts: [],
    };
    disk.parts = parts.map((part, i) => this.#part(disk, i + 1, part));
    this.disks.push(disk);
    this.#writeNodes(disk);
    return disk;
  }

  #part(disk: FakeDisk, number: number, part: Partial<Part>): Part {
    const kernel = `${disk.kernel}${/\d$/.test(disk.kernel) ? 'p' : ''}${number}`;
    const store = part.store ?? mkdtempSync(join(this.root, `disco-${kernel}-`));
    return { size: disk.size - 8 * 2 ** 20, fstype: null, uuid: null, ...part, kernel, store };
  }

  /** Lo strappa via. `lingers`: chi lo aveva collegato non se n'è ancora accorto. */
  yank(disk: FakeDisk, lingers = false): void {
    if (this.disks.includes(disk)) this.disks.splice(this.disks.indexOf(disk), 1);
    for (const mount of this.mounts.filter(({ part }) => part && disk.parts.includes(part))) {
      if (lingers) {
        renameSync(this.at(mount.point), mount.part!.store);
        mkdirSync(this.at(mount.point));
        mount.part = null;
      } else {
        this.#unmount(mount);
      }
    }
    for (const kernel of [disk.kernel, ...disk.parts.map((part) => part.kernel)]) {
      rmSync(this.at(`/sys/class/block/${kernel}`), { force: true });
      rmSync(this.at(`/dev/${kernel}`), { force: true });
    }
    rmSync(this.at(`/sys/block/${disk.kernel}`), { force: true });
    for (const name of readdirSync(this.at('/sys/dev/block'))) if (!existsSync(this.at(`/sys/dev/block/${name}`)) || !this.#kernels().has(readFileSync(this.at(`/sys/dev/block/${name}/nome`), 'utf8'))) rmSync(this.at(`/sys/dev/block/${name}`), { force: true });
    rmSync(this.at(`/sys/devices/${disk.diskseq}`), { recursive: true, force: true });
    for (const { uuid } of disk.parts) if (uuid) rmSync(this.at(`/dev/disk/by-uuid/${uuid}`), { force: true });
    this.#writeMounts();
  }

  /** Lo riattacca: è lo stesso disco, ma per il sistema è un altro. Se un'unità lo aspettava, si ricollega da solo. */
  replug(disk: FakeDisk): FakeDisk {
    const { diskseq: _, ...same } = disk;
    const again = this.plug({ ...same, plugged: this.uptime }, disk.parts);
    for (const part of again.parts) this.#startWaiting(part);
    return again;
  }

  /** È comparsa una parte: systemd la collega, se un'unità la aspettava. */
  #startWaiting({ uuid }: Part): void {
    for (const name of this.enabled) if (uuid && name.endsWith('.mount') && this.unit(name).includes(uuid)) this.#startMount(name);
  }

  /** Udev guarda una parte mentre qualcuno ci scrive, e se ne dimentica: il suo nome sparisce, e systemd la scollega. */
  forget(part: Part): void {
    this.#forgotten.add(part);
    rmSync(this.at(`/dev/disk/by-uuid/${part.uuid}`), { force: true });
    const mount = this.mounts.find((mount) => mount.part === part);
    if (mount) this.#unmount(mount);
  }

  /** Mentre si controlla e si collega una parte, può succedere che udev se ne dimentichi. */
  #slip(part: Part): boolean {
    if (this.slips < 1) return false;
    this.slips--;
    this.forget(part);
    return true;
  }

  #kernels = (): Set<string> => new Set(this.disks.flatMap((disk) => [disk.kernel, ...disk.parts.map((part) => part.kernel)]));
  #numbers = new Map<string, string>();
  #numberOf(kernel: string): string {
    if (!this.#numbers.has(kernel)) this.#numbers.set(kernel, `8:${this.#numbers.size + 1}`);
    return this.#numbers.get(kernel)!;
  }

  #writeNodes(disk: FakeDisk): void {
    const plug = this.at(`/sys/devices/${disk.diskseq}`);
    const device = join(plug, 'host/target');
    const node = join(device, 'block', disk.kernel);
    rmSync(node, { recursive: true, force: true });
    mkdirSync(node, { recursive: true });
    if (disk.tran === 'usb') {
      writeFileSync(join(plug, 'idVendor'), '1234');
      writeFileSync(join(plug, 'remove'), '');
      writeFileSync(join(device, 'delete'), '');
    }
    const link = (target: string, path: string): void => {
      rmSync(path, { force: true });
      symlinkSync(target, path);
    };
    const describe = (folder: string, kernel: string, size: number): void => {
      writeFileSync(join(folder, 'size'), String(size / 512));
      writeFileSync(join(folder, 'dev'), this.#numberOf(kernel));
      writeFileSync(join(folder, 'nome'), kernel);
      link(folder, this.at(`/sys/class/block/${kernel}`));
      link(folder, this.at(`/sys/dev/block/${this.#numberOf(kernel)}`));
      if (!existsSync(this.at(`/dev/${kernel}`))) writeFileSync(this.at(`/dev/${kernel}`), '');
    };
    describe(node, disk.kernel, disk.size);
    writeFileSync(join(node, 'diskseq'), String(disk.diskseq));
    link(device, join(node, 'device'));
    link(node, this.at(`/sys/block/${disk.kernel}`));
    for (const part of disk.parts) {
      mkdirSync(join(node, part.kernel));
      describe(join(node, part.kernel), part.kernel, part.size);
      writeFileSync(join(node, part.kernel, 'partition'), '1');
      if (part.uuid && !this.#forgotten.has(part)) link(this.at(`/dev/${part.kernel}`), this.at(`/dev/disk/by-uuid/${part.uuid}`));
    }
  }

  // ---------------------------------------------------------------- Ciò che è collegato

  #row = (part: Part, point: string, type: string, options: string): Mounted => ({ point, type, source: `/dev/${part.kernel}`, device: this.#numberOf(part.kernel), options, part });
  #writeMounts(): void {
    const plain = (path: string): string => path.replaceAll('\\', '\\134').replaceAll(' ', '\\040');
    writeFileSync(this.at('/proc/self/mountinfo'), this.mounts.map(({ point, type, source, device, options }, i) => `${30 + i} 1 ${device} / ${plain(point)} ${options} shared:1 - ${type} ${source} ${options}\n`).join(''));
  }

  /** Collega una parte in un punto, come farebbe `mount`. */
  mount(part: Part, point: string, type = part.fstype!, options = 'rw'): void {
    assert.ok(!this.mounts.some((mount) => mount.part === part), `${part.kernel} è già collegata: qui non si può in due posti`);
    const target = this.at(point);
    mkdirSync(target, { recursive: true });
    rmdirSync(target);
    renameSync(part.store, target);
    this.mounts.push(this.#row(part, point, type, options));
    this.#writeMounts();
  }

  /** Cambia com'è collegata una parte: per esempio in sola lettura. */
  remount(mount: Mounted, options: string): void {
    mount.options = options;
    this.#writeMounts();
  }

  #unmount(mount: Mounted): void {
    this.mounts.splice(this.mounts.indexOf(mount), 1);
    if (mount.part) {
      renameSync(this.at(mount.point), mount.part.store);
      mkdirSync(this.at(mount.point));
    }
    this.#writeMounts();
  }

  /** La cartella di una parte, ovunque sia adesso. */
  inside(part: Part, ...path: string[]): string {
    const mount = this.mounts.find((mount) => mount.part === part);
    return join(mount ? this.at(mount.point) : part.store, ...path);
  }

  unit = (name: string): string => readFileSync(this.at(`/etc/systemd/system/${name}`), 'utf8');

  #startMount(name: string): Ran {
    const text = this.unit(name);
    const [, what, where, type, options] = /What=(.*)\nWhere=(.*)\nType=(.*)\nOptions=(.*)\n/.exec(text)!;
    if (this.mounts.some((mount) => mount.point === where)) return ok();
    const uuid = what!.split('/').at(-1);
    const part = this.disks.flatMap((disk) => disk.parts).find((part) => part.uuid === uuid && !this.#forgotten.has(part));
    if (!part || this.damaged.has(part) || this.#slip(part)) return bad(`Dependency failed for ${where}`);
    if (this.broken.has('mount')) return this.broken.get('mount')!;
    this.mount(part, where!, type, options);
    return ok();
  }

  // ---------------------------------------------------------------- I programmi

  async run(program: string, args: string[], options: RunOptions = {}): Promise<Ran> {
    this.ran.push([program, ...args].join(' '));
    if (this.absent.has(program)) throw Object.assign(new Error(`spawn ${program} ENOENT`), { code: 'ENOENT' });
    const broken = this.broken.get(program);
    if (broken) return broken;
    const last = args.at(-1) ?? '';
    const kernel = last.replace(/^(--name=)?\/dev\//, '');
    const disk = this.disks.find((disk) => disk.kernel === kernel || disk.parts.some((part) => part.kernel === kernel));
    const part = disk?.parts.find((part) => part.kernel === kernel);
    switch (program) {
      case 'lsblk': return ok(JSON.stringify({ blockdevices: [...this.disks.map((disk) => this.#describe(disk)), { kname: 'zram0', 'maj:min': '254:0', size: 2e9, ro: false, rm: false }] }));
      case 'udevadm': return this.#udevadm(args);
      case 'systemd-escape': {
        const suffix = args.find((arg) => arg.startsWith('--suffix='))?.slice(9);
        return ok(`${escaped(last)}${suffix ? `.${suffix}` : ''}\n`);
      }
      case 'systemctl': return this.#systemctl(args);
      case 'systemd-mount': {
        const [device, point] = args.slice(-2) as [string, string];
        const found = this.disks.flatMap((disk) => disk.parts).find((part) => `/dev/${part.kernel}` === device);
        const type = args.find((arg) => arg.startsWith('--type='))!.slice(7);
        if (!found || type === 'rovinato') return bad('mount: wrong fs type, bad superblock');
        this.mount(found, point, type, args.find((arg) => arg.startsWith('--options='))!.slice(10));
        return ok();
      }
      case 'systemd-umount':
      case 'umount': {
        const mount = this.mounts.findLast((mount) => mount.point === last);
        if (!mount) return bad(`umount: ${last}: not mounted.`, 32);
        if (this.busy.has(last)) return bad(`umount: ${last}: target is busy.`, 32);
        this.#unmount(mount);
        return ok();
      }
      case 'wipefs':
        if (!disk) return bad(`wipefs: error: ${last}: probing initialization failed: No such file or directory`);
        if (part) Object.assign(part, { fstype: null, uuid: null, label: null });
        else Object.assign(disk, { parts: [], isMarked: false });
        this.#writeNodes(disk);
        return ok();
      case 'sfdisk':
        if (!disk) return bad('sfdisk: cannot open');
        disk.parts = [this.#part(disk, 1, { partlabel: 'mind' })];
        disk.isMarked = true;
        this.#writeNodes(disk);
        return ok();
      case 'mkfs.ext4':
        if (!disk || !part) return bad('mke2fs: No such file or directory');
        Object.assign(part, { fstype: 'ext4', uuid: args[args.indexOf('-U') + 1], label: args[args.indexOf('-L') + 1] });
        this.#writeNodes(disk);
        return ok();
      case 'blkid': return part?.uuid ? ok(`${part.uuid}\n`) : bad('', 2);
      case 'modprobe': return bad('', 1);
      case 'rm':
        // Solo ciò che si è messo da parte per leggerlo, che anche nelle prove sta davvero lì.
        assert.match(last, /^\/var\/tmp\/mind-[0-9a-f-]{36}$/);
        rmSync(last, { recursive: true, force: true });
        return ok();
      case 'f3probe': case 'chattr': case 'chown': case 'sync': case 'journalctl': case 'systemd-run': return ok();
      default: throw new Error(`Il computer finto non conosce ${program}`);
    }
  }

  #udevadm([verb, ...args]: string[]): Ran {
    if (verb === 'settle') for (const disk of this.disks) if (disk.late) disk.late--;
    const names = args.filter((arg) => /^(--name=)?\/dev\//.test(arg)).map((arg) => this.at(arg.replace('--name=', ''))).map((path) => basename(existsSync(path) ? realpathSync(path) : path));
    const all = this.disks.flatMap((disk) => [{ disk, part: null, kernel: disk.kernel }, ...disk.parts.map((part) => ({ disk, part, kernel: part.kernel }))]).filter(({ kernel }) => names.includes(kernel));
    if (verb === 'trigger') {
      for (const { disk, part } of all) {
        if (!part || !this.#forgotten.delete(part)) continue;
        this.#writeNodes(disk);
        this.#startWaiting(part);
      }
    }
    if (verb !== 'info') return ok();
    const [found] = all;
    if (!found) return bad('Unknown device');
    const { disk, part } = found;
    const lines = [
      `USEC_INITIALIZED=${part?.plugged ?? disk.plugged}`,
      // Una parte ripete ciò che si sa del suo disco.
      ...(disk.isMarked ? ['ID_PART_TABLE_TYPE=gpt'] : []),
      ...(part?.fstype && !this.#forgotten.has(part) ? [`ID_FS_TYPE=${part.fstype}`, `ID_FS_UUID=${part.uuid}`] : []),
    ];
    return ok([`DEVNAME=/dev/${found.kernel}`, ...(disk.late ? [] : lines), ''].join('\n'));
  }

  #describe(disk: FakeDisk): object {
    const row = (part: Part): object => {
      const { parttype, partuuid, partlabel, fstype, label, uuid }: Partial<Part> = this.#forgotten.has(part) ? {} : part;
      return {
        name: part.kernel, kname: part.kernel, 'maj:min': this.#numberOf(part.kernel), size: part.size, ro: false, rm: disk.rm, parttype: parttype ?? null, partuuid: partuuid ?? null, partlabel: partlabel ?? null,
        fstype: fstype ?? null, label: label ?? null, uuid: uuid ?? null,
      };
    };
    const { kernel, size, ro, rm, tran, vendor, model, serial, isMarked, parts } = disk;
    if (disk.late) return { name: kernel, kname: kernel, 'maj:min': this.#numberOf(kernel), size, ro, rm, tran, vendor, model, serial: null, wwn: null, pttype: null, ptuuid: null, fstype: null, label: null, uuid: null };
    return {
      name: kernel, kname: kernel, 'maj:min': this.#numberOf(kernel), size, ro, rm, tran: tran || null, vendor, model, serial, wwn: null, pttype: isMarked ? 'gpt' : null, ptuuid: isMarked ? `pt-${kernel}` : null,
      fstype: null, label: null, uuid: null, ...(parts.length ? { children: parts.map(row) } : {}),
    };
  }

  async #systemctl(args: string[]): Promise<Ran> {
    const names = args.filter((arg) => /\.(service|mount|timer|socket)$/.test(arg));
    const [verb] = args.filter((arg) => !arg.startsWith('-'));
    for (const name of names) {
      const wish = this.at(`/etc/systemd/system/multi-user.target.wants/${name}`);
      if (verb === 'enable') {
        this.enabled.add(name);
        mkdirSync(dirname(wish), { recursive: true });
        rmSync(wish, { force: true });
        symlinkSync(this.at(`/etc/systemd/system/${name}`), wish);
      }
      if (verb === 'disable') {
        this.enabled.delete(name);
        rmSync(wish, { force: true });
      }
      const starts = verb === 'start' || (verb === 'enable' && args.includes('--now'));
      const stops = verb === 'stop' || (verb === 'disable' && args.includes('--now'));
      if (name.endsWith('.mount') && !existsSync(this.at(`/etc/systemd/system/${name}`)) && starts && !this.#mountNamed((point) => `${escaped(point)}.mount` === name)) return bad(`Failed to start ${name}: Unit ${name} not found.`, 5);
      if (name.endsWith('.mount') && existsSync(this.at(`/etc/systemd/system/${name}`))) {
        const where = /Where=(.*)/.exec(this.unit(name))![1]!;
        if (starts) {
          const ran = this.#startMount(name);
          if (ran.code !== 0) return ran;
        }
        const mount = this.mounts.find((mount) => mount.point === where);
        if (stops && mount) this.#unmount(mount);
      }
      if (name === 'nass.service') {
        // Con --no-block nessuno aspetta di sapere com'è andata: se il disco dei file non c'è, il server ci riprova da solo.
        if (starts) await this.startServer().catch((error: unknown) => (args.includes('--no-block') ? this.say(String(error)) : Promise.reject(error)));
        if (stops) await this.stopServer();
      }
      if (name === 'nass-dischi-lavoro.service' && starts && this.worker) this.#working = this.worker();
    }
    if (verb === 'is-failed') return this.disks.some(({ parts }) => parts.some((part) => this.damaged.has(part) && names[0]!.includes(part.uuid!.replaceAll('-', '\\x2d')))) ? ok('failed\n') : bad('inactive\n', 1);
    if (verb === 'show' && names[0] === 'nass-copia.service') return ok(`ExecMainStatus=${this.copied}\n`);
    if (verb === 'show' && names[0]?.endsWith('.mount')) return ok(`${this.#whatOf(names[0])}\n`);
    if (verb === 'show') return ok(this.app ? 'ActiveState=active\nMainPID=123\n' : 'ActiveState=inactive\nMainPID=0\n');
    if (verb === 'is-active') return this.#working ? ok('active\n') : { code: 3, out: 'inactive\n', err: '' };
    return ok();
  }

  /**
   * Manca la corrente, e poi torna: di ciò che stava in memoria non resta nulla, e systemd riaccende ciò che deve. Il lavoro in corso lo riprende la prova.
   * `meanwhile`: ciò che succede ai dischi a computer spento.
   */
  async reboot(meanwhile: () => void = () => {}): Promise<void> {
    await this.stopServer();
    this.#working = null;
    this.holder = null;
    for (const mount of this.mounts.filter(({ point }) => point !== '/' && point !== '/boot/firmware')) this.#unmount(mount);
    rmSync(this.at('/run'), { recursive: true });
    mkdirSync(this.at('/run'));
    this.#wake();
    meanwhile();
    for (const name of this.enabled) if (name.endsWith('.mount')) this.#startMount(name);
    this.#mountNamed((_point, options) => !options.includes('noauto'));
    // Se il disco dei file non c'è il server non parte, e ci riprova.
    await this.startServer().catch((error: unknown) => this.say(String(error)));
  }

  /** Collega i dischi scritti in /etc/fstab. Vero se ce n'era almeno uno. */
  #mountNamed(isWanted: (point: string, options: string) => boolean): boolean {
    let isFound = false;
    for (const [what, point, type, options] of this.#named()) {
      const part = this.disks.flatMap((disk) => disk.parts).find((part) => part.uuid && what === `UUID=${part.uuid}` && !this.#forgotten.has(part));
      if (!part || !isWanted(point!, options!)) continue;
      isFound = true;
      if (!this.mounts.some((mount) => mount.part === part) && !this.#slip(part)) this.mount(part, point!, type);
    }
    return isFound;
  }

  #named = (): string[][] => readFileSync(this.at('/etc/fstab'), 'utf8').split('\n').map((line) => line.split(/\s+/));

  /** Il disco che collega un'unità, nostra o scritta da systemd per una riga di /etc/fstab. */
  #whatOf(name: string): string {
    if (existsSync(this.at(`/etc/systemd/system/${name}`))) return /^What=(.*)$/m.exec(this.unit(name))![1]!;
    const row = this.#named().find(([, point]) => point && `${escaped(point)}.mount` === name);
    return row?.[0]!.replace(/^UUID=/, '/dev/disk/by-uuid/') ?? '';
  }

  /** Aspetta che il lavoro in corso finisca. */
  async rest(): Promise<void> {
    await this.#working;
    this.#working = null;
  }

  // ---------------------------------------------------------------- Il server

  env(): Record<string, string> {
    return Object.fromEntries(readFileSync(this.at('/etc/nass/nass.env'), 'utf8').split('\n').filter((line) => line.includes('=')).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
  }

  async startServer(): Promise<void> {
    if (this.app || existsSync(this.at('/run/nass-dischi/fermo'))) return;
    const env = this.env();
    const app = createApp(this.config(this.at(env['NASS_DATA_DIR']!), env['NASS_SERVER_ID']));
    const { httpPort, httpsPort } = await app.start();
    this.app = app;
    this.nass = new Nass(app, app.ctx.config.dataDir, httpPort!, httpsPort);
  }
  nass: Nass = undefined as never;

  async stopServer(): Promise<void> {
    const app = this.app;
    this.app = null;
    await app?.close();
  }

  config(dataDir: string, serverId = ''): ReturnType<typeof readConfig> {
    return { ...readConfig({ NASS_DATA_DIR: dataDir, NASS_SERVER_ID: serverId, NASS_HOST: '127.0.0.1', NASS_MIN_FREE_MB: '0', NASS_LOG: 'error' }), port: 0, httpPort: 0, liveEvery: 0 };
  }
}

/** Un computer con il suo Mind già acceso, i file sulla scheda SD. Alla fine della prova sparisce tutto. */
export async function fakeComputer(t: TestContext): Promise<FakeComputer> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nass-dischi-')));
  const computer = new FakeComputer(root);
  const data = computer.at('/var/lib/nass');
  createArchive(computer.config(data));
  writeFileSync(computer.at('/etc/nass/nass.env'), '# Prova\nNASS_DATA_DIR=/var/lib/nass\nNASS_SERVER_ID=\nNASS_COPIA=\n');
  await computer.startServer();
  const id = computer.app!.ctx.settings.get('server_id') as string;
  writeFileSync(computer.at('/etc/nass/nass.env'), `# Prova\nNASS_DATA_DIR=/var/lib/nass\nNASS_SERVER_ID=${id}\nNASS_COPIA=\n`);
  t.after(async () => {
    await computer.rest();
    await computer.stopServer();
    rmSync(root, { recursive: true, force: true });
  });
  return computer;
}

/** Mette dei file in un disco. */
export function fill(folder: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    appendFileSync(join(folder, name), text);
  }
}

export type { Order };
