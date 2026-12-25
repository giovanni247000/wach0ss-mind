import { h } from '../dom.js';
import { bytes } from '../format.js';
import { note, prove } from './pieces.js';
import { diskWith, doubleOf, homeOf, knownAs, ofDate } from './words.js';

// I file di prima: dopo uno spostamento restano dov'erano, finché chi amministra non ha visto che c'è tutto. Non sono una copia di sicurezza, e va detto.

/** @typedef {import('./desk.js').Desk} Desk */
/** @typedef {import('./state.js').Previous} Previous */

async function askCleanup(/** @type {Desk} */ desk, /** @type {Previous} */ previous) {
  const place = knownAs(desk.answer, previous);
  const done = await prove({
    title: 'Eliminare i file di prima?', submit: 'Elimina i file di prima', danger: true,
    body: [h('p', {}, `Prima apri Mind sull'iPhone e guarda che ci sia tutto: ora usa quelli ${homeOf(desk.answer).on}.`), h('p', {}, `Liberi ${bytes(previous.bytes)} ${place.on}. Non si può annullare.`)],
    send: (password) => desk.send('delete', '/admin/disks/previous', { password }),
  });
  // A che punto è si legge in cima.
  if (done) desk.page.top();
}

const askForget = (/** @type {Desk} */ desk, /** @type {Previous} */ previous) =>
  prove({
    title: 'Togliere questo avviso?', submit: 'Togli l\'avviso',
    body: [h('p', {}, `I file di prima restano dove sono, ${knownAs(desk.answer, previous).on}: qui non se ne parla più, e da qui non si potranno più eliminare.`)],
    send: (password) => desk.send('delete', '/admin/disks/previous', { password, forget: true }),
  });

/** @param {Desk} desk @returns {HTMLElement | null} */
export function previousNotice(desk) {
  const { answer } = desk;
  if (!answer.available || !answer.previous) return null;
  const { previous } = answer;
  const { bytes: size, moved_at: at, can } = previous;
  const place = knownAs(answer, previous);
  const button = (/** @type {string} */ label, /** @type {() => void} */ onclick) => h('button', { type: 'button', onclick }, label);
  const forget = (label = 'Togli questo avviso…') => button(label, () => void askForget(desk, previous));
  const old = `Sono quelli ${ofDate(at)}, prima dello spostamento. Non si aggiornano più: non valgono come copia di sicurezza.`;
  const wait = answer.read_only ? '' : answer.error_at !== null ? 'Il disco che usi adesso ha dato un errore: per ora tienili. Per spostare di nuovo i file togli questo avviso: questi restano dove sono.' : answer.backup || answer.last_backup_at !== null ? '' : 'Tienili finché non ne hai una.';
  if (!can.ok && can.code === 'gone') {
    return note('info', h('h3', {}, 'I file di prima non si trovano più'),
      h('p', {}, [`Erano rimasti ${place.on} dopo lo spostamento ${ofDate(at)}.`, doubleOf(answer, previous), 'Se quel disco è solo scollegato, ricollegalo: poi li elimini da qui.'].filter(Boolean).join(' ')),
      h('div', { class: 'actions' }, forget('Non ce l\'ho più…')));
  }
  /** @type {Record<string, string>} */
  const why = {
    unreadable_files: 'Qualcuno di quei file non si leggeva più, e non l\'ho potuto spostare: esiste solo lì, quindi da qui non li elimino.',
    read_only: `${place.The} si può solo leggere, e da qui non riesco a eliminarli. ${previous.kind === 'internal' ? 'Se si è rovinato, è meglio non usarlo più.' : `Per usarl${place.end} ancora togli questo avviso, staccal${place.end} e riattaccal${place.end}: poi l${place.end} puoi preparare da capo.`}`,
  };
  // Prima di eliminarli si controlla che il disco nuovo conservi ciò che riceve: se non ci si può scrivere non si fa.
  const locked = 'Finché su quello di adesso non si può scrivere, da qui non li elimino. Per spostare i file su un altro disco togli questo avviso: questi restano dove sono.';
  const left = can.ok ? (answer.read_only ? locked : undefined) : why[can.code];
  // Un disco esterno si può staccare senza decidere nulla: quando torna i file di prima ci sono ancora.
  const disk = diskWith(answer, previous.disk);
  if (disk && desk.leaving.has(disk.id)) return note('info', h('p', { role: 'status' }, `Sto scollegando ${place.the}: non staccarl${place.end} ancora.`));
  const eject = disk?.can.eject.ok && button(`Scollega ${place.the}`, () => void desk.eject(disk));
  return note('info', h('h3', {}, `I file di prima occupano ancora ${bytes(size)} ${place.of}`),
    h('p', {}, [old, wait].filter(Boolean).join(' ')),
    left && h('p', {}, left),
    // Finché c'è questo avviso i file non si spostano ancora: se il disco nuovo si guasta non si riesce più a eliminarli, e deve restare un'altra strada.
    h('div', { class: 'actions' }, can.ok && !left && button(`Eliminali ${place.from}…`, () => void askCleanup(desk, previous)), (left || can.ok) && forget(), eject));
}
