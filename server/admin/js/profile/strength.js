import { counted } from '../format.js';

// Quanto è difficile indovinare una password: le stesse regole dell'app, così telefono e computer danno lo stesso giudizio.

const SHORTEST = 8;
const LONGEST = 200;
/** Ciò che si prova per primo. */
const COMMON = ['password', 'qwerty', 'asdfgh', 'zxcvb', '12345', '54321', 'abcdef', 'ciao', 'amore', 'nass', 'mind', 'wach0ss', 'wachoss', 'admin', 'iloveyou', 'letmein'];

/** Solo `short` e `long` impediscono di usarla. @typedef {'short' | 'long' | 'weak' | 'fair' | 'strong'} Strength */

const fold = (/** @type {string} */ text) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().toLowerCase();
const isLetter = (/** @type {string | undefined} */ character) => character !== undefined && /\p{L}/u.test(character);

/**
 * @param {string} password
 * @param {string[]} [words] le prime cose che proverebbe chi conosce la persona: il nome utente, il nome
 * @returns {Strength}
 */
export function strength(password, words = []) {
  if (password.length > LONGEST) return 'long';
  if ([...password].length < SHORTEST) return 'short';
  const known = [...words.flatMap((word) => fold(word).split(/\s+/)), ...COMMON].filter((word) => word.length >= 3);
  const bits = bitsOf([...known.reduce((text, word) => text.replaceAll(word, '*'), fold(password))]);
  return bits < 36 ? 'weak' : bits < 50 ? 'fair' : 'strong';
}

/** Stima per difetto: le lettere in fila sembrano parole e valgono meno, ripetizioni e sequenze ("aaaa", "1234") quasi nulla. */
function bitsOf(/** @type {string[]} */ text) {
  /** Uguale a quello prima, oppure subito accanto nell'alfabeto. */
  const isNext = (/** @type {number} */ i) => Math.abs(Number(text[i].codePointAt(0)) - Number(text[i - 1].codePointAt(0))) <= 1;
  let bits = 0;
  /** Quanto è lunga la parola in cui ci si trova. */
  let run = 0;
  text.forEach((character, i) => {
    if (!isLetter(character)) run = 0;
    else if (!isLetter(text[i - 1])) for (run = 1; isLetter(text[i + run]);) run++;
    const value = /\p{N}/u.test(character) ? 3.3 : run === 0 ? 5 : run < 4 ? 4.7 : 2.3;
    // Due lettere vicine nell'alfabeto capitano in ogni parola: conta solo dalla terza in poi.
    bits += i > 1 && isNext(i) && isNext(i - 1) ? value / 4 : value;
  });
  return bits;
}

/** Ciò che si legge sotto la password mentre la si scrive. @param {string} password @param {string[]} [words] @returns {{ level: Strength | 'none', text: string }} */
export function verdict(password, words) {
  if (!password) return { level: 'none', text: 'Almeno 8 caratteri. Quattro parole a caso sono facili da ricordare e difficili da indovinare.' };
  const level = strength(password, words);
  const missing = SHORTEST - [...password].length;
  return { level, text: {
    short: missing === 1 ? 'Manca ancora un carattere.' : `Mancano ancora ${counted(missing, 'carattere', 'caratteri')}.`, long: `Troppo lunga: al massimo ${LONGEST} caratteri.`,
    weak: 'Debole: aggiungi una o due parole.', fair: 'Discreta.', strong: 'Robusta.',
  }[level] };
}
