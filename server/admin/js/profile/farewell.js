import { ApiError, api, session } from '../api.js';
import { device } from '../pages/enter.js';

/** @typedef {{ password: string, shared: 'transfer' | 'delete', new_admin_id?: string, erase_server?: boolean }} Farewell */

/**
 * La richiesta che elimina il proprio account, anche quando la risposta si perde. Da quando parte, una sessione che non vale più può voler dire che ha funzionato: finché non lo si sa
 * lo si tiene da parte, invece di tornare all'accesso come se fosse scaduta. Se ne accorgono per primi i segnali dal vivo, o un caricamento.
 * @param {import('../parts.js').Context} context
 * @param {() => void} ongone l'account non c'è più
 * @returns {(body: Farewell) => Promise<void>} lancia solo ciò che resta da dire a chi guarda, con la sessione ancora aperta
 */
export function farewell({ me, live, signal }, ongone) {
  const usual = session.onend;
  let password = '';
  let isSending = false;
  /** Un tentativo è rimasto senza risposta. */
  let inDoubt = false;
  /** Con quale messaggio è finita intanto la sessione. @type {string | null} */
  let ended = null;

  const calm = () => {
    [inDoubt, ended] = [false, null];
    session.onend = usual;
  };
  async function settle() {
    const message = ended ?? '';
    const isOver = inDoubt && (await isGone(me.username, password));
    calm();
    if (isOver) ongone();
    else usual(message);
  }
  // Ci si è ricollegati: la sessione vale, quindi l'account c'è ancora.
  live.on([], () => isSending || calm(), signal);

  return async (body) => {
    password = body.password;
    isSending = true;
    session.onend = (message) => {
      ended = message;
      if (!isSending) void settle();
    };
    try {
      await api.delete('/me', body);
      calm();
      ongone();
    } catch (error) {
      const isLost = error instanceof ApiError && error.code === 'offline';
      inDoubt ||= isLost;
      if (ended !== null) return await settle();
      if (!isLost) calm();
      throw error;
    } finally {
      isSending = false;
    }
  };
}

/** Una sessione sconosciuta: l'account non c'è più, o qualcuno ha solo scollegato questo browser? Si prova a entrare. */
async function isGone(/** @type {string} */ username, /** @type {string} */ password) {
  try {
    const { token } = await api.post('/auth/login', { username, password, device: device() });
    // C'è ancora: questa sessione serviva solo a saperlo.
    session.start(token);
    await api.post('/auth/logout');
  } catch (error) {
    if (error instanceof ApiError && ['invalid_credentials', 'setup_required'].includes(error.code)) return true;
  }
  session.end();
  return false;
}
