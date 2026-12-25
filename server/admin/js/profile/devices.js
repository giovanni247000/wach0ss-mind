import { ApiError, api } from '../api.js';
import { textButton } from '../controls.js';
import { ask, dialog, messageOf } from '../dialogs.js';
import { h } from '../dom.js';
import { when } from '../format.js';
import { icon } from '../icons.js';
import { remote, section } from '../parts.js';
import { on } from '../people.js';
import { addressOf } from './about.js';

// I dispositivi con cui si è entrati, e come collegarne un altro.

/** @typedef {{ id: string, device_name: string, platform: string, created_at: number, last_used_at: number, last_ip: string | null, current: boolean }} Device */

/** Chi entra dal browser senza mai uscire ne lascia uno per volta: di un elenco lungo servono i primi, che sono gli ultimi usati. */
const FEW = 4;

const isPhone = (/** @type {Device} */ { platform, device_name }) => platform === 'ios' || /iPhone|Android/.test(device_name);
/** Una riga di notizie, che su uno schermo stretto vanno a capo una per una. */
const facts = (/** @type {Device} */ { created_at }, /** @type {(string | null)[]} */ ...first) =>
  h('span', { class: 'hint device-facts' }, [...first, `Collegato ${on(when(created_at))}`].map((fact) => fact && h('span', {}, fact)));

/** @param {import('../parts.js').Page} page */
export function devices(page) {
  const { context, signal } = page;
  /** Quelli scollegati da qui: una risposta partita prima non deve farli ricomparire. @type {Set<string>} */
  const gone = new Set();
  let isWhole = false;

  const add = textButton({ icon: 'plus', label: 'Collega un altro dispositivo', onclick: async () => {
    await pair(context);
    // Che è entrato qualcuno il server non lo segnala.
    if (!signal.aborted) void list.load(true);
  } });
  const all = h('button', { type: 'button', class: 'quiet devices-all', onclick: () => {
    isWhole = true;
    list.redraw();
    others()[FEW]?.focus();
  } });

  const others = () => /** @type {HTMLElement[]} */ ([...list.element.querySelectorAll('.row button')]);
  const row = (/** @type {Device} */ device) => h('li', {}, h('div', { class: 'row' }, icon(isPhone(device) ? 'mobile' : 'laptop'), ...(device.current
    ? [h('span', { class: 'row-text' }, h('span', { class: 'row-name' }, 'Questo browser'), facts(device, device.device_name))]
    : [h('span', { class: 'row-text' }, h('span', { class: 'row-name' }, device.device_name), facts(device, `Ultimo uso: ${when(device.last_used_at)}`, device.last_ip)),
      h('button', { type: 'button', 'aria-label': `Scollega ${device.device_name}`, onclick: (/** @type {Event} */ event) => void unlink(device, others().indexOf(/** @type {HTMLElement} */ (event.currentTarget))) }, 'Scollega')])));

  const list = remote(page, {
    topics: ['me'], rows: 2, read: (stop) => api.get('/me/sessions', stop),
    draw: ({ items }) => {
      const known = /** @type {Device[]} */ (items).filter(({ id }) => !gone.has(id));
      const rest = known.filter(({ current }) => !current);
      const shown = isWhole ? rest : rest.slice(0, FEW);
      all.textContent = `Mostra tutti (${rest.length})`;
      return [
        h('ul', { class: 'rows' }, known.filter(({ current }) => current).map(row)),
        h('h3', {}, 'Altri dispositivi'),
        rest.length ? h('ul', { class: 'rows' }, shown.map(row)) : h('p', { class: 'hint' }, 'Nessun altro dispositivo'),
        shown.length < rest.length && all,
        rest.length > 0 && h('p', { class: 'hint' }, 'Se non ne riconosci uno scollegalo e cambia la password.'),
      ];
    },
  });

  async function unlink(/** @type {Device} */ { id, device_name: name }, /** @type {number} */ at) {
    const done = await ask({
      title: `Scollegare ${name}?`, confirm: 'Scollega',
      body: [h('p', {}, 'Per usare Mind da lì servirà di nuovo la password. Sul server non si cancella nulla.')],
      run: async () => {
        gone.add(id);
        list.redraw();
        try {
          await api.delete(`/me/sessions/${id}`);
        } catch (error) {
          if (error instanceof ApiError && error.status === 404) return; // già fatto
          gone.delete(id);
          list.redraw();
          throw error;
        }
      },
    });
    // La riga non c'è più: si passa alla seguente.
    if (done) (others()[Math.min(at, others().length - 1)] ?? add).focus();
  }

  list.element.className = 'devices';
  document.addEventListener('visibilitychange', () => document.hidden || void list.load(true), { signal });
  return { element: section('Dispositivi', 'Quelli da cui sei entrato con il tuo account.', list.element, add), reload: () => void list.load(true) };
}

/** Il codice per un altro telefono: contiene solo l'indirizzo del server. */
async function pair(/** @type {import('../parts.js').Context} */ { me, server }) {
  const life = new AbortController();
  const picture = h('div', { class: 'qr' });
  void api.image('/server/qr', life.signal).then(
    (blob) => {
      const src = URL.createObjectURL(blob);
      picture.append(h('img', { src, alt: `Codice QR per collegare un altro dispositivo a ${server.name}`, width: 220, height: 220, onload: () => URL.revokeObjectURL(src) }));
    },
    (error) => life.signal.aborted || picture.append(h('p', { class: 'problem', role: 'alert' }, messageOf(error))),
  );
  await dialog('Collega un dispositivo', (close) => [
    // Senza un posto da cui cominciare, su uno schermo piccolo si aprirebbe già scorsa fino a «Fine».
    h('p', { tabindex: -1, autofocus: true }, 'Scansiona da un altro telefono, poi accedi con il tuo nome utente.'),
    h('div', { class: 'connect' }, picture, h('div', {},
      h('ol', { class: 'steps' }, h('li', {}, 'Installa Wach0ss - Mind sull\'altro telefono'), h('li', {}, 'Tocca “Collega il mio server”, poi “Scansiona il codice QR”'), h('li', {}, 'Accedi con ', h('strong', {}, me.username), ' e la tua password')),
      h('p', { class: 'hint' }, 'Il codice contiene solo l\'indirizzo del server: senza la password non si entra.'),
      !server.addresses.remote && h('p', { class: 'hint' }, 'Mentre lo colleghi, l\'altro telefono dev\'essere nella stessa rete del server.'))),
    h('p', {}, 'Da un altro computer basta il browser: apri ', h('strong', {}, addressOf(server)), ' e accedi.'),
    h('div', { class: 'actions' }, h('button', { type: 'button', class: 'primary', onclick: () => close() }, 'Fine')),
  ], { class: 'pairing', stays: 'page' });
  life.abort();
}
