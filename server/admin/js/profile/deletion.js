import { ApiError, api } from '../api.js';
import { ask, dialog, toast, toastError } from '../dialogs.js';
import { h, nodes } from '../dom.js';
import { choice, field, form } from '../forms.js';
import { counted } from '../format.js';
import { avatar, failure, link, notice, skeleton } from '../parts.js';
import { countMine, departureOf, isSameName, losses, sharedNote, summary, waiting } from './departure.js';
import { farewell } from './farewell.js';
import { patiently, secret, waitLine } from './passwords.js';

// Eliminare il proprio account, in due passi: che cosa succede e che cosa si sceglie, poi la password.

/** @typedef {import('./departure.js').AdminUser} AdminUser */
/** @typedef {import('./departure.js').Departure} Departure */
/** @typedef {import('../forms.js').Field} Field */

const DONE = 'Account eliminato';
const heading = (/** @type {string} */ text) => h('h3', { tabindex: -1, autofocus: true }, text);
const bullets = (/** @type {string[]} */ items) => items.map((item) => h('li', {}, item));
const actions = (/** @type {HTMLElement[]} */ ...buttons) => h('div', { class: 'actions' }, ...buttons);

export async function deleteAccount(/** @type {import('../parts.js').Context} */ context) {
  const { me, server, uploads } = context;
  const life = new AbortController();
  const { signal } = life;
  const place = h('div');
  let shut = () => {};
  const cancel = h('button', { type: 'button', onclick: () => shut() }, 'Annulla');
  let isWorking = false;
  let mayAdminister = me.role === 'admin';
  let departure = /** @type {Departure} */ ({ kind: 'simple' });
  /** Chi prende il mio posto, quando serve qualcuno. @type {Field | null} */
  let heir = null;

  const send = farewell(context, () => {
    context.prefs.forget();
    context.leave(DONE);
    // Svuotato il server si torna alla prima configurazione, che non ha un posto per i messaggi.
    if (departure.kind === 'only') toast(DONE);
  });

  const shared = choice({
    name: 'shared', legend: 'I contenuti condivisi con gli altri', value: 'transfer', options: [
      { value: 'transfer', label: 'Lasciali a chi amministra il server', about: 'Gli altri continuano a trovarli.' },
      { value: 'delete', label: 'Elimina anche quelli', about: `Playlist, appuntamenti e spese spariscono subito, per tutti. I file restano ${counted(server.trash_days, 'giorno', 'giorni')} nel cestino di chi amministra.` },
    ],
  });
  const lost = h('ul', { class: 'bullets' });
  const note = h('p', { class: 'hint', 'aria-live': 'polite' });
  const tell = (/** @type {import('./departure.js').Count | null} */ count) => {
    lost.replaceChildren(...bullets([...losses(count), ...waiting(uploads.active())]));
    note.textContent = sharedNote(count);
  };
  tell(null);
  void countMine(context, signal).then(tell);

  function show(/** @type {import('../dom.js').Child[]} */ ...children) {
    place.replaceChildren(...nodes(children));
    (place.querySelector('h3') ?? place.querySelector('button'))?.focus();
  }

  /** Chi resta, e che cosa comporta. `problem` dice perché lo si chiede di nuovo. */
  async function begin(problem = '') {
    if (mayAdminister) {
      place.replaceChildren(skeleton(4));
      try {
        departure = departureOf(me.id, (await api.get('/admin/users', signal)).items);
      } catch (error) {
        if (signal.aborted) return;
        // 403: intanto non amministro più, quindi qualcun altro sì.
        if (!(error instanceof ApiError && error.status === 403)) return show(failure(error, () => void begin(problem)), actions(cancel));
        departure = { kind: 'simple' };
      }
    }
    choose(problem);
  }

  /** Primo passo: che cosa sparisce, che cosa resta e a chi. */
  function choose(problem = '') {
    const warning = problem && notice('warn', h('p', { role: 'alert' }, problem));
    if (departure.kind === 'blocked') return show(warning, blocked(departure.people), actions(cancel));
    heir = departure.kind === 'heir' ? heirs(departure.people, heir?.value) : null;
    show(warning, form({ fields: heir ? [heir] : [], submit: 'Continua', actions: [cancel], send: async () => confirm() }, departure.kind === 'only' ? [
      heading('Si cancella tutto l\'archivio'),
      h('ul', { class: 'bullets' }, bullets(['File, versioni e cestino', 'Calendario', 'Musica e playlist', 'Classi e impostazioni', ...waiting(uploads.active())])),
      h('p', { class: 'hint' }, `Non c'è nessun'altra persona su ${server.name}: eliminando l'account si svuota il server, che torna da configurare. Restano solo le copie di sicurezza fatte su altri dischi e, se hai spostato i file di Mind, quelli rimasti nel posto di prima: eliminali da “Dischi” prima di continuare.`),
    ] : [
      heading('Spariscono subito, senza cestino'), lost,
      h('p', { class: 'hint' }, 'Nomi, appuntamenti e spese restano ancora per un paio di settimane nelle copie che il server fa ogni notte. Quelle fatte da chi lo gestisce possono conservare tutto più a lungo.'),
      shared.element, note, heir?.element,
    ]));
  }

  /** Secondo passo: la password e, se si svuota il server, il suo nome. */
  function confirm() {
    const isAlone = departure.kind === 'only';
    const next = departure.kind === 'heir' ? departure.people.find(({ id }) => id === heir?.value) : undefined;
    const name = field({
      name: 'server_name', label: 'Nome del server', autocomplete: 'off', spellcheck: 'false', hint: h('span', {}, 'Per confermare che vuoi cancellare tutto, scrivi ', h('strong', {}, server.name), '.'),
      check: (value) => (isSameName(value, server.name) ? '' : 'Non è il nome di questo server.'),
    });
    const password = secret({ name: 'password', label: 'La tua password', missing: 'Scrivi la tua password.', signal });
    const back = h('button', { type: 'button', onclick: () => choose() }, 'Indietro');
    const line = waitLine();
    const busy = (/** @type {boolean} */ on) => {
      isWorking = back.disabled = cancel.disabled = on;
    };
    const erase = async () => {
      busy(true);
      try {
        await send({ password: password.value, shared: shared.value, ...(next && { new_admin_id: next.id }), ...(isAlone && { erase_server: true }) });
      } catch (error) {
        if (await explained(error, password)) return;
        if (!place.isConnected) toastError(error);
        throw error;
      } finally {
        busy(false);
      }
    };
    const element = form({
      fields: isAlone ? [name, password] : [password], submit: 'Elimina il mio account', danger: true, actions: [back, cancel],
      send: async () => {
        const title = isAlone ? 'Cancellare tutto l\'archivio?' : 'Eliminare il tuo account?';
        if (await ask({ title, body: [h('p', {}, 'Non si può annullare.')], confirm: 'Elimina', danger: true, run: async () => {} })) await patiently(line, erase);
      },
    }, heading('Conferma'), h('p', {}, summary({ kind: departure.kind, username: me.username, server: server.name, shared: shared.value, heir: next?.display_name })), isAlone && name.element, password.element, line);
    show(element);
    (isAlone ? name : password).focus();
  }

  /** I rifiuti che hanno un posto loro. */
  async function explained(/** @type {unknown} */ error, /** @type {Field} */ password) {
    if (!(error instanceof ApiError)) return false;
    if (error.code === 'invalid_credentials') {
      password.problem('La password non è corretta.');
      password.focus();
      return true;
    }
    if (error.code !== 'last_admin' && !error.fields['new_admin_id']) return false;
    // Può succedere anche a chi prima non amministrava: intanto è rimasto solo lui.
    mayAdminister = true;
    await begin('Nel frattempo è cambiato chi può amministrare il server. Controlla di nuovo.');
    return true;
  }

  await dialog('Elimina account', (close) => {
    shut = close;
    void begin();
    return [place];
  }, { class: 'farewell', stays: 'page', leave: () => !isWorking });
  life.abort();
}

/** @param {AdminUser[]} people @param {string} [chosen] chi si era scelto, tornando indietro */
const heirs = (people, chosen) => choice({
  name: 'heir', legend: 'Chi amministrerà il server?', required: 'Scegli chi prenderà il tuo posto.', value: people.find(({ id }) => id === chosen)?.id ?? '',
  hint: 'Nessun altro lo amministra. La persona che scegli potrà gestire utenti, classi e permessi, e riceve ciò che lasci.',
  options: people.map((person) => ({ value: person.id, label: person.display_name, about: person.username })),
});

const blocked = (/** @type {AdminUser[]} */ people) => [
  heading('Prima elimina questi account'),
  h('ul', { class: 'rows' }, people.map((person) => h('li', {}, h('div', { class: 'row' }, avatar(person), h('span', { class: 'row-text' },
    h('span', { class: 'row-name' }, person.display_name), h('span', { class: 'hint' }, person.active ? 'Non ha ancora accettato l\'invito' : 'Account disattivato')))))),
  h('p', { class: 'hint' }, 'Nessuna di queste persone può amministrare il server al posto tuo: eliminale in ', link('#/utenti', 'Amministrazione › Utenti'), '. In alternativa fanne entrare una: chi è attivo e ha una password può prendere il tuo posto.'),
];
