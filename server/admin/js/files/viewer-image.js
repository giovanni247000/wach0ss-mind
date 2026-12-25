import { ApiError, api } from '../api.js';
import { iconButton, textButton } from '../controls.js';
import { h, nodes } from '../dom.js';
import { forgetLink } from '../links.js';
import { thumb } from '../thumbs.js';
import { UNREADABLE, bar, card, saveButton, shownAt } from './viewer-card.js';
import { WHOLE, doubled, frame, held, zoomed } from './viewer-zoom.js';

// Un'immagine: subito la miniatura grande, poi l'originale appena ci si ferma a guardarla. Si ingrandisce con la rotella, con due dita, con un doppio clic, e si trascina.

/** @typedef {import('./viewer-zoom.js').Point} Point */

/** Chi passa in fretta da una foto all'altra non scarica nulla. */
const PAUSE = 200;
/** Se l'originale arriva prima, dire che si sta scaricando sarebbe solo un lampo. */
const SOON = 500;
/** Due clic più vicini di così sono uno solo, doppio. */
const DOUBLE = 250;
const SWIPE = 60;
/** Di quanto si sposta con una freccia, in parti del riquadro. @type {Record<string, [x: number, y: number]>} */
const PAN = { ArrowLeft: [-0.2, 0], ArrowRight: [0.2, 0], ArrowUp: [0, -0.2], ArrowDown: [0, 0.2] };

const COMMON = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif', 'image/svg+xml', 'image/bmp', 'image/x-icon']);
/** HEIC, TIFF e gli altri li legge solo qualche browser: lo si chiede a lui, senza scaricare nulla. */
async function canShow(/** @type {string} */ mime) {
  if (COMMON.has(mime)) return true;
  const image = h('img');
  h('picture', {}, h('source', { type: mime, srcset: 'data:,' }), image);
  await pause(0);
  return !!image.currentSrc;
}
const pause = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @returns {import('./viewer-card.js').Content} */
export function imageContent(/** @type {import('./viewer-card.js').Subject} */ subject) {
  const { item, color, signal, bare, step } = subject;
  const { tools, address } = shownAt(item);
  const { width, height } = item.media ?? {};
  /** Le misure vere. Se il server non le ha sapute leggere le dice l'originale; intanto vale la forma della miniatura. @type {import('./viewer-zoom.js').Size | null} */
  let natural = width && height ? { width, height } : null;
  /** @type {import('./viewer-zoom.js').Frame | null} */
  let limits = null;
  let pose = WHOLE;

  const canvas = h('div', { class: 'viewer-canvas' }, thumb(item, { size: 'large', color }));
  const room = h('div', {
    class: 'viewer-room', role: 'img', 'aria-label': item.name, onpointerdown: down, onpointermove: drag, onpointerup: up, onpointercancel: up,
    ongesturestart: (/** @type {Event} */ event) => event.preventDefault(),
    onwheel: (/** @type {WheelEvent} */ event) => {
      event.preventDefault();
      // Il pizzico sul trackpad arriva come una rotella con Ctrl, a passi più piccoli. Certi browser contano le righe invece dei pixel.
      const turn = event.deltaY * (event.deltaMode === 1 ? 16 : 1) * (event.ctrlKey ? 0.01 : 0.002);
      if (limits) move(zoomed(pose, pose.scale * Math.exp(-turn), at(event), limits));
    },
  }, canvas);
  const waiting = h('p', { class: 'viewer-soon', role: 'status', hidden: true }, 'Scarico l\'originale');
  const note = h('div', { class: 'viewer-note', role: 'status', hidden: true });
  const element = h('div', { class: 'viewer-image' }, room, waiting, note);
  const nearer = iconButton({ icon: 'plus', id: 'viewer-in', label: 'Ingrandisci', onclick: () => zoom(1.5) });
  const farther = iconButton({ icon: 'minus', id: 'viewer-out', label: 'Riduci', onclick: () => zoom(1 / 1.5) });

  /** L'immagine intera nel riquadro, o ingrandita com'era se cambia solo lo spazio. */
  function layout() {
    const space = { width: room.clientWidth, height: room.clientHeight };
    if (!space.width || !space.height) return;
    limits = frame(natural ?? space, space, devicePixelRatio, item.mime === 'image/svg+xml');
    canvas.style.setProperty('width', `${limits.box.width}px`);
    canvas.style.setProperty('height', `${limits.box.height}px`);
    move(held({ ...pose, scale: Math.min(pose.scale, limits.most) }, limits));
  }
  function move(/** @type {import('./viewer-zoom.js').Pose} */ next, isSmooth = false) {
    pose = next;
    canvas.classList.toggle('viewer-smooth', isSmooth);
    canvas.style.setProperty('transform', `translate(-50%, -50%) translate(${pose.x}px, ${pose.y}px) scale(${pose.scale})`);
    room.toggleAttribute('data-zoomed', pose.scale > 1);
    bar(nearer, !limits || pose.scale >= limits.most);
    bar(farther, pose.scale <= 1);
  }
  function zoom(/** @type {number} */ by) {
    if (limits) move(zoomed(pose, pose.scale * by, { x: 0, y: 0 }, limits), true);
  }

  /** Dal centro del riquadro. @returns {Point} */
  function at(/** @type {MouseEvent} */ event) {
    const box = room.getBoundingClientRect();
    return { x: event.clientX - box.left - box.width / 2, y: event.clientY - box.top - box.height / 2 };
  }
  /** Il mouse, o le dita, che stanno toccando. @type {Map<number, Point>} */
  const touching = new Map();
  /** Quanto ci si è mossi da quando si tocca, e se le dita sono state più d'una. */
  let moved = { x: 0, y: 0, far: 0, many: false };
  function down(/** @type {PointerEvent} */ event) {
    if (event.button !== 0) return;
    room.setPointerCapture(event.pointerId);
    if (!touching.size) moved = { x: 0, y: 0, far: 0, many: false };
    touching.set(event.pointerId, at(event));
    moved.many ||= touching.size > 1;
  }
  function drag(/** @type {PointerEvent} */ event) {
    const before = touching.get(event.pointerId);
    if (!before || !limits) return;
    const now = at(event);
    const [x, y] = [now.x - before.x, now.y - before.y];
    touching.set(event.pointerId, now);
    moved = { ...moved, x: moved.x + x, y: moved.y + y, far: moved.far + Math.hypot(x, y) };
    const other = [...touching].find(([id]) => id !== event.pointerId)?.[1];
    if (other) {
      // Con due dita si ingrandisce di quanto si allontanano, e l'immagine segue il punto di mezzo.
      const by = Math.hypot(now.x - other.x, now.y - other.y) / Math.max(1, Math.hypot(before.x - other.x, before.y - other.y));
      move(zoomed({ ...pose, x: pose.x + x / 2, y: pose.y + y / 2 }, pose.scale * by, { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 }, limits));
    } else if (pose.scale > 1) move(held({ ...pose, x: pose.x + x, y: pose.y + y }, limits));
    // Un'immagine intera segue il dito che la porta via, e lascia il posto a quella accanto.
    else if (event.pointerType !== 'mouse') move({ ...pose, x: moved.x });
  }
  function up(/** @type {PointerEvent} */ event) {
    if (!touching.delete(event.pointerId) || touching.size) return;
    const isSwipe = event.pointerType !== 'mouse' && pose.scale === 1 && !moved.many && event.type === 'pointerup' && Math.abs(moved.x) > Math.max(SWIPE, 1.5 * Math.abs(moved.y));
    if (pose.scale === 1 && pose.x) move(WHOLE, true);
    if (isSwipe) step(moved.x < 0 ? 1 : -1);
    else if (moved.far < 8 && !moved.many && event.type === 'pointerup') tapped(at(event));
  }

  let last = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let single;
  /** Un clic nasconde i comandi, due ingrandiscono in quel punto: prima di decidere si aspetta il secondo. */
  function tapped(/** @type {Point} */ point) {
    clearTimeout(single);
    const isDouble = performance.now() - last < DOUBLE;
    last = isDouble ? 0 : performance.now();
    if (!isDouble) single = setTimeout(() => signal.aborted || bare(), DOUBLE);
    else if (limits) move(doubled(pose, point, limits), true);
  }

  const say = (/** @type {import('../dom.js').Child[]} */ ...children) => {
    note.replaceChildren(...nodes(children));
    note.hidden = !children.length;
  };
  async function load() {
    say();
    if (!(await canShow(item.mime))) return unreadable();
    await pause(PAUSE);
    if (signal.aborted) return;
    const notice = setTimeout(() => (waiting.hidden = signal.aborted), SOON);
    try {
      const original = (await fetched()) ?? (await fetched(true));
      if (signal.aborted) return;
      if (!original) {
        // L'immagine non dice perché: lo dice il server, e se risponde è il browser che non la sa leggere.
        await api.start(`/files/${item.id}/content`, 1, signal);
        return unreadable();
      }
      if (original.naturalWidth) natural = { width: original.naturalWidth, height: original.naturalHeight };
      canvas.replaceChildren(original);
      layout();
    } catch (error) {
      if (signal.aborted) return;
      say(textButton({ icon: 'refresh', label: 'Originale non scaricato. Riprova', title: error instanceof ApiError ? error.message : null, class: 'quiet', onclick: load }));
    } finally {
      clearTimeout(notice);
      waiting.hidden = true;
    }
  }
  /** L'originale, pronto da disegnare; `null` se non si apre. Un indirizzo di prima può non valere più: la seconda volta è nuovo. @returns {Promise<any>} */
  async function fetched(isAgain = false) {
    if (isAgain) forgetLink(item.id);
    const src = await address();
    if (signal.aborted) return null;
    return new Promise((resolve) => {
      const image = h('img', { src, alt: '', draggable: 'false', onload: () => resolve(image), onerror: () => resolve(null) });
      // Passando oltre lo scaricamento si ferma, e la memoria si libera.
      signal.addEventListener('abort', () => {
        image.removeAttribute('src');
        resolve(null);
      }, { once: true });
    });
  }
  function unreadable() {
    if (signal.aborted) return;
    if (item.has_thumbnail) return say(h('p', {}, UNREADABLE), saveButton(item));
    nearer.hidden = farther.hidden = true;
    element.replaceChildren(card(subject, UNREADABLE));
  }

  canvas.addEventListener('load', (/** @type {any} */ { target }) => {
    if (natural || !target.naturalWidth) return;
    // Della miniatura conta solo la forma: l'originale è più grande.
    natural = { width: target.naturalWidth * 8, height: target.naturalHeight * 8 };
    layout();
  }, { capture: true, signal });
  const watcher = new ResizeObserver(layout);
  watcher.observe(room);
  signal.addEventListener('abort', () => {
    watcher.disconnect();
    clearTimeout(single);
  }, { once: true });
  move(pose);
  void load();

  return {
    element, tools: [farther, nearer, ...tools],
    key(key) {
      const way = PAN[key];
      if (way && limits) {
        // Ingrandita si sposta con le frecce, finché da quella parte c'è altro da vedere: poi si passa al file accanto.
        const { x, y } = held({ ...pose, x: pose.x - way[0] * limits.room.width, y: pose.y - way[1] * limits.room.height }, limits);
        if (x === pose.x && y === pose.y) return false;
        move({ ...pose, x, y }, true);
      } else if (key === '+' || key === '=') zoom(1.5);
      else if (key === '-') zoom(1 / 1.5);
      else if (key === '0') move(WHOLE, true);
      else return false;
      return true;
    },
  };
}
