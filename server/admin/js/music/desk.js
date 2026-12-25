import { toast, toastError } from '../dialogs.js';
import { download } from '../files/action-download.js';
import { addToPlaylist } from './add.js';
import { hrefOf } from './address.js';
import { playlistsOf } from './edits.js';
import { albumId, discography, tracksOf } from './groups.js';
import { openLibrary } from './library.js';
import { leadKey } from './names.js';
import { artistTracks, namesakes } from './tracks.js';

// Ciò che le schermate della musica hanno in comune: che cosa si sa, gli elenchi già letti, che cosa si può fare con dei brani.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('../player.js').Listing} Listing */
/** @typedef {import('./address.js').View} View */
/** @typedef {import('./edits.js').Playlist} Playlist */
/** Dei brani da ascoltare insieme: quelli di un album, di un artista o di una playlist si chiedono solo quando servono. @typedef {() => Listing | Promise<Listing>} Source */
/** Ciò che si prende trascinando: `rows` sono le righe di un elenco, che nella stessa playlist cambiano posto. @typedef {{ label: string, icon: string, source: Source, rows?: import('./rows.js').Row[] }} Load */
/**
 * Ciò che la pagina dà alle sue schermate.
 * - `scroller`: ciò che scorre, `null` se è la finestra
 * - `onchange`: è cambiato ciò che si vede, e forse anche il titolo o i comandi
 * - `toTop`: si guarda altro, e si riparte dalla cima dell'elenco
 * - `change`: cambia l'indirizzo senza lasciare un passo da ripercorrere (un filtro, un ordine); `write` tiene a mente le parole cercate dentro una schermata
 * @typedef {{ scroller: () => HTMLElement | null, onchange: () => void, toTop: () => void, change: (changes: Partial<View>) => void, write: (words: string) => void }} Room
 */
/**
 * Il titolo della pagina, con ciò che gli sta intorno. Ogni parte si ridisegna solo se cambia ciò da cui dipende: rifacendola uguale chi usa la tastiera perderebbe il segno, e la copertina farebbe un lampo.
 * - `facts`: da che cosa dipende `about`, ciò che si legge sotto il titolo; `face`: da che cosa dipende `mark`, la copertina; `offer`: da che cosa dipendono i comandi
 * - `isHero`: copertina grande, con titolo e comandi accanto
 * @typedef {{
 *   title: string, path: [href: string, label: string][], facts?: unknown, about?: () => import('../dom.js').Child, face?: unknown, mark?: () => import('../dom.js').Child,
 *   offer?: unknown, actions?: () => import('../dom.js').Child[], isHero?: boolean,
 * }} Heading
 */
/**
 * Una schermata.
 * - `fields`: i gruppi di voci tra cui muoversi, dall'alto in basso; `table`: l'elenco dei brani, se c'è
 * - `show`: l'indirizzo è cambiato, ma si guarda ancora la stessa cosa (se manca basta `draw`); `draw`: sono cambiati la musica, i permessi, le classi; `refresh` legge, appena aperta e poi quando qualcosa cambia
 * - `isReady`: è arrivato tutto ciò che serve per ritrovarsi dove si era; `rows`: quante righe sono arrivate
 * - `move`: in una playlist che si può modificare, porta delle righe davanti a un'altra, o in fondo
 * @typedef {{
 *   element: HTMLElement, fields: import('./field.js').Field<any>[], table?: import('./table.js').Table, heading: () => Heading, draw: () => void, show?: (view: View, words: string) => void, refresh?: () => unknown,
 *   readonly isReady: boolean, readonly rows?: number, readonly move?: ((ids: string[], before: string | null) => void) | null,
 * }} Screen
 */
/** @typedef {{ view: View, words: string, rows: number, room: Room, signal: AbortSignal }} Opening */
/** @typedef {ReturnType<typeof openDesk>} Desk */

/** Quanti elenchi si ritrovano già pieni tornando indietro. */
const KEPT = 12;
/** Se il server risponde prima, dire che si aspetta sarebbe solo un lampo. */
const SOON = 500;

/** @param {import('../parts.js').Page} page */
export function openDesk(page) {
  const { context, signal } = page;
  const { player } = context;
  const library = openLibrary(page);
  /** @type {Map<string, any>} */
  const lists = new Map();

  /** Che cosa si può vedere. Lo spazio usato cambia a ogni file, e non c'entra. */
  const rights = () => JSON.stringify([context.me.can, context.me.role, context.classes]);
  let known = rights();
  context.onrights(() => {
    if (rights() === known) return;
    known = rights();
    // Gli elenchi letti prima potrebbero mostrare ciò che non si può più vedere; quello aperto si rilegge da sé.
    for (const [key, list] of lists) if (!list.onchange) lists.delete(key);
  }, signal);

  /** I brani di una raccolta, se ce ne sono. Continua anche andando altrove: si è chiesto di ascoltarli. */
  async function tracksIn(/** @type {Source} */ source) {
    const waiting = setTimeout(() => toast('Preparo i brani'), SOON);
    try {
      const listing = await source();
      if (listing.tracks.length) return listing;
      toast('Qui non ci sono più brani');
    } catch (error) {
      toastError(error);
    } finally {
      clearTimeout(waiting);
    }
    return null;
  }
  /** Che cosa farne, quando ci sono. @type {(work: (tracks: Item[]) => unknown) => (source: Source) => Promise<void>} */
  const withTracks = (work) => async (source) => {
    const listing = await tracksIn(source);
    if (listing) await work(listing.tracks);
  };

  return {
    page, context, library, withTracks,
    /** L'indirizzo di una schermata, con la classe che si sta guardando. */
    href: (/** @type {Partial<View> & { place: import('./address.js').Place }} */ view) => hrefOf({ classId: library.classId, ...view }),
    person: (/** @type {string} */ id) => context.users.find((user) => user.id === id),
    /** Un elenco letto da poco si ritrova com'era. @template {{ onchange: unknown }} T @param {string} key @param {() => T} make @returns {T} */
    list(key, make) {
      const list = lists.get(key) ?? make();
      lists.delete(key);
      lists.set(key, list);
      for (const old of lists.keys()) if (lists.size > KEPT) lists.delete(old);
      return list;
    },

    /** @type {(album: import('./groups.js').Album) => Source} */
    albumSource: (album) => async () => ({ origin: `album/${albumId(album)}`, tracks: tracksOf(album, await namesakes(album.album, context.signal)) }),
    /** @type {(name: string) => Source} */
    artistSource: (name) => async () => ({ origin: `artista/${leadKey(name)}`, tracks: discography(await artistTracks(name, context.signal)).tracks }),
    /** @type {(playlist: Playlist) => Source} */
    playlistSource: ({ id }) => async () => playlistsOf(context).of(id).listing(),

    async play(/** @type {Source} */ source, shuffle = false) {
      const listing = await tracksIn(source);
      if (listing) player.play(listing, { shuffle });
    },
    playNext: withTracks((tracks) => player.next(tracks)),
    queue: withTracks((tracks) => player.append(tracks)),
    addTo: withTracks((tracks) => addToPlaylist(context, tracks)),
    /** Lo stesso brano può essere due volte in una playlist, ma sul computer ne basta uno. */
    save: withTracks((tracks) => download({ files: [...new Map(tracks.map((track) => [track.id, track])).values()] })),
  };
}
