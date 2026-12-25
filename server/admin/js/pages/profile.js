import { ApiError, api } from '../api.js';
import { toast } from '../dialogs.js';
import { h } from '../dom.js';
import { field, form, newPassword } from '../forms.js';
import { shortCode } from '../format.js';
import { codeText, section } from '../parts.js';

/** @typedef {import('../parts.js').Page} Page */

/** La propria password. Sbagliare quella attuale non fa uscire. */
function passwordForm() {
  const current = field({ name: 'current_password', label: 'Password attuale', type: 'password', autocomplete: 'current-password', maxlength: 200, check: (value) => (value ? '' : 'Scrivi la password che usi adesso.') });
  const next = newPassword({ name: 'new_password', label: 'Nuova password', hint: 'Almeno 8 caratteri. Una frase che ricordi va benissimo.' });
  const fields = [current, ...next.fields];
  const element = form({
    fields, submit: 'Cambia password',
    send: async () => {
      try {
        await api.post('/me/password', { current_password: current.value, new_password: next.value() });
      } catch (error) {
        if (!(error instanceof ApiError) || error.code !== 'invalid_credentials') throw error;
        throw new ApiError(422, 'validation', error.message, { fields: { current_password: 'Non è la password attuale.' } });
      }
      for (const item of fields) item.value = '';
      toast('Password cambiata. Gli altri dispositivi dovranno accedere di nuovo.');
    },
  }, current.element, ...next.elements);
  return section('Password', 'Dopo il cambio l\'accesso resta aperto solo qui.', element);
}

/** Il profilo di chi amministra. */
export function profile(/** @type {Page} */ page) {
  const { me } = page.context;
  page.heading('Il tuo profilo');
  page.body.append(
    section('Chi sei', null, h('p', {}, `${me.display_name}, nome utente ${me.username}.`), h('p', {}, h('a', { href: `#/utenti/${me.id}` }, 'Cambia nome, colore e ruolo'))),
    passwordForm());
}

/** L'unica pagina di chi non amministra. */
export function member(/** @type {Page} */ page) {
  const { me, server } = page.context;
  const addresses = [...server.addresses.local, ...(server.addresses.remote ? [server.addresses.remote] : [])];
  page.heading(`Ciao ${me.display_name}`);
  page.body.append(
    section('Mind si usa dall\'app', 'Da qui si amministra il server. File, calendario e musica sono nell\'app Wach0ss - Mind per iPhone.',
      h('ol', { class: 'steps' },
        h('li', {}, 'Installa Wach0ss - Mind dall\'App Store.'),
        h('li', {}, 'Tocca “Collega il mio server” e scrivi uno di questi indirizzi:', h('ul', {}, addresses.map((address) => h('li', {}, address)))),
        h('li', {}, 'L\'app mostra un codice di sicurezza. Continua solo se è questo:', codeText(shortCode(server.fingerprint))),
        h('li', {}, `Accedi con il nome utente ${me.username} e la tua password.`))),
    passwordForm());
}
