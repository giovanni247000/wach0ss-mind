import { strict as assert } from 'node:assert';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { createApp, createArchive } from '../src/app.ts';
import { open, takeHand, type Hand } from '../src/storage/hands.ts';
import { Helper } from '../src/storage/helper.ts';
import { work, type Tools } from '../src/storage/job.ts';
import { readProgress } from '../src/storage/memory.ts';
import { Steps, type Outcome } from '../src/storage/move.ts';
import { Stop, type Disk, type Job, type Storage } from '../src/storage/protocol.ts';
import { Nass, type Client } from './help.ts';
import { fakeComputer, type FakeComputer, type FakeDisk } from './storage-help.ts';
import { sha256 } from './upload-help.ts';

// Un computer con un Mind già usato, e chi lo amministra davanti alla pagina «Dischi».

export const HELD = { files: 3, bytes: 5e6, others: 0 };
export const TOOLS: Tools = { takeHand, every: 1000, notice: 0 };

/** L'elenco dei dischi, quando si è finito di guardarli. */
export async function settled(helper: Helper, held = HELD): Promise<Storage> {
  for (;;) {
    const { value } = await helper.answer({ op: 'list', ...held });
    if (!(value as Storage).looking) return value as Storage;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

export const refuses = (code: string, details: object = {}) => (error: unknown): boolean => {
  assert.ok(error instanceof Stop, String(error));
  assert.deepEqual({ ...error.reason, ok: undefined }, { code, ...details, ok: undefined });
  return true;
};

export class Desk {
  readonly computer: FakeComputer;
  readonly anna: Client;
  helper: Helper;
  /** Ciò che è stato caricato, per nome. */
  readonly files = new Map<string, string>();
  /** Tutti i file hanno questa classe: di quelli senza, che sono privati, a chi amministra non si dice il nome. */
  readonly #klass: string;

  constructor(computer: FakeComputer) {
    this.computer = computer;
    this.anna = computer.nass.user('anna', { role: 'admin' });
    this.#klass = computer.nass.klass('files', 'Documenti', { [this.anna.id]: 'va**' });
    this.helper = new Helper(computer, async () => null);
    this.works(TOOLS);
  }

  /** Chi farà i prossimi lavori. */
  works(tools: Tools): void {
    this.computer.worker = () => work(this.computer, tools);
  }

  async upload(name: string, text = `contenuto di ${name}`): Promise<string> {
    const { id } = await this.computer.nass.login(this.anna.id).upload(name, text, { class_ids: [this.#klass] });
    this.files.set(name, text);
    return id;
  }

  /** Dove sta il contenuto di un file, nella cartella che si usa adesso. */
  objectOf(id: string): string {
    return (this.computer.nass.ctx.db.get('SELECT object FROM files WHERE id = ?', id) as { object: string }).object;
  }

  list = (): Promise<Storage> => settled(this.helper);

  async disk(serial: string): Promise<Disk> {
    const { disks } = await this.list();
    const found = disks.find((disk) => disk.serial === serial);
    assert.ok(found, `${serial} non c'è: ${JSON.stringify(disks)}`);
    return found;
  }

  /** Dice sì a tutto ciò che la pagina chiede, e consegna il lavoro. */
  async use(serial: string, as: 'archive' | 'backup' | 'adopt', held = HELD): Promise<void> {
    const disk = await this.disk(serial);
    const choice = disk.can[as];
    await this.helper.answer({ op: 'use', disk: disk.id, mark: disk.mark, as, erase: choice.ok && 'erase' in choice && choice.erase, lose_mind_data: false, held });
  }

  /** Come `use`, e aspetta che il lavoro sia finito bene. */
  async move(serial: string, as: 'archive' | 'backup' = 'archive'): Promise<void> {
    await this.use(serial, as);
    await this.computer.rest();
    this.is('done');
    await this.helper.answer({ op: 'dismiss' });
  }

  async ask(op: 'cleanup' | 'retry' | 'dismiss' | 'stop'): Promise<void> {
    if (op === 'cleanup') await this.helper.answer({ op, forget: false });
    else if (op === 'retry') await this.helper.answer({ op, accept_losses: true });
    else await this.helper.answer({ op });
    await this.computer.rest();
  }

  /** Riattacca un disco strappato via, dopo che il sistema se n'è accorto. */
  replug(disk: FakeDisk): FakeDisk {
    const { mounts } = this.computer;
    for (const mount of mounts.filter(({ part }) => part === null)) mounts.splice(mounts.indexOf(mount), 1);
    return this.computer.replug(disk);
  }

  /** Com'è finito il lavoro; un `reason` che non si dà è null. */
  is(state: Job['state'], reason: object | null = null): Job {
    const { job } = readProgress(this.computer)!;
    assert.deepEqual([job.state, job.reason], [state, reason], this.computer.said.join('\n'));
    return job;
  }

  get folder(): string {
    return this.computer.env()['NASS_DATA_DIR']!;
  }

  /** Ogni file caricato si scarica, ed è giusto; a parte questi. */
  async isWhole(...except: string[]): Promise<void> {
    assert.ok(this.computer.app, `il server è spento: ${this.computer.said.join('\n')}`);
    const client = this.computer.nass.login(this.anna.id);
    const { body } = await client.get('/files?limit=200');
    const found = new Map<string, string>(body.items.map(({ name, id }: { name: string; id: string }) => [name, id]));
    for (const [name, text] of this.files) {
      if (except.includes(name)) continue;
      const response = await client.fetch(`/files/${found.get(name)}/content`);
      assert.equal(response.status, 200, name);
      assert.equal(sha256(new Uint8Array(await response.arrayBuffer())), sha256(text), name);
    }
  }
}

/** Un Mind con tre file sulla scheda SD. */
export async function desk(t: TestContext): Promise<Desk> {
  const desk = new Desk(await fakeComputer(t));
  await desk.helper.start();
  for (const name of ['a.txt', 'b.txt', 'c.txt']) await desk.upload(name);
  return desk;
}

/** Un disco con l'archivio di un altro Mind: per esempio di prima che si rifacesse la scheda SD. */
export async function another(mind: Desk): Promise<{ id: string; disk: FakeDisk }> {
  const { computer } = mind;
  const disk = computer.plug({ kernel: 'sda', size: 1e12, serial: 'PRIMO1' }, [{ fstype: 'ext4', uuid: '22222222-2222-4222-8222-222222222222', label: 'casa' }]);
  const config = computer.config(join(disk.parts[0]!.store, 'nass'));
  createArchive(config);
  const app = createApp(config);
  const { httpPort, httpsPort } = await app.start();
  await new Nass(app, config.dataDir, httpPort!, httpsPort).user('carlo', { role: 'admin' }).upload('di casa.txt', 'di casa');
  const id = app.ctx.settings.get('server_id') as string;
  await app.close();
  // Qui si chiede davvero di chi è quell'archivio, con il programma che lo fa.
  mind.helper = new Helper(computer);
  return { id, disk };
}

/** Come se nessuno ci avesse ancora messo nulla. */
export function empty({ computer, files }: Desk): void {
  computer.nass.ctx.db.run('DELETE FROM files');
  computer.nass.ctx.db.run('DELETE FROM events');
  computer.nass.ctx.db.run('DELETE FROM expenses');
  fs.rmSync(computer.at('/var/lib/nass/objects'), { recursive: true });
  fs.mkdirSync(computer.at('/var/lib/nass/objects'));
  files.clear();
}

/** I file di una cartella; null se non c'è. */
export const tree = (folder: string): string[] | null =>
  fs.existsSync(folder) ? fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1)).sort() : null;
export const contentsIn = (folder: string): number => (tree(folder) ?? []).filter((path) => /^objects\/..\/[^.]+$/.test(path)).length;

// ---------------------------------------------------------------- Chi sposta i file

/** Prima e dopo ogni passo succede qualcosa. */
export const watching = (before: (step: string, args: any) => unknown, after: (step: string) => unknown = () => {}, take = takeHand): Tools => ({
  ...TOOLS,
  takeHand: async (computer, files) => {
    const hand = await take(computer, files);
    return {
      ask: async (step, args, onProgress) => {
        await before(step, args);
        const answer = await hand.ask<never>(step, args, onProgress);
        await after(step);
        return answer;
      },
      stop: () => hand.stop(),
    };
  },
});

/** Lo stesso codice, ma in questo processo: così si possono far fallire le sue chiamate al disco. */
export const here: Tools = {
  ...TOOLS,
  takeHand: async (_computer, files = []) => {
    let report: (done: number, total: number) => void = () => {};
    const steps = new Steps((done, total) => report(done, total));
    return {
      async ask<T>(step: string, args: object = {}, onProgress: typeof report = () => {}): Promise<T> {
        report = onProgress;
        // Come se passasse da un processo all'altro. Un file già aperto lì ha un altro numero.
        const answer = JSON.stringify(await steps.answer(step, step === 'fill' ? { ...args, source: files[0] } : args));
        return open(JSON.parse(answer) as Outcome) as T;
      },
      stop: () => steps.release(),
    };
  },
};

/** Un disco che su certi percorsi dà errore. Il codice è quello che dà Node, che di alcuni errori di Linux non conosce il nome. */
export function breaking(t: TestContext, call: 'open' | 'stat' | 'readdir', isBad: (path: string) => boolean, code = 'EIO', errno = -5): void {
  const real = fsp[call] as (...args: unknown[]) => Promise<unknown>;
  const broken = async (path: unknown, ...rest: unknown[]): Promise<unknown> => {
    if (isBad(String(path))) throw Object.assign(new Error(`${code}: ${call} '${String(path)}'`), { code, errno, syscall: call, path: String(path) });
    return real(path, ...rest);
  };
  Object.assign(fsp, { [call]: broken });
  syncBuiltinESMExports();
  t.after(() => {
    Object.assign(fsp, { [call]: real });
    syncBuiltinESMExports();
  });
}

/** Manca la corrente: a un certo passo, o a un certo comando, chi lavora si ferma per sempre. */
export function blackout(desk: Desk, isNow: (what: string, when: 'prima' | 'dopo') => boolean): void {
  const { computer } = desk;
  const { run } = computer;
  const hands: Hand[] = [];
  let cut = (): void => {};
  const isDark = new Promise<void>((resolve) => (cut = resolve));
  const pass = async (what: string, when: 'prima' | 'dopo'): Promise<void> => {
    if (!isNow(what, when)) return;
    for (const hand of hands) hand.stop();
    computer.run = run;
    // Il turno appartiene a chi lavorava, e chi lavorava non c'è più.
    computer.holder = null;
    cut();
    await new Promise(() => {});
  };
  const tools = watching((step) => pass(step, 'prima'), (step) => pass(step, 'dopo'), async (computer, files) => {
    const hand = await takeHand(computer, files);
    hands.push(hand);
    return hand;
  });
  computer.worker = () => {
    computer.run = async (program, args, options) => {
      const line = [program, ...args].join(' ');
      await pass(line, 'prima');
      const ran = await run.call(computer, program, args, options);
      await pass(line, 'dopo');
      return ran;
    };
    const ended = work(computer, tools).finally(() => (computer.run = run)).then(() => assert.fail('il lavoro è finito senza passare di lì'));
    return Promise.race([ended, isDark]);
  };
}

/** Il computer si riaccende, e ciò che era in corso riprende come dice systemd. `meanwhile`: ciò che succede ai dischi a computer spento. */
export async function backOn(desk: Desk, meanwhile?: () => void): Promise<void> {
  await desk.computer.reboot(meanwhile);
  desk.helper = new Helper(desk.computer, async () => null);
  await desk.helper.start();
  await work(desk.computer, TOOLS);
  desk.works(TOOLS);
}
