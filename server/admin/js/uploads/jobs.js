import { iconButton } from '../controls.js';
import { h } from '../dom.js';
import { bytes, number } from '../format.js';
import { icon } from '../icons.js';
import { splitName } from '../names.js';
import { thumb } from '../thumbs.js';
import { arrange } from './arrange.js';
import { kindOf } from './names.js';

// I file in coda, una riga ciascuno: a che punto sono, e che cosa se ne può fare.

/** @typedef {import('./queue.js').Job} Job */
/** @typedef {import('./queue.js').Queue} Queue */
/** Le domande da fare prima. @typedef {{ cancel: (jobs: Job[]) => void, reclass: (job: Job) => void }} Questions */
/** @typedef {{ element: HTMLElement, update: () => void }} Row */

/** Di più insieme non se ne guardano, e scrivere ogni volta mille righe rallenterebbe la pagina. */
const MOST = 100;

/** A che punto è un file. */
export function stateOf(/** @type {Job} */ { state, isHeld, sent, problem, replaces, file: { size } }) {
  if (state === 'failed') return problem;
  const some = sent && sent < size ? `${bytes(sent)} di ${bytes(size)}` : bytes(size);
  const now = state === 'done' ? `Caricato · ${bytes(size)}`
    : state === 'running' ? (size && sent === size ? 'Il server lo sta registrando' : `${bytes(sent)} di ${bytes(size)}`)
      : `${isHeld ? 'In pausa' : 'In attesa'} · ${some}`;
  return replaces ? `Nuova versione · ${now}` : now;
}

/** @returns {Row} */
function newRow(/** @type {Job} */ job, /** @type {Queue} */ queue, /** @type {Questions} */ questions) {
  const { name, file } = job;
  const note = h('p', {});
  const bar = h('span', { class: 'upload-bar', 'aria-hidden': true });
  const fix = h('button', { type: 'button', class: 'quiet', onclick: () => (job.remedy === 'classes' ? questions.reclass(job) : queue.retry([job])) });
  const hold = iconButton({ icon: 'pause', label: '', onclick: () => (job.isHeld ? queue.resume([job]) : queue.pause([job])) });
  const drop = iconButton({ icon: 'close', label: `Rinuncia a ${name}`, onclick: () => questions.cancel([job]) });
  const done = icon('check');
  const element = h('li', { class: 'upload-job' }, thumb({ id: '', rev: 0, kind: kindOf(splitName(name).ext, file.type), has_thumbnail: false }),
    h('div', { class: 'upload-name' }, h('p', { class: 'upload-title', title: name }, name), note, bar, fix), hold, drop, done);
  let shown = '';
  return {
    element,
    update() {
      const { state, isHeld, sent, remedy } = job;
      note.textContent = note.title = stateOf(job);
      bar.style.setProperty('--w', String(file.size ? (sent / file.size) * 100 : 0));
      // I comandi cambiano di rado: ridisegnarli a ogni pezzo arrivato toglierebbe di mano il pulsante a chi lo sta premendo.
      const now = `${state} ${isHeld} ${remedy}`;
      if (now === shown) return;
      shown = now;
      const isFailed = state === 'failed';
      note.className = isFailed ? 'problem' : 'hint';
      bar.hidden = isFailed || state === 'done' || (state === 'waiting' && !sent);
      fix.hidden = !isFailed || remedy === 'none';
      fix.textContent = remedy === 'classes' ? 'Cambia classi' : 'Riprova';
      drop.hidden = state === 'done';
      done.toggleAttribute('hidden', state !== 'done');
      hold.hidden = isFailed || state === 'done';
      hold.replaceChildren(icon(isHeld ? 'play' : 'pause'));
      hold.title = isHeld ? `Riprendi ${name}` : `Metti in pausa ${name}`;
      hold.setAttribute('aria-label', hold.title);
    },
  };
}

/**
 * Un gruppo di file nello stesso stato.
 * @param {string} title
 * @param {Queue} queue
 * @param {Questions} questions
 * @param {HTMLElement} [action] un comando che vale per tutto il gruppo
 */
export function jobSection(title, queue, questions, action) {
  /** @type {WeakMap<Job, Row>} */
  const rows = new WeakMap();
  const list = h('ul', {});
  const rest = h('p', { class: 'hint' });
  const element = h('section', { class: 'upload-section' }, h('header', {}, h('h3', {}, title), action), list, rest);
  return {
    element,
    draw(/** @type {Job[]} */ jobs) {
      element.hidden = !jobs.length;
      const visible = jobs.slice(0, MOST).map((job) => {
        const row = rows.get(job) ?? newRow(job, queue, questions);
        rows.set(job, row);
        row.update();
        return row.element;
      });
      arrange(list, visible);
      rest.textContent = jobs.length > MOST ? `E altri ${number(jobs.length - MOST)}.` : '';
    },
  };
}
