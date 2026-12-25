import { h } from '../dom.js';
import { counted } from '../format.js';
import { playButtons } from './hero.js';
import { noTracks } from './home.js';
import { TRACK_SORTS } from './order.js';
import { plainRow, rowsOf } from './rows.js';
import { openTable } from './table.js';
import { openTools } from './tools.js';
import { Tracks } from './tracks.js';

// Tutti i brani, nell'ordine che si vuole. Ne possono essere arrivati migliaia: si leggono scorrendo.

/** @param {import('./desk.js').Desk} desk @param {import('./desk.js').Opening} opening @returns {import('./desk.js').Screen} */
export function openSongs(desk, { view: first, words: start, rows, room, signal }) {
  const { library } = desk;
  let [view, words] = [first, start];
  /** @type {Tracks | null} */
  let tracks = null;
  /** Quelli di prima, finché non arriva la risposta alle parole nuove. @type {Tracks | null} */
  let old = null;
  let isMoved = false;
  const shown = () => /** @type {Tracks} */ (tracks?.ready || tracks?.error || !old ? tracks : old);

  const tools = openTools({
    label: 'Cerca un brano', words, orders: TRACK_SORTS, order: () => view.sort, pick: (sort) => room.change({ sort }),
    find(text) {
      room.write(text);
      words = text;
      ask();
      void refresh();
      draw();
    },
  });
  const table = openTable(desk, { label: 'Brani', look: { hasAlbum: true }, room, signal, waiting: 12, listing: () => shown().listing('brani'), all: () => shown().all() });
  const element = h('div', {}, h('div', { class: 'music-bar' }, tools.element, table.bar), table.element);

  /** Cambia ciò che si chiede. */
  function ask() {
    const { sort, classId } = view;
    const next = desk.list(`brani ${sort} ${classId} ${words}`, () => new Tracks({ words, classId, sort }));
    // Di un'altra classe non deve restare nulla sotto gli occhi.
    if (tracks?.ready) old = tracks;
    if (old && old.classId !== classId) old = null;
    tracks?.leave();
    isMoved = tracks !== null;
    tracks = next;
    tracks.onchange = draw;
  }
  /** La prima volta arrivano anche le righe che servono per ritrovarsi dove si era. */
  let count = rows;
  function refresh() {
    const reading = tracks?.read(count);
    count = 0;
    return reading;
  }
  function retry() {
    if (tracks) tracks.error = null;
    draw();
    void refresh();
  }

  function draw() {
    const now = shown();
    if (now === tracks) old = null;
    tools.draw(now.ready && !now.items.length && !words);
    table.draw({
      parts: [{ id: 'brani', rows: rowsOf(now.items, plainRow) }], ready: now.ready, error: now.error, retry, stuck: now.stuck, more: now.hasMore ? () => void now.more() : null,
      blank: () => (words ? { title: `Nessun risultato per “${words}”` } : noTracks(desk, room)), isStale: now !== tracks, isNew: isMoved && now === tracks,
    });
    if (now === tracks) isMoved = false;
    room.onchange();
  }
  signal.addEventListener('abort', () => tracks?.leave());
  ask();

  /** Quanti sono si dice solo se si sa: l'elenco è completo, oppure è quello di tutta la musica. Il posto resta: mentre si scrive l'elenco non deve saltare. */
  const total = () => {
    const now = shown();
    return now.ready && !now.hasMore ? now.items.length : words || view.classId ? null : library.count;
  };
  return {
    element, draw, refresh, table, fields: [table.field],
    show(next) {
      const isOther = next.sort !== view.sort || next.classId !== view.classId;
      view = next;
      if (isOther) {
        ask();
        void refresh();
      }
      draw();
    },
    heading: () => ({
      title: 'Brani', path: [[desk.href({ place: 'home' }), 'Musica']], facts: total(), about: () => (total() ? counted(/** @type {number} */ (total()), 'brano', 'brani') : '\u00a0'),
      offer: shown().items.length > 0, actions: () => playButtons(shown().items.length > 0, (shuffle) => desk.play(() => shown().listing('brani'), shuffle)),
    }),
    get isReady() {
      return !!tracks?.ready;
    },
    get rows() {
      return shown().items.length;
    },
  };
}
