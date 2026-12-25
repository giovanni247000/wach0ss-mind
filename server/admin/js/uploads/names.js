import { joinName, nameBy, nameKey, shorten, splitName, typedName, valuesFor } from '../names.js';

// Come si chiameranno i file che si stanno per caricare, e che cosa sono a prima vista.

/** @typedef {import('../archive.js').Kind} Kind */

/**
 * Il nome intero da ciò che si legge nel campo, dove l'estensione non c'è. Vuoto se non resta nulla.
 * @param {string} text
 * @param {{ stem: string, ext: string }} original il nome che aveva: se nessuno l'ha toccato, "foto.jpg.jpg" resta com'è
 */
export const fullName = (text, { stem, ext }) => (text === stem ? joinName(stem, ext) : typedName(text, ext));

/**
 * Due file con lo stesso nome nello stesso posto: il secondo diventa "nome (2).pdf".
 * @param {{ name: string, place: string }[]} files `place` distingue le cartelle di arrivo
 */
export function distinctNames(files) {
  /** @type {Set<string>} */
  const taken = new Set();
  /** Da quale numero ripartire: con mille nomi uguali non si riprova ogni volta da 2. @type {Map<string, number>} */
  const next = new Map();
  return files.map(({ name, place }) => {
    const key = (/** @type {string} */ text) => `${place}/${nameKey(text)}`;
    const { stem, ext } = splitName(name);
    let made = name;
    for (let n = next.get(key(name)) ?? 2; taken.has(key(made)); n++) {
      made = shorten(stem, ext, ` (${n})`);
      next.set(key(name), n + 1);
    }
    taken.add(key(made));
    return made;
  });
}

/**
 * Il nome che il server darà a un file quando entra in una classe con un modello; `null` se la classe non ne ha, e resta quello scelto.
 * @param {string} name già ripulito
 * @param {{ name: string, name_template: string | null } | undefined} klass la classe principale
 * @param {string} person il nome mostrato di chi carica
 * @param {number} modifiedAt
 */
export const savedName = (name, klass, person, modifiedAt) => (klass?.name_template ? nameBy(klass.name_template, name, valuesFor(klass.name, person, modifiedAt)) || name : null);

const pad = (/** @type {number} */ n, size = 2) => String(n).padStart(size, '0');
/** "Immagine 24-12-2026 14.30.png". L'estensione va sempre scritta: senza, il server prenderebbe per estensione i minuti. */
export function stampedName(/** @type {string} */ title, /** @type {number} */ at, /** @type {string} */ ext) {
  const day = new Date(at);
  return `${title} ${pad(day.getDate())}-${pad(day.getMonth() + 1)}-${pad(day.getFullYear(), 4)} ${pad(day.getHours())}.${pad(day.getMinutes())}.${ext}`;
}

/** @type {[Kind, mime: RegExp, ext: RegExp][]} */
const KINDS = [
  ['image', /^image\//, /^(heic|heif|avif|jxl|dng|cr2|cr3|nef|arw|raf|orf|rw2|psd)$/i],
  ['video', /^video\//, /^(mkv|mts|m2ts|avi|wmv|flv|mov|mp4)$/i],
  ['audio', /^audio\//, /^(mp3|m4a|flac|opus|ogg|wma|aiff?|ape|m4b)$/i],
  ['document', /^text\/|pdf|document|msword|ms-(excel|powerpoint)|rtf|epub|json|xml/, /^(pdf|docx?|xlsx?|pptx?|pages|numbers|key|od[tsp]|rtf|epub|md|csv|txt|eml|msg|p7m)$/i],
  ['archive', /zip|compressed|archive|x-tar|diskimage/, /^(zip|rar|7z|tar|t?gz|t?bz2?|t?xz|zst|dmg|iso|apk)$/i],
];
/** Che cos'è un file, a prima vista: serve solo a disegnarne l'icona, quello vero lo decide il server guardandoci dentro. @returns {Kind} */
export const kindOf = (/** @type {string} */ ext, /** @type {string} */ mime) => (KINDS.find(([, type]) => type.test(mime)) ?? KINDS.find(([, , name]) => name.test(ext)))?.[0] ?? 'other';
