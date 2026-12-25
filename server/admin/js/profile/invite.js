import { ApiError, api, session } from '../api.js';
import { ask, messageOf, toastError } from '../dialogs.js';
import { h } from '../dom.js';
import { field, form } from '../forms.js';
import { device, frame, stayToggle } from '../pages/enter.js';
import { skeleton } from '../parts.js';
import { newPasswords } from './passwords.js';

// Entrare con un invito: per chi è, e la password che si sceglie. Vale per la prima volta e per chi l'ha dimenticata.

/** @typedef {{ username: string, display_name: string, server_name: string, expires_at: number }} Invited */

/** Un codice, anche scritto con qualche spazio, è molto più corto. */
const LONGEST = 40;
/** Il codice dentro ciò che si è incollato: il collegamento, tutto il messaggio, o il codice soltanto. In un campo gli a capo spariscono, e al codice può essere rimasta attaccata la frase dopo. */
export function codeIn(/** @type {string} */ text) {
  const found = /(?:[?&#]c=|\/invito\/)([0-9a-z]{5}-?[0-9a-z]{5})/i.exec(text)?.[1];
  return found ?? text.trim();
}

const lookup = (/** @type {string} */ code) => /** @type {Promise<Invited>} */ (api.post('/auth/invite/lookup', { code }));

/**
 * Al posto dell'accesso. Con `code`, arrivato da un collegamento, si vede subito per chi è l'invito.
 * @param {{ name: string, code: string, onenter: () => void, onback: () => void, signal: AbortSignal }} options
 */
export function invitation({ name, code: given, onenter, onback, signal }) {
  document.title = `Il tuo invito · ${name}`;
  const place = h('div');
  const code = field({
    name: 'code', label: 'Codice d\'invito', value: given, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', class: 'code-input', placeholder: 'XXXXX-XXXXX',
    hint: 'Va bene anche tutto il messaggio.', check: (value) => (!value.trim() ? 'Scrivi il codice.' : value.length > LONGEST ? 'Qui non c\'è un invito. Copia di nuovo tutto il messaggio e riprova.' : ''),
    oninput: (value) => {
      const found = codeIn(value);
      if (found !== value.trim()) code.value = found;
    },
  });

  function write() {
    place.replaceChildren(h('h1', {}, 'Apri il tuo invito'), h('p', {}, 'Te lo manda chi gestisce il server. Incolla qui il codice che contiene.'), form({
      fields: [code], submit: 'Avanti', actions: [h('button', { type: 'button', onclick: onback }, 'Ho già una password')],
      send: async () => {
        try {
          choose(await lookup(code.value));
        } catch (error) {
          if (!(error instanceof ApiError) || error.code !== 'invalid_code') throw error;
          code.problem(error.message);
          code.focus();
        }
      },
    }, code.element));
    code.focus();
  }

  function choose(/** @type {Invited} */ { username, display_name, server_name }) {
    if (signal.aborted) return;
    const password = newPasswords({ name: 'password', label: 'Password', words: [display_name, username, server_name], signal });
    const stay = stayToggle();
    /** La risposta a un tentativo si è persa: può essere andato bene, e l'invito non vale una seconda volta. */
    let isLost = false;
    const accept = async () => {
      try {
        return await api.post('/auth/invite/accept', { code: code.value, password: password.value(), device: device() });
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        isLost ||= error.code === 'offline';
        if (!isLost || error.code !== 'invalid_code') throw error;
        return api.post('/auth/login', { username, password: password.value(), device: device() }).catch(() => {
          throw error;
        });
      }
    };
    place.replaceChildren(h('h1', {}, `Ciao ${display_name}`), h('p', {}, 'Hai un invito per ', h('strong', {}, server_name), '. Scegli la password con cui entrerai, anche da altri dispositivi.'), form({
      fields: password.fields, submit: 'Entra', actions: [h('button', { type: 'button', onclick: write }, 'Indietro')],
      send: async () => {
        const { token } = await accept();
        session.start(token, stay.value);
        onenter();
      },
    }, field({ name: 'username', label: 'Il tuo nome utente', value: username, readOnly: true, autocomplete: 'username' }).element, ...password.elements, stay.element));
    password.fields[0].focus();
  }

  return { element: frame(place), focus: async () => {
    if (!given) return write();
    place.replaceChildren(skeleton(3));
    try {
      choose(await lookup(given));
    } catch (error) {
      if (signal.aborted) return;
      write();
      code.problem(messageOf(error));
    }
  } };
}

/** Un invito aperto mentre si è già dentro: si dice per chi è, e si sceglie. Vero se si esce per usarlo. */
export async function mayUse(/** @type {import('../parts.js').Context} */ { me, server, signal }, /** @type {string} */ code) {
  let invited;
  try {
    invited = await lookup(code);
  } catch (error) {
    toastError(error);
    return false;
  }
  if (signal.aborted) return false;
  return ask({
    title: 'Usare questo invito?', confirm: 'Esci e usa l\'invito', run: async () => {},
    body: invited.username === me.username ? [h('p', {}, 'È per te: serve a scegliere una password nuova. Continuando esci, e rientri con quella.')]
      : [h('p', {}, 'È per ', h('strong', {}, invited.display_name), `, nome utente ${invited.username}.`), h('p', {}, `Questo browser è collegato a “${server.name}” con l'account di ${me.display_name}. Continuando esci da quell'account.`)],
  });
}
