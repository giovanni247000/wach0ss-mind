// Un browser in miniatura: quanto basta per far girare il pannello in Node e usarlo come farebbe una persona, senza librerie.
// Non disegna nulla e non interpreta HTML: il pannello costruisce ogni elemento da sé, e qui non esiste un `innerHTML` da usare per sbaglio.

type Listener = { type: string; work: (event: any) => void; once: boolean };

class Target {
  listeners: Listener[] = [];
  parent: Element | null = null;

  addEventListener(type: string, work: (event: any) => void, options: { signal?: AbortSignal; once?: boolean } = {}): void {
    if (options.signal?.aborted || this.listeners.some((l) => l.type === type && l.work === work)) return;
    this.listeners.push({ type, work, once: options.once ?? false });
    options.signal?.addEventListener('abort', () => this.removeEventListener(type, work), { once: true });
  }
  removeEventListener(type: string, work: (event: any) => void): void {
    this.listeners = this.listeners.filter((l) => l.type !== type || l.work !== work);
  }
  /** Manda un evento e lo fa risalire fino al documento. Rende falso se qualcuno ha annullato l'azione normale. */
  fire(type: string, props: Record<string, unknown> = {}): boolean {
    let stopped = false;
    const event: any = {
      type, target: this, defaultPrevented: false, button: 0, key: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
      preventDefault: () => { event.defaultPrevented = true; }, stopPropagation: () => { stopped = true; }, ...props,
    };
    const path: Target[] = [this];
    if (this instanceof Element) {
      for (let node = this.parent; node; node = node.parent) path.push(node);
      if (this.isConnected) path.push(document_);
    }
    for (const node of path) {
      for (const listener of [...node.listeners]) {
        if (listener.type !== type || !node.listeners.includes(listener)) continue;
        if (listener.once) node.removeEventListener(type, listener.work);
        listener.work(event);
      }
      if (stopped) break;
    }
    return !event.defaultPrevented;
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
  node.parent.childNodes = node.parent.childNodes.filter((child) => child !== node);
  node.parent = null;
}

/** `tag`, `#id`, `.classe`, `[attributo]`, `[attributo=valore]`, anche insieme e separati da virgole. Niente discendenti. */
function matches(element: Element, selector: string): boolean {
  if (selector === '*') return true;
  return selector.split(',').some((part) => {
    const pieces = part.trim().match(/[#.]?[\w-]+|\[[^\]]+\]/g);
    if (!pieces || pieces.join('') !== part.trim()) throw new Error(`selettore non previsto: ${selector}`);
    return pieces.every((piece) => {
      if (piece.startsWith('#')) return element.id === piece.slice(1);
      if (piece.startsWith('.')) return element.className.split(/\s+/).includes(piece.slice(1));
      if (!piece.startsWith('[')) return element.tagName === piece.toUpperCase();
      const [name, value] = piece.slice(1, -1).split('=');
      return element.getAttribute(name!) !== null && (value === undefined || element.getAttribute(name!) === value.replaceAll('"', ''));
    });
  });
}

const REFLECTED = ['id', 'title', 'type', 'name', 'src', 'href', 'role'] as const;

export class Element extends Target {
  tagName: string;
  className = '';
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
  open = false;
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
  get classList() {
    const names = () => this.className.split(/\s+/).filter(Boolean);
    return {
      add: (name: string) => { this.className = [...new Set([...names(), name])].join(' '); },
      remove: (name: string) => { this.className = names().filter((n) => n !== name).join(' '); },
      contains: (name: string) => names().includes(name),
    };
  }

  get children(): Element[] {
    return this.childNodes.filter((node) => node instanceof Element);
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
  select(): void {}

  /** Vero se si vede: né lui né chi lo contiene è nascosto. */
  get visible(): boolean {
    for (let node: Element | null = this; node; node = node.parent) if (node.hidden) return false;
    return this.isConnected;
  }
  focus(): void {
    if (!this.visible || this.disabled || document_.activeElement === this) return;
    document_.active = this;
    this.fire('focusin');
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
    (this.all('[autofocus]')[0] ?? this.all('button, input, select, a')[0])?.focus();
  }
  close(): void {
    if (!this.open) return;
    this.open = false;
    setTimeout(() => this.fire('close'));
  }
  setPointerCapture(): void {}
  scrollIntoView(): void {}
  getBoundingClientRect() {
    const index = this.parent?.children.indexOf(this) ?? 0;
    return { top: index * 50, left: 0, width: 300, height: 50 };
  }
}
for (const name of REFLECTED) {
  Object.defineProperty(Element.prototype, name, {
    get(this: Element) { return this.getAttribute(name) ?? ''; },
    set(this: Element, value: string) { this.setAttribute(name, value); },
  });
}

class Document extends Target {
  body = new Element('body');
  title = '';
  hidden = false;
  active: Element | null = null;
  get activeElement(): Element {
    return this.active?.isConnected ? this.active : this.body;
  }
  createElement(tag: string): Element {
    return new Element(tag);
  }
  getElementById(id: string): Element | null {
    return this.body.all('[id]').find((element) => element.id === id) ?? null;
  }
  querySelector(selector: string): Element | null {
    return this.body.querySelector(selector);
  }
  execCommand(): boolean {
    return true;
  }
}
const document_: Document = new Document();

const window_ = new Target();
const location_ = {
  value: '',
  get hash(): string {
    return this.value;
  },
  set hash(hash: string) {
    const next = hash.startsWith('#') ? hash : `#${hash}`;
    if (next === this.value) return;
    this.value = next;
    setTimeout(() => window_.fire('hashchange'));
  },
};

export const page = {
  document: document_,
  window: window_,
  location: location_,
  /** Ciò che è stato copiato negli appunti. */
  copied: [] as string[],
  storage: new Map<string, string>(),
};

/** Mette il browser finto al posto delle variabili globali che il pannello si aspetta. */
export function installBrowser(fetch: (path: string, options: RequestInit) => Promise<Response>): void {
  const globals: Record<string, unknown> = {
    document: document_, location: location_, fetch, HTMLSelectElement: Element, scrollTo: () => {},
    setTimeout: (work: () => void, ms?: number) => timer(work, ms).unref(),
    addEventListener: window_.addEventListener.bind(window_), removeEventListener: window_.removeEventListener.bind(window_),
    history: { replaceState: (_: unknown, __: string, hash: string) => { location_.value = hash; } },
    navigator: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15', clipboard: { writeText: async (text: string) => void page.copied.push(text) } },
    sessionStorage: { getItem: (key: string) => page.storage.get(key) ?? null, setItem: (key: string, value: string) => page.storage.set(key, value), removeItem: (key: string) => page.storage.delete(key) },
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
  if (element.hidden) return '';
  const inline = new Set(['A', 'SPAN', 'BDI', 'CODE', 'STRONG', 'BUTTON', 'LABEL', 'TIME', 'TH', 'TD']);
  const text = element.childNodes.map((node) => (node instanceof Element ? read(node) : node.textContent)).join('');
  if (['SPAN', 'BUTTON', 'TIME', 'TH', 'TD'].includes(element.tagName) && !element.className.includes('hidden')) return `${text} `;
  if (element.tagName === 'SELECT') return `[${element.options.find((o) => o.getAttribute('value') === element.value)?.textContent ?? ''}]`;
  if (element.tagName === 'INPUT') return element.type === 'radio' || element.type === 'checkbox' ? (element.checked ? '(x) ' : '( ) ') : `[${element.value}]`;
  if (element.tagName === 'TEXTAREA') return `[${element.value}]\n`;
  return inline.has(element.tagName) ? text : `${text}\n`.replace(/ *\n[ \n]*/g, '\n').replace(/ {2,}/g, ' ');
}

/** Un comando dal suo testo o dalla sua etichetta, tra quelli che si vedono. */
export function control(text: string, within: Element = document_.body): Element {
  const wanted = (element: Element) => [element.textContent, element.getAttribute('aria-label'), element.title].some((t) => t?.trim() === text);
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
