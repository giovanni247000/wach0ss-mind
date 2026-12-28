import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { FileJson } from '../src/files/model.ts';
import { Helper, serve } from '../src/storage/helper.ts';
import { TIMES, type Import } from '../src/storage/import.ts';
import { Phone } from './file-help.ts';
import type { Client, Nass, Reply } from './help.ts';
import { fakeComputer, fill, type FakeComputer, type FakeDisk } from './storage-help.ts';
import { onDisk, until } from './upload-help.ts';

// Aiuti per le prove sui file che si copiano in Mind da un disco: il computer finto, l'aiutante vero, una chiavetta e chi la importa.

export const DAY = 24 * 60 * 60_000;
/** La data dei file di prova: le chiavette contano i secondi a due a due. */
export const TAKEN = Date.UTC(2024, 7, 14, 10, 30, 20);

type Read = Nass['ctx']['disks']['client']['read'];

export class Bench {
  readonly computer: FakeComputer;
  readonly helper: Helper;
  /** Accende e spegne l'aiutante. */
  readonly door: { open(): Promise<void>; close(): Promise<void> };
  anna: Client;
  /** Una classe in cui Anna mette i file. */
  readonly klass: string;

  constructor(computer: FakeComputer, helper: Helper, door: Bench['door']) {
    this.computer = computer;
    this.helper = helper;
    this.door = door;
    this.anna = computer.nass.user('anna', { role: 'admin' });
    this.klass = computer.nass.klass('files', 'Viaggi');
  }

  get nass(): Nass {
    return this.computer.nass;
  }

  /** Collega una chiavetta con questi file, tutti della stessa data. `serial`: per una scheda è quello del suo lettore. */
  stick(files: Record<string, string>, label = 'Vacanze', { serial = 'S1', fstype = 'exfat', uuid = 'ABCD-1234' } = {}): FakeDisk {
    const disk = this.computer.plug({ kernel: 'sda', size: 61_530_439_680, rm: true, serial }, [{ fstype, uuid, label }]);
    this.put(disk, files);
    return disk;
  }

  put(disk: FakeDisk, files: Record<string, string>, at = TAKEN): void {
    const folder = this.computer.inside(disk.parts[0]!);
    fill(folder, files);
    // Con un numero negativo `utimes` scriverebbe la data di adesso.
    for (const name of Object.keys(files)) utimesSync(join(folder, name), new Date(at), new Date(at));
  }

  /** L'elenco, quando si è finito di guardare dentro ai dischi. */
  async look(): Promise<any> {
    for (;;) {
      const body = await this.anna.ok(200, 'GET', '/admin/disks');
      if (!body.looking) return body;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  /** Chiede di copiare dalla chiavetta. */
  async ask(more: object = {}, client = this.anna): Promise<Reply> {
    const { disks } = await this.look();
    return client.post('/admin/disks/import', { part: disks[1]?.parts[0].id, path: [], names: null, class_ids: [this.klass], ...more });
  }

  async start(more: object = {}): Promise<Import> {
    const { status, body } = await this.ask(more);
    assert.equal(status, 200, JSON.stringify(body));
    return body.import;
  }

  /** Com'è finita. */
  async finish(): Promise<Import> {
    let last: Import | null = null;
    await until('l\'importazione finisce', async () => {
      last = (await this.anna.ok(200, 'GET', '/admin/disks/pulse')).import;
      return last && !['counting', 'running'].includes(last.state);
    }, 120_000); // Un computer condiviso e carico ci mette dieci volte tanto.
    return last!;
  }

  async copy(more: object = {}): Promise<Import> {
    await this.start(more);
    return this.finish();
  }

  /** Ciò che c'è in Mind secondo un telefono: "Vacanze/DCIM/a.jpg" e il file; "?" sono quelli da sistemare. */
  async tree(client = this.anna): Promise<Map<string, FileJson>> {
    const phone = new Phone(client);
    await phone.sync();
    const placeOf = (id: string | null): string => {
      const folder = id && phone.folders.get(id);
      return folder ? `${placeOf(folder.parent_id)}${folder.name}/` : '';
    };
    return new Map([...phone.files.values()].map((file) => [`${file.placed ? placeOf(file.folder_id) : '?/'}${file.fs_name}`, file] as const).sort(([a], [b]) => (a < b ? -1 : 1)));
  }

  async names(): Promise<string[]> {
    return [...(await this.tree()).keys()];
  }

  /** In mezzo alle letture dal disco: `change` può aspettare, fallire, o cambiare qualcosa prima che si legga davvero. */
  whenReading(change: (path: string, offset: number, read: () => ReturnType<Read>, signal: AbortSignal) => ReturnType<Read>): void {
    const { client } = this.nass.ctx.disks;
    client.read = (part, path, offset, length, signal) => change(path.join('/'), offset, () => Object.getPrototypeOf(client).read.call(client, part, path, offset, length, signal), signal!);
  }

  /** Come se nulla fosse stato cambiato con `whenReading`. */
  readNormally(): void {
    Reflect.deleteProperty(this.nass.ctx.disks.client, 'read');
  }

  /** Si ferma quando sta per leggere quel pezzo. `reached` aspetta che ci arrivi, `release` lo lascia proseguire. */
  hold(name: string, at = 0): { reached: () => Promise<void>; release: () => void } {
    let isThere = false;
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    this.whenReading(async (path, offset, read, signal) => {
      if (path.endsWith(name) && offset === at) {
        isThere = true;
        // Chi ferma la copia non aspetta il disco.
        signal.addEventListener('abort', () => reject(signal.reason));
        await promise;
      }
      return read();
    });
    return { reached: () => until(`si legge ${name}`, () => isThere), release: resolve };
  }

  /** A metà non resta nulla: né byte, né righe aperte, né contenuti senza un file. */
  assertClean(): void {
    const { db } = this.nass.ctx;
    const { objects, parts } = onDisk(this.nass);
    assert.deepEqual(parts, [], 'restano dei byte a metà');
    assert.deepEqual(db.all("SELECT id FROM uploads WHERE ifnull(file_id, '') = ''"), [], 'restano dei caricamenti aperti');
    assert.deepEqual(objects, db.all<{ object: string }>('SELECT object FROM files').map(({ object }) => object).sort(), 'i contenuti non sono quelli dei file');
  }
}

/** Un computer finto con Mind acceso, l'aiutante, e Anna che amministra. Le attese durano poco. */
export async function bench(t: TestContext): Promise<Bench> {
  const folder = mkdtempSync(join(tmpdir(), 'nass-porta-'));
  const socket = join(folder, 'porta');
  process.env['NASS_DISCHI'] = socket;
  const computer = await fakeComputer(t);
  const helper = new Helper(computer, async () => null);
  await helper.start();
  let server = serve(helper, computer);
  const door = {
    open: (): Promise<void> => new Promise((resolve) => (server = serve(helper, computer)).listen(socket, resolve)),
    close: (): Promise<void> => new Promise((resolve) => void server.close(() => resolve())),
  };
  await door.open();
  Object.assign(TIMES, { warmUp: 0, check: 0, pauses: [20, 20, 40] });
  t.after(() => {
    server.close();
    rmSync(folder, { recursive: true, force: true });
  });
  return new Bench(computer, helper, door);
}
