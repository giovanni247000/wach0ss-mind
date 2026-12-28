import { moreButton } from '../controls.js';
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { askAdopt, explainReturn } from './mind.js';
import { slot } from './pieces.js';
import { isActive } from './state.js';
import { askBackup, askErase, askHow, askMove, hasOurCopy, isUnused, waysFor } from './use.js';
import { contentsOf, hasFiles, thingOf, twinLine, whyNot } from './words.js';

// I dischi che Mind non usa ancora, una scheda ciascuno: che cos'è, che cosa contiene, UN pulsante, e il resto sotto «Altro».
// Ciò che non si può fare non si mostra, salvo quando ci si aspetta di poterlo fare: allora si dice perché.

/** @typedef {import('./desk.js').Desk} Desk */
/** @typedef {import('./state.js').Disk} Disk */
/** @typedef {import('./use.js').Way} Way */
/** @typedef {import('../controls.js').Entry} Entry */
/** @typedef {{ label: string, run?: () => void, href?: string }} Command */
/** `lines`: che cosa contiene; `why`: ciò che ci si aspettava di poter fare, e perché no. @typedef {{ lines: string[], why: string[], main: Command | null, others: Entry[] }} Offer */

/** @type {Record<Disk['kind'], string>} */
export const DISK_ICONS = { disk: 'drive', stick: 'stick', card: 'card', memory: 'disk', internal: 'disk' };

/** Quelli che Mind non usa, e che non sono del sistema. Di quello su cui si sta lavorando, o che si può staccare, si parla già in cima alla pagina. */
export function unusedDisks(/** @type {Desk} */ { answer, parted }) {
  if (!answer.available) return [];
  const told = [isActive(answer.job) && answer.job?.disk.id, parted?.id];
  return answer.disks.filter((disk) => !told.includes(disk.id) && disk.uses.every((use) => use === 'other'));
}

/** Perché una cosa non si può fare, se il motivo è uno di questi. */
function refusal(/** @type {Disk} */ disk, /** @type {'erase' | 'archive' | 'backup' | 'adopt'} */ what, /** @type {string[]} */ ...codes) {
  const verdict = disk.can[what];
  return !verdict.ok && codes.includes(verdict.code) ? whyNot(verdict, { disk, use: what === 'archive' || what === 'backup' ? what : null }) : null;
}

/** Perché adesso non si può cominciare nulla: un lavoro alla volta. */
function waiting(/** @type {Desk} */ { answer }, /** @type {Disk} */ disk) {
  const busy = [disk.can.archive, disk.can.backup].find((verdict) => !verdict.ok && verdict.code === 'busy');
  if (!busy || busy.ok) return null;
  // Mentre si copia da un disco gli altri si possono staccare, e usare per la copia di sicurezza: solo i file di Mind devono aspettare.
  if (busy['by'] === 'import') return answer.available && answer.import?.disk.id === disk.id ? `Sto copiando dei file in Mind: non staccarl${thingOf(disk).end}.` : null;
  return busy['by'] === 'job' && answer.available && answer.job && !isActive(answer.job) ? 'Prima decidi che cosa fare con il lavoro rimasto a metà: è qui sopra.' : whyNot(busy);
}

const useLabel = (/** @type {Disk} */ disk) => `Usa quest${thingOf(disk).end} ${thingOf(disk).noun}…`;

/** Il pulsante principale di un disco che contiene dei file di Mind: mai cancellarlo, che possono essere gli ultimi rimasti. @returns {Command | null} */
function forMind(/** @type {Desk} */ desk, /** @type {Disk} */ disk, /** @type {import('./state.js').MindData} */ { what, ours }) {
  const { adopt, backup, archive } = disk.can;
  if (what === 'copy' && ours) return backup.ok && !backup.erase ? { label: 'Riprendi le copie su questo disco', run: () => void askBackup(desk, disk) } : null;
  if (what === 'arriving' && ours) return archive.ok && !archive.erase ? { label: useLabel(disk), run: () => void askHow(desk, disk) } : null;
  if (ours || !['archive', 'copy'].includes(what) || refusal(disk, 'adopt', 'newer')) return null;
  return what === 'archive' && adopt.ok ? { label: 'Passa a questi file…', run: () => void askAdopt(desk, disk) } : { label: 'Come riprendere questi file…', run: () => explainReturn(desk, disk) };
}

/** Ciò che si aspetta chi ha appena collegato un disco, e che con questo non si può fare. @returns {string[]} */
function obstacles(/** @type {Desk} */ { answer }, /** @type {Disk} */ disk, /** @type {Way[]} */ ways) {
  // Un disco che non si legge si può solo cancellare: se non si può, è la prima cosa da sapere.
  const isOnlyToErase = !ways.length && (disk.contents?.state === 'unreadable' || isUnused(disk));
  const lines = [
    refusal(disk, 'backup', 'read_only'), disk.contents?.mind && refusal(disk, 'adopt', 'newer'),
    answer.available && !answer.backup && refusal(disk, 'backup', 'too_small'),
    isOnlyToErase && refusal(disk, 'erase', 'replug', 'internal', 'twin', 'unknown_system', 'missing_program', 'old_linux'),
  ];
  return lines.filter((line) => typeof line === 'string');
}

/** Ciò che si può fare oltre al pulsante principale. @returns {Entry[]} */
function moreUses(/** @type {Desk} */ desk, /** @type {Disk} */ disk) {
  const { backup, archive } = disk.can;
  const { end } = thingOf(disk);
  const canErase = waysFor(desk, disk, { erases: true }).length > 0;
  const why = refusal(disk, 'erase', 'replug', 'internal', 'twin', 'unknown_system', 'missing_program', 'old_linux');
  /** @type {(Entry | false)[]} */
  const entries = [
    backup.ok && !backup.erase && !hasOurCopy(disk) && { label: `Usal${end} per la copia di sicurezza…`, icon: 'copies', run: () => void askBackup(desk, disk) },
    archive.ok && !archive.erase && disk.kind !== 'stick' && { label: `Usal${end} per i file di Mind…`, icon: 'files', run: () => void askMove(desk, disk) },
    (canErase || why !== null) && { label: `Cancella tutto e usal${end} per Mind…`, icon: 'trash', danger: canErase, run: () => void askErase(desk, disk), disabled: canErase ? false : why ?? false },
  ];
  return entries.filter((entry) => entry !== false);
}

/** Che cosa si dice di un disco, e che cosa se ne può fare. @returns {Offer} */
function offerOf(/** @type {Desk} */ desk, /** @type {Disk} */ disk) {
  const { answer } = desk;
  const { can, contents, uses } = disk;
  const { end } = thingOf(disk);
  const ways = waysFor(desk, disk);
  const wait = waiting(desk, disk);
  /** @type {Command} */
  const use = { label: useLabel(disk), run: () => void askHow(desk, disk) };
  /** @type {Entry[]} */
  const eject = can.eject.ok ? [{ label: 'Scollega', icon: 'eject', run: () => void desk.eject(disk) }] : [];
  if (uses.length) {
    if (wait) return { lines: [wait], why: [], main: null, others: [] };
    return ways.length ? { lines: ['Il computer su cui gira Mind lo usa già. Ci posso aggiungere i file di Mind, o la copia di sicurezza: ciò che c\'è resta com\'è.'], why: [], main: use, others: [] }
      : { lines: [`L${end} usa già un altro programma: da qui non si tocca.`], why: [], main: null, others: [] };
  }
  if (!contents) return { lines: [wait ?? `L'ho trovat${end}. Guardo che cosa contiene…`], why: [], main: null, others: eject };

  const look = hasFiles(disk) ? { label: 'Guarda che cosa c\'è', icon: 'eye', href: `#/dischi/${disk.id}` } : null;
  const twin = answer.available ? twinLine(disk, answer.disks) : null;
  const main = wait ? look : (contents.mind && forMind(desk, disk, contents.mind)) || (isUnused(disk) && ways.length ? use : look);
  const others = [...(look && main !== look ? [look] : []), ...(wait || main === use ? [] : moreUses(desk, disk)), ...eject];
  return { lines: [...contentsOf(disk), ...(twin ? [twin] : [])], why: wait ? [wait] : obstacles(desk, disk, ways), main, others };
}

function card(/** @type {Desk} */ desk, /** @type {Disk} */ disk) {
  const { lines, why, main, others } = offerOf(desk, disk);
  const isLeaving = desk.leaving.has(disk.id);
  const { end } = thingOf(disk);
  return h('li', { class: 'disk-card' },
    h('span', { class: 'disk-icon', 'aria-hidden': true }, icon(DISK_ICONS[disk.kind])),
    h('div', { class: 'disk-text' }, h('h2', {}, disk.title), disk.name !== null && h('p', { class: 'hint' }, disk.about),
      isLeaving ? h('p', { role: 'status' }, `L${end} sto scollegando: non staccarl${end} ancora.`) : [lines.map((line) => h('p', {}, line)), why.map((line) => h('p', { class: 'hint' }, line))]),
    !isLeaving && (main !== null || others.length > 0) && h('div', { class: 'actions' },
      main && (main.href ? h('a', { class: 'button primary', href: main.href }, main.label) : h('button', { type: 'button', class: 'primary', onclick: main.run }, main.label)),
      others.length > 0 && moreButton(() => others, `Altro: ${disk.title}`)));
}

/** @param {Desk} desk */
export function diskCards(desk) {
  return slot(
    () => unusedDisks(desk).map((disk) => [disk, desk.leaving.has(disk.id), offerOf(desk, disk)]),
    () => {
      const disks = unusedDisks(desk);
      return disks.length > 0 && h('ul', { class: 'disk-cards', 'aria-label': 'Dischi collegati' }, disks.map((disk) => card(desk, disk)));
    },
  );
}
