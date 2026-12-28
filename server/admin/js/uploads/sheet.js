import { unique } from '../api.js';
import { asked, classNotes, isPrivate, missingPart, titleOf, usable } from '../archive.js';
import { popup, textButton } from '../controls.js';
import { ask, attempt, dialog, problemLine } from '../dialogs.js';
import { h, throttle } from '../dom.js';
import { bytes, counted, number } from '../format.js';
import { cleanName, joinName, splitName } from '../names.js';
import { addableIds, classField, given, NEEDS_CLASS } from './class-field.js';
import { about, draftList } from './drafts.js';
import { folderField } from './folder-field.js';
import { choose, contentsOf, rootsOf, tryReading } from './incoming.js';
import { distinctNames, fullName, savedName } from './names.js';
import { makePlaces, placeKey, placesOf } from './places.js';
import { dateOf } from './send.js';

// Il foglio «Carica»: che cosa si carica, con che nome, chi lo vedrà e dove va. Non parte nulla finché non lo si dice, e una classe ci vuole sempre.

/** @typedef {import('./drafts.js').Draft} Draft */
/** @typedef {import('./incoming.js').Refused} Refused */
/** @typedef {import('./incoming.js').Root} Root */
/** `add` porta altri file nel foglio aperto; `count` dice quanti ne ha. @typedef {{ add: (roots: Root[]) => void, readonly count: number }} Sheet */

/** Di ciò che non si può prendere se ne nominano al massimo così tanti. */
const NAMED = 6;

const total = (/** @type {Draft[]} */ drafts) => drafts.reduce((sum, { file }) => sum + file.size, 0);
const files = (/** @type {number} */ n) => counted(n, 'file', 'file');

/** "Vacanze", "Vacanze e un'altra", "Vacanze e altre 4". */
function naming(/** @type {string[]} */ names, /** @type {string} */ one, /** @type {string} */ many) {
  if (names.length < 2) return names.join();
  return `${names[0]} e ${names.length === 2 ? one : `${many} ${number(names.length - 1)}`}`;
}

/**
 * @param {import('../parts.js').Context} context
 * @param {{ to: import('../uploads.js').Destination, queue: import('./queue.js').Queue, onclose: () => void }} options
 * @returns {Sheet}
 */
export function openSheet(context, { to, queue, onclose }) {
  const open = new AbortController();
  const signal = AbortSignal.any([open.signal, context.signal]);
  /** @type {Draft[]} */
  let drafts = [];
  /** I nomi con cui partiranno, uno per file. @type {string[]} */
  let names = [];
  /** @type {Refused[]} */
  let refused = [];
  /** Quante letture di cartelle sono in corso, e a quanti file sono arrivate. */
  let [reading, found] = [0, 0];
  /** Che cosa si sta facendo dopo aver premuto «Carica». */
  let step = '';
  /** Le classi le ha scelte una persona: da qui in poi non si cambiano da sole. */
  let isChosen = false;
  let close = () => {};

  // ---------------------------------------------------------------- Pezzi del foglio

  const summary = h('p', { class: 'upload-label', 'aria-live': 'polite' });
  const list = draftList({ onname: () => draw(), onremove: (draft) => forget([draft]), signal });
  const space = h('p', { class: 'hint attention' });
  const left = h('ul', { class: 'upload-left' });
  const aside = h('section', { class: 'upload-aside' }, h('header', {}, h('h3', {}, 'Non aggiunti'), h('button', { type: 'button', class: 'quiet', onclick: () => {
    refused = [];
    draw();
    go.focus();
  } }, 'Nascondi')), left);
  const first = textButton({ icon: 'document', label: 'Scegli i file', onclick: () => choose({}, add) });
  const sources = h('div', { class: 'upload-empty' }, h('h3', {}, 'Che cosa vuoi caricare?'),
    h('div', { class: 'actions' }, first, textButton({ icon: 'files', label: 'Una cartella intera', onclick: () => choose({ folder: true }, add) })), h('p', { class: 'hint' }, 'Oppure trascinali qui.'));
  const classes = classField(context, { notes: classNotes, signal, onpick: (byPerson) => {
    isChosen = byPerson;
    draw();
  } });
  const folder = folderField(context, { value: to.folderId, signal, onread: () => prepare(), onpick: () => prepare(true) });
  const more = textButton({ icon: 'plus', label: 'Aggiungi altri', class: 'quiet', 'aria-haspopup': 'menu', onclick: () => popup(more, [
    { label: 'File', icon: 'document', run: () => choose({}, add) }, { label: 'Una cartella intera', icon: 'files', run: () => choose({ folder: true }, add) },
  ], { label: 'Aggiungi altri' }) });
  const details = h('div', { class: 'group' }, classes.element, folder.element);
  const body = h('div', { class: 'upload-body' }, sources, h('div', { class: 'upload-files' }, summary, list.element, space), aside, details);
  const reason = h('p', { class: 'hint', id: 'carica-motivo' });
  const problem = problemLine();
  const go = h('button', { class: 'primary', 'aria-describedby': reason.id, autofocus: true });
  const form = h('form', { novalidate: true, onsubmit: (/** @type {Event} */ event) => {
    event.preventDefault();
    void submit();
  } }, body, h('div', { class: 'upload-foot' }, go, h('button', { type: 'button', onclick: () => close() }, 'Annulla'), problem, reason));

  // ---------------------------------------------------------------- Che cosa si vede

  /** Perché non si può ancora partire, e che cosa fare per rimediare: niente, se basta aspettare. @returns {[text: string, remedy?: () => void] | null} */
  function obstacle() {
    if (step) return [step];
    if (reading) return [found ? `Leggo le cartelle: ${files(found)} finora` : 'Leggo che cosa hai scelto'];
    const unread = drafts.filter(({ isRead }) => !isRead).length;
    if (unread) return [`Preparo ${number(drafts.length - unread + 1)} di ${number(drafts.length)}`];
    if (!drafts.length) return ['Scegli che cosa caricare.', () => first.focus()];
    const lack = classes.value.length ? missingPart(usable(context, 'files'), classes.value) : NEEDS_CLASS;
    if (lack) return [lack, () => classes.focus()];
    const nameless = names.indexOf('');
    return nameless < 0 ? null : ['Dai un nome a ogni file.', () => list.focus(nameless)];
  }

  /** Sotto il nome di un file: come si chiamerà davvero, se è diverso da ciò che c'è scritto. */
  function describe(/** @type {number} */ at) {
    const [draft, name] = [drafts[at], names[at]];
    const klass = context.classes.find(({ id }) => id === classes.value[0]);
    const final = name && (savedName(name, klass, context.me.display_name, dateOf(draft.file)) ?? name);
    return final && final !== joinName(draft.text, draft.ext) ? `Verrà salvato come “${final}”` : about(draft);
  }

  /** Avvisa e basta: intanto può liberarsi del posto, e l'ultima parola è del server. */
  function shortage() {
    const { quota_bytes: quota, used_bytes: used } = context.me;
    const [needed, free] = [total(drafts), quota === null ? Infinity : Math.max(0, quota - used - queue.undeclared)];
    return needed > free ? `Non c'è abbastanza spazio: ti restano ${bytes(free)} e ne servono ${bytes(needed)}.` : '';
  }

  /** Dove vanno, e che cosa ne vedono gli altri. */
  function folderNote() {
    const places = placesOf(drafts.map(({ path }) => path)).map((path) => path.join('/'));
    return [
      places.length && `Qui dentro ritrovi le stesse cartelle del computer: ${naming(places, 'un\'altra', 'altre')}.`,
      `La cartella vale solo per te${isPrivate(context.classes, classes.value) ? '.' : ': agli altri arriva in Da sistemare.'}`,
    ].filter(Boolean).join(' ');
  }

  function draw() {
    if (signal.aborted) return;
    const isEmpty = !drafts.length && !reading;
    names = distinctNames(drafts.map((draft) => ({ name: fullName(draft.text, draft), place: placeKey(draft.path) })));
    sources.hidden = !isEmpty;
    details.hidden = isEmpty;
    more.hidden = isEmpty || step !== '';
    summary.textContent = drafts.length > 1 ? `${files(drafts.length)}, ${bytes(total(drafts))}` : '';
    list.draw(drafts, describe);
    space.textContent = shortage();
    aside.hidden = !refused.length;
    left.replaceChildren(...refused.slice(0, NAMED).map(({ name, reason: why }) => h('li', {}, h('strong', {}, name), ` ${why}`)));
    if (refused.length > NAMED) left.append(h('li', {}, `E altri ${number(refused.length - NAMED)}.`));
    folder.note = folderNote();
    const stop = obstacle();
    // Un conto che corre non va letto a voce, il motivo sì.
    reason.setAttribute('aria-live', stop && !stop[1] ? 'off' : 'polite');
    reason.textContent = stop?.[0] ?? '';
    go.textContent = drafts.length ? `Carica ${files(drafts.length)}` : 'Carica';
    if (stop) go.setAttribute('aria-disabled', 'true');
    else go.removeAttribute('aria-disabled');
    // Con dei file dentro il tasto Esc non lo chiude: andrebbero scelti da capo.
    form.closest('dialog')?.setAttribute('closedby', drafts.length ? 'none' : 'closerequest');
  }
  const drawSoon = throttle(draw, () => 60);

  // ---------------------------------------------------------------- Che cosa succede

  /** Finché non le sceglie una persona ci sono già soltanto le classi della pagina da cui si parte, o quelle assegnate alla cartella: se se ne sceglie un'altra, prima le sue. */
  function prepare(isMoved = false) {
    if (!isChosen) {
      const lists = [to.classIds ?? [], [...(folder.folder?.default_class_ids ?? []), ...(folder.folder?.default_subclass_ids ?? [])]];
      classes.value = given(isMoved ? lists.reverse() : lists, addableIds(context));
    }
    draw();
  }

  /** Le classi c'erano già, e nessuno le ha toccate: prima di partire si chiede se sono giuste. */
  function confirmed() {
    const names = context.classes.filter(({ id }) => classes.value.includes(id)).map((klass) => titleOf(klass, classes.value));
    const isOne = names.length === 1;
    const own = folder.folder?.default_class_ids ?? [];
    const owner = own.length && own.every((id) => classes.value.includes(id)) ? folder.folder?.name : '';
    return ask({
      title: isOne ? 'La classe è giusta?' : 'Le classi sono giuste?', confirm: 'Sì, carica', run: async () => {},
      body: [...names.map((name) => h('p', {}, h('strong', {}, name))), owner && h('p', { class: 'hint' }, `${isOne ? 'È quella' : 'Sono quelle'} della cartella “${owner}”.`)],
    });
  }

  function forget(/** @type {Draft[]} */ gone) {
    drafts = drafts.filter((draft) => !gone.includes(draft));
    draw();
    if (!drafts.length) first.focus();
  }

  /** @type {Sheet['add']} */
  async function add(roots) {
    if (!roots.length || step) return;
    reading++;
    draw();
    const contents = await contentsOf(roots, { signal, onstep: (count) => {
      found = count;
      drawSoon();
    } }).catch(() => null);
    // Il foglio è stato chiuso mentre si leggeva: è l'unico motivo per cui la lettura si interrompe.
    if (!contents) return;
    [reading, found] = [reading - 1, 0];
    const fresh = contents.files.map(({ file, name, path }) => {
      const { stem, ext } = splitName(cleanName(name));
      return { file, path, stem, ext, text: stem, isRead: false };
    });
    drafts = [...drafts, ...fresh];
    refused.push(...contents.refused);
    if (contents.hidden.length) refused.push({ name: naming(contents.hidden, 'un altro', 'altri'), reason: 'File nascosti o di sistema: servono solo al computer.' });
    draw();
    await tryReading(fresh, { signal, onread: (draft, trouble) => {
      draft.isRead = true;
      if (trouble) {
        refused.push({ name: joinName(draft.stem, draft.ext), reason: trouble });
        drafts = drafts.filter((other) => other !== draft);
      }
      drawSoon();
    } });
  }

  async function submit() {
    // Un file che non si legge è appena uscito dall'elenco: prima di partire lo si mostra, e i nomi si rifanno su quelli rimasti.
    if (names.length !== drafts.length) return draw();
    const stop = obstacle();
    if (stop) return stop[1]?.();
    if (!isChosen) {
      if (!(await confirmed())) return;
      // Chi ha detto di sì le ha scelte. Mentre rispondeva può essere cambiato qualcosa.
      isChosen = true;
      if (signal.aborted || obstacle()) return draw();
    }
    const places = placesOf(drafts.map(({ path }) => path));
    step = 'Preparo le cartelle';
    body.inert = true;
    await attempt(go, problem, async () => {
      const folderOf = await makePlaces(folder.value, places, { signal, onstep: (done) => {
        step = `Preparo le cartelle: ${number(done + 1)} di ${number(places.length)}`;
        draw();
      } }).catch((error) => {
        if (!signal.aborted) throw error;
      });
      step = '';
      // Intanto il foglio può essere stato chiuso, o una classe può non essere più usabile: allora si torna a scegliere.
      if (!folderOf || obstacle()) return;
      const { class_ids: classIds, subclass_ids: subclassIds } = asked(context.classes, classes.value);
      queue.add(drafts.map(({ file, path }, i) => ({ ref: unique(), file, name: names[i], classIds, subclassIds, folderId: folderOf(path), replaces: null, id: null, isAsked: false })));
      // Da qui li ha la coda: qui non vanno più contati, né mandati un'altra volta.
      drafts = [];
      close();
    });
    step = '';
    body.inert = false;
    draw();
  }

  const finished = dialog('Carica', (done) => {
    close = done;
    return [more, form];
  }, { class: 'upload-sheet', stays: 'session', leave: () => !drafts.length && !reading });
  void finished.then(() => {
    open.abort();
    onclose();
  });
  receiveOn(/** @type {HTMLElement} */ (form.closest('dialog')), (transfer) => void add(rootsOf(transfer)), () => step !== '');
  context.onrights(draw, signal);
  context.onspace(draw, signal);
  // Con una cartella bisogna prima sapere quali classi ha di suo.
  if (!to.folderId) prepare();
  // Quanto spazio resta lo si sa dall'ultima volta che è cambiato qualcosa: qui serve quello di adesso.
  if (context.me.quota_bytes !== null) void context.refresh();
  draw();
  return {
    add: (roots) => void add(roots),
    get count() {
      return drafts.length;
    },
  };
}

/** Anche sul foglio aperto si lasciano e si incollano file, tranne quando sta già partendo. */
function receiveOn(/** @type {HTMLElement} */ element, /** @type {(transfer: DataTransfer) => void} */ receive, /** @type {() => boolean} */ isLeaving) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const light = (/** @type {boolean} */ isOver) => element.classList.toggle('upload-over', isOver);
  const take = (/** @type {Event} */ event, /** @type {DataTransfer | null} */ transfer) => {
    if (!transfer || ![...transfer.types].includes('Files')) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  };
  element.addEventListener('dragover', (event) => {
    if (!take(event, event.dataTransfer)) return;
    /** @type {DataTransfer} */ (event.dataTransfer).dropEffect = isLeaving() ? 'none' : 'copy';
    light(!isLeaving());
    // Finché i file sono qui sopra l'evento si ripete: quando smette se ne sono andati.
    clearTimeout(timer);
    timer = setTimeout(() => light(false), 400);
  });
  element.addEventListener('drop', (event) => {
    light(false);
    if (take(event, event.dataTransfer)) receive(/** @type {DataTransfer} */ (event.dataTransfer));
  });
  element.addEventListener('paste', (event) => {
    const { target, clipboardData } = event;
    // Mentre si scrive un nome vince il testo: chi copia da un foglio di calcolo porta con sé anche un'immagine.
    if (/** @type {Element} */ (target).matches('input[type=text]') && clipboardData?.types.includes('text/plain')) return;
    if (take(event, clipboardData)) receive(/** @type {DataTransfer} */ (clipboardData));
  });
}
