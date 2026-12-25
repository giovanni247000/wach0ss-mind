import { ApiError } from '../api.js';
import { ask, problemLine } from '../dialogs.js';
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { told } from './job-words.js';
import { act, meter, slot, steady } from './pieces.js';
import { isActive } from './state.js';
import { homeOf, nameOf } from './words.js';

// Il lavoro in corso, o com'è finito: a che punto è, come si ferma, che cosa si può fare se non è riuscito. Resta finché qualcuno non lo chiude.

/** @typedef {import('./desk.js').Desk} Desk */
/** @typedef {import('./state.js').Job} Job */

/** Dopo quanto tempo a Mind spento si dice che ci sta mettendo più del previsto. */
const LATE = 10 * 60_000;

const STEPS = ['Preparo il disco', 'Copio', 'Controllo', 'Passo ai file nuovi'];
/** @type {Record<Job['step'], number>} */
const PLACE = { wait: 0, erase: 0, connect: 0, copy: 1, clean: 1, check: 2, switch: 3 };

/** A che punto si è, tra tutto ciò che c'è da fare: la barra ricomincia a ogni passo. */
const steps = (/** @type {number} */ now) => h('ol', { class: 'disk-steps' }, STEPS.map((name, i) =>
  h('li', { 'data-done': i < now, 'aria-current': i === now ? 'step' : null }, h('span', { class: 'disk-step', 'aria-hidden': true }, i < now ? icon('check') : String(i + 1)), h('span', {}, name))));

async function askToStop(/** @type {Desk} */ desk, /** @type {Job} */ job) {
  const isMove = job.kind === 'archive';
  await steady(() => ask({
    title: isMove ? 'Fermare lo spostamento?' : 'Fermare il lavoro?', confirm: 'Ferma',
    body: isMove
      ? [h('p', {}, `I file restano ${homeOf(desk.answer).on}, dove sono adesso, e Mind continua a usarli.`),
        h('p', {}, `Poi puoi riprendere da dove ero arrivato, o lasciar perdere: in quel caso tolgo ${nameOf(job.disk).from} ciò che avevo copiato.`)]
      : [h('p', {}, 'Non è ancora cominciato: non cambia nulla.')],
    run: async () => {
      try {
        await desk.send('post', '/admin/disks/job/stop');
      } catch (error) {
        const code = error instanceof ApiError && error.code === 'disk_refused' ? error.details['code'] : null;
        // Intanto è finito: com'è andata si legge in cima.
        if (code === 'gone') return;
        throw code === 'busy' ? new ApiError(409, 'disk_refused', 'È troppo tardi per fermarmi: sto già finendo.') : error;
      }
    },
  }));
}

/** Che cosa si può fare adesso. */
function commands(/** @type {Desk} */ desk, /** @type {Job} */ job) {
  const problem = problemLine();
  const close = (/** @type {string} */ label, kind = '') => act(problem, label, () => desk.send('delete', '/admin/disks/job'), kind);
  const retry = (/** @type {string} */ label, kind = '', body = {}) => act(problem, label, () => desk.send('post', '/admin/disks/job/retry', body), kind);
  if (isActive(job)) return job.can_stop && !desk.awaySince ? h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => void askToStop(desk, job) }, job.kind === 'archive' ? 'Ferma lo spostamento…' : 'Ferma…')) : null;
  if (!job.can_retry) return [problem, h('div', { class: 'actions' }, close('Ho capito', 'primary'))];
  const canLose = job.kind === 'archive' && job.reason?.code === 'unreadable_files';
  return [problem, h('div', { class: 'actions' },
    canLose && retry('Sposta tutti gli altri', 'primary', { accept_losses: true }),
    retry(job.state === 'stopped' ? 'Riprendi' : 'Riprova', canLose ? '' : 'primary'),
    close('Lascia perdere'))];
}

/** @param {Desk} desk */
export function jobStrip(desk) {
  /** Dopo il controllo si copiano gli ultimi arrivi, e si ricontrolla: a chi guarda non deve sembrare che si torni indietro. */
  let furthest = { id: '', step: 0 };
  /** @type {{ first: HTMLElement, bar: ReturnType<typeof meter> | null } | null} */
  let drawn = null;
  const jobOf = () => (desk.answer.available ? desk.answer.job : null);
  const words = (/** @type {Job} */ job) => told(/** @type {import('./state.js').Storage} */ (desk.answer), job, { free: desk.room.free, isLate: desk.awaySince > 0 && Date.now() - desk.awaySince > LATE });
  const stepOf = (/** @type {Job} */ job) => {
    // Se Mind non risponde l'ultimo passo è solo supposto: non si tiene.
    if (desk.awaySince) return PLACE[job.step];
    furthest = { id: job.id, step: Math.max(PLACE[job.step], furthest.id === job.id ? furthest.step : 0) };
    return furthest.step;
  };

  return slot(
    () => {
      const job = jobOf();
      if (!job) return null;
      const { title, lines, notes } = words(job);
      return [job.id, job.state, job.can_stop, job.can_retry, desk.awaySince > 0, stepOf(job), title, lines.slice(1), notes];
    },
    () => {
      const job = jobOf();
      drawn = null;
      if (!job) return null;
      const { title, lines, notes } = words(job);
      const active = isActive(job);
      const isBad = !active && job.state !== 'done';
      const first = h('p', { class: active ? 'disk-point' : null }, lines[0]);
      const bar = active ? meter(title) : null;
      drawn = { first, bar };
      return h('section', { class: isBad ? 'notice warn disk-work' : 'notice disk-work' },
        !active && icon(isBad ? 'warning' : 'check'),
        h('div', { class: 'disk-told' },
          h('h2', { 'aria-live': 'polite' }, title), lines.length > 0 && first, bar?.element, lines.slice(1).map((line) => h('p', {}, line)),
          active && job.kind === 'archive' && steps(stepOf(job)),
          notes.map((line) => h('p', { class: active ? 'hint' : null }, line)), commands(desk, job)));
    },
    () => {
      const job = jobOf();
      if (!job || !drawn) return;
      const [line = ''] = words(job).lines;
      if (drawn.first.textContent !== line) drawn.first.textContent = line;
      drawn.bar?.set(job.done, job.state === 'switching' ? 0 : job.total);
    },
  );
}
