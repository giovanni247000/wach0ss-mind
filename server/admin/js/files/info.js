import { ApiError, api } from '../api.js';
import { KINDS, personalNotes, titleOf } from '../archive.js';
import { iconButton } from '../controls.js';
import { dialog } from '../dialogs.js';
import { h, swap, throttle } from '../dom.js';
import { bytes, deadline, length } from '../format.js';
import { icon } from '../icons.js';
import { avatar, chip, failure, skeleton } from '../parts.js';
import { thumb } from '../thumbs.js';
import { placeText } from './action-folders.js';
import { placesOf } from './audience.js';

// Le informazioni di un file: accanto all'elenco, accanto all'anteprima, o in una finestra.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('../parts.js').Context} Context */
/** @typedef {{ context: Context, actions: import('./actions.js').Actions, folders: () => import('../folders.js').Folder[], signal: AbortSignal }} Source */

/** Passando in fretta da un file all'altro non si chiede nulla. */
const PAUSE = 150;

/** I permessi di tutti, per dire chi vede un file: li conosce solo chi amministra, e cambiano di rado. @type {WeakMap<Context, Promise<import('../classes.js').AdminClass[]>>} */
const rights = new WeakMap();
function rightsOf(/** @type {Context} */ context) {
  const known = rights.get(context);
  if (known) return known;
  const asked = api.get('/admin/classes', context.signal).then(({ items }) => items);
  rights.set(context, asked);
  asked.catch(() => rights.delete(context));
  context.onrights(() => rights.delete(context), context.signal);
  return asked;
}

/**
 * Si aggiornano da sole finché non scatta `signal`.
 * @param {Source} source
 * @param {string} id
 * @param {Item} [known] ciò che se ne sa già, per non far aspettare
 * @returns {HTMLElement}
 */
export function fileInfo(source, id, known) {
  const { context, signal } = source;
  const element = h('div', { class: 'file-info' }, skeleton(4));
  let item = known;
  /** Dove l'hanno messo gli altri: lo vede chi amministra. @type {{ user: import('../people.js').User, place: string }[]} */
  let places = [];
  /** Ciò che si vede adesso: se una rilettura non cambia nulla non si tocca. */
  let shown = '';
  let isGone = false;

  async function draw() {
    if (!item) return;
    const file = item;
    const place = await placeText(source, file);
    if (signal.aborted || item !== file) return;
    const now = JSON.stringify([file, place, places, context.classes, context.users]);
    if (now === shown) return;
    shown = now;
    swap(element, parts(source, file, place, places, refresh));
  }
  async function refresh() {
    if (isGone) return;
    try {
      const fresh = /** @type {Item} */ (await api.get(`/files/${id}`, signal));
      if (fresh.trashed_at !== null) return vanish();
      item = fresh;
      if (context.me.role === 'admin') await locate(fresh);
      await draw();
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ApiError && error.status === 404) vanish();
      // Se qualcosa si vede già resta lì.
      else if (!item) swap(element, failure(error, refresh));
    }
  }
  async function locate(/** @type {Item} */ file) {
    const [placements, classes] = await Promise.all([api.get(`/files/${id}/placements`, signal), rightsOf(context)]);
    places = placesOf({ ...file, placements: placements.items }, context.users, classes);
  }
  function vanish() {
    isGone = true;
    item = undefined;
    swap(element, h('div', { class: 'state' }, h('p', { class: 'info-gone' }, 'Questo file non c\'è più'), h('p', { class: 'hint' }, 'È stato eliminato, oppure non hai più il permesso di vederlo.')));
  }

  void draw();
  if (!item) void refresh();
  else if (context.me.role === 'admin') setTimeout(() => signal.aborted || refresh(), PAUSE);
  context.live.on(['files', 'folders'], throttle(() => signal.aborted || void refresh(), () => 700), signal);
  context.onrights(() => void draw(), signal);
  return element;
}

/** Tutto ciò che si sa di un file, e i punti in cui lo si può cambiare. */
function parts(/** @type {Source} */ { context, actions }, /** @type {Item} */ item, /** @type {string} */ place, /** @type {{ user: import('../people.js').User, place: string }[]} */ places, /** @type {() => Promise<void>} */ refresh) {
  const { me, users, classes } = context;
  const { media, can } = item;
  const own = item.class_ids.flatMap((id) => classes.find((klass) => klass.id === id) ?? []);
  const named = (/** @type {import('../parts.js').Class} */ klass) => ({ color: klass.color, name: titleOf(klass, item.subclass_ids) });
  const owner = users.find((user) => user.id === item.owner_id);
  /** Fa una cosa, e poi si vede subito com'è adesso. */
  const doing = (/** @type {() => Promise<void>} */ work) => async () => {
    await work();
    await refresh();
  };
  const classify = doing(() => actions.classify([item]));
  const who = item.owner_id === me.id ? 'Tu' : owner?.display_name ?? 'Utente eliminato';
  const alone = item.owner_id === me.id || !owner ? 'lo vedete solo tu' : `lo vedono solo ${owner.display_name}`;
  const row = (/** @type {string} */ label, /** @type {import('../dom.js').Child} */ value) => h('div', {}, h('dt', {}, label), h('dd', {}, value));
  const ratio = item.has_thumbnail && media?.width && media.height ? Math.min(2.2, Math.max(0.6, media.width / media.height)) : 1;
  const picture = thumb(item, { size: 'large', color: own[0]?.color });
  picture.style.setProperty('--w', String(ratio));

  return [
    h('div', { class: item.has_thumbnail ? 'info-picture' : 'info-picture info-plain' }, picture),
    h('div', { class: 'info-name' }, h('h2', {}, item.name), can.edit && iconButton({ icon: 'edit', label: 'Rinomina', onclick: doing(() => actions.rename(item)) })),
    h('section', {}, h('h3', {}, 'Classi'),
      own.length ? h('div', { class: 'info-chips' }, own.map((klass) => (can.edit ? h('button', { type: 'button', class: 'info-chip', title: 'Cambia classi', onclick: classify }, chip(named(klass))) : chip(named(klass))))) : h('p', { class: 'hint' }, 'Nessuna classe'),
      (own.length ? personalNotes(classes, item.class_ids) : [`Finché non ha una classe ${alone} e chi amministra il server.`]).map((note) => h('p', { class: 'hint' }, note)),
      can.edit && h('button', { type: 'button', class: 'quiet', onclick: classify }, own.length ? 'Cambia classi' : 'Scegli le classi')),
    h('section', {}, h('h3', {}, 'Nelle mie cartelle'), h('p', { class: 'info-place' }, icon(item.placed ? 'files' : 'inbox'), h('span', {}, place)),
      h('button', { type: 'button', class: 'quiet', onclick: doing(() => actions.move([item])) }, 'Sposta')),
    h('section', {}, h('h3', {}, 'Dettagli'), h('dl', { class: 'info-list' },
      row('Proprietario', h('span', { class: 'info-person' }, avatar(owner ?? { color: 'var(--soft)', display_name: '?' }), who)), row('Dimensione', bytes(item.size)), row('Tipo', formatOf(item)),
      !!media?.width && !!media.height && row('Risoluzione', `${media.width} × ${media.height}`), !!media?.duration && row('Durata', length(media.duration)), !!media?.artist && row('Artista', media.artist),
      !!media?.album && row('Album', media.album), !!media?.taken_at && row('Scattato', deadline(media.taken_at)), row('Modificato', deadline(item.modified_at)), row('Aggiunto', deadline(item.created_at)))),
    places.length > 0 && h('section', {}, h('h3', {}, 'Dove l\'hanno messo'), h('ul', { class: 'info-places' }, places.map(({ user, place: where }) =>
      h('li', {}, avatar(user), h('span', {}, user.id === me.id ? 'Tu' : user.display_name, h('span', { class: 'hint' }, where)))))),
  ];
}

/** "Immagine JPG", "Documento PDF"; di un file sconosciuto resta l'estensione. */
export function formatOf(/** @type {Pick<Item, 'kind' | 'ext'>} */ { kind, ext }) {
  const name = ext.toUpperCase();
  return kind === 'other' ? name || 'File' : `${KINDS[kind][0]} ${name}`.trim();
}

/** Le stesse, in una finestra. */
export const showInfo = async (/** @type {Omit<Source, 'signal'>} */ source, /** @type {Item} */ item) => {
  const open = new AbortController();
  await dialog('Informazioni', (close) => [
    fileInfo({ ...source, signal: open.signal }, item.id, item), h('div', { class: 'actions' }, h('button', { type: 'button', autofocus: true, onclick: () => close() }, 'Chiudi')),
  ], { class: 'info-window' });
  open.abort();
};
