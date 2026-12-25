import { compare } from '../format.js';
import { stampedName } from './names.js';

// Ciò che arriva dal computer: file scelti, lasciati o incollati, e cartelle intere. Qui si decide anche che cosa resta fuori, e perché.

/** Un file già in mano, oppure una cartella ancora da aprire. @typedef {File | FileSystemDirectoryEntry} Root */
/** Un file da caricare. `path` sono le cartelle in cui stava, dalla più esterna; vuoto se è stato preso da solo. @typedef {{ file: File, name: string, path: string[] }} Found */
/** Ciò che non si può prendere. @typedef {{ name: string, reason: string }} Refused */
/** `hidden`: i nomi dei file nascosti o di sistema, che restano sul computer. @typedef {{ files: Found[], refused: Refused[], hidden: string[] }} Contents */

/** Li scrivono Mac e Windows per sé: a una persona non servono, neanche se li ha scelti insieme agli altri. */
const SYSTEM = /^(\.ds_store|\._.+|(eh)?thumbs\.db|desktop\.ini|icon\r|__macosx|\$recycle\.bin|system volume information)$/i;
/** Cartelle che un Mac mostra come un file solo: aperte darebbero centinaia di pezzi che da soli non servono a nulla. */
const PACKAGE = /\.(app|bundle|framework|rtfd|pages|numbers|key|photoslibrary|musiclibrary|tvlibrary|imovielibrary|fcpbundle|logicx|band|xcodeproj|sparsebundle)$/i;
/** Quante cartelle il server accetta una dentro l'altra. */
const DEEPEST = 40;

const UNREADABLE = 'Non si riesce a leggere.';
const IS_PACKAGE = 'È una cartella: comprimila e scegli il file .zip.';
const TOO_DEEP = `Al massimo ${DEEPEST} cartelle una dentro l'altra.`;

const isHidden = (/** @type {string} */ name) => name.startsWith('.') || SYSTEM.test(name);

/**
 * Che cosa è stato lasciato o incollato. Va chiamata dentro l'evento: appena finisce, il browser non lo dice più.
 * @returns {Root[]}
 */
export function rootsOf(/** @type {DataTransfer} */ transfer) {
  const items = [...(transfer.items ?? [])].filter((item) => item.kind === 'file');
  if (!items.length) return [...(transfer.files ?? [])];
  return items.flatMap((item) => {
    const entry = item.webkitGetAsEntry?.();
    return entry?.isDirectory ? /** @type {FileSystemDirectoryEntry} */ (entry) : item.getAsFile() ?? [];
  });
}

/** Un'immagine incollata, per esempio una parte di schermo appena copiata, non ha un nome suo: i browser la chiamano "image.png". */
function nameOf(/** @type {File} */ { name, type, lastModified }) {
  const isNameless = !name || (/^image\.\w+$/i.test(name) && Math.abs(Date.now() - lastModified) < 5000);
  if (!isNameless) return name;
  const [kind, ext = 'bin'] = type.split('/');
  return stampedName(kind === 'image' ? 'Immagine' : 'File', lastModified, ext.replace('jpeg', 'jpg').replace(/\W.*/, ''));
}

/** Tutto ciò che sta in una cartella: Chrome ne dà cento voci per volta, e ha finito quando non ne dà più. @returns {Promise<FileSystemEntry[]>} */
async function entriesOf(/** @type {FileSystemDirectoryEntry} */ folder) {
  const reader = folder.createReader();
  /** @type {FileSystemEntry[]} */
  const all = [];
  for (;;) {
    const some = await new Promise((/** @type {(entries: FileSystemEntry[]) => void} */ resolve, reject) => reader.readEntries(resolve, reject));
    if (!some.length) return all.sort((a, b) => compare(a.name, b.name));
    all.push(...some);
  }
}
/** @returns {Promise<File | null>} */
const fileOf = (/** @type {FileSystemEntry} */ entry) => new Promise((resolve) => /** @type {FileSystemFileEntry} */ (entry).file(resolve, () => resolve(null)));

/** Un file scelto da solo, o insieme alla sua cartella: allora il browser ne dice il percorso. */
function take(/** @type {File} */ file, /** @type {Contents} */ { files, refused, hidden }) {
  const path = file.webkitRelativePath?.split('/').slice(0, -1) ?? [];
  if (!path.length) return void (SYSTEM.test(file.name) ? hidden.push(file.name) : files.push({ file, name: nameOf(file), path }));
  const secret = [...path.slice(1), file.name].find(isHidden);
  if (secret) return void hidden.push(secret);
  const bundle = path.find((name) => PACKAGE.test(name));
  if (!bundle) files.push({ file, name: file.name, path });
  else if (!refused.some(({ name }) => name === bundle)) refused.push({ name: bundle, reason: IS_PACKAGE });
}

/** Una cartella lasciata sulla pagina, fino in fondo. */
async function explore(/** @type {FileSystemDirectoryEntry} */ folder, /** @type {string[]} */ above, /** @type {Contents} */ contents, /** @type {Reading} */ reading) {
  const { files, refused, hidden } = contents;
  const [{ name }, path] = [folder, [...above, folder.name]];
  reading.signal.throwIfAborted();
  // La cartella scelta si prende anche se è nascosta: l'ha voluta una persona.
  if (SYSTEM.test(name) || (above.length && isHidden(name))) return void hidden.push(name);
  if (PACKAGE.test(name)) return void refused.push({ name, reason: IS_PACKAGE });
  if (path.length > DEEPEST) return void refused.push({ name, reason: TOO_DEEP });
  const entries = await entriesOf(folder).catch(() => null);
  if (!entries) return void refused.push({ name, reason: UNREADABLE });
  const inner = entries.filter((entry) => entry.isFile);
  hidden.push(...inner.map((entry) => entry.name).filter(isHidden));
  const wanted = inner.filter((entry) => !isHidden(entry.name));
  for (const [i, file] of (await Promise.all(wanted.map(fileOf))).entries()) {
    if (file) files.push({ file, name: file.name, path });
    else refused.push({ name: wanted[i].name, reason: UNREADABLE });
  }
  reading.onstep(files.length);
  for (const entry of entries) if (entry.isDirectory) await explore(/** @type {FileSystemDirectoryEntry} */ (entry), path, contents, reading);
}

/**
 * Tutti i file di ciò che è arrivato, cartelle comprese. Dentro una cartella ciò che è nascosto resta fuori.
 * @typedef {{ signal: AbortSignal, onstep: (count: number) => void }} Reading `onstep` dice a quanti file si è arrivati
 * @returns {Promise<Contents>}
 */
export async function contentsOf(/** @type {Root[]} */ roots, /** @type {Reading} */ reading) {
  /** @type {Contents} */
  const contents = { files: [], refused: [], hidden: [] };
  // Di una cartella scelta con la finestra del computer il browser dà i file alla rinfusa.
  const files = roots.filter((root) => root instanceof File).sort((a, b) => compare(a.webkitRelativePath ?? '', b.webkitRelativePath ?? ''));
  for (const file of files) take(file, contents);
  for (const root of roots) {
    if (root instanceof File) continue;
    const before = contents.files.length + contents.refused.length;
    await explore(root, [], contents, reading);
    if (contents.files.length + contents.refused.length === before) contents.refused.push({ name: root.name, reason: 'Non contiene file da caricare.' });
  }
  contents.hidden = [...new Set(contents.hidden)];
  return contents;
}

/** Quanti file si provano a leggere insieme. */
const AT_ONCE = 8;
/**
 * Prova a leggere ogni file: quello di una chiavetta appena tolta, o una cartella incollata, si scopre qui e non a metà del caricamento.
 * Basta un byte: un file da molti gigabyte non si legge mai intero.
 * @template {{ file: File }} T
 * @param {T[]} files
 * @param {{ signal: AbortSignal, onread: (one: T, problem: string) => void }} options `problem` è vuoto se si legge
 */
export async function tryReading(files, { signal, onread }) {
  let next = 0;
  const work = async () => {
    while (next < files.length && !signal.aborted) {
      const one = files[next++];
      // Di una cartella il browser non sa dire il tipo, e non legge neanche un byte.
      const problem = await one.file.slice(0, 1).arrayBuffer().then(() => '', () => (one.file.type ? UNREADABLE : `${UNREADABLE} Se è una cartella, trascinala sulla pagina.`));
      if (!signal.aborted) onread(one, problem);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
}

/**
 * Apre la finestra del computer per scegliere dei file, o una cartella intera. Va chiamata da un gesto della persona, altrimenti il browser non la apre.
 * @param {{ folder?: boolean, multiple?: boolean }} what
 * @param {(files: File[]) => void} onpick
 */
export function choose({ folder = false, multiple = true }, onpick) {
  document.getElementById('scelta-file')?.remove();
  const input = Object.assign(document.createElement('input'), { type: 'file', id: 'scelta-file', hidden: true, multiple, webkitdirectory: folder });
  input.setAttribute('aria-label', 'File del computer');
  input.addEventListener('change', () => {
    input.remove();
    onpick([...(input.files ?? [])]);
  });
  input.addEventListener('cancel', () => input.remove());
  // Sotto una finestra aperta non si può premere nulla: la scelta sta lì dentro.
  (document.querySelector('dialog') ?? document.body).append(input);
  input.click();
}
