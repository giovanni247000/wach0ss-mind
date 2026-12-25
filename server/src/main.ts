import { newSetupCode, needsSetup } from './auth/setup.ts';
import { createApp, MissingArchive, type App } from './app.ts';
import { readConfig } from './config.ts';
import { databaseTrouble } from './core/errors.ts';
import { addresses, deepLink } from './net/links.ts';
import { qrTerminal } from './net/qr.ts';

// Tutto ciò che il server scrive è leggibile solo dal suo utente.
process.umask(0o077);
const config = readConfig();
const app = open();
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

function open(): App {
  try {
    return createApp(config);
  } catch (error) {
    process.stderr.write(`${databaseTrouble(error) ?? (error as Error).message}\n`);
    process.exit(error instanceof MissingArchive ? 78 : 1);
  }
}

/** Le stesse cifre che mostra l'app quando chiede "È il tuo server?". */
function shortCode(fingerprint: string): string {
  return fingerprint.slice(0, 16).toUpperCase().match(/.{4}/g)!.join(' ');
}
