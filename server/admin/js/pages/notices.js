import { api, unique } from '../api.js';
import { ask, attempt, problemLine, tell, toast } from '../dialogs.js';
import { h, swap } from '../dom.js';
import { choice, field, toggle } from '../forms.js';
import { counted, when } from '../format.js';
import { avatar, byName, empty, notice, remote, section } from '../parts.js';
import { names } from '../people.js';

/** @typedef {import('../parts.js').Page} Page */
/** @typedef {import('../people.js').User} User */
/** @typedef {{ id: string, sender_id: string | null, text: string, urgent: boolean, to_all: boolean, created_at: number, recipients: { user_id: string, read_at: number | null }[] }} Sent */
/** @typedef {{ state: 'off' | 'waiting' | 'ready' | 'refused' | 'unreachable', key_id: string | null, devices: number, reason: string | null }} Delivery */

const LONGEST = 500;

/** Avvisi: chi amministra scrive a tutti, o a chi sceglie, e l'avviso arriva sugli iPhone come notifica. */
export function notices(/** @type {Page} */ page) {
  const { context } = page;
  page.heading('Avvisi', { about: 'Arrivano sugli iPhone come notifica, e restano nell\'app tra gli avvisi di chi li riceve.' });
  const sent = remote(page, {
    topics: ['notices', 'users'], rows: 3,
    read: (signal) => api.get('/admin/notices', signal),
    draw: (/** @type {{ items: Sent[] }} */ { items }) => section('Inviati', 'Chi li ha letti si vede qui. Dopo tre mesi spariscono da soli.',
      items.length ? h('ul', { class: 'sent' }, items.map((item) => row(context, item, () => void sent.load()))) : empty('Non c\'è ancora nessun avviso.')),
  });
  const delivery = remote(page, {
    topics: ['me'], rows: 2,
    read: (signal) => api.get('/admin/push', signal),
    draw: (/** @type {Delivery} */ data) => section('Consegna immediata', 'Fa arrivare gli avvisi anche quando l\'app è chiusa.', ...delivered(data, () => void delivery.load())),
  });
  page.body.append(writing(page, () => void sent.load()), sent.element, delivery.element);
}

// ---------------------------------------------------------------- Scrivere

function writing(/** @type {Page} */ page, /** @type {() => void} */ onsent) {
  const { context } = page;
  const text = field({ name: 'notice', label: 'Testo', input: h('textarea', { rows: 4, maxlength: LONGEST }), check: (value) => (value.trim() ? '' : 'Scrivi il testo dell\'avviso.') });
  /** @type {Set<string>} */
  const chosen = new Set();
  const options = h('div', { class: 'people-options' });
  const people = h('fieldset', { class: 'field', hidden: true }, h('legend', {}, 'Persone'), options);
  const draw = () => {
    const active = context.users.filter((user) => user.active).sort(byName);
    for (const id of chosen) if (!active.some((user) => user.id === id)) chosen.delete(id);
    swap(options, active.map((user) => {
      const input = h('input', {
        type: 'checkbox', id: `c-avviso-${user.id}`, checked: chosen.has(user.id),
        onchange: () => {
          tell(problem, '');
          if (input.checked) chosen.add(user.id);
          else chosen.delete(user.id);
        },
      });
      return h('label', {}, input, h('span', {}, avatar(user), user.id === context.me.id ? `${user.display_name} (tu)` : user.display_name));
    }));
  };
  const to = choice({
    name: 'notice-to', legend: 'A chi', value: 'all',
    options: [{ value: 'all', label: 'A tutti', about: 'Anche a te.' }, { value: 'some', label: 'Solo ad alcune persone' }],
    onpick: (value) => {
      tell(problem, '');
      people.hidden = value === 'all';
    },
  });
  const urgent = toggle({ name: 'notice-urgent', label: 'Urgente', about: 'Si fa sentire anche mentre l\'iPhone è in una Full immersion, per esempio Non disturbare, se chi lo riceve non l\'ha vietato a Mind. Con la suoneria spenta non suona.' });
  const problem = problemLine();
  const send = h('button', { type: 'submit', class: 'primary' }, 'Invia avviso');
  draw();
  page.onrights(draw);
  page.guard(() => (text.value.trim() ? 1 : 0));

  /** Lo stesso avviso non parte due volte, se la prima risposta si perde per strada. */
  let key = unique();
  const form = h('form', {
    novalidate: true,
    onsubmit: async (/** @type {Event} */ event) => {
      event.preventDefault();
      if (!text.valid()) return void text.focus();
      const isForAll = to.value === 'all';
      if (!isForAll && !chosen.size) return void tell(problem, 'Scegli almeno una persona.');
      const receivers = context.users.filter((user) => chosen.has(user.id)).sort(byName);
      const body = { text: text.value, urgent: urgent.value, user_ids: isForAll ? null : [...chosen] };
      if (!(await attempt(send, problem, () => api.post('/admin/notices', body, { key })))) return;
      key = unique();
      text.value = '';
      urgent.input.checked = false;
      toast(`Avviso inviato a ${isForAll ? 'tutti' : names(receivers)}`);
      onsent();
    },
  }, text.element, to.element, people, urgent.element, problem, h('div', { class: 'actions' }, send));
  return section('Nuovo avviso', 'Lo leggi anche tu qui sotto, con chi lo ha letto.', form);
}

// ---------------------------------------------------------------- Inviati

function row(/** @type {import('../parts.js').Context} */ context, /** @type {Sent} */ item, /** @type {() => void} */ onchange) {
  const known = (/** @type {string} */ id) => context.users.filter((user) => user.id === id);
  const receivers = item.recipients.flatMap((one) => known(one.user_id)).sort(byName);
  const readers = item.recipients.filter((one) => one.read_at !== null).flatMap((one) => known(one.user_id)).sort(byName);
  const sender = item.sender_id === context.me.id ? null : item.sender_id === null ? 'da una persona eliminata' : `da ${known(item.sender_id)[0]?.display_name ?? 'una persona eliminata'}`;
  const facts = [when(item.created_at), item.to_all ? 'a tutti' : `a ${names(receivers)}`, sender, item.urgent && 'urgente'].filter(Boolean).join(', ');
  const read = !readers.length ? 'Nessuno lo ha ancora letto.' : readers.length === receivers.length ? (receivers.length === 1 ? 'Letto.' : 'Lo hanno letto tutti.') : `Letto da ${names(readers)}.`;
  return h('li', {}, h('div', { class: 'sent-body' }, h('p', { class: 'sent-text' }, item.text), h('p', { class: 'hint' }, `${facts[0]?.toUpperCase()}${facts.slice(1)}. ${read}`)),
    h('button', {
      type: 'button', class: 'quiet', 'aria-label': `Ritira l'avviso «${item.text.slice(0, 40)}»`,
      onclick: async () => {
        const done = await ask({
          title: 'Ritirare questo avviso?', confirm: 'Ritira', danger: true,
          body: [h('p', {}, 'Sparisce dagli avvisi di chi lo ha ricevuto. Chi ha già visto la notifica può averlo letto.')],
          run: () => api.delete(`/admin/notices/${item.id}`),
        });
        if (!done) return;
        toast('Avviso ritirato');
        onchange();
      },
    }, 'Ritira…'));
}

// ---------------------------------------------------------------- La chiave di Apple

/** Perché Apple non accetta la chiave, e che cosa fare. */
function refusal(/** @type {string | null} */ reason) {
  if (reason === 'ExpiredProviderToken') return 'L\'ora del server è sbagliata. Correggila, poi riapri questa pagina.';
  if (reason?.startsWith('BadEnvironmentKey')) return 'Questa chiave vale solo per una parte del servizio. Creane una con «Sandbox & Production».';
  if (reason === 'TopicDisallowed' || reason === 'BadTopic') return 'Questa chiave vale solo per altre app. Creane una con «Team Scoped (All Topics)».';
  return 'Controlla che il Key ID sia giusto, che la chiave non sia stata revocata, e che venga dallo stesso account che pubblica l\'app.';
}

/** @returns {import('../dom.js').Child[]} */
function delivered(/** @type {Delivery} */ { state, key_id, devices, reason }, /** @type {() => void} */ onchange) {
  if (state === 'off') {
    return [
      h('p', {}, 'Adesso gli avvisi arrivano quando l\'iPhone si collega al server: subito se Mind è aperta, altrimenti quando iOS la lascia lavorare, anche dopo qualche ora.'),
      h('p', {}, 'Perché arrivino sempre subito serve una chiave di Apple, che può creare solo chi pubblica l\'app su App Store:'),
      h('ol', { class: 'steps' },
        h('li', {}, 'Entra su ', h('code', {}, 'developer.apple.com/account'), ' con l\'account che pubblica l\'app. In “Certificates, Identifiers & Profiles” apri “Keys” e premi il +.'),
        h('li', {}, 'Scrivi un nome, spunta “Apple Push Notifications service (APNs)” e premi “Configure”: scegli “Sandbox & Production” e “Team Scoped (All Topics)”.'),
        h('li', {}, 'Conferma con “Continue” e “Register”, poi “Download”. Il file si scarica una volta sola: conservalo.'),
        h('li', {}, 'Sceglilo qui sotto.')),
      keyForm(onchange),
      h('p', { class: 'hint' }, 'Con la chiave il testo degli avvisi, e il nome dei file caricati per chi vuole saperlo, passano dal servizio di notifica di Apple, che li consegna agli iPhone.'),
    ];
  }
  const phones = counted(devices, 'iPhone collegato', 'iPhone collegati');
  const remove = h('button', {
    type: 'button', class: 'quiet',
    onclick: async () => {
      const done = await ask({
        title: 'Togliere la chiave di Apple?', confirm: 'Togli', danger: true,
        body: [h('p', {}, 'Gli avvisi continuano ad arrivare, ma solo quando l\'iPhone si collega al server. Per rimetterla serve il file della chiave.')],
        run: () => api.delete('/admin/push'),
      });
      if (done) onchange();
    },
  }, 'Togli la chiave…');
  const said = {
    waiting: () => h('p', {}, 'La chiave c\'è. Manca l\'iPhone: apri Mind, dalla versione 1.4, su un iPhone collegato a questo server, e qui si legge se Apple la accetta.'),
    ready: () => h('p', {}, h('strong', {}, 'Attiva.'), ` ${phones[0]?.toUpperCase()}${phones.slice(1)}: gli avvisi arrivano subito, anche con l'app chiusa.`),
    refused: () => notice('warn', h('h3', {}, 'Apple non accetta questa chiave'), h('p', {}, refusal(reason)), h('p', { class: 'hint' }, `La risposta di Apple: ${reason}. Intanto gli avvisi arrivano quando l'iPhone si collega al server.`)),
    unreachable: () => notice('warn', h('h3', {}, 'Il servizio di Apple non risponde'), h('p', {}, 'Controlla che il server sia collegato a Internet, poi riapri questa pagina. Gli avvisi restano comunque nell\'app di chi li riceve.')),
  }[state];
  return [said(), state === 'refused' && keyForm(onchange), h('p', { class: 'hint' }, 'Key ID ', h('code', {}, key_id)), h('div', { class: 'actions' }, remove)];
}

function keyForm(/** @type {() => void} */ onsaved) {
  const problem = problemLine();
  const id = field({
    name: 'push-id', label: 'Key ID', class: 'short', maxlength: 10, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', hint: 'Dieci lettere e cifre. Di solito è nel nome del file, e si scrive da solo.',
    check: (value) => (/^\s*[A-Z0-9]{10}\s*$/i.test(value) ? '' : 'Scrivi le dieci lettere e cifre che Apple chiama Key ID.'),
  });
  const file = field({
    name: 'push-file', label: 'File della chiave (.p8)', hint: 'Resta su questo server, e da qui non si può più rileggere.', check: () => (file.input.files?.length ? '' : 'Scegli il file della chiave.'),
    input: h('input', {
      type: 'file',
      onchange: () => {
        const found = /AuthKey_([A-Z0-9]{10})/.exec(file.input.files?.[0]?.name ?? '');
        if (found) id.value = found[1];
      },
    }),
  });
  const save = h('button', { type: 'submit', class: 'primary' }, 'Usa questa chiave');
  return h('form', {
    novalidate: true,
    onsubmit: async (/** @type {Event} */ event) => {
      event.preventDefault();
      const wrong = [file, id].filter((one) => !one.valid());
      if (wrong.length) return void wrong[0]?.focus();
      // Una chiave è lunga poche righe: qualunque altro file si lascia dov'è.
      const chosen = file.input.files[0];
      if (chosen.size > 5000) return void file.problem('Questo file non è una chiave di Apple: il suo nome finisce con .p8.');
      if (await attempt(save, problem, async () => api.put('/admin/push', { key_id: id.value.trim().toUpperCase(), key: await chosen.text() }))) onsaved();
    },
  }, file.element, id.element, problem, h('div', { class: 'actions' }, save));
}
