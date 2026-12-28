import { h } from '../dom.js';
import { shortCode } from '../format.js';
import { link, section } from '../parts.js';

// "Collegamento" e "Informazioni": con quale server si parla, che cosa sa di chi lo usa, che cosa fare quando qualcosa non va.

/** @typedef {import('../parts.js').Context} Context */
/** @typedef {import('../dom.js').Child} Child */

/** L'indirizzo da dare a chi apre Mind da un altro computer: quello che funziona anche da fuori, se c'è. */
export const addressOf = (/** @type {Context['server']} */ { addresses: { remote, local } }) => remote ?? local[0] ?? location.origin;

export function connection(/** @type {Context} */ { me, server }) {
  const { local, remote } = server.addresses;
  const addresses = [...new Set([...local, ...(remote ? [remote] : [])])];
  return section('Collegamento', 'Con quale server parli, e dove risponde.',
    h('dl', { class: 'facts' },
      h('dt', {}, 'Server'), h('dd', { class: 'line' }, server.name), h('dt', {}, 'Versione'), h('dd', {}, server.version),
      h('dt', {}, 'Indirizzi'), h('dd', {}, addresses.map((address) => h('span', { class: 'line' }, address, address === location.origin && [' ', h('span', { class: 'tag' }, 'In uso')])))),
    !remote && h('p', { class: 'hint' }, 'Da un\'altra rete questo server non è raggiungibile. ', ...(me.role === 'admin' ? ['Puoi attivare l\'accesso da fuori in ', link('#/impostazioni', 'Impostazioni'), '.'] : ['Chi lo gestisce può attivare l\'accesso da fuori.'])),
    // Senza un certificato non c'è un codice da confrontare.
    server.fingerprint && h('div', {}, h('h3', {}, 'Codice di sicurezza'), h('strong', { class: 'code' }, shortCode(server.fingerprint)),
      h('p', { class: 'hint' }, 'Identifica proprio questo server. Chi si collega scrivendo l\'indirizzo lo confronta con quello che vede sul suo telefono.')));
}

const more = (/** @type {string} */ title, /** @type {Child[]} */ ...children) => h('details', { class: 'more' }, h('summary', {}, title), ...children);
const part = (/** @type {string} */ title, /** @type {string[]} */ ...lines) => h('div', {}, h('h3', {}, title), lines.map((line) => h('p', {}, line)));
const answer = (/** @type {string} */ question, /** @type {Child[]} */ ...words) => [h('dt', {}, question), h('dd', {}, ...words)];

export const about = (/** @type {Context} */ { me, server }) => section('Informazioni', null,
  more('Privacy',
    h('p', {}, 'Mind non raccoglie i tuoi dati. Questa pagina parla solo con il tuo server: chi sviluppa Mind non riceve nulla, né file, né appuntamenti, né spese, né musica, né nomi, né statistiche.'),
    part('Dove stanno i tuoi contenuti', `Su ${server.name}, che è tuo o di chi ti ha invitato. Chi lo gestisce decide i permessi e per quanto tempo si conservano le cose.`,
      'Chi amministra il server può aprire tutti i file, anche quelli delle classi personali. Gli appuntamenti e le spese private degli altri, invece, non li vede.'),
    part('Che cosa riceve il server', 'Il tuo nome, ciò che carichi e, per la sicurezza, dispositivo, data e indirizzo IP degli accessi. Non manda niente ad altri servizi.',
      'Chi lo amministra legge anche un registro di ciò che succede: accessi, file, appuntamenti, spese, segnalazioni. Delle cose private non dice il nome.'),
    part('Che cosa resta in questo browser', 'L\'accesso, finché chiudi la scheda, oppure finché esci se hai scelto “Resta collegato su questo computer”. Come ti piace guardare le cose: elenco o griglia, volume. E la coda di ascolto, cifrata: finito l\'accesso non si può più leggere.',
      'I tuoi file no: sul computer restano solo quelli che scarichi.'),
    part('Se elimini l\'account', 'Ciò che è privato sparisce subito dal server; per ciò che hai condiviso scegli tu se lasciarlo o eliminarlo.',
      'Il server fa una copia del suo database, senza i file, ogni notte e prima di ogni aggiornamento, e la tiene circa due settimane: fino ad allora lì ci sono ancora nomi, appuntamenti e spese. Nel registro delle attività il tuo nome resta al massimo 400 giorni. Le copie fatte da chi gestisce il server possono durare di più.')),
  more('Assistenza', h('dl', { class: 'answers' },
    answer('Il server non è raggiungibile', 'Questo computer dev\'essere nella stessa rete del server: da fuori serve un accesso esterno, che imposta chi lo gestisce. Controlla anche che il server sia acceso.'),
    server.fingerprint && answer('Il browser dice che la connessione non è privata', 'È perché il certificato l\'ha fatto il tuo server, e il browser non lo conosce: la connessione è cifrata lo stesso. Per essere sicuro che a rispondere sia proprio lui guarda il certificato nel browser: ',
      'la sua impronta SHA-256 comincia con ', h('strong', {}, shortCode(server.fingerprint)), '.'),
    answer('Ho dimenticato la password', 'Chiedi un nuovo invito a chi gestisce il server: aprendolo scegli una password nuova e ritrovi tutto com\'era. Se lo gestisci tu, nel terminale del server scrivi ', h('code', {}, `nass invito ${me.username}`), '.'),
    me.role === 'admin'
      ? answer('C\'è qualcosa che non dovrebbe esserci', 'Amministri tu questo server: puoi eliminare ciò che è condiviso e, in ', link('#/utenti', 'Utenti'), ', togliere l\'accesso a chi l\'ha messo. Le altre persone, nel menu di ciò che non è loro, trovano “Segnala a chi amministra”: le segnalazioni le leggi in ',
        link('#/attivita?tipo=report', 'Attività'), '.')
      : answer('Ho trovato qualcosa che non dovrebbe esserci', 'Nel menu di un file o di una playlist, o in fondo a un appuntamento o a una spesa, scegli “Segnala a chi amministra”. Chi gestisce il server lo legge e può eliminare ciò che hai segnalato, o togliere l\'accesso a chi l\'ha messo.'))),
  more('Licenze',
    h('p', {}, 'Questa pagina non contiene componenti di altre aziende. Il programma del server è scritto per Node.js, software libero con licenza MIT, e non contiene altre librerie.'),
    h('p', {}, 'Per anteprime e conversioni il server usa, se sono installati, FFmpeg, libvips, libheif e Poppler: programmi separati, con licenze LGPL o GPL.')));
