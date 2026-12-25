import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { AS_NODE, FLAGS, type Ran } from './cli-help.ts';

// Un Linux finto per provare gli script di deploy/ su qualunque computer: una cartella al posto della radice, e cli-linux.sh al posto dei comandi che
// cambierebbero il sistema. Node, il server e il comando `nass` sono quelli veri.

const NAMES = 'id useradd userdel chown dpkg dpkg-query apt-get apt-cache systemd-escape findmnt systemctl journalctl ufw curl install sleep'.split(' ');

/** Una porta libera adesso, per un server che partirà in un altro processo. */
export function freePort(): Promise<number> {
  return new Promise((done) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => done(port));
    });
  });
}

export function program(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

export class Linux {
  readonly root: string;
  /** I comandi finti, ciò che gli è stato chiesto e lo stato del sistema. */
  readonly fake: string;
  readonly port: number;
  /** La cartella `nass-server` che si installa: una copia, perché intanto qualcuno può star lavorando su quella vera. */
  source: string;
  env: Record<string, string> = {};

  constructor(dir: string, port: number) {
    this.root = join(dir, 'radice');
    this.fake = join(dir, 'finto');
    this.port = port;
    // Lo stesso Node delle prove, con le stesse opzioni.
    program(join(this.fake, 'bin/node'), `#!/bin/bash\nexec '${process.execPath}' ${FLAGS.map((flag) => `'${flag}'`).join(' ')} "$@"\n`);
    for (const name of NAMES) symlinkSync(join(import.meta.dirname, 'cli-linux.sh'), join(this.fake, 'bin', name));
    for (const name of ['packages', 'log', 'server.log']) writeFileSync(join(this.fake, name), '');
    mkdirSync(join(this.root, 'run/systemd/system'), { recursive: true });
    this.mounts(['/', 'ext4', 'uuid-sistema', 'defaults']);
    this.source = join(dir, 'nass-server');
    for (const part of ['src', 'admin', 'deploy', 'scripts', 'package.json']) cpSync(join(import.meta.dirname, '..', part), join(this.source, part), { recursive: true });
  }

  /** Il pacchetto diventa quello di un'altra versione. */
  release(version: string): void {
    const path = join(this.source, 'package.json');
    writeFileSync(path, readFileSync(path, 'utf8').replace(/"version": "[^"]+"/, `"version": "${version}"`));
  }

  /** Fa fallire un comando di sistema, o lo rimette a posto. */
  breaks(name: 'chown' | 'useradd', isBroken = true): void {
    const path = join(this.fake, `${name}-si-rompe`);
    if (isBroken) writeFileSync(path, '');
    else rmSync(path);
  }

  /** I dischi collegati: dove, tipo, UUID, opzioni in /etc/fstab o "-". Quelli diversi da "/" stanno dentro la radice finta. */
  mounts(...rows: [point: string, type: string, uuid: string, options: string][]): void {
    for (const [point] of rows) mkdirSync(join(this.root, point), { recursive: true });
    writeFileSync(join(this.fake, 'mounts'), rows.map(([point, ...rest]) => `${point === '/' ? point : this.path(point)} ${rest.join(' ')}\n`).join(''));
  }

  /** Qualcuno toglie un pacchetto. */
  uninstalls(name: string): void {
    const path = join(this.fake, 'packages');
    writeFileSync(path, readFileSync(path, 'utf8').replace(`${name}\n`, ''));
  }

  path = (path: string): string => join(this.root, path);
  read = (path: string): string => readFileSync(this.path(path), 'utf8');
  /** I comandi di sistema dati finora che cominciano così. */
  asked = (start: string): string[] => readFileSync(join(this.fake, 'log'), 'utf8').split('\n').filter((line) => line.startsWith(start));

  /** Il processo del server; null se è spento. */
  get pid(): number | null {
    const path = join(this.fake, 'pid');
    const pid = existsSync(path) ? Number(readFileSync(path, 'utf8')) : 0;
    try {
      return pid && process.kill(pid, 0) ? pid : null;
    } catch {
      return null;
    }
  }

  async stop(): Promise<void> {
    if (this.pid) process.kill(this.pid);
    while (this.pid) await sleep(20);
  }

  async run(command: string, args: string[], input = ''): Promise<Ran> {
    const child = spawn(command, args, {
      cwd: this.root, stdio: 'pipe',
      env: {
        PATH: `${join(this.fake, 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: '/', LANG: 'C.UTF-8', FAKE: this.fake, NASS_TEST_ROOT: this.root,
        NASS_HOST: '127.0.0.1', NASS_PORT: String(this.port), ...AS_NODE, ...this.env,
      },
    });
    const ran: Ran = { code: null, out: '', err: '' };
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (ran.out += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (ran.err += chunk));
    child.stdin.on('error', () => {}).end(input);
    return new Promise((done) => child.on('close', (code) => done({ ...ran, code })));
  }

  /** `sudo ./deploy/install.sh …`: pretende un codice d'uscita e restituisce ciò che ha scritto. */
  async install(code: number, args: string[] = [], input = '', umask = '022'): Promise<string> {
    const ran = await this.run('bash', ['-c', `umask ${umask}; exec "$0" "$@"`, join(this.source, 'deploy/install.sh'), ...args], input);
    assert.equal(ran.code, code, `install.sh ${args.join(' ')}\n${ran.out}\n${ran.err}`);
    return ran.out + ran.err;
  }

  /** `sudo nass …`, come lo ha installato lo script. */
  async nass(code: number, ...args: string[]): Promise<string> {
    const ran = await this.run(this.path('usr/local/bin/nass'), args);
    assert.equal(ran.code, code, `nass ${args.join(' ')}\n${ran.out}\n${ran.err}`);
    return ran.out + ran.err;
  }
}

export async function linux(t: TestContext): Promise<Linux> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'nass-linux-')));
  const system = new Linux(dir, await freePort());
  t.after(async () => {
    await system.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  return system;
}
