import { both } from '../files/words.js';
import { bytes, counted, number, when } from '../format.js';
import { on } from '../people.js';

// Le parole dei dischi. Il server risponde con codici e numeri: qui diventano frasi per chi non sa che cosa sia un file system. Solo testo, niente schermate.

/** @typedef {import('./state.js').Disk} Disk */
/** @typedef {import('./state.js').Known} Known */
/** @typedef {import('./state.js').Contents} Contents */
/** @typedef {import('./state.js').MindData} MindData */
/** @typedef {import('./state.js').Reason} Reason */
/** @typedef {import('./state.js').Answer} Answer */
/** Come si nomina una cosa dentro una frase: "la scheda SD", "sulla scheda SD". `The` comincia la frase; `end` accorda ciò che segue: "collegato", "collegata". */
/** @typedef {{ end: 'o' | 'a', noun: string, the: string, The: string, on: string, from: string, of: string, to: string }} Word */

/** La guida, dove c'è ciò che da qui non si può fare. */
export const guide = (/** @type {'rimettere-una-copia' | 'spostare-i-file-su-un-altro-disco' | 'con-docker'} */ chapter) => `https://github.com/giovanni247000/wach0ss-mind/blob/main/docs/INSTALLAZIONE.md#${chapter}`;

// ---------------------------------------------------------------- Nomi

/** @param {'o' | 'a'} end @param {string} noun @returns {Word} */
const common = (end, noun) => (end === 'o'
  ? { end, noun, the: `il ${noun}`, The: `Il ${noun}`, on: `sul ${noun}`, from: `dal ${noun}`, of: `del ${noun}`, to: `al ${noun}` }
  : { end, noun, the: `la ${noun}`, The: `La ${noun}`, on: `sulla ${noun}`, from: `dalla ${noun}`, of: `della ${noun}`, to: `alla ${noun}` });
/** @param {'o' | 'a'} end @param {string} name @returns {Word} */
const proper = (end, name) => ({ end, noun: name, the: name, The: name, on: `su ${name}`, from: `da ${name}`, of: `di ${name}`, to: `a ${name}` });

/** @type {Record<Disk['kind'], [end: 'o' | 'a', noun: string]>} */
const THINGS = { disk: ['o', 'disco'], stick: ['a', 'chiavetta'], card: ['a', 'scheda'], memory: ['a', 'memoria'], internal: ['o', 'disco'] };
/** Che cos'è, in una parola: "la chiavetta". */
export const thingOf = (/** @type {Known} */ { kind }) => common(...THINGS[kind]);
/** Che cosa provare prima di dare la colpa al disco: una chiavetta il cavo non ce l'ha. */
export const swapOf = (/** @type {Known} */ { kind }) => (kind === 'stick' ? 'Cambia porta USB' : 'Cambia cavo');

/** Come chiamare un disco: con il suo nome, o con ciò che è se non ne ha uno. */
export function nameOf(/** @type {Known} */ disk) {
  const [end] = THINGS[disk.kind];
  // La fine del numero di serie, "(…T14F2A)", non va a capo dopo i puntini.
  if (disk.name !== null) return proper(end, disk.title.replace('(…', '(…\u2060'));
  // Di un disco scelto dal terminale, e poi staccato, non si sa nulla.
  return disk.size ? common(end, disk.title[0].toLowerCase() + disk.title.slice(1)) : common('o', 'disco');
}

/** Il disco del sistema non si chiama per nome: è quello che sta nel computer. */
export const placeOf = (/** @type {Disk} */ disk) =>
  !disk.uses.includes('system') ? nameOf(disk) : disk.kind === 'card' ? common('a', 'scheda SD') : disk.kind === 'memory' ? common('a', 'memoria interna') : common('o', 'disco del sistema');

/** @returns {Disk | null} */
export const diskWith = (/** @type {Answer} */ answer, /** @type {string | null | undefined} */ id) => (answer.available && answer.disks.find((disk) => disk.id === id)) || null;
/** @type {Word} */
const FOLDER = { end: 'a', noun: 'cartella delle copie', the: 'la cartella delle copie', The: 'La cartella delle copie', on: 'nella cartella delle copie', from: 'dalla cartella delle copie', of: 'della cartella delle copie', to: 'alla cartella delle copie' };
/** Un disco di cui ci si ricorda: se è collegato, e ci sta anche il sistema, si chiama come quello. Le copie possono anche andare in una cartella della rete. */
export function knownAs(/** @type {Answer} */ answer, /** @type {Known & { disk: string | null, elsewhere?: boolean }} */ known) {
  if (known.elsewhere) return FOLDER;
  const disk = diskWith(answer, known.disk);
  return disk ? placeOf(disk) : nameOf(known);
}
/** Di un disco staccato ce n'è uno uguale che è ancora collegato: va detto, o si penserebbe a quello. @returns {string | null} */
export function doubleOf(/** @type {Answer} */ answer, /** @type {Known} */ known) {
  const { end } = thingOf(known);
  return answer.available && answer.disks.some(({ name, about }) => name === known.name && about === known.about) ? `Non è quell${end} collegat${end} adesso: ne hai due uguali.` : null;
}
/** Dove stanno i file di Mind. */
export function homeOf(/** @type {Answer} */ answer) {
  const disk = answer.available && diskWith(answer, answer.archive);
  return disk ? placeOf(disk) : common('o', 'disco dei file');
}
/** Il computer su cui gira Mind. Se il sistema sta su una scheda SD è quasi certamente un Raspberry. */
export const hostOf = (/** @type {Answer} */ answer) => (answer.available && answer.disks.some((disk) => disk.kind === 'card' && disk.uses.includes('system')) ? 'Raspberry' : 'computer');

// ---------------------------------------------------------------- Quantità, tempi, date

/** "7,2 di 12 GB": l'unità si dice una volta sola, se è la stessa. */
export function progress(/** @type {number} */ done, /** @type {number} */ total) {
  const [some, all] = [bytes(Math.min(done, total)), bytes(total)];
  const unit = all.slice(all.indexOf(' '));
  return `${some.endsWith(unit) ? some.slice(0, -unit.length) : some} di ${all}`;
}
/** "servono 48 GB e ne ha 12". @param {number} needed @param {number} room @param {string} [where] lo spazio non è quello di un disco: "in Mind ne restano 12" */
export function lacking(needed, room, where) {
  const [much, little] = [bytes(needed), bytes(Math.max(0, room))];
  const unit = much.slice(much.indexOf(' '));
  const isSame = little.endsWith(unit);
  const have = where !== undefined ? `${where}${isSame ? 'ne ' : ''}restano` : isSame ? 'ne ha' : 'ha posto per';
  return `servono ${much} e ${have} ${isSame ? little.slice(0, -unit.length) : little}`;
}

/** Quanto manca, da quanti secondi mancano: senza una precisione che non c'è. */
export function remaining(/** @type {number | null} */ seconds) {
  if (seconds === null) return 'Calcolo quanto ci vuole.';
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  if (minutes === 1) return 'Resta circa un minuto.';
  if (minutes < 55) return `Restano circa ${minutes > 20 ? Math.round(minutes / 5) * 5 : minutes} minuti.`;
  const halves = Math.round(minutes / 30);
  const [hours, rest] = halves > 10 ? [Math.round(minutes / 60), 0] : [Math.floor(halves / 2), halves % 2];
  return `${hours === 1 ? 'Resta circa un\'ora' : `Restano circa ${hours} ore`}${rest ? ' e mezza' : ''}.`;
}
/** Quanto ci vorrà a spostare dei file, prima di cominciare: a 10 MB al secondo, che ogni disco regge. */
export function estimate(/** @type {number} */ size) {
  const minutes = size / 10e6 / 60;
  return minutes < 5 ? 'qualche minuto' : minutes < 30 ? 'meno di mezz\'ora' : minutes < 75 ? 'circa un\'ora' : minutes < 8 * 60 ? 'qualche ora' : 'molte ore, forse una giornata';
}

/** "del 12 dicembre", "di ieri alle 4:36". */
export const ofDate = (/** @type {number} */ at) => {
  const date = when(at);
  return /^\d/.test(date) ? `${/^(8|11)\b/.test(date) ? 'dell\'' : 'del '}${date}` : `di ${date}`;
};

/** Quanti nomi si leggono di un elenco: gli altri si contano. */
const NAMES = 5;
/** Alcuni file di cui il server dà i primi nomi, già tra virgolette: "«IMG_2031.jpg», un file privato di Marco e altri 3". @param {{ count?: number, names?: string[], [detail: string]: any }} files */
export function someOf({ count = 0, names = [] }) {
  const shown = names.slice(0, NAMES);
  const rest = count - shown.length;
  return both([...shown, ...(rest > 0 ? [rest === 1 ? 'un altro' : shown.length ? `altri ${number(rest)}` : counted(rest, 'file', 'file')] : [])]);
}

// ---------------------------------------------------------------- Che cosa contiene un disco

const LONGEST = 40;
const short = (/** @type {string} */ name) => (name.length > LONGEST ? `${[...name].slice(0, LONGEST).join('')}…` : name);
/** "Documenti, Foto 2019, Film e altri 11 elementi". */
const listed = (/** @type {{ names: string[], more: number }} */ { names, more }) => both([...names.map(short), ...(more ? [more === 1 ? 'un altro elemento' : `altri ${number(more)} elementi`] : [])]);
const named = (/** @type {MindData} */ { server_name: name }) => (name ? `: “${name}”` : '');

/** @type {Record<NonNullable<Contents['system']>, { seen: string, lost: string }>} */
const SYSTEMS = {
  windows: { seen: 'C\'è anche Windows: forse è il disco di un computer.', lost: 'C\'è anche Windows: il computer da cui viene non si accenderà più.' },
  linux: { seen: 'C\'è anche Linux: forse è il disco di un computer.', lost: 'C\'è anche Linux: il computer da cui viene non si accenderà più.' },
  raspberry: { seen: 'C\'è il sistema di un Raspberry: forse viene da lì.', lost: 'C\'è il sistema di un Raspberry: quello da cui viene non si accenderà più.' },
  mac: { seen: 'C\'è anche macOS: forse è il disco di un Mac.', lost: 'C\'è anche macOS: il Mac da cui viene non si accenderà più.' },
};
/** @type {Record<NonNullable<Contents['why']>, (word: Word) => string>} */
const UNREADABLE = {
  encrypted: ({ end }) => `È cifrat${end}: senza la sua password non so che cosa contiene.`,
  mac: () => 'È nel formato dei Mac: da qui non si legge.',
  volume: () => 'Fa parte di un gruppo di dischi che lavorano insieme: da solo non si legge.',
  program: () => 'È nel formato di Windows, e sul server manca il programma che lo legge.',
  format: () => 'È in un formato che da qui non si può aprire.',
  broken: () => 'Dà errori: non riesco a leggere che cosa contiene.',
  unknown: () => 'Non riesco a leggere che cosa contiene.',
};

function mindIn(/** @type {MindData} */ mind) {
  const { what, ours, at, files } = mind;
  if (what === 'copy') return ours ? `Qui c'è già una copia di questo Mind${at ? `, ${ofDate(at)}` : ''}.`
    : `Qui c'è la copia di sicurezza di un altro Mind${named(mind)}${files ? `, ${number(files)} file` : ''}${at ? `, ${ofDate(at)}` : ''}.`;
  if (what === 'archive') return ours ? `Qui ci sono dei file di questo stesso Mind${at ? `, usati l'ultima volta ${on(when(at))}` : ''}.`
    : `Qui ci sono i file di un altro Mind${named(mind)}${at ? `, usato l'ultima volta ${on(when(at))}` : ''}.`;
  if (what === 'previous') return ours ? 'Qui ci sono dei file di Mind rimasti dopo uno spostamento: non si aggiornano più.' : `Qui ci sono dei file rimasti dopo lo spostamento di un altro Mind${named(mind)}.`;
  return 'Qui c\'è ciò che resta di uno spostamento non finito.';
}

/** Ciò che si vede aprendolo, oltre alla cartella con i dati di Mind. @param {Contents} contents @returns {{ names: string[], more: number }} */
function besides({ names, more, mind }) {
  const own = mind?.path[0];
  if (own === undefined) return { names, more };
  return names.includes(own) ? { names: names.filter((name) => name !== own), more } : { names, more: Math.max(0, more - 1) };
}
/** Contiene dei file che si possono guardare: quelli di Mind da qui non si aprono, perché lì dentro ci sono anche i file privati. */
export const hasFiles = (/** @type {Disk} */ { can, contents }) => can.look.ok && contents !== null && besides(contents).names.length > 0;

/** Che cosa contiene un disco, una frase per riga. @returns {string[]} */
export function contentsOf(/** @type {Disk} */ disk) {
  const { contents } = disk;
  const thing = thingOf(disk);
  if (!contents) return [];
  const { state, why, used, hidden, system, mind } = contents;
  if (state === 'blank') return [`Sembra nuov${thing.end}: non ci trovo nulla.`];
  if (state === 'empty') return [`È vuot${thing.end}: non c'è nessun file.`];
  if (state === 'unreadable') {
    const isMovable = why === 'broken' && !['internal', 'memory'].includes(disk.kind);
    return [UNREADABLE[why ?? 'unknown'](thing), ...(isMovable ? [`Staccal${thing.end} e riattaccal${thing.end}, meglio in un'altra porta USB.`] : [])];
  }
  const rest = besides(contents);
  return [
    mind && mindIn(mind),
    rest.names.length > 0 && `${mind ? 'C\'è anche dell\'altro' : used === null ? 'Contiene' : `${bytes(used)} occupati`}: ${listed(rest)}.`,
    system && SYSTEMS[system].seen,
    hidden && 'C\'è anche una parte che non riesco a leggere.',
  ].filter((line) => typeof line === 'string');
}

/** Che cosa si perde cancellandolo. @returns {string[]} */
export function lossOf(/** @type {Disk} */ disk) {
  const { contents } = disk;
  const thing = thingOf(disk);
  if (!contents) return [];
  const { state, used, hidden, system, mind } = contents;
  if (state === 'blank') return [`Sembra nuov${thing.end}: non ci trovo nulla. Un disco cifrato però può sembrare vuoto: se l${thing.end} hai già usat${thing.end} altrove, prima controllal${thing.end} lì.`];
  if (state === 'empty') return [`È vuot${thing.end}: non c'è nessun file.`];
  if (state === 'unreadable') return ['Non riesco a leggere che cosa contiene. Può essere cifrato, o venire da un Mac, anche con i backup di Time Machine: prima guardalo sul suo computer.'];
  const rest = besides(contents);
  return [
    mind && `Qui ci sono ${mind.what === 'copy' ? 'una copia di sicurezza' : 'i file'} di Mind${mind.server_name && ` “${mind.server_name}”`}. Se non ne hai un'altra copia, vanno persi per sempre.`,
    rest.names.length > 0 && (mind ? `Spariscono anche ${listed(rest)}.`
      : `Spariscono per sempre ${used === null ? 'tutti i file' : `${bytes(used)} di file`}: ${listed(rest)}. Se ti servono, prima copiali in Mind o su un altro computer.`),
    system && SYSTEMS[system].lost,
    hidden && 'C\'è anche una parte che non riesco a leggere: sparisce anche quella.',
  ].filter((line) => typeof line === 'string');
}

const HOW_MANY = ['', '', 'due', 'tre', 'quattro', 'cinque'];
/** Due dischi uguali si distinguono da ciò che contengono, o dal numero scritto sull'etichetta. */
export function twinLine(/** @type {Disk} */ disk, /** @type {Disk[]} */ disks) {
  const twins = disks.filter((other) => (other.name ?? other.about) === (disk.name ?? disk.about));
  if (twins.length < 2) return null;
  const { names = [], mind = null } = disk.contents ?? {};
  const many = `Hai ${HOW_MANY[twins.length] ?? number(twins.length)} ${disk.name ?? 'dischi uguali'}.`;
  if (names.length && !mind) return `${many} Questo è quello con ${both(names.slice(0, 2).map(short))}.`;
  return disk.serial ? `${many} Il numero di serie di questo finisce con ${disk.serial}: di solito è scritto sull'etichetta.` : many;
}

// ---------------------------------------------------------------- Perché no

/** @type {Record<string, string>} */
const FOR = { archive: 'Per i file di Mind', backup: 'Per la copia di sicurezza' };
/** @type {Record<string, string>} */
const WORKING = {
  job: 'Aspetta che finisca: faccio un lavoro alla volta.',
  copy: 'Sto facendo la copia di sicurezza: aspetta che finisca.',
  update: 'Mind si sta aggiornando: aspetta che finisca.',
  import: 'Sto ancora copiando: aspetta che finisca, o ferma la copia.',
};

/**
 * Perché un disco non si può usare così, o perché una richiesta è stata rifiutata.
 * @param {Reason} reason
 * @param {{ disk?: Disk | null, use?: 'archive' | 'backup' | null }} [about] di quale disco si parla, e a che cosa doveva servire
 */
export function whyNot(reason, { disk = null, use = null } = {}) {
  const { end, noun } = disk ? thingOf(disk) : common('o', 'disco');
  switch (reason.code) {
    case 'busy': return use === 'archive' && reason['by'] === 'import' ? 'Per spostare qui i file di Mind aspetta che finisca la copia in corso, o fermala.' : WORKING[reason['by']] ?? WORKING['job'];
    case 'system': return 'Qui ci sta il sistema: da qui non si tocca.';
    case 'archive_here': return 'Qui ci sono già i file di Mind. Se si rompe perdi anche la copia: per quella serve un altro disco.';
    case 'backup_here': return 'Qui c\'è già la copia di sicurezza. Se si rompe perdi tutto: per i file serve un altro disco.';
    case 'used': return `L${end} usa già un altro programma: da qui non si tocca.`;
    case 'read_only': return `È protett${end} da scrittura: ci si può solo guardare dentro. Se ha un piccolo interruttore sul fianco, spostalo e ricollegal${end}.`;
    case 'too_small': return `${FOR[use ?? 'backup']} ${lacking(reason['needed'], reason['room'])}.`;
    case 'format': return 'Nel suo formato da qui non si può usare: la guida spiega come fare dal terminale.';
    case 'nothing': return 'Qui non c\'è niente da aprire.';
    case 'folder': return 'La cartella con i file di Mind ha un nome che da qui non si può usare: la guida spiega come fare dal terminale.';
    case 'newer': return 'Questi file vengono da una versione più nuova di Mind: prima aggiorna questo, poi riprova.';
    case 'not_empty': return 'In questo Mind ci sono già dei file, degli appuntamenti, delle playlist o delle spese, e non si possono unire a quelli di un altro.';
    case 'previous': return 'Prima di spostare ancora i file elimina quelli di prima, o togli il loro avviso: è qui sotto, in “I file di Mind”.';
    case 'unseen': return 'Non ho ancora finito di guardare che cosa contiene. Riprova tra qualche secondo.';
    case 'replug': return `Per cancellarl${end}, staccal${end} e riattaccal${end}: così ho la certezza che è proprio quest${end}.`;
    case 'internal': return 'Sta dentro il computer: da qui non si cancella, e non si stacca.';
    case 'twin': return 'Ce n\'è un altro che non si distingue da questo. Scollega quello che non vuoi usare, e riprova.';
    case 'unknown_system': return 'Non capisco su quale disco sta il sistema, e finché è così non cancello nulla: la guida spiega come fare dal terminale.';
    case 'missing_program': return `Sul server manca un programma. Scrivi lì “sudo apt install ${reason['package']}”, poi riprova.`;
    case 'old_linux': return `Il Linux di questo computer è troppo vecchio perché io possa cancellare un disco con la certezza che è proprio quest${end}: serve la versione 5.15 o una più nuova. Aggiorna il sistema e riprova, oppure preparal${end} dal terminale: la guida spiega come.`;
    case 'mind_data': return 'Qui ci sono dei file di Mind che prima non si vedevano. Chiudi e controlla l\'elenco.';
    case 'changed': return 'Il disco è stato staccato o cambiato mentre questa finestra era aperta. Chiudila e controlla l\'elenco.';
    case 'desktop': return `È apert${end} sulla scrivania del computer su cui gira Mind: chiudil${end} lì, e riprova.`;
    case 'in_use': return `L${end} sta usando un altro programma: aspetta che finisca, e riprova.`;
    case 'gone': return disk ? 'Non c\'è più: il disco è stato staccato, o è cambiato.' : 'Intanto è cambiato qualcosa: guarda di nuovo la pagina.';
    case 'unreadable': return `Dà errori mentre l${end} leggo. Prova un'altra porta USB, o un altro cavo.`;
    case 'dirty': return `Windows non ha chiuso bene quest${end} ${noun}, e finché è così non ci posso scrivere. Collegal${end} a un PC, espellil${end} da lì e riportal${end} qui.`;
    case 'unplugged': return `Si è scollegat${end}. Ricollegal${end} e riprova.`;
    default: return 'Non ci sono riuscito. Riprova; se succede ancora, il motivo è nel registro del server: sudo journalctl -u nass-dischi';
  }
}
