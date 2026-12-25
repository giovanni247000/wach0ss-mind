/** Chi vuole sapere quando qualcosa cambia. Un comando solo può cambiare più cose: lo si viene a sapere una volta, alla fine, e poi si rilegge. */
export class Changes {
  /** @type {Set<() => void>} */
  #listeners = new Set();
  #isTelling = false;

  on(/** @type {() => void} */ work, /** @type {AbortSignal} */ signal) {
    if (signal.aborted) return;
    this.#listeners.add(work);
    signal.addEventListener('abort', () => this.#listeners.delete(work), { once: true });
  }
  tell() {
    if (this.#isTelling) return;
    this.#isTelling = true;
    queueMicrotask(() => {
      this.#isTelling = false;
      for (const work of [...this.#listeners]) if (this.#listeners.has(work)) work();
    });
  }
}
