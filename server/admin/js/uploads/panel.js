import { iconButton, textButton } from '../controls.js';
import { h } from '../dom.js';
import { bytes, counted, number, total as span } from '../format.js';
import { icon } from '../icons.js';
import { jobSection } from './jobs.js';

// A che punto sono i caricamenti: una capsula in basso a destra e, premendola, il riquadro con l'elenco. Restano cambiando pagina.

/** @typedef {import('./queue.js').Queue} Queue */
/** @typedef {'running' | 'paused' | 'away' | 'failed' | 'done' | 'empty'} Mood */

/** @type {Record<Mood, string>} */
const SYMBOLS = { running: 'upload', paused: 'pause', away: 'clock', failed: 'warning', done: 'check', empty: 'check' };

/** La cosa più importante da dire: prima ciò che manca, poi ciò che non è riuscito, poi ciò che è arrivato. @returns {{ mood: Mood, text: string }} */
export function headline(/** @type {Queue} */ queue) {
  const { jobs, pending, failed } = queue;
  if (pending.length) {
    const files = counted(pending.length, 'file', 'file');
    if (queue.isPaused) return { mood: 'paused', text: `In pausa, ${files}` };
    if (queue.isAway) return { mood: 'away', text: `In attesa del server, ${files}` };
    return { mood: 'running', text: `Carico ${files}` };
  }
  if (failed.length) return { mood: 'failed', text: failed.length === 1 ? 'Un file non caricato' : `${number(failed.length)} file non caricati` };
  if (jobs.length) return { mood: 'done', text: jobs.length === 1 ? 'Caricato' : `${number(jobs.length)} file caricati` };
  return { mood: 'empty', text: 'Tutto caricato' };
}

/** "34 MB di 210 MB" e "8,2 MB/s · ancora 3 min": la seconda parte manca finché è presto per dirla. @returns {string[]} */
export function pace(/** @type {{ sent: number, total: number }} */ { sent, total }, /** @type {number} */ speed) {
  const left = speed ? (total - sent) / speed : 0;
  return [`${bytes(sent)} di ${bytes(total)}`, ...(left ? [`${bytes(Math.round(speed))}/s · ${left < 60 ? 'meno di 1 min' : `ancora ${span(left)}`}`] : [])];
}

/**
 * @param {HTMLElement} place
 * @param {Queue} queue
 * @param {import('./jobs.js').Questions} questions
 * @returns {() => void} da chiamare quando la coda è cambiata
 */
export function openPanel(place, queue, questions) {
  let isOpen = false;
  let said = '';
  /** La velocità cambia di continuo: si riscrive una volta al secondo, altrimenti non si legge. */
  let measured = { at: 0, speed: 0 };

  const ring = h('span', { class: 'upload-ring', 'aria-hidden': true });
  const text = h('span', { class: 'upload-text' });
  const percent = h('span', { class: 'number' });
  const alarm = h('span', { class: 'upload-alarm', title: 'Alcuni file non caricati' }, icon('warning'), h('span', { class: 'hidden-text' }, 'Alcuni file non caricati'));
  const capsule = h('button', {
    type: 'button', class: 'upload-capsule', id: 'caricamenti-apri', 'aria-expanded': 'false', 'aria-controls': 'caricamenti', title: 'Apre l\'elenco dei caricamenti', onclick: () => show(true),
  }, ring, text, percent, alarm);

  const title = h('h2', { tabindex: -1 }, 'Caricamenti');
  const about = h('p', { class: 'hint' });
  const again = h('button', { type: 'button', class: 'quiet', onclick: () => queue.retry(queue.failed.filter(({ remedy }) => remedy === 'retry')) }, 'Riprova tutti');
  const failed = jobSection('Non riusciti', queue, questions, again);
  const others = [['In corso', 'running'], ['In attesa', 'waiting'], ['Caricati', 'done']].map(([name, state]) => ({ state, section: jobSection(name, queue, questions) }));
  const nothing = h('p', { class: 'upload-nothing' }, 'Qui vedi i file mentre arrivano sul server.');
  const pause = textButton({ icon: 'pause', label: 'Metti in pausa', onclick: () => queue.pause(queue.pending) });
  const resume = textButton({ icon: 'play', label: 'Riprendi', onclick: () => queue.resume(queue.pending) });
  const drop = h('button', { type: 'button', class: 'danger-quiet', onclick: () => questions.cancel([...queue.pending, ...queue.failed]) }, 'Rinuncia a tutti');
  const foot = h('div', { class: 'actions' }, pause, resume, drop);
  const card = h('div', { class: 'upload-card', id: 'caricamenti', hidden: true, onkeydown: (/** @type {KeyboardEvent} */ event) => {
    if (event.key === 'Escape') show(false);
  } }, h('header', {}, h('div', {}, title, about), iconButton({ icon: 'down', label: 'Riduci', onclick: () => show(false) })),
  h('div', { class: 'upload-sections' }, failed.element, others.map(({ section }) => section.element), nothing), foot);
  const status = h('p', { class: 'hidden-text', role: 'status' });
  place.append(status, capsule, card);

  function show(/** @type {boolean} */ on) {
    isOpen = on;
    draw();
    if (on) title.focus();
    else if (!place.hidden) capsule.focus();
    else /** @type {HTMLElement | null} */ (document.querySelector('h1'))?.focus();
  }

  /** A voce si dice solo quando cambia come va, non a ogni file. */
  function say(/** @type {string} */ now, /** @type {string} */ words) {
    if (now === said) return;
    said = now;
    // Un attimo dopo: ciò che compare insieme al suo riquadro non viene letto.
    setTimeout(() => (status.textContent = words), 100);
  }

  function drawCard(/** @type {Mood} */ mood, /** @type {string} */ words) {
    const { pending, progress } = queue;
    const isActive = pending.length > 0;
    const lines = mood === 'paused' ? ['In pausa'] : mood === 'away' ? ['In attesa del server: riprendono da soli'] : mood === 'running' ? pace(progress, measured.speed) : [words];
    about.replaceChildren(...lines.map((line) => h('span', {}, line)));
    failed.draw(queue.failed);
    again.hidden = queue.failed.length < 2 || !queue.failed.some(({ remedy }) => remedy === 'retry');
    for (const { section, state } of others) section.draw(queue.jobs.filter((job) => job.state === state));
    nothing.hidden = mood !== 'empty';
    pause.hidden = !isActive || queue.isPaused;
    resume.hidden = !isActive || !queue.isPaused;
    drop.hidden = pending.length + queue.failed.length < 2;
    foot.hidden = pause.hidden && resume.hidden && drop.hidden;
  }

  function draw() {
    const { mood, text: words } = headline(queue);
    const { sent, total } = queue.progress;
    const now = performance.now();
    if (now - measured.at > 1000) measured = { at: now, speed: queue.speed };
    const isAlarming = queue.failed.length > 0 && mood !== 'failed';
    const before = ring.dataset.mood;
    if (before !== mood) ring.replaceChildren(icon(SYMBOLS[mood]));
    ring.dataset.mood = mood;
    ring.style.setProperty('--w', String(total ? (sent / total) * 100 : 0));
    text.textContent = words;
    percent.textContent = mood === 'running' && total ? `${Math.floor((sent / total) * 100)}%` : '';
    alarm.hidden = !isAlarming;
    say(`${mood}${isAlarming}`, [mood === 'empty' ? '' : words, isAlarming && 'Alcuni file non caricati'].filter(Boolean).join('. '));

    const focused = /** @type {HTMLElement | null} */ (document.activeElement);
    const wasInside = focused !== null && place.contains(focused);
    place.hidden = !isOpen && mood === 'empty';
    capsule.hidden = isOpen;
    card.hidden = !isOpen;
    if (isOpen) drawCard(mood, words);
    // Si è rinunciato a tutto: non c'è più nulla da guardare. Se invece è arrivato tutto, chi guardava lo deve leggere.
    if (isOpen && mood === 'empty' && before !== 'empty' && before !== 'done') show(false);
    // Ciò che si stava per premere può essere sparito: chi usa la tastiera riparte dal titolo del riquadro.
    else if (isOpen && wasInside) (focused.isConnected && !focused.closest('[hidden]') ? focused : title).focus({ preventScroll: true });
  }
  draw();
  return draw;
}
