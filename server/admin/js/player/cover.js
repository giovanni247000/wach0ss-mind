import { api } from '../api.js';
import { Changes } from './changes.js';
import { tintOfColor, tintOfPixels } from './tint.js';

// La copertina di ciò che suona: la piccola per la barra e per il computer, la grande solo se qualcuno la guarda. Mai quella del brano prima.

/** @typedef {import('../archive.js').Item} Item */
/** @typedef {import('./tint.js').Tint} Tint */
/** @typedef {{ url: string, tint: Tint | null }} Picture */

/** Quante se ne tengono: le due del brano in corso, di quello prima e del prossimo. */
const KEPT = 6;
/** Quanto si aspetta la grande prima di mostrare intanto la piccola. */
const HASTE = 200;
/** Bastano poche centinaia di punti per sapere di che colore è. */
const SIDE = 36;
const ACCENT = '#0b6b74';

async function tintOf(/** @type {Blob} */ blob) {
  const image = await createImageBitmap(blob, { resizeWidth: SIDE, resizeHeight: SIDE, resizeQuality: 'medium' });
  const canvas = new OffscreenCanvas(SIDE, SIDE).getContext('2d');
  canvas?.drawImage(image, 0, 0);
  return canvas && tintOfPixels(canvas.getImageData(0, 0, SIDE, SIDE).data);
}

export class Cover {
  changes = new Changes();
  /** L'indirizzo dell'immagine; vuoto se non c'è, o se non è ancora arrivata. */
  small = '';
  /** @type {Tint} */
  tint = tintOfColor(ACCENT);
  #context;
  /** @type {Item | null} */
  #file = null;
  #large = '';
  #isWatched = false;
  #isLate = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  #haste;
  /** Dalla meno alla più recente. @type {Map<string, Promise<Picture | null>>} */
  #pictures = new Map();

  constructor(/** @type {import('../parts.js').Context} */ context) {
    this.#context = context;
    context.signal.addEventListener('abort', () => {
      clearTimeout(this.#haste);
      for (const key of this.#pictures.keys()) this.#drop(key);
    });
  }

  /** La grande; se tarda, intanto la piccola. */
  get best() {
    return this.#large || (this.#isLate ? this.small : '');
  }

  /** Il brano in corso. */
  show(/** @type {Item | null} */ file) {
    if (file?.id === this.#file?.id) return;
    this.#file = file;
    this.small = this.#large = '';
    this.#isLate = false;
    clearTimeout(this.#haste);
    this.#haste = setTimeout(() => {
      this.#isLate = true;
      this.changes.tell();
    }, HASTE);
    // La tinta di prima resta finché non si sa quella nuova: il fondo non deve lampeggiare.
    if (file && !file.has_thumbnail) this.tint = this.#plain(file);
    this.changes.tell();
    void this.#load('small');
    if (this.#isWatched) void this.#load('large');
  }
  /** Il prossimo: così, quando tocca a lui, la copertina è già qui. */
  prepare(/** @type {Item} */ file) {
    if (!file.has_thumbnail) return;
    void this.#read(file, 'small');
    if (this.#isWatched) void this.#read(file, 'large');
  }
  set isWatched(/** @type {boolean} */ on) {
    this.#isWatched = on;
    if (on && !this.#large) void this.#load('large');
  }

  async #load(/** @type {'small' | 'large'} */ size) {
    const file = this.#file;
    if (!file?.has_thumbnail) return;
    const picture = await this.#read(file, size);
    if (file !== this.#file) return;
    if (size === 'large') this.#large = picture?.url ?? '';
    else [this.small, this.tint] = [picture?.url ?? '', picture?.tint ?? this.#plain(file)];
    this.changes.tell();
  }
  /** Senza copertina, il colore della prima classe. @returns {Tint} */
  #plain(/** @type {Item} */ { class_ids: ids }) {
    const known = ids.flatMap((id) => this.#context.classes.find((klass) => klass.id === id) ?? []);
    return tintOfColor(known[0]?.color ?? ACCENT);
  }

  /** `null` se non arriva: la volta dopo si riprova. @param {Item} file @param {'small' | 'large'} size */
  #read(file, size) {
    const key = `${file.id}-${file.rev}-${size}`;
    const picture = this.#pictures.get(key) ?? this.#fetch(file, size).catch(() => {
      this.#pictures.delete(key);
      return null;
    });
    this.#pictures.delete(key);
    this.#pictures.set(key, picture);
    for (const old of this.#pictures.keys()) {
      if (this.#pictures.size <= KEPT) break;
      this.#drop(old);
    }
    return picture;
  }
  /** @param {Item} file @param {'small' | 'large'} size @returns {Promise<Picture>} */
  async #fetch({ id }, size) {
    const blob = await api.image(`/files/${id}/thumbnail?size=${size}`, this.#context.signal);
    // Se il browser non sa ricavarne i colori la copertina si vede lo stesso.
    const tint = size === 'small' ? await tintOf(blob).catch(() => null) : null;
    return { url: URL.createObjectURL(blob), tint };
  }
  #drop(/** @type {string} */ key) {
    void this.#pictures.get(key)?.then((picture) => picture && URL.revokeObjectURL(picture.url));
    this.#pictures.delete(key);
  }
}
