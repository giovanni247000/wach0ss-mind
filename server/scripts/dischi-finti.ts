import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { createApp, createArchive, type App } from '../src/app.ts';
import type { Config } from '../src/config.ts';
import type { Ran, RunOptions } from '../src/storage/computer.ts';
import { COPY_STATE, type Copy } from '../src/storage/desk.ts';
import { takeHand } from '../src/storage/hands.ts';
import { Helper, serve } from '../src/storage/helper.ts';
import { work } from '../src/storage/job.ts';
import { Stop, type Code } from '../src/storage/protocol.ts';
import { FakeComputer, fill, type FakeDisk, type Part } from '../test/storage-help.ts';
import { landscape, pdf } from './contenuti.ts';

// `npm run prova -- --dischi`: il server di prova con dei dischi inventati, per provare la pagina «Dischi» senza toccare quelli veri. L'aiutante e i lavori
// sono quelli veri: solo il computer è finto, e sta tutto in una cartella. Il server si spegne e si riaccende davvero quando i file si spostano.
//
// Si comanda scrivendo nel file «comando», una riga per ogni cosa:
//   attacca T7 · stacca T7 · strappa T7   (senza che nessuno se ne accorga)
//   ritmo 30             quanti secondi dura una copia dei file; più è alto, più è lenta anche la lettura di un disco
//   guasto no_space {"needed":48e9,"room":12e9}     il prossimo lavoro finisce male così, mentre copia
//   copia many_removed   la prossima copia di sicurezza finisce male così
//   aiutante spento · aiutante acceso

type Plan = [about: Partial<FakeDisk> & { size: number }, parts: Partial<Part>[], files?: (folder: string, computer: FakeComputer) => void];
const TB = 1_000_204_886_016;
const uuid = (digit: string): string => `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`;
const photos = (folder: string, ...names: string[]): void => {
  for (const [i, name] of names.entries()) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), landscape(20 + i, [['#2C5F8A', '#F2B880', '#2F5D50'], ['#3B2A5A', '#F08A5D', '#4A2C40'], ['#4E9AC7', '#F6E7B4', '#7C8F3A']][i % 3] as [string, string, string]));
  }
};
const copyOf = (folder: string, server_id: string, server_name: string): void =>
  fill(folder, { 'copia.json': JSON.stringify({ server_id, server_name, finished_at: Date.now() - 5 * 86_400_000, files: 2340 }), 'nass.db': 'finto', 'objects/AB/01AB': 'finto' });

const DISKS: Record<string, Plan> = {
  T7: [{ size: TB, vendor: 'Samsung', model: 'PSSD T7', serial: 'S6WXNS0T14F2A' }, []],
  gemello: [{ size: TB, vendor: 'Samsung', model: 'PSSD T7', serial: 'S6WXNS0T19B31' }, [{ fstype: 'ext4', uuid: uuid('a'), taken: 312e9 }], (folder) => photos(folder, 'Foto 2019/lago.png', 'Documenti/casa.png')],
  chiavetta: [{ size: 61_530_439_680, rm: true, vendor: 'SanDisk', model: 'Ultra', serial: '4C530001' }, [{ fstype: 'exfat', uuid: 'ABCD-1234', taken: 12.1e9 }], (folder) => {
    photos(folder, 'DCIM/100APPLE/IMG_2031.png', 'DCIM/100APPLE/IMG_2032.png', 'DCIM/101APPLE/IMG_3107.png', 'Vacanze 2024/Mare/tramonto.png', 'Vacanze 2024/Montagna/rifugio.png');
    mkdirSync(join(folder, 'Lavoro/Preventivi'), { recursive: true });
    for (let i = 1; i <= 12; i++) writeFileSync(join(folder, `Lavoro/Preventivi/Preventivo ${i}.pdf`), pdf(`Preventivo ${i}`, ['Studio Aurora', '', `Totale: ${i * 310} CHF`]));
    fill(folder, { 'Leggimi.txt': 'Le foto delle vacanze e i preventivi.\n', '.Spotlight-V100/a': '', 'System Volume Information/b': '' });
  }],
  WD: [{ size: 2 * TB, vendor: 'WD', model: 'Elements 25A2', serial: 'WXA1E98J3K0P', plugged: 20e6 }, [{ fstype: 'ntfs', uuid: '01D7F3A2B4C5D6E7', label: 'Elements', taken: 1.8e12 }], (folder) => {
    for (const name of ['Documenti', 'Film', 'Foto 2019', 'Foto 2020', 'Foto 2021', 'Giochi', 'Musica', 'Programmi', 'Ricette', 'Scuola', 'Serie', 'Vecchio computer', 'Video', 'Viaggi']) fill(folder, { [`${name}/elenco.txt`]: name });
    fill(folder, { 'Windows/System32/kernel32.dll': '' });
  }],
  casa: [{ size: TB / 2, vendor: 'Crucial', model: 'X6', serial: '2134E5CD9A10' }, [{ fstype: 'ext4', uuid: uuid('c'), taken: 41e9 }], (folder, computer) => {
    const config = computer.config(join(folder, 'nass'));
    createArchive(config);
    const app = createApp(config);
    app.ctx.settings.set('server_name', 'Casa');
    void app.close();
  }],
  copia: [{ size: TB, vendor: 'Seagate', model: 'Expansion', serial: 'NA8XK2LM' }, [{ fstype: 'ext4', uuid: uuid('d'), taken: 41e9 }], (folder, computer) => copyOf(join(folder, 'copia-mind'), computer.env()['NASS_SERVER_ID']!, 'Studio Aurora')],
  'copia-casa': [{ size: TB, vendor: 'Seagate', model: 'Backup Plus', serial: 'NA8XK2QQ' }, [{ fstype: 'ext4', uuid: uuid('e'), taken: 41e9 }], (folder) => copyOf(folder, 'un-altro', 'Casa')],
  mac: [{ size: 2 * TB, vendor: 'LaCie', model: 'Rugged', serial: 'WL12ABCD' }, [{ fstype: 'apfs', uuid: uuid('f') }]],
  cifrato: [{ size: TB / 4, vendor: 'Kingston', model: 'XS2000', serial: '50026B77' }, [{ fstype: 'crypto_LUKS', uuid: uuid('b') }]],
  piccola: [{ size: 8_053_063_680, rm: true, vendor: 'Generic', model: 'Flash Disk', serial: '9A21' }, [{ fstype: 'vfat', uuid: '1A2B-3C4D' }]],
  protetta: [{ size: 31_914_983_424, rm: true, ro: true, vendor: 'Kingston', model: 'DataTraveler 3.0', serial: 'E0D55EA5' }, [{ fstype: 'vfat', uuid: '5E6F-7A8B', label: 'STAMPE' }], (folder) => photos(folder, 'Stampe/uno.png')],
};

/** Il computer finto del server di prova: lo stesso delle prove, con un server che resta sempre alla stessa porta, e lavori che durano abbastanza da vederli. */
class TrialComputer extends FakeComputer {
  readonly #config: Config;
  pace = 12;
  fault: Stop | null = null;
  copyFault: string | null = null;

  constructor(root: string, config: Config) {
    super(root);
    this.#config = config;
    this.worker = () => work(this, { takeHand: this.#slowHand, every: 500, notice: 4000 });
  }

  override async startServer(): Promise<void> {
    if (this.app || existsSync(this.at('/run/nass-dischi/fermo'))) return;
    const env = this.env();
    const app = createApp({ ...this.#config, dataDir: this.at(env['NASS_DATA_DIR']!), serverId: env['NASS_SERVER_ID'] || null, nightlyCopy: Boolean(env['NASS_COPIA']) });
    // Le porte scelte la prima volta restano quelle: la pagina deve ritrovare il server.
    const { httpPort, httpsPort } = await app.start();
    Object.assign(this.#config, { httpPort, port: httpsPort });
    this.app = app;
  }

  override async run(program: string, args: string[], options: RunOptions = {}): Promise<Ran> {
    if (program === 'f3probe' || program === 'mkfs.ext4') await pause(this.pace * 200);
    if (program === 'systemd-mount') await pause(1200);
    if (args.includes('nass-copia.service') && args.includes('start')) void this.#copy(false);
    if (program === 'systemd-run') void this.#copy(true);
    return super.run(program, args, options);
  }

  /** Chi sposta i file è quello vero. Ma ha finito in un attimo: poi si racconta il suo lavoro con calma. */
  #slowHand: typeof takeHand = async (computer, files) => {
    const hand = await takeHand(computer, files);
    let halt = (_: Error): void => {};
    const halted = new Promise<never>((_, reject) => (halt = reject));
    halted.catch(() => {});
    return {
      ask: async (step, args, onProgress) => {
        let total = 0;
        const answer = await hand.ask<never>(step, args, (_, all) => (total = all));
        const steps = Math.round(this.pace * 4 * ({ copy: 1, check: 0.5, close: 0.3, clean: 0.3 }[step] ?? 0));
        for (let i = 1; i <= steps; i++) {
          await Promise.race([pause(250), halted]);
          onProgress?.(Math.round((total * i) / steps), total);
          if (step === 'copy' && this.fault && i > steps / 2) {
            const { fault } = this;
            this.fault = null;
            throw fault;
          }
        }
        return answer;
      },
      stop: () => {
        hand.stop();
        halt(new Error('fermato'));
      },
    };
  };

  async #copy(accepts: boolean): Promise<void> {
    const app = this.app!;
    const folder = this.env()['NASS_COPIA']!;
    const { files, bytes } = app.ctx.db.get<{ files: number; bytes: number }>('SELECT count(*) AS files, sum(size) AS bytes FROM files')!;
    const started_at = Date.now();
    const say = (part: number, more: Partial<Copy> = {}): void =>
      writeFileSync(join(app.ctx.store.dir, COPY_STATE), JSON.stringify({ state: 'running', step: 'copy', started_at, at: Date.now(), files: Math.round(files * part), of_files: files, bytes: Math.round(bytes * part), of_bytes: bytes, code: null, ...more }));
    const code = accepts ? null : this.copyFault;
    this.copyFault = null;
    for (let i = 0; i <= this.pace; i++) {
      if (!this.mounts.some(({ point }) => folder.startsWith(`${point}/`) && point !== '/')) return say(i / this.pace, { state: 'failed', code: 'unplugged' });
      if (code && i > this.pace / 2) return say(i / this.pace, { state: 'failed', code, ...(code === 'many_removed' ? { removed: 1210, of: 2340 } : code === 'no_space' ? { needed: 48e9, room: 12e9 } : {}) });
      say(i / this.pace);
      await pause(1000);
      if (this.app !== app) return;
    }
    mkdirSync(this.at(folder), { recursive: true });
    writeFileSync(join(this.at(folder), 'copia.json'), JSON.stringify({ server_id: this.env()['NASS_SERVER_ID'], server_name: 'Studio Aurora', finished_at: Date.now(), files }));
    app.ctx.db.run("INSERT INTO settings (key, value) VALUES ('last_backup_at', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", JSON.stringify(Date.now()));
    say(1, { state: 'done' });
  }
}

/** Prepara il computer finto in una cartella sua, che ogni volta ricomincia da capo. `seed` mette nel server i dati di prova. */
export async function trialDisks(root: string, config: Config, seed: (app: App, httpPort: number) => Promise<void>): Promise<TrialComputer> {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  const socket = join(root, 'porta');
  process.env['NASS_DISCHI'] = socket;
  process.env['NASS_TEST_ROOT'] = root;
  const computer = new TrialComputer(root, config);
  const env = (id: string): void => writeFileSync(computer.at('/etc/nass/nass.env'), `NASS_DATA_DIR=/var/lib/nass\nNASS_SERVER_ID=${id}\nNASS_COPIA=\n`);
  env('');
  createArchive({ ...config, dataDir: computer.at('/var/lib/nass') });
  await computer.startServer();
  await seed(computer.app!, config.httpPort!);
  env(computer.app!.ctx.settings.get('server_id'));

  const helper = new Helper(computer);
  await helper.start();
  // Una chiavetta vera non è così veloce: senza una pausa non si vedrebbe mai a che punto è una copia in Mind.
  const { answer } = helper;
  helper.answer = async (ask) => {
    if (ask.op === 'read') await pause(computer.pace * 20);
    return answer.call(helper, ask);
  };
  let door = serve(helper, computer).listen(socket);

  const plugged = new Map<string, FakeDisk>();
  const attach = (name: string): void => {
    if (plugged.has(name)) return;
    const [about, parts, put] = DISKS[name] ?? [];
    if (!about) throw new Error(`Non conosco il disco ${name}: ci sono ${Object.keys(DISKS).join(', ')}`);
    const known = away.get(name);
    if (known) return void plugged.set(name, computer.replug(known));
    const kernel = `sd${'abcdefghijkl'.split('').find((letter) => !computer.disks.some((disk) => disk.kernel === `sd${letter}`))}`;
    const disk = computer.plug({ kernel, ...about }, structuredClone(parts!));
    if (disk.parts[0]) put?.(disk.parts[0].store, computer);
    plugged.set(name, disk);
  };
  const away = new Map<string, FakeDisk>();
  const detach = (name: string, lingers: boolean): void => {
    const disk = plugged.get(name);
    if (!disk) return;
    computer.yank(disk, lingers);
    plugged.delete(name);
    away.set(name, disk);
  };
  for (const name of ['T7', 'chiavetta', 'WD']) attach(name);

  const obey = (line: string): void => {
    const [verb, what = '', ...rest] = line.trim().split(' ');
    if (verb === 'attacca') attach(what);
    else if (verb === 'stacca' || verb === 'strappa') detach(what, verb === 'strappa');
    else if (verb === 'ritmo') computer.pace = Number(what);
    else if (verb === 'guasto') computer.fault = new Stop(what as Code, rest.length ? JSON.parse(rest.join(' ')) : {});
    else if (verb === 'copia') computer.copyFault = what;
    else if (verb === 'aiutante') {
      if (what === 'spento') door.close();
      else door = serve(helper, computer).listen(socket);
    } else throw new Error(`Non capisco «${line}»`);
  };
  const orders = join(root, 'comando');
  setInterval(() => {
    if (!existsSync(orders)) return;
    const lines = readFileSync(orders, 'utf8').split('\n').filter(Boolean);
    rmSync(orders);
    for (const line of lines) {
      try {
        obey(line);
      } catch (error) {
        process.stderr.write(`${String(error)}\n`);
      }
    }
  }, 200);
  return computer;
}
