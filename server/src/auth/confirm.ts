import { signedIn } from '../admin/users.ts';
import type { Ctx } from '../core/context.ts';
import { ApiError } from '../core/errors.ts';
import type { Req } from '../core/router.ts';
import { verifyPassword } from './passwords.ts';
import { network, RateLimit } from './ratelimit.ts';

const PER_PERSON = 5;
const PER_NETWORK = 30;

/** Conta ogni tentativo prima di verificarlo, per persona e rete e per sola rete. Le rotte normali di una sessione aperta non passano di qui. */
class Brake {
  #person: RateLimit;
  #network: RateLimit;

  constructor(now: () => number) {
    this.#person = new RateLimit(PER_PERSON, now);
    this.#network = new RateLimit(PER_NETWORK, now);
  }

  /**
   * `who` è il nome utente, o null per i codici, che non dicono di chi sono. `verify` dice se il tentativo è riuscito;
   * se si interrompe (troppe password insieme da calcolare) non è stato un tentativo.
   */
  async attempt(ip: string, who: string | null, verify: () => boolean | Promise<boolean>): Promise<boolean> {
    const net = network(ip);
    const person = `${who ?? ''}|${net}`;
    this.#network.take(net);
    let passed: boolean | null = null;
    try {
      this.#person.take(person);
      try {
        passed = await verify();
      } finally {
        // Chi entra dimentica i propri errori. Con un codice giusto no: chi ne ha uno potrebbe usarlo per continuare a provarne altri.
        if (passed && who !== null) this.#person.reset(person);
        else if (passed !== false) this.#person.giveBack(person);
      }
    } finally {
      if (passed !== false) this.#network.giveBack(net);
    }
    return passed;
  }
}

const brakes = new WeakMap<Ctx, Brake>();
/** Uno solo per server: chi sbaglia la password in un posto non ne deve avere altri in cui provare. */
export function brakeOf(ctx: Ctx): Brake {
  const brake = brakes.get(ctx) ?? new Brake(ctx.now);
  brakes.set(ctx, brake);
  return brake;
}

export const wrongPassword = (): ApiError => new ApiError('invalid_credentials', 'La password attuale non è corretta.');

/** Verifica la password di chi ha già una sessione. Restituisce l'hash controllato: chi scrive si accerta che intanto non sia cambiato. */
export async function confirm(ctx: Ctx, req: Req, password: string): Promise<string> {
  const stored = signedIn(ctx, req).password_hash;
  if (!(await brakeOf(ctx).attempt(req.ip, req.user.username, () => verifyPassword(password, stored)))) throw wrongPassword();
  return stored!;
}
