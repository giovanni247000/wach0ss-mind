import { ApiError, api } from '../api.js';
import { dialog, toast } from '../dialogs.js';
import { h } from '../dom.js';
import { field, form } from '../forms.js';
import { newPasswords, patiently, secret, waitLine } from './passwords.js';

// Cambiare la propria password. Prima quella di adesso, poi quella nuova: così anche chi le conserva per noi capisce quale è quale.

/** @returns {Promise<boolean>} vero se da adesso vale quella nuova */
export async function changePassword(/** @type {import('../parts.js').Context} */ { me }) {
  const life = new AbortController();
  const { signal } = life;
  const username = field({ name: 'username', label: 'Nome utente', value: me.username, readOnly: true, autocomplete: 'username' });
  const current = secret({ name: 'current_password', label: 'Password attuale', missing: 'Scrivi la password che usi adesso.', autofocus: true, signal });
  const next = newPasswords({ name: 'new_password', label: 'Nuova password', words: [me.username], signal });
  const fields = [current];
  const rest = h('div', { class: 'group', hidden: true }, ...next.elements);
  const line = waitLine();
  /** La password di un tentativo rimasto senza risposta: il server può averla già presa. @type {string | null} */
  let sent = null;

  /** Rende falso se `from` non è la password di adesso. */
  async function replace(/** @type {string} */ from) {
    const wanted = next.value();
    try {
      await api.post('/me/password', { current_password: from, new_password: wanted });
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.code === 'offline') sent = wanted;
      if (error instanceof ApiError && error.code === 'invalid_credentials') return false;
      throw error;
    }
  }

  const done = await dialog('Cambia password', (close) => {
    const element = form({
      fields, submit: 'Avanti', actions: [h('button', { type: 'button', onclick: () => close() }, 'Annulla')],
      send: async () => {
        if (rest.hidden) {
          rest.hidden = false;
          fields.push(...next.fields);
          element.querySelector('.primary').textContent = 'Salva';
          return next.fields[0].focus();
        }
        await patiently(line, async () => {
          // La sessione è ancora buona: si è solo sbagliato a scrivere, o l'altra volta era andata bene.
          if ((await replace(current.value)) || (sent !== null && (await replace(sent)))) return close(true);
          current.problem('La password attuale non è corretta.');
          current.focus();
        });
      },
    }, username.element, current.element, rest, h('p', { class: 'hint' }, 'Gli altri dispositivi collegati dovranno accedere di nuovo con la password nuova.'), line);
    return [element];
  }, { class: 'slim', stays: 'page' });
  life.abort();
  if (done) toast('Password cambiata. Gli altri dispositivi sono stati scollegati.');
  return done === true;
}
