import type { TestContext } from 'node:test';
import { startNass, type Client, type Nass } from './help.ts';
import { Element as ElementClass, check, control, page, pause, press, set, until, type Element } from './web-dom.ts';
import { byId, isQuiet, network, openWeb, text } from './web-real.ts';

// La musica aperta nel browser finto, contro il server vero: un archivio di brani, andare a un indirizzo, leggere un elenco e usarlo come farebbe una persona.

const { document } = page;
/** Come in un browser vero chi esce dalla pagina perde il fuoco, anche se un attimo dopo ci torna. */
const kind = ElementClass.prototype as any;
for (const name of ['append', 'prepend', 'before', 'after', 'insertBefore', 'replaceWith', 'replaceChildren', 'remove']) {
  const usual = kind[name];
  kind[name] = function (this: Element, ...nodes: any[]) {
    const gone = name === 'insertBefore' ? nodes.slice(0, 1) : [...nodes, ...(name === 'replaceChildren' ? this.children : /^(remove|replaceWith)$/.test(name) ? [this] : [])];
    if (gone.some((node) => node instanceof ElementClass && node.isConnected && node.contains(document.active))) document.active = null;
    return usual.apply(this, nodes);
  };
}
export const load = (name: string) => import(new URL(`../admin/js/${name}.js`, import.meta.url).href) as Promise<any>;

export interface Studio {
  nass: Nass;
  /** Amministra. */
  anna: Client;
  marco: Client;
  /** Le classi: in Musica Marco aggiunge, e modifica ciò che è suo; Lezioni la guarda soltanto. */
  music: string;
  lessons: string;
}
export async function studio(t: TestContext): Promise<Studio> {
  const nass = await startNass(t);
  const [anna, marco] = [nass.user('anna', { role: 'admin' }), nass.user('marco')];
  return { nass, anna, marco, music: nass.klass('files', 'Musica', { [marco.id]: 'vaoo' }), lessons: nass.klass('files', 'Lezioni', { [marco.id]: 'v---' }) };
}

/** `klass`: la classe, se non è Musica. */
export interface Info {
  artist?: string | null;
  album?: string | null;
  track?: number;
  disc?: number;
  year?: number;
  duration?: number;
  klass?: string;
}
/** Un brano nell'archivio, di tre minuti se non si dice altro; rende il suo id. */
export const track = ({ nass, marco, music }: Studio, title: string, { klass = music, ...info }: Info = {}): string =>
  nass.file(marco.id, `${title.replaceAll('/', '-')}.mp3`, [klass], { media: { title, duration: 180, ...info } });
/** I brani di un album, con il loro numero. */
export const album = (one: Studio, name: string, artist: string | null, titles: string[], info: Info = {}): string[] => titles.map((title, i) => track(one, title, { album: name, artist, track: i + 1, ...info }));
/** «Brano 1», «Brano 2»… */
export const numbered = (count: number, name = 'Brano', from = 1): string[] => Array.from({ length: count }, (_, i) => `${name} ${i + from}`);
export const list = (client: Client, name: string, files: string[] = [], more = {}): Promise<any> => client.ok(201, 'POST', '/playlists', { name, file_ids: files, ...more });
/** I brani di una playlist, come li ha il server. */
export const kept = async (client: Client, { id }: { id: string }): Promise<string[]> => (await client.ok(200, 'GET', `/playlists/${id}`)).items.map(({ file }: any) => file.media.title);
/** Aspetta che il server abbia questi. */
export async function stored(client: Client, playlist: { id: string }, ...wanted: string[]): Promise<void> {
  let now: string[] = [];
  for (let i = 0; i < 300; i++) {
    now = await kept(client, playlist);
    if (now.join() === wanted.join()) return;
    await pause(5);
  }
  throw new Error(`sul server invece di ${wanted.join(', ')}\nc'è ${now.join(', ')}`);
}

const isWaiting = () => document.querySelectorAll('.skeleton, .music-grey, [aria-busy=true]').some((one) => one.visible);
/** Aspetta di essere a un indirizzo, con tutto ciò che serve arrivato. Che l'indirizzo è cambiato la pagina lo sa un attimo dopo. */
export async function arrived(hash: string): Promise<void> {
  await pause();
  await until(`l'indirizzo ${hash}`, () => page.location.hash === hash && document.querySelector('.music-room') !== null && !isWaiting() && isQuiet()).catch((error: Error) => {
    throw new Error(`da ${page.location.hash}: ${error.message}`);
  });
  await pause();
  check();
}
/** Va a un indirizzo; `to` è dove si arriva, se è un altro. */
export async function visit(hash: string, to = hash): Promise<void> {
  page.location.hash = hash;
  await arrived(to);
}
export async function openMusic(t: TestContext, { nass }: Studio, person: Client, hash = '#/musica', to = hash): Promise<void> {
  t.after(async () => {
    page.resize(false);
    (await load('dialogs')).closeDialogs();
    document.querySelectorAll('.popup').forEach((one) => one.remove());
    byId('messaggi').replaceChildren();
    page.lasting.clear();
  });
  // Ciò che una prova di prima ha lasciato nella coda non deve tornare.
  for (const old of page.archives.values()) old.clear();
  await openWeb(t, nass, person, '#/profilo');
  await visit(hash, to);
}
/** Preme un comando, che prende il fuoco come in un browser vero. */
export function enter(label: string, within = document.querySelector('main')!): void {
  const one = control(label, within);
  one.focus();
  one.click();
}
export async function back(hash: string): Promise<void> {
  page.history.back();
  await arrived(hash);
}

export const title = () => document.querySelector('h1')!.textContent;
/** Esce dalla musica: di ciò che aveva letto non si ricorda più nulla. */
export async function away(): Promise<void> {
  page.location.hash = '#/profilo';
  await until('il profilo', () => title() === 'Il tuo profilo');
}
/** Certe risposte si fanno aspettare, finché non si chiama ciò che rende. */
export function hold(isHeld: (path: string, method: string) => boolean): () => void {
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  network.intercept = async (method, path) => void (isHeld(path, method) && await gate);
  return release;
}
/** Ciò che si legge sotto il titolo. */
export const about = () => document.querySelector('.title .about')?.textContent.trim() ?? '';
/** I comandi accanto al titolo: quelli spenti tra parentesi. */
export const actions = () => document.querySelectorAll('.title .actions button').map((one) => (one.disabled ? `(${one.title || one.textContent})` : one.title || one.textContent));

export const rows = () => document.querySelectorAll('.track').filter((row) => row.visible);
export const nameOf = (row: Element) => row.querySelector('.track-title')!.textContent;
export const titles = () => rows().map(nameOf);
/** Aspetta che l'elenco dei brani sia questo. */
export const listed = (...wanted: string[]) => until(wanted.join(', ') || 'nessun brano', () => titles().join() === wanted.join()).catch((error: Error) => {
  throw new Error(`invece di ${wanted.join(', ')}\nc'è ${titles().join(', ')}\n${error.message}`);
});
export function row(name: string, at = 0): Element {
  const found = rows().filter((one) => nameOf(one) === name)[at];
  if (!found) throw new Error(`"${name}" non si vede: ${titles().join(', ')}\n${text()}`);
  return found;
}
/** Una riga: numero se c'è, titolo, ciò che sta sotto, album, durata. */
export const line = (name: string, at = 0) =>
  ['.track-number', '.track-title', '.track-by', '.track-album', '.track-time'].map((part) => row(name, at).querySelector(part)?.textContent.trim() ?? '').filter(Boolean).join(' | ');
export const play = (name: string, at = 0) => row(name, at).querySelector('.track-play')!.click();
/** I titoli dentro un elenco: i dischi, gli album. */
export const heads = () => document.querySelectorAll('.tracks-title').filter((head) => head.visible).map((head) => (head.querySelector('.album-head-title') ?? head).textContent.trim());
/** I brani scelti. */
export const chosen = () => rows().filter((one) => one.getAttribute('aria-selected') === 'true').map(nameOf);
/** Un clic su una riga, con i tasti che servono. */
export const click = (name: string, more: Record<string, unknown> = {}, part = '.track-main') => row(name).querySelector(part)!.fire('click', more);
/** Il brano su cui sta il fuoco. */
export const focused = () => {
  const one = document.activeElement.closest('.track');
  return one && nameOf(one);
};
/** I brani segnati come in corso, e come. */
export const sounding = () => rows().filter((one) => one.getAttribute('data-sound')).map((one) => `${nameOf(one)} ${one.getAttribute('data-sound')}`);

/** Album, artisti o playlist che si vedono, ognuno con ciò che dice sotto il nome; i riquadri grigi dell'attesa non contano. */
export function tiles(kind: 'album' | 'artist' | 'playlist'): string[] {
  const wanted = kind === 'album' ? ['.album-title', '.album-artist'] : [`.${kind}-name`, `.${kind}-about`];
  return document.querySelectorAll(`.${kind}`).filter((tile) => tile.visible && !tile.className.includes('music-grey')).map((tile) => wanted.map((part) => tile.querySelector(part)!.textContent.trim()).join(' | '));
}
/** Le parti della pagina che si vedono, dal loro titolo. */
export const parts = () => document.querySelectorAll('.music-title h2').filter((one) => one.visible).map((one) => one.textContent);
/** Le classi tra cui filtrare; quella scelta tra parentesi. */
export const filters = () => document.querySelectorAll('.music-classes button').filter((one) => one.visible)
  .map((one) => (one.getAttribute('aria-pressed') === 'true' ? `(${one.textContent.trim()})` : one.textContent.trim()));
/** Le voci del riquadro accanto al menu, con il loro numero. */
export const pane = () => byId('riquadro').all('.pane-link').map((one) => ['.pane-label', '.pane-count'].map((part) => one.querySelector(part)?.textContent ?? '').filter(Boolean).join(' '));
/** Scrive in un campo di ricerca, e non aspetta di aver finito di scrivere: con Invio parte subito. */
export function find(label: string, words: string): void {
  const input = control(label);
  set(input, words);
  input.fire('keydown', { key: 'Enter' });
}

/** Il menu aperto adesso: quello di prima, chiudendosi, resta nella pagina ancora un attimo. */
export const popup = () => until('il menu', () => document.querySelector('.popup:popover-open')) as Promise<Element>;
/** Le sue voci, con una riga tra un gruppo e l'altro; ciò che è acceso ha una spunta. */
export const menu = async () => (await popup()).children.map((one) => (one.tagName === 'HR' ? '-' : (one.getAttribute('aria-checked') === 'true' ? '✓ ' : '') + one.textContent.trim())).join(', ');
/** Sceglie una voce del menu aperto. */
export async function pick(label: string): Promise<void> {
  press(label, await popup());
  await pause();
}
/** Chiude il menu, e aspetta che se ne vada. */
export async function shut(): Promise<void> {
  (await popup()).hidePopover();
  await until('nessun menu', () => !document.querySelector('.popup'));
}
/** «Azioni per …»: apre il menu di una riga, di un album, di un artista, di una playlist. */
export const more = (name: string) => press(`Azioni per ${name}`, document.querySelector('main')!);
/** La finestra aperta, con questo titolo. */
export const windowed = (name: string) => until(`la finestra "${name}"`, () => document.querySelectorAll('dialog').findLast((element) => element.querySelector('h2')?.textContent === name)) as Promise<Element>;
/** Nessuna finestra e nessun menu. */
export const settled = () => until('nessuna finestra aperta', () => !document.querySelector('dialog, .popup'));

/** Prende in mano qualcosa. `over` ci passa sopra, e dice se lì si può lasciare; `drop` la lascia, se si può. `below`: nella metà bassa di una riga. */
export function drag(from: Element) {
  const transfer = {
    types: ['text/uri-list'], dropEffect: 'none', effectAllowed: 'all', picture: '', clearData: () => void (transfer.types = []), setData: (type: string) => void transfer.types.push(type),
    setDragImage: (picture: Element) => void (transfer.picture = picture.textContent),
  };
  document.activeElement.blur();
  from.fire('dragstart', { dataTransfer: transfer });
  const place = (target: Element, below: boolean) => ({ dataTransfer: transfer, clientY: target.getBoundingClientRect().top + (below ? 40 : 10) });
  const over = (target: Element, below = false) => !target.fire('dragover', place(target, below));
  return { transfer, over, drop(target: Element, below = false): boolean {
    const isTaken = over(target, below);
    if (isTaken) target.fire('drop', place(target, below));
    from.fire('dragend');
    return isTaken;
  } };
}

/** Da qui in poi che cosa è vicino a ciò che si vede lo dice la prova, con ciò che rende; altrimenti nel browser finto lo è tutto. */
export function sight(t: TestContext): (target: Element, isIntersecting: boolean) => void {
  const everywhere = globalThis as any;
  const usual = everywhere.IntersectionObserver;
  const all: { targets: Set<Element>, tell: (seen: object[]) => void }[] = [];
  everywhere.IntersectionObserver = class {
    #targets = new Set<Element>();
    constructor(tell: (seen: object[]) => void) {
      all.push({ targets: this.#targets, tell });
    }
    observe(target: Element) { this.#targets.add(target); }
    unobserve(target: Element) { this.#targets.delete(target); }
    disconnect() { this.#targets.clear(); }
  };
  t.after(() => (everywhere.IntersectionObserver = usual));
  return (target, isIntersecting) => all.filter(({ targets }) => targets.has(target)).forEach(({ tell }) => tell([{ target, isIntersecting }]));
}

/** Che cosa suona, e che cosa segue, secondo il lettore in fondo alla pagina. */
export const playing = () => document.querySelector('.player .player-title')?.textContent ?? '';
export const upcoming = (): string[] => {
  const queue = document.querySelector('.player .queue')!;
  if (queue.hidden) press('Mostra la coda', document.querySelector('.player')!);
  return queue.all('.queue-name').map((name) => name.textContent);
};
export const hears = (name: string) => until(`suona ${name}`, () => playing() === name);
