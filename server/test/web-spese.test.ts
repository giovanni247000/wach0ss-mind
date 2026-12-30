import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { startNass, type Client } from './help.ts';
import { clock } from './web-calendar-view.ts';
import { check, control, dialog, fill, page, press, read, set, until } from './web-dom.ts';
import { byId, expected, go, hides, openWeb, shows, text, toast, writes } from './web-real.ts';

// Le spese dal browser: i conti, il modulo, il dettaglio, gli abbonamenti, e chi non le vede. Il server è vero. È lunedì 28 dicembre 2026, a Roma.

process.env['TZ'] = 'Europe/Rome';
const NOW = Date.UTC(2026, 11, 28, 9);
const load = (file: string): Promise<any> => import(new URL(`../admin/js/${file}`, import.meta.url).href);
/** Gli spazi degli importi non vanno a capo: qui si confrontano come gli altri. */
const flat = (what: string): string => what.replace(/[\u00a0\u202f]/g, ' ');

test('gli importi si scrivono come viene, e si leggono come si usa dove si vive', async () => {
  const { centsOf, money, plain } = await load('expenses/money.js');
  assert.deepEqual(['12,90', '12.90', '12,9', '12', '1\'250', '1.250', '1.250,00', '1,250.00', '1 250,5', '0,05'].map(centsOf), [1290, 1290, 1290, 1200, 125000, 125000, 125000, 125000, 125050, 5]);
  assert.deepEqual(['', 'dodici', '12,345,6', '1,2,3', '-5', '12€', '1.25.000', '9999999999999'].map(centsOf), Array(8).fill(null));
  assert.deepEqual([plain(1290), plain(1200), plain(1205), flat(money(1250000, 'EUR'))], ['12,90', '12', '12,05', '12.500,00 €']);
});

const made = (more: object) => ({
  id: 'x', class_id: 'casa', title: 'Spesa', notes: '', currency: 'EUR', date: '2026-12-01', amount: 1000, repeat: null, ends_on: null, past_prices: [], people: [], former_people: 0, owner_id: 'io',
  reminder: null, next_on: null, charges: [], rev: 1, created_at: 0, updated_at: 0, can: { edit: true, delete: true }, ...more,
});
const on = (amount: number, ...dates: string[]) => dates.map((date) => ({ date, amount }));

test('i conti di un mese e di un anno: pagato e previsto, per classe, per persona, a confronto con prima', async () => {
  const { alone, monthOf, openBook, split, wholeYear } = await load('expenses/book.js');
  const { caption, change } = await load('expenses/words.js');
  const book = openBook([
    made({ id: 'a', people: ['io', 'lei', 'lui'], charges: on(10000, '2026-12-05') }),
    made({ id: 'b', class_id: 'auto', people: ['io'], charges: on(5000, '2026-11-10') }),
    made({ id: 'c', amount: 3000, repeat: { unit: 'month', every: 1 }, next_on: '2026-12-31', people: ['io', 'lei'], charges: on(3000, '2026-10-31', '2026-11-30', '2026-12-31', '2027-01-31') }),
    made({ id: 'd', class_id: 'auto', amount: 12000, repeat: { unit: 'year', every: 1 }, next_on: '2027-03-01', people: ['lei'], former_people: 1, charges: on(12000, '2026-03-01') }),
    made({ id: 'e', currency: 'CHF', charges: on(700, '2026-12-28') }),
  ], '2026-12-28');
  const [december, year] = [alone(monthOf('2026-12-28')), wholeYear(monthOf('2026-12-28'))];
  const said = (parts: { key: string; amount: number }[]) => parts.map(({ key, amount }) => `${key} ${amount}`).join(', ');
  const shown = (span: unknown, more = {}) => ({ span, currency: 'EUR', classId: '', ...more });

  assert.deepEqual(book.total(december, 'EUR'), { paid: 10000, due: 3000, all: 13000 });
  assert.equal(flat(caption(book, shown(december))), 'Spesi finora · altri 30,00 € in arrivo');
  assert.deepEqual([said(book.shares(december, 'EUR')), said(book.parts(december, 'EUR'))], ['casa 10000', 'io 3334, lei 3333, lui 3333'], 'le parti fanno il totale di ciò che si è pagato');
  assert.deepEqual(book.total(year, 'EUR'), { paid: 33000, due: 3000, all: 36000 });
  assert.deepEqual([said(book.shares(year, 'EUR')), said(book.parts(year, 'EUR'))], ['auto 17000, casa 16000', 'lei 12333, io 11334, lui 3333, former 6000'], 'chi non ha più un account sta in fondo');
  assert.deepEqual([said(book.parts(year, 'EUR', 'auto')), said(book.parts(december, 'CHF'))], ['lei 6000, io 5000, former 6000', 'unknown 700']);

  // Di novembre conta ciò che c'era il 28; del 2025 non si era segnato niente dall'inizio.
  assert.equal(book.before(december, 'EUR'), 5000);
  assert.deepEqual(change(book, shown(december)), { text: '100% in più di novembre, a questo punto del mese', trend: 'more' });
  assert.deepEqual([change(book, shown(year)), change(book, shown(alone(december[0] + 1)))], [null, null]);
  assert.deepEqual(change(book, shown(alone(december[0] - 1))), { text: '167% in più di ottobre', trend: 'more' });
  assert.deepEqual([caption(book, shown(alone(december[0] + 1))), said(book.shares(alone(december[0] + 1), 'EUR'))], ['Previsti', 'casa 3000'], 'di un mese che deve arrivare si divide il previsto');
  assert.equal(caption(book, shown(alone(december[0] - 1), { classId: 'auto' }), 'Auto'), 'Spesi in tutto per Auto');

  assert.deepEqual(book.bars(december[0], 'EUR').map(({ amount }: { amount: number }) => amount), [0, 0, 12000, 0, 0, 0, 0, 0, 0, 3000, 8000, 13000]);
  // Da sempre: gli anni fanno il totale, e ciò che deve ancora arrivare non conta.
  const old = openBook([
    made({ id: 'f', class_id: 'auto', charges: on(90000, '2019-05-04') }), made({ id: 'g', charges: on(500, '2027-02-01') }),
    made({ id: 'h', repeat: { unit: 'year', every: 1 }, next_on: '2026-12-31', charges: on(1000, '2024-12-31', '2025-12-31', '2026-12-31') }),
  ], '2026-12-28');
  assert.deepEqual([old.start('EUR'), old.start('EUR', 'casa'), old.start('CHF')], ['2019-05-04', '2024-12-31', undefined]);
  assert.deepEqual(old.years('EUR'), [{ year: 2025, amount: 1000 }, { year: 2024, amount: 1000 }, { year: 2019, amount: 90000 }]);
  assert.deepEqual([old.total(old.history, 'EUR').paid, old.years('EUR', 'auto'), openBook([], '2026-12-28').years('EUR')], [92000, [{ year: 2019, amount: 90000 }], []]);

  assert.deepEqual([said(book.weights()), said(book.monthlyParts('EUR')), book.currencies], ['EUR 48000', 'lei 2000, io 1500, former 500', ['EUR', 'CHF']]);
  const van = openBook([made({ amount: 541000, repeat: { unit: 'year', every: 1 }, next_on: '2027-01-05', people: ['io', 'lei'] })], '2026-12-28');
  assert.equal(said(van.monthlyParts('EUR')), 'io 22542, lei 22541', 'insieme fanno i 450,83 al mese del totale');
  assert.deepEqual(split(made({ people: ['io', 'lei', 'lui'] }), 10001), [{ who: 'io', amount: 3334 }, { who: 'lei', amount: 3334 }, { who: 'lui', amount: 3333 }]);
});

/** Anna amministra; Marco segna le spese di casa; Sofia non ne vede nessuna. */
async function home(t: TestContext) {
  clock(t, NOW);
  const nass = await startNass(t);
  const [anna, marco, sofia] = [nass.user('anna', { role: 'admin' }), nass.user('marco'), nass.user('sofia')];
  const [house, car] = [nass.klass('expenses', 'Casa', { [marco.id]: 'vaoo' }), nass.klass('expenses', 'Auto')];
  const add = (who: Client, title: string, amount: number, date: string, more: object = {}): Promise<any> =>
    who.ok(201, 'POST', '/expenses', { title, class_id: house, amount, currency: 'EUR', date, people: [who.id], ...more });
  return { nass, anna, marco, sofia, house, car, add };
}
const said = (): string => flat(read(dialog()!));
const window_ = (what: string) => until(what, () => dialog() && said().includes(what));

test('una spesa: si segna, si dice chi ha contribuito, si ritrova nei totali, si elimina e si riprende', async (t) => {
  const { nass, anna, marco, sofia, house, car, add } = await home(t);
  await add(marco, 'Olio', 5000, '2026-12-10', { class_id: house });
  await add(anna, 'Gomme', 40000, '2026-11-20', { class_id: car });
  await openWeb(t, nass, anna, '#/spese');
  await shows('1 movimento');
  assert.match(flat(text()), /50,00 €\n[^]*Spesi finora/);

  press('Nuova spesa');
  await window_('Chi ha contribuito');
  check();
  press('Aggiungi', dialog()!);
  for (const missing of ['Scrivi che cos\'è.', 'Scrivi quanto.', 'Scegli una classe.']) assert.ok(said().includes(missing), missing);
  assert.deepEqual(writes(), []);
  fill('Che cosa', 'Cena', dialog()!);
  fill('Importo', '100', dialog()!);
  set(byId(`c-class_id-${house}`), true);
  assert.deepEqual([anna, marco, sofia].map(({ id }) => byId(`c-people-${id}`).checked), [true, false, false], 'si comincia da chi la segna');
  for (const { id } of [marco, sofia]) set(byId(`c-people-${id}`), true);
  assert.ok(said().includes('In parti uguali: 33,33 € a testa.'));
  press('Aggiungi', dialog()!);
  await shows('2 movimenti');
  const { body } = writes()[0] as { body: any };
  assert.deepEqual([body.amount, body.class_id, body.date, body.repeat, body.people], [10000, house, '2026-12-28', null, [anna.id, marco.id, sofia.id].sort()]);
  // 100 in tre, più i 50 di Marco.
  assert.ok(flat(text()).includes('150,00 €') && text().includes('Per persona') && text().includes('Ogni importo è diviso in parti uguali'));
  check();

  const cena = nass.ctx.db.get('SELECT id FROM expenses WHERE title = ?', 'Cena')!['id'] as string;
  byId(`voce-${cena}-2026-12-28`).click();
  await window_('33,34 €');
  assert.match(said(), /Chi ha contribuito[^]*33,33 €[^]*In parti uguali\./);
  check();
  press('Elimina', dialog()!);
  await until('sparita', () => !dialog() && text().includes('1 movimento'));
  press('Annulla');
  await shows('2 movimenti');
  assert.deepEqual(writes().map(({ method, path }) => `${method} ${path.replace(cena, '…')}`), ['DELETE /expenses/…', 'POST /expenses/…/restore']);

  // L'anno somma i mesi, e da lì si apre un mese.
  await go('#/spese/2026');
  assert.match(flat(text()), /550,00 €[^]*Mese per mese\nDicembre[^]*150,00 €\nNovembre[^]*400,00 €/);
  assert.ok(text().includes('Per classe'));
  byId(`peso-${car}`).click();
  assert.match(flat(text()), /400,00 €\nSpesi finora per Auto/);
  press('Tutte');
  await go('#/spese/2026-11');
  assert.match(flat(text()), /Novembre 2026[^]*400,00 €\nSpesi in tutto/);

  // La ricerca guarda dappertutto; un indirizzo sbagliato torna a oggi.
  set(control('Cerca tra le spese'), 'olio');
  await shows('1 risultato');
  await go('#/spese');
  await shows('2 movimenti');
  page.location.hash = '#/spese/2026-13';
  await until('oggi', () => page.location.hash === '#/spese');

  // Il foglio di calcolo: una riga per movimento, con chi ha contribuito.
  const { sheet } = await load('expenses/csv.js');
  const { items } = await anna.ok<any>(200, 'GET', '/expenses?from=2026-12-01&to=2026-12-31');
  const context = { me: { id: anna.id }, users: (await anna.ok<any>(200, 'GET', '/bootstrap')).users, expenseClasses: [{ id: house, name: 'Casa' }] };
  const lines = sheet(items.map((expense: any) => ({ expense, ...expense.charges[0] })).concat([{ expense: { ...items[0], title: '=1+1; "x"' }, date: '2026-12-01', amount: 5 }]), context).split('\r\n');
  assert.match(lines[0], /^\ufeffData;Che cosa;Classe;Si ripete;Importo;Valuta;Chi ha contribuito;Di;Note$/);
  assert.match(lines[1], /^2026-12-01;"'=1\+1; ""x""";Casa;Una volta;0,05;EUR;/);
});

test('tutto: quanto si è speso da sempre, anno per anno, e un abbonamento lungo non si conta due volte', async (t) => {
  const { nass, anna, marco, car, add } = await home(t);
  await add(marco, 'Frigorifero', 90000, '2019-05-04');
  await add(anna, 'Gomme', 40000, '2026-11-20', { class_id: car });
  await add(anna, 'Vignetta', 4000, '2026-12-01', { currency: 'CHF' });
  // I suoi pagamenti arrivano dal server in pezzi diversi, e quello di quest'anno è tra tre giorni.
  await add(marco, 'Assicurazione', 10000, '2016-12-31', { repeat: { unit: 'year', every: 1 } });
  await openWeb(t, nass, anna, '#/spese');
  await shows('1 movimento');
  await go('#/spese/tutto');
  await shows('Anno per anno');
  assert.match(flat(text()), /2300,00 €\nSpesi in tutto, da dicembre 2016\n[^]*\+ 40,00 CHF/);
  assert.match(flat(text()), /Anno per anno\n2026 finora[^]*400,00 €\n2025[^]*100,00 €[^]*2019[^]*1000,00 €[^]*2016[^]*100,00 €/);
  assert.equal(page.document.querySelector('input[value=all]')!.checked, true);
  check();
  byId(`peso-${car}`).click();
  assert.match(flat(text()), /400,00 €\nSpesi in tutto per Auto, da novembre 2026/);
  press('Tutte');
  // Ciò che si segna adesso si aggiunge da sé, e da un anno si va ai suoi mesi.
  await add(marco, 'Pane', 500, '2026-12-28');
  await until('il pane', () => flat(text()).includes('2305,00 €'));
  byId('anno-2019').click();
  await until('il 2019', () => page.location.hash === '#/spese/2019' && flat(text()).includes('1000,00 €\nSpesi in tutto'));
  await go('#/spese/tutto');
  await until('di nuovo tutto', () => flat(text()).includes('2305,00 €'));
});

test('un abbonamento: aumenta di prezzo da un certo giorno, si conclude, e l\'avviso è di ognuno', async (t) => {
  const { nass, anna, house, add } = await home(t);
  const net = await add(anna, 'Internet', 4000, '2026-10-05', { repeat: { unit: 'month', every: 1 } });
  await openWeb(t, nass, anna, '#/spese/abbonamenti');
  await shows('Prossimi rinnovi');
  assert.match(flat(text()), /40,00 €\s*al mese\n480,00 € all'anno\n1 abbonamento in corso/);
  assert.match(flat(text()), /Internet Ogni mese · Casa 40,00 € tra 8 giorni/);

  byId(`rinnovo-${net.id}`).click();
  await window_('Pagato finora');
  assert.match(said(), /120,00 €, 3 volte/);
  fill('Avviso', '3 giorni prima', dialog()!);
  await until('l\'avviso', () => nass.ctx.db.get('SELECT 1 FROM expense_reminders WHERE expense_id = ?', net.id));
  press('Modifica', dialog()!);
  await window_('Importo');
  assert.ok(!said().includes('Da quando vale il prezzo nuovo'));
  fill('Importo', '45,50', dialog()!);
  assert.ok(said().includes('Dal prossimo rinnovo, 5 gennaio 2027'));
  press('Salva', dialog()!);
  await window_('45,50 € dal 5 gennaio 2027');
  assert.match(said(), /120,00 €, 3 volte/, 'i mesi passati restano come sono');
  assert.deepEqual(writes().map(({ method, body }) => [method, body]), [['PUT', { days: 3 }], ['PATCH', { amount: 4550, amount_from: '2027-01-05', rev: 1 }]]);

  press('Concludi', dialog()!);
  await window_('Concludere l\'abbonamento?');
  press('Concludi', dialog()!);
  await window_('Riattiva');
  press('Chiudi', dialog()!);
  await shows('Conclusi (1)');
  assert.ok(text().includes('Nessun abbonamento in corso.'));

  press('Nuovo abbonamento');
  await window_('Chi contribuisce');
  fill('Che abbonamento è', 'Palestra', dialog()!);
  fill('Importo', '600', dialog()!);
  set(byId(`c-class_id-${house}`), true);
  fill('Si ripete', 'Ogni anno', dialog()!);
  press('Aggiungi', dialog()!);
  await until('aggiunto', () => !dialog() && text().includes('Palestra'));
  assert.match(flat(text()), /50,00 €\s*al mese\n600,00 € all'anno/, 'una volta l\'anno, diviso su dodici mesi');
});

test('chi vede le spese lo sceglie chi amministra: agli altri non compare nemmeno la voce', async (t) => {
  const { nass, anna, marco, sofia, house, add } = await home(t);
  const oil = await add(marco, 'Olio', 5000, '2026-12-10', { people: [marco.id, sofia.id] });
  const entry = () => byId('menu').all('a').find((link) => link.getAttribute('href') === '#/spese')!.parentElement!;
  await openWeb(t, nass, sofia, '#/spese');
  assert.deepEqual([page.location.hash, entry().hidden], ['#/file', true], 'anche se ha contribuito');

  await anna.ok(200, 'PUT', `/admin/classes/${house}/grants`, { grants: [{ user_id: sofia.id, view: true, add: false, edit: 'none', delete: 'none' }] });
  await until('compare', () => !entry().hidden);
  await go('#/spese');
  await shows('1 movimento');
  assert.ok(!text().includes('Nuova spesa'), 'guarda soltanto');
  page.location.hash = `#/spese?spesa=${oil.id}`;
  await window_('Chi ha contribuito');
  assert.equal(page.location.hash, '#/spese');
  assert.ok(!said().includes('Modifica') && !said().includes('Elimina') && said().includes('Segnala a chi amministra'));
  press('Segnala a chi amministra', dialog()!);
  await window_('Invia');
  fill('Altro', true, dialog()!);
  press('Invia', dialog()!);
  await until('inviata', () => nass.ctx.db.get("SELECT 1 FROM activity WHERE action = 'report.expense'"));

  await until('una finestra sola', () => !said().includes('Invia'));
  expected.add('GET /expenses/… 404');
  await anna.ok(204, 'DELETE', `/expenses/${oil.id}`);
  await window_('Questa spesa non c\'è più');
  press('Chiudi', dialog()!);
  await shows('Nessuna spesa');
  await anna.ok(200, 'PUT', `/admin/classes/${house}/grants`, { grants: [{ user_id: sofia.id, view: false, add: false, edit: 'none', delete: 'none' }] });
  await until('di nuovo fuori', () => page.location.hash === '#/file' && entry().hidden);
});

test('senza classi chi amministra trova l\'invito a crearne una, e una classe delle spese nasce senza che altri la vedano', async (t) => {
  clock(t, NOW);
  const nass = await startNass(t);
  const [anna, marco] = [nass.user('anna', { role: 'admin' }), nass.user('marco')];
  await openWeb(t, nass, anna, '#/spese');
  await shows('Tieni d\'occhio le spese');
  assert.ok(!text().includes('Nuova spesa'));
  await go('#/classi/nuova?area=expenses');
  assert.ok(text().includes('Nuova classe per le spese') && !text().includes('Sottoclassi'));
  fill('Nome', 'Casa');
  press('Crea classe');
  await toast('Classe creata');
  const { body } = writes()[0]!;
  assert.deepEqual([body.area, body.default_grant.view], ['expenses', false]);
  await until('l\'elenco', () => page.location.hash === '#/classi' && text().includes('Classi delle spese'));
  assert.deepEqual([(await anna.ok<any>(200, 'GET', '/bootstrap')).expense_classes.length, (await marco.ok<any>(200, 'GET', '/bootstrap')).expense_classes.length], [1, 0]);

  // Dai permessi, una colonna in più.
  await go('#/permessi');
  assert.ok(text().includes('Spese'));
  await go('#/spese');
  await hides('Tieni d\'occhio le spese');
  assert.ok(text().includes('Nuova spesa'));
});
