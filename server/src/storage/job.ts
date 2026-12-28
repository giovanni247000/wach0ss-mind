import { closeSync, constants, existsSync, lchownSync, lstatSync, mkdirSync, openSync, realpathSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { isBare, objectPath, type Item } from '../backup.ts';
import { codeOf, DAMAGE } from '../core/errors.ts';
import { freeName } from './browse.ts';
import { bootOf, checkMounts, must, sys, thisComputer, type Computer } from './computer.ts';
import { attach, bring, connect, deviceAt, deviceUnder, disconnect, hide, isPlain, mountUnit, pointFor, pointOver } from './connect.ts';
import { erase } from './erase.ts';
import { takeHand, type Hand } from './hands.ts';
import { survey } from './list.ts';
import { copyOf } from './look.ts';
import {
  canResume, dropOrder, dropProgress, forgetStop, freeServer, hasOrder, holdServer, isAskedToStop, readEnv, readMemory, readOrder, readProgress, remember, writeEnv, writeProgress, type Chosen, type Left, type Order, type Progress,
} from './memory.ts';
import type { Copied, Plan } from './move.ts';
import { Stop, type Job, type Reason } from './protocol.ts';

// I lavori lunghi sui dischi, in un servizio loro (nass-dischi-lavoro): continuano quando il server è spento, e se manca la corrente riprendono da soli.
// Che cosa fare lo dice il file «in-corso», scritto da chi ha ricevuto la richiesta. Finché c'è, il lavoro non è finito.

const HOUR = 60 * 60_000;

/** Ciò che le prove cambiano: chi sposta i file, e quanto si aspetta. */
export interface Tools {
  takeHand: (computer: Computer, files?: number[]) => Promise<Hand>;
  /** Ogni quanto si salva a che punto è. */
  every: number;
  /** Quanto si aspetta prima di spegnere il server, dopo averlo detto: chi guarda la pagina deve sapere che è previsto. */
  notice: number;
}

/** Fermato da chi amministra. */
class Halted extends Error {}

export async function work(computer: Computer, tools: Tools = { takeHand, every: 1000, notice: 5000 }): Promise<void> {
  const order = readOrder(computer);
  if (!order) {
    // È mancata la corrente mentre lo si scriveva: il lavoro non è mai cominciato, ma finché resta lì tiene occupati tutti i dischi.
    if (hasOrder(computer)) dropOrder(computer);
    return;
  }
  const report = new Report(computer, order, tools.every);
  const worker = new Worker(computer, order, report, tools);
  let turn: (() => void) | null = null;
  let outcome: { state: 'done' | 'failed' | 'stopped'; reason: Reason | null } = { state: 'done', reason: null };
  try {
    worker.resume();
    turn = await worker.waitTurn();
    await worker.run();
  } catch (error) {
    outcome = error instanceof Halted ? { state: 'stopped', reason: null } : { state: 'failed', reason: await worker.reasonOf(error) };
    if (!(error instanceof Halted)) computer.say(`${order.kind}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}${error instanceof Error && error.cause ? ` — ${String(error.cause)}` : ''}`);
  }
  await worker.leave(outcome.state);
  report.end(outcome.state, outcome.reason);
  forgetStop(computer);
  dropOrder(computer);
  // Rinunciare a qualcosa non è un lavoro di cui dare notizia.
  if (order.kind === 'discard' && outcome.state === 'done') dropProgress(computer);
  turn?.();
  // Su un disco appena scelto la prima copia si fa subito; e se quella di stanotte ha trovato il turno occupato, tocca a lei comunque sia andata.
  const isNew = outcome.state === 'done' && order.folder === null;
  if (readEnv(computer)['NASS_COPIA'] && (isNew || (await wasSkipped(computer)))) await computer.run('systemctl', ['start', '--no-block', 'nass-copia.service']);
}

/** L'ultima copia ha trovato qualcun altro al lavoro sugli stessi file, ed è uscita con 75 (deploy/nass). */
async function wasSkipped(computer: Computer): Promise<boolean> {
  const { out } = await computer.run('systemctl', ['show', '-p', 'ExecMainStatus', 'nass-copia.service']);
  return out.trim() === 'ExecMainStatus=75';
}

/** Racconta a che punto è il lavoro a chi guarda la pagina, e a chi dovrà riprenderlo. */
class Report {
  readonly #computer: Computer;
  readonly #every: number;
  readonly progress: Progress;
  /** Da quando si misura la velocità, e quanto era già fatto allora. */
  #since = { at: 0, done: 0 };
  #saved = 0;

  constructor(computer: Computer, order: Order, every: number) {
    this.#computer = computer;
    this.#every = every;
    const now = computer.now();
    const before = readProgress(computer);
    // Lo stesso ordine già cominciato: è mancata la corrente, o si riprova.
    const same = before?.order.id === order.id ? before : null;
    this.progress = {
      job: {
        id: order.id, kind: order.kind, disk: order.disk, state: 'running', step: 'wait', reason: null, done: 0, total: 0, left: null,
        started_at: same?.job.started_at ?? now, at: now, resumed: same !== null && (same.job.state === 'running' || same.job.state === 'switching') && same.job.step !== 'wait', can_stop: true, can_retry: false,
      },
      order,
      erased: same?.erased ?? 'no', has_switched: same?.has_switched ?? false, is_partial: same?.is_partial ?? false, previous: same?.previous ?? null, backup: same?.backup ?? null, lost: [],
    };
    this.save();
  }

  /** Cambia qualcosa, e lo rende definitivo. */
  save(changes: Partial<Omit<Progress, 'job' | 'order'>> & { job?: Partial<Job> } = {}): void {
    const { job, ...rest } = changes;
    Object.assign(this.progress, rest);
    Object.assign(this.progress.job, job, { at: this.#computer.now() });
    writeProgress(this.#computer, this.progress);
    this.#saved = this.#clock();
  }

  /** In millisecondi, dall'accensione. L'ora di un Raspberry, che non ha un orologio suo, può saltare avanti di mesi appena trova la rete. */
  #clock = (): number => this.#computer.awake() / 1000;

  step(step: Job['step'], more: Partial<Job> = {}): void {
    this.#since = { at: 0, done: 0 };
    this.save({ job: { step, done: 0, total: 0, left: null, ...more } });
  }

  /** In byte. Quanto manca si calcola su ciò che si è fatto da quando il passo è cominciato, non prima di qualche secondo. */
  advance(done: number, total: number): void {
    const now = this.#clock();
    const { job } = this.progress;
    if (!this.#since.at) this.#since = { at: now, done };
    const [time, bytes] = [now - this.#since.at, done - this.#since.done];
    Object.assign(job, { done, total, at: this.#computer.now(), left: time > 5000 && bytes > 0 ? Math.ceil(((total - done) / bytes) * (time / 1000)) : job.left });
    if (now - this.#saved < this.#every) return;
    this.#saved = now;
    writeProgress(this.#computer, this.progress, false);
  }

  end(state: Job['state'], reason: Reason | null = null): void {
    const canRetry = state !== 'done' && canResume(this.progress) && reason?.code !== 'changed';
    this.save({ job: { state, reason, left: null, can_stop: false, can_retry: canRetry } });
  }
}

class Worker {
  readonly #computer: Computer;
  readonly #order: Order;
  readonly #report: Report;
  readonly #tools: Tools;
  #point: string | null = null;
  /** Il disco com'era quando si è cominciato: se cambia, si è staccato. */
  #device: string | null = null;
  /** Il disco da cui si copia, finché serve. */
  #source: { folder: string; device: string } | null = null;
  #hand: Hand | null = null;
  /** Il server è spento, e l'abbiamo spento noi. */
  #isHolding = false;
  /** I contenuti che si sono già cercati nella copia di sicurezza. */
  readonly #sought = new Set<string>();

  constructor(computer: Computer, order: Order, report: Report, tools: Tools) {
    this.#computer = computer;
    this.#order = order;
    this.#report = report;
    this.#tools = tools;
  }

  /**
   * Dopo un'interruzione decide la configurazione, e non a che punto si credeva di essere: se dice già il disco nuovo il passaggio è avvenuto, e il server può aver
   * ricevuto altri file. Lo si segna prima di sapere se il disco è tornato: da lì in poi non c'è nulla da disfare, e nulla da fermare.
   */
  resume(): void {
    const { kind } = this.#order;
    if ((kind === 'archive' || kind === 'adopt') && readEnv(this.#computer)['NASS_DATA_DIR'] === this.#folder) this.#noteSwitch();
  }

  /** Aspetta che finisca la copia, se ce n'è una. */
  async waitTurn(): Promise<() => void> {
    for (;;) {
      // Prima di tutto: chi ferma un lavoro che aspetta spesso si è accorto di aver scelto il disco sbagliato.
      this.#checkHalt();
      const turn = this.#computer.takeTurn();
      if (typeof turn === 'function') return turn;
      await pause(2000);
    }
  }

  async run(): Promise<void> {
    const { kind } = this.#order;
    if (kind === 'cleanup' || kind === 'discard') return this.#clean();
    await this.#prepare();
    if (kind === 'backup') return this.#backup();
    // A una riaccensione anche il disco con i file di adesso può tornare più tardi di noi.
    const { archive } = readMemory(this.#computer);
    if (archive && !this.#report.progress.has_switched) await this.#comesBack(archive.point);
    if (kind === 'adopt') return this.#adopt();
    return this.#archive();
  }

  /** Comunque sia andata, il server non resta spento e nulla resta aperto. */
  async leave(state: Job['state']): Promise<void> {
    this.#hand?.stop();
    if (this.#isHolding) await this.#wakeServer();
    const { kind, uuid, point } = this.#order;
    if (state === 'done' || kind === 'cleanup' || point !== null) return;
    const { archive, backup } = readMemory(this.#computer);
    const { is_partial, has_switched } = this.#report.progress;
    if (has_switched || archive?.uuid === uuid || backup?.uuid === uuid) return;
    if (!is_partial) {
      // Non se n'è fatto nulla: il disco torna libero.
      await disconnect(this.#computer, uuid).catch((error: unknown) => this.#computer.say(String(error)));
    } else if (this.#point && this.#isGone()) {
      // Se è stato strappato via, il suo posto va liberato perché possa tornare.
      await this.#computer.run('systemctl', ['stop', await mountUnit(this.#computer, this.#point)]);
    }
  }

  /** Il disco non è più collegato, o non è più quello di prima. */
  #isGone(): boolean {
    const { erase: target, uuid } = this.#order;
    const { step } = this.#report.progress.job;
    if (this.#device) return deviceAt(this.#computer, this.#point!) !== this.#device;
    if (step === 'erase') return sys(this.#computer, target!.device.slice('/dev/'.length), 'diskseq') !== target!.diskseq;
    return step === 'connect' && !existsSync(this.#computer.at(`/dev/disk/by-uuid/${uuid}`));
  }

  /** Un disco che serve non è più collegato. */
  #absence(): Reason | null {
    if (this.#isGone()) return { code: 'unplugged' };
    // Senza il disco da cui si copia, ogni contenuto sembrerebbe rovinato.
    return this.#source && deviceUnder(this.#computer, this.#source.folder) !== this.#source.device ? { code: 'unplugged', from: true } : null;
  }

  /** Il motivo di un errore, con le parole che la pagina sa dire. */
  async reasonOf(error: unknown): Promise<Reason> {
    // Se il controllo ha già visto che il disco è finto, o che perde ciò che riceve, e poi quello si stacca anche: riattaccarlo non serve.
    if (error instanceof Stop && error.reason.code === 'fake') return error.reason;
    // Un disco che si stacca dà errori di ogni genere, qualche istante prima che il sistema dica che non c'è più.
    const absence = this.#absence();
    if (absence) {
      const { erase: target } = this.#order;
      // Staccato del tutto, o tornato subito: per chi legge il registro sono due guasti diversi.
      if (target && !this.#device) this.#computer.say(`${target.device}: era il disco numero ${target.diskseq}, adesso ${sys(this.#computer, target.device.slice('/dev/'.length), 'diskseq') ?? 'non c\'è più'}`);
      return absence;
    }
    if (error instanceof Stop) return error.reason;
    const code = codeOf(error);
    if (code === 'ENOSPC' || code === 'EDQUOT') return { code: 'no_space' };
    if (code === 'EROFS' && this.#order.kind === 'cleanup') return { code: 'read_only' };
    for (let tries = 0; tries < 20; tries++) {
      await pause(100);
      const absence = this.#absence();
      if (absence) return absence;
    }
    // Il disco da cui si copia, o quello su cui si copia: a chi legge serve sapere quale dei due cambiare.
    return [...DAMAGE, 'EROFS'].includes(code) ? { code: 'disk_errors', ...((error as { from?: boolean }).from && { from: true }) } : { code: 'failed' };
  }

  #checkHalt(): void {
    if (this.#report.progress.job.can_stop && isAskedToStop(this.#computer)) throw new Halted();
  }

  // ---------------------------------------------------------------- Il disco

  /** Cancella il disco, se è stato chiesto, e lo collega per sempre. */
  async #prepare(): Promise<void> {
    const { erase: target, uuid, format, point } = this.#order;
    const { erased, has_switched } = this.#report.progress;
    if (target && erased === 'started') throw new Stop('erase_interrupted');
    // Mentre si aspettava il computer si è riacceso: con lo stesso nome e lo stesso numero adesso può esserci un altro disco, o lo stesso con altri file.
    if (target && erased === 'no' && target.boot !== bootOf(this.#computer)) throw new Stop('changed');
    // Di uno che si usa com'è ci si fida del nome: se ne ha uno uguale un altro, per esempio una sua copia, non si sa a quale porta.
    if (!target && !has_switched && (await survey(this.#computer)).disks.some(({ slices }) => slices.some((slice) => slice.uuid === uuid && slice.hasTwin))) throw new Stop('twin');
    if (target && erased === 'no') {
      this.#report.step('erase', { can_stop: false });
      // Il desktop lo aprirebbe appena formattato.
      await hide(this.#computer, uuid);
      try {
        await erase(this.#computer, target, uuid, () => this.#report.save({ erased: 'started' }));
      } catch (error) {
        await disconnect(this.#computer, uuid);
        throw error;
      }
      this.#report.save({ erased: 'done' });
    }
    this.#report.step('connect', { can_stop: false });
    // Uno preparato a mano lo collega il sistema: ma a una riaccensione può farlo dopo di noi, e se lo si è staccato e riattaccato non lo fa affatto.
    if (point !== null) await this.#comesBack(point);
    this.#point = point ?? (await connect(this.#computer, uuid, format));
    this.#device = deviceAt(this.#computer, this.#point);
    if (!this.#device) throw new Stop('unplugged');
  }

  /** La cartella di Mind sul disco scelto. Si sa anche prima di averlo collegato. */
  get #folder(): string {
    const { point, uuid, path } = this.#order;
    return [point ?? pointFor(uuid), ...path].join('/');
  }

  #chosen(): Chosen {
    const { disk: { name, kind, size }, uuid, point } = this.#order;
    return { name, kind, size, uuid, point: point ?? pointFor(uuid), folder: this.#folder, managed: point === null, last_seen_at: this.#computer.now() };
  }

  /** Dimentica un disco che non serve più: se lo collegavamo noi, si scollega. Se non ci si riesce non è un guaio. */
  async #letGo(before: Chosen | Left | null): Promise<void> {
    if (!before?.managed || !before.uuid) return;
    const { archive, backup, previous } = readMemory(this.#computer);
    if ([archive, backup, previous].some((one) => one?.uuid === before.uuid)) return;
    await disconnect(this.#computer, before.uuid).catch((error: unknown) => this.#computer.say(String(error)));
  }

  // ---------------------------------------------------------------- Le copie

  async #backup(): Promise<void> {
    const before = readMemory(this.#computer).backup;
    await attach(this.#computer, 'nass-copia', [this.#point!]);
    await must(this.#computer, 'systemctl', ['enable', '--now', 'nass-copia.timer']);
    remember(this.#computer, { backup: this.#chosen() });
    // Da qui le copie vanno su questo disco. La cartella la crea chi fa la copia, che sa anche riconoscere quella di un'altra volta.
    writeEnv(this.#computer, { NASS_COPIA: this.#folder });
    await this.#letGo(before);
  }

  // ---------------------------------------------------------------- L'archivio

  /** Passa ai file di un altro Mind, che stanno già sul disco: per esempio dopo aver rifatto la scheda SD. */
  async #adopt(): Promise<void> {
    const { server_id } = this.#order;
    const before = readEnv(this.#computer)['NASS_DATA_DIR']!;
    if (!this.#report.progress.has_switched) {
      // Su un altro computer l'utente del server poteva avere un altro numero. Con -h i collegamenti non si seguono.
      const { uid, gid } = statSync(this.#computer.at(before));
      const there = statSync(this.#computer.at(this.#folder));
      if (there.uid !== uid || there.gid !== gid) await must(this.#computer, 'chown', ['-Rh', `${uid}:${gid}`, this.#folder], { timeout: 6 * HOUR });
      this.#hand = await this.#tools.takeHand(this.#computer);
      // Prima di passare si prova che un server ci parta: dopo, senza server, non ci sarebbe più nemmeno la pagina per tornare indietro.
      await this.#ask('try', { folder: this.#computer.at(this.#folder), server_id });
      this.#report.step('switch', { state: 'switching', can_stop: false });
      await this.#holdServer();
      // Mentre si aspettava può essere arrivato un file, o un appuntamento: passando a quelli di un altro Mind resterebbero indietro, e nessuno lo saprebbe.
      if (!(await this.#ask<boolean>('empty', { folder: this.#computer.at(before) }))) throw new Stop('not_empty');
      const backup = await this.#backupFor(server_id);
      this.#report.save({ backup });
      await this.#switchOver(before, { NASS_DATA_DIR: this.#folder, NASS_SERVER_ID: server_id, ...(backup && { NASS_COPIA: backup.folder }) });
    }
    await this.#attachOnly();
    await this.#wakeServer();
  }

  /**
   * Nella cartella delle copie ci sono quelle del Mind che si lascia, e chi fa le copie non tocca quelle di un altro. Sullo stesso disco possono esserci già le sue, di
   * una volta: allora si riprendono, altrimenti se ne comincia una accanto. Se il disco adesso non c'è resta tutto com'è, e che cosa fare lo dirà la pagina.
   */
  async #backupFor(serverId: string): Promise<Chosen | null> {
    const { backup } = readMemory(this.#computer);
    if (!backup || !deviceAt(this.#computer, backup.point)) return null;
    const point = this.#computer.at(backup.point);
    try {
      const name = (await copyOf(point, serverId)) ?? (await freeName(point, 'backup'));
      return name ? { ...backup, folder: `${backup.point}/${name}` } : null;
    } catch (error) {
      this.#computer.say(`${backup.folder}: ${String(error)}`);
      return null;
    }
  }

  /** Il passaggio: prima l'archivio è quello vecchio, dopo è quello nuovo. Non c'è un momento in cui non si sa. */
  async #switchOver(from: string, changes: Record<string, string>): Promise<void> {
    // Finché non è detto quale vale, il server deve poter scrivere in tutti e due: se la corrente manca proprio qui, riparte da quello che c'era.
    const point = pointOver(this.#computer, realOf(this.#computer, from));
    await attach(this.#computer, 'nass', [this.#point!, ...(point === '/' ? [] : [point])], [this.#folder, ...(isPlain(from) ? [from] : [])]);
    writeEnv(this.#computer, changes);
    this.#noteSwitch();
  }

  /** Il passaggio è avvenuto. Si ricorda subito anche dove sono i file di prima: qualunque cosa succeda dopo, restano da eliminare. */
  #noteSwitch(): void {
    const { previous, backup } = this.#report.progress;
    remember(this.#computer, { archive: this.#chosen(), ...(previous && { previous }), ...(backup && { backup }) });
    this.#report.save({ has_switched: true, is_partial: false, job: { can_stop: false } });
  }

  /** Il disco di prima al server non serve più. */
  #attachOnly = (): Promise<void> => attach(this.#computer, 'nass', [this.#point!], [this.#folder]);

  async #archive(): Promise<void> {
    const { id: job } = this.#order;
    const from = readEnv(this.#computer)['NASS_DATA_DIR'] ?? '';
    const to = this.#folder;
    if (this.#report.progress.has_switched) return this.#settleDown();
    this.#noteSource(from);
    this.#makeFolder(from, to);
    this.#report.save({ is_partial: true });
    this.#hand = await this.#tools.takeHand(this.#computer);
    await this.#ask('begin', this.#plan(from, to));
    await this.#carry(to);

    // Da qui il server è spento, e prima si finisce meglio è.
    this.#checkHalt();
    this.#report.step('switch', { state: 'switching', can_stop: false });
    await this.#holdServer();
    const copied = await this.#ask<Copied>('close');
    if (await this.#reread()) throw new Stop('disk_errors');
    this.#checkLosses(copied);
    const state = await this.#ask<string>('complete', { accepted: copied.lost.map(({ object }) => object) });
    this.#checkDisk();
    this.#report.save({ previous: { ...(await this.#leaving(from)), bytes: copied.bytes, moved_at: this.#computer.now(), complete: copied.lost.length === 0, job, state } });
    await this.#switchOver(from, { NASS_DATA_DIR: to });
    await this.#settleDown();
  }

  /** Copia e rilegge a server acceso. Rileggere un disco grande dura ore, e intanto Mind riceve altri file: si ricomincia con quelli, finché sono pochi. */
  async #carry(to: string): Promise<void> {
    let wrong = 0;
    for (let round = 1; ; round++) {
      this.#report.step('copy', { can_stop: true });
      let copied = await this.#ask<Copied>('copy');
      // Ciò che si riprende dalla copia di sicurezza arriva per un'altra strada: si conta di nuovo.
      if (copied.lost.length && (await this.#recover(copied.lost, to))) copied = { ...(await this.#ask<Copied>('copy')), is_calm: copied.is_calm };
      this.#checkLosses(copied);
      this.#report.step('check');
      const before = wrong;
      wrong = await this.#reread();
      // Due volte di seguito: il disco nuovo non conserva ciò che riceve.
      if (wrong && before) throw new Stop('disk_errors');
      if (!wrong && (copied.is_calm || round >= 6)) return;
    }
  }

  /** Ciò che resta dopo il passaggio. Si può ripetere. */
  async #settleDown(): Promise<void> {
    this.#source = null;
    this.#hand ??= await this.#tools.takeHand(this.#computer);
    await this.#ask('settle', { folder: this.#computer.at(this.#folder) });
    await this.#attachOnly();
    await this.#wakeServer();
    const { previous } = this.#report.progress;
    if (!previous) return;
    // Da qui Mind lavora sul disco nuovo. Se quello di prima non risponde più non cambia nulla: il biglietto si scriverà prima di eliminarlo.
    try {
      this.#hand = await this.#tools.takeHand(this.#computer);
      await this.#retire(previous);
    } catch (error) {
      this.#computer.say(`${previous.folder}: ${String(error)}`);
    }
  }

  /** Mette da parte l'archivio di prima, perché nessuno lo scambi per quello buono. */
  #retire({ folder, moved_at, complete, job, state }: Left): Promise<void> {
    const live = readEnv(this.#computer)['NASS_DATA_DIR']!;
    return this.#hand!.ask('retire', { plan: { ...this.#plan(folder, live), job }, about: { moved_at, complete }, state });
  }

  #plan(from: string, to: string): Plan {
    return { from: this.#computer.at(from), to: this.#computer.at(to), server_id: this.#order.server_id, job: this.#order.id };
  }

  /** Ricorda su quale disco stanno i file di adesso. Se non c'è già più, non si comincia nemmeno. */
  #noteSource(from: string): void {
    const folder = existsSync(this.#computer.at(from)) ? realOf(this.#computer, from) : null;
    const device = folder && deviceUnder(this.#computer, folder);
    if (!device) throw new Stop('unplugged', { from: true });
    this.#source = { folder, device };
  }

  /** Il disco che si lascia: quello scelto da qui, oppure quello che c'era dall'inizio. */
  async #leaving(folder: string): Promise<Omit<Left, 'bytes' | 'moved_at' | 'complete' | 'job' | 'state'>> {
    const { archive } = readMemory(this.#computer);
    if (archive?.folder === folder) return { name: archive.name, kind: archive.kind, size: archive.size, uuid: archive.uuid, point: archive.point, folder, managed: archive.managed };
    const disk = (await survey(this.#computer)).disks.find((disk) => disk.uses.includes('archive'));
    return { name: disk?.name ?? null, kind: disk?.kind ?? 'internal', size: disk?.size ?? 0, uuid: null, point: pointOver(this.#computer, realOf(this.#computer, folder)), folder, managed: false };
  }

  /** La cartella nasce di chi fa girare il server. Se c'è già è di una volta che ci si era interrotti, e si guarda che sia davvero una cartella. */
  #makeFolder(from: string, to: string): void {
    const { uid, gid } = statSync(this.#computer.at(from));
    const path = this.#computer.at(to);
    if (!existsSync(path)) {
      mkdirSync(path, { mode: 0o700 });
      lchownSync(path, uid, gid);
    }
    const info = lstatSync(path);
    if (!info.isDirectory() || info.uid !== uid) throw new Error(`${to} non è una cartella di Mind`);
  }

  /** Un passo di chi sposta i file. Intanto si guarda se qualcuno vuole fermarsi, e se il disco c'è ancora. */
  async #ask<T>(step: string, args: object = {}): Promise<T> {
    const hand = this.#hand!;
    let trouble: unknown = null;
    const watch = setInterval(() => {
      try {
        this.#checkHalt();
        this.#checkDisk();
      } catch (error) {
        trouble ??= error;
        hand.stop();
      }
    }, 1000).unref();
    try {
      return await hand.ask<T>(step, args, (done, total) => this.#report.advance(done, total));
    } catch (error) {
      throw trouble ?? error;
    } finally {
      clearInterval(watch);
    }
  }

  /** Senza il disco, ciò che si scrive finirebbe in una cartella qualunque del sistema. */
  #checkDisk(): void {
    if (!this.#device) return;
    const absence = this.#absence();
    if (absence) throw new Stop(absence.code, absence['from'] ? { from: true } : {});
  }

  /** Rilegge dal disco, e non dalla memoria del computer, che ricorda ancora ciò che ha appena scritto. */
  async #reread(): Promise<number> {
    await this.#computer.run('sync', [], { timeout: HOUR });
    const drop = this.#computer.at('/proc/sys/vm/drop_caches');
    if (existsSync(drop)) writeFileSync(drop, '1');
    return this.#ask<number>('check');
  }

  /** Ciò che dal disco di prima non si legge più si cerca nella copia di sicurezza. Quanti contenuti ha ritrovato. */
  async #recover(lost: Copied['lost'], to: string): Promise<number> {
    const copies = readEnv(this.#computer)['NASS_COPIA'];
    let found = 0;
    if (!copies || lost.length > 1000) return found;
    for (const { label: _, ...item } of lost) {
      this.#checkHalt();
      if (this.#sought.has(item.object)) continue;
      this.#sought.add(item.object);
      if (await this.#fill(this.#computer.at(copies), to, item)) found++;
    }
    return found;
  }

  async #fill(copies: string, to: string, item: Item): Promise<boolean> {
    let source: number | null = null;
    let hand: Hand | null = null;
    try {
      source = openSync(objectPath(copies, item.object), constants.O_RDONLY | constants.O_NOFOLLOW);
      hand = await this.#tools.takeHand(this.#computer, [source]);
      const isBack = await hand.ask<boolean>('fill', { to: this.#computer.at(to), item, source: 3 });
      if (isBack) this.#computer.say(`${item.object}: ripreso dalla copia di sicurezza`);
      return isBack;
    } catch (error) {
      // Nemmeno lì si legge, o non c'è: resta tra quelli persi. Se invece non va il disco nuovo, ce ne si accorge subito dopo.
      this.#computer.say(`${item.object}: nella copia di sicurezza non lo trovo. ${String(error)}`);
      return false;
    } finally {
      hand?.stop();
      if (source !== null) closeSync(source);
    }
  }

  /** Chi amministra ha detto di sì a certe perdite, e non a qualunque altra. Su un disco che si rompe un file può tornare leggibile, e un altro smettere. */
  #checkLosses({ lost }: Copied): void {
    const accepted = new Set(this.#order.accept_losses);
    if (lost.every(({ object }) => accepted.has(object))) return;
    this.#report.save({ lost: lost.map(({ object }) => object) });
    const names = lost.map(({ label }) => label).sort(new Intl.Collator('it', { numeric: true }).compare);
    throw new Stop('unreadable_files', { count: names.length, names: names.slice(0, 20) });
  }

  // ---------------------------------------------------------------- Il server

  async #holdServer(): Promise<void> {
    await pause(this.#tools.notice);
    this.#isHolding = true;
    // Prima il divieto e poi lo spegnimento: nessuno lo riaccende in mezzo, nemmeno a mano.
    holdServer(this.#computer);
    await must(this.#computer, 'systemctl', ['stop', 'nass.service'], { timeout: 5 * 60_000 });
    const { out } = await this.#computer.run('systemctl', ['show', '-p', 'ActiveState,MainPID', 'nass.service']);
    if (!/^ActiveState=(inactive|failed)$/m.test(out) || !/^MainPID=0$/m.test(out)) throw new Error(`Il server non si spegne: ${out.trim()}`);
  }

  async #wakeServer(): Promise<void> {
    this.#hand?.stop();
    this.#hand = null;
    freeServer(this.#computer);
    await must(this.#computer, 'systemctl', ['start', '--no-block', 'nass.service']);
    this.#isHolding = false;
  }

  // ---------------------------------------------------------------- Eliminare

  /** I file di prima, dopo uno spostamento riuscito; o quelli arrivati a metà, se si rinuncia. */
  async #clean(): Promise<void> {
    const { kind, folder, id, uuid, point, server_id } = this.#order;
    const { previous, archive } = readMemory(this.#computer);
    const live = readEnv(this.#computer)['NASS_DATA_DIR'];
    if (!folder || !live || isWithin(this.#computer, live, folder)) throw new Error(`${folder} è l'archivio in uso`);
    // Il disco può essere tornato senza ricollegarsi, o mancare: prima di dire che lì non c'è più nulla lo si guarda.
    if (kind === 'discard' && !deviceAt(this.#computer, point ?? pointFor(uuid))) await this.#prepare();
    this.#report.step('clean', { can_stop: false });
    const path = this.#computer.at(folder);
    if (kind === 'cleanup') {
      if (!previous) {
        // È mancata la corrente dopo averli eliminati: resta solo da scollegare il disco, e lo fa l'aiutante.
        if (!existsSync(`${path}/spostato.json`)) return;
        throw new Stop('gone');
      }
      // Questo lavoro può aver aspettato per ore, o riprendere dopo una riaccensione. Senza il disco di prima non si è eliminato nulla, e se non c'è quello
      // nuovo, o ha perso qualcosa, i file di prima sono gli unici rimasti.
      if (!(await this.#comesBack(previous.point)) || (archive?.folder === live && !(await this.#comesBack(archive.point)))) throw new Stop('unplugged');
      this.#hand = await this.#tools.takeHand(this.#computer);
      await this.#hand.ask('vouch', { folder: this.#computer.at(live), server_id });
      await this.#retire(previous);
    }
    if (existsSync(path)) {
      this.#hand ??= await this.#tools.takeHand(this.#computer);
      await this.#hand.ask('clean', { folder: path, what: kind === 'cleanup' ? 'previous' : 'arriving', job: previous && kind === 'cleanup' ? previous.job : id }, (done, total) => this.#report.advance(done, total));
      // La cartella che la contiene non è del server: l'ultima, vuota, la può togliere solo root.
      if (isBare(path)) removeIfEmpty(path);
    }
    if (kind === 'cleanup') {
      remember(this.#computer, { previous: null });
      await this.#letGo(previous);
    } else {
      await disconnect(this.#computer, uuid).catch((error: unknown) => this.#computer.say(String(error)));
    }
  }

  /** Il disco collegato in un punto c'è? A una riaccensione può arrivare più tardi di noi: allora lo si aspetta, anche mentre il sistema lo controlla. */
  async #comesBack(point: string): Promise<boolean> {
    if (!deviceAt(this.#computer, point)) {
      const unit = await mountUnit(this.#computer, point);
      const { out } = await this.#computer.run('systemctl', ['show', '-p', 'What', '--value', unit]);
      await bring(this.#computer, unit, point, out.trim());
    }
    return deviceAt(this.#computer, point) !== null;
  }
}

/** Dove porta davvero un percorso che c'è. */
const realOf = (computer: Computer, path: string): string => realpathSync(computer.at(path)).slice(computer.at('').length) || '/';

/** Una cartella è l'altra, o ci sta dentro, anche passando da un collegamento. */
function isWithin(computer: Computer, inner: string, outer: string): boolean {
  const pairs = [[inner, outer]];
  if ([inner, outer].every((path) => existsSync(computer.at(path)))) pairs.push([realOf(computer, inner), realOf(computer, outer)]);
  return pairs.some(([one, other]) => one === other || one!.startsWith(`${other}/`));
}

function removeIfEmpty(path: string): void {
  try {
    rmdirSync(path);
  } catch (error) {
    // Se è un collegamento resta lì: non porta più a nulla.
    if (!['ENOTEMPTY', 'EBUSY', 'EEXIST', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
}

if (import.meta.main) {
  const computer = thisComputer();
  checkMounts(computer);
  await work(computer);
  // Un processo rimasto indietro non deve tenere acceso il servizio: il lavoro dopo non partirebbe.
  process.exit();
}
