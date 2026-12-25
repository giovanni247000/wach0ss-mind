import type { TestContext } from 'node:test';
import type { Client, Nass } from './help.ts';
import { page, pause, press, until, type Element } from './web-dom.ts';
import { byId, network, openWeb } from './web-real.ts';

// Il lettore in una pagina vera, con il server vero, e una scheda audio finta: ogni elemento `<audio>` chiede davvero il suo indirizzo e racconta che cosa succede, come farebbe un browser.
// I secondi del brano li fa passare la prova; le attese del lettore sono venti volte più brevi, così una rete che torna dopo dieci secondi si prova in mezzo.

export const load = (name: string) => import(new URL(`../admin/js/${name}.js`, import.meta.url).href) as Promise<any>;
const FASTER = 20;

export const offline = (): never => {
  throw new TypeError('rete');
};
export const refusing = (status: number, code: string, message: string, details = {}) => new Response(JSON.stringify({ error: { code, message, details } }), { status });

export class Card {
  readonly audios: Element[];
  /** Ciò che gli elementi hanno chiesto, per esempio `Faro.mp3 1`; la seconda parola è la forma. */
  readonly asked: string[] = [];
  /** I file che questo browser non sa leggere, se non convertiti: per ognuno il codice di `MediaError`. */
  readonly unreadable = new Map<string, number>();
  /** I file che si interrompono appena cominciano a suonare, ogni volta. */
  readonly fragile = new Set<string>();
  /** Quanto durano, in secondi; gli altri tre minuti. */
  readonly lengths = new Map<string, number>();
  /** Il browser non lascia partire niente senza un gesto. */
  isStrict = false;
  /** Il server non arriva: gli elementi restano ad aspettare. */
  isCut = false;
  /** Come Safari: un punto scelto prima di sapere quanto dura il brano si perde. */
  isForgetful = false;
  /** Come Safari quando la rete cade appena un brano comincia: dice di suonare, e resta fermo. */
  isStuck = false;
  /** Fino a che secondo è arrivato, se il resto non arriva più. */
  arrived: number | null = null;
  #dead = new Set<string>();
  #nass: Nass;

  constructor(audios: Element[], nass: Nass) {
    this.audios = audios;
    this.#nass = nass;
    // Chi suona lo racconta di continuo, anche se qui i secondi li fa passare la prova.
    setInterval(() => !this.isStuck && audios.filter((audio) => !audio.paused && audio.readyState > 2).forEach((audio) => audio.fire('timeupdate')), 100).unref();
    for (const audio of audios) {
      Object.defineProperty(audio, 'src', {
        get: () => audio.getAttribute('src') ?? '',
        set: (url: string) => {
          audio.setAttribute('src', url);
          void this.#fetch(audio, url);
        },
      });
      // Tutto arrivato, finché una prova non dice altro.
      Object.defineProperty(audio, 'buffered', { get: () => ({ length: 1, end: () => this.arrived ?? audio.duration }) });
      audio.play = async () => {
        if (this.isStrict) throw new DOMException('serve un gesto', 'NotAllowedError');
        if (!audio.src) throw new DOMException('niente da riprodurre', 'NotSupportedError');
        audio.paused = audio.ended = false;
        audio.fire('play');
        audio.fire(audio.readyState > 2 ? 'playing' : 'waiting');
      };
    }
  }

  nameOf(audio: Element | undefined): string {
    const id = /files\/(\w+)/.exec(audio?.src ?? '')?.[1];
    return id ? String(this.#nass.ctx.db.get('SELECT name FROM files WHERE id = ?', id)?.['name'] ?? 'eliminato') : '';
  }
  async #fetch(audio: Element, url: string): Promise<void> {
    // A prova finita il server si chiude prima della pagina, e un indirizzo chiesto poco fa può arrivare ancora.
    if (!this.#nass.ctx.db.raw.isOpen) return;
    const [name, form] = [this.nameOf(audio), new URLSearchParams(url.split('?')[1]).get('playable')];
    this.asked.push(`${name} ${form}`);
    if (this.isCut) return;
    const isThere = !this.#dead.has(url) && await this.#ask(url).catch(() => false);
    if (audio.src !== url) return;
    const code = !isThere ? 4 : form === 'aac' ? 0 : this.unreadable.get(name);
    if (code) return this.#fail(audio, code);
    audio.duration = this.lengths.get(name) ?? 180;
    audio.readyState = 4;
    if (this.isForgetful) audio.currentTime = 0;
    for (const type of ['loadedmetadata', 'durationchange', 'canplay']) audio.fire(type);
    if (audio.paused) return;
    audio.fire('playing');
    if (this.fragile.has(name)) this.#fail(audio, 2);
  }
  /** Alla stessa rete della pagina, guai compresi. */
  async #ask(url: string): Promise<boolean> {
    const options = { headers: { Range: 'bytes=0-1' } };
    const response = (await network.intercept?.('GET', url.replace('/api/v1', ''), options)) ?? await fetch(this.#nass.base + url, options);
    await response.body?.cancel();
    return response.ok;
  }
  #fail(audio: Element, code: number): void {
    audio.error = { code };
    audio.fire('error');
  }

  /** L'elemento da cui esce il suono, o ne uscirebbe se i dati ci fossero. */
  get on(): Element {
    const audio = this.audios.find((one) => !one.paused);
    if (!audio) throw new Error('non sta suonando niente');
    return audio;
  }
  /** Che cosa suona, e che cosa è pronto dopo. */
  get playing(): string {
    return this.nameOf(this.audios.find((audio) => !audio.paused));
  }
  get ready(): string {
    return this.nameOf(this.audios.find((audio) => audio.paused && audio.src));
  }
  /** È arrivato a questo secondo. */
  at(seconds: number): void {
    const { on } = this;
    on.currentTime = seconds;
    on.fire('timeupdate');
  }
  /** Finisce da sé. */
  finish(): void {
    const { on } = this;
    on.currentTime = on.duration;
    on.ended = on.paused = true;
    for (const type of ['timeupdate', 'pause', 'ended']) on.fire(type);
  }
  /** Come Safari quando il resto non arriva: il brano dura ciò che ha, ed è finito. */
  cut(seconds: number): void {
    const { on } = this;
    this.arrived = on.duration = on.currentTime = seconds;
    on.ended = on.paused = true;
    for (const type of ['durationchange', 'timeupdate', 'pause', 'ended']) on.fire(type);
  }
  /** Si interrompe a metà: 2 la rete, 3 dati che non si sanno leggere. */
  break(code: number): void {
    this.#fail(this.on, code);
  }
  /** Mancano i dati per andare avanti. */
  stall(): void {
    this.on.readyState = 2;
    this.on.fire('waiting');
  }
  /** Gli indirizzi dati finora non valgono più, come dopo un riavvio del server. */
  expire(): void {
    for (const { src } of this.audios) if (src) this.#dead.add(src);
  }
}

export interface PlayerDesk {
  player: any;
  card: Card;
  bar: Element;
  context: any;
  prefs: Map<string, unknown>;
  /** I brani che il server dà a questa persona, in ordine di nome. */
  tracks: (query?: string) => Promise<any[]>;
  /** Un elenco come lo danno le pagine: la prima pagina già letta, le altre da chiedere. */
  listing: (origin: string, limit?: number) => Promise<any>;
  /** Rilegge persone, classi e permessi. */
  rights: () => Promise<void>;
  /** La pagina se ne va: chi ascoltava esce. */
  leave: () => Promise<void>;
  /** Titolo e artista, o l'attesa. */
  said: () => string;
  /** I brani che seguono, com'è scritto nella coda aperta. */
  upcoming: () => string[];
}

const byName = (a: any, b: any) => (a.name < b.name ? -1 : 1);

export async function openPlayerDesk(t: TestContext, nass: Nass, person: Client, { keep = false }: { keep?: boolean } = {}): Promise<PlayerDesk> {
  if (!keep) for (const kept of page.archives.values()) kept.clear();
  await openWeb(t, nass, person, '#/profilo');
  const [{ api }, { openPlayer }, { h }] = await Promise.all([load('api'), load('player'), load('dom')]);
  const slow = globalThis.setTimeout;
  Object.assign(globalThis, { setTimeout: (work: (...args: any[]) => void, ms = 0, ...args: unknown[]) => slow(work, ms / FASTER, ...args) });
  const end = new AbortController();
  const rights = new Set<() => void>();
  const prefs = new Map<string, unknown>();
  const context = {
    ...(await api.get('/bootstrap')), signal: end.signal,
    prefs: { get: (name: string, other: unknown) => prefs.get(name) ?? other, set: (name: string, value: unknown) => void prefs.set(name, value) },
    onrights: (work: () => void) => void rights.add(work),
  };
  const bar: Element = h('section', { class: 'player', hidden: true });
  page.document.querySelector('.shell')!.append(bar);
  const player = openPlayer(context, bar);
  context.player = player;
  const read = async (path: string, signal: AbortSignal = end.signal) => (await api.get(path, signal)) as { items: any[]; next_cursor: string | null };
  const desk: PlayerDesk = {
    player, bar, context, prefs, card: new Card(bar.all('audio'), nass),
    tracks: async (query = '') => (await read(`/music/tracks?limit=200${query}`)).items.sort(byName),
    async listing(origin, limit = 200) {
      const first = await read(`/music/tracks?limit=${limit}`);
      async function* pages(query: string, cursor: string | null, signal: AbortSignal) {
        for (let next = cursor; next !== null;) {
          const { items, next_cursor: after } = await read(`/music/tracks?limit=${limit}${query}${next && `&cursor=${encodeURIComponent(next)}`}`, signal);
          yield items;
          next = after;
        }
      }
      const { next_cursor: cursor } = first;
      return {
        origin, tracks: first.items, order: (tracks: any[]) => tracks.toSorted(byName),
        ...(cursor ? { more: (signal: AbortSignal) => pages('', cursor, signal), random: (signal: AbortSignal) => pages('&sort=random', '', signal) } : {}),
      };
    },
    async rights() {
      // Come fa la pagina: `me` resta lo stesso oggetto.
      const { me, users, classes } = await api.get('/bootstrap');
      Object.assign(context.me, me);
      Object.assign(context, { users, classes });
      [...rights].forEach((work) => work());
      await pause(1);
    },
    async leave() {
      end.abort();
      await pause(1);
    },
    said: () => [bar.querySelector('.player-title')!.textContent, bar.querySelector('.player-about')!.textContent].filter(Boolean).join(' · '),
    upcoming: () => bar.all('.queue .queue-name').map((name) => name.textContent),
  };
  t.after(async () => {
    await desk.leave();
    bar.remove();
    globalThis.setTimeout = slow;
    page.resize(false);
    page.document.activeElement.blur();
    byId('messaggi').replaceChildren();
  });
  await pause(5);
  return desk;
}

/** Preme un comando della barra, o del lettore grande, e aspetta che si aggiorni. */
export async function tap(label: string, within?: Element): Promise<void> {
  press(label, within);
  await pause(1);
}
/** Aspetta che si senta questo brano. */
export const hears = (desk: PlayerDesk, name: string) => until(`suona ${name}`, () => desk.card.playing === name && desk.card.on.readyState === 4);
/** Aspetta che ci sia pronto questo dopo quello in corso; vuoto: niente. */
export const readies = (desk: PlayerDesk, name: string) => until(`pronto ${name || 'niente'}`, () => desk.card.ready === name);
