import { TOKEN, joinName, nameBy, splitName, valuesFor } from '../names.js';

// Come si chiamerà un file con il modello della sua classe principale (docs/API.md, 5.4).

/** @typedef {import('../parts.js').Context} Context */
/** Ciò che serve di un file per sapere come si chiamerà. @typedef {Pick<import('../archive.js').Item, 'name' | 'modified_at' | 'owner_id'>} Named */

/** Il modello di una classe con i valori di un file; `null` se la classe non ha un modello. */
function filling(/** @type {Context} */ { classes, users }, /** @type {Named} */ { modified_at: at, owner_id: ownerId }, /** @type {string | undefined} */ classId) {
  const klass = classes.find(({ id }) => id === classId);
  return klass?.name_template ? { template: klass.name_template, values: valuesFor(klass.name, users.find(({ id }) => id === ownerId)?.display_name ?? '', at) } : null;
}

/** Il nome che il server darà a un file quando entra nella sua prima classe, quella principale. '' se la classe non ha un modello. */
export function templateName(/** @type {Context} */ context, /** @type {Named} */ file, /** @type {string | undefined} */ classId) {
  const found = filling(context, file, classId);
  return found ? nameBy(found.template, file.name, found.values) : '';
}

/** Come si riconosce ciò che un modello ha già scritto. La data può essere quella di una versione di prima. @type {Record<string, string>} */
const SHAPES = { nome: '(.+)', data: '\\d{4}-\\d{2}-\\d{2}', anno: '\\d{4}', mese: '\\d{2}' };
const literal = (/** @type {string} */ text) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/** Il nome secondo il modello, da proporre a chi rinomina: "2026-12-04 Bolletta" lo segue già, e la data non raddoppia. '' se la classe non ha un modello. */
export function suggestedName(/** @type {Context} */ context, /** @type {Named} */ file, /** @type {string | undefined} */ classId) {
  const found = filling(context, file, classId);
  if (!found) return '';
  const { stem, ext } = splitName(file.name);
  // Ai posti dispari di `split` ci sono i segnaposto.
  const shape = found.template.trim().split(TOKEN).map((piece, i) => (i % 2 ? SHAPES[piece] ?? literal(found.values[piece]) : literal(piece))).join('');
  const own = new RegExp(`^${shape}$`, 's').exec(stem)?.[1] ?? stem;
  return templateName(context, { ...file, name: joinName(own, ext) }, classId);
}
