import { ask, closeDialogs } from './dialogs.js';
import { h, swap } from './dom.js';
import { activity } from './pages/activity.js';
import { classes, klass, newClass } from './pages/classes.js';
import { overview } from './pages/overview.js';
import { permissions } from './pages/permissions.js';
import { member, profile } from './pages/profile.js';
import { settings } from './pages/settings.js';
import { newUser, user, users } from './pages/users.js';

// La cornice del pannello: il menu, la pagina aperta, e la domanda prima di perdere ciò che non è salvato.

/** @typedef {import('./parts.js').Context} Context */
/** @typedef {import('./parts.js').Page} Page */
/** @typedef {import('./live.js').Live} Live */

/** L'indirizzo dopo `#/`, la voce del menu a cui appartiene, la pagina. Un identificativo si scrive `:id`. @type {[string, string, (page: Page) => void][]} */
const ROUTES = [
  ['', '', overview],
  ['utenti', 'utenti', users],
  ['utenti/nuovo', 'utenti', newUser],
  ['utenti/:id', 'utenti', user],
  ['classi', 'classi', classes],
  ['classi/nuova', 'classi', newClass],
  ['classi/:id', 'classi', klass],
  ['permessi', 'permessi', permissions],
  ['attivita', 'attivita', activity],
  ['impostazioni', 'impostazioni', settings],
  ['profilo', 'profilo', profile],
];
const MENU = [['', 'Panoramica'], ['utenti', 'Utenti'], ['classi', 'Classi'], ['permessi', 'Permessi'], ['attivita', 'Attività'], ['impostazioni', 'Impostazioni']];

/** @returns {{ section: string, open: (page: Page) => void, params: string[], query: URLSearchParams } | null} */
export function route(/** @type {string} */ hash) {
  const [path = '', query = ''] = hash.replace(/^#?\/?/, '').split('?');
  const parts = path.replace(/\/$/, '').split('/');
  for (const [pattern, section, open] of ROUTES) {
    const wanted = pattern.split('/');
    if (wanted.length !== parts.length || !wanted.every((part, i) => part === parts[i] || (part === ':id' && /^\w+$/.test(parts[i])))) continue;
    return { section, open, params: parts.filter((_, i) => wanted[i] === ':id'), query: new URLSearchParams(query) };
  }
  return null;
}

/**
 * Il pannello di chi è entrato. Chi non amministra ha una pagina sola.
 * @param {HTMLElement} root
 * @param {Context} context
 * @param {Live} live
 * @param {() => void} signOut
 * @param {AbortSignal} signal scatta alla fine della sessione
 */
export function openShell(root, context, live, signOut, signal) {
  const admin = context.me.role === 'admin';
  const main = h('main');
  const server = h('span');
  const person = h('a', { href: '#/profilo' });
  const links = MENU.map(([path, name]) => ({ path, element: h('a', { href: `#/${path}` }, name) }));
  const menu = h('header', { class: 'side' },
    h('p', { class: 'brand' }, h('img', { src: '/icon.png', alt: '', width: 28, height: 28 }), server),
    admin && h('nav', { 'aria-label': 'Sezioni' }, h('ul', {}, links.map(({ element }) => h('li', {}, element)))),
    h('div', { class: 'who' }, admin ? person : null, h('button', { type: 'button', class: 'quiet', onclick: async () => (await mayLeave()) && signOut() }, 'Esci')));

  let current = '';
  let leave = new AbortController();
  /** Quante modifiche si perderebbero andando via. */
  let pending = () => 0;
  const mayLeave = async () => !pending() || ask({
    title: 'Uscire senza salvare?', confirm: 'Esci senza salvare', danger: true, body: [h('p', {}, 'Ciò che hai cambiato in questa pagina andrà perso.')], run: async () => {},
  });

  async function navigate() {
    const wanted = location.hash || '#/';
    if (wanted === current) return;
    if (pending()) {
      // L'indirizzo torna quello della pagina che si sta ancora guardando, finché non si decide.
      history.replaceState(null, '', current);
      closeDialogs();
      if (!(await mayLeave())) return;
      pending = () => 0;
      location.hash = wanted;
      return;
    }
    show(wanted);
  }

  function show(/** @type {string} */ hash) {
    const found = admin ? route(hash) : { section: '', open: member, params: [], query: new URLSearchParams() };
    if (!found) return void (location.hash = '#/');
    leave.abort();
    leave = new AbortController();
    pending = () => 0;
    closeDialogs();
    current = hash;
    for (const { path, element } of links) {
      if (path === found.section) element.setAttribute('aria-current', 'page');
      else element.removeAttribute('aria-current');
    }
    const [back, title, actions] = [h('p', { class: 'back' }), h('h1', { tabindex: -1 }), h('div', { class: 'actions' })];
    const { signal: gone } = leave;
    /** @type {Page} */
    const page = {
      params: found.params, query: found.query, context, signal: gone, body: h('div'),
      heading(text, options = {}) {
        document.title = `${text} · ${context.server.name}`;
        title.textContent = text;
        if (options.back) swap(back, h('a', { href: options.back[0], id: 'indietro' }, options.back[1]));
        if (options.actions) swap(actions, ...options.actions);
      },
      onchange: (topics, work) => live.on(topics, work, gone),
      guard: (count) => {
        if (!gone.aborted) pending = count;
      },
    };
    main.replaceChildren(h('div', { class: 'title' }, back, title, actions), page.body);
    found.open(page);
    scrollTo(0, 0);
    // Su uno schermo stretto il menu scorre di lato: la voce della pagina aperta deve vedersi.
    links.find(({ path }) => path === found.section)?.element.scrollIntoView({ block: 'nearest', inline: 'center' });
    title.focus({ preventScroll: true });
  }

  const update = () => {
    server.textContent = context.server.name;
    person.textContent = context.me.display_name;
  };
  update();
  addEventListener('hashchange', navigate, { signal });
  addEventListener('beforeunload', (event) => {
    if (pending()) event.preventDefault();
  }, { signal });
  signal.addEventListener('abort', () => leave.abort());
  root.replaceChildren(h('div', { class: admin ? 'shell' : 'shell alone' }, menu, main));
  show(location.hash || '#/');
  return { update };
}
