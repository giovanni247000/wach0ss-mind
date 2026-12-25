import { h } from '../dom.js';
import { section, skeleton } from '../parts.js';
import { backupSection } from './backup.js';
import { diskCards, unusedDisks } from './cards.js';
import { homeSection } from './home.js';
import { importStrip } from './import.js';
import { jobStrip } from './job.js';
import { lackNotice } from './lack.js';
import { note, slot } from './pieces.js';
import { hostOf, nameOf } from './words.js';

// La pagina con tutti i dischi, dall'alto: ciò che sta succedendo o com'è finito, i dischi da usare, dove stanno i file di Mind, la copia di sicurezza, come aggiungere un disco.

/** @typedef {import('./desk.js').Desk} Desk */

/** Un disco scollegato non si vede più nell'elenco: che lo si può staccare resta scritto finché non lo si legge. */
const partedNotice = (/** @type {Desk} */ desk) => slot(() => desk.parted?.id, () => {
  if (!desk.parted) return null;
  const { the, end } = nameOf(desk.parted);
  return note('info', h('h2', {}, `Ora puoi staccare ${the}`), h('p', {}, `Per usarl${end} di nuovo, staccal${end} e ricollegal${end}.`),
    h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => desk.forgetParted() }, 'Ho capito')));
});

/** Che cosa fare se non ce n'è nessuno da usare. */
const addSection = (/** @type {Desk} */ desk) => slot(() => [desk.answer.available && !unusedDisks(desk).length, hostOf(desk.answer)], () => {
  if (!desk.answer.available || unusedDisks(desk).length) return null;
  const host = hostOf(desk.answer);
  return section('Aggiungi un disco', null,
    h('p', {}, `Collega un disco o una chiavetta a una porta USB del ${host}: in pochi secondi compare qui. Finché non scegli che cosa farne, sul disco non cambia nulla.`),
    h('details', {}, h('summary', {}, 'L\'ho collegato ma non lo vedo'), h('ul', { class: 'bullets' },
      h('li', {}, 'Prova un\'altra porta USB, poi un altro cavo.'),
      h('li', {}, `Un disco grande senza una sua presa può non avere abbastanza corrente: usa l'alimentatore ufficiale del ${host}, o un disco che si attacca anche alla presa.`),
      h('li', {}, 'Se fa un rumore che si ripete, provalo su un altro computer: può essere rotto.'))));
});

/** Il disco del sistema c'è, ma da qui non si tocca. */
const systemLine = (/** @type {Desk} */ desk) => {
  const lines = () => (desk.answer.available ? desk.answer.disks.filter(({ uses }) => uses.includes('system')).map(({ about }) => `${about.replace(' da ', ` del ${hostOf(desk.answer)}, `)}. Ci sta il sistema: da qui non si tocca.`) : []);
  return slot(lines, () => lines().map((line) => h('p', { class: 'hint disk-system' }, line)));
};

/** @param {Desk} desk @returns {{ update: () => void, close: () => void }} */
export function allDisks(desk) {
  const { page } = desk;
  page.heading('Dischi', { path: [], mark: null, about: null, actions: [] });
  page.body.replaceChildren(skeleton(5));
  const job = jobStrip(desk);
  const lack = slot(() => !desk.answer.available && desk.answer.reason, () => !desk.answer.available && lackNotice(desk.answer.reason, () => void desk.load()));
  const others = [partedNotice(desk), importStrip(desk), diskCards(desk), homeSection(desk), backupSection(desk), addSection(desk), systemLine(desk)];
  const rest = h('div', { class: 'disk-rest' }, others.map(({ element }) => element));
  let isShown = false;
  return {
    update() {
      if (!desk.answer) return;
      for (const part of [job, lack, ...others]) part.update();
      // A server spento, o che si sta spegnendo, non c'è nulla da toccare: si aspetta.
      rest.toggleAttribute('inert', desk.awaySince > 0 || (desk.answer.available && desk.answer.job?.state === 'switching'));
      if (isShown) return;
      isShown = true;
      page.body.replaceChildren(job.element, lack.element, rest);
    },
    close: () => {},
  };
}
