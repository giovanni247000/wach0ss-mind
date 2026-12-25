import type { Disk, Known } from './protocol.ts';

// Come si chiama un disco per chi lo ha in mano.

const G = 1e9;
/** Le misure che si leggono sulle confezioni. */
const SIZES = [1, 2, 4, 8, 16, 32, 64, 120, 128, 240, 250, 256, 480, 500, 512, 750, 960, ...[1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 36, 40].map((size) => size * 1000)];

/** "1 TB", "64 GB": quanto c'è scritto sul disco. Una chiavetta da 64 GB in realtà ne ha qualcuno di meno. */
export function capacity(bytes: number): string {
  const size = bytes / G;
  // 250 e 500 sono misure di SSD, che le hanno per intero: ciò che ne ha un po' di meno è una chiavetta da 256 o da 512.
  const most = (sold: number): number => size * (sold === 250 || sold === 500 ? 1.005 : 1.09);
  const sold = SIZES.find((sold) => sold >= size * 0.995 && sold <= most(sold)) ?? (size < 1 ? Math.round(size * 10) / 10 : Math.round(size));
  return sold >= 1000 ? `${String(Math.round(sold / 100) / 10).replace('.', ',')} TB` : `${String(sold).replace('.', ',')} GB`;
}

const KINDS: Record<Disk['kind'], string> = { disk: 'Disco USB', stick: 'Chiavetta USB', card: 'Scheda SD', memory: 'Memoria interna', internal: 'Disco interno' };

/** "Disco USB da 1 TB". Di un disco scelto dal terminale e poi staccato non si sa nemmeno la misura. */
export const about = ({ kind, size }: Known): string => (size ? `${KINDS[kind]} da ${capacity(size)}` : 'Un disco');
/** Il nome che gli ha dato chi lo usa, o quello di fabbrica; se non dicono nulla, che cos'è. */
export const titleOf = (disk: Known): string => disk.name ?? about(disk);

/** I nomi di tutti: due dischi uguali si distinguono dalla fine del numero di serie, che di solito è scritta sull'etichetta. */
export function titles(disks: Disk[]): Map<string, string> {
  const isAlone = (disk: Disk): boolean => !disks.some((other) => other !== disk && titleOf(other) === titleOf(disk));
  return new Map(disks.map((disk) => [disk.id, isAlone(disk) || !disk.serial ? titleOf(disk) : `${titleOf(disk)} (…${disk.serial})`]));
}
