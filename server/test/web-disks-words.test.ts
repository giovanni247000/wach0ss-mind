import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { answer, CARD, disk, job, known, lacking as without, STICK } from './web-disks-help.ts';
import { installBrowser, read, type Element } from './web-dom.ts';

// Le parole dei dischi. Il server dà codici e numeri: per ognuno la pagina deve avere una frase, che dica che cosa fare a chi non sa che cosa sia un file system.

const ADMIN = join(import.meta.dirname, '../admin/js');
let words: any;
let jobs: any;
let notices: any;
let watch: any;
before(async () => {
  installBrowser(async () => Response.json({}));
  [words, jobs, notices, watch] = await Promise.all(['words', 'job-words', 'notices', 'watch'].map((name) => import(join(ADMIN, 'disks', `${name}.js`))));
});

const DAY = 24 * 60 * 60_000;
/** Un pomeriggio qualunque: le date non cambiano da un giorno all'altro. */
const NOW = new Date(2026, 11, 12, 15, 30).getTime();
const stick = (more = {}) => disk({ id: 'c1', name: 'SanDisk Ultra', kind: 'stick', size: STICK.size, about: 'Chiavetta USB da 64 GB', ...more });
const codes = [...readFileSync(join(ADMIN, '../../src/storage/protocol.ts'), 'utf8').split('export type Code =')[1]!.split('\n\n')[0]!.matchAll(/\| '(\w+)'/g)].map(([, code]) => code!);
const DETAILS: Record<string, object> = {
  too_small: { needed: 48e9, room: 12e9 }, format: { format: 'btrfs' }, busy: { by: 'copy' }, missing_program: { program: 'ntfs-3g', package: 'ntfs-3g' }, no_space: { needed: 48e9, room: 12e9 },
  fake: { claimed: 2e12, real: 64e9 }, unreadable_files: { count: 8, names: ['“IMG_2031.jpg”', 'un file privato di Marco'] },
};

test('per ogni codice dell\'aiutante c\'è una frase', () => {
  assert.ok(codes.length > 30);
  const unknown = words.whyNot({ code: 'inventato' });
  const failed = (code: string): string => {
    const { title, lines, notes } = jobs.told(answer([disk()]), job({ state: 'failed', reason: { code, ...DETAILS[code] }, can_retry: true }));
    return [title, ...lines, ...notes].join('\n');
  };
  const vague = failed('failed');
  assert.match(vague, /sudo journalctl -u nass-dischi-lavoro/);
  const said = new Map<string, string>();
  for (const code of codes) {
    const refusal = words.whyNot({ code, ...DETAILS[code] }, { disk: disk(), use: 'backup' });
    // Di certi codici si sente parlare solo quando un lavoro finisce male.
    assert.ok(code === 'failed' || refusal !== unknown || failed(code) !== vague, `per ${code} non c'è una frase`);
    const text = refusal === unknown ? failed(code) : refusal;
    assert.doesNotMatch(text, /undefined|\bnull\b|NaN|\[object/, code);
    assert.ok(![...said.values()].includes(text), `${code} dice la stessa cosa di un altro`);
    said.set(code, text);
  }
  assert.match(failed('damaged'), /Ciò che c'è su Samsung PSSD T7 è rovinato, .* nel menu di Samsung PSSD T7 scegli “Cancella tutto e usalo per Mind…”\.$/);
  // Con la parola giusta per ciò che si ha in mano.
  assert.match(words.whyNot({ code: 'read_only' }, { disk: stick() }), /^È protetta da scrittura: ci si può solo guardare dentro\. Se ha un piccolo interruttore sul fianco, spostalo e ricollegala\.$/);
  assert.match(words.whyNot({ code: 'dirty' }, { disk: stick() }), /^Windows non ha chiuso bene questa chiavetta, .* Collegala a un PC, espellila da lì e riportala qui\.$/);
  assert.equal(words.whyNot({ code: 'too_small', needed: 48e9, room: 12e9 }, { disk: disk(), use: 'archive' }), 'Per i file di Mind servono 48 GB e ne ha 12.');
  for (const by of ['job', 'copy', 'update', 'import']) assert.match(words.whyNot({ code: 'busy', by }), /spetta/);
});

test('un lavoro si racconta a ogni passo, e quando finisce', () => {
  const at = (more: object, rest: object = {}) => jobs.told(answer([disk(), stick()], rest), job(more), { free: 98e10 });
  assert.deepEqual(at({}), {
    title: 'Sposto i file su Samsung PSSD T7', lines: ['7,2 di 12 GB. Restano circa 9 minuti.'], notes: ['Puoi usare Mind e chiudere questa pagina: il lavoro continua da solo. Non staccare Samsung PSSD T7 e non spegnere il Raspberry.'],
  });
  assert.deepEqual(at({ step: 'wait' }).lines, ['Comincio tra un momento.']);
  assert.deepEqual(at({ step: 'wait' }, { copy: { state: 'running' } }).lines, ['Aspetto che finisca la copia di sicurezza. Poi comincio da solo.']);
  assert.deepEqual(at({ step: 'erase' }).lines, ['Preparo Samsung PSSD T7. Ci vuole circa un minuto.']);
  assert.deepEqual(at({ step: 'check', done: 0, total: 0, left: null, resumed: true }).lines, ['Controllo che sia arrivato tutto: calcolo quanto ci vuole.', 'È mancata la corrente. Ho ripreso da dove ero arrivato.']);
  assert.match(at({ state: 'switching', step: 'switch' }).lines[0], /^Mind si spegne e si riaccende da solo/);
  assert.match(jobs.told(answer([disk()]), job({ state: 'switching' }), { isLate: true }).lines[0], /^Ci sta mettendo più del previsto\. Aspetta ancora: i file sono al sicuro sulla scheda SD\./);

  assert.deepEqual(at({ state: 'done' }), {
    title: 'Fatto: i file di Mind ora stanno su Samsung PSSD T7', lines: ['Restano 980 GB liberi. Gli iPhone si ricollegano da soli. Lascia Samsung PSSD T7 sempre collegato.'], notes: ['Ora manca la copia di sicurezza: serve un secondo disco.'],
  });
  assert.deepEqual(at({ state: 'done' }, { last_backup_at: 1 }).notes, []);
  const backup = { kind: 'backup', disk: stick(), state: 'done' };
  assert.equal(at(backup, { copy: { state: 'running' } }).title, 'SanDisk Ultra è pronta, e la prima copia è cominciata');
  assert.equal(at(backup, { last_backup_at: 1 }).title, 'Le copie di sicurezza ora si fanno su SanDisk Ultra');
  // I file di prima stavano sulla scheda del sistema: quella non si può staccare, e non si chiama per nome.
  const cleanup = at({ kind: 'cleanup', disk: CARD, step: 'clean' });
  assert.deepEqual([cleanup.title, cleanup.notes[0]], ['Elimino i file di prima', 'Puoi usare Mind e chiudere questa pagina: il lavoro continua da solo. Non spegnere il Raspberry.']);
  assert.equal(at({ kind: 'cleanup', disk: CARD, state: 'done' }).title, 'Liberati 12 GB sulla scheda SD');
  assert.equal(at({ kind: 'cleanup', disk: CARD, state: 'done', total: 0 }).title, 'I file di prima non ci sono più');
  assert.equal(at({ kind: 'discard' }).title, 'Tolgo da Samsung PSSD T7 ciò che avevo copiato');
  assert.equal(at({ state: 'stopped', can_retry: true }).title, 'Lo spostamento è fermo');
  assert.deepEqual(at({ state: 'stopped', can_retry: false }).lines, ['Non è cambiato nulla.']);

  const failed = (reason: object, more: object = {}) => at({ state: 'failed', reason, can_retry: true, ...more });
  assert.deepEqual(failed({ code: 'unplugged' }), {
    title: 'Lo spostamento non è riuscito', notes: [],
    lines: ['I tuoi file sono al sicuro: Mind usa ancora quelli sulla scheda SD.', 'Samsung PSSD T7 si è scollegato a metà. Ricollegalo, meglio in un\'altra porta USB, e riprova: riparto da dove ero arrivato.'],
  });
  assert.match(failed({ code: 'unplugged', from: true }).lines[1], /^Non trovo più i file da copiare: il loro disco non risponde\./);
  // Se a dare problemi è proprio il disco dove stanno i file, che siano al sicuro non lo si può dire.
  for (const reason of [{ code: 'unplugged', from: true }, { code: 'disk_errors', from: true }, { code: 'unreadable_files', ...DETAILS['unreadable_files'] }]) {
    assert.equal(failed(reason).lines[0], 'Non è cambiato nulla: Mind usa ancora i file sulla scheda SD.', reason.code);
  }
  assert.match(failed({ code: 'disk_errors' }).lines[0], /^I tuoi file sono al sicuro/);
  // Staccato mentre lo si cancellava: riattaccandolo è di nuovo un disco da scegliere, e «Riprova» non c'è.
  for (const kind of ['archive', 'backup']) {
    const { lines, notes } = failed({ code: 'unplugged' }, { kind, can_retry: false });
    assert.doesNotMatch(lines.join('\n'), /riparto da dove/);
    assert.equal(lines.at(-1), 'Samsung PSSD T7 ha perso il contatto mentre lo preparavo. Collegalo direttamente al Raspberry, senza prolunghe e in un\'altra porta USB, e riprova. Se succede ancora, usa un altro disco: questo non regge.');
    assert.deepEqual(notes, ['Per riprovare chiudi questo avviso, e scegli di nuovo il disco.']);
  }
  assert.match(failed({ code: 'fake', ...DETAILS['fake'] }).lines[1], /^Samsung PSSD T7 dice di poter contenere 2 TB, ma ne contiene davvero 64 GB/);
  const lost = failed({ code: 'fake', claimed: 2e12, real: 0 }, { can_retry: false });
  assert.deepEqual([lost.lines.at(-1), lost.notes], ['Samsung PSSD T7 non conserva ciò che ci scrivo: l\'ho riletto, e non c\'era più. Di solito vuol dire che è rotto o finto: usa un altro disco.', []]);
  assert.deepEqual([failed({ code: 'unreadable_files', ...DETAILS['unreadable_files'] }).lines[1], failed({ code: 'unreadable_files', ...DETAILS['unreadable_files'] }).notes], [
    '8 file sulla scheda SD non si leggono più: “IMG_2031.jpg”, un file privato di Marco e altri 6.', ['Gli altri li posso spostare lo stesso: questi restano sulla scheda SD.']]);
  assert.match(failed({ code: 'unreadable_files', count: 1, names: ['“a.jpg”'] }).lines[1], /^1 file sulla scheda SD non si legge più: “a\.jpg”\.$/);
  // Quale dei due dischi si sta rompendo: quello dove si copia, o quello di adesso.
  assert.match(failed({ code: 'disk_errors' }).lines[1], /^Samsung PSSD T7 dà errori mentre ci scrivo\. Cambia cavo e riprova\./);
  // Una chiavetta il cavo non ce l'ha.
  assert.match(failed({ code: 'disk_errors' }, { disk: stick() }).lines[1], /^SanDisk Ultra dà errori mentre ci scrivo\. Cambia porta USB e riprova\./);
  assert.match(failed({ code: 'disk_errors', from: true }).lines[1], /^La scheda SD dà errori mentre leggo i file da spostare\. Riprova: riparto da dove ero arrivato\. .+ copia di sicurezza/);
  assert.match(failed({ code: 'changed' }, { can_retry: false }).lines[1], /^Prima che cominciassi Samsung PSSD T7 è stato staccato, o il Raspberry si è riacceso\. .+ scegli di nuovo\.$/);
  assert.match(failed({ code: 'erase_interrupted' }, { kind: 'backup', can_retry: false }).title, /^Samsung PSSD T7 non è pronto$/);
  assert.deepEqual(failed({ code: 'not_starting' }, { kind: 'adopt' }).lines, ['Non è cambiato nulla: Mind usa ancora i file che usava prima.', 'Con quei file Mind non ripartiva, quindi è tornato a quelli che usava prima.']);
});

test('i file di prima che non si riescono a eliminare: perché, e che cosa fare', () => {
  // Dopo uno spostamento: i file stanno sul disco nuovo, quelli di prima sulla scheda.
  const now = disk({ uses: ['archive'] });
  const told = (reason: object, on = CARD): { title: string; lines: string[]; notes: string[] } =>
    jobs.told(answer([now], { archive: 'd1', disks: [{ ...CARD, uses: ['system', 'previous'] }, now, disk({ id: 'v1', name: 'Vecchio', uses: ['previous'] })] }), job({ kind: 'cleanup', disk: on, state: 'failed', reason, can_retry: true }));
  assert.deepEqual(told({ code: 'unreadable_files', count: 3, names: ['“a.jpg”'] }), {
    title: 'Non sono riuscito a eliminare i file di prima', notes: [],
    lines: ['Su Samsung PSSD T7 3 file non si leggono più: “a.jpg” e altri 2. Tra i file di prima può esserci quello buono, quindi non li elimino.'],
  });
  assert.match(told({ code: 'unreadable_files', count: 1, names: ['“a.jpg”'] }).lines[0]!, /^Su Samsung PSSD T7 un file non si legge più: “a\.jpg”\./);
  // Una scheda consumata si lascia solo leggere. Da un Raspberry acceso non si toglie.
  assert.equal(told({ code: 'read_only' }).lines[0], 'Sulla scheda SD non si può più scrivere, e nemmeno eliminare. Riavvia il Raspberry e riprova. Se succede ancora, si sta rompendo.');
  assert.match(told({ code: 'read_only' }, disk({ id: 'v1', name: 'Vecchio' })).lines[0]!, /^Su Vecchio non si può più scrivere, e nemmeno eliminare\. Staccalo, riattaccalo e riprova\./);
  assert.match(told({ code: 'unplugged' }).lines[0]!, /^Uno dei due dischi non risponde/);
  assert.match(told({ code: 'disk_errors' }).lines[0]!, /^Uno dei due dischi dà errori/);
  assert.match(told({ code: 'failed' }).lines[0]!, /journalctl/);
});

test('quando Mind sta per spegnersi apposta lo si sa prima, e a una rete che cade non si dà quella colpa', (t) => {
  let now = NOW;
  t.mock.method(Date, 'now', () => now);
  const live = { expected: null as string | null };
  const isExpected = (more: object, id = 'j1'): boolean => {
    watch.heed(live, answer([disk()], { job: job({ id, ...more }) }));
    assert.equal(live.expected !== null, watch.isLeaving());
    return live.expected?.startsWith('Mind si è spento apposta: ') ?? false;
  };
  // Se in Mind non c'è quasi nulla, un lavoro appena cominciato può essere già in fondo.
  assert.ok(isExpected({ step: 'wait' }));
  now += 20_000;
  assert.ok(!isExpected({ step: 'wait' }), 'aspetta il suo turno');
  assert.ok(isExpected({ step: 'erase' }));
  assert.ok(!isExpected({ step: 'copy', left: 540 }), 'ha ancora molto da copiare');
  assert.ok(isExpected({ step: 'copy', left: 5 }));
  assert.ok(isExpected({ step: 'copy', left: null }));
  assert.ok(isExpected({ step: 'check', left: 540 }));
  assert.ok(isExpected({ step: 'switch', state: 'switching' }));
  assert.ok(!isExpected({ step: 'switch', state: 'done' }));
  assert.ok(!isExpected({ step: 'check', state: 'failed' }));
  assert.ok(isExpected({ kind: 'adopt', step: 'connect' }, 'j2'));
  // Chi prepara un disco per le copie, o elimina i file di prima, non spegne nulla.
  for (const kind of ['backup', 'cleanup', 'discard']) assert.ok(!isExpected({ kind, step: 'connect' }, kind));
  watch.heed(live, without('off'));
  assert.equal(live.expected, null);

  // Ciò che dice il server stesso vale di più. E se ci si ricollega un attimo prima che si spenga, il motivo resta.
  live.expected = 'Il disco si è staccato.';
  watch.heed(live, answer());
  assert.equal(live.expected, 'Il disco si è staccato.');
  let reconnected = () => {};
  const leaving = new AbortController();
  watch.watchDisks({ me: { role: 'admin' }, live: Object.assign(live, { on: (_topics: string[], work: () => void) => (reconnected = work) }), signal: leaving.signal });
  assert.ok(isExpected({ step: 'switch', state: 'switching' }));
  live.expected = null;
  reconnected();
  leaving.abort();
  assert.match(live.expected ?? '', /^Mind si è spento apposta: /);
});

test('quantità e tempi, senza una precisione che non c\'è', () => {
  assert.deepEqual([words.progress(7.2e9, 12e9), words.progress(800e6, 12e9), words.progress(13e9, 12e9)], ['7,2 di 12 GB', '800 MB di 12 GB', '12 di 12 GB']);
  assert.deepEqual([words.lacking(48e9, 12e9), words.lacking(2e9, 5e8), words.lacking(48e9, 12e9, 'in Mind '), words.lacking(2e9, 5e8, '')], [
    'servono 48 GB e ne ha 12', 'servono 2 GB e ha posto per 500 MB', 'servono 48 GB e in Mind ne restano 12', 'servono 2 GB e restano 500 MB']);
  const left: [number | null, string][] = [
    [null, 'Calcolo quanto ci vuole.'], [5, 'Resta circa un minuto.'], [540, 'Restano circa 9 minuti.'], [27 * 60, 'Restano circa 25 minuti.'], [3600, 'Resta circa un\'ora.'], [5400, 'Resta circa un\'ora e mezza.'],
    [7200, 'Restano circa 2 ore.'], [9000, 'Restano circa 2 ore e mezza.'], [30_000, 'Restano circa 8 ore.'],
  ];
  for (const [seconds, said] of left) assert.equal(words.remaining(seconds), said, String(seconds));
  assert.deepEqual([1e6, 10e9, 30e9, 200e9, 2e12].map(words.estimate), ['qualche minuto', 'meno di mezz\'ora', 'circa un\'ora', 'qualche ora', 'molte ore, forse una giornata']);
  const year = new Date().getFullYear();
  assert.deepEqual([words.ofDate(new Date(year - 1, 2, 11).getTime()), words.ofDate(new Date(year - 1, 2, 12).getTime())], [`dell'11 marzo ${year - 1}`, `del 12 marzo ${year - 1}`]);
  assert.match(words.ofDate(Date.now()), /^di oggi alle \d+:\d\d$/);
});

test('che cosa contiene un disco, e che cosa si perde cancellandolo', () => {
  const about = (contents: object, more: object = {}) => [words.contentsOf(disk({ contents, ...more })), words.lossOf(disk({ contents, ...more }))];
  assert.deepEqual(about({}), [['Sembra nuovo: non ci trovo nulla.'], ['Sembra nuovo: non ci trovo nulla. Un disco cifrato però può sembrare vuoto: se lo hai già usato altrove, prima controllalo lì.']]);
  assert.deepEqual(words.contentsOf(stick({ contents: { state: 'empty' } })), ['È vuota: non c\'è nessun file.']);
  assert.deepEqual(about({ state: 'files', used: 312e9, names: ['Documenti', 'Foto 2019'], more: 11, system: 'windows', hidden: true }), [
    ['312 GB occupati: Documenti, Foto 2019 e altri 11 elementi.', 'C\'è anche Windows: forse è il disco di un computer.', 'C\'è anche una parte che non riesco a leggere.'],
    ['Spariscono per sempre 312 GB di file: Documenti, Foto 2019 e altri 11 elementi. Se ti servono, prima copiali in Mind o su un altro computer.', 'C\'è anche Windows: il computer da cui viene non si accenderà più.',
      'C\'è anche una parte che non riesco a leggere: sparisce anche quella.'],
  ]);
  const why = (reason: string) => words.contentsOf(disk({ contents: { state: 'unreadable', why: reason } }));
  assert.deepEqual(why('encrypted'), ['È cifrato: senza la sua password non so che cosa contiene.']);
  assert.deepEqual(why('broken'), ['Dà errori: non riesco a leggere che cosa contiene.', 'Staccalo e riattaccalo, meglio in un\'altra porta USB.']);
  assert.equal(new Set(['encrypted', 'mac', 'volume', 'program', 'format', 'broken', 'unknown'].map((one) => why(one)[0])).size, 7);
  assert.match(about({ state: 'unreadable', why: 'mac' })[1][0], /Time Machine/);

  const mind = { what: 'archive', part: 'p', path: ['nass'], server_id: 'x', server_name: 'Casa', ours: false, files: 4120, at: new Date(2020, 10, 28).getTime(), is_newer: false };
  const other = about({ state: 'files', used: 40e9, names: ['Foto', 'nass'], more: 0, mind });
  assert.deepEqual(other, [
    ['Qui ci sono i file di un altro Mind: “Casa”, usato l\'ultima volta il 28 novembre 2020.', 'C\'è anche dell\'altro: Foto.'],
    ['Qui ci sono i file di Mind “Casa”. Se non ne hai un\'altra copia, vanno persi per sempre.', 'Spariscono anche Foto.'],
  ]);
  const copy = { ...mind, what: 'copy', path: ['copia-mind'] };
  assert.deepEqual(about({ state: 'files', names: ['copia-mind'], mind: copy })[0], ['Qui c\'è la copia di sicurezza di un altro Mind: “Casa”, 4120 file, del 28 novembre 2020.']);
  assert.deepEqual(about({ state: 'files', names: ['copia-mind'], mind: { ...copy, ours: true } })[0], ['Qui c\'è già una copia di questo Mind, del 28 novembre 2020.']);
});

test('due dischi uguali si distinguono da ciò che contengono, o dal numero sull\'etichetta', () => {
  const twins = [disk({ id: 'a', serial: 'T14F2A' }), disk({ id: 'b', serial: 'T19B31', contents: { state: 'files', names: ['Documenti', 'Foto', 'Film'] } })];
  assert.equal(words.twinLine(twins[0], twins), 'Hai due Samsung PSSD T7. Il numero di serie di questo finisce con T14F2A: di solito è scritto sull\'etichetta.');
  assert.equal(words.twinLine(twins[1], twins), 'Hai due Samsung PSSD T7. Questo è quello con Documenti e Foto.');
  assert.equal(words.twinLine(twins[0], [twins[0]!]), null);
  // La fine del numero di serie resta attaccata ai puntini.
  assert.equal(words.nameOf({ ...twins[0], title: 'Samsung PSSD T7 (…T14F2A)' }).on, 'su Samsung PSSD T7 (…\u2060T14F2A)');
});

test('gli avvisi per Panoramica: il più urgente per primo, e nessuno se va tutto bene', () => {
  const room = { total: 1e12, free: 6e11 };
  const wd = disk({ id: 'wd', name: 'WD Elements', size: 2e12, about: 'Disco USB da 2 TB', uses: ['backup'] });
  const fine = answer([wd], { backup: known(wd), last_backup_at: Date.now() - 3_600_000, nightly_backup: true });
  assert.deepEqual(notices.diskNotices(fine, room), []);
  // Un lavoro finito bene, o una copia in corso, non sono cose di cui preoccuparsi.
  assert.deepEqual(notices.diskNotices({ ...fine, job: job({ state: 'done' }), copy: { state: 'running' } }, room), []);
  // Di un lavoro in corso si dice che c'è, non a che punto è: qui il numero resterebbe indietro.
  const [going] = notices.diskNotices({ ...fine, job: job() }, room);
  assert.deepEqual([going.className, read(going).trim()], ['notice', 'Sposto i file su Samsung PSSD T7\nPuoi usare Mind e chiudere questa pagina: il lavoro continua da solo. Non staccare Samsung PSSD T7 e non spegnere il Raspberry.\nVai a Dischi']);
  // Se il disco per le copie è già collegato non si chiede di collegarne uno.
  const backup = (disks: any[]) => read(notices.diskNotices(answer(disks), { total: 63e9, free: 51e9 })[0]);
  assert.match(backup([disk()]), /Collega un secondo disco e sceglilo per le copie/);
  assert.match(backup([disk(), disk({ ...wd, uses: [] })]), /Scegli un secondo disco per le copie: poi si fanno da sole ogni notte\./);

  const all: Element[] = notices.diskNotices(answer([disk()], { job: job({ state: 'failed', reason: { code: 'unplugged' }, can_retry: true }) }), { total: 63e9, free: 3e9 });
  assert.deepEqual(all.map((one) => one.querySelector('h2')!.textContent), ['Lo spostamento non è riuscito', 'Non c\'è ancora una copia di sicurezza', 'La scheda SD è quasi piena']);
  for (const one of all) {
    const link = one.querySelectorAll('a').at(-1)!;
    assert.deepEqual([link.textContent, link.getAttribute('href'), one.className], ['Vai a Dischi', '#/dischi', 'notice warn']);
  }
  assert.match(read(all[2]!), /Restano 3 GB\. Sotto 1 GB Mind non accetta più file nuovi\./);
  assert.equal(notices.spaceNews(fine, { total: 1e12, free: 5e8 }).title, 'Mind non accetta più file nuovi');
  assert.equal(notices.spaceNews(fine, { total: 32e9, free: 6e9 }), null, 'il 18% di un disco piccolo basta');

  const [first] = notices.diskNotices({ ...fine, read_only: true }, room);
  assert.equal(first.querySelector('h2')!.textContent, 'Sulla scheda SD non si può più scrivere');
  assert.match(read(first), /Collega un altro disco e spostali lì adesso, finché si leggono\.\nSe un altro disco non c'è, riavvia il Raspberry:/);
  assert.match(read(notices.diskNotices(without('docker', { read_only: true, last_backup_at: Date.now() }), room)[0]), /Sul disco dei file non si può più scrivere\n.* Portali su un altro disco adesso/);
});

test('il disco dei file ha dato un errore, e adesso va di nuovo: si dice per un mese, con ciò che può averlo causato', () => {
  const at = Date.now() - 3 * DAY;
  const room = { total: 1e12, free: 3e9 };
  const home = (more: object = {}, state: object = {}) => answer([disk({ id: 'd1', uses: ['archive'], ...more })], { archive: 'd1', error_at: at, ...state });
  const { title, lines } = notices.errorNews(home());
  assert.equal(title, 'Samsung PSSD T7 ha dato un errore');
  assert.deepEqual(lines, [
    `L'errore è ${words.ofDate(at)}. Adesso funziona, ma può essere il segno che si sta rompendo: controlla di avere una copia di sicurezza recente.`,
    'A volte è solo il cavo, o la corrente che non basta: prova a cambiare cavo e alimentatore. Se succede ancora, sposta i file su un altro disco. Se non succede più, questo avviso sparisce da solo dopo 30 giorni.',
  ]);
  assert.match(notices.errorNews(home({ kind: 'stick' })).lines[1], /^A volte è solo la porta USB: provane un'altra\. Se succede ancora/);
  // La scheda con il sistema, un disco interno, e un contenitore: lì non c'è un cavo da cambiare.
  for (const one of [answer([], { error_at: at }), home({ kind: 'internal' }), without('docker', { error_at: at })]) assert.match(notices.errorNews(one).lines[1], /^Se succede ancora/);
  assert.equal(notices.errorNews(answer([], { error_at: at })).title, 'La scheda SD ha dato un errore');
  assert.equal(notices.errorNews(without('docker', { error_at: at })).title, 'Il disco dei file ha dato un errore');

  assert.equal(notices.errorNews(home({}, { error_at: null })), null);
  const titles = (given: any): string[] => notices.diskNotices(given, room).map((one: Element) => one.querySelector('h2')!.textContent);
  // Se non ci si può più scrivere si dice quello, che è più grave.
  assert.deepEqual(titles(home({}, { read_only: true })).slice(0, 2), ['Su Samsung PSSD T7 non si può più scrivere', 'Non c\'è ancora una copia di sicurezza']);
  assert.deepEqual(titles(home()), ['Samsung PSSD T7 ha dato un errore', 'Non c\'è ancora una copia di sicurezza', 'Samsung PSSD T7 è quasi pieno']);
});

test('una copia che non va: che cosa è successo, e che cosa fare', () => {
  const wd = disk({ id: 'wd', name: 'WD Elements', size: 2e12, about: 'Disco USB da 2 TB', uses: ['backup'] });
  const news = (more: object, disks = [wd]) => notices.backupNews(answer(disks, { backup: known(wd), last_backup_at: NOW - 2 * DAY, nightly_backup: true, ...more }), { now: NOW });
  const failed = (code: string, more: object = {}, at = NOW - 3_600_000) => news({ copy: { state: 'failed', started_at: at, at, files: 0, of_files: 0, bytes: 0, of_bytes: 0, code, ...more } });
  assert.equal(news({}), null);
  assert.equal(failed('disk_errors').title, 'L\'ultima copia non è riuscita');
  assert.equal(failed('disk_errors', {}, new Date(2026, 11, 12, 4, 31).getTime()).title, 'La copia di stanotte non è riuscita');
  assert.deepEqual(failed('no_space', { needed: 48e9, room: 12e9 }).lines, ['WD Elements è pieno: servono 48 GB e ne ha 12.', `Quella ${words.ofDate(NOW - 2 * DAY)} è ancora buona.`]);
  const said = ['unplugged', 'no_space', 'read_only', 'disk_errors', 'failed', 'many_removed', 'unreadable_files', 'taken'].map((code) => JSON.stringify(failed(code, { removed: 5210, of: 9120, count: 3, names: ['“a”'] })));
  assert.equal(new Set(said).size, 8);
  for (const one of said) assert.doesNotMatch(one, /undefined|\bnull\b|NaN/);
  assert.match(said[5]!, /5210 dei 9120 file/);
  assert.match(failed('unreadable_files', { count: 3, names: ['“a”'] }).title, /^La copia c'è, ma 3 file non si leggono più$/);

  // Copie che vanno in una cartella della rete: un disco da staccare e riattaccare non c'è.
  const away = { ...known(wd), disk: null, elsewhere: true, name: null, size: 0, title: 'Un disco', about: 'Un disco', folder: '/mnt/rete/mind' };
  assert.equal(news({ backup: away }, []), null);
  const full = notices.backupNews(answer([], { backup: away, last_backup_at: NOW - 2 * DAY, copy: { state: 'failed', started_at: NOW, at: NOW, files: 0, of_files: 0, bytes: 0, of_bytes: 0, code: 'read_only' } }), { now: NOW });
  assert.equal(full.lines[0], 'Nella cartella delle copie non si può più scrivere. Controlla il computer o il disco su cui sta, e riprova.');

  const gone = news({ backup: known(wd, { disk: null, last_seen_at: NOW - 12 * DAY }) }, []);
  assert.equal(gone.title, 'Il disco delle copie non è collegato da 12 giorni');
  assert.match(gone.lines[0], /^È WD Elements, disco USB da 2 TB\. L'ultima copia è /);
  assert.equal(gone.lines[1], 'Collegalo al Raspberry: la copia parte da sola.');
  // Ce n'è uno uguale collegato: non è quello.
  assert.match(news({ backup: known(wd, { disk: null }) }, [disk({ ...wd, id: 'altro', uses: [] })]).lines[0], /Non è quello collegato adesso: ne hai due uguali\./);
  // Scelto dal terminale, e poi staccato: non se ne sa nulla.
  assert.doesNotMatch(news({ backup: { ...known(wd), disk: null, name: null, size: 0, title: 'Un disco', about: 'Un disco' } }, []).lines[0], /Un disco/);
  assert.match(news({ last_backup_at: NOW - 5 * DAY }).title, /^L'ultima copia è /);
  assert.equal(news({ backup: null, nightly_backup: false }), null, 'una copia fatta a mano, e recente');
  assert.match(news({ backup: null, nightly_backup: false, last_backup_at: null }).lines[0], /Collega un secondo disco e sceglilo per le copie/);
  assert.match(notices.backupNews(answer(), { now: NOW, isReady: true }).lines[0], /Scegli un secondo disco per le copie/);

  // Dove i dischi non si gestiscono da qui si dà il comando.
  const commands = (reason: string, more: object = {}) => notices.backupNews(without(reason, more), { now: NOW }).lines.at(-1).command;
  assert.equal(commands('docker'), 'docker compose exec nass nass copia /copia');
  assert.equal(commands('system'), 'sudo nass copia /percorso/del/disco');
  assert.equal(commands('off', { nightly_backup: true, last_backup_at: NOW - 6 * DAY }), 'sudo systemctl status nass-copia');
  assert.equal(notices.backupNews(without('off', { last_backup_at: NOW - DAY }), { now: NOW }), null);
});

test('le parole che chi legge non conosce non ci sono', () => {
  const files = [...readdirSync(join(ADMIN, 'disks')).map((name) => join('disks', name)), 'pages/disks.js'];
  assert.ok(files.length > 15);
  for (const file of files) {
    // I commenti sono per chi programma.
    const code = readFileSync(join(ADMIN, file), 'utf8').replaceAll(/\/\*[^]*?\*\//g, '').replaceAll(/(^|\s)\/\/ .*$/gm, '');
    const sentences = [...code.matchAll(/'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g)].map(([, plain_, template]) => plain_ ?? template!.replaceAll(/\$\{[^}]*\}/g, '…')).filter((text) => / /.test(text));
    for (const sentence of sentences) {
      assert.doesNotMatch(sentence, /\b(mont(a|o|are|ato|ati|aggio|iamo)|smont\w+|partizion\w+|uuid|volum[ei]|archivi\w*|aiutante|file ?system|formatta(re|zione)|unmount|mount)\b/i, `${file}: ${sentence}`);
      // Chi legge può essere chiunque.
      assert.doesNotMatch(sentence, /\b(sicuro di|sicura di|sei stato|sei stata|pronto a|benvenut[oa])\b/i, `${file}: ${sentence}`);
    }
  }
});
