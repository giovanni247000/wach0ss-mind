import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { freeName, listFolder, NAMES, readPiece } from './browse.ts';
import { choicesFor, known, markOf, suited, toDisk, type Situation } from './choices.ts';
import { covering, parseMounts, type Mount } from '../disks.ts';
import { bootOf, checkMounts, must, textOf, thisComputer, type Computer } from './computer.ts';
import { attach, disconnect, isPlain, pointFor, unmount } from './connect.ts';
import { closeDesktop, Doors, release, stillMounted } from './doors.ts';
import { hasWallDates, isForCopies, isForFiles } from './formats.ts';
import { identifier } from './hands.ts';
import { survey, type Found, type Slice, type Survey } from './list.ts';
import { look, measure, type Identify, type Seen } from './look.ts';
import { askToStop, canResume, dropOrder, dropProgress, hasOrder, placeOrder, PLACES, readEnv, readMemory, readProgress, remember, writeEnv, writeProgress, type Order, type Progress } from './memory.ts';
import { CHUNK, isActive, LINE, Stop, type Ask, type Asks, type BackupDisk, type Held, type Job, type Op, type Previous, type Pulse, type Storage } from './protocol.ts';

// L'aiutante: l'unico programma di Mind con i permessi di root. Il server, che parla con tutta la rete, non ne ha: gli chiede le poche cose scritte in
// protocol.ts, e chi decide se si possono fare è qui. Lo avvia systemd quando qualcuno bussa, e quando non serve più si spegne.

/** Il servizio che fa i lavori lunghi: job.ts. */
const WORKER = 'nass-dischi-lavoro.service';
/** Quanto si aspetta senza richieste prima di spegnersi. */
const QUIET = 60_000;
/** Un disco aperto nel desktop può cambiare mentre lo si guarda. */
const STALE = 60_000;
/** Quanto si prova a guardare un disco: uno che si sta rompendo può metterci minuti per ogni cartella, e intanto tutto il resto aspetta. */
const GLANCE = 2 * 60_000;
/** Ogni quanto ci si segna di aver visto il disco delle copie: di più consumerebbe la scheda SD per niente. */
const HOUR = 60 * 60_000;

/** I programmi che servono a preparare un disco, e il pacchetto da cui arrivano. */
const NEEDED = [['wipefs', 'util-linux'], ['blkid', 'util-linux'], ['sfdisk', 'fdisk'], ['mkfs.ext4', 'e2fsprogs']] as const;

interface Known {
  seen: Seen;
  /** Di quale Mind era questo computer quando lo si è guardato. */
  serverId: string;
  at: number;
  /** Quanto ci è voluto. */
  took: number;
  /** Era aperto nel desktop. */
  isOpen: boolean;
}

/** Un disco che non finisce mai di rispondere. */
const HOPELESS: Seen = { contents: { state: 'unreadable', why: 'broken', used: null, names: [], more: 0, hidden: true, system: null, mind: null }, room: {}, boots: false };

export interface Reply {
  value: object;
  bytes?: Buffer;
}

export class Helper {
  readonly #computer: Computer;
  readonly #doors: Doors;
  readonly #identify: Identify;
  /** Ciò che si è visto in ogni disco. Sta anche in /run: chi riparte non deve riaprirli tutti. */
  readonly #seen: Map<string, Known>;
  /** Le chiavette e le schede scollegate da qui e ancora infilate: per chi le usa non ci sono più, e non si riaprono. Quando tornano hanno un altro id. */
  readonly #released: Set<string>;
  readonly #glance: number;
  /** I dischi che a Mind non servono più ma sono rimasti collegati, per UUID, e quando si è provato l'ultima volta a scollegarli. */
  readonly #left = new Map<string, number>();
  #slices = new Map<string, { slice: Slice; disk: Found }>();
  /** Una cosa alla volta: guardare un disco, prepararlo, staccarlo. */
  #turn: Promise<unknown> = Promise.resolve();
  #looking = new Set<string>();
  /** Comincia dall'ora: anche dopo essersi riavviato, un numero già usato non torna. */
  #change: number;
  #lastJob = '';
  /** L'avanzamento di un lavoro che non risponde più: è inutile chiederlo a systemd ogni due secondi. */
  #checked = { at: 0, isAlive: true };

  constructor(computer: Computer, identify: Identify = identifier(computer), glance = GLANCE) {
    this.#computer = computer;
    this.#glance = glance;
    this.#doors = new Doors(computer);
    this.#identify = identify;
    this.#change = computer.now();
    this.#seen = new Map(this.#recall<[string, Known]>('visti.json'));
    this.#released = new Set(this.#recall<string>('staccati.json'));
  }

  start(): Promise<void> {
    return this.#doors.tidy();
  }

  /** Si può spegnere senza perdere nulla. */
  get isIdle(): boolean {
    return this.#doors.isIdle && this.#looking.size === 0;
  }

  async answer(ask: Ask): Promise<Reply> {
    switch (ask.op) {
      case 'list': return { value: await this.#list(ask) };
      case 'pulse': return { value: await this.#pulse() };
      case 'folder': {
        const part = await this.#part(ask.part);
        const folder = await this.#doors.through(part, (point) => listFolder(point, ask.path, ask.from));
        return { value: { ...folder, wall: hasWallDates(part.format) } };
      }
      case 'read': {
        const { chunk, bytes } = await this.#doors.through(await this.#part(ask.part), (point) => readPiece(point, ask.path, ask.offset, ask.length));
        return { value: chunk, bytes };
      }
      case 'eject': return this.#inTurn(ask, () => this.#eject(ask));
      case 'use': return this.#inTurn(ask, () => this.#use(ask));
      case 'copy': return this.#inTurn(ask, () => this.#copy(ask));
      case 'no_backup': return this.#inTurn(ask, () => this.#noBackup());
      case 'cleanup': return this.#inTurn(ask, () => this.#cleanup(ask));
      // Non tocca nessun disco, e chi vuole fermarsi ha fretta: non aspetta che si finisca di guardarne uno.
      case 'stop': return this.#noted(ask, () => this.#stop());
      case 'retry': return this.#inTurn(ask, () => this.#retry(ask));
      case 'dismiss': return this.#inTurn(ask, () => this.#dismiss());
    }
  }

  /** Ciò che cambia qualcosa, uno alla volta. */
  #inTurn(ask: Ask, work: () => Promise<void>): Promise<Reply> {
    const done = this.#turn.then(() => this.#noted(ask, work));
    this.#turn = done.catch(() => {});
    return done;
  }

  /** Con una riga nel registro del computer. */
  async #noted(ask: Ask, work: () => Promise<void>): Promise<Reply> {
    try {
      await work();
      this.#computer.say(`Fatto: ${JSON.stringify(ask)}`);
    } catch (error) {
      this.#computer.say(`Non fatto: ${JSON.stringify(ask)}: ${error instanceof Stop ? error.message : String(error)}`);
      throw error;
    } finally {
      this.#change++;
    }
    return { value: {} };
  }

  // ---------------------------------------------------------------- Che cosa c'è

  async #list(held: Held): Promise<Storage> {
    const found = await this.#survey();
    for (const disk of found.disks) {
      const { boots = false } = this.#seen.get(disk.id)?.seen ?? {};
      if (disk.uses.length) this.#seen.set(disk.id, { seen: { ...(await measure(this.#computer, disk)), boots }, serverId: this.#serverId, at: this.#computer.now(), took: 0, isOpen: false });
      else if (this.#isStale(disk)) this.#lookLater(disk);
    }
    this.#letGoLater();
    const job = await this.#job();
    const situation = this.#situation(found, held, job);
    const memory = situation.memory;
    return {
      disks: found.disks.map((disk) => toDisk(disk, situation)),
      archive: found.disks.find((disk) => disk.uses.includes('archive'))?.id ?? null,
      backup: this.#backup(found, memory.backup),
      previous: this.#previous(found, memory.previous, job),
      job,
      looking: this.#looking.size > 0,
      change: this.#change,
    };
  }

  async #pulse(): Promise<Pulse> {
    this.#letGoLater();
    return { job: await this.#job(), looking: this.#looking.size > 0, change: this.#change };
  }

  async #survey(): Promise<Survey> {
    const found = await survey(this.#computer);
    for (const id of this.#released) {
      const disk = found.disks.find((disk) => disk.id === id);
      // Una copia di sicurezza lo può ricollegare da sola: allora c'è di nuovo.
      if (disk && !stillMounted(this.#computer, disk).length) found.disks.splice(found.disks.indexOf(disk), 1);
      else this.#forget(id);
    }
    this.#slices = new Map(found.disks.flatMap((disk) => disk.slices.map((slice) => [slice.id, { slice, disk }] as const)));
    // Di un disco staccato ci si dimentica: quando torna può contenere altro.
    for (const id of this.#seen.keys()) if (!found.disks.some((disk) => disk.id === id)) this.#seen.delete(id);
    for (const disk of found.disks) this.#noteBoot(disk);
    const left = new Set(found.disks.map((disk) => disk.left));
    for (const uuid of this.#left.keys()) if (!left.has(uuid)) this.#left.delete(uuid);
    for (const uuid of left) if (uuid && !this.#left.has(uuid)) this.#left.set(uuid, -Infinity);
    return found;
  }

  /** Dal disco da cui il computer si accende dipende tutto il resto, anche se non risulta usato. */
  #noteBoot(disk: Found): void {
    if (this.#seen.get(disk.id)?.seen.boots && !disk.uses.includes('system')) disk.uses.push('system');
  }

  /** Riprova a scollegare i dischi che a Mind non servono più: di solito chi li teneva occupati intanto ha finito. */
  #letGoLater(): void {
    const now = this.#computer.now();
    for (const [uuid, at] of this.#left) {
      if (now - at < STALE || hasOrder(this.#computer)) continue;
      this.#left.set(uuid, now);
      this.#turn = this.#turn.then(async () => {
        if (hasOrder(this.#computer)) return;
        await disconnect(this.#computer, uuid);
        this.#change++;
      }).catch((error: unknown) => this.#computer.say(String(error)));
    }
  }

  #situation(found: Survey, held: Held, job: Job | null): Situation {
    const missing = NEEDED.find(([program]) => !this.#computer.has(program));
    const isRunning = hasOrder(this.#computer);
    return {
      survey: found,
      seen: new Map([...this.#seen].map(([id, { seen }]) => [id, seen])),
      memory: readMemory(this.#computer),
      held,
      awake: this.#computer.awake(),
      missing: missing ? { program: missing[0], package: missing[1] } : null,
      job: isRunning && job?.state !== 'failed' ? 'running' : isUnfinished(readProgress(this.#computer), job) ? 'unfinished' : 'none',
    };
  }

  // ---------------------------------------------------------------- Guardare

  get #serverId(): string {
    return readEnv(this.#computer)['NASS_SERVER_ID'] ?? '';
  }

  #isStale(disk: Found): boolean {
    const known = this.#seen.get(disk.id);
    // Se intanto Mind è passato ad altri file, ciò che era di un altro Mind adesso può essere suo.
    if (!known?.seen.contents || known.serverId !== this.#serverId) return true;
    const isOpen = known.isOpen || disk.slices.some((slice) => slice.desktop);
    // Il programma che mancava può averlo aggiunto intanto chi amministra, e un disco che non si è aperto poteva avere solo un momento difficile.
    const isHopeful = ['program', 'format', 'broken'].includes(known.seen.contents.why ?? '');
    // A uno che si sta rompendo servono minuti per ogni sguardo, e intanto gli altri aspettano: lo si riguarda tanto più di rado.
    return (isOpen || isHopeful) && this.#computer.now() - known.at > Math.max(STALE, 20 * known.took);
  }

  /** Aprire un disco può richiedere parecchi secondi: chi ha chiesto l'elenco non aspetta, e saprà che è cambiato qualcosa. */
  #lookLater(disk: Found): void {
    if (this.#looking.has(disk.id)) return;
    this.#looking.add(disk.id);
    this.#turn = this.#turn.then(() => this.#look(disk)).catch((error: unknown) => this.#computer.say(`${disk.device}: ${String(error)}`)).finally(() => {
      this.#looking.delete(disk.id);
      this.#change++;
    });
  }

  async #look(disk: Found): Promise<void> {
    const [start, serverId] = [this.#computer.awake(), this.#serverId];
    let timer: NodeJS.Timeout;
    const patience = new Promise<Seen>((resolve) => (timer = setTimeout(() => resolve(HOPELESS), this.#glance)));
    const seen = await Promise.race([look(this.#computer, this.#doors, disk, serverId, this.#identify), patience]).finally(() => clearTimeout(timer));
    this.#seen.set(disk.id, { seen, serverId, at: this.#computer.now(), took: (this.#computer.awake() - start) / 1000, isOpen: disk.slices.some((slice) => slice.desktop) });
    this.#noteBoot(disk);
    this.#note();
  }

  #recall<T>(name: string): T[] {
    try {
      return JSON.parse(readFileSync(this.#computer.at(join(PLACES.run, name)), 'utf8')) as T[];
    } catch {
      return [];
    }
  }

  #note(): void {
    mkdirSync(this.#computer.at(PLACES.run), { recursive: true, mode: 0o700 });
    const write = (name: string, value: unknown[]): void => writeFileSync(this.#computer.at(join(PLACES.run, name)), JSON.stringify(value), { mode: 0o600 });
    write('visti.json', [...this.#seen].filter(([, { seen }]) => seen.contents));
    write('staccati.json', [...this.#released]);
  }

  #forget(released: string): void {
    this.#released.delete(released);
    this.#note();
  }

  /** Una parte in cui si può guardare: solo di un disco che non serve già a qualcosa. Nell'archivio e nelle copie ci sono i file privati di tutti. */
  async #part(id: string): Promise<Slice> {
    if (!this.#slices.has(id)) await this.#survey();
    const found = this.#slices.get(id);
    if (!found || found.disk.uses.length) throw new Stop('gone');
    return found.slice;
  }

  // ---------------------------------------------------------------- I dischi di Mind

  /** Il disco delle copie, anche quando non è collegato. Se lo ha scelto install.sh non si sa altro che la sua cartella. */
  #backup({ disks }: Survey, chosen: ReturnType<typeof readMemory>['backup']): BackupDisk | null {
    const folder = readEnv(this.#computer)['NASS_COPIA'];
    if (!folder) return null;
    const ours = chosen?.folder === folder ? chosen : null;
    const disk = disks.find((disk) => disk.uses.includes('backup'));
    const now = this.#computer.now();
    if (disk && ours && now - (ours.last_seen_at ?? 0) > HOUR) remember(this.#computer, { backup: { ...ours, ...known(disk), last_seen_at: now } });
    return { ...(disk ? known(disk) : ours ? known(ours) : { name: null, kind: 'disk', size: 0 }), disk: disk?.id ?? null, elsewhere: !disk && this.#isElsewhere(folder), folder, last_seen_at: disk ? now : (ours?.last_seen_at ?? null), managed: ours?.managed ?? false };
  }

  /** La cartella è collegata, ma non sta su un disco di questo computer: è sulla rete, o in un volume che il sistema non racconta. */
  #isElsewhere(folder: string): boolean {
    const mount = this.#mountOf(folder);
    return mount !== null && mount.point !== '/';
  }

  #mountOf = (folder: string): Mount | null => covering(folder, parseMounts(textOf(this.#computer.at('/proc/self/mountinfo')) ?? ''));

  #previous({ disks }: Survey, left: ReturnType<typeof readMemory>['previous'], job: Job | null): Previous | null {
    if (!left) return null;
    const disk = disks.find((disk) => disk.uses.includes('previous'));
    const can = ((): Previous['can'] => {
      if (job && ['running', 'switching'].includes(job.state)) return { ok: false, code: 'busy', by: 'job' };
      // Manca qualche contenuto che non si riusciva a leggere: forse un giorno, da lì, qualcuno lo recupera.
      if (!left.complete) return { ok: false, code: 'unreadable_files' };
      // Il danno era tale che si è potuto collegarlo solo per leggere. Togliendo l'avviso si scollega, e poi si può preparare da capo.
      if (this.#mountOf(left.folder)?.isReadOnly) return { ok: false, code: 'read_only' };
      // Se il biglietto non si era riusciti a scriverlo, si scrive prima di eliminare.
      return ['spostato.json', 'nass.db'].some((name) => existsSync(this.#computer.at(join(left.folder, name)))) ? { ok: true } : { ok: false, code: 'gone' };
    })();
    return { ...known(disk ?? left), disk: disk?.id ?? null, bytes: left.bytes, moved_at: left.moved_at, can };
  }

  // ---------------------------------------------------------------- Il lavoro in corso

  async #job(): Promise<Job | null> {
    const progress = readProgress(this.#computer);
    if (!progress) return null;
    let { job } = progress;
    if (isActive(job) && this.#computer.now() - job.at > 15_000 && !(await this.#isWorking())) {
      // Si è fermato senza poterlo dire. Ciò che stava facendo si può riprendere.
      job = { ...job, state: 'failed', reason: { code: 'failed' }, left: null, can_stop: false, can_retry: canResume(progress) };
    }
    const now = `${job.id} ${job.state} ${job.step}`;
    if (now !== this.#lastJob) this.#change++;
    this.#lastJob = now;
    return job;
  }

  /** Il servizio che fa il lavoro è acceso, o sta per ripartire. */
  async #isWorking(): Promise<boolean> {
    if (this.#computer.now() - this.#checked.at > 10_000) {
      const { out } = await this.#computer.run('systemctl', ['is-active', WORKER]);
      this.#checked = { at: this.#computer.now(), isAlive: ['active', 'activating', 'reloading', 'deactivating'].includes(out.trim()) };
    }
    return this.#checked.isAlive;
  }

  /** Consegna un lavoro a chi li fa, e aspetta che lo prenda. */
  async #entrust(order: Order): Promise<void> {
    if (!placeOrder(this.#computer, order)) throw new Stop('busy', { by: 'job' });
    this.#checked = { at: this.#computer.now(), isAlive: true };
    await this.#computer.run('systemctl', ['reset-failed', WORKER]);
    const { code, err } = await this.#computer.run('systemctl', ['start', WORKER], { timeout: 90_000 });
    if (code !== 0) {
      dropOrder(this.#computer);
      throw new Error(`${WORKER} non parte: ${err.trim()}`);
    }
    for (let tries = 0; tries < 100 && hasOrder(this.#computer) && readProgress(this.#computer)?.order.id !== order.id; tries++) await new Promise((resolve) => setTimeout(resolve, 100));
  }

  /** Nessun altro sta copiando o aggiornando. Chi ha solo da consegnare un lavoro può farlo anche durante una copia: aspetterà che finisca. */
  #claim(isPatient = false): () => void {
    const turn = this.#computer.takeTurn();
    if (typeof turn === 'function') return turn;
    if (turn === 'copia' && isPatient) return () => {};
    throw new Stop('busy', { by: turn === 'copia' ? 'copy' : turn === 'dischi' ? 'job' : 'update' });
  }

  // ---------------------------------------------------------------- Ciò che si può chiedere

  async #find(id: string): Promise<{ found: Survey; disk: Found }> {
    const found = await this.#survey();
    const disk = found.disks.find((disk) => disk.id === id);
    if (!disk) throw new Stop('changed');
    return { found, disk };
  }

  async #eject({ disk: id }: Asks['eject']['ask']): Promise<void> {
    const { found, disk } = await this.#find(id);
    const verdict = choicesFor(disk, this.#situation(found, { files: 0, bytes: 0, others: 0 }, await this.#job())).eject;
    if (!verdict.ok) throw new Stop(verdict.code, verdict);
    const letGo = disk.uses.length ? this.#claim() : () => {};
    try {
      for (const { id } of disk.slices) await this.#doors.close(id);
      await closeDesktop(this.#computer, disk);
      for (const point of stillMounted(this.#computer, disk).reverse()) await unmount(this.#computer, point);
      if (stillMounted(this.#computer, disk).length || this.#computer.isInUse(disk.device)) throw new Stop('in_use');
      await this.#computer.run('sync', [disk.device], { timeout: 10 * 60_000 });
      if (!release(this.#computer, disk)) this.#released.add(id);
    } finally {
      letGo();
    }
    this.#seen.delete(id);
    this.#note();
  }

  async #use({ disk: id, mark, as, erase, lose_mind_data, held }: Asks['use']['ask']): Promise<void> {
    if (hasOrder(this.#computer)) throw new Stop('busy', { by: 'job' });
    this.#claim(true)();
    const { found, disk } = await this.#find(id);
    // Si guarda di nuovo, adesso: chi ha detto di sì deve averlo detto a ciò che c'è, e non a ciò che c'era.
    if (!disk.uses.length) await this.#look(disk);
    const seen = this.#seen.get(id)?.seen;
    if (markOf(disk, seen) !== mark) throw new Stop('changed');
    const can = choicesFor(disk, this.#situation(found, held, await this.#job()));
    const verdict = can[as];
    if (!verdict.ok) throw new Stop(verdict.code, verdict);
    const mustErase = 'erase' in verdict && verdict.erase;
    if (as === 'adopt' ? erase : mustErase && !erase) throw new Stop('changed');
    if (erase && !can.erase.ok) throw new Stop(can.erase.code, can.erase);
    const mind = seen?.contents?.mind ?? null;
    if (erase && mind && !lose_mind_data) throw new Stop('mind_data');

    const serverId = readEnv(this.#computer)['NASS_SERVER_ID'];
    if (!serverId) throw new Error(`In ${PLACES.env} manca NASS_SERVER_ID`);
    const common = { id: randomUUID(), kind: as, disk: { id, ...known(disk) }, folder: null, server_id: as === 'adopt' ? mind!.server_id : serverId, accept_losses: [] };
    let order: Order;
    if (erase) {
      const { device, diskseq, size } = disk;
      const probe = disk.kind !== 'internal' && this.#computer.has('f3probe');
      order = { ...common, erase: { boot: bootOf(this.#computer), device, diskseq, size, probe }, uuid: randomUUID(), format: 'ext4', point: null, path: [NAMES[as as 'archive' | 'backup']] };
    } else {
      const slice = as === 'adopt' ? disk.slices.find((slice) => slice.id === mind!.part)! : suited(disk, seen, as === 'archive' ? isForFiles : isForCopies)!.slice;
      order = { ...common, erase: null, uuid: slice.uuid!, format: slice.format!, point: slice.point, path: as === 'adopt' ? mind!.path : await this.#folderOn(slice, as, mind) };
    }
    for (const { id } of disk.slices) await this.#doors.close(id);
    await closeDesktop(this.#computer, disk);
    this.#seen.delete(id);
    await this.#entrust(order);
  }

  /** La cartella di Mind su un disco che non si cancella: quella di un'altra volta, se è la nostra, oppure un nome ancora libero. */
  async #folderOn(slice: Slice, as: 'archive' | 'backup', mind: NonNullable<Seen['contents']>['mind']): Promise<string[]> {
    if (mind?.ours && mind.part === slice.id && mind.what === (as === 'archive' ? 'arriving' : 'copy') && (as === 'backup' || mind.path.length) && (!mind.path.length || isPlain(`/${mind.path.join('/')}`))) return mind.path;
    const pick = (point: string): Promise<string | undefined> => freeName(point, as);
    const free = await (slice.point ? pick(this.#computer.at(slice.point)) : this.#doors.through(slice, pick));
    if (!free) throw new Stop('folder');
    return [free];
  }

  async #copy({ accept_removed }: Asks['copy']['ask']): Promise<void> {
    const folder = readEnv(this.#computer)['NASS_COPIA'];
    if (!folder) throw new Stop('gone');
    this.#claim()();
    if (hasOrder(this.#computer)) throw new Stop('busy', { by: 'job' });
    if (accept_removed) {
      const unit = ['--no-block', '--collect', '--unit=nass-copia-conferma', '--property=Nice=10', '--property=IOSchedulingClass=idle'];
      await must(this.#computer, 'systemd-run', [...unit, '/usr/local/bin/nass', 'copia', folder, '--conferma']);
    } else {
      await must(this.#computer, 'systemctl', ['start', '--no-block', 'nass-copia.service']);
    }
  }

  async #noBackup(): Promise<void> {
    if (hasOrder(this.#computer)) throw new Stop('busy', { by: 'job' });
    const letGo = this.#claim();
    try {
      const { backup } = readMemory(this.#computer);
      await must(this.#computer, 'systemctl', ['disable', '--now', 'nass-copia.timer']);
      writeEnv(this.#computer, { NASS_COPIA: '' });
      await attach(this.#computer, 'nass-copia', []);
      remember(this.#computer, { backup: null });
      // Se qualcuno lo sta usando resta collegato, e si vedrà nell'elenco.
      if (backup?.managed) await disconnect(this.#computer, backup.uuid).catch((error: unknown) => this.#computer.say(String(error)));
    } finally {
      letGo();
    }
  }

  async #cleanup({ forget }: Asks['cleanup']['ask']): Promise<void> {
    const { previous } = readMemory(this.#computer);
    if (!previous) throw new Stop('gone');
    if (hasOrder(this.#computer)) throw new Stop('busy', { by: 'job' });
    if (forget) {
      remember(this.#computer, { previous: null });
      // Se non si era riusciti a eliminarli, riprovarci adesso non ha più senso.
      if (readProgress(this.#computer)?.order.kind === 'cleanup') dropProgress(this.#computer);
      if (previous.managed && previous.uuid) await disconnect(this.#computer, previous.uuid).catch((error: unknown) => this.#computer.say(String(error)));
      return;
    }
    const job = await this.#job();
    const now = this.#previous(await this.#survey(), previous, job)!;
    if (!now.can.ok) throw new Stop(now.can.code, now.can);
    if (isUnfinished(readProgress(this.#computer), job)) throw new Stop('busy', { by: 'job' });
    this.#claim(true)();
    await this.#entrust({
      id: randomUUID(), kind: 'cleanup', disk: { id: now.disk, ...known(now) }, erase: null, uuid: previous.uuid ?? '', format: '', point: null, path: [], folder: previous.folder,
      server_id: readEnv(this.#computer)['NASS_SERVER_ID'] ?? '', accept_losses: [],
    });
  }

  async #stop(): Promise<void> {
    const job = await this.#job();
    if (!job || !isActive(job)) throw new Stop('gone');
    if (!job.can_stop) throw new Stop('busy', { by: 'job' });
    askToStop(this.#computer);
  }

  async #retry({ accept_losses }: Asks['retry']['ask']): Promise<void> {
    const job = await this.#job();
    const progress = readProgress(this.#computer);
    if (!job || !progress || isActive(job) || !job.can_retry) throw new Stop('gone');
    // Chi dice di sì lo dice ai file che ha letto.
    await this.#resume(job, progress, accept_losses ? progress.lost : progress.order.accept_losses);
  }

  /** Riprende da dov'era un lavoro che si è fermato. */
  async #resume(job: Job, progress: Progress, accept_losses: Order['accept_losses']): Promise<void> {
    this.#claim(true)();
    // Se chi lavorava è caduto, il suo ordine è ancora lì.
    dropOrder(this.#computer);
    const order = { ...progress.order, accept_losses };
    // È lo stesso lavoro di prima: finché chi lo fa non è partito, si vedrebbe ancora com'era finito male.
    const again: Job = { ...job, state: 'running', step: 'wait', reason: null, done: 0, total: 0, left: null, at: this.#computer.now(), resumed: false, can_stop: true, can_retry: false };
    writeProgress(this.#computer, { ...progress, order, job: again });
    try {
      await this.#entrust(order);
    } catch (error) {
      writeProgress(this.#computer, { ...progress, job });
      throw error;
    }
  }

  /** Di un lavoro finito non si parla più. Se era andato male, ciò che aveva già copiato si toglie, e il disco torna libero. Dopo il passaggio, invece, lo si finisce. */
  async #dismiss(): Promise<void> {
    const job = await this.#job();
    const progress = readProgress(this.#computer);
    if (!job || !progress) return;
    if (isActive(job)) throw new Stop('busy', { by: 'job' });
    const { order, has_switched } = progress;
    const folder = [order.point ?? pointFor(order.uuid), ...order.path].join('/');
    // Si era staccato subito dopo il passaggio, e adesso è tornato: i file ormai stanno lì, e resta solo da finire.
    const mount = this.#mountOf(folder);
    if (has_switched && job.reason?.code === 'unplugged' && readEnv(this.#computer)['NASS_DATA_DIR'] === folder && mount && mount.point !== '/' && !mount.isReadOnly) {
      return this.#resume(job, progress, order.accept_losses);
    }
    dropOrder(this.#computer);
    if (!isUnfinished(progress, job)) return dropProgress(this.#computer);
    this.#claim(true)();
    await this.#entrust({ ...order, id: randomUUID(), kind: 'discard', erase: null, folder });
  }
}

/** Sul disco è rimasto qualcosa a metà. `job`: com'è adesso, perché chi si è fermato di colpo non ha potuto scriverlo. */
const isUnfinished = (progress: Progress | null, job: Job | null): boolean => progress !== null && job !== null && !isActive(job) && job.state !== 'done' && progress.is_partial;

// ---------------------------------------------------------------- Le richieste

const text = (value: unknown): value is string => typeof value === 'string' && value.length <= 200;
const flag = (value: unknown): value is boolean => typeof value === 'boolean';
const whole = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const names = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 64 && value.every((name) => typeof name === 'string' && name.length <= 255);
const heldRule = { files: whole, bytes: whole, others: whole };

/** Che cosa contiene ogni richiesta. Chi chiede non è root e parla con tutta la rete: qui non si dà per buono nulla. */
const RULES: { [K in Op]: Record<string, (value: unknown) => boolean> } = {
  list: heldRule,
  pulse: {},
  folder: { part: text, path: names, from: (value) => value === undefined || whole(value) },
  read: { part: text, path: names, offset: whole, length: (value) => whole(value) && value > 0 && value <= CHUNK },
  eject: { disk: text },
  use: {
    disk: text, mark: text, as: (value) => ['archive', 'backup', 'adopt'].includes(value as string), erase: flag, lose_mind_data: flag,
    held: (value) => typeof value === 'object' && value !== null && Object.entries(heldRule).every(([key, isGood]) => isGood((value as Record<string, unknown>)[key])),
  },
  copy: { accept_removed: flag },
  no_backup: {},
  cleanup: { forget: flag },
  stop: {},
  retry: { accept_losses: flag },
  dismiss: {},
};

export function parseAsk(line: string): Ask {
  const ask = JSON.parse(line) as Record<string, unknown>;
  const rules = typeof ask === 'object' && ask !== null && Object.hasOwn(RULES, String(ask['op'])) ? RULES[ask['op'] as Op] : null;
  if (!rules || !Object.entries(rules).every(([key, isGood]) => isGood(ask[key]))) throw new Error('Non è una richiesta');
  // Solo ciò che si conosce: il resto non arriva nemmeno nel registro.
  return Object.fromEntries(['op', ...Object.keys(rules)].map((key) => [key, ask[key]])) as Ask;
}

/** Risponde a chi bussa: una riga chiede, una riga risponde, e poi si chiude. */
export function serve(helper: Pick<Helper, 'answer'>, computer: Pick<Computer, 'say'>): Server {
  const server = createServer((socket) => void reply(socket));
  server.maxConnections = 8;
  return server;

  async function reply(socket: Socket): Promise<void> {
    socket.on('error', () => {});
    try {
      const { value, bytes } = await helper.answer(parseAsk(await lineFrom(socket)));
      socket.write(`${JSON.stringify({ ok: true, ...value })}\n`);
      if (bytes) socket.write(bytes);
      socket.end();
    } catch (error) {
      if (!(error instanceof Stop)) computer.say(error instanceof Error ? (error.stack ?? error.message) : String(error));
      socket.end(`${JSON.stringify({ ok: false, ...(error instanceof Stop ? error.reason : { code: 'failed' }) })}\n`);
    }
  }
}

function lineFrom(socket: Socket): Promise<string> {
  return new Promise((resolve, reject) => {
    let line = '';
    const timer = setTimeout(() => reject(new Error('Chi ha bussato non ha chiesto nulla')), 10_000);
    const stop = (): void => {
      clearTimeout(timer);
      socket.off('data', onData);
    };
    const onData = (text: string): void => {
      line += text;
      const end = line.indexOf('\n');
      if (end < 0 && line.length <= LINE) return;
      stop();
      if (end < 0) reject(new Error('Una richiesta troppo lunga'));
      else resolve(line.slice(0, end));
    };
    socket.setEncoding('utf8').on('data', onData).once('close', () => {
      stop();
      reject(new Error('Chi ha bussato se n\'è andato'));
    });
  });
}

// ---------------------------------------------------------------- Il servizio

if (import.meta.main) {
  // La porta la apre systemd, che ne decide i permessi: 3 è il primo file che passa a un programma.
  if (process.env['LISTEN_FDS'] !== '1' || process.env['LISTEN_PID'] !== String(process.pid)) {
    process.stderr.write('Questo programma lo avvia systemd, con nass-dischi.socket.\n');
    process.exit(64);
  }
  // I programmi che si avviano non devono credere che quella porta sia loro.
  delete process.env['LISTEN_FDS'];
  delete process.env['LISTEN_PID'];
  process.umask(0o077);
  const computer = thisComputer();
  checkMounts(computer);
  const helper = new Helper(computer);
  await helper.start();
  const server = serve(helper, computer);
  let last = performance.now();
  let open = 0;
  server.on('connection', (socket) => {
    open++;
    socket.on('close', () => {
      open--;
      last = performance.now();
    });
  });
  setInterval(() => {
    if (!open && helper.isIdle && performance.now() - last > QUIET) server.close(() => process.exit());
  }, 5000);
  server.listen({ fd: 3 });
}
