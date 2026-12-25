import { api } from './api.js';

// Aggiornamenti dal vivo. EventSource non può mandare il gettone, quindi il flusso di GET /live si legge a mano.

/** Il server manda un segnale ogni 25 secondi: un silenzio più lungo è una connessione morta (portatile chiuso, rete cambiata). */
const SILENCE = 60_000;
/** Il browser concede sei connessioni per server, contando tutte le schede: una scheda nascosta da un po' libera la sua. */
const HIDDEN = 60_000;
const RETRY = [1000, 2000, 5000, 10_000, 20_000];

export class Live {
  /** Perché il server sta per non rispondere, se lo si sa: certe volte si spegne apposta, o lo ha detto lui. @type {string | null} */
  expected = null;
  /** @type {Set<{ topics: string[], work: () => void }>} */
  #listeners = new Set();
  #stopped = false;
  /** Scheda nascosta da un po': ci si ricollega quando torna in vista. */
  #resting = false;
  #failures = 0;
  /** Interrompe la connessione in corso. */
  #connection = new AbortController();
  /** Sveglia chi aspetta di riprovare. */
  #wake = () => {};
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  #hiding;
  /** @type {(connected: boolean) => void} */
  #onstate;

  constructor(/** @type {(connected: boolean) => void} */ onstate) {
    this.#onstate = onstate;
    document.addEventListener('visibilitychange', this.#visibility);
    addEventListener('online', this.#online);
    this.#visibility();
    void this.#run();
  }

  /** Esegue `work` quando cambia uno degli argomenti, e ogni volta che ci si collega: prima può essersi perso qualcosa. */
  on(/** @type {string[]} */ topics, /** @type {() => void} */ work, /** @type {AbortSignal} */ signal) {
    const listener = { topics, work };
    this.#listeners.add(listener);
    signal.addEventListener('abort', () => this.#listeners.delete(listener), { once: true });
  }

  /** Riprova adesso: si sa già che il server è tornato. */
  hurry() {
    this.#wake();
  }

  stop() {
    this.#stopped = true;
    clearTimeout(this.#hiding);
    document.removeEventListener('visibilitychange', this.#visibility);
    removeEventListener('online', this.#online);
    this.#connection.abort();
    this.#wake();
  }

  #visibility = () => {
    clearTimeout(this.#hiding);
    this.#resting = false;
    if (!document.hidden) return this.#wake();
    this.#hiding = setTimeout(() => {
      this.#resting = true;
      this.#connection.abort();
    }, HIDDEN);
  };

  /** È tornata la rete del computer: la connessione di prima è perduta, anche se nessuno l'ha ancora detto, e non serve aspettare il prossimo tentativo. */
  #online = () => {
    if (this.#resting) return;
    // I tentativi falliti senza rete non contano più: se ce n'è uno in viaggio si ricomincia subito, non dopo venti secondi.
    this.#failures = 0;
    this.#connection.abort();
    this.#wake();
  };

  /** Aspetta, ma riparte subito se la scheda torna in vista. Senza `ms` aspetta soltanto quello. */
  #pause(/** @type {number | null} */ ms) {
    return new Promise((resolve) => {
      const timer = ms === null ? undefined : setTimeout(resolve, ms);
      this.#wake = () => {
        clearTimeout(timer);
        resolve(undefined);
      };
    });
  }

  #tell(/** @type {string[] | null} */ topics) {
    for (const listener of [...this.#listeners]) if (!topics || listener.topics.some((topic) => topics.includes(topic))) listener.work();
  }

  async #run() {
    while (!this.#stopped) {
      this.#connection = new AbortController();
      try {
        const response = await api.stream('/live', this.#connection.signal);
        this.#failures = 0;
        this.expected = null;
        this.#onstate(true);
        // Anche la prima volta: tra ciò che si è letto e questo momento può essere cambiato qualcosa, per esempio il proprio ruolo.
        this.#tell(null);
        await this.#read(/** @type {ReadableStream<Uint8Array>} */ (response.body));
      } catch {
        // Un 401 ha già chiuso la sessione, e con lei questo oggetto; per il resto si riprova.
      }
      // Una chiusura ordinata (il server riparte) si nota solo se fallisce anche il tentativo dopo.
      if (!this.#resting && !this.#stopped && this.#failures++ > 0) this.#onstate(false);
      if (!this.#stopped) await this.#pause(this.#resting ? null : RETRY[Math.min(this.#failures, RETRY.length) - 1]);
      if (this.#resting && !this.#stopped) await this.#pause(null);
    }
  }

  async #read(/** @type {ReadableStream<Uint8Array>} */ body) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let silence;
    try {
      for (;;) {
        clearTimeout(silence);
        silence = setTimeout(() => this.#connection.abort(), SILENCE);
        const { done, value } = await reader.read();
        if (done) return;
        text += decoder.decode(value, { stream: true });
        for (let end = text.indexOf('\n\n'); end >= 0; end = text.indexOf('\n\n')) {
          this.#message(text.slice(0, end));
          text = text.slice(end + 2);
        }
      }
    } finally {
      clearTimeout(silence);
    }
  }

  #message(/** @type {string} */ block) {
    const data = /^data: ?(.*)$/m.exec(block)?.[1];
    if (!data) return;
    const { topics, away } = JSON.parse(data);
    if (away === 'disk') this.expected = 'Il disco con i file di Mind si è staccato. Quando lo ricolleghi, Mind riparte da solo.';
    if (away === 'disk_error') this.expected = 'Il disco con i file di Mind ha dato un errore. Mind lo controlla e riparte da solo: con un disco grande ci vuole qualche minuto.';
    // Anche ciò che viene dalla propria sessione: una scheda duplicata ha la stessa, e di ciò che fa l'altra non sa nulla.
    this.#tell(topics);
  }
}
