import { spawn, spawnSync } from 'node:child_process';
import { closeSync, constants, existsSync, fchmodSync, fchownSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, renameSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

// Le porte tra chi lavora sui dischi e il computer: programmi, file di sistema, orologio. Tutte qui, perché le prove possano usare un computer finto.

export interface Ran {
  code: number;
  out: string;
  err: string;
}

export interface RunOptions {
  /** Ciò che il programma legge. */
  input?: string;
  /** Millisecondi: un disco che si sta rompendo può tenere fermo un programma per sempre. */
  timeout?: number;
  /** Con i permessi di un altro utente. */
  as?: { uid: number; gid: number };
}

/** In byte. `free`: ciò che può scrivere chi non è root. */
export interface Room {
  used: number;
  free: number;
}

export interface Computer {
  /** Un percorso di questo computer; nelle prove la radice è una cartella qualunque. */
  at(path: string): string;
  /** Avvia un programma, mai con una shell. Rifiuta solo se non parte o è troppo lento: un codice diverso da 0 è una risposta. */
  run(program: string, args: string[], options?: RunOptions): Promise<Ran>;
  /** Da quanto è acceso, in microsecondi: lo stesso orologio con cui udev segna quando è comparso un disco. */
  awake(): number;
  now(): number;
  /** Una riga nel registro del computer. */
  say(text: string): void;
  /** Questo programma c'è. */
  has(program: string): boolean;
  /** Il sistema sta usando questo disco, o una sua parte. */
  isInUse(device: string): boolean;
  /** Quanto è pieno il disco che contiene un percorso. */
  room(path: string): Promise<Room>;
  /**
   * Il turno per i lavori che non possono incrociarsi: spostare i file, copiarli, aggiornare Mind. Se ce l'ha qualcun altro dice chi: «copia», «aggiornamento»,
   * «ripristino», «dischi». Appartiene al processo: se si interrompe torna libero da solo.
   */
  takeTurn(): (() => void) | string;
}

const MINUTE = 60_000;
const MOST = 16 * 1024 * 1024;

/** I programmi del sistema, dove li mette il sistema: il PATH di chi ha avviato il servizio non conta. */
const PATH = '/usr/sbin:/usr/bin:/sbin:/bin';

export function thisComputer(root = process.env['NASS_TEST_ROOT'] ?? ''): Computer {
  const env = { PATH: root ? process.env['PATH'] : PATH, LC_ALL: 'C', ...(root ? process.env : {}) };
  return {
    at: (path) => root + path,
    run: (program, args, options) => launch(program, args, env, options),
    awake: () => Number(process.hrtime.bigint() / 1000n),
    now: Date.now,
    // Un'etichetta può contenere di tutto: una riga del registro resta una riga.
    say: (text) => void process.stderr.write(`${text.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ')}\n`),
    has: (program) => (env.PATH ?? '').split(':').some((folder) => existsSync(`${folder}/${program}`)),
    isInUse: (device) => isInUse(root, device),
    room: roomIn,
    takeTurn: () => takeTurn(root + LOCK, env.PATH),
  };
}

/** Un disco che si sta rompendo può non rispondere più: allora non si sa quanto è pieno, ma la pagina non aspetta lui. */
async function roomIn(path: string): Promise<Room> {
  let timer: NodeJS.Timeout;
  const patience = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${path}: il disco non risponde`)), 10_000)));
  const { blocks, bfree, bavail, bsize } = await Promise.race([statfs(path), patience]).finally(() => clearTimeout(timer));
  return { used: (blocks - bfree) * bsize, free: bavail * bsize };
}

function launch(program: string, args: string[], env: NodeJS.ProcessEnv, { input = '', timeout = MINUTE, as }: RunOptions = {}): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd: '/', env, stdio: 'pipe', ...as });
    let [out, err, trouble] = ['', '', null as Error | null];
    const quit = (reason: Error): void => {
      trouble ??= reason;
      child.kill('SIGKILL');
    };
    const timer = setTimeout(() => quit(new Error(`${program}: nessuna risposta dopo ${timeout / 1000} secondi`)), timeout);
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      out += text;
      if (out.length > MOST) quit(new Error(`${program}: troppo da leggere`));
    });
    child.stderr.setEncoding('utf8').on('data', (text: string) => (err = (err + text).slice(-20_000)));
    child.stdin.on('error', () => {}).end(input);
    child.on('error', (error) => (trouble ??= error));
    child.on('close', (code) => {
      clearTimeout(timer);
      if (trouble) return reject(trouble);
      resolve({ code: code ?? 1, out, err });
    });
  });
}

/** Un programma che deve riuscire: altrimenti ciò che ha scritto finisce nell'errore. */
export async function must(computer: Computer, program: string, args: string[], options?: RunOptions): Promise<string> {
  const { code, out, err } = await computer.run(program, args, options);
  if (code !== 0) throw new Error(`${program} ${args.join(' ')}: uscita ${code}. ${err.trim() || out.trim()}`);
  return out;
}

/** Lo dice il sistema: aprire così un disco montato, o parte di un volume, dà EBUSY. Non legge e non scrive nulla. */
function isInUse(root: string, device: string): boolean {
  try {
    closeSync(openSync(root + device, constants.O_RDONLY | constants.O_EXCL));
  } catch (error) {
    // Uno che non si apre nemmeno è rotto, o non c'è più: non lo usa nessuno. E non si può cancellare, perché chi cancella lo deve aprire.
    return (error as NodeJS.ErrnoException).code === 'EBUSY';
  }
  return isHeld(root, basename(device));
}

/**
 * Una macchina virtuale usa un disco intero senza prenotarlo: si vede solo tra i file che i programmi tengono aperti. Chi lo legge soltanto non conta: c'è chi lo fa
 * per controllare come sta.
 */
function isHeld(root: string, kernel: string): boolean {
  const tried = <T>(work: () => T): T | null => {
    try {
      return work();
    } catch {
      // Intanto quel programma ha finito.
      return null;
    }
  };
  const node = `${root}/sys/class/block/${kernel}`;
  const names = [kernel, ...(tried(() => readdirSync(node)) ?? []).filter((name) => existsSync(join(node, name, 'partition')))].map((name) => `/dev/${name}`);
  const numbers = new Set(names.map((name) => tried(() => statSync(root + name).rdev)).filter(Boolean));
  for (const id of (tried(() => readdirSync(`${root}/proc`)) ?? []).filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid)) {
    for (const file of tried(() => readdirSync(`${root}/proc/${id}/fd`)) ?? []) {
      const open = `${root}/proc/${id}/fd/${file}`;
      const name = tried(() => readlinkSync(open));
      if (!name?.startsWith('/dev/')) continue;
      // Anche il numero, e non solo il nome: certe macchine virtuali hanno una /dev tutta loro.
      if (!names.includes(name) && !numbers.has(tried(() => statSync(open).rdev)!)) continue;
      const flags = /^flags:\s*([0-7]+)/m.exec(tried(() => readFileSync(`${root}/proc/${id}/fdinfo/${file}`, 'utf8')) ?? '')?.[1] ?? '0';
      if (parseInt(flags, 8) & (constants.O_WRONLY | constants.O_RDWR)) return true;
    }
  }
  return false;
}

/** Ciò che il sistema sa di un disco, o di una sua parte. */
export const sys = (computer: Computer, kernel: string, name: string): string | null => textOf(computer.at(`/sys/class/block/${kernel}/${name}`))?.trim() ?? null;

// ---------------------------------------------------------------- File che non devono mai restare a metà

export function syncFolder(path: string): void {
  const folder = openSync(path, 'r');
  try {
    fsyncSync(folder);
  } finally {
    closeSync(folder);
  }
}

/** Scrive un file in un colpo solo: anche se manca la corrente c'è quello di prima, o quello nuovo per intero. Tiene il proprietario e i permessi che aveva. */
export function replaceFile(path: string, text: string, mode = 0o644): void {
  const next = `${path}.nuovo`;
  const before = statSync(path, { throwIfNoEntry: false });
  const file = openSync(next, 'w', mode);
  try {
    if (before) fchownSync(file, before.uid, before.gid);
    fchmodSync(file, before ? before.mode & 0o7777 : mode);
    writeFileSync(file, text);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  renameSync(next, path);
  syncFolder(dirname(path));
}

/** Il testo di un file; null se non c'è. */
export function textOf(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null;
    throw error;
  }
}

/** Cambia a ogni accensione. Il nome e il numero che il sistema dà a un disco valgono solo finché resta lo stesso: dopo, può averli un altro. */
export const bootOf = (computer: Computer): string => textOf(computer.at('/proc/sys/kernel/random/boot_id'))?.trim() ?? '';

// ---------------------------------------------------------------- Uno alla volta

/** Lo stesso file, e lo stesso modo di bloccarlo, di install.sh e del comando `nass`. Chi ha il turno ci scrive chi è. */
const LOCK = '/run/nass.lock';

function takeTurn(path: string, programs: string | undefined): (() => void) | string {
  mkdirSync(dirname(path), { recursive: true });
  const file = openSync(path, constants.O_RDWR | constants.O_CREAT, 0o600);
  // Il blocco sta sul file aperto, che il programma riceve da noi: quando lui finisce resta nostro.
  const { status, error } = spawnSync('flock', ['-n', '3'], { env: { PATH: programs }, stdio: ['ignore', 'ignore', 'ignore', file] });
  if (status === 0) {
    ftruncateSync(file);
    writeSync(file, 'dischi\n');
    return () => closeSync(file);
  }
  closeSync(file);
  if (status === 1) return readFileSync(path, 'utf8').trim() || 'qualcuno';
  throw error ?? new Error(`flock: uscita ${status}`);
}

/**
 * Un servizio può avere un elenco dei dischi montati tutto suo: ciò che monta lo vede solo lui, e ciò che smonta per gli altri resta montato.
 * Con un'unità scritta male succede in silenzio, e si staccherebbe un disco ancora in uso: ci si ferma prima.
 */
export function checkMounts(computer: Computer): void {
  const [mine, all] = ['/proc/self/ns/mnt', '/proc/1/ns/mnt'].map((path) => computer.at(path));
  if (!existsSync(mine!) || !existsSync(all!)) return;
  const [a, b] = [statSync(mine!), statSync(all!)];
  if (a.ino !== b.ino || a.dev !== b.dev) throw new Error("Questo servizio vede i dischi in uno spazio tutto suo: nell'unità non ci devono essere PrivateMounts, PrivateTmp, Protect… o ReadWritePaths");
}
