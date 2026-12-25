import { ApiError, api } from '../api.js';
import { messageOf } from '../dialogs.js';
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { contentLink, forgetLink } from '../links.js';
import { thumb } from '../thumbs.js';
import { UNREADABLE, card, put, retryButton, spinner, trouble } from './viewer-card.js';

// Video e audio. Arrivano da un indirizzo temporaneo, così si può saltare avanti; se smette di valere se ne chiede un altro e si riparte dallo stesso secondo.

/** @typedef {import('./viewer-card.js').Subject} Subject */
/** @typedef {import('./viewer-card.js').Content} Content */

/** Fermo da più di così, si guarda se il server risponde ancora. */
const STUCK = 15_000;
/** Un'attesa più corta non si nota, e non si dice. */
const SOON = 800;

/** Perché un contenuto non si apre: `<video>` e `<audio>` non lo dicono. `null` se il server risponde, e allora è il browser che non lo sa leggere. @returns {Promise<unknown>} */
const obstacle = (/** @type {string} */ path, /** @type {AbortSignal} */ signal) => api.start(path, 1, signal).then(() => null, (error) => error);

/** Ciò che video e audio hanno in comune: il volume scelto, il punto a cui si era arrivati, e mai due cose che suonano insieme. `resume` si chiama se resta fermo: caduta la connessione, Safari non la rifà da sé. */
function tune(/** @type {HTMLMediaElement} */ media, /** @type {Subject} */ { context, item, places }, /** @type {HTMLElement} */ around, /** @type {() => void} */ resume) {
  media.volume = context.prefs.get('volume-anteprima', 1);
  media.muted = context.prefs.get('muto-anteprima', false);
  media.addEventListener('volumechange', () => {
    context.prefs.set('volume-anteprima', media.volume);
    context.prefs.set('muto-anteprima', media.muted);
  });
  media.addEventListener('play', () => context.player.pause());
  media.addEventListener('loadedmetadata', () => {
    const place = places.get(item.id) ?? 0;
    if (place > 0 && !(place > media.duration - 1)) media.currentTime = place;
  });
  // Lasciando andare il contenuto il tempo torna a zero: non è lì che si era arrivati.
  media.addEventListener('timeupdate', () => media.readyState !== 0 && places.set(item.id, media.currentTime));
  // Se la connessione cade, per Safari un MP3 finisce lì: quanto dura davvero lo sa il server.
  media.addEventListener('ended', () => (media.currentTime < (item.media?.duration ?? 0) - 2 ? resume() : places.delete(item.id)));
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let stuck;
  const moves = () => clearTimeout(stuck);
  for (const type of ['playing', 'pause']) media.addEventListener(type, moves);
  media.addEventListener('waiting', () => {
    moves();
    stuck = setTimeout(resume, STUCK);
  });
  // Con il fuoco qui Safari non sente né la barra spaziatrice né le frecce: dopo un clic torna intorno, e i tasti li sente l'anteprima. Un comando premuto con la tastiera (`detail` è 0) se lo tiene.
  media.addEventListener('click', ({ detail }) => detail && around.focus({ preventScroll: true }));
  // Quando il video da solo riempie lo schermo i tasti sono suoi: una freccia passerebbe al file accanto, chiudendolo.
  media.addEventListener('fullscreenchange', () => (document.fullscreenElement === media ? media : around).focus({ preventScroll: true }));
}
/** Se non parte lo dice l'evento `error`, o si vede che è fermo. */
const start = (/** @type {HTMLMediaElement} */ media) => void media.play().catch(() => {});
const toggle = (/** @type {HTMLMediaElement} */ media) => (media.paused ? start(media) : media.pause());
/** Senza contenuto la connessione si libera: altrimenti il browser continuerebbe a scaricare. */
function release(/** @type {HTMLMediaElement | null} */ media) {
  media?.pause();
  media?.removeAttribute('src');
  media?.load();
}
/** Dice se vale la pena riprovare: non due volte nello stesso punto. */
function patience() {
  /** @type {number | null} */
  let last = null;
  return (/** @type {number} */ place) => {
    const isNew = last === null || place > last + 1;
    last = place;
    return isNew;
  };
}

/** Un video: il fotogramma di anteprima finché non lo si fa partire. Parte da solo soltanto quello con cui si è aperta l'anteprima. @returns {Content} */
export function videoContent(/** @type {Subject} */ subject) {
  const { context, item, color, signal, isFirst, places } = subject;
  const path = `/files/${item.id}/content`;
  const element = h('div', { class: 'viewer-video', tabindex: -1 });
  const place = () => places.get(item.id) ?? 0;
  /** @type {any} */
  let film = null;
  let canRetry = patience();
  const canResume = patience();

  function close() {
    const old = film;
    film = null;
    release(old);
  }
  function wait() {
    close();
    put(element, thumb(item, { size: 'large', color }), h('button', { type: 'button', class: 'viewer-play', 'aria-label': `Riproduci ${item.name}`, title: 'Riproduci', onclick: open }, icon('play')));
  }
  async function open() {
    close();
    put(element, thumb(item, { size: 'large', color }), spinner());
    try {
      const src = await contentLink(item.id);
      if (!signal.aborted) play(src);
    } catch (error) {
      if (!signal.aborted) stop(error);
    }
  }
  function play(/** @type {string} */ src) {
    // Il tipo non si dichiara: con quello dei video dell'iPhone Chrome salterebbe il file senza provarlo.
    const video = film = h('video', {
      class: 'viewer-film', src, controls: true, playsinline: true, 'aria-label': item.name,
      onerror: () => film === video && broken(),
      // Il suono si sentirebbe, le immagini no: il browser conosce il contenitore, ma non il video che c'è dentro.
      onloadedmetadata: () => item.media?.width && video.videoWidth === 0 && stop(null),
    });
    tune(video, subject, element, async () => {
      const error = await obstacle(path, signal);
      if (film !== video) return;
      if (error) stop(error);
      // Se il server è ripartito questo indirizzo non vale più: allora ci pensa `broken`.
      else if (canResume(place())) void open();
    });
    put(element, video);
    // Il browser può pretendere un clic prima di un suono. Se è un altro guaio lo dice l'evento `error`.
    video.play().catch((/** @type {Error} */ error) => error.name === 'NotAllowedError' && film === video && wait());
  }
  async function broken() {
    // L'indirizzo può essere scaduto, o il server ripartito: si riprova con uno nuovo.
    if (canRetry(place())) {
      forgetLink(item.id);
      return open();
    }
    const error = await obstacle(path, signal);
    if (!signal.aborted) stop(error);
  }
  /** Non si può vedere: `null` se il browser non lo sa leggere, altrimenti il motivo. */
  function stop(/** @type {unknown} */ error) {
    const isHalfway = place() > 0;
    close();
    if (error === null) return put(element, card(subject, UNREADABLE));
    put(element, trouble(isHalfway ? 'Il video si è interrotto' : 'Il video non parte', isHalfway ? 'Il server ha smesso di inviarlo. Se riprovi, riparte da qui.' : messageOf(error), retryButton(() => {
      canRetry = patience();
      forgetLink(item.id);
      void open();
    })));
  }

  if (isFirst) void open();
  else wait();
  context.player.on(() => context.player.playing && film?.pause(), signal);
  signal.addEventListener('abort', close, { once: true });
  return {
    element,
    key(key) {
      if (key !== ' ') return false;
      if (film) toggle(film);
      else void open();
      return true;
    },
  };
}

/** Come si può chiedere un audio, dal modo migliore: com'è, o convertito se un iPhone non lo leggerebbe; e convertito comunque, per i browser che leggono meno di un iPhone. @type {('1' | 'aac')[]} */
const WAYS = ['1', 'aac'];

/** Un audio, per chi non ha la musica di Mind o lo guarda dal cestino: la copertina, e i comandi del browser. @returns {Content} */
export function audioContent(/** @type {Subject} */ subject) {
  const { context, item, color, signal, places } = subject;
  const element = h('div', { class: 'viewer-document', tabindex: -1 });
  const status = h('p', { class: 'hint', role: 'status' });
  const sound = h('audio', { class: 'viewer-sound', controls: true, preload: 'metadata', 'aria-label': item.name, onerror: () => isReady && (canRetry(place()) ? again() : put(element, card(subject, UNREADABLE))) });
  const place = () => places.get(item.id) ?? 0;
  let isReady = false;
  let canRetry = patience();
  const canResume = patience();
  tune(sound, subject, element, () => isReady && !signal.aborted && canResume(place()) && again());

  async function open() {
    put(element, h('div', { class: 'viewer-card' }, thumb(item, { size: 'large', color }), h('p', { class: 'viewer-card-name' }, item.media?.title || item.name), item.media?.artist && h('p', { class: 'hint' }, item.media.artist), sound, status));
    try {
      for (const playable of WAYS) if ((await prepared(playable)) && (await opens(playable))) return;
      if (!signal.aborted) put(element, card(subject, UNREADABLE));
    } catch (error) {
      if (signal.aborted) return;
      put(element, trouble('L\'audio non parte', messageOf(error), retryButton(() => {
        canRetry = patience();
        forgetLink(item.id);
        void open();
      })));
    }
  }
  /** Aspetta che il server lo abbia convertito, se serve. Falso se non si può. */
  async function prepared(/** @type {'1' | 'aac'} */ playable) {
    const notice = setTimeout(() => (status.textContent = 'Preparo il brano…'), SOON);
    try {
      for (;;) {
        const error = await obstacle(`/files/${item.id}/content?playable=${playable}`, signal);
        if (error === null) return true;
        if (!(error instanceof ApiError) || !['not_ready', 'transcode_unavailable'].includes(error.code)) throw error;
        if (error.code === 'transcode_unavailable') return false;
        await new Promise((resolve) => setTimeout(resolve, 1000 * (Number(error.details['retry_after']) || 2)));
      }
    } finally {
      clearTimeout(notice);
      status.textContent = '';
    }
  }
  /** Falso se il browser non lo sa leggere. @returns {Promise<boolean>} */
  async function opens(/** @type {'1' | 'aac'} */ playable) {
    const src = await contentLink(item.id, { playable });
    return new Promise((resolve) => {
      if (signal.aborted) return resolve(true);
      sound.addEventListener('loadedmetadata', () => resolve(isReady = true), { once: true });
      sound.addEventListener('error', () => resolve(false), { once: true });
      sound.src = src;
    });
  }
  /** Si è interrotto a metà: un indirizzo nuovo, e riparte da lì. */
  async function again() {
    isReady = false;
    forgetLink(item.id);
    await open();
    // Se lì finisce davvero, resta fermo.
    if (isReady && !(place() > sound.duration - 1)) start(sound);
  }

  void open();
  context.player.on(() => context.player.playing && sound.pause(), signal);
  signal.addEventListener('abort', () => release(sound), { once: true });
  return {
    element,
    key(key) {
      if (key !== ' ') return false;
      toggle(sound);
      return true;
    },
  };
}
