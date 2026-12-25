import { ApiError } from '../api.js';
import { messageOf } from '../dialogs.js';
import { h } from '../dom.js';
import { failure } from '../parts.js';
import { Choice } from './choice.js';
import { idOf, isSeen, openEntries } from './entries.js';
import { attachGestures } from './gestures.js';
import { paced } from './reader.js';

// Un elenco di file: si legge man mano che si scorre, si aggiorna mentre lo si guarda, si può scegliere che cosa farne.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('./desk.js').Desk} Desk */
/** @typedef {import('./entries.js').Section} Section */
/** Che cosa dire quando non c'è nulla, e che cosa si può fare. @typedef {{ title: string, text?: string, action?: { label: string, run: (button: HTMLElement) => void } }} Blank */
/**
 * Che cosa mostrare.
 * - `path`: la richiesta; `size`: quanti file alla volta
 * - `sections`: come si dividono i file, con le cartelle sopra; `isAll` dice se sono arrivati tutti
 * - `gone`: che cosa dire se ciò che si guarda non esiste più; con `isGone` lo si sa già, altrimenti lo dirà il server
 * - `foot`: una riga in fondo all'elenco
 * - `from`: la richiesta con cui si continua a suonare, e il suo ordine
 * @typedef {{
 *   path: string, size?: number, style: import('./entries.js').Style, sections: (items: Item[], isAll: boolean) => Section[], blank: () => Blank | null, gone?: Blank, isGone?: boolean, foot?: string,
 *   from: { view: import('./address.js').View, order: import('./order.js').Order },
 * }} Contents
 */

/** Quanto prima della fine si chiede la pagina seguente: una trentina di righe. */
const AHEAD = '1300px';
/** Con tante righe rileggerle spesso costerebbe troppo. */
const MANY = 1000;
const isMissing = (/** @type {unknown} */ error) => error instanceof ApiError && error.status === 404;

/** Righe grigie con la forma di quelle che arriveranno. */
export const placeholders = (/** @type {number} */ rows, /** @type {boolean} */ isGrid = false) =>
  h('div', { class: isGrid ? 'skeleton waiting waiting-cards' : 'skeleton waiting' }, h('p', { class: 'hidden-text' }, 'Caricamento'),
    Array.from({ length: rows }, () => h('div', { class: 'waiting-row', 'aria-hidden': true }, h('i'), h('i'), h('i'))));

const blankState = (/** @type {Blank} */ { title, text, action }) =>
  h('div', { class: 'blank' }, h('h2', {}, title), text && h('p', { class: 'hint' }, text), action && h('button', { type: 'button', onclick: (/** @type {any} */ event) => action.run(event.currentTarget) }, action.label));

/** Un errore senza niente da guardare: di chi è la colpa, che cosa è successo, e come riprovare. */
export const trouble = (/** @type {unknown} */ error, /** @type {() => void} */ retry) =>
  h('div', { class: 'blank', role: 'alert' }, h('h2', {}, error instanceof ApiError && error.code === 'offline' ? 'Server non raggiungibile' : 'Qualcosa non va'),
    h('p', { class: 'hint' }, messageOf(error)), h('button', { type: 'button', onclick: retry }, 'Riprova'));

/**
 * @param {Desk} desk
 * @param {{
 *   always?: boolean, scroller: () => HTMLElement | null, isAway: () => boolean, search: () => void, toTop: () => void, onchange: () => void, onmove: () => void,
 *   chosenMenu: () => import('./actions.js').Entries,
 * }} options `always`: si sceglie sempre; `scroller`: ciò che scorre, `null` se è la finestra; `onchange`: è cambiato ciò che si vede o ciò che è scelto; `onmove`: ci si è spostati su un'altra voce
 */
export function openListing(desk, { always = false, scroller, isAway, search, toTop, onchange, onmove, chosenMenu }) {
  const { context, library, actions } = desk;
  const stop = new AbortController();
  const signal = AbortSignal.any([desk.page.signal, stop.signal]);

  /** @type {Contents} */
  let contents;
  /** @type {import('./reader.js').Reader | null} */
  let reader = null;
  /** Ciò che si vede: con un filtro nuovo restano i file di prima, finché non arrivano gli altri. @type {Item[]} */
  let items = [];
  let isStale = false;
  /** Con un ordine o un filtro nuovo si riparte da capo. */
  let isMoved = false;
  const choice = new Choice(always);

  const open = (/** @type {Item} */ item) => desk.open(item, { ...contents.from, items: entries.items, hasMore: !!reader?.hasMore });
  const select = (/** @type {Item} */ item) => (contents.style.canPick && !always ? { select: () => choice.start(item.id) } : {});
  const menu = (/** @type {import('./entries.js').Thing} */ { item, folder }) => (folder ? actions.folderMenu(folder) : actions.menu(item, { open: () => open(item), info: () => desk.info(item), ...select(item) }));
  const entries = openEntries({ context, library, menu });
  const state = h('div');
  const rest = h('div', { class: 'listing-rest' });
  const element = h('div', { class: 'listing' }, entries.element, state, rest);

  async function pickAll() {
    if (!reader) return;
    const [all, before] = [reader, choice.ids];
    const isAll = await all.all();
    // Intanto si è andati altrove, si è scelto altro, o si è rinunciato.
    if (all !== reader || signal.aborted || choice.ids !== before) return;
    // Se qualche pagina non è arrivata il motivo si legge in fondo all'elenco: intanto si sceglie ciò che c'è.
    choice.replace(entries.items.map(({ id }) => id));
    return isAll;
  }

  /** Riscrive una zona solo se deve dire altro: chi stava per premere "Riprova" non perde il pulsante. */
  function say(/** @type {HTMLElement} */ place, /** @type {string} */ key, /** @type {() => Node} */ content) {
    if (place.dataset['says'] === key) return;
    place.dataset['says'] = key;
    const isHeld = place.contains(document.activeElement);
    place.replaceChildren(...(key ? [content()] : []));
    if (isHeld) settle();
  }
  /** Ciò che aveva il fuoco se ne va: si torna alla voce in cui ci si trovava, se è ancora sotto gli occhi, o al titolo. */
  function settle() {
    if (isSeen(entries.visited, scroller())) entries.goTo(entries.visited);
    else document.querySelector('h1')?.focus({ preventScroll: true });
  }

  function draw() {
    if (!reader) return;
    const { ready, error } = reader;
    const gone = contents.isGone || isMissing(error) ? contents.gone : undefined;
    if (ready) [items, isStale] = [reader.items, false];
    else if (!isStale) items = [];
    const sections = gone ? [] : contents.sections(items, ready && !reader.hasMore);
    entries.draw(sections, contents.style, { scroller: scroller(), follow: desk.isActing });

    const count = entries.items.length;
    const above = entries.all.length - count;
    // Un'intestazione senza righe sotto non dice nulla.
    entries.element.hidden = !entries.all.length && (ready || !!error || !!gone);
    const retry = () => {
      if (reader) [reader.error, reader.stuck] = [null, null];
      draw();
      refresh.now();
    };
    if (gone) say(state, `via ${gone.title}`, () => blankState(gone));
    else if (error) say(state, `errore ${messageOf(error)} ${above > 0}`, () => (above ? failure(error, retry) : trouble(error, retry)));
    else if (!ready && !isStale) say(state, `attesa ${above > 0} ${contents.style.grid}`, () => placeholders(above ? 3 : 8, contents.style.grid));
    else {
      const blank = count ? null : contents.blank();
      const key = blank ? [blank.title, blank.text, blank.action?.label].join(' ') : '';
      say(state, key, () => blankState(/** @type {Blank} */ (blank)));
    }
    if (reader.stuck) {
      say(rest, `ferma ${messageOf(reader.stuck)}`, () => failure(reader?.stuck, () => {
        if (reader) reader.stuck = null;
        draw();
        void reader?.more();
      }));
    } else say(rest, reader.hasMore ? 'altri' : count && contents.foot ? contents.foot : '', () => h('p', { class: 'hint' }, reader?.hasMore ? 'Carico gli altri file' : contents.foot));

    element.toggleAttribute('data-stale', isStale && !gone);
    element.setAttribute('aria-busy', String(!gone && (isStale || (!ready && !error))));
    if (ready) choice.keep(new Set(items.map(({ id }) => id)));
    if (isMoved && ready) {
      isMoved = false;
      toTop();
    }
    paint();
    watch();
    onchange();
  }

  const paint = () => entries.paint(desk.busy, choice.ids, choice.active);
  choice.onchange = () => {
    paint();
    onchange();
  };

  /** Chiede la pagina seguente quando la fine si avvicina. @type {IntersectionObserver | null} */
  let watcher = null;
  function watch() {
    watcher?.disconnect();
    if (!reader?.hasMore || reader.stuck) return;
    const from = reader;
    watcher = new IntersectionObserver((seen) => {
      if (seen.some(({ isIntersecting }) => isIntersecting)) void from.more();
    }, { root: scroller(), rootMargin: `${AHEAD} 0px` });
    watcher.observe(rest);
  }
  signal.addEventListener('abort', () => {
    watcher?.disconnect();
    reader?.leave();
  });

  // Di ciò che non c'è più non si chiede nulla, e nemmeno finché non si cerca nulla.
  const refresh = paced(async () => (contents?.isGone ? undefined : reader?.read({ keep: choice.ids })), { least: () => ((reader?.items.length ?? 0) > MANY ? 5000 : 700), signal });
  context.live.on(['files', 'folders'], refresh.soon, signal);
  desk.onrights(refresh.now, signal);
  attachGestures(entries, {
    area: element, choice, isAway, scroller, actions, open, menu, chosenMenu, search, onmove, signal, pickAll: () => void pickAll(),
  });

  return {
    element, entries, choice, pickAll, open, draw, paint, settle,
    refresh: refresh.now,
    /** Cambia ciò che si mostra. `rows`: quante righe servono per ritrovarsi dove si era. */
    show(/** @type {Contents} */ next, /** @type {number} */ rows = 0) {
      const wasGone = !!contents?.isGone;
      contents = next;
      const found = desk.reader(next.path, next.size ?? 100);
      const isOther = found !== reader;
      if (isOther) {
        reader?.leave();
        isMoved = reader !== null;
        isStale = !found.ready && items.length > 0;
        reader = found;
        reader.onchange = draw;
      }
      if ((isOther || wasGone) && !next.isGone) void found.read({ rows, keep: choice.ids });
      draw();
    },
    get isReady() {
      return !!reader?.ready;
    },
    /** Vero se sono arrivati tutti i file. */
    get isAll() {
      return !!reader?.ready && !reader.hasMore;
    },
    /** Non c'è nulla da mostrare: si aspetta di sapere che cosa cercare. */
    clear() {
      if (!reader) return;
      reader.leave();
      [reader, items, isStale] = [null, [], false];
      if (choice.active) choice.end();
      entries.draw([], contents.style, { scroller: null, follow: false });
      for (const place of [state, rest]) say(place, '', () => state);
    },
    more: async () => !!reader && reader.more(),
    get chosen() {
      return entries.items.filter(({ id }) => choice.ids.has(id));
    },
    /** Porta il fuoco su una voce; senza dire quale, su quella in cui ci si trovava. */
    focus: (/** @type {string} */ id) => entries.goTo(id ? entries.find(id) : entries.current),
    mark: () => ({ rows: items.length, focus: entries.visited ? idOf(entries.visited.thing) : '', ...entries.top(scroller()) }),
    close: () => stop.abort(),
  };
}
/** @typedef {ReturnType<typeof openListing>} Listing */
