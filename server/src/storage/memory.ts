import { closeSync, constants, existsSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { replaceFile, syncFolder, textOf, type Computer } from './computer.ts';
import type { Job, JobKind, Known } from './protocol.ts';

// Ciò che chi lavora sui dischi ricorda: la configurazione di Mind, i dischi scelti, il lavoro in corso e com'è finito l'ultimo.

/** Dove sta che cosa. `run` è di root e sparisce a ogni riavvio; `state` è di root e resta. */
export const PLACES = {
  socket: '/run/nass-dischi.sock',
  run: '/run/nass-dischi',
  state: '/var/lib/nass-dischi',
  env: '/etc/nass/nass.env',
  units: '/etc/systemd/system',
  rules: '/etc/udev/rules.d/90-nass-dischi.rules',
  code: '/opt/nass',
};

// ---------------------------------------------------------------- nass.env

/** Le voci di nass.env. Se una compare più volte vale l'ultima, come per systemd. */
export function readEnv(computer: Computer): Record<string, string> {
  const lines = (textOf(computer.at(PLACES.env)) ?? '').split('\n').map((line) => /^([A-Z_]+)=(.*)$/.exec(line));
  const env = Object.fromEntries(lines.filter((line) => line !== null).map(([, key, value]) => [key!, value!.trim().replace(/^(["'])(.*)\1$/, '$2')]));
  // Chi lo scrive a mano può aggiungere una barra in fondo. È la stessa cartella, ma qui si confrontano i percorsi.
  for (const key of ['NASS_DATA_DIR', 'NASS_COPIA']) if (env[key]) env[key] = posix.normalize(env[key]).replace(/(?<=.)\/$/, '');
  return env;
}

/** Cambia alcune voci in un colpo solo, e lascia il resto com'è. */
export function writeEnv(computer: Computer, changes: Record<string, string>): void {
  const path = computer.at(PLACES.env);
  let text = textOf(path);
  if (!text) throw new Error(`${path} manca, o è vuoto`);
  for (const [key, value] of Object.entries(changes)) {
    // Questo file lo leggono programmi di root: un a capo aggiungerebbe una riga scelta da qualcun altro.
    if (/\p{Cc}/u.test(value)) throw new Error(`${key}: il valore non è una riga sola`);
    const line = `${key}=${value}`;
    const pattern = new RegExp(`^${key}=.*$`, 'gm');
    text = pattern.test(text) ? text.replace(pattern, () => line) : `${text.replace(/\n*$/, '\n')}${line}\n`;
  }
  replaceFile(path, text, 0o640);
}

// ---------------------------------------------------------------- I dischi scelti

/** Un disco scelto per Mind. Si riconosce dall'UUID di ciò che contiene: il nome `sda` e il numero che gli dà il sistema cambiano a ogni accensione. */
export interface Chosen extends Known {
  uuid: string;
  /** Dov'è collegato, e la cartella di Mind lì dentro. */
  point: string;
  folder: string;
  /** L'unità che lo collega l'abbiamo scritta noi. */
  managed: boolean;
  last_seen_at: number | null;
}

export interface Left extends Known {
  uuid: string | null;
  point: string;
  folder: string;
  managed: boolean;
  bytes: number;
  moved_at: number;
  /** Tutto ciò che conteneva è stato riletto dal disco nuovo: solo allora si può eliminare. */
  complete: boolean;
  /** Il lavoro che lo ha lasciato lì: lo stesso sta scritto nella cartella, in spostato.json. */
  job: string;
  /** Com'era il suo database: se è diverso qualcuno l'ha usato ancora, e forse quello buono è lui. */
  state: string;
}

export interface Memory {
  archive: Chosen | null;
  backup: Chosen | null;
  previous: Left | null;
}

const file = (computer: Computer, name: string): string => computer.at(join(PLACES.state, name));

function readJson<T>(computer: Computer, name: string): T | null {
  const text = textOf(file(computer, name));
  if (text === null) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    computer.say(`${file(computer, name)} non si legge: faccio come se non ci fosse`);
    return null;
  }
}

function writeJson(computer: Computer, name: string, value: object): void {
  mkdirSync(computer.at(PLACES.state), { recursive: true, mode: 0o700 });
  replaceFile(file(computer, name), `${JSON.stringify(value, null, 2)}\n`, 0o600);
}

/** Vale finché lo dice anche nass.env: chi amministra può aver cambiato una cartella con install.sh, e di quel disco qui non si sa nulla. */
export function readMemory(computer: Computer): Memory {
  const { archive, backup, previous }: Partial<Memory> = readJson<Memory>(computer, 'dischi.json') ?? {};
  const env = readEnv(computer);
  const still = (chosen: Chosen | null | undefined, folder: string | undefined): Chosen | null => (chosen && chosen.folder === folder ? chosen : null);
  // Nella cartella di prima ci si può tornare: allora quei file sono di nuovo quelli in uso.
  const isBack = previous?.folder === env['NASS_DATA_DIR'];
  return { archive: still(archive, env['NASS_DATA_DIR']), backup: still(backup, env['NASS_COPIA']), previous: isBack ? null : (previous ?? null) };
}

export function remember(computer: Computer, changes: Partial<Memory>): void {
  writeJson(computer, 'dischi.json', { ...readMemory(computer), ...changes });
}

// ---------------------------------------------------------------- Il lavoro in corso

/** Che cosa fare. Si scrive una volta sola, prima di cominciare: chi riprende dopo un'interruzione deve fare la stessa cosa sullo stesso disco. */
export interface Order {
  id: string;
  kind: JobKind;
  disk: Job['disk'];
  /** Il disco da cancellare prima di usarlo, com'era quando chi amministra ha detto di sì; null se non si cancella. `boot`: in quale accensione. */
  erase: { boot: string; device: string; diskseq: string; size: number; probe: boolean } | null;
  /** L'UUID del disco: quello che ha, o quello che gli si darà cancellandolo. */
  uuid: string;
  format: string;
  /** Il punto dov'è già collegato per scelta di chi amministra, con una riga in /etc/fstab: allora non lo colleghiamo noi. */
  point: string | null;
  /** La cartella di Mind sul disco, a partire dalla sua radice. */
  path: string[];
  /** Per `cleanup` e `discard`: la cartella da eliminare. */
  folder: string | null;
  server_id: string;
  /** I contenuti illeggibili che chi amministra ha detto di lasciare indietro. Per qualunque altro si chiede di nuovo. */
  accept_losses: string[];
}

/** A che punto è, o com'è finito. `order` serve a riprovare. */
export interface Progress {
  job: Job;
  order: Order;
  /** `started`: il disco è forse mezzo cancellato, e da soli non si riprende; `done`: è pronto, e non si cancella una seconda volta. */
  erased: 'no' | 'started' | 'done';
  /** Il passaggio è avvenuto: l'archivio è quello nuovo, e indietro non si torna. */
  has_switched: boolean;
  /** Sul disco nuovo c'è già qualcosa di Mind, da togliere se si rinuncia. */
  is_partial: boolean;
  /** Che cosa resta dov'era l'archivio. Si annota prima del passaggio, e vale solo dopo. */
  previous: Left | null;
  /** Dove vanno le copie dopo il passaggio, se con i file di un altro Mind la cartella di adesso non va più bene. */
  backup: Chosen | null;
  /** I contenuti illeggibili per cui ci si è fermati a chiedere. */
  lost: string[];
}

/** Un disco ancora da cancellare, o cancellato a metà, si sceglie di nuovo: chi conferma deve rivedere qual è e che cosa contiene. */
export const canResume = ({ order, erased }: Progress): boolean => !order.erase || erased === 'done';

const ORDER = 'in-corso';
const PROGRESS = 'lavoro.json';

export const readOrder = (computer: Computer): Order | null => readJson<Order>(computer, ORDER);
export const hasOrder = (computer: Computer): boolean => existsSync(file(computer, ORDER));

/** Falso se c'è già un lavoro in corso. */
export function placeOrder(computer: Computer, order: Order): boolean {
  const path = file(computer, ORDER);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  let handle: number;
  try {
    handle = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
  try {
    writeFileSync(handle, `${JSON.stringify(order, null, 2)}\n`);
    fsyncSync(handle);
  } catch (error) {
    // Un ordine a metà terrebbe occupati i dischi, e nessuno saprebbe che cosa fare.
    rmSync(path, { force: true });
    throw error;
  } finally {
    closeSync(handle);
  }
  syncFolder(dirname(path));
  return true;
}

export function dropOrder(computer: Computer): void {
  rmSync(file(computer, ORDER), { force: true });
  syncFolder(computer.at(PLACES.state));
}

/** L'avanzamento cambia ogni secondo, e una scheda SD si consuma a riscriverla: lì si salva solo ciò che serve per riprendere, il resto sta in memoria. */
const LIVE = join(PLACES.run, PROGRESS);
export function readProgress(computer: Computer): Progress | null {
  const live = textOf(computer.at(LIVE));
  return live === null ? readJson<Progress>(computer, PROGRESS) : (JSON.parse(live) as Progress);
}
export function writeProgress(computer: Computer, progress: Progress, isLasting = true): void {
  if (isLasting) writeJson(computer, PROGRESS, progress);
  mkdirSync(computer.at(PLACES.run), { recursive: true, mode: 0o700 });
  writeFileSync(computer.at(`${LIVE}.nuovo`), JSON.stringify(progress), { mode: 0o600 });
  renameSync(computer.at(`${LIVE}.nuovo`), computer.at(LIVE));
}
export function dropProgress(computer: Computer): void {
  for (const path of [computer.at(LIVE), file(computer, PROGRESS)]) rmSync(path, { force: true });
}

/** Chiede al lavoro in corso di fermarsi. */
const HALT = 'ferma';
export const askToStop = (computer: Computer): void => writeFileSync(file(computer, HALT), '');
export const isAskedToStop = (computer: Computer): boolean => existsSync(file(computer, HALT));
export const forgetStop = (computer: Computer): void => rmSync(file(computer, HALT), { force: true });

/** Finché c'è questo file il server non si accende, nemmeno a mano (nass.service). Sparisce con un riavvio. */
export const holdServer = (computer: Computer): void => {
  mkdirSync(computer.at(PLACES.run), { recursive: true, mode: 0o700 });
  writeFileSync(computer.at(join(PLACES.run, 'fermo')), '');
};
export const freeServer = (computer: Computer): void => rmSync(computer.at(join(PLACES.run, 'fermo')), { force: true });
