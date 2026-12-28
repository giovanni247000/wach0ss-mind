import { KINDS, reportedAt, sentence } from '../activity.js';
import { api } from '../api.js';
import { once, toastError } from '../dialogs.js';
import { h } from '../dom.js';
import { field, menu } from '../forms.js';
import { clock, dayTitle } from '../format.js';
import { byName, empty, link, remote } from '../parts.js';

/** @typedef {import('../activity.js').Activity} Activity */

const PAGE = 50;

/** Attività: chi ha fatto che cosa, dal più recente. */
export function activity(/** @type {import('../parts.js').Page} */ page) {
  page.heading('Attività');
  /** Le righe lette finora, e da dove si continua. @type {Activity[]} */
  let entries = [];
  /** @type {string | null} */
  let cursor = null;
  const names = new Map([[page.context.me.id, page.context.me.display_name]]);

  const startOver = () => {
    entries = [];
    view.restart();
  };
  const person = field({ name: 'person', label: 'Persona', input: menu({ options: [['', 'Tutti']] }), oninput: startOver });
  const kind = field({ name: 'kind', label: 'Che cosa', input: menu({ options: [['', 'Tutto'], ...KINDS] }), oninput: startOver });
  // Dalla panoramica si arriva qui per leggere proprio le segnalazioni.
  kind.value = KINDS.some(([key]) => key === page.query.get('tipo')) ? page.query.get('tipo') ?? '' : '';
  const query = (/** @type {string | null} */ from) =>
    `/admin/activity?${new URLSearchParams(Object.entries({ limit: String(PAGE), user: person.value, kind: kind.value, cursor: from ?? '' }).filter(([, value]) => value))}`;

  const view = remote(page, {
    topics: ['files', 'folders', 'calendar', 'expenses', 'playlists', 'classes', 'users'], every: 3000, rows: 8,
    read: async (signal) => {
      const [first, { users }] = await Promise.all([api.get(query(null), signal), api.get('/bootstrap', signal)]);
      return { first, users: /** @type {import('../people.js').User[]} */ (users).sort(byName) };
    },
    draw: ({ first, users }) => {
      for (const user of users) names.set(user.id, user.display_name);
      const [chosen, options] = [person.value, users.map((user) => h('option', { value: user.id }, user.display_name))];
      const listed = (/** @type {HTMLOptionElement[]} */ some) => some.map((option) => `${option.value} ${option.text}`).join('\n');
      if (listed(options) !== listed([...person.input.options].slice(1))) {
        person.input.replaceChildren(person.input.options[0], ...options);
        person.value = users.some((user) => user.id === chosen) ? chosen : '';
        // La persona scelta non c'è più: ciò che si è appena letto era solo suo, e il menu dice "Tutti".
        if (person.value !== chosen) return void startOver();
      }
      // Le pagine più vecchie già lette valgono ancora, se si riagganciano alla prima appena riletta.
      const joint = entries.findIndex((entry) => entry.id === first.items.at(-1)?.id);
      if (joint < 0) cursor = first.next_cursor;
      entries = joint < 0 ? first.items : [...first.items, ...entries.slice(joint + 1)];
      return list();
    },
  });

  function list() {
    const days = Map.groupBy(entries, (entry) => dayTitle(entry.at));
    const row = (/** @type {Activity} */ entry) => {
      const place = reportedAt(entry);
      return h('li', {}, h('time', { datetime: new Date(entry.at).toISOString() }, clock(entry.at)),
        h('span', {}, sentence(entry, (id) => names.get(id)).map((piece) => (piece.strong ? h('bdi', { class: 'name' }, piece.text) : piece.text)), place && [' ', link(place, 'Apri')]));
    };
    const onlyReports = kind.value === 'report';
    return [
      onlyReports && entries.length > 0 && h('p', { class: 'hint' }, 'Apri ciò che è stato segnalato: se non deve stare lì, puoi eliminarlo.'),
      ...[...days].map(([title, some]) => h('section', { class: 'day' }, h('h2', {}, title), h('ul', { class: 'log' }, some.map(row)))),
      !entries.length && (onlyReports && !person.value ? empty('Nessuna segnalazione. Chi trova qualcosa che non dovrebbe esserci sceglie “Segnala a chi amministra”, e tu lo leggi qui.')
        : empty(person.value || kind.value ? 'Niente da mostrare con questi filtri.' : 'Non è ancora successo nulla.')),
      cursor && foot,
    ];
  }

  const button = h('button', { type: 'button', id: 'altre', onclick: () => void more() }, 'Mostra le precedenti');
  // Sempre lo stesso: il pulsante non deve lasciare la pagina, con il fuoco, prima che `swap` guardi dov'è.
  const foot = h('div', { class: 'actions' }, button);
  const more = () => once(button, async () => {
    const from = cursor;
    const asked = query(from);
    try {
      const next = await api.get(asked, page.signal);
      if (cursor !== from || query(from) !== asked) return; // intanto l'elenco è ripartito da capo
      entries = [...entries, ...next.items];
      cursor = next.next_cursor;
      view.redraw();
    } catch (error) {
      if (!page.signal.aborted) toastError(error);
    }
  });

  page.body.append(h('div', { class: 'filters' }, person.element, kind.element), view.element);
}
