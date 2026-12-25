// Il colore che si ricorda di una copertina, da stendere dietro ai comandi. Qui si sceglie la tinta; quanto è chiara lo decide il foglio di stile, perché ci si legga sopra.
// I conti sono in OKLab, dove a uguale luminosità due tinte sembrano chiare uguali: altrimenti il giallo e il blu non lo sarebbero.

/** `hue` in gradi, `chroma` da 0 (grigio) a circa 0,3. @typedef {{ hue: number, chroma: number }} Tint */

const SLICES = 24;

const linear = (/** @type {number} */ value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
/** @param {number} red da 0 a 255, come gli altri @param {number} green @param {number} blue */
function lab(red, green, blue) {
  const [r, g, b] = [linear(red / 255), linear(green / 255), linear(blue / 255)];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return { l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s };
}
/** @returns {Tint} */
const tint = (/** @type {number} */ a, /** @type {number} */ b) => ({ hue: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360, chroma: Math.hypot(a, b) });

/** La tinta di un colore scritto «#1B7F79». */
export function tintOfColor(/** @type {string} */ color) {
  const [red, green, blue] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  const { a, b } = lab(red, green, blue);
  return tint(a, b);
}

/** La tinta più presente tra i colori veri, da pixel RGBA; una copertina grigia dà un fondo grigio. */
export function tintOfPixels(/** @type {ArrayLike<number>} */ pixels) {
  const slices = Array.from({ length: SLICES }, () => ({ weight: 0, a: 0, b: 0 }));
  for (let at = 0; at < pixels.length; at += 4) {
    if (pixels[at + 3] < 128) continue;
    const color = lab(pixels[at], pixels[at + 1], pixels[at + 2]);
    const chroma = Math.hypot(color.a, color.b);
    // Quasi nero, quasi bianco e quasi grigio non hanno una tinta da ricordare.
    if (chroma <= 0.02 || color.l <= 0.15 || color.l >= 0.97) continue;
    const slice = slices[Math.min(SLICES - 1, Math.floor(((Math.atan2(color.b, color.a) + Math.PI) / (2 * Math.PI)) * SLICES))];
    slice.weight += chroma;
    slice.a += color.a * chroma;
    slice.b += color.b * chroma;
  }
  // Le tinte vicine contano insieme: un cielo sfumato cade a cavallo di due spicchi.
  const around = slices.map((slice, at) => [slices.at(at - 1) ?? slice, slice, slices[(at + 1) % SLICES]].reduce((sum, { weight, a, b }) => ({ weight: sum.weight + weight, a: sum.a + a, b: sum.b + b })));
  const best = around.reduce((most, slice) => (slice.weight > most.weight ? slice : most));
  return best.weight > (pixels.length / 4) * 0.001 ? tint(best.a / best.weight, best.b / best.weight) : { hue: 0, chroma: 0 };
}
