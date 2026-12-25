// I conti dell'ingrandimento: solo numeri, così si provano da soli. Le posizioni si misurano dal centro del riquadro.

/** @typedef {{ width: number, height: number }} Size */
/** @typedef {{ x: number, y: number }} Point */
/** Com'è messa un'immagine: quanto è ingrandita, e di quanto è spostata. @typedef {{ scale: number, x: number, y: number }} Pose */
/** `room` è il riquadro, `box` l'immagine intera, `most` l'ingrandimento massimo. @typedef {{ room: Size, box: Size, most: number }} Frame */

/** @type {Readonly<Pose>} */
export const WHOLE = Object.freeze({ scale: 1, x: 0, y: 0 });

/**
 * Un'immagine intera nel suo riquadro.
 * @param {Size} natural
 * @param {Size} room
 * @param {number} density pixel dello schermo per ogni pixel della pagina
 * @param {boolean} [isVector] un disegno non è fatto di pixel, e può riempire il riquadro; una foto non si gonfia oltre la sua misura vera
 * @returns {Frame}
 */
export function frame(natural, room, density, isVector = false) {
  const fill = Math.min(room.width / natural.width, room.height / natural.height);
  const by = isVector ? fill : Math.min(1, fill);
  // Fino a distinguere i pixel, o a riempire il riquadro, e comunque almeno il triplo.
  return { room, box: { width: natural.width * by, height: natural.height * by }, most: Math.max(3, 2 / (by * density), fill / by) };
}

/** L'immagine copre il riquadro, oppure sta nel mezzo: non si trascina via. */
export function held(/** @type {Pose} */ { scale, x, y }, /** @type {Frame} */ { room, box }) {
  const within = (/** @type {number} */ at, /** @type {number} */ size, /** @type {number} */ space) => {
    const most = Math.max(0, (size * scale - space) / 2);
    return Math.min(most, Math.max(-most, at));
  };
  return { scale, x: within(x, box.width, room.width), y: within(y, box.height, room.height) };
}

/** Ingrandisce tenendo fermo ciò che sta sotto `point`. */
export function zoomed(/** @type {Pose} */ { scale, x, y }, /** @type {number} */ wanted, /** @type {Point} */ point, /** @type {Frame} */ limits) {
  const next = Math.min(limits.most, Math.max(1, wanted));
  const by = next / scale;
  return held({ scale: next, x: point.x - (point.x - x) * by, y: point.y - (point.y - y) * by }, limits);
}

/** Il doppio clic: la prima volta riempie il riquadro, poi torna intera. */
export function doubled(/** @type {Pose} */ pose, /** @type {Point} */ point, /** @type {Frame} */ limits) {
  if (pose.scale > 1.05) return { ...WHOLE };
  const { room, box } = limits;
  return zoomed(pose, Math.max(2.5, room.width / box.width, room.height / box.height), point, limits);
}
