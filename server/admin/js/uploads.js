import { usable } from './archive.js';
import { dialog, toast } from './dialogs.js';
import { h, throttle } from './dom.js';
import { noClassReason } from './uploads/class-field.js';
import { choose, rootsOf } from './uploads/incoming.js';
import { openLedger } from './uploads/ledger.js';
import { openPanel } from './uploads/panel.js';
import { questionsOn } from './uploads/questions.js';
import { Queue } from './uploads/queue.js';
import { replace } from './uploads/replace.js';
import { openSheet } from './uploads/sheet.js';

// I file che partono dal computer: si scelgono o si trascinano, prendono una classe, e arrivano al server mentre si continua a girare per le pagine.

/**
 * Dove finiscono: una propria cartella (`null` è la radice) e, se si parte dalla pagina di una classe, quella classe. Le altre proposte le trova chi carica.
 * @typedef {{ folderId: string | null, classIds?: string[] }} Destination
 */
/**
 * - `pick` apre la scelta dei file del computer, o di una cartella intera; `receive` prende ciò che è stato lasciato o incollato sulla pagina. In ogni caso prima di partire si vede un foglio, e si sceglie la classe
 * - `replace` carica una nuova versione di un file dell'archivio: chiede quale file del computer, e conferma
 * - `active` dice quanti file non sono ancora arrivati
 * - `stop` ferma tutto e cancella dal server ciò che è a metà: va chiamata prima di uscire, finché la sessione vale
 * @typedef {{
 *   pick: (to: Destination, options?: { folder?: boolean }) => void, receive: (transfer: DataTransfer, to: Destination) => void, replace: (item: import('./archive.js').Item) => void, active: () => number,
 *   stop: () => Promise<void>,
 * }} Uploads
 */

/** Chi esce non aspetta di più: ciò che resta sul server si cancella la volta dopo. */
const PATIENCE = 3000;

/**
 * @param {import('./parts.js').Context} context
 * @param {HTMLElement} place dove sta il riquadro dei caricamenti: resta cambiando pagina
 * @returns {Uploads}
 */
export function openUploads(context, place) {
  const { live, signal } = context;
  /** Il foglio aperto, se c'è. @type {import('./uploads/sheet.js').Sheet | null} */
  let sheet = null;
  const queue = new Queue(openLedger(context), throttle(() => signal.aborted || draw(), () => 100));
  const draw = openPanel(place, queue, questionsOn(context, queue));

  /** Se qui non si può mettere nulla dice perché. */
  function canAdd(/** @type {Destination} */ { classIds = [] }) {
    const addable = usable(context, 'files').map(({ id }) => id);
    if (!addable.length) {
      void dialog('Carica', (close) => [h('p', {}, ...noClassReason(context)), h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => close() }, 'Chiudi'))]);
      return false;
    }
    const barred = classIds.find((id) => !addable.includes(id));
    if (barred) toast(`Non puoi mettere file nella classe ${context.classes.find(({ id }) => id === barred)?.name ?? 'che avevi aperto'}.`, true);
    return !barred;
  }
  function bring(/** @type {import('./uploads/incoming.js').Root[]} */ roots, /** @type {Destination} */ to) {
    sheet ??= openSheet(context, { to, queue, onclose: () => (sheet = null) });
    sheet.add(roots);
  }

  signal.addEventListener('abort', () => queue.close(), { once: true });
  // Il server è tornato: non si aspetta il prossimo tentativo.
  live.on([], () => queue.wake(), signal);
  addEventListener('online', () => queue.wake(), { signal });
  context.onrights(() => queue.recheck((classIds) => {
    const lost = classIds.find((id) => !usable(context, 'files').some((klass) => klass.id === id));
    const klass = context.classes.find(({ id }) => id === lost);
    return !lost ? '' : klass ? `Non puoi più mettere file nella classe ${klass.name}.` : 'Una delle classi scelte non c\'è più.';
  }), signal);
  guardDrops(signal);

  return {
    pick(to, { folder } = {}) {
      if (canAdd(to)) choose({ folder }, (files) => files.length && bring(files, to));
    },
    receive(transfer, to) {
      const roots = rootsOf(transfer);
      if (roots.length && canAdd(to)) bring(roots, to);
    },
    replace: (item) => replace(context, item, queue),
    active: () => queue.pending.length + queue.failed.length + (sheet?.count ?? 0),
    stop: () => Promise.race([queue.stop(), new Promise((/** @type {(_: void) => void} */ resolve) => setTimeout(resolve, PATIENCE))]),
  };
}

/** Un file lasciato dove nessuno lo aspetta farebbe aprire quel file al browser, al posto della pagina. */
function guardDrops(/** @type {AbortSignal} */ signal) {
  const refuse = (/** @type {DragEvent} */ event) => {
    if (event.defaultPrevented || !event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'none';
  };
  addEventListener('dragover', refuse, { signal });
  addEventListener('drop', refuse, { signal });
}
