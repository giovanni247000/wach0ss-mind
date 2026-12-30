import { iconButton } from '../controls.js';
import { toast } from '../dialogs.js';
import { h, nodes } from '../dom.js';
import { icon } from '../icons.js';
import { artistLink, titleOf } from '../music/names.js';
import { moreButton, speedButton, timerButton, transport, volume } from './buttons.js';
import { queuePanel } from './panel.js';
import { scrubber } from './scrubber.js';

// La barra in basso, su tutte le pagine. Su uno schermo stretto ne resta una riga sola sopra le schede, e premerla apre il lettore grande.

/** @typedef {import('./playback.js').Playback} Playback */
/** @typedef {import('./cover.js').Cover} Cover */

/** La copertina, o il segno di un brano che non l'ha. @param {Cover} cover @param {AbortSignal} signal @param {() => string} read quale delle due */
export function art(cover, signal, read) {
  const element = h('span', { class: 'art', 'aria-hidden': true });
  /** @type {string | null} */
  let shown = null;
  const draw = () => {
    const url = read();
    if (url === shown) return;
    shown = url;
    element.replaceChildren(url ? h('img', { src: url, alt: '', draggable: 'false' }) : icon('audio'));
  };
  draw();
  cover.changes.on(draw, signal);
  return element;
}

/**
 * @param {{ playback: Playback, cover: Cover, context: import('../parts.js').Context, open: () => void }} parts `open`: apre il lettore grande
 * @returns {HTMLElement[]}
 */
export function bar({ playback, cover, context, open }) {
  const { signal } = context;
  const narrow = matchMedia('(max-width: 56rem)');
  const title = h('span', { class: 'player-title', dir: 'auto' });
  const opener = h('button', { type: 'button', class: 'player-open', 'aria-label': 'Apre il lettore', 'aria-description': 'Apre il lettore', onclick: open }, title);
  const about = h('p', { class: 'player-about', dir: 'auto' });
  const status = h('p', { class: 'hidden-text', role: 'status' });

  let shown = '';
  const draw = () => {
    const { current: file, waiting } = playback;
    if (!file) return;
    const name = titleOf(file);
    const artist = file.media?.artist ?? '';
    const now = JSON.stringify([name, artist, waiting]);
    if (now === shown) return;
    shown = now;
    title.textContent = title.title = name;
    opener.setAttribute('aria-label', artist ? `${name}, ${artist}` : name);
    status.textContent = waiting;
    about.replaceChildren(...(waiting ? [waiting] : artist ? [h('a', { href: artistLink(artist), title: artist }, artist)] : []));
  };
  draw();
  playback.changes.on(draw, signal);

  const queue = queuePanel({ playback, context, signal, canClose: true, onchoose: (on) => (on ? queue : queue.toggle).focus() });
  for (const element of [queue.element, queue.toggle]) {
    element.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || queue.element.hidden) return;
      queue.show(false);
      queue.toggle.focus();
    });
  }

  const close = iconButton({ icon: 'close', label: 'Chiudi il lettore', class: 'player-close', onclick: () => {
    queue.show(false);
    toast('Lettore chiuso', false, { label: 'Annulla', run: playback.close() });
  } });

  return /** @type {HTMLElement[]} */ (nodes([
    h('div', { class: 'player-now' }, art(cover, signal, () => cover.small), opener, about, moreButton(playback, context)),
    h('div', { class: 'player-center' }, transport(playback, signal, () => narrow.matches), scrubber(playback, signal)),
    h('div', { class: 'player-extras' }, speedButton(playback, signal), timerButton(playback, signal), queue.toggle, volume(playback, signal), close),
    queue.element, status,
  ]));
}
