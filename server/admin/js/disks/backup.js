import { moreButton } from '../controls.js';
import { dialog, problemLine } from '../dialogs.js';
import { h } from '../dom.js';
import { bytes, counted, number } from '../format.js';
import { section } from '../parts.js';
import { start } from './job-words.js';
import { backupNews, newsBlock } from './notices.js';
import { act, guideLink, meter, prove, slot } from './pieces.js';
import { isActive } from './state.js';
import { askBackup, bestFor, hasOurCopy } from './use.js';
import { diskWith, knownAs, nameOf, ofDate, progress, remaining } from './words.js';

// «Copia di sicurezza»: su quale disco, di quando è, a che punto è, e che cosa fare quando non va.

/** @typedef {import('./desk.js').Desk} Desk */
/** @typedef {import('./state.js').Storage} Storage */
/** @typedef {import('./state.js').Copy} Copy */
/** @typedef {import('../controls.js').Entry} Entry */

/** Il posto delle copie c'è: un disco collegato, o una cartella della rete. */
const isHere = (/** @type {import('./state.js').BackupDisk} */ { disk, elsewhere }) => disk !== null || elsewhere;

/** Nei primi secondi la velocità non dice nulla. */
const EARLY = 8000;

/** Quanti secondi mancano, dalla velocità tenuta da un certo momento; null se non si sa ancora. @param {Copy} copy @param {{ at: number, bytes: number }} since */
function left({ at, bytes: done, of_bytes: total }, since) {
  const [spent, made] = [at - since.at, done - since.bytes];
  return spent < EARLY || made <= 0 || total <= 0 ? null : ((total - done) / made) * (spent / 1000);
}

/** Si smette di usare un disco per le copie: ciò che contiene resta. */
const askLeave = (/** @type {Desk} */ desk, isLost = false) => {
  const { answer } = desk;
  if (!answer.available || !answer.backup) return;
  const disk = knownAs(answer, answer.backup);
  void prove({
    title: isLost ? `Smettere di aspettare ${disk.the}?` : `Smettere di usare ${disk.the} per la copia di sicurezza?`, submit: `Smetti di usarl${disk.end}`,
    body: [h('p', {}, `Le copie si fermano finché non scegli un altro disco. Ciò che c'è ${disk.on} resta lì: ${isLost ? `se l${disk.end} ritrovi, vale ancora` : 'vale ancora, ma non si aggiorna più'}.`)],
    send: (password) => desk.send('delete', '/admin/disks/backup', { password }),
  });
};

/** Più di metà dei file che la copia contiene in Mind non c'è più: chi amministra sa se li ha eliminati. */
function askRemoved(/** @type {Desk} */ desk, /** @type {Copy} */ copy) {
  const { answer } = desk;
  if (!answer.available || !answer.backup) return;
  const disk = knownAs(answer, answer.backup);
  void prove({
    title: 'Toglierli anche dalla copia?', submit: 'Aggiorna la copia', danger: true,
    body: [h('p', {}, `${start(disk.from)} spariscono per sempre i ${number(copy['removed'])} file che in Mind non ci sono più.`)],
    send: (password) => desk.send('post', '/admin/disks/backup/run', { accept_removed: true, password }),
  });
}

function explainLoss(/** @type {Desk} */ desk) {
  const { answer } = desk;
  if (!answer.available || !answer.backup) return;
  const disk = knownAs(answer, answer.backup);
  void dialog('Se non li hai eliminati tu', (close) => [
    h('p', {}, `Non cancellare nulla e lascia ${disk.the} com'è: quei file si possono riprendere da lì. La guida lo spiega in “Rimettere una copia”.`),
    h('div', { class: 'actions' }, guideLink('rimettere-una-copia', 'button primary'), h('button', { type: 'button', onclick: () => close() }, 'Chiudi')),
  ]);
}

const run = (/** @type {Desk} */ desk, /** @type {HTMLElement} */ problem, /** @type {string} */ label, kind = '') => act(problem, label, () => desk.send('post', '/admin/disks/backup/run', {}), kind);

/** Una copia che non va: che cosa si può fare, caso per caso. */
function remedies(/** @type {Desk} */ desk, /** @type {Storage} */ answer) {
  const { backup, copy } = answer;
  const isFree = !isActive(answer.job);
  if (!backup) {
    const best = isFree ? bestFor(desk, 'backup') : null;
    return best && h('div', { class: 'actions' }, h('button', { type: 'button', class: 'primary', onclick: () => void askBackup(desk, best) },
      hasOurCopy(best) ? `Riprendi le copie ${nameOf(best).on}…` : `Usa ${nameOf(best).the} per la copia di sicurezza…`));
  }
  if (!isHere(backup)) return h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => askLeave(desk, true) }, 'Non ce l\'ho più…'));
  const problem = problemLine();
  const actions = copy?.state === 'failed' && copy.code === 'many_removed'
    ? [h('button', { type: 'button', onclick: () => askRemoved(desk, copy) }, 'Li ho eliminati io…'), h('button', { type: 'button', onclick: () => explainLoss(desk) }, 'Non li ho eliminati io')]
    : copy?.state === 'failed' && copy.code === 'taken' && !backup.elsewhere ? [h('button', { type: 'button', class: 'primary', onclick: () => askLeave(desk) }, `Smetti di usarl${knownAs(answer, backup).end}…`)]
    : [isFree && run(desk, problem, copy?.state === 'failed' ? 'Riprova adesso' : 'Fai una copia adesso', 'primary'), others(desk, answer)];
  return [problem, h('div', { class: 'actions' }, actions)];
}

/** Ciò che si può fare con il disco delle copie, a parte una copia. */
function others(/** @type {Desk} */ desk, /** @type {Storage} */ answer) {
  const disk = diskWith(answer, answer.backup?.disk);
  /** @type {(Entry | false)[]} */
  const entries = [
    disk !== null && disk.can.eject.ok && { label: 'Scollega', icon: 'eject', run: () => void desk.eject(disk) },
    answer.backup !== null && { label: `Smetti di usarl${knownAs(answer, answer.backup).end} per le copie…`, icon: 'close', run: () => askLeave(desk) },
  ];
  return moreButton(() => entries, 'Altro: il disco delle copie');
}

const NIGHTLY = 'ogni notte verso le quattro e mezza';

/** Come va, quando va bene. */
function calm(/** @type {Desk} */ desk, /** @type {Storage} */ answer) {
  const { backup, copy, last_backup_at: last } = answer;
  if (!backup) return [h('p', {}, `L'ultima copia è ${ofDate(/** @type {number} */ (last))}. Se scegli un disco per le copie, poi si fanno da sole ogni notte.`), remedies(desk, answer)];
  const disk = knownAs(answer, backup);
  const known = diskWith(answer, backup.disk);
  const problem = problemLine();
  const size = copy?.state === 'done' && copy.files > 0 ? `: ${counted(copy.files, 'file', 'file')}, ${bytes(copy.bytes)}` : '';
  if (known && desk.leaving.has(known.id)) return h('p', { role: 'status' }, `Sto scollegando ${disk.the}: non staccarl${disk.end} ancora.`);
  return [
    h('p', {}, `${start(disk.on)}${backup.elsewhere ? ` (${backup.folder})` : ''}, ${NIGHTLY}.`),
    h('p', {}, last === null ? 'Non ce n\'è ancora una completa.' : `L'ultima è ${ofDate(last)}${size}.`),
    problem, h('div', { class: 'actions' }, !isActive(answer.job) && run(desk, problem, 'Fai una copia adesso'), others(desk, answer)),
  ];
}

/** @param {Desk} desk */
export function backupSection(desk) {
  /** @type {{ line: HTMLElement, bar: ReturnType<typeof meter> } | null} */
  let running = null;
  /** Il disco delle copie non era collegato: appena torna la copia parte da sola, e si dice perché. */
  let wasAway = false;
  /** Da quando si misura la velocità. Quando si passa a controllare, i numeri ricominciano. */
  let since = { of: '', at: 0, bytes: 0 };
  const copyOf = () => (desk.answer.copy?.state === 'running' ? desk.answer.copy : null);
  const newsOf = () => backupNews(desk.answer, { isReady: bestFor(desk, 'backup') !== null });

  function point(/** @type {Copy} */ copy) {
    const isCheck = copy.step === 'check';
    const of = `${copy.started_at} ${copy.step}`;
    if (since.of !== of) since = isCheck ? { of, at: copy.at, bytes: copy.bytes } : { of, at: copy.started_at, bytes: 0 };
    if (!copy.of_bytes) return isCheck ? 'Rileggo la copia per controllarla.' : 'Guardo che cosa manca.';
    return `${isCheck ? 'Rileggo la copia per controllarla: ' : ''}${progress(copy.bytes, copy.of_bytes)}. ${remaining(left(copy, since))}`;
  }

  function going(/** @type {Copy} */ copy) {
    const { answer } = desk;
    const disk = answer.available && answer.backup ? knownAs(answer, answer.backup) : null;
    const isFirst = answer.last_backup_at === null;
    const title = wasAway && disk ? `${disk.The} è tornat${disk.end}: aggiorno la copia` : `${isFirst ? 'Prima copia' : 'Aggiorno la copia'}${disk ? ` ${disk.on}` : ''}`;
    running = { line: h('p', { class: 'disk-point' }, point(copy)), bar: meter(title) };
    return [h('h3', {}, title), running.line, running.bar.element, h('p', { class: 'hint' }, isFirst ? 'Puoi chiudere questa pagina. Le prossime saranno più brevi: solo le novità.' : 'Puoi chiudere questa pagina, ma non staccare il disco.')];
  }

  return slot(
    () => {
      const { answer } = desk;
      const news = newsOf();
      const copy = copyOf();
      if (!answer.available) return [news, copy?.started_at];
      return [news, copy?.started_at, answer.backup && [answer.backup.disk, answer.backup.title], answer.last_backup_at, copy ? null : answer.copy, isActive(answer.job), bestFor(desk, 'backup')?.id,
        answer.backup?.disk && desk.leaving.has(answer.backup.disk)];
    },
    () => {
      const { answer } = desk;
      const copy = copyOf();
      const news = newsOf();
      running = null;
      if (answer.available && !copy) wasAway = answer.backup !== null && !isHere(answer.backup);
      return section('Copia di sicurezza', 'Tutto ciò che c\'è in Mind, su un altro disco.',
        copy ? going(copy) : news ? newsBlock(news, answer.available ? remedies(desk, answer) : null, 'h3') : answer.available ? calm(desk, answer) : h('p', {}, `L'ultima copia è ${ofDate(/** @type {number} */ (answer.last_backup_at))}.`));
    },
    () => {
      const copy = copyOf();
      if (!copy || !running) return;
      const text = point(copy);
      if (running.line.textContent !== text) running.line.textContent = text;
      running.bar.set(copy.bytes, copy.of_bytes);
    },
  );
}
