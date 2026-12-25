// Lavori che si possono fermare a metà.

/** Aspetta. Falso se intanto è stato fermato. @param {number} ms @param {AbortSignal} signal @returns {Promise<boolean>} */
export const pause = (ms, signal) => new Promise((resolve) => {
  if (signal.aborted) return resolve(false);
  const stop = () => {
    clearTimeout(timer);
    resolve(false);
  };
  const timer = setTimeout(() => {
    signal.removeEventListener('abort', stop);
    resolve(true);
  }, ms);
  signal.addEventListener('abort', stop, { once: true });
});

/** Uno per nome: cominciarne uno ferma quello di prima. */
export class Jobs {
  /** @type {Map<string, AbortController>} */
  #running = new Map();

  start(/** @type {string} */ name, /** @type {(signal: AbortSignal) => Promise<void>} */ work) {
    this.stop(name);
    const own = new AbortController();
    this.#running.set(name, own);
    void work(own.signal).finally(() => {
      if (this.#running.get(name) === own) this.#running.delete(name);
    });
  }
  /** Fa qualcosa tra un po', se nessuno lo ferma prima. */
  after(/** @type {string} */ name, /** @type {number} */ ms, /** @type {() => void} */ work) {
    this.start(name, async (signal) => {
      if (await pause(ms, signal)) work();
    });
  }
  isRunning(/** @type {string} */ name) {
    return this.#running.has(name);
  }
  stop(/** @type {string[]} */ ...names) {
    for (const name of names) {
      this.#running.get(name)?.abort();
      this.#running.delete(name);
    }
  }
  stopAll() {
    this.stop(...this.#running.keys());
  }
}
