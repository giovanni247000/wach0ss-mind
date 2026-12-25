// Nomi di file e cartelle: pulizia, confronto, ricerca.

const MAX = 200;

/** Toglie ciò che nessun sistema accetta in un nome. Restituisce '' se non resta nulla. */
export function cleanName(input: string): string {
  let name = input
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[/\\]/g, '-')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
    .trim();
  if (name.length > MAX) {
    const { stem, ext } = splitExt(name);
    name = truncate(stem, MAX - (ext ? ext.length + 1 : 0)).trimEnd() + (ext ? `.${ext}` : '');
  }
  return name;
}

// Taglia senza spezzare emoji e caratteri composti.
function truncate(text: string, max: number): string {
  let out = '';
  for (const { segment } of new Intl.Segmenter('it', { granularity: 'grapheme' }).segment(text)) {
    if (out.length + segment.length > max) break;
    out += segment;
  }
  return out;
}

export function splitExt(name: string): { stem: string; ext: string } {
  const match = /^(.+)\.([A-Za-z0-9_-]{1,16})$/.exec(name);
  return match ? { stem: match[1]!, ext: match[2]! } : { stem: name, ext: '' };
}

/** Chiave per "stesso nome": maiuscole e forma Unicode non contano, gli accenti sì (come sul disco dell'iPhone). */
export const nameKey = (name: string): string => name.normalize('NFC').toLocaleLowerCase('en').normalize('NFC');

/** Testo per la ricerca: senza maiuscole né accenti. */
export const searchKey = (...parts: (string | null | undefined)[]): string =>
  parts
    .filter(Boolean)
    .join(' ')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Chiave per l'ordine alfabetico: senza maiuscole né accenti e con i numeri in ordine di grandezza, "Foto 2" prima di "Foto 10". Davanti a ogni numero
 * c'è quante cifre ha: così basta il confronto lettera per lettera, l'unico che un indice sa fare. Gli zeri iniziali restano, ma dopo: "007" sta accanto
 * a "7" senza essere la stessa cosa.
 */
export const sortKey = (text: string | null | undefined): string =>
  searchKey(text).replace(/(0*)(\d+)/g, (_, zeros: string, digits: string) => {
    const count = digits.length < 9 ? String(digits.length) : `9${String(Math.min(digits.length, 99)).padStart(2, '0')}`;
    return count + digits + '\u0001'.repeat(zeros.length);
  });

/** Lo stesso per i nomi dei file, con il nome prima dell'estensione: "Foto.jpg", "Foto 2.jpg". */
export function fileSortKey(name: string): string {
  const { stem, ext } = splitExt(name);
  return `${sortKey(stem)}\t${sortKey(ext)}`;
}

export const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** In ordine alfabetico: "Élodie" sta tra "Edoardo" ed "Enea". A pari nome decide l'id, così l'ordine non cambia da una lettura all'altra. */
export const alphabetical = <T extends { id: string }>(items: T[], name: (item: T) => string): T[] =>
  items
    .map((item) => ({ item, key: sortKey(name(item)) }))
    .sort((a, b) => compare(a.key, b.key) || compare(a.item.id, b.item.id))
    .map(({ item }) => item);

/** Parole della ricerca, pronte per LIKE … ESCAPE '\'. */
export const searchTerms = (query: string): string[] =>
  searchKey(query)
    .split(' ')
    .filter(Boolean)
    .slice(0, 12)
    .map((t) => `%${t.replace(/[\\%_]/g, '\\$&')}%`);
