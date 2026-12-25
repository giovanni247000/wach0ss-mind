import { existsSync, readdirSync, realpathSync, rmdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseMounts } from '../disks.ts';
import { textOf, type Computer } from './computer.ts';
import { isOn } from './connect.ts';
import { wayTo } from './formats.ts';
import type { Found, Slice } from './list.ts';
import { PLACES } from './memory.ts';
import { Stop } from './protocol.ts';

// Aprire un disco per guardarci dentro: collegato in sola lettura, in una cartella che può vedere soltanto root, e chiuso quando non serve più.
// Lo collega systemd e non noi: così resta collegato per tutto il computer, e un programma che deve restare acceso, come ntfs-3g, non muore con chi ha chiesto.

/** Dopo quanto, senza che nessuno guardi, il disco si chiude da solo. */
const IDLE = 5 * 60_000;
const MINUTE = 60_000;

interface Door {
  point: string;
  /** Quanti stanno leggendo proprio adesso. */
  readers: number;
  timer: NodeJS.Timeout | null;
  opening: Promise<void>;
}

/** Il punto dove è collegato un disco: se il disco ha un altro numero, è un altro disco, e il punto non esiste. */
const pointOf = (slice: Slice): string => join(PLACES.run, slice.id);

export class Doors {
  readonly #computer: Computer;
  readonly #open = new Map<string, Door>();

  constructor(computer: Computer) {
    this.#computer = computer;
  }

  get isIdle(): boolean {
    return this.#open.size === 0;
  }

  /** Chiude ciò che è rimasto aperto da una volta che ci si era interrotti. */
  async tidy(): Promise<void> {
    const root = this.#computer.at(PLACES.run);
    for (const { name } of existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()) : []) await this.#unmount(join(PLACES.run, name)).catch(() => {});
  }

  /** Dà il punto da cui leggere una parte del disco, e la tiene aperta finché `work` non ha finito. Se l'ha già aperta il desktop si legge da lì. */
  async through<T>(slice: Slice, work: (point: string) => Promise<T>): Promise<T> {
    if (slice.desktop) return work(this.#computer.at(slice.desktop));
    let door = this.#open.get(slice.id);
    if (!door) {
      const point = pointOf(slice);
      door = { point, readers: 0, timer: null, opening: this.#mount(slice, point) };
      this.#open.set(slice.id, door);
      door.opening.catch(() => this.#open.delete(slice.id));
    }
    door.readers++;
    if (door.timer) clearTimeout(door.timer);
    try {
      await door.opening;
      return await work(this.#computer.at(door.point));
    } finally {
      door.readers--;
      if (!door.readers && this.#open.get(slice.id) === door) door.timer = setTimeout(() => void this.close(slice.id).catch((error: unknown) => this.#computer.say(String(error))), IDLE).unref();
    }
  }

  /** Chiude una parte. Chi sta leggendo finisce il suo pezzo, che è piccolo. */
  async close(id: string): Promise<void> {
    const door = this.#open.get(id);
    if (!door) return;
    this.#open.delete(id);
    if (door.timer) clearTimeout(door.timer);
    await door.opening.catch(() => {});
    for (let tries = 0; door.readers && tries < 300; tries++) await new Promise((resolve) => setTimeout(resolve, 100));
    await this.#unmount(door.point);
  }

  async #mount(slice: Slice, point: string): Promise<void> {
    const way = await wayTo(this.#computer, slice.format, 'read');
    if ('code' in way) throw new Stop(way.code, way);
    // --fsck=no: il controllo del disco potrebbe scriverci. device-bound: se il disco viene strappato via, systemd chiude anche questo punto.
    const options = `${way.options},x-systemd.device-bound`;
    const { code, err } = await this.#computer.run('systemd-mount', ['--collect', '--fsck=no', `--type=${way.type}`, `--options=${options}`, slice.device, point], { timeout: 2 * MINUTE });
    if (code !== 0) throw new Stop('unreadable', {}, { cause: new Error(err.trim()) });
  }

  async #unmount(point: string): Promise<void> {
    if (isOn(this.#computer, point)) {
      const { code, err } = await this.#computer.run('systemd-umount', [point], { timeout: 2 * MINUTE });
      if (code !== 0 && isOn(this.#computer, point)) throw new Stop('in_use', {}, { cause: new Error(err.trim()) });
    }
    if (existsSync(this.#computer.at(point))) rmdirSync(this.#computer.at(point));
  }
}

/** Chiude ciò che ha aperto il desktop. Se una sua finestra è ferma lì sopra il sistema si rifiuta, ed è giusto così. */
export async function closeDesktop(computer: Computer, disk: Found): Promise<void> {
  for (const { desktop } of disk.slices) {
    if (!desktop) continue;
    const { code, err } = await computer.run('systemd-umount', [desktop], { timeout: 2 * MINUTE });
    if (code !== 0 && isOn(computer, desktop)) throw new Stop('desktop', {}, { cause: new Error(err.trim()) });
  }
}

/** Dove è rimasto collegato un disco dopo che lo si è chiuso; vuoto se non lo usa più nessuno. */
export const stillMounted = (computer: Computer, disk: Found): string[] => {
  const numbers = new Set([disk.kernel, ...disk.slices.map((slice) => slice.kernel)].map((kernel) => textOf(computer.at(`/sys/class/block/${kernel}/dev`))?.trim()).filter(Boolean));
  const names = new Set([disk.device, ...disk.slices.map((slice) => slice.device)]);
  return parseMounts(textOf(computer.at('/proc/self/mountinfo')) ?? '').filter((mount) => numbers.has(mount.device) || names.has(mount.source)).map((mount) => mount.point);
};

/**
 * Stacca un disco USB: il sistema finisce di scriverci, il disco si ferma e la sua porta si spegne, come fa il desktop. Chi cambia idea lo riattacca.
 * Se dalla stessa presa ne passa un altro, come nelle basi con due dischi, la porta resta accesa. Falso se il sistema lo vede ancora: di una scheda si
 * spegnerebbe il lettore, che resta attaccato e non leggerebbe più nemmeno la prossima.
 */
export function release(computer: Computer, { kernel, isRemovable }: Found): boolean {
  const node = computer.at(`/sys/block/${kernel}/device`);
  if (isRemovable || !existsSync(join(node, 'delete'))) return false;
  let plug = realpathSync(node);
  while (plug !== '/' && !existsSync(join(plug, 'idVendor'))) plug = dirname(plug);
  writeFileSync(join(node, 'delete'), '1');
  if (plug === '/' || !existsSync(join(plug, 'remove'))) return true;
  const others = readdirSync(computer.at('/sys/block')).filter((name) => name !== kernel).map((name) => computer.at(`/sys/block/${name}`));
  const isShared = others.some((path) => existsSync(path) && realpathSync(path).startsWith(`${plug}/`));
  if (!isShared) writeFileSync(join(plug, 'remove'), '1');
  return true;
}
