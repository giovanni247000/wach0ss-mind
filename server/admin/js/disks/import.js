import { api } from '../api.js';
import { classNotes, isPrivate, usable } from '../archive.js';
import { ask, dialog, problemLine } from '../dialogs.js';
import { h } from '../dom.js';
import { hrefOf } from '../files/address.js';
import { both } from '../files/words.js';
import { bytes, counted, number } from '../format.js';
import { form } from '../forms.js';
import { icon } from '../icons.js';
import { readRights } from '../parts.js';
import { names as peopleNames } from '../people.js';
import { classField, proposal } from '../uploads/class-field.js';
import { act, cancelButton, meter, slot, steady } from './pieces.js';
import { isGoing } from './state.js';
import { diskWith, lacking, nameOf, remaining, thingOf, whyNot } from './words.js';

// Copiare in Mind dei file da un disco: la finestra che chiede con quali classi, e l'avviso che dice a che punto è e com'è finita.

/** @typedef {import('./desk.js').Desk} Desk */
/** @typedef {import('./state.js').Disk} Disk */
/** @typedef {import('./state.js').Import} Import */
/** Che cosa si copia: una cartella del disco, e quali sue voci; `names` null vuol dire tutte. @typedef {{ part: string, path: string[], names: string[] | null, words: string }} Wanted */

const importOf = (/** @type {Desk} */ { answer }) => (answer.available ? answer.import ?? null : null);
/** Si è finito di copiare i file di questo disco, e lo si sta ancora dicendo. */
export const hasImported = (/** @type {Desk} */ desk, /** @type {string} */ id) => {
  const work = importOf(desk);
  return work !== null && work.disk.id === id && work.state === 'done';
};

/** Il disco da cui si copia. Se nel frattempo è stato staccato si sa ancora come si chiamava, e che cos'era. */
function sourceOf(/** @type {Desk} */ { answer }, /** @type {Import} */ { disk: { id, title, about } }) {
  const kind = /^Chiavetta/.test(about) ? 'stick' : /^Scheda/.test(about) ? 'card' : 'disk';
  return diskWith(answer, id) ?? /** @type {import('./state.js').Known} */ ({ name: title === about ? null : title, kind, size: 1, title, about });
}

/** Chi vedrà i file con queste classi, oltre a chi li copia. @param {string[]} ids @param {Awaited<ReturnType<typeof readRights>>} rights @param {string} me */
function audience(ids, { users, classes }, me) {
  const isOnlyMine = isPrivate(/** @type {any[]} */ (classes), ids);
  const others = users.filter((user) => user.id !== me && user.active
    && (user.role === 'admin' || (!isOnlyMine && classes.some(({ id, grants }) => ids.includes(id) && grants.some((grant) => grant.user_id === user.id && grant.view)))));
  return others.length ? `Li ${others.length === 1 ? 'vedrà' : 'vedranno'} anche ${peopleNames(others)}.` : 'Li vedi solo tu.';
}

/** Chiede con quali classi, e comincia. @param {Desk} desk @param {Disk} disk @param {Wanted} wanted */
export async function askImport(desk, disk, { part, path, names, words }) {
  const { context, signal } = desk.page;
  const open = new AbortController();
  signal.addEventListener('abort', () => open.abort(), { once: true, signal: open.signal });
  /** @type {Awaited<ReturnType<typeof readRights>> | null} */
  let rights = null;
  /** Che cosa comporta la scelta. Con una classe sola basta sapere chi li vedrà. @type {typeof classNotes} */
  const notes = (all, ids) => {
    if (!ids.length) return ['Decide chi li vede.'];
    return rights ? [audience(ids, rights, context.me.id), ...(ids.length > 1 ? classNotes(all, ids) : [])] : classNotes(all, ids);
  };
  const done = await dialog(`Copiare ${words} in Mind?`, (close) => {
    const classes = classField(context, { value: proposal([], usable(context, 'files').map(({ id }) => id)), notes, onpick: () => {}, signal: open.signal });
    // Chi vede che cosa si sa un attimo dopo: intanto si può già scegliere.
    void readRights(open.signal).then((read) => {
      rights = read;
      classes.value = classes.value;
    }, () => {});
    return [form({
      fields: [classes], submit: 'Copia in Mind', class: 'group', actions: [cancelButton(close)],
      send: async () => {
        await desk.send('post', '/admin/disks/import', { part, path, names, class_ids: classes.value }, { disk });
        close(true);
      },
    }, classes.element, h('p', {}, `Finiscono in File, nella tua cartella “${disk.title}”: dentro rifaccio le cartelle ${thingOf(disk).of}. Quelli che hai già copiato non si ripetono.`))];
  });
  open.abort();
  if (done) desk.page.top();
  return done === true;
}

// ---------------------------------------------------------------- A che punto è, e com'è finita

/** Quanti ne sono già passati, anche quelli che non c'era bisogno di copiare. */
const passed = (/** @type {Import} */ { done, skipped }) => done.files + skipped.already + skipped.trashed + skipped.unreadable;

function point(/** @type {Import} */ work) {
  const { state, found, left } = work;
  if (state === 'counting') return found.files ? `Conto i file: per ora ${counted(found.files, 'file', 'file')}, ${bytes(found.bytes)}.` : 'Conto i file.';
  return `Copio ${number(Math.min(passed(work) + 1, found.files))} di ${counted(found.files, 'file', 'file')}. ${remaining(left)}`;
}

/** Ciò che non si è copiato, e perché. @returns {string[]} */
function leftOut(/** @type {Import} */ { skipped: { already, trashed, unreadable } }) {
  return [
    already > 0 && (already === 1 ? '1 c\'era già.' : `${number(already)} c'erano già.`),
    trashed > 0 && (trashed === 1 ? '1 lo avevi già copiato, e adesso è nel cestino: l\'ho lasciato lì.' : `${number(trashed)} li avevi già copiati, e adesso sono nel cestino: li ho lasciati lì.`),
    unreadable > 0 && (unreadable === 1 ? '1 non si legge: il disco dà errore.' : `${number(unreadable)} non si leggono: il disco dà errore.`),
  ].filter((line) => typeof line === 'string');
}

/** Perché si è fermata. */
function causeOf(/** @type {Import} */ { error, disk }, /** @type {import('./words.js').Word} */ thing) {
  const again = 'i file già copiati non si ripetono';
  switch (error?.code) {
    case 'unplugged': case 'gone': return `${thing.The} si è staccat${thing.end} a metà. Ricollegal${thing.end} e riprova: ${again}.`;
    case 'no_space': return error['needed'] ? `Non ci stanno: ${lacking(error['needed'], error['room'], 'in Mind ')}.` : 'In Mind non c\'è abbastanza spazio.';
    case 'quota': return `Non ci stanno nello spazio che hai: ${lacking(error['needed'], error['room'], '')}. Lo puoi cambiare in Utenti.`;
    case 'unreadable': return `${disk.title} dà errori mentre leggo. Prova un'altra porta USB, o un altro cavo, e riprova: ${again}.`;
    // La regola di Mind che ha detto di no: è già una frase.
    case 'failed': return error['message'] ?? `Si è fermata prima di finire. Riprova: ${again}.`;
    default: return error ? whyNot(error) : '';
  }
}

/** Le cartelle sono di chi ha copiato: chiunque amministri vede com'è andata, ma la cartella la apre solo lui. */
const isMine = (/** @type {Desk} */ { page }, /** @type {Import} */ { user_id: id }) => id === page.context.me.id;

/** @param {Desk} desk @param {Import} work @returns {{ title: string, lines: string[] }} */
function ended(desk, work) {
  const { state, done, folder, skipped } = work;
  const owner = isMine(desk, work) ? null : desk.page.context.users.find(({ id }) => id === work.user_id);
  const thing = thingOf(sourceOf(desk, work));
  const where = folder ? `, nella cartella “${folder.name}”${owner ? ` di ${owner.display_name}` : ''}` : '';
  const count = counted(done.files, 'file è', 'file sono');
  if (state === 'done') {
    const rest = leftOut(work);
    return done.files ? { title: `Fatto: ${count} in Mind${where}`, lines: rest } : { title: skipped.unreadable ? 'Non ho copiato nulla' : 'Non c\'era nulla di nuovo da copiare', lines: rest };
  }
  const partly = done.files ? [`${count} già in Mind${where}.`] : [];
  if (state === 'stopped') return { title: 'La copia in Mind è ferma', lines: [...partly, 'Se la rifai, i file già copiati non si ripetono.'] };
  return { title: 'La copia in Mind non è riuscita', lines: [causeOf(work, thing), ...partly] };
}

async function askToStop(/** @type {Desk} */ desk) {
  await steady(() => ask({
    title: 'Fermare la copia?', confirm: 'Ferma', body: [h('p', {}, 'I file già copiati restano in Mind. Se la rifai, quelli non si ripetono.')],
    run: async () => {
      // Se intanto è finita la stessa richiesta ne chiuderebbe l'avviso, e non si saprebbe com'è andata.
      const { import: now } = await api.get('/admin/disks/pulse', desk.page.signal);
      await (isGoing(now) ? desk.send('delete', '/admin/disks/import') : desk.load());
    },
  }));
}

/** @param {Desk} desk */
export function importStrip(desk) {
  /** @type {{ line: HTMLElement, bar: ReturnType<typeof meter> } | null} */
  let running = null;
  /** Il disco da cui si è copiato, se c'è ancora e adesso si può scollegare. */
  function ejectable(/** @type {Import} */ work) {
    const disk = diskWith(desk.answer, work.disk.id);
    return disk && disk.can.eject.ok && !desk.leaving.has(disk.id) && desk.parted?.id !== disk.id ? disk : null;
  }

  function going(/** @type {Import} */ work) {
    const source = sourceOf(desk, work);
    const title = `Copio in Mind i file ${nameOf(source).of}`;
    running = { line: h('p', { class: 'disk-point' }, point(work)), bar: meter(title) };
    return h('section', { class: 'notice disk-work' }, h('div', { class: 'disk-told' }, h('h2', {}, title), running.line, running.bar.element,
      h('p', { class: 'hint' }, `Puoi chiudere questa pagina, ma non staccare ${thingOf(source).the}.`),
      h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => void askToStop(desk) }, 'Ferma la copia…'))));
  }

  function over(/** @type {Import} */ work) {
    const { title, lines } = ended(desk, work);
    const { folder, state } = work;
    const disk = ejectable(work);
    const problem = problemLine();
    const isDone = state === 'done';
    // Ciò che non si è letto sta ancora solo sul disco: chi lo svuota deve saperlo.
    const isGood = isDone && !work.skipped.unreadable;
    const href = folder && isMine(desk, work) && hrefOf({ place: 'folder', id: folder.id });
    return h('section', { class: isGood ? 'notice disk-work' : 'notice warn disk-work' }, icon(isGood ? 'check' : 'warning'), h('div', { class: 'disk-told' },
      h('h2', { 'aria-live': 'polite' }, title), lines.map((line) => h('p', {}, line)), problem,
      h('div', { class: 'actions' },
        href && h('a', { class: 'button primary', href }, 'Apri la cartella'),
        isDone && disk && h('button', { type: 'button', onclick: () => void desk.eject(disk) }, `Scollega ${thingOf(disk).the}`),
        act(problem, 'Ho capito', () => desk.send('delete', '/admin/disks/import'), href ? '' : 'primary'))));
  }

  return slot(
    () => {
      const work = importOf(desk);
      if (!work) return null;
      return isGoing(work) ? [work.id] : [work, ejectable(work)?.id];
    },
    () => {
      const work = importOf(desk);
      running = null;
      return work && (isGoing(work) ? going(work) : over(work));
    },
    () => {
      const work = importOf(desk);
      if (!work || !running) return;
      const text = point(work);
      if (running.line.textContent !== text) running.line.textContent = text;
      const { found, done, state } = work;
      // Ciò che c'era già passa in un attimo: conta più quello che è rimasto da copiare.
      running.bar.set(state === 'counting' ? 0 : Math.max(found.bytes ? done.bytes / found.bytes : 0, found.files ? passed(work) / found.files : 0), state === 'counting' ? 0 : 1);
    },
  );
}

/** "3 cartelle e 12 file": ciò che si è scelto. @param {number} folders @param {number} files */
export const amountOf = (folders, files) => both([...(folders ? [counted(folders, 'cartella', 'cartelle')] : []), ...(files ? [counted(files, 'file', 'file')] : [])]);
