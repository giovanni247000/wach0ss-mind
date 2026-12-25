import { api } from '../api.js';
import { ask, toast } from '../dialogs.js';
import { h } from '../dom.js';
import { field, saveBar, toggle } from '../forms.js';
import { counted } from '../format.js';
import { remote, section } from '../parts.js';

/** @typedef {{ server_name: string, remote_address: string | null, trash_days: number, allow_unclassified: boolean }} Settings */

/** Come lo vuole il server: "https://nome[:porta]". Chi scrive solo il nome non deve sapere il resto. */
export function cleanAddress(/** @type {string} */ text) {
  const address = text.trim().replace(/\/+$/, '');
  return address && !/^[a-z]+:\/\//i.test(address) ? `https://${address}` : address;
}
export function addressProblem(/** @type {string} */ text) {
  const address = cleanAddress(text);
  if (!address) return '';
  if (/^http:/i.test(address)) return 'Deve cominciare con https://: l\'app non manda nulla in chiaro.';
  return /^https:\/\/[^/?#@\\\s]+$/i.test(address) && URL.canParse(address) ? '' : 'Scrivi solo il nome e, se serve, la porta: per esempio https://casa.esempio.it:8443';
}

/** Impostazioni del server. */
export function settings(/** @type {import('../parts.js').Page} */ page) {
  page.heading('Impostazioni');
  /** @type {ReturnType<typeof editing> | null} */
  let editor = null;
  const view = remote(page, {
    topics: ['me'], rows: 6,
    read: (signal) => api.get('/admin/settings', signal),
    draw: (/** @type {Settings} */ saved) => {
      if (editor?.bar.count) return undefined; // chi sta modificando non deve perdere ciò che ha scritto
      editor = editing(page, saved, view);
      return editor.elements;
    },
  });
  page.body.append(view.element);
}

function editing(/** @type {import('../parts.js').Page} */ page, /** @type {Settings} */ saved, /** @type {{ load: () => Promise<void>, redraw: () => void }} */ view) {
  const update = () => bar.update();
  const name = field({ name: 'server_name', label: 'Nome', hint: 'Si legge nell\'app, negli inviti e in cima a questa pagina.', maxlength: 60, value: saved.server_name, autocomplete: 'off', check: (value) => (value.trim() ? '' : 'Scrivi un nome.'), oninput: update });
  const address = field({
    name: 'remote_address', label: 'Indirizzo da fuori casa', type: 'url', inputmode: 'url', maxlength: 300, value: saved.remote_address ?? '', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false',
    hint: 'Facoltativo. In casa l\'app usa l\'indirizzo locale, fuori prova questo. Se non scrivi la porta vale la 443.', check: addressProblem, oninput: update,
  });
  const days = field({
    name: 'trash_days', label: 'Giorni nel cestino', inputmode: 'numeric', class: 'short', maxlength: 3, value: String(saved.trash_days), autocomplete: 'off',
    hint: 'Da 1 a 365. Poi i file spariscono da soli, per sempre.', check: (value) => (/^\s*\d+\s*$/.test(value) && Number(value) >= 1 && Number(value) <= 365 ? '' : 'Scrivi un numero da 1 a 365.'), oninput: update,
  });
  const unclassified = toggle({
    name: 'allow_unclassified', label: 'Accetta file senza classe dall\'app File', value: saved.allow_unclassified, onpick: update,
    about: 'L\'app File dell\'iPhone non può chiedere una classe. Se accetti, ciò che si copia lì resta privato finché non ne riceve una: lo vede chi l\'ha messo, e può aprirlo chi amministra il server. Altrimenti si può copiare solo nelle cartelle che ne hanno già una.',
  });

  /** Solo ciò che è cambiato. */
  function patch() {
    /** @type {Partial<Settings>} */
    const changes = {};
    if (name.value.trim() !== saved.server_name) changes.server_name = name.value.trim();
    if ((cleanAddress(address.value) || null) !== saved.remote_address) changes.remote_address = cleanAddress(address.value) || null;
    if (days.value.trim() !== String(saved.trash_days)) changes.trash_days = Number(days.value);
    if (unclassified.value !== saved.allow_unclassified) changes.allow_unclassified = unclassified.value;
    return changes;
  }
  const bar = saveBar({
    page, fields: () => [name, address, days], undo: view.redraw, reload: view.load, changes: () => Object.keys(patch()).length,
    save: async () => {
      const changes = patch();
      // Dalla risposta solo ciò che si è mandato: il resto può averlo cambiato un altro, e fino alla rilettura sembrerebbe una modifica fatta qui, da mandare indietro.
      const send = async () => {
        const now = await api.patch('/admin/settings', changes);
        Object.assign(saved, Object.fromEntries(Object.keys(changes).map((name) => [name, now[name]])));
      };
      if (changes.trash_days !== undefined && changes.trash_days < saved.trash_days) {
        // Accorciare i giorni elimina file: si dice prima.
        const sure = await ask({
          title: `Tenere i file nel cestino per ${counted(changes.trash_days, 'giorno', 'giorni')}?`, confirm: 'Salva', danger: true,
          body: [h('p', {}, `Quelli che ci sono da più tempo spariscono per sempre alla prossima pulizia. Prima restavano ${counted(saved.trash_days, 'giorno', 'giorni')}.`)], run: send,
        });
        if (!sure) return false;
      } else await send();
      toast('Impostazioni salvate');
      void page.context.refresh();
      return true;
    },
  });

  const way = (/** @type {string} */ title, /** @type {string} */ example, /** @type {import('../dom.js').Child[]} */ ...text) => h('li', {}, h('h3', {}, title), h('p', {}, ...text), h('p', { class: 'hint' }, 'Per esempio ', h('code', {}, example)));
  const elements = [
    section('Server', null, name.element),
    section('Accesso da fuori casa', 'Senza, il server si raggiunge solo dalla rete di casa.', address.element,
      h('p', {}, 'Ci sono tre strade:'),
      h('ol', { class: 'ways' },
        way('Tailscale, consigliata', 'https://nas.la-tua-rete.ts.net:8443', 'Una rete privata tra i tuoi dispositivi: sul router non si apre nulla e il server resta invisibile a tutti gli altri. Installa Tailscale sul server, sugli iPhone e sui computer che useranno Mind da fuori, invita nella rete le altre persone, poi scrivi qui sopra il nome del server.'),
        way('Nome pubblico e porta aperta', 'https://casa.esempio.it:8443', 'Serve un nome che porti a casa tua, anche dinamico, e sul router la porta 8443 inoltrata al server. Chiunque su Internet può provare ad accedere: scegliete password lunghe e tieni Mind aggiornato.'),
        way('Proxy inverso', 'https://nass.esempio.it', 'Se hai già Caddy, nginx o Traefik con il suo certificato, avvia Mind con ', h('code', {}, 'NASS_HTTP_PORT'), ' e inoltra lì le richieste. Il proxy deve aggiungere ', h('code', {}, 'X-Forwarded-For'), ', altrimenti chi sbaglia troppe volte la password blocca l\'accesso a tutti.')),
      h('p', { class: 'hint' }, 'Nelle prime due l\'app riconosce il server dal suo codice di sicurezza: non serve comprare né rinnovare un certificato.')),
    section('Cestino', null, days.element),
    section('App File', null, unclassified.element),
    bar.element,
  ];
  return { bar, elements };
}
