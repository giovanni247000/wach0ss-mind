import { ApiError, api, keyring } from '../api.js';
import { ask, dialog, toast } from '../dialogs.js';
import { h } from '../dom.js';
import { field, form, toggle } from '../forms.js';
import { counted } from '../format.js';
import { playlistsOf } from './edits.js';
import { albumOf } from './groups.js';
import { key, titleOf } from './names.js';

// Creare, rinominare, eliminare una playlist.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('../parts.js').Context} Context */
/** @typedef {import('./edits.js').Playlist} Playlist */

/** Il nome da proporre: «Estate», «Estate 2»… */
export function freeName(/** @type {string} */ base, /** @type {string[]} */ names) {
  const taken = new Set(names.map(key));
  if (!taken.has(key(base))) return base;
  for (let n = 2; ; n++) if (!taken.has(key(`${base} ${n}`))) return `${base} ${n}`;
}
/** Più brani dello stesso album: di solito si vuole quello. */
function baseName(/** @type {Item[]} */ tracks) {
  const album = tracks.length > 1 ? albumOf(tracks[0]) : null;
  return album && key(album) && tracks.every((track) => key(albumOf(track)) === key(album)) ? album.slice(0, LONGEST) : 'Nuova playlist';
}

const LONGEST = 100;
/** Il campo del nome, già selezionato. Finché è vuoto il pulsante che conferma è spento. */
function nameField(/** @type {string} */ value) {
  const name = field({
    name: 'name', label: 'Nome', value, maxlength: LONGEST, autocomplete: 'off', autofocus: true, check: (text) => (text.trim() ? '' : 'Scrivi un nome.'),
    oninput: (text) => (name.input.closest('form').querySelector('.primary').disabled = !text.trim()),
  });
  return name;
}
const cancel = (/** @type {() => void} */ close) => h('button', { type: 'button', onclick: () => close() }, 'Annulla');

/**
 * Chiede il nome e la crea, anche già con dei brani.
 * @param {Context} context
 * @param {{ tracks?: Item[], names?: string[] }} [options] `names`: quelli delle playlist che si vedono, se si sanno già
 * @returns {Promise<Playlist | undefined>}
 */
export function newPlaylist(context, { tracks = [], names } = {}) {
  const base = baseName(tracks);
  const keyFor = keyring();
  return dialog('Nuova playlist', (close) => {
    const first = freeName(base, names ?? []);
    const name = nameField(first);
    // Se nel frattempo si è scritto un nome, si tiene quello.
    if (!names) void api.get('/playlists', context.signal).then(({ items }) => {
      if (name.value !== first) return;
      name.value = freeName(base, items.map((/** @type {Playlist} */ playlist) => playlist.name));
      name.input.select();
    }).catch(() => {}); // il nome si può ripetere: resta quello proposto
    const shared = toggle({
      name: 'shared', label: 'Condividi con tutti',
      about: 'Chi usa questo server la può ascoltare, e trova solo i brani che può già vedere. Modificarla resta a te e a chi amministra il server.',
    });
    return [form({
      fields: [name], submit: 'Crea', actions: [cancel(close)],
      send: async () => {
        const body = { name: name.value.trim(), ...(shared.value ? { shared: true } : {}), ...(tracks.length ? { file_ids: tracks.map(({ id }) => id) } : {}) };
        const made = await api.post('/playlists', body, { key: keyFor(body) }).catch((error) => {
          throw error instanceof ApiError && error.status === 404 ? new ApiError(404, error.code, 'Playlist non creata: almeno uno dei brani non è più disponibile') : error;
        });
        playlistsOf(context).saved();
        close(made);
      },
    }, name.element, tracks.length > 0 && h('p', { class: 'hint' }, tracks.length === 1 ? `Contiene già “${titleOf(tracks[0])}”.` : `Contiene già ${counted(tracks.length, 'brano', 'brani')}.`),
    context.me.can.shared_playlists && shared.element)];
  });
}

/** Il nome nuovo si vede subito; se il server rifiuta torna quello di prima. */
export const renamePlaylist = (/** @type {Context} */ context, /** @type {Playlist} */ { id, name: before }) => dialog('Rinomina playlist', (close) => {
  const name = nameField(before);
  return [form({
    fields: [name], submit: 'Rinomina', actions: [cancel(close)],
    send: async () => {
      const wanted = name.value.trim();
      if (wanted !== before) playlistsOf(context).of(id).rename(wanted);
      close();
    },
  }, name.element)];
});

/** Vero se è stata eliminata. */
export async function deletePlaylist(/** @type {Context} */ context, /** @type {Playlist} */ { id, name, shared }) {
  const isDone = await ask({
    title: `Eliminare “${name}”?`, confirm: 'Elimina playlist', danger: true,
    body: [h('p', {}, `${shared ? 'Sparisce anche per le persone con cui è condivisa. ' : ''}I brani restano sul server.`)],
    run: () => api.delete(`/playlists/${id}`).catch((error) => {
      // Se non c'è già più era ciò che si voleva.
      if (!(error instanceof ApiError) || error.status !== 404) throw error;
    }),
  });
  if (!isDone) return false;
  playlistsOf(context).forget(id);
  toast(`“${name}” eliminata`);
  return true;
}
