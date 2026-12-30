import { number } from '../format.js';
import { Changes } from './changes.js';
import { mayConvert } from './content.js';
import { Jobs, pause } from './jobs.js';
import { Lists } from './lists.js';
import { Memory } from './memory.js';
import { Queue } from './queue.js';
import { Repair } from './repair.js';
import { Sound } from './sound.js';
import { SleepTimer } from './timer.js';
import { Volume } from './volume.js';
import { Wait } from './wait.js';

// Il lettore: la coda, il suono, il timer e i guasti messi insieme. Non disegna nulla: chi mostra qualcosa si iscrive a `changes` e rilegge. Solo il tempo che passa non si annuncia.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('./queue.js').Entry} Entry */

/** Da questa durata contano la velocità e i salti di qualche secondo, più dell'ordine casuale. */
const LONG = 15 * 60;
/** @type {import('./queue.js').Repeat[]} */
const REPEATS = ['off', 'all', 'one'];

export class Playback {
  changes = new Changes();
  queue = new Queue();
  /** L'elenco da cui viene la coda. @type {string | null} */
  origin = null;
  /** L'intenzione, non il suono: mentre si aspettano i dati resta vera. */
  playing = false;
  /** Zero finché non si sa. */
  duration = 0;
  speed = 1;
  lists;
  timer;
  volume;

  #sound;
  #cover;
  #repair;
  #memory;
  #prefs;
  #say;
  #jobs = new Jobs();
  #tabs = new BroadcastChannel('nass.musica');
  #wait = new Wait(() => this.changes.tell());
  /** Da dove ripartire quando il brano non è caricato: ripreso dopo un ricaricamento, o fermato da un guasto. */
  #held = 0;
  #wasRunning = false;
  /** Due secondi di musica: il brano va, e si può preparare il seguente. */
  #isSettled = false;
  /** Si sta rileggendo la coda dell'ultima volta. */
  #isRestoring = false;
  /** E intanto si è premuto «Riproduci». */
  #resumes = false;

  /**
   * @param {{ audios: HTMLAudioElement[], cover: import('./cover.js').Cover, say: (text: string, isProblem?: boolean) => void, context: import('../parts.js').Context }} parts
   *   `audios`: due elementi, uno per il brano in corso e uno per il seguente
   */
  constructor({ audios, cover, say, context: { me, prefs, signal } }) {
    this.#prefs = prefs;
    this.#cover = cover;
    this.#say = say;
    this.#sound = new Sound(audios, {
      changed: () => this.#heard(),
      ended: () => this.#ended(),
      halted: () => this.#halt(),
      failed: (entry, form, problem, at) => {
        this.#held = at;
        this.#stopped();
        // In pausa non si cerca niente: si ricomincerà da qui premendo «Riproduci».
        if (!this.playing) return;
        this.#updateWaiting();
        this.#jobs.start('recovery', (stop) => this.#repair.recover(entry, form, problem, stop));
      },
      unready: (entry, form, problem) => this.#jobs.start('early', (stop) => this.#repair.early(entry, form, problem, stop)),
    }, signal);
    this.#repair = new Repair({
      queue: this.queue, say, prepare: () => this.#prepareNext(), drop: (ids) => this.#drop(ids),
      begin: ({ again = false } = {}) => this.#begin(again ? this.#held : 0), hold: ({ again = false } = {}) => this.#hold(again ? this.#held : 0),
    });
    this.#memory = new Memory(me.session_id, {
      list: () => (this.current ? { ...this.queue.saved, origin: this.origin } : null),
      point: () => ({ id: this.queue.current?.id ?? null, at: this.position }),
    });
    this.lists = new Lists({ queue: this.queue, start: (origin, fill) => this.#replace(origin, fill), changed: () => this.#queueChanged() });
    this.volume = new Volume(audios, prefs, () => this.changes.tell());
    this.timer = new SleepTimer({
      fade: (left) => (this.volume.fade = left),
      stop: () => this.pause(),
      changed: () => {
        this.#prepareNext();
        this.changes.tell();
      },
    });
    this.queue.repeat = REPEATS.find((mode) => mode === prefs.get('player.repeat', 'off')) ?? 'off';
    // Un'altra scheda ha cominciato a suonare.
    this.#tabs.onmessage = () => this.pause();
    addEventListener('beforeunload', () => {
      if (this.playing) this.#memory.pointChanged();
      this.#memory.flush();
    }, { signal });
    signal.addEventListener('abort', () => {
      this.stop();
      this.#tabs.close();
    });
  }

  // Stato

  get current() {
    return this.queue.current?.file ?? null;
  }
  get position() {
    return this.#isLoaded ? this.#sound.position : this.#held;
  }
  get isLong() {
    return this.duration >= LONG;
  }
  get hasNext() {
    return this.queue.following(false) !== null;
  }
  /** Il suono sta davvero uscendo: il tempo avanza. */
  get running() {
    return this.playing && this.#sound.running;
  }
  /** Perché non si sente ancora niente. Vuoto se non si aspetta nulla, o da troppo poco per dirlo. */
  get waiting() {
    const file = this.current;
    if (!this.#wait.isLong || !file) return '';
    return !this.#repair.serverIsSilent && this.#sound.duration === null && mayConvert(file, this.#formOf(file)) ? 'Preparo il brano…' : 'In attesa del server';
  }
  get #isLoaded() {
    return this.#sound.entry !== null && this.#sound.entry === this.queue.current;
  }
  /** Un formato che questo browser non conosce si chiede subito convertito. */
  #formOf(/** @type {Item} */ { id, mime }) {
    return this.#sound.canRead(mime) && !this.#repair.isConverted(id) ? '1' : 'aac';
  }

  // Comandi

  toggle() {
    if (this.playing) this.pause();
    else this.resume();
  }
  pause() {
    this.#resumes = false;
    if (this.playing) this.#halt();
  }
  resume() {
    if (this.#isRestoring) return void (this.#resumes = true);
    const entry = this.queue.current;
    if (!entry || this.playing) return;
    if (this.#isLoaded) return this.#run();
    this.#repair.forgive(entry.id);
    this.#begin(this.#held);
  }
  /** Ferma tutto, svuota la coda e dimentica che cosa c'era. */
  stop() {
    this.#isRestoring = this.#resumes = false;
    this.timer.cancel();
    this.queue.restore({ entries: [], original: null }, null);
    this.origin = null;
    this.#empty();
    this.#memory.erase();
  }

  next() {
    const entry = this.queue.following(false, this.#repair.skipped) ?? this.queue.following(false);
    if (entry) this.#go(entry);
  }
  /** Nei primi secondi va al brano prima, dopo ricomincia quello in corso. */
  previous() {
    const entry = this.position <= 3 ? this.queue.preceding(this.#repair.skipped) : null;
    if (entry) this.#go(entry);
    else this.seek(0);
  }
  /** Un brano scelto nella coda: suona anche se si era in pausa, o se era tra quelli saltati. */
  jump(/** @type {number} */ id) {
    if (!this.queue.go(id)) return;
    this.#repair.forgive(id);
    this.#begin();
  }

  seek(/** @type {number} */ to) {
    if (!this.current) return;
    const at = Math.max(0, this.duration ? Math.min(to, this.duration) : to);
    if (this.#isLoaded) this.#sound.seek(at);
    else this.#held = at;
    this.changes.tell();
    this.#memory.pointChanged();
  }
  /** Avanti o indietro di qualche secondo, senza uscire dal brano. */
  skip(/** @type {number} */ by) {
    this.seek(Math.min(this.position + by, this.duration ? Math.max(0, this.duration - 1) : Infinity));
  }
  /** Per i brani lunghi si ricorda; per gli altri vale fino al prossimo. */
  setSpeed(/** @type {number} */ value) {
    if (this.isLong) this.#prefs.set('player.speed', value);
    this.speed = this.#sound.rate = value;
    this.changes.tell();
  }

  // La coda

  /** «Riproduci dopo». */
  playNext(/** @type {Item[]} */ tracks) {
    this.#add(tracks, () => this.queue.insertNext(tracks));
  }
  append(/** @type {Item[]} */ tracks) {
    this.#add(tracks, () => this.queue.append(tracks));
  }
  #add(/** @type {Item[]} */ tracks, /** @type {() => number} */ insert) {
    if (!tracks.length) return;
    const wasEmpty = !this.current;
    const added = insert();
    if (wasEmpty) {
      // Aspetta, in pausa, che si prema «Riproduci».
      this.#isRestoring = false;
      this.origin = null;
      this.#hold();
    }
    this.#queueChanged();
    if (added < tracks.length) this.#say(`La coda è piena: può contenere ${number(Queue.LIMIT)} brani`, true);
    else this.#say(added === 1 ? 'Aggiunto alla coda' : `${number(added)} brani aggiunti alla coda`);
  }
  /** I posti sono quelli di ciò che segue, da zero. */
  move(/** @type {number} */ from, /** @type {number} */ to) {
    this.queue.move(from, to);
    this.#queueChanged();
  }
  remove(/** @type {number} */ id) {
    this.#drop(new Set([id]));
  }
  /** Toglie ciò che segue, anche quello che deve ancora arrivare. */
  clear() {
    this.lists.stop();
    this.queue.remove(new Set(this.queue.upcoming.map(({ id }) => id)));
    this.#queueChanged();
  }
  shuffle(/** @type {boolean} */ on) {
    this.queue.shuffle(on);
    this.#queueChanged();
  }
  /** Spento, tutta la coda, questo brano. */
  cycleRepeat() {
    this.queue.repeat = REPEATS[(REPEATS.indexOf(this.queue.repeat) + 1) % REPEATS.length];
    this.#prefs.set('player.repeat', this.queue.repeat);
    this.#queueChanged();
  }

  #replace(/** @type {string} */ origin, /** @type {() => void} */ fill) {
    this.#isRestoring = false;
    fill();
    this.origin = origin;
    this.#repair.skipped = new Set();
    this.#repair.forget();
    this.#begin();
    this.#memory.listChanged();
  }
  /** Toglie delle voci. Il posto di quella in corso lo prende la seguente che si può suonare; se non ce n'è si torna alla prima, in pausa. */
  #drop(/** @type {Set<number>} */ ids) {
    const next = this.queue.following(false, new Set([...this.#repair.skipped, ...ids]));
    if (this.queue.remove(ids)) {
      if (next) this.#go(next);
      else if (this.queue.entries.length) this.#rewind();
      else this.#empty();
    }
    this.#queueChanged();
  }
  #queueChanged() {
    this.#prepareNext();
    this.changes.tell();
    this.#memory.listChanged();
    this.#memory.pointChanged();
  }

  /** Riprende ciò che si ascoltava prima di ricaricare la pagina, in pausa: al server non si chiede nulla finché non si preme «Riproduci». */
  /** «Chiudi il lettore»: si ferma e si svuota, anche per la prossima volta. @returns {() => void} come ripensarci: torna tutto com'era, in pausa */
  close() {
    const { origin, position } = this;
    const { saved, current } = this.queue;
    this.stop();
    return () => {
      // Se nel frattempo si è scelto altro, la coda di prima non torna.
      if (this.queue.entries.length) return;
      this.queue.restore(saved, current?.id ?? null);
      this.origin = origin;
      this.#hold(position);
      this.#memory.listChanged();
      this.#memory.pointChanged();
    };
  }
  async restore() {
    this.#isRestoring = true;
    const saved = await this.#memory.load();
    // Se nel frattempo si è già scelto altro, la coda vecchia non torna.
    if (!this.#isRestoring) return;
    this.#isRestoring = false;
    if (!saved) return;
    this.queue.restore(saved.list, saved.point.id);
    this.origin = saved.list.origin;
    this.#hold(this.queue.current?.id === saved.point.id ? saved.point.at : 0);
    if (this.#resumes) this.resume();
    this.#resumes = false;
  }

  // Dalla coda al suono

  #go(/** @type {Entry} */ entry) {
    this.queue.go(entry.id);
    if (this.playing) this.#begin();
    else this.#hold();
  }
  /** Fa partire il brano corrente. Quello tenuto pronto comincia all'istante. */
  #begin(at = 0) {
    const entry = this.queue.current;
    if (!entry) return;
    this.#turn(at);
    if (at || !this.#sound.advance(entry)) this.#sound.load(entry, { at, form: this.#formOf(entry.file) });
    this.#show();
    this.#run();
  }
  /** Mostra il brano corrente fermo, senza caricare nulla. */
  #hold(at = 0) {
    this.#turn(at);
    this.#sound.unload();
    this.playing = this.#wait.isOn = false;
    this.#show();
  }
  #rewind() {
    this.queue.index = 0;
    this.#hold();
  }
  /** Non c'è più niente da ascoltare, né in arrivo. */
  #empty() {
    this.lists.stop();
    this.#repair.skipped = new Set();
    this.#hold();
  }
  #turn(/** @type {number} */ at) {
    this.#jobs.stopAll();
    this.#isSettled = this.#wasRunning = false;
    this.#repair.unready = null;
    this.#held = at;
    this.#memory.pointChanged();
  }
  #show() {
    this.#cover.show(this.current);
    this.duration = this.current?.media?.duration ?? 0;
    this.#setSpeed();
    this.changes.tell();
  }
  #setSpeed() {
    this.speed = this.#sound.rate = this.isLong ? this.#prefs.get('player.speed', 1) : 1;
  }

  #run() {
    // Mentre era ferma, un'altra scheda può avere conservato la sua coda al posto di questa.
    if (!this.playing) {
      this.#memory.listChanged();
      this.#memory.pointChanged();
    }
    this.playing = true;
    this.#tabs.postMessage('suona');
    this.#sound.play();
    this.#jobs.start('beat', async (signal) => {
      while (await pause(10_000, signal)) this.#memory.pointChanged();
    });
    this.#updateWaiting();
    this.changes.tell();
  }
  /** Si ferma dov'è. */
  #halt() {
    this.#jobs.stop('recovery', 'beat');
    this.#held = this.position;
    this.#sound.pause();
    this.playing = this.#wait.isOn = false;
    this.#stopped();
    this.#memory.pointChanged();
  }

  /** Il suono ha qualcosa di nuovo da dire: si rilegge com'è. */
  #heard() {
    const known = this.#sound.duration;
    if (known && Math.abs(known - this.duration) > 0.5) {
      const { isLong } = this;
      this.duration = known;
      if (this.isLong !== isLong) this.#setSpeed();
      this.changes.tell();
    }
    this.#updateWaiting();
    if (this.running === this.#wasRunning) return;
    if (!this.running) return this.#stopped();
    this.#wasRunning = true;
    this.changes.tell();
    this.#repair.serverIsSilent = false;
    if (!this.#isSettled) this.#jobs.after('settle', 2000, () => this.#settle());
  }
  /** Il suono non esce più, che lo si voglia o no: il tempo passato ad aspettare non è musica. */
  #stopped() {
    this.#wasRunning = false;
    this.#jobs.stop('settle');
    this.changes.tell();
  }
  /** Chi passa in fretta da un brano all'altro non fa scaricare tutti i seguenti. */
  #settle() {
    this.#isSettled = true;
    this.#repair.forget();
    this.#prepareNext();
  }
  #updateWaiting() {
    this.#wait.isOn = this.playing && !this.#sound.running;
  }

  /** Tiene pronto il brano giusto: cambia con la coda, l'ordine casuale, la ripetizione, il timer. */
  #prepareNext() {
    if (!this.#isSettled || !this.#isLoaded) return;
    const next = this.timer.mode === 'end' ? null : this.queue.following(true, this.#repair.skipped);
    if (!next || next.id === this.#repair.unready) return this.#sound.prepare(null);
    this.#sound.prepare(next, this.#formOf(next.file));
    this.#cover.prepare(next.file);
  }
  #ended() {
    const stopsHere = this.timer.ended();
    const next = this.queue.following(true, this.#repair.skipped);
    if (!next) return this.#rewind();
    this.queue.go(next.id);
    if (stopsHere) this.#hold();
    else this.#begin();
  }
}
