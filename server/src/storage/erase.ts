import { closeSync, constants, existsSync, openSync, readdirSync } from 'node:fs';
import { must, sys, type Computer } from './computer.ts';
import { Stop } from './protocol.ts';
import { settle } from './udev.ts';

// Cancellare un disco e prepararlo per Mind: una sola partizione ext4. Non si ricomincia mai da soli dopo un'interruzione: serve di nuovo il sì di chi amministra.

const MINUTE = 60_000;

/** Le partizioni che il sistema vede in un disco: "sda1", o "nvme0n1p1". */
const partitionsOf = (computer: Computer, kernel: string): string[] =>
  readdirSync(computer.at(`/sys/block/${kernel}`)).filter((name) => existsSync(computer.at(`/sys/block/${kernel}/${name}/partition`)));

/** Cancella il disco e gli dà `uuid`. `probe`: controlla anche che conservi davvero ciò che riceve. */
export async function erase(computer: Computer, target: { device: string; diskseq: string; size: number; probe: boolean }, uuid: string, onStart: () => void = () => {}): Promise<void> {
  const { device, diskseq, size, probe } = target;
  const kernel = device.slice('/dev/'.length);
  // Finché lo teniamo aperto, il sistema non dà il suo nome a un altro disco: se si stacca, i comandi falliscono invece di sbagliare bersaglio.
  // Prima si apre, e solo dopo si guarda se è quello.
  let hold: number;
  try {
    hold = openSync(computer.at(device), constants.O_RDONLY);
  } catch (error) {
    throw new Stop('changed', {}, { cause: error });
  }
  try {
    const isSame = (): boolean => sys(computer, kernel, 'diskseq') === diskseq && Number(sys(computer, kernel, 'size')) * 512 === size;
    if (!isSame()) throw new Stop('changed');
    if (computer.isInUse(device) || partitionsOf(computer, kernel).some((name) => computer.isInUse(`/dev/${name}`))) throw new Stop('in_use');
    onStart();
    // Mai con -f: senza, si rifiuta da solo di toccare un disco in uso.
    for (const name of partitionsOf(computer, kernel)) await must(computer, 'wipefs', ['--lock=yes', '-a', `/dev/${name}`]);
    await must(computer, 'wipefs', ['--lock=yes', '-a', device]);
    await settle(computer, 30);
    if (probe) await checkHonesty(computer, device, size);
    await must(computer, 'sfdisk', ['--lock=yes', '--wipe', 'always', '--wipe-partitions', 'always', device], { input: 'label: gpt\ntype=linux, name=mind\n', timeout: 5 * MINUTE });
    await settle(computer, 30);
    const [part, ...others] = partitionsOf(computer, kernel);
    // sfdisk riesce anche quando il sistema continua a vedere la tabella di prima: si finirebbe per scrivere in mezzo al disco.
    if (!part || others.length || !isSame() || Number(sys(computer, part, 'size')) * 512 < size * 0.98 - (8 << 20)) throw new Error(`Dopo sfdisk ${device} non ha una sola partizione, grande quanto il disco`);
    // L'1% riservato basta: di suo ne terrebbe il 5%, che su un disco grande sono decine di GB.
    await must(computer, 'mkfs.ext4', ['-q', '-U', uuid, '-L', `mind-${uuid.slice(0, 8)}`, '-m', '1', `/dev/${part}`], { timeout: 60 * MINUTE });
    await settle(computer, 30);
    // blkid -p legge dal disco e non dalla memoria di udev.
    const written = (await must(computer, 'blkid', ['-p', '-s', 'UUID', '-o', 'value', `/dev/${part}`])).trim();
    if (written !== uuid || !isSame()) throw new Error(`Su /dev/${part} mi aspettavo ${uuid} e c'è «${written}»`);
  } finally {
    closeSync(hold);
  }
}

/**
 * Una chiavetta finta dichiara 1 TB e ne conserva 8 GB: accetta tutto senza un errore, e i file non ci sono più. f3probe se ne accorge in pochi minuti,
 * scrivendo qua e là e rileggendo.
 */
async function checkHonesty(computer: Computer, device: string, size: number): Promise<void> {
  const { code, out, err } = await computer.run('f3probe', ['--destructive', device], { timeout: 60 * MINUTE });
  if (code === 0) return;
  computer.say(`f3probe ${device}: uscita ${code}. ${out.trim()} ${err.trim()}`);
  // Da 100 in su il disco è finto, o rotto; sotto, è il programma che non è riuscito a lavorare.
  if (code < 100) throw new Error(`f3probe: uscita ${code}`);
  // "*Usable* size: 7.86 GB (16477879 blocks)", e più sotto quanto è grande un blocco: "Physical block size: 512.00 Byte (2^9 Bytes)".
  const [, blocks] = /\*Usable\* size:.*\((\d+) blocks\)/.exec(out) ?? [];
  const [, power] = /block size:.*\(2\^(\d+) Bytes\)/.exec(out) ?? [];
  const room = blocks ? Number(blocks) * 2 ** Number(power ?? 9) : 0;
  // "Approximate cache size: 31.00 MB (63488 blocks)": più di zero solo se ha preso dei dati senza un errore e poi, riletti, non c'erano più. Gli errori veri lasciano zero.
  const [, lost] = /cache size:.*\((\d+) blocks?\)/.exec(out) ?? [];
  throw room || Number(lost) > 0 ? new Stop('fake', { claimed: size, real: room }) : new Stop('disk_errors');
}
