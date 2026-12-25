// Gli indirizzi scritti in un luogo o nelle note: pagine web, posta, telefono. Li ha scritti un'altra persona, quindi si apre solo ciò che si legge, e solo con questi tre tipi di indirizzo.

/** I nomi finali più comuni: senza "https://" davanti, "ecc.Poi" non è un sito. */
const ENDINGS = 'com|org|net|info|biz|eu|it|ch|sm|va|de|fr|at|es|uk|us|io|me|app|dev|gl|be|ly|tv|cloud|live|online|site|page|link|events|gov|edu|ai|co';
const BARE = new RegExp(`^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+(?:${ENDINGS})(?::\\d+)?(?:[/?#].*)?$`, 'i');
const MAIL = /^[\w.+-]+@(?:[a-z0-9-]+\.)+[a-z]{2,}$/i;
/** Gruppi di cifre separati da un segno solo: un numero lungo si guarda tutto insieme, così la fine di un IBAN non sembra un telefono. */
const DIGITS = /(?<![\p{L}\d])[+(]?\d+\)?(?:[ .\/-]\(?\d+\)?)*(?![\p{L}\d])/gu;
const DATE = /^\d{1,2}[ .\/-]\d{1,2}[ .\/-]\d{2,4}$/;

/** Un indirizzo web che si può aprire, o `null`. Con un nome utente davanti ("banca.it@altro.it") si crederebbe di andare altrove. */
function webAddress(/** @type {string} */ text) {
  const isWhole = /^https?:\/\//i.test(text);
  if (!isWhole && !/^www\.[^./]+\./i.test(text) && !BARE.test(text)) return null;
  const whole = isWhole ? text : `https://${text}`;
  if (!URL.canParse(whole)) return null;
  const { href, username, password } = new URL(whole);
  return username || password ? null : href;
}

/** Il telefono, o `null`: con il prefisso, con lo zero, o un cellulare. */
function phoneNumber(/** @type {string} */ text) {
  const digits = text.replace(/\D/g, '');
  const [least, most] = /^(\+|00)/.test(text) ? [8, 15] : /^\(?0/.test(text) ? [6, 12] : text.startsWith('3') ? [9, 10] : [1, 0];
  return digits.length < least || digits.length > most || DATE.test(text) ? null : `tel:${text.startsWith('+') ? '+' : ''}${digits}`;
}

/** Ciò che chiude una frase non fa parte dell'indirizzo; una parentesi sì, se si è aperta dentro. */
function trimmed(/** @type {string} */ word) {
  const isExtra = (/** @type {string} */ text) => /[.,;:!?'"»”’…>\]]$/.test(text) || (text.endsWith(')') && text.split(')').length > text.split('(').length);
  let address = word;
  while (isExtra(address)) address = address.slice(0, -1);
  return address;
}

/** @typedef {{ text: string, href: string }} Link */
/**
 * Un testo diviso in pezzi: quelli da premere sono oggetti.
 * @returns {(string | Link)[]}
 */
export function linked(/** @type {string} */ text) {
  /** @type {(string | Link)[]} */
  const pieces = [];
  let from = 0;
  const plain = (/** @type {number} */ to) => {
    const rest = text.slice(from, to);
    let at = 0;
    for (const match of rest.matchAll(DIGITS)) {
      const href = phoneNumber(match[0]);
      if (!href) continue;
      pieces.push(rest.slice(at, match.index), { text: match[0], href });
      at = match.index + match[0].length;
    }
    pieces.push(rest.slice(at));
  };
  for (const { 0: word, index } of text.matchAll(/\S+/g)) {
    // "Riunione:https://…" e "(www.…)": ciò che viene prima resta testo.
    const start = Math.max(word.search(/https?:\/\//i), word.search(/[^("'«“‘<[]/), 0);
    const address = trimmed(word.slice(start));
    const href = MAIL.test(address) ? `mailto:${address}` : webAddress(address);
    if (!href) continue;
    plain(index + start);
    pieces.push({ text: address, href });
    from = index + start + address.length;
  }
  plain(text.length);
  return pieces.filter((piece) => piece !== '');
}

const MAP = 'https://www.google.com/maps/search/?api=1&query=';
/** Dove porta un luogo: al primo indirizzo web che contiene (di solito è una videochiamata), altrimenti a una mappa. */
export function placeLink(/** @type {string} */ location) {
  const web = linked(location).find((piece) => typeof piece !== 'string' && /^https?:/.test(piece.href));
  if (web && typeof web !== 'string') return { href: web.href, isMap: false };
  return { href: MAP + encodeURIComponent(location), isMap: true };
}
