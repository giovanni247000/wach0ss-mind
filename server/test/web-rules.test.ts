import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { KINDS } from '../src/admin/activity-routes.ts';
import { PALETTE } from '../src/admin/users.ts';
import { startNass } from './help.ts';
import { installBrowser } from './web-dom.ts';

// Le regole e le parole della pagina web, senza schermate: confrontate con il contratto e, dove si può, con ciò che il server accetta davvero.

const request = globalThis.fetch;
installBrowser((path, options) => request(path, options));
const load = (file: string): Promise<any> => import(new URL(`../admin/js/${file}`, import.meta.url).href);
const [grants, classes, people, activity, format, settings, shell] = await Promise.all(['grants.js', 'classes.js', 'people.js', 'activity.js', 'format.js', 'pages/settings.js', 'shell.js'].map(load));
const CONTRACT = readFileSync(join(import.meta.dirname, '../../docs/API.md'), 'utf8');

const NOTHING = { view: false, add: false, edit: 'none', delete: 'none' };
const READ = { view: true, add: false, edit: 'none', delete: 'none' };
const CONTRIBUTE = { view: true, add: true, edit: 'own', delete: 'own' };
const FULL = { view: true, add: true, edit: 'all', delete: 'all' };

test('icone, colori e azioni sono quelli del contratto e del server', () => {
  const icons = /Chiavi `icon` ammesse[^\n]*\n`([^`]+)`/.exec(CONTRACT)![1]!.split(/\s+/);
  assert.deepEqual(Object.keys(classes.ICONS).sort(), [...icons].sort());
  assert.equal(new Set(Object.values(classes.ICONS).map(([emoji]: any) => emoji)).size, icons.length, 'due icone non si possono confondere');
  assert.equal(new Set(Object.values(classes.ICONS).map(([, name]: any) => name)).size, icons.length);
  assert.equal(classes.emoji('inventata'), '🏷️');
  assert.deepEqual(classes.PALETTE.map(([hex]: any) => hex), [...PALETTE]);

  assert.deepEqual(activity.KINDS.map(([key]: any) => key), Object.keys(KINDS));
  const actions = /`action`: `([^`]+)`/.exec(CONTRACT)![1]!.split(/\s+/);
  assert.ok(actions.length > 20);
  for (const action of actions) {
    const said = activity.plain(activity.sentence({ action, user_id: 'x', target_id: 'y', target_name: null, detail: {} }, () => 'Anna'));
    assert.ok(!said.includes(action), `manca la frase per ${action}`);
    assert.ok(!said.includes('%'));
    assert.equal(Object.values(KINDS).flat().filter((kind) => action.startsWith(`${kind}.`)).length, 1, `${action} sta in un filtro solo`);
  }
});

test('livelli: ogni permesso ha un nome, e nelle classi riservate "tutti" vale quanto "i propri"', () => {
  for (const { key, grant } of grants.LEVELS) assert.equal(grants.levelOf(grant).key, key);
  const expected: Record<string, object> = { none: NOTHING, read: READ, contribute: CONTRIBUTE, edit: { ...CONTRIBUTE, edit: 'all' }, full: FULL };
  for (const [key, grant] of Object.entries(expected)) assert.deepEqual(grants.grantOf(key), grant, key);
  for (const scope of ['personal', 'busy']) {
    assert.deepEqual(grants.levelsFor(scope).map((level: any) => level.key), ['none', 'read', 'contribute']);
    for (const key of ['contribute', 'edit', 'full']) assert.deepEqual(grants.grantOf(key, scope), CONTRIBUTE);
    assert.equal(grants.levelOf(FULL, scope).key, 'contribute');
    assert.ok(grants.sameGrant(FULL, CONTRIBUTE, scope));
  }
  assert.ok(!grants.sameGrant(FULL, CONTRIBUTE));
  assert.equal(grants.levelOf({ view: true, add: true, edit: 'none', delete: 'none' }).key, 'custom');
  // Senza "vede" il server azzera tutto: non deve sembrare un permesso.
  assert.deepEqual(grants.effective({ ...FULL, view: false }), NOTHING);
  assert.equal(grants.levelOf({ ...FULL, view: false }).key, 'none');
});

test('un permesso in una frase', () => {
  const say = (grant: object, area = 'files', scope = 'shared') => grants.describe({ ...CONTRIBUTE, ...grant }, area, scope);
  assert.equal(say({}), 'Vede i file di tutti, ne aggiunge, modifica ed elimina soltanto i propri.');
  assert.equal(say({ add: false, edit: 'none', delete: 'none' }), 'Vede i file di tutti, non ne aggiunge, non modifica e non elimina nulla.');
  assert.equal(say({ edit: 'all' }), 'Vede i file di tutti, ne aggiunge, modifica quelli di tutti ed elimina soltanto i propri.');
  assert.equal(say({ delete: 'none' }), 'Vede i file di tutti, ne aggiunge, modifica soltanto i propri e non elimina nulla.');
  assert.equal(say({ edit: 'none' }), 'Vede i file di tutti, ne aggiunge, non modifica nulla ed elimina soltanto i propri.');
  assert.equal(say({ edit: 'all', delete: 'all' }, 'calendar', 'busy'), 'Vede i propri appuntamenti e quando gli altri sono occupati, ne aggiunge, modifica ed elimina i propri.');
  assert.equal(say({}, 'files', 'personal'), 'Vede soltanto i propri file, ne aggiunge, modifica ed elimina i propri.');
  assert.equal(say({ view: false }), 'Non vede la classe né ciò che contiene.');
});

test('si salvano solo le righe cambiate, con meno richieste possibile', () => {
  const change = (userId: string, classId: string) => ({ userId, classId, grant: READ });
  assert.deepEqual(grants.savePlan([]), []);
  assert.deepEqual(grants.savePlan([change('u1', 'c1'), change('u1', 'c2'), change('u2', 'c1')]).map(({ path, grants: rows }: any) => [path, rows]), [
    ['/admin/users/u1/grants', [{ class_id: 'c1', ...READ }, { class_id: 'c2', ...READ }]], ['/admin/users/u2/grants', [{ class_id: 'c1', ...READ }]],
  ]);
  assert.deepEqual(grants.savePlan([change('u1', 'c1'), change('u2', 'c1'), change('u3', 'c1')]).map(({ path, grants: rows }: any) => [path, rows]), [
    ['/admin/classes/c1/grants', ['u1', 'u2', 'u3'].map((user_id) => ({ user_id, ...READ }))],
  ]);
  const rows = [{ class_id: 'c1', ...READ }];
  grants.putGrant(rows, 'class_id', 'c1', FULL);
  grants.putGrant(rows, 'class_id', 'c2', READ);
  grants.putGrant(rows, 'class_id', 'c1', NOTHING);
  assert.deepEqual(rows, [{ class_id: 'c2', ...READ }]);
});

test('riservatezza: le parole giuste, e mai una destinazione più aperta', () => {
  for (const area of ['files', 'calendar']) assert.equal(classes.scopeNote({ area, scope: 'personal' }), 'Ognuno vede soltanto i propri', 'il pannello lo legge chi amministra: "tu" non sarebbe chi usa la classe');
  assert.equal(classes.scopeNote({ area: 'calendar', scope: 'busy' }), 'Gli altri vedono solo “Occupato”');
  assert.deepEqual(['shared', 'busy', 'personal'].map((to) => classes.isWider('busy', to)), [true, false, false]);
  const all = ['shared', 'busy', 'personal'].map((scope) => ({ id: scope, area: 'calendar', scope })).concat({ id: 'altra', area: 'files', scope: 'personal' }, { id: 'da qui', area: 'calendar', scope: 'busy' });
  assert.deepEqual(classes.destinations(all, { id: 'da qui', area: 'calendar', scope: 'busy' }).map((c: any) => c.id), ['busy', 'personal']);
  assert.deepEqual(classes.destinations(all, { id: 'shared', area: 'calendar', scope: 'shared' }).map((c: any) => c.id), ['busy', 'personal', 'da qui']);
  // Ogni passaggio dice prima che cosa succede: aprire mostra cose private, chiudere non si annulla.
  for (const [area, options] of Object.entries(classes.SCOPES) as any[]) {
    for (const { value: from } of options) {
      for (const { value: to } of options) {
        const said = classes.scopeChange(area, from, to);
        assert.equal(said === '', from === to, `${area}: ${from} → ${to}`);
        assert.ok(!said.includes('undefined'), said);
      }
    }
  }
  assert.match(classes.scopeChange('calendar', 'personal', 'busy'), /vedrà “Occupato” negli orari dei tuoi appuntamenti\. Se contiene qualcosa di altre persone non si può aprire/);
  assert.match(classes.scopeChange('calendar', 'shared', 'busy'), /Vale anche per te\. Poi si potrà riaprire solo se/);
  assert.equal(classes.contents({ area: 'files', scope: 'personal', item_count: 1 }), '1 file');
  assert.equal(classes.contents({ area: 'calendar', scope: 'busy', item_count: 2 }), '2 appuntamenti tuoi', 'degli altri il server non dice nemmeno quanti sono');
});

test('spostare il contenuto di una classe: si dice chi comincia a vederlo e chi smette', () => {
  const users = ['Anna', 'Marco', 'Sofia', 'Luca', 'Ugo', 'Pia', 'Elio'].map((display_name, i) => ({ id: display_name, display_name, role: i ? 'member' : 'admin', active: true }));
  const klass = (scope: string, seen: string[], area = 'files') => ({ id: scope, name: 'Altra', area, scope, grants: seen.map((user_id) => ({ user_id, ...READ })) });
  const say = (from: object, to: object) => classes.afterMoving(from, to, users);
  assert.deepEqual(say(klass('shared', ['Marco']), klass('shared', ['Marco'])), [], 'se non cambia nulla non si dice nulla');
  assert.deepEqual(say(klass('shared', ['Marco']), klass('shared', ['Anna', 'Marco', 'Sofia', 'Luca'])), ['Sofia e Luca cominceranno a vedere questi file.']);
  assert.deepEqual(say(klass('shared', []), klass('shared', users.map((user) => user.id))), ['Marco, Sofia, Luca e altre 3 persone cominceranno a vedere questi file.']);
  assert.deepEqual(say(klass('shared', ['Marco', 'Sofia'], 'calendar'), klass('shared', ['Sofia'], 'calendar')), ['Marco non vedrà più questi appuntamenti, nemmeno i propri, tranne quelli per cui ha un invito.']);
  assert.deepEqual(say(klass('personal', ['Marco']), klass('personal', ['Sofia'])), ['Marco non vedrà più questi file, nemmeno i propri, tranne quelli che hanno anche un\'altra classe che può vedere.'], 'in una classe personale chi si aggiunge non vede le cose degli altri');
  assert.deepEqual(say(klass('busy', [], 'calendar'), klass('busy', ['Sofia'], 'calendar')), ['Sofia vedrà “Occupato” negli orari di questi appuntamenti.']);
  assert.match(say(klass('shared', []), klass('personal', ['Sofia']))[0], /^“Altra” è più riservata\. Ognuno vede soltanto i propri file\./);
});

test('il modello del nome, con l\'esempio che si legge mentre si scrive', () => {
  const example = (template: string) => classes.templateExample(template, { className: 'Fatture', userName: 'Anna', now: new Date(2026, 11, 4, 0, 30).getTime() });
  assert.equal(example('{data} {nome}'), '2026-12-04 Bolletta luce.pdf');
  assert.equal(example('{anno}/{mese} {classe} di {utente}, {nome}'), '2026/12 Fatture di Anna, Bolletta luce.pdf');
  assert.equal(example(' {nome} {'), 'Bolletta luce {.pdf');
});

test('ciò che il pannello accetta o rifiuta è ciò che accetta o rifiuta il server', async (t) => {
  const nass = await startNass(t);
  const anna = nass.user('anna', { role: 'admin' });
  const status = async (method: string, path: string, body: object) => (await anna.send(method, path, body)).status;

  for (const [i, template] of ['{nome}', '{data} {nome}', '{', '}', '{nome', '{nome} {', '}{nome}{', '{{nome}}', '{}', '{Nome}', '{nome}{cosa}', 'fisso', '{nome}/a', 'a\\{nome}', '{ nome }', '{nome} {data', '{anno}{mese}{utente}{classe}', '🏠 {nome}', '{no{nome}me}'].entries()) {
    const accepted = (await status('POST', '/admin/classes', { area: 'files', name: `Classe ${i}`, color: '#0B6B74', icon: 'box', name_template: template })) === 201;
    assert.equal(classes.templateProblem(template) === '', accepted, `modello ${template}`);
  }
  for (const name of ['marco', 'Marco', ' marco2 ', 'a', 'ab', 'a.b-c_d', 'x'.repeat(32), 'x'.repeat(33), 'mar co', 'è', 'marco@casa', '..', '--', '李雷', 'marco\n']) {
    const accepted = (await status('POST', '/admin/users', { username: name, display_name: 'Prova' })) !== 422;
    assert.equal(people.usernameProblem(name) === '', accepted, `nome utente ${JSON.stringify(name)}`);
  }
  for (const address of ['', 'casa.esempio.it', 'https://casa.esempio.it', 'https://casa.esempio.it:8443/', 'https://CASA.esempio.it', 'https://nas_1.casa.it', 'https://192.168.1.20:8443', 'https://[2001:db8::1]:8443', 'https://nas',
    'http://casa.esempio.it', 'https://casa.esempio.it/nass', 'https://a@b.it', 'https://casa.it?x=1', 'https://casa.it:99999', 'https://', 'casa it', 'https://città.it', 'ftp://casa.it', 'javascript:alert(1)']) {
    const accepted = (await status('PATCH', '/admin/settings', { remote_address: settings.cleanAddress(address) || null })) === 200;
    if (accepted) assert.equal(settings.addressProblem(address), '', `il pannello non deve bloccare ${address}`);
    if (settings.addressProblem(address)) assert.ok(!accepted, address);
  }
});

test('indirizzo da fuori casa: si perdona chi scrive solo il nome, non chi sbaglia protocollo', () => {
  assert.equal(settings.cleanAddress(' casa.esempio.it:8443/ '), 'https://casa.esempio.it:8443');
  assert.equal(settings.cleanAddress(''), '');
  assert.match(settings.addressProblem('http://casa.it'), /https:\/\//);
  for (const wrong of ['https://casa.it/pagina', 'https://io@casa.it', 'casa it', 'https://casa.it:99999', 'ftp://casa.it']) assert.notEqual(settings.addressProblem(wrong), '', wrong);
});

test('persone: iniziali e nome utente proposto', () => {
  assert.deepEqual(['Marco Bassi', 'sofia', 'Anna Maria De Rossi', '  ', '👩‍🚀 Luna', 'élodie'].map(people.initials), ['MB', 'S', 'AR', '?', '👩L', 'É']);
  const taken = ['marco', 'marco.bassi'];
  assert.equal(people.proposeUsername('Lucìa Ferri'), 'lucia');
  assert.equal(people.proposeUsername('Marco Rossi', taken), 'marco.rossi');
  assert.equal(people.proposeUsername('Marco Bassi', taken), 'marco2');
  assert.equal(people.proposeUsername('Marco', [...taken, 'marco2']), 'marco3');
  assert.equal(people.proposeUsername('李雷'), '');
  assert.equal(people.proposeUsername('J'), '');
  for (const name of ['D\'Angelo Ñuñez', 'Straße Ærø', 'x'.repeat(60), `${'y'.repeat(31)} z`, 'a b', 'CON', '...', '🎉 Festa']) {
    const proposed = people.proposeUsername(name, ['con']);
    assert.ok(proposed === '' || people.usernameProblem(proposed) === '', `${name} → ${proposed}`);
  }
});

test('persone: una riga dice se è tutto a posto', () => {
  const now = new Date(2026, 11, 24, 12, 0).getTime();
  const say = (more: object) => people.situation({ active: true, has_password: true, invite_expires_at: null, last_seen_at: now - 60_000, ...more }, now);
  assert.deepEqual(say({}), { text: 'In linea ora', calm: true });
  assert.deepEqual(say({ last_seen_at: new Date(2026, 11, 23, 21, 5).getTime() }), { text: 'Ultima attività ieri alle 21:05', calm: true });
  assert.deepEqual(say({ last_seen_at: new Date(2026, 11, 8, 9, 0).getTime() }), { text: 'Ultima attività l\'8 dicembre', calm: true });
  assert.deepEqual(say({ last_seen_at: null }), { text: 'Nessun accesso finora', calm: true });
  assert.deepEqual(say({ active: false }), { text: 'Disattivato', calm: false });
  assert.deepEqual(say({ has_password: false, invite_expires_at: new Date(2026, 11, 31, 12, 51).getTime() }), { text: 'Invito in attesa, scade il 31 dicembre alle 12:51', calm: false });
  assert.deepEqual(say({ has_password: false, invite_expires_at: now - 1 }), { text: 'Invito scaduto', calm: false });
  assert.deepEqual(say({ has_password: false }), { text: 'Invito scaduto', calm: false }, 'la pulizia notturna toglie gli inviti scaduti');
  assert.deepEqual(say({ invite_expires_at: now + 1000 }), { text: 'Nuovo invito in attesa', calm: false });
  assert.deepEqual([people.fromGigabytes(2.5), people.toGigabytes(2.5e9), people.toGigabytes(1e12)], [2.5e9, 2.5, 1000]);
});

test('copia di sicurezza: si avvisa dopo trenta giorni, o dopo tre se doveva partire da sola ogni notte', () => {
  const now = new Date(2026, 11, 24, 12, 0).getTime();
  const at = (days: number, nightly_backup = false) => people.backupState({ last_backup_at: now - days * format.DAY, nightly_backup }, now);
  for (const nightly_backup of [false, true]) assert.equal(people.backupState({ last_backup_at: null, nightly_backup }, now).state, 'missing');
  assert.deepEqual([at(0).state, at(30).state, at(30.1).state, at(-1).state], ['fresh', 'fresh', 'old', 'fresh']);
  assert.deepEqual([at(0, true).state, at(3, true).state, at(3.1, true).state, at(-1, true).state], ['fresh', 'fresh', 'old', 'fresh']);
  assert.equal(at(1).text, 'L\'ultima copia su un altro disco è di 1 giorno fa.');
  assert.equal(at(0).text, 'L\'ultima copia su un altro disco è di oggi alle 12:00.');
});

test('attività: frasi, e nessun nome che il server non ha detto', () => {
  const say = (action: string, more: object = {}) => activity.plain(activity.sentence({ action, user_id: 'a', target_id: 'x', target_name: null, detail: {}, ...more }, (id: string) => ({ a: 'Anna' })[id]));
  assert.equal(say('file.upload', { target_name: 'a.pdf' }), 'Anna ha caricato a.pdf');
  assert.equal(say('file.upload'), 'Anna ha caricato un file privato');
  assert.equal(say('event.delete'), 'Anna ha eliminato un appuntamento privato');
  assert.equal(say('playlist.create'), 'Anna ha creato una playlist privata');
  assert.equal(say('playlist.create', { target_name: 'Estate' }), 'Anna ha creato la playlist Estate');
  assert.equal(say('file.trash', { target_id: null, detail: { count: 12 } }), 'Anna ha messo nel cestino 12 file');
  assert.equal(say('file.purge', { user_id: null, target_name: 'a.pdf' }), 'Il cestino ha eliminato a.pdf');
  assert.equal(say('user.invite', { user_id: null, target_name: 'Marco' }), 'Dal server è stato preparato un invito per Marco');
  assert.equal(say('class.update', { user_id: null, target_name: 'Foto' }), 'Il server ha modificato la classe Foto');
  assert.equal(say('user.update', { target_id: 'a', target_name: 'Anna' }), 'Anna ha modificato il proprio profilo');
  assert.equal(say('user.update', { target_id: 'a', target_name: 'Anna', detail: { role: 'member' } }), 'Anna ha lasciato l\'amministrazione');
  assert.equal(say('user.delete', { user_id: 'sparita', target_id: 'sparita', target_name: 'Paola' }), 'Paola ha eliminato il proprio account');
  assert.equal(say('user.delete', { target_name: 'Paola' }), 'Anna ha eliminato l\'utente Paola');
  assert.equal(say('user.update', { target_name: 'Marco', detail: { role: 'admin' } }), 'Anna ha affidato l\'amministrazione a Marco');
  assert.equal(say('user.update', { target_name: 'Marco', detail: { active: 0 } }), 'Anna ha disattivato l\'utente Marco');
  assert.equal(say('user.update', { target_name: 'Marco', detail: { sessions: 'closed' } }), 'Anna ha scollegato i dispositivi di Marco');
  assert.equal(say('file.rename', { user_id: 'sparito', target_name: 'a.txt' }), 'Una persona eliminata ha rinominato a.txt');
  assert.equal(say('auth.login_failed', { user_id: 'a', target_name: 'anna' }), 'Accesso non riuscito come anna', 'può essere stato chiunque');
  assert.equal(say('auth.login_failed', { user_id: null }), 'Accesso non riuscito con un nome utente che non esiste');
  assert.equal(say('auth.login_failed', { user_id: 'andata' }), 'Accesso non riuscito con il nome utente di una persona eliminata', 'il nome c\'era, ma può essere stato chiunque');
  assert.equal(say('cosa.nuova'), 'Anna ha registrato “cosa.nuova”', 'un\'azione di un server più nuovo non rompe l\'elenco');
  const pieces = activity.sentence({ action: 'file.upload', user_id: 'a', target_name: '% strano', detail: {} }, () => 'Anna');
  assert.deepEqual(pieces.filter((piece: any) => piece.strong).map((piece: any) => piece.text), ['Anna', '% strano']);
});

test('numeri, date e durate in italiano', () => {
  assert.deepEqual([0, 999, 1000, 1500, 99_949, 999_499, 999_500, 2.4e9, 1e12, 5e15, 5e18].map(format.bytes), ['0 byte', '999 byte', '1 kB', '1,5 kB', '99,9 kB', '999 kB', '1 MB', '2,4 GB', '1 TB', '5 PB', '5000 PB']);
  assert.deepEqual([format.counted(1, 'file', 'file'), format.counted(12_345, 'persona', 'persone')], ['1 file', '12.345 persone']);
  const now = new Date(2026, 11, 24, 0, 30).getTime();
  const when = (...parts: [number, number, number, number, number]) => format.when(new Date(...parts).getTime(), now);
  assert.deepEqual([when(2026, 11, 24, 0, 5), when(2026, 11, 23, 23, 50), when(2026, 11, 25, 9, 5), when(2026, 4, 1, 9, 0), when(2025, 11, 24, 9, 0)],
    ['oggi alle 00:05', 'ieri alle 23:50', 'domani alle 09:05', '1º maggio', '24 dicembre 2025']);
  assert.deepEqual([format.dayTitle(now, now), format.dayTitle(now - format.DAY, now), format.dayTitle(new Date(2026, 11, 21, 9).getTime(), now), format.dayTitle(new Date(2025, 5, 1, 9).getTime(), now)], ['Oggi', 'Ieri', 'lunedì 21 dicembre', 'domenica 1º giugno 2025']);
  // Il giorno in cui cambia l'ora dura 23 o 25 ore: ieri resta ieri.
  assert.equal(format.daysBetween(new Date(2026, 2, 28, 12).getTime(), new Date(2026, 2, 29, 12).getTime()), 1);
  assert.equal(format.daysBetween(new Date(2026, 9, 24, 23, 59).getTime(), new Date(2026, 9, 25, 0, 1).getTime()), 1);
  assert.deepEqual([-5000, 59_999, 60_000, 7_200_000, 3 * format.DAY].map(format.duration), ['meno di un minuto', 'meno di un minuto', '1 minuto', '2 ore', '3 giorni']);
  assert.equal(format.shortCode('22bdd9312e637791abcd'), '22BD D931 2E63 7791');
  assert.equal(format.shortCode(''), '');
});

test('indirizzi delle pagine: solo quelli previsti', () => {
  const at = (hash: string) => {
    const found = shell.route(hash);
    return found && [found.section, found.params, Object.fromEntries(found.query)];
  };
  assert.equal(at(''), null, 'l\'indirizzo nudo porta ai file, senza essere una pagina');
  assert.deepEqual(at('#/file'), ['file', [], {}]);
  assert.deepEqual(at('#/file/classe/01maky8z9vyqwkwecqqnv475tn?tipo=image&ordine=recent'), ['file', ['classe', '01maky8z9vyqwkwecqqnv475tn'], { tipo: 'image', ordine: 'recent' }]);
  assert.deepEqual(at('#/musica/album/Un%20disco%2F1/Mina'), ['musica', ['album', 'Un disco/1', 'Mina'], {}]);
  assert.equal(at('#/file/%E0%A4%A'), null);
  assert.deepEqual(at('#/utenti/'), ['utenti', [], {}]);
  assert.deepEqual(at('#/utenti/nuovo'), ['utenti', [], {}]);
  assert.deepEqual(at('#/utenti/01maky8z9vyqwkwecqqnv475tn'), ['utenti', ['01maky8z9vyqwkwecqqnv475tn'], {}]);
  assert.deepEqual(at('#/classi/nuova?area=calendar'), ['classi', [], { area: 'calendar' }]);
  for (const wrong of ['#/utenti/../classi', '#/utenti/a b', '#/utenti/a/b', '#/niente', '#/constructor', '#/utenti/%2e%2e', '#//utenti']) assert.equal(at(wrong), null, wrong);
});
