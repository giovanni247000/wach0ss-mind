import { iconButton, popup } from '../controls.js';
import { h, nodes } from '../dom.js';
import { counted, length, total } from '../format.js';
import { titleOf } from '../music/names.js';
import { sortable } from '../sortable.js';
import { thumb } from '../thumbs.js';
import { repeatButton, shuffleButton } from './buttons.js';

// Che cosa viene dopo: si preme per saltarci, si trascina per spostare, si toglie. È la stessa nella barra e nel lettore grande.

/** @typedef {import('./queue.js').Entry} Entry */

/** Quante righe per volta: la coda può averne cinquemila. */
const PORTION = 100;
const ENDINGS = { off: 'Dopo questo brano la musica si ferma', all: 'Dopo questo brano si ricomincia dal primo', one: 'Questo brano si ripete' };

/**
 * La coda e il pulsante che la mostra. Finché è nascosta non disegna nulla.
 * @param {{ playback: import('./playback.js').Playback, context: import('../parts.js').Context, signal: AbortSignal, canClose?: boolean, onchoose: (on: boolean) => void }} parts
 *   `canClose`: si chiude anche da dentro; `onchoose`: qualcuno l'ha aperta o chiusa
 */
export function queuePanel({ playback, context, signal, canClose = false, onchoose }) {
  const { queue } = playback;
  /** Quelle disegnate, con la loro voce. @type {Map<number, HTMLElement>} */
  const rows = new Map();
  let most = PORTION;
  let isEditing = false;

  const about = h('p', { class: 'queue-about' });
  const more = iconButton({
    icon: 'more', label: 'Altro', 'aria-haspopup': 'menu',
    onclick: () => queue.upcoming.length && popup(more, [
      { label: 'Riordina e togli', icon: 'sort', run: () => edit(true) },
      { label: 'Svuota la coda', icon: 'trash', danger: true, run: () => playback.clear() },
    ], { label: 'Altro' }),
  });
  const done = h('button', { type: 'button', class: 'quiet', hidden: true, onclick: () => edit(false) }, 'Fine');
  const title = h('h2', { tabindex: -1 }, 'In coda');
  const list = h('ol', { class: 'queue-list' });
  const rest = h('div', { class: 'queue-rest' });
  const ending = h('p', { class: 'queue-ending' });
  const scroller = h('div', { class: 'queue-scroller' }, list, rest, ending);
  const spoken = h('p', { class: 'hidden-text', role: 'status' });
  const element = h('div', { class: 'queue', tabindex: -1 },
    h('div', { class: 'queue-head' }, h('div', { class: 'queue-title' }, title, about),
      ...[shuffleButton, repeatButton].map((button) => button(playback, signal, () => !playback.isLong)), done, more,
      canClose && iconButton({ icon: 'close', label: 'Nascondi la coda', onclick: () => choose(false) })),
    scroller, spoken);
  const toggle = iconButton({ icon: 'queue', label: 'Mostra la coda', onclick: () => choose(element.hidden) });

  function show(/** @type {boolean} */ on) {
    element.hidden = !on;
    toggle.title = on ? 'Nascondi la coda' : 'Mostra la coda';
    toggle.setAttribute('aria-label', toggle.title);
    toggle.setAttribute('aria-expanded', String(on));
    if (on) draw();
    else if (isEditing) edit(false);
  }
  const choose = (/** @type {boolean} */ on) => {
    show(on);
    onchoose(on);
  };

  function edit(/** @type {boolean} */ on) {
    isEditing = on;
    element.classList.toggle('queue-editing', on);
    done.hidden = !on;
    more.hidden = on;
    (on ? done : more).focus();
  }

  function row(/** @type {Entry} */ { id, file }) {
    const name = titleOf(file);
    const { artist, duration } = file.media ?? {};
    const color = file.class_ids.flatMap((one) => context.classes.find((klass) => klass.id === one)?.color ?? [])[0];
    // Il secondo di un doppio clic troverebbe al suo posto la riga seguente, e salterebbe anche quella.
    const onclick = (/** @type {MouseEvent} */ { detail }) => detail > 1 || isEditing || leave(id, () => playback.jump(id));
    const track = h('button', { type: 'button', class: 'queue-track', title: [name, artist].filter(Boolean).join('\n'), onclick },
      thumb(file, { color }), h('span', { class: 'queue-names' }, h('span', { class: 'queue-name', dir: 'auto' }, name), artist && h('span', { class: 'queue-artist', dir: 'auto' }, artist)),
      !!duration && h('span', { class: 'queue-length' }, length(duration)));
    const remove = () => leave(id, () => playback.remove(id));
    return h('li', {
      class: 'queue-row', 'data-id': id,
      oncontextmenu: (/** @type {MouseEvent} */ event) => {
        event.preventDefault();
        popup(track, [
          { label: 'Porta in cima alla coda', icon: 'up', run: () => playback.move(placeOf(id), 0) },
          { label: 'Togli', icon: 'close', run: remove },
        ], { at: { x: event.clientX, y: event.clientY } });
      },
    }, h('button', { type: 'button', class: 'grip', 'aria-label': `Sposta ${name}: frecce su e giù`, title: 'Trascina per spostare' }), track,
    iconButton({ icon: 'close', label: 'Togli', 'aria-label': `Togli ${name}`, class: 'queue-remove', onclick: remove }));
  }
  const placeOf = (/** @type {number} */ id) => queue.upcoming.findIndex((entry) => entry.id === id);

  /** Una riga sta per sparire: chi usa la tastiera si ritrova sullo stesso comando della seguente. */
  function leave(/** @type {number} */ id, /** @type {() => void} */ work) {
    const old = rows.get(id);
    const focused = document.activeElement;
    const next = old?.nextElementSibling ?? old?.previousElementSibling;
    const kind = focused?.className;
    work();
    draw();
    if (!old || !focused || !old.contains(focused) || old.isConnected) return;
    const again = next && [...next.children].find((child) => child.className === kind);
    /** @type {HTMLElement} */ (again?.isConnected ? again : title).focus({ preventScroll: true });
  }

  function draw() {
    // Mentre si trascina, la riga sparirebbe da sotto il puntatore.
    if (element.hidden || list.classList.contains('sorting')) return;
    const { upcoming } = queue;
    const shown = upcoming.slice(0, most);
    const wanted = new Set(shown.map(({ id }) => id));
    for (const [id, old] of rows) {
      if (wanted.has(id)) continue;
      old.remove();
      rows.delete(id);
    }
    /** @type {Element | null} */
    let at = list.firstElementChild;
    for (const entry of shown) {
      let one = rows.get(entry.id);
      if (!one) rows.set(entry.id, (one = row(entry)));
      if (one === at) at = at.nextElementSibling;
      else list.insertBefore(one, at);
    }
    rest.hidden = shown.length === upcoming.length;
    if (!rest.hidden) {
      watcher.unobserve(rest);
      watcher.observe(rest);
    }
    about.textContent = upcoming.length ? `${counted(upcoming.length, 'brano', 'brani')} · ${total(upcoming.reduce((sum, { file }) => sum + (file.media?.duration ?? 0), 0))}` : '';
    ending.replaceChildren(...nodes([!upcoming.length && ENDINGS[queue.repeat]]));
    if (upcoming.length) more.removeAttribute('aria-disabled');
    else more.setAttribute('aria-disabled', 'true');
    if (!upcoming.length && isEditing) edit(false);
  }

  const watcher = new IntersectionObserver((entries) => {
    if (!entries.some(({ isIntersecting }) => isIntersecting)) return;
    most += PORTION;
    draw();
  }, { root: scroller, rootMargin: '600px' });
  signal.addEventListener('abort', () => watcher.disconnect());

  sortable(list, (ids, moved) => {
    const id = Number(moved.dataset['id']);
    const { upcoming } = queue;
    // Mentre si trascinava la musica è andata avanti: conta il brano che adesso sta prima, tra quelli rimasti.
    const others = upcoming.filter((entry) => entry.id !== id).map((entry) => entry.id);
    const before = ids.slice(0, ids.indexOf(String(id))).findLast((one) => others.includes(Number(one)));
    const from = placeOf(id);
    const to = before === undefined ? 0 : others.indexOf(Number(before)) + 1;
    if (from >= 0 && from !== to) playback.move(from, to);
    if (from >= 0) spoken.textContent = `${titleOf(upcoming[from].file)}, posizione ${to + 1} di ${upcoming.length}`;
    draw();
  });

  show(false);
  playback.changes.on(draw, signal);
  return { element, toggle, show, focus: () => title.focus() };
}
