/** Ogni partenza ha un attimo di silenzio: solo un'attesa più lunga di così va detta. */
const MOMENT = 800;

/** Il suono che si fa aspettare. */
export class Wait {
  /** Dura da abbastanza perché lo si debba dire. */
  isLong = false;
  #changed;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  #moment;

  constructor(/** @type {() => void} */ changed) {
    this.#changed = changed;
  }

  set isOn(/** @type {boolean} */ on) {
    if (on) this.#moment ??= setTimeout(() => this.#set(true), MOMENT);
    else {
      clearTimeout(this.#moment);
      this.#moment = undefined;
      this.#set(false);
    }
  }
  #set(/** @type {boolean} */ isLong) {
    if (isLong === this.isLong) return;
    this.isLong = isLong;
    this.#changed();
  }
}
