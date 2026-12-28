import { api } from '../api.js';
import { isPrivate } from '../archive.js';
import { counted, number } from '../format.js';
import { byName } from '../parts.js';

// Che cosa succede quando qualcuno elimina il proprio account: chi resta ad amministrare, che cosa sparisce, che cosa passa ad altri. Solo regole e parole.

/** @typedef {import('../people.js').AdminUser} AdminUser */
/** @typedef {import('../parts.js').Context} Context */
/**
 * - `simple`: resta qualcun altro ad amministrare
 * - `heir`: nessun altro amministra, e una di queste persone deve prendere il posto
 * - `only`: non c'è nessun altro, e va via tutto l'archivio
 * - `blocked`: restano solo account disattivati o mai entrati, che non possono amministrare; prima vanno eliminati
 * @typedef {{ kind: 'simple' | 'only' } | { kind: 'heir' | 'blocked', people: AdminUser[] }} Departure
 */

/** @param {string} meId @param {AdminUser[]} users tutte le persone, anche chi se ne va @returns {Departure} */
export function departureOf(meId, users) {
  const others = users.filter(({ id }) => id !== meId).sort(byName);
  // Un invito non ancora accettato non conta: senza una password non si può amministrare.
  const ready = others.filter((user) => user.active && user.has_password);
  if (ready.some(({ role }) => role === 'admin')) return { kind: 'simple' };
  if (ready.length) return { kind: 'heir', people: ready };
  return others.length ? { kind: 'blocked', people: others } : { kind: 'only' };
}

/** Quante cose mie vedo solo io, e quante anche gli altri. `isPartial`: erano troppe per contarle tutte. @typedef {{ hidden: number, shared: number, isPartial?: boolean }} Tally */
/** Ciò che si è riusciti a contare. Gli appuntamenti e le spese no: il server li dà solo un periodo alla volta. @typedef {{ files: Tally | null, playlists: Tally | null }} Count */

/** Duecento file alla volta: oltre, il numero preciso non aiuta a decidere e il server avrebbe da fare. */
const PAGES = 50;

/** @param {Context} context @param {AbortSignal} signal @returns {Promise<Tally>} */
async function countFiles({ me, classes }, signal) {
  const tally = { hidden: 0, shared: 0, isPartial: true };
  let cursor = '';
  for (let page = 0; page < PAGES && tally.isPartial; page++) {
    const { items, next_cursor: next } = await api.get(`/files?owner=${me.id}&limit=200${cursor && `&cursor=${encodeURIComponent(cursor)}`}`, signal);
    for (const { class_ids: ids } of items) tally[isPrivate(classes, ids) ? 'hidden' : 'shared']++;
    cursor = next;
    tally.isPartial = !!next;
  }
  return tally;
}
/** @param {Context} context @param {AbortSignal} signal @returns {Promise<Tally>} */
async function countPlaylists({ me }, signal) {
  if (!me.can.music) return { hidden: 0, shared: 0 };
  const mine = (await api.get('/playlists', signal)).items.filter((/** @type {{ owner_id: string }} */ { owner_id: owner }) => owner === me.id);
  const shared = mine.filter((/** @type {{ shared: boolean }} */ playlist) => playlist.shared).length;
  return { hidden: mine.length - shared, shared };
}
/** I numeri aiutano a decidere, ma si può andare avanti anche senza. @param {Context} context @param {AbortSignal} signal @returns {Promise<Count>} */
export async function countMine(context, signal) {
  const [files, playlists] = await Promise.all([countFiles(context, signal).catch(() => null), countPlaylists(context, signal).catch(() => null)]);
  return { files, playlists };
}

/** I file che aspettano di partire da questo browser: se ce ne sono, una voce in più. */
export const waiting = (/** @type {number} */ n) => (!n ? [] : [n === 1 ? 'Un file che aspetta ancora di essere caricato da questo browser' : `${number(n)} file che aspettano ancora di essere caricati da questo browser`]);
/** Ciò che sparisce subito. @param {Count | null} count @returns {string[]} */
export function losses(count) {
  const files = count?.files;
  const playlists = count?.playlists?.hidden;
  return [
    `I tuoi file privati${!files || files.isPartial ? '' : files.hidden ? `: ${number(files.hidden)}` : ': ora non ne hai'}`,
    'Gli appuntamenti privati, quelli che gli altri vedono come “Occupato” e le spese private',
    playlists ? `Le tue cartelle e ${counted(playlists, 'playlist privata', 'playlist private')}` : 'Le tue cartelle e le playlist private',
  ];
}
/** Di che cosa si parla con "i contenuti condivisi". `null`: si sta ancora contando. */
export function sharedNote(/** @type {Count | null} */ count) {
  if (!count) return 'Conto i tuoi file…';
  const { files, playlists } = count;
  if (!files) return 'Sono i file, gli appuntamenti, le spese e le playlist che vedono anche altri.';
  const parts = [files.shared && `${files.isPartial ? 'più di ' : ''}${counted(files.shared, 'file', 'file')}`, playlists?.shared && counted(playlists.shared, 'playlist', 'playlist')].filter((part) => !!part);
  if (!parts.length) return 'Ora non hai file condivisi: la scelta vale per gli appuntamenti e le spese che vedono anche altri.';
  return `In questo momento: ${parts.join(' e ')}, oltre agli appuntamenti e alle spese che vedono anche altri.`;
}

/**
 * Ciò che sta per succedere, prima di chiedere la password.
 * @param {{ kind: Departure['kind'], username: string, server: string, shared: 'transfer' | 'delete', heir?: string | undefined }} options
 */
export function summary({ kind, username, server, shared, heir }) {
  if (kind === 'only') return `Stai per eliminare l'account ${username} e tutto l'archivio di ${server}.`;
  const rest = shared === 'delete' ? 'Anche i contenuti condivisi verranno eliminati.' : heir ? `I contenuti condivisi passano a ${heir}.` : 'I contenuti condivisi restano a chi amministra il server.';
  return `Stai per eliminare l'account ${username} da ${server}. ${rest}${heir ? ` Da quel momento lo amministra ${heir}.` : ''}`;
}

/** Va scritto per essere sicuri che lo si sia letto, non per mettere alla prova la tastiera: maiuscole, accenti e spazi ai lati non contano. */
export const isSameName = (/** @type {string} */ typed, /** @type {string} */ name) => typed.trim().localeCompare(name.trim(), 'it', { sensitivity: 'base' }) === 0;
