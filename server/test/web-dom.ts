// Un browser in miniatura: quanto basta per far girare il pannello in Node e usarlo come farebbe una persona, senza librerie.
// Non disegna nulla e non interpreta HTML: il pannello costruisce ogni elemento da sé, e qui non esiste un `innerHTML` da usare per sbaglio.

import assert from 'node:assert/strict';

type Listener = { type: string; work: (event: any) => void; once: boolean; capture: boolean };

/** Gli eventi che in un browser non risalgono a chi contiene l'elemento. */
const STILL = new Set(['focus', 'blur', 'load', 'error', 'toggle', 'close', 'cancel', 'scroll', 'mouseenter', 'mouseleave', 'pointerenter', 'pointerleave', 'play', 'playing', 'pause', 'ended', 'timeupdate', 'waiting', 'canplay',
  'loadedmetadata', 'durationchange', 'volumechange']);

class Target {
  listeners: Listener[] = [];
  parent: Element | null = null;

  addEventListener(type: string, work: (event: any) => void, options: { signal?: AbortSignal; once?: boolean; capture?: boolean } = {}): void {
    if (options.signal?.aborted || this.listeners.some((l) => l.type === type && l.work === work)) return;
    this.listeners.push({ type, work, once: options.once ?? false, capture: options.capture ?? false });
    options.signal?.addEventListener('abort', () => this.removeEventListener(type, work), { once: true });
  }
  removeEventListener(type: string, work: (event: any) => void): void {
    this.listeners = this.listeners.filter((l) => l.type !== type || l.work !== work);
  }
  /** Manda un evento e lo fa risalire fino al documento. Rende falso se qualcuno ha annullato l'azione normale. */
  fire(type: string, props: Record<string, unknown> = {}): boolean {
    let stopped = false;
    let halted = false;
    const event: any = {
      type, target: this, currentTarget: this, defaultPrevented: false, button: 0, key: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
      preventDefault: () => { event.defaultPrevented = true; }, stopPropagation: () => { stopped = true; }, stopImmediatePropagation: () => { stopped = halted = true; }, ...props,
    };
    const path: Target[] = [this];
    if (this instanceof Element) {
      for (let node = this.parent; node; node = node.parent) path.push(node);
      if (this.isConnected) path.push(document_, window_);
    }
    const rising = STILL.has(type) || props['bubbles'] === false ? [this] : path;
    // Prima chi ascolta in cattura, da fuori verso dentro, anche ciò che non risale; poi gli altri, da dentro verso fuori.
    for (const [node, capture] of [...path.toReversed().map((node) => [node, true] as const), ...rising.map((node) => [node, false] as const)]) {
      for (const listener of [...node.listeners]) {
        if (halted || listener.type !== type || listener.capture !== capture || !node.listeners.includes(listener)) continue;
        if (listener.once) node.removeEventListener(type, listener.work);
        event.currentTarget = node;
        listener.work(event);
      }
      if (stopped) break;
    }
    return !event.defaultPrevented;
  }
  /** Un evento fatto dalla pagina, per esempio `new PointerEvent('pointermove', { clientY })`: se non lo si dice, non risale. */
  dispatchEvent({ type, ...props }: { type: string }): boolean {
    return this.fire(type, { bubbles: false, ...props });
  }
}

class Text {
  parent: Element | null = null;
  data: string;
  constructor(data: string) {
    this.data = data;
  }
  get textContent(): string {
    return this.data;
  }
  remove(): void {
    detach(this);
  }
}
type Node = Element | Text;

function detach(node: Node): void {
  if (!node.parent) return;
  // Chi lascia la pagina perde il fuoco, anche se un istante dopo ci torna da un'altra parte.
  if (document_.active && node instanceof Element && node.contains(document_.active)) document_.active = null;
  node.parent.childNodes = node.parent.childNodes.filter((child) => child !== node);
  node.parent = null;
}

/** `tag`, `#id`, `.classe`, `[attributo]`, `[attributo=valore]`, `:checked`, `:focus-visible`, `:not(…)`, anche insieme, uno dentro l'altro (spazio o `>`) e separati da virgole. */
function matches(element: Element, selector: string): boolean {
  if (selector === '*') return true;
  return selector.split(/,(?![^(]*\))/).some((part) => {
    const steps = part.trim().replace(/\s*>\s*/g, ' > ').split(/\s+(?![^(]*\))/);
    const from = (node: Element | null, at: number): boolean => {
      if (!node || !compound(node, steps[at]!, selector)) return false;
      if (at === 0) return true;
      if (steps[at - 1] === '>') return from(node.parent, at - 2);
      for (let above = node.parent; above; above = above.parent) if (from(above, at - 1)) return true;
      return false;
    };
    return from(element, steps.length - 1);
  });
}
function compound(element: Element, part: string, selector: string): boolean {
  const pieces = part.match(/:not\([^)]+\)|[#.:]?[\w-]+|\[[^\]]+\]|\*/g);
  if (!pieces || pieces.join('') !== part) throw new Error(`selettore non previsto: ${selector}`);
  return pieces.every((piece) => {
    if (piece === '*') return true;
    if (piece.startsWith(':not(')) return !piece.slice(5, -1).split(',').some((other) => compound(element, other.trim(), selector));
    if (piece === ':checked') return element.checked;
    if (piece === ':popover-open') return element.shownPopover;
    // Qui il fuoco lo sposta la tastiera, o il codice: si vede sempre.
    if (piece === ':focus-visible') return document_.activeElement === element;
    if (piece.startsWith(':')) throw new Error(`selettore non previsto: ${selector}`);
    if (piece.startsWith('#')) return element.id === piece.slice(1);
    if (piece.startsWith('.')) return element.className.split(/\s+/).includes(piece.slice(1));
    if (!piece.startsWith('[')) return element.tagName === piece.toUpperCase();
    const [name, value] = piece.slice(1, -1).split('=');
    if (name === 'hidden') return element.hidden;
    return element.getAttribute(name!) !== null && (value === undefined || element.getAttribute(name!) === value.replaceAll(/["']/g, ''));
  });
}

const REFLECTED = ['id', 'title', 'type', 'name', 'src', 'href', 'role'] as const;

export class Element extends Target {
  tagName: string;
  childNodes: Node[] = [];
  attributes = new Map<string, string>();
  dataset: Record<string, string>;
  style: { values: Record<string, string>; setProperty: (name: string, value: string) => void };
  hidden = false;
  disabled = false;
  readOnly = false;
  tabIndex = -1;
  scrollLeft = 0;
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  clientWidth = 0;
  offsetHeight = 0;
  offsetWidth = 0;
  open = false;
  /** Chi aveva il fuoco quando si è aperta questa finestra: chiudendola lo riprende, se c'è ancora. */
  opener: Element | null = null;
  /** Un riquadro a comparsa (`popover`) aperto. */
  shownPopover = false;
  // Audio e video: nessun suono, ma lo stato è quello di un lettore vero. Il resto (tempo, fine, errore) lo dice la prova.
  paused = true;
  ended = false;
  currentTime = 0;
  duration = Number.NaN;
  volume = 1;
  muted = false;
  playbackRate = 1;
  defaultPlaybackRate = 1;
  seeking = false;
  /** Da 0, vuoto, a 4: ci sono dati per andare avanti. */
  readyState = 0;
  error: { code: number } | null = null;
  selectionStart: number | null = null;
  selectionEnd: number | null = null;
  #value = '';
  #checked = false;
  declare id: string;
  declare title: string;
  declare type: string;
  declare name: string;
  declare src: string;
  declare href: string;

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
    this.style = { values: {}, setProperty: (name, value) => { this.style.values[name] = value; } };
    this.dataset = new Proxy({}, {
      get: (_, key) => this.getAttribute(`data-${String(key)}`) ?? undefined,
      set: (_, key, value) => (this.setAttribute(`data-${String(key)}`, String(value)), true),
      deleteProperty: (_, key) => (this.removeAttribute(`data-${String(key)}`), true),
    });
  }

  setAttribute(name: string, value: string): void {
    if (name === 'style' || name.startsWith('on')) throw new Error(`la CSP del pannello vieta l'attributo ${name}`);
    this.attributes.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  toggleAttribute(name: string, on = !this.hasAttribute(name)): boolean {
    if (on) this.setAttribute(name, '');
    else this.removeAttribute(name);
    return on;
  }
  get className(): string {
    return this.getAttribute('class') ?? '';
  }
  set className(names: string) {
    this.setAttribute('class', names);
  }
  get classList() {
    const names = () => this.className.split(/\s+/).filter(Boolean);
    return {
      add: (name: string) => { this.className = [...new Set([...names(), name])].join(' '); },
      remove: (name: string) => { this.className = names().filter((n) => n !== name).join(' '); },
      contains: (name: string) => names().includes(name),
      toggle: (name: string, on = !names().includes(name)) => {
        this.className = [...names().filter((n) => n !== name), ...(on ? [name] : [])].join(' ');
        return on;
      },
    };
  }

  get children(): Element[] {
    return this.childNodes.filter((node) => node instanceof Element);
  }
  get childElementCount(): number {
    return this.children.length;
  }
  get firstElementChild(): Element | null {
    return this.children[0] ?? null;
  }
  get lastElementChild(): Element | null {
    return this.children.at(-1) ?? null;
  }
  get parentElement(): Element | null {
    return this.parent;
  }
  get isConnected(): boolean {
    let node: Element = this;
    while (node.parent) node = node.parent;
    return node === document_.body;
  }
  contains(other: Node | null): boolean {
    for (let node = other; node; node = node.parent) if (node === this) return true;
    return false;
  }
  #sibling(step: number): Element | null {
    const all = this.parent?.children ?? [];
    return all[all.indexOf(this) + step] ?? null;
  }
  get previousElementSibling() {
    return this.#sibling(-1);
  }
  get nextElementSibling() {
    return this.#sibling(1);
  }

  #insert(at: number, nodes: (Node | string)[]): void {
    for (const item of nodes) {
      const node = typeof item === 'string' ? new Text(item) : item;
      if (!(node instanceof Element) && !(node instanceof Text)) throw new Error(`non è un elemento: ${String(item)}`);
      if (node instanceof Element && node.contains(this)) throw new Error('un elemento non può contenere sé stesso');
      const before = this.childNodes.slice(0, at).filter((child) => child !== node);
      detach(node);
      this.childNodes = [...before, node, ...this.childNodes.filter((child) => !before.includes(child))];
      node.parent = this;
      at = before.length + 1;
    }
  }
  append(...nodes: (Node | string)[]): void {
    this.#insert(this.childNodes.length, nodes);
  }
  prepend(...nodes: (Node | string)[]): void {
    this.#insert(0, nodes);
  }
  insertBefore(node: Node, before: Node | null): void {
    this.#insert(before ? this.childNodes.indexOf(before) : this.childNodes.length, [node]);
  }
  replaceWith(...nodes: (Node | string)[]): void {
    this.before(...nodes);
    detach(this);
  }
  replaceChildren(...nodes: (Node | string)[]): void {
    for (const child of [...this.childNodes]) detach(child);
    this.append(...nodes);
  }
  after(...nodes: (Node | string)[]): void {
    this.parent!.#insert(this.parent!.childNodes.indexOf(this) + 1, nodes);
  }
  before(...nodes: (Node | string)[]): void {
    this.parent!.#insert(this.parent!.childNodes.indexOf(this), nodes);
  }
  remove(): void {
    detach(this);
  }

  get textContent(): string {
    return this.childNodes.map((node) => node.textContent).join('');
  }
  set textContent(text: string) {
    this.replaceChildren(...(text ? [text] : []));
  }
  get text(): string {
    return this.textContent;
  }

  /** Tutti i discendenti che corrispondono. */
  all(selector: string): Element[] {
    return this.children.flatMap((child) => [...(matches(child, selector) ? [child] : []), ...child.all(selector)]);
  }
  querySelector(selector: string): Element | null {
    return this.all(selector)[0] ?? null;
  }
  querySelectorAll(selector: string): Element[] {
    return this.all(selector);
  }
  matches(selector: string): boolean {
    return matches(this, selector);
  }
  closest(selector: string): Element | null {
    let node: Element | null = this;
    while (node && !matches(node, selector)) node = node.parent;
    return node;
  }

  get options(): Element[] {
    return this.all('option');
  }
  get value(): string {
    if (this.tagName === 'SELECT') return this.options.some((o) => o.getAttribute('value') === this.#value) ? this.#value : '';
    if (this.type === 'radio' || this.tagName === 'OPTION') return this.getAttribute('value') ?? this.#value;
    return this.#value;
  }
  set value(value: string) {
    if (this.type === 'radio' || this.tagName === 'OPTION') this.setAttribute('value', value);
    this.#value = String(value);
    this.selectionStart = this.selectionEnd = this.#value.length;
  }
  get checked(): boolean {
    return this.#checked;
  }
  set checked(on: boolean) {
    if (on && this.type === 'radio') for (const other of this.#root().all('input')) if (other !== this && other.type === 'radio' && other.name === this.name) other.#checked = false;
    this.#checked = on;
  }
  #root(): Element {
    let node: Element = this;
    while (node.parent && node.tagName !== 'FORM') node = node.parent;
    return node;
  }
  setRangeText(text: string, start: number, end: number): void {
    const value = this.#value;
    this.value = value.slice(0, start) + text + value.slice(end);
    this.selectionStart = this.selectionEnd = start + text.length;
  }
  select(): void {
    [this.selectionStart, this.selectionEnd] = [0, this.#value.length];
  }

  /** Nascosto, o un riquadro a comparsa che nessuno ha aperto. */
  get away(): boolean {
    return this.hidden || (this.hasAttribute('popover') && !this.shownPopover);
  }
  /** Vero se si vede: né lui né chi lo contiene è nascosto. */
  get visible(): boolean {
    for (let node: Element | null = this; node; node = node.parent) if (node.away) return false;
    return this.isConnected;
  }
  /** `options` resta scritto in `page.focus`: Safari, dopo un clic, da sé non mostra dove si è, e chi si muove con i tasti deve chiederglielo. */
  focus(options: { focusVisible?: boolean } = {}): void {
    page.focus = options;
    const before = document_.activeElement;
    if (!this.visible || this.disabled || before === this) return;
    document_.active = this;
    before.fire('blur', { relatedTarget: this });
    before.fire('focusout', { relatedTarget: this });
    this.fire('focus');
    this.fire('focusin', { relatedTarget: before });
  }
  blur(): void {
    if (document_.active !== this) return;
    document_.active = null;
    this.fire('blur');
    this.fire('focusout', { relatedTarget: null });
  }
  click(): void {
    if (this.disabled) return;
    if (!this.fire('click')) return;
    if (this.tagName === 'A' && this.getAttribute('href')?.startsWith('#')) location_.hash = this.getAttribute('href')!;
    if (this.tagName === 'BUTTON' && this.type !== 'button') this.closest('form')?.fire('submit');
  }
  showModal(): void {
    if (!this.isConnected) throw new Error('finestra non collegata alla pagina');
    this.open = true;
    this.opener = document_.activeElement;
    (this.all('[autofocus]')[0] ?? this.all('button, input, select, a')[0])?.focus();
  }
  close(): void {
    if (!this.open) return;
    this.open = false;
    if (this.opener?.isConnected && this.opener !== document_.body) this.opener.focus();
    setTimeout(() => this.fire('close'));
  }
  showPopover(): void {
    if (!this.isConnected || !this.hasAttribute('popover')) throw new Error('il riquadro a comparsa non è nella pagina, o non è dichiarato tale');
    if (this.shownPopover) return;
    // Di quelli `auto` ne resta aperto uno solo.
    if (this.getAttribute('popover') !== 'manual') for (const other of document_.body.all('[popover]')) if (other !== this && !other.contains(this) && other.getAttribute('popover') !== 'manual') other.hidePopover();
    this.shownPopover = true;
    setTimeout(() => this.fire('toggle', { newState: 'open', oldState: 'closed' }));
  }
  hidePopover(): void {
    if (!this.shownPopover) return;
    this.shownPopover = false;
    setTimeout(() => this.fire('toggle', { newState: 'closed', oldState: 'open' }));
  }
  togglePopover(): void {
    if (this.shownPopover) this.hidePopover();
    else this.showPopover();
  }

  async play(): Promise<void> {
    if (!this.src) throw new Error('niente da riprodurre');
    this.paused = false;
    this.ended = false;
    this.readyState = 4;
    this.fire('play');
    this.fire('playing');
  }
  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.fire('pause');
  }
  load(): void {
    this.paused = true;
    this.ended = false;
    this.readyState = 0;
    this.duration = Number.NaN;
    this.currentTime = 0;
    this.error = null;
  }
  canPlayType(): string {
    return 'maybe';
  }

  setPointerCapture(): void {}
  releasePointerCapture(): void {}
  hasPointerCapture(): boolean {
    return false;
  }
  scrollIntoView(): void {}
  scrollTo(options: { top?: number; left?: number } = {}): void {
    if (options.top !== undefined) this.scrollTop = options.top;
    if (options.left !== undefined) this.scrollLeft = options.left;
  }
  getBoundingClientRect() {
    const index = this.parent?.children.indexOf(this) ?? 0;
    return { x: 0, y: index * 50, top: index * 50, left: 0, bottom: index * 50 + 50, right: 300, width: 300, height: 50 };
  }
  /** Nessuno, se non si vede. */
  getClientRects() {
    return this.visible ? [this.getBoundingClientRect()] : [];
  }
}
for (const name of REFLECTED) {
  Object.defineProperty(Element.prototype, name, {
    get(this: Element) { return this.getAttribute(name) ?? ''; },
    set(this: Element, value: string) { this.setAttribute(name, value); },
  });
}

class Document extends Target {
  head = new Element('head');
  body = new Element('body');
  hidden = false;
  constructor() {
    super();
    this.head.append(new Element('title'));
  }
  get title(): string {
    return this.head.children[0]!.textContent.trim().replace(/\s+/g, ' ');
  }
  set title(text: string) {
    this.head.children[0]!.textContent = text;
    Mutations.tell(this.head.children[0]!);
  }
  /** La pagina intera: è lei che scorre quando non lo fa una sua parte. */
  get documentElement(): Element {
    return this.body;
  }
  active: Element | null = null;
  get activeElement(): Element {
    return this.active?.isConnected ? this.active : this.body;
  }
  createElement(tag: string): Element {
    return new Element(tag);
  }
  createElementNS(_: string, tag: string): Element {
    return new Element(tag);
  }
  createDocumentFragment(): never {
    throw new Error('non serve: `replaceChildren` e `append` prendono più elementi');
  }
  /** Ciò che sta sotto il puntatore lo decide la prova. */
  elementFromPoint(): Element | null {
    return null;
  }
  getElementById(id: string): Element | null {
    return this.body.all('[id]').find((element) => element.id === id) ?? null;
  }
  querySelector(selector: string): Element | null {
    return this.body.querySelector(selector);
  }
  querySelectorAll(selector: string): Element[] {
    return this.body.all(selector);
  }
  execCommand(): boolean {
    return true;
  }
}
const document_: Document = new Document();

const window_ = new Target();
/** Lo schermo: `narrow` è un telefono. Cambiandolo si avvisa chi ascolta. */
const screen_ = new Target();
const location_ = {
  value: '',
  origin: 'http://nass.prova',
  get hash(): string {
    return this.value;
  },
  set hash(hash: string) {
    const next = hash.startsWith('#') ? hash : `#${hash}`;
    if (next === this.value) return;
    const before = this.value;
    history_.leave();
    this.value = next;
    setTimeout(() => {
      window_.fire('popstate');
      arrive(before);
    });
  },
};
/** Si è cambiato indirizzo: l'evento dice da dove si viene. */
const arrive = (before: string): boolean => window_.fire('hashchange', { oldURL: `${location_.origin}/${before}`, newURL: `${location_.origin}/${location_.value}` });

/** Gli indirizzi per cui si è passati, ognuno con ciò che la pagina vi ha lasciato scritto (`state`). */
const history_ = {
  past: [] as { hash: string; state: unknown }[],
  future: [] as { hash: string; state: unknown }[],
  state: null as any,
  scrollRestoration: 'auto',
  get length(): number {
    return this.past.length + 1 + this.future.length;
  },
  /** Un passo avanti verso un indirizzo nuovo: quello di adesso resta alle spalle. */
  leave(): void {
    this.past.push({ hash: location_.value, state: this.state });
    this.future = [];
    this.state = null;
  },
  replaceState(state: unknown, _: string, hash: string = location_.value): void {
    this.state = state;
    location_.value = hash;
  },
  pushState(state: unknown, _: string, hash: string = location_.value): void {
    this.leave();
    this.replaceState(state, _, hash);
  },
  back(): void {
    this.go(-1);
  },
  forward(): void {
    this.go(1);
  },
  /** Come nel browser, l'indirizzo cambia un momento dopo; se i passi sono più di quelli che ci sono non succede niente. */
  go(steps: number): void {
    const [from, to] = steps < 0 ? [this.past, this.future] : [this.future, this.past];
    if (!steps || from.length < Math.abs(steps)) return;
    const before = location_.value;
    let here = { hash: before, state: this.state };
    for (let i = 0; i < Math.abs(steps); i++) {
      to.push(here);
      here = from.pop()!;
    }
    setTimeout(() => {
      location_.value = here.hash;
      this.state = here.state;
      window_.fire('popstate', { state: here.state });
      if (here.hash !== before) arrive(before);
    });
  },
};

export const page = {
  document: document_,
  window: window_,
  location: location_,
  history: history_,
  /** Ciò che è stato copiato negli appunti. */
  copied: [] as string[],
  /** La memoria di questa scheda. */
  storage: new Map<string, string>(),
  /** Quella del browser, che resta. */
  lasting: new Map<string, string>(),
  isNarrow: false,
  /** Come si è chiesto di dare il fuoco l'ultima volta. */
  focus: {} as { focusVisible?: boolean },
  /** Passa da uno schermo largo a uno stretto, o viceversa. */
  resize(isNarrow: boolean): void {
    page.isNarrow = isNarrow;
    screen_.fire('change', { matches: isNarrow });
  },
  /** I comandi arrivati dal sistema: tasti multimediali, schermata di blocco. */
  media: new Map<string, (details: any) => void>(),
  /** La memoria grande del browser (`indexedDB`): per ogni archivio, ciò che c'è sotto ogni chiave. */
  archives: new Map<string, Map<string, unknown>>(),
};

const store = (map: Map<string, string>) => ({
  getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value), removeItem: (key: string) => void map.delete(key),
});

/** Avvisa subito che l'elemento si vede: qui non c'è nulla da scorrere. */
class Observer {
  #work: (entries: any[], observer: any) => void;
  #watched = new Set<Element>();
  constructor(work: (entries: any[], observer: any) => void) {
    this.#work = work;
  }
  observe(target: Element): void {
    this.#watched.add(target);
    setTimeout(() => {
      if (this.#watched.has(target)) this.#work([{ target, isIntersecting: target.visible, contentRect: target.getBoundingClientRect() }], this);
    });
  }
  unobserve(target: Element): void {
    this.#watched.delete(target);
  }
  disconnect(): void {
    this.#watched.clear();
  }
}

/** Avvisa quando cambia il titolo della scheda: è la sola cosa che qualcuno osserva. */
class Mutations {
  static #all = new Set<Mutations>();
  #work: () => void;
  #target: Element | null = null;
  constructor(work: () => void) {
    this.#work = work;
  }
  static tell(target: Element): void {
    for (const observer of Mutations.#all) queueMicrotask(() => observer.#target === target && observer.#work());
  }
  observe(target: Element): void {
    this.#target = target;
    Mutations.#all.add(this);
  }
  disconnect(): void {
    this.#target = null;
    Mutations.#all.delete(this);
  }
}

/** Quanto serve di `indexedDB`: archivi con le chiavi scelte da chi scrive. Le risposte arrivano dopo, e una transazione lasciata senza domande si chiude: usarla più tardi è un errore, come nel browser. */
const databases = {
  open() {
    const request: any = { result: null };
    request.result = {
      createObjectStore: (name: string) => void page.archives.set(name, new Map()),
      transaction: (name: string) => {
        let waiting = 0;
        let isOver = false;
        const rest = () => void timer(() => { isOver ||= waiting === 0; });
        const ask = (work: (kept: Map<string, unknown>) => unknown) => {
          if (isOver) throw new DOMException('la transazione è già finita', 'TransactionInactiveError');
          const answer: any = { result: undefined };
          waiting++;
          timer(() => {
            answer.result = structuredClone(work(page.archives.get(name)!));
            answer.onsuccess?.();
            waiting--;
            rest();
          });
          return answer;
        };
        rest();
        return { objectStore: () => ({
          get: (key: string) => ask((kept) => kept.get(key)), delete: (key: string) => ask((kept) => void kept.delete(key)),
          put: (value: unknown, key: string) => { const own = structuredClone(value); return ask((kept) => void kept.set(key, own)); },
        }) };
      },
    };
    timer(() => {
      if (!page.archives.size) request.onupgradeneeded?.();
      request.onsuccess?.();
    });
    return request;
  },
};

/** Mette il browser finto al posto delle variabili globali che il pannello si aspetta. */
export function installBrowser(fetch: (path: string, options: RequestInit) => Promise<Response>): void {
  const globals: Record<string, unknown> = {
    document: document_, location: location_, fetch, HTMLElement: Element, HTMLSelectElement: Element, scrollTo: () => {}, innerWidth: 1440, innerHeight: 900, devicePixelRatio: 1,
    // Chi chiede uno schermo largo almeno tanto riceve la risposta contraria.
    matchMedia: (query: string) => ({ get matches() { return query.includes('min-width') ? !page.isNarrow : page.isNarrow; }, addEventListener: screen_.addEventListener.bind(screen_), removeEventListener: screen_.removeEventListener.bind(screen_) }),
    IntersectionObserver: Observer, ResizeObserver: Observer, MutationObserver: Mutations,
    requestAnimationFrame: (work: (at: number) => void) => timer(() => work(performance.now()), 0).unref(), cancelAnimationFrame: (id: NodeJS.Timeout) => clearTimeout(id),
    MediaMetadata: class { constructor(values: object) { Object.assign(this, values); } },
    PointerEvent: class { constructor(type: string, values: object) { Object.assign(this, values, { type }); } },
    setTimeout: (work: (...args: any[]) => void, ms?: number, ...args: unknown[]) => timer(work, ms, ...args).unref(),
    addEventListener: window_.addEventListener.bind(window_), removeEventListener: window_.removeEventListener.bind(window_),
    window: Object.assign(window_, { scrollTo: () => {} }), scrollY: 0,
    history: history_,
    navigator: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15', clipboard: { writeText: async (text: string) => void page.copied.push(text) },
      mediaSession: { metadata: null, playbackState: 'none', setPositionState: () => {}, setActionHandler: (name: string, work: ((details: any) => void) | null) => void (work ? page.media.set(name, work) : page.media.delete(name)) } },
    sessionStorage: store(page.storage), localStorage: store(page.lasting), indexedDB: databases,
  };
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  for (const id of ['app', 'messaggi']) {
    const element = new Element('div');
    element.id = id;
    document_.body.append(element);
  }
}

// Il pannello lascia timer in giro (messaggi, riconnessioni): non devono tenere in vita il processo dopo l'ultima prova.
const timer = globalThis.setTimeout;
export const pause = (ms = 10): Promise<void> => new Promise((resolve) => void timer(resolve, ms));

/** Aspetta che una condizione diventi vera, senza attese a tempo fisso. */
export async function until<T>(what: string, check: () => T | null | undefined | false): Promise<T> {
  for (let i = 0; i < 600; i++) {
    const result = check();
    if (result) return result;
    await pause(5);
  }
  throw new Error(`non è mai successo: ${what}\n--- pagina ---\n${read(document_.body)}`);
}

/** Ciò che si legge a schermo, una riga per blocco: i pezzi nascosti non ci sono. */
export function read(element: Element = document_.body): string {
  if (element.away) return '';
  const inline = new Set(['A', 'SPAN', 'BDI', 'CODE', 'STRONG', 'BUTTON', 'LABEL', 'TIME', 'TH', 'TD']);
  const text = element.childNodes.map((node) => (node instanceof Element ? read(node) : node.textContent)).join('');
  if (['SPAN', 'BUTTON', 'TIME', 'TH', 'TD'].includes(element.tagName) && !element.className.includes('hidden')) return `${text} `;
  if (element.tagName === 'SELECT') return `[${element.options.find((o) => o.getAttribute('value') === element.value)?.textContent ?? ''}]`;
  if (element.tagName === 'INPUT') return element.type === 'radio' || element.type === 'checkbox' ? (element.checked ? '(x) ' : '( ) ') : `[${element.value}]`;
  if (element.tagName === 'TEXTAREA') return `[${element.value}]\n`;
  return inline.has(element.tagName) ? text : `${text}\n`.replace(/ *\n[ \n]*/g, '\n').replace(/ {2,}/g, ' ');
}

/** Ciò che un lettore di schermo direbbe del contenuto: senza gli ornamenti. */
const spoken = (element: Element): string => element.childNodes.map((node) => (!(node instanceof Element) ? node.textContent : node.getAttribute('aria-hidden') === 'true' || node.away ? '' : spoken(node))).join('');

/** Un comando dal suo testo o dalla sua etichetta, tra quelli che si vedono. */
export function control(text: string, within: Element = document_.body): Element {
  const wanted = (element: Element) => [element.textContent, spoken(element), element.getAttribute('aria-label'), element.title].some((t) => t?.trim() === text);
  const found = within.all('button, a, input, select').filter((element) => element.visible && wanted(element));
  if (found.length === 1) return found[0]!;
  const label = within.all('label').filter((element) => element.visible && element.textContent.trim().startsWith(text));
  if (!found.length && label.length === 1) {
    const target = label[0]!.getAttribute('for');
    const input = target ? document_.getElementById(target) : label[0]!.querySelector('input');
    if (input) return input;
  }
  throw new Error(`"${text}": trovati ${found.length} comandi e ${label.length} etichette\n--- pagina ---\n${read(within)}`);
}

export function press(text: string, within?: Element): void {
  control(text, within).click();
}
/** Scrive in un campo, o sceglie una voce di un menu dal suo testo, o seleziona un'opzione. */
export function fill(label: string, value: string | boolean = true, within?: Element): void {
  set(control(label, within), value);
}
export function set(input: Element, value: string | boolean): void {
  input.focus();
  if (input.type === 'radio' || input.type === 'checkbox') input.checked = value === true;
  else if (input.tagName === 'SELECT') {
    const option = input.options.find((o) => o.textContent === value);
    if (!option) throw new Error(`"${String(value)}" non è tra le voci: ${input.options.map((o) => o.textContent).join(', ')}`);
    input.value = option.getAttribute('value')!;
  } else input.value = String(value);
  input.fire('input');
  input.fire('change');
}
export const key = (name: string, more: Record<string, unknown> = {}): boolean => document_.activeElement.fire('keydown', { key: name, ...more });
/** La finestra aperta in questo momento. */
export const dialog = (): Element | null => document_.body.all('dialog').at(-1) ?? null;

/** Ciò che deve valere in ogni pagina: identificativi unici, comandi con un nome, spiegazioni collegate, titoli in ordine. */
export function check(): void {
  const all = document_.body.all('*');
  const ids = all.map((element) => element.id).filter(Boolean);
  assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), [], 'identificativi ripetuti');
  for (const element of all) {
    const about = `<${element.tagName}> ${element.id} ${element.textContent}`;
    for (const name of ['for', 'aria-describedby', 'aria-labelledby']) for (const id of element.getAttribute(name)?.split(' ') ?? []) assert.ok(ids.includes(id), `${name}=${id} non porta a nulla: ${about}`);
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(element.tagName)) {
      assert.ok(element.getAttribute('aria-label') || element.closest('label')?.textContent || all.some((label) => label.tagName === 'LABEL' && label.getAttribute('for') === element.id), `campo senza etichetta: ${about}`);
    }
    if (['BUTTON', 'A'].includes(element.tagName)) {
      assert.ok(element.textContent.trim() || element.getAttribute('aria-label'), `comando senza nome: ${about}`);
      assert.equal(element.all('button, a, input, select').length, 0, `comando dentro un comando: ${about}`);
    }
    if (element.tagName === 'BUTTON' && !element.closest('form')) assert.equal(element.type, 'button', about);
  }
  // Il riquadro accanto al menu ha titoli suoi, prima di quello della pagina.
  const levels = all.filter((element) => /^H[1-3]$/.test(element.tagName) && element.visible && !element.closest('.pane')).map((element) => Number(element.tagName[1]));
  assert.equal(levels.filter((level) => level === 1).length, 1, 'un solo titolo di pagina');
  assert.ok(levels.every((level, i) => i === 0 ? level === 1 : level - levels[i - 1]! <= 1), `titoli saltati: ${levels.join(' ')}`);
}
