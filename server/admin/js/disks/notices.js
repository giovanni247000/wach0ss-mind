import { h } from '../dom.js';
import { DAY, bytes, counted, daysBetween, number } from '../format.js';
import { command, link } from '../parts.js';
import { backupState } from '../people.js';
import { start, told } from './job-words.js';
import { note } from './pieces.js';
import { isActive } from './state.js';
import { bestFor } from './use.js';
import { diskWith, doubleOf, homeOf, hostOf, knownAs, lacking, nameOf, ofDate, someOf, swapOf } from './words.js';

// Ciò di cui chi amministra deve accorgersi: la copia che manca, il disco delle copie staccato, lo spazio che finisce, un lavoro finito male.
// Le stesse parole servono a Panoramica, con un collegamento a Dischi, e alla pagina Dischi, con ciò che si può fare.

/** @typedef {import('./state.js').Answer} Answer */
/** @typedef {import('./state.js').Copy} Copy */
/** @typedef {import('../dom.js').Child} Child */
/** Un avviso, ancora senza pulsanti. In `lines` una frase, o un comando da scrivere sul server. */
/** @typedef {{ kind: 'warn' | 'info', title: string, lines: (string | { command: string })[] }} News */

/** Sotto questo spazio il server rifiuta i file nuovi (NASS_MIN_FREE_MB). */
const LEAST = 1024 ** 3;
const SCARCE = 10e9;

/** Il sistema smette di scrivere su un disco che ha dato un errore. @returns {News | null} */
export function lockedNews(/** @type {Answer} */ answer) {
  if (!answer.read_only) return null;
  const home = homeOf(answer);
  return { kind: 'warn', title: `${start(home.on)} non si può più scrivere`, lines: [
    `Di solito vuol dire che si sta rompendo. I file si aprono ancora, ma nessuno può aggiungere o cambiare nulla. ${answer.available ? 'Collega un altro disco e spostali lì adesso, finché si leggono.' : 'Portali su un altro disco adesso, finché si leggono.'}`,
    `Se un altro disco non c'è, riavvia il ${hostOf(answer)}: a volte torna a funzionare, ma non per molto.`] };
}

/** Che cosa provare prima di dare la colpa al disco. @type {Partial<Record<import('./state.js').Kind, string>>} */
const MAYBE = { disk: 'A volte è solo il cavo, o la corrente che non basta: prova a cambiare cavo e alimentatore. ', stick: 'A volte è solo la porta USB: provane un\'altra. ' };

/** Il disco dei file ha dato un errore, e adesso va di nuovo. @returns {News | null} */
export function errorNews(/** @type {Answer} */ answer) {
  if (answer.read_only || answer.error_at === null) return null;
  const maybe = MAYBE[(answer.available && diskWith(answer, answer.archive)?.kind) || 'internal'] ?? '';
  return { kind: 'warn', title: `${homeOf(answer).The} ha dato un errore`, lines: [
    `L'errore è ${ofDate(answer.error_at)}. Adesso funziona, ma può essere il segno che si sta rompendo: controlla di avere una copia di sicurezza recente.`,
    `${maybe}Se succede ancora, sposta i file su un altro disco. Se non succede più, questo avviso sparisce da solo dopo 30 giorni.`] };
}

/** Lo spazio dove stanno i file di Mind, se sta per finire. @returns {News | null} */
export function spaceNews(/** @type {Answer} */ answer, /** @type {{ total: number, free: number }} */ { total, free }) {
  if (free >= SCARCE || free >= total * 0.15) return null;
  const home = homeOf(answer);
  return free < LEAST
    ? { kind: 'warn', title: 'Mind non accetta più file nuovi', lines: [`${start(home.on)} resta meno di 1 GB. I file che ci sono si aprono come sempre.`] }
    : { kind: 'warn', title: `${home.The} è quasi pien${home.end}`, lines: [`Restano ${bytes(free)}. Sotto 1 GB Mind non accetta più file nuovi.`] };
}

/** Vero se è la copia che parte da sola ogni notte, ed è di questa notte. */
const isTonight = (/** @type {Copy} */ { started_at: at }, /** @type {number} */ now) => daysBetween(at, now) === 0 && [4, 5].includes(new Date(at).getHours());

/** @returns {News} */
function failed(/** @type {import('./state.js').Storage} */ answer, /** @type {Copy} */ copy, /** @type {number} */ now) {
  const backup = /** @type {import('./state.js').BackupDisk} */ (answer.backup);
  const disk = knownAs(answer, backup);
  const { end } = disk;
  const again = backup.elsewhere ? 'Controlla il computer o il disco su cui sta, e riprova.' : null;
  const last = answer.last_backup_at;
  if (copy.code === 'unreadable_files') {
    const isOne = copy['count'] === 1;
    return { kind: 'warn', title: `La copia c'è, ma ${isOne ? 'un file non si legge' : `${counted(copy['count'], 'file', 'file')} non si leggono`} più`, lines: [
      `${isOne ? 'È rovinato' : 'Sono rovinati'} anche in Mind: ${someOf(copy)}.`,
      `${isOne ? 'Se lo hai ancora altrove caricalo di nuovo, ed elimina quello rovinato' : 'Se li hai ancora altrove caricali di nuovo, ed elimina quelli rovinati'}. Gli altri sono tutti nella copia.`] };
  }
  if (copy.code === 'many_removed') {
    return { kind: 'warn', title: 'La copia aspetta una tua risposta', lines: [
      `In Mind non ci sono più ${number(copy['removed'])} dei ${number(copy['of'])} file che la copia contiene. Se non li hai eliminati tu, quelli nella copia possono essere gli ultimi rimasti: non la tocco.`] };
  }
  /** @type {Record<string, string>} */
  const causes = {
    unplugged: `${disk.The} non era collegat${end}.`,
    no_space: `${disk.The} è pien${end}${copy['needed'] ? `: ${lacking(copy['needed'], copy['room'])}` : ''}.`,
    read_only: `${start(disk.on)} non si può più scrivere. ${again ?? `Staccal${end}, riattaccal${end} e riprova. Se succede ancora, serve un altro disco.`}`,
    disk_errors: `${disk.The} dà errori mentre ci scrivo. ${again ?? `${swapOf(backup)} e riprova. Se succede ancora, serve un altro disco.`}`,
    taken: `Nella cartella delle copie c'è qualcos'altro, per esempio la copia di un altro Mind, e non la tocco. ${backup.elsewhere ? 'Per usarne un\'altra scrivi sul server: sudo /opt/nass/deploy/install.sh --copia /percorso/della/cartella'
      : `Smetti di usarl${end} e poi sceglil${end} di nuovo: le copie ricominciano in una cartella nuova, lì accanto.`}`,
  };
  return {
    kind: 'warn', title: isTonight(copy, now) ? 'La copia di stanotte non è riuscita' : 'L\'ultima copia non è riuscita',
    lines: [causes[copy.code ?? ''] ?? 'Si è fermata prima di finire. Riprova; se succede ancora, il motivo è nel registro del server: sudo journalctl -u nass-copia', ...(last === null ? [] : [`Quella ${ofDate(last)} è ancora buona.`])],
  };
}

/** @returns {News} */
function unplugged(/** @type {import('./state.js').Storage} */ answer, /** @type {import('./state.js').BackupDisk} */ backup, /** @type {number} */ now) {
  const disk = nameOf(backup);
  const days = backup.last_seen_at === null ? 0 : Math.floor((now - backup.last_seen_at) / DAY);
  const last = answer.last_backup_at;
  const which = backup.name === null ? backup.size > 0 && `È ${disk.the}.` : `È ${disk.the}, ${backup.about[0].toLowerCase()}${backup.about.slice(1)}.`;
  return {
    kind: 'warn', title: `Il disco delle copie non è collegato${days ? ` da ${counted(days, 'giorno', 'giorni')}` : ''}`,
    lines: [
      [which, doubleOf(answer, backup), last === null ? 'Non c\'è ancora nessuna copia: i file di Mind stanno in un posto solo.' : `L'ultima copia è ${ofDate(last)}: ciò che è arrivato dopo sta in un posto solo.`].filter(Boolean).join(' '),
      `Collegal${disk.end} al ${hostOf(answer)}: la copia parte da sola.`,
    ],
  };
}

const AT_RISK = 'Se si rompe il disco dei file, vanno persi.';

/** Dove i dischi non si gestiscono da qui, le copie si fanno con un comando. @returns {News | null} */
function byHand(/** @type {Answer & { available: false }} */ answer, /** @type {number} */ now) {
  const { state, text } = backupState(answer, now);
  if (state === 'fresh') return null;
  const title = text.replace(/\.$/, '');
  if (answer.reason === 'docker') return { kind: 'warn', title, lines: [state === 'missing' ? `${AT_RISK} Per farla scrivi sul computer che ospita Mind:` : 'Ciò che è arrivato dopo sta in un posto solo. Per farne un\'altra scrivi sul computer che ospita Mind:', { command: 'docker compose exec nass nass copia /copia' }] };
  if (answer.nightly_backup) {
    return { kind: 'warn', title, lines: [
      state === 'missing' ? 'Parte da sola ogni notte, ma non ce n\'è ancora una completa. Per sapere com\'è andata scrivi sul server:'
        : 'Dovrebbe partire da sola ogni notte, ma da allora non ce n\'è un\'altra completa. Controlla che il disco delle copie sia collegato; per sapere che cosa non va scrivi sul server:',
      { command: 'sudo systemctl status nass-copia' }] };
  }
  return { kind: 'warn', title, lines: [state === 'missing' ? `${AT_RISK} Collega un secondo disco e scrivi sul server:` : 'Ciò che è arrivato dopo sta in un posto solo. Ricollega il disco delle copie e scrivi sul server:', { command: 'sudo nass copia /percorso/del/disco' }] };
}

/**
 * La copia di sicurezza, se manca o non va: quando va bene, o si sta facendo, non c'è nulla da dire.
 * @param {Answer} answer
 * @param {{ now?: number, isReady?: boolean }} [options] `isReady`: un disco adatto c'è già, basta sceglierlo
 * @returns {News | null}
 */
export function backupNews(answer, { now = Date.now(), isReady = false } = {}) {
  if (!answer.available) return byHand(answer, now);
  const { backup, copy, last_backup_at: last } = answer;
  if (backup) {
    if (copy?.state === 'running') return null;
    if (backup.disk === null && !backup.elsewhere) return unplugged(answer, backup, now);
    if (copy?.state === 'failed') return failed(answer, copy, now);
    if (last !== null && backupState(answer, now).state === 'old') return { kind: 'warn', title: `L'ultima copia è ${ofDate(last)}`, lines: ['Dovrebbe partire da sola ogni notte. Falla adesso, e guarda se finisce.'] };
    return null;
  }
  // Senza un disco scelto qui, le copie si possono fare a mano con un comando: finché sono recenti va bene così.
  if (last !== null && backupState(answer, now).state === 'fresh') return null;
  const how = `${isReady ? 'Scegli un secondo disco per le copie' : 'Collega un secondo disco e sceglilo per le copie'}: poi si fanno da sole ogni notte.`;
  return last === null ? { kind: 'warn', title: 'Non c\'è ancora una copia di sicurezza', lines: [`${AT_RISK} ${how}`] }
    : { kind: 'warn', title: `L'ultima copia di sicurezza è ${ofDate(last)}`, lines: [`Ciò che è arrivato dopo sta in un posto solo. ${how}`] };
}

/** Un lavoro in corso, o finito male: com'è andata bene lo si legge in Dischi. @returns {News | null} */
function jobNews(/** @type {Answer} */ answer) {
  if (!answer.available || !answer.job || answer.job.state === 'done') return null;
  const { title, lines, notes } = told(answer, answer.job);
  // A che punto è si segue in Dischi: altrove il numero resterebbe indietro.
  return isActive(answer.job) ? { kind: 'info', title, lines: notes } : { kind: 'warn', title, lines };
}

/** Un avviso a schermo. `level`: il titolo, che dentro una parte di pagina sta un gradino più giù. @param {News} news @param {Child} more @param {'h2' | 'h3'} [level] */
export const newsBlock = ({ kind, title, lines }, more, level = 'h2') => note(kind, h(level, {}, title), lines.map((line) => (typeof line === 'string' ? h('p', {}, line) : command(line.command))), more);

/**
 * Gli avvisi per Panoramica, il più urgente per primo, già pronti da mostrare. Se va tutto bene non ce n'è nessuno.
 * @param {Answer} answer ciò che risponde GET /admin/disks
 * @param {{ total: number, free: number }} disk lo spazio, da GET /admin/stats
 * @returns {HTMLElement[]}
 */
export const diskNotices = (answer, disk) =>
  [jobNews(answer), lockedNews(answer), errorNews(answer), backupNews(answer, { isReady: bestFor({ answer, room: disk }, 'backup') !== null }), spaceNews(answer, disk)]
    .flatMap((news) => (news ? [newsBlock(news, h('p', {}, link('#/dischi', 'Vai a Dischi')))] : []));
