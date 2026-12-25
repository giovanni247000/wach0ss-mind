import { ApiError, api, keyring } from '../api.js';
import { searchBox } from '../controls.js';
import { dialog, messageOf, once, problemLine, tell, toast } from '../dialogs.js';
import { h } from '../dom.js';
import { counted } from '../format.js';
import { icon } from '../icons.js';
import { failure } from '../parts.js';
import { playlistCover } from './covers.js';
import { playlistsOf } from './edits.js';
import { Field } from './field.js';
import { titleOf } from './names.js';
import { matches } from './order.js';
import { newPlaylist } from './playlist-dialogs.js';
import { say } from './states.js';
import { amount } from './tiles.js';

// Mettere dei brani in una playlist, da qualunque parte li si stia guardando.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('../parts.js').Context} Context */
/** @typedef {import('./edits.js').Playlist} Playlist */

/** «Annulla» toglie i brani uno per uno: oltre tanti ci vorrebbe troppo. */
const UNDOABLE = 20;

const added = (/** @type {number} */ count, /** @type {string} */ name) => (count === 1 ? `Aggiunto a “${name}”` : `${counted(count, 'brano aggiunto', 'brani aggiunti')} a “${name}”`);

/** Basta un brano che non si vede più perché il server non ne aggiunga nessuno, e risponde come se mancasse la playlist: qui si guarda quale dei due. @returns {Promise<unknown>} */
async function reasonOf(/** @type {Context} */ context, /** @type {string} */ id, /** @type {unknown} */ error) {
  if (!(error instanceof ApiError) || error.status !== 404) return error;
  const known = await api.get('/playlists', context.signal).catch(() => null);
  const isThere = !known || known.items.some((/** @type {Playlist} */ playlist) => playlist.id === id);
  return new ApiError(404, error.code, isThere ? 'Non è stato aggiunto nulla: almeno uno dei brani non è più disponibile' : 'Questa playlist non c\'è più');
}

/** Aggiunge in fondo, e lo dice. Se il server rifiuta lancia un errore con il motivo. @param {Context} context @param {Pick<Playlist, 'id' | 'name'>} playlist @param {Item[]} tracks @param {string} key */
export async function addTracks(context, { id, name }, tracks, key) {
  const edits = playlistsOf(context).of(id);
  /** @type {string[]} */
  let entries;
  try {
    entries = await edits.add(tracks, key);
  } catch (error) {
    throw await reasonOf(context, id, error);
  }
  toast(added(tracks.length, name), false, tracks.length > UNDOABLE ? undefined : { label: 'Annulla', run: () => void edits.drop(entries) });
}

/**
 * Chiede in quale, anche nuova, li aggiunge e dice com'è andata.
 * @param {Context} context
 * @param {Item[]} tracks
 */
export async function addToPlaylist(context, tracks) {
  if (!tracks.length) return;
  const keyFor = keyring();
  const stop = new AbortController();
  const signal = AbortSignal.any([context.signal, stop.signal]);
  await dialog('Aggiungi a playlist', (close) => {
    /** @type {Playlist[] | null} */
    let playlists = null;
    let words = '';
    const problem = problemLine();
    const [list, state] = [h('ul', { class: 'picks', 'aria-label': 'Playlist' }), h('div')];
    const box = h('div', { class: 'choices-room' }, list, state);

    const create = async () => {
      const made = await newPlaylist(context, { tracks, names: playlists?.map(({ name }) => name) });
      if (!made) return;
      close();
      toast(added(tracks.length, made.name));
    };
    /** Una alla volta: due clic su due playlist non devono aggiungere a tutte e due. */
    const addTo = (/** @type {Playlist} */ playlist) => once(box, async () => {
      tell(problem, '');
      try {
        await addTracks(context, playlist, tracks, keyFor(playlist.id));
        close();
      } catch (error) {
        tell(problem, messageOf(error));
      }
    });
    /** Senza `playlist` è «Nuova playlist». @type {Field<{ id: string, playlist: Playlist | null }>} */
    const field = new Field({
      area: list, scroller: () => box, signal, main: 'button', idOf: ({ id }) => id, menu: () => [], words: ({ playlist }) => playlist ?? {},
      build: ({ id, playlist }) => h('li', { 'data-id': id }, h('button', { type: 'button', class: 'pick', tabIndex: -1, onclick: () => void (playlist ? addTo(playlist) : create()) },
        playlist ? playlistCover(playlist) : h('span', { class: 'pick-new' }, icon('plus')),
        h('span', { class: 'pick-text' }, h('span', { class: 'pick-name', title: playlist?.name, dir: 'auto' }, playlist?.name ?? 'Nuova playlist'), playlist && h('span', { class: 'hint' }, amount(playlist))))),
    });
    function draw() {
      const found = (playlists ?? []).filter(({ can_edit: canEdit, name }) => canEdit && matches(words, name));
      field.draw([{ box: list, items: [{ id: 'nuova', playlist: null }, ...found.map((playlist) => ({ id: playlist.id, playlist }))] }]);
      if (playlists) say(state, words && !found.length ? words : '', () => h('p', { class: 'hint' }, `Nessun risultato per “${words}”`));
    }
    async function read() {
      say(state, 'attesa', () => h('p', { class: 'hint' }, 'Cerco le playlist'));
      try {
        // Prima quelle su cui si sta lavorando.
        playlists = (await api.get('/playlists', signal)).items.toSorted((/** @type {Playlist} */ a, /** @type {Playlist} */ b) => b.updated_at - a.updated_at);
        draw();
      } catch (error) {
        if (!signal.aborted) say(state, 'errore', () => failure(error, read));
      }
    }
    const search = searchBox({ label: 'Cerca una playlist', id: 'c-cerca-playlist', onsearch: (text) => {
      words = text;
      draw();
    } });
    search.input.addEventListener('keydown', (/** @type {KeyboardEvent} */ event) => {
      if (event.key !== 'ArrowDown') return;
      event.preventDefault();
      field.enter();
    });
    draw();
    void read();
    return [h('p', { class: 'hint dialog-about', dir: 'auto' }, tracks.length === 1 ? titleOf(tracks[0]) : counted(tracks.length, 'brano', 'brani')), search.element, box, problem,
      h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => close() }, 'Annulla'))];
  }, { class: 'dialog-tall' });
  stop.abort();
}
