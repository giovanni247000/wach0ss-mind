import { api } from './api.js';
import { h } from './dom.js';

// Indirizzi temporanei: servono a ciò che il browser apre da solo (video, brani, PDF, scaricamenti), che non sa mandare la sessione.

/** @type {Map<string, { url: string, expires_at: number }>} */
const known = new Map();
/** Un indirizzo che scade tra poco non basterebbe per un film. */
const MARGIN = 4 * 60 * 60_000;

/**
 * L'indirizzo del contenuto di un file. `inline`: da mostrare nella pagina (PDF e immagini). `playable`: per ascoltarlo, convertito se serve; `aac` lo converte comunque.
 * @param {string} fileId
 * @param {{ inline?: boolean, playable?: '1' | 'aac' }} [options]
 */
export async function contentLink(fileId, { inline = false, playable } = {}) {
  let link = known.get(fileId);
  if (!link || link.expires_at - Date.now() < MARGIN) {
    link = /** @type {{ url: string, expires_at: number }} */ (await api.post(`/files/${fileId}/link`));
    known.set(fileId, link);
  }
  return `${link.url}${inline ? '&inline=1' : ''}${playable ? `&playable=${playable}` : ''}`;
}
/** Il server si è riavviato, e l'indirizzo di prima non vale più: il prossimo sarà nuovo. */
export const forgetLink = (/** @type {string} */ fileId) => void known.delete(fileId);
/** Valgono per una sessione sola. */
export const forgetLinks = () => known.clear();

/** Fa cominciare uno scaricamento senza lasciare la pagina. */
export function follow(/** @type {string} */ url) {
  const element = h('a', { href: url, download: '', hidden: true });
  document.body.append(element);
  element.click();
  element.remove();
}

/** Scarica un file. */
export const save = async (/** @type {{ id: string }} */ file) => follow(await contentLink(file.id));
