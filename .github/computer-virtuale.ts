import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

// Un computer intero in una macchina virtuale, con un Debian o un Ubuntu appena installato e dei dischi USB che si attaccano, si strappano, e la corrente che manca.
// Serve a prova-dischi.ts, sui computer di GitHub: ciò che fa systemd con un disco vero non si può imitare.

const run = promisify(execFile);
export const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** Un disco USB. Il contenuto sta in un file, e resta com'era anche quando si strappa. */
export interface Drive {
  id: string;
  file: string;
  vendor: string;
  model: string;
  serial: string;
  /** Una chiavetta, che dice di essere estraibile. */
  isStick?: boolean;
  /** Byte al secondo: con un disco troppo veloce certi momenti durano meno di quanto ci vuole a coglierli. */
  speed?: number;
}

/** Il telecomando di QEMU. */
class Remote {
  readonly #socket: Socket;
  readonly #waiting = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  readonly #events: { event: string; data?: any }[] = [];
  #next = 1;

  constructor(path: string) {
    this.#socket = connect(path);
    this.#socket.on('error', () => {});
    createInterface({ input: this.#socket }).on('line', (line) => {
      const message = JSON.parse(line);
      if (message.event) this.#events.push(message);
      const waiting = this.#waiting.get(message.id);
      if (!waiting) return;
      this.#waiting.delete(message.id);
      if (message.error) waiting.reject(new Error(`QEMU: ${message.error.desc}`));
      else waiting.resolve(message.return);
    });
  }

  ask(execute: string, args?: object): Promise<any> {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject });
      this.#socket.write(`${JSON.stringify({ execute, id, ...(args ? { arguments: args } : {}) })}\n`);
    });
  }

  async event(name: string, isThis: (data: any) => boolean): Promise<void> {
    for (let i = 0; i < 300; i++) {
      if (this.#events.some(({ event, data }) => event === name && isThis(data))) return;
      await sleep(50);
    }
    throw new Error(`QEMU non ha mai detto ${name}`);
  }

  close(): void {
    this.#socket.destroy();
  }
}

export class Computer {
  readonly #folder: string;
  #qemu: ChildProcess | null = null;
  #remote: Remote | null = null;
  /** I dischi attaccati, e quante volte se ne sono attaccati: ogni volta serve un nome nuovo. */
  readonly #plugged = new Map<string, string>();
  #count = 0;

  constructor(folder: string) {
    this.#folder = folder;
  }

  async boot(drives: Drive[] = []): Promise<void> {
    const at = (name: string): string => join(this.#folder, name);
    rmSync(at('telecomando'), { force: true });
    this.#plugged.clear();
    this.#qemu = spawn('qemu-system-x86_64', [
      '-machine', 'q35,accel=kvm', '-cpu', 'host', '-smp', '2', '-m', '2048', '-display', 'none', '-no-user-config', '-S',
      '-serial', `file:${at('schermo.txt')}`, '-qmp', `unix:${at('telecomando')},server=on,wait=off`,
      '-drive', `if=virtio,file=${at('sistema.qcow2')},format=qcow2`, '-drive', `file=${at('seme.img')},format=raw,media=cdrom,readonly=on`,
      '-netdev', 'user,id=rete,hostfwd=tcp:127.0.0.1:2222-:22,hostfwd=tcp:127.0.0.1:8443-:8443', '-device', 'virtio-net-pci,netdev=rete',
      '-device', 'qemu-xhci,id=usb',
    ], { stdio: ['ignore', 'inherit', 'inherit'] });
    for (let i = 0; i < 100 && !existsSync(at('telecomando')); i++) await sleep(50);
    this.#remote = new Remote(at('telecomando'));
    await this.#remote.ask('qmp_capabilities');
    for (const drive of drives) await this.plug(drive);
    await this.#remote.ask('cont');
    await this.#awake();
  }

  async #awake(): Promise<void> {
    for (let i = 0; i < 120; i++) {
      // Finché non ha finito di accendersi non è un computer che si usa.
      const state = await this.run('systemctl is-system-running --wait; true', { quiet: true }).catch(() => '');
      if (/running|degraded/.test(state)) return;
      await sleep(1000);
    }
    throw new Error('Il computer non si accende');
  }

  /** Un comando nel computer. Se non riesce, ciò che ha scritto finisce nell'errore. */
  async run(command: string, { quiet = false, input }: { quiet?: boolean; input?: string } = {}): Promise<string> {
    const args = ['-p', '2222', '-i', join(this.#folder, 'chiave'), '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=ERROR', '-o', 'ConnectTimeout=5', '-o', 'ServerAliveInterval=10', 'prova@127.0.0.1', command];
    const done = run('ssh', args, { maxBuffer: 64 * 1024 * 1024 });
    done.child.stdin?.end(input ?? '');
    try {
      const { stdout } = await done;
      if (!quiet) process.stdout.write(stdout.replace(/^(?=.)/gm, '    '));
      return stdout;
    } catch (error) {
      const { stdout, stderr } = error as { stdout: string; stderr: string };
      throw new Error(`${command.slice(0, 200)}\n${stdout}\n${stderr}`);
    }
  }

  /** Copia una cartella nel computer. */
  async send(folder: string, to: string): Promise<void> {
    const ssh = `ssh -p 2222 -i ${join(this.#folder, 'chiave')} -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR prova@127.0.0.1`;
    await run('bash', ['-c', `set -o pipefail; tar -C '${folder}' --exclude=.git --exclude=node_modules -c . | ${ssh} 'mkdir -p ${to} && tar -C ${to} -x'`]);
  }

  async plug(drive: Drive): Promise<void> {
    const name = `${drive.id}${++this.#count}`;
    const remote = this.#remote!;
    const content = { driver: 'raw', file: { driver: 'file', filename: drive.file } };
    if (drive.speed) await remote.ask('object-add', { 'qom-type': 'throttle-group', id: `freno-${name}`, limits: { 'bps-total': drive.speed } });
    await remote.ask('blockdev-add', { 'node-name': name, ...(drive.speed ? { driver: 'throttle', 'throttle-group': `freno-${name}`, file: content } : content) });
    await remote.ask('device_add', { driver: 'usb-bot', id: `usb-${name}`, bus: 'usb.0', serial: drive.serial });
    await remote.ask('device_add', {
      driver: 'scsi-hd', id: `disco-${name}`, bus: `usb-${name}.0`, 'scsi-id': 0, lun: 0, drive: name, vendor: drive.vendor, product: drive.model, serial: drive.serial, removable: Boolean(drive.isStick),
    });
    await remote.ask('qom-set', { path: `/machine/peripheral/usb-${name}`, property: 'attached', value: true });
    this.#plugged.set(drive.id, name);
  }

  /** Il filo tirato via, senza avvisare nessuno. */
  async yank(drive: Drive): Promise<void> {
    const name = this.#plugged.get(drive.id)!;
    const remote = this.#remote!;
    await remote.ask('device_del', { id: `usb-${name}` });
    await remote.event('DEVICE_DELETED', (data) => data?.device === `usb-${name}`);
    for (let i = 0; i < 100; i++) {
      const isFree = await remote.ask('blockdev-del', { 'node-name': name }).then(() => true, () => false);
      if (isFree) break;
      await sleep(50);
    }
    this.#plugged.delete(drive.id);
  }

  /** Manca la corrente. */
  async cut(): Promise<void> {
    const gone = new Promise((done) => this.#qemu!.once('exit', done));
    this.#remote!.close();
    this.#qemu!.kill('SIGKILL');
    await gone;
  }

  /** Riacceso per bene, da chi lo usa. */
  async restart(): Promise<void> {
    const before = await this.run('cat /proc/sys/kernel/random/boot_id', { quiet: true });
    await this.run('sudo systemctl reboot', { quiet: true }).catch(() => {});
    for (let i = 0; i < 120; i++) {
      await sleep(1000);
      const now = await this.run('cat /proc/sys/kernel/random/boot_id', { quiet: true }).catch(() => before);
      if (now !== before) return this.#awake();
    }
    throw new Error('Il computer non si riaccende');
  }

  /** Che cosa ha scritto, quando qualcosa non va. */
  async confess(): Promise<void> {
    const look = 'lsblk -o NAME,SIZE,TYPE,FSTYPE,LABEL,MOUNTPOINT,TRAN,RM,RO,SERIAL,MODEL; findmnt -o TARGET,SOURCE,FSTYPE,OPTIONS | grep -v -e /sys -e /proc -e /dev -e /run/; systemctl --failed --no-pager; sudo cat /etc/nass/nass.env | grep -v "^#"; '
      + 'sudo sh -c "ls -la /var/lib/nass-dischi /run/nass-dischi /etc/systemd/system/nass.service.d /mnt; ls /etc/systemd/system; head -c 3000 /var/lib/nass-dischi/*"; '
      + 'sudo journalctl -b --no-pager -o short-precise -u nass -u nass-dischi -u nass-dischi-lavoro -u nass-dischi.socket -u nass-copia -n 250 | grep -v ██; sudo dmesg | grep -v audit | tail -40; '
      // Che cosa sa udev di ogni disco, e che cosa c'è davvero scritto all'inizio.
      + 'for part in $(lsblk -nrpo NAME,TYPE | grep -v -e rom -e vda | cut -d " " -f 1); do echo "---- $part"; udevadm info "$part" | grep -e ID_FS -e ID_PART -e DEVLINKS -e SYSTEMD; sudo blkid -p -o udev "$part"; sudo dumpe2fs -h "$part" 2>&1 | grep -i -e state -e checksum -e error -e uuid -e feature; done; '
      + 'sudo journalctl -b -u systemd-udevd --no-pager -o short-precise -n 40';
    await this.run(`(${look}) 2>&1`).catch((error) => console.error(String(error)));
  }

  static async prepare(folder: string, publicKey: string): Promise<void> {
    writeFileSync(join(folder, 'utente.yaml'), `#cloud-config
users:
  - name: prova
    sudo: ALL=(ALL) NOPASSWD:ALL
    shell: /bin/bash
    ssh_authorized_keys: ['${publicKey.trim()}']
`);
    await run('cloud-localds', [join(folder, 'seme.img'), join(folder, 'utente.yaml')]);
  }
}
