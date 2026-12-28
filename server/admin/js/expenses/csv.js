import { h } from '../dom.js';
import { contributors } from './book.js';
import { POINT } from './money.js';
import { whoName } from './people.js';
import { everyText } from './words.js';

// Le spese in un foglio di calcolo: un file che Excel e Numbers aprono così com'è.

/** Un titolo può averlo scritto un'altra persona: se comincia come una formula, il foglio di calcolo la eseguirebbe. */
function cell(/** @type {string} */ value) {
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[";\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * @param {import('./book.js').Entry[]} entries
 * @param {import('../parts.js').Context} context
 */
export function sheet(entries, context) {
  const { expenseClasses: classes, users } = context;
  const nameOf = (/** @type {{ id: string }[]} */ all, /** @type {string} */ id) => /** @type {any} */ (all.find((one) => one.id === id));
  // Qui "Tu" non direbbe niente a chi apre il foglio dopo.
  const userName = (/** @type {string} */ id) => nameOf(users, id)?.display_name ?? whoName(context, id);
  const rows = [...entries].reverse().map(({ expense, date, amount }) => [
    date, expense.title, nameOf(classes, expense.class_id)?.name ?? '', expense.repeat ? everyText(expense.repeat) : 'Una volta', (amount / 100).toFixed(2).replace('.', POINT), expense.currency,
    contributors(expense).map((who) => (who === 'unknown' ? '' : userName(who))).join(', '), userName(expense.owner_id), expense.notes,
  ]);
  return `\ufeff${[['Data', 'Che cosa', 'Classe', 'Si ripete', 'Importo', 'Valuta', 'Chi ha contribuito', 'Di', 'Note'], ...rows].map((row) => row.map(cell).join(';')).join('\r\n')}\r\n`;
}

/** Lo fa scaricare al browser. */
export function saveSheet(/** @type {string} */ name, /** @type {string} */ text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const element = h('a', { href: url, download: `${name}.csv`, hidden: true });
  document.body.append(element);
  element.click();
  element.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
