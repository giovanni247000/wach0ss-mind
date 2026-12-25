import { ApiError, api } from '../api.js';
import { toastError } from '../dialogs.js';
import { throttle } from '../dom.js';
import { isActive, isGoing } from './state.js';
import { heed, isLeaving } from './watch.js';
import { diskWith, whyNot } from './words.js';

// Ciò che si sa dei dischi, tenuto aggiornato. L'elenco si rilegge quando cambia qualcosa; ciò che avanza si guarda ogni due secondi, e solo finché avanza.
// Se Mind si spegne apposta, per passare ai file sul disco nuovo, si aspetta che torni: la pagina non va ricaricata.

/** @typedef {import('./state.js').Answer} Answer */
/** @typedef {import('./state.js').Disk} Disk */
/** @typedef {import('./state.js').Pulse} Pulse */
/** @typedef {{ total: number, free: number }} Room */
/**
 * - `answer`: l'ultima risposta. Prima della prima non si disegna nulla
 * - `room`: lo spazio dove stanno i file di Mind; `trash`: che cosa c'è nel cestino
 * - `awaySince`: da quando Mind è spento apposta, 0 se risponde
 * - `leaving`: i dischi che si stanno scollegando; `parted`: l'ultimo che si può staccare
 * - `send`: chiede un cambiamento, e un rifiuto lo rende con parole che si possono mostrare
 * @typedef {{
 *   page: import('../parts.js').Page, answer: Answer, room: Room, trash: { count: number, bytes: number }, awaySince: number, leaving: Set<string>, parted: Disk | null,
 *   load: () => Promise<void>, send: (method: 'post' | 'delete', path: string, body?: object, about?: { disk?: Disk | null, use?: 'archive' | 'backup' | null }) => Promise<void>,
 *   eject: (disk: Disk) => Promise<void>, forgetParted: () => void,
 * }} Desk
 */

const EVERY = 2000;
/** Guardare che cosa contiene un disco è questione di un momento. */
const SOON = 700;

const pause = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isSilence = (/** @type {unknown} */ error) => error instanceof ApiError && (error.code === 'offline' || error.code === 'unreadable');

/** Qualcosa sta andando avanti, e la pagina lo segue. */
function isMoving(/** @type {Answer} */ answer) {
  if (answer.copy?.state === 'running') return true;
  return answer.available && (answer.looking || isActive(answer.job) || isGoing(answer.import));
}

/** Ciò che comincia o finisce. Allora cambia anche ciò che si può fare con ogni disco, e non basta sapere a che punto si è: si rilegge tutto. */
function momentOf(/** @type {Pulse | Answer} */ news) {
  const { job = null, import: work = null, change = 0 } = news.available ? news : {};
  return JSON.stringify([news.available, change, job?.id, job?.state, work?.id, work?.state, news.copy?.state === 'running']);
}

/** Lo spazio misurato sul disco dei file. Se ha più parti è quella che somiglia di più a ciò che vede il server; dove i dischi non si vedono, vale quello. @returns {Room} */
function roomIn(/** @type {Answer} */ answer, /** @type {Room} */ seen) {
  const parts = (answer.available && diskWith(answer, answer.archive)?.parts) || [];
  const [best] = parts.filter(({ used, free }) => used !== null && free !== null).sort((a, b) => Math.abs(a.size - seen.total) - Math.abs(b.size - seen.total));
  return best ? { free: /** @type {number} */ (best.free), total: /** @type {number} */ (best.free) + /** @type {number} */ (best.used) } : seen;
}

/** Un rifiuto con le parole di questa pagina. @param {unknown} error @param {Parameters<typeof whyNot>[1]} about */
function explained(error, about) {
  if (!(error instanceof ApiError)) return error;
  if (error.code === 'disk_refused') return new ApiError(error.status, error.code, whyNot(/** @type {import('./state.js').Reason} */ (error.details), about), error.details);
  if (error.code !== 'invalid_credentials') return error;
  const text = 'Non è la password con cui entri in Mind.';
  return new ApiError(error.status, error.code, text, { fields: { password: text } });
}

/**
 * @param {import('../parts.js').Page} page
 * @param {{ ondraw: () => void, onfail: (error: unknown) => void }} options `ondraw`: c'è qualcosa di nuovo da mostrare; `onfail`: non si è ancora riusciti a leggere nulla
 * @returns {Desk}
 */
export function openDesk(page, { ondraw, onfail }) {
  const { signal, context } = page;
  /** Le richieste si contano: ciò che risponde a una vecchia non sostituisce ciò che si sa da una più nuova. */
  let asked = 0;
  let taken = 0;
  let isFollowing = false;
  /** Ciò che vede il server, prima di guardare i dischi. @type {Room} */
  let seen = { total: 0, free: 0 };

  /** @type {Desk} */
  const desk = {
    page, answer: /** @type {any} */ (null), room: seen, trash: { count: 0, bytes: 0 }, awaySince: 0, leaving: new Set(), parted: null,
    load,
    async send(method, path, body, about) {
      try {
        const answer = await api[method](path, body ?? {});
        if (!signal.aborted) take(answer, ++asked);
      } catch (error) {
        // L'elenco che si stava guardando non era più vero.
        if (error instanceof ApiError && error.code === 'disk_refused' && ['changed', 'gone', 'mind_data'].includes(error.details['code'])) void load();
        throw explained(error, about);
      }
    },
    async eject(disk) {
      desk.leaving.add(disk.id);
      ondraw();
      try {
        await desk.send('post', `/admin/disks/${disk.id}/eject`, {}, { disk });
        desk.parted = disk;
      } catch (error) {
        toastError(error);
      } finally {
        desk.leaving.delete(disk.id);
        ondraw();
        // Che ora si può staccare si legge in cima, e il pulsante che si è premuto non c'è più.
        if (desk.parted === disk && !signal.aborted) page.top();
      }
    },
    forgetParted() {
      desk.parted = null;
      ondraw();
    },
  };

  function take(/** @type {Answer} */ answer, /** @type {number} */ turn) {
    taken = turn;
    if (desk.awaySince) {
      desk.awaySince = 0;
      // Chi ascolta le novità aspetta sempre di più tra un tentativo e l'altro.
      context.live.hurry();
    }
    desk.answer = answer;
    heed(context.live, answer);
    desk.room = roomIn(answer, seen);
    // Ricollegandolo è lo stesso disco con un numero nuovo. Con quello di prima può restare nell'elenco ancora per un momento.
    const { parted } = desk;
    if (parted && answer.available && answer.disks.some(({ key, id }) => key === parted.key && id !== parted.id)) desk.parted = null;
    ondraw();
    void follow();
  }

  /** Mind non risponde: se ce lo si aspettava lo si dice, e si continua a bussare. */
  function lost(/** @type {unknown} */ error) {
    if (!isSilence(error) || !(desk.awaySince || isLeaving())) return false;
    desk.awaySince ||= Date.now();
    const { answer } = desk;
    // L'ultima notizia può essere di un momento prima che si spegnesse.
    if (answer?.available && answer.job) desk.answer = { ...answer, job: { ...answer.job, state: 'switching', step: 'switch', can_stop: false } };
    ondraw();
    void follow();
    return true;
  }

  async function load() {
    const mine = ++asked;
    try {
      const [answer, { disk, trash }] = await Promise.all([api.get('/admin/disks', signal), api.get('/admin/stats', signal)]);
      if (signal.aborted || mine < taken) return;
      seen = disk;
      desk.trash = trash;
      take(answer, mine);
    } catch (error) {
      if (signal.aborted || mine < taken) return;
      const isExpected = lost(error);
      // Ciò che c'era resta: che il server non risponde lo dice la striscia in alto.
      if (!desk.answer) onfail(isExpected ? new ApiError(0, 'offline', 'Appena Mind torna, questa pagina si aggiorna da sola.') : error);
      if (error instanceof ApiError && error.status === 403) void context.refresh(); // non amministra più
    }
  }

  async function beat() {
    const mine = ++asked;
    try {
      const pulse = /** @type {Pulse} */ (await api.get('/admin/disks/pulse', signal));
      if (signal.aborted || mine < taken) return;
      heed(context.live, pulse);
      const { answer } = desk;
      if (desk.awaySince || !pulse.available || !answer.available || momentOf(pulse) !== momentOf(answer)) return await load();
      const { job } = pulse;
      // Tra due dischi uguali l'elenco sa dire quale, e chi guarda solo a che punto si è no.
      desk.answer = { ...answer, ...pulse, job: job && job.id === answer.job?.id ? { ...job, disk: answer.job.disk } : job };
      ondraw();
    } catch (error) {
      if (!signal.aborted) lost(error);
    }
  }

  async function follow() {
    if (isFollowing) return;
    isFollowing = true;
    while (!signal.aborted && (desk.awaySince || isMoving(desk.answer))) {
      await pause(desk.answer?.available && desk.answer.looking ? SOON : EVERY);
      if (!signal.aborted && !document.hidden) await beat();
    }
    isFollowing = false;
  }

  page.onchange(['disks'], throttle(() => void (signal.aborted || load()), () => 200));
  void load();
  return desk;
}
