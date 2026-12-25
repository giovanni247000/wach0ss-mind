import { dragged, minuteAt } from './layout.js';
import { DAY_MINUTES, HOUR, MINUTE, instant } from './time.js';

// Trascinare tra le ore: spostare, allungare, creare. Con il mouse si comincia appena ci si muove; con un dito si tiene fermo un momento, così scorrere resta scorrere.

/** @typedef {import('./time.js').Entry} Entry */
/**
 * La sagoma di ciò che si sta trascinando. `entry`: ciò che si sposta, o `null` se è nuovo; `handles`: lasciata lì da un dito, con le due maniglie.
 * @typedef {{ entry: Entry | null, start: number, end: number, handles: boolean }} Ghost
 */
/**
 * Ciò che si ha in mano: che parte, com'era, da che minuto lo si è preso.
 * @typedef {{ id: number, entry: Entry | null, part: 'body' | 'start' | 'end' | 'new', times: { start: number, end: number }, from: number, moved: boolean, touch: boolean }} Held
 */
/** La griglia di adesso. @typedef {{ tz: string, first: number, days: number, width: number, hour: number }} Plane */

/** Più fermo di così è un clic. */
const STILL = 4;
/** Con un dito: quanto si aspetta prima di sollevare, e quanto può tremare intanto. */
const [HOLD, TREMOR] = [350, 10];
/** A meno di così dal bordo le ore scorrono da sole, fino a tanti pixel al secondo. */
const [EDGE, FASTEST] = [56, 520];
/** Un dito che attraversa di lato almeno tanto spazio volta pagina. */
const SWIPE = 60;

/** Le ore scelte passando con il mouse su uno spazio vuoto: dalla mezz'ora premuta al quarto d'ora più vicino a dove si è, nello stesso giorno. */
export function stretched(/** @type {number} */ pressed, /** @type {number} */ pointer) {
  const day = Math.floor(pressed / DAY_MINUTES) * DAY_MINUTES;
  const half = Math.floor(pressed / 30) * 30;
  const at = Math.min(Math.max(Math.round(pointer / 15) * 15, day), day + DAY_MINUTES);
  return { start: Math.min(half, at), end: Math.max(half + 30, at) };
}

/**
 * @param {{
 *   columns: HTMLElement, scroller: HTMLElement, signal: AbortSignal, plane: () => Plane, canAdd: () => boolean, entryOf: (element: Element) => Entry | undefined, redraw: () => void,
 *   press: (minute: number) => void, move: (entry: Entry, times: { start: number, end: number }) => Promise<void>, create: (times: { start: number, end: number }) => Promise<void>,
 * }} options `entryOf`: l'appuntamento di un riquadro; `press`: si è premuta un'ora vuota, in minuti dalla mezzanotte del primo giorno
 */
export function openDrag({ columns, scroller, signal, plane, canAdd, entryOf, redraw, press, move, create }) {
  /** @type {Ghost | null} */
  let ghost = null;
  /** @type {Held | null} */
  let held = null;
  /** Premuto, ma ancora fermo. @type {{ id: number, x: number, y: number, touch: boolean, target: Element, timer?: ReturnType<typeof setTimeout> } | null} */
  let pressed = null;
  let [x, y] = [0, 0];
  /** Il clic che il browser manda dopo un trascinamento non è un clic. */
  let quiet = false;
  let frame = 0;
  /** I pezzi di pixel che lo scorrimento ai bordi non ha ancora fatto: andando piano, da soli si perderebbero. */
  let owed = 0;

  const minute = () => {
    const box = columns.getBoundingClientRect();
    return minuteAt(x - box.left, y - box.top, { ...plane(), top: 0 });
  };

  function lift(/** @type {Element} */ target, /** @type {number} */ id, /** @type {boolean} */ touch) {
    const from = minute();
    const { tz, first } = plane();
    if (ghost?.handles) {
      const part = /** @type {'start' | 'end' | undefined} */ (/** @type {HTMLElement | null} */ (target.closest('[data-edge]'))?.dataset.edge) ?? 'body';
      held = { id, entry: ghost.entry, part, times: ghost, from, moved: false, touch };
      ghost = { ...ghost, handles: false };
      return true;
    }
    const block = target.closest('[data-entry]');
    const entry = block ? entryOf(block) ?? null : null;
    if (block ? !entry?.event.can.edit || entry.event.access === 'busy' : !canAdd() || target.closest('button')) return false;
    if (entry) {
      const part = touch ? 'body' : /** @type {'start' | 'end' | undefined} */ (/** @type {HTMLElement | null} */ (target.closest('[data-edge]'))?.dataset.edge) ?? 'body';
      held = { id, entry, part, times: { start: entry.start, end: entry.end }, from, moved: false, touch };
      ghost = { entry, start: entry.start, end: entry.end, handles: false };
    } else {
      // Con il mouse si disegna la durata; con un dito si sposta un'ora intera, che altrimenti starebbe nascosta sotto.
      const start = instant(tz, first, Math.floor(from / 30) * 30);
      held = { id, entry: null, part: touch ? 'body' : 'new', times: { start, end: start + HOUR }, from, moved: !touch, touch };
      ghost = { entry: null, start, end: start + (touch ? HOUR : 30 * MINUTE), handles: false };
    }
    return true;
  }

  function follow() {
    if (!held || !ghost) return;
    const { tz, first, days } = plane();
    const { entry, part, times, from } = held;
    let next;
    if (part === 'new') {
      const span = stretched(from, minute());
      next = { start: instant(tz, first, span.start), end: instant(tz, first, span.end) };
    } else next = dragged(part, times, from, minute(), { tz, eventTz: entry?.event.tz ?? tz, first, days });
    if (next.start === ghost.start && next.end === ghost.end) return;
    held.moved = true;
    ghost = { ...ghost, ...next };
    redraw();
  }

  /** Vicino a un bordo le ore scorrono da sole, tanto più in fretta quanto più ci si va dentro. */
  function creep(/** @type {number} */ before) {
    frame = requestAnimationFrame((now) => {
      if (!held) return;
      const box = scroller.getBoundingClientRect();
      const head = scroller.firstElementChild?.getBoundingClientRect().height ?? 0;
      const into = (/** @type {number} */ distance) => Math.min(1, Math.max(0, (EDGE - distance) / EDGE));
      const speed = into(box.bottom - y) - into(y - box.top - head);
      if (speed) {
        owed += speed * FASTEST * Math.min(50, now - before) / 1000;
        const whole = Math.trunc(owed);
        owed -= whole;
        scroller.scrollTop += whole;
        follow();
      }
      creep(now);
    });
  }
  function start(/** @type {Element} */ target, /** @type {number} */ id, /** @type {boolean} */ touch) {
    pressed = null;
    if (!lift(target, id, touch)) return;
    quiet = true;
    columns.setPointerCapture(id);
    follow();
    redraw();
    creep(performance.now());
  }
  function release() {
    cancelAnimationFrame(frame);
    clearTimeout(pressed?.timer);
    held = pressed = null;
  }
  function cancel() {
    release();
    if (!ghost) return;
    ghost = null;
    redraw();
  }
  /** La sagoma resta al posto nuovo finché non si sa com'è andata, o finché lì non c'è già l'appuntamento. */
  function land(/** @type {Promise<void>} */ outcome) {
    const mine = ghost;
    void outcome.finally(() => {
      if (ghost === mine) cancel();
    });
  }
  function drop() {
    const last = held;
    release();
    if (!last || !ghost) return;
    const { start, end, entry } = ghost;
    if (!last.moved && last.touch) {
      // Un dito che non si è mosso ha solo sollevato: adesso si può spostare con calma, o allungare.
      if (entry) ghost = { ...ghost, handles: true };
      else land(create({ start, end }));
      return redraw();
    }
    if (!entry) return land(create({ start, end }));
    if (start === entry.start && end === entry.end) return cancel();
    land(move(entry, { start, end }));
  }

  /** @type {Record<string, (event: any) => void>} */
  const listeners = {
    pointerdown(event) {
      quiet = false;
      if (held || event.button !== 0 || !event.isPrimary) return;
      [x, y] = [event.clientX, event.clientY];
      const touch = event.pointerType === 'touch';
      const target = /** @type {Element} */ (event.target);
      if (ghost?.handles) {
        if (target.closest('[data-ghost]')) return start(target, event.pointerId, touch);
        cancel();
        quiet = true;
        return;
      }
      if (ghost) return; // si aspetta ancora la risposta su quello di prima
      pressed = { id: event.pointerId, x, y, touch, target };
      if (touch) pressed.timer = setTimeout(() => start(target, event.pointerId, true), HOLD);
    },
    pointermove(event) {
      [x, y] = [event.clientX, event.clientY];
      if (held?.id === event.pointerId) return follow();
      if (!pressed || pressed.id !== event.pointerId) return;
      const far = Math.hypot(x - pressed.x, y - pressed.y);
      if (pressed.touch) {
        if (far > TREMOR) clearTimeout(pressed.timer);
      } else if (far >= STILL) {
        // Si prende dove si è premuto, non dove si è arrivati nel frattempo.
        const { target, x: startX, y: startY } = pressed;
        [x, y] = [startX, startY];
        start(target, event.pointerId, false);
        [x, y] = [event.clientX, event.clientY];
        follow();
      }
    },
    pointerup(event) {
      if (held?.id === event.pointerId) return drop();
      release();
    },
    pointercancel(event) {
      if (held?.id === event.pointerId) cancel();
      else if (pressed?.id === event.pointerId) release();
    },
    touchmove(event) {
      if (held) event.preventDefault();
    },
    contextmenu(event) {
      // Tenere premuto un dito apre anche il menu del browser.
      if (ghost || pressed?.touch) event.preventDefault();
      // Con Ctrl e clic lo apre il pulsante sinistro, e il rilascio può restare al menu: non si sta più trascinando.
      else release();
    },
    click(event) {
      if (quiet) return void (quiet = false);
      const target = /** @type {Element} */ (event.target);
      if (target.closest('button') || target.closest('[data-entry]')) return;
      [x, y] = [event.clientX, event.clientY];
      if (canAdd()) press(minute());
    },
  };
  for (const [type, work] of Object.entries(listeners)) columns.addEventListener(type, work, { signal, passive: false });
  // Prima che il clic arrivi al riquadro su cui si è lasciato. Quello di un tasto, dove `detail` è zero, non viene da lì.
  columns.addEventListener('click', (event) => void (quiet && event.detail !== 0 && event.stopPropagation()), { signal, capture: true });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !ghost || (!held && !ghost.handles)) return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  }, { signal, capture: true });
  signal.addEventListener('abort', release, { once: true });

  return {
    ghost: () => ghost, cancel,
    /** La sagoma di un'ora premuta, finché è aperto il suo modulo. */
    outline(/** @type {{ start: number, end: number }} */ times, /** @type {Promise<void>} */ outcome) {
      ghost = { entry: null, ...times, handles: false };
      redraw();
      land(outcome);
    },
    /** Al posto della sagoma c'è già l'appuntamento. */
    settle() {
      if (ghost && !held) ghost = null;
    },
  };
}

/** Un dito che passa di lato volta pagina, come nell'app. */
export function swipes(/** @type {HTMLElement} */ element, /** @type {(step: number) => void} */ turn) {
  /** @type {{ id: number, x: number, y: number } | null} */
  let from = null;
  element.addEventListener('pointerdown', (event) => void (from = event.pointerType === 'touch' && event.isPrimary ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null));
  element.addEventListener('pointerup', (event) => {
    const start = from;
    from = null;
    if (start?.id !== event.pointerId) return;
    const [across, along] = [event.clientX - start.x, event.clientY - start.y];
    if (Math.abs(across) > SWIPE && Math.abs(across) > 2 * Math.abs(along)) turn(across < 0 ? 1 : -1);
  });
}
