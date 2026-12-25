import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { installBrowser, page, pause, until } from './web-dom.ts';

// Le regole del lettore, da sole: che cosa viene dopo, che cosa si fa quando un brano non va, che cosa si ricorda. Niente server e niente suono.

const load = (name: string) => import(new URL(`../admin/js/player/${name}.js`, import.meta.url).href) as Promise<any>;
installBrowser(async () => new Response(null, { status: 404 }));
const [{ Queue }, { remedy }, { paceAt, spoken }, { SleepTimer, loudness }, { tintOfColor, tintOfPixels }, { Memory }, { Changes }, { Jobs }] = await Promise.all(
  ['queue', 'repair', 'scrubber', 'timer', 'tint', 'memory', 'changes', 'jobs'].map(load),
);

/** Brani che si chiamano come le lettere: `files('abc')`. */
const files = (names: string | string[]) => [...names].map((id) => ({ id }));
const names = (entries: any[]) => entries.map(({ file }) => file.id).join('');
/** La coda come si legge: ciò che è già passato, `[il brano in corso]`, ciò che segue. */
const seen = (queue: any) => `${names(queue.entries.slice(0, queue.index))}[${queue.current?.file.id ?? ''}]${names(queue.upcoming)}`;
function queueOf(letters: string, at = 0) {
  const queue = new Queue();
  queue.replace(files(letters), at);
  return queue;
}
const idOf = (queue: any, letter: string) => queue.entries.find(({ file }: any) => file.id === letter).id;
const sorted = (letters: string) => [...letters].sort().join('');

/** Un orologio che va avanti solo quando lo si dice. */
function clock(t: TestContext, now: number): any {
  const timers = t.mock.timers as any;
  timers.enable({ apis: ['setTimeout', 'Date'], now });
  return timers;
}

// ---------------------------------------------------------------- La coda

test('si parte dal brano premuto, e chi sta prima resta alle spalle', () => {
  const queue = queueOf('abcde', 2);
  assert.equal(seen(queue), 'ab[c]de');
  assert.equal(queue.following(false).file.id, 'd');
  assert.equal(queue.preceding().file.id, 'b');
  queue.replace([], 0);
  assert.equal(queue.current, null);
  assert.equal(queue.following(true), null);
});

test('«Riproduci dopo» con «Casuale» acceso: resta subito dopo quello in corso anche spegnendolo', () => {
  for (let i = 0; i < 50; i++) {
    const queue = queueOf('abcdef', 2);
    queue.shuffle(true);
    assert.equal(queue.index, 0, 'mescolando, il brano in corso diventa il primo e non si interrompe');
    assert.equal(queue.current.file.id, 'c');
    assert.equal(sorted(names(queue.entries)), 'abcdef');
    assert.equal(queue.insertNext(files('xy')), 2);
    assert.equal(names(queue.upcoming).slice(0, 2), 'xy');
    queue.shuffle(false);
    assert.equal(seen(queue), 'ab[c]xydef');
  }
});

test('«Casuale» mescola solo ciò che segue, e le pagine che arrivano dopo solo ciò che deve ancora suonare', () => {
  const first = new Set<string>();
  for (let i = 0; i < 300; i++) {
    const queue = queueOf('abcd', 1);
    queue.shuffle(true);
    queue.go(queue.upcoming[0].id);
    const past = names(queue.entries.slice(0, 2));
    queue.extend(files('efgh'));
    assert.equal(names(queue.entries.slice(0, 2)), past, 'ciò che si è già sentito non si sposta');
    assert.equal(sorted(names(queue.entries)), 'abcdefgh');
    first.add(queue.upcoming[0].file.id);
    queue.shuffle(false);
    assert.equal(names(queue.entries), 'abcdefgh');
  }
  assert.ok([...'efgh'].every((letter) => first.has(letter)), 'chi arriva dopo può suonare per primo');
});

test('lo stesso brano due volte: contano i posti, non il file', () => {
  const queue = new Queue();
  queue.replace(files('aba'), 2, ['uno', 'due', 'tre']);
  assert.equal(queue.current.place, 'tre');
  assert.equal(queue.remove(new Set([queue.current.id])), true);
  assert.equal(seen(queue), '[a]b', 'tolto l\'ultimo si torna al primo');
  assert.equal(queue.current.place, 'uno');
  assert.equal(queue.remove(new Set([queue.upcoming[0].id])), false);
  assert.equal(seen(queue), '[a]');
});

test('togliendo, il seguente prende il posto di quello in corso', () => {
  const queue = queueOf('abcde', 2);
  queue.remove(new Set([idOf(queue, 'a'), idOf(queue, 'c'), idOf(queue, 'd')]));
  assert.equal(seen(queue), 'b[e]');
  queue.shuffle(true);
  queue.remove(new Set([idOf(queue, 'b')]));
  queue.shuffle(false);
  assert.equal(seen(queue), '[e]', 'chi è stato tolto non torna spegnendo «Casuale»');
});

test('la ripetizione: «Questo brano» vale solo quando finisce da sé', () => {
  const queue = queueOf('abc', 2);
  const next = (automatic: boolean) => queue.following(automatic)?.file.id ?? null;
  assert.deepEqual([next(true), next(false)], [null, null]);
  queue.repeat = 'all';
  assert.deepEqual([next(true), next(false), queue.preceding().file.id], ['a', 'a', 'b']);
  queue.repeat = 'one';
  assert.deepEqual([next(true), next(false)], ['c', 'a']);
  // Un brano che non si riesce a suonare non si ripete.
  assert.equal(queue.following(true, new Set([queue.current.id])).file.id, 'a');
  assert.equal(queueOf('a').following(true), null);
  const alone = Object.assign(queueOf('a'), { repeat: 'all' });
  assert.equal(alone.following(true).file.id, 'a');
  assert.equal(alone.following(true, new Set([alone.current.id])), null);
});

test('si saltano i brani che non vanno, avanti e indietro', () => {
  const queue = queueOf('abcde', 2);
  const skipped = new Set([idOf(queue, 'b'), idOf(queue, 'd')]);
  assert.deepEqual([queue.following(true, skipped).file.id, queue.preceding(skipped).file.id], ['e', 'a']);
});

test('spostare vale tra quelli che seguono, e si perde spegnendo «Casuale»', () => {
  const queue = queueOf('abcde', 1);
  queue.move(2, 0);
  assert.equal(seen(queue), 'a[b]ecd');
  queue.move(0, 2);
  assert.equal(seen(queue), 'a[b]cde');
  queue.shuffle(true);
  queue.move(3, 0);
  queue.shuffle(false);
  assert.equal(seen(queue), 'a[b]cde');
});

test('la coda ha un limite: dell\'elenco restano i brani attorno a quello scelto', () => {
  const many = Array.from({ length: 7000 }, (_, i) => ({ id: String(i) }));
  const queue = new Queue();
  queue.replace(many, 3000);
  assert.deepEqual([queue.entries.length, queue.current.file.id, queue.entries[0].file.id], [5000, '3000', '2000']);
  queue.replace(many, 6999);
  assert.deepEqual([queue.entries.length, queue.current.file.id, queue.upcoming.length], [5000, '6999', 0]);
  queue.replace(many.slice(0, 4998));
  assert.deepEqual([queue.append(files('abcd')), queue.insertNext(files('e')), queue.extend(files('f'))], [2, 0, 0]);
  assert.equal(queue.entries.length, 5000);
});

test('un elenco arrivato già mescolato ritrova il suo ordine spegnendo «Casuale»', () => {
  const rank = new Map([...'abcdef'].map((letter, at) => [letter, at]));
  const queue = queueOf('dbf');
  queue.shuffle(true);
  queue.extend(files('eac'));
  const before = seen(queue);
  queue.settle(rank);
  assert.equal(seen(queue), before, 'finché è acceso non cambia nulla');
  queue.shuffle(false);
  assert.equal(names(queue.entries), 'abcdef');
  // Se intanto è già stato spento, si riordina la coda attorno al brano in corso.
  const early = queueOf('dbf', 2);
  early.extend(files('eac'));
  early.settle(rank);
  assert.equal(seen(early), 'abcde[f]');
});

test('conservata e ripresa è la stessa, e le voci nuove non prendono il posto delle vecchie', () => {
  const queue = queueOf('abcd', 1);
  queue.shuffle(true);
  queue.insertNext(files('x'));
  const saved = JSON.parse(JSON.stringify(queue.saved));
  const again = new Queue();
  again.restore(saved, queue.current.id);
  assert.equal(seen(again), seen(queue));
  again.append(files('z'));
  assert.equal(new Set(again.entries.map(({ id }: any) => id)).size, 6);
  again.shuffle(false);
  assert.equal(names(again.entries), 'abxcdz');
  again.restore({ entries: [], original: null }, 9);
  assert.equal(again.current, null);
});

// ---------------------------------------------------------------- I guasti

test('un brano che si ferma riparte tre volte; uno illeggibile si richiede, poi si converte, poi si salta', () => {
  const zero = { restarts: 0, readings: 0 };
  let now = { form: '1', tries: zero };
  for (let i = 1; i <= 3; i++) {
    now = remedy(2, now.form, now.tries);
    assert.deepEqual(now, { form: '1', tries: { restarts: i, readings: 0 } });
  }
  assert.equal(remedy(2, now.form, now.tries), 'breaks');
  // Il codice 4 arriva anche per un indirizzo scaduto: la prima volta basta un indirizzo nuovo.
  const second = remedy(4, '1', zero);
  assert.deepEqual(second, { form: '1', tries: { restarts: 0, readings: 1 } });
  const third = remedy(4, second.form, second.tries);
  assert.equal(third.form, 'aac');
  assert.equal(remedy(4, third.form, third.tries), 'unreadable');
  // Il 3 vuol dire che i dati sono arrivati e non si sanno leggere: si converte subito.
  assert.equal(remedy(3, '1', zero).form, 'aac');
  assert.equal(remedy(3, 'aac', zero), 'unreadable');
});

// ---------------------------------------------------------------- Il tempo, il timer, i colori

test('allontanandosi dalla barra il movimento si fa più fine', () => {
  assert.deepEqual([0, 49, 50, -99, 100, 149, -150, 900].map((distance) => paceAt(distance)[1]), [1, 1, 0.5, 0.5, 0.25, 0.25, 0.1, 0.1]);
  assert.deepEqual([0, 60, 110, 200].map((distance) => paceAt(distance)[2]), ['Scorrimento veloce', 'A metà velocità', 'A un quarto di velocità', 'Scorrimento preciso']);
});

test('i tempi letti ad alta voce', () => {
  assert.deepEqual([0, 1, 59, 60, 161, 3600, 3725].map(spoken),
    ['0 secondi', '1 secondo', '59 secondi', '1 minuto', '2 minuti e 41 secondi', '1 ora', '1 ora, 2 minuti e 5 secondi']);
});

test('il timer abbassa il volume negli ultimi venti secondi, poi ferma e lo rialza', (t) => {
  const time = clock(t, 1_000_000);
  assert.deepEqual([30, 20, 10, 5, 0, -1].map((left) => loudness(left, 20)), [1, 1, 0.25, 0.0625, 0, 0]);
  let [volume, stops, changes] = [1, 0, 0];
  const timer = new SleepTimer({ fade: (left: number) => void (volume = left), stop: () => void stops++, changed: () => void changes++ });
  timer.start(15 * 60_000);
  assert.equal(timer.mode, 1_000_000 + 15 * 60_000);
  time.tick(15 * 60_000 - 20_001);
  assert.deepEqual([volume, stops], [1, 0]);
  for (let i = 0; i < 50; i++) time.tick(200);
  assert.ok(volume > 0.24 && volume < 0.27, `a metà discesa ${volume}`);
  for (let i = 0; i < 51; i++) time.tick(200);
  assert.deepEqual([stops, timer.mode], [1, null]);
  assert.ok(volume < 0.01, 'il volume resta basso finché il suono non tace');
  time.tick(400);
  assert.equal(volume, 1);
  assert.equal(changes, 2, 'si annuncia quando comincia e quando finisce, non a ogni passo');
  // Spegnendolo a metà discesa il volume torna subito com'era.
  timer.start(10_000);
  for (let i = 0; i < 30; i++) time.tick(200);
  assert.ok(volume < 0.3);
  timer.cancel();
  assert.deepEqual([volume, timer.mode], [1, null]);
  time.tick(60_000);
  assert.equal(stops, 1);
});

test('se il computer era in stop il timer non ferma la musica di chi si è appena rimesso lì', (t) => {
  const time = clock(t, 0);
  let stops = 0;
  const timer = new SleepTimer({ fade: () => {}, stop: () => void stops++, changed: () => {} });
  timer.start(15 * 60_000);
  time.setTime(3 * 3_600_000);
  time.tick(1);
  assert.deepEqual([stops, timer.mode], [0, null]);
});

test('«Alla fine del brano» vale una volta', () => {
  const timer = new SleepTimer({ fade: () => {}, stop: () => assert.fail('lo ferma il lettore'), changed: () => {} });
  assert.equal(timer.ended(), false);
  timer.stopAtEnd();
  assert.equal(timer.mode, 'end');
  assert.deepEqual([timer.ended(), timer.mode, timer.ended()], [true, null, false]);
});

test('la tinta di una copertina è quella più presente tra i colori veri', () => {
  const pixels = (...colors: [number, number, number, number][]) => colors.flatMap(([times, ...color]) => Array.from({ length: times }, () => [...color, 255]).flat());
  const near = (hue: number, wanted: number) => Math.min(Math.abs(hue - wanted), 360 - Math.abs(hue - wanted)) < 4;
  const blue = tintOfColor('#2040c0');
  assert.ok(blue.chroma > 0.1);
  // Molto nero e molto bianco non contano, un po' di rosso nemmeno.
  const cover = tintOfPixels(pixels([600, 0, 0, 0], [400, 255, 255, 255], [80, 200, 30, 30], [216, 32, 64, 192]));
  assert.ok(near(cover.hue, blue.hue), `${cover.hue} non è ${blue.hue}`);
  assert.equal(tintOfPixels(pixels([1000, 128, 128, 128], [296, 20, 20, 20])).chroma, 0, 'una copertina grigia dà un fondo grigio');
  assert.equal(tintOfPixels([10, 20, 250, 0]).chroma, 0, 'ciò che è trasparente non si vede');
});

// ---------------------------------------------------------------- Ciò che si ricorda, e i lavori

test('la coda si ritrova solo con la stessa sessione, e di titoli scritti in chiaro non ne resta', async () => {
  page.archives.clear();
  const list = { entries: [{ id: 3, file: { id: 'f1', name: 'Diagnosi del dottor Rossi.mp3' } }], original: null, origin: 'brani' };
  const memory = (session: string, now: unknown = list) => new Memory(session, { list: () => now, point: () => ({ id: 3, at: 61.5 }) });
  const kept = () => page.archives.get('musica')!;
  const first = memory('sessione-1');
  assert.equal(await first.load(), null);
  first.listChanged();
  first.flush();
  await until('conservata', () => [...kept().keys()].filter((name) => name.includes('/')).length === 2);
  const raw = [...kept()].map(([name, value]: [string, any]) => name + JSON.stringify(value) + (value.bytes ? Buffer.from(value.bytes).toString('latin1') : '')).join();
  assert.doesNotMatch(raw, /Diagnosi|sessione-1|brani/);
  assert.deepEqual(await memory('sessione-1').load(), { list, point: { id: 3, at: 61.5 } });

  // Un'altra scheda, entrata di nuovo: non la legge, e non la tocca.
  const other = memory('sessione-2');
  assert.equal(await other.load(), null);
  assert.deepEqual((await memory('sessione-1').load())?.list, list);
  other.listChanged();
  other.flush();
  await until('due code', () => [...kept().keys()].filter((name) => name.endsWith('/coda')).length === 2);
  first.erase();
  await until('ne resta una', () => [...kept().keys()].filter((name) => name.includes('/')).length === 2);
  assert.equal(await memory('sessione-1').load(), null);
  assert.deepEqual((await memory('sessione-2').load())?.list, list);

  // Svuotata la coda non resta nulla, e di una sessione dimenticata da un mese nemmeno.
  const empty = memory('sessione-2', null);
  empty.listChanged();
  empty.flush();
  await until('vuota', () => ![...kept().keys()].some((name) => name.endsWith('/coda')));
});

test('ciò che lasciano le sessioni finite da un mese si butta', async () => {
  page.archives.set('musica', new Map<string, unknown>([['vecchia/coda', 1], ['vecchia/punto', 1], ['recente/coda', 1], ['sessioni', { vecchia: Date.now() - 31 * 86_400_000, recente: Date.now() - 86_400_000 }]]));
  await new Memory('sessione-3', { list: () => null, point: () => ({ id: null, at: 0 }) }).load();
  await until('ripulita', () => !page.archives.get('musica')!.has('vecchia/coda'));
  assert.deepEqual([...page.archives.get('musica')!.keys()], ['recente/coda', 'sessioni']);
  assert.equal(Object.keys(page.archives.get('musica')!.get('sessioni') as object).length, 2);
});

test('una coda rovinata, o un browser che non conserva nulla, non fermano il lettore', async () => {
  const memory = new Memory('sessione-4', { list: () => ({ entries: [], original: null, origin: null }), point: () => ({ id: 1, at: 0 }) });
  memory.listChanged();
  memory.flush();
  const kept = page.archives.get('musica')!;
  const name = await until('conservata', () => [...kept.keys()].find((one) => one.endsWith('/coda') && one !== 'recente/coda'));
  kept.set(name, { iv: new Uint8Array(12), bytes: new Uint8Array(40) });
  assert.equal(await memory.load(), null);
  await until('tolta', () => !kept.has(name));
  const before = (globalThis as any).indexedDB;
  Object.defineProperty(globalThis, 'indexedDB', { value: { open: () => { throw new DOMException('bloccato', 'SecurityError'); } }, configurable: true, writable: true });
  try {
    const blocked = new Memory('sessione-5', { list: () => null, point: () => ({ id: 1, at: 0 }) });
    assert.equal(await blocked.load(), null);
    blocked.pointChanged();
    blocked.flush();
    await pause(20);
  } finally {
    Object.defineProperty(globalThis, 'indexedDB', { value: before, configurable: true, writable: true });
  }
});

test('più cambiamenti insieme si annunciano una volta, e chi se n\'è andato non li sente', async () => {
  const changes = new Changes();
  const [stays, leaves] = [new AbortController(), new AbortController()];
  const heard: string[] = [];
  changes.on(() => void heard.push('resta'), stays.signal);
  changes.on(() => void heard.push('va'), leaves.signal);
  changes.tell();
  changes.tell();
  leaves.abort();
  await pause(1);
  changes.on(() => void heard.push('mai'), leaves.signal);
  changes.tell();
  await pause(1);
  assert.deepEqual(heard, ['resta', 'resta']);
});

test('cominciare un lavoro ferma quello di prima con lo stesso nome', async () => {
  const jobs = new Jobs();
  const done: string[] = [];
  jobs.after('a', 5, () => done.push('primo'));
  jobs.after('a', 5, () => done.push('secondo'));
  jobs.after('b', 5, () => done.push('altro'));
  jobs.after('c', 5, () => done.push('fermato'));
  assert.equal(jobs.isRunning('c'), true);
  jobs.stop('c');
  await pause(20);
  assert.deepEqual([done, jobs.isRunning('a'), jobs.isRunning('c')], [['secondo', 'altro'], false, false]);
});
