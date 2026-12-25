import { api } from '../api.js';
import { ask, toast } from '../dialogs.js';
import { h } from '../dom.js';
import { bytes, counted } from '../format.js';
import { section } from '../parts.js';
import { errorNews, lockedNews, newsBlock, spaceNews } from './notices.js';
import { slot } from './pieces.js';
import { previousNotice } from './previous.js';
import { isActive, isGoing } from './state.js';
import { askMove, bestFor, isAtHome } from './use.js';
import { diskWith, doubleOf, homeOf, hostOf, nameOf } from './words.js';

// «I file di Mind»: dove stanno, quanto spazio resta, e che cosa fare quando sta per finire.

/** @typedef {import('./desk.js').Desk} Desk */

async function askEmpty(/** @type {Desk} */ desk) {
  const { count, bytes: size } = desk.trash;
  const done = await ask({
    title: 'Svuotare il cestino?', confirm: 'Svuota il cestino', danger: true,
    body: [h('p', {}, `${counted(count, 'file sparisce', 'file spariscono')} per sempre, per tutti gli utenti (${bytes(size)}). Non si può annullare.`)],
    run: () => api.delete('/trash'),
  });
  if (!done) return;
  toast('Cestino svuotato');
  void desk.load();
}

/** Dove stanno i file, in una frase. */
function placeLine(/** @type {Desk} */ { answer }) {
  const disk = answer.available ? diskWith(answer, answer.archive) : null;
  const home = homeOf(answer);
  if (!disk) return 'Da qui non si vede su quale disco stanno. Se è un disco USB lascialo sempre collegato: senza, Mind si ferma.';
  if (disk.uses.includes('system')) return `Stanno ${home.on}${disk.kind === 'card' ? ` del ${hostOf(answer)}` : ''}, insieme al sistema.`;
  if (disk.kind === 'internal' || disk.kind === 'memory') return `Stanno ${home.on}.`;
  return `Stanno ${home.on}. Deve restare sempre collegat${home.end}: senza, Mind si ferma finché non l${home.end} ricolleghi.`;
}

/** Che cosa si può fare per avere più spazio, o un disco più robusto. */
function remedies(/** @type {Desk} */ desk, /** @type {boolean} */ isFull) {
  const { answer, room, trash } = desk;
  if (!answer.available) return null;
  const isFree = !isActive(answer.job) && !isGoing(answer.import);
  const best = isFree ? bestFor(desk, 'archive') : null;
  const way = best?.can.archive;
  const gain = !way?.ok ? null : !way.erase ? `Lì ci sono ${bytes(way.room)} liberi.` : answer.read_only ? null : `Lo spazio passa da ${bytes(room.total)} a ${bytes(best?.size ?? 0)}.`;
  const next = answer.previous ? 'Prima di spostarli ancora decidi che cosa fare dei file di prima: li trovi qui sotto.' : `Collega un ${answer.read_only ? 'altro disco USB' : 'disco USB più grande'}: compare qui, e ci sposto i file.`;
  const onCard = isAtHome(desk) && diskWith(answer, answer.archive)?.kind === 'card';
  const move = best && h('div', { class: 'actions' },
    h('button', { type: 'button', class: isFull ? 'primary' : null, onclick: () => void askMove(desk, best) }, `Sposta i file ${nameOf(best).on}…`), gain && h('p', { class: 'hint' }, gain));
  if (!isFull) return onCard ? [h('p', { class: 'hint' }, 'Una scheda SD si consuma a forza di scriverci, e quando si rompe non avvisa: appena puoi sposta i file su un SSD.'), move] : null;
  return [
    move ?? (isFree && h('p', {}, next)),
    trash.count > 0 && !answer.read_only && [h('p', {}, `Intanto puoi svuotare il cestino: libera ${bytes(trash.bytes)}.`), h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => void askEmpty(desk) }, 'Svuota il cestino…'))],
  ];
}

function draw(/** @type {Desk} */ desk) {
  const { answer, room, trash } = desk;
  const [locked, error, news] = [lockedNews(answer), errorNews(answer), spaceNews(answer, room)];
  const width = (/** @type {number} */ size) => ({ '--w': `${room.total ? Math.min(100, (size / room.total) * 100).toFixed(2) : 0}%` });
  const files = Math.max(0, answer.held.bytes - trash.bytes);
  const others = Math.max(0, room.total - room.free - answer.held.bytes);
  return section('I file di Mind', placeLine(desk),
    locked && newsBlock(locked, !news && remedies(desk, true), 'h3'),
    error && newsBlock(error, null, 'h3'),
    news && newsBlock(news, remedies(desk, true), 'h3'),
    h('p', { class: 'figure' }, bytes(room.free), h('span', {}, ` liberi su ${bytes(room.total)}`)),
    h('div', { class: 'bar', 'aria-hidden': true }, h('i', { class: 'files', style: width(files) }), h('i', { class: 'trash', style: width(trash.bytes) }), h('i', { class: 'others', style: width(others) })),
    h('p', { class: 'hint' }, answer.held.files ? `Mind ne occupa ${bytes(answer.held.bytes)}${trash.count ? `, compresi ${bytes(trash.bytes)} nel cestino` : ''}.` : 'In Mind non c\'è ancora nessun file.'),
    !news && !locked && remedies(desk, false),
    previousNotice(desk));
}

/** @param {Desk} desk */
export function homeSection(desk) {
  return slot(() => {
    const { answer, room, trash } = desk;
    // Lo spazio si muove di continuo: si ridisegna quando cambia ciò che si legge.
    const figures = [answer.read_only, errorNews(answer), bytes(room.free), bytes(room.total), bytes(answer.held.bytes), answer.held.files === 0, trash.count, bytes(trash.bytes)];
    if (!answer.available) return figures;
    return [figures, spaceNews(answer, room), placeLine(desk), isActive(answer.job), isGoing(answer.import), bestFor(desk, 'archive'), answer.previous, answer.previous && [doubleOf(answer, answer.previous), diskWith(answer, answer.previous.disk)?.can.eject.ok, desk.leaving.has(answer.previous.disk ?? '')], answer.backup === null, answer.last_backup_at];
  }, () => draw(desk));
}
