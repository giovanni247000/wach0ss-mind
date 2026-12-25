import type { TestContext } from 'node:test';
import type { Client, Nass } from './help.ts';
import { page, pause, until, type Element } from './web-dom.ts';
import { byId, openWeb } from './web-real.ts';

// La pagina da cui partono le azioni sui file e l'anteprima, ridotta all'osso: ha un elenco, fa ciò che i contratti promettono, e ricorda che cosa le è stato detto. Il server è vero.

export const load = (name: string) => import(new URL(`../admin/js/${name}.js`, import.meta.url).href) as Promise<any>;

export interface Desk {
  context: any;
  /** Ciò che si prova: js/files/actions.js e js/files/viewer.js, con ciò che l'anteprima riceve. */
  actions: any;
  viewer: any;
  source: any;
  /** L'elenco che si vede, e le proprie cartelle. */
  items: any[];
  folders: any[];
  /** Quante volte si è riletto. */
  reloads: number;
  /** I file che aspettano il server; dopo ogni azione, quelli rimasti scelti; le cartelle eliminate. */
  busy: Set<string>;
  left: string[][];
  gone: string[][];
  /** Nell'anteprima: i nomi dei file a cui si è passati, e quante volte si è chiusa. */
  moved: string[];
  closed: number;
  /** Ciò che si è chiesto al lettore e ai caricamenti. */
  asked: string[];
  /** Un file dell'elenco, dal suo nome. */
  item: (name: string) => any;
  /** Lo apre nell'anteprima. */
  open: (name: string) => void;
  reload: () => Promise<void>;
  /** Un segnale dal vivo, come quelli di `/live`. */
  signal: (...topics: string[]) => void;
  /** Rilegge persone, classi e permessi. */
  rights: () => Promise<void>;
  /** Il lettore di Mind comincia a suonare. */
  music: () => void;
  /** La pagina se ne va. */
  leave: () => void;
}

/** Come non risponde una rete caduta, e come risponde un server in difficoltà. */
export const offline = (): never => {
  throw new TypeError('rete');
};
export const refusing = (status: number, code: string, message: string, details = {}) => new Response(JSON.stringify({ error: { code, message, details } }), { status });

export async function openDesk(t: TestContext, nass: Nass, person: Client, path = '/files?sort=name&limit=200'): Promise<Desk> {
  await openWeb(t, nass, person, '#/profilo');
  const [{ api }, { openActions }, { openViewer }] = await Promise.all([load('api'), load('files/actions'), load('files/viewer')]);
  const end = new AbortController();
  const listeners = new Set<{ topics: string[]; work: () => void }>();
  const [rights, heard] = [new Set<() => void>(), new Set<() => void>()];
  const keep = <T>(set: Set<T>, one: T, signal: AbortSignal) => {
    set.add(one);
    signal.addEventListener('abort', () => set.delete(one));
  };
  const read = (what: string) => api.get(what, end.signal);
  const prefs = new Map<string, unknown>();
  const names = (tracks: any[]) => tracks.map(({ name }) => name).join(', ');
  const player = {
    playing: false, current: null, state: () => null, on: (work: () => void, signal: AbortSignal) => keep(heard, work, signal),
    pause: () => void (player.playing = false), next: (tracks: any[]) => void desk.asked.push(`dopo: ${names(tracks)}`), append: (tracks: any[]) => void desk.asked.push(`in coda: ${names(tracks)}`),
  };
  const context = {
    ...(await read('/bootstrap')), signal: end.signal, player, uploads: { replace: (item: any) => void desk.asked.push(`nuova versione: ${item.name}`) },
    prefs: { get: (name: string, other: unknown) => prefs.get(name) ?? other, set: (name: string, value: unknown) => void prefs.set(name, value) },
    live: { on: (topics: string[], work: () => void, signal: AbortSignal) => keep(listeners, { topics, work }, signal) }, onrights: (work: () => void, signal: AbortSignal) => keep(rights, work, signal),
  };
  const desk: Desk = {
    context, actions: null, viewer: null, source: null, items: [], folders: [], reloads: 0, busy: new Set(), left: [], gone: [], moved: [], closed: 0, asked: [],
    item(name) {
      const found = desk.items.find((item) => item.name === name);
      if (!found) throw new Error(`"${name}" non è nell'elenco: ${names(desk.items)}`);
      return found;
    },
    open: (name) => desk.viewer.show(desk.item(name).id),
    async reload() {
      const [{ items }, { items: folders }] = await Promise.all([read(path), read('/folders')]);
      Object.assign(desk, { items, folders });
    },
    signal: (...topics) => [...listeners].forEach((one) => one.topics.some((topic) => topics.includes(topic)) && one.work()),
    async rights() {
      Object.assign(context, await read('/bootstrap'));
      [...rights].forEach((work) => work());
    },
    music() {
      player.playing = true;
      [...heard].forEach((work) => work());
    },
    leave: () => end.abort(),
  };
  desk.actions = openActions({
    context, folders: () => desk.folders, busy: (ids: string[], isBusy: boolean) => ids.forEach((id) => desk.busy[isBusy ? 'add' : 'delete'](id)), changed: () => void desk.reloads++,
    left: (ids: string[]) => void desk.left.push(ids), gone: (ids: Set<string>) => void desk.gone.push([...ids]),
  });
  desk.source = {
    context, actions: desk.actions, folders: () => desk.folders, list: () => desk.items, more: async () => false, signal: end.signal,
    moved: (id: string) => void desk.moved.push(desk.items.find((item) => item.id === id)?.name ?? id), closed: () => void desk.closed++,
  };
  desk.viewer = openViewer(desk.source);
  await desk.reload();
  t.after(async () => {
    end.abort();
    page.resize(false);
    (await load('dialogs')).closeDialogs('session');
    await pause();
    page.document.activeElement.blur();
    byId('messaggi').replaceChildren();
  });
  return desk;
}

/** Il pulsante con cui si apre ciò che si prova: è lì che il fuoco deve tornare. */
export async function starter(): Promise<Element> {
  const { h } = await load('dom');
  const button = h('button', { type: 'button', id: 'riga-di-prova' }, 'Riga');
  page.document.querySelector('main')!.append(button);
  button.focus();
  return button;
}
/** La finestra aperta, con questo titolo. */
export const windowed = (title: string) => until(`la finestra "${title}"`, () => page.document.querySelectorAll('dialog').findLast((element) => element.querySelector('h2')?.textContent === title)) as Promise<Element>;
/** Nessuna finestra e nessun menu. */
export const settled = () => until('nessuna finestra aperta', () => !page.document.querySelector('dialog, .popup'));
/** Le voci del menu aperto, con le righe tra un gruppo e l'altro. */
export const entries = (menu: any[]) => menu.map((entry) => (entry === '-' ? '-' : entry.label));
