import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { request } from 'node:https';
import { setPriority } from 'node:os';
import { join, resolve } from 'node:path';
import type { TLSSocket } from 'node:tls';
import { parseArgs } from 'node:util';
import { record } from './admin/activity.ts';
import { VERSION } from './admin/server.ts';
import { Settings } from './admin/settings.ts';
import { createInvite } from './auth/invites.ts';
import { needsSetup, newSetupCode } from './auth/setup.ts';
import { amount, asOwner, DAMAGED, isBare, isCopy, peek, Refusal, restoreArchive, setting, type Progress } from './backup.ts';
import { readConfig, type Config } from './config.ts';
import { CopyReport } from './copy-state.ts';
import { copyArchive, markDamaged, type Copied, type CopyOptions } from './copy.ts';
import type { Ctx } from './core/context.ts';
import { Db } from './core/db.ts';
import { databaseTrouble } from './core/errors.ts';
import { isId } from './core/ids.ts';
import { createLog } from './core/log.ts';
import { SCHEMA_VERSION } from './core/schema.ts';
import { disks, fleeting, unfit, unplugged } from './disks.ts';
import { exportFiles } from './export.ts';
import { inspect, labels, type Broken, type Orphan } from './inspect.ts';
import { Tools } from './media/tools.ts';
import { localAddresses } from './net/addresses.ts';
import { addresses, deepLink } from './net/links.ts';
import { qrTerminal } from './net/qr.ts';
import { ownTls } from './net/tls.ts';

// Il comando `nass`: ciò che si fa da un terminale sul server. Lavora anche a server acceso, e non ne accende mai uno.

/** I codici di uscita diversi da 0, fatto, e 1, non riuscito o qualcosa non va. */
const WRONG_USE = 2;
const NO_PERMISSION = 77;
const NO_ARCHIVE = 78; // lo stesso del server

class Exit extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

interface Call {
  config: Config;
  args: string[];
  options: Record<string, string | boolean | undefined>;
}

interface Command {
  name: string;
  alias: string;
  /** Argomenti e opzioni, come si scrivono nell'aiuto. */
  usage: string;
  help: string;
  more?: string;
  /** Quanti argomenti vuole, al minimo e al massimo. */
  args?: [number, number];
  options?: Record<string, { type: 'string' | 'boolean' }>;
  /** Lavora anche su cartelle fuori dall'archivio: con sudo gli servono tutti i permessi. */
  isWide?: true;
  /** Restituisce il codice di uscita, se non è 0. */
  run: (call: Call) => Promise<number | void> | number | void;
}

const number = new Intl.NumberFormat('it');
const day = new Intl.DateTimeFormat('it', { dateStyle: 'long' });

const say = (text = ''): void => void process.stdout.write(`${text}\n`);
const warn = (text: string): void => void process.stderr.write(`${text}\n`);

function table(rows: [label: string, text: string][]): void {
  const width = Math.max(...rows.map(([label]) => label.length)) + 3;
  for (const [label, text] of rows) say(`  ${label.padEnd(width)}${text.replaceAll('\n', `\n${' '.repeat(width + 2)}`)}`);
}

/** Un elenco che può essere lunghissimo: i primi, e quanti altri. */
function list(lines: string[], most = 20): void {
  for (const line of lines.slice(0, most)) say(`  ${line}`);
  if (lines.length > most) say(`  … e altri ${number.format(lines.length - most)}`);
}

/** Su un terminale, a che punto è un lavoro lungo: una riga sola, che si riscrive. */
function meter(): Progress {
  if (!process.stderr.isTTY) return () => {};
  let last = 0;
  return (files, ofFiles, bytes, ofBytes) => {
    const isOver = files === ofFiles;
    if (!isOver && performance.now() - last < 200) return;
    last = performance.now();
    process.stderr.write(`\r\u001b[K${isOver ? '' : `  ${number.format(files)} di ${number.format(ofFiles)} file, ${amount(bytes)} di ${amount(ofBytes)}`}`);
  };
}

// ---------------------------------------------------------------- L'archivio

/** Con `sudo` si lavora con i permessi di chi possiede l'archivio: un file creato da root il server non potrebbe più scriverlo. */
function becomeOwner(dataDir: string): void {
  const owner = statSync(dataDir, { throwIfNoEntry: false });
  if (process.getuid?.() !== 0 || !owner?.uid) return;
  process.setgroups!([owner.gid]);
  process.setgid!(owner.gid);
  process.setuid!(owner.uid);
}

/** Si può lavorare sull'archivio, ed è quello giusto? Altrimenti si spiega che cosa fare. `isReading`: a questo comando basta leggerlo. */
function checkArchive({ dataDir, serverId }: Config, isReading = false): void {
  try {
    accessSync(dataDir, constants.R_OK | constants.W_OK | constants.X_OK);
    accessSync(join(dataDir, 'nass.db'), constants.R_OK | constants.W_OK);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT') throw new Exit(NO_ARCHIVE, `Non trovo l'archivio in ${dataDir}: il disco è collegato? Se è la prima volta: nass crea`);
    if (code !== 'EROFS') throw new Exit(NO_PERMISSION, `Per questo comando bisogna poter scrivere in ${dataDir}, e il tuo utente non può. Ripetilo con sudo.`);
    // Linux smette di scrivere su un disco che si sta rovinando: è il momento di portare via ciò che contiene.
    const text = `Il disco di ${dataDir} si può solo leggere: spesso vuol dire che si sta rompendo.`;
    if (!isReading) throw new Refusal(`${text} Prima di tutto fai una copia:  nass copia /percorso/del/disco`);
    warn(`Attenzione: ${text}`);
  }
  if (serverId && idOf(dataDir) !== serverId) throw new Exit(NO_ARCHIVE, `L'archivio in ${dataDir} non è quello indicato da NASS_SERVER_ID: è collegato il disco giusto?`);
}

const idOf = (dataDir: string): string => asOwner(dataDir, () => peek(join(dataDir, 'nass.db'), (db) => setting(db, 'server_id')));

/** Apre l'archivio come fa il server, senza accenderlo: c'è solo ciò che serve a inviti, codici e indirizzi. */
function openArchive(config: Config): Ctx {
  checkArchive(config);
  // Un server indaffarato su un disco lento lascia pochi spiragli: chi ha scritto un comando preferisce aspettare che ripeterlo.
  const db = new Db(join(config.dataDir, 'nass.db'), 30_000);
  const version = Number(db.get('PRAGMA user_version')!['user_version']);
  if (version > SCHEMA_VERSION) throw new Refusal('Questo archivio è di una versione più nuova di Mind. Aggiorna il server.');
  if (version < SCHEMA_VERSION) throw new Refusal('Mind è stato aggiornato, ma il server non è ancora ripartito. Riavvialo con "sudo systemctl restart nass", poi ripeti il comando.');
  const settings = new Settings(db);
  const hosts = localAddresses(config.port, config.advertise).map((address) => new URL(address).hostname);
  return { config, db, settings, tls: ownTls(config.dataDir, settings.get('server_name'), hosts), now: Date.now } as unknown as Ctx;
}

// ---------------------------------------------------------------- crea, stato

async function create({ config }: Call): Promise<void> {
  const { dataDir, serverId } = config;
  const reason = unplugged(dataDir) ?? unfit(dataDir);
  if (reason) throw new Refusal(reason);
  if (existsSync(join(dataDir, 'nass.db'))) throw new Refusal(`In ${dataDir} c'è già un archivio.`);
  if (serverId) throw new Refusal(`NASS_SERVER_ID dice che un archivio esiste già: è collegato il disco giusto? Se ne vuoi davvero uno nuovo, togli prima NASS_SERVER_ID dalla configurazione.`);
  // Sopra ai contenuti di prima no: un archivio che non li conosce tra un mese li eliminerebbe.
  if (existsSync(join(dataDir, 'objects'))) {
    throw new Refusal(`In ${dataDir} ci sono i file di un archivio senza il suo database. Non ne creo un altro: rimetti una copia, per esempio  nass ripristina ${join(dataDir, 'backups', 'nass-AAAAMMGG.db')}`);
  }
  if (!isBare(dataDir)) throw new Refusal(`In ${dataDir} c'è già dell'altro. L'archivio vuole una cartella tutta sua.`);
  const warning = fleeting(dataDir);
  if (warning) warn(`Attenzione: ${warning}`);

  // Con il server intero, che serve solo qui: caricarlo rallenterebbe tutti gli altri comandi.
  const { createArchive } = await import('./app.ts');
  try {
    createArchive(config);
  } catch (error) {
    if (['EACCES', 'EPERM', 'EROFS'].includes((error as NodeJS.ErrnoException).code ?? '')) throw new Exit(NO_PERMISSION, `Non posso scrivere in ${dataDir}. Dai quella cartella all'utente che farà girare il server.`);
    throw error;
  }
  const ctx = openArchive(config);
  say(`Ho creato l'archivio in ${dataDir}`);
  say();
  say('1. Scrivi il suo id nella configurazione del server, che così non partirà mai con il disco sbagliato:');
  say(`   NASS_SERVER_ID=${ctx.settings.get('server_id')}`);
  say("2. Accendi il server: mostra il codice QR da inquadrare con l'iPhone. Per averne uno nuovo: nass codice");
}

interface Info {
  version: string;
  server_id: string;
}

/** Chiede al server se è acceso. Null se non risponde nessuno, 'other' se su quella porta c'è un altro programma. */
function ask(ctx: Ctx): Promise<Info | 'other' | null> {
  const host = ctx.config.host && !['0.0.0.0', '::'].includes(ctx.config.host) ? ctx.config.host : '127.0.0.1';
  return new Promise((done) => {
    const req = request({ host, port: ctx.config.port, path: '/api/v1/info', agent: false, rejectUnauthorized: false, timeout: 5000 }, (res) => {
      const fingerprint = (res.socket as TLSSocket).getPeerCertificate().fingerprint256?.replaceAll(':', '').toLowerCase();
      let text = '';
      res.setEncoding('utf8').on('data', (chunk: string) => (text += chunk)).on('end', () => done(fingerprint === ctx.tls!.fingerprint ? (JSON.parse(text) as Info) : 'other'));
    });
    req.on('timeout', () => req.destroy(new Error('Nessuna risposta')));
    req.on('error', (error: NodeJS.ErrnoException) => done(error.code === 'EPROTO' ? 'other' : null));
    req.end();
  });
}

/** Che cosa non si può fare senza certi programmi, e con quale pacchetto si rimedia. */
function lacking(): string[] {
  const { vips, heif, ffmpeg, pdf } = new Tools(createLog('silent'));
  const needed: [path: string | null, what: string][] = [
    [vips ?? heif, 'libvips-tools (foto degli iPhone)'], [ffmpeg, 'ffmpeg (video e musica)'], [pdf, 'poppler-utils (anteprime dei PDF)'],
  ];
  return needed.filter(([path]) => !path).map(([, what]) => what);
}

async function status({ config, options }: Call): Promise<number> {
  checkArchive({ ...config, serverId: options['id'] ? null : config.serverId });
  if (options['id']) {
    const id = idOf(config.dataDir);
    // Chi lo chiede poi lo scrive nella configurazione, come root: e il database può averlo fatto chiunque.
    if (!isId(id)) throw new Refusal(`Nell'archivio in ${config.dataDir} l'id del server non è uno dei nostri.`);
    say(id);
    return 0;
  }
  const ctx = openArchive(config);
  const info = await ask(ctx);
  const isOn = info !== null && info !== 'other';
  if (isOn) say(`Mind ${info.version} è acceso.${info.version === VERSION ? '' : ` Per passare alla ${VERSION} va riavviato.`}`);
  else if (info) say(`Il server è spento: alla porta ${config.port} risponde un altro programma.`);
  else say(`Il server è spento, o non risponde alla porta ${config.port}.`);
  say();

  const { local, remote } = addresses(ctx);
  const { files, bytes } = ctx.db.get<{ files: number; bytes: number }>('SELECT count(*) AS files, ifnull(sum(size), 0) AS bytes FROM files')!;
  const { users } = ctx.db.get<{ users: number }>('SELECT count(*) AS users FROM users')!;
  const { bavail, blocks, bsize } = await statfs(config.dataDir);
  const copied = ctx.settings.get('last_backup_at');
  const nightly = process.env['NASS_COPIA'];
  const missing = lacking();
  table([
    ['Nome', ctx.settings.get('server_name')],
    ['Indirizzi', local.join('\n')],
    ['Da fuori casa', remote ?? 'nessun indirizzo impostato'],
    ['Codice di sicurezza', shortCode(ctx)],
    ['Cartella dei dati', config.dataDir],
    ['Id dell\'archivio', ctx.settings.get('server_id')],
    ['Contenuto', `${number.format(files)} file, ${amount(bytes)}; utenti: ${users}`],
    ['Spazio libero', `${amount(bavail * bsize)} su ${amount(blocks * bsize)}`],
    ['Copia su un altro disco', copied ? day.format(copied) : `mai. Per farla: nass copia ${nightly || '/percorso/del/disco'}`],
    ...(nightly ? [['Copia di ogni notte', nightly] as [string, string]] : []),
    ...(missing.length ? [['Programmi mancanti', missing.join(', ')] as [string, string]] : []),
  ]);
  if (needsSetup(ctx)) say('\nNon c\'è ancora un amministratore. Per cominciare: nass codice');
  return isOn ? 0 : 1;
}

// ---------------------------------------------------------------- codice, invito, collega, impronta

/** Le stesse cifre che mostra l'app quando chiede se il server è quello giusto. */
const shortCode = (ctx: Ctx): string => ctx.tls!.fingerprint.slice(0, 16).toUpperCase().match(/.{4}/g)!.join(' ');

function setupCode({ config }: Call): void {
  const ctx = openArchive(config);
  if (!needsSetup(ctx)) throw new Refusal('Mind è già configurato. Per far entrare una persona, o se ha dimenticato la password: nass invito nome-utente');
  const code = newSetupCode(ctx);
  say(qrTerminal(deepLink(ctx, 'pair', { s: code })));
  say("Apri Mind sull'iPhone e inquadra questo codice QR.");
  say(`Oppure apri ${addresses(ctx).local[0] ?? `https://localhost:${config.port}`} e usa il codice di configurazione  ${code}`);
  if (!config.setupCode) say('I codici mostrati prima non valgono più.');
}

function invite({ config, args: [username = ''] }: Call): void {
  const ctx = openArchive(config);
  if (needsSetup(ctx)) throw new Refusal('Mind non ha ancora un amministratore. Comincia da qui: nass codice');
  const user = ctx.db.get<{ id: string; username: string; display_name: string; active: number }>('SELECT id, username, display_name, active FROM users WHERE username = ?', username);
  if (!user) {
    const all = ctx.db.all<{ username: string }>('SELECT username FROM users ORDER BY username').map((one) => one.username);
    throw new Refusal(`Non c'è nessun utente «${username}». Ci sono: ${all.join(', ')}`);
  }
  if (!user.active) throw new Refusal(`L'accesso di ${user.display_name} è sospeso, e un invito non funzionerebbe. Prima riattivalo dal pannello.`);
  const made = ctx.db.tx(() => {
    record(ctx, null, 'user.invite', { type: 'user', id: user.id, name: user.display_name });
    return createInvite(ctx, user.id, null);
  });
  say(qrTerminal(made.link));
  say(`${user.display_name} apre Mind sull'iPhone e inquadra questo codice QR. Oppure manda questo messaggio:`);
  say(`\n${made.message}\n`);
  say(`Il suo nome utente è ${user.username}. Un invito nuovo annulla quello di prima.`);
}

function pair({ config }: Call): void {
  const ctx = openArchive(config);
  if (needsSetup(ctx)) throw new Refusal('Mind non ha ancora un amministratore. Comincia da qui: nass codice');
  const { local, remote } = addresses(ctx);
  say(qrTerminal(deepLink(ctx, 'pair')));
  say("Per chi ha già nome utente e password: apri Mind sull'iPhone e inquadra questo codice QR. Oppure scrivi uno di questi indirizzi:");
  list([...local, ...(remote ? [remote] : [])]);
  say(`Se l'app chiede se è il tuo server, deve mostrare  ${shortCode(ctx)}`);
}

function fingerprint({ config }: Call): void {
  const ctx = openArchive(config);
  say(shortCode(ctx));
  say(`\nSono le cifre che l'app mostra quando chiede se è il tuo server. L'impronta intera del certificato (SHA-256) è\n${ctx.tls!.fingerprint}`);
}

// ---------------------------------------------------------------- copia, ripristina, esporta, controlla

/** I lavori lunghi non devono rallentare chi sta usando il server. */
const yieldToOthers = (): void => setPriority(10);

async function copy({ config, args: [to = ''], options }: Call): Promise<number> {
  const { dataDir } = config;
  const folder = resolve(to);
  checkArchive(config, true);
  yieldToOthers();
  const { isMissing, isAway, passing } = about(dataDir, folder);
  if (passing) warn(`Attenzione: ${passing}`);
  else if (!isAway && !isMissing) warn(`Attenzione: ${folder} sta sullo stesso disco dei dati. Se si rompe quel disco perdi anche la copia: appena puoi fanne una altrove.`);

  // La copia che la pagina racconta è quella che resta anche quando questo disco si rompe.
  const isReal = isAway && !passing;
  const report = isReal || isMissing ? new CopyReport(dataDir) : null;
  const done = await reported(report, (more) => copyArchive(dataDir, folder, { force: options['conferma'] === true, ...more }));
  const lost = [...done.missing, ...done.damaged];
  const names = lost.length ? namesOf(dataDir, lost) : [];
  if (!lost.length && isReal) noteCopy(dataDir);
  report?.end(lost.length ? { code: 'unreadable_files', count: lost.length, names: names.slice(0, 20) } : null, done);
  say(`La copia in ${folder} è aggiornata: ${number.format(done.files)} file, ${amount(done.bytes)}.`);
  say(`Aggiunti ${number.format(done.added)} (${amount(done.addedBytes)}), tolti ${number.format(done.removed)} che in Mind non ci sono più.`);
  if (!lost.length) return 0;
  say(`\nMa di ${number.format(lost.length)} file il contenuto manca o è rovinato, qui e quindi anche nella copia:`);
  list(names);
  say('Se qualcuno ha ancora gli originali, li ricarichi. Per saperne di più: nass controlla --sha256');
  return 1;
}

/** Che cosa si sa della cartella della copia prima di cominciare. Se non risponde nemmeno a questo, che cosa non va lo scopre e lo dice la copia, provandoci. */
function about(dataDir: string, folder: string): { isMissing: boolean; isAway: boolean; passing: string | null } {
  try {
    return { isMissing: unplugged(folder) !== null, isAway: !disks.same(dataDir, folder), passing: fleeting(folder) };
  } catch {
    return { isMissing: true, isAway: true, passing: null };
  }
}

/** Fa la copia, e intanto la racconta sul terminale e alla pagina «Dischi», anche se finisce male o la si interrompe. */
async function reported(report: CopyReport | null, work: (options: CopyOptions) => Promise<Copied>): Promise<Copied> {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.once(signal, () => {
      report?.end({ code: 'failed' });
      // La seconda volta non c'è più nessuno ad ascoltarlo: finisce come sarebbe finita senza di noi.
      process.kill(process.pid, signal);
    });
  }
  const show = meter();
  try {
    return await work({
      onStart: () => report?.begin(),
      onStep(step) {
        report?.step(step);
        if (step === 'check') say('Ho copiato tutto. È la prima copia in questa cartella: ora la rileggo da cima a fondo, per essere certo che il disco la conservi.');
        else warn('Qualche file è arrivato rovinato. Lo copio di nuovo.');
      },
      progress(...numbers) {
        show(...numbers);
        report?.advance(...numbers);
      },
    });
  } catch (error) {
    report?.end((error instanceof Refusal && error.reason) || { code: 'failed' });
    throw error;
  }
}

/** Quando è stata fatta l'ultima copia: lo mostra il pannello, e conta solo se è completa. */
function noteCopy(dataDir: string): void {
  try {
    asOwner(dataDir, () => {
      const db = new Db(join(dataDir, 'nass.db'), 30_000);
      try {
        new Settings(db).set('last_backup_at', Date.now());
      } finally {
        db.close();
      }
    });
  } catch (error) {
    warn(`La copia è a posto, ma in Mind non posso segnarlo. ${databaseTrouble(error) ?? String(error)}`);
  }
}

/** I nomi dei file di certi contenuti, come si possono dire a chi amministra. */
const namesOf = (dataDir: string, objects: string[]): string[] =>
  asOwner(dataDir, () => peek(join(dataDir, 'nass.db'), (db) => objects.map(labels(db)).filter((label) => label !== null)));

async function restore({ config, args: [from = ''] }: Call): Promise<number> {
  const source = resolve(from);
  const done = await restoreArchive(source, config.dataDir, meter());
  say(`Ho rimesso l'archivio di «${done.serverName}» in ${config.dataDir}: ${number.format(done.files)} file, ${amount(done.bytes)}.`);
  if (done.replaced) say(`Il database di prima è in ${done.replaced}`);
  if (done.strays) say(`Ci sono anche ${number.format(done.strays)} contenuti di cui questa copia non sa nulla, perché arrivati dopo. Li elenca  nass controlla  e tra un mese si eliminano.`);
  if (!done.hasIdentity) say('Nella copia manca il certificato: il server ne farà uno nuovo, e ogni iPhone andrà ricollegato con  nass collega');
  if (config.serverId && config.serverId !== done.serverId) say(`Nella configurazione del server ora va scritto  NASS_SERVER_ID=${done.serverId}`);
  const lost = [...done.missing, ...done.damaged];
  if (lost.length) {
    say(`\nMa di ${number.format(lost.length)} file il contenuto manca o è rovinato:`);
    list(namesOf(config.dataDir, lost));
  }
  say('\nOra si può accendere il server.');
  return lost.length ? 1 : 0;
}

async function exportTo({ config, args: [to = ''], options }: Call): Promise<number> {
  const by = { classe: 'class', class: 'class', utente: 'user', user: 'user' }[String(options['per'] ?? 'classe')] as 'class' | 'user' | undefined;
  if (!by) throw new Exit(WRONG_USE, 'Dopo --per ci va  classe  oppure  utente.');
  const folder = resolve(to);
  checkArchive(config, true);
  yieldToOthers();
  const done = await exportFiles(config.dataDir, folder, by, (options['utente'] as string | undefined) ?? null, meter());
  say(`In ${folder} ci sono ${number.format(done.files)} file, ${amount(done.bytes)}.`);
  if (done.linked) say('Stanno sullo stesso disco di Mind, quindi non occupano altro spazio. Si possono leggere, copiare ed eliminare; per modificarne uno, copialo prima altrove.');
  if (done.trashed) say(`Nel cestino di Mind ne restano ${number.format(done.trashed)}, che non ho esportato.`);
  const lost = [...done.missing.map((name) => `«${name}»: il contenuto manca`), ...done.damaged.map((name) => `«${name}»: il contenuto è rovinato`)];
  if (!lost.length) return 0;
  say(`\nPer ${number.format(lost.length)} file qualcosa non va:`);
  list(lost);
  return 1;
}

async function check({ config, args: [folder], options }: Call): Promise<number> {
  const dataDir = folder ? resolve(folder) : config.dataDir;
  checkArchive(folder ? { ...config, dataDir, serverId: null } : config, true);
  const isBackup = isCopy(dataDir);
  yieldToOthers();
  const found = await inspect(dataDir, options['sha256'] === true, meter());
  const why: Record<Broken['why'], string> = { missing: 'il contenuto manca', size: 'la dimensione non è quella giusta', content: 'il contenuto è rovinato' };
  if (found.database.length) {
    say('Il database è rovinato:');
    list(found.database);
    say();
  }
  if (found.broken.length) {
    say(`Per ${number.format(found.broken.length)} file qualcosa non va:`);
    list(found.broken.map((one) => `${one.label}: ${why[one.why]} (${one.path}${isBackup && one.why === 'content' ? DAMAGED : ''})`), 1000);
    say();
  }
  const describe = ({ modifiedAt, size, mime, path }: Orphan): string => `${day.format(modifiedAt)}, ${amount(size)}, ${mime}: ${path}`;
  if (found.orphans.length) {
    say(`Contenuti che nessun file usa: ${number.format(found.orphans.length)}. La pulizia notturna li sposta in lost/, e lì restano un mese.`);
    list(found.orphans.map(describe), 1000);
    say();
  }
  if (found.lost.length) {
    say(`Contenuti messi da parte in lost/, che un mese dopo lo spostamento si eliminano: ${number.format(found.lost.length)}`);
    list(found.lost.map(describe), 1000);
    say();
  }
  const problems = found.database.length + found.broken.length;
  say(`${problems ? 'Ho controllato' : 'Tutto a posto:'} ${number.format(found.files)} file, ${amount(found.bytes)}.${options['sha256'] ? '' : ' Per rileggerli tutti da cima a fondo: nass controlla --sha256'}`);
  if (isBackup && problems) {
    markDamaged(dataDir, found.broken.filter((one) => one.why === 'content').map((one) => one.path));
    say(`Per rimettere a posto la copia:  nass copia ${dataDir}`);
  }
  return problems ? 1 : 0;
}

// ---------------------------------------------------------------- Il comando

const COMMANDS: Command[] = [
  { name: 'stato', alias: 'status', usage: '[--id]', help: 'Il server è acceso? Indirizzi, spazio, ultima copia', more: 'Con --id scrive soltanto l\'id dell\'archivio.', options: { id: { type: 'boolean' } }, run: status },
  { name: 'codice', alias: 'setup-code', usage: '', help: 'Il codice QR per configurare un server nuovo', run: setupCode },
  { name: 'invito', alias: 'invite', usage: '<nome-utente>', help: 'Un invito nuovo, anche per chi ha dimenticato la password', args: [1, 1], run: invite },
  { name: 'collega', alias: 'pair', usage: '', help: 'Il codice QR per collegare un altro iPhone', run: pair },
  { name: 'impronta', alias: 'fingerprint', usage: '', help: 'Il codice di sicurezza del server, da confrontare con quello dell\'app', run: fingerprint },
  {
    name: 'copia', alias: 'backup', usage: '<cartella> [--conferma]', help: 'Copia di sicurezza completa, meglio se su un altro disco', args: [1, 1], options: { conferma: { type: 'boolean' } }, isWide: true, run: copy,
    more: 'Il server può restare acceso. La prima volta copia tutto, poi solo le novità; se si interrompe basta ripeterla.\n'
      + 'Si ferma se dalla copia sparirebbe più di metà dei file: con --conferma va avanti lo stesso.',
  },
  {
    name: 'ripristina', alias: 'restore', usage: '<cartella o file>', help: 'Rimette una copia di sicurezza', args: [1, 1], isWide: true, run: restore,
    more: 'Il server si spegne e si riaccende da solo; con Docker va spento prima.\n'
      + 'Con la cartella di una copia ricrea tutto l\'archivio, e gli iPhone già collegati continuano a funzionare.\n'
      + 'Con una delle copie notturne (backups/nass-AAAAMMGG.db nella cartella dei dati) rimette solo il database, se si è rovinato.',
  },
  {
    name: 'esporta', alias: 'export', usage: '<cartella> [--per classe|utente] [--utente nome]', help: 'Tutti i file in cartelle normali, con i loro nomi', args: [1, 1],
    options: { per: { type: 'string' }, utente: { type: 'string' } }, isWide: true, run: exportTo,
    more: 'Con --per classe, come se non si dice nulla, una cartella per ogni classe; con --per utente le cartelle di ognuno.\n'
      + 'Ci sono i file di tutti, anche quelli privati; con --utente solo quelli di una persona. La cartella dev\'essere vuota.',
  },
  {
    name: 'controlla', alias: 'check', usage: '[cartella] [--sha256]', help: 'Ogni file ha il suo contenuto?', args: [0, 1], options: { sha256: { type: 'boolean' } }, isWide: true, run: check,
    more: 'Con --sha256 rilegge tutto da cima a fondo: può durare ore. Con una cartella controlla la copia che contiene.',
  },
  { name: 'crea', alias: 'create', usage: '', help: 'Crea l\'archivio, una volta sola, prima di accendere il server', run: create },
  { name: 'aiuto', alias: 'help', usage: '[comando]', help: 'Questo elenco, o i dettagli di un comando', args: [0, 1], run: ({ args: [word] }) => help(word) },
];

const find = (word: string): Command | undefined => COMMANDS.find(({ name, alias }) => word === name || word === alias);

function help(word?: string): void {
  if (!word) {
    say(`Wach0ss - Mind ${VERSION}\n`);
    table(COMMANDS.map(({ name, usage, help: text }) => [`nass ${name} ${usage.replace(/ ?\[.*/, '')}`.trimEnd(), text]));
    say('\nPer i dettagli di un comando: nass aiuto copia');
    return;
  }
  const command = find(word);
  if (!command) throw new Exit(WRONG_USE, `Non conosco il comando «${word}». L'elenco è in  nass aiuto`);
  say(`nass ${command.name} ${command.usage}`.trimEnd());
  say(`\n${command.help}${command.help.endsWith('?') ? '' : '.'}${command.more ? `\n${command.more}` : ''}`);
}

function parse(command: Command, rest: string[]): { args: string[]; options: Call['options'] } {
  const usage = `Si scrive così: nass ${command.name} ${command.usage}`.trimEnd();
  try {
    const { values, positionals } = parseArgs({ args: rest, options: { ...command.options, help: { type: 'boolean', short: 'h' } }, allowPositionals: true });
    const [least, most] = command.args ?? [0, 0];
    // Un argomento vuoto viene da una variabile vuota di chi ha scritto uno script: sarebbe la cartella in cui ci si trova.
    if (values['help'] || (positionals.length >= least && positionals.length <= most && positionals.every(Boolean))) return { args: positionals, options: values as Call['options'] };
  } catch (error) {
    if (!String((error as NodeJS.ErrnoException).code).startsWith('ERR_PARSE_ARGS')) throw error;
  }
  throw new Exit(WRONG_USE, usage);
}

async function main([word = '', ...rest]: string[]): Promise<number> {
  if (word === '--version') return say(VERSION) ?? 0;
  if (!word || word === '--help' || word === '-h') return help() ?? (word ? 0 : WRONG_USE);
  const command = find(word);
  if (!command) throw new Exit(WRONG_USE, `Non conosco il comando «${word}». L'elenco è in  nass aiuto`);
  const { args, options } = parse(command, rest);
  if (options['help']) return help(command.name) ?? 0;
  const config = readConfig();
  if (!command.isWide) becomeOwner(config.dataDir);
  return (await command.run({ config, args, options })) ?? 0;
}

function explain(error: unknown): number {
  if (error instanceof Exit || error instanceof Refusal) {
    warn(error.message);
    return error instanceof Exit ? error.code : 1;
  }
  warn(databaseTrouble(error) ?? (error instanceof Error ? (error.stack ?? error.message) : String(error)));
  return 1;
}

process.umask(0o077);
// `nass controlla | head`: chi leggeva ha visto abbastanza.
process.stdout.on('error', (error: NodeJS.ErrnoException) => process.exit(error.code === 'EPIPE' ? 0 : 1));
process.exitCode = await main(process.argv.slice(2)).catch(explain);
