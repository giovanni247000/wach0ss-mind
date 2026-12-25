// Spegne la musica dopo un po', abbassando il volume poco a poco, oppure alla fine del brano.

export const MINUTES = [15, 30, 45, 60];
/** Quanto dura la discesa del volume. */
const FADE = 20_000;
/** Ogni quanto si abbassa. */
const STEP = 200;

/** L'orecchio sente i rapporti, non le differenze: una discesa lineare sembrerebbe brusca alla fine. */
export const loudness = (/** @type {number} */ left, /** @type {number} */ fade) => Math.min(1, Math.max(0, left / fade)) ** 2;

export class SleepTimer {
  /** Quando si ferma, oppure alla fine del brano. @type {number | 'end' | null} */
  mode = null;
  #tell;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  #next;

  /** @param {{ fade: (volume: number) => void, stop: () => void, changed: () => void }} listener `fade`: quanto lasciare del volume, da 0 a 1 */
  constructor(listener) {
    this.#tell = listener;
  }

  start(/** @type {number} */ ms) {
    this.cancel();
    const end = Date.now() + ms;
    this.mode = end;
    const fade = Math.min(FADE, ms);
    const step = () => {
      const left = end - Date.now();
      if (left <= 0) return this.#finish(-left);
      this.#tell.fade(loudness(left, fade));
      this.#next = setTimeout(step, Math.min(STEP, left));
    };
    this.#next = setTimeout(step, ms - fade);
    this.#tell.changed();
  }
  stopAtEnd() {
    this.cancel();
    this.mode = 'end';
    this.#tell.changed();
  }
  cancel() {
    clearTimeout(this.#next);
    this.#tell.fade(1);
    if (this.mode === null) return;
    this.mode = null;
    this.#tell.changed();
  }
  /** Il brano è finito. Vero se la musica deve fermarsi qui: il timer ha finito il suo lavoro. */
  ended() {
    if (this.mode !== 'end') return false;
    this.mode = null;
    return true;
  }

  #finish(/** @type {number} */ late) {
    this.mode = null;
    // Molto oltre la fine: il computer era in stop, e chi lo ha appena svegliato non deve vedere la musica fermarsi.
    if (late < 5000) this.#tell.stop();
    // Il suono ci mette un attimo a tacere: rialzando subito il volume si sentirebbe un colpo.
    this.#next = setTimeout(() => this.#tell.fade(1), 400);
    this.#tell.changed();
  }
}
