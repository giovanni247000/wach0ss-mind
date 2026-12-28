import { counted } from './format.js';
import { names } from './people.js';

// Classi: icone, chi vede che cosa, modello del nome. Solo regole e parole, niente schermate.

/** @typedef {import('./grants.js').Grant} Grant */
/** @typedef {import('./grants.js').Scope} Scope */
/** @typedef {import('./grants.js').Area} Area */
/**
 * @typedef {{ id: string, area: Area, name: string, color: string, icon: string, description: string, scope: Scope, position: number,
 *   name_template: string | null, subclasses: { id: string, name: string, item_count: number }[], default_grant: Grant, item_count: number, grants: (Grant & { user_id: string })[] }} AdminClass
 */

/** Le chiavi `icon` del contratto, con l'emoji che le disegna qui e il nome per chi non la vede. @type {Record<string, [string, string]>} */
export const ICONS = {
  document: ['📄', 'Documento'], invoice: ['🧾', 'Fattura'], contract: ['✍️', 'Contratto'], photo: ['📷', 'Foto'], video: ['🎬', 'Video'],
  music: ['🎵', 'Musica'], book: ['📖', 'Libro'], archive: ['🗄️', 'Archivio'], person: ['👤', 'Persona'], people: ['👥', 'Persone'],
  home: ['🏠', 'Casa'], work: ['💼', 'Lavoro'], studio: ['🏢', 'Studio'], school: ['🎓', 'Scuola'], health: ['🩺', 'Salute'],
  money: ['💳', 'Denaro'], car: ['🚗', 'Auto'], travel: ['✈️', 'Viaggi'], food: ['🍽️', 'Cucina'], sport: ['🏃', 'Sport'],
  heart: ['❤️', 'Cuore'], star: ['⭐', 'Stella'], lock: ['🔒', 'Lucchetto'], key: ['🔑', 'Chiave'], target: ['🎯', 'Obiettivo'],
  flag: ['🚩', 'Bandiera'], idea: ['💡', 'Idea'], tools: ['🛠️', 'Attrezzi'], project: ['📐', 'Progetto'], map: ['🗺️', 'Mappa'],
  chat: ['💬', 'Conversazione'], mail: ['✉️', 'Posta'], phone: ['📞', 'Telefono'], calendar: ['📅', 'Calendario'], clock: ['🕒', 'Orologio'],
  gift: ['🎁', 'Regalo'], pet: ['🐾', 'Animali'], plant: ['🌿', 'Piante'], code: ['💻', 'Codice'], box: ['📦', 'Scatola'],
};
export const emoji = (/** @type {string} */ icon) => ICONS[icon]?.[0] ?? '🏷️';

/** Gli stessi colori proposti dall'app: distinguibili tra loro in chiaro, in scuro e per chi è daltonico. @type {[string, string][]} */
export const PALETTE = [
  ['#0B6B74', 'Petrolio'], ['#2E7DD1', 'Blu'], ['#5B5BD6', 'Indaco'], ['#A24BC4', 'Viola'], ['#D6447A', 'Rosa'], ['#D9483B', 'Rosso'],
  ['#E07A1F', 'Arancio'], ['#C99A06', 'Ocra'], ['#5E9C2B', 'Verde'], ['#1F9D6B', 'Smeraldo'], ['#6B7785', 'Grigio'], ['#8A6A4F', 'Marrone'],
];

export const AREAS = /** @type {const} */ ({
  files: { title: 'Classi dei file', one: 'file', many: 'file' },
  calendar: { title: 'Classi del calendario', one: 'appuntamento', many: 'appuntamenti' },
  expenses: { title: 'Classi delle spese', one: 'spesa', many: 'spese' },
});
/** Le spese sono femminili, i file e gli appuntamenti no. */
export const ending = (/** @type {Area} */ area, /** @type {string} */ his, /** @type {string} */ hers) => (area === 'expenses' ? hers : his);

/**
 * Chi vede che cosa, spiegato a chi sceglie. `widening` e `narrowing` dicono che cosa succede arrivandoci da una classe più chiusa o più aperta.
 * @type {Record<Area, { value: Scope, label: string, about: string, widening?: string, narrowing?: string }[]>}
 */
export const SCOPES = {
  files: [
    { value: 'shared', label: 'Condivisa', about: 'Chi ha il permesso vede i file di tutti.', widening: 'Appena salvi, chi può usarla vedrà anche i file che ci hai messo tu.' },
    {
      value: 'personal', label: 'Personale', about: 'Ognuno vede soltanto i propri file. Può aprirli anche chi amministra il server.',
      narrowing: 'Appena salvi ognuno vedrà soltanto i propri file; quelli degli altri li potrà aprire solo chi amministra il server.',
    },
  ],
  calendar: [
    {
      value: 'shared', label: 'Condivisa', about: 'Chi ha il permesso vede gli appuntamenti di tutti, con tutti i dettagli.',
      widening: 'Appena salvi, chi può usarla vedrà anche gli appuntamenti che ci hai messo tu, con tutti i dettagli.',
    },
    {
      value: 'busy', label: 'Occupato', about: 'Gli altri vedono solo “Occupato” e l\'orario. Titolo, luogo e note non li vede nemmeno chi amministra il server.',
      widening: 'Appena salvi, chi può usarla vedrà “Occupato” negli orari dei tuoi appuntamenti.',
      narrowing: 'Appena salvi, degli appuntamenti degli altri si vedranno solo “Occupato” e l\'orario. Vale anche per te.',
    },
    {
      value: 'personal', label: 'Personale', about: 'Ognuno vede soltanto i propri appuntamenti. Quelli degli altri non li vede nemmeno chi amministra il server.',
      narrowing: 'Appena salvi ognuno vedrà soltanto i propri appuntamenti. Vale anche per te.',
    },
  ],
  expenses: [
    { value: 'shared', label: 'Condivisa', about: 'Chi ha il permesso vede le spese di tutti, con gli importi.', widening: 'Appena salvi, chi può usarla vedrà anche le spese che ci hai messo tu, con gli importi.' },
    {
      value: 'personal', label: 'Personale', about: 'Ognuno vede soltanto le proprie spese. Quelle degli altri non le vede nemmeno chi amministra il server.',
      narrowing: 'Appena salvi ognuno vedrà soltanto le proprie spese. Vale anche per te.',
    },
  ],
};
const optionOf = (/** @type {Area} */ area, /** @type {Scope} */ scope) => SCOPES[area].find(({ value }) => value === scope);

/** Le stesse cose in poche parole, accanto al nome della classe. Che i file li può aprire anche chi amministra lo dice già `SCOPES`, dove si sceglie. */
export function scopeNote(/** @type {{ scope: Scope, area?: Area }} */ { scope, area = 'files' }) {
  if (scope === 'shared') return 'Condivisa';
  if (scope === 'busy') return 'Gli altri vedono solo “Occupato”';
  return `Ognuno vede soltanto ${ending(area, 'i propri', 'le proprie')}`;
}

/** Quanti elementi contiene. Degli appuntamenti e delle spese private degli altri il server non dice nemmeno il numero. */
export function contents(/** @type {{ area: Area, scope: Scope, item_count: number }} */ { area, scope, item_count }) {
  const text = counted(item_count, AREAS[area].one, AREAS[area].many);
  return hidesItems({ area, scope }) ? `${text} ${item_count === 1 ? ending(area, 'tuo', 'tua') : ending(area, 'tuoi', 'tue')}` : text;
}
export const hidesItems = (/** @type {{ area: Area, scope: Scope }} */ { area, scope }) => area !== 'files' && scope !== 'shared';

const PRIVACY = { shared: 0, busy: 1, personal: 2 };
/** Restringere si può sempre; allargare pubblicherebbe ciò che è nato privato, e il server lo permette solo se non c'è nulla di altri. */
export const isWider = (/** @type {Scope} */ from, /** @type {Scope} */ to) => PRIVACY[to] < PRIVACY[from];

/**
 * Le classi in cui si possono spostare gli elementi di quella che si elimina: mai una più aperta, o diventerebbero pubblici.
 * @template {{ id: string, area: Area, scope: Scope }} T
 * @param {T[]} classes
 * @param {{ id: string, area: Area, scope: Scope }} from
 */
export const destinations = (classes, from) => classes.filter((c) => c.area === from.area && c.id !== from.id && !isWider(from.scope, c.scope));

/** Che cosa succede cambiando chi vede che cosa, da dire prima di salvare. */
export function scopeChange(/** @type {Area} */ area, /** @type {Scope} */ from, /** @type {Scope} */ to) {
  if (from === to) return '';
  return isWider(from, to)
    ? `${optionOf(area, to)?.widening} Se contiene qualcosa di altre persone non si può aprire: è nato privato.`
    : `${optionOf(area, to)?.narrowing} Poi si potrà riaprire solo se non contiene nulla di altre persone.`;
}

/**
 * Che cosa cambia per le persone quando il contenuto di una classe passa a un'altra: chi comincia a vederlo e chi smette (API.md, 2.3).
 * Chi amministra non c'è: i permessi non lo riguardano.
 * @param {AdminClass} from
 * @param {AdminClass} to
 * @param {import('./people.js').User[]} users
 */
export function afterMoving(from, to, users) {
  const sees = (/** @type {AdminClass} */ klass, /** @type {string} */ userId) => klass.grants.some((grant) => grant.user_id === userId && grant.view);
  const members = users.filter((user) => user.role === 'member' && user.active);
  const gain = members.filter(({ id }) => sees(to, id) && !sees(from, id));
  const lose = members.filter(({ id }) => sees(from, id) && !sees(to, id));
  const things = `${ending(from.area, 'questi', 'queste')} ${AREAS[from.area].many}`;
  const notes = [];
  if (to.scope !== from.scope) notes.push(`“${to.name}” è più riservata. ${optionOf(to.area, to.scope)?.about}`);
  if (gain.length && to.scope === 'shared') notes.push(`${names(gain)} ${gain.length === 1 ? 'comincerà' : 'cominceranno'} a vedere ${things}.`);
  if (gain.length && to.scope === 'busy') notes.push(`${names(gain)} ${gain.length === 1 ? 'vedrà' : 'vedranno'} “Occupato” negli orari di ${things}.`);
  if (lose.length) {
    const one = lose.length === 1;
    const except = { files: `, tranne quelli che hanno anche un'altra classe che ${one ? 'può' : 'possono'} vedere`, calendar: `, tranne quelli per cui ${one ? 'ha' : 'hanno'} un invito`, expenses: '' }[from.area];
    notes.push(`${names(lose)} non ${one ? 'vedrà' : 'vedranno'} più ${things}, nemmeno ${ending(from.area, 'i propri', 'le proprie')}${except}.`);
  }
  return notes;
}

/** Segnaposto del modello del nome (API.md, 5.4). @type {[string, string][]} */
export const PLACEHOLDERS = [
  ['{nome}', 'nome originale'], ['{classe}', 'nome della classe'], ['{data}', 'giorno del file'], ['{anno}', 'anno'], ['{mese}', 'mese'], ['{utente}', 'chi carica'],
];

/** Perché un modello non va bene, o '' se va bene. Le stesse regole del server: una graffa da sola è un carattere come gli altri. */
export function templateProblem(/** @type {string} */ template) {
  const tokens = template.match(/\{[^{}]*\}/g) ?? [];
  const unknown = tokens.find((token) => !PLACEHOLDERS.some(([key]) => key === token));
  if (unknown) return `“${unknown}” non è un segnaposto: usa quelli qui sotto.`;
  if (/[/\\]/.test(template)) return 'Nel nome di un file non possono esserci barre.';
  if (!tokens.length) return 'Senza segnaposto tutti i file avrebbero lo stesso nome: aggiungi almeno {nome}.';
  return '';
}

/** Il nome che prenderebbe un file d'esempio. */
export function templateExample(/** @type {string} */ template, /** @type {{ className: string, userName: string, now?: number }} */ { className, userName, now = Date.now() }) {
  const day = new Intl.DateTimeFormat('sv-SE').format(now);
  /** @type {Record<string, string>} */
  const values = { '{nome}': 'Bolletta luce', '{classe}': className, '{data}': day, '{anno}': day.slice(0, 4), '{mese}': day.slice(5, 7), '{utente}': userName };
  return `${template.replace(/\{[a-z]+\}/g, (key) => values[key] ?? key).trim()}.pdf`;
}

/** Le classi che crea il server alla prima configurazione (API.md, 3), con le sue icone. @type {{ area: Area, icon: string, name: string, scope: Scope }[]} */
export const STARTERS = [
  { area: 'files', icon: 'document', name: 'Documenti', scope: 'shared' }, { area: 'files', icon: 'invoice', name: 'Fatture', scope: 'shared' },
  { area: 'files', icon: 'photo', name: 'Foto', scope: 'shared' }, { area: 'files', icon: 'video', name: 'Video', scope: 'shared' },
  { area: 'files', icon: 'music', name: 'Musica', scope: 'shared' }, { area: 'files', icon: 'person', name: 'Personale', scope: 'personal' },
  { area: 'calendar', icon: 'lock', name: 'Privato', scope: 'busy' }, { area: 'calendar', icon: 'studio', name: 'Studio', scope: 'shared' },
  { area: 'calendar', icon: 'target', name: 'Obiettivo', scope: 'shared' },
  { area: 'expenses', icon: 'home', name: 'Casa', scope: 'shared' }, { area: 'expenses', icon: 'car', name: 'Auto', scope: 'shared' }, { area: 'expenses', icon: 'work', name: 'Lavoro', scope: 'shared' },
];
