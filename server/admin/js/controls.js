import { asked, idsOf, missingPart, undivided } from './archive.js';
import { tell } from './dialogs.js';
import { h } from './dom.js';
import { icon } from './icons.js';
import { tile } from './parts.js';

// Comandi che ritornano in tutte le pagine: pulsanti con icona, menu, scelte, ricerca.

/** @typedef {import('./dom.js').Child} Child */

/**
 * Un pulsante con la sola icona. L'etichetta si legge fermandoci sopra, o con un lettore di schermo.
 * @param {{ icon: string, label: string, class?: string, [attribute: string]: any }} options
 */
export const iconButton = ({ icon: name, label, class: kind = '', ...rest }) =>
  h('button', { type: 'button', class: `icon-button ${kind}`.trim(), 'aria-label': label, title: label, ...rest }, icon(name));

/** Un pulsante con icona e testo. @param {{ icon: string, label: string, class?: string, [attribute: string]: any }} options */
export const textButton = ({ icon: name, label, class: kind = '', ...rest }) => h('button', { type: 'button', class: `with-icon ${kind}`.trim(), ...rest }, icon(name), h('span', {}, label));

/**
 * Una voce di menu: `run` o `href`. Con `disabled` si vede ma non si può usare, e il testo dice perché. `null` e `false` si saltano, `'-'` è una riga di separazione.
 * @typedef {{ label: string, icon?: string, run?: () => unknown, href?: string, danger?: boolean, checked?: boolean, disabled?: string | false }} Entry
 */
/** `heading`: il titolo di un gruppo di voci. @typedef {Entry | { heading: string } | '-' | null | false | undefined} Item */

/** Il menu aperto da ogni pulsante. Una voce può aprirne un altro dallo stesso, prima che il primo dica di essersi chiuso. @type {WeakMap<Element, Element>} */
const opened = new WeakMap();
/** L'ultimo menu chiuso: toccare di nuovo il suo pulsante lo chiude e basta. @type {{ anchor: Element | null, at: number }} */
let closed = { anchor: null, at: 0 };

/** Il pulsante del mouse è ancora giù. Sul Mac il menu del tasto destro si chiede a quel punto, ma Safari e Firefox, quando il pulsante torna su, chiudono ciò che si è aperto intanto: allora si aspetta. */
let isDown = false;
/** @type {(() => void) | null} */
let waiting = null;
/** Il menu sta per aprirsi. Chi lo chiede con Ctrl usa il pulsante sinistro, e Safari dopo manda anche un clic: non è per ciò che sta sotto. */
let isSpent = false;
for (const type of ['pointerdown', 'pointerup', 'pointercancel']) {
  addEventListener(type, (/** @type {any} */ event) => {
    isDown = type === 'pointerdown' && event.pointerType === 'mouse';
    const open = type === 'pointerup' && waiting;
    waiting = null;
    if (!open) return;
    isSpent = true;
    setTimeout(() => {
      isSpent = false;
      open();
    });
  }, { capture: true });
}
addEventListener('click', (event) => {
  if (!isSpent) return;
  event.preventDefault();
  event.stopImmediatePropagation();
}, { capture: true });

/**
 * Apre un menu accanto a `anchor`, o nel punto `at` (il tasto destro).
 * @param {HTMLElement} anchor
 * @param {Item[]} entries
 * @param {{ label?: string, at?: { x: number, y: number } }} [options]
 */
export function popup(anchor, entries, { label = 'Azioni', at } = {}) {
  if (at && isDown) {
    waiting = () => popup(anchor, entries, { label, at });
    return;
  }
  if (!at && closed.anchor === anchor && performance.now() - closed.at < 250) return;
  const hide = () => element.hidePopover();
  // Una voce sola che si accende e si spegne non è una scelta tra più: aprendo il menu dalla tastiera non deve trovarsi sotto Invio.
  const isChoice = entries.filter((entry) => !!entry && entry !== '-' && 'checked' in entry && entry.checked !== undefined).length > 1;
  const items = entries.filter((entry) => !!entry).map((entry) => {
    if (entry === '-') return h('hr');
    if ('heading' in entry) return h('p', { class: 'popup-heading' }, entry.heading);
    const { label: text, icon: name, run, href, danger, checked, disabled } = /** @type {Entry} */ (entry);
    const content = [name ? icon(name) : checked !== undefined && h('span', { class: 'popup-check' }, checked && icon('check')), h('span', {}, text, disabled && h('span', { class: 'hint' }, disabled))];
    const props = { role: checked === undefined ? 'menuitem' : isChoice ? 'menuitemradio' : 'menuitemcheckbox', 'aria-checked': checked === undefined ? null : String(checked), class: danger ? 'popup-danger' : '', tabindex: -1 };
    if (href) return h('a', { ...props, href, onclick: hide }, ...content);
    return h('button', { ...props, type: 'button', 'aria-disabled': disabled ? 'true' : null, onclick: () => {
      if (disabled) return;
      hide();
      void run?.();
    } }, ...content);
  });
  const commands = items.filter((item) => item.tagName === 'A' || item.tagName === 'BUTTON');
  const element = h('div', {
    class: 'popup', role: 'menu', 'aria-label': label, popover: 'auto',
    onkeydown: (/** @type {KeyboardEvent} */ event) => {
      const now = commands.indexOf(document.activeElement);
      const next = { ArrowDown: now + 1, ArrowUp: now < 0 ? -1 : now - 1, Home: 0, End: -1 }[event.key];
      if (next === undefined) return event.key === 'Tab' ? hide() : undefined;
      event.preventDefault();
      // Dopo un clic Safari da sé non mostra dove si è.
      commands.at(next >= commands.length ? 0 : next)?.focus(/** @type {FocusOptions} */ ({ focusVisible: true }));
    },
    ontoggle: (/** @type {any} */ event) => {
      if (event.newState !== 'closed') return;
      const focused = element.contains(document.activeElement);
      element.remove();
      if (opened.get(anchor) !== element) return;
      closed = { anchor, at: performance.now() };
      anchor.removeAttribute('aria-expanded');
      if (focused) anchor.focus({ preventScroll: true });
    },
  }, items);
  // Dentro una finestra aperta: ciò che sta fuori non si può toccare.
  (anchor.closest('dialog') ?? document.body).append(element);
  anchor.setAttribute('aria-expanded', 'true');
  opened.set(anchor, element);
  element.showPopover();
  const [box, own] = [anchor.getBoundingClientRect(), element.getBoundingClientRect()];
  const left = at ? at.x : box.left + own.width > innerWidth - 8 ? box.right - own.width : box.left;
  const below = at ? at.y : box.bottom + 4;
  const top = below + own.height <= innerHeight - 8 ? below : at ? innerHeight - own.height - 8 : box.top - own.height - 4;
  element.style.setProperty('--x', `${Math.round(Math.max(8, Math.min(left, innerWidth - own.width - 8)))}px`);
  element.style.setProperty('--y', `${Math.round(Math.max(8, top))}px`);
  (commands.find((item) => isChoice && item.getAttribute('aria-checked') === 'true') ?? commands[0])?.focus({ preventScroll: true });
}

/**
 * Il pulsante "altre azioni". `entries` si chiede ogni volta che si apre.
 * @param {() => Item[]} entries
 * @param {string} [label]
 */
export const moreButton = (entries, label = 'Altre azioni') =>
  iconButton({ icon: 'more', label, 'aria-haspopup': 'menu', onclick: (/** @type {any} */ event) => {
    event.stopPropagation();
    popup(event.currentTarget, entries(), { label });
  } });

let groups = 0;
/**
 * Poche alternative, una accanto all'altra.
 * @param {{ label: string, options: { value: string, label: string, icon?: string }[], value: string, onpick: (value: string) => void }} options con `icon` si vede solo quella
 */
export function segmented({ label, options, value, onpick }) {
  const name = `scelta-${++groups}`;
  return h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': label }, options.map((option) => h('label', { title: option.icon ? option.label : null },
    h('input', { type: 'radio', name, value: option.value, checked: option.value === value, 'aria-label': option.icon ? option.label : null, onchange: () => onpick(option.value) }),
    h('span', {}, option.icon ? icon(option.icon) : option.label))));
}

/**
 * Un campo di ricerca: chiama `onsearch` poco dopo l'ultima lettera, o subito con Invio.
 * @param {{ label: string, value?: string, onsearch: (text: string) => void, id?: string }} options
 */
export function searchBox({ label, value = '', onsearch, id }) {
  let told = value.trim();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const say = () => {
    clearTimeout(timer);
    const text = input.value.trim();
    clear.hidden = !input.value;
    if (text === told) return;
    told = text;
    onsearch(text);
  };
  const input = h('input', {
    type: 'search', id, value, placeholder: label, 'aria-label': label, autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'search',
    oninput: () => {
      clear.hidden = !input.value;
      clearTimeout(timer);
      timer = setTimeout(say, 250);
    },
    onkeydown: (/** @type {KeyboardEvent} */ event) => {
      if (event.key === 'Enter') say();
      if (event.key !== 'Escape' || !input.value) return;
      event.preventDefault();
      input.value = '';
      say();
    },
  });
  const clear = iconButton({ icon: 'close', label: 'Cancella la ricerca', class: 'search-clear', hidden: !value, onclick: () => {
    input.value = '';
    say();
    input.focus();
  } });
  return {
    element: h('div', { class: 'search' }, icon('search'), input, clear), input,
    get value() {
      return input.value.trim();
    },
    /** Cambia il testo senza avvisare nessuno: l'indirizzo della pagina lo dice già. */
    set value(/** @type {string} */ text) {
      if (told === text) return;
      told = input.value = text;
      clear.hidden = !text;
    },
  };
}

/**
 * Le sottoclassi di una classe, sotto di lei.
 * @param {{ name: string, klass: import('./parts.js').Class, markOf: (id: string) => 'all' | 'some' | 'none', onpick: (id: string) => void }} options
 */
export const partField = ({ name, klass, markOf, onpick }) => h('fieldset', { class: 'division', style: { '--c': klass.color } }, h('legend', {}, `Sottoclasse di ${klass.name}`),
  klass.subclasses.map((part) => {
    const input = h('input', { type: 'checkbox', id: `c-${name}-${part.id}`, checked: markOf(part.id) === 'all', onchange: () => onpick(part.id) });
    input.indeterminate = markOf(part.id) === 'some';
    return h('label', {}, input, h('span', {}, part.name));
  }));

/**
 * La scelta di una o più classi, tra quelle che si possono usare, e delle loro sottoclassi. La prima scelta è la principale.
 * Se una di quelle di partenza non si può usare si riparte da nessuna: senza la personale, le altre da sole farebbero vedere il file a tutti.
 * @param {{
 *   name: string, legend: string, hint?: Child, classes: import('./parts.js').Class[], value?: string[], single?: boolean, required?: string,
 *   notes?: (ids: string[], all: string[]) => string[], onpick?: (ids: string[]) => void,
 * }} options `value`: le classi e poi le sottoclassi; `required` è il messaggio se non se ne sceglie nessuna, e allora di una classe divisa serve anche la sottoclasse; `notes` dice che cosa comporta la scelta di adesso: `ids` sono le classi, `all` anche le sottoclassi
 * @returns {import('./forms.js').Field}
 */
export function classPicker({ name, legend, hint, classes, value = [], single = false, required, notes, onpick }) {
  const known = idsOf(classes);
  let current = value.every((id) => known.includes(id)) ? value : [];
  const problem = h('p', { class: 'problem', hidden: true });
  const about = h('div', { 'aria-live': 'polite' });
  const explain = () => about.replaceChildren(...(notes?.(asked(classes, current).class_ids, current) ?? []).map((text) => h('p', { class: 'hint' }, text)));
  explain();
  const inputs = classes.map((klass) => h('input', {
    type: single ? 'radio' : 'checkbox', name, id: `c-${name}-${klass.id}`, value: klass.id, checked: current.includes(klass.id),
    onchange: (/** @type {any} */ event) => {
      const others = single ? [] : current.filter((id) => id !== klass.id);
      choose(event.currentTarget.checked ? [...others, klass.id] : others);
      drawParts();
    },
  }));
  /** Tolta una classe se ne vanno le sue sottoclassi. */
  function choose(/** @type {string[]} */ ids) {
    const { class_ids: classIds, subclass_ids: partIds } = asked(classes, ids);
    const left = idsOf(classes.filter(({ id }) => classIds.includes(id)));
    current = [...classIds, ...partIds.filter((id) => left.includes(id))];
    tell(problem, '');
    explain();
    onpick?.(current);
  }
  const divisions = h('div', { class: 'divisions' });
  const drawParts = () => divisions.replaceChildren(...classes.filter((klass) => current.includes(klass.id) && klass.subclasses?.length).map((klass) => partField({
    name, klass, markOf: (id) => (current.includes(id) ? 'all' : 'none'), onpick: (id) => choose(current.includes(id) ? current.filter((other) => other !== id) : [...current, id]),
  })));
  drawParts();
  const options = classes.map((klass, i) => h('label', { class: 'class-option', title: klass.description || null }, inputs[i], tile(klass), h('span', { class: 'class-name' }, klass.name)));
  const filter = classes.length > 14 && searchBox({
    label: 'Cerca una classe', id: `c-${name}-cerca`,
    onsearch: (text) => {
      const wanted = text.toLocaleLowerCase('it');
      options.forEach((option, i) => (option.hidden = !classes[i].name.toLocaleLowerCase('it').includes(wanted)));
    },
  }).element;
  return {
    name, input: inputs,
    element: h('fieldset', { class: 'field' }, h('legend', {}, legend), hint && h('p', { class: 'hint' }, hint), filter, h('div', { class: 'class-options' }, options), divisions, about, problem),
    get value() {
      return current;
    },
    set value(ids) {
      current = ids;
      inputs.forEach((input, i) => (input.checked = ids.includes(classes[i].id)));
      drawParts();
      explain();
    },
    problem: (text) => tell(problem, text),
    valid() {
      const text = !required ? '' : current.length ? missingPart(classes, current) : required;
      tell(problem, text);
      return !text;
    },
    focus() {
      const lack = required ? undivided(classes, current) : undefined;
      (lack ? document.getElementById(`c-${name}-${lack.subclasses?.[0].id}`) : inputs.find((input) => input.checked) ?? inputs[0])?.focus();
    },
  };
}
