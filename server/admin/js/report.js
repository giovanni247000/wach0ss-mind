import { api } from './api.js';
import { dialog, toast } from './dialogs.js';
import { h } from './dom.js';
import { choice, field, form } from './forms.js';

// "Segnala a chi amministra": per avvisare che una cosa messa da un'altra persona non dovrebbe stare lì (docs/API.md, 11).

const REASONS = [
  { value: 'inappropriate', label: 'È offensivo o inadatto' }, { value: 'privacy', label: 'Mostra dati o immagini di qualcuno senza permesso' },
  { value: 'rights', label: 'Usa contenuti di altri senza averne i diritti' }, { value: 'other', label: 'Altro motivo' },
];
const LONGEST = 500;

/**
 * @param {import('./parts.js').Context} context
 * @param {{ type: 'file' | 'event' | 'expense' | 'playlist', id: string, name: string, ownerId: string, occurrence?: string | null, mayBePrivate?: boolean }} what
 */
export async function report({ users, server }, { type, id, name, ownerId, occurrence, mayBePrivate = false }) {
  const owner = users.find((user) => user.id === ownerId);
  const sent = await dialog('Segnala a chi amministra', (close) => {
    const reason = choice({ name: 'reason', legend: 'Perché lo segnali?', required: 'Scegli un motivo.', options: REASONS });
    const note = field({ name: 'note', label: 'Aggiungi un dettaglio, se serve', input: h('textarea', { rows: 3, maxlength: LONGEST }) });
    return [h('p', { class: 'name' }, name), form({
      fields: [reason, note], submit: 'Invia', actions: [h('button', { type: 'button', onclick: () => close() }, 'Annulla')],
      send: async () => {
        await api.post('/reports', { type, id, reason: reason.value, note: note.value.trim() || null, ...(occurrence ? { occurrence } : {}) });
        close(true);
      },
    }, reason.element, note.element,
    h('p', { class: 'hint' }, owner?.role === 'admin' ? `La legge chi amministra “${server.name}”, insieme al tuo nome. Anche ${owner.display_name}, che l'ha messo.`
      : `La legge solo chi amministra “${server.name}”, insieme al tuo nome. Chi l'ha messo non riceve nessun avviso.`),
    mayBePrivate && h('p', { class: 'hint' }, 'Se l\'appuntamento è privato, la segnalazione non dice quale: scrivi qui che cosa non va.'))];
  });
  if (!sent) return;
  toast(`Segnalazione inviata. Ora la vede chi amministra “${server.name}”${mayBePrivate && owner?.role !== 'admin'
    ? '. Un appuntamento privato non può toglierlo, ma può parlarne con chi l\'ha messo, o togliere l\'accesso a quella persona.' : ', che può togliere ciò che hai segnalato.'}`);
}
