// Finché una finestra ha qualcosa da perdere, "indietro" chiude lei o chiede, e non porta via la pagina. Serve un passo in più nella storia del browser: si toglie quando la finestra si chiude.

/** Quanto si aspetta un browser che non dicesse mai di essere tornato indietro. */
const PATIENCE = 500;
let isHolding = false;

/** Chiusa la finestra il suo passo resta davanti: non porta da nessuna parte, e chi ci arriva con "avanti" torna su quello vero. */
export const skipSteps = (/** @type {AbortSignal} */ signal) => addEventListener('popstate', () => {
  if (!isHolding && history.state?.steps) history.go(-history.state.steps);
}, { signal });

/**
 * @param {{ mayGo: () => Promise<boolean>, ongo: () => void, signal: AbortSignal }} options `mayGo` dice se si può andare, chiedendolo se serve; `ongo` quando si va
 * @returns {{ release: () => Promise<void> }} `release` rimette la storia com'era, e se si stava andando altrove ci va: chi viene dopo può toccare l'indirizzo
 */
export function holdPage({ mayGo, ongo, signal }) {
  const address = location.hash;
  let onward = () => {};
  /** Quanti passi in più ci sono adesso, e quanto è lunga la storia. */
  let [steps, size] = [0, 0];
  /** Uno solo, e per un gesto di chi guarda: quelli che una pagina aggiunge da sé il browser li salta. */
  const add = (/** @type {number} */ now) => {
    steps = now;
    history.pushState(steps ? { steps } : null, '', address);
    size = history.length;
  };
  isHolding = true;
  add(1);
  addEventListener('popstate', async () => {
    const wanted = location.hash;
    let go = onward;
    if (wanted === address) steps = history.state?.steps ?? 0;
    else if (history.length > size) {
      // Un indirizzo nuovo, scritto a mano o da un collegamento: prima che la pagina se ne accorga torna questo.
      go = () => void (location.hash = wanted);
      history.replaceState({ steps: ++steps }, '', address);
      size = history.length;
    } else {
      // Indietro ancora, mentre si sta chiedendo: la pagina torna sopra quella a cui si è arrivati.
      go = () => history.back();
      add(0);
    }
    if (await mayGo()) {
      onward = go;
      ongo();
    } else if (!steps && !signal.aborted) add(1);
  }, { signal });

  return {
    async release() {
      // Intanto la pagina può avere corretto il suo indirizzo, come l'agenda quando smette di scorrere: vale quello.
      const last = location.hash;
      if (steps) {
        await new Promise((done) => {
          addEventListener('popstate', () => {
            if (location.hash !== last) history.replaceState(null, '', last);
            // Il browser può ancora dire che l'indirizzo è cambiato: si passa dopo.
            setTimeout(done);
          }, { once: true });
          setTimeout(done, PATIENCE);
          history.go(-steps);
        });
      }
      isHolding = false;
      onward();
    },
  };
}
