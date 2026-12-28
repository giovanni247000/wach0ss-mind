import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { installBrowser, pause, until } from './web-dom.ts';

// Le regole degli elenchi, senza schermate: indirizzi, ordine, nomi, ricerca, scelta, e come si legge un elenco lungo mentre cambia.

/** Il server di queste prove: risponde ciò che ogni prova vuole. */
let answer: (path: string, signal: AbortSignal) => unknown = () => ({ items: [], next_cursor: null });
let asked: string[] = [];
installBrowser(async (path, { signal }) => {
  asked.push(path.replace('/api/v1', ''));
  const body = await answer(path.replace('/api/v1', ''), signal!);
  if (body instanceof Response) return body;
  return new Response(JSON.stringify(body));
});
const load = (name: string): Promise<any> => import(new URL(`../admin/js/${name}.js`, import.meta.url).href);
const [address, order, words, search, { Choice }, reader, { placesOf }] = await Promise.all(['files/address', 'files/order', 'files/words', 'files/search', 'files/choice', 'files/reader', 'files/audience'].map(load));

const view = (hash: string, text = '') => {
  const [way, query] = hash.replace(/^#\/file\/?/, '').split('?');
  return address.viewOf(way ? way.split('/') : [], new URLSearchParams(query), text);
};
const klass = (id: string, name = id, more = {}) => ({ id, name, area: 'files', scope: 'shared', color: '#123456', ...more });
const refusing = (status: number, code: string) => new Response(JSON.stringify({ error: { code, message: 'No.', details: {} } }), { status });
const later = () => Promise.withResolvers<any>();

// ---------------------------------------------------------------- Indirizzi

test('ogni schermata ha il suo indirizzo, e un indirizzo che non esiste non mostra niente', () => {
  const places = { '#/file': 'home', '#/file/cartelle': 'folder', '#/file/cartella/a1': 'folder', '#/file/classe/a1': 'class', '#/file/da-sistemare': 'unplaced', '#/file/recenti': 'recent', '#/file/da-classificare': 'unclassified',
    '#/file/cestino': 'trash', '#/file/cerca': 'search' };
  for (const [hash, place] of Object.entries(places)) {
    assert.equal(view(hash).place, place, hash);
    assert.equal(view(hash).id, /a1$/.test(hash) ? 'a1' : null, hash);
    assert.equal(address.hrefOf(view(hash)), hash, 'e torna uguale');
    assert.equal(address.hrefOf({ ...view(hash), seen: 'f1' }), `${hash}?vedi=f1`);
  }
  for (const hash of ['#/file/niente', '#/file/cartella', '#/file/cartella/', '#/file/cartella/a/b', '#/file/classe', '#/file/cartella/a%20b', '#/file/cestino/a1', '#/file/recenti/', '#/file/cartella/..']) assert.equal(view(hash), null, hash);
});

test('i filtri stanno nell\'indirizzo solo dove filtrano davvero, le parole cercate mai', () => {
  const all = '?tipo=image&tipo=video&tipo=image&tipo=boh&classe=c1&classe=c2&classe=c1&persona=u1&ognuno=1&vedi=f1';
  const read = (hash: string) => {
    const { kinds, classes, person, everyone, seen } = view(hash + all);
    return { kinds: kinds.join(), classes: classes.join(), person, everyone, seen };
  };
  const nothing = { kinds: '', classes: '', person: null, everyone: false, seen: 'f1' };
  assert.deepEqual(read('#/file/classe/c1'), { kinds: 'image,video', classes: 'c2', person: 'u1', everyone: true, seen: 'f1' }, 'la classe aperta non è anche un filtro');
  assert.deepEqual(read('#/file/cerca'), { ...nothing, kinds: 'image,video', classes: 'c1,c2' });
  for (const way of ['da-sistemare', 'recenti']) assert.deepEqual(read(`#/file/${way}`), { ...nothing, kinds: 'image,video' });
  for (const way of ['', '/cartelle', '/cartella/a1', '/da-classificare', '/cestino']) assert.deepEqual(read(`#/file${way}`), nothing, way);
  assert.equal(view('#/file/recenti?vedi=../../me').seen, null);
  const wanted = { place: 'class', id: 'c1', kinds: ['audio'], classes: ['c2'], part: 's1', person: 'u1', everyone: true, seen: 'f1', text: 'segreto' };
  const hash = address.hrefOf(wanted);
  assert.equal(hash, '#/file/classe/c1?tipo=audio&classe=c2&sottoclasse=s1&persona=u1&ognuno=1&vedi=f1');
  assert.deepEqual(view(hash), { ...wanted, text: '' });
  assert.equal(view('#/file/cerca', 'casa').text, 'casa');
  assert.ok(address.isSame(view('#/file/cerca?tipo=audio', 'a'), view('#/file/cerca?vedi=f1', 'b')));
  assert.ok(!address.isSame(view('#/file/cartella/a1'), view('#/file/cartella/a2')) && !address.isSame(view('#/file/cartella/a1'), view('#/file/classe/a1')));
});

test('i filtri che per chi guarda non valgono si tolgono', () => {
  const context = { me: { role: 'admin' }, users: [{ id: 'u1' }], classes: [klass('c1'), klass('c2'), klass('cal', 'Impegni', { area: 'calendar' })] };
  const allowed = (hash: string, more = {}) => address.hrefOf(address.allowedView({ ...context, ...more }, view(hash)));
  const hash = '#/file/classe/c1?classe=c2&persona=u1&ognuno=1';
  assert.equal(allowed(hash), hash);
  assert.equal(allowed(hash, { me: { role: 'member' } }), '#/file/classe/c1?classe=c2', 'le persone le vede solo chi amministra');
  assert.equal(allowed('#/file/classe/c1?classe=via&persona=via'), '#/file/classe/c1');
  assert.equal(allowed('#/file/cerca?classe=cal&classe=c1'), '#/file/cerca?classe=c1', 'una classe del calendario non contiene file');
});

test('la richiesta di ogni elenco', () => {
  const by = { by: 'modified', desc: true };
  const of = (hash: string, text = '', how = by) => decodeURIComponent(address.requestOf(view(hash, text), how));
  assert.equal(of('#/file/cartelle', '', { by: 'name', desc: false }), '/files?folder=root&sort=name&order=asc');
  assert.equal(of('#/file/cartella/a1'), '/files?folder=a1&sort=modified&order=desc');
  assert.equal(of('#/file/da-sistemare?tipo=audio'), '/files?folder=unplaced&kind=audio&sort=modified&order=desc');
  assert.equal(of('#/file/recenti', '', order.LATEST), '/files?sort=recent&order=desc');
  assert.equal(of('#/file/da-classificare', '', { by: 'created', desc: true }), '/files?unclassified=1&sort=created&order=desc');
  assert.equal(of('#/file/cestino'), '/trash');
  assert.equal(of('#/file/classe/c1'), '/files?class=c1&sort=modified&order=desc');
  assert.equal(of('#/file/classe/c1?classe=c2&tipo=image&persona=u1&ognuno=1'), '/files?class=c1&class=c2&class_match=all&kind=image&owner=u1&include=placements&sort=modified&order=desc', 'con due classi si vogliono i file che le hanno tutte e due');
  assert.equal(of('#/file/cerca?classe=c1&tipo=image&tipo=video', 'due & parole'), '/files?class=c1&kind=image&kind=video&query=due+&+parole&sort=modified&order=desc');
  assert.ok(address.requestOf(view('#/file/cerca', 'a&b=c'), by).includes('query=a%26b%3Dc'), 'ciò che si scrive non diventa un altro parametro');
});

// ---------------------------------------------------------------- Ordine

test('due memorie dell\'ordine: le cartelle partono dal nome, tutto il resto da ciò che è cambiato per ultimo', () => {
  const kept = new Map<string, unknown>();
  const prefs = { get: (name: string, other: unknown) => kept.get(name) ?? other, set: (name: string, value: unknown) => kept.set(name, value) };
  assert.deepEqual([order.readOrder(prefs, 'folders'), order.readOrder(prefs, 'archive')], [{ by: 'name', desc: false }, { by: 'modified', desc: true }]);
  order.keepOrder(prefs, 'archive', { by: 'size', desc: true });
  assert.deepEqual([order.readOrder(prefs, 'folders'), order.readOrder(prefs, 'archive')], [{ by: 'name', desc: false }, { by: 'size', desc: true }]);
  order.keepOrder(prefs, 'folders', { by: 'name', desc: true });
  assert.deepEqual(order.readOrder(prefs, 'folders'), { by: 'name', desc: true });
  // Una preferenza di una versione che non c'è più, o scritta a mano.
  for (const broken of ['colore', '', '-', 'recent', '--name']) {
    kept.set('fileOrderArchive', broken);
    assert.deepEqual(order.readOrder(prefs, 'archive'), { by: 'modified', desc: true }, broken);
  }
  assert.deepEqual(order.nextOrder({ by: 'name', desc: false }, 'name'), { by: 'name', desc: true }, 'lo stesso si inverte');
  assert.deepEqual(['name', 'modified', 'created', 'size'].map((by) => order.nextOrder(order.LATEST, by).desc), [false, true, true, true], 'uno nuovo parte dalla A, o da ciò che è più nuovo o più grande');
});

test('la data accanto a un file è quella secondo cui è ordinato', () => {
  const item = { created_at: 200, modified_at: 100 };
  assert.deepEqual(['created', 'recent', 'modified', 'name', 'size'].map((by) => order.dateOf(item, by)), [200, 200, 100, 100, 100]);
  assert.equal(order.dateOf({ created_at: 100, modified_at: 300 }, 'recent'), 300, 'la più nuova tra aggiunta e modifica');
  assert.deepEqual(['created', 'recent', 'name'].map((by) => order.dateName(by)), ['Data di aggiunta', 'Data', 'Data di modifica']);
});

// ---------------------------------------------------------------- Nomi e parole

test('un nome lungo si accorcia in mezzo: la fine e l\'estensione restano, e nessuna lettera si perde o si spezza', () => {
  const family = '👨‍👩‍👧‍👦';
  const names = ['Relazione tecnica sulla statica del solaio (versione definitiva).pdf', 'Fattura della luce di marzo 12.pdf', 'IMG_20250312_184422_HDR.jpeg', `${family.repeat(24)}.png`, 'e\u0301'.repeat(30), '.nascosto che ha un nome lungo',
    'senza estensione e con tante parole dentro', '  spazi   ai lati  e in mezzo   ', 'archivio.lunghissimo.tar.gz.backup2025', '...................................', 'fattura\u202efdp.exe lunghissima.txt'];
  for (const name of names) {
    const [start, end] = words.splitName(name);
    assert.equal(start + end, name);
    assert.ok(start && end, name);
    const letters = (text: string) => [...new Intl.Segmenter('it', { granularity: 'grapheme' }).segment(text)].length;
    assert.equal(letters(start) + letters(end), letters(name), `spezzata: ${name}`);
    assert.ok(letters(end) <= 20, `la fine deve stare quasi ovunque: ${end}`);
  }
  assert.deepEqual(words.splitName('Fattura della luce di marzo 12.pdf'), ['Fattura della luce di marzo ', '12.pdf']);
  assert.deepEqual(words.splitName('Relazione tecnica sulla statica del solaio (versione definitiva).pdf')[1], 'tiva).pdf', 'l\'ultima parola è troppo lunga: bastano le ultime lettere');
  for (const short of ['foto.jpg', 'Bolletta di marzo.pdf'.slice(1), family.repeat(20), '']) assert.deepEqual(words.splitName(short), [short, ''], 'uno corto resta intero: così la ricerca del browser lo trova');
});

test('nel cestino: chi l\'ha eliminato, e quando sparirà', () => {
  const day = 86_400_000;
  const left = (days: number, now: number) => words.daysLeft(1000, days, now);
  assert.deepEqual([left(30, 1000), left(30, 1001), left(30, 1000 + 29 * day), left(30, 1000 + 29 * day + 1), left(30, 1000 + 30 * day), left(30, 1000 + 90 * day)], [30, 30, 1, 1, 0, 0]);
  const context = { me: { id: 'io' }, server: { trash_days: 7 }, users: [{ id: 'u1', display_name: 'Anna' }] };
  const fate = (by: string | null, ago = 0) => words.fateOf(context, { trashed_at: Date.now() - ago, trashed_by: by });
  assert.deepEqual([fate('io').who, fate('u1').who, fate('chissà').who, fate(null).who], ['te', 'Anna', 'un utente che non c\'è più', '']);
  assert.deepEqual([fate('io').when, fate('io', 6 * day + 5).when, fate('io', 7 * day + 5).when], ['tra 7 giorni', 'tra 1 giorno', 'questa notte']);
});

// ---------------------------------------------------------------- Cercare

test('mentre si scrive si propongono le classi e i tipi che cominciano così', () => {
  const classes = [klass('c1', 'Attività'), klass('c2', 'Foto di casa'), klass('c3', 'Video'), klass('cal', 'Impegni', { area: 'calendar' })];
  const hints = (text: string, more = {}) => search.hintsFor({ text, kinds: [], classes: [], person: null, ...more }, classes).map((hint: any) => hint.klass?.name ?? `(${words.kindName(hint.kind)})`);
  assert.deepEqual(hints(''), ['Attività', 'Foto di casa', 'Video', '(Immagini)', '(Video)', '(Audio)', '(Documenti)', '(Archivi)'], 'prima di scrivere, tutti; «Altro» mai');
  assert.deepEqual(hints('ATTIVITA'), ['Attività'], 'accenti e maiuscole non contano');
  assert.deepEqual(hints('foto'), ['Foto di casa', '(Immagini)']);
  assert.deepEqual(hints('ca'), ['Foto di casa'], 'all\'inizio di una parola');
  assert.deepEqual(hints('asa'), [], 'non in mezzo');
  assert.deepEqual([hints('note'), hints('pdf'), hints('zip'), hints('filmati'), hints('musica')], [['(Audio)'], ['(Documenti)'], ['(Archivi)'], ['(Video)'], ['(Audio)']]);
  assert.deepEqual(hints('vid', { kinds: ['video'] }), ['Video'], 'già scelti non si ripropongono');
  assert.deepEqual(hints('', { classes: ['c1'] }), [], 'con un filtro e niente di scritto si vedono i file');
});

test('le proprie cartelle con tutte le parole scritte, solo senza filtri', () => {
  const folders = ['Casa', 'Càsa al mare', 'Foto 10', 'Foto 2', 'Mare', ...Array.from({ length: 12 }, (_, i) => `Mese ${i + 1}`)].map((name, i) => ({ id: `d${i}`, name, parent_id: null }));
  const found = (text: string, more = {}) => search.foldersFor({ text, kinds: [], classes: [], person: null, ...more }, folders).map(({ name }: any) => name);
  assert.deepEqual(found('mare casa'), ['Càsa al mare']);
  assert.deepEqual(found('foto'), ['Foto 2', 'Foto 10'], 'per nome, con i numeri al loro posto');
  assert.deepEqual(found('mese').length, 8);
  assert.deepEqual([found(''), found('casa', { kinds: ['image'] })], [[], []]);
});

test('i risultati si dividono per tipo solo se ci sono tutti, sono più di sei e di più tipi', () => {
  const items = ['audio', 'image', 'audio', 'document', 'image', 'audio', 'image'].map((kind, i) => ({ id: `f${i}`, kind }));
  const groups = (some: object[], isAll: boolean) => search.groupsOf(some, isAll).map(({ title = '', items: group }: any) => `${title} ${group.length}`.trim());
  assert.deepEqual(groups(items, true), ['Audio 3', 'Immagini 3', 'Documenti 1'], 'per primo il tipo del file più recente');
  assert.deepEqual([groups(items, false), groups(items.slice(1), true), groups(items.map((item) => ({ ...item, kind: 'image' })), true)], [['7'], ['6'], ['7']]);
});

// ---------------------------------------------------------------- Scegliere

test('scegliere: una alla volta, tutte quelle in mezzo, e tornando indietro la scelta si accorcia', () => {
  const all = ['a', 'b', 'c', 'd', 'e', 'f'];
  const choice = new Choice();
  let changes = 0;
  choice.onchange = () => changes++;
  const picked = () => all.filter((id) => choice.ids.has(id)).join('');
  assert.ok(!choice.active);
  choice.toggle('b');
  assert.deepEqual([picked(), choice.active, choice.exclusive], ['b', true, false], 'segnata una casella, un clic su un altro nome lo apre ancora');
  choice.reach('e', all);
  assert.equal(picked(), 'bcde');
  choice.reach('c', all);
  assert.equal(picked(), 'bc', 'tornando indietro');
  choice.reach('a', all);
  assert.equal(picked(), 'ab', 'e oltre il punto di partenza');
  choice.toggle('f');
  choice.reach('d', all);
  assert.equal(picked(), 'abdef', 'ciò che era già scelto resta');
  choice.toggle('f');
  assert.equal(picked(), 'abde');
  choice.replace([]);
  assert.ok(!choice.active, 'tolto l\'ultimo si smette di scegliere');
  choice.reach('d', all, 'c');
  assert.equal(picked(), 'cd', 'senza nulla di scelto si parte da dove si era');
  assert.equal(changes, 9);
});

test('da «Seleziona» si sceglie finché non si dice basta, o finché non resta nulla', () => {
  const choice = new Choice();
  choice.start();
  assert.deepEqual([choice.active, choice.exclusive, choice.ids.size], [true, true, 0]);
  choice.toggle('a');
  choice.toggle('a');
  assert.ok(choice.active, 'si può restare senza niente di scelto');
  choice.toggle('a');
  choice.toggle('b');
  choice.keep(new Set(['a', 'b', 'c']));
  choice.keep(new Set(['b', 'c']));
  assert.deepEqual([[...choice.ids], choice.active], [['b'], true], 'chi non c\'è più esce dalla scelta');
  choice.keep(new Set(['c']));
  assert.ok(!choice.active, 'non ne resta nessuno: si è finito');
  choice.start('c');
  assert.deepEqual([...choice.ids], ['c']);
  choice.end();
  assert.deepEqual([choice.active, choice.ids.size], [false, 0]);
  // Dove si sceglie sempre non si smette mai.
  const always = new Choice(true);
  always.toggle('a');
  always.end();
  assert.ok(always.active && always.exclusive);
});

// ---------------------------------------------------------------- Leggere un elenco

/** Un archivio di tanti file, con le pagine come le dà il server: il cursore è la posizione, e vale finché non cambiano i permessi. */
function archive(count: number) {
  const store = { ids: Array.from({ length: count }, (_, i) => `f${i}`), epoch: 0, reply: null as ((path: string) => unknown) | null };
  asked = [];
  answer = async (path) => {
    const special = await store.reply?.(path);
    if (special) return special;
    const query = new URL(path, 'http://x').searchParams;
    const [epoch, after] = (query.get('cursor') ?? `${store.epoch}.`).split('.');
    if (Number(epoch) !== store.epoch) return refusing(422, 'validation');
    const from = after ? store.ids.indexOf(after) + 1 : 0;
    const items = store.ids.slice(from, from + Number(query.get('limit')));
    return { items: items.map((id) => ({ id })), next_cursor: from + items.length < store.ids.length ? `${store.epoch}.${items.at(-1)}` : null };
  };
  return store;
}
const ids = (one: any) => one.items.map(({ id }: any) => id);
const limits = () => asked.splice(0).map((path) => `${new URL(path, 'http://x').searchParams.get('limit')}${path.includes('cursor') ? ' poi' : ''}`);

test('un elenco si legge a pagine, e rileggendolo tornano tante righe quante erano, tutte insieme', async () => {
  const store = archive(450);
  const list = new reader.Reader('/files?folder=root');
  let changes = 0;
  list.onchange = () => changes++;
  await list.read();
  assert.deepEqual([list.ready, list.items.length, list.hasMore, changes], [true, 100, true, 1]);
  assert.deepEqual(await Promise.all([list.more(), list.more()]), [true, true]);
  assert.equal(list.items.length, 200, 'due richieste insieme sono la stessa');
  assert.deepEqual(limits(), ['100', '100 poi']);
  store.ids = ['nuovo', ...store.ids.filter((id) => id !== 'f3')];
  changes = 0;
  await list.read();
  assert.deepEqual([list.items.length, ids(list).slice(0, 5), changes], [200, ['nuovo', 'f0', 'f1', 'f2', 'f4'], 1]);
  assert.deepEqual(limits(), ['200']);
  await list.more();
  assert.equal(list.items.length, 300);
  await list.read();
  assert.deepEqual([list.items.length, limits()], [400, ['100 poi', '200', '200 poi']]);
  assert.equal(await list.all(), true);
  assert.deepEqual([list.items.length, list.hasMore, new Set(ids(list)).size], [450, false, 450]);
  assert.equal(await list.more(), false, 'non c\'è altro');
});

test('tornando a un elenco si rilegge fino a dove si era', async () => {
  archive(450);
  const list = new reader.Reader('/files');
  await list.read({ rows: 260 });
  assert.deepEqual([list.items.length, limits()], [400, ['200', '200 poi']]);
});

test('un file scelto scivolato in basso si va a cercare, ma non all\'infinito', async () => {
  const store = archive(2000);
  const list = new reader.Reader('/files');
  await list.read();
  store.ids = [...Array.from({ length: 250 }, (_, i) => `nuovo${i}`), ...store.ids];
  await list.read({ keep: ['f5'] });
  assert.ok(ids(list).includes('f5'));
  assert.equal(list.items.length, 300);
  asked = [];
  await list.read({ keep: ['mai visto'] });
  assert.equal(asked.length, 5, 'le righe che c\'erano, e tre pagine in più');
});

test('un file arrivato in due pagine si vede una volta sola', async () => {
  const store = archive(150);
  const list = new reader.Reader('/files');
  await list.read();
  // Ne arriva uno in cima: tutti gli altri scivolano, e il cursore riparte da uno già visto.
  store.reply = (path) => (path.includes('cursor') ? { items: ['f98', 'f99', 'f100'].map((id) => ({ id })), next_cursor: null } : null);
  await list.more();
  assert.deepEqual([list.items.length, new Set(ids(list)).size], [101, 101]);
});

test('se cambiano i permessi il cursore non vale più: si riparte da capo', async () => {
  const store = archive(300);
  const list = new reader.Reader('/files');
  await list.read();
  store.epoch = 1;
  assert.equal(await list.more(), false);
  await until('si è riletto', () => asked.length === 3);
  await pause();
  assert.deepEqual([list.items.length, list.stuck, limits()], [100, null, ['100', '100 poi', '100']]);
  assert.equal(await list.more(), true);
  // Anche se succede tra una pagina e l'altra di una rilettura.
  let turns = 0;
  store.reply = () => void (++turns === 2 && store.epoch++);
  await list.read({ rows: 300 });
  assert.deepEqual([list.items.length, list.error], [300, null]);
});

test('una risposta vecchia non prende il posto di una nuova', async () => {
  const store = archive(3);
  const list = new reader.Reader('/files');
  const [first, second] = [later(), later()];
  const waiting = [first, second];
  store.reply = () => waiting.shift()!.promise;
  const old = list.read();
  const fresh = list.read();
  second.resolve({ items: [{ id: 'nuovo' }], next_cursor: null });
  await fresh;
  first.resolve({ items: [{ id: 'vecchio' }], next_cursor: null });
  await old;
  assert.deepEqual(ids(list), ['nuovo']);
});

test('la rete che cade non toglie ciò che si vede; una cartella che non c\'è più sì', async () => {
  const store = archive(250);
  const list = new reader.Reader('/files?folder=d1');
  const broken = () => {
    throw new TypeError('rete');
  };
  store.reply = broken;
  await list.read();
  assert.deepEqual([list.ready, list.error.code, list.items.length], [false, 'offline', 0]);
  assert.equal(await list.all(), false, 'non si aspetta per sempre');
  store.reply = null;
  await list.read();
  assert.deepEqual([list.ready, list.error, list.items.length], [true, null, 100]);
  store.reply = broken;
  await list.read();
  assert.deepEqual([list.ready, list.error, list.items.length], [true, null, 100], 'resta: che il server non risponde lo dice la striscia in alto');
  assert.equal(await list.more(), false);
  assert.deepEqual([list.stuck.code, list.items.length, list.hasMore], ['offline', 100, true], 'la pagina che manca si può richiedere');
  store.reply = null;
  assert.equal(await list.all(), true);
  assert.deepEqual([list.stuck, list.items.length], [null, 250]);
  store.reply = () => refusing(404, 'not_found');
  await list.read();
  assert.deepEqual([list.ready, list.error.status, list.items.length], [false, 404, 0]);
});

test('la pagina seguente comincia dove finisce l\'ultima lettura, anche se ne parte un\'altra mentre si aspetta', async () => {
  const store = archive(250);
  const list = new reader.Reader('/files');
  await list.read();
  const [first, second] = [later(), later()];
  const waiting = [first, second];
  store.reply = () => waiting.shift()?.promise;
  const old = list.read();
  const more = list.more();
  // Intanto in cima è arrivato un file: ciò che si vede finisce una riga prima.
  store.ids.unshift('nuovo');
  const fresh = list.read();
  first.resolve(null);
  await old;
  await pause();
  second.resolve(null);
  await fresh;
  assert.equal(await more, true);
  assert.deepEqual(ids(list), store.ids.slice(0, 200));
});

test('andando altrove le letture in viaggio si buttano, e «tutto» si ferma', async () => {
  const store = archive(900);
  const list = new reader.Reader('/files');
  await list.read();
  let changes = 0;
  list.onchange = () => changes++;
  const hold = later();
  store.reply = () => hold.promise;
  const all = list.all();
  await pause();
  list.leave();
  hold.resolve(null);
  assert.equal(await all, false);
  assert.deepEqual([list.items.length, changes, list.onchange], [100, 0, null]);
});

test('i brani oltre ciò che si è scorso arrivano a pagine, senza ripetere quelli già in coda', async () => {
  archive(450);
  const pages = [];
  for await (const page of reader.tracksAfter('/files?kind=audio', new Set(['f0', 'f1', 'f449']), new AbortController().signal)) pages.push(page.length);
  assert.deepEqual([pages, limits()], [[198, 200, 49], ['200', '200 poi', '200 poi']]);
});

test('tanti segnali fanno poche letture, e l\'ultimo non si perde', async (t: TestContext) => {
  const stop = new AbortController();
  t.after(() => stop.abort());
  let [reads, running, most] = [0, 0, 0];
  const pace = reader.paced(async () => {
    reads++;
    most = Math.max(most, ++running);
    await pause(15);
    running--;
  }, { least: () => 40, signal: stop.signal });
  for (let i = 0; i < 50; i++) pace.soon();
  await until('la prima lettura', () => reads === 1);
  for (let i = 0; i < 50; i++) pace.soon();
  await until('una seconda, per ciò che è cambiato intanto', () => reads === 2);
  await pause(150);
  assert.deepEqual([reads, most], [2, 1]);
  pace.now();
  pace.now();
  await pause(30);
  assert.equal(reads, 4, 'chiesta da una persona, subito');
  stop.abort();
  pace.now();
  pace.soon();
  await pause(150);
  assert.equal(reads, 4, 'chiusa la pagina non si legge più niente');
});

// ---------------------------------------------------------------- Chi vede che cosa

test('dove l\'ha messo ognuno: prima chi l\'ha sistemato, poi chi lo vede e non l\'ha ancora fatto', () => {
  const user = (id: string, more = {}) => ({ id, role: 'member', active: true, ...more });
  const users = [user('anna', { role: 'admin' }), user('marco'), user('sofia'), user('luca', { active: false }), user('ada')];
  const grant = (id: string) => ({ user_id: id, view: true });
  const classes = [klass('work', 'Lavoro', { grants: [grant('marco'), grant('sofia'), { user_id: 'ada', view: false }] }), klass('own', 'Diario', { scope: 'personal', grants: [grant('marco'), grant('sofia')] })];
  const say = (item: object) => placesOf({ owner_id: 'marco', class_ids: ['work'], placements: [], ...item }, users, classes).map(({ user: one, place }: any) => `${one.id}: ${place}`);
  const placements = [{ user_id: 'sofia', path: 'Casa/Bollette' }, { user_id: 'marco', path: '' }, { user_id: 'luca', path: 'Sue' }];
  assert.deepEqual(say({ placements }), ['marco: Fuori dalle cartelle', 'sofia: Casa/Bollette', 'anna: Da sistemare'], 'chi è disattivato non conta, chi non lo vede nemmeno');
  assert.deepEqual(say({ class_ids: ['work', 'own'] }), ['marco: Da sistemare'], 'uno privato lo vede solo chi l\'ha messo; chi amministra lo trova sfogliando i suoi file');
  assert.deepEqual(say({ class_ids: [] }), ['marco: Da sistemare']);
  assert.deepEqual(say({ owner_id: 'ada', class_ids: ['work'] }), ['anna: Da sistemare', 'marco: Da sistemare', 'sofia: Da sistemare'], 'chi l\'ha messo può non vederlo più');
  assert.deepEqual(say({ owner_id: 'anna', class_ids: ['own'] }), ['anna: Da sistemare']);
});
