import { ApiError, api, session } from './api.js';
import { closeDialogs } from './dialogs.js';
import { h } from './dom.js';
import { Live } from './live.js';
import { login, setup } from './pages/enter.js';
import { failure, skeleton } from './parts.js';
import { openShell } from './shell.js';

// Avvio: da configurare, da accedere, o dentro.

const root = /** @type {HTMLElement} */ (document.getElementById('app'));
/** Scatta quando ciò che si vede non vale più: si esce, si entra, cambia il ruolo. */
let turn = new AbortController();

async function start(/** @type {string} */ message = '') {
  turn.abort();
  turn = new AbortController();
  const { signal } = turn;
  closeDialogs();
  root.replaceChildren(h('main', { class: 'gate' }, skeleton(3)));
  try {
    if (session.open) enter(await api.get('/bootstrap', signal), signal);
    else await gate(message, signal);
  } catch (error) {
    // Con `unauthorized` è già ripartito tutto da `session.onend`.
    if (signal.aborted) return;
    if (error instanceof ApiError && error.code === 'setup_required') {
      session.end();
      return void start();
    }
    root.replaceChildren(h('main', { class: 'gate' }, failure(error, () => void start(message))));
  }
}

async function gate(/** @type {string} */ message, /** @type {AbortSignal} */ signal) {
  const info = await api.get('/info', signal);
  if (signal.aborted) return;
  const onenter = () => void start();
  const { element, focus } = info.needs_setup ? setup({ onenter, onlate: (text) => void start(text), signal }) : login({ name: info.name, message, onenter });
  root.replaceChildren(element);
  focus();
}

function enter(/** @type {any} */ bootstrap, /** @type {AbortSignal} */ signal) {
  if (signal.aborted) return;
  const lost = h('p', { class: 'lost', role: 'status', hidden: true }, 'Il server non risponde. Appena torna, la pagina si aggiorna da sola.');
  /** @type {import('./parts.js').Context} */
  const context = {
    me: bootstrap.me, server: bootstrap.server, invites: new Map(),
    async refresh() {
      const role = context.me.role;
      const next = await api.get('/bootstrap', signal).catch(() => null);
      if (!next || signal.aborted) return;
      Object.assign(context.me, next.me);
      Object.assign(context.server, next.server);
      if (next.me.role === role) return shell.update();
      void start();
    },
  };
  const live = new Live((connected) => {
    lost.hidden = connected;
  });
  signal.addEventListener('abort', () => live.stop());
  live.on(['me'], () => void context.refresh(), signal);
  const place = h('div');
  root.replaceChildren(lost, place);
  const shell = openShell(place, context, live, signOut, signal);
}

function signOut() {
  // Il gettone si butta comunque; se il server non risponde la sessione scadrà da sola.
  void api.post('/auth/logout').catch(() => {});
  session.end();
  void start('Hai chiuso la sessione.');
}

// Con un browser di qualche anno fa il pannello si fermerebbe a metà senza dire perché.
if ('any' in AbortSignal && 'groupBy' in Map && 'canParse' in URL) {
  session.onend = (message) => void start(message);
  void start();
} else {
  root.replaceChildren(h('main', { class: 'gate' }, h('h1', {}, 'Wach0ss - Mind'), h('p', {}, 'Questo browser è troppo vecchio per il pannello. Aggiornalo, oppure usa una versione recente di Chrome, Edge, Firefox o Safari.')));
}
