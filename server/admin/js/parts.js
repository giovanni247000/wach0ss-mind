import { ApiError, api } from './api.js';
import { messageOf, toast } from './dialogs.js';
import { h, swap, throttle } from './dom.js';
import { compare, number } from './format.js';
import { glyph, icon } from './icons.js';
import { initials } from './people.js';

// Pezzi che ritornano in più pagine.

/** @typedef {import('./dom.js').Child} Child */
/**
 * Ciò che una pagina riceve quando si apre.
 * - `params`: le parti variabili dell'indirizzo, già decodificate; `query`: ciò che segue il punto interrogativo
 * - `signal`: scatta andando altrove
 * - `heading`: il titolo e ciò che gli sta intorno. `back` è un ritorno, `path` il percorso (indirizzo e nome di ogni passo), `mark` un segno davanti, `about` una riga sotto, `actions` i comandi.
 *   Richiamata, cambia solo ciò che le si dà
 * - `layout`: `text` si legge (predefinito), `wide` usa tutta la larghezza, `fill` occupa esattamente lo schermo e scorre dentro
 * - `pane`: il nome e il contenuto del riquadro accanto al menu; su uno schermo stretto si apre con un pulsante
 * - `onroute`: con questo la pagina resta aperta quando cambia solo il resto del suo indirizzo, e lo viene a sapere qui
 * - `go`: va a un indirizzo; con `replace` senza lasciare un passo da ripercorrere tornando indietro
 * - `top`: in cima, con il fuoco sul titolo: come appena aperta
 * - `onchange`: avvisa delle modifiche, proprie e degli altri; `onrights`: persone, classi o permessi in `context` sono cambiati
 * - `guard`: dice quante modifiche si perderebbero uscendo
 * @typedef {{
 *   params: string[], query: URLSearchParams, context: Context, body: HTMLElement, signal: AbortSignal,
 *   heading: (title: string, options?: { back?: [href: string, label: string], path?: [href: string, label: string][], mark?: Child, about?: Child, actions?: Child[] }) => void,
 *   layout: (kind: 'text' | 'wide' | 'fill') => void,
 *   pane: (label: string, ...children: Child[]) => void,
 *   onroute: (work: (params: string[], query: URLSearchParams) => void) => void,
 *   go: (hash: string, options?: { replace?: boolean }) => void, top: () => void,
 *   onchange: (topics: string[], work: () => void) => void,
 *   onrights: (work: () => void) => void,
 *   guard: (count: () => number) => void,
 * }} Page
 */
/** @typedef {import('./people.js').User} User */
/** @typedef {import('./people.js').AdminUser} AdminUser */
/** @typedef {import('./classes.js').AdminClass} AdminClass */
/** @typedef {{ id: string, name: string, version: string, fingerprint: string, addresses: { local: string[], remote: string | null }, trash_days: number, allow_unclassified: boolean,
 *   features: { thumbnails: boolean, media: boolean, transcode: boolean } }} Server */
/** Una classe com'è per chi guarda: `grant` sono i suoi permessi. */
/** @typedef {{ id: string, area: import('./grants.js').Area, name: string, color: string, icon: string, description: string, scope: import('./grants.js').Scope, position: number,
 *   name_template: string | null, subclasses: { id: string, name: string }[], grant: import('./grants.js').Grant }} Class */
/**
 * Vale finché dura la sessione.
 * - `users`: tutte le persone, anche disattivate; `classes`: quelle dei file e del calendario che chi guarda può vedere, nell'ordine scelto; `expenseClasses`: quelle delle spese
 * - `invites`: si possono mostrare solo appena creati, perché il server ne conserva l'impronta
 * - `refresh`: rilegge persone, classi e permessi; succede da solo quando cambiano
 * - `mark`: il numero accanto a una voce del menu
 * - `onspace`: `me.used_bytes` è cambiato; `onrights` allora non chiama nessuno
 * - `signOut`: chiede, se c'è qualcosa da perdere, ed esce; `leave`: sul server la sessione non c'è più, si torna all'accesso con questo messaggio
 * @typedef {{
 *   me: User & { session_id: string, can: import('./people.js').Can, quota_bytes: number | null, used_bytes: number, notifications: { uploads: boolean, push: boolean } }, server: Server, users: User[], classes: Class[], expenseClasses: Class[],
 *   invites: Map<string, import('./people.js').Invite>, refresh: () => Promise<void>, onrights: (work: () => void, signal: AbortSignal) => void, onspace: (work: () => void, signal: AbortSignal) => void,
 *   live: import('./live.js').Live, signal: AbortSignal, prefs: import('./keep.js').Preferences, mark: (section: string, count: number) => void,
 *   uploads: import('./uploads.js').Uploads, player: import('./player.js').Player, signOut: () => Promise<void>, leave: (message: string) => void,
 * }} Context
 */

/** Il riquadro colorato di una classe, come nell'app. */
export const tile = (/** @type {{ color: string, icon: string }} */ klass) => h('span', { class: 'tile', style: { '--c': klass.color }, 'aria-hidden': true }, glyph(klass.icon));
/** Una classe in poco spazio, accanto a un file. */
export const chip = (/** @type {{ color: string, name: string }} */ klass) => h('span', { class: 'chip', style: { '--c': klass.color } }, klass.name);
export const avatar = (/** @type {{ color: string, display_name: string }} */ user) => h('span', { class: 'avatar', style: { '--c': user.color }, 'aria-hidden': true }, initials(user.display_name));

export const link = (/** @type {string} */ href, /** @type {Child[]} */ ...children) => h('a', { href }, ...children);

/**
 * Una voce del riquadro accanto al menu. `mark` è il nome di un'icona, o un elemento già pronto.
 * @param {{ href: string, label: string, mark?: string | Node, count?: number | null, current?: boolean, id?: string }} options
 */
export const paneLink = ({ href, label, mark, count, current = false, id }) =>
  h('a', { href, id, class: 'pane-link', 'aria-current': current ? 'page' : null }, typeof mark === 'string' ? icon(mark) : mark, h('span', { class: 'pane-label', dir: 'auto' }, label), !!count && h('span', { class: 'pane-count' }, number(count)));

/** Un gruppo di voci, con il suo titolo e un comando accanto. */
export const paneGroup = (/** @type {string} */ title, /** @type {Child} */ action, /** @type {Child[]} */ ...children) =>
  h('div', { class: 'pane-group' }, h('div', { class: 'pane-title' }, h('h2', {}, title), action), ...children);

/** Una parte di pagina: a sinistra di che cosa si tratta, a destra i comandi. */
export const section = (/** @type {string} */ title, /** @type {Child} */ about, /** @type {Child[]} */ ...children) =>
  h('section', { class: 'section' }, h('header', {}, h('h2', {}, title), about && h('p', { class: 'hint' }, about)), h('div', { class: 'section-body' }, ...children));

export const notice = (/** @type {'warn' | 'info'} */ kind, /** @type {Child[]} */ ...children) => h('div', { class: `notice ${kind}` }, ...children);

/** Righe grigie al posto di ciò che sta arrivando. */
export const skeleton = (/** @type {number} */ rows) =>
  h('div', { class: 'skeleton' }, h('p', { class: 'hidden-text' }, 'Caricamento'), Array.from({ length: rows }, () => h('div', { class: 'skeleton-row', 'aria-hidden': true }, h('i'), h('i'))));

export const empty = (/** @type {Child[]} */ ...children) => h('div', { class: 'state' }, children.map((child) => (typeof child === 'string' ? h('p', {}, child) : child)));

export const failure = (/** @type {unknown} */ error, /** @type {() => void} */ retry) =>
  h('div', { class: 'state', role: 'alert' }, h('p', {}, messageOf(error)), h('button', { type: 'button', onclick: retry }, 'Riprova'));

/** Tutto ciò che serve per decidere chi può fare che cosa: prima le persone attive, in ordine alfabetico; le classi nell'ordine scelto. */
export async function readRights(/** @type {AbortSignal} */ signal) {
  const [users, classes] = await Promise.all([api.get('/admin/users', signal), api.get('/admin/classes', signal)]);
  return { users: /** @type {AdminUser[]} */ (users.items).sort(byName), classes: /** @type {AdminClass[]} */ ([...classes.items, ...(classes.expense_classes ?? [])]) };
}
export const byName = (/** @type {User} */ a, /** @type {User} */ b) => Number(b.active) - Number(a.active) || compare(a.display_name, b.display_name);

/**
 * Riempie una parte di pagina con ciò che risponde il server: scheletro, contenuto, oppure errore con "Riprova".
 * Quando qualcun altro cambia qualcosa rilegge da sola, senza togliere ciò che si sta guardando. `draw` può rendere `undefined`
 * per lasciare tutto com'è: serve a non cancellare ciò che una persona sta scrivendo.
 * @template T
 * @param {Page} page
 * @param {{ topics?: string[], every?: number, rows?: number, read: (signal: AbortSignal) => Promise<T>, draw: (data: T) => Child | void }} options
 */
export function remote(page, { topics = [], every = 400, rows = 5, read, draw }) {
  const element = h('div', { 'aria-busy': true }, skeleton(rows));
  let latest = 0;
  /** Ciò che ha detto il server l'ultima volta. @type {{ data: T, text: string } | null} */
  let last = null;
  let took = 0;

  function redraw() {
    const content = last && draw(last.data);
    if (content !== undefined) swap(element, content);
  }
  /** @param {boolean} [live] */
  async function load(live) {
    const turn = ++latest;
    const overtaken = () => turn !== latest || page.signal.aborted;
    const start = performance.now();
    try {
      const data = await read(page.signal);
      took = performance.now() - start;
      if (overtaken()) return;
      const text = JSON.stringify(data);
      // Un segnale che qui non cambia nulla non deve chiudere il menu che una persona ha appena aperto.
      if (live && last?.text === text) return;
      last = { data, text };
      redraw();
    } catch (error) {
      if (overtaken()) return;
      // Se c'era già qualcosa resta lì: che il server non risponde lo dice la striscia in alto.
      if (!last || !(error instanceof ApiError)) swap(element, failure(error, restart));
      if (error instanceof ApiError && error.status === 403) void page.context.refresh(); // non amministra più
    }
    element.setAttribute('aria-busy', 'false');
  }
  function restart() {
    last = null;
    element.setAttribute('aria-busy', 'true');
    swap(element, skeleton(rows));
    void load();
  }
  // Se il server ci ha messo molto si aspetta di più: gli resta tempo per il resto.
  if (topics.length) page.onchange(topics, throttle(() => void (page.signal.aborted || load(true)), () => Math.max(every, Math.min(took * 5, 30_000))));
  void load();
  return { element, load, redraw, restart };
}

async function copy(/** @type {string} */ text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Alcuni browser negano gli appunti a un sito con un certificato proprio: si passa da un testo selezionato.
    const area = h('textarea', { class: 'hidden-text', readOnly: true, value: text });
    (document.querySelector('dialog') ?? document.body).append(area);
    area.select();
    const done = document.execCommand('copy');
    area.remove();
    return done;
  }
}
/** Copia negli appunti, e lo dice. */
export const copyText = async (/** @type {string} */ text) => ((await copy(text)) ? toast('Copiato') : toast('Il browser non permette di copiare: seleziona il testo e copialo a mano.', true));
/** @param {string} label @param {string} text @param {string} [kind] */
export const copyButton = (label, text, kind) => h('button', { type: 'button', class: kind, onclick: () => copyText(text) }, label);

/** Il codice QR di un link, disegnato dal server. */
export function qr(/** @type {string} */ data, /** @type {string} */ alt, /** @type {AbortSignal} */ signal) {
  const place = h('div', { class: 'qr' });
  void api.image(`/admin/qr?data=${encodeURIComponent(data)}`, signal).then(
    (blob) => {
      const src = URL.createObjectURL(blob);
      place.append(h('img', { src, alt, width: 220, height: 220, onload: () => URL.revokeObjectURL(src) }));
    },
    () => {
      if (!signal.aborted) place.append(h('p', { class: 'problem' }, 'Il codice QR non si può disegnare: usa il link.'));
    },
  );
  return place;
}

/** Il codice da confrontare con quello che mostra l'app. */
export const codeText = (/** @type {string} */ text) => h('strong', { class: 'code' }, text);
export const command = (/** @type {string} */ text) => h('div', { class: 'command' }, h('code', {}, text), copyButton('Copia', text, 'quiet'));
