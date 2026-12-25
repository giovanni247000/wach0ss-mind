import { api } from '../api.js';
import { paced } from '../files/reader.js';
import { playlistsOf } from './edits.js';
import { artistsIn, groups, mergeAlbums, mergeArtists } from './groups.js';
import { classTracks } from './tracks.js';

// Ciò che si sa di tutta la musica: gli ultimi brani, gli album, gli artisti, le playlist, quali classi ne contengono. Si rilegge da sé quando cambia.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('../archive.js').Summary} Summary */
/** @typedef {import('./groups.js').Album} Album */
/** @typedef {import('./groups.js').Artist} Artist */
/** @typedef {import('./edits.js').Playlist} Playlist */
/** @typedef {ReturnType<typeof openLibrary>} Library */

/** Quanti brani recenti si leggono: tutti quelli che il server dà in una volta. */
const LATEST = 200;
/** Al massimo una lettura al secondo, anche mentre arrivano mille file. */
const LEAST = () => 1000;
/** Il nome sotto cui si ricordano le classi con dell'audio. */
const AUDIBLE = 'musicClasses';

/** Una risposta del server: resta quella di prima finché non ne arriva una diversa. @template T */
class Part {
  /** @type {T | null} */
  data = null;
  /** Perché non c'è ancora nulla. @type {unknown} */
  error = null;
  #ask;
  #text = '';
  #turn = 0;

  constructor(/** @type {(signal: AbortSignal) => Promise<T>} */ ask) {
    this.#ask = ask;
  }
  /** Vero se è cambiato qualcosa. */
  async read(/** @type {AbortSignal} */ signal) {
    const turn = ++this.#turn;
    try {
      const data = await this.#ask(signal);
      const text = JSON.stringify(data);
      if (turn !== this.#turn || (text === this.#text && !this.error)) return false;
      [this.data, this.#text, this.error] = [data, text, null];
      return true;
    } catch (error) {
      if (turn !== this.#turn || signal.aborted || this.data !== null) return false;
      this.error = error;
      return true;
    }
  }
  clear() {
    this.#turn++;
    [this.data, this.#text, this.error] = [null, '', null];
  }
}
/** Le voci di un elenco che il server dà tutto insieme. @template T @param {string} path @returns {(signal: AbortSignal) => Promise<T[]>} */
const itemsOf = (path) => async (signal) => (await api.get(path, signal)).items;

/** @param {import('../parts.js').Page} page */
export function openLibrary({ context, signal }) {
  let classId = '';
  const latestOf = (/** @type {string} */ id, limit = LATEST) => itemsOf(`/music/tracks?sort=recent&limit=${limit}${id && `&class=${id}`}`);
  /** @type {Part<Playlist[]>} */
  const playlists = new Part(itemsOf('/playlists'));
  /** @type {Part<Item[]>} */
  const recent = new Part(latestOf(''));
  /** @type {Part<Album[]>} */
  const albums = new Part(async (gone) => mergeAlbums(await itemsOf('/music/albums')(gone)));
  /** @type {Part<Artist[]>} */
  const artists = new Part(itemsOf('/music/artists'));
  /** @type {Part<Summary>} */
  const summary = new Part((gone) => api.get('/files/summary', gone));
  /** Con un filtro: gli ultimi brani della classe, e tutti. @type {Part<Item[]>} */
  const recentOfClass = new Part((gone) => latestOf(classId)(gone));
  /** @type {Part<Item[]>} */
  const allOfClass = new Part((gone) => classTracks(classId, gone));

  /** Ciò che si ricava dalle risposte si rifà solo quando ne cambia una. @type {{ from: unknown[], albums: Album[] | null, artists: Artist[] | null }} */
  let derived = { from: [], albums: null, artists: null };
  function derive() {
    const from = [classId, albums.data, albums.error, artists.data, allOfClass.data];
    if (from.some((value, i) => value !== derived.from[i]) || !derived.from.length) {
      const { data } = allOfClass;
      derived = classId ? { from, albums: data && groups(data), artists: data && artistsIn(data) }
        : { from, albums: albums.data, artists: artists.data && (albums.data || albums.error) ? mergeArtists(artists.data, albums.data ?? []) : null };
    }
    return derived;
  }

  /** Le classi in cui un brano c'è di sicuro, o di sicuro no, e quanti file avevano allora: si richiede solo se il numero cambia. @type {Map<string, { files: number, hasAudio: boolean }>} */
  const checked = new Map();
  /** Dove c'era dell'audio l'ultima volta: finché non si è guardato vale quello, o la riga del filtro, arrivando dopo, sposterebbe tutto ciò che ha sotto. @type {string[]} */
  let before = context.prefs.get(AUDIBLE, []);
  let isChecked = false;
  const isRecent = (/** @type {string} */ id) => !!recent.data?.some(({ class_ids: ids }) => ids.includes(id));
  const hasAudio = (/** @type {string} */ id) => isRecent(id) || !!checked.get(id)?.hasAudio || (!isChecked && before.includes(id));
  /** Gli ultimi brani possono essere tutti della stessa classe: delle altre si chiede se ne hanno almeno uno. */
  async function checkClasses() {
    if (!recent.data || !summary.data) return;
    const { by_class: counts } = summary.data;
    if (recent.data.length < LATEST) checked.clear();
    else for (const { id, area } of context.classes) {
      const files = counts[id] ?? 0;
      if (area !== 'files' || isRecent(id) || checked.get(id)?.files === files) continue;
      const found = files ? await latestOf(id, 1)(signal).catch(() => null) : [];
      if (!found) return; // si riproverà alla prossima lettura
      checked.set(id, { files, hasAudio: found.length > 0 });
    }
    isChecked = true;
    const now = context.classes.filter(({ id, area }) => area === 'files' && hasAudio(id)).map(({ id }) => id);
    if (now.join() === before.join()) return;
    context.prefs.set(AUDIBLE, before = now);
    tell();
  }

  /** @type {Set<() => void>} */
  const watchers = new Set();
  const tell = () => signal.aborted || [...watchers].forEach((work) => work());
  const read = async (/** @type {Part<any>[]} */ parts) => void (await Promise.all(parts.map(async (part) => (await part.read(signal)) && tell())));
  const ofClass = [recentOfClass, allOfClass];

  const rest = paced(async () => {
    await read([recent, albums, artists, summary, ...(classId ? ofClass : [])]);
    await checkClasses();
  }, { least: LEAST, signal });
  const lists = paced(() => read([playlists]), { least: LEAST, signal });
  context.live.on(['files', 'classes', 'me'], rest.soon, signal);
  context.live.on(['files', 'classes', 'me', 'playlists'], lists.soon, signal);
  const edits = playlistsOf(context);
  edits.on(() => {
    tell();
    lists.now();
  }, signal);
  rest.now();
  lists.now();

  return {
    /** Avvisa quando qualcosa è cambiato. */
    on(/** @type {() => void} */ work, /** @type {AbortSignal} */ gone) {
      watchers.add(work);
      gone.addEventListener('abort', () => watchers.delete(work), { once: true });
    },
    refresh() {
      rest.now();
      lists.now();
    },
    /** Sceglie una classe, o nessuna: ciò che si vedeva era di un'altra, e sparisce subito. */
    filter(/** @type {string} */ id) {
      if (id === classId) return;
      classId = id;
      for (const part of ofClass) part.clear();
      if (id) void read(ofClass);
    },
    get classId() {
      return classId;
    },
    get playlists() {
      return playlists.data?.filter(({ id }) => !edits.deleted.has(id)) ?? null;
    },
    /** Gli ultimi brani arrivati, della classe scelta. */
    get recent() {
      return (classId ? recentOfClass : recent).data;
    },
    get albums() {
      return derive().albums;
    },
    get artists() {
      return derive().artists;
    },
    /** Tutti gli album, anche con un filtro: servono a sapere di quale fa parte un brano. Se non arrivano se ne fa a meno. */
    get everyAlbum() {
      return albums.data ?? (albums.error ? [] : null);
    },
    /** Quanti brani ci sono in tutto: di una classe sola non si sa. */
    get count() {
      return classId ? null : summary.data?.by_kind['audio'] ?? null;
    },
    /** Le classi con dell'audio, nell'ordine scelto, e quella che si sta guardando. */
    get classes() {
      return context.classes.filter(({ id, area }) => area === 'files' && (id === classId || hasAudio(id)));
    },
    /** Perché una parte non è mai arrivata. */
    errorOf(/** @type {'playlists' | 'recent' | 'albums' | 'artists'} */ name) {
      const parts = classId ? { playlists, recent: recentOfClass, albums: allOfClass, artists: allOfClass } : { playlists, recent, albums, artists };
      return parts[name].error;
    },
  };
}
