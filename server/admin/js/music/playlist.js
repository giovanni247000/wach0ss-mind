import { h, swap } from '../dom.js';
import { icon } from '../icons.js';
import { avatar } from '../parts.js';
import { addTracksTo } from './add-tracks.js';
import { playlistCover } from './covers.js';
import { playlistsOf } from './edits.js';
import { hero } from './hero.js';
import { playlistPageEntries } from './menus.js';
import { titleOf } from './names.js';
import { rowsOf } from './rows.js';
import { openTable } from './table.js';
import { amount, ownerName } from './tiles.js';

// Una playlist: i brani nell'ordine scelto da chi l'ha creata, che chi può modificarla cambia trascinandoli.

/** @param {import('./desk.js').Desk} desk @param {import('./desk.js').Opening} opening @returns {import('./desk.js').Screen} */
export function openPlaylist(desk, { view: { id }, room, signal }) {
  const { context, library } = desk;
  const edits = playlistsOf(context).of(id);
  /** Prima di averla letta vale ciò che ne dice l'elenco. */
  const now = () => (edits.isGone ? null : edits.playlist ?? library.playlists?.find((playlist) => playlist.id === id) ?? null);
  const canEdit = () => edits.ready && !!now()?.can_edit;
  const listing = () => ({ origin: edits.origin, tracks: edits.entries.map(({ file }) => file), places: edits.entries.map((entry) => entry.id) });
  let isArranging = false;

  const table = openTable(desk, {
    label: 'Brani', look: { hasAlbum: true }, room, signal, listing, remove: (ids) => edits.remove(ids),
    // Lasciando una riga dov'era si ridisegna lo stesso: intanto può essere arrivato altro.
    reorder: (ids) => {
      edits.reorder(ids);
      draw();
    },
  });
  const tools = h('div', { class: 'music-tools' });
  const add = () => void addTracksTo(context, edits);
  const more = h('div', { class: 'playlist-more' }, h('button', { type: 'button', class: 'quiet', onclick: add }, icon('plus'), h('span', {}, 'Aggiungi brani')));
  /** Dice dov'è finito un brano spostato con la tastiera. */
  const spoken = h('p', { class: 'hidden-text', role: 'status' });
  const bar = h('div', { class: 'music-bar' }, tools, table.bar);
  const element = h('div', {}, bar, table.element, more, spoken);

  function arrange(/** @type {boolean} */ isOn) {
    if (isOn === isArranging) return;
    isArranging = isOn;
    table.arrange(isOn);
    bar.toggleAttribute('data-arranging', isOn);
    swap(tools, isOn && [h('p', { class: 'hint' }, 'Trascina i brani nell\'ordine che vuoi, o toglili.'), h('button', { type: 'button', id: 'fine', class: 'primary', onclick: () => arrange(false) }, 'Fine')]);
    draw();
    document.getElementById(isOn ? 'fine' : 'altro')?.focus({ preventScroll: true });
  }

  function draw() {
    // Mentre si trascina una riga le altre non si toccano: si ridisegna quando la si lascia.
    if (element.querySelector('.sorting')) return;
    table.canRemove = canEdit();
    if (isArranging && (!canEdit() || !edits.entries.length)) return arrange(false);
    table.draw({
      parts: [{ id: 'playlist', rows: edits.isGone ? [] : rowsOf(edits.entries, (entry) => ({ id: entry.id, track: entry.file })) }], ready: edits.ready || edits.isGone, error: edits.error, retry: () => {
        void edits.read();
        draw();
      },
      blank: () => (edits.isGone ? { title: 'Questa playlist non c\'è più', text: 'È stata eliminata, o chi l\'ha creata non la condivide più.' }
        : canEdit() ? { title: 'Ancora nessun brano', text: 'Scegli dall\'archivio quelli da ascoltare insieme.', action: { label: 'Aggiungi brani', run: add } }
        : { title: 'Ancora nessun brano', text: 'Chi l\'ha creata non ci ha messo nulla che tu possa ascoltare.' }),
    });
    more.hidden = !canEdit() || !edits.entries.length || isArranging;
    room.onchange();
  }

  /** Porta delle voci davanti a un'altra, o in fondo. */
  function move(/** @type {string[]} */ ids, /** @type {string | null} */ before) {
    const moved = new Set(ids);
    const order = edits.entries.map((entry) => entry.id);
    // La voce davanti a cui andare può essere una di quelle che si spostano: vale la prima che resta ferma dopo di lei.
    const stop = before === null ? undefined : order.slice(order.indexOf(before)).find((one) => !moved.has(one));
    const rest = order.filter((one) => !moved.has(one));
    const at = stop === undefined ? rest.length : rest.indexOf(stop);
    edits.reorder([...rest.slice(0, at), ...order.filter((one) => moved.has(one)), ...rest.slice(at)]);
  }
  /** Con Alt e una freccia una riga, o quelle scelte, salgono e scendono di un posto. */
  table.element.addEventListener('keydown', (event) => {
    const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    const here = table.field.at(event.target);
    if (!step || !event.altKey || !here || !canEdit() || isArranging) return;
    event.preventDefault();
    const order = edits.entries.map((entry) => entry.id);
    const ids = table.choice.ids.has(here.id) ? order.filter((one) => table.choice.ids.has(one)) : [here.id];
    const [first, last] = [order.indexOf(ids[0]), order.indexOf(/** @type {string} */ (ids.at(-1)))];
    if (step < 0 ? first === 0 : last === order.length - 1) return;
    move(ids, step < 0 ? order[first - 1] : order[last + 2] ?? null);
    spoken.textContent = `${titleOf(here.item.track)}, posizione ${edits.entries.findIndex((entry) => entry.id === here.id) + 1} di ${edits.entries.length}`;
  }, { signal });

  edits.onchange = draw;
  signal.addEventListener('abort', () => (edits.onchange = null));

  return {
    element, draw, table, fields: [table.field],
    refresh() {
      const reading = edits.read();
      // Prima aspetta le modifiche in viaggio: sembrerebbe un server lento, e ciò che fanno gli altri si leggerebbe molto più tardi.
      return edits.isBusy ? undefined : reading;
    },
    heading() {
      const path = /** @type {[string, string][]} */ ([[desk.href({ place: 'home' }), 'Musica'], [desk.href({ place: 'playlists' }), 'Playlist']]);
      const playlist = now();
      if (!playlist && (edits.isGone || edits.error)) return { title: 'Playlist', path, facts: 'niente' };
      // Aperta dal suo indirizzo: finché non si sa com'è ne tiene il posto una senza nome.
      if (!playlist) {
        const cover = () => playlistCover({ cover_file_ids: [] }, 'large');
        return hero(desk, { title: 'Playlist', path, face: null, cover, facts: 'attesa', lines: ['\u00a0'], canPlay: false, source: listing, menu: () => [] });
      }
      const { name, shared, owner_id: ownerId, track_count: count, cover_file_ids: covers } = playlist;
      const [isMine, owner, isEmpty] = [ownerId === context.me.id, desk.person(ownerId), edits.ready && !edits.entries.length];
      const who = (shared || !isMine) && h('span', { class: 'hero-owner' }, owner && avatar(owner), isMine ? 'Creata da te' : ownerName(desk, playlist));
      const menu = () => {
        const fresh = now();
        return fresh ? playlistPageEntries(desk, fresh, {
          source: listing, isEmpty: !edits.entries.length, add, arrange: () => arrange(true), share: (isShared) => edits.share(isShared),
          gone: () => signal.aborted || desk.page.go(desk.href({ place: 'playlists' }), { replace: true }),
        }) : [];
      };
      return hero(desk, {
        title: name, path, facts: [shared, ownerId, owner, amount(playlist), isEmpty], canPlay: edits.entries.length > 0, hasMenu: edits.ready && menu().length > 0,
        face: covers, cover: () => playlistCover(playlist, 'large'),
        lines: [who, isEmpty || !count ? null : amount(playlist), shared && h('span', { class: 'hero-shared' }, icon('people'), 'Condivisa con tutti')], source: listing, menu,
      });
    },
    get isReady() {
      return edits.ready || edits.isGone;
    },
    get move() {
      return canEdit() && !isArranging ? move : null;
    },
  };
}
