import { File } from 'node:buffer';
import type { TestContext } from 'node:test';
import type { Client, Nass } from './help.ts';
import { dialog, type Element, page, pause, press, until } from './web-dom.ts';
import { byId, openWeb } from './web-real.ts';

// Per provare i caricamenti: il contesto di una persona vera, il posto nella cornice in cui stanno, e i file di un computer che non c'è. Il server è vero.

export const load = (name: string) => import(new URL(`../admin/js/${name}.js`, import.meta.url).href) as Promise<any>;

export interface Desk {
  context: any;
  /** Ciò che si prova: js/uploads.js. */
  uploads: any;
  /** Dove stanno la capsula e l'elenco. */
  place: Element;
  /** Rilegge persone, classi e permessi, come quando chi amministra li cambia. */
  rights: () => Promise<void>;
  /** Un segnale dal vivo, come quelli di `/live`; senza argomenti la connessione è appena tornata. */
  signal: (...topics: string[]) => void;
}

/** Apre la pagina, e al posto dei caricamenti della cornice ne mette altri di cui la prova tiene in mano i fili. */
export async function openDesk(t: TestContext, nass: Nass, person: Client): Promise<Desk> {
  await openWeb(t, nass, person, '#/profilo');
  const [{ api }, { openUploads }, { preferences }, { h }] = await Promise.all([load('api'), load('uploads'), load('keep'), load('dom')]);
  const end = new AbortController();
  const listeners = new Set<{ topics: string[]; work: () => void }>();
  const [rights, gauges] = [new Set<() => void>(), new Set<() => void>()];
  const keep = <T>(set: Set<T>, one: T, signal: AbortSignal) => {
    set.add(one);
    signal.addEventListener('abort', () => set.delete(one));
  };
  const context = {
    ...(await api.get('/bootstrap', end.signal)), signal: end.signal, prefs: preferences(person.id), refresh: () => desk.rights(),
    live: { on: (topics: string[], work: () => void, signal: AbortSignal) => keep(listeners, { topics, work }, signal) }, onrights: (work: () => void, signal: AbortSignal) => keep(rights, work, signal),
    onspace: (work: () => void, signal: AbortSignal) => keep(gauges, work, signal),
  };
  const place = h('section', { class: 'uploads', 'aria-label': 'Caricamenti' });
  page.document.querySelector('.uploads')!.replaceWith(place);
  const desk: Desk = {
    context, place, uploads: openUploads(context, place),
    async rights() {
      Object.assign(context, await api.get('/bootstrap', end.signal));
      [...rights, ...gauges].forEach((work) => work());
    },
    signal: (...topics) => [...listeners].forEach((one) => (!topics.length || one.topics.some((topic) => topics.includes(topic))) && one.work()),
  };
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

/** Le attese della pagina passano cento volte più in fretta, fino alla fine della prova: quelle del server, che gira qui accanto, no. Rende quelle da un secondo in su, com'erano state chieste. */
export function hurry(t: TestContext, times = 100): number[] {
  const { setTimeout: wait } = globalThis;
  const { timeout } = AbortSignal;
  const waits: number[] = [];
  const isLong = (ms: number) => ms >= 1000 && new Error().stack!.split('\n')[3]!.includes('/admin/js/');
  globalThis.setTimeout = ((work: () => void, ms = 0) => {
    if (!isLong(ms)) return wait(work, ms);
    waits.push(ms);
    return wait(work, ms / times);
  }) as typeof setTimeout;
  AbortSignal.timeout = (ms) => timeout.call(AbortSignal, isLong(ms) ? ms / times : ms);
  t.after(() => {
    globalThis.setTimeout = wait;
    AbortSignal.timeout = timeout;
  });
  return waits;
}

// ---------------------------------------------------------------- Un computer con i suoi file

/** Il 31 gennaio alle undici e mezza di sera: il giorno dipende dal fuso. */
export const LATE = new Date(2027, 0, 31, 23, 30).getTime();
export const fileOf = (name: string, content: string | Uint8Array = `contenuto di ${name}`, type = '', lastModified = LATE): File => new File([content as string], name, { type, lastModified });
/** Un file di cui il computer dà il nome ma non i byte: una chiavetta tolta, una cartella incollata. */
export const unreadable = (name: string, type = 'text/plain'): File =>
  Object.assign(fileOf(name, 'x', type), { slice: () => ({ arrayBuffer: () => Promise.reject(new Error('NotReadableError')) }) });
/** Un file scelto insieme alla sua cartella: il browser ne dice il percorso. */
export const within = (path: string, content?: string): File => Object.defineProperty(fileOf(path.split('/').at(-1)!, content), 'webkitRelativePath', { value: path });

type Entry = { name: string; isFile: boolean; isDirectory: boolean };
const entryOf = (one: File | Entry): any => (one instanceof File ? { name: one.name, isFile: true, isDirectory: false, file: (use: (file: File) => void) => use(one), one } : one);
/** Una cartella lasciata sulla pagina. Il suo contenuto arriva cento voci per volta, come in Chrome. */
export const folderOf = (name: string, ...inside: (File | Entry)[]): Entry => Object.assign({ name, isFile: false, isDirectory: true }, {
  createReader() {
    const left = inside.map(entryOf);
    return { readEntries: (use: (entries: Entry[]) => void) => setTimeout(() => use(left.splice(0, 100))) };
  },
});
/** Una cartella che non si apre. */
export const lockedFolder = (name: string): Entry => Object.assign(folderOf(name), { createReader: () => ({ readEntries: (_: unknown, fail: (error: Error) => void) => fail(new Error('chiusa')) }) });
/** Ciò che si trascina, o si incolla. Vale solo dentro l'evento: finito quello, il browser non lo dice più. */
export function carrying(...things: (File | Entry)[]): any {
  let isOver = false;
  queueMicrotask(() => (isOver = true));
  const now = <T>(value: T): T | null => (isOver ? null : value);
  const items = things.map(entryOf).map((entry) => ({ kind: 'file', webkitGetAsEntry: () => now(entry), getAsFile: () => now(entry.one ?? null) }));
  return { types: ['Files'], files: [], get items() { return isOver ? [] : [...items, { kind: 'string', getAsFile: () => null }]; } };
}

/** Sceglie dei file nella finestra del computer che la pagina ha appena aperto. */
export function choose(...files: File[]): void {
  const input = byId('scelta-file');
  Object.assign(input, { files });
  input.fire('change');
}

/** Il foglio «Carica», o un'altra finestra con questo titolo. */
export const windowed = (title = 'Carica') => until(`la finestra "${title}"`, () => (dialog()?.querySelector('h2')?.textContent === title ? dialog() : null)) as Promise<Element>;
export const settled = () => until('nessuna finestra aperta', () => !dialog());
/** Carica con la classe che c'era già, quella della pagina o della cartella: prima si chiede se è giusta. */
export async function sendGiven(words: string, sheet: Element): Promise<void> {
  press(words, sheet);
  press('Sì, carica', await windowed('La classe è giusta?'));
}
