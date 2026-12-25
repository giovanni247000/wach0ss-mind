// Le preferenze di una persona su questo browser: come si guardano i file, il volume. Mai nulla di riservato.

/** `set` con una funzione parte dal valore appena riletto. @typedef {{ get: <T>(name: string, fallback: T) => T, set: (name: string, value: unknown) => void, forget: () => void }} Preferences */

/** @returns {Preferences} */
export function preferences(/** @type {string} */ userId) {
  const key = `nass.preferenze.${userId}`;
  /** @type {Record<string, any>} */
  let values = {};
  const read = () => {
    try {
      values = JSON.parse(localStorage.getItem(key) ?? '{}') ?? {};
    } catch {
      // Archivio bloccato, o scritto male: vale ciò che si sapeva, o le scelte predefinite.
    }
  };
  read();
  return {
    get: (name, fallback) => (Object.hasOwn(values, name) && typeof values[name] === typeof fallback ? values[name] : fallback),
    set(name, value) {
      // Un'altra scheda può averne cambiate altre.
      read();
      values[name] = typeof value === 'function' ? value(values[name]) : value;
      try {
        localStorage.setItem(key, JSON.stringify(values));
      } catch {
        // Vale fino alla chiusura della pagina.
      }
    },
    /** La persona non c'è più. */
    forget() {
      try {
        localStorage.removeItem(key);
      } catch {
        // Archivio bloccato: non c'era niente.
      }
    },
  };
}
