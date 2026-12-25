import { ApiError, api } from '../api.js';
import { toast, toastError } from '../dialogs.js';
import { counted } from '../format.js';
import { albumOf, durationOf, sum } from './groups.js';
import { key, titleOf } from './names.js';

// Le modifiche a una playlist si vedono subito e partono una dopo l'altra. Se una non riesce si torna a ciò che ha il server; ciò che intanto fa un altro non si perde.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('../parts.js').Context} Context */
/**
 * Conto, durata e copertine sono di ciò che chi guarda può vedere.
 * @typedef {{
 *   id: string, name: string, owner_id: string, shared: boolean, track_count: number, duration: number, cover_file_ids: string[], can_edit: boolean, created_at: number, updated_at: number,
 * }} Playlist
 */
/** Un brano al suo posto: lo stesso file può esserci due volte. @typedef {{ id: string, file: Item }} Entry */
/** @typedef {{ playlist: Playlist, items: Entry[] }} Detail */

const COVERS = 4;

/**
 * Ciò che si vede, insieme a ciò che ha risposto il server mentre si facevano altre modifiche: l'ordine è quello di qui, i brani aggiunti da altri compaiono al loro posto.
 * @param {Entry[]} local
 * @param {Entry[]} server
 * @param {Set<string>} removed tolti qui e non ancora confermati
 */
export function mergeItems(local, server, removed) {
  const known = new Map(server.map((entry) => [entry.id, entry]));
  const merged = local.flatMap(({ id }) => known.get(id) ?? []);
  const shown = new Set(merged.map(({ id }) => id));
  for (const [at, entry] of server.entries()) if (!shown.has(entry.id) && !removed.has(entry.id)) merged.splice(Math.min(at, merged.length), 0, entry);
  return merged;
}

/** I numeri di ciò che contiene. Le copertine sono di album diversi, come le sceglie il server. */
function numbersOf(/** @type {Entry[]} */ entries) {
  /** @type {Map<string, string>} */
  const covers = new Map();
  for (const { file } of entries) {
    const album = key(albumOf(file)) || file.id;
    if (file.has_thumbnail && !covers.has(album)) covers.set(album, file.id);
  }
  return { track_count: entries.length, duration: sum(entries, ({ file }) => durationOf(file)), cover_file_ids: [...covers.values()].slice(0, COVERS) };
}

const isMissing = (/** @type {unknown} */ error) => error instanceof ApiError && error.status === 404;

export class Edits {
  /** @type {Playlist | null} */
  playlist = null;
  /** @type {Entry[]} */
  entries = [];
  /** Vero da quando si sa che cosa contiene. */
  ready = false;
  /** Perché non c'è nulla da mostrare. @type {unknown} */
  error = null;
  /** Eliminata, o non più condivisa. */
  isGone = false;
  /** È cambiato qualcosa: lo decide chi la mostra. @type {(() => void) | null} */
  onchange = null;
  #id;
  #path;
  /** Quello della sessione: le modifiche continuano anche cambiando pagina. @type {AbortSignal} */
  #session;
  #onsaved;
  /** L'ultimo stato confermato dal server. @type {Detail | null} */
  #saved = null;
  /** @type {Set<string>} */
  #removed = new Set();
  /** L'ultima modifica della fila. */
  #last = Promise.resolve();
  /** Quante aspettano, e quante sono partite in tutto. */
  #pending = 0;
  #sent = 0;
  #hasFailed = false;
  /** Un riordino aspetta il suo turno: quando parte prende l'ordine di quel momento, e uno basta. */
  #isOrdering = false;
  #turn = 0;
  /** L'ultima lettura chiesta. */
  #reading = Promise.resolve();

  /** @param {string} id @param {AbortSignal} session @param {() => void} onsaved il server ha confermato una modifica */
  constructor(id, session, onsaved) {
    this.#id = id;
    this.#path = `/playlists/${id}`;
    this.#session = session;
    this.#onsaved = onsaved;
  }

  get isBusy() {
    return this.#pending > 0;
  }

  /** Rilegge. Finisce quando è arrivata la risposta più recente, anche se l'ha chiesta un altro. */
  async read() {
    this.#reading = this.#read(++this.#turn);
    let reading;
    do await (reading = this.#reading);
    while (reading !== this.#reading);
  }
  /** Quando non ci sono modifiche in viaggio, nemmeno arrivate mentre si aspettava: la risposta direbbe com'era. */
  async #read(/** @type {number} */ turn) {
    this.error = null;
    try {
      /** @type {Detail} */
      let fresh;
      let seen;
      do {
        while (this.isBusy) await this.#last;
        if (turn !== this.#turn) return;
        seen = this.#sent;
        fresh = await api.get(this.#path, this.#session);
      } while (seen !== this.#sent);
      if (turn !== this.#turn) return;
      this.isGone = false;
      this.#show(fresh);
    } catch (error) {
      if (turn !== this.#turn || this.#session.aborted) return;
      this.isGone = isMissing(error);
      if (!this.ready && !this.isGone) this.error = error;
      this.onchange?.();
    }
  }

  /** Per ascoltarla. Se è aperta vale ciò che si vede, altrimenti si legge. @returns {Promise<import('../player.js').Listing>} */
  async listing() {
    if (!this.onchange || !this.ready) await this.read();
    if (this.error) throw this.error;
    return { origin: this.origin, tracks: this.isGone ? [] : this.entries.map(({ file }) => file), places: this.entries.map(({ id }) => id) };
  }
  get origin() {
    return `playlist/${this.#id}`;
  }

  /** Lo stato del server, senza altro in viaggio. */
  #show(/** @type {Detail} */ detail) {
    this.#saved = detail;
    this.#removed.clear();
    Object.assign(this, { playlist: detail.playlist, entries: detail.items, ready: true });
    this.onchange?.();
  }
  /** Ciò che si è cambiato qui, prima che il server lo sappia. */
  #change(/** @type {Partial<Playlist>} */ changes, entries = this.entries) {
    if (!this.playlist) return;
    this.entries = entries;
    this.playlist = { ...this.playlist, ...changes, ...(this.ready ? numbersOf(entries) : {}) };
    this.onchange?.();
  }
  #merge(/** @type {Entry[]} */ items) {
    this.#change({}, mergeItems(this.entries, items, this.#removed));
  }

  /** Mette in fila una modifica. `work` rende ciò che il server ha confermato. */
  #send(/** @type {() => Promise<Partial<Detail>>} */ work) {
    this.#pending++;
    this.#sent++;
    this.#last = this.#last.then(work).then((fresh) => {
      this.#pending--;
      if (this.#saved || fresh.items) this.#saved = /** @type {Detail} */ ({ ...this.#saved, ...fresh });
      if (this.#saved && !this.#pending && !this.#hasFailed) this.#show(this.#saved);
      else if (fresh.items) this.#merge(fresh.items);
      this.#onsaved();
    }, (error) => {
      this.#pending--;
      // Un avviso solo, anche se dopo la prima ne falliscono altre.
      if (!this.#hasFailed && !this.#session.aborted) toastError(error);
      this.#hasFailed = true;
    }).then(() => {
      if (this.#pending || !this.#hasFailed) return;
      this.#hasFailed = this.#isOrdering = false;
      if (this.#saved) this.#show(this.#saved);
      if (!this.#session.aborted) void this.read();
    });
    return this.#last;
  }

  /** Il nuovo ordine; può non avere le voci arrivate nel frattempo. */
  reorder(/** @type {string[]} */ ids) {
    const known = new Map(this.entries.map((entry) => [entry.id, entry]));
    const asked = new Set(ids);
    const wanted = [...ids.flatMap((id) => known.get(id) ?? []), ...this.entries.filter(({ id }) => !asked.has(id))];
    if (wanted.every(({ id }, at) => id === this.entries[at].id)) return;
    this.#change({}, wanted);
    if (this.#isOrdering) return;
    this.#isOrdering = true;
    void this.#send(async () => {
      this.#isOrdering = false;
      // Dall'ordine il server toglie chi manca: prima si guarda se un altro ha appena aggiunto dei brani.
      const { items } = /** @type {Detail} */ (await api.get(this.#path, this.#session));
      this.#merge(items);
      return api.put(`${this.#path}/items`, { item_ids: this.entries.map(({ id }) => id) });
    });
  }

  /** Toglie delle voci; rende quali, e dov'erano. */
  drop(/** @type {string[]} */ ids) {
    const wanted = new Set(ids);
    const gone = this.entries.flatMap(({ id, file }, at) => (wanted.has(id) ? [{ id, file, at }] : []));
    for (const { id } of gone) this.#removed.add(id);
    this.#change({}, this.entries.filter(({ id }) => !wanted.has(id)));
    for (const { id } of gone) {
      void this.#send(async () => {
        // Un riordino partito nel frattempo l'ha già lasciata fuori.
        if (this.#saved && !this.#saved.items.some((entry) => entry.id === id)) return {};
        // Se non c'è già più l'ha tolta un altro: era ciò che si voleva.
        await api.delete(`${this.#path}/items/${id}`).catch((error) => {
          if (!isMissing(error)) throw error;
        });
        if (!this.#saved) return {};
        const items = this.#saved.items.filter((entry) => entry.id !== id);
        return { playlist: { ...this.#saved.playlist, ...numbersOf(items) }, items };
      });
    }
    return gone;
  }
  /**
   * Rimette dov'erano le voci tolte, dalla prima all'ultima. Quelle vicine tornano insieme: una alla volta, di centinaia, chi intanto chiude la pagina ne perderebbe.
   * @param {{ file: Item, at: number }[]} gone
   */
  #putBack(gone) {
    /** @type {{ at: number, ids: string[] }[]} */
    const runs = [];
    for (const { file, at } of gone) {
      const last = runs.at(-1);
      if (last && at === last.at + last.ids.length) last.ids.push(file.id);
      else runs.push({ at, ids: [file.id] });
    }
    /** Quanti brani intanto sono stati eliminati: chi viene dopo sta altrettanti posti più su. */
    let lost = 0;
    const put = (/** @type {string[]} */ ids, /** @type {number} */ at) => api.post(`${this.#path}/items`, { file_ids: ids, at: at - lost });
    for (const { at, ids } of runs) {
      void this.#send(async () => {
        try {
          return await put(ids, at);
        } catch (refusal) {
          if (!isMissing(refusal)) throw refusal;
          // Se manca la playlist intera ci si ferma qui.
          await api.get(this.#path, this.#session);
          // Se manca anche un solo brano il server li rifiuta tutti: allora tornano uno alla volta, e alla fine lo si dice.
          for (const [i, id] of ids.entries()) {
            try {
              await put([id], at + i);
            } catch (error) {
              if (!isMissing(error)) throw error;
              lost++;
            }
          }
          throw refusal;
        }
      });
    }
  }
  /** Le toglie, e lo dice. */
  remove(/** @type {string[]} */ ids) {
    const gone = this.drop(ids);
    if (!gone.length) return;
    // «Annulla» vale anche se intanto si è andati altrove.
    toast(gone.length === 1 ? `“${titleOf(gone[0].file)}” tolto dalla playlist` : `${counted(gone.length, 'brano tolto', 'brani tolti')} dalla playlist`, false, {
      label: 'Annulla', run: () => this.#putBack(gone),
    });
  }

  /**
   * Aggiunge in fondo. Aspetta il suo turno: un riordino, arrivando dopo, toglierebbe i brani nuovi. Se il server rifiuta lancia l'errore, e lo dice chi l'ha chiesto.
   * @param {Item[]} tracks
   * @param {string} key per ripetere la stessa richiesta senza che valga due volte
   * @returns {Promise<string[]>} le voci nuove
   */
  async add(tracks, key) {
    /** @type {unknown} */
    let refusal;
    /** @type {Entry[]} */
    let added = [];
    await this.#send(async () => {
      try {
        const fresh = /** @type {Detail} */ (await api.post(`${this.#path}/items`, { file_ids: tracks.map(({ id }) => id) }, { key }));
        added = fresh.items.slice(-tracks.length);
        return fresh;
      } catch (error) {
        refusal = error;
        return {};
      }
    });
    if (refusal) throw refusal;
    return added.map(({ id }) => id);
  }

  rename(/** @type {string} */ name) {
    this.#change({ name });
    void this.#send(async () => ({ playlist: await api.patch(this.#path, { name }) }));
  }
  share(/** @type {boolean} */ shared) {
    this.#change({ shared });
    void this.#send(async () => {
      const playlist = await api.patch(this.#path, { shared });
      if (shared) toast('Ora la vedono tutti. Ognuno trova solo i brani che può già ascoltare');
      return { playlist };
    });
  }
}

/**
 * Le playlist su cui si è lavorato, finché dura la sessione.
 * @typedef {{ of: (id: string) => Edits, deleted: Set<string>, forget: (id: string) => void, saved: () => void, on: (work: () => void, signal: AbortSignal) => void }} Playlists
 */
/** @type {WeakMap<Context, Playlists>} */
const sessions = new WeakMap();
/** Di ogni playlist ce n'è una sola: così le modifiche fatte da qui e dal lettore si mettono nella stessa fila. @returns {Playlists} */
export function playlistsOf(/** @type {Context} */ context) {
  const known = sessions.get(context);
  if (known) return known;
  /** @type {Map<string, Edits>} */
  const all = new Map();
  /** @type {Set<() => void>} */
  const watchers = new Set();
  const saved = () => [...watchers].forEach((work) => work());
  const deleted = new Set();
  // Con altri permessi le playlist già viste mostrerebbero ciò che non si può più vedere; quella aperta si rilegge da sé.
  context.onrights(() => {
    for (const [id, edits] of all) if (!edits.onchange && !edits.isBusy) all.delete(id);
  }, context.signal);
  /** @type {Playlists} */
  const playlists = {
    of(id) {
      const edits = all.get(id) ?? new Edits(id, context.signal, saved);
      all.set(id, edits);
      return edits;
    },
    /** Quelle eliminate da qui: finché un elenco non è riletto ci sono ancora. */
    deleted,
    forget(id) {
      deleted.add(id);
      saved();
    },
    saved,
    /** Avvisa quando il server ha confermato una modifica. */
    on(work, signal) {
      watchers.add(work);
      signal.addEventListener('abort', () => watchers.delete(work), { once: true });
    },
  };
  sessions.set(context, playlists);
  return playlists;
}
