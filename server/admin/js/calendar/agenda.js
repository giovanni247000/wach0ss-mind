import { messageOf } from '../dialogs.js';
import { h, swap } from '../dom.js';
import { skeleton } from '../parts.js';
import { NONE } from './filters.js';
import { emptyRow, keep, nowRow, row } from './look.js';
import { LIMITS, firstDay, lastDay, monthOf } from './store.js';

// L'agenda: tutti i giorni in un elenco solo, verso il passato e verso il futuro. I mesi si aggiungono avvicinandosi ai bordi, anche sopra, e ciò che si legge non si muove.

/** @typedef {import('./time.js').Entry} Entry */
/** @typedef {import('./look.js').Item} Item */
/** Un giorno con le sue righe, dove `now` è l'ora di adesso; o più giorni vuoti in una riga sola, con il giorno del prossimo appuntamento. */
/** @typedef {{ kind: 'day', day: number, rows: (Entry | 'now' | 'empty')[] } | { kind: 'gap', from: number, to: number, next: number | null }} Section */

/** Dopo tanti mesi vuoti di fila si smette di cercare da soli. */
const QUIET = 6;
/** Quanto elenco si tiene oltre ciò che si vede, in altezze della finestra. Quello più lontano si lascia, e tornando si ritrova già in memoria; ma un anno con tre appuntamenti ci sta tutto. */
const SPARE = 4;
const [OLDEST, NEWEST] = [monthOf(LIMITS.first), monthOf(LIMITS.last)];
/** Al più tanti mesi alla volta. */
const YEAR = 12;

const monthsIn = (/** @type {{ from: number, to: number }} */ { from, to }) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/**
 * I giorni caricati diventano un elenco: quelli con qualcosa, oggi e quello scelto; i vuoti di seguito in una riga sola.
 * @param {number} from
 * @param {number} to
 * @param {{ today: number, focus: number, now: number, events: (day: number) => Entry[] }} options `events`: già in ordine
 */
export function agenda(from, to, { today, focus, now, events }) {
  /** @type {Section[]} */
  const sections = [];
  /** @type {number | null} */
  let gap = null;
  const close = (/** @type {number} */ day, /** @type {number | null} */ next) => {
    if (gap !== null) sections.push({ kind: 'gap', from: gap, to: day - 1, next });
    gap = null;
  };
  for (let day = from; day <= to; day++) {
    const entries = events(day);
    if (!entries.length && day !== today && day !== focus) {
      gap ??= day;
      continue;
    }
    close(day, entries.length ? day : null);
    /** @type {(Entry | 'now' | 'empty')[]} */
    const rows = entries.length ? [...entries] : ['empty'];
    if (day === today && entries.length) {
      // L'ora di adesso sta prima del primo che deve ancora cominciare.
      const next = entries.findIndex((one) => !one.banner && one.start > now);
      rows.splice(next < 0 ? rows.length : next, 0, 'now');
    }
    sections.push({ kind: 'day', day, rows });
  }
  close(to + 1, null);
  return sections;
}

/** Le righe di un giorno, pronte da mettere in un elenco. @returns {Item[]} */
export const rowsOf = (/** @type {import('./desk.js').Desk} */ desk, /** @type {number} */ day, /** @type {(Entry | 'now' | 'empty')[]} */ rows, /** @type {string} */ prefix) =>
  rows.map((one) => (one === 'now' ? nowRow(desk) : one === 'empty' ? emptyRow(day) : row(desk, one, day, prefix)));

/** "Oggi · venerdì 25 dicembre": sopra i giorni di un elenco. */
export function dayHeading(/** @type {import('./desk.js').Desk} */ desk, /** @type {number} */ day, /** @type {string} */ id) {
  const [near, date] = desk.words().heading(day).split(' · ');
  return h('h2', { id, class: 'cal-heading', 'data-today': day === desk.today() ? '' : null },
    date ? [h('span', { class: 'cal-near' }, near), h('span', { class: 'cal-dot' }, ' · '), h('span', {}, date)] : h('span', {}, near));
}

/** @param {import('./desk.js').Desk} desk */
export function openAgenda(desk) {
  const { store } = desk;
  const near = () => monthOf(desk.chosen().day);
  let range = { from: near() - 1, to: near() + 1 };
  /** L'ultima scelta già portata in cima. */
  let followed = -1;
  /** Dove l'elenco è stato portato da qui: uno scorrimento che finisce lì non l'ha fatto nessuno. */
  let expected = 0;

  const [before, after] = [h('div', { class: 'cal-edge' }), h('div', { class: 'cal-edge' })];
  const list = h('div');
  const room = h('div');
  const state = h('div', { class: 'cal-state' });
  const scroller = h('div', { class: 'cal-agenda', onscroll: () => scrolled() }, before, list, after, room);
  const element = h('div', { class: 'cal-view' }, state, scroller);

  /** I mesi arrivati, senza buchi, attorno a quello scelto; `null` se manca proprio lui. */
  function loaded() {
    let [from, to] = [near(), near()];
    if (!store.isLoaded(from)) return null;
    while (from > range.from && store.isLoaded(from - 1)) from--;
    while (to < range.to && store.isLoaded(to + 1)) to++;
    return { from, to };
  }
  /** Che cosa c'è oltre un capo dell'elenco: altri mesi da caricare scorrendo, mesi in arrivo, un lungo vuoto, la fine del calendario, o un errore. */
  function edge(/** @type {-1 | 1} */ step, /** @type {{ from: number, to: number }} */ shown) {
    const [last, bound] = step < 0 ? [shown.from, range.from] : [shown.to, range.to];
    if (last !== bound) return store.failure(last + step) ? 'failed' : 'loading';
    if (last === (step < 0 ? OLDEST : NEWEST)) return 'end';
    return Array.from({ length: QUIET }, (_, i) => last - i * step).every((month) => month >= shown.from && month <= shown.to && store.isEmpty(month)) ? 'quiet' : 'more';
  }
  /** Allunga l'elenco da un capo, e dall'altro lascia i mesi ormai lontani. */
  function extend(/** @type {-1 | 1} */ step, /** @type {number} */ months) {
    const [all, far] = [groups(), SPARE * scroller.clientHeight];
    if (step < 0) {
      const last = all.findLast((group) => topOf(group) < scroller.clientHeight + far);
      const to = last && last !== all.at(-1) ? Math.max(near() + 1, monthOf(Number(last.dataset.day))) : NEWEST;
      range = { from: Math.max(OLDEST, range.from - months), to: Math.min(range.to, to) };
    } else {
      const first = all.find((group) => topOf(group) + group.offsetHeight > -far);
      const from = first && first !== all[0] ? Math.min(near() - 1, monthOf(Number(first.dataset.day))) : OLDEST;
      range = { from: Math.max(range.from, from), to: Math.min(NEWEST, range.to + months) };
    }
    draw();
  }
  function drawEdge(/** @type {HTMLElement} */ place, /** @type {-1 | 1} */ step, /** @type {{ from: number, to: number }} */ shown) {
    const what = edge(step, shown);
    if (place.dataset.state === what) return;
    place.dataset.state = what;
    swap(place, what === 'more' || what === 'loading' ? h('span', { class: 'cal-spinner', 'aria-hidden': true })
      : what === 'quiet' ? h('button', { type: 'button', class: 'quiet', onclick: () => extend(step, QUIET) }, step < 0 ? 'Cerca più indietro' : 'Cerca più avanti')
        : what === 'failed' && [
          h('p', { class: 'hint' }, messageOf(store.failure((step < 0 ? shown.from : shown.to) + step))), h('button', { type: 'button', class: 'quiet', onclick: () => store.refresh() }, 'Riprova'),
        ]);
  }

  const groups = () => /** @type {HTMLElement[]} */ ([...list.children]);
  const topOf = (/** @type {Element} */ group) => group.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  /** La prima parte che si vede, tra tutte o solo tra i giorni. */
  const firstShown = (/** @type {string} */ kind = '*') => groups().find((group) => group.matches(kind) && topOf(group) + group.offsetHeight > 24);
  /** Porta l'elenco a un punto. In fondo si lascia lo spazio per arrivarci anche se sotto c'è poco, e niente di più. */
  function jump(/** @type {number} */ top) {
    room.style.setProperty('height', `${Math.max(0, Math.ceil(top + scroller.clientHeight - scroller.scrollTop - topOf(room)))}px`);
    if (Math.abs(scroller.scrollTop - top) <= .5) return;
    scroller.scrollTop = top;
    expected = scroller.scrollTop;
  }

  function scrolled() {
    more();
    if (Math.abs(scroller.scrollTop - expected) < 2 || desk.opened()) return;
    expected = -1;
    const first = firstShown();
    if (!first) return;
    // Di un lungo vuoto conta la fine: l'inizio può essere mesi più indietro di ciò che si guarda.
    const next = first.matches('.cal-gap') ? /** @type {HTMLElement | null} */ (first.nextElementSibling) : null;
    desk.pick(next ? Number(next.dataset.day) - 1 : Number(first.dataset.day), { by: 'agenda' });
  }
  /** Vicino a un bordo si chiedono altri mesi: due, o dove c'è poco quanti ne servono, a occhio, per riempire ciò che manca. */
  function more() {
    const shown = loaded();
    const { clientHeight: height, scrollTop: above } = scroller;
    if (!shown) return;
    const [reach, below] = [2 * height, topOf(room) - height];
    const months = (/** @type {number} */ missing) => Math.min(YEAR, Math.max(2, Math.ceil((shown.to - shown.from + 1) * missing / (above + height + below))));
    if (above < reach && edge(-1, shown) === 'more') extend(-1, months(reach - above));
    else if (below < reach && edge(1, shown) === 'more') extend(1, months(reach - below));
  }

  /** Dove sta un giorno, per portarlo in cima. */
  const placeOf = (/** @type {number} */ day) => {
    const group = groups().findLast((one) => Number(one.dataset.day) <= day);
    return group ? topOf(group) + scroller.scrollTop : null;
  };

  function sections(/** @type {{ from: number, to: number }} */ shown) {
    const all = agenda(firstDay(shown.from), lastDay(shown.to), { today: desk.today(), focus: desk.focus(), now: desk.now(), events: store.day });
    return all.map((section) => {
      if (section.kind === 'gap') {
        const text = desk.words().gap(section.from, section.to, section.next);
        return { key: `v-${section.from}`, sign: text, make: () => h('p', { class: 'cal-gap', 'data-day': section.from }, text) };
      }
      const id = `giorno-${section.day}`;
      return {
        key: id, sign: desk.words().heading(section.day),
        make: () => h('section', { class: 'cal-group', 'aria-labelledby': id, 'data-day': section.day }, dayHeading(desk, section.day, id), h('ul')),
        place: (/** @type {HTMLElement} */ group) => keep(/** @type {HTMLElement} */ (group.lastElementChild), rowsOf(desk, section.day, section.rows, 'a')),
      };
    });
  }

  function draw() {
    const chosen = desk.chosen();
    // Un giorno fuori dall'elenco: si riparte da lì.
    if (near() < range.from || near() > range.to) range = { from: near() - 1, to: near() + 1 };
    desk.also('agenda', monthsIn(range));
    const shown = loaded();
    // Vuoti tutti i mesi, e ai due capi si è già smesso di cercare.
    const isBarren = shown !== null && monthsIn(shown).every(store.isEmpty) && [edge(-1, shown), edge(1, shown)].every((what) => what === 'quiet' || what === 'end');
    drawState(shown === null, isBarren);
    scroller.hidden = shown === null || isBarren;
    if (!shown || isBarren) return;
    // Il segno per non muovere ciò che si legge è un giorno: più giorni vuoti sono una riga sola, che cambia quando se ne aggiungono altri.
    const anchor = firstShown('section');
    const at = anchor ? topOf(anchor) : 0;
    keep(list, sections(shown));
    drawEdge(before, -1, shown);
    drawEdge(after, 1, shown);
    const isNew = chosen.stamp !== followed && chosen.by !== 'agenda';
    followed = chosen.stamp;
    const still = anchor?.isConnected ? anchor : anchor && groups().find((group) => group.dataset.day === anchor.dataset.day);
    jump((isNew ? placeOf(chosen.day) : null) ?? scroller.scrollTop + (still ? topOf(still) - at : 0));
    more();
  }

  let drawn = '';
  /** Al posto dell'elenco: sta arrivando, non è arrivato, o non c'è proprio niente. */
  function drawState(/** @type {boolean} */ isMissing, /** @type {boolean} */ isBarren) {
    const error = isMissing ? store.failure(near()) : null;
    const now = error ? messageOf(error) : isMissing ? 'attesa' : isBarren ? `vuoto ${desk.isFiltered()} ${desk.canAdd()}` : '';
    if (now === drawn) return;
    drawn = now;
    if (error) {
      swap(state, h('p', { class: 'cal-lead', role: 'alert' }, 'Gli appuntamenti non sono arrivati'), h('p', { class: 'hint' }, now), h('button', { type: 'button', onclick: () => store.refresh() }, 'Riprova'));
    } else if (isBarren) {
      const [text, label, run] = desk.isFiltered() ? ['Con i filtri attivi non c\'è niente da mostrare.', 'Togli i filtri', () => desk.filter(NONE)]
        : desk.canAdd() ? ['Qui compaiono i tuoi appuntamenti e quelli che gli altri condividono con te.', 'Nuovo appuntamento', () => void desk.create()]
          : ['Qui compaiono quelli che gli altri condividono con te.'];
      swap(state, h('p', { class: 'cal-lead' }, 'Nessun appuntamento'), h('p', { class: 'hint' }, text), label && h('button', { type: 'button', class: 'primary', onclick: run }, label));
    } else swap(state, isMissing && skeleton(6));
  }
  return { element, draw };
}
