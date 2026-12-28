import { personalNotes, usable } from '../archive.js';
import { h } from '../dom.js';
import { counted } from '../format.js';
import { ROOT } from '../folders.js';
import { link, tile } from '../parts.js';
import { hrefOf } from './address.js';
import { hasFilters } from './filters.js';
import { LATEST, readOrder } from './order.js';
import { UNPLACED, both, kindName } from './words.js';

// Le schermate dell'archivio a parole: come si chiamano, dove stanno, che cosa dicono quando sono vuote, che cosa ci si può aggiungere.

/** @typedef {import('./address.js').View} View */
/** @typedef {import('../parts.js').Context} Context */
/** @typedef {import('./library.js').Library} Library */
/** @typedef {import('./listing.js').Blank} Blank */

export const HOME = 'File';
export const RECENT = 'Recenti';
export const LOOSE = 'Da classificare';
export const TRASH = 'Cestino';

/** Perché non si può aggiungere nulla. */
export const noClassReason = (/** @type {Context} */ { me }) =>
  me.role === 'admin' ? 'Prima di aggiungere file crea una classe, in Amministrazione' : 'Chi amministra il server non ti ha ancora dato una classe in cui aggiungere';
/** Lo stesso, e per chi può rimediare il collegamento. */
export const noClassNote = (/** @type {Context} */ context) => h('p', { class: 'hint' }, `${noClassReason(context)}. `, context.me.role === 'admin' && link('#/classi/nuova', 'Creala adesso'));

/** Che cosa si è cercato, in una riga: “bolletta” in Casa e Documenti. */
export function searchTitle(/** @type {Context} */ { classes }, /** @type {View} */ { text, kinds, classes: ids }) {
  const filters = both([...ids.flatMap((id) => classes.find((klass) => klass.id === id)?.name ?? []), ...kinds.map(kindName)]);
  return text ? `“${text}”${filters && ` in ${filters}`}` : filters || 'Cerca';
}

/** L'ordine di una schermata, e quale delle due memorie lo tiene. In Recenti, Da classificare e nel cestino è sempre lo stesso. */
export function orderOf(/** @type {Context} */ { prefs }, /** @type {View} */ { place }, /** @type {boolean} */ isPicked) {
  if (place === 'folder') return { memory: /** @type {const} */ ('folders'), order: readOrder(prefs, 'folders') };
  // Cercando conta ciò che è nuovo, finché non si sceglie un ordine.
  if (place === 'class' || place === 'unplaced' || place === 'search') return { memory: /** @type {const} */ ('archive'), order: place === 'search' && !isPicked ? LATEST : readOrder(prefs, 'archive') };
  return { memory: null, order: place === 'unclassified' ? { by: /** @type {const} */ ('created'), desc: true } : LATEST };
}

/**
 * Il titolo, il percorso, e ciò che si legge sotto.
 * @param {Context} context
 * @param {Library} library
 * @param {View} view
 * @param {number} found quanti file ci sono nell'elenco; zero finché non sono arrivati tutti
 * @returns {{ title: string, path: [href: string, label: string][], mark: Node | null, about: (string | false | null | undefined)[] }}
 */
export function headingOf(context, library, view, found) {
  const { place, id } = view;
  /** @type {[href: string, label: string]} */
  const home = [hrefOf({ place: 'home' }), HOME];
  const plain = { unplaced: UNPLACED, recent: RECENT, unclassified: LOOSE, trash: TRASH };
  if (place === 'home') return { title: HOME, path: [], mark: null, about: [] };
  if (place === 'search') return { title: searchTitle(context, view), path: [home], mark: null, about: [found > 0 && counted(found, 'file', 'file')] };
  if (place === 'class') {
    const klass = context.classes.find((one) => one.id === id);
    const person = view.person !== null && view.person !== context.me.id && context.users.find((user) => user.id === view.person)?.display_name;
    // Il numero non cambia con i filtri. Quello di una classe personale però conta solo i propri file: guardando quelli di un altro direbbe zero.
    const all = person && klass?.scope === 'personal' ? found : library.summary?.by_class[/** @type {string} */ (id)] ?? 0;
    const count = (all > 0 || !person) && library.summary && counted(all, 'file', 'file');
    return { title: klass?.name ?? 'Classe', path: [home], mark: klass ? tile(klass) : null, about: klass ? [
      [klass.description, count].filter(Boolean).join(' · '), ...personalNotes(context.classes, [klass.id]), person && `Ci sono anche i file privati di ${person}.`,
    ] : [] };
  }
  if (place !== 'folder') return { title: plain[place], path: [home], mark: null, about: [] };
  const folder = library.find(id);
  /** Dalla radice fino alla cartella che contiene questa. @type {[string, string][]} */
  const path = [];
  for (let above = folder && library.find(folder.parent_id); above; above = library.find(above.parent_id)) path.unshift([hrefOf({ place, id: above.id }), above.name]);
  if (id === null) return { title: ROOT, path: [home], mark: null, about: [] };
  return { title: folder?.name ?? 'Cartella', path: [home, [hrefOf({ place }), ROOT], ...path], mark: null, about: folder ? [library.contents(folder)] : [] };
}
/** Le righe sotto il titolo. */
export const aboutLines = (/** @type {(string | false | null | undefined)[]} */ lines) => lines.filter(Boolean).map((line) => h('span', { class: 'about-line' }, line));

/**
 * Dove finisce ciò che si aggiunge da qui, e perché eventualmente non si può. Fuori da cartelle e classi si parte dalla radice, e le classi si scelgono nel foglio.
 * @param {Context} context @param {Library} library @param {Pick<View, 'place' | 'id'>} view
 * @returns {{ to: import('../uploads.js').Destination, barred: string, name: string }}
 */
export function destinationOf(context, library, { place, id, part }) {
  const reason = usable(context, 'files').length ? '' : `${noClassReason(context)}.`;
  if (place === 'class') {
    const klass = context.classes.find((one) => one.id === id);
    return { to: { folderId: null, classIds: [/** @type {string} */ (id), ...(part && part !== 'none' ? [part] : [])] }, name: klass?.name ?? '', barred: reason || (klass?.grant.add ? '' : `Non puoi mettere file nella classe ${klass?.name ?? ''}.`) };
  }
  const folder = place === 'folder' ? library.find(id) : undefined;
  return { to: { folderId: folder?.id ?? null }, name: folder?.name ?? ROOT, barred: reason };
}

/**
 * Che cosa dire quando non c'è nulla.
 * @param {Context} context
 * @param {View} view
 * @param {{ add: (button: HTMLElement) => void, change: (changes: Partial<View>) => void, go: (view: Partial<View> & { place: import('./address.js').Place }) => void }} run
 * @returns {Blank}
 */
export function blankOf(context, view, { add, change, go }) {
  const { place, id, text } = view;
  const canAdd = usable(context, 'files').length > 0;
  const isFiltered = hasFilters(view);
  const days = counted(context.server.trash_days, 'giorno', 'giorni');
  const clear = { label: 'Togli i filtri', run: () => change({ kinds: [], classes: [], person: null }) };
  if ((place === 'unplaced' || place === 'recent') && isFiltered) return { title: 'Nessun file di questo tipo', text: 'Stai vedendo solo i tipi scelti nel filtro.', action: { ...clear, label: 'Mostra tutti' } };
  switch (place) {
    case 'folder':
      return canAdd ? { title: 'Ancora niente qui', text: 'Aggiungi un file, oppure sposta qui quelli che hai già.', action: { label: 'Aggiungi', run: add } }
        : { title: 'Ancora niente qui', text: 'Sposta qui i file che vuoi tenere insieme: cambia solo la tua sistemazione.' };
    case 'class': {
      if (isFiltered) return { title: 'Nessun file con questi filtri', text: 'Senza filtri vedi tutta la classe.', action: clear };
      const klass = context.classes.find((one) => one.id === id);
      const title = `Nessun file in ${klass?.name}`;
      return klass?.grant.add ? { title, text: 'Il primo può essere tuo.', action: { label: 'Aggiungi', run: add } } : { title, text: 'Qui compariranno i file che gli altri mettono in questa classe.' };
    }
    case 'unplaced':
      return { title: 'Tutto a posto', text: 'Qui trovi i file nuovi degli altri, finché non li metti in una tua cartella.' };
    case 'recent':
      return { title: 'Ancora nessun file', text: 'Qui trovi gli ultimi file aggiunti o modificati, tuoi e degli altri.' };
    case 'unclassified':
      return { title: 'Tutto classificato', text: 'I file che copi dall\'app File del telefono senza scegliere una classe arrivano qui.', action: { label: 'Torna all\'archivio', run: () => go({ place: 'home' }) } };
    case 'trash':
      return { title: 'Il cestino è vuoto', text: `I file eliminati restano qui per ${days}, poi spariscono.` };
    default:
      if (!isFiltered) return { title: `Nessun risultato per “${text}”` };
      return { title: 'Nessun file con questi filtri', text: 'Hai cercato solo tra i file scelti dai filtri.', action: { ...clear, label: 'Cerca in tutto l\'archivio' } };
  }
}

/** Che cosa dire se non esiste più. @returns {{ gone?: Blank, isGone?: boolean }} */
export function goneOf(/** @type {Context} */ context, /** @type {Library} */ library, /** @type {View} */ { place, id }, /** @type {(view: Partial<View> & { place: import('./address.js').Place }) => void} */ go) {
  if (place === 'class') {
    const gone = { title: 'Questa classe non c\'è più', text: 'Chi amministra il server l\'ha tolta, oppure non hai più il permesso di vederla.' };
    return { gone, isGone: !context.classes.some((klass) => klass.id === id && klass.area === 'files') };
  }
  if (place !== 'folder' || id === null) return {};
  const text = `Forse l'hai eliminata da un altro dispositivo. I file che conteneva sono in ${UNPLACED}. Se l'indirizzo te l'ha mandato qualcuno, la cartella è sua: ognuno vede solo le proprie.`;
  return { gone: { title: 'Questa cartella non c\'è più', text, action: { label: `Vai a ${UNPLACED}`, run: () => go({ place: 'unplaced' }) } }, isGone: library.ready && !library.find(id) };
}
