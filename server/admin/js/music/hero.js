import { moreButton, textButton } from '../controls.js';
import { h } from '../dom.js';

// La cima di un album, di un artista, di una playlist: copertina grande, titolo, qualche dato, comandi.

/** «Riproduci» e «Casuale», spenti se non c'è nulla da ascoltare. */
export const playButtons = (/** @type {boolean} */ canPlay, /** @type {(shuffle: boolean) => void} */ play) => [
  textButton({ icon: 'play', label: 'Riproduci', id: 'riproduci', class: 'primary', disabled: !canPlay, onclick: () => play(false) }),
  textButton({ icon: 'shuffle', label: 'Casuale', id: 'casuale', disabled: !canPlay, onclick: () => play(true) }),
];

/**
 * @param {import('./desk.js').Desk} desk
 * @param {{
 *   title: string, path: [href: string, label: string][], face: unknown, cover: () => Node, facts: unknown, lines: import('../dom.js').Child[],
 *   canPlay: boolean, source: import('./desk.js').Source, menu: () => import('../controls.js').Item[], hasMenu?: boolean,
 * }} options `lines`: ciò che si legge sotto il titolo, una riga per voce; `face` e `facts` dicono se è cambiata la copertina, e se sono cambiate le righe
 * @returns {import('./desk.js').Heading}
 */
export const hero = (desk, { title, path, face, cover, facts, lines, canPlay, source, menu, hasMenu = canPlay }) => ({
  title, path, isHero: true, face: face ?? 'nessuna', mark: cover, facts, about: () => lines.filter(Boolean).map((line) => h('span', { class: 'hero-line' }, line)),
  offer: [canPlay, hasMenu],
  actions() {
    const more = moreButton(menu, 'Altro');
    more.id = 'altro';
    // Un menu comincia dalla voce segnata, ma «Condivisa con tutti» è un interruttore: chi preme subito Invio smetterebbe di condividere.
    more.addEventListener('click', () => /** @type {HTMLElement | null} */ (document.querySelector('.popup [role=menuitem]'))?.focus({ preventScroll: true }));
    return [...playButtons(canPlay, (shuffle) => void desk.play(source, shuffle)), hasMenu && more];
  },
});
