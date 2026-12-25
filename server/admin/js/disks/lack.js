import { h } from '../dom.js';
import { command } from '../parts.js';
import { guideLink, note } from './pieces.js';

// Perché da questo computer i dischi non si gestiscono, e che cosa si può fare. Lo spazio e la copia di sicurezza restano sotto: quelli valgono anche qui.

/** @param {import('./state.js').Lack} reason @param {() => void} retry @returns {HTMLElement} */
export function lackNotice(reason, retry) {
  const [title, ...content] = {
    docker: ['I dischi si gestiscono dal computer che ospita Mind',
      h('p', {}, 'Mind gira dentro Docker, e da lì non può vedere né toccare i dischi. Per spostare i file o fare le copie segui la guida, alla voce “Con Docker”.'), h('div', { class: 'actions' }, guideLink('con-docker'))],
    system: ['I dischi di questo Mind si gestiscono dal terminale', h('p', {}, 'La guida spiega come spostare i file su un altro disco, e come fare le copie di sicurezza.'), h('div', { class: 'actions' }, guideLink('spostare-i-file-su-un-altro-disco'))],
    off: ['La gestione dei dischi è spenta',
      h('p', {}, 'Mind funziona lo stesso, copie comprese. Per usare i dischi da qui scrivi sul server:'), command('sudo systemctl enable --now nass-dischi.socket'), h('p', {}, 'Poi ricarica questa pagina.')],
    broken: ['Non riesco a leggere i dischi',
      h('p', {}, 'I tuoi file non c\'entrano: Mind funziona. Riprova tra un minuto; se non cambia, spegni e riaccendi il computer su cui gira Mind.'), h('div', { class: 'actions' }, h('button', { type: 'button', onclick: retry }, 'Riprova'))],
  }[reason];
  return note(reason === 'broken' ? 'warn' : 'info', h('h2', {}, title), ...content);
}
