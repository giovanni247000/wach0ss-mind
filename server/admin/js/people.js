import { DAY, counted, deadline, when } from './format.js';

// Persone: iniziali, nome utente, situazione. Solo regole e parole, niente schermate.

/** @typedef {import('./grants.js').Grant} Grant */
/** @typedef {{ id: string, username: string, display_name: string, color: string, role: 'admin' | 'member', active: boolean }} User */
/** @typedef {{ music: boolean, shared_playlists: boolean }} Can */
/**
 * @typedef {User & { can: Can, quota_bytes: number | null, used_bytes: number, grants: (Grant & { class_id: string })[], created_at: number,
 *   last_seen_at: number | null, has_password: boolean, invite_expires_at: number | null, session_count: number }} AdminUser
 */
/** @typedef {{ code: string, expires_at: number, link: string, web_link: string | null, message: string }} Invite */

/** Una o due iniziali, come nell'app. */
export function initials(/** @type {string} */ name) {
  const words = name.split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  return letters.map((word) => [...word][0]).join('').toLocaleUpperCase('it') || '?';
}

/** "Anna", "Anna e Marco", "Anna, Marco, Sofia e altre 4 persone". */
export function names(/** @type {User[]} */ users) {
  const shown = users.length > 4 ? users.slice(0, 3) : users;
  const rest = users.length - shown.length;
  return new Intl.ListFormat('it').format([...shown.map((user) => user.display_name), ...(rest ? [`altre ${rest} persone`] : [])]);
}

const USERNAME = /^[a-z0-9._-]{2,32}$/;
export const usernameProblem = (/** @type {string} */ username) =>
  USERNAME.test(username.trim().toLowerCase()) ? '' : 'Da 2 a 32 caratteri: lettere minuscole senza accenti, cifre, punto, trattino e trattino basso.';

/** Propone un nome utente libero: "marco", altrimenti "marco.bassi", altrimenti "marco2". '' se dal nome non si ricava nulla. */
export function proposeUsername(/** @type {string} */ name, /** @type {Iterable<string>} */ taken = []) {
  const used = new Set(taken);
  const words = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/ß/g, 'ss').replace(/ø/g, 'o').replace(/æ/g, 'ae')
    .split(/\s+/).map((word) => word.replace(/[^a-z0-9]/g, '')).filter(Boolean);
  const first = words[0] ?? '';
  const options = [first, words.length > 1 ? `${first}.${words[words.length - 1]}` : ''].map((option) => option.slice(0, 30)).filter((option) => option.length >= 2);
  const free = options.find((option) => !used.has(option));
  if (free || !options.length) return free ?? '';
  for (let n = 2; ; n++) if (!used.has(`${options[0]}${n}`)) return `${options[0]}${n}`;
}

/** Che cosa si può dire di una persona in una riga: `calm` è tutto a posto, gli altri chiedono attenzione. @returns {{ text: string, calm: boolean }} */
export function situation(/** @type {AdminUser} */ user, /** @type {number} */ now = Date.now()) {
  if (!user.active) return { text: 'Disattivato', calm: false };
  const invited = user.invite_expires_at !== null && user.invite_expires_at > now;
  if (!user.has_password) return { text: invited ? `Invito in attesa, scade ${on(deadline(/** @type {number} */ (user.invite_expires_at), now))}` : 'Invito scaduto', calm: false };
  if (invited) return { text: 'Nuovo invito in attesa', calm: false };
  if (user.last_seen_at === null) return { text: 'Nessun accesso finora', calm: true };
  if (now - user.last_seen_at < 10 * 60_000) return { text: 'In linea ora', calm: true };
  return { text: `Ultima attività ${on(when(user.last_seen_at, now))}`, calm: true };
}

/** "il 12 dicembre", ma "ieri alle 9". */
export const on = (/** @type {string} */ date) => (/^\d/.test(date) ? `${/^(8|11)\b/.test(date) ? 'l\'' : 'il '}${date}` : date);

/** @typedef {{ last_backup_at: number | null, nightly_backup: boolean }} Backup */

/**
 * Una copia fatta a mano dopo trenta giorni protegge ormai poco. Quella che parte da sola ogni notte, se manca da tre giorni, si è fermata.
 * @returns {{ state: 'missing' | 'old' | 'fresh', text: string }}
 */
export function backupState(/** @type {Backup} */ { last_backup_at: at, nightly_backup: isNightly }, /** @type {number} */ now = Date.now()) {
  if (at === null) return { state: 'missing', text: 'Non c\'è ancora una copia su un altro disco.' };
  const days = Math.max(0, Math.floor((now - at) / DAY));
  const old = now - at > (isNightly ? 3 : 30) * DAY;
  return { state: old ? 'old' : 'fresh', text: `L'ultima copia su un altro disco è di ${days === 0 ? when(at, now) : `${counted(days, 'giorno', 'giorni')} fa`}.` };
}

const GB = 1e9;
/** Quote proposte; il resto si scrive a mano. */
export const QUOTAS = [10, 50, 100, 250, 500, 1000].map((gb) => gb * GB);
export const toGigabytes = (/** @type {number} */ quota) => Math.round((quota / GB) * 10) / 10;
export const fromGigabytes = (/** @type {number} */ gb) => Math.round(gb * GB);
