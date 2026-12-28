import { bytes, counted, number } from '../format.js';
import { diskWith, homeOf, hostOf, lacking, nameOf, placeOf, progress, remaining, someOf, swapOf, whyNot } from './words.js';

// Che cosa si dice di un lavoro sui dischi: a che punto è, com'è finito, perché non è riuscito. Solo parole: come si mostrano lo sanno job.js e notices.js.

/** @typedef {import('./state.js').Storage} Storage */
/** @typedef {import('./state.js').Job} Job */
/** @typedef {import('./state.js').Reason} Reason */
/** @typedef {import('./words.js').Word} Word */
/** `lines`: ciò che cambia, e che conta di più; `notes`: il resto. @typedef {{ title: string, lines: string[], notes: string[] }} Told */

/** Il disco su cui si lavora, e quello dove stanno i file di Mind. `isFixed`: non si può staccare, perché ci sta anche il sistema. @returns {{ disk: Word, home: Word, host: string, isFixed: boolean }} */
function placesIn(/** @type {Storage} */ answer, /** @type {Job} */ { disk }) {
  const known = diskWith(answer, disk.id);
  return { disk: known ? placeOf(known) : nameOf(disk), home: homeOf(answer), host: hostOf(answer), isFixed: known?.uses.includes('system') ?? false };
}

const NO_BACKUP = 'Ora manca la copia di sicurezza: serve un secondo disco.';
export const start = (/** @type {string} */ text) => text[0].toUpperCase() + text.slice(1);

// ---------------------------------------------------------------- Mentre si lavora

/** @type {Record<Job['kind'], (disk: Word) => string>} */
const DOING = {
  archive: (disk) => `Sposto i file ${disk.on}`,
  adopt: (disk) => `Passo ai file che stanno ${disk.on}`,
  backup: (disk) => `Preparo ${disk.the} per la copia di sicurezza`,
  cleanup: () => 'Elimino i file di prima',
  discard: (disk) => `Tolgo ${disk.from} ciò che avevo copiato`,
};

/** A che punto è, in una frase. @param {Job} job @param {Word} disk @param {boolean} isCopying si sta facendo la copia di sicurezza: si comincia dopo */
function pointOf({ kind, step, done, total, left }, disk, isCopying) {
  const far = total ? `${progress(done, total)}. ${remaining(left)}` : remaining(left);
  switch (step) {
    case 'wait': return isCopying ? 'Aspetto che finisca la copia di sicurezza. Poi comincio da solo.' : 'Comincio tra un momento.';
    case 'erase': return `Preparo ${disk.the}. Ci vuole circa un minuto.`;
    case 'connect': return kind === 'adopt' ? 'Controllo che ci sia tutto. Ci vuole circa un minuto.' : `Preparo ${disk.the}. Ci vuole circa un minuto.`;
    case 'check': return `Controllo che sia arrivato tutto: ${total ? far : far.toLowerCase()}`;
    case 'switch': return 'Accendo Mind con i file nuovi.';
    default: return far;
  }
}

/** @param {boolean} isLate Mind è spento da più tempo del previsto @returns {Told} */
function passing(/** @type {Storage} */ answer, /** @type {Job} */ job, isLate) {
  const { disk, home, host } = placesIn(answer, job);
  const safe = job.kind === 'archive' ? `i file sono al sicuro ${home.on}` : 'i file sono al sicuro';
  return {
    title: job.kind === 'archive' ? `Passo ai file ${disk.on}` : DOING[job.kind](disk),
    lines: [isLate ? `Ci sta mettendo più del previsto. Aspetta ancora: ${safe}. Se tra mezz'ora non è tornato, stacca e riattacca la corrente del ${host}.`
      : 'Mind si spegne e si riaccende da solo: ci vuole qualche minuto. Questa pagina si aggiorna appena torna.'],
    notes: [`Non spegnere il ${host} e non staccare il disco.`],
  };
}

// ---------------------------------------------------------------- Com'è finito

/** @param {number | null} free quanto spazio c'è dove stanno i file @returns {Told} */
function finished(/** @type {Storage} */ answer, /** @type {Job} */ job, free) {
  const { disk } = placesIn(answer, job);
  const { backup, copy, last_backup_at: last } = answer;
  const missing = backup || last !== null ? [] : [NO_BACKUP];
  if (job.kind === 'archive') {
    return { title: `Fatto: i file di Mind ora stanno ${disk.on}`, lines: [`${free === null ? '' : `Restano ${bytes(free)} liberi. `}Gli iPhone si ricollegano da soli. Lascia ${disk.the} sempre collegat${disk.end}.`], notes: missing };
  }
  if (job.kind === 'adopt') return { title: `Fatto: Mind ora usa i file che stanno ${disk.on}`, lines: [`Lascia ${disk.the} sempre collegat${disk.end}: senza, Mind si ferma finché non l${disk.end} ricolleghi.`], notes: missing };
  if (job.kind === 'backup') {
    const isFirst = copy?.state === 'running' && last === null;
    return { title: isFirst ? `${disk.The} è pront${disk.end}, e la prima copia è cominciata` : `Le copie di sicurezza ora si fanno ${disk.on}`, lines: [`${isFirst ? 'Poi si fa da sola' : 'Si fanno da sole'} ogni notte, verso le quattro e mezza.`], notes: [] };
  }
  return { title: job.total ? `Liberati ${bytes(job.total)} ${disk.on}` : 'I file di prima non ci sono più', lines: [], notes: [] };
}

/** @type {Record<Job['kind'], (disk: Word) => string>} */
const FAILED = {
  archive: () => 'Lo spostamento non è riuscito',
  adopt: () => 'Il passaggio non è riuscito',
  backup: (disk) => `Non sono riuscito a preparare ${disk.the}`,
  cleanup: () => 'Non sono riuscito a eliminare i file di prima',
  discard: (disk) => `Non sono riuscito a togliere ${disk.from} ciò che avevo copiato`,
};

/** @typedef {ReturnType<typeof placesIn>} Places */

/** Perché i file di prima sono rimasti dov'erano. Qui i dischi che servono sono due: quello da cui si eliminano, e quello dove dev'esserci già tutto. @returns {string | null} */
function leftBecause(/** @type {Reason} */ reason, /** @type {Places} */ { disk, home, host, isFixed }) {
  switch (reason.code) {
    case 'unplugged': return 'Uno dei due dischi non risponde: quello dei file di prima, o quello di adesso. Controlla che siano collegati, e riprova.';
    case 'disk_errors': case 'unreadable': return 'Uno dei due dischi dà errori: quello dei file di prima, o quello di adesso. Riprova; se succede ancora, uno dei due si sta rompendo.';
    case 'read_only': return `${start(disk.on)} non si può più scrivere, e nemmeno eliminare. ${isFixed ? `Riavvia il ${host}` : `Staccal${disk.end}, riattaccal${disk.end}`} e riprova. Se succede ancora, si sta rompendo.`;
    case 'unreadable_files': return `${start(home.on)} ${reason['count'] === 1 ? 'un file non si legge' : `${number(reason['count'])} file non si leggono`} più: ${someOf(reason)}. Tra i file di prima può esserci quello buono, quindi non li elimino.`;
    default: return null;
  }
}

/** Perché un lavoro non è riuscito. */
function causeOf(/** @type {Job} */ { kind, disk: known, can_retry }, /** @type {Reason} */ reason, /** @type {Places} */ places) {
  const { disk, home, host } = places;
  const again = kind === 'archive' && can_retry ? ': riparto da dove ero arrivato' : '';
  const left = kind === 'cleanup' ? leftBecause(reason, places) : null;
  if (left) return left;
  switch (reason.code) {
    case 'unplugged': return reason['from'] ? `Non trovo più i file da copiare: il loro disco non risponde. Controlla che sia collegato, e riprova${again}.`
      // Non era ancora pronto: di solito nessuno l'ha toccato, ed è lui che non regge minuti di scrittura.
      : !can_retry ? `${disk.The} ha perso il contatto mentre l${disk.end} preparavo. Collegal${disk.end} direttamente al ${host}, senza prolunghe e in un'altra porta USB, e riprova. Se succede ancora, usa un altro disco: questo non regge.`
      : `${disk.The} si è scollegat${disk.end} a metà. Ricollegal${disk.end}, meglio in un'altra porta USB, e riprova${again}.`;
    case 'no_space': return `${start(disk.on)} non c'è abbastanza spazio${reason['needed'] ? `: ${lacking(reason['needed'], reason['room'])}` : ''}.`;
    case 'disk_errors': case 'unreadable':
      if (kind === 'adopt') return `${disk.The} dà errori mentre l${disk.end} leggo. ${swapOf(known)} e riprova. Se succede ancora, si sta rompendo.`;
      return reason['from'] ? `${home.The} dà errori mentre leggo i file da spostare. Riprova${again}. Se succede ancora si sta rompendo: con una copia di sicurezza si riprende tutto su un disco nuovo, e la guida spiega come.`
        : `${disk.The} dà errori mentre ci scrivo. ${swapOf(known)} e riprova. Se succede ancora, usa un altro disco.`;
    case 'damaged': return `Ciò che c'è ${disk.on} è rovinato, e il controllo non riesce a ripararlo da solo: la guida spiega come provarci dal terminale.${
      kind === 'adopt' ? '' : ` Se invece non ti serve più premi “Lascia perdere”, e nel menu ${disk.of} scegli “Cancella tutto e usal${disk.end} per Mind…”.`}`;
    case 'read_only': return `${start(disk.on)} non si può più scrivere. Staccal${disk.end}, riattaccal${disk.end} e riprova. Se succede ancora, usa un altro disco.`;
    case 'fake': return reason['real'] ? `${disk.The} dice di poter contenere ${bytes(reason['claimed'])}, ma ne contiene davvero ${bytes(reason['real'])}: il resto andrebbe perso. Usa un altro disco.`
      : `${disk.The} non conserva ciò che ci scrivo: l'ho riletto, e non c'era più. Di solito vuol dire che è rott${disk.end} o fint${disk.end}: usa un altro disco.`;
    case 'unreadable_files': return `${counted(reason['count'], 'file', 'file')} ${home.on} non si ${reason['count'] === 1 ? 'legge' : 'leggono'} più: ${someOf(reason)}.`;
    case 'not_starting': return kind === 'adopt' ? 'Con quei file Mind non ripartiva, quindi è tornato a quelli che usava prima.' : `Con i file ${disk.on} Mind non ripartiva, quindi sono tornato ${home.to}.`;
    case 'changed': return `Prima che cominciassi ${disk.the} è stat${disk.end} staccat${disk.end}, o il ${host} si è riacceso. Per non sbagliare disco mi sono fermato: chiudi questo avviso, e scegli di nuovo.`;
    case 'failed': return 'È successo qualcosa che non avevo previsto. Riprova; se succede ancora, il motivo è nel registro del server: sudo journalctl -u nass-dischi-lavoro';
    default: return whyNot(reason, { disk: /** @type {any} */ (known), use: kind === 'backup' ? 'backup' : 'archive' });
  }
}

/** @returns {Told} */
function failed(/** @type {Storage} */ answer, /** @type {Job} */ job, /** @type {Reason} */ reason) {
  const places = placesIn(answer, job);
  const { disk, home } = places;
  // Se a dare problemi è il disco dove stanno i file, che siano al sicuro non si può dire.
  const isHome = reason.code === 'unreadable_files' || Boolean(reason['from']);
  const safe = { archive: isHome ? `Non è cambiato nulla: Mind usa ancora i file ${home.on}.` : `I tuoi file sono al sicuro: Mind usa ancora quelli ${home.on}.`, adopt: 'Non è cambiato nulla: Mind usa ancora i file che usava prima.' }[/** @type {string} */ (job.kind)];
  if (reason.code === 'erase_interrupted') {
    return { title: `${disk.The} non è pront${disk.end}`, lines: [...(safe ? [safe] : []), 'Ciò che conteneva è già cancellato, ma poi il lavoro si è fermato. Chiudi questo avviso e sceglilo di nuovo: se succede ancora, il disco è probabilmente rotto.'], notes: [] };
  }
  // Finché il disco non è pronto non si riprende: lo si sceglie di nuovo, guardando che cosa contiene.
  const rest = job.kind === 'archive' && reason.code === 'unreadable_files' ? [`Gli altri li posso spostare lo stesso: questi restano ${home.on}.`]
    : !job.can_retry && !['changed', 'fake'].includes(reason.code) ? ['Per riprovare chiudi questo avviso, e scegli di nuovo il disco.'] : [];
  return { title: FAILED[job.kind](disk), lines: [...(safe ? [safe] : []), causeOf(job, reason, places)], notes: rest };
}

/** @returns {Told} */
function halted(/** @type {Storage} */ answer, /** @type {Job} */ job) {
  const { disk, home } = placesIn(answer, job);
  if (job.kind === 'archive' && job.can_retry) {
    return {
      title: 'Lo spostamento è fermo', lines: [`I file sono ancora ${home.on}, e Mind continua a usarli.`],
      notes: [`Puoi riprendere da dove ero arrivato, o lasciar perdere: in quel caso tolgo ${disk.from} ciò che avevo copiato.`],
    };
  }
  return { title: 'Mi sono fermato prima di cominciare', lines: ['Non è cambiato nulla.'], notes: [] };
}

/**
 * Tutto ciò che si dice di un lavoro.
 * @param {Storage} answer
 * @param {Job} job
 * @param {{ free?: number | null, isLate?: boolean }} [more] quanto spazio c'è dove stanno i file; se Mind è spento da più del previsto
 * @returns {Told}
 */
export function told(answer, job, { free = null, isLate = false } = {}) {
  if (job.state === 'done') return finished(answer, job, free);
  if (job.state === 'stopped') return halted(answer, job);
  if (job.state === 'failed') return failed(answer, job, job.reason ?? { code: 'failed' });
  if (job.state === 'switching') return passing(answer, job, isLate);
  const { disk, host, isFixed } = placesIn(answer, job);
  return {
    title: DOING[job.kind](disk), lines: [pointOf(job, disk, answer.copy?.state === 'running'), ...(job.resumed ? ['È mancata la corrente. Ho ripreso da dove ero arrivato.'] : [])],
    notes: [`Puoi usare Mind e chiudere questa pagina: il lavoro continua da solo. ${isFixed ? 'Non' : `Non staccare ${disk.the} e non`} spegnere il ${host}.`],
  };
}
