import { strict as assert } from 'node:assert';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { copyArchive } from '../src/copy.ts';
import { thisComputer, type Computer } from '../src/storage/computer.ts';
import { archive, AS_NODE, FLAGS, type Ran } from './cli-help.ts';

// Un Linux finto per provare gli script di deploy/ su qualunque computer: una cartella al posto della radice, e cli-linux.sh al posto dei comandi che
// cambierebbero il sistema. Node, il server e il comando `nass` sono quelli veri.

const NAMES = 'id useradd userdel chown dpkg dpkg-query apt-get apt-cache systemd-escape findmnt lsblk mount umount chattr udevadm flock systemctl systemd-run journalctl ufw curl install sleep apt-mark runuser dd'.split(' ');

let picked = 0;
/**
 * Una porta libera, per un server che partirà più tardi in un altro processo. A sceglierla non può essere il sistema: prima che quello parta, qualche volta darebbe
 * la stessa a un'altra prova. Sotto la 32000 da solo non ne dà nessuna, e ogni file di prove, che è un processo, ha le sue otto.
 */
export async function freePort(): Promise<number> {
  for (let tries = 0; tries < 8; tries++) {
    const port = 20_000 + (process.pid % 1500) * 8 + picked++ % 8;
    const server = createServer().listen(port, '127.0.0.1');
    if (!(await once(server, 'listening').then(() => true, () => false))) continue;
    server.close();
    await once(server, 'close');
    return port;
  }
  throw new Error('Nessuna delle otto porte di questo file di prove è libera');
}

export function program(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

/**
 * Un disco: dove, tipo, UUID, opzioni in /etc/fstab o "-". Al posto del tipo "-" vuol dire che sta in fstab ma adesso è scollegato. Quelli diversi da "/" stanno
 * dentro la radice finta.
 */
export type Row = [point: string, type: string, uuid: string, options: string];
export const SYSTEM: Row = ['/', 'ext4', 'uuid-sistema-p2', 'defaults'];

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
    // Si parte sempre da questa, qualunque sia quella vera: le prove dicono da quale versione a quale si passa.
    this.release('1.0.0');
  }

  /** Il pacchetto diventa quello di un'altra versione. */
  release(version: string): void {
    const path = join(this.source, 'package.json');
    writeFileSync(path, readFileSync(path, 'utf8').replace(/"version": "[^"]+"/, `"version": "${version}"`));
  }

  /** Fa fallire un comando di sistema, o lo rimette a posto. */
  breaks(name: 'chown' | 'useradd' | 'apt-get', isBroken = true): void {
    const path = join(this.fake, `${name}-si-rompe`);
    if (isBroken) writeFileSync(path, '');
    else rmSync(path);
  }

  /** Al posto di un comando ne mette uno che fa ciò che c'è scritto in `lines`, in bash; a fare il lavoro di sempre è `vero "$@"`. Rende come rimetterlo com'era. */
  replaces(name: string, lines: string): () => void {
    const [path, real] = [join(this.fake, 'bin', name), join(this.fake, 'vero', name)];
    const isOurs = existsSync(path);
    if (isOurs) {
      mkdirSync(dirname(real), { recursive: true });
      renameSync(path, real);
    }
    program(path, `#!/bin/bash\nvero() { '${isOurs ? real : `/bin/${name}`}' "$@"; }\n${lines}\n`);
    return () => {
      rmSync(path);
      if (isOurs) renameSync(real, path);
    };
  }

  /**
   * Udev sa questo dei dischi e delle loro parti ("sda" e "sda1"), e di `lost` si è dimenticato. Se gli si fanno guardare di nuovo proprio quelli, uno riprende il suo nome: `device`.
   * Per dimenticarsene un'altra volta basta togliere quel file.
   */
  forgets(device: string, lost: string[], known: Record<string, string>): void {
    for (const [kernel, about] of Object.entries({ ...known, ...Object.fromEntries(lost.map((kernel) => [kernel, 'ID_PART_TABLE_TYPE=gpt'])) })) {
      const node = this.path(`sys/class/block/${kernel}`);
      mkdirSync(node, { recursive: true });
      writeFileSync(join(node, /^sd[a-z]\d|\dp\d/.test(kernel) ? 'partition' : 'device'), '');
      writeFileSync(join(this.fake, `udev-${kernel}`), `DEVNAME=/dev/${kernel}\n${about}\n`);
    }
    rmSync(this.path(device), { force: true });
    this.replaces('udevadm', `vero "$@"
      case $* in
        info*) cat "$FAKE/udev-\${3##*/}" ;;
        'trigger --action=change ${lost.map((kernel) => `/dev/${kernel}`).join(' ')}') : >'${this.path(device)}' ;;
      esac`);
  }

  mounts(...rows: Row[]): void {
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
  /** Il contenuto di alcuni file, e quali file sono: chi ne riscrive uno, anche uguale, si vede. */
  look = (paths: string[]): object => Object.fromEntries(paths.map((path) => [path, [this.read(path), statSync(this.path(path)).ino]]));
  /** Questa unità di systemd parte da sola. */
  enabled = (unit: string): boolean => existsSync(join(this.fake, `acceso-${unit}`));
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

  #start(command: string, args: string[], detached = false): ChildProcessWithoutNullStreams {
    return spawn(command, args, {
      cwd: this.root, stdio: 'pipe', detached,
      env: {
        PATH: `${join(this.fake, 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: '/', LANG: 'C.UTF-8', FAKE: this.fake, NASS_TEST_ROOT: this.root,
        NASS_HOST: '127.0.0.1', NASS_PORT: String(this.port), ...AS_NODE, ...this.env,
      },
    });
  }

  async run(command: string, args: string[], input = ''): Promise<Ran> {
    const child = this.#start(command, args);
    const ran: Ran = { code: null, out: '', err: '' };
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (ran.out += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (ran.err += chunk));
    child.stdin.on('error', () => {}).end(input);
    return new Promise((done) => child.on('close', (code) => done({ ...ran, code })));
  }

  /** `sudo nass …` da un terminale: `press` manda un segnale a tutto ciò che ci sta lavorando, come Ctrl-C. */
  terminal(...args: string[]): { said: () => string; press: (signal: NodeJS.Signals) => void; ended: Promise<number | null> } {
    const child = this.#start(this.path('usr/local/bin/nass'), args, true);
    let out = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
    return { said: () => out, press: (signal) => void process.kill(-child.pid!, signal), ended: new Promise((done) => child.on('close', done)) };
  }

  /** Questo computer, visto da chi lavora sui dischi per la pagina «Dischi». */
  get computer(): Computer {
    return { ...thisComputer(this.root), run: async (name, args) => this.run(name, args).then(({ code, out, err }) => ({ code: code ?? 1, out, err })) };
  }

  /** Qualcuno prende il turno, con lo stesso codice di chi lo fa davvero. Dà come lasciarlo; se ce l'aveva già un altro, chi. */
  async hold(who: 'copia' | 'ripristino' | 'aggiornamento' | 'dischi'): Promise<(() => Promise<void>) | string> {
    const [computer, turn] = ['src/storage/computer.ts', 'deploy/turno.sh'].map((path) => join(this.source, path));
    const inNode = `const { thisComputer } = await import('${computer}'); const turn = thisComputer().takeTurn(); console.log(typeof turn === 'string' ? turn : ''); process.stdin.resume();`;
    const inBash = `. '${turn}'; if take_turn ${who}; then echo; read -r; else echo "$BUSY"; fi`;
    const child = who === 'dischi' ? this.#start('node', ['--input-type=module', '-e', inNode]) : this.#start('bash', ['-c', inBash]);
    const closed = new Promise<void>((done) => child.on('close', () => done()));
    const said = await new Promise<string>((done) => child.stdout.setEncoding('utf8').once('data', done));
    const release = (): Promise<void> => (child.stdin.end(), closed);
    if (said === '\n') return release;
    await release();
    return said.trim();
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

/** Un computer con l'archivio di qualcuno in `data`: cinque file. */
export async function inhabited(t: TestContext, data: string, ...rows: Row[]): Promise<Linux> {
  const pi = await linux(t);
  pi.mounts(SYSTEM, ...rows);
  const { nass } = await archive(t);
  await copyArchive(nass.dir, pi.path(data));
  return pi;
}

/** Una richiesta al server acceso dal finto systemctl. */
export function call(pi: Linux, method: string, path: string, body?: object): Promise<any> {
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port: pi.port, method, path: `/api/v1${path}`, rejectUnauthorized: false, headers: { 'Content-Type': 'application/json' } }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (chunk: string) => (text += chunk)).on('end', () => (res.statusCode === 200 ? done(JSON.parse(text)) : fail(new Error(`${res.statusCode} ${text}`))));
    });
    req.on('error', fail).end(body && JSON.stringify(body));
  });
}
