// Dove si era: tornando indietro un elenco si ritrova allo stesso punto. Sta nella cronologia del browser, con le parole cercate, che nell'indirizzo resterebbero scritte.

/**
 * - `text`: le parole cercate; `at`: quanto si era scesi; `rows`: quante righe erano arrivate; `focus`: la voce su cui si era
 * - `first` e `above`: la voce che stava in cima, e a che altezza dello schermo
 * - `picked`: cercando, l'ordine l'ha scelto una persona
 * - `own`: l'anteprima l'ha aperta questa pagina, e quindi per chiuderla basta tornare indietro
 * @typedef {{ text: string, at: number, rows: number, focus: string, first: string, above: number, own: boolean, picked: boolean }} Spot
 */
/** @typedef {ReturnType<typeof openTrail>} Trail */

/** @type {Spot} */
const START = { text: '', at: 0, rows: 0, focus: '', first: '', above: 0, own: false, picked: false };
/** Ricaricando, la cornice riscrive l'indirizzo e cancella ciò che la cronologia ne sapeva: si legge prima che lo faccia. @type {{ hash: string, spot: Spot | undefined } | null} */
let reloaded = { hash: location.hash, spot: history.state?.files };

export function openTrail(/** @type {import('../parts.js').Page} */ page) {
  /** Ciò che si vuole trovare all'arrivo: cambiando indirizzo il browser parte da una pagina vuota. @type {{ hash: string, spot: Partial<Spot> } | null} */
  let coming = null;
  /** L'indirizzo di ciò che si vede: finché il browser è già altrove non si scrive nulla. */
  let shown = '';
  history.scrollRestoration = 'manual';
  page.signal.addEventListener('abort', () => (history.scrollRestoration = 'auto'));

  /** @returns {Spot} */
  const read = () => ({ ...START, ...history.state?.files });
  function store(/** @type {Spot} */ files) {
    try {
      history.replaceState({ files }, '');
    } catch {} // Safari: troppe scritture in pochi secondi; si perde solo il punto
  }
  return {
    /** Va a un indirizzo; con `replace` senza lasciare un passo da ripercorrere tornando indietro. */
    go(/** @type {string} */ hash, /** @type {{ replace?: boolean, spot?: Partial<Spot> }} */ { replace = false, spot = {} } = {}) {
      if (hash === location.hash) return;
      coming = { hash, spot };
      page.go(hash, { replace });
    },
    /** L'indirizzo è cambiato: rende ciò che si sa del posto in cui si è arrivati, e dice se ci si era già stati. @returns {{ spot: Spot, isBack: boolean }} */
    arrive() {
      const known = coming?.hash === location.hash ? undefined : history.state?.files ?? (reloaded?.hash === location.hash ? reloaded.spot : undefined);
      const spot = { ...START, ...(known ?? coming?.spot) };
      store(spot);
      const isBack = !!known;
      coming = reloaded = null;
      shown = location.hash;
      return { spot, isBack };
    },
    /** Tiene a mente dove si è, per quando si torna. */
    keep(/** @type {Partial<Spot>} */ changes) {
      const [now, next] = [read(), { ...read(), ...changes }];
      // Un browser accetta solo un certo numero di scritture ogni mezzo minuto.
      if (location.hash === shown && JSON.stringify(now) !== JSON.stringify(next)) store(next);
    },
    get spot() {
      return read();
    },
  };
}
