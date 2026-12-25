import type { TestContext } from 'node:test';
import { startNass, type Client, type Nass } from './help.ts';
import { check, page, pause, press, until, type Element } from './web-dom.ts';
import { byId, isQuiet, openWeb, text } from './web-real.ts';

// L'archivio aperto nel browser finto, contro il server vero: uno studio con le sue classi, andare a un indirizzo, leggere un elenco e usarlo come farebbe una persona.

const { document } = page;
export const load = (name: string) => import(new URL(`../admin/js/${name}.js`, import.meta.url).href) as Promise<any>;

export interface Studio {
  nass: Nass;
  /** Amministra. */
  anna: Client;
  marco: Client;
  /** Le classi: Marco usa Lavoro e Foto, in Bandi può solo guardare, Diario è personale. */
  work: string;
  photos: string;
  seen: string;
  own: string;
}
export async function studio(t: TestContext): Promise<Studio> {
  const nass = await startNass(t);
  const [anna, marco] = [nass.user('anna', { role: 'admin' }), nass.user('marco')];
  return {
    nass, anna, marco, work: nass.klass('files', 'Lavoro', { [marco.id]: 'vaoo' }), photos: nass.klass('files', 'Foto', { [marco.id]: 'vaoo' }), seen: nass.klass('files', 'Bandi', { [marco.id]: 'v---' }),
    own: nass.klass('files', 'Diario', { [marco.id]: 'vaoo' }, { scope: 'personal' }),
  };
}
export const folder = async (client: Client, name: string, parent: string | null = null, more = {}): Promise<string> => (await client.ok(201, 'POST', '/folders', { name, parent_id: parent, ...more })).id;
export const move = (client: Client, ids: string[], folderId: string | null) => client.ok(200, 'POST', '/files/batch', { op: 'move', ids, folder_id: folderId });

/** Ciò che deve valere sempre. Nel riquadro accanto al menu, che nella pagina viene prima, i titoli sono quelli dei suoi gruppi: l'ordine si guarda nel resto. */
export function verify(): void {
  const pane = byId('riquadro');
  const before = pane.hidden;
  pane.hidden = true;
  try {
    check();
  } finally {
    pane.hidden = before;
  }
}
const isDone = () => isQuiet() && document.querySelector('.files-scroll') !== null && !document.querySelector('.skeleton') && !document.querySelectorAll('.listing').some((one) => one.getAttribute('aria-busy') === 'true');
/** Aspetta di essere a un indirizzo, con tutto ciò che serve arrivato. Che l'indirizzo è cambiato la pagina lo sa un attimo dopo. */
export async function arrived(hash: string): Promise<void> {
  await pause();
  await until(`l'indirizzo ${hash}`, () => page.location.hash === hash && isDone()).catch((error: Error) => {
    throw new Error(`da ${page.location.hash}: ${error.message}`);
  });
  await pause();
  verify();
}
/** Va a un indirizzo; `to` è dove si arriva, se è un altro. */
export async function visit(hash: string, to = hash): Promise<void> {
  page.location.hash = hash;
  await arrived(to);
}
export async function openFiles(t: TestContext, nass: Nass, person: Client, hash = '#/file', to = hash): Promise<void> {
  t.after(async () => {
    page.resize(false);
    (await load('dialogs')).closeDialogs();
    document.querySelectorAll('.popup').forEach((one) => one.remove());
    byId('messaggi').replaceChildren();
    page.lasting.clear();
  });
  await openWeb(t, nass, person, '#/profilo');
  await visit(hash, to);
}
export async function back(hash: string): Promise<void> {
  page.history.back();
  await arrived(hash);
}

export const title = () => document.querySelector('h1')!.textContent;
/** Le righe sotto il titolo. */
export const about = () => document.querySelectorAll('.about-line').map((line) => line.textContent);
export const entries = () => document.querySelectorAll('.files-scroll .entry').filter((entry) => entry.visible);
export const nameOf = (entry: Element) => entry.querySelector('.entry-name')!.title;
/** I nomi di ciò che si vede, nell'ordine; quello di una cartella finisce con una barra. */
export const names = () => entries().map((entry) => nameOf(entry) + (entry.className.includes('entry-folder') ? '/' : ''));
export const listed = (...wanted: string[]) => until(wanted.join(', ') || 'nessuna voce', () => names().join() === wanted.join()).catch((error: Error) => {
  throw new Error(`invece di ${wanted.join(', ')}\nc'è ${names().join(', ')}\n${error.message}`);
});
export function entry(name: string): Element {
  const found = entries().find((one) => nameOf(one) === name);
  if (!found) throw new Error(`"${name}" non si vede: ${names().join(', ')}\n${text()}`);
  return found;
}
export const link = (name: string) => entry(name).querySelector('.entry-link')!;
/** Che cosa dice di una voce chi legge lo schermo. */
export const spoken = (name: string) => link(name).getAttribute('aria-label')!;
/** I nomi dei file scelti. */
export const chosen = () => entries().filter((one) => one.getAttribute('aria-selected') === 'true').map(nameOf);
/** Un clic su una parte di una voce, con i tasti che servono. */
export const click = (name: string, part = '.entry-text', more: Record<string, unknown> = {}) => {
  const target = entry(name).querySelector(part)!;
  if (target.fire('click', more) && target.tagName === 'A') page.location.hash = target.getAttribute('href')!;
};
/** La voce su cui sta il fuoco. */
export const focused = () => {
  const one = document.activeElement.closest('.entry');
  return one && nameOf(one);
};

/** L'anteprima aperta: il nome del file che mostra. */
export const viewed = () => document.querySelector('.viewer h2')?.textContent ?? null;
export const viewing = (name: string | null) => until(name === null ? 'l\'anteprima chiusa' : `l'anteprima di ${name}`, () => viewed() === name);

/** Il menu aperto adesso: quello di prima, chiudendosi, resta nella pagina ancora un attimo. */
export const popup = () => until('il menu', () => document.querySelector('.popup:popover-open')) as Promise<Element>;
/** Le sue etichette, con una riga tra un gruppo e l'altro. */
export const menu = async () => (await popup()).children.map((one) => (one.tagName === 'HR' ? '-' : one.textContent.trim()));
/** Ci si ripensa davanti a una domanda. Finché è aperta sta lì dentro anche il messaggio di prima, che può avere il suo «Annulla». */
export const refuse = (question: Element): void => press('Annulla', question.querySelector('.actions')!);
/** Prende in mano una voce, o una cartella del riquadro. `over` ci passa sopra, e dice se lì si può lasciare; `drop` la lascia, se si può. */
export function drag(from: Element) {
  const transfer = { types: [] as string[], dropEffect: 'none', effectAllowed: 'all', picture: '', clearData: () => void (transfer.types.length = 0), setData: (type: string) => void transfer.types.push(type),
    setDragImage: (picture: Element) => void (transfer.picture = picture.textContent) };
  from.fire('dragstart', { dataTransfer: transfer });
  const over = (target: Element) => !target.fire('dragover', { dataTransfer: transfer });
  return { transfer, over, drop(target: Element): boolean {
    const isTaken = over(target);
    if (isTaken) target.fire('drop', { dataTransfer: transfer });
    from.fire('dragend');
    return isTaken;
  } };
}

/** I comandi della barra della scelta: quelli spenti tra parentesi. */
export const commands = () => document.querySelectorAll('.selection-commands button').filter((one) => one.visible).map((one) => {
  const label = one.textContent.trim() || one.getAttribute('aria-label')!;
  return one.disabled ? `(${label})` : label;
});
/** Le voci del riquadro accanto al menu, con il loro numero. */
export const pane = () => byId('riquadro').all('.pane-link').map((one) => [one.querySelector('.pane-label')!.textContent, one.querySelector('.pane-count')?.textContent ?? ''].filter(Boolean).join(' '));
