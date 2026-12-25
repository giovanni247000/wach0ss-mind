import { messageOf } from '../dialogs.js';
import { h } from '../dom.js';
import { trouble } from '../files/listing.js';
import { create, creates } from './home.js';
import { matches } from './order.js';
import { blank, say } from './states.js';
import { fill, ownerName, playlistTiles } from './tiles.js';
import { openTools } from './tools.js';

// Le playlist: le proprie, e quelle che gli altri condividono.

/** Il nome sotto cui si ricorda se c'erano anche quelle degli altri: finché non si sa vale quello, o il titolo delle proprie, comparendo dopo, sposterebbe l'elenco. */
const OTHERS = 'othersPlaylists';

/** @param {import('./desk.js').Desk} desk @param {import('./desk.js').Opening} opening @returns {import('./desk.js').Screen} */
export function openPlaylists(desk, { words: start, room, signal }) {
  const { context, library } = desk;
  let words = start;
  const tools = openTools({ label: 'Cerca una playlist', words, find(text) {
    room.write(text);
    words = text;
    draw();
    room.toTop();
  } });
  const group = (/** @type {string} */ title) => {
    const list = h('ul', { class: 'playlist-grid', 'aria-label': title });
    const heading = h('h2', {}, title);
    return { list, heading, element: h('section', { class: 'letter' }, heading, list), field: playlistTiles(desk, { room, signal, area: list }) };
  };
  const [mine, others] = [group('Le mie'), group('Condivise con me')];
  const state = h('div');
  const element = h('div', {}, h('div', { class: 'music-bar' }, tools.element), mine.element, others.element, state);

  function draw() {
    const { playlists } = library;
    const error = library.errorOf('playlists');
    const isMine = (/** @type {import('./edits.js').Playlist} */ { owner_id: id }) => id === context.me.id;
    const found = playlists?.filter((playlist) => matches(words, playlist.name, isMine(playlist) ? context.me.display_name : ownerName(desk, playlist))) ?? null;
    const own = found?.filter(isMine) ?? null;
    const shared = found?.filter((playlist) => !isMine(playlist)) ?? [];
    if (!error) fill(mine.field, mine.list, own, 'playlist', 6);
    fill(others.field, others.list, shared, 'playlist', 0);
    mine.element.hidden = !!error || own?.length === 0;
    others.element.hidden = !shared.length;
    // Senza quelle degli altri non serve dire che sono le proprie.
    const before = context.prefs.get(OTHERS, false);
    const hasOthers = playlists?.some((playlist) => !isMine(playlist)) ?? before;
    if (hasOthers !== before) context.prefs.set(OTHERS, hasOthers);
    mine.heading.hidden = !hasOthers;
    tools.draw(!words && (!!error || found?.length === 0));
    if (error) say(state, `errore ${messageOf(error)}`, () => trouble(error, library.refresh));
    else if (found?.length === 0) {
      say(state, `vuoto ${words}`, () => blank(words ? { title: `Nessun risultato per “${words}”` }
        : { title: 'Nessuna playlist', text: 'Raccogli i brani da ascoltare insieme, nell\'ordine che vuoi tu.', action: { label: 'Nuova playlist', run: () => create(desk) } }));
    } else say(state, '', () => state);
    room.onchange();
  }

  return {
    element, draw, fields: [mine.field, others.field],
    heading: () => ({ title: 'Playlist', path: [[desk.href({ place: 'home' }), 'Musica']], actions: () => [creates(desk, 'primary')] }),
    get isReady() {
      return library.playlists !== null;
    },
  };
}
