import { plain, sentence } from '../activity.js';
import { api } from '../api.js';
import { KINDS } from '../archive.js';
import { ask, toast } from '../dialogs.js';
import { diskNotices } from '../disks/notices.js';
import { h } from '../dom.js';
import { bytes, counted, duration, shortCode, when } from '../format.js';
import { icon } from '../icons.js';
import { backupState } from '../people.js';
import { avatar, tile, codeText, link, notice, qr, remote, section } from '../parts.js';

/** @typedef {{ count: number, bytes: number }} Amount */
/**
 * @typedef {{
 *   disk: { total: number, free: number }, files: Amount, trash: Amount, by_kind: (Amount & { kind: import('../archive.js').Kind })[], by_class: (Amount & { class_id: string })[], by_user: (Amount & { user_id: string })[],
 *   server: { version: string, node: string, platform: string, arch: string, started_at: number } & import('../people.js').Backup,
 * }} Stats
 */

/** Panoramica: lo spazio, la copia di sicurezza, che cosa c'è nell'archivio, come si collega un iPhone. */
export function overview(/** @type {import('../parts.js').Page} */ page) {
  page.heading('Panoramica');
  const archive = remote(page, {
    topics: ['files', 'users', 'classes', 'disks'], every: 5000, rows: 6,
    read: async (signal) => {
      const [stats, { users, classes }, reports, disks] = await Promise.all([
        api.get('/admin/stats', signal), api.get('/bootstrap', signal), api.get('/admin/activity?kind=report&limit=1', signal), api.get('/admin/disks', signal),
      ]);
      return {
        stats: /** @type {Stats} */ (stats), users, classes, report: /** @type {import('../activity.js').Activity | undefined} */ (reports.items[0]),
        disks: /** @type {import('../disks/state.js').Answer} */ (disks),
      };
    },
    draw: ({ stats, users, classes, report, disks }) => [
      report && reported(report, users),
      ...diskNotices(disks, stats.disk),
      space(stats, page.context.server.trash_days, () => archive.load()),
      contents(stats, classes, users),
    ],
  });
  const connection = remote(page, {
    topics: ['me'], rows: 3,
    read: (signal) => api.get('/admin/connection', signal),
    draw: (data) => connect(data, page.signal),
  });
  page.body.append(archive.element, connection.element);
}

const WEEK = 7 * 86_400_000;

/** Chi amministra deve accorgersi di una segnalazione senza andarla a cercare nel registro. @param {import('../activity.js').Activity} report @param {import('../people.js').User[]} users */
function reported(report, users) {
  if (Date.now() - report.at > WEEK) return null;
  return notice('warn', h('h2', {}, `L'ultima segnalazione, ${when(report.at)}`),
    h('p', {}, `${plain(sentence(report, (id) => users.find((user) => user.id === id)?.display_name))}`),
    h('p', {}, link('#/attivita?tipo=report', 'Vedi tutte le segnalazioni')));
}

function space(/** @type {Stats} */ { disk, files, trash, server }, /** @type {number} */ trashDays, /** @type {() => unknown} */ onempty) {
  const others = Math.max(0, disk.total - disk.free - files.bytes - trash.bytes);
  const width = (/** @type {number} */ n) => ({ '--w': `${disk.total ? Math.min(100, (n / disk.total) * 100).toFixed(2) : 0}%` });
  const emptyTrash = async () => {
    const done = await ask({
      title: 'Svuotare il cestino?', confirm: 'Svuota il cestino', danger: true,
      body: [h('p', {}, `${counted(trash.count, 'file sparisce', 'file spariscono')} per sempre, per tutti gli utenti (${bytes(trash.bytes)}). Non si può annullare.`),
        h('p', {}, 'Per vedere che cosa contiene ', link('#/file/cestino', 'apri il cestino'), '.')],
      run: () => api.delete('/trash'),
    });
    if (!done) return;
    toast('Cestino svuotato');
    onempty();
  };
  const row = (/** @type {string} */ kind, /** @type {string} */ name, /** @type {string} */ value, /** @type {import('../dom.js').Child} */ more = null) =>
    h('li', {}, h('span', { class: `key ${kind}`, 'aria-hidden': true }), h('span', {}, name), h('span', { class: 'number' }, value), more);
  return section('Spazio', `Mind ${server.version}, acceso da ${duration(Date.now() - server.started_at)}.`,
    h('p', { class: 'figure' }, bytes(disk.free), h('span', {}, ` liberi su ${bytes(disk.total)}`)),
    h('div', { class: 'bar', 'aria-hidden': true }, h('i', { class: 'files', style: width(files.bytes) }), h('i', { class: 'trash', style: width(trash.bytes) }), h('i', { class: 'others', style: width(others) })),
    h('ul', { class: 'keys' },
      row('files', 'File', `${counted(files.count, 'file', 'file')}, ${bytes(files.bytes)}`),
      row('trash', 'Cestino', `${counted(trash.count, 'file', 'file')}, ${bytes(trash.bytes)}`, trash.count > 0 && h('button', { type: 'button', class: 'quiet', onclick: emptyTrash }, 'Svuota…')),
      row('others', 'Altro sul disco', bytes(others))),
    h('p', { class: 'hint' }, `Ogni file resta nel cestino ${counted(trashDays, 'giorno', 'giorni')}, poi sparisce da solo. ${backupState(server).state === 'fresh' ? backupState(server).text : ''}`));
}

/**
 * Che cosa c'è nell'archivio, per classe, per tipo e per persona.
 * @param {Stats} stats
 * @param {{ id: string, name: string, color: string, icon: string }[]} classes
 * @param {import('../people.js').User[]} users
 */
function contents({ files, by_kind, by_class, by_user }, classes, users) {
  if (!files.count) return section('Archivio', null, h('p', {}, 'Non c\'è ancora nessun file. Si caricano in ', link('#/file', 'File'), ', da qui o dall\'app.'));
  /**
   * @param {string} title
   * @param {(Amount & { lead: Node, name: string, color?: string, href?: string })[]} rows
   */
  const table = (title, rows) => h('div', {}, h('h3', {}, title), h('ul', { class: 'shares' }, rows.sort((a, b) => b.bytes - a.bytes).map((row) =>
    h('li', {}, row.lead, row.href ? h('a', { href: row.href }, row.name) : h('span', { class: 'row-name' }, row.name), h('span', { class: 'number' }, `${counted(row.count, 'file', 'file')}, ${bytes(row.bytes)}`),
      h('span', { class: 'share', 'aria-hidden': true, style: { '--w': `${files.bytes ? Math.min(100, (row.bytes / files.bytes) * 100).toFixed(2) : 0}%`, '--c': row.color ?? 'var(--edge)' } })))));
  const classRows = by_class.flatMap((amount) => {
    const klass = classes.find((c) => c.id === amount.class_id);
    return klass && amount.count ? [{ ...amount, lead: tile(klass), name: klass.name, color: klass.color, href: `#/classi/${klass.id}` }] : [];
  });
  // Senza collegamento: qui contano anche i file privati degli altri, che la ricerca non mostra.
  const kindRows = by_kind.filter(({ count }) => count).map((amount) => ({ ...amount, lead: h('span', { class: 'thumb', 'aria-hidden': true }, icon(amount.kind)), name: KINDS[amount.kind][1] }));
  const userRows = by_user.flatMap((amount) => {
    const user = users.find((u) => u.id === amount.user_id);
    return user && amount.count ? [{ ...amount, lead: avatar(user), name: user.display_name, href: `#/utenti/${user.id}` }] : [];
  });
  return section('Archivio', 'Un file con due classi conta in tutte e due.', h('div', { class: 'pair' },
    table('Per classe', classRows), h('div', { class: 'pair' }, table('Per tipo', kindRows), table('Per persona', userRows))));
}

/** @param {{ addresses: { local: string[], remote: string | null }, fingerprint: string, pair_link: string }} data @param {AbortSignal} signal */
function connect({ addresses, fingerprint, pair_link }, signal) {
  return section('Collega un iPhone', h('span', {}, 'Per chi ha già nome utente e password. Per una persona nuova crea un invito in ', link('#/utenti', 'Utenti'), '.'),
    h('div', { class: 'connect' }, qr(pair_link, 'Codice QR per collegare l\'app a questo server', signal), h('div', {},
      h('ol', { class: 'steps' }, h('li', {}, 'Installa Wach0ss - Mind dall\'App Store.'), h('li', {}, 'Nella prima schermata tocca “Collega il mio server” e inquadra il codice.'), h('li', {}, 'Accedi con nome utente e password.')),
      h('p', {}, 'Se scrivi l\'indirizzo a mano, l\'app mostra un codice di sicurezza. Deve essere questo:'),
      codeText(shortCode(fingerprint)))),
    h('dl', { class: 'facts' },
      h('dt', {}, 'In casa'), h('dd', {}, addresses.local.length ? addresses.local.map((address) => h('span', { class: 'line' }, address)) : 'Nessun indirizzo trovato'),
      h('dt', {}, 'Da fuori'), h('dd', {}, addresses.remote ?? h('span', {}, 'Non raggiungibile. ', link('#/impostazioni', 'Come si attiva')))));
}
