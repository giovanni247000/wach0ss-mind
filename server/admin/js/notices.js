import { api } from './api.js';
import { attempt, problemLine } from './dialogs.js';
import { h, swap, throttle } from './dom.js';
import { when } from './format.js';
import { notice } from './parts.js';

// Gli avvisi di chi amministra, per chi usa Mind dal computer: in cima alla pagina, finché non si è premuto «Ho letto».

/** @typedef {{ id: string, kind: 'notice' | 'upload', title: string, body: string, urgent: boolean, created_at: number, read_at: number | null }} Notice */

/** @param {import('./parts.js').Context} context @returns {HTMLElement} da mettere in ogni pagina, sotto il titolo */
export function openNotices({ live, signal }) {
  const element = h('section', { class: 'received', 'aria-label': 'Avvisi', hidden: true });
  /** Già letti da qui: il server lo saprà tra un attimo. @type {Set<string>} */
  const read = new Set();
  /** @type {Notice[]} */
  let items = [];
  const draw = () => {
    // Le notizie dei caricamenti sono fatte per l'iPhone: qui i file nuovi si vedono da sé.
    const unread = items.filter((item) => item.kind === 'notice' && item.read_at === null && !read.has(item.id));
    element.hidden = !unread.length;
    swap(element, unread.map((item) => {
      const problem = problemLine();
      const button = h('button', {
        type: 'button', id: `letto-${item.id}`,
        onclick: async () => {
          if (!(await attempt(button, problem, () => api.post('/notices/read', { ids: [item.id] })))) return;
          read.add(item.id);
          draw();
        },
      }, 'Ho letto');
      return notice(item.urgent ? 'warn' : 'info', h('h2', {}, item.title), h('p', { class: 'sent-text' }, item.body), problem, h('div', { class: 'actions' }, button, h('span', { class: 'hint' }, when(item.created_at))));
    }));
  };
  live.on(['notices'], throttle(async () => {
    const answer = await api.get('/notices', signal).catch(() => null);
    if (!answer || signal.aborted) return;
    items = answer.items;
    draw();
  }, () => 300), signal);
  return element;
}
