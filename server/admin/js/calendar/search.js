import { api } from '../api.js';
import { searchBox } from '../controls.js';
import { messageOf } from '../dialogs.js';
import { h, swap, throttle } from '../dom.js';
import { skeleton } from '../parts.js';
import { dayHeading, rowsOf } from './agenda.js';
import { keep } from './look.js';
import { inDayOrder } from './time.js';

// Cerca tra tutti gli appuntamenti che si possono leggere, passati e futuri. I filtri qui non valgono.

/** @typedef {import('./time.js').Entry} Entry */
/** Il server legge al più tante lettere. */
const LONGEST = 200;

/** Ciò che si è trovato, diviso per il giorno in cui comincia, dal passato al futuro. */
export function byDay(/** @type {Entry[]} */ entries) {
  const days = Map.groupBy([...entries].sort(inDayOrder), (one) => one.first);
  return [...days].sort(([a], [b]) => a - b).map(([day, rows]) => ({ day, rows }));
}

/** @param {import('./desk.js').Desk} desk */
export function openSearch(desk) {
  const { store } = desk;
  const gone = new AbortController();
  /** Ciò che si è trovato, e per quale testo: finché non arriva il nuovo resta il vecchio. @type {{ text: string, events: import('./time.js').Occurrence[] } | null} */
  let found = null;
  /** @type {unknown} */
  let error = null;
  let latest = 0;
  /** Per quale testo si è già scorso fino a oggi. */
  let shownFor = '';

  const box = searchBox({ label: 'Titolo, luogo o note', value: desk.search() ?? '', id: 'cerca-appuntamenti', onsearch: (text) => desk.seek(text.slice(0, LONGEST)) });
  box.input.addEventListener('keydown', (/** @type {KeyboardEvent} */ event) => {
    // Esc svuota il campo; se è già vuoto, si torna al calendario.
    if (event.key === 'Escape' && !event.defaultPrevented && !box.input.value) desk.leaveSearch();
  });
  const state = h('div', { class: 'cal-state', 'aria-live': 'polite' });
  const list = h('div');
  const scroller = h('div', { class: 'cal-agenda' }, list);
  const element = h('div', { class: 'cal-view' }, h('div', { class: 'cal-seek' }, box.element), state, scroller);

  async function read() {
    const text = desk.search() ?? '';
    const turn = ++latest;
    error = null;
    if (!text) {
      found = null;
      return draw();
    }
    try {
      const { items } = await api.get(`/calendar/search?${new URLSearchParams({ query: text })}`, gone.signal);
      if (turn !== latest) return;
      found = { text, events: items };
    } catch (problem) {
      if (turn !== latest || gone.signal.aborted) return;
      // Se per questo testo i risultati ci sono già restano: era solo un aggiornamento.
      if (found?.text !== text) error = problem;
    }
    draw();
  }

  let asked = '';
  let drawn = '';
  function draw() {
    const text = desk.search() ?? '';
    if (text !== asked) {
      asked = text;
      box.value = text;
      void read();
    }
    const groups = text && !error && found ? byDay(found.events.map(store.entryOf)) : [];
    const now = !text ? 'vuoto' : error ? messageOf(error) : groups.length ? '' : found?.text === text ? `niente ${text}` : 'attesa';
    if (now !== drawn) {
      drawn = now;
      swap(state, now === 'vuoto' ? [h('p', { class: 'cal-lead' }, 'Cerca negli appuntamenti'), h('p', { class: 'hint' }, 'Di quelli che si ripetono vedi la prossima data.')]
        : now === 'attesa' ? skeleton(5)
          : error ? [h('p', { class: 'cal-lead', role: 'alert' }, now), h('button', { type: 'button', onclick: () => void read() }, 'Riprova')]
            : now && [h('p', { class: 'cal-lead' }, `Nessun appuntamento con “${text}”`), h('p', { class: 'hint' }, 'Controlla come è scritto, o cerca una parola sola.')]);
    }
    scroller.hidden = !groups.length;
    keep(list, groups.map(({ day, rows }) => {
      const id = `trovato-${day}`;
      return {
        key: id, sign: desk.words().heading(day), make: () => h('section', { class: 'cal-group', 'aria-labelledby': id }, dayHeading(desk, day, id), h('ul')),
        place: (/** @type {HTMLElement} */ group) => keep(/** @type {HTMLElement} */ (group.lastElementChild), rowsOf(desk, day, rows, 'c')),
      };
    }));
    if (!groups.length || !found || found.text === shownFor) return;
    // Dal passato al futuro: si comincia a leggere da oggi.
    shownFor = found.text;
    const next = groups.findIndex(({ day }) => day >= desk.today());
    const group = next > 0 ? list.children[next] : null;
    scroller.scrollTop = group ? scroller.scrollTop + group.getBoundingClientRect().top - scroller.getBoundingClientRect().top : 0;
  }
  desk.context.live.on(['calendar'], throttle(() => void (asked && read()), () => 250), gone.signal);
  return { element, draw, stop: () => gone.abort(), start: () => box.input.focus() };
}
