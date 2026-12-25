import { number } from '../format.js';
import { forgetLink } from '../links.js';
import { titleOf } from '../music/names.js';
import { ask } from './content.js';
import { pause } from './jobs.js';
import { NETWORK, UNREADABLE } from './sound.js';

// Quando qualcosa va storto. Il browser dice solo che un brano non va: il perché si chiede al server, e intanto per chi ascolta è un'attesa.

/** @typedef {import('./queue.js').Entry} Entry */
/** @typedef {import('./content.js').Form} Form */
/** @typedef {import('./sound.js').Problem} Problem */
/** Quante volte è ripartito dopo un guasto della rete, e quante perché il browser non lo leggeva. @typedef {{ restarts: number, readings: number }} Tries */
/**
 * Ciò che qui si può chiedere al lettore.
 * - `begin` fa partire il brano corrente, `hold` lo mostra fermo: da capo, o con `again` dal punto in cui si era
 * - `drop` toglie delle voci dalla coda e passa a ciò che resta; `prepare` sceglie il seguente da tenere pronto
 * @typedef {{
 *   queue: import('./queue.js').Queue, say: (text: string, isProblem?: boolean) => void,
 *   begin: (options?: { again?: boolean }) => void, hold: (options?: { again?: boolean }) => void, drop: (ids: Set<number>) => void, prepare: () => void,
 * }} Host
 */

/** Dopo tanti brani di fila che non si sentono ci si ferma: una coda illeggibile non deve diventare una raffica di avvisi. */
const MOST = 5;
/** Quando richiedere al server, in secondi dalla volta prima. */
const QUESTIONS = [0, 1.5, 4, 8, 14];

/**
 * Il server il brano lo darebbe, eppure si è fermato. Il codice 4 vuol dire formato, ma arriva anche per un indirizzo scaduto e per la rete caduta prima dei primi dati:
 * perciò la prima volta si riprova con un indirizzo nuovo, e solo dopo si chiede il brano convertito.
 * @param {number} code quello di `MediaError`
 * @param {Form} form com'è stato chiesto
 * @param {Tries} tries
 * @returns {{ form: Form, tries: Tries } | 'breaks' | 'unreadable'} come riprovare, o perché saltarlo
 */
export function remedy(code, form, { restarts, readings }) {
  if (code <= NETWORK) return restarts < 3 ? { form, tries: { restarts: restarts + 1, readings } } : 'breaks';
  if (code === UNREADABLE && !readings) return { form, tries: { restarts, readings: 1 } };
  return form === 'aac' ? 'unreadable' : { form: 'aac', tries: { restarts, readings: 2 } };
}

const named = (/** @type {Entry} */ { file }) => `“${titleOf(file)}”`;

export class Repair {
  /** Le voci che non si riescono a suonare: si passa oltre finché qualcuno non le sceglie di nuovo. @type {Set<number>} */
  skipped = new Set();
  /** Il seguente che non si è riusciti a preparare: si vedrà al suo turno. @type {number | null} */
  unready = null;
  serverIsSilent = false;
  #host;
  /** I file che questo browser legge solo convertiti. @type {Set<string>} */
  #converted = new Set();
  /** Per ogni file, da quando si è sentito qualcosa. @type {Map<string, Tries>} */
  #tries = new Map();
  #failures = 0;
  /** Quanti brani sono spariti dal server, da quando si è sentito qualcosa. */
  #gone = 0;

  constructor(/** @type {Host} */ host) {
    this.#host = host;
  }

  isConverted(/** @type {string} */ fileId) {
    return this.#converted.has(fileId);
  }
  /** Una riproduzione nuova, o due secondi di musica: i guasti di prima non contano più. */
  forget() {
    this.#failures = this.#gone = 0;
    this.#tries.clear();
  }
  /** Questa voce qualcuno l'ha scelta: merita un'altra possibilità. */
  forgive(/** @type {number} */ id) {
    this.skipped.delete(id);
    this.forget();
  }

  /** Il brano corrente si è fermato. @param {Entry} entry @param {Form} form @param {Problem} problem @param {AbortSignal} signal scatta mettendo in pausa o cambiando brano */
  async recover(entry, form, { code = NETWORK, verdict }, signal) {
    for (const seconds of QUESTIONS) {
      if (seconds && !(await pause(seconds * 1000, signal))) return;
      // La prima risposta può averla già avuta chi caricava il brano.
      const answer = verdict ?? (await ask(entry.file.id, form, signal));
      verdict = undefined;
      if (signal.aborted) return;
      this.serverIsSilent = answer.kind === 'silent';
      if (answer.kind === 'silent') continue;
      if (answer.kind === 'missing') return this.#lose(entry);
      if (answer.kind === 'refused') return this.#giveUp(entry, answer.message);
      // Se lo sta ancora convertendo si ricomincia ad aspettare: tocca a chi carica il brano.
      const next = answer.kind === 'preparing' || this.#retry(entry, form, code);
      if (next === true) return this.#host.begin({ again: true });
      return this.#giveUp(entry, `${named(entry)} ${next === 'breaks' ? 'si interrompe sempre qui: passo oltre' : 'non si può riprodurre in questo browser'}`);
    }
    this.#host.hold({ again: true });
    this.#host.say('Il server non risponde. La musica riparte da qui quando premi Riproduci', true);
  }

  /** Il brano seguente non si carica, ma quello in corso suona ancora: c'è il tempo di trovarne un altro. @param {Entry} entry @param {Form} form @param {Problem} problem @param {AbortSignal} signal */
  async early(entry, form, { code = NETWORK, verdict }, signal) {
    this.unready = entry.id;
    const answer = verdict ?? (await ask(entry.file.id, form, signal));
    if (signal.aborted || this.unready !== entry.id) return;
    if (answer.kind === 'missing') return this.#lose(entry);
    // La rete, o una conversione non ancora finita: si vedrà al suo turno.
    if (answer.kind !== 'refused' && (answer.kind !== 'served' || code <= NETWORK)) return;
    if (answer.kind === 'served' && this.#retry(entry, form, code) === true) {
      this.unready = null;
      return this.#host.prepare();
    }
    this.skipped.add(entry.id);
    this.#failures++;
    this.#host.say(`${named(entry)} non si può riprodurre in questo browser: lo salto`, true);
    if (this.#failures < MOST) this.#host.prepare();
  }

  /** Vero se vale la pena di riprovare, con un indirizzo nuovo. @param {Entry} entry @param {Form} form @param {number} code */
  #retry({ file }, form, code) {
    const next = remedy(code, form, this.#tries.get(file.id) ?? { restarts: 0, readings: 0 });
    if (typeof next === 'string') return next;
    this.#tries.set(file.id, next.tries);
    if (next.form !== form) this.#converted.add(file.id);
    forgetLink(file.id);
    return true;
  }

  /** Salta un brano dicendo perché. */
  #giveUp(/** @type {Entry} */ entry, /** @type {string} */ reason) {
    const { queue, begin, hold, say } = this.#host;
    this.skipped.add(entry.id);
    this.#failures++;
    const next = queue.following(true, this.skipped);
    if (this.#failures >= MOST || !next) {
      hold();
      return say(this.#failures > 1 ? 'Gli ultimi brani non si possono riprodurre: la musica si è fermata' : reason, true);
    }
    say(reason, true);
    queue.go(next.id);
    begin();
  }

  /** Eliminato, o non più tra quelli che si possono vedere: via tutte le sue voci. */
  #lose(/** @type {Entry} */ entry) {
    const { queue, drop, say } = this.#host;
    this.#gone++;
    say(this.#gone === 1 ? `${named(entry)} non è più disponibile: tolto dalla coda` : `${number(this.#gone)} brani non sono più disponibili: tolti dalla coda`, true);
    drop(new Set(queue.entries.filter(({ file }) => file.id === entry.file.id).map(({ id }) => id)));
  }
}
