import { ownZone } from '../calendar/time.js';

// Importi in centesimi: si sommano senza perdere niente per strada. Si leggono e si scrivono come nell'app.

/** Quelle che il server accetta: hanno tutte due decimali. */
export const CURRENCIES = ['CHF', 'EUR', 'USD', 'GBP', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'RON', 'CAD', 'AUD'];
const LIMIT = 100_000_000_000;

const isSwiss = ownZone() === 'Europe/Zurich';
/** L'italiano di dove si vive: in Svizzera i decimali si scrivono con il punto. */
const LOCALE = isSwiss ? 'it-CH' : 'it';
/** La valuta da cui si comincia, finché non se n'è usata un'altra. */
export const LOCAL_CURRENCY = isSwiss ? 'CHF' : 'EUR';
/** Il segno dei decimali. */
export const POINT = new Intl.NumberFormat(LOCALE).formatToParts(1.5).find(({ type }) => type === 'decimal')?.value ?? ',';

/** @type {Map<string, Intl.NumberFormat>} */
const formats = new Map();
/** "CHF 1’250.00", "1.250,00 €": come si scrive dove si vive. */
export function money(/** @type {number} */ cents, /** @type {string} */ currency) {
  const format = formats.get(currency) ?? new Intl.NumberFormat(LOCALE, { style: 'currency', currency });
  formats.set(currency, format);
  return format.format(cents / 100);
}

/** Per il campo in cui si scrive: "12,90", senza valuta né migliaia. */
export const plain = (/** @type {number} */ cents) => (cents % 100 ? `${Math.floor(cents / 100)}${POINT}${String(cents % 100).padStart(2, '0')}` : String(cents / 100));

/** Legge "12.90", "12,9", "1'250", "1.250,00": il punto e la virgola valgono tutti e due come decimali, a meno che dividano le migliaia. `null` se non è un importo. */
export function centsOf(/** @type {string} */ text) {
  const clean = text.replace(/[\s'’`]/g, '');
  if (clean.length > 20 || !/\d/.test(clean) || /[^\d.,]/.test(clean)) return null;
  const at = Math.max(clean.lastIndexOf('.'), clean.lastIndexOf(','));
  let [whole, decimals] = [clean, ''];
  if (at >= 0 && clean.length - at <= 3) {
    [whole, decimals] = [clean.slice(0, at), clean.slice(at + 1)];
    if (whole.includes(clean[at])) return null;
  }
  // Ciò che resta divide le migliaia, sempre con lo stesso segno.
  const groups = whole.split(/[.,]/);
  if (groups.length > 1 && (new Set(whole.replace(/\d/g, '')).size > 1 || !/^[1-9]\d{0,2}$/.test(groups[0]) || groups.slice(1).some((group) => group.length !== 3))) return null;
  const cents = Number(groups.join('')) * 100 + Number(decimals.padEnd(2, '0'));
  return cents <= LIMIT ? cents : null;
}
