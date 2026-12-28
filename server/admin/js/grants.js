// Livelli dei permessi: le parole con cui ragiona chi amministra, al posto dei quattro valori del contratto (API.md, 2.3).

/** @typedef {'none' | 'own' | 'all'} Reach */
/** @typedef {{ view: boolean, add: boolean, edit: Reach, delete: Reach }} Grant */
/** @typedef {'shared' | 'busy' | 'personal'} Scope */
/** @typedef {'files' | 'calendar' | 'expenses'} Area */
/** @typedef {{ userId: string, classId: string, grant: Grant }} Change */

/** @type {Grant} */
export const NOTHING = { view: false, add: false, edit: 'none', delete: 'none' };

/** @type {{ key: string, name: string, short: string, about: string, grant: Grant }[]} */
export const LEVELS = [
  { key: 'none', name: 'Nessun accesso', short: 'Nessuno', about: 'Non vede la classe né ciò che contiene.', grant: NOTHING },
  { key: 'read', name: 'Solo lettura', short: 'Lettura', about: 'Vede tutto, senza aggiungere né cambiare nulla.', grant: { view: true, add: false, edit: 'none', delete: 'none' } },
  { key: 'contribute', name: 'Collabora', short: 'Collabora', about: 'Vede tutto e aggiunge. Modifica ed elimina soltanto i propri elementi.', grant: { view: true, add: true, edit: 'own', delete: 'own' } },
  { key: 'edit', name: 'Modifica', short: 'Modifica', about: 'Come Collabora, e modifica anche gli elementi degli altri.', grant: { view: true, add: true, edit: 'all', delete: 'own' } },
  { key: 'full', name: 'Controllo completo', short: 'Completo', about: 'Aggiunge, modifica ed elimina tutto, di chiunque sia.', grant: { view: true, add: true, edit: 'all', delete: 'all' } },
];
export const CUSTOM = { key: 'custom', name: 'Personalizzato', short: 'Su misura', about: 'Una combinazione scelta a mano.' };

/**
 * Il permesso che vale davvero, con le regole del server: senza "vede" non resta nulla, e fuori dalle classi condivise
 * ognuno tocca soltanto i propri elementi, quindi "tutti" vale quanto "i propri".
 * @returns {Grant}
 */
export function effective(/** @type {Grant} */ grant, /** @type {Scope} */ scope = 'shared') {
  if (!grant.view) return NOTHING;
  const reach = (/** @type {Reach} */ r) => (scope !== 'shared' && r === 'all' ? 'own' : r);
  return { view: true, add: grant.add, edit: reach(grant.edit), delete: reach(grant.delete) };
}

export function sameGrant(/** @type {Grant} */ a, /** @type {Grant} */ b, /** @type {Scope} */ scope = 'shared') {
  const [x, y] = [effective(a, scope), effective(b, scope)];
  return x.view === y.view && x.add === y.add && x.edit === y.edit && x.delete === y.delete;
}

/** I livelli che hanno senso: in una classe personale o "Occupato", oltre Collabora non c'è altro. */
export const levelsFor = (/** @type {Scope} */ scope) => (scope === 'shared' ? LEVELS : LEVELS.slice(0, 3));

export const levelOf = (/** @type {Grant} */ grant, /** @type {Scope} */ scope = 'shared') =>
  levelsFor(scope).find((level) => sameGrant(level.grant, grant, scope)) ?? CUSTOM;

/** Il permesso di un livello, ridotto a ciò che la classe consente. */
export const grantOf = (/** @type {string} */ key, /** @type {Scope} */ scope = 'shared') => effective(LEVELS.find((level) => level.key === key)?.grant ?? NOTHING, scope);

/** Il permesso in una frase: "Vede i file di tutti, ne aggiunge, modifica ed elimina soltanto i propri." */
export function describe(/** @type {Grant} */ grant, /** @type {Area} */ area, /** @type {Scope} */ scope) {
  const g = effective(grant, scope);
  if (!g.view) return LEVELS[0].about;
  const [these, things] = /** @type {const} */ ({ files: ['i', 'file'], calendar: ['gli', 'appuntamenti'], expenses: ['le', 'spese'] })[area];
  const [own, others] = area === 'expenses' ? ['le proprie', 'quelle'] : ['i propri', 'quelli'];
  const sees = {
    shared: `Vede ${these} ${things} di tutti`,
    busy: 'Vede i propri appuntamenti e quando gli altri sono occupati',
    personal: `Vede soltanto ${own} ${things}`,
  }[scope];
  const reach = (/** @type {Reach} */ r) => (r === 'all' ? `${others} di tutti` : scope === 'shared' ? `soltanto ${own}` : own);
  const act = (/** @type {string} */ verb, /** @type {Reach} */ r) => (r === 'none' ? `non ${verb} nulla` : `${verb} ${reach(r)}`);
  let changes = `${act('modifica', g.edit)} ${g.delete === 'none' ? 'e' : 'ed'} ${act('elimina', g.delete)}`;
  if (g.edit === g.delete) changes = g.edit === 'none' ? 'non modifica e non elimina nulla' : `modifica ed elimina ${reach(g.edit)}`;
  return `${sees}, ${g.add ? 'ne aggiunge' : 'non ne aggiunge'}, ${changes}.`;
}

/**
 * Scrive un permesso appena salvato tra quelli già letti: chi non vede non ha una riga.
 * @param {any[]} rows
 * @param {'user_id' | 'class_id'} key
 * @param {string} id
 * @param {Grant} grant
 */
export function putGrant(rows, key, id, grant) {
  const at = rows.findIndex((row) => row[key] === id);
  if (at >= 0) rows.splice(at, 1);
  if (grant.view) rows.push({ [key]: id, ...grant });
}

/**
 * Le richieste con cui salvare: solo le righe cambiate, raggruppate per persona o per classe secondo ciò che ne richiede meno.
 * @param {Change[]} changes
 */
export function savePlan(changes) {
  const users = Map.groupBy(changes, (c) => c.userId);
  const classes = Map.groupBy(changes, (c) => c.classId);
  return classes.size < users.size
    ? [...classes].map(([id, rows]) => ({ path: `/admin/classes/${id}/grants`, grants: rows.map((c) => ({ user_id: c.userId, ...c.grant })), changes: rows }))
    : [...users].map(([id, rows]) => ({ path: `/admin/users/${id}/grants`, grants: rows.map((c) => ({ class_id: c.classId, ...c.grant })), changes: rows }));
}
