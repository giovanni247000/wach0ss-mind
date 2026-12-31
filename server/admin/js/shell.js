import { api } from './api.js';
import { iconButton } from './controls.js';
import { ask, closeDialogs } from './dialogs.js';
import { watchDisks } from './disks/watch.js';
import { h, nodes, swap, throttle } from './dom.js';
import { counted, number } from './format.js';
import { icon } from './icons.js';
import { openNotices } from './notices.js';
import { activity } from './pages/activity.js';
import { calendar } from './pages/calendar.js';
import { classes, klass, newClass } from './pages/classes.js';
import { disks } from './pages/disks.js';
import { expenses } from './pages/expenses.js';
import { files } from './pages/files.js';
import { music } from './pages/music.js';
import { notices } from './pages/notices.js';
import { overview } from './pages/overview.js';
import { permissions } from './pages/permissions.js';
import { profile } from './pages/profile.js';
import { settings } from './pages/settings.js';
import { newUser, user, users } from './pages/users.js';
import { avatar } from './parts.js';
import { openPlayer } from './player.js';
import { openUploads } from './uploads.js';

// La cornice: il menu, la pagina aperta, ciò che resta cambiando pagina (la musica, i caricamenti), e la domanda prima di perdere ciò che non è salvato.

/** @typedef {import('./parts.js').Context} Context */
/** @typedef {import('./parts.js').Page} Page */
/** @typedef {'everyone' | 'expenses' | 'music' | 'admin'} Audience */

const HOME = '#/file';

/**
 * L'indirizzo dopo `#/`, la voce del menu a cui appartiene, la pagina, chi la può aprire. `:id` è un identificativo, `*` in fondo è tutto ciò che segue.
 * @type {[pattern: string, section: string, open: (page: Page) => void, audience: Audience][]}
 */
const ROUTES = [
  ['file', 'file', files, 'everyone'],
  ['file/*', 'file', files, 'everyone'],
  ['calendario', 'calendario', calendar, 'everyone'],
  ['calendario/*', 'calendario', calendar, 'everyone'],
  ['spese', 'spese', expenses, 'expenses'],
  ['spese/*', 'spese', expenses, 'expenses'],
  ['musica', 'musica', music, 'music'],
  ['musica/*', 'musica', music, 'music'],
  ['profilo', 'profilo', profile, 'everyone'],
  ['panoramica', 'panoramica', overview, 'admin'],
  ['dischi', 'dischi', disks, 'admin'],
  ['dischi/*', 'dischi', disks, 'admin'],
  ['utenti', 'utenti', users, 'admin'],
  ['utenti/nuovo', 'utenti', newUser, 'admin'],
  ['utenti/:id', 'utenti', user, 'admin'],
  ['classi', 'classi', classes, 'admin'],
  ['classi/nuova', 'classi', newClass, 'admin'],
  ['classi/:id', 'classi', klass, 'admin'],
  ['permessi', 'permessi', permissions, 'admin'],
  ['avvisi', 'avvisi', notices, 'admin'],
  ['attivita', 'attivita', activity, 'admin'],
  ['impostazioni', 'impostazioni', settings, 'admin'],
];
/** @type {[path: string, name: string, icon: string][]} */
const SECTIONS = [['file', 'File', 'files'], ['calendario', 'Calendario', 'calendar'], ['spese', 'Spese', 'expenses'], ['musica', 'Musica', 'music']];
/** @type {[path: string, name: string, icon: string][]} */
const ADMINISTRATION = [
  ['panoramica', 'Panoramica', 'overview'], ['dischi', 'Dischi', 'disk'], ['utenti', 'Utenti', 'users'], ['classi', 'Classi', 'classes'], ['permessi', 'Permessi', 'permissions'],
  ['avvisi', 'Avvisi', 'bell'], ['attivita', 'Attività', 'activity'], ['impostazioni', 'Impostazioni', 'settings'],
];

/** @returns {{ section: string, open: (page: Page) => void, audience: Audience, params: string[], query: URLSearchParams } | null} */
export function route(/** @type {string} */ hash) {
  const [path = '', query = ''] = hash.replace(/^#?\/?/, '').split('?');
  /** @type {string[]} */
  let parts;
  try {
    parts = path.replace(/\/$/, '').split('/').map(decodeURIComponent);
  } catch {
    return null;
  }
  for (const [pattern, section, open, audience] of ROUTES) {
    const wanted = pattern.split('/');
    const isOpen = wanted.at(-1) === '*';
    if (isOpen) wanted.pop();
    if (isOpen ? parts.length <= wanted.length : parts.length !== wanted.length) continue;
    if (!wanted.every((part, i) => part === parts[i] || (part === ':id' && /^\w+$/.test(parts[i])))) continue;
    return { section, open, audience, params: parts.filter((_, i) => i >= wanted.length || wanted[i] === ':id'), query: new URLSearchParams(query) };
  }
  return null;
}

/**
 * @param {HTMLElement} root
 * @param {Context} context gli manca ancora ciò che vive nella cornice: `mark`, `uploads`, `player` e `signOut` arrivano da qui
 * @param {HTMLElement} lost la striscia che dice che il server non risponde
 * @param {() => void} signOut
 */
export function openShell(root, context, lost, signOut) {
  const { me, signal } = context;
  /** Le spese le trova chi vede almeno una delle loro classi; chi amministra anche prima, per crearle. */
  const allowed = (/** @type {Audience} */ audience) =>
    ({ everyone: () => true, expenses: () => me.role === 'admin' || context.expenseClasses.length > 0, music: () => me.can.music, admin: () => me.role === 'admin' })[audience]();

  /** Le voci che portano a una sezione: nel menu, e in basso su uno schermo stretto. @type {{ path: string, element: HTMLElement, count: HTMLElement }[]} */
  const links = [];
  const entry = ([path, name, mark]) => {
    const count = h('span', { class: 'mark', hidden: true });
    const element = h('a', { href: `#/${path}` }, icon(mark), h('span', {}, name), count);
    links.push({ path, element, count });
    return h('li', {}, element);
  };
  const list = (/** @type {[string, string, string][]} */ items) => h('ul', {}, items.map(entry));

  const server = h('span');
  const person = h('a', { href: '#/profilo', class: 'person' });
  links.push({ path: 'profilo', element: person, count: h('span') });
  const administration = h('nav', { 'aria-label': 'Amministrazione' }, h('p', { class: 'side-title', 'aria-hidden': true }, 'Amministrazione'), list(ADMINISTRATION));
  const side = h('header', { class: 'side', id: 'menu' },
    h('a', { class: 'brand', href: HOME }, h('img', { src: '/icon.png', alt: '', width: 32, height: 32 }), server),
    h('nav', { 'aria-label': 'Sezioni' }, list(SECTIONS)), administration,
    h('div', { class: 'who' }, person, iconButton({ icon: 'logout', label: 'Esci', onclick: () => void context.signOut() })));
  const rest = h('span', { class: 'mark', hidden: true });
  const more = h('button', { type: 'button', 'aria-controls': 'menu', onclick: () => side.showPopover() }, icon('more'), h('span', {}, 'Altro'), rest);
  const isMain = (/** @type {string} */ section) => SECTIONS.some(([path]) => path === section);
  const tabs = h('nav', { class: 'tabs', 'aria-label': 'Sezioni principali' }, list(SECTIONS), more);

  const pane = h('aside', { class: 'pane', id: 'riquadro', hidden: true });
  const main = h('main');
  const player = h('section', { class: 'player', 'aria-label': 'In riproduzione', hidden: true });
  const uploads = h('section', { class: 'uploads', 'aria-label': 'Caricamenti', hidden: true });
  const received = openNotices(context);

  // Su uno schermo stretto il menu e il riquadro si aprono sopra la pagina, e si chiudono toccando fuori.
  const narrow = matchMedia('(max-width: 56rem)');
  const fit = () => {
    tabs.hidden = !narrow.matches;
    for (const drawer of [side, pane]) {
      if (narrow.matches) drawer.setAttribute('popover', 'auto');
      else drawer.removeAttribute('popover');
    }
  };
  fit();
  narrow.addEventListener('change', fit, { signal });
  const closeDrawers = () => {
    for (const drawer of [side, pane]) if (drawer.getAttribute('popover')) drawer.hidePopover();
  };
  // Toccando fuori si chiude senza premere ciò che c'è sotto. Si chiude anche scegliendo la sezione che si sta già guardando: l'indirizzo non cambia, e nessun altro lo farebbe.
  for (const drawer of [side, pane]) drawer.addEventListener('click', (/** @type {any} */ { clientX, target }) => {
    if (drawer.matches(':popover-open') && (clientX > drawer.getBoundingClientRect().right || target.closest('a'))) drawer.hidePopover();
  });

  let current = '';
  let audience = /** @type {Audience} */ ('everyone');
  let leave = new AbortController();
  /** @typedef {{ open: ((page: Page) => void) | null, moved: ((params: string[], query: URLSearchParams) => void) | null }} Shown */
  /** La pagina aperta, e come avvisarla se cambia solo il resto del suo indirizzo. @type {Shown} */
  let shown = { open: null, moved: null };
  /** Quante modifiche si perderebbero andando via. */
  let pending = () => 0;

  /** @param {boolean} [isSigningOut] uscendo si fermano anche i caricamenti */
  async function mayLeave(isSigningOut = false) {
    const active = isSigningOut ? context.uploads.active() : 0;
    if (!pending() && !active) return true;
    return ask({
      title: pending() ? 'Uscire senza salvare?' : 'Interrompere i caricamenti?', confirm: pending() ? 'Esci senza salvare' : 'Esci', danger: true,
      body: [pending() > 0 && h('p', {}, 'Ciò che hai cambiato in questa pagina andrà perso.'), active > 0 && h('p', {}, `${counted(active, 'file non è ancora arrivato al server: uscendo si ferma', 'file non sono ancora arrivati al server: uscendo si fermano')}.`)],
      run: async () => {},
    });
  }

  function go(/** @type {string} */ hash, /** @type {{ replace?: boolean }} */ { replace = false } = {}) {
    if (!replace) return void (location.hash = hash);
    // Se è lo stesso indirizzo resta ciò che la pagina vi aveva annotato, per esempio fin dove si era arrivati a leggere.
    history.replaceState(location.hash === hash ? history.state : null, '', hash);
    void navigate();
  }

  async function navigate() {
    const wanted = location.hash || HOME;
    if (wanted === current) return;
    if (pending()) {
      // L'indirizzo torna quello della pagina che si sta ancora guardando, finché non si decide.
      history.replaceState(null, '', current);
      closeDialogs('page');
      if (!(await mayLeave())) return;
      pending = () => 0;
      location.hash = wanted;
      return;
    }
    show(wanted);
  }

  function show(/** @type {string} */ hash) {
    const found = route(hash);
    if (!found || !allowed(found.audience)) return go(HOME, { replace: true });
    current = hash;
    closeDrawers();
    // Un menu ancora aperto parla di ciò che si guardava prima.
    for (const menu of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.popup'))) menu.hidePopover();
    if (shown.moved && shown.open === found.open) {
      closeDialogs('address');
      shown.moved(found.params, found.query);
      return;
    }
    leave.abort();
    leave = new AbortController();
    pending = () => 0;
    audience = found.audience;
    closeDialogs('page');
    for (const [element, isCurrent] of [...links.map((link) => [link.element, link.path === found.section]), [more, !isMain(found.section)]]) {
      if (isCurrent) element.setAttribute('aria-current', 'page');
      else element.removeAttribute('aria-current');
    }
    const { signal: gone } = leave;
    /** @type {Shown} */
    const opened = { open: found.open, moved: null };
    shown = opened;
    const [above, mark, title, about, actions, body] = [h('div', { class: 'above' }), h('span', { class: 'title-mark' }), h('h1', { tabindex: -1 }), h('p', { class: 'about' }), h('div', { class: 'actions' }), h('div', { class: 'body' })];
    const drawer = iconButton({ icon: 'panel', label: 'Apri il riquadro', class: 'pane-button', hidden: true, 'aria-controls': 'riquadro', onclick: () => pane.showPopover() });
    const top = () => {
      main.scrollTop = 0;
      scrollTo(0, 0);
      title.focus({ preventScroll: true });
    };
    pane.hidden = true;
    pane.replaceChildren();
    main.dataset.layout = 'text';
    /** @type {Page} */
    const page = {
      params: found.params, query: found.query, context, signal: gone, body, go, top,
      heading(text, options = {}) {
        document.title = `${text} · ${context.server.name}`;
        title.textContent = text;
        if (options.back) swap(above, h('p', { class: 'back' }, h('a', { href: options.back[0], id: 'indietro' }, options.back[1])));
        if (options.path) swap(above, options.path.length > 0 && h('nav', { class: 'path', 'aria-label': 'Percorso' }, h('ol', {}, options.path.map(([href, label]) => h('li', {}, h('a', { href }, label))))));
        if (options.mark !== undefined) mark.replaceChildren(...nodes([options.mark]));
        if (options.about !== undefined) swap(about, options.about);
        if (options.actions) swap(actions, ...options.actions);
      },
      layout: (kind) => void (main.dataset.layout = kind),
      pane(label, ...children) {
        if (gone.aborted) return;
        pane.hidden = drawer.hidden = false;
        pane.setAttribute('aria-label', label);
        drawer.title = label;
        drawer.setAttribute('aria-label', label);
        swap(pane, ...children);
      },
      onroute(work) {
        opened.moved = work;
      },
      onchange: (topics, work) => context.live.on(topics, work, gone),
      onrights: (work) => context.onrights(work, gone),
      guard: (count) => {
        if (!gone.aborted) pending = count;
      },
    };
    main.replaceChildren(h('div', { class: 'title' }, above, drawer, mark, title, actions, about), received, body);
    found.open(page);
    // Una pagina può mandare subito altrove.
    if (!gone.aborted) top();
  }

  /** I numeri accanto alle voci del menu. @type {Map<string, number>} */
  const marks = new Map();
  context.mark = (section, count) => {
    marks.set(section, count);
    const write = (/** @type {HTMLElement} */ label, /** @type {number} */ value) => {
      label.hidden = !value;
      label.textContent = value ? number(value) : '';
    };
    for (const link of links) if (link.path === section) write(link.count, count);
    write(rest, [...marks].reduce((sum, [path, value]) => sum + (isMain(path) ? 0 : value), 0));
  };
  context.signOut = async () => {
    if (!(await mayLeave(true))) return;
    // Ciò che è a metà si toglie dal server finché si può ancora chiederglielo.
    await context.uploads.stop();
    signOut();
  };
  watchDisks(context);
  context.uploads = openUploads(context, uploads);
  context.player = openPlayer(context, player);
  // Gli inviti a cui rispondere si contano anche quando il calendario è chiuso.
  context.live.on(['calendar'], throttle(async () => {
    const invites = await api.get('/calendar/invites', signal).catch(() => null);
    if (invites) context.mark('calendario', invites.items.length);
  }, () => 300), signal);

  /** Ciò che si può aprire cambia con il ruolo e con i permessi. */
  const update = () => {
    server.textContent = context.server.name;
    person.replaceChildren(avatar(me), h('span', { class: 'person-name' }, me.display_name));
    administration.hidden = me.role !== 'admin';
    // Tutta la voce, non il solo collegamento: il suo posto resterebbe vuoto.
    for (const { path, element } of links) if (path === 'musica' || path === 'spese') /** @type {HTMLElement} */ (element.parentElement).hidden = !allowed(path === 'spese' ? 'expenses' : 'music');
    if (!allowed(audience)) go(HOME, { replace: true });
  };
  update();
  context.onrights(update, signal);
  addEventListener('hashchange', () => void navigate(), { signal });
  addEventListener('beforeunload', (event) => {
    if (pending() || context.uploads.active()) event.preventDefault();
  }, { signal });
  signal.addEventListener('abort', () => leave.abort());
  root.replaceChildren(h('div', { class: 'shell' }, lost, side, h('div', { class: 'sheet' }, pane, main), uploads, player, tabs));
  go(location.hash || HOME, { replace: true });
}
