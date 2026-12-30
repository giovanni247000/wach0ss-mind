import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { File } from 'node:buffer';
import { test, type TestContext } from 'node:test';
import { cleanName } from '../src/core/names.ts';
import { Random } from './file-help.ts';
import { startNass, type Client, type Nass } from './help.ts';
import { noise, onDisk, sameBytes, stored } from './upload-help.ts';
import { page, pause, until } from './web-dom.ts';
import { expected, network, writes } from './web-real.ts';
import { carrying, fileOf, folderOf, hurry, LATE, load, lockedFolder, openDesk, unreadable, within, type Desk } from './web-uploads-desk.ts';

// I caricamenti senza ciò che si vede: i nomi, che cosa si prende da una cartella, i pezzi che partono, la coda, e tutto ciò che può andare storto. Il server è vero.

const MB = 2 ** 20;

// ---------------------------------------------------------------- Le regole, da sole

test('un nome si ripulisce come fa il server', async () => {
  const names = await load('names');
  const hard = ['  ..nascosto.txt. ', 'a/b\\c.pdf', 'e\u0301te\u0301.pdf', 'fattura\u202efdp.exe', '...', ' ', '', `${'👨‍👩‍👧‍👦'.repeat(40)}.jpeg`, `${'x'.repeat(250)}.pdf`, 'senza estensione', 'Bolletta 03.2024', '.gitignore', 'a.tar.gz', '\u0007.txt',
    '<img src=x onerror=alert(1)>.png', `${'e\u0301'.repeat(199)}.txt`, `${'x '.repeat(130)}.${'y'.repeat(17)}`];
  const random = new Random(11);
  const pieces = ['a', 'É', 'e\u0301', '🏝️', '.', ' ', '/', '\\', '\u202e', '\u0000', 'pdf', '..', 'lungo '.repeat(20)];
  for (let i = 0; i < 400; i++) hard.push(Array.from({ length: random.int(15) }, () => random.pick(pieces)).join(''));
  for (const name of hard) assert.equal(names.cleanName(name), cleanName(name), JSON.stringify(name));
});

test('l\'estensione riscritta non raddoppia, e un nome non toccato resta com\'è', async () => {
  const { fullName } = await load('uploads/names');
  const { splitName } = await load('names');
  for (const [text, name, wanted] of [
    ['b.pdf', 'a.pdf', 'b.pdf'], ['b.PDF', 'a.pdf', 'b.pdf'], ['b', 'a.pdf', 'b.pdf'], ['Bolletta 03.2024', 'a.pdf', 'Bolletta 03.2024.pdf'], [' .. ', 'a.pdf', ''], ['', 'a.pdf', ''], ['b', 'a', 'b'], ['a/b', 'a.txt', 'a-b.txt'],
    ['foto.jpg', 'foto.jpg.jpg', 'foto.jpg.jpg'], ['.pdf', 'a.pdf', 'pdf.pdf'],
  ]) assert.equal(fullName(text, splitName(name)), wanted, `${text} al posto di ${name}`);
});

test('nello stesso posto due nomi uguali si distinguono, maiuscole e accenti compresi', async () => {
  const { distinctNames } = await load('uploads/names');
  const { nameKey } = await load('names');
  const at = (place: string) => (name: string) => ({ name, place });
  assert.deepEqual(distinctNames(['a.pdf', 'A.PDF', 'a (2).pdf', 'a.pdf', 'b', 'b', 'e\u0301.txt', 'é.txt'].map(at(''))), ['a.pdf', 'A (2).PDF', 'a (2) (2).pdf', 'a (3).pdf', 'b', 'b (2)', 'e\u0301.txt', 'é (2).txt']);
  assert.deepEqual(distinctNames([at('mare')('a.pdf'), at('monti')('a.pdf'), at('mare')('a.pdf')]), ['a.pdf', 'a.pdf', 'a (2).pdf']);
  // Mille foto con lo stesso nome lunghissimo: tutte diverse, e nessuna più lunga di quanto il server accetti.
  const many = distinctNames(Array.from({ length: 1000 }, () => at('')(`${'x'.repeat(196)}.jpg`)));
  assert.equal(new Set(many.map(nameKey)).size, 1000);
  assert.ok(many.every((name: string) => name.length <= 200 && name.endsWith('.jpg')));
});

test('un\'immagine senza nome prende la data e l\'ora, e il tipo dice quale icona disegnare', async () => {
  const { stampedName, kindOf } = await load('uploads/names');
  assert.equal(stampedName('Immagine', LATE, 'png'), 'Immagine 31-01-2027 23.30.png');
  assert.deepEqual([kindOf('png', 'image/png'), kindOf('heic', ''), kindOf('mkv', ''), kindOf('M4A', ''), kindOf('pdf', ''), kindOf('', 'text/plain'), kindOf('zip', ''), kindOf('xyz', ''), kindOf('', '')],
    ['image', 'image', 'video', 'audio', 'document', 'document', 'archive', 'other', 'other']);
});

test('le classi già messe: tutta la lista, o niente; e se se ne può usare una sola non si propone', async (t) => {
  await inside(t);
  const { given } = await load('uploads/class-field');
  assert.deepEqual(given([['a'], ['b']], ['a', 'b']), ['a']);
  // Senza la personale, l'altra da sola farebbe vedere il file a tutti.
  assert.deepEqual(given([['personale', 'a']], ['a', 'b']), []);
  assert.deepEqual(given([[], ['via', 'a'], ['b', 'a']], ['a', 'b']), ['b', 'a']);
  assert.deepEqual(given([[], []], ['a']), []);
  assert.deepEqual(given([['via']], ['a']), []);
  assert.deepEqual(given([], []), []);
});

test('i pezzi si adattano alla rete', async (t) => {
  await inside(t);
  const { Pace } = await load('uploads/send');
  const pace = new Pace();
  assert.equal(pace.size, MB);
  for (let i = 0; i < 9; i++) pace.took(300);
  assert.equal(pace.size, 32 * MB);
  pace.took(2500);
  assert.equal(pace.size, 32 * MB);
  pace.took(4100);
  assert.equal(pace.size, 16 * MB);
  // Chi sta in mezzo ne vuole di più piccoli: da qui in poi non ci si riprova.
  assert.equal(pace.refuse(16 * MB), true);
  for (let i = 0; i < 9; i++) pace.took(10);
  assert.equal(pace.size, 8 * MB);
  for (let i = 0; i < 20; i++) pace.took(9000);
  assert.equal(pace.size, MB / 16);
  assert.equal(pace.refuse(MB / 16), false);
});

test('di una cartella: le sottocartelle fino in fondo, ciò che resta fuori e perché', async () => {
  const { contentsOf, rootsOf } = await load('uploads/incoming');
  const deep = (depth: number): any => folderOf(`livello ${depth}`, ...(depth < 42 ? [deep(depth + 1)] : [fileOf('in fondo.txt')]));
  const many = Array.from({ length: 250 }, (_, i) => fileOf(`foto ${i + 1}.jpg`));
  const roots = rootsOf(carrying(
    folderOf('Vacanze', fileOf('.DS_Store'), fileOf('elenco.txt'), fileOf('._elenco.txt'), folderOf('Mare', ...many), folderOf('Città è bella 🏝️', fileOf('Thumbs.db'), fileOf('duomo.jpg')), folderOf('.git', fileOf('config')), folderOf('Progetto.logicx', fileOf('a'))),
    folderOf('Vuota', fileOf('desktop.ini')), lockedFolder('Chiusa'), fileOf('solo.pdf'), fileOf('.bashrc'), fileOf('.DS_Store'), deep(1),
  ));
  assert.equal(roots.length, 7);
  // Finito l'evento il browser dimentica tutto: ciò che serve è già stato preso.
  await pause();
  let steps = 0;
  const { files, refused, hidden } = await contentsOf(roots, { signal: new AbortController().signal, onstep: () => steps++ });
  const paths = files.map(({ path, name }: { path: string[]; name: string }) => [...path, name].join('/'));
  assert.deepEqual(paths.slice(0, 5), ['solo.pdf', '.bashrc', 'Vacanze/elenco.txt', 'Vacanze/Città è bella 🏝️/duomo.jpg', 'Vacanze/Mare/foto 1.jpg']);
  assert.equal(paths.length, 254);
  assert.equal(paths.at(-1), 'Vacanze/Mare/foto 250.jpg');
  assert.deepEqual(refused, [
    { name: 'Progetto.logicx', reason: 'È una cartella: comprimila e scegli il file .zip.' }, { name: 'Vuota', reason: 'Non contiene file da caricare.' }, { name: 'Chiusa', reason: 'Non si riesce a leggere.' },
    { name: 'livello 41', reason: 'Al massimo 40 cartelle una dentro l\'altra.' },
  ]);
  assert.deepEqual(hidden, ['.DS_Store', '._elenco.txt', '.git', 'Thumbs.db', 'desktop.ini']);
  assert.ok(steps > 0);
  await assert.rejects(contentsOf([deep(1)], { signal: AbortSignal.abort(), onstep: () => {} }));
});

test('una cartella scelta con la finestra del computer arriva come tanti file con il percorso', async () => {
  const { contentsOf } = await load('uploads/incoming');
  const files = ['Vacanze/Mare/b.jpg', 'Vacanze/.git/config', 'Vacanze/a 10.txt', 'Vacanze/a 9.txt', 'Vacanze/Foto.photoslibrary/dentro/1.jpg', 'Vacanze/Foto.photoslibrary/2.jpg', 'Vacanze/.DS_Store'].map((path) => within(path));
  const contents = await contentsOf(files, { signal: new AbortController().signal, onstep: () => {} });
  assert.deepEqual(contents.files.map(({ path, name }: any) => [...path, name].join('/')), ['Vacanze/a 9.txt', 'Vacanze/a 10.txt', 'Vacanze/Mare/b.jpg']);
  assert.deepEqual(contents.refused.map(({ name }: any) => name), ['Foto.photoslibrary']);
  assert.deepEqual(new Set(contents.hidden), new Set(['.git', '.DS_Store']));
});

test('un\'immagine incollata prende un nome suo; una che si chiamava già così no', async () => {
  const { contentsOf } = await load('uploads/incoming');
  const now = Date.now();
  const contents = await contentsOf([fileOf('image.png', 'x', 'image/png', now), fileOf('image.png', 'x', 'image/png', LATE), fileOf('', 'x', 'image/jpeg', LATE)], { signal: new AbortController().signal, onstep: () => {} });
  const names = contents.files.map(({ name }: any) => name);
  assert.match(names[0], /^Immagine \d\d-\d\d-\d{4} \d\d\.\d\d\.png$/);
  assert.deepEqual(names.slice(1), ['image.png', 'Immagine 31-01-2027 23.30.jpg']);
});

test('ciò che non si legge si scopre prima di partire', async () => {
  const { tryReading } = await load('uploads/incoming');
  const said: string[] = [];
  const files = [fileOf('vuoto.txt', ''), unreadable('chiavetta.txt'), unreadable('Cartella', ''), ...Array.from({ length: 30 }, (_, i) => fileOf(`${i}.txt`))].map((file) => ({ file }));
  await tryReading(files, { signal: new AbortController().signal, onread: ({ file }: { file: File }, problem: string) => said.push(`${file.name}: ${problem}`) });
  assert.equal(said.length, 33);
  assert.deepEqual(said.filter((one) => !one.endsWith(': ')).sort(), ['Cartella: Non si riesce a leggere. Se è una cartella, trascinala sulla pagina.', 'chiavetta.txt: Non si riesce a leggere.']);
});

test('le cartelle da creare: ognuna una volta, prima quella che la contiene', async (t) => {
  await inside(t);
  const { placesOf, placeKey } = await load('uploads/places');
  assert.deepEqual(placesOf([['Vacanze', 'Mare', 'Giorno 1'], [], ['vacanze', 'Monti'], ['Vacanze'], ['Vacanze', 'MARE']]), [['Vacanze'], ['Vacanze', 'Mare'], ['vacanze', 'Monti'], ['Vacanze', 'Mare', 'Giorno 1']]);
  assert.equal(placeKey(['Cafe\u0301', 'a/b']), placeKey(['café', 'A-B']));
});

test('ciò che dicono la capsula e il riquadro', async (t) => {
  await inside(t);
  const { headline, pace } = await load('uploads/panel');
  const queue = (pending: number, failed: number, done: number, more = {}) => ({ pending: Array(pending).fill(0), failed: Array(failed).fill(0), jobs: Array(pending + failed + done).fill(0), ...more });
  for (const [mood, words, state] of [
    ['running', 'Carico 2 file', queue(2, 3, 1)], ['paused', 'In pausa, 1 file', queue(1, 0, 0, { isPaused: true, isAway: true })], ['away', 'In attesa del server, 3 file', queue(3, 0, 0, { isAway: true })],
    ['failed', 'Un file non caricato', queue(0, 1, 4)], ['failed', '2 file non caricati', queue(0, 2, 0)], ['done', 'Caricato', queue(0, 0, 1)], ['done', '12.000 file caricati', queue(0, 0, 12_000)], ['empty', 'Tutto caricato', queue(0, 0, 0)],
  ]) assert.deepEqual(headline(state), { mood, text: words });
  assert.deepEqual(pace({ sent: 34 * 10 ** 6, total: 2 * 10 ** 9 }, 0), ['34 MB di 2 GB']);
  assert.deepEqual(pace({ sent: 34 * 10 ** 6, total: 2 * 10 ** 9 }, 8.2 * 10 ** 6), ['34 MB di 2 GB', '8,2 MB/s · ancora 4 min']);
  assert.deepEqual(pace({ sent: 0, total: 10 ** 7 }, 10 ** 7), ['0 byte di 10 MB', '10 MB/s · meno di 1 min']);
  assert.deepEqual(pace({ sent: 1300, total: 26_900 }, 793.839), ['1,3 kB di 26,9 kB', '794 byte/s · meno di 1 min']);
  assert.deepEqual(pace({ sent: 10 ** 7, total: 10 ** 7 }, 10 ** 7), ['10 MB di 10 MB']);
});

// ---------------------------------------------------------------- Il motore

/** Marco, e una classe in cui può mettere file. */
async function studio(t: TestContext, options: Parameters<Nass['user']>[1] = {}): Promise<[Nass, Client, string]> {
  const nass = await startNass(t);
  const marco = nass.user('marco', options);
  return [nass, marco, nass.klass('files', 'Lavoro', { [marco.id]: 'vaoo' })];
}

/** Marco nella pagina: certi moduli non si caricano fuori da un browser. */
async function inside(t: TestContext): Promise<Desk> {
  const [nass, marco] = await studio(t);
  return openDesk(t, nass, marco);
}

/** La rete tra la pagina e il server. Ricorda i pezzi partiti, e quante richieste sono state in viaggio insieme. */
interface Wire {
  chunks: { from: number; size: number }[];
  most: number;
  /** Prima che una richiesta parta: può lanciare, o rispondere al posto del server. */
  before: ((method: string, path: string, options: any) => Response | void | Promise<Response | void>) | null;
  /** Quando il server ha già risposto, e la pagina non lo sa ancora: può lanciare. */
  after: ((method: string) => void) | null;
}
const down = (): never => {
  throw new TypeError('rete');
};

interface Engine extends Desk {
  nass: Nass;
  marco: Client;
  work: string;
  queue: any;
  wire: Wire;
  /** Mette in coda dei file, e rende i loro lavori. */
  add: (...files: (File | [File, object])[]) => any[];
  /** Aspetta che un lavoro arrivi a uno stato. */
  reach: (job: any, state: string) => Promise<unknown>;
}
/** La coda vera, con il registro vero, senza la parte che si vede. */
async function engine(t: TestContext, options: Parameters<Nass['user']>[1] = {}): Promise<Engine> {
  const [nass, marco, work] = await studio(t, options);
  const desk = await openDesk(t, nass, marco);
  const [{ Queue }, { openLedger }, { unique }] = await Promise.all([load('uploads/queue'), load('uploads/ledger'), load('api')]);
  const wire: Wire = { chunks: [], most: 0, before: null, after: null };
  let busy = 0;
  network.intercept = async (method, path, request) => {
    if (!path.startsWith('/uploads')) return undefined;
    const instead = await wire.before?.(method, path, request);
    if (instead) return instead;
    if (method === 'PATCH') wire.chunks.push({ from: Number((request.headers as any)['Upload-Offset']), size: (request.body as unknown as ArrayBuffer).byteLength });
    wire.most = Math.max(wire.most, ++busy);
    try {
      const response = await fetch(`${nass.base}/api/v1${path}`, request);
      wire.after?.(method);
      return response;
    } finally {
      busy--;
    }
  };
  const queue = new Queue(openLedger(desk.context), () => {});
  t.after(() => queue.close());
  return {
    ...desk, nass, marco, work, queue, wire,
    add(...files) {
      queue.add(files.map((one) => {
        const [file, more] = Array.isArray(one) ? one : [one, {}];
        return { ref: unique(), file, name: file.name, classIds: [work], folderId: null, replaces: null, id: null, isAsked: false, ...more };
      }));
      return queue.jobs.slice(-files.length);
    },
    reach: (job, state) => until(`${job.name} è ${state} (${job.state}: ${job.problem})`, () => job.state === state),
  };
}
const list = async (client: Client) => (await client.ok(200, 'GET', '/files?limit=200')).items;
const used = async (client: Client) => (await client.ok(200, 'GET', '/bootstrap')).me.used_bytes;

test('un file grande arriva a pezzi sempre più grandi, uno alla volta, ed è identico', async (t) => {
  const { nass, marco, work, wire, add, reach } = await engine(t);
  const bytes = noise(6 * MB + 123);
  const whole = () => assert.fail('il file è stato letto intero');
  const [job] = add(Object.assign(fileOf('Video.mov', bytes, 'video/quicktime'), { arrayBuffer: whole, stream: whole, text: whole }));
  await reach(job, 'done');
  assert.deepEqual(wire.chunks, [{ from: 0, size: MB }, { from: MB, size: 2 * MB }, { from: 3 * MB, size: 3 * MB + 123 }]);
  assert.equal(wire.most, 1);
  const [file] = await list(marco);
  assert.deepEqual([file.name, file.size, file.modified_at, file.class_ids, file.placed, file.folder_id], ['Video.mov', bytes.length, LATE, [work], true, null]);
  sameBytes(stored(nass, file.id), bytes);
  assert.deepEqual(writes().map(({ method }) => method), ['POST', 'PATCH', 'PATCH', 'PATCH']);
});

test('due file alla volta, anche quelli vuoti, e nessuno resta indietro', async (t) => {
  const { marco, wire, queue, add } = await engine(t);
  const jobs = add(...Array.from({ length: 30 }, (_, i) => fileOf(`${String(i).padStart(2, '0')}.txt`, i % 7 ? noise(20_000) : '')));
  assert.deepEqual([queue.pending.length, jobs.filter(({ state }) => state === 'running').length], [30, 2]);
  await until('tutti arrivati', () => jobs.every(({ state }) => state === 'done'));
  assert.equal(wire.most, 2);
  assert.equal((await list(marco)).length, 30);
  assert.deepEqual([queue.pending.length, queue.isAway, queue.progress.sent === queue.progress.total], [0, false, true]);
});

test('la rete cade a metà: si aspetta sempre di più, e si riprende da dove il server è arrivato', async (t) => {
  const { nass, marco, wire, queue, add, reach } = await engine(t);
  const bytes = noise(4 * MB);
  // Il secondo pezzo arriva, ma la risposta si perde.
  wire.after = (method) => void (wire.chunks.length === 2 && method === 'PATCH' && ((wire.before = down), down()));
  const [job] = add(fileOf('film.bin', bytes));
  await until('in attesa del server', () => queue.isAway);
  assert.deepEqual([job.state, job.sent, queue.pending.length, queue.isPaused], ['waiting', MB, 1, false]);
  writes();
  const waits = hurry(t, 500);
  queue.wake();
  await until('sette tentativi', () => waits.length >= 7);
  assert.deepEqual(waits.slice(0, 7), [4000, 8000, 16_000, 32_000, 60_000, 60_000, 60_000]);
  wire.before = wire.after = null;
  // Il server è tornato: non si aspetta il prossimo tentativo.
  queue.wake();
  await reach(job, 'done');
  assert.equal(queue.isAway, false);
  assert.ok(writes().every(({ method }) => method === 'PATCH'), 'il caricamento non si riapre');
  assert.deepEqual(wire.chunks.map(({ from }) => from).slice(0, 3), [0, MB, 3 * MB], 'ciò che era arrivato non si rimanda');
  sameBytes(stored(nass, (await list(marco))[0].id), bytes);
});

test('il server accetta una richiesta e poi tace: dopo un minuto la connessione è morta, e si riprende', async (t) => {
  const { nass, marco, wire, queue, add, reach } = await engine(t);
  const waits = hurry(t, 1000);
  // Tace mentre si apre il caricamento, e poi al secondo pezzo. Dopo un silenzio i tentativi non riescono, finché la prova non ha guardato.
  let [silent, isHeld] = ['POST', false];
  wire.before = (method, _, { signal }) => {
    if (isHeld) down();
    if (method !== silent || (method === 'PATCH' && !wire.chunks.length)) return undefined;
    isHeld = true;
    return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason)));
  };
  const bytes = noise(3 * MB);
  const [job] = add(fileOf('a.bin', bytes));
  await until('il silenzio all\'inizio', () => queue.isAway);
  assert.deepEqual([queue.pending.length, job.sent, waits[0]], [1, 0, 60_000]);
  [silent, isHeld] = ['PATCH', false];
  await until('il silenzio a metà', () => isHeld && queue.isAway);
  assert.deepEqual([queue.pending.length, wire.chunks], [1, [{ from: 0, size: job.sent }]]);
  wire.before = null;
  await reach(job, 'done');
  assert.equal(queue.isAway, false);
  const files = await list(marco);
  assert.equal(files.length, 1);
  sameBytes(stored(nass, files[0].id), bytes);
});

test('un server occupato dice quando riprovare', async (t) => {
  const { marco, wire, queue, add, reach } = await engine(t);
  const waits = hurry(t);
  let refusals = 0;
  expected.add('PATCH /uploads/… 503').add('PATCH /uploads/… 429').add('PATCH /uploads/… 502');
  const answers = [[503, JSON.stringify({ error: { code: 'not_ready', message: 'Sto preparando.', details: { retry_after: 7 } } })], [429, JSON.stringify({ error: { code: 'rate_limited', message: 'Troppe richieste.' } })], [502, '<h1>Bad gateway</h1>']] as const;
  wire.before = (method) => {
    const answer = method === 'PATCH' && answers[refusals++];
    return answer ? new Response(answer[1], { status: answer[0] }) : undefined;
  };
  const [job] = add(fileOf('a.txt'));
  await until('occupato', () => queue.isAway);
  await reach(job, 'done');
  // Le attese da un minuto sono quelle, per ogni apertura, oltre le quali si pensa che la connessione sia morta.
  assert.deepEqual(waits.filter((ms) => ms < 60_000), [7000, 4000, 8000, 4000]);
  assert.equal((await list(marco)).length, 1);
});

test('chi sta in mezzo non accetta pezzi grandi: si rimpiccioliscono, e non ci si riprova più', async (t) => {
  const { nass, marco, wire, add, reach } = await engine(t);
  expected.add('PATCH /uploads/… 413');
  const refused: number[] = [];
  wire.before = (method, _, { body }) => {
    if (method !== 'PATCH' || body.byteLength <= 1.5 * MB) return undefined;
    refused.push(body.byteLength);
    return new Response('<h1>Request Entity Too Large</h1>', { status: 413 });
  };
  const bytes = noise(9 * MB);
  const [job] = add(fileOf('a.bin', bytes));
  await reach(job, 'done');
  assert.deepEqual(refused, [2 * MB]);
  assert.ok(wire.chunks.every(({ size }) => size === MB));
  sameBytes(stored(nass, (await list(marco))[0].id), bytes);
});

test('il server ha dimenticato il caricamento: si ricomincia, e il file nasce una volta sola', async (t) => {
  const { nass, marco, wire, add, reach } = await engine(t);
  const bytes = noise(3 * MB);
  let isForgotten = false;
  wire.before = async (method, path, options) => {
    if (method !== 'PATCH' || isForgotten || options.headers['Upload-Offset'] === '0') return;
    isForgotten = true;
    await marco.ok(204, 'DELETE', path);
  };
  for (const status of [404, 410]) expected.add(`PATCH /uploads/… ${status}`);
  const [job] = add(fileOf('a.bin', bytes));
  await reach(job, 'done');
  assert.deepEqual(wire.chunks.map(({ from }) => from), [0, MB, 0, 2 * MB]);
  const files = await list(marco);
  assert.equal(files.length, 1);
  sameBytes(stored(nass, files[0].id), bytes);
  assert.deepEqual(onDisk(nass).parts, []);
});

test('la cartella di arrivo non c\'è più: il file finisce in «Da sistemare»', async (t) => {
  const { marco, wire, add, reach } = await engine(t);
  const folder = async (name: string) => (await marco.ok(201, 'POST', '/folders', { name })).id as string;
  const [before, during] = [await folder('Prima'), await folder('Durante')];
  await marco.ok(204, 'DELETE', `/folders/${before}`);
  expected.add('POST /uploads 404');
  const [first] = add([fileOf('prima.txt'), { folderId: before }]);
  await reach(first, 'done');
  wire.after = (method) => void (method === 'POST' && void marco.delete(`/folders/${during}`));
  const [second] = add([fileOf('durante.bin', noise(3 * MB)), { folderId: during }]);
  await reach(second, 'done');
  assert.deepEqual((await list(marco)).map(({ name, placed }: any) => [name, placed]).sort(), [['durante.bin', false], ['prima.txt', false]]);
});

test('lo spazio è finito: si legge perché, e quando torna si riprova', async (t) => {
  const { nass, marco, queue, add, reach } = await engine(t, { quota: 1000 });
  expected.add('POST /uploads 413');
  const [big, small] = add(fileOf('grande.bin', noise(5000)), fileOf('piccolo.txt'));
  await reach(big, 'failed');
  await reach(small, 'done');
  assert.deepEqual([big.problem, big.remedy, queue.failed.length], ['Non hai più abbastanza spazio per questo file.', 'retry', 1]);
  assert.equal(queue.progress.total, small.file.size, 'nell\'avanzamento chi non è riuscito non conta');
  nass.ctx.db.run('UPDATE users SET quota_bytes = NULL WHERE id = ?', marco.id);
  queue.retry([big]);
  await reach(big, 'done');
});

test('la classe viene tolta mentre si carica: ne servono altre, e nulla di ciò che era arrivato resta sul server', async (t) => {
  const { nass, marco, work, wire, queue, add, reach } = await engine(t);
  const other = nass.klass('files', 'Casa', { [marco.id]: 'vaoo' });
  expected.add('PATCH /uploads/… 403');
  wire.before = (_, __, { headers }) => void (headers['Upload-Offset'] === String(MB) && nass.grant(marco.id, work, 'v---'));
  const [job] = add(fileOf('a.bin', noise(2 * MB)));
  await reach(job, 'failed');
  assert.equal(job.remedy, 'classes');
  assert.ok(job.problem, 'il motivo è quello del server');
  queue.reclass([job], [other]);
  await until('arrivato con le classi nuove', () => queue.jobs.length === 1 && queue.jobs[0].state === 'done');
  assert.deepEqual((await list(marco)).map(({ class_ids: ids }: any) => ids), [[other]]);
  await until('nessun resto', () => !onDisk(nass).parts.length);
});

test('i permessi cambiano: chi non può più arrivare si ferma subito, gli altri no', async (t) => {
  const { nass, marco, work, queue, wire, add, reach } = await engine(t);
  const other = nass.klass('files', 'Casa', { [marco.id]: 'vaoo' });
  const hold = Promise.withResolvers<void>();
  wire.before = (method) => (method === 'PATCH' ? hold.promise : undefined);
  const [first, second, third] = add(fileOf('a.txt'), [fileOf('b.txt'), { classIds: [work, other] }], [fileOf('c.txt'), { classIds: [other] }]);
  await until('partiti', () => first.id && second.id);
  queue.recheck((ids: string[]) => (ids.includes(work) ? 'Non puoi più.' : ''));
  assert.deepEqual([first, second, third].map(({ state, remedy }) => `${state} ${remedy}`), ['failed classes', 'failed classes', 'waiting retry']);
  hold.resolve();
  await reach(third, 'done');
  assert.deepEqual([first.state, second.state, first.problem], ['failed', 'failed', 'Non puoi più.']);
  // Insieme si sistemano solo quelli che avevano le stesse classi.
  assert.deepEqual(queue.companions(first), [first]);
  assert.equal((await list(marco)).length, 1);
});

test('il file cambia sul computer mentre parte', async (t) => {
  const { add, reach } = await engine(t);
  const file = fileOf('a.bin', noise(3 * MB));
  const slice = file.slice.bind(file);
  Object.assign(file, { slice: (from: number, to: number) => (from ? { arrayBuffer: () => Promise.reject(new Error('NotReadableError')) } : slice(from, to)) });
  const [job] = add(file);
  await reach(job, 'failed');
  assert.deepEqual([job.problem, job.remedy], ['Il file sul computer è cambiato, o non c\'è più. Sceglilo di nuovo.', 'retry']);
});

test('pausa e ripresa: ciò che è arrivato resta, e aggiungere altri file la toglie', async (t) => {
  const { nass, marco, wire, queue, add, reach } = await engine(t);
  const bytes = noise(4 * MB);
  let hold = Promise.withResolvers<void>();
  wire.before = (_, __, { headers }) => (headers['Upload-Offset'] === String(MB) ? hold.promise : undefined);
  const [job, next] = add(fileOf('a.bin', bytes), fileOf('b.txt'));
  await until('il primo pezzo è arrivato', () => job.sent === MB);
  await reach(next, 'done');
  queue.pause([job]);
  assert.deepEqual([job.state, job.isHeld, queue.isPaused], ['waiting', true, true]);
  const third = add(fileOf('c.txt'))[0];
  assert.deepEqual([job.isHeld, queue.isPaused], [false, false]);
  await reach(third, 'done');
  queue.pause([job]);
  hold.resolve();
  await pause(50);
  assert.deepEqual([job.state, (await list(marco)).length], ['waiting', 2]);
  queue.resume([job]);
  await reach(job, 'done');
  sameBytes(stored(nass, (await list(marco)).find(({ name }: any) => name === 'a.bin').id), bytes);
});

test('rinunciare a metà cancella dal server ciò che era arrivato, e lo spazio torna', async (t) => {
  const { nass, marco, wire, queue, add } = await engine(t);
  const hold = Promise.withResolvers<void>();
  wire.before = (_, __, { headers }) => (headers['Upload-Offset'] === String(MB) ? hold.promise : undefined);
  const [job] = add(fileOf('a.bin', noise(4 * MB)));
  await until('il primo pezzo è arrivato', () => job.sent === MB);
  assert.equal(await used(marco), 4 * MB);
  const dropped = queue.drop([job]);
  assert.equal(queue.jobs.length, 0);
  hold.resolve();
  assert.deepEqual(await dropped, []);
  assert.deepEqual([await used(marco), onDisk(nass).parts, (await list(marco)).length], [0, [], 0]);
});

test('rinunciare mentre il server sta ancora aprendo il caricamento: si cancella lo stesso', async (t) => {
  const { nass, marco, wire, queue, add } = await engine(t);
  const hold = Promise.withResolvers<void>();
  wire.before = (method) => (method === 'POST' ? hold.promise : undefined);
  const dropped = queue.drop(add(fileOf('a.bin', noise(MB))));
  hold.resolve();
  await dropped;
  assert.deepEqual([await used(marco), onDisk(nass).parts], [0, []]);
  assert.deepEqual(writes().map(({ method }) => method), ['POST', 'DELETE']);
  // La risposta con l'identificativo si è persa: lo si richiede, e si cancella.
  let isLost = true;
  wire.before = null;
  wire.after = () => {
    if (isLost) isLost = !!down();
  };
  const [job] = add(fileOf('b.bin', noise(MB)));
  await until('in attesa', () => queue.isAway);
  assert.deepEqual([job.id, await used(marco)], [null, MB]);
  isLost = false;
  await queue.drop([job]);
  assert.equal(await used(marco), 0);
});

test('chi esce ferma tutto, e sul server non resta nulla a metà', async (t) => {
  const { nass, marco, wire, queue, add } = await engine(t);
  wire.before = (method, _, { signal }) => (method === 'PATCH' ? new Promise((__, reject) => signal.addEventListener('abort', () => reject(signal.reason))) : undefined);
  add(...Array.from({ length: 5 }, (_, i) => fileOf(`${i}.bin`, noise(MB))));
  await until('due aperti', () => queue.jobs.filter(({ id }: any) => id).length === 2);
  await queue.stop();
  assert.deepEqual([queue.jobs.length, await used(marco), onDisk(nass).parts, (await list(marco)).length], [0, 0, [], 0]);
  assert.equal(writes().filter(({ method }) => method === 'POST').length, 2, 'gli altri non sono mai partiti');
});

test('una nuova versione tiene nome e posto; se intanto il file è cambiato non si sovrascrive', async (t) => {
  const { nass, marco, work, add, reach } = await engine(t);
  const file = await marco.upload('Preventivo.pdf', 'prima', { class_ids: [work] });
  const [job] = add([fileOf('altro.pdf', 'dopo'), { replaces: { id: file.id, rev: file.rev } }]);
  await reach(job, 'done');
  const now = await marco.ok(200, 'GET', `/files/${file.id}`);
  assert.deepEqual([now.name, now.size, stored(nass, file.id).toString()], ['Preventivo.pdf', 4, 'dopo']);
  expected.add('POST /uploads 409');
  const [late] = add([fileOf('altro.pdf', 'tardi'), { replaces: { id: file.id, rev: file.rev } }]);
  await reach(late, 'failed');
  assert.deepEqual([late.problem, late.remedy], ['Nel frattempo il file è cambiato. Guarda la versione nuova prima di sostituirla.', 'none']);
  assert.equal(stored(nass, file.id).toString(), 'dopo');
});

test('una data impossibile non ferma un caricamento', async (t) => {
  const { marco, add, reach } = await engine(t);
  for (const [name, at] of [['futuro.txt', Date.UTC(9999, 0)], ['passato.txt', Date.UTC(1601, 0)], ['mezzo.txt', LATE + 0.5]] as const) await reach(add(fileOf(name, 'x', '', at))[0], 'done');
  assert.deepEqual((await list(marco)).map(({ name, modified_at: at }: any) => [name, at]).sort(), [['futuro.txt', Date.UTC(2200, 0)], ['mezzo.txt', LATE + 1], ['passato.txt', Date.UTC(1900, 0)]].map(([name, at]) => [name, name === 'mezzo.txt' ? Math.round(LATE + 0.5) : at]).sort());
});

// ---------------------------------------------------------------- Ciò che resta da una volta all'altra

test('i caricamenti lasciati a metà si cancellano la volta dopo, tranne quelli di un\'altra scheda aperta', async (t) => {
  const [nass, marco, work] = await studio(t);
  const start = async (name: string) => (await marco.ok(201, 'POST', '/uploads', { client_ref: name, name, size: 1000, class_ids: [work] })).id as string;
  const [left, running] = [await start('lasciato.bin'), await start('di un\'altra scheda.bin')];
  page.lasting.set(`nass.preferenze.${marco.id}`, JSON.stringify({ caricamenti: [left, running, '../../users/me'] }));
  const other = new BroadcastChannel(`nass.caricamenti.${marco.id}`);
  t.after(() => other.close());
  other.onmessage = ({ data }: any) => void (data === null && other.postMessage([running]));
  const desk = await openDesk(t, nass, marco);
  hurry(t, 10);
  desk.signal();
  await until('quello lasciato a metà non c\'è più', () => !JSON.parse(page.lasting.get(`nass.preferenze.${marco.id}`)!).caricamenti.includes(left));
  assert.deepEqual([(await marco.get(`/uploads/${left}`)).status, (await marco.get(`/uploads/${running}`)).status, await used(marco)], [410, 200, 1000]);
  assert.ok(writes().every(({ method, path }) => method === 'DELETE' && path === `/uploads/${left}`));
});

test('un caricamento finito non resta segnato, uno a metà sì', async (t) => {
  const { context, wire, add, reach } = await engine(t);
  const marked = () => context.prefs.get('caricamenti', []);
  const [job] = add(fileOf('a.txt'));
  await reach(job, 'done');
  assert.deepEqual(marked(), []);
  wire.before = (method) => (method === 'PATCH' ? down() : undefined);
  const [half] = add(fileOf('b.txt'));
  await until('a metà', () => half.id && half.state === 'waiting');
  assert.deepEqual(marked(), [half.id]);
});

test('due schede che caricano insieme non si tolgono i segni a vicenda', async (t) => {
  const { marco, wire, queue, add, reach } = await engine(t);
  const key = `nass.preferenze.${marco.id}`;
  const marked = () => JSON.parse(page.lasting.get(key)!).caricamenti;
  const hold = Promise.withResolvers<void>();
  wire.before = (method) => (method === 'PATCH' ? hold.promise : undefined);
  const [job] = add(fileOf('a.txt'));
  await until('è segnato', () => job.id && marked().includes(job.id));
  // L'altra scheda scrive il suo mentre questa sta mandando.
  const other = '01kz0000000000000000000000';
  page.lasting.set(key, JSON.stringify({ caricamenti: [...marked(), other] }));
  hold.resolve();
  await reach(job, 'done');
  assert.deepEqual(marked(), [other]);
  assert.equal(queue.pending.length, 0);
});

test('il segnale che ferma una richiesta ha sempre qualcuno che lo ascolta: Safari altrimenti lo butta, e la richiesta non scade più', async (t) => {
  await inside(t);
  const { api } = await load('api');
  const seen: [string, number][] = [];
  network.intercept = (_method, path, { signal }) => void seen.push([path, getEventListeners(signal!, 'abort').length]);
  await api.get('/bootstrap');
  await api.get('/bootstrap', new AbortController().signal);
  // Può passare anche una richiesta della pagina che sta sotto: quante sono non conta, conta che nessuna resti senza.
  assert.ok(seen.length > 1 && seen.every(([, count]) => count > 0), JSON.stringify(seen));
});
