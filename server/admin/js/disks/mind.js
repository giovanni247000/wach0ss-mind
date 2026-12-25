import { dialog } from '../dialogs.js';
import { h } from '../dom.js';
import { number } from '../format.js';
import { form } from '../forms.js';
import { cancelButton, guideLink, passwordField } from './pieces.js';
import { nameOf, whyNot } from './words.js';

// Un disco con i file di un altro Mind: di solito quello di prima, quando si è rotto il computer o la sua scheda. Finché questo è vuoto ci si passa con un pulsante; dopo serve il terminale.

/** @typedef {import('./desk.js').Desk} Desk */
/** @typedef {import('./state.js').Disk} Disk */

const nameIn = (/** @type {Disk} */ { contents }) => (contents?.mind?.server_name ? `“${contents.mind.server_name}”` : '');

/** Usa i file, le persone e le impostazioni che stanno su un disco, al posto di quelle di questo Mind, che è ancora vuoto. */
export async function askAdopt(/** @type {Desk} */ desk, /** @type {Disk} */ disk) {
  const name = nameIn(disk);
  const { the, end } = nameOf(disk);
  // Le password qui sono due: serve quella di adesso.
  const password = passwordField(`Quella con cui entri adesso${name && `, non quella di ${name}`}.`);
  const done = await dialog(`Passare ai file di ${name || 'un altro Mind'}?`, (close) => [form({
    fields: [password], submit: name ? `Passa a ${name}` : 'Passa a questi file', class: 'group', actions: [cancelButton(close)],
    send: async () => {
      await desk.send('post', `/admin/disks/${disk.id}/use`, { as: 'adopt', mark: disk.mark, erase: false, password: password.value }, { disk });
      close(true);
    },
  },
  h('p', {}, `Questo Mind è ancora vuoto. Da qui in poi usa i file, le persone e le impostazioni di ${name || 'quell\'altro'}, che restano su questo disco. Sul disco non cancello nulla.`),
  h('p', {}, `Rientri con il nome utente e la password che usavi lì. Gli iPhone già collegati a ${name || 'quel Mind'} riprendono a funzionare da soli.`),
  h('p', {}, `Da lì in poi ${the} deve restare sempre collegat${end}: senza, Mind si ferma finché non l${end} ricolleghi.`),
  password.element)]);
  if (done) desk.page.top();
}

/** Che cosa fare quando da qui non si può: non cancellare il disco, e aprire la guida. */
export function explainReturn(/** @type {Desk} */ desk, /** @type {Disk} */ disk) {
  const name = nameIn(disk);
  const { answer } = desk;
  const { mind } = disk.contents ?? {};
  const { adopt } = disk.can;
  const { files } = answer.held;
  const why = mind?.what === 'copy' ? 'È una copia di sicurezza: per rimetterla al suo posto serve il terminale.'
    : files ? `Un Mind usa un gruppo di file alla volta, e questo ne contiene già ${number(files)}. Per tornare a ${name || 'quelli di prima'} serve il terminale.`
      : `${adopt.ok ? '' : adopt.code === 'unreadable' ? 'Quei file ci sono, ma non riesco a leggere di quale Mind sono.' : whyNot(adopt, { disk })} Serve il terminale.`;
  void dialog(`Riprendere i file di ${name || 'un altro Mind'}`, (close) => [
    h('p', {}, `${why} La guida lo spiega in “Rimettere una copia”.`), h('p', {}, 'Intanto non cancellare questo disco.'),
    h('div', { class: 'actions' }, guideLink('rimettere-una-copia', 'button primary'), h('button', { type: 'button', onclick: () => close() }, 'Chiudi')),
  ]);
}
