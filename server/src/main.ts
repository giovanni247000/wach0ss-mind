import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { newSetupCode, needsSetup } from './auth/setup.ts';
import { createApp, MissingArchive, type App } from './app.ts';
import { readConfig } from './config.ts';
import { databaseTrouble } from './core/errors.ts';
import { disks, watchDisk, type Stuck } from './disks.ts';
import { addresses, deepLink } from './net/links.ts';
import { qrTerminal } from './net/qr.ts';
import { settleIn } from './storage/move.ts';

// Tutto ciò che il server scrive è leggibile solo dal suo utente.
process.umask(0o077);
const config = readConfig();
/**
 * Dopo un errore grave un disco torna a funzionare solo se lo si ricollega. Se chi ha avviato il server lo può fare, glielo si chiede fermandosi con questo codice:
 * deploy/ricollega.sh.
 */
const CHECK_DISK = (process.env['NASS_RICOLLEGA'] ?? '').split(' ').some((point) => point && `${config.dataDir}/`.startsWith(`${point}/`)) ? 74 : null;
const app = await open();
const { ctx } = app;

process.on('unhandledRejection', (error) => ctx.log.error('Errore non gestito', error));

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) process.exit(1);
    stopping = true;
    ctx.log.info('Spegnimento…');
    void app.close().then(
      () => process.exit(0),
      (error: unknown) => {
        ctx.log.error('Spegnimento non riuscito', error);
        process.exit(1);
      },
    );
  });
}

await app.start().catch((error: NodeJS.ErrnoException) => {
  const text: Record<string, string> = {
    EADDRINUSE: `La porta ${config.port} è già usata da un altro programma. Scegline un'altra con NASS_PORT.`,
    EACCES: `Non ho il permesso di usare la porta ${config.port}. Scegline una sopra 1024 con NASS_PORT.`,
  };
  ctx.log.error(text[error.code ?? ''] ?? 'Il server non è partito', text[error.code ?? ''] ? undefined : error);
  process.exit(1);
});

// L'archivio è questo: se uno spostamento si è interrotto alla fine, il suo biglietto direbbe di no a chi un giorno trova qui questi file. Dove non si può scrivere, resta.
await settleIn(config.dataDir).catch(() => {});

// Senza il suo disco il server non può fare nulla, e non si riprende nemmeno quando torna: si ferma, e systemd (o Docker) lo riaccende finché non lo ritrova.
// Se è anche il disco del sistema non c'è niente da sorvegliare: senza quello non resterebbe acceso nulla.
if (!disks.same('/', config.dataDir)) {
  let isLeaving = false;
  const leave = (code: number, why: 'disk' | 'disk_error', text: string): void => {
    if (isLeaving || stopping) return;
    isLeaving = true;
    ctx.log.error(text);
    ctx.live.leave(why);
    setTimeout(() => process.exit(code), 500);
  };
  watchDisk(join(config.dataDir, 'nass.db'), () => leave(78, 'disk', 'Il disco con i file di Mind si è staccato. Mi fermo, e riparto quando torna.'));
  if (CHECK_DISK !== null) {
    const wasReadOnly = ctx.disks.isReadOnly;
    const reconnect = async (how: Stuck): Promise<void> => {
      // Se non ci si poteva scrivere già all'inizio, o di nuovo appena ricollegato, rifarlo non serve. Finché si legge si resta accesi, e i file si possono portare altrove.
      if (how === 'write' && (wasReadOnly || (ctx.disks.isBack && process.uptime() < 600))) return;
      // Forse è proprio ciò che si sta facendo: allora si lascia finire, e il server riparte dall'altro disco.
      while (how === 'write' && (await ctx.disks.isWorking())) await pause(10_000);
      // Uno strappato via dà errori un istante prima di sparire: se è così, lo dice chi lo sorveglia.
      await pause(4000);
      leave(CHECK_DISK, 'disk_error', 'Mi fermo, lo faccio controllare e ricollegare, e riparto.');
    };
    ctx.disks.onStuck = (how) => void reconnect(how);
  }
}

const { local, remote } = addresses(ctx);
ctx.log.info(`Mind è acceso: ${[...local, ...(remote ? [remote] : [])].join('  ')}`);
if (ctx.tls) ctx.log.info(`Codice di sicurezza del certificato: ${shortCode(ctx.tls.fingerprint)}`);

if (needsSetup(ctx)) {
  const code = newSetupCode(ctx);
  const link = deepLink(ctx, 'pair', { s: code });
  process.stdout.write(
    `\n${qrTerminal(link)}\nPer cominciare apri Mind sull'iPhone e inquadra questo codice QR.\n` +
      `Oppure apri ${local[0] ?? `https://localhost:${config.port}`} e usa il codice di configurazione  ${code}\n\n`,
  );
}

async function open(): Promise<App> {
  try {
    return createApp(config);
  } catch (error) {
    const isStuck = CHECK_DISK !== null && (await disks.stuck(config.dataDir)) !== null;
    process.stderr.write(`${isStuck ? 'Il disco con i file di Mind dà errori: lo faccio controllare e ricollegare, e ci riprovo.' : (databaseTrouble(error) ?? (error as Error).message)}\n`);
    process.exit(isStuck ? CHECK_DISK! : error instanceof MissingArchive ? 78 : 1);
  }
}

/** Le stesse cifre che mostra l'app quando chiede "È il tuo server?". */
function shortCode(fingerprint: string): string {
  return fingerprint.slice(0, 16).toUpperCase().match(/.{4}/g)!.join(' ');
}
