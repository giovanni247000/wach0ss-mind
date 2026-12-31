import { createPrivateKey, sign } from 'node:crypto';
import { connect, constants, type ClientHttp2Session, type ClientHttp2Stream } from 'node:http2';
import { codeOf } from '../core/errors.ts';

// Il servizio di Apple che fa arrivare una notifica a un iPhone anche quando l'app è chiusa (docs/API.md, 14.3).
// Qui c'è solo la spedizione: a chi, che cosa e quando riprovare lo decide push.ts.

const ADDRESS = { production: 'https://api.push.apple.com', sandbox: 'https://api.sandbox.push.apple.com' };
/** Apple accetta una firma per un'ora, e non ne vuole più di una ogni venti minuti. */
const SIGNATURE_LIFE = 40 * 60_000;
const PATIENCE = 20_000;
/** Una connessione che non serve da così tanto si chiude: a casa le notifiche sono poche. */
const IDLE = 10 * 60_000;

/** La chiave che Apple dà a chi pubblica l'app. */
export interface PushKey {
  id: string;
  /** Il testo del file .p8. È un segreto: non esce mai dal server. */
  pem: string;
}

/** Un'app, firmata da qualcuno: solo la sua chiave può scriverle. */
export interface Build {
  team: string;
  /** Il bundle id. */
  topic: string;
  /** Installata da Xcode e non dall'App Store: per quelle Apple ha un servizio a parte. */
  sandbox: boolean;
}

export interface Message {
  /** Due notifiche con lo stesso id diventano una sola. */
  id: string;
  title: string;
  body: string;
  /** Si fa sentire anche durante una Full immersion, se chi la riceve lo permette all'app. */
  urgent: boolean;
  /** iOS raggruppa quelle con lo stesso filo. */
  thread: string;
  /** Che cosa apre: `nass://…`. */
  link: string;
  /** Da quando non serve più consegnarla. */
  expires_at: number;
}

export type Outcome =
  | { state: 'sent' }
  /** Quell'indirizzo non vale più: l'app è stata tolta, o ne ha un altro. */
  | { state: 'gone' }
  /** Apple non accetta la chiave per quell'app. */
  | { state: 'refused'; reason: string }
  /** Adesso no: si può riprovare. */
  | { state: 'later'; reason: string }
  /** Riprovare non serve. */
  | { state: 'failed'; reason: string };

const GONE = ['BadDeviceToken', 'DeviceTokenNotForTopic', 'Unregistered', 'ExpiredToken'];
const REFUSED = ['TopicDisallowed', 'BadTopic', 'MissingTopic'];

interface Answer {
  /** 0 = nessuna risposta. */
  status: number;
  reason: string;
}

export class Apns {
  readonly #address: typeof ADDRESS;
  readonly #now: () => number;
  readonly #sessions = new Map<string, ClientHttp2Session>();
  readonly #signatures = new Map<string, { text: string; at: number }>();

  /** `address`: un altro indirizzo al posto di quelli di Apple, per le prove. */
  constructor(now: () => number, address: string | null) {
    this.#now = now;
    this.#address = address === null ? ADDRESS : { production: address, sandbox: address };
  }

  /** Non lancia mai errori: dice com'è andata. */
  async send(key: PushKey, build: Build, token: string, message: Message): Promise<Outcome> {
    let answer = await this.#post(key, build, token, message);
    if (answer.reason === 'ExpiredProviderToken') {
      // Dopo la firma l'ora del server è stata corretta: se ne fa un'altra, una volta sola.
      this.#signatures.clear();
      answer = await this.#post(key, build, token, message);
    }
    const { status, reason } = answer;
    if (status === 200) return { state: 'sent' };
    if (status === 410 || GONE.includes(reason)) return { state: 'gone' };
    if (status === 403 || REFUSED.includes(reason)) return { state: 'refused', reason };
    return { state: status === 0 || status === 429 || status >= 500 ? 'later' : 'failed', reason: reason || String(status) };
  }

  close(): void {
    for (const session of this.#sessions.values()) session.destroy();
    this.#sessions.clear();
  }

  #post(key: PushKey, build: Build, token: string, { id, title, body, urgent, thread, link, expires_at }: Message): Promise<Answer> {
    const aps = { alert: { title, body }, sound: 'default', 'interruption-level': urgent ? 'time-sensitive' : 'active', 'thread-id': thread };
    return new Promise((resolve) => {
      let stream: ClientHttp2Stream;
      try {
        stream = this.#session(build.sandbox ? this.#address.sandbox : this.#address.production).request({
          ':method': 'POST', ':path': `/3/device/${token}`, authorization: `bearer ${this.#signature(key, build.team)}`, 'content-type': 'application/json',
          'apns-topic': build.topic, 'apns-push-type': 'alert', 'apns-priority': '10', 'apns-collapse-id': id, 'apns-expiration': String(Math.floor(expires_at / 1000)),
        });
      } catch (error) {
        return resolve({ status: 0, reason: codeOf(error) });
      }
      let [status, text, problem] = [0, '', ''];
      stream.setEncoding('utf8');
      stream.setTimeout(PATIENCE, () => stream.close(constants.NGHTTP2_CANCEL));
      stream.on('response', (headers) => (status = Number(headers[':status'])));
      stream.on('data', (piece: string) => (text += piece));
      stream.on('error', (error) => (problem = codeOf(error)));
      // Arriva sempre, anche dopo un errore.
      stream.on('close', () => resolve({ status, reason: status ? reasonIn(text) : problem }));
      stream.end(JSON.stringify({ aps, link }));
    });
  }

  #session(address: string): ClientHttp2Session {
    const known = this.#sessions.get(address);
    if (known && !known.closed && !known.destroyed) return known;
    const session = connect(address);
    const forget = (): void => {
      if (this.#sessions.get(address) === session) this.#sessions.delete(address);
    };
    session.on('error', forget);
    session.on('goaway', forget);
    session.on('close', forget);
    session.setTimeout(IDLE, () => session.close());
    // Non deve tenere acceso un server che si sta spegnendo.
    session.unref();
    this.#sessions.set(address, session);
    return session;
  }

  /** La firma con cui Apple riconosce la chiave (JWT, ES256). */
  #signature(key: PushKey, team: string): string {
    const owner = `${key.id} ${team}`;
    const now = this.#now();
    const known = this.#signatures.get(owner);
    if (known && Math.abs(now - known.at) < SIGNATURE_LIFE) return known.text;
    const part = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url');
    const claims = `${part({ alg: 'ES256', kid: key.id })}.${part({ iss: team, iat: Math.floor(now / 1000) })}`;
    const text = `${claims}.${sign('sha256', Buffer.from(claims), { key: createPrivateKey(key.pem), dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
    this.#signatures.set(owner, { text, at: now });
    return text;
  }
}

function reasonIn(text: string): string {
  try {
    return String((JSON.parse(text) as { reason?: unknown }).reason ?? '');
  } catch {
    return '';
  }
}

/** Il testo di un file .p8: una chiave privata a curva ellittica P-256, come quelle di Apple. */
export function isPushKey(pem: string): boolean {
  try {
    const key = createPrivateKey(pem);
    return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1';
  } catch {
    return false;
  }
}
