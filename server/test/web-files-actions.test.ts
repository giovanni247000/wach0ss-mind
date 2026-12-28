import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanName } from '../src/core/names.ts';
import { Random, addFile } from './file-help.ts';
import { startNass, type Client, type Nass } from './help.ts';
import { check, control, fill, page, pause, press, set, until } from './web-dom.ts';
import { byId, calls, expected, network, shows, text, toast, writes } from './web-real.ts';
import { entries, load, offline, openDesk, refusing, settled, windowed } from './web-viewer-desk.ts';

// Le azioni sui file e sulle cartelle: che cosa si chiede prima, che cosa parte, che cosa si dice dopo, e «Annulla». Il server è vero.

const { document } = page;
const messages = () => byId('messaggi');
const files = (client: Client, names: string[], options: Record<string, unknown> = {}) => Promise.all(names.map((name) => client.upload(name, `contenuto di ${name}`, options)));
const placeOf = async (client: Client, id: string) => {
  const { placed, folder_id: folder } = await client.ok(200, 'GET', `/files/${id}`);
  return placed ? folder : 'da sistemare';
};
/** Ciò che è partito, senza gli elenchi di file: `move ×500`. */
const sent = () => writes().map(({ method, path, body }) => (path === '/files/batch' ? `${body.op}${body.mode ? ` ${body.mode}` : ''} ×${body.ids.length}` : `${method} ${path.replace(/[0-9a-z]{26}/g, '…')}`));

/** Uno studio con chi lo amministra e un'altra persona: una classe che usano tutti e due, una che la seconda può solo guardare, una personale. */
async function studio(t: Parameters<typeof startNass>[0]): Promise<{ nass: Nass; anna: Client; marco: Client; work: string; seen: string; own: string }> {
  const nass = await startNass(t);
  const [anna, marco] = [nass.user('anna', { role: 'admin' }), nass.user('marco')];
  return {
    nass, anna, marco, work: nass.klass('files', 'Lavoro', { [marco.id]: 'vaoo' }), seen: nass.klass('files', 'Bandi', { [marco.id]: 'v---' }),
    own: nass.klass('files', 'Diario', { [marco.id]: 'vaoo' }, { scope: 'personal' }),
  };
}

// ---------------------------------------------------------------- Le regole, da sole

test('un nome si ripulisce come fa il server, e l\'estensione riscritta non raddoppia', async () => {
  const names = await load('names');
  const hard = ['  ..nascosto.txt. ', 'a/b\\c.pdf', 'e\u0301te\u0301.pdf', 'fattura\u202efdp.exe', '...', ' ', '', `${'👨‍👩‍👧‍👦'.repeat(40)}.jpeg`, `${'x'.repeat(250)}.pdf`, 'senza estensione', 'Bolletta 03.2024', 'a\nb.txt', '.gitignore', 'x.'.repeat(120), '<img src=x onerror=alert(1)>.txt'];
  for (const name of hard) assert.equal(names.cleanName(name), cleanName(name), JSON.stringify(name));
  for (const [typed, ext, wanted] of [['b.pdf', 'pdf', 'b.pdf'], ['b.PDF', 'pdf', 'b.pdf'], ['b', 'pdf', 'b.pdf'], ['Bolletta 03.2024', 'pdf', 'Bolletta 03.2024.pdf'], [' .. ', 'pdf', ''], ['b', '', 'b'], ['a/b', 'txt', 'a-b.txt']]) {
    assert.equal(names.typedName(typed, ext), wanted, `${typed} + ${ext}`);
  }
});

test('il nome previsto dal modello è quello che dà il server, anche per un file delle 23:30', async (t) => {
  const nass = await startNass(t);
  const marco = nass.user('marco');
  const late = new Date(2027, 0, 31, 23, 30).getTime();
  const desk = await openDesk(t, nass, marco);
  const { templateName, suggestedName } = await load('files/action-names');
  const { api } = await load('api');
  const templates = ['{data} {nome}', '{classe}/{utente} {anno}-{mese} {nome} {altro}', '{nome}', '  {data}  ', '..{nome}..'];
  const classes = templates.map((template, i) => nass.klass('files', `Classe ${i}`, { [marco.id]: 'vaoo' }, { template }));
  await desk.rights();
  for (const id of classes) for (const name of ['Bolletta.pdf', 'senza estensione', '{data} {nome}.txt', `${'lungo '.repeat(40)}.tar.gz`]) {
    const file = await marco.upload(name, 'x', { modified_at: late });
    const saved = await api.patch(`/files/${file.id}`, { class_ids: [id] });
    assert.equal(templateName(desk.context, file, id), saved.name);
  }
  // A chi rinomina un file che segue già il modello non si propone di mettere la data due volte.
  const item = { name: '2025-03-01 Bolletta.pdf', modified_at: late, owner_id: marco.id };
  assert.equal(suggestedName(desk.context, item, classes[0]), '2027-01-31 Bolletta.pdf');
  assert.equal(suggestedName(desk.context, { ...item, name: 'Bolletta.pdf' }, classes[0]), '2027-01-31 Bolletta.pdf');
  assert.equal(suggestedName(desk.context, item, 'altra'), '');
  writes();
});

test('la pagina prevede ciò che il server rifiuta quando si cambiano le classi', async (t) => {
  const nass = await startNass(t);
  const random = new Random(7);
  const [anna, marco, sofia] = [nass.user('anna', { role: 'admin' }), nass.user('marco'), nass.user('sofia')];
  const classes = (['shared', 'shared', 'shared', 'personal', 'personal'] as const).map((scope, i) => nass.klass('files', `C${i}`, {}, { scope }));
  const desk = await openDesk(t, nass, marco);
  const { refusal, canGoBack } = await load('files/action-classes');
  let [accepted, refused, back] = [0, 0, 0];
  for (let round = 0; round < 40; round++) {
    for (const id of classes) nass.grant(marco.id, id, `${random.chance(0.85) ? 'v' : '-'}${random.chance(0.6) ? 'a' : '-'}${random.pick(['-', 'o', '*'])}${random.pick(['-', 'o', '*'])}`);
    const person = random.chance(0.1) ? anna : marco;
    const rights = (await person.get('/bootstrap')).body;
    for (let i = 0; i < 12; i++) {
      const id = nass.file(random.chance(0.6) ? marco.id : sofia.id, `f${round}-${i}.txt`, random.shuffle(random.some(classes, 0.35)));
      const { status, body: item } = await person.get(`/files/${id}`);
      if (status !== 200) continue;
      const after = random.shuffle(random.some(classes, 0.45));
      const said = refusal(rights, item, after);
      const reply = await person.patch(`/files/${id}`, { class_ids: after });
      assert.equal(said === '', reply.status === 200, `${JSON.stringify({ before: item.class_ids, after, own: item.owner_id === person.id, said, reply: reply.body, grants: rights.classes })}`);
      if (reply.status !== 200) refused++;
      else {
        accepted++;
        // «Annulla» compare solo se il server lo accetterebbe.
        const isPossible = canGoBack(rights, item, after);
        const returned = item.class_ids.length ? await person.patch(`/files/${id}`, { class_ids: item.class_ids }) : null;
        assert.equal(isPossible, returned?.status === 200, `ritorno ${JSON.stringify({ before: item.class_ids, after, own: item.owner_id === person.id, reply: returned?.body })}`);
        if (isPossible) back++;
      }
    }
  }
  assert.ok(accepted > 40 && refused > 40 && back > 20, `troppo pochi casi: ${accepted} accettati, ${refused} rifiutati, ${back} tornati`);
  desk.leave();
});

test('le classi di più file: da alcuni a tutti, a nessuno, a tutti', async (t) => {
  const { nass, marco, work, seen, own } = await studio(t);
  const desk = await openDesk(t, nass, marco);
  const { Selection, consequence } = await load('files/action-classes');
  const file = (id: string, classIds: string[], ownerId = marco.id) => ({ id, name: id, class_ids: classIds, owner_id: ownerId, can: { edit: true } });
  const [a, b] = [file('a', [work]), file('b', [work, own])];
  const two = new Selection([a, b]);
  assert.deepEqual([work, seen, own].map((id) => two.mark(id)), ['all', 'none', 'some']);
  const steps = [];
  for (let i = 0; i < 4; i++) {
    two.toggle(own);
    steps.push([two.mark(own), two.added.length, two.removed.length]);
  }
  assert.deepEqual(steps, [['all', 1, 0], ['none', 0, 1], ['all', 1, 0], ['none', 0, 1]]);
  two.toggle(work);
  assert.ok(two.isIncomplete, 'resterebbero senza classi');
  assert.deepEqual([two.canToggle(seen, desk.context), two.canToggle(own, desk.context)], [false, true], 'in Bandi non può aggiungere; ciò che ha appena cambiato lo può rimettere');

  const one = new Selection([b]);
  assert.equal(one.isChanged, false);
  one.main = own;
  assert.deepEqual([one.result(b), one.isChanged], [[own, work], true], 'anche solo la principale è un cambiamento');
  one.toggle(own);
  assert.deepEqual(one.result(b), [work], 'la principale tolta non torna');

  // Che cosa cambia per gli altri.
  const say = (items: any[], ...ids: string[]) => {
    const selection = new Selection(items);
    for (const id of ids) selection.toggle(id);
    const { title, text: about, confirm } = consequence(desk.context, selection) ?? {};
    return title && `${title}. ${about} ${confirm}`;
  };
  const anna = nass.ctx.db.get<{ id: string }>('SELECT id FROM users WHERE username = ?', 'anna')!.id;
  assert.equal(say([a], own), 'Diventa privato. Lo vedrete solo tu e chi amministra il server. Rendi privato');
  assert.equal(say([a, file('c', [work])], own), '2 file diventano privati. Li vedrete solo tu e chi amministra il server. Rendi privati');
  assert.equal(say([file('d', [work], anna)], own), 'Diventa privato. Lo vedranno solo Anna e chi amministra il server. Rendi privato');
  assert.equal(say([a, file('d', [work], anna)], own), '2 file diventano privati. Ognuno lo vedrà solo chi lo ha caricato, e chi amministra il server. Rendi privati');
  assert.equal(say([b], own), 'Diventa visibile ad altri. Lo vedrà chi può vedere Lavoro. Rendi visibile');
  assert.equal(say([b], own, seen), 'Diventa visibile ad altri. Lo vedrà chi può vedere Lavoro o Bandi. Rendi visibile');
  assert.equal(say([file('e', [])], work), undefined, 'un file senza classi: farlo vedere è lo scopo');
  assert.equal(say([a], seen), undefined);
});

// ---------------------------------------------------------------- I menu

test('ogni menu ha solo ciò che si può fare', async (t) => {
  const { nass, anna, marco, work, seen, own } = await studio(t);
  const folder = (await marco.ok(201, 'POST', '/folders', { name: 'Casa' })).id;
  const id = addFile(nass, marco.id, 'mio.txt', [work], { folder });
  addFile(nass, marco.id, 'fuori.txt', [work], { folder: null });
  nass.file(anna.id, 'di anna.pdf', [seen]);
  nass.file(marco.id, 'brano.mp3', [work], { media: { title: 'Brano' } });
  nass.file(anna.id, 'di anna in lavoro.txt', [work]);
  const options = { open: () => {}, info: () => {}, select: () => {} };
  const desk = await openDesk(t, nass, marco);
  const menu = (name: string, more = options) => entries(desk.actions.menu(desk.item(name), more));
  const change = ['Rinomina', 'Cambia classi', 'Carica una nuova versione', 'Sposta'];
  assert.deepEqual(menu('mio.txt'), ['Apri', 'Informazioni', 'Seleziona', '-', ...change, 'Togli da “Casa”', '-', 'Scarica', '-', 'Elimina']);
  assert.deepEqual(menu('fuori.txt', { open: () => {} } as typeof options), ['Apri', '-', ...change, 'Rimetti in Da sistemare', '-', 'Scarica', '-', 'Elimina']);
  assert.deepEqual(menu('di anna.pdf'), ['Apri', 'Informazioni', 'Seleziona', '-', 'Sposta', '-', 'Scarica', '-', 'Segnala a chi amministra'], 'sola lettura');
  assert.deepEqual(menu('di anna in lavoro.txt'), menu('di anna.pdf'), 'in Lavoro cambia solo i suoi');
  assert.deepEqual(menu('brano.mp3').slice(0, 5), ['Riproduci', 'Riproduci dopo', 'Aggiungi in coda', 'Informazioni', 'Seleziona']);
  const track = desk.actions.menu(desk.item('brano.mp3'), options);
  for (const entry of track.slice(1, 3)) entry.run();
  desk.actions.menu(desk.item('mio.txt'), options).find((entry: any) => entry.label === 'Carica una nuova versione').run();
  assert.deepEqual(desk.asked, ['dopo: brano.mp3', 'in coda: brano.mp3', 'nuova versione: mio.txt']);
  desk.context.me.can.music = false;
  assert.equal(menu('brano.mp3')[0], 'Apri', 'senza la musica un audio si apre come gli altri');

  assert.deepEqual(entries(desk.actions.folderMenu(desk.folders[0])), ['Rinomina', 'Classe automatica', 'Sposta', 'Scarica', '-', 'Elimina cartella']);
  desk.context.classes = desk.context.classes.filter((klass: any) => klass.id === seen);
  assert.deepEqual(entries(desk.actions.folderMenu(desk.folders[0])), ['Rinomina', 'Sposta', 'Scarica', '-', 'Elimina cartella'], 'senza classi in cui aggiungere');

  // Nel cestino: chi amministra può sempre, chi possiede il file se può eliminarlo.
  await marco.ok(200, 'POST', '/files/batch', { op: 'trash', ids: [id] });
  const { fileEntries } = await load('files/action-menu');
  const [mine] = (await marco.get('/trash')).body.items;
  const trash = (context: any, item: any) => entries(fileEntries({ context, folders: () => [], actions: desk.actions }, item, { open: () => {} }));
  assert.deepEqual(trash(desk.context, mine), ['Apri', '-', 'Ripristina', '-', 'Elimina per sempre']);
  assert.deepEqual(trash(desk.context, { ...mine, owner_id: anna.id }), ['Apri', '-', 'Ripristina']);
  assert.deepEqual(trash({ ...desk.context, me: { ...desk.context.me, role: 'admin' } }, { ...mine, owner_id: own }), ['Apri', '-', 'Ripristina', '-', 'Elimina per sempre']);
  const asAdmin = { ...desk.context, me: { ...desk.context.me, id: anna.id, role: 'admin' } };
  assert.ok(!entries(fileEntries({ context: asAdmin, folders: () => [], actions: desk.actions }, desk.item('di anna.pdf'), options)).includes('Segnala a chi amministra'));
});

// ---------------------------------------------------------------- Un file

test('rinominare: l\'estensione resta fuori, l\'errore si legge nella finestra, senza cambiamenti non parte niente', async (t) => {
  const { nass, anna, marco, work } = await studio(t);
  const [file] = await files(marco, ['a.pdf'], { class_ids: [work] });
  const desk = await openDesk(t, nass, marco);
  let done = desk.actions.rename(desk.item('a.pdf'));
  const box = await windowed('Rinomina');
  const field = control('Nome', box);
  assert.deepEqual([field.value, box.querySelector('.name-ext')!.textContent, document.activeElement === field], ['a', '.pdf', true]);
  assert.ok(text().includes('Il nome cambia per tutti quelli che vedono il file.'));
  check();
  set(field, ' .. ');
  press('Salva');
  await shows('Scrivi un nome.');
  assert.deepEqual(writes(), []);
  set(field, 'b.pdf');
  network.intercept = (method) => (method === 'PATCH' ? refusing(507, 'disk_full', 'Il disco del server è quasi pieno. Avvisa chi lo amministra.') : undefined);
  expected.add('PATCH /files/… 507');
  press('Salva');
  await shows('Il disco del server è quasi pieno. Avvisa chi lo amministra.');
  assert.equal(field.value, 'b.pdf', 'ciò che si è scritto resta');
  network.intercept = null;
  press('Salva');
  press('Salva');
  await done;
  await settled();
  assert.deepEqual(writes().map(({ body, status }) => [body, status]), [[{ name: 'b.pdf' }, 507], [{ name: 'b.pdf' }, 200]], 'un clic doppio non salva due volte, e non diventa b.pdf.pdf');
  assert.equal((await anna.get(`/files/${file!.id}`)).body.name, 'b.pdf');
  assert.equal(desk.reloads, 1);
  assert.equal(messages().textContent, '', 'nessun avviso: il nome nuovo si vede');

  await desk.reload();
  done = desk.actions.rename(desk.item('b.pdf'));
  await windowed('Rinomina');
  press('Salva');
  await done;
  assert.deepEqual([writes(), desk.reloads], [[], 1], 'lo stesso nome non è un cambiamento');
});

test('rinominare un file della sua classe con un modello: si può tornare al nome previsto', async (t) => {
  const { nass, marco } = await studio(t);
  const bills = nass.klass('files', 'Bollette', { [marco.id]: 'vaoo' }, { template: '{data} {nome}' });
  await marco.upload('Luce.pdf', 'x', { class_ids: [bills], modified_at: new Date(2026, 11, 4, 9).getTime() });
  const desk = await openDesk(t, nass, marco);
  const done = desk.actions.rename(desk.item('2026-12-04 Luce.pdf'));
  const box = await windowed('Rinomina');
  assert.ok(!text().includes('Con il modello'), 'il nome lo segue già');
  set(control('Nome', box), 'Gas');
  await shows('Con il modello di Bollette: “2026-12-04 Gas.pdf”');
  press('Usa questo nome');
  assert.equal(control('Nome', box).value, '2026-12-04 Gas');
  assert.ok(!text().includes('Con il modello'));
  press('Salva');
  await done;
  assert.deepEqual(writes().map(({ body }) => body), [{ name: '2026-12-04 Gas.pdf' }]);
});

// ---------------------------------------------------------------- Le classi

test('le classi di un file: la principale, chi lo vedrà dopo, l\'errore nella finestra, e «Annulla» solo se si può', async (t) => {
  const { nass, anna, marco, work, own } = await studio(t);
  const [file] = await files(marco, ['nota.txt'], { class_ids: [work, own] });
  const desk = await openDesk(t, nass, marco);
  const open = async () => {
    const done = desk.actions.classify([desk.item('nota.txt')]);
    return { done, box: await windowed('Classi') };
  };
  let { done, box } = await open();
  assert.ok(box.textContent.includes('nota.txt'));
  assert.ok(!box.textContent.includes('Bandi'), 'una classe in cui non può aggiungere, e che il file non ha');
  assert.deepEqual([control('Lavoro', box).checked, control('Diario', box).checked], [true, true]);
  await shows('Diario: la vedi tu e chi amministra il server');
  check();
  // Prima la principale: è la prima di `class_ids`.
  fill('Classe principale', 'Diario', box);
  press('Salva', box);
  await done;
  await toast('Classi aggiornate');
  assert.deepEqual(writes().map(({ method, body }) => [method, body]), [['PATCH', { class_ids: [own, work], subclass_ids: [] }]]);
  assert.deepEqual(desk.left, [[]]);

  // Tolta la personale ne resta una condivisa: prima si dice chi lo vedrà.
  await desk.reload();
  ({ done, box } = await open());
  control('Diario', box).checked = false;
  control('Diario', box).fire('change');
  assert.ok(!text().includes('Classe principale'), 'con una classe sola non c\'è da scegliere');
  press('Salva', box);
  let warning = await windowed('Diventa visibile ad altri');
  assert.ok(warning.textContent.includes('Lo vedrà chi può vedere Lavoro.'));
  press('Annulla', warning);
  await until('l\'avviso si chiude', () => !text().includes('Diventa visibile'));
  assert.deepEqual(writes(), []);
  press('Salva', box);
  warning = await windowed('Diventa visibile ad altri');
  // Intanto chi amministra gli ha tolto il permesso: il motivo si legge dove si è scelto.
  nass.grant(marco.id, own, 'vao-');
  expected.add('PATCH /files/… 403');
  press('Rendi visibile', warning);
  await until('il rifiuto', () => box.textContent.includes('Non puoi togliere questo file da una delle sue classi.'));
  nass.grant(marco.id, own, 'vaoo');
  press('Salva', box);
  press('Rendi visibile', await windowed('Diventa visibile ad altri'));
  await done;
  assert.deepEqual((await anna.get(`/files/${file!.id}`)).body.class_ids, [work]);
  writes();
  press('Annulla', messages());
  await until('annullato', () => calls.some(({ status }) => status === 200));
  assert.deepEqual(writes().map(({ body }) => body), [{ op: 'classify', class_ids: [own, work], subclass_ids: [], mode: 'replace', ids: [file!.id] }]);
  assert.deepEqual((await marco.get(`/files/${file!.id}`)).body.class_ids, [own, work]);

  // Senza classi non si salva.
  await desk.reload();
  ({ done, box } = await open());
  for (const name of ['Lavoro', 'Diario']) set(control(name, box), false);
  await until('il motivo', () => box.textContent.includes('Scegli almeno una classe.'));
  press('Salva', box);
  await pause();
  assert.deepEqual(writes(), []);
  press('Annulla', box);
  await done;
});

test('la prima classe di un file: nessun avviso, il nome che prenderà, e non si può annullare', async (t) => {
  const { nass, marco } = await studio(t);
  const bills = nass.klass('files', 'Bollette', { [marco.id]: 'vaoo' }, { template: '{anno} {nome}' });
  const file = await marco.upload('Luce.pdf', 'x', { modified_at: new Date(2026, 5, 1).getTime() });
  const desk = await openDesk(t, nass, marco);
  const done = desk.actions.classify([desk.item('Luce.pdf')], bills);
  const box = await windowed('Classi');
  assert.ok(control('Bollette', box).checked, 'la classe su cui è stato lasciato è già scelta');
  await shows('Verrà salvato come “2026 Luce.pdf”.');
  press('Salva', box);
  await done;
  assert.ok(messages().textContent.includes('Classi aggiornate') && !messages().textContent.includes('Annulla'));
  assert.equal((await marco.get(`/files/${file.id}`)).body.name, '2026 Luce.pdf');
  writes();
});

test('le classi di più file: prima si aggiunge e poi si toglie, e chi è rifiutato resta scelto', async (t) => {
  const { nass, anna, marco, work, seen } = await studio(t);
  const plans = nass.klass('files', 'Progetti', { [marco.id]: 'vaoo' });
  const [a, b] = await files(marco, ['a.txt', 'b.txt'], { class_ids: [work] });
  await marco.upload('c.txt', 'x', { class_ids: [work, plans] });
  nass.file(anna.id, 'di anna.txt', [seen]);
  const desk = await openDesk(t, nass, marco);
  const all = ['a.txt', 'b.txt', 'c.txt', 'di anna.txt'].map(desk.item);
  const done = desk.actions.classify(all);
  const box = await windowed('Classi');
  assert.ok(box.textContent.includes('3 file'), 'quello che non può cambiare non conta');
  await shows('1 file non lo puoi modificare e resta com\'è.');
  assert.ok(text().includes('Le classi tratteggiate le hanno solo alcuni dei file: sceglile per darle a tutti.'));
  assert.deepEqual([control('Lavoro', box).checked, (control('Progetti', box) as any).indeterminate], [true, true]);
  assert.ok(!text().includes('Classe principale'));
  check();
  set(control('Lavoro', box), false);
  await until('il motivo', () => box.textContent.includes('Ogni file deve avere almeno una classe.'));
  set(control('Progetti', box), true);
  assert.ok(!box.textContent.includes('Ogni file deve avere'));
  // Intanto un file è stato eliminato da un altro dispositivo.
  await marco.ok(200, 'POST', '/files/batch', { op: 'trash', ids: [b!.id] });
  press('Salva', box);
  const refusal = await windowed('“b.txt” non ha cambiato classi');
  assert.ok(refusal.textContent.includes('File non trovato.'), refusal.textContent);
  assert.deepEqual(writes().map(({ body }) => [body.op, body.mode, body.class_ids, body.ids.length]), [['classify', 'add', [plans], 3], ['classify', 'remove', [work], 2]], 'al contrario resterebbero un attimo senza classi');
  assert.equal(messages().textContent, '', 'sotto la finestra non si leggerebbe');
  press('OK');
  await done;
  assert.ok(messages().textContent.includes('Classi aggiornate per 2 file'));
  assert.deepEqual(desk.left, [[b!.id]]);
  assert.equal(desk.busy.size, 0);
  assert.deepEqual((await marco.get(`/files/${a!.id}`)).body.class_ids, [plans]);
});

test('se mentre si sceglie si perde una classe la scelta riparte da zero', async (t) => {
  const { nass, marco, own } = await studio(t);
  await files(marco, ['nota.txt']);
  const desk = await openDesk(t, nass, marco);
  const done = desk.actions.classify([desk.item('nota.txt')]);
  const box = await windowed('Classi');
  for (const name of ['Lavoro', 'Diario']) set(control(name, box), true);
  nass.grant(marco.id, own, 'v-oo');
  await desk.rights();
  await until('la classe persa non c\'è più', () => !box.textContent.includes('Diario'));
  assert.equal(control('Lavoro', box).checked, false, 'da sola lo farebbe vedere a tutti');
  press('Salva', box);
  await until('il motivo', () => box.textContent.includes('Scegli almeno una classe.'));
  press('Annulla', box);
  await done;
  assert.deepEqual(writes(), []);
});

test('chi non può modificare niente, o non ha nemmeno una classe, legge perché', async (t) => {
  const { nass, anna, marco, seen } = await studio(t);
  const sofia = nass.user('sofia');
  nass.file(anna.id, 'bando.pdf', [seen]);
  await files(sofia, ['mio.txt']);
  let desk = await openDesk(t, nass, marco);
  await desk.actions.classify([desk.item('bando.pdf')]);
  await toast('Non hai il permesso di modificare questo file.');
  await desk.actions.trash([desk.item('bando.pdf')]);
  await toast('Non hai il permesso di eliminare questo file.');
  assert.deepEqual([writes(), document.querySelector('dialog')], [[], null]);
  desk.leave();
  desk = await openDesk(t, nass, sofia);
  const done = desk.actions.classify([desk.item('mio.txt')]);
  const box = await windowed('Classi');
  assert.ok(box.textContent.includes('Chi amministra il server non ti ha ancora dato una classe in cui aggiungere.'));
  press('Annulla', box);
  await done;
});

test('da classificare: la classe si dà senza domande, e si dice dove sono finiti', async (t) => {
  const { nass, marco, work, seen } = await studio(t);
  await files(marco, ['uno.txt', 'due.txt', 'tre.txt']);
  const desk = await openDesk(t, nass, marco);
  await desk.actions.assign([desk.item('uno.txt'), desk.item('due.txt')], [work]);
  await toast('2 file in Lavoro');
  await desk.actions.assign([desk.item('tre.txt')], [work]);
  assert.ok(messages().textContent.includes('“tre.txt” è in Lavoro') && !messages().textContent.includes('Annulla'));
  assert.deepEqual(sent(), ['classify replace ×2', 'classify replace ×1']);
  await desk.actions.assign([desk.item('tre.txt')], [seen]);
  await toast('Non puoi mettere file in questa classe.');
  assert.equal(document.querySelector('dialog'), null, 'un file solo: basta un avviso');
  assert.deepEqual(desk.left, [[], [], [desk.item('tre.txt').id]]);
});

// ---------------------------------------------------------------- Spostare

test('spostare un file: si sceglie dove, e «Annulla» lo rimette dov\'era', async (t) => {
  const { nass, marco, work } = await studio(t);
  const [house, bills] = [(await marco.ok(201, 'POST', '/folders', { name: 'Casa' })).id, (await marco.ok(201, 'POST', '/folders', { name: 'Bollette' })).id];
  const id = addFile(nass, marco.id, 'luce.txt', [work], { folder: house });
  const desk = await openDesk(t, nass, marco);
  const done = desk.actions.move([desk.item('luce.txt')]);
  const box = await windowed('Sposta il file');
  assert.ok(box.textContent.includes('luce.txt'));
  await shows('È già qui: scegli un\'altra cartella.');
  check();
  fill('Bollette', true, box);
  assert.ok(!text().includes('È già qui'));
  press('Sposta qui', box);
  await done;
  assert.equal(await placeOf(marco, id), bills);
  assert.ok(messages().textContent.includes('Spostato in Bollette'));
  press('Annulla', messages());
  await until('annullato', () => desk.reloads === 2);
  assert.equal(await placeOf(marco, id), house);
  assert.deepEqual(sent(), ['move ×1', 'move ×1']);

  // Chi è già lì non si sposta, e di chi era da sistemare lo si ricorda.
  await desk.reload();
  await desk.actions.move([desk.item('luce.txt')], house);
  assert.deepEqual([sent(), messages().textContent], [[], '']);
  await desk.actions.unplace([desk.item('luce.txt')]);
  assert.equal(await placeOf(marco, id), 'da sistemare');
  assert.ok(messages().textContent.includes('Tornato in Da sistemare'));
  await desk.reload();
  await desk.actions.move([desk.item('luce.txt')], null);
  assert.ok(messages().textContent.includes('Spostato in Le mie cartelle'));
  assert.equal(await placeOf(marco, id), null);
  press('Annulla', messages());
  await until('annullato', () => desk.reloads === 5);
  assert.equal(await placeOf(marco, id), 'da sistemare');

  // La cartella di arrivo è appena sparita: il rifiuto vale per tutta la richiesta.
  await marco.ok(204, 'DELETE', `/folders/${bills}`);
  expected.add('POST /files/batch 404');
  await desk.actions.move([desk.item('luce.txt')], bills);
  await toast('Cartella non trovata.');
  assert.deepEqual(desk.left.at(-1), [id]);
});

test('600 file da posti diversi: due richieste, un avviso solo, e «Annulla» rimette ognuno dov\'era', async (t) => {
  const { nass, marco, work } = await studio(t);
  const [from, to] = [(await marco.ok(201, 'POST', '/folders', { name: 'Vecchie' })).id, (await marco.ok(201, 'POST', '/folders', { name: 'Nuove' })).id];
  const places = [from, null, undefined];
  const ids = Array.from({ length: 600 }, (_, i) => addFile(nass, marco.id, `foto ${i}.txt`, [work], { folder: places[i % 3] }));
  const desk = await openDesk(t, nass, marco);
  const items = ids.map((id, i) => ({ id, name: `foto ${i}.txt`, placed: places[i % 3] !== undefined, folder_id: places[i % 3] ?? null }));
  writes();
  const done = desk.actions.move(items, to);
  assert.equal(desk.busy.size, 600, 'intanto si vedono sbiaditi');
  // Una seconda volta, mentre la prima è in viaggio, non parte niente.
  await desk.actions.move(items, null);
  await done;
  assert.deepEqual(sent(), ['move ×500', 'move ×100']);
  assert.deepEqual([messages().children.length, desk.busy.size, desk.left], [1, 0, [[]]]);
  assert.ok(messages().textContent.includes('600 file spostati in Nuove'));
  press('Annulla', messages());
  await until('annullato', () => desk.reloads === 2);
  assert.deepEqual(sent(), ['move ×200', 'move ×200', 'unplace ×200']);
  const now = nass.ctx.db.all<{ folder_id: string | null; n: number }>('SELECT folder_id, count(*) AS n FROM placements WHERE user_id = ? GROUP BY folder_id', marco.id);
  assert.deepEqual(new Map(now.map((row) => [row.folder_id, row.n])), new Map([[null, 200], [from, 200]]));
});

test('la rete cade a metà: si dice che cosa è rimasto indietro, e resta scelto', async (t) => {
  const { nass, marco, work } = await studio(t);
  const folder = (await marco.ok(201, 'POST', '/folders', { name: 'Casa' })).id;
  const items = Array.from({ length: 510 }, (_, i) => ({ id: addFile(nass, marco.id, `foto ${i}.txt`, [work]), name: `foto ${i}.txt`, placed: false, folder_id: null }));
  const desk = await openDesk(t, nass, marco);
  let sentAlready = 0;
  network.intercept = (method) => (method === 'POST' && sentAlready++ ? offline() : undefined);
  const done = desk.actions.move(items, folder);
  const box = await windowed('10 file non sono stati spostati');
  assert.ok(box.textContent.includes('Il server non risponde.'), box.textContent);
  assert.deepEqual(box.all('li').map((line) => line.textContent), [...items.slice(500, 508).map(({ name }) => name), 'e altri 2'], 'il motivo una volta, poi i nomi');
  check();
  press('OK');
  await done;
  assert.ok(messages().textContent.includes('500 file spostati in Casa'));
  assert.deepEqual(desk.left, [items.slice(500).map(({ id }) => id)]);

  // Se non è riuscito niente basta un avviso.
  messages().replaceChildren();
  network.intercept = offline;
  await desk.actions.move(items.slice(500), folder);
  await toast('Il server non risponde.');
  await settled();
  network.intercept = null;
});

// ---------------------------------------------------------------- Eliminare

test('eliminare: contano solo quelli che si possono eliminare, si dice per chi spariscono, e «Annulla» li riprende', async (t) => {
  const { nass, anna, marco, work, seen, own } = await studio(t);
  const [shared, secret] = await Promise.all([marco.upload('di tutti.txt', 'x', { class_ids: [work] }), marco.upload('mio.txt', 'x', { class_ids: [own] })]);
  for (const name of ['bando 1.pdf', 'bando 2.pdf']) nass.file(anna.id, name, [seen]);
  const desk = await openDesk(t, nass, marco);
  const ask = async (names: string[], title: string) => {
    const done = desk.actions.trash(names.map(desk.item));
    return { done, box: await windowed(title) };
  };
  let { done, box } = await ask(['mio.txt'], 'Eliminare “mio.txt”?');
  assert.ok(box.textContent.includes('È un file privato. Resta nel cestino per 30 giorni, poi sparisce.'));
  assert.equal(document.activeElement.textContent, 'Annulla', 'Invio non deve bastare');
  press('Annulla', box);
  await done;
  assert.deepEqual([sent(), desk.left], [[], []], 'chi ci ripensa non perde la scelta');

  ({ done, box } = await ask(['di tutti.txt', 'mio.txt', 'bando 1.pdf', 'bando 2.pdf'], 'Eliminare 2 file?'));
  assert.ok(box.textContent.includes('I file spariranno per tutti gli utenti. Restano nel cestino per 30 giorni. 2 altri non li puoi eliminare e restano dove sono.'), box.textContent);
  check();
  press('Elimina per tutti', box);
  await done;
  assert.deepEqual(sent(), ['trash ×2']);
  assert.ok(messages().textContent.includes('2 file nel cestino'));
  assert.deepEqual((await marco.get('/trash')).body.items.length, 2);
  press('Annulla', messages());
  await until('annullato', () => desk.reloads === 2);
  assert.equal((await marco.get('/trash')).body.items.length, 0);

  // Mentre si legge la domanda uno dei due non si può più eliminare.
  ({ done, box } = await ask(['di tutti.txt', 'mio.txt'], 'Eliminare 2 file?'));
  nass.grant(marco.id, work, 'vao-');
  press('Elimina per tutti', box);
  const refusal = await windowed('“di tutti.txt” non è stato eliminato');
  assert.ok(refusal.textContent.includes('Non hai il permesso di eliminare questo file.'));
  press('OK');
  await done;
  assert.ok(messages().textContent.includes('Nel cestino'));
  assert.deepEqual(desk.left.at(-1), [], 'dopo un\'eliminazione la scelta finisce');
  assert.deepEqual([(await marco.get(`/files/${shared.id}`)).body.trashed_at, (await marco.get('/trash')).body.items.map((item: any) => item.id)], [null, [secret.id]]);
});

test('dal cestino: ripristinare, eliminare per sempre, svuotare', async (t) => {
  const { nass, anna, marco, work } = await studio(t);
  const all = await files(marco, ['a.txt', 'b.txt', 'c.txt'], { class_ids: [work] });
  await marco.ok(200, 'POST', '/files/batch', { op: 'trash', ids: all.map(({ id }) => id) });
  let desk = await openDesk(t, nass, marco, '/trash?limit=200');
  await desk.actions.restore([desk.item('a.txt')]);
  await toast('“a.txt” è tornato al suo posto');
  // Un altro l'ha già ripristinato.
  await marco.ok(200, 'POST', '/files/batch', { op: 'restore', ids: [all[1]!.id] });
  const done = desk.actions.purge([desk.item('b.txt'), desk.item('c.txt')]);
  const box = await windowed('Eliminare per sempre 2 file?');
  assert.ok(box.textContent.includes('Spariscono dal server, per tutti. Non si può annullare.'));
  press('Elimina per sempre', box);
  await windowed('“b.txt” non è stato eliminato');
  press('OK');
  await done;
  assert.deepEqual(desk.left.at(-1), [all[1]!.id]);
  assert.equal((await marco.get(`/files/${all[2]!.id}`)).status, 404);
  assert.equal(messages().textContent, '', 'che sia sparito si vede: niente avviso, e niente «Annulla»');
  desk.leave();
  writes();

  await marco.ok(200, 'POST', '/files/batch', { op: 'trash', ids: [all[0]!.id, all[1]!.id] });
  desk = await openDesk(t, nass, anna, '/trash?limit=200');
  const emptying = desk.actions.emptyTrash(2);
  const question = await windowed('Svuotare il cestino?');
  assert.ok(question.textContent.includes('2 file spariscono dal server per sempre, compresi quelli eliminati dagli altri. Non si può annullare.'));
  let release = () => {};
  network.intercept = (method) => (method === 'DELETE' ? new Promise((resolve) => (release = () => resolve(refusing(500, 'internal', 'Il server ha avuto un problema. Riprova tra poco.')))) : undefined);
  press('Svuota il cestino', question);
  await shows('Svuoto il cestino');
  expected.add('DELETE /trash 500');
  release();
  await until('il motivo, dove si guarda', () => question.textContent.includes('Il server ha avuto un problema.'));
  network.intercept = null;
  press('Svuota il cestino', question);
  await emptying;
  await toast('Cestino vuoto');
  assert.deepEqual((await anna.get('/trash')).body.items, []);
  await settled();
});

// ---------------------------------------------------------------- Cartelle

test('le cartelle: crearle, cambiarle, spostarle con «Annulla», eliminarle con ciò che contengono', async (t) => {
  const { nass, marco, work } = await studio(t);
  const desk = await openDesk(t, nass, marco);
  let making = desk.actions.newFolder(null);
  let box = await windowed('Nuova cartella');
  set(control('Nome', box), 'Casa');
  press('Crea', box);
  const house = await making;
  assert.equal(house.name, 'Casa');
  await desk.reload();
  making = desk.actions.newFolder(house.id);
  box = await windowed('Nuova cartella');
  assert.ok(box.textContent.includes('Dentro “Casa”.'));
  press('Annulla', box);
  assert.equal(await making, undefined);
  const inner = (await marco.ok(201, 'POST', '/folders', { name: 'Bollette', parent_id: house.id })).id;
  const id = addFile(nass, marco.id, 'luce.txt', [work], { folder: inner });
  await desk.reload();
  writes();

  const editing = desk.actions.editFolder(desk.folders.find((folder) => folder.id === inner), 'classes');
  box = await windowed('Classe automatica');
  assert.equal(document.activeElement?.id, `c-default_class_ids-${work}`, 'si comincia dalle classi, non dal nome');
  fill('Lavoro', true, box);
  press('Salva', box);
  await editing;
  assert.deepEqual((await marco.get('/folders')).body.items.find((folder: any) => folder.id === inner).default_class_ids, [work]);

  await desk.reload();
  const folder = (name: string) => desk.folders.find((one) => one.name === name);
  await desk.actions.moveFolder(folder('Casa'), inner);
  await desk.actions.moveFolder(folder('Bollette'), house.id);
  assert.deepEqual(sent(), ['PATCH /folders/…'], 'dentro sé stessa, o dove sta già: non parte niente');
  await desk.actions.moveFolder(folder('Bollette'), null);
  assert.ok(messages().textContent.includes('Bollette è ora in Le mie cartelle'));
  press('Annulla', messages());
  await until('annullato', () => messages().textContent.includes('Bollette è ora in Casa'));
  assert.equal((await marco.get('/folders')).body.items.find((one: any) => one.id === inner).parent_id, house.id);
  messages().replaceChildren();

  let removing = desk.actions.removeFolder(folder('Casa'));
  box = await windowed('Eliminare la cartella “Casa”?');
  assert.ok(box.textContent.includes('Spariscono anche le cartelle che contiene. I file non vengono eliminati: tornano in Da sistemare.'));
  press('Elimina cartella', box);
  await removing;
  await toast('Cartella eliminata');
  assert.deepEqual(desk.gone.map((ids) => ids.toSorted()), [[house.id, inner].toSorted()]);
  assert.equal(await placeOf(marco, id), 'da sistemare');

  // Un altro dispositivo l'ha già eliminata: era ciò che si voleva.
  expected.add('DELETE /folders/… 404');
  removing = desk.actions.removeFolder(folder('Bollette'));
  box = await windowed('Eliminare la cartella “Bollette”?');
  assert.ok(!box.textContent.includes('Spariscono anche'));
  press('Elimina cartella', box);
  await removing;
  await toast('Cartella eliminata');
  // Un nome già preso nel posto di arrivo lo dice il server.
  const [one, two] = [(await marco.ok(201, 'POST', '/folders', { name: 'Uno' })).id, (await marco.ok(201, 'POST', '/folders', { name: 'Due' })).id];
  await marco.ok(201, 'POST', '/folders', { name: 'due', parent_id: one });
  await desk.reload();
  expected.add('PATCH /folders/… 409');
  await desk.actions.moveFolder(desk.folders.find((each) => each.id === two), one);
  await toast('Qui c\'è già una cartella con questo nome.');
});

// ---------------------------------------------------------------- Scaricare

test('scaricare: un file com\'è, più file o una cartella in un archivio, e si dice se ne manca qualcuno', async (t) => {
  const { nass, marco, work } = await studio(t);
  const folder = (await marco.ok(201, 'POST', '/folders', { name: 'Casa' })).id;
  const [a, b] = await files(marco, ['a.txt', 'b.txt', 'c.txt'], { class_ids: [work], folder_id: folder });
  const desk = await openDesk(t, nass, marco);
  const links: string[] = [];
  const { api } = await load('api');
  const follow = (event: any) => event.target.tagName === 'A' && event.target.hasAttribute('download') && links.push(event.target.href);
  document.addEventListener('click', follow, { capture: true });
  t.after(() => document.removeEventListener('click', follow));
  const names = ['a.txt', 'b.txt', 'c.txt'].map(desk.item);
  await desk.actions.download([names[0]]);
  assert.equal(messages().textContent, '', 'di un file solo lo mostra il browser');
  assert.equal(await (await fetch(`${nass.base}${links[0]}`)).text(), 'contenuto di a.txt');

  await desk.actions.download(names);
  await toast('3 file in un archivio ZIP');
  assert.deepEqual(writes().at(-1)!.body, { file_ids: names.map(({ id }) => id), folder_ids: [] });
  assert.equal((await fetch(`${nass.base}${links[1]}`)).headers.get('content-type'), 'application/zip');
  // Uno è sparito nel frattempo.
  for (const op of ['trash', 'purge']) await marco.ok(200, 'POST', '/files/batch', { op, ids: [b!.id] });
  await desk.actions.download(names);
  await toast('Ne manca 1: non c\'è più.');
  await desk.actions.downloadFolder(desk.folders[0]);
  await toast('2 file in un archivio ZIP');
  assert.deepEqual(writes().at(-1)!.body, { file_ids: [], folder_ids: [folder] });
  assert.equal(links.length, 4);

  // Se il server ci mette un po' lo si dice; se rifiuta, anche.
  network.intercept = async (method, path) => {
    if (path !== '/downloads' || method !== 'POST') return undefined;
    await until('l\'attesa si dice', () => messages().textContent.includes('Preparo lo scaricamento'));
    return refusing(404, 'not_found', 'Qui non c\'è nessun file da scaricare.');
  };
  expected.add('POST /downloads 404');
  await desk.actions.downloadFolder(desk.folders[0]);
  await toast('Qui non c\'è nessun file da scaricare.');
  network.intercept = offline;
  await desk.actions.download([names[0]]);
  await toast('Il server non risponde.');
  network.intercept = null;
  assert.equal((await api.get(`/files/${a!.id}`, AbortSignal.timeout(5000))).name, 'a.txt', 'la sessione è ancora aperta');
});
