import { h } from '../dom.js';
import { forgetLink } from '../links.js';
import { hasColumns, readText } from './text.js';
import { UNKNOWN, card, fill, saveButton, shownAt } from './viewer-card.js';

// I documenti che si leggono nella pagina: PDF e testi.

/** @typedef {import('./viewer-card.js').Subject} Subject */
/** @typedef {import('./viewer-card.js').Content} Content */

/** Oltre questa misura si apre solo chiedendolo: si potrebbe essere fuori casa, con una rete lenta. */
const LARGE = 60_000_000;
/** Di quanto scorre di lato un testo con una freccia. */
const SIDEWAYS = 80;

/** Un PDF lo apre il browser: pagine, ricerca, stampa e password le ha già. @returns {Content} */
export function pdfContent(/** @type {Subject} */ subject) {
  const { item, signal } = subject;
  const { tools, address } = shownAt(item);
  const element = h('div', { class: 'viewer-document', tabindex: -1 });
  // Su iPhone e iPad un PDF dentro una pagina mostra solo il primo foglio.
  const isPhone = 'standalone' in navigator && navigator.maxTouchPoints > 1;
  const open = () => fill(element, signal, async () => {
    // Un indirizzo di prima può non valere più, e il riquadro non saprebbe dirlo.
    forgetLink(item.id);
    const src = await address();
    return isPhone ? card(subject, 'Qui se ne vedrebbe solo la prima pagina.', h('a', { class: 'button primary', href: src, target: '_blank', rel: 'noopener' }, 'Apri in un\'altra scheda'))
      : h('iframe', { class: 'viewer-pages', title: item.name, src });
  });
  if (navigator.pdfViewerEnabled === false && !isPhone) element.append(card(subject, UNKNOWN));
  else if (item.size <= LARGE) void open();
  else {
    element.append(card(subject, 'È un file grande: può metterci un po\'.', h('button', { type: 'button', class: 'primary', onclick: open }, 'Apri qui')));
    // Intanto si può già aprire altrove. Se l'indirizzo non arriva lo dirà «Apri qui».
    address().catch(() => {});
  }
  return { element, tools };
}

/** Un testo, tutto o soltanto l'inizio se è molto lungo. @returns {Content} */
export function textContent(/** @type {Subject} */ subject) {
  const { item, signal } = subject;
  // Prende il fuoco: così si scorre subito con la tastiera.
  const element = h('div', { class: 'viewer-document', tabIndex: 0, role: 'region', 'aria-label': item.name });
  void fill(element, signal, async () => {
    const { text, isCut } = await readText(item, signal);
    if (text === null) return card(subject, UNKNOWN);
    return [isCut && h('div', { class: 'viewer-note' }, h('p', {}, 'Il file è grande: qui ne vedi l\'inizio.'), saveButton(item, 'quiet')),
      text ? h('pre', { class: hasColumns(item) ? 'viewer-text viewer-code' : 'viewer-text' }, text) : h('p', { class: 'viewer-card hint' }, 'Il file è vuoto.')];
  });
  return {
    element,
    /** Righe più larghe dello schermo: le frecce le scorrono, e arrivati in fondo passano al file accanto. */
    key(key) {
      const way = { ArrowLeft: -SIDEWAYS, ArrowRight: SIDEWAYS }[key];
      if (!way || !(element.scrollWidth > element.clientWidth)) return false;
      const before = element.scrollLeft;
      element.scrollLeft += way;
      return element.scrollLeft !== before;
    },
  };
}
