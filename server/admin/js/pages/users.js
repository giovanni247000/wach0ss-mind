import { api, keyring } from '../api.js';
import { ask, once, toast, toastError } from '../dialogs.js';
import { h, swap } from '../dom.js';
import { choice, field, form, menu, saveBar, toggle, colorField } from '../forms.js';
import { NOTHING, putGrant } from '../grants.js';
import { bytes, counted, deadline, shortCode } from '../format.js';
import { Edits, levelGuide, levelList } from '../levels.js';
import { QUOTAS, fromGigabytes, on, proposeUsername, situation, toGigabytes, usernameProblem } from '../people.js';
import { avatar, tile, byName, command, copyButton, empty, link, qr, readRights, remote, section } from '../parts.js';
import { scopeNote } from '../classes.js';
import { addressOf } from '../profile/about.js';

/** @typedef {import('../parts.js').Page} Page */
/** @typedef {import('../people.js').AdminUser} AdminUser */
/** @typedef {import('../classes.js').AdminClass} AdminClass */
/** @typedef {import('../grants.js').Grant} Grant */

const ADMIN_NOTICE = 'Chi amministra apre e modifica tutti i file, anche quelli privati, e decide utenti, classi e permessi.';

/** Tutti gli utenti. */
export function users(/** @type {Page} */ page) {
  page.heading('Utenti', { actions: [h('a', { class: 'button primary', href: '#/utenti/nuovo' }, 'Nuova persona')] });
  page.body.append(remote(page, {
    topics: ['users'],
    read: (signal) => api.get('/admin/users', signal),
    draw: ({ items }) => [
      h('ul', { class: 'rows' }, /** @type {AdminUser[]} */ (items).sort(byName).map((user) => {
        const { text, calm } = situation(user);
        return h('li', {}, h('a', { class: user.active ? 'row' : 'row off', id: `utente-${user.id}`, href: `#/utenti/${user.id}` }, avatar(user),
          h('span', { class: 'row-text' },
            h('span', { class: 'row-name' }, user.display_name, user.id === page.context.me.id && h('span', { class: 'tag' }, 'tu'), user.role === 'admin' && h('span', { class: 'tag' }, 'amministra')),
            h('span', { class: 'hint' }, `${user.username} · `, h('span', { class: calm ? '' : 'attention' }, text))),
          h('span', { class: 'number' }, user.quota_bytes === null ? bytes(user.used_bytes) : `${bytes(user.used_bytes)} di ${bytes(user.quota_bytes)}`)));
      })),
      items.length === 1 && empty('Per ora ci sei solo tu. Aggiungi una persona: riceverà un invito con tutto il necessario per entrare.'),
    ],
  }).element);
}

/**
 * Quanto spazio può occupare. `value` è `null` per nessun limite, `NaN` se ciò che si è scritto non è un numero.
 * @param {{ value: number | null, onpick?: () => void }} options
 */
function quotaField({ value, onpick = () => {} }) {
  const select = menu({
    options: [['none', 'Nessun limite'], .../** @type {[string, string][]} */ (QUOTAS.map((quota) => [String(quota), bytes(quota)])), ['other', 'Altro…']],
    value: value === null ? 'none' : QUOTAS.includes(value) ? String(value) : 'other',
  });
  const amount = h('input', { type: 'text', inputmode: 'decimal', class: 'short', id: 'c-quota-gb', 'aria-label': 'Limite in GB', value: value === null ? '' : String(toGigabytes(value)).replace('.', ',') });
  const own = h('div', { class: 'inline', hidden: select.value !== 'other' }, amount, 'GB');
  const initial = [select.value, amount.value].join();
  const read = () => {
    // Un limite non tondo, scelto altrove, non deve sembrare cambiato solo perché qui si scrive arrotondato.
    if ([select.value, amount.value].join() === initial) return value;
    if (select.value === 'none') return null;
    if (select.value !== 'other') return Number(select.value);
    // "2.000" sono duemila: davanti a tre cifre il punto è quello delle migliaia, tranne in "0.500".
    const text = amount.value.trim().replace(/^[1-9]\d{0,2}(\.\d{3})+(?=,|$)/, (whole) => whole.replaceAll('.', ''));
    const gigabytes = /^\d+([.,]\d+)?$/.test(text) ? Number(text.replace(',', '.')) : NaN;
    return gigabytes > 0 ? fromGigabytes(gigabytes) : NaN;
  };
  const inner = field({ name: 'quota_bytes', label: 'Limite di spazio', input: select, hint: 'Contano i file di cui è proprietario, cestino e versioni precedenti compresi.', oninput: () => {
    own.hidden = select.value !== 'other';
    if (!own.hidden) amount.focus();
    onpick();
  } });
  amount.addEventListener('input', () => {
    inner.problem('');
    onpick();
  });
  select.after(own);
  return Object.assign(inner, {
    read,
    valid() {
      const wrong = Number.isNaN(read());
      inner.problem(wrong ? 'Scrivi quanti GB, per esempio 25.' : '');
      return !wrong;
    },
    focus: () => (own.hidden ? select : amount).focus(),
  });
}

/** Un utente nuovo: chi è, che cosa può fare, e poi l'invito da mandargli. */
export function newUser(/** @type {Page} */ page) {
  page.heading('Nuova persona', { back: ['#/utenti', 'Utenti'] });
  page.body.append(remote(page, { rows: 7, read: readRights, draw: ({ users: people, classes }) => creation(page, people, classes) }).element);
}

function creation(/** @type {Page} */ page, /** @type {AdminUser[]} */ people, /** @type {AdminClass[]} */ classes) {
  const taken = people.map((user) => user.username);
  let proposed = '';
  let done = false;
  /** Se la risposta si perde e si riprova, il server rende la stessa persona con lo stesso invito. */
  const keyFor = keyring();
  const name = field({
    name: 'display_name', label: 'Nome e cognome', maxlength: 60, autocomplete: 'off', check: (value) => (value.trim() ? '' : 'Scrivi come si chiama.'),
    oninput: (value) => {
      if (username.value !== proposed) return; // l'ha già scritto a mano
      username.value = proposed = proposeUsername(value, taken);
      username.problem('');
    },
  });
  const username = field({
    name: 'username', label: 'Nome utente', hint: 'Serve per accedere. Si può cambiare.', maxlength: 32, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false',
    check: (value) => usernameProblem(value) || (taken.includes(value.trim().toLowerCase()) ? 'Questo nome utente c\'è già.' : ''),
  });
  page.guard(() => (!done && (name.value.trim() || username.value.trim()) ? 1 : 0));

  // Permessi: si parte da quelli iniziali di ogni classe, che sono già una scelta di chi amministra.
  const picked = new Map(classes.map((klass) => [klass.id, klass.default_grant]));
  const members = people.filter((user) => user.role === 'member' && user.active);
  const source = field({ name: 'copy_grants_from', label: 'Di chi', input: menu({ options: members.map((user) => [user.id, user.display_name]) }) });
  const list = levelList({
    all: 'Imposta tutte', onpick: (key, grant) => {
      picked.set(key, grant);
      list.show(key, grant, false);
    },
    rows: classRows(classes, 'Permessi', (klass) => klass.default_grant),
  });
  const mode = choice({
    name: 'mode', legend: 'Permessi sulle classi', value: 'default', onpick: () => arrange(),
    options: [
      { value: 'default', label: 'Quelli iniziali di ogni classe', about: 'Li hai scelti creando le classi, e si cambiano in Classi.' },
      ...(members.length ? [{ value: 'copy', label: 'Gli stessi di un\'altra persona' }] : []),
      { value: 'custom', label: 'Li scelgo classe per classe' },
    ],
  });
  const role = choice({
    name: 'role', legend: 'Ruolo', value: 'member', onpick: () => arrange(),
    options: [{ value: 'member', label: 'Utente', about: 'Vede e fa soltanto ciò che i permessi consentono.' }, { value: 'admin', label: 'Amministra', about: ADMIN_NOTICE }],
  });
  const quota = quotaField({ value: null });
  const music = toggle({ name: 'music', label: 'Può ascoltare la musica', value: true });
  const playlists = toggle({ name: 'shared_playlists', label: 'Può condividere playlist', value: true });
  const custom = h('div', { hidden: true }, list.element, levelGuide());
  const rights = section('Che cosa può fare', 'Si può cambiare in ogni momento.', role.element, h('div', { class: 'group' }, mode.element, source.element, custom), h('div', { class: 'field' }, music.element, playlists.element));
  function arrange() {
    const admin = role.value === 'admin';
    mode.element.hidden = admin;
    source.element.hidden = admin || mode.value !== 'copy';
    custom.hidden = admin || mode.value !== 'custom';
    for (const item of [music, playlists]) item.element.hidden = admin;
  }
  arrange();

  return form({
    fields: [name, username, quota], submit: 'Crea e prepara l\'invito',
    send: async () => {
      const grants = role.value === 'admin' || mode.value === 'default' ? {}
        : mode.value === 'copy' ? { copy_grants_from: source.value }
          : { grants: [...picked].filter(([, grant]) => grant.view).map(([class_id, grant]) => ({ class_id, ...grant })) };
      const body = {
        username: username.value.trim().toLowerCase(), display_name: name.value.trim(), role: role.value, quota_bytes: quota.read(),
        can: { music: music.value, shared_playlists: playlists.value }, ...grants,
      };
      const { user, invite } = await api.post('/admin/users', body, { key: keyFor(body) });
      done = true;
      if (invite) page.context.invites.set(user.id, invite);
      location.hash = `#/utenti/${user.id}`;
    },
  }, section('Chi è', null, name.element, username.element), rights, section('Spazio', null, quota.element));
}

/** Le righe delle classi, divise per area, con il permesso di partenza. */
const classRows = (/** @type {AdminClass[]} */ classes, /** @type {string} */ who, /** @type {(klass: AdminClass) => Grant} */ grantIn) =>
  ['files', 'calendar', 'expenses'].flatMap((area) => classes.filter((klass) => klass.area === area)).map((klass) => ({
    key: klass.id, lead: tile(klass), name: klass.name, note: `${{ files: 'File', calendar: 'Calendario', expenses: 'Spese' }[klass.area]} · ${scopeNote(klass)}`, who, klass, grant: grantIn(klass),
  }));

/** Una persona: chi è, che cosa può fare, come entra, e come si toglie. */
export function user(/** @type {Page} */ page) {
  const id = page.params[0];
  page.heading('Utente', { back: ['#/utenti', 'Utenti'] });
  const [invite, entry, end] = [h('div'), h('div'), h('div')];
  /** @type {ReturnType<typeof profile> | null} */
  let editor = null;
  const view = remote(page, {
    topics: ['users', 'classes'], rows: 8, read: readRights,
    draw: ({ users: people, classes }) => {
      const person = people.find((other) => other.id === id);
      if (!person) {
        page.guard(() => 0);
        return empty('Questo utente non c\'è più.');
      }
      page.heading(person.display_name, { back: ['#/utenti', 'Utenti'] });
      swap(invite, invitation(page, person));
      swap(entry, access(page, person, view.load));
      swap(end, removal(page, person, people));
      // Chi sta modificando non deve perdere ciò che ha scritto: il resto della pagina si aggiorna, il modulo aspetta.
      if (editor?.bar.count) return undefined;
      editor = profile(page, person, classes, view);
      return [invite, editor.element, entry, end, editor.bar.element];
    },
  });
  page.body.append(view.element);
}

function profile(/** @type {Page} */ page, /** @type {AdminUser} */ saved, /** @type {AdminClass[]} */ classes, /** @type {{ load: () => Promise<void>, redraw: () => void }} */ view) {
  const isMe = saved.id === page.context.me.id;
  const edits = new Edits();
  const savedGrant = (/** @type {AdminClass} */ klass) => saved.grants.find((grant) => grant.class_id === klass.id) ?? NOTHING;
  const draft = { color: saved.color, role: saved.role, music: saved.can.music, shared_playlists: saved.can.shared_playlists };
  const name = field({ name: 'display_name', label: 'Nome e cognome', maxlength: 60, value: saved.display_name, autocomplete: 'off', check: (value) => (value.trim() ? '' : 'Scrivi come si chiama.'), oninput: () => update() });
  const username = field({ name: 'username', label: 'Nome utente', hint: 'Se lo cambi, dillo: serve per accedere.', maxlength: 32, value: saved.username, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', check: usernameProblem, oninput: () => update() });
  const quota = quotaField({ value: saved.quota_bytes, onpick: () => update() });
  const warning = h('p', { class: 'hint attention', role: 'status', hidden: true });
  const set = (/** @type {Partial<typeof draft>} */ change) => {
    Object.assign(draft, change);
    update();
  };

  /** Solo ciò che è cambiato: così una schermata aperta da un'ora non riscrive ciò che altri hanno modificato. */
  function patch() {
    /** @type {Record<string, unknown>} */
    const changes = {};
    if (name.value.trim() !== saved.display_name) changes['display_name'] = name.value.trim();
    if (username.value.trim().toLowerCase() !== saved.username) changes['username'] = username.value.trim().toLowerCase();
    if (draft.color !== saved.color) changes['color'] = draft.color;
    if (draft.role !== saved.role) changes['role'] = draft.role;
    if (draft.music !== saved.can.music || draft.shared_playlists !== saved.can.shared_playlists) changes['can'] = { music: draft.music, shared_playlists: draft.shared_playlists };
    if (!Object.is(quota.read(), saved.quota_bytes)) changes['quota_bytes'] = quota.read();
    return changes;
  }

  const role = choice({
    name: 'role', legend: 'Ruolo', value: saved.role, onpick: (value) => set({ role: /** @type {'admin' | 'member'} */ (value) }),
    options: [{ value: 'member', label: 'Utente', about: 'Vede e fa soltanto ciò che i permessi consentono.' }, { value: 'admin', label: 'Amministra', about: ADMIN_NOTICE }],
  });
  const music = toggle({ name: 'music', label: 'Può ascoltare la musica', value: draft.music, onpick: (value) => set({ music: value }) });
  const playlists = toggle({ name: 'shared_playlists', label: 'Può condividere playlist', value: draft.shared_playlists, onpick: (value) => set({ shared_playlists: value }) });
  const list = levelList({
    all: 'Imposta tutte', rows: classRows(classes, saved.display_name, savedGrant),
    onpick: (key, grant) => {
      const klass = /** @type {AdminClass} */ (classes.find((c) => c.id === key));
      edits.pick(saved.id, klass, grant, savedGrant(klass));
      list.show(key, edits.get(saved.id, key) ?? savedGrant(klass), edits.get(saved.id, key) !== undefined);
      update();
    },
  });
  const rights = section('Permessi sulle classi', 'Che cosa vede e che cosa può cambiare, classe per classe.', classes.length ? list.element : h('p', {}, 'Non ci sono ancora classi.'), levelGuide());
  const allowed = section('Permessi sulle classi', null, h('p', {}, 'Chi amministra può fare tutto in ogni classe.'));

  function update() {
    const admin = draft.role === 'admin';
    rights.hidden = admin;
    allowed.hidden = !admin;
    for (const item of [music, playlists]) item.element.hidden = admin;
    const change = draft.role !== saved.role;
    warning.hidden = !change;
    warning.textContent = !change ? '' : admin ? `Appena salvi, ${saved.display_name} vedrà tutti i file, compresi quelli privati di ciascuno.`
      : isMe ? 'Appena salvi non potrai più aprire l\'amministrazione.' : `Appena salvi, per ${saved.display_name} varranno i permessi qui sotto.`;
    bar.update();
  }

  const bar = saveBar({
    page, fields: () => [name, username, quota], undo: view.redraw, reload: view.load,
    changes: () => Object.keys(patch()).length + (draft.role === 'admin' ? 0 : edits.size),
    save: async () => {
      // Prima i permessi: chi smette di amministrare non deve avere, neanche per un attimo, quelli vecchi.
      if (draft.role === 'member') await edits.save(({ classId, grant }) => putGrant(saved.grants, 'class_id', classId, grant));
      const changes = patch();
      if (Object.keys(changes).length) {
        const now = await api.patch(`/admin/users/${saved.id}`, changes);
        Object.assign(saved, Object.fromEntries(Object.keys(changes).map((name) => [name, now[name]])));
      }
      toast('Salvato');
      if (isMe) void page.context.refresh();
    },
  });
  const element = h('div', {},
    section('Profilo', null, name.element, username.element, colorField({ value: saved.color, onpick: (color) => set({ color }) })),
    section('Che cosa può fare', null, role.element, warning, h('div', { class: 'field' }, music.element, playlists.element)),
    rights, allowed,
    section('Spazio', `Ora occupa ${bytes(saved.used_bytes)}.`, quota.element));
  update();
  return { element, bar };
}

/** L'invito appena creato: si può mostrare solo adesso, perché il server non lo sa ripetere. Sparisce se è stato usato, sostituito o annullato. */
function invitation(/** @type {Page} */ page, /** @type {AdminUser} */ person) {
  const invite = page.context.invites.get(person.id);
  if (!invite || !person.active || person.invite_expires_at !== invite.expires_at) return null;
  const { server } = page.context;
  const message = h('textarea', { readOnly: true, rows: 7, id: 'c-messaggio', value: invite.message });
  return section(`Invito per ${person.display_name}`, `Scade ${on(deadline(invite.expires_at))} e vale una volta sola. Lo vedi solo adesso: se si perde ne prepari un altro.`,
    h('div', { class: 'group' }, h('h3', {}, 'Dall\'iPhone'), h('div', { class: 'connect' }, h('div', {}, qr(invite.link, `Codice QR dell'invito per ${person.display_name}`, page.signal)), h('div', {},
      h('ol', { class: 'steps' }, h('li', {}, `${person.display_name} installa Wach0ss - Mind dall'App Store.`), h('li', {}, `Tocca “Ho un invito” e inquadra questo codice, oppure ${invite.web_link ? 'apre il link del messaggio' : 'copia il messaggio e tocca “Incolla”'}.`), h('li', {}, 'Sceglie la password.')),
      h('p', { class: 'hint' }, 'Codice'), h('strong', { class: 'code' }, invite.code), copyButton('Copia il codice', invite.code, 'quiet')))),
    h('div', { class: 'field' }, h('label', { for: 'c-messaggio' }, 'Messaggio da mandare'), message, h('p', { class: 'hint' }, `Chi lo apre entra come ${person.display_name}: mandalo solo alla persona giusta.`)),
    h('div', { class: 'actions' }, copyButton('Copia il messaggio', invite.message, 'primary'), copyButton('Copia solo il link', invite.web_link ?? invite.link)),
    h('div', { class: 'group invite-computer' }, h('h3', {}, 'Da un computer'),
      h('p', {}, `${person.display_name} apre questo indirizzo nel browser e sceglie la password.${server.addresses.remote ? '' : ' Funziona solo nella rete del server.'}`),
      command(`${addressOf(server)}/#/invito/${invite.code}`),
      server.fingerprint && h('p', { class: 'hint' }, 'La prima volta il browser può avvisare che la connessione non è privata: il certificato l\'ha fatto questo server, e il browser non lo conosce. È quello giusto se l\'impronta SHA-256 del certificato comincia con ',
        h('strong', {}, shortCode(server.fingerprint)), ': manda anche questo codice.')));
}

/** Come entra: inviti, dispositivi, sospensione. */
function access(/** @type {Page} */ page, /** @type {AdminUser} */ person, /** @type {() => unknown} */ reload) {
  const { text, calm } = situation(person);
  const status = h('p', { class: calm ? '' : 'attention' }, `${text}.`);
  if (person.id === page.context.me.id) return section('Accesso', null, status, h('p', {}, h('a', { href: '#/profilo' }, 'Cambia la tua password')));
  const act = async (/** @type {Parameters<typeof ask>[0]} */ options, /** @type {string} */ outcome) => {
    if (!(await ask(options))) return false;
    toast(outcome);
    await reload();
    return true;
  };
  const invite = async () => (await act({
    title: person.has_password ? 'Preparare un nuovo invito?' : 'Preparare l\'invito?', confirm: 'Prepara l\'invito',
    body: [h('p', {}, person.has_password
      ? `Serve se ${person.display_name} ha dimenticato la password. Quella attuale vale finché l'invito non viene accettato; poi vale quella nuova, e i suoi dispositivi dovranno accedere di nuovo.`
      : 'L\'invito precedente, se c\'è, smette di valere.')],
    run: async () => page.context.invites.set(person.id, await api.post(`/admin/users/${person.id}/invite`)),
  }, 'Invito pronto')) && page.top();
  const signOut = () => act({
    title: 'Scollegare tutti i dispositivi?', confirm: 'Scollega',
    body: [h('p', {}, `${person.display_name} dovrà accedere di nuovo con la password, su ogni dispositivo.`)],
    run: () => api.delete(`/admin/users/${person.id}/sessions`),
  }, 'Dispositivi scollegati');
  const suspend = () => act({
    title: `Disattivare ${person.display_name}?`, confirm: 'Disattiva',
    body: [h('p', {}, 'Non potrà più entrare e i suoi dispositivi si scollegano subito. File, appuntamenti, spese e permessi restano come sono: puoi riattivarlo quando vuoi.')],
    run: () => api.patch(`/admin/users/${person.id}`, { active: false }),
  }, 'Utente disattivato');
  const resume = h('button', { type: 'button', onclick: () => once(resume, async () => {
    try {
      await api.patch(`/admin/users/${person.id}`, { active: true });
      toast('Utente riattivato');
      await reload();
    } catch (error) {
      toastError(error);
    }
  }) }, 'Riattiva');
  const devices = person.session_count;
  return section('Accesso', null, status,
    person.active ? h('div', { class: 'actions' },
      h('button', { type: 'button', onclick: invite }, person.has_password ? 'Password dimenticata: nuovo invito…' : 'Nuovo invito…'),
      devices > 0 && h('button', { type: 'button', onclick: signOut }, `Scollega ${counted(devices, 'dispositivo', 'dispositivi')}…`),
      h('button', { type: 'button', onclick: suspend }, 'Disattiva…')) : h('div', { class: 'actions' }, resume));
}

/** Eliminare una persona: che cosa passa a qualcun altro e che cosa sparisce, detto prima. */
function removal(/** @type {Page} */ page, /** @type {AdminUser} */ person, /** @type {AdminUser[]} */ people) {
  const me = page.context.me;
  if (person.id === me.id) return section('Elimina', null, h('p', {}, 'Il tuo account si elimina dal ', link('#/profilo', 'tuo profilo'), '.'));
  const heirs = people.filter((other) => other.active && other.id !== person.id).sort((a, b) => Number(b.id === me.id) - Number(a.id === me.id));
  const start = async () => {
    const heir = field({ name: 'transfer_to', label: 'A chi passano le cose condivise', input: menu({ options: heirs.map((other) => [other.id, other.id === me.id ? `${other.display_name} (tu)` : other.display_name]) }), oninput: () => explainTo() });
    const summary = h('ul', { class: 'bullets' });
    const explainTo = () => {
      const other = heirs.find((h2) => h2.id === heir.value);
      const to = !other || other.id === me.id ? 'a te' : `a ${other.display_name}`;
      swap(summary,
        h('li', {}, `Passano ${to} i file, gli appuntamenti, le spese e le playlist condivisi, compresi quelli nel cestino.`),
        h('li', {}, 'Passano a te i suoi file privati, che potevi già aprire.'),
        h('li', {}, 'Spariscono per sempre i suoi appuntamenti nelle classi personali e “Occupato”, le sue spese nelle classi personali, le sue cartelle (non i file che contengono), le playlist non condivise e i caricamenti a metà.'),
        person.used_bytes > 0 && h('li', {}, `I ${bytes(person.used_bytes)} che occupa conteranno nello spazio di chi li riceve.`));
    };
    explainTo();
    const done = await ask({
      title: `Eliminare ${person.display_name}?`, confirm: 'Elimina per sempre', danger: true,
      body: [heir.element, summary, h('p', {}, 'Non si può annullare. Se vuoi solo impedire l\'accesso, disattiva l\'utente.')],
      run: () => api.delete(`/admin/users/${person.id}`, { transfer_to: heir.value }),
    });
    if (!done) return;
    page.guard(() => 0);
    toast('Utente eliminato');
    location.hash = '#/utenti';
  };
  return section('Elimina', 'I file condivisi non si perdono: passano a un\'altra persona.', h('div', { class: 'actions' }, h('button', { type: 'button', class: 'danger-quiet', onclick: start }, 'Elimina utente…')));
}
