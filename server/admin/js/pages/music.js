import { searchBox } from '../controls.js';
import { undo } from '../dialogs.js';
import { h, throttle } from '../dom.js';
import { isTyping } from '../files/gestures.js';
import { paced } from '../files/reader.js';
import { openTrail } from '../files/trail.js';
import { canFilter, hrefOf, viewOf } from '../music/address.js';
import { openAlbum } from '../music/album.js';
import { openAlbums } from '../music/albums.js';
import { openArtist } from '../music/artist.js';
import { openArtists } from '../music/artists.js';
import { openDesk } from '../music/desk.js';
import { attachDrag } from '../music/drag.js';
import { openHome } from '../music/home.js';
import { openPane } from '../music/pane.js';
import { openPlaylist } from '../music/playlist.js';
import { openPlaylists } from '../music/playlists.js';
import { openSearch } from '../music/search.js';
import { openSongs } from '../music/songs.js';
import { openFilter } from '../music/tools.js';

// La musica. Qui si decide che cosa mostrare a seconda dell'indirizzo, e si tengono insieme le parti: il riquadro, il filtro, la schermata, il punto in cui si era.

/** @typedef {import('../music/address.js').View} View */
/** @typedef {import('../music/desk.js').Screen} Screen */

/** @type {Record<import('../music/address.js').Place, (desk: import('../music/desk.js').Desk, opening: import('../music/desk.js').Opening) => Screen>} */
const SCREENS = { home: openHome, search: openSearch, songs: openSongs, albums: openAlbums, artists: openArtists, playlists: openPlaylists, album: openAlbum, artist: openArtist, playlist: openPlaylist };
/** Che cosa si guarda, senza contare il filtro e l'ordine. */
const subjectOf = (/** @type {View} */ { place, id, album, artist, trackId }) => JSON.stringify([place, id, album, artist, trackId]);

/** Con tante righe rileggerle spesso costerebbe troppo. */
const MANY = 1000;

export function music(/** @type {import('../parts.js').Page} */ page) {
  const { context, signal } = page;
  const trail = openTrail(page);
  /** La stessa soglia della cornice: sotto, scorre la pagina intera. */
  const narrow = matchMedia('(max-width: 56rem)');
  let view = /** @type {View} */ (viewOf([], new URLSearchParams()));
  /** @type {Screen | null} */
  let screen = null;
  let stop = new AbortController();
  /** Il punto da ritrovare, finché non è arrivato ciò che c'era. @type {import('../files/trail.js').Spot | null} */
  let wanted = null;
  /** L'ultimo gruppo di voci in cui ci si è mossi. @type {import('../music/field.js').Field<any> | undefined} */
  let last;

  page.layout('wide');
  const main = /** @type {HTMLElement} */ (page.body.parentElement);
  const [finder, place, beside] = [h('div', { class: 'music-find' }), h('div'), h('div', { class: 'pane-search' })];
  const desk = openDesk(page);
  const { library } = desk;
  const change = (/** @type {Partial<View>} */ changes) => trail.go(hrefOf({ ...view, ...changes }), { replace: true, spot: { text: trail.spot.text } });
  const filter = openFilter(desk, (classId) => change({ classId }));
  const whole = h('div', { class: 'music-room' }, finder, filter.element, place);
  page.body.append(whole);

  const search = searchBox({ label: 'Cerca nella musica', id: 'cerca-musica', onsearch: seek });
  const pane = openPane(desk, { view: () => view, search: beside });
  /** Si passa ai risultati scrivendo: su uno schermo stretto il riquadro intanto si chiude, e toglie il fuoco al campo. */
  let isSeeking = false;
  /** Il campo sta nel riquadro. Su uno schermo stretto, dove il riquadro è chiuso, sta in cima alla schermata iniziale e ai risultati. */
  function placeSearch() {
    const host = narrow.matches && (view.place === 'home' || view.place === 'search') ? finder : beside;
    const isHeld = isSeeking || document.activeElement === search.input;
    isSeeking = false;
    if (search.element.parentElement !== host) host.append(search.element);
    if (isHeld) search.input.focus();
  }
  function seek(/** @type {string} */ words) {
    if (view.place !== 'search') {
      if (!words) return;
      isSeeking = document.activeElement === search.input;
      return trail.go(desk.href({ place: 'search' }), { spot: { text: words, own: true } });
    }
    // Tolte le parole si torna a ciò che si guardava prima di cercare.
    if (!words) return trail.spot.own ? history.back() : trail.go(desk.href({ place: 'home' }), { replace: true });
    trail.keep({ text: words, at: 0, rows: 0, focus: '', first: '' });
    screen?.show?.(view, words);
  }

  let [written, faced, offered] = ['', '', ''];
  /** Il titolo e i comandi. Si riscrivono solo se cambiano: chi legge con la voce non li risente a ogni brano che arriva. */
  function write() {
    if (!screen) return;
    const { title, path, facts = null, face = null, mark, about, offer = null, actions, isHero = false } = screen.heading();
    const [text, cover, set] = [[title, path, facts], face, offer].map((data) => JSON.stringify(data));
    whole.toggleAttribute('data-hero', isHero);
    if (text !== written || cover !== faced || set !== offered) {
      page.heading(title, {
        ...(text === written ? {} : { path, about: about?.() ?? null }), ...(cover === faced ? {} : { mark: mark?.() ?? null }), ...(set === offered ? {} : { actions: actions?.() ?? [] }),
      });
    }
    [written, faced, offered] = [text, cover, set];
  }

  const where = () => (narrow.matches ? scrollY : main.scrollTop);
  function scrollTo(/** @type {number} */ at) {
    if (narrow.matches) window.scrollTo(0, at);
    else main.scrollTop = at;
  }
  const guide = () => screen?.table?.field ?? screen?.fields[0];
  /** La voce in cima allo schermo, e a che altezza. */
  let lead = { first: '', above: 0 };
  const keep = () => {
    if (!screen || wanted) return;
    lead = guide()?.top() ?? lead;
    // Tornando su delle copertine conta solo il punto: quanto sono alte quelle più su si sa dopo averle disegnate.
    trail.keep({ at: Math.round(where()), rows: screen.rows ?? 0, focus: last?.visited?.id ?? '', ...(screen.table ? lead : {}) });
  };
  const keepSoon = throttle(keep, () => 500);
  for (const area of [main, window]) area.addEventListener('scroll', keepSoon, { passive: true, signal });
  // Prima di andare altrove: dopo, l'elenco non c'è più.
  for (const type of ['click', 'keydown']) document.addEventListener(type, keep, { capture: true, signal });
  /** Si torna allo stesso punto, appena c'è qualcosa in cui tornare. Conta la voce che stava in cima: intanto più su ne possono essere arrivate altre. */
  function restore() {
    if (!wanted || !screen) return;
    const { at, focus, first, above } = wanted;
    wanted = null;
    if (focus && document.activeElement !== search.input) for (const field of screen.fields) field.goTo(field.find(focus));
    scrollTo(at);
    const entry = at > 0 && first ? guide()?.find(first) : undefined;
    if (entry) scrollTo(where() + entry.element.getBoundingClientRect().top - above);
  }

  /** @type {import('../music/desk.js').Room} */
  const room = {
    scroller: () => (narrow.matches ? null : main), change,
    write: (words) => trail.keep({ text: words, at: 0, rows: 0, focus: '', first: '' }),
    onchange() {
      if (!screen) return;
      write();
      // Aprendo una pagina la cornice va in cima da sé, subito dopo. Se è pronta si guarda adesso: fra un attimo i dati possono esserci, ma non ancora disegnati.
      if (wanted && screen.isReady) queueMicrotask(restore);
      rescue();
    },
    /** La riga con la ricerca, se era già in cima, non si sposta: ci si sta scrivendo. */
    toTop() {
      const start = where() + place.getBoundingClientRect().top - (narrow.matches ? 0 : main.getBoundingClientRect().top);
      if (where() > start) scrollTo(start);
    },
  };

  function openScreen(/** @type {import('../files/trail.js').Spot} */ spot, /** @type {boolean} */ isBack) {
    stop.abort();
    stop = new AbortController();
    [screen, last, wanted] = [null, undefined, isBack ? spot : null];
    screen = SCREENS[view.place](desk, { view, words: spot.text, rows: spot.rows, room, signal: AbortSignal.any([signal, stop.signal]) });
    [written, faced, offered] = ['', '', ''];
    place.replaceChildren(screen.element);
    screen.draw();
    again.now();
    if (isBack) return recover();
    scrollTo(0);
    if (document.activeElement !== search.input) page.top();
  }
  /** Quando qualcosa cambia si rilegge anche ciò che si sta guardando. */
  const again = paced(async () => void (await screen?.refresh?.()), { least: () => ((screen?.rows ?? 0) > MANY ? 5000 : 1000), signal });
  context.live.on(['files', 'classes', 'me'], again.soon, signal);
  context.live.on(['playlists'], () => view.place === 'playlist' && again.soon(), signal);

  /** Il filtro si toglie da sé se la sua classe non c'è più. */
  const isKnown = (/** @type {string} */ classId) => !classId || context.classes.some(({ id, area }) => id === classId && area === 'files');
  function moved(/** @type {string[]} */ params, /** @type {URLSearchParams} */ query) {
    const { spot, isBack } = trail.arrive();
    const next = viewOf(params, query);
    if (!next || (next.place === 'search' && !spot.text)) return page.go(desk.href({ place: 'home' }), { replace: true });
    if (!isKnown(next.classId)) return trail.go(hrefOf({ ...next, classId: '' }), { replace: true, spot });
    const isOther = !screen || subjectOf(next) !== subjectOf(view);
    view = next;
    if (canFilter(view.place)) library.filter(view.classId);
    search.value = view.place === 'search' ? spot.text : '';
    placeSearch();
    if (isOther) openScreen(spot, isBack);
    else if (screen?.show) screen.show(view, spot.text);
    else screen?.draw();
    draw();
  }
  function draw() {
    filter.draw(canFilter(view.place));
    pane.draw();
    rescue();
  }
  function update() {
    if (!isKnown(library.classId)) {
      library.filter('');
      if (view.classId) return change({ classId: '' });
    }
    draw();
    screen?.draw();
  }
  library.on(update, signal);
  page.onrights(update);
  narrow.addEventListener('change', () => {
    placeSearch();
    // Per esempio girando un tablet: a scorrere adesso è altro, e si ripartirebbe dalla cima.
    wanted ??= { ...trail.spot, ...lead, focus: '' };
    screen?.draw();
  }, { signal });

  /** Entra tra le voci, dalle prime che ci sono. */
  const enter = () => (screen?.table?.field.all.length && view.place !== 'home' && view.place !== 'search' ? screen.table.field : screen?.fields.find(({ all }) => all.length))?.enter();
  place.addEventListener('focusin', (event) => {
    last = screen?.fields.find((field) => field.at(event.target)) ?? last;
  }, { signal });

  /** @type {Record<string, () => unknown>} rende falso se il tasto resta del browser */
  const KEYS = {
    '/': () => {
      const box = [search.input, document.getElementById('cerca-qui')].find((input) => input?.getClientRects().length);
      box?.focus();
      return !!box;
    },
    Escape: () => screen?.table?.choice.active && (screen.table.choice.end(), true),
    Delete: () => screen?.table?.removeHere(),
  };
  KEYS['Backspace'] = KEYS['Delete'];
  function press(/** @type {KeyboardEvent} */ event) {
    const active = document.activeElement;
    if (event.defaultPrevented || event.altKey || document.querySelector('dialog, .popup')) return;
    // Da un campo di ricerca la freccia giù porta a ciò che si è trovato.
    if (event.key === 'ArrowDown' && (active === search.input || active?.id === 'cerca-qui')) {
      event.preventDefault();
      return enter();
    }
    // Il menu, il riquadro accanto e la musica hanno la loro tastiera.
    if (isTyping(active) || active?.closest('.side, .pane, .player, .uploads')) return;
    const { table } = screen ?? {};
    let isDone;
    if (event.metaKey || event.ctrlKey) {
      const key = event.key.toLowerCase();
      if (key === 'z' && !event.shiftKey) isDone = undo();
      else if (key === 'a' && table?.field.items.length) {
        void table.pickAll();
        isDone = true;
      }
    } else if (Object.hasOwn(KEYS, event.key)) isDone = KEYS[event.key]();
    else if (/^Arrow(Up|Down)$/.test(event.key) && !place.contains(active)) {
      enter();
      isDone = true;
    }
    if (isDone) event.preventDefault();
  }
  document.addEventListener('keydown', press, { signal });

  /** Chi aveva il fuoco se n'è andato: si riprende dall'elenco, o dal titolo. */
  function settle() {
    last?.goTo(last.visited);
    if (!last?.at(document.activeElement)) document.querySelector('h1')?.focus({ preventScroll: true });
  }
  /** Per esempio se n'è andato con la schermata di prima, o con una finestra. */
  function recover() {
    if (document.activeElement === document.body && !document.querySelector('dialog')) settle();
  }
  /** O è ancora lì ma si è appena nascosto, o spento: fra un attimo il browser gli toglierebbe il fuoco. */
  function rescue() {
    const active = /** @type {HTMLButtonElement | null} */ (document.activeElement);
    if (active && whole.contains(active) && (active.disabled || active.closest('[hidden]'))) settle();
  }
  // Chiudendosi, una finestra e un menu lo rendono a chi l'aveva, se c'è ancora.
  for (const type of ['close', 'toggle']) document.addEventListener(type, () => setTimeout(recover), { capture: true, signal });

  attachDrag(desk, { screen: () => screen });
  page.onroute(moved);
  moved(page.params, page.query);
}
