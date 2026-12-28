import { h } from './dom.js';
import { preferences } from './keep.js';
import { section } from './parts.js';

// Il tema della pagina: i colori e lo sfondo. Come nell'app vale per l'apparecchio, chiunque ci entri: qui, per questo browser.

/** `mind` è la pagina di sempre: chiara o scura come il computer. @type {[id: string, name: string][]} */
const THEMES = [['mind', 'Mind'], ['wach0ss', 'Wach0ss'], ['aurora', 'Aurora'], ['galassia', 'Galassia'], ['bosco', 'Bosco'], ['tramonto', 'Tramonto']];

const chosen = () => {
  const id = /** @type {string} */ (preferences('pagina').get('theme', 'mind'));
  return THEMES.some(([known]) => known === id) ? id : 'mind';
};

/** Mette in uso il tema scelto: prima che si veda qualcosa, quando lo si cambia, e quando lo cambia un'altra scheda. */
export function wear() {
  const { dataset } = document.documentElement;
  if (chosen() === 'mind') delete dataset.theme;
  else dataset.theme = chosen();
}
addEventListener('storage', wear);

export const themes = () => section('Aspetto', 'Vale per questo browser. L\'app sull\'iPhone ha i suoi.', h('fieldset', { class: 'themes' }, h('legend', { class: 'hidden-text' }, 'Tema'),
  ...THEMES.map(([id, name]) => h('label', { class: 'theme' },
    h('input', { type: 'radio', name: 'theme', id: `c-theme-${id}`, value: id, checked: id === chosen(), onchange: () => { preferences('pagina').set('theme', id); wear(); } }),
    h('span', { class: 'theme-picture', 'data-theme': id }), name))));
