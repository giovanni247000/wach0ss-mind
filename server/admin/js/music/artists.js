import { messageOf } from '../dialogs.js';
import { h, swap } from '../dom.js';
import { trouble } from '../files/listing.js';
import { arrange } from './field.js';
import { gather } from './groups.js';
import { initialOf, matches } from './order.js';
import { blank, say } from './states.js';
import { artistTiles } from './tiles.js';
import { openTools } from './tools.js';

// Tutti gli artisti, divisi per iniziale.

/** Con pochi artisti l'indice delle lettere non serve. */
const MANY = 30;
/** Il nome sotto cui si ricorda quante ne aveva, senza filtro: finché non si sa se ne tiene il posto, o comparendo dopo sposterebbe l'elenco. */
const LETTERS = 'artistLetters';

/** @param {import('./desk.js').Desk} desk @param {import('./desk.js').Opening} opening @returns {import('./desk.js').Screen} */
export function openArtists(desk, { words: start, room, signal }) {
  const { library, context: { prefs } } = desk;
  let words = start;
  const tools = openTools({ label: 'Cerca un artista', words, find(text) {
    room.write(text);
    words = text;
    draw();
    room.toTop();
  } });
  const index = h('nav', { class: 'letters', 'aria-label': 'Iniziali', hidden: true }, Array.from({ length: library.classId ? 0 : prefs.get(LETTERS, 0) }, () => h('i')));
  const area = h('div', { class: 'artists' });
  const field = artistTiles(desk, { room, signal, area });
  const state = h('div');
  const bar = h('div', { class: 'music-bar' }, tools.element, index);
  const element = h('div', {}, bar, area, state);
  /** Le lettere possono andare a capo: ciò a cui si arriva non deve finire sotto la riga che resta in vista. */
  const measure = () => area.style.setProperty('--h', `${bar.offsetHeight}px`);
  window.addEventListener('resize', measure, { signal });

  /** Le sezioni, una per lettera, restano le stesse finché non cambiano le lettere. @type {Map<string, { element: HTMLElement, box: HTMLElement }>} */
  let sections = new Map();
  function sectionOf(/** @type {string} */ letter) {
    const known = sections.get(letter);
    if (known) return known;
    const box = h('ul', { class: 'artist-grid', 'aria-label': letter === '#' ? 'Numeri e simboli' : letter });
    return { box, element: h('section', { class: 'letter' }, h('h2', {}, letter), box) };
  }
  /** Porta alla prima voce di una lettera. */
  function jump(/** @type {string} */ letter) {
    const { element: section, box } = /** @type {{ element: HTMLElement, box: HTMLElement }} */ (sections.get(letter));
    field.goTo(field.at(box.firstElementChild));
    section.scrollIntoView({ block: 'start' });
  }

  function draw() {
    const { artists } = library;
    const error = library.errorOf('artists');
    const found = artists?.filter(({ artist }) => matches(words, artist)) ?? [];
    // I numeri e i simboli stanno in fondo; dentro una lettera l'ordine è quello alfabetico.
    const groups = gather(found, ({ artist }) => initialOf(artist)).map((own) => ({ letter: initialOf(own[0].artist), own })).sort((a, b) => Number(a.letter === '#') - Number(b.letter === '#'));
    const next = new Map(groups.map(({ letter }) => [letter, sectionOf(letter)]));
    const letters = [...next.keys()];
    if (letters.join() !== [...sections.keys()].join()) {
      swap(index, letters.map((letter) => h('button', { type: 'button', 'aria-label': letter === '#' ? 'Numeri e simboli' : letter, onclick: () => jump(letter) }, letter)));
    }
    sections = next;
    const hasIndex = artists ? artists.length > MANY : index.childElementCount > 0;
    index.hidden = !!words || !!error || !hasIndex;
    const count = hasIndex ? letters.length : 0;
    if (artists && !words && !library.classId && count !== prefs.get(LETTERS, 0)) prefs.set(LETTERS, count);
    tools.draw(!words && (!!error || (!!artists && !found.length)));
    measure();
    const boxes = groups.map(({ letter, own }) => ({ box: /** @type {{ box: HTMLElement }} */ (next.get(letter)).box, items: own }));
    field.draw(boxes, { place: () => arrange(area, [...next.values()].map((section) => section.element)) });
    area.setAttribute('aria-busy', String(!artists && !error));
    if (error) say(state, `errore ${messageOf(error)}`, () => trouble(error, library.refresh));
    else if (!artists) {
      const grey = () => h('li', { class: 'artist music-grey' }, h('i'), h('i'), h('i'));
      say(state, 'attesa', () => h('section', { class: 'letter', 'aria-hidden': true }, h('h2', {}, '\u00a0'), h('ul', { class: 'artist-grid' }, Array.from({ length: 12 }, grey))));
    } else if (!found.length) {
      const nobody = words ? { title: `Nessun risultato per “${words}”` } : { title: 'Nessun artista', text: 'Compaiono qui i brani che hanno il nome dell\'artista nei metadati.' };
      say(state, `vuoto ${words}`, () => blank(nobody));
    } else say(state, '', () => state);
    room.onchange();
  }

  return {
    element, draw, fields: [field], heading: () => ({ title: 'Artisti', path: [[desk.href({ place: 'home' }), 'Musica']] }),
    get isReady() {
      return library.artists !== null;
    },
  };
}
