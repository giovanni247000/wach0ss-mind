import { idsOf, isPrivate, undivided } from '../archive.js';
import { number } from '../format.js';

// Le regole con cui il server accetta un cambio di classi (docs/API.md, 2.3): servono a non proporre ciò che verrebbe rifiutato, e a dire prima chi vedrà i file dopo.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('../parts.js').Class} Class */
/** Chi guarda, e le classi con i suoi permessi. @typedef {Pick<import('../parts.js').Context, 'me' | 'classes'>} Rights */

const find = (/** @type {Class[]} */ classes, /** @type {string} */ id) => classes.find((klass) => klass.id === id && klass.area === 'files');

/** Mettere una classe: serve "aggiunge"; una personale la mette solo chi possiede il file. */
function canPut(/** @type {Rights} */ { me, classes }, /** @type {string} */ id, /** @type {Item} */ item) {
  const klass = find(classes, id);
  return !!klass && (me.role === 'admin' || (klass.grant.add && (klass.scope === 'shared' || item.owner_id === me.id)));
}
/** Togliere una classe fa sparire il file a chi lo vedeva da lì: serve lo stesso permesso che per eliminarlo. */
function canTake(/** @type {Rights} */ { me, classes }, /** @type {string} */ id, /** @type {Item} */ item) {
  const klass = find(classes, id);
  return !!klass && (me.role === 'admin' || (item.owner_id === me.id ? klass.grant.delete !== 'none' : klass.grant.delete === 'all' && klass.scope === 'shared'));
}
/** Con queste classi il file si potrebbe ancora modificare: il permesso serve in ognuna. */
const staysEditable = (/** @type {Rights} */ { me, classes }, /** @type {Item} */ item, /** @type {string[]} */ ids) => me.role === 'admin' || ids.every((id) => {
  const klass = find(classes, id);
  return !!klass && (item.owner_id === me.id ? klass.grant.edit !== 'none' : klass.grant.edit === 'all' && klass.scope === 'shared');
});

/** Perché il server direbbe di no a queste classi, con le sue stesse parole; '' se accetterebbe. */
export function refusal(/** @type {Rights} */ rights, /** @type {Item} */ item, /** @type {string[]} */ after) {
  const { me, classes } = rights;
  const before = item.class_ids;
  if (!after.length) return 'Scegli almeno una classe.';
  if (!item.can.edit) return 'Non hai il permesso di modificare questo file.';
  if (!after.every((id) => find(classes, id))) return 'Una delle classi non esiste più.';
  if (me.role === 'admin') return '';
  const [was, will] = [isPrivate(classes, before), isPrivate(classes, after)];
  // Un file che smette di essere privato entra adesso, per gli altri, anche nelle classi che aveva già.
  const barred = after.find((id) => ((was && !will) || !before.includes(id)) && !canPut(rights, id, item));
  if (barred) return `Non puoi mettere file nella classe ${find(classes, barred)?.name}.`;
  const kept = before.find((id) => !after.includes(id) && !canTake(rights, id, item));
  if (kept) return `Non puoi togliere questo file dalla classe ${find(classes, kept)?.name ?? 'che aveva'}.`;
  if (will && !was && !before.every((id) => canTake(rights, id, item))) return 'Con una classe personale il file sparirebbe agli altri: può farlo solo chi potrebbe eliminarlo.';
  return '';
}

/** Dopo un cambio, si potrebbe tornare alle classi di prima? No se non ne aveva, o se intanto si è perso un permesso. */
export const canGoBack = (/** @type {Rights} */ rights, /** @type {Item} */ item, /** @type {string[]} */ after) =>
  refusal(rights, { ...item, class_ids: after, can: { ...item.can, edit: staysEditable(rights, item, after) } }, item.class_ids) === '';

/** Ciò che si mette e si toglie a uno o più file insieme: `idsOf` dice che cosa ha già ognuno. */
class Marks {
  /** Nell'ordine in cui sono state scelte. @type {string[]} */
  added = [];
  /** @type {string[]} */
  removed = [];

  constructor(/** @type {Item[]} */ items, /** @type {(item: Item) => string[]} */ had) {
    this.items = items;
    this.had = had;
  }

  /** Quanti file la avranno. @returns {'all' | 'some' | 'none'} */
  mark(/** @type {string} */ id) {
    if (this.added.includes(id)) return 'all';
    const count = this.removed.includes(id) ? 0 : this.#owners(id);
    return count === 0 ? 'none' : count === this.items.length ? 'all' : 'some';
  }
  #owners(/** @type {string} */ id) {
    return this.items.filter((item) => this.had(item).includes(id)).length;
  }

  /** Da alcuni a tutti, a nessuno, a tutti. */
  toggle(/** @type {string} */ id) {
    const [wasOnAll, owners] = [this.mark(id) === 'all', this.#owners(id)];
    this.added = this.added.filter((other) => other !== id);
    this.removed = this.removed.filter((other) => other !== id);
    if (wasOnAll && owners) this.removed.push(id);
    if (!wasOnAll && owners < this.items.length) this.added.push(id);
  }
  after(/** @type {Item} */ item) {
    const before = this.had(item);
    return [...before.filter((id) => !this.removed.includes(id)), ...this.added.filter((id) => !before.includes(id))];
  }
}

/** Le classi che si stanno scegliendo per uno o più file, prima di salvarle. */
export class Selection extends Marks {
  /** Solo per un file: la classe che gli dà il colore. */
  main = '';

  constructor(/** @type {Item[]} */ items) {
    super(items, (item) => item.class_ids);
    this.parts = new Marks(items, (item) => item.subclass_ids ?? []);
  }

  /** Le classi che avrà un file, la principale per prima. */
  result(/** @type {Item} */ item) {
    const ids = this.after(item);
    return ids.includes(this.main) ? [this.main, ...ids.filter((id) => id !== this.main)] : ids;
  }
  /** Le sottoclassi che avrà un file: solo quelle delle classi che gli restano. */
  partsOf(/** @type {Item} */ item, /** @type {Class[]} */ classes) {
    const after = this.result(item);
    const left = idsOf(classes.filter(({ id }) => after.includes(id)));
    return this.parts.after(item).filter((id) => left.includes(id));
  }
  /** La classe divisa che qualche file prenderebbe, o terrebbe, senza una sottoclasse. Chi era già così può restarci. */
  lacking(/** @type {Class[]} */ classes) {
    for (const item of this.items) {
      const had = [...item.class_ids, ...(item.subclass_ids ?? [])];
      const lack = undivided(classes.filter((klass) => !undivided([klass], had)), [...this.result(item), ...this.partsOf(item, classes)]);
      if (lack) return lack;
    }
    return undefined;
  }
  /** Tolta una classe, delle sue sottoclassi non resta niente da dire. */
  forget(/** @type {Class} */ { subclasses = [] }) {
    const isLeft = (/** @type {string} */ id) => !subclasses.some((part) => part.id === id);
    [this.parts.added, this.parts.removed] = [this.parts.added.filter(isLeft), this.parts.removed.filter(isLeft)];
  }
  get isChanged() {
    return this.items.some((item) => this.result(item).join() !== item.class_ids.join()) || this.parts.added.length + this.parts.removed.length > 0;
  }
  /** Qualche file resterebbe senza classi. */
  get isIncomplete() {
    return this.items.some((item) => !this.result(item).length);
  }

  /** Una classe scelta qui che non si può più mettere: si ricomincia. Senza di lei, magari personale, le altre da sole farebbero vedere i file a tutti. */
  review(/** @type {Rights} */ rights) {
    if (this.added.every((id) => this.items.some((item) => canPut(rights, id, item)))) return;
    [this.added, this.removed, this.main] = [[], [], ''];
    [this.parts.added, this.parts.removed] = [[], []];
  }

  /** Si può cambiare? Con più file basta che valga per uno: degli altri dirà il server, per nome. */
  canToggle(/** @type {string} */ id, /** @type {Rights} */ rights) {
    if (this.added.includes(id) || this.removed.includes(id)) return true;
    return this.mark(id) === 'all' ? this.items.some((item) => canTake(rights, id, item)) : this.items.some((item) => !item.class_ids.includes(id) && canPut(rights, id, item));
  }
}

/**
 * Che cosa cambierà per chi vede i file, da dire prima di salvare. `null` se non cambia nulla di importante.
 * @param {Pick<import('../parts.js').Context, 'me' | 'classes' | 'users'>} context
 * @param {Selection} selection
 * @returns {{ title: string, text: string, confirm: string } | null}
 */
export function consequence({ me, classes, users }, selection) {
  const { items } = selection;
  const willBePrivate = (/** @type {Item} */ item) => isPrivate(classes, selection.result(item));
  const hidden = items.filter((item) => !isPrivate(classes, item.class_ids) && willBePrivate(item));
  if (hidden.length) {
    const one = hidden.length === 1;
    const owners = [...new Set(hidden.map((item) => item.owner_id))];
    const who = owners[0] === me.id ? `${one ? 'Lo' : 'Li'} vedrete solo tu` : `${one ? 'Lo' : 'Li'} vedranno solo ${users.find((user) => user.id === owners[0])?.display_name ?? 'chi li ha caricati'}`;
    return {
      title: one ? 'Diventa privato' : `${number(hidden.length)} file diventano privati`, confirm: one ? 'Rendi privato' : 'Rendi privati',
      text: owners.length > 1 ? 'Ognuno lo vedrà solo chi lo ha caricato, e chi amministra il server.' : `${who} e chi amministra il server.`,
    };
  }
  // Un file senza classi sta uscendo da "Da classificare": che lo vedano gli altri è lo scopo, non una sorpresa.
  const shown = items.filter((item) => item.class_ids.length && isPrivate(classes, item.class_ids) && !willBePrivate(item));
  if (!shown.length) return null;
  const one = shown.length === 1;
  const reached = new Set(shown.flatMap((item) => selection.result(item)));
  const names = new Intl.ListFormat('it', { type: 'disjunction' }).format(classes.filter((klass) => reached.has(klass.id)).map((klass) => klass.name));
  return {
    title: one ? 'Diventa visibile ad altri' : `${number(shown.length)} file diventano visibili ad altri`, confirm: one ? 'Rendi visibile' : 'Rendi visibili',
    text: `${one ? 'Lo' : 'Li'} vedrà chi può vedere ${names}.`,
  };
}
