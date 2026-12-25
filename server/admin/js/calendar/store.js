import { NONE, shows } from './filters.js';
import { dayText, entry, firstOfMonth, idOf, inDayOrder, mod, parts } from './time.js';

// La memoria del calendario: ciò che è arrivato, mese per mese, e le modifiche che si vedono già anche se i dati del server non le comprendono ancora. Le stesse regole dell'app.

/** @typedef {import('./time.js').Occurrence} Occurrence */
/** @typedef {import('./time.js').Entry} Entry */
/** @typedef {import('./changes.js').Effect} Effect */
/** @typedef {import('./filters.js').Filter} Filter */

/** Un mese è un numero solo, così si contano: anno per 12, più il mese da 0. */
export const monthOf = (/** @type {number} */ day) => {
  const { year, month } = parts(day);
  return year * 12 + month - 1;
};
export const firstDay = (/** @type {number} */ month) => firstOfMonth(Math.floor(month / 12), mod(month, 12) + 1);
export const lastDay = (/** @type {number} */ month) => firstDay(month + 1) - 1;
/** I giorni che il server accetta: dal 1° gennaio 1900 al 31 dicembre 2200. */
export const LIMITS = { first: firstOfMonth(1900, 1), last: firstOfMonth(2201, 1) - 1 };
const [OLDEST, NEWEST] = [monthOf(LIMITS.first), monthOf(LIMITS.last)];

/** Richieste insieme: ce ne sono sei per tutta la pagina, e qualcuna serve al resto. */
const TOGETHER = 3;
/** Attorno a ciò che si guarda si chiedono due mesi alla volta, che arrivano subito; lontano anche un anno: chi ha pochi appuntamenti ne scorre dieci in una schermata. */
const [CLOSE, FEW, MANY] = [2, 2, 12];
/** Un mese che non è arrivato si richiede da sé dopo un po', non a ogni movimento. */
const PATIENCE = 15_000;
/** Oltre, si lasciano andare i più lontani. */
const KEPT = 48;
/** Senza risposte da così tanto, ciò che si vede può essere vecchio. */
const STALE = 5 * 60_000;

/** @type {Entry[]} */
const NOTHING = [];
const range = (/** @type {number} */ from, /** @type {number} */ to) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);

/** Gli appuntamenti come saranno dopo una modifica. `me` è chi risponde a un invito. @returns {Occurrence[]} */
export function applied(/** @type {Occurrence[]} */ events, /** @type {Effect} */ effect, /** @type {string} */ me) {
  switch (effect.kind) {
    case 'add': return events.some((event) => idOf(event) === idOf(effect.event)) ? events : [...events, effect.event];
    case 'replace': return [...events.filter((event) => ![effect.id, idOf(effect.event)].includes(idOf(event))), effect.event];
    case 'drop': return events.filter((event) => idOf(event) !== effect.id);
    case 'drop-all': return events.filter((event) => event.id !== effect.eventId);
    // Le chiavi cominciano con la data: l'ordine del testo è quello del tempo.
    case 'drop-from': return events.filter((event) => event.id !== effect.eventId || (event.occurrence ?? '') < effect.occurrence);
    case 'answer': return events.map((event) => (event.id !== effect.eventId ? event
      : { ...event, guests: event.guests.map((guest) => (guest.user_id === me ? { ...guest, status: effect.status } : guest)) }));
  }
}

/**
 * @param {{ read: (from: string, to: string, tz: string) => Promise<Occurrence[]>, me: string, tz: string, signal: AbortSignal, onchange: () => void }} options
 *   `read` chiede al server i giorni compresi tra due date; `onchange`: c'è qualcosa di nuovo da disegnare
 */
export function openStore({ read, me, tz, signal, onchange }) {
  /** Quale versione dei dati si vuole: cresce quando qualcosa è cambiato, e i mesi rimasti indietro si richiedono. */
  let epoch = 1;
  /** I mesi che servono, e quello che si guarda: si comincia dai più vicini a lui. @type {{ near: number, months: Set<number> }} */
  let wanted = { near: 0, months: new Set() };
  /** @type {Map<number, { events: Occurrence[], epoch: number }>} */
  const months = new Map();
  /** I giorni già contati di ogni mese; si rifanno quando cambia qualcosa. @type {Map<number, Map<number, Entry[]>>} */
  const counted = new Map();
  /** @type {Map<number, { error: unknown, at: number }>} */
  const failures = new Map();
  /** @type {Set<{ from: number, to: number }>} */
  const running = new Set();
  /** Le modifiche fatte qui; `until`: da quale versione i dati le comprendono già. @type {{ effect: Effect, until: number }[]} */
  let patches = [];
  /** @type {Filter} */
  let filter = NONE;
  let answered = Date.now();
  /** @type {WeakMap<Occurrence, Entry>} */
  let entries = new WeakMap();

  const isRunning = (/** @type {number} */ month) => [...running].some(({ from, to }) => month >= from && month <= to);
  const changed = () => {
    counted.clear();
    onchange();
  };

  /** Chiede i mesi che mancano o sono superati. Si può chiamare quante volte si vuole: ciò che è già in viaggio non si ripete. */
  function load() {
    if (signal.aborted) return;
    const missing = [...wanted.months].sort((a, b) => a - b).filter((month) => month >= OLDEST && month <= NEWEST
      && (months.get(month)?.epoch ?? 0) < epoch && !isRunning(month) && !(Date.now() - (failures.get(month)?.at ?? -Infinity) < PATIENCE));
    const far = (/** @type {number} */ month) => Math.abs(month - wanted.near);
    /** @type {{ from: number, to: number }[]} */
    const windows = [];
    for (const month of missing) {
      const last = windows.at(-1);
      const most = last && Math.min(far(last.from), far(month)) > CLOSE ? MANY : FEW;
      if (last && last.to + 1 === month && month - last.from < most) last.to = month;
      else windows.push({ from: month, to: month });
    }
    const distance = (/** @type {{ from: number, to: number }} */ { from, to }) => Math.min(far(from), far(to));
    windows.sort((a, b) => distance(a) - distance(b));
    for (const window of windows.slice(0, Math.max(0, TOGETHER - running.size))) void fetch(window);
  }

  async function fetch(/** @type {{ from: number, to: number }} */ window) {
    const started = epoch;
    running.add(window);
    try {
      const events = await read(dayText(firstDay(window.from)), dayText(lastDay(window.to)), tz);
      answered = Date.now();
      for (const month of range(window.from, window.to)) {
        failures.delete(month);
        // Di un mese c'è al più una richiesta in viaggio: una risposta vecchia non ne copre mai una nuova.
        months.set(month, { epoch: started, events: events.filter((event) => entryOf(event).first <= lastDay(month) && entryOf(event).last >= firstDay(month)) });
      }
      forget();
    } catch (error) {
      if (signal.aborted) return;
      for (const month of range(window.from, window.to)) failures.set(month, { error, at: Date.now() });
    } finally {
      running.delete(window);
    }
    load();
    changed();
  }

  /** Lascia andare i mesi più lontani, e le modifiche che ormai tutti i mesi in memoria comprendono. */
  function forget() {
    const far = [...months.keys()].filter((month) => !wanted.months.has(month)).sort((a, b) => Math.abs(b - wanted.near) - Math.abs(a - wanted.near));
    for (const month of far.slice(0, Math.max(0, months.size - KEPT))) months.delete(month);
    const oldest = Math.min(...[...months.values()].map((month) => month.epoch));
    patches = patches.filter(({ until }) => until === Infinity || until > oldest);
  }

  function refresh() {
    epoch++;
    failures.clear();
    load();
  }

  function entryOf(/** @type {Occurrence} */ event) {
    let one = entries.get(event);
    if (!one) entries.set(event, (one = entry(event, tz)));
    return one;
  }
  /** Gli appuntamenti di un mese con le modifiche già fatte, senza guardare i filtri. */
  function eventsOf(/** @type {number} */ month) {
    const known = months.get(month);
    return known ? patches.reduce((events, { effect, until }) => (known.epoch < until ? applied(events, effect, me) : events), known.events) : [];
  }
  function daysOf(/** @type {number} */ month) {
    let days = counted.get(month);
    if (days) return days;
    days = new Map();
    const [first, last] = [firstDay(month), lastDay(month)];
    const seen = new Set();
    for (const event of eventsOf(month)) {
      const one = entryOf(event);
      if (seen.has(one.id) || !shows(filter, event)) continue;
      seen.add(one.id);
      for (let day = Math.max(first, one.first); day <= Math.min(last, one.last); day++) {
        const list = days.get(day);
        if (list) list.push(one);
        else days.set(day, [one]);
      }
    }
    for (const list of days.values()) list.sort(inDayOrder);
    counted.set(month, days);
    return days;
  }

  /** Ciò che c'è in un giorno, in ordine e senza ciò che i filtri nascondono. */
  const day = (/** @type {number} */ one) => daysOf(monthOf(one)).get(one) ?? NOTHING;

  return {
    load, refresh, day, entryOf,
    /** Il mese che si guarda, con i due vicini, e gli altri che servono. */
    want(/** @type {number} */ near, /** @type {number[]} */ others = []) {
      wanted = { near, months: new Set([near - 1, near, near + 1, ...others]) };
      load();
    },
    /** Se da un po' non arriva niente si rilegge; altrimenti basta riprovare ciò che non era arrivato. */
    wake: () => (Date.now() - answered > STALE ? refresh() : load()),
    /** Ciò che compare in almeno uno di questi giorni, una volta sola. @returns {Entry[]} */
    between: (/** @type {number} */ from, /** @type {number} */ to) => [...new Map(range(from, to).flatMap(day).map((one) => [one.id, one])).values()],
    isLoaded: (/** @type {number} */ month) => months.has(month),
    isEmpty: (/** @type {number} */ month) => months.has(month) && daysOf(month).size === 0,
    /** Perché un mese non si vede; `null` se si vede, o se sta ancora arrivando. */
    failure: (/** @type {number} */ month) => (months.has(month) ? null : failures.get(month)?.error ?? null),
    /** Una data tra quelle già arrivate. Senza chiave quella che darebbe il server: la prossima che non è finita, o l'ultima passata. */
    find(/** @type {string} */ id, /** @type {string | null} */ occurrence) {
      const dates = [...months.keys()].flatMap(eventsOf).filter((event) => event.id === id && event.access === 'full' && (occurrence === null || event.occurrence === occurrence)).map(entryOf)
        .sort((a, b) => a.start - b.start);
      return (dates.find((one) => one.end > Date.now()) ?? dates.at(-1))?.event;
    },
    /** Fa vedere subito una modifica. */
    show(/** @type {Effect} */ effect) {
      const patch = { effect, until: Infinity };
      patches = [...patches, patch];
      changed();
      return {
        /** Il server ha detto di sì: ciò che si chiede da adesso in poi la comprende già. */
        accept() {
          patch.until = epoch + 1;
          refresh();
        },
        undo() {
          patches = patches.filter((other) => other !== patch);
          changed();
        },
      };
    },
    use(/** @type {Filter} */ next) {
      filter = next;
      changed();
    },
    /** Chi guarda è in un altro fuso: ciò che si sa vale ancora, ma i giorni si rifanno. */
    move(/** @type {string} */ zone) {
      tz = zone;
      entries = new WeakMap();
      refresh();
      changed();
    },
  };
}
/** @typedef {ReturnType<typeof openStore>} Store */
