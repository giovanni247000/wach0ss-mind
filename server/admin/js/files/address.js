import { KINDS } from '../archive.js';

// Gli indirizzi dell'archivio: che cosa si sta guardando, e che cosa bisogna chiedere al server per mostrarlo.

/** @typedef {import('../archive.js').Kind} Kind */
/** @typedef {'home' | 'folder' | 'class' | 'unplaced' | 'recent' | 'unclassified' | 'trash' | 'search'} Place */
/**
 * Ciò che si sta guardando.
 * - `id`: la cartella aperta (`null` è la radice), o la classe
 * - `kinds`, `classes`: i filtri. In una classe `classes` ha al massimo quella in comune
 * - `part`: in una classe, la sottoclasse; 'none' sono i file che non ne hanno
 * - `person` e `everyone` servono solo a chi amministra, in una classe: i file di una persona, e dove li ha messi ognuno
 * - `seen`: il file di cui è aperta l'anteprima
 * - `text`: le parole cercate. Non stanno nell'indirizzo, che il browser ricorda e mostra a chi si siede dopo: solo identificativi
 * @typedef {{ place: Place, id: string | null, kinds: Kind[], classes: string[], part: string | null, person: string | null, everyone: boolean, seen: string | null, text: string }} View
 */

/** @type {[place: Place, way: string][]} */
const WAYS = [['home', ''], ['folder', 'cartelle'], ['unplaced', 'da-sistemare'], ['recent', 'recenti'], ['unclassified', 'da-classificare'], ['trash', 'cestino'], ['search', 'cerca']];
/** Dove si può filtrare per tipo, e dove per classe. Altrove un filtro nell'indirizzo toglierebbe dei file senza dirlo. @type {Place[]} */
const KINDLY = ['class', 'unplaced', 'recent', 'search'];
/** @type {Place[]} */
const CLASSY = ['class', 'search'];
const isId = (/** @type {string | null | undefined} */ text) => /^\w+$/.test(text ?? '');

/** Che cosa mostrare, da ciò che segue `#/file`; `null` se l'indirizzo non esiste. @returns {View | null} */
export function viewOf(/** @type {string[]} */ params, /** @type {URLSearchParams} */ query, text = '') {
  const [way = '', id] = params;
  const person = query.get('persona');
  const seen = query.get('vedi');
  const part = query.get('sottoclasse');
  const isInner = params.length === 2 && isId(id);
  const place = isInner && way === 'cartella' ? 'folder' : isInner && way === 'classe' ? 'class' : params.length < 2 ? WAYS.find((one) => one[1] === way)?.[0] : undefined;
  if (!place) return null;
  return {
    place, id: isInner ? id : null, seen: isId(seen) ? seen : null, text,
    kinds: KINDLY.includes(place) ? /** @type {Kind[]} */ ([...new Set(query.getAll('tipo'))].filter((kind) => Object.hasOwn(KINDS, kind))) : [],
    classes: CLASSY.includes(place) ? [...new Set(query.getAll('classe'))].filter((one) => isId(one) && one !== id) : [],
    part: place === 'class' && isId(part) ? part : null, person: place === 'class' && isId(person) ? person : null, everyone: place === 'class' && query.get('ognuno') === '1',
  };
}

/** Senza i filtri che per chi guarda non valgono: una classe che non c'è più, le persone se non si amministra. @returns {View} */
export function allowedView(/** @type {import('../parts.js').Context} */ { me, classes, users }, /** @type {View} */ view) {
  const isAdmin = me.role === 'admin';
  const parts = classes.find(({ id }) => view.place === 'class' && id === view.id)?.subclasses ?? [];
  return {
    ...view, classes: view.classes.filter((id) => classes.some((klass) => klass.id === id && klass.area === 'files')), everyone: isAdmin && view.everyone,
    part: parts.length && (view.part === 'none' || parts.some(({ id }) => id === view.part)) ? view.part : null,
    person: isAdmin && users.some(({ id }) => id === view.person) ? view.person : null,
  };
}

/** L'indirizzo di una schermata: ciò che non si dice vale come assente. @param {Partial<View> & { place: Place }} view */
export function hrefOf({ place, id = null, kinds = [], classes = [], part = null, person = null, everyone = false, seen = null }) {
  const way = id === null ? WAYS.find((one) => one[0] === place)?.[1] : `${place === 'folder' ? 'cartella' : 'classe'}/${id}`;
  const query = new URLSearchParams([
    ...kinds.map((kind) => ['tipo', kind]), ...classes.map((klass) => ['classe', klass]), ...(part ? [['sottoclasse', part]] : []), ...(person ? [['persona', person]] : []), ...(everyone ? [['ognuno', '1']] : []), ...(seen ? [['vedi', seen]] : []),
  ]).toString();
  return `#/file${way && `/${way}`}${query && `?${query}`}`;
}

/** Vero se è la stessa schermata, anche con filtri diversi o con l'anteprima aperta. */
export const isSame = (/** @type {View} */ a, /** @type {View} */ b) => a.place === b.place && a.id === b.id;

/** La richiesta che riempie un elenco. Con più classi si vogliono i file che le hanno tutte: chi aggiunge un filtro restringe. */
export function requestOf(/** @type {View} */ view, /** @type {import('./order.js').Order} */ order) {
  if (view.place === 'trash') return '/trash';
  const classes = [...(view.place === 'class' ? [/** @type {string} */ (view.id)] : []), ...view.classes];
  const folder = view.place === 'folder' ? view.id ?? 'root' : view.place === 'unplaced' ? 'unplaced' : null;
  return `/files?${new URLSearchParams([
    ...(folder ? [['folder', folder]] : []), ...(view.place === 'unclassified' ? [['unclassified', '1']] : []), ...classes.map((id) => ['class', id]), ...(classes.length > 1 ? [['class_match', 'all']] : []),
    ...(view.part ? [['subclass', view.part]] : []),
    ...view.kinds.map((kind) => ['kind', kind]), ...(view.person ? [['owner', view.person]] : []), ...(view.everyone ? [['include', 'placements']] : []), ...(view.text ? [['query', view.text]] : []),
    ['sort', order.by], ['order', order.desc ? 'desc' : 'asc'],
  ])}`;
}
