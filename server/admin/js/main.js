import { ApiError, api, session } from './api.js';
import { closeDialogs } from './dialogs.js';
import { h, throttle } from './dom.js';
import { counted } from './format.js';
import { preferences } from './keep.js';
import { forgetLinks } from './links.js';
import { Live } from './live.js';
import { login, setup } from './pages/enter.js';
import { failure, skeleton } from './parts.js';
import { invitation, mayUse } from './profile/invite.js';
import { openShell } from './shell.js';
import { wear } from './themes.js';
import { forgetThumbs } from './thumbs.js';

// Avvio: da configurare, da accedere, con un invito, o dentro.

wear();
const root = /** @type {HTMLElement} */ (document.getElementById('app'));
/** Da dove si comincia. */
const HOME = '#/file';
/** Scatta quando ciò che si vede non vale più: si esce, si entra, cambia il ruolo. */
let turn = new AbortController();
/** Chi è dentro adesso. @type {import('./parts.js').Context | null} */
let inside = null;
/** Il codice di un invito aperto con il suo collegamento, finché non lo si è usato. */
let invited = '';

async function start(/** @type {string} */ message = '') {
  turn.abort();
  turn = new AbortController();
  const { signal } = turn;
  inside = null;
  closeDialogs();
  forgetLinks();
  forgetThumbs();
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
  const { needs_setup: isNew, name } = await api.get('/info', signal);
  if (signal.aborted) return;
  const show = (/** @type {{ element: HTMLElement, focus: () => void }} */ { element, focus }) => {
    root.replaceChildren(element);
    focus();
  };
  const onenter = () => void start();
  const code = invited;
  invited = '';
  if (isNew) return show(setup({ onenter: () => begin(), onlate: (text) => void start(text), signal }));
  const access = (/** @type {string} */ text) => show(login({ name, message: text, onenter, oninvite: () => invite(''), signal }));
  const invite = (/** @type {string} */ given) => show(invitation({ name, code: given, onenter, onback: () => access(''), signal }));
  if (code) invite(code);
  else access(message);
}

function enter(/** @type {any} */ bootstrap, /** @type {AbortSignal} */ signal) {
  if (signal.aborted) return;
  const lost = h('p', { class: 'lost', role: 'status', hidden: true });
  const live = new Live((connected) => {
    lost.hidden = connected;
    if (!connected) lost.textContent = live.expected ?? 'Il server non risponde. Appena torna, la pagina si aggiorna da sola.';
  });
  signal.addEventListener('abort', () => live.stop());
  /** Chi vuole sapere quando cambiano persone, classi o permessi. @type {Set<() => void>} */
  const listeners = new Set();
  /** Chi mostra quanto spazio si usa. @type {Set<() => void>} */
  const gauges = new Set();
  /** Lo spazio usato cambia a ogni file che arriva: se contasse come il resto, si ridisegnerebbe tutto sotto le mani di chi sta scegliendo. */
  const rights = (/** @type {unknown} */ data) => JSON.stringify(data, (key, value) => (key === 'used_bytes' ? undefined : value));
  let known = rights(bootstrap);
  const listen = (/** @type {Set<() => void>} */ all, /** @type {() => void} */ work, /** @type {AbortSignal} */ gone) => {
    all.add(work);
    gone.addEventListener('abort', () => all.delete(work), { once: true });
  };
  /** Quante volte si è chiesto, e l'ultima risposta usata: se due arrivano al contrario, quella di prima è già vecchia. */
  let [asked, used] = [0, 0];
  const context = /** @type {import('./parts.js').Context} */ ({
    me: bootstrap.me, server: bootstrap.server, users: bootstrap.users, classes: bootstrap.classes, expenseClasses: bootstrap.expense_classes ?? [], invites: new Map(), prefs: preferences(bootstrap.me.id), live, signal,
    async refresh() {
      const turn = ++asked;
      const next = await api.get('/bootstrap', signal).catch(() => null);
      // Una più nuova ancora in viaggio non toglie valore a questa: può perdersi, e chi l'aspetta conta di trovarla usata.
      if (!next || signal.aborted || turn < used) return;
      used = turn;
      const isUsedNew = next.me.used_bytes !== context.me.used_bytes;
      Object.assign(context.me, next.me);
      const now = rights(next);
      const isNew = now !== known;
      if (isNew) {
        known = now;
        Object.assign(context.server, next.server);
        context.users = next.users;
        context.classes = next.classes;
        context.expenseClasses = next.expense_classes ?? [];
      }
      for (const work of [...(isNew ? listeners : []), ...(isUsedNew ? gauges : [])]) work();
    },
    onrights: (work, gone) => listen(listeners, work, gone),
    onspace: (work, gone) => listen(gauges, work, gone),
  });
  context.leave = (message) => {
    session.end();
    begin(message);
  };
  live.on(['me', 'users', 'classes'], throttle(() => void (signal.aborted || context.refresh()), () => 100), signal);
  openShell(root, context, lost, signOut);
  inside = context;
  if (invited) void offer(context);
}

/** Da capo: l'indirizzo che si guardava era di chi è appena uscito, o di prima che ci fosse un server. */
function begin(/** @type {string} */ message = '') {
  history.replaceState(null, '', HOME);
  void start(message);
}

function signOut() {
  // Il gettone si butta comunque; se il server non risponde la sessione scadrà da sola.
  void api.post('/auth/logout').catch(() => {});
  session.end();
  begin('Hai chiuso la sessione.');
}

/** `#/invito/{codice}`: il codice vale come una chiave, e non resta nell'indirizzo né tra i passi del browser. `back` è l'indirizzo che torna al suo posto. */
function takeInvite(/** @type {string} */ back) {
  const code = /^#\/invito\/([\w-]+)/.exec(location.hash)?.[1];
  if (!code) return false;
  history.replaceState(null, '', back);
  invited = code;
  return true;
}
/** Un invito aperto da chi è già dentro. */
async function offer(/** @type {import('./parts.js').Context} */ context) {
  const code = invited;
  invited = '';
  if (!(await mayUse(context, code))) return;
  invited = code;
  await context.signOut();
  // Ha preferito restare, per finire ciò che era a metà.
  if (!context.signal.aborted) invited = '';
}

// Con un browser di qualche anno fa la pagina si fermerebbe a metà senza dire perché.
if ('any' in AbortSignal && 'groupBy' in Map && 'canParse' in URL && 'showPopover' in HTMLElement.prototype) {
  session.onend = (message) => {
    // Rientrando non se ne troverebbe traccia, e si crederebbe che siano arrivati.
    const left = inside?.uploads.active() ?? 0;
    void start(left ? `${message} ${counted(left, 'file non è arrivato', 'file non sono arrivati')} al server: dopo l'accesso ${left === 1 ? 'caricalo' : 'caricali'} di nuovo.` : message);
  };
  // Prima della cornice, che un indirizzo così non lo conosce.
  addEventListener('hashchange', ({ oldURL }) => {
    if (!takeInvite(new URL(oldURL).hash || HOME)) return;
    if (inside) void offer(inside);
    else void start();
  });
  takeInvite(HOME);
  void start();
} else {
  root.replaceChildren(h('main', { class: 'gate' }, h('h1', {}, 'Wach0ss - Mind'), h('p', {}, 'Questo browser è troppo vecchio per Mind. Aggiornalo, oppure usa una versione recente di Chrome, Edge, Firefox o Safari.')));
}
