import { existsSync, readdirSync } from 'node:fs';
import { sys, type Computer, type Ran } from './computer.ts';

// A dare un nome ai dischi è udev: li guarda quando compaiono, e di nuovo ogni volta che qualcuno ha finito di scriverci. Se li guarda nell'istante in cui li si controlla, o
// li si collega, può trovare dati a metà: allora per lui non contengono nulla, il loro nome sparisce, systemd li scollega, e non tornano finché non li si stacca. Succede con
// Ubuntu 24.04, dopo uno strappo o quando torna la corrente. Basta chiedergli di guardarli di nuovo. Per chi aspetta un disco senza passare da qui lo fa deploy/ritrova.sh.

/** Aspetta che udev abbia finito con ciò che è appena cambiato, ma non più di tanto. */
export const settle = (computer: Computer, seconds = 5): Promise<Ran> => computer.run('udevadm', ['settle', `--timeout=${seconds}`], { timeout: (seconds + 30) * 1000 });

/** Ciò che udev sa di un disco, o di una sua parte. Se ne dimentica appena lo si stacca. */
export async function known(computer: Computer, kernel: string): Promise<Map<string, string>> {
  const { out } = await computer.run('udevadm', ['info', '--query=property', `--name=/dev/${kernel}`]);
  return new Map(out.split('\n').flatMap((line) => (line.includes('=') ? [[line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)] as const] : [])));
}

/** Gli fa guardare di nuovo questi dischi, o queste parti, e aspetta. */
export async function lookAgain(computer: Computer, kernels: string[]): Promise<void> {
  await computer.run('udevadm', ['trigger', '--action=change', ...kernels.map((kernel) => `/dev/${kernel}`)]);
  await settle(computer, 10);
}

/** Un disco con questo nome, per esempio /dev/disk/by-uuid/…, è collegato? Se non si trova, si fanno guardare di nuovo quelli di cui non si sa che cosa contengono. */
export async function recall(computer: Computer, name: string): Promise<boolean> {
  const isNamed = (): boolean => existsSync(computer.at(name));
  if (isNamed()) return true;
  await settle(computer, 10);
  if (isNamed()) return true;
  const lost: string[] = [];
  for (const kernel of readdirSync(computer.at('/sys/class/block'))) {
    const isPart = sys(computer, kernel, 'partition') !== null;
    if (!isPart && !existsSync(computer.at(`/sys/class/block/${kernel}/device`))) continue;
    const about = await known(computer, kernel);
    // Di una parte udev ripete anche ciò che sa del disco: che lui abbia una tabella delle partizioni non dice nulla di lei.
    if (!about.has('ID_FS_TYPE') && (isPart || !about.has('ID_PART_TABLE_TYPE'))) lost.push(kernel);
  }
  if (lost.length) await lookAgain(computer, lost);
  return isNamed();
}
