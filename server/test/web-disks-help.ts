import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { hashPassword } from '../src/auth/passwords.ts';
import { takeHand } from '../src/storage/hands.ts';
import { Helper, serve } from '../src/storage/helper.ts';
import { TIMES } from '../src/storage/import.ts';
import { work, type Tools } from '../src/storage/job.ts';
import type { Client, Nass } from './help.ts';
import { fakeComputer, type FakeComputer } from './storage-help.ts';
import { dialog, page, pause, press, read, type Element } from './web-dom.ts';
import { network, openWeb, text } from './web-real.ts';

// La pagina «Dischi» nel browser finto. Di solito contro il server e l'aiutante veri, che lavorano su un computer finto; per i casi che lì non si possono
// provocare le risposte si inventano (`pretend`).

const { document } = page;
export const PASSWORD = 'una password lunga';
export const T7 = { kernel: 'sda', size: 1_000_204_886_016, vendor: 'Samsung', model: 'PSSD T7', serial: 'S6WXNS0T14F2A' };
export const STICK = { kernel: 'sdb', size: 61_530_439_680, rm: true, vendor: 'SanDisk', model: 'Ultra', serial: 'S1' };

export interface Studio {
  computer: FakeComputer;
  /** Amministra, con `PASSWORD`. */
  anna: Client;
  /** Il passo a cui un lavoro si ferma ad aspettare, finché non si cambia idea o qualcuno non lo ferma: così lo si guarda con calma. */
  hold: string | null;
}

export async function studio(t: TestContext, identify: ConstructorParameters<typeof Helper>[1] = async () => null): Promise<Studio> {
  const folder = mkdtempSync(join(tmpdir(), 'nass-porta-'));
  process.env['NASS_DISCHI'] = join(folder, 'porta');
  // Se la prova si ferma a metà, il lavoro che si tratteneva deve poter finire: prima di spegnere tutto si aspetta lui.
  t.after(() => void (bench.hold = null));
  const computer = await fakeComputer(t);
  // Così il server si accorge da solo dei dischi che si attaccano, e avvisa la pagina.
  process.env['NASS_TEST_ROOT'] = computer.root;
  const bench: Studio = { computer, anna: computer.nass.user('anna', { role: 'admin' }), hold: null };
  const takeSlowly: Tools['takeHand'] = async (...args) => {
    const hand = await takeHand(...args);
    let isStopped = false;
    return {
      async ask(step, ...rest) {
        while (bench.hold === step && !isStopped) await pause(5);
        return hand.ask(step, ...rest);
      },
      stop() {
        isStopped = true;
        hand.stop();
      },
    };
  };
  computer.worker = () => work(computer, { takeHand: takeSlowly, every: 50, notice: 0 });
  Object.assign(TIMES, { warmUp: 0, check: 0, pauses: [20, 20, 40] });
  const helper = new Helper(computer, identify);
  await helper.start();
  const door = serve(helper, computer);
  await new Promise<void>((resolve) => door.listen(process.env['NASS_DISCHI'], resolve));
  t.after(() => {
    delete process.env['NASS_TEST_ROOT'];
    door.close();
    rmSync(folder, { recursive: true, force: true });
  });
  computer.nass.ctx.db.run('UPDATE users SET password_hash = ? WHERE id = ?', await hashPassword(PASSWORD), bench.anna.id);
  return bench;
}

/** Apre la pagina. Dopo uno spostamento il server riparte su un'altra porta: nella realtà l'indirizzo resta lo stesso, e qui la si segue. */
export async function openDisks(t: TestContext, { computer, anna }: Studio, hash = '#/dischi'): Promise<void> {
  await openWeb(t, computer.nass, anna, hash);
  hasten();
  network.intercept = (_method, path, options) => fetch(`${computer.nass.base}/api/v1${path}`, options);
}

let isHasty = false;
/** La pagina chiede a che punto si è, e riprova a collegarsi, con qualche secondo di calma: qui passa in un attimo. */
function hasten(): void {
  if (isHasty) return;
  isHasty = true;
  const slow = globalThis.setTimeout;
  globalThis.setTimeout = ((work: () => void, ms = 0, ...args: []) => slow(work, [700, 1000, 2000, 5000].includes(ms) ? 40 : ms, ...args)) as typeof setTimeout;
}

/** Aspetta più a lungo di `until`: qui lavorano dei programmi veri. */
export async function later<T>(what: string, check: () => T | null | undefined | false): Promise<T> {
  for (const end = performance.now() + 20_000; ; await pause(5)) {
    const found = check();
    if (found) return found;
    if (performance.now() > end) throw new Error(`non è mai successo: ${what}\n--- pagina ---\n${text()}`);
  }
}
/** Aspetta che si legga una frase, dovunque. */
export const reads = (what: string): Promise<boolean> => later(`"${what}"`, () => plain(text()).includes(what)) as Promise<boolean>;

/** Un testo senza ciò che serve solo ad andare a capo bene. */
export const plain = (words: string): string => words.replaceAll('\u2060', '');
/** Ciò che dice la finestra aperta. */
export const said = (): string => plain(read(dialog() ?? undefined));
export const closed = (): Promise<boolean> => later('la finestra si chiude', () => !dialog()) as Promise<boolean>;
export const cards = (): string[] => document.querySelectorAll('.disk-card').map((one) => one.querySelector('h2')!.textContent);
export function card(title: string): Element {
  const found = document.querySelectorAll('.disk-card').find((one) => one.querySelector('h2')!.textContent === title);
  if (!found) throw new Error(`non c'è la scheda di ${title}\n${text()}`);
  return found;
}
/** Una parte della pagina, dal suo titolo. */
export function part(title: string): Element {
  const found = document.querySelectorAll('.section').find((one) => one.querySelector('h2')?.textContent === title);
  if (!found) throw new Error(`non c'è «${title}»\n${text()}`);
  return found;
}
/** Apre un menu e rende le sue voci; `entry` è quella da scegliere. */
export function menu(label: string, entry?: string): string[] {
  press(label);
  const popup = document.querySelectorAll('.popup').at(-1)!;
  const entries = popup.querySelectorAll('button, a').map((one) => plain(read(one)).trim());
  if (entry) press(entry, popup);
  else popup.hidePopover();
  return entries;
}
/** Tocca una casella: come nel browser, quando arriva il clic è già cambiata. */
export function tick(box: Element, more: Record<string, unknown> = {}): void {
  box.checked = !box.checked;
  box.fire('click', more);
}

// ---------------------------------------------------------------- Risposte inventate

const YES = { ok: true };
export const no = (code: string, more: object = {}): object => ({ ok: false, code, ...more });
const BLANK = { state: 'blank', why: null, used: null, names: [], more: 0, hidden: false, system: null, mind: null };
/** Un disco nuovo, salvo ciò che si dice. `contents` si aggiunge a un contenuto vuoto. */
export function disk({ contents = {}, can = {}, ...more }: Record<string, any> = {}): any {
  const known = { id: 'd1', key: 'k1', name: 'Samsung PSSD T7', kind: 'disk', size: 1e12, about: 'Disco USB da 1 TB', serial: null, uses: [], parts: [], mark: 'm1', ...more };
  return {
    title: known.name ?? known.about, ...known, contents: contents && { ...BLANK, ...contents },
    can: { look: no('nothing'), eject: YES, erase: YES, archive: { ok: true, erase: true, room: 98e10 }, backup: { ok: true, erase: true, room: 98e10 }, adopt: no('nothing'), ...can },
  };
}
/** La scheda del sistema, con i file di Mind. */
export const CARD = disk({
  id: 'sd', key: 'sd', name: null, kind: 'card', size: 64e9, title: 'Scheda SD da 64 GB', about: 'Scheda SD da 64 GB', uses: ['system', 'archive'], contents: null,
  parts: [{ id: 'sd-2', label: null, format: 'ext4', size: 63e9, used: 12e9, free: 51e9, readable: false }],
  can: { eject: no('system'), erase: no('system'), archive: no('archive_here'), backup: no('archive_here') },
});
/** Tutto ciò che risponde il server, con questi dischi oltre alla scheda. */
export const answer = (disks: any[] = [], more: Record<string, any> = {}): any => ({
  available: true, disks: [CARD, ...disks], archive: 'sd', backup: null, previous: null, job: null, import: null, looking: false, change: 1, held: { files: 9120, bytes: 12e9 }, read_only: false, error_at: null, copy: null,
  last_backup_at: null, nightly_backup: false, ...more,
});
export const lacking = (reason: string, more: object = {}): any => ({ available: false, reason, held: { files: 9120, bytes: 12e9 }, read_only: false, error_at: null, copy: null, last_backup_at: null, nightly_backup: false, ...more });
export const known = ({ title, about, name, kind, size, id }: any, more: object = {}): any => ({ title, about, name, kind, size, disk: id, folder: 'copia-mind', last_seen_at: Date.now(), managed: true, ...more });
export const job = ({ disk: on = disk(), ...more }: Record<string, any> = {}): any => ({
  id: 'j1', kind: 'archive', disk: { ...known(on), id: on.id }, state: 'running', step: 'copy', reason: null, done: 7.2e9, total: 12e9, left: 540, started_at: Date.now() - 600_000, at: Date.now(), resumed: false,
  can_stop: true, can_retry: false, ...more,
});

/** Al posto del server: ciò che risponde sui dischi, finché non lo si cambia. */
export class Stage {
  answer: any;
  stats = { disk: { total: 63e9, free: 51e9 }, trash: { count: 0, bytes: 0 } };
  /** Che cosa rispondere a una richiesta precisa, una volta sola: `'POST /admin/disks/d1/use'`. */
  readonly next = new Map<string, () => Response>();
  readonly #nass: Nass;
  readonly #person: Client;

  constructor(nass: Nass, person: Client, first: any) {
    this.answer = first;
    this.#nass = nass;
    this.#person = person;
    network.intercept = (method, path) => {
      const planned = this.next.get(`${method} ${path}`);
      if (planned) {
        this.next.delete(`${method} ${path}`);
        return planned();
      }
      if (path === '/admin/stats') return Response.json(this.stats);
      if (path === '/admin/disks/pulse') {
        const { available, reason, job: work = null, looking, change, copy, import: copying = null } = this.answer;
        return Response.json(available ? { available, job: work, looking, change, copy, import: copying } : { available, reason, copy });
      }
      return path.startsWith('/admin/disks') ? Response.json(this.answer) : undefined;
    };
  }

  /** Cambia la risposta, e lo fa sapere alla pagina come fa il server. */
  async show(next: any): Promise<void> {
    this.answer = next;
    this.#nass.ctx.bus.emit({ topics: ['disks'], origin: null, users: [this.#person.id] });
    // La pagina aspetta un momento, per non rileggere due volte se le novità sono due.
    await pause(260);
  }

  refuse(request: string, code: string, details: object = {}, status = 409): void {
    this.next.set(request, () => Response.json({ error: { code, message: 'Il messaggio del server', details } }, { status }));
  }
}
/** Apre la pagina con delle risposte inventate. */
export async function pretend(t: TestContext, nass: Nass, person: Client, first: any, hash = '#/dischi'): Promise<Stage> {
  await openWeb(t, nass, person, '#/profilo');
  hasten();
  const stage = new Stage(nass, person, first);
  page.location.hash = hash;
  await pause();
  await later(hash, () => document.querySelector('h1')?.visible && !document.querySelector('.skeleton') && page.location.hash === hash);
  return stage;
}
