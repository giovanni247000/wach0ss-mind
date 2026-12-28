import { ApiError, api, session } from '../api.js';
import { STARTERS, emoji } from '../classes.js';
import { h, swap } from '../dom.js';
import { choice, field, form, newPassword, toggle } from '../forms.js';
import { shortCode } from '../format.js';
import { codeText, notice, qr } from '../parts.js';
import { proposeUsername, usernameProblem } from '../people.js';
import { secret } from '../profile/passwords.js';

// Prima di entrare: l'accesso e la prima configurazione.

/** Con che nome questa scheda compare tra i dispositivi collegati. */
export function device(/** @type {string} */ agent = navigator.userAgent) {
  const browser = [['Edg/', 'Edge'], ['OPR/', 'Opera'], ['Firefox/', 'Firefox'], ['Chrome/', 'Chrome'], ['Safari/', 'Safari']].find(([mark]) => agent.includes(mark))?.[1] ?? 'Browser';
  const system = [['iPhone', 'iPhone'], ['iPad', 'iPad'], ['Android', 'Android'], ['Windows', 'Windows'], ['Mac OS X', 'Mac'], ['CrOS', 'ChromeOS'], ['Linux', 'Linux']].find(([mark]) => agent.includes(mark))?.[1];
  return { name: system ? `${browser} su ${system}` : browser, platform: 'web', app_version: null };
}

export const frame = (/** @type {import('../dom.js').Child[]} */ ...children) => h('main', { class: 'gate' }, h('img', { src: '/icon.png', alt: '', width: 56, height: 56 }), ...children);

/** Se ricordarsi di chi entra. Spento: un computer spesso è di più persone. */
export const stayToggle = () => toggle({ name: 'stay', label: 'Resta collegato su questo computer', about: 'Conviene se lo usi solo tu. Altrimenti l\'accesso finisce quando chiudi la scheda.' });

/**
 * L'accesso.
 * @param {{ name: string, message: string, onenter: () => void, oninvite: () => void, signal: AbortSignal }} options `message` dice perché ci si ritrova qui
 */
export function login({ name, message, onenter, oninvite, signal }) {
  document.title = `Accedi · ${name}`;
  const username = field({ name: 'username', label: 'Nome utente', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', maxlength: 64, check: (value) => (value.trim() ? '' : 'Scrivi il tuo nome utente.') });
  const password = secret({ name: 'password', label: 'Password', missing: 'Scrivi la password.', signal });
  const stay = stayToggle();
  return { focus: username.focus, element: frame(
    h('h1', {}, name),
    message && notice('info', h('p', { role: 'status' }, message)),
    form({
      fields: [username, password], submit: 'Accedi', actions: [h('button', { type: 'button', onclick: oninvite }, 'Ho un codice d\'invito')],
      send: async () => {
        const { token } = await api.post('/auth/login', { username: username.value.trim().toLowerCase(), password: password.value, device: device() });
        session.start(token, stay.value);
        onenter();
      },
    }, username.element, password.element, stay.element),
    h('details', {}, h('summary', {}, 'Non riesco a entrare'),
      h('p', {}, 'La prima volta serve un invito di chi gestisce il server: lo apri qui con “Ho un codice d\'invito”, o nell\'app Wach0ss - Mind sull\'iPhone, e scegli la tua password.'),
      h('p', {}, 'Se hai dimenticato la password chiedi un nuovo invito: ne scegli una nuova e ritrovi tutto com\'era. Un invito dura 7 giorni e si usa una volta sola.'),
      h('p', {}, 'Se il server lo gestisci tu, scrivi nel suo terminale: ', h('code', {}, 'nass invito nome-utente'))),
  ) };
}

/**
 * La prima configurazione, in tre passi. Finisce dicendo da dove si comincia: da qui, e volendo dall'iPhone.
 * @param {{ onenter: () => void, onlate: (message: string) => void, signal: AbortSignal }} options `onlate` se nel frattempo l'ha fatta qualcun altro
 */
export function setup({ onenter, onlate, signal }) {
  document.title = 'Prima configurazione · Wach0ss - Mind';
  let proposed = '';
  const code = field({
    name: 'setup_code', label: 'Codice di configurazione', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', maxlength: 40, class: 'code-input', placeholder: 'XXXX-XXXX',
    hint: h('span', {}, 'È scritto nel terminale dove hai avviato Mind. Per averne uno nuovo: ', h('code', {}, 'nass codice')), check: (value) => (value.trim() ? '' : 'Scrivi il codice.'),
  });
  const server = field({ name: 'server_name', label: 'Nome del server', hint: 'Lo vedrà chi inviti. Si può cambiare.', value: 'Casa', maxlength: 60, autocomplete: 'off', check: (value) => (value.trim() ? '' : 'Scrivi un nome.') });
  const name = field({
    name: 'display_name', label: 'Il tuo nome', autocomplete: 'name', maxlength: 60, check: (value) => (value.trim() ? '' : 'Scrivi come ti chiami.'),
    oninput: (value) => {
      if (username.value !== proposed) return;
      username.value = proposed = proposeUsername(value);
      username.problem('');
    },
  });
  const username = field({ name: 'username', label: 'Nome utente', hint: 'Serve per accedere.', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', maxlength: 32, check: usernameProblem });
  const password = newPassword({ name: 'password', label: 'Password', hint: 'Almeno 8 caratteri. Una frase che ricordi va benissimo.' });
  const starters = choice({
    name: 'starter_classes', legend: 'Classi di partenza', value: 'yes',
    options: [
      { value: 'yes', label: 'Comincia con classi già pronte', about: 'Si rinominano, si cambiano e si eliminano quando vuoi.' },
      { value: 'no', label: 'Le creo io da zero', about: 'Finché non ce n\'è almeno una non si può caricare nulla.' },
    ],
    onpick: (value) => {
      samples.hidden = value !== 'yes';
    },
  });
  const sample = (/** @type {string} */ area, /** @type {string} */ title) => h('div', {}, h('h2', {}, title), h('ul', { class: 'bullets' }, STARTERS.filter((klass) => klass.area === area).map((klass) =>
    h('li', {}, `${emoji(klass.icon)} ${klass.name}`, klass.scope !== 'shared' && h('span', { class: 'hint' }, klass.scope === 'busy' ? ', gli altri vedono solo “Occupato”' : ', ognuno vede soltanto i propri')))),
    // Quanto si spende non è affare di tutti.
    area === 'expenses' && h('p', { class: 'hint' }, 'Le vedi solo tu, finché non scegli chi altro.'));
  const samples = h('div', { class: 'pair' }, sample('files', 'Per i file'), sample('calendar', 'Per il calendario'), sample('expenses', 'Per le spese'));

  const place = h('div');
  const element = frame(place);
  /** @type {{ title: string, about: string, fields: import('../forms.js').Field[], children: any[] }[]} */
  const steps = [
    { title: 'Ti diamo il benvenuto in Mind', about: 'Tre passi e il server è pronto. Il codice serve a dimostrare che è tuo.', fields: [code], children: [code.element] },
    { title: 'Il server e il tuo account', about: 'Il primo account amministra il server: aggiunge le persone e decide chi vede che cosa.', fields: [server, name, username, ...password.fields], children: [server.element, name.element, username.element, ...password.elements] },
    { title: 'Come dividere le cose', about: 'Ogni file, ogni appuntamento e ogni spesa ha una classe, e i permessi si danno per classe.', fields: [], children: [starters.element, samples] },
  ];
  const forms = steps.map((step, i) => form({
    fields: step.fields, submit: i < steps.length - 1 ? 'Continua' : 'Configura il server',
    actions: i ? [h('button', { type: 'button', onclick: () => show(i - 1) }, 'Indietro')] : [],
    send: async () => (i < steps.length - 1 ? show(i + 1) : finish()),
  }, ...step.children));

  function show(/** @type {number} */ i) {
    const { title, about } = steps[i];
    const heading = h('h1', { tabindex: -1 }, title);
    place.replaceChildren(h('p', { class: 'hint' }, `Passo ${i + 1} di ${steps.length}`), heading, h('p', {}, about), forms[i]);
    heading.focus();
  }

  async function finish() {
    try {
      const { token } = await api.post('/setup', {
        setup_code: code.value.trim().toUpperCase(), server_name: server.value.trim(), display_name: name.value.trim(), username: username.value.trim().toLowerCase(), password: password.value(),
        starter_classes: starters.value === 'yes', device: device(),
      });
      session.start(token);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (error.code === 'setup_done') return onlate('Il server è già stato configurato. Accedi con il tuo account.');
      // Il server controlla tutto insieme alla fine: si torna al passo in cui c'è da correggere.
      const fields = error.code === 'invalid_code' ? { setup_code: error.message } : error.fields;
      const at = steps.findIndex((step) => step.fields.some((item) => fields[item.name]));
      if (at < 0) throw error;
      show(at);
      const wrong = steps[at].fields.filter((item) => fields[item.name]);
      for (const item of wrong) item.problem(fields[item.name]);
      wrong[0].focus();
      return;
    }
    await connect();
  }

  /** Il server è pronto. Da qui si può già fare tutto; l'iPhone è in più. */
  async function connect() {
    const heading = h('h1', { tabindex: -1 }, 'Il server è pronto');
    const phone = h('div', { class: 'group' });
    place.replaceChildren(heading, h('p', {}, 'File, calendario, musica e gestione del server: puoi usare tutto da qui, nel browser.'),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'primary', onclick: onenter }, 'Comincia')), phone);
    heading.focus();
    try {
      const { fingerprint, pair_link } = await api.get('/admin/connection', signal);
      swap(phone, h('h2', {}, 'Anche sull\'iPhone'), h('p', {}, 'Installa Wach0ss - Mind dall\'App Store, tocca “Collega il mio server” e inquadra questo codice. Lo ritrovi in Panoramica.'),
        qr(pair_link, 'Codice QR per collegare l\'app a questo server', signal),
        h('p', {}, 'Se scrivi l\'indirizzo a mano, l\'app mostra un codice di sicurezza. Deve essere questo:'), codeText(shortCode(fingerprint)));
    } catch (error) {
      if (!signal.aborted) swap(phone, h('p', {}, 'Per usarlo anche dall\'iPhone trovi il codice QR in Panoramica.'));
      if (!(error instanceof ApiError)) console.error(error);
    }
  }
  show(0);
  return { focus: code.focus, element };
}
