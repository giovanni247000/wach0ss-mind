import { iconButton, popup } from '../controls.js';
import { h } from '../dom.js';
import { clock, length } from '../format.js';
import { icon } from '../icons.js';
import { addToPlaylist } from '../music/add.js';
import { albumLink, artistLink } from '../music/names.js';
import { AHEAD, BACK } from './system.js';
import { MINUTES } from './timer.js';

// I comandi del lettore, uguali nella barra e nel lettore grande. Ognuno si tiene aggiornato da sé, senza essere rifatto: così chi usa la tastiera non perde il posto.

/** @typedef {import('./playback.js').Playback} Playback */
/** @typedef {import('../controls.js').Entry} Entry */
/**
 * Com'è un pulsante adesso. `state` si legge fermandocisi sopra; `isOn`: acceso o spento, se è una cosa che si accende.
 * @typedef {{ icon: string, label: string, state?: string, isOn?: boolean, isOff?: boolean, isHidden?: boolean }} Look
 */

/**
 * @param {Playback} playback
 * @param {AbortSignal} signal
 * @param {() => Look} look
 * @param {(event: any) => void} run
 * @param {Record<string, any>} [more] altri attributi
 * @returns {HTMLButtonElement}
 */
function live(playback, signal, look, run, more = {}) {
  let shown = look().icon;
  const button = iconButton({ icon: shown, label: '', onclick: run, ...more });
  const draw = () => {
    const { icon: name, label, state, isOn, isOff = false, isHidden = false } = look();
    if (name !== shown) button.replaceChildren(icon(name));
    shown = name;
    button.setAttribute('aria-label', label);
    button.title = state ? `${label}: ${state}` : label;
    if (isOn !== undefined) button.setAttribute('aria-pressed', String(isOn));
    // Non `disabled`: premendo «Avanti» fino all'ultimo brano si perderebbe il fuoco.
    if (isOff) button.setAttribute('aria-disabled', 'true');
    else button.removeAttribute('aria-disabled');
    button.hidden = isHidden;
  };
  draw();
  playback.changes.on(draw, signal);
  return button;
}

/** Ferma e riprende. */
export const playButton = (/** @type {Playback} */ playback, /** @type {AbortSignal} */ signal) =>
  live(playback, signal, () => (playback.playing ? { icon: 'pause', label: 'Pausa' } : { icon: 'play', label: 'Riproduci' }), () => playback.toggle(), { class: 'transport-play' });

export const shuffleButton = (/** @type {Playback} */ playback, /** @type {AbortSignal} */ signal, isHidden = () => false) =>
  live(playback, signal, () => {
    const isOn = playback.queue.isShuffled;
    return { icon: 'shuffle', label: 'Ordine casuale', state: isOn ? 'attivo' : 'spento', isOn, isHidden: isHidden() };
  }, () => playback.shuffle(!playback.queue.isShuffled), { class: 'transport-mode' });

const REPEATS = { off: 'spento', all: 'tutta la coda', one: 'questo brano' };
export const repeatButton = (/** @type {Playback} */ playback, /** @type {AbortSignal} */ signal, isHidden = () => false) =>
  live(playback, signal, () => {
    const { repeat } = playback.queue;
    return { icon: repeat === 'one' ? 'repeat-one' : 'repeat', label: `Ripeti: ${REPEATS[repeat]}`, isOn: repeat !== 'off', isHidden: isHidden() };
  }, () => playback.cycleRepeat(), { class: 'transport-mode' });

/**
 * I comandi principali. Nei brani lunghi avanti e indietro di qualche secondo contano più dell'ordine casuale, che si sposta nella testata della coda.
 * @param {Playback} playback
 * @param {AbortSignal} signal
 * @param {() => boolean} [isMini] la barra su uno schermo stretto: c'è posto solo per due
 */
export function transport(playback, signal, isMini = () => false) {
  const isShort = () => !playback.isLong;
  const isLong = () => playback.isLong;
  const play = playButton(playback, signal);
  const element = h('div', { class: 'transport' },
    shuffleButton(playback, signal, isLong),
    live(playback, signal, () => ({ icon: 'previous', label: playback.isLong ? 'Brano precedente' : 'Indietro' }), () => playback.previous(), { class: 'transport-previous' }),
    live(playback, signal, () => ({ icon: 'back-15', label: 'Indietro di 15 secondi', isHidden: isShort() }), () => playback.skip(-BACK), { class: 'transport-skip' }),
    play,
    live(playback, signal, () => ({ icon: 'ahead-30', label: 'Avanti di 30 secondi', isHidden: isShort() }), () => playback.skip(AHEAD), { class: 'transport-skip' }),
    live(playback, signal, () => ({ icon: 'next', label: playback.isLong || isMini() ? 'Brano seguente' : 'Avanti', isOff: !playback.hasNext }), () => playback.next()),
    repeatButton(playback, signal, isLong));
  // Passando da un brano corto a uno lungo il comando su cui si era può sparire.
  playback.changes.on(() => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused.hidden && element.contains(focused)) play.focus();
  }, signal);
  return element;
}

const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];
const speedName = (/** @type {number} */ value) => `${String(value).replace('.', ',')}×`;
/** @returns {Entry[]} */
const speeds = (/** @type {Playback} */ playback) => SPEEDS.map((value) => ({ label: speedName(value), checked: value === playback.speed, run: () => playback.setSpeed(value) }));

/** In vista solo nei brani lunghi; per gli altri è in «Altro». */
export function speedButton(/** @type {Playback} */ playback, /** @type {AbortSignal} */ signal) {
  const button = h('button', { type: 'button', class: 'player-text', 'aria-haspopup': 'menu', onclick: () => popup(button, speeds(playback), { label: 'Velocità' }) });
  const draw = () => {
    button.textContent = speedName(playback.speed);
    button.title = 'Velocità';
    button.setAttribute('aria-label', `Velocità: ${speedName(playback.speed)}`);
    button.hidden = !playback.isLong;
  };
  draw();
  playback.changes.on(draw, signal);
  return button;
}

/** Spegne la musica tra un po'. Quando è acceso, accanto alla luna c'è quanto manca. */
export function timerButton(/** @type {Playback} */ playback, /** @type {AbortSignal} */ signal) {
  const { timer } = playback;
  const left = h('span', { class: 'player-left' });
  const button = h('button', {
    type: 'button', class: 'icon-button player-timer', 'aria-haspopup': 'menu',
    onclick: () => popup(button, [
      ...MINUTES.map((minutes) => ({ label: minutes === 60 ? 'Tra 1 ora' : `Tra ${minutes} minuti`, checked: false, run: () => timer.start(minutes * 60_000) })),
      { label: 'Alla fine del brano', checked: timer.mode === 'end', run: () => (timer.mode === 'end' ? timer.cancel() : timer.stopAtEnd()) },
      ...(timer.mode === null ? [] : [/** @type {const} */ ('-'), { label: 'Disattiva timer', icon: 'close', danger: true, run: () => timer.cancel() }]),
    ], { label: 'Ferma la musica' }),
  }, icon('moon'), left);
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let tick;
  const draw = () => {
    clearTimeout(tick);
    const { mode } = timer;
    const isRunning = typeof mode === 'number';
    left.textContent = mode === 'end' ? 'Fine brano' : isRunning ? length(Math.ceil((mode - Date.now()) / 1000)) : '';
    const state = mode === 'end' ? 'alla fine del brano' : isRunning ? `si ferma alle ${clock(mode)}` : 'spento';
    button.setAttribute('aria-label', `Timer di spegnimento: ${state}`);
    button.title = `Timer di spegnimento${mode === null ? '' : `: ${state}`}`;
    button.toggleAttribute('data-on', mode !== null);
    if (isRunning && !signal.aborted) tick = setTimeout(draw, (mode - Date.now()) % 1000 || 1000);
  };
  draw();
  playback.changes.on(draw, signal);
  signal.addEventListener('abort', () => clearTimeout(tick));
  return button;
}

/** Muto, e la barra del volume. Dove lo decide solo il telefono (iPhone, iPad) non c'è. @returns {HTMLElement | null} */
export function volume(/** @type {Playback} */ playback, /** @type {AbortSignal} */ signal) {
  const { volume: sound } = playback;
  if (!sound.canChange) return null;
  const slider = h('input', { type: 'range', min: 0, max: 1, step: 0.02, 'aria-label': 'Volume', oninput: () => (sound.level = Number(slider.value)) });
  const draw = () => {
    const now = sound.isMuted ? 0 : sound.level;
    if (Number(slider.value) !== now) slider.value = String(now);
    slider.style.setProperty('--n', String(now));
    slider.setAttribute('aria-valuetext', `${Math.round(now * 100)}%`);
  };
  draw();
  playback.changes.on(draw, signal);
  const look = () => (sound.isMuted || !sound.level ? { icon: 'mute', label: 'Riattiva l\'audio' } : { icon: 'volume', label: 'Togli l\'audio' });
  return h('div', { class: 'volume' }, live(playback, signal, look, () => (sound.level ? (sound.isMuted = !sound.isMuted) : (sound.level = 0.5))), slider);
}

/**
 * «Altro»: che cosa si può fare del brano in corso.
 * @param {Playback} playback
 * @param {import('../parts.js').Context} context
 * @param {(run: () => void) => () => void} [away] come andare a un'altra pagina: il lettore grande prima si chiude
 */
export function moreButton(playback, context, away = (run) => run) {
  const button = iconButton({
    icon: 'more', label: 'Altro', 'aria-haspopup': 'menu', class: 'player-more',
    onclick: () => {
      const file = playback.current;
      if (!file) return;
      const { artist, album } = file.media ?? {};
      const go = (/** @type {string} */ hash) => away(() => (location.hash = hash));
      popup(button, [
        { label: 'Aggiungi a playlist', icon: 'playlist', run: () => addToPlaylist(context, [file]) },
        !!album && { label: 'Vai all\'album', icon: 'album', run: go(albumLink({ album, artist }, file.id)) },
        !!artist && { label: 'Vai all\'artista', icon: 'artist', run: go(artistLink(artist)) },
        '-',
        { label: 'Velocità', icon: 'overview', run: () => popup(button, speeds(playback), { label: 'Velocità' }) },
      ], { label: 'Altro' });
    },
  });
  return button;
}
