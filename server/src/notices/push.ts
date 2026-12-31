import type { Ctx } from '../core/context.ts';
import { jsonList } from '../core/db.ts';
import { Apns, type Build, type Message, type Outcome, type PushKey } from './apns.ts';

// Gli iPhone a cui si può scrivere attraverso Apple, e che cosa fare quando non ci si riesce (docs/API.md, 14.3).
// Un avviso è già nell'elenco di chi lo riceve: qui si può solo farlo arrivare prima, quindi niente di ciò che va storto deve fermare chi lo manda.

/** In un oggetto perché le prove li possano cambiare. */
export const TIMES = {
  /** Dopo quanto riprovare, se Apple o la rete non rispondono. */
  retries: [5_000, 30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000],
  /** Da quando un rifiuto si richiede: nel frattempo la chiave può essere stata messa a posto. */
  doubt: 60_000,
};
/** Quante app diverse si provano: chi si collega dice da sé qual è la sua. */
const MAX_BUILDS = 10;
/** Nessun iPhone ha questo indirizzo: Apple lo rifiuta, ma solo dopo aver guardato la chiave. */
const NOBODY = '0'.repeat(64);

interface Device extends Build {
  session_id: string;
  token: string;
}

export interface PushState {
  /** `off` nessuna chiave; `waiting` nessun iPhone si è ancora fatto conoscere; `ready` funziona; `refused` Apple non accetta la chiave; `unreachable` Apple non risponde. */
  state: 'off' | 'waiting' | 'ready' | 'refused' | 'unreachable';
  key_id: string | null;
  devices: number;
  /** Il motivo, con la parola di Apple o del sistema. */
  reason: string | null;
}

const nameOf = ({ team, topic, sandbox }: Build): string => `${team} ${topic} ${sandbox}`;
const build = (row: { team: string; topic: string; sandbox: number }): Build => ({ team: row.team, topic: row.topic, sandbox: row.sandbox === 1 });

export class Push {
  readonly #ctx: Ctx;
  readonly #apns: Apns;
  /** L'ultima risposta di Apple per ogni app: '' se accetta la chiave, altrimenti il motivo. Dopo un riavvio si richiede. */
  readonly #verdicts = new Map<string, { reason: string; at: number }>();
  readonly #timers = new Set<NodeJS.Timeout>();
  #silence = '';
  #isClosed = false;

  constructor(ctx: Ctx) {
    this.#ctx = ctx;
    this.#apns = new Apns(ctx.now, ctx.config.pushUrl);
  }

  get #key(): PushKey | null {
    return this.#ctx.settings.get('push_key');
  }

  /** Agli iPhone di queste persone. Non aspetta e non lancia errori. */
  deliver(users: string[], message: Message): void {
    if (!this.#key) return;
    try {
      const devices = this.#ctx.db.all<Omit<Device, 'sandbox'> & { sandbox: number }>(
        `SELECT d.session_id, d.token, d.team, d.topic, d.sandbox FROM push_devices d JOIN sessions s ON s.id = d.session_id JOIN users u ON u.id = s.user_id
         WHERE u.active = 1 AND s.user_id IN (SELECT value FROM json_each(?))`,
        jsonList(users),
      );
      for (const row of devices) void this.#send({ ...build(row), session_id: row.session_id, token: row.token }, message, 0);
    } catch (error) {
      this.#ctx.log.warn('Un avviso non è partito verso gli iPhone', error);
    }
  }

  async #send(device: Device, message: Message, attempt: number): Promise<void> {
    const { db, log } = this.#ctx;
    try {
      const key = this.#key;
      // Tra un tentativo e l'altro qualcuno può essere uscito dall'app, e l'avviso può essere stato ritirato.
      if (this.#isClosed || !key || (attempt && !this.#isStillDue(device, message))) return;
      const outcome = await this.#apns.send(key, device, device.token, message);
      if (this.#isClosed) return;
      this.#note(device, outcome);
      if (outcome.state === 'gone') db.run('DELETE FROM push_devices WHERE session_id = ? AND token = ?', device.session_id, device.token);
      else if (outcome.state === 'later') this.#again(device, message, attempt, outcome.reason);
      else if (outcome.state !== 'sent') log.warn(`Apple non ha accettato una notifica: ${outcome.reason}`);
    } catch (error) {
      if (!this.#isClosed) log.warn('Una notifica non è partita', error);
    }
  }

  #isStillDue({ session_id, token }: Device, { id }: Message): boolean {
    const { db } = this.#ctx;
    return Boolean(
      db.get('SELECT 1 FROM push_devices d JOIN sessions s ON s.id = d.session_id WHERE d.session_id = ? AND d.token = ?', session_id, token)
      && db.get('SELECT 1 FROM notices WHERE id = ?', id),
    );
  }

  #again(device: Device, message: Message, attempt: number, reason: string): void {
    const wait = TIMES.retries[attempt];
    if (wait === undefined || this.#ctx.now() + wait > message.expires_at) return void this.#ctx.log.warn(`Il servizio di notifica di Apple non risponde: ${reason}`);
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      void this.#send(device, message, attempt + 1);
    }, wait);
    timer.unref();
    this.#timers.add(timer);
  }

  /** Se la chiave smette di andare bene, o torna a farlo, i telefoni devono saperlo: finché non va si arrangiano da soli. */
  #note(app: Build, outcome: Outcome): void {
    if (outcome.state === 'failed') return;
    this.#silence = outcome.state === 'later' ? outcome.reason : '';
    if (outcome.state === 'later') return;
    const reason = outcome.state === 'refused' ? outcome.reason : '';
    const was = this.#verdicts.get(nameOf(app))?.reason ?? '';
    this.#verdicts.set(nameOf(app), { reason, at: this.#ctx.now() });
    if (Boolean(was) === Boolean(reason)) return;
    this.#ctx.bus.emit({ topics: ['me'], origin: null, users: this.owners() });
  }

  /** Chi ha un iPhone a cui si può scrivere. */
  owners(): string[] {
    return this.#ctx.db.all<{ id: string }>('SELECT DISTINCT s.user_id AS id FROM push_devices d JOIN sessions s ON s.id = d.session_id').map((row) => row.id);
  }

  /** Gli avvisi arrivano a questo dispositivo attraverso Apple. Se no, deve chiederli da sé. */
  reaches(sessionId: string): boolean {
    if (!this.#key) return false;
    const row = this.#ctx.db.get<{ team: string; topic: string; sandbox: number }>('SELECT team, topic, sandbox FROM push_devices WHERE session_id = ?', sessionId);
    return row !== undefined && !this.#verdicts.get(nameOf(build(row)))?.reason;
  }

  /** La chiave è cambiata: ciò che si sapeva dell'altra non conta più. */
  forget(): void {
    this.#verdicts.clear();
    this.#silence = '';
    this.#apns.close();
  }

  /** Com'è messa la chiave. Se non lo si sa ancora, si chiede ad Apple. */
  async state(): Promise<PushState> {
    const { db, now } = this.#ctx;
    const key = this.#key;
    const devices = db.get<{ n: number }>('SELECT count(*) AS n FROM push_devices d JOIN sessions s ON s.id = d.session_id')!.n;
    const say = (state: PushState['state'], reason: string | null = null): PushState => ({ state, key_id: key?.id ?? null, devices, reason });
    if (!key) return say('off');
    const builds = db.all<{ team: string; topic: string; sandbox: number }>('SELECT DISTINCT team, topic, sandbox FROM push_devices LIMIT ?', MAX_BUILDS).map(build);
    if (!builds.length) return say('waiting');
    await Promise.all(builds.map(async (app) => {
      const known = this.#verdicts.get(nameOf(app));
      if (known && (!known.reason || now() - known.at < TIMES.doubt)) return;
      this.#note(app, await this.#apns.send(key, app, NOBODY, { id: 'prova', title: 'Mind', body: '', urgent: false, thread: 'prova', link: '', expires_at: 0 }));
    }));
    const verdicts = builds.map((app) => this.#verdicts.get(nameOf(app))?.reason);
    if (verdicts.includes('')) return say('ready');
    const refusal = verdicts.find(Boolean);
    return refusal ? say('refused', refusal) : say('unreachable', this.#silence || null);
  }

  close(): void {
    this.#isClosed = true;
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers.clear();
    this.#apns.close();
  }
}
