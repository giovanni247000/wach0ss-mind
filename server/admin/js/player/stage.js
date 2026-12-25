import { iconButton } from '../controls.js';
import { h } from '../dom.js';
import { artistLink, titleOf } from '../music/names.js';
import { art } from './bar.js';
import { moreButton, speedButton, timerButton, transport, volume } from './buttons.js';
import { queuePanel } from './panel.js';
import { scrubber } from './scrubber.js';

// Il lettore grande: copertina, comandi e coda, sopra tutta la pagina. Il fondo prende il colore della copertina.
// Non è un `<dialog>` perché quello coprirebbe anche i messaggi brevi, e qui ce ne sono.

/** @typedef {import('./playback.js').Playback} Playback */
/** @typedef {import('./cover.js').Cover} Cover */

/** @param {{ playback: Playback, cover: Cover, context: import('../parts.js').Context }} parts @returns {{ open: () => void }} */
export function stage({ playback, cover, context }) {
  const app = /** @type {HTMLElement} */ (document.getElementById('app'));
  const narrow = matchMedia('(max-width: 56rem)');
  /** Finché è aperto. @type {AbortController | null} */
  let shown = null;

  function open() {
    if (shown || !playback.current) return;
    const own = (shown = new AbortController());
    const signal = AbortSignal.any([own.signal, context.signal]);
    const from = /** @type {HTMLElement | null} */ (document.activeElement);

    const title = h('h2', { class: 'stage-title', dir: 'auto' });
    const artist = h('p', { class: 'stage-artist', dir: 'auto' });
    // Su uno schermo stretto la coda prende il posto della copertina: lì si comincia sempre dalla copertina.
    const queue = queuePanel({ playback, context, signal, onchoose: (on) => {
      element.classList.toggle('stage-queued', on);
      if (!narrow.matches) context.prefs.set('player.queue', on);
    } });
    const element = h('div', { class: 'stage', role: 'dialog', 'aria-modal': true, 'aria-label': 'Lettore', tabindex: -1 },
      iconButton({ icon: 'down', label: 'Chiudi', class: 'stage-close', onclick: () => close() }),
      h('div', { class: 'stage-cover' }, art(cover, signal, () => cover.best)),
      h('div', { class: 'stage-heading' }, h('div', { class: 'stage-names' }, title, artist), moreButton(playback, context, (run) => () => {
        close();
        run();
      })),
      scrubber(playback, signal), transport(playback, signal),
      h('div', { class: 'stage-extras' }, timerButton(playback, signal), speedButton(playback, signal), volume(playback, signal), queue.toggle), queue.element);

    const hasQueue = !narrow.matches && context.prefs.get('player.queue', true);
    queue.show(hasQueue);
    element.classList.toggle('stage-queued', hasQueue);

    let known = '';
    function draw() {
      const { current: file, playing } = playback;
      if (!file) return close();
      element.dataset['playing'] = String(playing);
      if (file.id === known) return;
      known = file.id;
      title.textContent = title.title = titleOf(file);
      const name = file.media?.artist;
      artist.replaceChildren(...(name ? [h('a', { href: artistLink(name), title: 'Apre la pagina dell\'artista', onclick: close }, name)] : []));
    }
    const paint = () => {
      element.style.setProperty('--h', cover.tint.hue.toFixed(1));
      element.style.setProperty('--n', cover.tint.chroma.toFixed(3));
    };
    draw();
    paint();
    cover.isWatched = true;
    playback.changes.on(draw, signal);
    cover.changes.on(paint, signal);
    addEventListener('hashchange', close, { signal });
    document.addEventListener('keydown', (event) => {
      // Un menu o una finestra aperti qui sopra si chiudono da sé, per primi.
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('.popup, dialog[open]')) return;
      event.preventDefault();
      close();
    }, { signal });

    function close() {
      if (shown !== own) return;
      shown = null;
      own.abort();
    }
    signal.addEventListener('abort', () => {
      shown = null;
      cover.isWatched = false;
      element.remove();
      app.inert = false;
      from?.focus({ preventScroll: true });
      // Finita la coda la barra non c'è più, e nemmeno il posto da cui si era venuti.
      if (!from || document.activeElement !== from) document.querySelector('h1')?.focus({ preventScroll: true });
    }, { once: true });

    app.after(element);
    app.inert = true;
    element.focus({ preventScroll: true });
  }
  return { open };
}
