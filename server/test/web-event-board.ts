import type { TestContext } from 'node:test';
import { startNass, type Client, type Nass } from './help.ts';
import { page, pause, until } from './web-dom.ts';
import { openWeb } from './web-real.ts';

// Il calendario da cui partono le modifiche di un appuntamento, ridotto all'osso: fa ciò che il contratto promette e ricorda che cosa gli si è chiesto. Il fuso e il giorno di oggi li decide la prova.

const load = (name: string) => import(new URL(`../admin/js/${name}.js`, import.meta.url).href) as Promise<any>;

/** Un effetto visto subito, e com'è finito. */
export interface Shown {
  effect: any;
  end: 'attesa' | 'accettato' | 'tornato';
}
export interface Board {
  /** Ciò che si prova: js/calendar/changes.js. */
  changes: any;
  context: any;
  shown: Shown[];
  /** Quante volte si è riletto. */
  reloads: number;
  /** I giorni a cui si è andati, con il minuto. */
  visits: [day: string, minute: number | undefined][];
  /** Il dettaglio che sta nell'indirizzo, se c'è. */
  open: { id: string; occurrence: string | null } | null;
  /** I filtri nascondono tutto. */
  hides: boolean;
  /** Che cosa si è ricordato di chi guarda. */
  prefs: Map<string, unknown>;
  /** Una data com'è sul server, per chi guarda. */
  read: (id: string, key?: string | null) => Promise<any>;
  /** Apre il dettaglio come fa la pagina: lo dice all'indirizzo, che lo apre accanto a ciò che si è premuto. */
  look: (event: any, anchor?: any) => void;
  /** Arriva da un collegamento: di quell'appuntamento non si sa ancora niente. */
  arrive: (id: string, occurrence?: string | null) => void;
  /** Il segnale che qualcosa è cambiato, come quello di `/live`. */
  signal: () => void;
  /** Rilegge persone, classi e permessi. */
  rights: () => Promise<void>;
  /** La pagina se ne va. */
  leave: () => void;
}

export const at = (text: string): number => Date.parse(text);
/** Martedì 9 febbraio 2027 alle 9, a Zurigo. */
export const START = at('2027-02-09T09:00:00+01:00');
export const HOUR = 3_600_000;

/** Uno studio con chi lo amministra, un'altra persona, e una classe che vedono e usano tutte e due. */
export async function studio(t: TestContext): Promise<{ nass: Nass; anna: Client; marco: Client; shared: string }> {
  const nass = await startNass(t, { now: () => at('2027-02-08T10:00:00+01:00') });
  const [anna, marco] = [nass.user('anna', { role: 'admin' }), nass.user('marco')];
  return { nass, anna, marco, shared: nass.klass('calendar', 'Studio', { [anna.id]: 'va**', [marco.id]: 'va**' }) };
}
/** Crea un appuntamento e lo legge come lo vede chi lo ha messo: di una serie, la prima data. */
export async function make(owner: Client, classId: string, more: Record<string, unknown> = {}): Promise<any> {
  const event = await owner.ok(201, 'POST', '/calendar/events', { title: 'Sopralluogo', class_id: classId, all_day: false, start: START, end: START + HOUR, tz: 'Europe/Zurich', location: '', notes: '', reminders: [], guest_ids: [], ...more });
  return owner.ok(200, 'GET', `/calendar/events/${event.id}/occurrence`);
}
/** Come rifiuta un server in difficoltà, e come non risponde una rete caduta. */
export const refused = () => new Response(JSON.stringify({ error: { code: 'internal', message: 'Qualcosa è andato storto sul server.' } }), { status: 500 });
export const offline = (): never => {
  throw new TypeError('rete');
};

export async function openBoard(t: TestContext, nass: Nass, person: Client, { tz = 'Europe/Zurich', today = '2027-02-08' } = {}): Promise<Board> {
  await openWeb(t, nass, person, '#/profilo');
  const [{ api }, { openChanges }, { dayNumber, dayText, idOf }] = await Promise.all([load('api'), load('calendar/changes'), load('calendar/time')]);
  const end = new AbortController();
  const listeners = new Set<() => void>();
  const rights = new Set<() => void>();
  const until = (set: Set<() => void>, work: () => void, signal: AbortSignal) => {
    set.add(work);
    signal.addEventListener('abort', () => set.delete(work));
  };
  const known = await api.get('/bootstrap', end.signal);
  const prefs = new Map<string, unknown>();
  const context = {
    ...known, invites: new Map(), signal: end.signal, prefs: { get: (name: string, other: unknown) => prefs.get(name) ?? other, set: (name: string, value: unknown) => void prefs.set(name, value) },
    live: { on: (_: string[], work: () => void, signal: AbortSignal) => until(listeners, work, signal) }, onrights: (work: () => void, signal: AbortSignal) => until(rights, work, signal),
  };
  /** Il dettaglio sullo schermo, con il nome con cui si è aperto. */
  let detail: { name: string; close: () => void } | null = null;
  const state: Board = {
    changes: null, context, shown: [], reloads: 0, visits: [], open: null, hides: false, prefs,
    read: (id, key = null) => api.get(`/calendar/events/${id}/occurrence${key === null ? '' : `?key=${encodeURIComponent(key)}`}`, end.signal),
    look(event, anchor = null) {
      state.open = { id: event.id, occurrence: event.occurrence };
      follow(event, anchor);
    },
    arrive(id, occurrence = null) {
      state.open = { id, occurrence };
      follow(undefined, null);
    },
    signal: () => [...listeners].forEach((work) => work()),
    async rights() {
      Object.assign(context, await api.get('/bootstrap', end.signal));
      [...rights].forEach((work) => work());
    },
    leave: () => end.abort(),
  };
  function follow(known: any, anchor: any): void {
    const wanted = state.open && idOf(state.open);
    if (wanted === (detail?.name ?? null)) return;
    const last = detail;
    detail = null;
    last?.close();
    if (state.open) detail = { name: wanted!, close: state.changes.detail(state.open.id, state.open.occurrence, { known, anchor }).close };
  }
  state.changes = openChanges({
    context, signal: end.signal, tz: () => tz, today: () => dayNumber(today), reload: () => void state.reloads++, hides: () => state.hides,
    show(effect: any) {
      const one: Shown = { effect, end: 'attesa' };
      state.shown.push(one);
      return { accept: () => void (one.end = 'accettato'), undo: () => void (one.end = 'tornato') };
    },
    visit: (day: number, minute?: number) => void state.visits.push([dayText(day), minute]),
    open: (id: string, occurrence: string | null) => state.arrive(id, occurrence),
    close() {
      state.open = null;
      detail = null;
    },
  });
  t.after(async () => {
    end.abort();
    (await load('dialogs')).closeDialogs('session');
    await pause();
    page.document.activeElement.blur();
    page.document.getElementById('messaggi')!.replaceChildren();
  });
  return state;
}

/** Il riquadro di un appuntamento nel calendario: ciò che si preme. */
export async function block(): Promise<any> {
  const { h } = await load('dom');
  const button = h('button', { type: 'button', id: 'riquadro-di-prova' }, 'Riquadro');
  page.document.querySelector('main')!.append(button);
  button.focus();
  return button;
}
/** L'ultimo effetto visto a schermo. */
export const last = (board: Board): Shown => board.shown.at(-1)!;
/** Il dettaglio aperto: accanto al riquadro, o in una finestra. */
export const detail = () => page.document.querySelector('.event-panel, .event-window');
export const form = () => page.document.querySelector('.event-editor');
/** Aspetta il modulo. */
export const opened = () => until('il modulo', form);
