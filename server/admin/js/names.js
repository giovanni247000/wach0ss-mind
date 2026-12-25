// I nomi dei file come li scrive il server (server/src/core/names.ts; docs/API.md, 5.2 e 5.4): serve a dire, prima di salvare o di caricare, come si chiameranno.

const LONGEST = 200;
/** Caratteri di controllo, e quelli che invertono il verso del testo: con loro un programma potrebbe sembrare un PDF. */
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const letters = new Intl.Segmenter('it', { granularity: 'grapheme' });

/** Ciò che segue l'ultimo punto è un'estensione solo se è corto e senza spazi. */
export function splitName(/** @type {string} */ name) {
  const [, stem = name, ext = ''] = /^(.+)\.([A-Za-z0-9_-]{1,16})$/.exec(name) ?? [];
  return { stem, ext };
}
export const joinName = (/** @type {string} */ stem, /** @type {string} */ ext) => (ext ? `${stem}.${ext}` : stem);

/** Accorcia il nome, mai l'estensione, senza spezzare emoji e lettere composte. `mark` resta in fondo al nome. */
export function shorten(/** @type {string} */ stem, /** @type {string} */ ext, mark = '') {
  const most = LONGEST - mark.length - (ext ? ext.length + 1 : 0);
  let kept = '';
  for (const { segment } of letters.segment(stem)) {
    if (kept.length + segment.length > most) break;
    kept += segment;
  }
  return joinName(kept.trimEnd() + mark, ext);
}

/** Un nome come lo registra il server; vuoto se non ne resta nulla. */
export function cleanName(/** @type {string} */ name) {
  const clean = name.normalize('NFC').replace(INVISIBLE, '').replace(/[/\\]/g, '-').trim().replace(/^\.+/, '').replace(/[. ]+$/, '').trim();
  if (clean.length <= LONGEST) return clean;
  const { stem, ext } = splitName(clean);
  return shorten(stem, ext);
}

/** Il nome intero, da ciò che si è scritto in un campo con l'estensione a parte: chi la riscrive non la vuole due volte. Vuoto se non resta nulla. */
export function typedName(/** @type {string} */ text, /** @type {string} */ ext) {
  const typed = cleanName(text);
  const stem = ext && typed.toLowerCase().endsWith(`.${ext.toLowerCase()}`) ? typed.slice(0, -ext.length - 1) : typed;
  return stem && cleanName(joinName(stem, ext));
}

/** Due nomi sono lo stesso se cambiano solo le maiuscole, o il modo di scrivere un accento. */
export const nameKey = (/** @type {string} */ name) => name.normalize('NFC').toLowerCase();

/** I segnaposto del modello di una classe. */
export const TOKEN = /\{(nome|classe|data|anno|mese|utente)\}/g;

/** Che cosa va al posto dei segnaposto, a parte `nome`. Il giorno è quello di qui: api.js manda il fuso con ogni richiesta. @returns {Record<string, string>} */
export function valuesFor(/** @type {string} */ className, /** @type {string} */ person, /** @type {number} */ at) {
  // "2026-12-04"
  const day = new Intl.DateTimeFormat('sv-SE').format(at);
  return { classe: className, utente: person, data: day, anno: day.slice(0, 4), mese: day.slice(5, 7) };
}

/** Il nome che il server darà a un file quando entra in una classe con un modello. Vuoto se non ne resta nulla: allora tiene il suo. */
export function nameBy(/** @type {string} */ template, /** @type {string} */ name, /** @type {Record<string, string>} */ values) {
  const { stem, ext } = splitName(name);
  // Una passata sola: in un file che si chiama "{data}" non c'è niente da sostituire.
  const made = cleanName(template.replace(TOKEN, (_, key) => (key === 'nome' ? stem : values[key])));
  return made && cleanName(joinName(made, ext));
}
