import { networkInterfaces, hostname } from 'node:os';

/** Indirizzi con cui un iPhone nella stessa rete può raggiungere il server. */
export function localAddresses(port: number, advertise: string[]): string[] {
  if (advertise.length) return advertise.map((a) => (a.includes('://') ? a.replace(/\/+$/, '') : `https://${a}`));
  const found: { address: string; rank: number }[] = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    // Le reti interne di Docker e delle macchine virtuali non si raggiungono da fuori.
    if (/^(docker|br-|veth|virbr|lxc|cni|flannel|vmnet|bridge|utun|awdl|llw)/.test(name)) continue;
    for (const item of list ?? []) {
      if (item.internal || item.family !== 'IPv4' || item.address.startsWith('169.254.')) continue;
      const home = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(item.address);
      found.push({ address: item.address, rank: home ? 0 : 1 });
    }
  }
  const hosts = found.sort((a, b) => a.rank - b.rank).map((f) => f.address);
  const name = hostname().split('.')[0]!.toLowerCase();
  // Il nome .local sopravvive a un cambio di indirizzo del router.
  if (/^[a-z0-9-]+$/.test(name)) hosts.push(`${name}.local`);
  return [...new Set(hosts)].map((h) => `https://${h}:${port}`);
}
