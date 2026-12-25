import { dialog } from '../dialogs.js';
import { h, swap } from '../dom.js';
import { choice, form } from '../forms.js';
import { bytes } from '../format.js';
import { cancelButton, consentField, note, passwordField } from './pieces.js';
import { diskWith, estimate, hasFiles, homeOf, knownAs, lossOf, nameOf, thingOf, whyNot } from './words.js';

// A che cosa può servire un disco, e la finestra in cui lo si sceglie: una sola, con tutto ciò che comporta. Se bisogna cancellarlo dice che cosa si perde, e chiede la password.

/** @typedef {import('./desk.js').Desk} Desk */
/** @typedef {import('./state.js').Disk} Disk */
/** Un modo di usare un disco. `erase`: prima si cancella tutto ciò che contiene; `isAdvised`: è quello che conviene. */
/** @typedef {{ use: 'archive' | 'backup' | 'look', label: string, about: string, erase: boolean, isAdvised: boolean }} Way */

const isBare = (/** @type {Disk} */ { contents }) => contents?.state === 'blank' || contents?.state === 'empty';
/** Certi dischi nuovi hanno già sopra i programmi di chi li fabbrica: sono quasi vuoti, ma non del tutto. */
const NEARLY = 0.01;
/** Su questo disco non c'è nulla, o quasi: la prima cosa che ci si chiede è come usarlo, non che cosa contiene. */
export const isUnused = (/** @type {Disk} */ disk) => {
  const { kind, size, contents } = disk;
  if (isBare(disk)) return true;
  return kind !== 'stick' && contents?.state === 'files' && !contents.mind && !contents.system && !contents.hidden && contents.used !== null && contents.used < size * NEARLY;
};

/** C'è già una copia di questo Mind: basta aggiornarla. */
export const hasOurCopy = (/** @type {Disk} */ { contents }) => contents?.mind?.what === 'copy' && contents.mind.ours;

/** I file di Mind stanno ancora sul disco del sistema, dove riempiono la scheda e la consumano. */
export const isAtHome = (/** @type {Pick<Desk, 'answer'>} */ { answer }) => (answer.available && diskWith(answer, answer.archive)?.uses.includes('system')) || false;

/** Mentre si copia in Mind da un disco i suoi file non si spostano, ma è solo per adesso: un disco che andrebbe bene per loro non si propone per altro. */
const isOnHold = (/** @type {Pick<Desk, 'answer'>} */ desk, /** @type {Disk} */ { can: { archive } }) => !archive.ok && archive.code === 'busy' && isAtHome(desk);

/**
 * I modi possibili, nell'ordine in cui si mostrano.
 * @param {Desk} desk
 * @param {Disk} disk
 * @param {{ erases?: boolean }} [options] `erases`: si è scelto di cancellarlo, anche dove si potrebbe usare com'è
 * @returns {Way[]}
 */
export function waysFor(desk, disk, { erases = false } = {}) {
  const { answer, room } = desk;
  const { archive, backup } = disk.can;
  if (!answer.available || (erases && !disk.can.erase.ok)) return [];
  const isStick = disk.kind === 'stick';
  const advised = archive.ok && !isStick && isAtHome(desk) ? 'archive' : backup.ok && !answer.backup && !isOnHold(desk, disk) ? 'backup' : null;
  /** @type {(Omit<Way, 'isAdvised'> | false)[]} */
  const ways = [
    archive.ok && {
      use: 'archive', label: 'Per i file di Mind', erase: erases || archive.erase,
      about: isStick ? 'Una chiavetta si consuma in fretta: per i file è meglio un SSD.'
        : `Li sposto qui ${homeOf(answer).from}, e da lì in poi ci arrivano anche quelli nuovi. ${erases || archive.erase ? `Lo spazio passa da ${bytes(room.total)} a ${bytes(disk.size)}.` : `Qui ci sono ${bytes(archive.room)} liberi.`}`,
    },
    backup.ok && {
      use: 'backup', label: 'Per la copia di sicurezza', erase: erases || backup.erase,
      about: `Ogni notte ci copio tutto ciò che c'è in Mind. Se si rompe il disco dei file, li riprendi da qui.`,
    },
    !erases && hasFiles(disk) && { use: 'look', label: 'Per prendere i file che contiene', erase: false, about: 'Li guardi e scegli quali copiare in Mind. Sul disco non cambia nulla.' },
  ];
  return ways.filter((way) => way !== false).map((way) => ({ ...way, isAdvised: way.use === advised }));
}

/** Ciò che ci si aspetta di poter scegliere, e perché con questo disco non si può. @returns {string[]} */
const barred = (/** @type {Disk} */ disk) =>
  /** @type {const} */ (['archive', 'backup']).flatMap((use) => {
    const way = disk.can[use];
    return way.ok ? [] : [whyNot(way, { disk, use })];
  });

/** Il pulsante dice che cosa succederà. */
function submitOf(/** @type {Disk} */ disk, /** @type {Way} */ { use, erase }) {
  const { the, end } = thingOf(disk);
  if (use === 'look') return 'Guarda che cosa c\'è';
  if (!erase) return use === 'archive' ? 'Sposta i file' : hasOurCopy(disk) ? 'Riprendi le copie' : `Usal${end} per le copie`;
  return `Cancella ${isBare(disk) ? the : 'tutto'} e ${use === 'archive' ? 'sposta i file' : `usal${end} per le copie`}`;
}

/** Che cosa succede spostando i file. */
function moving(/** @type {Desk} */ { answer }, /** @type {Disk} */ disk, /** @type {boolean} */ erase) {
  const [name, home] = [nameOf(disk), homeOf(answer)];
  const { bytes: size } = answer.held;
  return [
    !erase && hasFiles(disk) && `Ciò che c'è già ${name.on} resta com'è.`,
    size ? `Sono ${bytes(size)}: ci vuole ${estimate(size)}, e quasi fino alla fine puoi usare Mind.` : 'Non c\'è ancora nessun file: ci vuole qualche minuto.',
    'Alla fine Mind si spegne e si riaccende da solo: per qualche minuto gli iPhone non si collegano e questa pagina non risponde.',
    size > 0 && `I file restano anche ${home.on}, finché non li elimini tu.`,
    `Da lì in poi ${name.the} deve restare sempre collegat${name.end}: senza, Mind si ferma finché non l${name.end} ricolleghi.`,
  ];
}

/** Che cosa succede usandolo per le copie. */
function copying(/** @type {Desk} */ { answer }, /** @type {Disk} */ disk, /** @type {boolean} */ erase) {
  const thing = thingOf(disk);
  const isOurs = !erase && hasOurCopy(disk);
  const before = answer.available && answer.backup ? knownAs(answer, answer.backup) : null;
  return [
    before && `Prende il posto ${before.of}: la copia che c'è lì resta, ma non si aggiorna più.`,
    !erase && (isOurs ? 'Aggiorno la copia che c\'è già: aggiungo ciò che manca e tolgo ciò che in Mind non c\'è più.' : 'Aggiungo una cartella “copia-mind”: ciò che c\'è già resta com\'è.'),
    `${isOurs ? 'Comincio' : 'La prima copia comincia'} subito. Poi si fa da sola ogni notte, se ${thing.the} è collegat${thing.end}.`,
    `La copia contiene i file di tutti, anche quelli privati, e chi prende ${thing.the} li può leggere. Tienil${thing.end} in un posto sicuro.`,
  ];
}

/** Che cosa si perde, e che cosa succede dopo. @param {Desk} desk @param {Disk} disk @param {Way} way @param {boolean} isErasing che si cancella tutto lo dice già il titolo */
function effects(desk, disk, { use, erase }, isErasing) {
  if (use === 'look') return [];
  const { end } = thingOf(disk);
  const { answer } = desk;
  const others = answer.available ? answer.disks.filter((other) => other.id !== disk.id && !other.uses.length).length : 0;
  const then = [
    erase && `Dopo, Windows e Mac non l${end} leggono più: se l${end} colleghi a uno di loro e ti propone di formattarl${end} o inizializzarl${end}, rispondi di no.`,
    ...(use === 'archive' ? moving(desk, disk, erase) : copying(desk, disk, erase)),
  ];
  return [
    erase && [!isErasing && h('p', {}, `Per usarl${end} devo prima cancellarl${end}.`), note(isBare(disk) ? 'info' : 'warn', lossOf(disk).map((line) => h('p', {}, line)),
      others > 0 && h('p', {}, `Hai dubbi che sia quest${end}? Annulla e scollegal${end}: la scheda che sparisce è la sua.`))],
    h('ul', { class: 'bullets' }, then.map((line) => line && h('li', {}, line))),
  ];
}

/**
 * Chiede come usare un disco, e comincia.
 * @param {Desk} desk
 * @param {Disk} disk
 * @param {{ title: string, legend?: string, ways: Way[], isErasing?: boolean }} options
 *   con `legend` si sceglie tra i modi, e di quelli che mancano si dice perché; senza, il modo è già scelto. `isErasing`: si è partiti per cancellarlo
 */
async function askUse(desk, disk, { title, legend, ways, isErasing = false }) {
  // Restano gli stessi cambiando scelta: ciò che si è scritto non va riscritto.
  const password = passwordField();
  const consent = consentField(disk.contents?.mind ? 'Ho un\'altra copia di questi file, o non mi servono più' : 'So che cosa c\'è e non mi serve più');
  const first = ways.find((way) => way.isAdvised) ?? ways[0];
  if (!first) return;
  const done = await dialog(title, (close) => {
    const about = h('div', { class: 'group', 'aria-live': 'polite' });
    const place = h('div');
    const draw = (/** @type {Way} */ way) => {
      const { use, erase } = way;
      const isRisky = erase && !isBare(disk);
      const asks = erase || use === 'backup';
      const element = form({
        fields: [...(isRisky ? [consent] : []), ...(asks ? [password] : [])], submit: submitOf(disk, way), danger: erase, class: 'group', actions: [cancelButton(close)],
        send: async () => {
          if (use === 'look') return close('look');
          await desk.send('post', `/admin/disks/${disk.id}/use`, { as: use, mark: disk.mark, erase, ...(erase && disk.contents?.mind ? { lose_mind_data: true } : {}), ...(asks ? { password: password.value } : {}) }, { disk, use });
          close('used');
        },
      }, isRisky && consent.element, asks && password.element);
      swap(about, effects(desk, disk, way, isErasing));
      swap(place, element);
    };
    draw(first);
    if (!legend) return [about, place];
    const pick = choice({
      name: 'use', legend, value: first.use, options: ways.map((way) => ({ value: way.use, label: way.isAdvised && !isErasing ? `${way.label} (consigliato)` : way.label, about: way.about })),
      onpick: (use) => draw(ways.find((way) => way.use === use) ?? first),
    });
    // Aprendo la finestra si leggono le scelte: la password viene dopo.
    pick.input.find((/** @type {HTMLInputElement} */ input) => input.checked)?.setAttribute('autofocus', '');
    return [pick.element, barred(disk).map((line) => h('p', { class: 'hint' }, line)), about, place];
  }, { class: 'disk-use' });
  if (done === 'look') desk.page.go(`#/dischi/${disk.id}`);
  // Che cosa sta succedendo si legge in cima.
  if (done === 'used') desk.page.top();
}

/** Da un disco nuovo, o quasi vuoto. */
export const askHow = (/** @type {Desk} */ desk, /** @type {Disk} */ disk) => askUse(desk, disk, { title: `Come vuoi usare ${nameOf(disk).the}?`, legend: `Usal${thingOf(disk).end}`, ways: waysFor(desk, disk) });

/** Cancellare ciò che contiene, per poi usarlo. */
export const askErase = (/** @type {Desk} */ desk, /** @type {Disk} */ disk) =>
  askUse(desk, disk, { title: `Cancellare tutto ${nameOf(disk).on}?`, legend: `Poi usal${thingOf(disk).end}`, ways: waysFor(desk, disk, { erases: true }), isErasing: true });

/** I file di Mind su questo disco. */
export const askMove = (/** @type {Desk} */ desk, /** @type {Disk} */ disk) =>
  askUse(desk, disk, { title: `Spostare i file di Mind ${nameOf(disk).on}?`, ways: waysFor(desk, disk).filter((way) => way.use === 'archive') });

/** Le copie su questo disco. */
export const askBackup = (/** @type {Desk} */ desk, /** @type {Disk} */ disk) =>
  askUse(desk, disk, {
    title: hasOurCopy(disk) ? `Riprendere le copie ${nameOf(disk).on}?` : `Usare ${nameOf(disk).the} per la copia di sicurezza?`,
    ways: waysFor(desk, disk).filter((way) => way.use === 'backup'),
  });

/**
 * Il disco collegato che conviene per un uso, se ce n'è uno su cui non si perde nulla: per i file di Mind dev'essere più grande di quello di adesso, a meno che quello si stia rompendo, e mai una chiavetta.
 * Una chiavetta con dei file, o il disco di un altro computer, di solito si è collegata solo per prendere qualcosa: non si propone. Un disco che ha già una copia di questo Mind invece è il primo.
 * Finché i file stanno sul disco del sistema, quello che conviene per loro non si propone anche per le copie: ne servono due.
 * @param {Pick<Desk, 'answer' | 'room'>} desk
 * @param {'archive' | 'backup'} use
 * @returns {Disk | null}
 */
export function bestFor(desk, use) {
  const { answer, room } = desk;
  if (!answer.available) return null;
  const taken = use === 'backup' && isAtHome(desk) ? bestFor(desk, 'archive') : null;
  const fits = answer.disks.filter((disk) => {
    const way = disk.can[use];
    if (!way.ok || disk.uses.length || disk === taken || (way.erase && !isBare(disk))) return false;
    if (use === 'backup' && hasOurCopy(disk)) return true;
    if (disk.contents?.mind || disk.contents?.system || (use === 'backup' && isOnHold(desk, disk))) return false;
    return use === 'backup' ? disk.kind !== 'stick' || isBare(disk) : disk.kind !== 'stick' && (answer.read_only || way.room > room.total);
  });
  return fits.sort((a, b) => Number(hasOurCopy(b)) - Number(hasOurCopy(a)) || Number(a.kind === 'stick') - Number(b.kind === 'stick') || b.size - a.size)[0] ?? null;
}
