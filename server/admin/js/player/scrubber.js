import { h } from '../dom.js';
import { counted, length } from '../format.js';

// Il tempo del brano: dove si è, quanto manca, e una barra da trascinare. Si salta al rilascio.

/** @typedef {import('./playback.js').Playback} Playback */

/** Più ci si allontana dalla barra, più il movimento è fine: serve a ritrovare un punto preciso in un brano di un'ora. @type {[limit: number, pace: number, name: string][]} */
const PACES = [[50, 1, 'Scorrimento veloce'], [100, 0.5, 'A metà velocità'], [150, 0.25, 'A un quarto di velocità'], [Infinity, 0.1, 'Scorrimento preciso']];
export const paceAt = (/** @type {number} */ distance) => /** @type {[number, number, string]} */ (PACES.find(([limit]) => Math.abs(distance) < limit));

const list = new Intl.ListFormat('it');
/** «2 minuti e 41 secondi». */
export function spoken(/** @type {number} */ seconds) {
  const [hours, minutes, rest] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  const parts = [hours && counted(hours, 'ora', 'ore'), minutes && counted(minutes, 'minuto', 'minuti'), (rest || seconds < 60) && counted(rest, 'secondo', 'secondi')];
  return list.format(parts.filter((part) => !!part).map(String));
}

/** @param {Playback} playback @param {AbortSignal} signal @returns {HTMLElement} */
export function scrubber(playback, signal) {
  const [past, left] = [h('span', { class: 'scrub-past' }), h('span', { class: 'scrub-left' })];
  const note = h('span', { class: 'scrub-note' });
  const track = h('div', { class: 'scrub-track', role: 'slider', tabindex: 0, 'aria-label': 'Posizione nel brano', 'aria-valuemin': 0 },
    h('span', { class: 'scrub-line' }), h('span', { class: 'scrub-knob' }));
  /**
   * Mentre si trascina: il punto a cui si salterà, dov'era il puntatore e da dove è partito.
   * Il passo ha un nome solo se ci si muove davvero: un clic non lo fa lampeggiare.
   * @type {{ at: number, x: number, from: number, name: string } | null}
   */
  let drag = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;

  const write = (/** @type {HTMLElement} */ element, /** @type {string} */ text) => {
    if (element.textContent !== text) element.textContent = text;
  };
  /** A secondi interi: i due tempi scattano insieme, e la loro somma è sempre la durata. */
  const times = () => {
    const whole = Math.floor(playback.duration);
    return { whole, now: Math.max(0, Math.floor(drag?.at ?? playback.position)) };
  };
  function draw() {
    const { duration } = playback;
    const { whole, now } = times();
    write(past, length(now));
    write(left, whole ? `-${length(Math.max(0, whole - now))}` : '--:--');
    track.style.setProperty('--n', String(duration ? Math.min(1, (drag?.at ?? playback.position) / duration) : 0));
    write(note, drag?.name ?? playback.waiting);
    note.classList.toggle('scrub-pace', !!drag?.name);
    note.classList.toggle('scrub-wait', !drag && !!playback.waiting);
  }
  /** Non a ogni secondo che passa: chi ascolta con un lettore di schermo sentirebbe solo numeri. */
  function say() {
    const { whole, now } = times();
    track.setAttribute('aria-valuemax', String(whole));
    track.setAttribute('aria-valuenow', String(Math.min(now, whole)));
    track.setAttribute('aria-valuetext', playback.waiting || (whole ? `${spoken(now)} di ${spoken(whole)}` : spoken(now)));
  }
  /** Ogni volta che la barra si sposta di un punto, e abbastanza spesso perché i secondi siano regolari. Finché non si sa quanto dura il brano, o la barra non si vede, non c'è un punto. */
  function tick() {
    clearTimeout(timer);
    draw();
    if (playback.running && !signal.aborted) timer = setTimeout(tick, Math.min(250, Math.max(30, (1000 * playback.duration) / playback.speed / track.clientWidth) || 250));
  }

  const over = () => {
    drag = null;
    tick();
  };
  track.addEventListener('pointerdown', (/** @type {PointerEvent} */ event) => {
    if (event.button !== 0 || !playback.duration) return;
    const { left: start, width } = track.getBoundingClientRect();
    track.setPointerCapture(event.pointerId);
    drag = { at: Math.min(1, Math.max(0, (event.clientX - start) / width)) * playback.duration, x: event.clientX, from: event.clientX, name: '' };
    draw();
  });
  track.addEventListener('pointermove', (/** @type {PointerEvent} */ { clientX, clientY }) => {
    if (!drag) return;
    const { top, height, width } = track.getBoundingClientRect();
    const [, pace, name] = paceAt(clientY - top - height / 2);
    const isMoving = drag.name || pace < 1 || Math.abs(clientX - drag.from) > 3;
    drag = { ...drag, at: Math.min(playback.duration, Math.max(0, drag.at + ((clientX - drag.x) / width) * playback.duration * pace)), x: clientX, name: isMoving ? name : '' };
    draw();
  });
  track.addEventListener('pointerup', () => {
    if (drag) playback.seek(drag.at);
    over();
  });
  track.addEventListener('pointercancel', over);
  track.addEventListener('keydown', (/** @type {KeyboardEvent} */ event) => {
    const step = Math.max(5, playback.duration / 20);
    const by = { ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step, Home: -Infinity, End: Infinity }[event.key];
    if (by === undefined || !playback.duration) return;
    event.preventDefault();
    playback.skip(by);
  });
  track.addEventListener('focus', say);
  const redraw = () => {
    say();
    tick();
  };
  redraw();
  playback.changes.on(redraw, signal);
  return h('div', { class: 'scrub' }, past, track, left, note);
}
