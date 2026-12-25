import { ApiError, api } from '../api.js';
import { iconButton, moreButton, textButton } from '../controls.js';
import { messageOf, once, toast, undo } from '../dialogs.js';
import { h, throttle } from '../dom.js';
import { icon } from '../icons.js';
import { forgetLink } from '../links.js';
import { placeText } from './action-folders.js';
import { canPurge, viewerEntries } from './action-menu.js';
import { fileInfo, showInfo } from './info.js';
import { isText } from './text.js';
import { openAround } from './viewer-around.js';
import { UNKNOWN, bar, card, retryButton, spinner, trouble } from './viewer-card.js';
import { pdfContent, textContent } from './viewer-document.js';
import { imageContent } from './viewer-image.js';
import { audioContent, videoContent } from './viewer-media.js';

// L'anteprima: un file alla volta, a tutto schermo, e si passa al vicino con le frecce.

/** @typedef {import('../archive.js').Item} Item */
/**
 * - `list`: i file dell'elenco da cui si è partiti, nell'ordine in cui si vedono; `more` ne chiede altri, e dice se sono arrivati
 * - `moved`: si è passati a un altro file (l'indirizzo lo deve dire, senza lasciare un passo in più da ripercorrere); `closed`: si è chiusa
 * @typedef {{
 *   context: import('../parts.js').Context, actions: import('./actions.js').Actions, folders: () => import('../folders.js').Folder[],
 *   list: () => Item[], more: () => Promise<boolean>, moved: (id: string) => void, closed: () => void, signal: AbortSignal,
 * }} Source
 */
/** `show` apre un file, o passa a quello; `close` chiude senza avvisare. `id` è quello che si sta guardando. @typedef {{ show: (id: string) => void, close: () => void, readonly id: string | null }} Viewer */

/** Quanto deve correre il dito, di lato, per passare al file accanto. */
const SWIPE = 60;

/** Con che cosa si guarda un file. @returns {import('./viewer-card.js').Content} */
function contentOf(/** @type {import('./viewer-card.js').Subject} */ subject) {
  const { kind, mime } = subject.item;
  if (kind === 'image') return imageContent(subject);
  if (kind === 'video') return videoContent(subject);
  if (kind === 'audio') return audioContent(subject);
  if (mime === 'application/pdf') return pdfContent(subject);
  return isText(subject.item) ? textContent(subject) : { element: h('div', { class: 'viewer-document', tabindex: -1 }, card(subject, UNKNOWN)) };
}

/** @returns {Viewer} */
export function openViewer(/** @type {Source} */ source) {
  /** Quella aperta in questo momento. @type {ReturnType<typeof openWindow> | null} */
  let open = null;
  const close = () => {
    open?.close();
    open = null;
  };
  source.signal.addEventListener('abort', close, { once: true });
  return {
    show(id) {
      open ??= openWindow(source, () => {
        close();
        source.closed();
      });
      open.show(id);
    },
    close,
    get id() {
      return open?.id ?? null;
    },
  };
}

/**
 * Copre la pagina finché non la si chiude. Non è una finestra `<dialog>`: coprirebbe anche i messaggi in basso, e con loro «Annulla».
 * @param {Source} source
 * @param {() => void} leave chi guarda ha finito
 */
function openWindow(source, leave) {
  const { context, actions } = source;
  const life = new AbortController();
  const { signal } = life;
  /** Scatta passando a un altro file. */
  let turn = new AbortController();
  /** Scatta chiudendo le informazioni, o quando sono quelle di un altro file. */
  let about = new AbortController();
  /** @type {Item | null} */
  let item = null;
  /** @type {import('./viewer-card.js').Content | null} */
  let content = null;
  /** Il file da aprire, finché non è arrivato. */
  let wanted = '';
  let isFirst = true;
  let isBare = false;
  let isActing = false;
  let hasInfo = false;
  /** Lo schermo intero l'ha chiesto chi guarda da qui, e chiudendo si toglie. */
  let isEnlarged = false;
  /** Dove si era arrivati nei video. @type {Map<string, number>} */
  const places = new Map();
  const around = openAround(source, () => signal.aborted || look());
  /** Le stesse azioni, per il menu e per le informazioni: finita una si vede subito com'è il file adesso. @type {Source} */
  const own = { ...source, actions: {
    ...actions, rename: (file) => followed(actions.rename(file)), classify: (files, add) => followed(actions.classify(files, add)), move: (files, to) => followed(actions.move(files, to)), unplace: (files) => followed(actions.unplace(files)),
  } };

  const origin = /** @type {HTMLElement | null} */ (document.activeElement);
  const app = /** @type {HTMLElement} */ (document.getElementById('app'));
  const narrow = matchMedia('(max-width: 56rem)');
  const title = h('h2', { id: 'viewer-title' });
  const place = h('p');
  /** I comandi del contenuto: ingrandire, aprire in un'altra scheda. */
  const extra = h('div', { class: 'viewer-extra' });
  const full = iconButton({ icon: 'expand', label: 'Schermo intero', onclick: enlarge });
  const download = iconButton({ icon: 'download', label: 'Scarica', onclick: (/** @type {MouseEvent} */ { detail }) => detail > 1 || once(download, () => actions.download(shown())) });
  const info = iconButton({ icon: 'info', label: 'Informazioni', onclick: toggleInfo });
  const trash = iconButton({ icon: 'trash', label: 'Elimina', onclick: () => remove(actions.trash) });
  const restore = textButton({ icon: 'restore', label: 'Ripristina', onclick: () => remove(actions.restore) });
  const purge = textButton({ icon: 'trash', label: 'Elimina per sempre', class: 'danger-quiet', onclick: () => remove(actions.purge) });
  const more = moreButton(() => shown().flatMap((file) => viewerEntries(own, file)), 'Altro');
  const stage = h('div', { class: 'viewer-stage' });
  const details = h('aside', { class: 'viewer-details', 'aria-label': 'Informazioni', hidden: true });
  const previous = iconButton({ icon: 'left', label: 'File precedente', class: 'viewer-arrow', onclick: () => step(-1) });
  const next = iconButton({ icon: 'right', label: 'File seguente', class: 'viewer-arrow viewer-next', onclick: () => step(1) });
  const element = h('div', { class: 'viewer', role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'viewer-title', tabindex: -1, onkeydown: pressed },
    iconButton({ icon: 'close', label: 'Chiudi', class: 'viewer-close', onclick: leave }), h('div', { class: 'viewer-name', 'aria-live': 'polite' }, title, place),
    h('div', { class: 'viewer-tools' }, extra, full, download, info, trash, restore, purge), h('div', { class: 'viewer-more' }, more), stage, previous, next, details);
  const shown = () => (item ? [item] : []);

  // ------------------------------------------------------------ Che cosa si guarda

  /** Un file dell'elenco si apre subito; uno preso dall'indirizzo si chiede al server. Se è già aperto si guarda di nuovo chi ha accanto. */
  async function show(/** @type {string} */ id) {
    if (item?.id === id && !wanted) return look();
    wanted = id;
    const known = source.list().find((file) => file.id === id);
    if (known) return change(known);
    turn.abort();
    item = content = null;
    draw();
    inform();
    stage.replaceChildren(spinner());
    try {
      const found = await api.get(`/files/${id}`, signal);
      if (wanted === id) change(found);
    } catch (error) {
      if (signal.aborted || wanted !== id) return;
      if (!(error instanceof ApiError) || error.status !== 404) return stage.replaceChildren(trouble('Il file non è arrivato', messageOf(error), retryButton(() => show(id))));
      toast('Questo file non c\'è più, o non hai più il permesso di vederlo', true);
      leave();
    }
  }
  function change(/** @type {Item} */ file) {
    const { activeElement: active } = document;
    turn.abort();
    turn = new AbortController();
    [item, wanted] = [file, ''];
    const color = context.classes.find(({ id }) => id === file.class_ids[0])?.color;
    const hadFocus = !active || active === document.body || active === element || stage.contains(active);
    content = contentOf({ context, item, color, signal: turn.signal, isFirst, places, bare, step });
    isFirst = false;
    stage.replaceChildren(content.element);
    extra.replaceChildren(...(content.tools ?? []));
    if (isBare && file.kind !== 'image') bare();
    draw();
    inform();
    look();
    // Un testo si scorre subito con la tastiera. Un comando su cui si era resta quello, se c'è ancora.
    if (hadFocus) (content.element.tabIndex === 0 ? content.element : element).focus({ preventScroll: true });
    else if (!element.contains(document.activeElement)) element.focus({ preventScroll: true });
  }
  /** Passa a un altro file, e lo dice a chi tiene l'indirizzo. */
  function pass(/** @type {Item} */ file) {
    change(file);
    source.moved(file.id);
  }
  function step(/** @type {1 | -1} */ direction) {
    if (!item) return;
    const { before, after } = around.of(item);
    const file = direction === 1 ? after : before;
    if (file) pass(file);
  }
  /** Il file non c'è più: il seguente, altrimenti il precedente, altrimenti si chiude. */
  function skip(/** @type {Item} */ gone) {
    const { before, after } = around.of(gone);
    around.drop(gone);
    const file = after ?? before;
    if (file) pass(file);
    else leave();
  }
  /** Chi c'è accanto adesso: l'elenco può essere cambiato. */
  function look() {
    if (!item) return;
    const { before, after } = around.of(item);
    bar(previous, !before);
    bar(next, !after);
    previous.hidden = next.hidden = !before && !after;
  }

  // ------------------------------------------------------------ La barra

  /** Il nome, il posto e i comandi che servono. */
  function draw() {
    const file = item;
    const name = file?.name ?? 'Anteprima';
    if (title.textContent !== name) title.textContent = title.title = name;
    const [isKept, isTrashed] = [file?.trashed_at === null, !!file && file.trashed_at !== null];
    element.toggleAttribute('data-dark', file?.kind === 'video');
    element.toggleAttribute('data-trashed', isTrashed);
    extra.hidden = !file;
    full.hidden = !file || !document.fullscreenEnabled;
    for (const button of [download, info, more]) button.hidden = !isKept;
    trash.hidden = !isKept || !file?.can.delete;
    restore.hidden = !isTrashed;
    purge.hidden = !isTrashed || !canPurge(context, /** @type {Item} */ (file));
    if (!file) previous.hidden = next.hidden = true;
    if (narrow.matches) info.removeAttribute('aria-pressed');
    else info.setAttribute('aria-pressed', String(hasInfo));
    void locate();
  }
  /** Il posto cambia anche se si rinomina la cartella. */
  async function locate() {
    const file = item;
    const text = file ? await placeText(source, file) : '';
    if (item === file && place.textContent !== text) place.textContent = text;
  }
  /** Toglie i comandi, e resta solo l'immagine su fondo nero; o li fa tornare. */
  function bare() {
    isBare = !isBare;
    element.toggleAttribute('data-bare', isBare);
    if (isBare) element.focus({ preventScroll: true });
  }
  async function enlarge() {
    isEnlarged = !document.fullscreenElement;
    // Il browser può rifiutare: allora resta tutto com'è, e si vede.
    await (isEnlarged ? document.documentElement.requestFullscreen() : document.exitFullscreen()).catch(() => {});
  }
  function enlarged() {
    const isFull = !!document.fullscreenElement;
    full.title = isFull ? 'Esci da schermo intero' : 'Schermo intero';
    full.setAttribute('aria-label', full.title);
    full.replaceChildren(icon(isFull ? 'shrink' : 'expand'));
  }
  /** Accanto, dove c'è posto; altrimenti in una finestra. */
  function toggleInfo() {
    if (item && narrow.matches) return showInfo(own, item);
    hasInfo = !hasInfo;
    inform();
    draw();
    return undefined;
  }
  function inform() {
    about.abort();
    about = new AbortController();
    details.hidden = !hasInfo || item?.trashed_at !== null;
    details.replaceChildren(...(details.hidden || !item ? [] : [fileInfo({ ...own, signal: about.signal }, item.id, item)]));
  }

  // ------------------------------------------------------------ Che cosa cambia

  /** Rilegge il file dal server. Se qualcuno lo ha eliminato, ripristinato o nascosto lo si dice, e si passa oltre. */
  async function refresh(isMine = false) {
    if (!item || isActing) return;
    const { id } = item;
    around.renew();
    /** @type {Item | null} senza risposta resta ciò che si vede */
    const fresh = await api.get(`/files/${id}`, signal).catch((error) => (error instanceof ApiError && error.status === 404 ? null : item));
    if (signal.aborted || isActing || item?.id !== id) return;
    if (!fresh || (fresh.trashed_at === null) !== (item.trashed_at === null)) {
      if (!isMine) toast(`“${item.name}” non c'è più`);
      return skip(item);
    }
    if (fresh.rev !== item.rev) {
      // Una nuova versione: il contenuto si chiede di nuovo, con un altro indirizzo.
      forgetLink(id);
      places.delete(id);
      return change(fresh);
    }
    // Un file senza anteprima mostra il suo nome anche al centro.
    const label = stage.querySelector('.viewer-card-name');
    if (label?.textContent === item.name) label.textContent = fresh.name;
    item = fresh;
    draw();
    look();
  }
  /** Fa una cosa che può togliere il file da qui. Intanto ciò che arriva dal server non conta: siamo stati noi. */
  async function remove(/** @type {(items: Item[]) => Promise<void>} */ work) {
    if (isActing) return;
    isActing = true;
    try {
      await work(shown());
    } finally {
      isActing = false;
    }
    if (!signal.aborted) await refresh(true);
  }
  async function followed(/** @type {Promise<void>} */ work) {
    await work;
    if (!signal.aborted) await refresh();
  }

  // ------------------------------------------------------------ Tastiera e dita

  function pressed(/** @type {any} */ event) {
    // Un menu o una finestra aperti qui sopra hanno i loro tasti.
    if (document.querySelector('dialog, .popup')) return;
    // L'elenco che sta sotto non deve sentire nulla.
    event.stopPropagation();
    const { key, target, metaKey, ctrlKey, altKey } = event;
    if ((metaKey || ctrlKey) && key.toLowerCase() === 'z' && undo()) return event.preventDefault();
    if (metaKey || ctrlKey || altKey) return;
    // Con il fuoco su un video le frecce lo mandano avanti e indietro, e la barra spaziatrice preme il pulsante su cui si è.
    const isMedia = target.closest?.('video, audio');
    const isPress = key === ' ' && target.closest?.('button, a');
    // Da schermo intero si esce con Esc: chi arriva anche qui, perché il browser glielo lascia, non deve trovare tutto chiuso.
    if (key === 'Escape' && document.fullscreenElement) void enlarge();
    else if (key === 'Escape') leave();
    else if (key === 'Tab' && isBare) bare();
    else if (isMedia || isPress || !content?.key?.(key)) {
      if (!isMedia && (key === 'ArrowLeft' || key === 'ArrowRight')) step(key === 'ArrowLeft' ? -1 : 1);
      else if ((key === 'Delete' || key === 'Backspace') && !(trash.hidden && purge.hidden)) void remove(purge.hidden ? actions.trash : actions.purge);
      else return;
    }
    event.preventDefault();
  }
  /** Dove ha cominciato il dito. Le immagini lo seguono da sé, i video hanno i loro comandi, un testo largo scorre. @type {{ x: number, y: number } | null} */
  let finger = null;
  // Con gli eventi del tocco: quelli del puntatore finiscono appena il browser crede di dover scorrere.
  stage.addEventListener('touchstart', (/** @type {any} */ { target, touches }) => {
    const box = content?.element;
    const isFree = touches.length === 1 && box && box.scrollWidth <= box.clientWidth && !target.closest('.viewer-room, video, audio');
    finger = isFree ? { x: touches[0].clientX, y: touches[0].clientY } : null;
  }, { passive: true });
  stage.addEventListener('touchend', (/** @type {any} */ { changedTouches }) => {
    if (!finger) return;
    const [x, y] = [changedTouches[0].clientX - finger.x, changedTouches[0].clientY - finger.y];
    finger = null;
    // Nella pagina ingrandita il dito la sposta, e su un testo può stare scegliendo delle parole.
    if ((window.visualViewport?.scale ?? 1) > 1.1 || !document.getSelection()?.isCollapsed) return;
    if (Math.abs(x) > Math.max(SWIPE, 1.5 * Math.abs(y))) step(x < 0 ? 1 : -1);
  });

  // Chi apre con un doppio clic, com'è abituato a fare con i file, preme la seconda volta qui: per mezzo secondo lo ferma un velo, o nasconderebbe i comandi, fermerebbe il video, passerebbe al file accanto.
  const veil = h('div', { class: 'viewer-veil', onmousedown: (/** @type {Event} */ event) => event.preventDefault() });
  setTimeout(() => veil.remove(), 500);
  element.append(veil);
  document.body.append(element);
  app.inert = true;
  element.focus({ preventScroll: true });
  // Il fuoco può essere fuori da qui, per esempio su un messaggio appena sparito.
  document.addEventListener('keydown', (event) => element.contains(/** @type {Node} */ (event.target)) || pressed(event), { capture: true, signal });
  document.addEventListener('fullscreenchange', enlarged, { signal });
  // L'elenco non avvisa quando cambia: le frecce si aggiornano appena ci si muove.
  element.addEventListener('pointermove', throttle(() => signal.aborted || look(), () => 300));
  narrow.addEventListener('change', () => {
    hasInfo &&= !narrow.matches;
    inform();
    draw();
  }, { signal });
  context.live.on(['files', 'folders', 'classes', 'me'], throttle(() => signal.aborted || void refresh(), () => 500), signal);
  context.onrights(draw, signal);
  enlarged();

  return {
    show,
    close() {
      life.abort();
      turn.abort();
      about.abort();
      if (isEnlarged && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      element.remove();
      app.inert = false;
      (origin?.isConnected && origin !== document.body ? origin : /** @type {HTMLElement | null} */ (document.querySelector('h1')))?.focus({ preventScroll: true });
    },
    get id() {
      return wanted || (item?.id ?? null);
    },
  };
}
