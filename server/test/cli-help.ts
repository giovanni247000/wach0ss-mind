import { strict as assert } from 'node:assert';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import { createApp, type App } from '../src/app.ts';
import { Refusal } from '../src/backup.ts';
import { readConfig } from '../src/config.ts';
import { startNass, Nass, type Client } from './help.ts';
import { noise, sha256 } from './upload-help.ts';

// Aiuti per le prove sul comando `nass`: parte davvero, in un processo suo.

const CLI = join(import.meta.dirname, '../src/cli.ts');
/** Le opzioni di Node delle prove, senza quelle che lanciano altre prove. */
export const FLAGS = process.execArgv.filter((flag, i, all) => /^--(import|disable-warning)/.test(flag) || all[i - 1] === '--import');

/** Per ogni programma lanciato con un ambiente pulito. Il Node 24 delle prove può essere quello di un'app Electron: senza, si aprirebbe l'app. */
export const AS_NODE: Record<string, string> = process.env['ELECTRON_RUN_AS_NODE'] ? { ELECTRON_RUN_AS_NODE: '1' } : {};

export interface Ran {
  code: number | null;
  out: string;
  err: string;
}

const dirs: string[] = [];
process.on('exit', () => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** Una cartella che sparisce quando sono finite tutte le prove del file, e si sono spenti i server che ci lavorano. */
export function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'nass-cli-')));
  dirs.push(dir);
  return dir;
}

/** Il minimo che un comando deve sapere: dove sono i dati e su che porta risponde il server. */
export const envOf = (nass: Nass): Record<string, string> => ({ NASS_DATA_DIR: nass.dir, NASS_HOST: '127.0.0.1', NASS_PORT: String(nass.httpsPort) });

export function start(args: string[], env: Record<string, string>): { child: ChildProcess; ended: Promise<Ran> } {
  const child = spawn(process.execPath, [...FLAGS, CLI, ...args], { env: { PATH: process.env['PATH'], HOME: '/', ...AS_NODE, ...env } as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  const ran: Ran = { code: null, out: '', err: '' };
  child.stdout!.setEncoding('utf8').on('data', (chunk: string) => (ran.out += chunk));
  child.stderr!.setEncoding('utf8').on('data', (chunk: string) => (ran.err += chunk));
  return { child, ended: new Promise((done) => child.on('close', (code) => done({ ...ran, code }))) };
}

/** Lancia `nass …` e aspetta che finisca. */
export const run = (args: string[], env: Record<string, string>): Promise<Ran> => start(args, env).ended;

/** Come `run`, ma pretende un codice d'uscita e un testo. */
export async function expect(code: number, text: RegExp, args: string[], env: Record<string, string>): Promise<Ran> {
  const ran = await run(args, env);
  assert.equal(ran.code, code, `nass ${args.join(' ')}\n${ran.out}\n${ran.err}`);
  assert.match(code === 0 ? ran.out : ran.out + ran.err, text);
  return ran;
}

export interface Row {
  id: string;
  name: string;
  object: string;
  size: number;
  sha256: string;
}

/** Le righe dei file in un database che nessuno sta usando. */
export function rows(path: string): Row[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare('SELECT id, name, object, size, sha256 FROM files ORDER BY id').all() as unknown as Row[];
  } finally {
    db.close();
  }
}

/** I contenuti di una copia, o di una cartella dei dati: nome e impronta. */
export function contents(dir: string): Map<string, string> {
  const root = join(dir, 'objects');
  const names = existsSync(root) ? readdirSync(root).flatMap((folder) => readdirSync(join(root, folder)).map((name) => join(folder, name))) : [];
  return new Map(names.map((name) => [name.slice(3), sha256(readFileSync(join(root, name)))]));
}

/** Una copia si può usare: ogni riga ha il suo contenuto, intero, e non c'è altro. */
export function assertWhole(dir: string): Row[] {
  const files = rows(join(dir, 'nass.db'));
  assert.deepEqual([...contents(dir)].sort(), files.map((file) => [file.object, file.sha256]).sort());
  assert.deepEqual(readdirSync(dir).filter((name) => /tmp|wal|shm|journal/.test(name)), []);
  return files;
}

/** Accende un server su una cartella che c'è già, come dopo un ripristino. */
export async function wake(t: TestContext, dir: string): Promise<Nass> {
  const config = { ...readConfig({ NASS_DATA_DIR: dir, NASS_HOST: '127.0.0.1', NASS_MIN_FREE_MB: '0', NASS_LOG: 'error' }), port: 0, httpPort: 0, liveEvery: 0 };
  const app: App = createApp(config);
  const { httpPort, httpsPort } = await app.start();
  // La prova lo può spegnere prima della fine.
  let closed: Promise<void> | undefined;
  const close = app.close;
  app.close = () => (closed ??= close());
  t.after(() => app.close());
  return new Nass(app, dir, httpPort!, httpsPort);
}

/** Un modulo da caricare prima del comando: finge che la copia stia su un altro disco. */
export function elsewhere(dir: string): Record<string, string> {
  const path = join(dir, 'altro-disco.mjs');
  writeFileSync(path, `import { disks } from ${JSON.stringify(join(import.meta.dirname, '../src/disks.ts'))};\ndisks.same = () => false;\n`);
  return { NODE_OPTIONS: `--import=${path}` };
}

export const modeOf = (path: string): string => (statSync(path).mode & 0o777).toString(8);

/** Un server con qualche file di ogni misura, e una cartella dove mettere la copia. */
export async function archive(t: TestContext): Promise<{ nass: Nass; ada: Client; bea: Client; copy: string; home: string }> {
  const nass = await startNass(t);
  const [ada, bea] = [nass.user('ada', { role: 'admin' }), nass.user('bea')];
  const docs = nass.klass('files', 'Documenti', { [ada.id]: 'va**', [bea.id]: 'va**' });
  for (const [name, size] of [['vuoto.txt', 0], ['uno.txt', 1], ['medio.bin', 300_000], ['grande.bin', 3_000_000]] as const) await ada.upload(name, noise(size), { class_ids: [docs] });
  await bea.upload('Diario segreto.txt', 'caro diario');
  const home = temp();
  return { nass, ada, bea, home, copy: join(home, 'copia') };
}

/** Pretende un rifiuto spiegato a parole, non un errore qualunque. */
export const refuses = (work: Promise<unknown>, text: RegExp): Promise<void> => assert.rejects(work, (error) => error instanceof Refusal && text.test(error.message));

export const objectOf = (nass: Nass, id: string): string => nass.ctx.db.get<{ object: string }>('SELECT object FROM files WHERE id = ?', id)!.object;
