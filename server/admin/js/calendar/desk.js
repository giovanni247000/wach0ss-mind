import { ApiError, api } from '../api.js';
import { popup } from '../controls.js';
import { toast, toastError } from '../dialogs.js';
import { throttle } from '../dom.js';
import { openChanges } from './changes.js';
import { NONE, isActive, keepKnown, readFilter, shows } from './filters.js';
import { LIMITS, monthOf, openStore } from './store.js';
import { HOUR, MINUTE, dayNumber, dayOf, dayText, entry, idOf, instant, minuteOf, nextFullHour, ownZone, parts, startOfWeek } from './time.js';
import { ownWeek } from './week.js';
import { capital, monthTitle, words } from './words.js';

// Il tavolo su cui lavorano tutte le parti del calendario: un solo giorno scelto, la vista, i filtri, l'ora di adesso, l'appuntamento aperto. Tutto ciò che si può riaprire sta nell'indirizzo.

/** @typedef {import('./time.js').Occurrence} Occurrence */
/** @typedef {import('./filters.js').Filter} Filter */
/** Una vista: il nome nell'indirizzo, il tasto che la apre, quanti giorni affianca (0: agenda e mese). @typedef {{ value: string, label: string, key: string, days: number }} View */
/**
 * Il giorno scelto vale per tutte le parti. `minute`: l'ora da far vedere, se ce n'è una; `stamp` cambia a ogni scelta, anche dello stesso giorno.
 * `by`: chi l'ha scelto, perché gli altri lo seguano e lui no: scorrendo l'agenda, premendo dentro la vista, o da fuori (il mese piccolo, un comando, l'indirizzo)
 * @typedef {{ day: number, minute: number | null, by: 'agenda' | 'view' | 'command', stamp: number }} Chosen
 */
/** @typedef {ReturnType<typeof openDesk>} Desk */

/** @type {View[]} */
export const VIEWS = [
  { value: 'agenda', label: 'Agenda', key: 'a', days: 0 }, { value: 'giorno', label: 'Giorno', key: 'g', days: 1 }, { value: '3-giorni', label: '3 giorni', key: '3', days: 3 },
  { value: 'settimana', label: 'Settimana', key: 's', days: 7 }, { value: 'mese', label: 'Mese', key: 'm', days: 0 },
];
/** Al posto della vista: la ricerca. */
const SEARCH = 'cerca';
/** Scorrendo l'agenda il giorno cambia di continuo: l'indirizzo lo segue quando ci si ferma. */
const REST = 400;

/** "21–27 dicembre 2026", "30 nov – 6 dic 2026", "28 dic 2026 – 3 gen 2027". */
export function spanTitle(/** @type {number} */ from, /** @type {number} */ to) {
  const [[startMonth, startYear], [endMonth, endYear]] = [from, to].map((day) => monthTitle(day).toLowerCase().split(' '));
  if (startMonth === endMonth && startYear === endYear) return `${parts(from).day}–${parts(to).day} ${endMonth} ${endYear}`;
  return `${parts(from).day} ${startMonth.slice(0, 3)}${startYear === endYear ? '' : ` ${startYear}`} – ${parts(to).day} ${endMonth.slice(0, 3)} ${endYear}`;
}

/** Ciò che si era premuto; se intanto è stato ridisegnato, quello nuovo ha lo stesso id. */
const alive = (/** @type {Element | null | undefined} */ element) => /** @type {HTMLElement | null} */ (element?.isConnected ? element : element?.id ? document.getElementById(element.id) : null);

/**
 * @param {import('../parts.js').Page} page
 * @param {() => void} draw ridisegna ciò che dipende da qui
 */
export function openDesk(page, draw) {
  const { context, signal } = page;
  const { me, prefs } = context;
  const week = ownWeek();
  let tz = ownZone();
  let now = Date.now();
  let today = dayOf(tz, now);
  let phrases = words(tz, today);
  let view = VIEWS.find(({ value }) => value === prefs.get('calendar.view', '')) ?? VIEWS[0];
  /** @type {Chosen} */
  let chosen = { day: today, minute: null, by: 'command', stamp: 0 };
  /** Nei tre giorni: da dove si contano le pagine. */
  let anchor = today;
  /** L'ultimo giorno chiesto apposta: nell'agenda si vede anche se è vuoto. */
  let focus = today;
  /** Il testo cercato, finché si cerca. @type {string | null} */
  let search = null;
  let filter = readFilter(prefs.get('calendar.filters', NONE));
  /** Altri mesi che servono a una parte: l'agenda, il mese piccolo. @type {Map<string, number[]>} */
  const others = new Map();

  let waiting = false;
  /** Più cose che cambiano insieme si disegnano una volta sola. */
  const redraw = () => {
    if (waiting) return;
    waiting = true;
    queueMicrotask(() => {
      waiting = false;
      if (!signal.aborted) draw();
    });
  };
  const store = openStore({ me: me.id, tz, signal, onchange: redraw, read: async (from, to, zone) => (await api.get(`/calendar/occurrences?${new URLSearchParams({ from, to, tz: zone })}`, signal)).items });

  // ——— L'appuntamento aperto ———

  /** Quello che dice l'indirizzo. @type {{ id: string, occurrence: string | null } | null} */
  let opened = null;
  /** Il suo dettaglio, quando è sullo schermo, e ciò che lo ha aperto. @type {{ id: string, close: () => void, from: Element | null } | null} */
  let detail = null;
  /** Ciò che si è premuto per aprirlo. @type {{ event: Occurrence, element: Element } | null} */
  let pressed = null;
  /** Aprendolo si è aggiunto un passo alla storia del browser: chiudendolo si torna indietro, e "indietro" non trova passi vuoti. */
  let pushed = false;
  /** Si sta tornando indietro: finché il browser non è arrivato chi cambia indirizzo aspetta qui. @type {{ push: boolean | null } | null} */
  let returning = null;
  let turn = 0;

  /** Fa corrispondere il dettaglio sullo schermo a ciò che dice l'indirizzo. */
  function follow() {
    const wanted = opened && idOf(opened);
    if (wanted === (detail?.id ?? null)) return;
    const last = detail;
    detail = null;
    last?.close();
    // Chi torna indietro con la tastiera si ritrova su ciò che aveva aperto.
    if (last && document.activeElement === document.body) (alive(last.from) ?? document.querySelector('h1'))?.focus({ preventScroll: true });
    const mine = ++turn;
    // Quello di prima finisce di chiudersi, poi si apre questo.
    if (opened) setTimeout(() => void (mine === turn && !signal.aborted && opened && unfold(opened)));
  }
  function unfold(/** @type {{ id: string, occurrence: string | null }} */ which) {
    const known = pressed && idOf(pressed.event) === idOf(which) ? pressed : null;
    pressed = null;
    const from = alive(known?.element);
    const { close } = changes.detail(which.id, which.occurrence, { known: known?.event ?? store.find(which.id, which.occurrence), anchor: from });
    detail = { id: idOf(which), close, from };
    redraw();
  }

  // ——— L'indirizzo ———

  function address() {
    const query = new URLSearchParams({ ...(search ? { testo: search } : {}), ...(opened ? { evento: opened.id, ...(opened.occurrence ? { data: opened.occurrence } : {}) } : {}) }).toString();
    return `#/calendario/${search === null ? `${view.value}/${dayText(chosen.day)}` : SEARCH}${query && `?${query}`}`;
  }
  /** Scrive nell'indirizzo ciò che si sta guardando. `push`: è un passo da cui si può tornare indietro. */
  function sync(/** @type {boolean} */ push) {
    if (returning) returning.push = push || (returning.push ?? false);
    else if (address() !== location.hash) {
      try {
        page.go(address(), { replace: !push });
      } catch {
        rest(); // Safari accetta cento indirizzi ogni dieci secondi, meno di una freccia tenuta premuta nel mese: gli altri si scrivono dopo
      }
    }
  }
  const rest = throttle(() => {
    if (!signal.aborted && !opened) sync(false);
  }, () => REST);

  /** L'indirizzo è cambiato: qui, o con "indietro" e "avanti". */
  function moved(/** @type {string[]} */ [name = '', date = ''], /** @type {URLSearchParams} */ query) {
    const late = returning;
    returning = null;
    if (late && late.push !== null) return sync(late.push);
    const event = query.get('evento');
    const occurrence = query.get('data');
    const isDate = /^\d{4}-\d\d-\d\d$/.test(date) && dayText(dayNumber(date)) === date && dayNumber(date) >= LIMITS.first && dayNumber(date) <= LIMITS.last;
    // Un collegamento a un appuntamento, senza dire dove: prima si guarda quando è.
    if (event && !isDate && name !== SEARCH) return void locate(event, occurrence);
    opened = event ? { id: event, occurrence } : null;
    if (!opened) pushed = false;
    const wanted = VIEWS.find(({ value }) => value === name);
    search = name === SEARCH ? query.get('testo') ?? '' : null;
    const day = isDate ? dayNumber(date) : search === null ? today : chosen.day;
    if (day !== chosen.day || (wanted && wanted !== view)) {
      view = wanted ?? view;
      choose(day, { by: 'command' });
    } else want();
    sync(false);
    follow();
    redraw();
  }

  /** Va dove sta un appuntamento e lo apre. Se quella data non c'è più, le chiavi di una serie cambiano con il suo orario: manca la data, non l'appuntamento. */
  async function locate(/** @type {string} */ id, /** @type {string | null} */ occurrence) {
    const read = (/** @type {string | null} */ key) => api.get(`/calendar/events/${encodeURIComponent(id)}/occurrence${key ? `?${new URLSearchParams({ key })}` : ''}`, signal);
    const asked = location.hash;
    /** Mentre si aspettava si è andati altrove: non ci si riporta indietro. */
    const isLate = () => signal.aborted || location.hash !== asked;
    want();
    redraw();
    try {
      const event = /** @type {Occurrence} */ (await read(occurrence).catch((error) => {
        if (!occurrence || !(error instanceof ApiError) || error.status !== 404) throw error;
        return read(null).then((other) => {
          toast('Quella data è stata spostata o eliminata: ecco l\'appuntamento com\'è adesso');
          return other;
        });
      }));
      if (isLate()) return;
      const { first, segments } = entry(event, tz);
      opened = { id: event.id, occurrence: event.occurrence };
      choose(first, { minute: segments[0]?.start ?? null });
    } catch (error) {
      if (isLate()) return;
      toastError(error);
    }
    sync(false);
    follow();
    redraw();
  }

  // ——— Il giorno scelto ———

  /** Il primo giorno in vista nella griglia delle ore. */
  const first = () => (view.days === 7 ? startOfWeek(chosen.day, week.first) : view.days === 3 ? anchor + Math.floor((chosen.day - anchor) / 3) * 3 : chosen.day);
  /** Che cosa si sta guardando: cambiandolo si aggiunge un passo alla storia. */
  const place = () => `${view.value} ${search === null} ${view.days ? first() : monthOf(chosen.day)}`;
  const want = () => store.want(monthOf(chosen.day), [...others.values()].flat());

  function choose(/** @type {number} */ day, /** @type {{ minute?: number | null, by?: Chosen['by'] }} */ { minute = null, by = 'command' } = {}) {
    const next = Math.min(Math.max(day, LIMITS.first), LIMITS.last);
    // Nei tre giorni un giorno lontano comincia una pagina sua; dentro la pagina resta al suo posto.
    if (by === 'command' && (view.days !== 3 || next < first() || next > first() + 2)) anchor = next;
    chosen = { day: next, minute, by, stamp: chosen.stamp + 1 };
    if (by !== 'agenda') focus = next;
    want();
  }
  /** Sceglie un giorno, e se serve cambia vista. */
  function pick(/** @type {number} */ day, /** @type {{ minute?: number | null, by?: Chosen['by'], view?: string }} */ { view: name = view.value, ...options } = {}) {
    if (options.by === 'agenda') {
      if (day === chosen.day) return;
      choose(day, options);
      rest();
      return redraw();
    }
    const before = place();
    if (name !== view.value) {
      view = VIEWS.find(({ value }) => value === name) ?? view;
      anchor = day;
      prefs.set('calendar.view', view.value);
    }
    search = opened = null;
    pushed = false;
    choose(day, options);
    sync(before !== place());
    follow();
    redraw();
  }
  /** Una pagina avanti o indietro: il giorno scelto tiene il suo posto; in un mese intero si sceglie oggi, se è lì, altrimenti il primo. */
  function turnPage(/** @type {number} */ step) {
    if (view.days) return pick(chosen.day + step * view.days, { by: 'view' });
    const { year, month } = parts(chosen.day);
    const start = Date.UTC(year, month - 1 + step, 1) / 86_400_000;
    pick(monthOf(start) === monthOf(today) ? today : start, { by: view.value === 'agenda' ? 'command' : 'view' });
  }

  const board = {
    context, signal, tz: () => tz, today: () => today, reload: () => store.refresh(),
    show(/** @type {import('./changes.js').Effect} */ effect) {
      desk.onshow?.();
      return store.show(effect);
    },
    visit: (/** @type {number} */ day, /** @type {number | undefined} */ minute) => pick(day, { minute: minute ?? null }),
    open(/** @type {string} */ id, /** @type {string | null} */ occurrence, /** @type {{ replace?: boolean }} */ { replace = false } = {}) {
      const isNew = !opened && !replace;
      if (isNew) sync(false);
      opened = { id, occurrence };
      if (isNew) pushed = true;
      sync(isNew);
    },
    close() {
      // Se è stato l'indirizzo a chiuderlo non c'è altro da fare.
      if (!detail) return;
      detail = opened = null;
      redraw();
      if (!pushed) return sync(false);
      pushed = false;
      returning = { push: null };
      history.back();
    },
    hides: (/** @type {Occurrence} */ event) => !shows(filter, event),
  };
  const changes = openChanges(board);

  const desk = {
    context, store, changes, week, pick, turnPage, first,
    tz: () => tz, now: () => now, today: () => today, words: () => phrases, view: () => view, chosen: () => chosen, focus: () => focus, search: () => search, filtered: () => filter,
    /** Quale appuntamento ha il dettaglio aperto. */
    opened: () => detail?.id ?? null,
    /** Avvisa chi sta mostrando una sagoma che al suo posto c'è già l'appuntamento. @type {(() => void) | null} */
    onshow: null,
    goToday: () => pick(today, { minute: minuteOf(tz, Date.now()) }),
    title() {
      if (search !== null) return 'Cerca';
      if (view.days > 1) return spanTitle(first(), first() + view.days - 1);
      if (!view.days) return monthTitle(chosen.day);
      // Con l'anno, per intero non ci starebbe.
      return capital(parts(chosen.day).year === parts(today).year ? phrases.day(chosen.day) : phrases.short(chosen.day));
    },
    /** Serve anche questo mese a una parte che non è la vista. */
    also(/** @type {string} */ name, /** @type {number[]} */ months) {
      if (others.get(name)?.join() === months.join()) return;
      others.set(name, months);
      want();
    },
    canAdd: () => context.classes.some((klass) => klass.area === 'calendar' && klass.grant.add),
    /** Apre il modulo: con gli orari premuti, o con quelli più probabili nel giorno scelto. @param {{ start: number, end: number }} [times] */
    create(times) {
      const start = times?.start ?? (chosen.day === today ? nextFullHour(tz, Date.now()) : instant(tz, chosen.day, 9 * 60));
      return changes.create({ start, end: times?.end ?? start + HOUR });
    },
    open(/** @type {Occurrence} */ event, /** @type {Element} */ element) {
      pressed = { event, element };
      board.open(event.id, event.occurrence, { replace: opened !== null });
    },
    /** Il tasto destro su un appuntamento. */
    menu(/** @type {MouseEvent & { currentTarget: HTMLElement }} */ press, /** @type {Occurrence} */ event) {
      const entries = changes.menu(event);
      if (!entries.length) return;
      press.preventDefault();
      popup(press.currentTarget, entries, { label: event.title, at: { x: press.clientX, y: press.clientY } });
    },
    filter(/** @type {Filter} */ next) {
      filter = next;
      prefs.set('calendar.filters', filter);
      store.use(filter);
    },
    /** Entra nella ricerca, o cambia ciò che si cerca. */
    seek(/** @type {string} */ text) {
      const push = search === null;
      search = text;
      opened = null;
      sync(push);
      redraw();
    },
    /** Torna da dove si era partiti a cercare. */
    leaveSearch: () => pick(chosen.day),
    start() {
      page.onroute(moved);
      moved(page.params, page.query);
      tick();
    },
    isFiltered: () => isActive(filter),
  };

  // ——— Il tempo che passa ———

  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  function tick() {
    clearTimeout(timer);
    if (signal.aborted) return;
    now = Date.now();
    timer = setTimeout(tick, MINUTE - (now % MINUTE) + 20);
    if (ownZone() !== tz) store.move((tz = ownZone()));
    const day = dayOf(tz, now);
    phrases = words(tz, day);
    const wasToday = chosen.day === today && !opened;
    if (day !== today) {
      today = day;
      if (wasToday && search === null) pick(today, { minute: minuteOf(tz, now) });
    }
    store.wake();
    redraw();
  }
  document.addEventListener('visibilitychange', () => void (document.hidden || tick()), { signal });
  // Tornata la rete si rilegge subito: ad accorgersene da soli gli aggiornamenti dal vivo possono metterci un minuto.
  addEventListener('online', () => store.refresh(), { signal });
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });

  const forgetGone = () => {
    const next = keepKnown(filter, [me.id, ...context.users.map(({ id }) => id)], context.classes.filter(({ area }) => area === 'calendar').map(({ id }) => id));
    if (JSON.stringify(next) !== JSON.stringify(filter)) desk.filter(next);
  };
  forgetGone();
  store.use(filter);
  page.onrights(() => {
    forgetGone();
    redraw();
  });
  // Anche ciò che si è fatto qui: una scheda duplicata ha la stessa sessione.
  page.onchange(['calendar', 'classes', 'users'], throttle(() => store.refresh(), () => 250));
  return desk;
}
