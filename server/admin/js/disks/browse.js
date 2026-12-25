import { ApiError, api } from '../api.js';
import { once, toastError } from '../dialogs.js';
import { h, swap } from '../dom.js';
import { splitName } from '../files/words.js';
import { briefly, bytes, counted, deadline } from '../format.js';
import { icon } from '../icons.js';
import { empty, failure, link, skeleton } from '../parts.js';
import { DISK_ICONS } from './cards.js';
import { amountOf, askImport, hasImported, importStrip } from './import.js';
import { diskWith, thingOf, whyNot } from './words.js';

// Che cosa contiene un disco: si entra nelle cartelle, e si sceglie che cosa copiare in Mind. Sul disco non cambia nulla.
// L'indirizzo è #/dischi/<disco>/<parte>/<cartelle…>: tornare indietro nel browser vuol dire tornare alla cartella di prima.

/** @typedef {import('./desk.js').Desk} Desk */
/** @typedef {import('./state.js').Disk} Disk */
/** @typedef {import('./state.js').Folder} Folder */
/** @typedef {Folder['entries'][number]} Entry */

/** Aprire un disco vecchio può richiedere più di quanto si aspetta una risposta: si richiede, e intanto lui si è aperto. */
const TRIES = 5;

/** Che tipo di file è, dal nome: serve solo a scegliere l'icona. @type {[icon: string, endings: string][]} */
const KINDS = [
  ['image', 'jpg jpeg png gif heic heif webp tif tiff bmp svg avif dng cr2 cr3 nef arw raf orf rw2'], ['video', 'mov mp4 m4v avi mkv webm mts m2ts mpg mpeg 3gp wmv'],
  ['audio', 'mp3 m4a aac wav flac ogg opus aif aiff wma alac'], ['document', 'pdf doc docx xls xlsx ppt pptx odt ods odp pages numbers key txt rtf md csv epub'], ['archive', 'zip rar 7z gz tar bz2 xz dmg iso'],
];
const iconOf = (/** @type {Entry} */ { name, kind }) => (kind === 'folder' ? 'files' : KINDS.find(([, endings]) => endings.split(' ').includes(name.slice(name.lastIndexOf('.') + 1).toLowerCase()))?.[0] ?? 'other');

/** @param {string} id @param {number | null} [part] a partire da 1 @param {string[]} [path] */
const addressOf = (id, part = null, path = []) => `#/dischi/${[id, ...(part === null ? [] : [String(part), ...path])].map(encodeURIComponent).join('/')}`;

/**
 * @param {Desk} desk
 * @param {string[]} params ciò che segue `#/dischi/` nell'indirizzo
 */
export function diskPage(desk, params) {
  const { page } = desk;
  const [id, number = '', ...path] = params;
  const gone = new AbortController();
  page.signal.addEventListener('abort', () => gone.abort(), { once: true, signal: gone.signal });
  const strip = importStrip(desk);
  const place = h('div', {}, skeleton(6));
  page.body.replaceChildren(strip.element, place);
  /** Il disco, com'era l'ultima volta che c'era: se lo si ricollega cambia numero, ma resta lui. @type {Disk | null} */
  let disk = null;
  /** Ciò che si sta mostrando, per non ridisegnarlo per niente. */
  let shown = '';

  /** @param {boolean} isHere il disco è collegato: altrimenti non se ne può fare nulla */
  function heading(isHere) {
    if (!disk) return page.heading('Dischi', { path: [], mark: null, about: null, actions: [] });
    const parts = disk.parts.filter((part) => part.readable);
    const one = parts.length === 1;
    const own = disk;
    const { end, the, on: thing } = thingOf(own);
    const isLeaving = desk.leaving.has(own.id);
    const trail = [...(number && !one ? [[addressOf(id, Number(number)), partName(own, Number(number))]] : []), ...path.map((name, i) => [addressOf(id, Number(number), path.slice(0, i + 1)), name])];
    /** @type {[string, string][]} */
    const steps = [['#/dischi', 'Dischi'], ...(trail.length ? [/** @type {[string, string]} */ ([addressOf(id), own.title]), .../** @type {[string, string][]} */ (trail.slice(0, -1))] : [])];
    page.heading(trail.at(-1)?.[1] ?? own.title, {
      path: steps, mark: h('span', { class: 'disk-icon' }, icon(trail.length ? 'files' : DISK_ICONS[own.kind])),
      about: isLeaving ? h('span', { role: 'status' }, `L${end} sto scollegando: non staccarl${end} ancora.`) : isHere ? `Qui puoi guardare e copiare: ${thing} non cambia nulla.` : null,
      // Finita una copia, il pulsante per scollegarlo sta già accanto a com'è andata.
      actions: [isHere && own.can.eject.ok && !isLeaving && !hasImported(desk, own.id) && h('button', { type: 'button', onclick: () => void desk.eject(own) }, `Scollega ${the}`)],
    });
  }

  /** Che cosa mostrare: dipende da ciò che c'è adesso, e può cambiare mentre si guarda. */
  function update() {
    const { answer } = desk;
    if (!answer) return;
    strip.update();
    // Che ora si può staccare lo dice la pagina con tutti i dischi.
    if (desk.parted?.id === id) return page.go('#/dischi', { replace: true });
    const now = diskWith(answer, id);
    const again = !now && disk && answer.available ? answer.disks.find(({ key }) => key === disk?.key) : null;
    if (again) return page.go(addressOf(again.id, number ? Number(number) : null, path), { replace: true });
    const readable = now?.parts.filter((part) => part.readable) ?? [];
    const at = readable.length === 1 && !number ? 1 : Number(number);
    const part = readable[at - 1];
    const look = now?.can.look;
    const state = JSON.stringify([now?.id, now?.can.eject.ok, now && hasImported(desk, now.id), look, part?.id, readable.length, now && desk.leaving.has(now.id), answer.available]);
    if (state === shown) return;
    const isNew = !shown || JSON.parse(shown)[4] !== part?.id || JSON.stringify(JSON.parse(shown)[3]) !== JSON.stringify(look);
    shown = state;
    disk = now ?? disk;
    heading(now !== null);
    if (!isNew && now) return;
    if (!now) {
      const why = !answer.available ? 'Adesso i dischi da qui non si vedono.' : disk ? `${disk.title} non è più collegat${thingOf(disk).end}.` : 'Questo disco non è collegato.';
      return swap(place, empty(why, link('#/dischi', 'Torna ai dischi')));
    }
    if (look && !look.ok) return swap(place, look.code === 'unseen' ? skeleton(4) : empty(whyNot(look, { disk: now }), link('#/dischi', 'Torna ai dischi')));
    if (part) return void swap(place, folder(now, part.id, at));
    if (!number && readable.length > 1) return swap(place, partsOf(now));
    swap(place, empty('Questa cartella non c\'è più.', link(addressOf(id), `Torna ${thingOf(now).to}`)));
  }

  /** Un disco diviso in più parti: ognuna si apre come una cartella. */
  const partsOf = (/** @type {Disk} */ own) => h('ul', { class: 'disk-entries' }, own.parts.filter((part) => part.readable).map((part, i) =>
    h('li', { class: 'disk-entry' }, h('span', { class: 'entry-icon', 'aria-hidden': true }, icon('files')), h('a', { class: 'disk-name', href: addressOf(own.id, i + 1) }, partName(own, i + 1)),
      h('span', { class: 'number' }, part.used === null ? bytes(part.size) : `${bytes(part.used)} occupati`))));

  /** L'elenco di una cartella, con ciò che si è scelto. @param {Disk} own @param {string} part @param {number} at */
  function folder(own, part, at) {
    /** @type {Entry[]} */
    let entries = [];
    /** @type {Set<string>} */
    const chosen = new Set();
    /** @type {Omit<Folder, 'entries'>} */
    let rest = { next: null, skipped: 0, hidden: 0, mind: false };
    /** L'ultima voce toccata: con Maiuscole si sceglie tutto ciò che sta in mezzo. */
    let last = -1;
    const element = h('div', { 'aria-busy': true }, skeleton(6));
    const all = h('input', { type: 'checkbox', id: 'disco-tutto', onchange: () => choose(entries.map(({ name }) => name), all.checked) });
    const words = h('span', { 'aria-live': 'polite' });
    const copy = h('button', { type: 'button', class: 'primary', onclick: () => void send() });
    const list = h('ul', { class: 'disk-entries' });
    const more = h('div', { class: 'actions' });
    /** @type {Map<string, HTMLInputElement>} */
    const boxes = new Map();

    function choose(/** @type {string[]} */ names, /** @type {boolean} */ on) {
      for (const name of names) {
        const box = boxes.get(name);
        if (on) chosen.add(name);
        else chosen.delete(name);
        if (box) box.checked = on;
      }
      tell();
    }
    function tell() {
      const picked = entries.filter(({ name }) => chosen.has(name));
      const files = picked.filter(({ kind }) => kind === 'file');
      const folders = picked.length - files.length;
      const [allFolders, allFiles] = [entries.filter(({ kind }) => kind === 'folder').length, entries.filter(({ kind }) => kind === 'file').length];
      all.checked = picked.length > 0 && picked.length === entries.length;
      all.indeterminate = picked.length > 0 && picked.length < entries.length;
      // Una cartella grande si legge a pezzi: scegliere tutto vale anche per ciò che non si vede ancora.
      const isMore = all.checked && rest.next !== null;
      // Quanto pesa una cartella non si sa finché non la si apre.
      words.textContent = isMore ? `Tutto: ${amountOf(allFolders, allFiles)}, e altri` : picked.length ? `${amountOf(folders, files.length)} ${picked.length === 1 ? (folders ? 'scelta' : 'scelto') : files.length ? 'scelti' : 'scelte'}${folders ? '' : `, ${bytes(files.reduce((sum, { size }) => sum + size, 0))}`}`
        : `${amountOf(allFolders, allFiles)}${rest.next === null ? '' : ', e altri'}`;
      copy.textContent = picked.length && !isMore ? 'Copia in Mind…' : 'Copia tutto in Mind…';
    }
    async function send() {
      const picked = entries.filter(({ name }) => chosen.has(name));
      const files = picked.filter(({ kind }) => kind === 'file').length;
      const isAll = !picked.length || picked.length === entries.length;
      const isCounted = picked.length > 0 && !(isAll && rest.next !== null);
      const done = await askImport(desk, own, { part, path, names: isAll ? null : picked.map(({ name }) => name), words: isCounted ? amountOf(picked.length - files, files) : path.length ? `“${path.at(-1)}”` : 'tutto' });
      if (done) choose([...chosen], false);
    }

    function row(/** @type {Entry} */ entry, /** @type {number} */ index) {
      const { name, kind, size, modified_at: at_ } = entry;
      const isFolder = kind === 'folder';
      const box = h('input', {
        type: 'checkbox', 'aria-label': isFolder ? `Scegli ${name}` : null, checked: chosen.has(name),
        onclick: (/** @type {MouseEvent} */ event) => {
          const [from, to] = event.shiftKey && last >= 0 ? [Math.min(last, index), Math.max(last, index)] : [index, index];
          last = index;
          choose(entries.slice(from, to + 1).map((one) => one.name), box.checked);
        },
      });
      boxes.set(name, box);
      const [start, end] = splitName(name);
      const text = [h('span', { class: 'entry-start' }, start), end && h('span', { class: 'entry-end' }, end)];
      const facts = [h('span', { class: 'disk-date' }, h('span', { title: deadline(at_) }, briefly(at_))), h('span', { class: 'disk-size' }, isFolder ? '' : bytes(size))];
      const mark = h('span', { class: 'entry-icon', 'aria-hidden': true }, icon(iconOf(entry)));
      // Un file si sceglie toccandolo ovunque; una cartella si apre, e si sceglie dalla sua casella.
      return h('li', {}, isFolder
        ? h('div', { class: 'disk-entry' }, h('label', { class: 'disk-check' }, box), mark, h('a', { class: 'disk-name entry-name', title: name, href: addressOf(own.id, at, [...path, name]) }, text), facts)
        : h('label', { class: 'disk-entry' }, h('span', { class: 'disk-check' }, box), mark, h('span', { class: 'disk-name entry-name', title: name }, text), facts));
    }

    /** Legge le voci da un certo punto. Se il disco è lento ad aprirsi si insiste. @returns {Promise<Folder>} */
    async function read(/** @type {number} */ from) {
      const query = new URLSearchParams([['part', part], ...path.map((name) => ['path', name]), ['from', String(from)]]);
      for (let tries = 1; ; tries++) {
        try {
          return await api.get(`/admin/disks/files?${query}`, gone.signal);
        } catch (error) {
          if (!(error instanceof ApiError) || error.code !== 'offline' || tries === TRIES || desk.awaySince) throw error;
        }
      }
    }
    async function load() {
      try {
        const { entries: found, ...about } = await read(rest.next ?? 0);
        if (gone.signal.aborted) return;
        const first = !entries.length;
        if (!first && all.checked) for (const { name } of found) chosen.add(name);
        rest = about;
        const from = entries.length;
        entries = [...entries, ...found];
        list.append(...found.map((entry, i) => row(entry, from + i)));
        swap(more, rest.next !== null && h('button', { type: 'button', onclick: (/** @type {any} */ event) => void once(event.currentTarget, load) }, 'Mostra altri'));
        if (first) draw();
        tell();
      } catch (error) {
        if (gone.signal.aborted) return;
        element.setAttribute('aria-busy', 'false');
        const reason = error instanceof ApiError && error.code === 'disk_refused' ? /** @type {import('./state.js').Reason} */ (error.details) : null;
        // Ciò che si è già letto resta, con ciò che si è scelto: il pulsante per riprovare è ancora lì.
        if (entries.length && !reason) return toastError(error);
        swap(element, reason?.code === 'gone' ? empty('Questa cartella non c\'è più, o il disco è stato staccato.', link(addressOf(own.id), `Torna ${thingOf(own).to}`))
          : failure(reason ? new ApiError(409, 'disk_refused', whyNot(reason, { disk: own })) : error, retry));
        if (reason) void desk.load();
      }
    }
    function retry() {
      swap(element, skeleton(6));
      entries = [];
      list.replaceChildren();
      rest = { next: null, skipped: 0, hidden: 0, mind: false };
      void load();
    }
    function draw() {
      element.setAttribute('aria-busy', 'false');
      const notes = [
        rest.mind && 'Qui ci sono anche dei file di Mind. Da qui non si aprono: ci sono dentro i file privati di tutti.',
        rest.skipped > 0 && `${counted(rest.skipped, 'nome non si riesce', 'nomi non si riescono')} a leggere: quei file qui non si vedono.`,
        rest.hidden > 0 && (rest.hidden === 1 ? 'C\'è anche una cosa nascosta: qui non si vede, e non la copio.' : `Ci sono anche ${counted(rest.hidden, 'cosa nascosta', 'cose nascoste')}: qui non si vedono, e non le copio.`),
      ].filter((line) => typeof line === 'string').map((line) => h('p', { class: 'hint' }, line));
      if (!entries.length) return swap(element, !rest.mind && !rest.hidden && empty('Questa cartella è vuota.'), notes);
      swap(element, notes, h('div', { class: 'disk-bar' }, h('label', { class: 'disk-check' }, all, h('span', { class: 'hidden-text' }, 'Scegli tutto')), words, copy), list, more);
    }
    void load();
    return element;
  }

  // Finché non si sa di che disco si parla, un titolo ci vuole lo stesso.
  if (!desk.answer) heading(false);
  update();
  return { update, close: () => gone.abort() };
}

/** Come si chiama una parte di un disco diviso: con il nome che le hanno dato, o con il suo numero. */
function partName(/** @type {Disk} */ disk, /** @type {number} */ number) {
  const part = disk.parts.filter(({ readable }) => readable)[number - 1];
  return part?.label ?? `Parte ${number}`;
}
