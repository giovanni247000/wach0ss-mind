import { messageOf } from '../dialogs.js';
import { h } from '../dom.js';
import { trouble } from '../files/listing.js';
import { ALBUM_SORTS, matches, orderedAlbums } from './order.js';
import { blank, say } from './states.js';
import { albumTiles, fill } from './tiles.js';
import { openTools } from './tools.js';

// Tutti gli album, in una griglia di copertine.

/** L'ordine scelto vale finché si resta collegati. @type {WeakMap<object, import('./order.js').AlbumSort>} */
const sorts = new WeakMap();

/** @param {import('./desk.js').Desk} desk @param {import('./desk.js').Opening} opening @returns {import('./desk.js').Screen} */
export function openAlbums(desk, { words: start, room, signal }) {
  const { context, library } = desk;
  let words = start;
  let isNew = false;
  const order = () => sorts.get(context) ?? 'title';
  /** Cambiando ciò che si cerca, o l'ordine, si riparte dalla cima. */
  const restart = () => {
    isNew = true;
    draw();
  };
  const tools = openTools({
    label: 'Cerca un album', words, orders: ALBUM_SORTS, order,
    find(text) {
      room.write(text);
      words = text;
      restart();
    },
    pick(sort) {
      sorts.set(context, sort);
      restart();
    },
  });
  const list = h('ul', { class: 'album-grid', 'aria-label': 'Album' });
  const field = albumTiles(desk, { room, signal, area: list });
  const state = h('div');
  const element = h('div', {}, h('div', { class: 'music-bar' }, tools.element), list, field.end, state);

  function draw() {
    const { albums } = library;
    const error = library.errorOf('albums');
    const found = albums && orderedAlbums(words ? albums.filter(({ album, artist }) => matches(words, album, artist ?? 'Artisti vari')) : albums, order());
    list.hidden = !!error;
    if (!error) fill(field, list, found, 'album', 12);
    if (isNew) room.toTop();
    isNew = false;
    tools.draw(!words && (!!error || found?.length === 0));
    if (error) say(state, `errore ${messageOf(error)}`, () => trouble(error, library.refresh));
    else if (found?.length === 0) {
      const nothing = words ? { title: `Nessun risultato per “${words}”` } : { title: 'Nessun album', text: 'Compaiono qui i brani che hanno il nome dell\'album nei metadati.' };
      say(state, `vuoto ${words}`, () => blank(nothing));
    } else say(state, '', () => state);
    room.onchange();
  }

  return {
    element, draw, fields: [field], heading: () => ({ title: 'Album', path: [[desk.href({ place: 'home' }), 'Musica']] }),
    get isReady() {
      return library.albums !== null;
    },
  };
}
