import { popup } from '../controls.js';
import { h } from '../dom.js';

// Voci, in righe o in riquadri, tra cui ci si muove con le frecce: con il tasto Tab si arriva a una sola. Se ne disegnano un po' alla volta, e quelle che non cambiano restano le stesse.

/** `box`: il gruppo in cui si trova. @template T @typedef {{ id: string, item: T, text: string, element: HTMLElement, box: HTMLElement }} Entry */
/** Un contenitore e le sue voci. Ciò che ha già in cima, per esempio un titolo, ci resta. @template T @typedef {{ box: HTMLElement, items: T[] }} Group */
/**
 * - `area`: l'elemento che contiene tutti i gruppi; `scroller`: ciò che scorre, `null` se è la finestra
 * - `words`: tutto ciò che di una voce si vede; se non cambia, l'elemento resta quello di prima
 * - `main`: dove va il fuoco, dentro una voce
 * - `isGrid`: più voci sulla stessa riga; `most`: quante se ne disegnano alla volta
 * - `isSparse`: i gruppi lontani dallo schermo escono dal documento, e il CSS ne tiene il posto. Con migliaia di voci dentro, ogni tasto costerebbe troppo
 * - `ondraw`: le voci sono state ridisegnate; `onreturn`: una è tornata nel documento; `onmove`: una freccia ha portato da una voce a un'altra
 * - `grab`: che cosa si prende trascinandone una
 * @template T
 * @typedef {{
 *   area: HTMLElement, scroller: () => HTMLElement | null, signal: AbortSignal, idOf: (item: T) => string, words: (item: T) => object, build: (item: T, words: any) => HTMLElement, main: string,
 *   menu: (item: T) => import('../controls.js').Item[], isGrid?: boolean, isSparse?: boolean, most?: number, ondraw?: () => void, onreturn?: (entry: Entry<T>) => void,
 *   onmove?: (from: string, to: string, event: KeyboardEvent) => void, grab?: (item: T) => import('./desk.js').Load,
 * }} Kind
 */

/** Quanto prima che si veda si prepara ciò che è lontano, si disegna il resto, o si chiede la pagina seguente: una quarantina di righe. */
const AHEAD = '2000px 0px';
/** Quante righe salta un colpo di Pagina giù. */
const LEAP = 10;

/** Mette in ordine gli elementi, spostando solo quelli fuori posto. */
export function arrange(/** @type {Element} */ box, /** @type {Element[]} */ wanted) {
  const keep = new Set(wanted);
  for (const child of [...box.children]) if (!keep.has(child)) child.remove();
  let at = box.firstElementChild;
  for (const child of wanted) {
    // Se il seguente è quello giusto, fuori posto è questo: si toglie, e si rimette quando tocca a lui.
    if (at && at !== child && at.nextElementSibling === child) {
      at.remove();
      at = child;
    }
    if (child === at) at = at.nextElementSibling;
    else box.insertBefore(child, at);
  }
}

/** Il posto del primo per cui vale `test`, sapendo che vale anche per tutti i seguenti: si cerca a metà, e poi a metà di ciò che resta. @template T @param {T[]} list @param {(one: T) => boolean} test */
function firstOf(list, test) {
  let [from, to] = [0, list.length];
  while (from < to) {
    const middle = (from + to) >> 1;
    if (test(list[middle])) to = middle;
    else from = middle + 1;
  }
  return from;
}

/** Si vede almeno un po', nella finestra e dentro ciò che scorre. */
function isSeen(/** @type {Element} */ element, /** @type {HTMLElement | null} */ scroller) {
  const [box, room] = [element.getBoundingClientRect(), scroller?.getBoundingClientRect() ?? { top: 0, bottom: innerHeight }];
  return box.bottom > Math.max(0, room.top) && box.top < Math.min(innerHeight, room.bottom);
}

/** @template T */
export class Field {
  /** In fondo alle voci: quando si avvicina arriva il resto. */
  end = h('div', { class: 'music-end' });
  /** Falso se con il tasto Tab si passa da ogni voce: le frecce servono ad altro. */
  isRoving = true;
  #kind;
  /** @type {Group<T>[]} */
  #groups = [];
  /** @type {Map<string, Entry<T>>} */
  #known = new Map();
  /** @type {Entry<T>[]} */
  #shown = [];
  /** Le stesse, gruppo per gruppo. @type {{ box: HTMLElement, entries: Entry<T>[] }[]} */
  #drawn = [];
  #most;
  /** Quante voci ci sono in tutto, anche non ancora disegnate. */
  #count = 0;
  /** La voce a cui si arriva con il tasto Tab, e se ci si è andati davvero: tornando indietro si riprende da lì. */
  #current = '';
  #isVisited = false;
  /** Chiede la pagina seguente. @type {(() => void) | null} */
  #more = null;
  /** @type {IntersectionObserver | null} */
  #watcher = null;
  /** I gruppi usciti dal documento, chi dice quando si avvicinano, e dentro che cosa scorrono. @type {Set<HTMLElement>} */
  #far = new Set();
  /** @type {IntersectionObserver | null} */
  #lookout = null;
  /** @type {HTMLElement | null} */
  #root = null;

  constructor(/** @type {Kind<T>} */ kind) {
    this.#kind = kind;
    this.#most = kind.most ?? Infinity;
    const { area, signal, menu } = kind;
    area.addEventListener('keydown', (event) => {
      if (!event.defaultPrevented && !event.altKey && !event.metaKey && !event.ctrlKey && this.move(event)) event.preventDefault();
    }, { signal });
    area.addEventListener('focusin', (event) => {
      const entry = this.at(event.target);
      if (entry) this.#turn(entry, true);
    }, { signal });
    area.addEventListener('contextmenu', (event) => {
      const entry = this.at(event.target);
      const entries = entry ? menu(entry.item) : [];
      if (!entry || !entries.length) return;
      event.preventDefault();
      this.#turn(entry, true);
      popup(this.#mainOf(entry), entries, { at: { x: event.clientX, y: event.clientY } });
    }, { signal });
    signal.addEventListener('abort', () => [this.#watcher, this.#lookout].forEach((observer) => observer?.disconnect()));
  }

  /** Le voci disegnate, nell'ordine in cui si vedono. */
  get all() {
    return this.#shown;
  }
  /** Tutte, anche quelle più in basso. */
  get items() {
    return this.#groups.flatMap(({ items }) => items);
  }
  /** Quella su cui ci si trova, se ci si è andati. */
  get visited() {
    return this.#isVisited ? this.#known.get(this.#current) : undefined;
  }
  get current() {
    return this.#known.get(this.#current);
  }
  /** La voce che contiene un elemento. */
  at(/** @type {EventTarget | null} */ target) {
    const element = /** @type {HTMLElement | null} */ (/** @type {Element | null} */ (target)?.closest?.('[data-id]') ?? null);
    return element && this.#kind.area.contains(element) ? this.#known.get(element.dataset['id'] ?? '') : undefined;
  }
  /** Ciò che si prende trascinando da un elemento. */
  grab(/** @type {EventTarget | null} */ target) {
    const entry = this.at(target);
    return (entry && this.#kind.grab?.(entry.item)) ?? null;
  }
  /** Una voce, anche se non era ancora disegnata. */
  find(/** @type {string} */ id) {
    const at = this.#known.has(id) ? -1 : this.items.findIndex((item) => this.#kind.idOf(item) === id);
    if (at >= 0) this.#upTo(at);
    const entry = this.#known.get(id);
    if (entry) this.#bring(entry);
    return entry;
  }
  #mainOf(/** @type {Entry<T>} */ { element }) {
    return /** @type {HTMLElement} */ (element.querySelector(this.#kind.main));
  }

  /**
   * Mostra questi gruppi al posto di quelli di prima.
   * - `more`: come chiedere le voci che mancano; `isNew`: si guarda altro, e si riparte da poche; `place` mette i gruppi nel documento, se cambiano
   * @param {Group<T>[]} groups @param {{ more?: (() => void) | null, isNew?: boolean, place?: () => void }} [options]
   */
  draw(groups, { more = null, isNew = false, place } = {}) {
    this.#groups = groups;
    this.#more = more;
    if (isNew) {
      this.#most = this.#kind.most ?? Infinity;
      // Chi non è tra le voci ripartirà dalla prima; a chi c'è resta la più vicina.
      if (!this.at(document.activeElement)) this.#turn(undefined);
    }
    this.#count = groups.reduce((sum, { items }) => sum + items.length, 0);
    this.#fill(place);
  }
  #upTo(/** @type {number} */ at) {
    if (at < this.#most) return;
    this.#most = at + (this.#kind.most ?? 0);
    this.#fill();
  }

  #fill(place = () => {}) {
    const { idOf, scroller } = this.#kind;
    const held = this.at(document.activeElement);
    const settle = this.#steady();
    // Solo adesso: con il suo gruppo può andarsene chi ha il fuoco, e ciò che si guarda può spostarsi.
    place();
    const [old, from] = [this.#shown, this.#shown.findIndex(({ id }) => id === this.#current)];
    const next = new Map();
    this.#drawn = [];
    let left = this.#most;
    for (const { box, items } of this.#groups) {
      const entries = items.slice(0, left).map((item) => this.#entryOf(idOf(item), item, box));
      left -= entries.length;
      for (const entry of entries) next.set(entry.id, entry);
      if (!this.#far.has(box)) this.#place(box, entries);
      box.hidden = !entries.length;
      if (entries.length) this.#drawn.push({ box, entries });
    }
    const before = this.#known;
    this.#known = next;
    this.#shown = [...next.values()];
    settle();
    for (const entry of this.#shown) if (before.get(entry.id) !== entry) this.#dress(entry);
    // Se la voce su cui ci si trovava non c'è più, il suo posto lo prende la prima che resta dopo di lei; se era l'ultima, quella prima.
    if (!next.has(this.#current)) {
      const near = from < 0 ? undefined : [...old.slice(from + 1), ...old.slice(0, from).toReversed()].find(({ id }) => next.has(id));
      this.#turn(near ? next.get(near.id) : this.#shown[0]);
    }
    this.#kind.ondraw?.();
    if (this.#kind.isSparse) this.#spread(scroller());
    this.#watch(scroller());
    // Chi usa la tastiera non perde il segno se la sua riga è cambiata, o se non c'è più.
    if (!held || held.element.contains(document.activeElement)) return;
    if (this.#shown.length) this.goTo(this.current);
    else document.querySelector('h1')?.focus({ preventScroll: true });
  }

  /** La voce di prima se dice ancora le stesse cose, altrimenti una nuova al suo posto. @returns {Entry<T>} */
  #entryOf(/** @type {string} */ id, /** @type {T} */ item, /** @type {HTMLElement} */ box) {
    const old = this.#known.get(id);
    const words = this.#kind.words(item);
    const text = JSON.stringify(words);
    if (old?.text === text) return Object.assign(old, { item, box });
    const element = this.#kind.build(item, words);
    old?.element.replaceWith(element);
    return { id, item, text, element, box };
  }

  /** Mette in un gruppo le sue voci, sotto ciò che ha già in cima. */
  #place(/** @type {HTMLElement} */ box, /** @type {Entry<T>[]} */ entries) {
    arrange(box, [...[...box.children].filter((child) => !/** @type {HTMLElement} */ (child).dataset['id']), ...entries.map(({ element }) => element)]);
  }
  /** Rimette nel documento il gruppo di una voce. */
  #bring(/** @type {Entry<T>} */ { box }) {
    if (!this.#far.delete(box)) return;
    const entries = this.#drawn.find((group) => group.box === box)?.entries ?? [];
    this.#place(box, entries);
    for (const entry of entries) this.#kind.onreturn?.(entry);
  }
  /** Tiene nel documento solo i gruppi vicini a ciò che si vede. */
  #spread(/** @type {HTMLElement | null} */ root) {
    if (!this.#lookout || this.#root !== root) {
      this.#lookout?.disconnect();
      this.#root = root;
      this.#lookout = new IntersectionObserver((changes) => {
        for (const { target, isIntersecting } of changes) {
          const group = this.#drawn.find(({ box }) => box === target);
          if (!group) continue;
          const { box, entries } = group;
          if (isIntersecting) this.#bring(entries[0]);
          // Dove c'è altro oltre alle voci, il fuoco, o ciò che si sta trascinando, non si tocca nulla.
          else if (box.childElementCount === entries.length && !box.contains(document.activeElement) && !box.querySelector('[data-held]')) {
            this.#far.add(box);
            box.replaceChildren();
          }
        }
      }, { root, rootMargin: AHEAD });
    }
    for (const { box } of this.#drawn) this.#lookout.observe(box);
  }

  /** Quando la fine si avvicina si disegna il resto, e poi si chiede la pagina seguente. */
  #watch(/** @type {HTMLElement | null} */ root) {
    this.#watcher?.disconnect();
    const hasMore = this.#count > this.#shown.length;
    if (!hasMore && !this.#more) return;
    this.#watcher = new IntersectionObserver((seen) => {
      if (!seen.some(({ isIntersecting }) => isIntersecting)) return;
      if (hasMore) this.#upTo(this.#shown.length);
      else this.#more?.();
    }, { root, rootMargin: AHEAD });
    this.#watcher.observe(this.end);
  }

  /** Ricorda dov'è ciò che si guarda; ciò che rende, chiamato dopo un ridisegno, lo rimette lì: un brano arrivato più sopra non deve far scivolare gli altri. Qualche browser lo fa da sé. */
  #steady() {
    const scroller = this.#kind.scroller() ?? document.scrollingElement;
    // In cima non c'è niente da tenere fermo: ciò che arriva si deve vedere.
    if (!scroller?.scrollTop) return () => {};
    const before = this.#inSight().map(({ id, element }) => ({ id, top: element.getBoundingClientRect().top }));
    return () => {
      const shifts = before.flatMap(({ id, top }) => {
        const entry = this.#known.get(id);
        if (entry) this.#bring(entry);
        return entry ? [entry.element.getBoundingClientRect().top - top] : [];
      }).sort((a, b) => a - b);
      // Quella di mezzo: una voce può essersi spostata da sola, perché ha cambiato nome.
      const shift = shifts[shifts.length >> 1] ?? 0;
      if (Math.abs(shift) >= 1) scroller.scrollTop += shift;
    };
  }
  /** Le voci sotto gli occhi, dall'alto in basso. Prima si cerca il gruppo: delle voci di quelli lontani il browser non sa ancora nulla, e chiederglielo costa. */
  #inSight() {
    const scroller = this.#kind.scroller();
    const edge = Math.max(0, scroller?.getBoundingClientRect().top ?? 0);
    const isBelow = (/** @type {Element} */ element) => element.getBoundingClientRect().bottom > edge;
    const first = firstOf(this.#drawn, ({ box }) => isBelow(box));
    /** @type {Entry<T>[]} */
    const seen = [];
    for (const [i, { entries }] of this.#drawn.slice(first).entries()) {
      for (const entry of i ? entries : entries.slice(firstOf(entries, ({ element }) => isBelow(element)))) {
        if (!isSeen(entry.element, scroller)) return seen;
        seen.push(entry);
      }
    }
    return seen;
  }
  /** La prima voce che si vede, e a che altezza dello schermo. */
  top() {
    const [entry] = this.#inSight();
    return entry ? { first: entry.id, above: Math.round(entry.element.getBoundingClientRect().top) } : { first: '', above: 0 };
  }

  /** Porta il fuoco su una voce. `byKey`: ci si va con la tastiera, e il segno deve vedersi: Safari, dopo un clic, da sé non lo mostra. */
  goTo(/** @type {Entry<T> | undefined} */ entry, byKey = false) {
    if (!entry) return;
    this.#bring(entry);
    this.#turn(entry, true);
    this.#mainOf(entry).focus(/** @type {FocusOptions} */ ({ preventScroll: true, ...(byKey && { focusVisible: true }) }));
    entry.element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  /** Arrivando da fuori con la tastiera si riprende da dove si era, se si vede ancora; altrimenti dalla prima voce che si vede. */
  enter() {
    const seen = this.#inSight();
    this.goTo(seen.find(({ id }) => id === this.#current) ?? seen[0] ?? this.current, true);
  }
  #turn(/** @type {Entry<T> | undefined} */ entry, isVisited = this.#isVisited) {
    const old = this.current;
    this.#current = entry?.id ?? '';
    this.#isVisited = isVisited && !!entry;
    for (const one of new Set([old, entry])) if (one) this.#dress(one);
  }
  /** Nella voce su cui ci si trova si passa con Tab da un comando all'altro; le altre si saltano. */
  #dress(/** @type {Entry<T>} */ { id, element }) {
    const isCurrent = !this.isRoving || id === this.#current;
    for (const control of /** @type {NodeListOf<HTMLElement>} */ (element.querySelectorAll('a, button, input'))) control.tabIndex = isCurrent ? 0 : -1;
  }

  /** Vero se il tasto ha portato altrove. */
  move(/** @type {KeyboardEvent} */ event) {
    if (!/^(Arrow(Up|Down|Left|Right)|Page(Up|Down)|Home|End)$/.test(event.key)) return false;
    const from = this.#shown.findIndex(({ id }) => id === this.at(document.activeElement)?.id);
    const { isGrid = false } = this.#kind;
    if (from < 0 || (!isGrid && /Left|Right/.test(event.key))) return false;
    if (event.key === 'End') this.#upTo(this.#count - 1);
    const last = this.#shown.length - 1;
    let to = event.key === 'Home' ? 0 : event.key === 'End' ? last : from;
    if (to === from) for (let i = 0; i < (event.key.startsWith('Page') ? LEAP : 1); i++) to = this.#beside(to, event.key.replace('Page', 'Arrow'));
    if (to === from) return false;
    const [start, end] = [this.#shown[from], this.#shown[to]];
    this.goTo(end, true);
    this.#kind.onmove?.(start.id, end.id, event);
    return true;
  }
  /** La voce che si raggiunge con una freccia. In una griglia conta ciò che si vede: sopra e sotto sono le più vicine della riga accanto. */
  #beside(/** @type {number} */ from, /** @type {string} */ key) {
    const step = key === 'ArrowDown' || key === 'ArrowRight' ? 1 : -1;
    const all = this.#shown;
    if (!this.#kind.isGrid || key === 'ArrowLeft' || key === 'ArrowRight') return all[from + step] ? from + step : from;
    const box = all[from].element.getBoundingClientRect();
    const middle = box.left + box.width / 2;
    let [best, nearest, row] = [from, Infinity, Number.NaN];
    for (let i = from + step; all[i]; i += step) {
      const other = all[i].element.getBoundingClientRect();
      if (step > 0 ? other.top < box.bottom - 1 : other.bottom > box.top + 1) continue;
      if (!Number.isNaN(row) && Math.abs(other.top - row) > 2) break;
      row = other.top;
      const distance = Math.abs(other.left + other.width / 2 - middle);
      if (distance < nearest) [best, nearest] = [i, distance];
    }
    return best;
  }
}
