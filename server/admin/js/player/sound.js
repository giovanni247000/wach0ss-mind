import { contentLink } from '../links.js';
import { mayConvert, ready, verdictOf } from './content.js';

// Fa uscire il suono: un brano, e il seguente tenuto pronto nell'altro elemento `<audio>`. Non sa nulla di code e di schermate: riceve voci, e racconta che cosa succede.

/** @typedef {import('./queue.js').Entry} Entry */
/** @typedef {import('./content.js').Form} Form */
/** Perché si è fermato: `verdict` se l'ha già detto il server, altrimenti il codice di `MediaError`. @typedef {{ code?: number, verdict?: import('./content.js').Verdict }} Problem */
/**
 * Un brano in uno dei due elementi. `at`: da dove comincia, poi l'ultimo punto che si è sentito; `length`: quanto dura, finché il browser lo sa.
 * @typedef {{ entry: Entry, form: Form, audio: HTMLAudioElement, gone: AbortController, at: number, length: number, isPreparing: boolean, isLoaded: boolean, hasStarted: boolean }} Slot
 */
/**
 * - `changed`: partito, in attesa, durata nota, o soltanto tempo che passa: chi mostra lo stato lo rilegge
 * - `ended`: finito da sé
 * - `failed`: si è fermato a `at` secondi; `unready`: non si carica quello da tenere pronto, e il brano in corso continua
 * - `halted`: l'ha fermato il browser, o non lo lascia partire senza che qualcuno abbia premuto qualcosa
 * @typedef {{ changed: () => void, ended: () => void, failed: (entry: Entry, form: Form, problem: Problem, at: number) => void, unready: (entry: Entry, form: Form, problem: Problem) => void, halted: () => void }} Listener
 */

/** I codici di `MediaError` che contano: gli altri due (3 e 4) vogliono dire che questo browser non sa leggere ciò che arriva, o che non è arrivato niente. */
export const NETWORK = 2;
export const UNREADABLE = 4;
/** Se la rete cade a metà brano il browser spesso non lo dice, e aspetterebbe per sempre: otto secondi senza un dato nuovo sono un guasto. */
const SILENCE = 8000;
/** Se il resto non arriva più, Safari accorcia il brano a ciò che ha e lo dice finito. @param {Slot} slot */
const isCut = ({ audio: { buffered }, length }) => length - (buffered.length ? buffered.end(buffered.length - 1) : 0) > 5;
const EVENTS = ['playing', 'waiting', 'pause', 'seeking', 'seeked', 'timeupdate', 'progress', 'canplay', 'loadedmetadata', 'durationchange', 'ended', 'error'];

/** Senza `load` un elemento continuerebbe a scaricare ciò che aveva. */
function empty(/** @type {HTMLAudioElement} */ audio) {
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
}

export class Sound {
  /** Vero da quando si chiede di suonare a quando ci si ferma, anche mentre mancano i dati. */
  #wants = false;
  /** @type {Slot | null} */
  #now = null;
  /** @type {Slot | null} */
  #next = null;
  #audios;
  #tell;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  #silence;

  /** @param {HTMLAudioElement[]} audios due @param {Listener} listener @param {AbortSignal} signal */
  constructor(audios, listener, signal) {
    this.#audios = audios;
    this.#tell = listener;
    for (const audio of audios) for (const type of EVENTS) audio.addEventListener(type, () => this.#hear(audio, type), { signal });
  }

  /** La voce caricata. */
  get entry() {
    return this.#now?.entry ?? null;
  }
  /** Il suono sta davvero uscendo. */
  get running() {
    if (!this.#now?.hasStarted) return false;
    const { paused, ended, seeking, readyState } = this.#now.audio;
    return !paused && !ended && !seeking && readyState > 2;
  }
  get position() {
    // Finché non sa quanto dura il brano, l'elemento non sa nemmeno dove si trova.
    return !this.#now ? 0 : this.#now.audio.readyState ? this.#now.audio.currentTime : this.#now.at;
  }
  /** Letta dal contenuto; `null` finché non si sa. */
  get duration() {
    const seconds = this.#now?.isLoaded && !this.#now.audio.ended ? this.#now.audio.duration : NaN;
    return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
  }
  /** Falso se il browser è sicuro di non saperlo leggere. */
  canRead(/** @type {string} */ mime) {
    return this.#audios[0].canPlayType(mime) !== '';
  }

  set rate(/** @type {number} */ value) {
    // Quella predefinita vale per il prossimo indirizzo, l'altra da subito.
    for (const audio of this.#audios) audio.defaultPlaybackRate = audio.playbackRate = value;
  }

  /** Carica un brano al posto di ciò che c'è. @param {Entry} entry @param {{ at: number, form: Form }} options */
  load(entry, { at, form }) {
    this.unload();
    // Tutti e due, e subito: qui di solito qualcuno ha appena premuto qualcosa, e solo così Safari li lascerà suonare anche dopo, da soli.
    this.#audios.forEach(empty);
    this.#now = this.#fill(this.#audios[0], entry, at, form);
  }
  /** Tiene pronto il brano che seguirà; `null` se dopo questo non deve partire niente. */
  prepare(/** @type {Entry | null} */ entry, /** @type {Form} */ form = '1') {
    if (entry && this.#next?.entry.id === entry.id && this.#next.form === form) return;
    this.#drop(this.#next);
    this.#next = null;
    const free = this.#audios.find((audio) => audio !== this.#now?.audio);
    if (entry && this.#now && free) this.#next = this.#fill(free, entry, 0, form);
  }
  /** Passa subito al brano tenuto pronto. Falso se non è quello. */
  advance(/** @type {Entry} */ entry) {
    if (this.#next?.entry.id !== entry.id) return false;
    this.#drop(this.#now);
    this.#now = this.#next;
    this.#next = null;
    return true;
  }
  play() {
    this.#wants = true;
    this.#go();
    this.#watch();
  }
  pause() {
    // Senza un indirizzo è ancora una domanda al server: la si rifarà quando serve.
    if (!this.#now?.isLoaded) return this.unload();
    this.#wants = false;
    this.#watch();
    this.#now.audio.pause();
  }
  seek(/** @type {number} */ to) {
    if (!this.#now) return;
    this.#now.at = to;
    if (this.#now.isLoaded) this.#now.audio.currentTime = to;
    this.#watch();
  }
  unload() {
    this.#wants = false;
    this.#drop(this.#now);
    this.#drop(this.#next);
    this.#now = this.#next = null;
    this.#watch();
  }
  #drop(/** @type {Slot | null} */ slot) {
    if (!slot) return;
    slot.gone.abort();
    empty(slot.audio);
  }

  /** @param {HTMLAudioElement} audio @param {Entry} entry @param {number} at @param {Form} form @returns {Slot} */
  #fill(audio, entry, at, form) {
    const slot = { entry, form, audio, at, length: 0, gone: new AbortController(), isPreparing: mayConvert(entry.file, form), isLoaded: false, hasStarted: false };
    void this.#fetch(slot);
    return slot;
  }
  async #fetch(/** @type {Slot} */ slot) {
    const { audio, form, entry: { file }, gone: { signal } } = slot;
    if (slot.isPreparing) {
      const verdict = await ready(file.id, form, signal);
      slot.isPreparing = false;
      if (verdict.kind !== 'served') return this.#fail(slot, { verdict });
    }
    try {
      const url = await contentLink(file.id, { playable: form });
      if (signal.aborted) return;
      audio.src = url;
    } catch (error) {
      return this.#fail(slot, { verdict: verdictOf(error) });
    }
    if (slot.at) audio.currentTime = slot.at;
    slot.isLoaded = true;
    if (slot !== this.#now || !this.#wants) return;
    this.#go();
    this.#watch();
  }

  #go() {
    const slot = this.#now;
    if (!slot?.isLoaded) return;
    slot.hasStarted = true;
    slot.audio.play().catch((/** @type {DOMException} */ error) => {
      // Gli altri rifiuti dicono che si è già cambiato brano, o arrivano anche come evento `error`.
      if (error.name === 'NotAllowedError' && slot === this.#now && this.#wants) this.#halt();
    });
  }
  #halt() {
    this.#wants = false;
    this.#watch();
    this.#tell.halted();
  }

  #hear(/** @type {HTMLAudioElement} */ audio, /** @type {string} */ type) {
    const slot = [this.#now, this.#next].find((one) => one?.audio === audio);
    // Gli eventi arrivano dopo i fatti: ciò che resta del brano di prima si riconosce guardando com'è adesso l'elemento.
    if (!slot?.isLoaded) return;
    if (type === 'error' && audio.error) return this.#fail(slot, { code: audio.error.code });
    // Un punto scelto prima di sapere quanto dura il brano, Safari lo dimentica.
    if (type === 'loadedmetadata' && Math.abs(audio.currentTime - slot.at) > 1) audio.currentTime = slot.at;
    if (slot !== this.#now) return;
    slot.length = this.duration ?? slot.length;
    if (type === 'timeupdate' && this.running) slot.at = audio.currentTime;
    if (type === 'ended' && audio.ended) return isCut(slot) ? this.#fail(slot, { code: NETWORK }) : this.#tell.ended();
    if (type === 'pause' && this.#wants && slot.hasStarted && audio.paused && !audio.ended) return this.#halt();
    this.#watch();
    this.#tell.changed();
  }

  /** Conta i secondi dall'ultimo segno di vita, anche quando l'elemento dice di suonare: se la rete cade appena un brano comincia, in Safari resta così per sempre, fermo. */
  #watch() {
    clearTimeout(this.#silence);
    const slot = this.#now;
    if (!slot || !this.#wants || slot.isPreparing) return;
    const { currentTime } = slot.audio;
    this.#silence = setTimeout(() => (slot.audio.currentTime > currentTime ? this.#watch() : this.#fail(slot, { code: NETWORK })), SILENCE);
  }

  #fail(/** @type {Slot} */ slot, /** @type {Problem} */ problem) {
    if (slot.gone.signal.aborted) return;
    const { entry, form } = slot;
    if (slot === this.#now) {
      const { at } = slot;
      this.unload();
      return this.#tell.failed(entry, form, problem, at);
    }
    this.#drop(slot);
    this.#next = null;
    this.#tell.unready(entry, form, problem);
  }
}
