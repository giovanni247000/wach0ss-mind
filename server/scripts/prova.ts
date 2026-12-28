import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createApp, createArchive, type App } from '../src/app.ts';
import { newSetupCode } from '../src/auth/setup.ts';
import { readConfig } from '../src/config.ts';
import { deepLink } from '../src/net/links.ts';
import { qrTerminal } from '../src/net/qr.ts';
import { landscape, pdf, song } from './contenuti.ts';

// `npm run prova`: un server pieno di dati inventati, per provare l'app senza toccare i propri file.
// Passa solo dalle rotte pubbliche dell'API, quindi è anche una prova generale di tutto il server. Con `-- --dischi` ha anche dei dischi inventati (dischi-finti.ts).

const PASSWORD = 'prova-prova';
const [given] = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const dir = resolve(given ?? join(import.meta.dirname, '..', 'dati-di-prova'));
const config = {
  ...readConfig({ ...process.env, NASS_DATA_DIR: dir, NASS_SETUP_CODE: 'PROV-AAAA', NASS_LOG: process.env['NASS_LOG'] ?? 'warn' }),
  httpPort: Number(process.env['NASS_HTTP_PORT'] ?? 0),
};
let base = '';

async function call(token: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<any> {
  const raw = body instanceof Uint8Array;
  const response = await fetch(base + path, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(raw || body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: raw ? (body as unknown as string) : JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} → ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

/** Una persona collegata, con le sue cartelle per nome. */
class Person {
  readonly id: string;
  readonly token: string;
  readonly folders = new Map<string, string>();

  constructor(id: string, token: string) {
    this.id = id;
    this.token = token;
  }
  api(method: string, path: string, body?: unknown): Promise<any> {
    return call(this.token, method, path, body);
  }
  /** "Casa/Bollette" → id, creando ciò che manca. */
  async folder(path: string, classIds: string[] = []): Promise<string> {
    let parent: string | null = null;
    let done = '';
    for (const name of path.split('/')) {
      done = done ? `${done}/${name}` : name;
      if (!this.folders.has(done)) this.folders.set(done, (await this.api('POST', '/folders', { name, parent_id: parent, default_class_ids: done === path ? classIds : [] })).id);
      parent = this.folders.get(done)!;
    }
    return parent!;
  }
  async upload(name: string, bytes: Uint8Array, classIds: string[], folder: string | null, daysAgo = 0): Promise<string> {
    const started = await this.api('POST', '/uploads', {
      client_ref: randomUUID(), name, size: bytes.length, modified_at: Date.now() - daysAgo * 86_400_000 - (name.length % 9) * 3_600_000, class_ids: classIds,
      folder_id: folder ? await this.folder(folder) : null,
    });
    const file = started.file ?? (await call(this.token, 'PATCH', `/uploads/${started.id}`, bytes, { 'Upload-Offset': '0', 'Content-Type': 'application/octet-stream' })).file;
    return file.id;
  }
  async place(folder: string, ...ids: string[]): Promise<void> {
    await this.api('POST', '/files/batch', { op: 'move', ids, folder_id: await this.folder(folder) });
  }
}

const day = (offset: number): string => {
  const d = new Date();
  return new Intl.DateTimeFormat('sv-SE').format(new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset));
};
const at = (offset: number, hour: number, minute = 0): number => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset, hour, minute).getTime();
};
const monday = -((new Date().getDay() + 6) % 7);

async function fill(): Promise<void> {
  const device = { name: 'Prova', platform: 'script' };
  const first = await call('', 'POST', '/setup', {
    setup_code: 'PROV-AAAA', server_name: 'Studio Aurora', username: 'anna', display_name: 'Anna Ferri', password: PASSWORD, starter_classes: true, device,
  });
  const anna = new Person(first.user.id, first.token);
  await anna.api('POST', '/admin/classes', {
    area: 'files', name: 'Progetti', color: '#7A5AC9', icon: 'project', description: 'Disegni, preventivi e consegne', scope: 'shared',
    default_grant: { view: true, add: true, edit: 'own', delete: 'own' },
  });
  const { items: classes, expense_classes: spending }: Record<'items' | 'expense_classes', { id: string; name: string; area: string }[]> = await anna.api('GET', '/admin/classes');
  const c = (name: string): string => classes.find((k) => k.name === name)!.id;

  const join = async (username: string, name: string, color: string): Promise<Person> => {
    await anna.api('POST', '/admin/users', { username, display_name: name, color, password: PASSWORD });
    const login = await call('', 'POST', '/auth/login', { username, password: PASSWORD, device });
    return new Person(login.user.id, login.token);
  };
  const marco = await join('marco', 'Marco Bassi', '#C2571A');
  const sofia = await join('sofia', 'Sofia Conti', '#7A5AC9');
  const luca = await join('luca', 'Luca Neri', '#2F7D4F');
  // Luca collabora ogni tanto: vede i progetti e i documenti, le fatture no.
  await anna.api('PUT', `/admin/users/${luca.id}/grants`, {
    grants: classes.map((k) => ({
      class_id: k.id, view: k.name !== 'Fatture', add: ['Progetti', 'Foto', 'Studio', 'Privato', 'Personale'].includes(k.name),
      edit: ['Progetti', 'Foto', 'Studio', 'Privato', 'Personale'].includes(k.name) ? 'own' : 'none', delete: 'none',
    })),
  });

  // Fatture e documenti: ognuno li tiene dove preferisce.
  const bills = [];
  for (const [i, [who, amount]] of ([['Aziende elettriche', '184,20'], ['Tipografia Lario', '1 250,00'], ['Affitto ufficio', '1 900,00'], ['Fibra e telefono', '69,00'], ['Legnami Brenno', '742,50']] as const).entries()) {
    bills.push(await anna.upload(`Fattura ${who}.pdf`, pdf(`Fattura 2026/${110 + i}`, [who, '', 'Destinatario: Studio Aurora', `Totale: ${amount} CHF`, `Scadenza: ${day(12 + i * 4)}`]), [c('Fatture')], 'Contabilità/2026', 3 + i * 11));
  }
  await marco.place('Da pagare', ...bills.slice(0, 2));
  await marco.place('Archivio/Fatture', ...bills.slice(2));
  const contract = await anna.upload('Contratto di locazione.pdf', pdf('Contratto di locazione', ['Tra le parti si conviene quanto segue.', '', '1. Oggetto del contratto', '2. Durata: tre anni, rinnovabile', '3. Canone mensile']), [c('Documenti')], 'Studio', 160);
  await sofia.place('Ufficio', contract);
  const plans = [];
  for (const [i, name] of ['Casa Brenno - pianta', 'Casa Brenno - sezioni', 'Libreria Vela - preventivo', 'Libreria Vela - rilievo'].entries()) {
    plans.push(await sofia.upload(`${name}.pdf`, pdf(name, ['Scala 1:50', 'Revisione B', '', 'Le misure vanno verificate in cantiere.']), [c('Progetti')], name.startsWith('Casa') ? 'Lavori/Casa Brenno' : 'Lavori/Libreria Vela', 2 + i * 3));
  }
  await marco.place('Cantieri/Brenno', ...plans.slice(0, 2));
  await anna.place('Progetti', ...plans);
  await luca.place('Vela', plans[2]!, plans[3]!);
  await marco.upload('Elenco materiali.txt', Buffer.from('Rovere 27 mm: 14 m²\nViti 4×40: 200\nOlio per legno: 2 l\nSpedizione entro venerdì\n'), [c('Progetti'), c('Documenti')], 'Cantieri/Brenno', 1);
  await sofia.upload('Note personali.txt', Buffer.from('Idee regalo, libri da leggere, misure della finestra.\n'), [c('Personale')], 'Mie', 5);
  await anna.upload('Ricevuta senza nome.pdf', pdf('Ricevuta', ['Da classificare']), [], null, 0);

  const views: [string, [string, string, string]][] = [
    ['Alba sul lago', ['#2C5F8A', '#F2B880', '#2F5D50']], ['Val Blenio', ['#5B8FB9', '#DDEBF2', '#3C6E47']], ['Tramonto in cantiere', ['#3B2A5A', '#F08A5D', '#4A2C40']],
    ['Prima neve', ['#8FA8BF', '#F3F6F9', '#6E8798']], ['Sera di marzo', ['#1F2A44', '#D9825B', '#22343C']], ['Campi di luglio', ['#4E9AC7', '#F6E7B4', '#7C8F3A']],
  ];
  const photos = [];
  for (const [i, [name, colors]] of views.entries()) photos.push(await (i % 2 ? marco : anna).upload(`${name}.png`, landscape(i + 2, colors), [c('Foto')], i % 2 ? 'Foto' : 'Immagini/Paesaggi', i * 23));
  await sofia.place('Ispirazione', ...photos.slice(0, 4));

  const Am = [57, 60, 64, 67], F = [53, 57, 60, 64], C = [48, 55, 60, 64], G = [55, 59, 62, 67], Dm = [50, 57, 62, 65], Em = [52, 59, 64, 67];
  const albums: [artist: string, album: string, titles: [string, number[][]][]][] = [
    ['Quartetto Lume', 'Inverno', [['Prima neve', [Am, F, C, G]], ['Finestra', [F, C, G, Am]], ['Camino', [Dm, Am, F, G]]]],
    ['Mare di Vetro', 'Correnti', [['Bassa marea', [Em, C, G, F]], ['Faro', [C, Em, F, G]], ['Ritorno', [Am, Em, F, C]]]],
    ['Ada Riva', 'Carta e matita', [['Bozzetto', [C, F, C, G]], ['Linea continua', [G, Em, C, F]]]],
  ];
  const songs = [];
  for (const [artist, album, titles] of albums) {
    for (const [i, [title, chords]] of titles.entries()) {
      songs.push(await anna.upload(`${String(i + 1).padStart(2, '0')} ${title}.wav`, song({ title, artist, album, track: i + 1 }, chords, 20 + i * 4), [c('Musica')], `Musica/${artist}`, 40 + i));
    }
  }
  await anna.api('POST', '/playlists', { name: 'Per concentrarsi', shared: true, file_ids: [songs[0], songs[4], songs[6], songs[2]] });
  await marco.api('POST', '/playlists', { name: 'In furgone', shared: false, file_ids: [songs[3], songs[4], songs[5]] });

  const event = (who: Person, title: string, klass: string, more: Record<string, unknown>): Promise<any> =>
    who.api('POST', '/calendar/events', {
      title, class_id: c(klass), location: '', notes: '', all_day: false, start: null, end: null, start_date: null, end_date: null, tz: 'Europe/Zurich', recurrence: null, reminders: [15], ...more,
    });
  const weekly = (weekdays: string[]): object => ({ freq: 'weekly', interval: 1, weekdays, month_mode: null, until: null, count: null });
  await event(anna, 'Riunione del lunedì', 'Studio', { start: at(monday, 9), end: at(monday, 9, 45), location: 'Sala grande', recurrence: weekly(['mo']), guest_ids: [marco.id, sofia.id] });
  await event(sofia, 'Consegna tavole Casa Brenno', 'Obiettivo', { all_day: true, start_date: day(3), end_date: day(3), reminders: [900] });
  await event(marco, 'Cantiere Brenno', 'Studio', { start: at(0, 8, 30), end: at(0, 12), location: 'Via alle Cantine 4, Biasca' });
  await event(anna, 'Telefonata con il geometra', 'Studio', { start: at(0, 11), end: at(0, 11, 30) });
  await event(sofia, 'Revisione libreria Vela', 'Studio', { start: at(0, 14), end: at(0, 15, 30), location: 'Studio', guest_ids: [anna.id], notes: 'Portare i campioni di rovere.' });
  await event(anna, 'Dentista', 'Privato', { start: at(1, 16), end: at(1, 17) });
  await event(marco, 'Allenamento', 'Privato', { start: at(monday + 1, 18, 30), end: at(monday + 1, 20), recurrence: weekly(['tu', 'th']) });
  await event(luca, 'Rilievo libreria Vela', 'Studio', { start: at(1, 9, 30), end: at(1, 11), location: 'Bellinzona' });
  await event(sofia, 'Fiera del legno', 'Studio', { all_day: true, start_date: day(5), end_date: day(7), location: 'Milano', reminders: [] });
  await event(anna, 'Chiudere la contabilità', 'Obiettivo', { all_day: true, start_date: day(6), end_date: day(6), recurrence: { freq: 'monthly', interval: 1, weekdays: null, month_mode: 'day', until: null, count: null } });
  await event(marco, 'Pranzo con i fornitori', 'Studio', { start: at(2, 12), end: at(2, 14), location: 'Osteria del Ponte', guest_ids: [anna.id, luca.id] });
  await event(anna, 'Compleanno di Sofia', 'Studio', { all_day: true, start_date: day(9), end_date: day(9), recurrence: { freq: 'yearly', interval: 1, weekdays: null, month_mode: 'day', until: null, count: null } });

  // Le spese: quelle di lavoro le vedono in tre, quelle di casa Anna e Sofia, l'auto è solo di Anna.
  const s = (name: string): string => spending.find((k) => k.name === name)!.id;
  const trust = (klass: string, people: Person[]): Promise<any> =>
    anna.api('PUT', `/admin/classes/${s(klass)}/grants`, { grants: people.map(({ id }) => ({ user_id: id, view: true, add: true, edit: 'own', delete: 'own' })) });
  await trust('Lavoro', [marco, sofia]);
  await trust('Casa', [sofia]);
  const spend = (who: Person, klass: string, title: string, amount: number, offset: number, more: Record<string, unknown> = {}): Promise<any> =>
    who.api('POST', '/expenses', { title, class_id: s(klass), amount, currency: 'CHF', date: day(offset), people: [who.id], ...more });
  const every = (unit: string, count = 1): object => ({ unit, every: count });
  await spend(anna, 'Lavoro', 'Affitto dello studio', 190000, -400, { repeat: every('month'), reminder: 3, people: [anna.id, sofia.id] });
  await spend(anna, 'Lavoro', 'Fibra e telefono', 6900, -380, { repeat: every('month'), people: [anna.id, marco.id, sofia.id] });
  const drawing = await spend(sofia, 'Lavoro', 'Programma per il disegno', 5900, -300, { repeat: every('month'), notes: 'Disdetta entro il 15 del mese.' });
  await sofia.api('PATCH', `/expenses/${drawing.id}`, { amount: 6250, amount_from: drawing.next_on });
  await spend(anna, 'Auto', 'Assicurazione', 84000, -200, { repeat: every('year'), reminder: 14 });
  await spend(anna, 'Casa', 'Musica in streaming', 1395, -250, { repeat: every('month'), people: [anna.id, sofia.id] });
  await spend(anna, 'Casa', 'Palestra', 7900, -330, { repeat: every('month'), ends_on: day(-60) });
  for (const [i, amount] of [11290, 9645, 13820, 10475, 12160, 8830, 14215].entries()) await spend(i % 2 ? sofia : anna, 'Casa', 'Spesa della settimana', amount, -3 - i * 11, { people: [anna.id, sofia.id] });
  await spend(anna, 'Auto', 'Benzina', 7840, -5);
  await spend(anna, 'Auto', 'Gomme invernali', 56000, -47);
  await spend(marco, 'Lavoro', 'Pranzo con i fornitori', 14260, -2, { people: [anna.id, marco.id, luca.id] });
  await spend(marco, 'Lavoro', 'Viti e colla', 8655, -16);
  await spend(sofia, 'Lavoro', 'Treno per Milano', 5400, -9, { currency: 'EUR' });
  await spend(anna, 'Lavoro', 'Fiera del legno, ingresso', 12000, 5, { people: [anna.id, sofia.id], reminder: 1 });
}

/** I dati di prova, in un server appena nato. */
async function prepare(app: App, httpPort: number | null): Promise<void> {
  base = `http://127.0.0.1:${httpPort}/api/v1`;
  newSetupCode(app.ctx);
  process.stdout.write('Preparo i dati di prova…\n');
  await fill();
}

let link: string;
let close: () => Promise<void>;
if (process.argv.includes('--dischi')) {
  const { trialDisks } = await import('./dischi-finti.ts');
  const computer = await trialDisks(join(dir, 'dischi'), config, prepare);
  link = deepLink(computer.app!.ctx, 'pair');
  close = () => computer.stopServer();
} else {
  const isNew = !existsSync(join(dir, 'nass.db'));
  if (isNew) createArchive(config);
  const app = createApp(config);
  const { httpPort } = await app.start();
  if (isNew) await prepare(app, httpPort);
  link = deepLink(app.ctx, 'pair');
  close = () => app.close();
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void close().then(() => process.exit(0)));
process.stdout.write(
  `\n${qrTerminal(link)}\nServer di prova acceso. Inquadra il QR con Mind, oppure copia questo collegamento e tocca "Incolla" nell'app:\n\n${link}\n\n` +
    `Nel simulatore basta scrivere l'indirizzo localhost:${config.port}. Pannello web: https://localhost:${config.port}\n` +
    `Utenti: anna (amministra), marco, sofia, luca. La password di tutti è scritta in cima a scripts/prova.ts.\nDati in ${dir}. Ctrl+C per spegnere.\n\n`,
);
