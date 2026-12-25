import { iconButton } from '../controls.js';
import { h } from '../dom.js';
import { bytes, number } from '../format.js';
import { joinName } from '../names.js';
import { thumb } from '../thumbs.js';
import { arrange } from './arrange.js';
import { kindOf } from './names.js';

// I file del foglio «Carica», una riga ciascuno: che cos'è, come si chiamerà, e come toglierlo.

/**
 * Un file scelto e non ancora in coda. `stem` ed `ext` sono il suo nome; `text` è ciò che c'è scritto nel campo; `path` le cartelle del computer in cui stava, se è arrivato con loro;
 * `isRead`: il browser riesce a leggerlo
 * @typedef {{ file: File, path: string[], stem: string, ext: string, text: string, isRead: boolean }} Draft
 */

/** Quanti se ne vedono subito, e quanti si aggiungono per volta. */
const [FIRST, MORE] = [4, 200];
/** Oltre questo peso una foto resta un'icona: per rimpicciolirla il browser la deve leggere intera. */
const HEAVY = 40_000_000;
let serial = 0;

/** "PDF · 2,4 MB", e da dove viene se era in una cartella. */
export const about = (/** @type {Pick<Draft, 'ext' | 'file' | 'path'>} */ { ext, file, path }) => [ext.toUpperCase(), bytes(file.size), path.join('/')].filter(Boolean).join(' · ');

/** Disegna le foto al posto dell'icona, una alla volta e solo quelle che si vedono. @returns {(place: HTMLElement, file: File) => void} */
function previews(/** @type {AbortSignal} */ signal) {
  /** @type {WeakMap<Element, File>} */
  const files = new WeakMap();
  let turn = Promise.resolve();
  const draw = async (/** @type {Element} */ place) => {
    if (signal.aborted || !place.isConnected) return;
    try {
      const picture = await createImageBitmap(/** @type {File} */ (files.get(place)), { resizeHeight: 96, resizeQuality: 'medium' });
      const canvas = h('canvas', { class: 'upload-picture', width: picture.width, height: picture.height });
      canvas.getContext('bitmaprenderer').transferFromImageBitmap(picture);
      place.replaceChildren(canvas);
    } catch {
      // Un formato che questo browser non conosce: resta l'icona.
    }
  };
  const watcher = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      watcher.unobserve(target);
      turn = turn.then(() => draw(target));
    }
  });
  signal.addEventListener('abort', () => watcher.disconnect(), { once: true });
  return (place, file) => {
    files.set(place, file);
    watcher.observe(place);
  };
}

/**
 * L'elenco. `onname`: è cambiato un nome; `onremove`: un file non si vuole più.
 * @param {{ onname: () => void, onremove: (draft: Draft) => void, signal: AbortSignal }} options
 */
export function draftList({ onname, onremove, signal }) {
  /** @typedef {{ element: HTMLElement, input: any, note: HTMLElement }} Row */
  /** @type {WeakMap<Draft, Row>} */
  const rows = new WeakMap();
  const preview = previews(signal);
  /** @type {{ drafts: Draft[], describe: (at: number) => string }} */
  let last = { drafts: [], describe: () => '' };
  let shown = FIRST;
  const list = h('ul', {});
  const more = h('button', { type: 'button', class: 'quiet', onclick: () => {
    const from = shown;
    shown = shown === FIRST ? MORE : shown + MORE;
    draw();
    row(last.drafts[from]).input.focus();
  } });

  /** @returns {Row} */
  function row(/** @type {Draft} */ draft) {
    const known = rows.get(draft);
    if (known) return known;
    const { file, stem, ext, text } = draft;
    const id = `file-${++serial}`;
    const kind = kindOf(ext, file.type);
    const place = thumb({ id: '', rev: 0, kind, has_thumbnail: false });
    if (kind === 'image' && file.size < HEAVY) preview(place, file);
    const note = h('p', { class: 'hint', id: `${id}-nota` });
    const input = h('input', {
      type: 'text', id, value: text, 'aria-label': 'Nome', 'aria-describedby': note.id, maxlength: 200, autocomplete: 'off', spellcheck: 'false',
      oninput: () => {
        draft.text = input.value;
        onname();
      },
    });
    const element = h('li', { class: 'upload-draft' }, place, h('div', { class: 'upload-name' }, input, note), iconButton({ icon: 'close', label: `Togli ${joinName(stem, ext)}`, onclick: () => remove(draft) }));
    const made = { element, input, note };
    rows.set(draft, made);
    return made;
  }

  /** Il fuoco passa al vicino: chi ne toglie più d'uno con la tastiera non ricomincia da capo. */
  function remove(/** @type {Draft} */ draft) {
    const at = last.drafts.indexOf(draft);
    onremove(draft);
    const next = last.drafts[Math.min(at, last.drafts.length - 1)];
    if (next) row(next).element.querySelector('button')?.focus();
  }

  function draw() {
    const { drafts, describe } = last;
    const visible = drafts.slice(0, shown).map(row);
    visible.forEach(({ input, note }, i) => {
      note.textContent = describe(i);
      note.title = note.textContent;
      input.title = input.value;
    });
    arrange(list, visible.map(({ element }) => element));
    more.hidden = drafts.length <= shown;
    const next = shown === FIRST ? MORE : shown + MORE;
    more.textContent = drafts.length <= next ? `Mostra tutti i ${number(drafts.length)} file` : `Mostra ${number(next)} file su ${number(drafts.length)}`;
  }

  return {
    element: h('div', { class: 'upload-list' }, list, more),
    /** `describe` dice che cosa scrivere sotto il nome di un file, dato il suo posto nell'elenco. */
    draw(/** @type {Draft[]} */ drafts, /** @type {(at: number) => string} */ describe) {
      last = { drafts, describe };
      draw();
    },
    /** Porta al nome di un file, anche se non si vede ancora. */
    focus(/** @type {number} */ at) {
      shown = Math.max(shown, at + 1);
      draw();
      row(last.drafts[at]).input.focus();
    },
  };
}
