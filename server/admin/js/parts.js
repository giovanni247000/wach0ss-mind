import { ApiError, api } from './api.js';
import { emoji } from './classes.js';
import { messageOf, toast } from './dialogs.js';
import { h, swap, throttle } from './dom.js';
import { compare } from './format.js';
import { initials } from './people.js';

// Pezzi che ritornano in più pagine.

/** @typedef {import('./dom.js').Child} Child */
/**
 * Ciò che una pagina riceve quando si apre.
 * @typedef {{
 *   params: string[], query: URLSearchParams, context: Context, body: HTMLElement,
 *   signal: AbortSignal,
 *   heading: (title: string, options?: { back?: [href: string, label: string], actions?: Child[] }) => void,
 *   onchange: (topics: string[], work: () => void) => void,
 *   guard: (count: () => number) => void,
 * }} Page `signal` scatta andando altrove, `onchange` avvisa delle modifiche fatte da altri, `guard` dice quante modifiche si perderebbero uscendo
 */
/** @typedef {import('./people.js').User} User */
/** @typedef {import('./people.js').AdminUser} AdminUser */
/** @typedef {import('./classes.js').AdminClass} AdminClass */
/** @typedef {{ id: string, name: string, version: string, fingerprint: string, addresses: { local: string[], remote: string | null }, trash_days: number, allow_unclassified: boolean }} Server */
/** Vale finché dura la sessione. Gli inviti si possono mostrare solo appena creati: il server ne conserva l'impronta. `refresh` rilegge nome e ruolo. */
/** @typedef {{ me: User & { session_id: string }, server: Server, invites: Map<string, import('./people.js').Invite>, refresh: () => Promise<void> }} Context */

export const badge = (/** @type {{ color: string, icon: string }} */ klass) => h('span', { class: 'badge', style: { '--c': klass.color }, 'aria-hidden': true }, emoji(klass.icon));
export const avatar = (/** @type {{ color: string, display_name: string }} */ user) => h('span', { class: 'avatar', style: { '--c': user.color }, 'aria-hidden': true }, initials(user.display_name));

export const link = (/** @type {string} */ href, /** @type {Child[]} */ ...children) => h('a', { href }, ...children);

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
  return { users: /** @type {AdminUser[]} */ (users.items).sort(byName), classes: /** @type {AdminClass[]} */ (classes.items) };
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
/** @param {string} label @param {string} text @param {string} [kind] */
export const copyButton = (label, text, kind) =>
  h('button', { type: 'button', class: kind, onclick: async () => ((await copy(text)) ? toast('Copiato') : toast('Il browser non permette di copiare: seleziona il testo e copialo a mano.', true)) }, label);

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
