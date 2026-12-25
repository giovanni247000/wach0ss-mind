import type { Ctx } from '../core/context.ts';
import { localAddresses } from './addresses.ts';

export interface Addresses {
  local: string[];
  remote: string | null;
}

export const addresses = (ctx: Ctx): Addresses => ({
  local: localAddresses(ctx.config.port, ctx.config.advertise),
  remote: ctx.settings.get('remote_address'),
});

/** Link (e QR) che portano sull'iPhone tutto il necessario per collegarsi: indirizzi, impronta del certificato, nome. */
export function deepLink(ctx: Ctx, action: 'pair' | 'invite', extra: Record<string, string> = {}): string {
  const { local, remote } = addresses(ctx);
  // Un indirizzo da fuori casa può essere anche tra quelli locali: scritto due volte rende solo più fitto il codice QR.
  const hosts = new Set([...local, ...(remote ? [remote] : [])].map(withPort));
  const parts = [...hosts].map((host) => `h=${encodeURIComponent(host)}`);
  if (ctx.tls) parts.push(`fp=${ctx.tls.fingerprint}`);
  parts.push(`n=${encodeURIComponent(ctx.settings.get('server_name'))}`);
  for (const [key, value] of Object.entries(extra)) parts.push(`${key}=${encodeURIComponent(value)}`);
  return `nass://${action}?${parts.join('&')}`;
}

/** La porta si scrive sempre, anche 443: senza, l'app intende 8443. */
function withPort(address: string): string {
  const url = new URL(address);
  return `${url.hostname}:${url.port || 443}`;
}

/** Lo stesso invito come pagina web. I dati stanno dopo "#", quindi il sito che la ospita non li riceve. */
export function webInvite(ctx: Ctx, link: string): string | null {
  return ctx.config.siteUrl && `${ctx.config.siteUrl}/i#${link.slice(link.indexOf('?') + 1)}`;
}
