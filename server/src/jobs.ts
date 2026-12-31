import { uptime } from 'node:os';
import { setImmediate as pause } from 'node:timers/promises';
import { removeExpiredSessions } from './auth/sessions.ts';
import { dailyBackup } from './backup.ts';
import { purgeDeletedEvents } from './calendar/model.ts';
import type { Ctx } from './core/context.ts';
import { purgeDeletedExpenses } from './expenses/model.ts';
import { cleanOrphans, cleanUploads, shiftUploads } from './files/cleanup.ts';
import { trimJournal } from './files/sync.ts';
import { purgeExpired, shiftTrash } from './files/trash.ts';
import { resumeMedia } from './media/queue.ts';
import { purgeNotices } from './notices/model.ts';

// Ciò che il server fa da solo: all'avvio riprende le analisi rimaste, ogni notte fa le pulizie e la copia del database, e intanto tiene d'occhio l'orologio.

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/** In un oggetto perché le prove li possano cambiare. */
export const TIMES = {
  /** Ogni quanto si guarda se è ora. */
  every: 30_000,
  /** Quanto si aspetta dopo l'avvio, che ha già il suo da fare. */
  first: 2 * 60_000,
  /** Da quanto è acceso il computer. Non segue le correzioni dell'ora, e a differenza di `performance.now()` conta anche il tempo in cui il computer dorme. */
  sinceBoot: (): number => uptime() * 1000,
};

// ---------------------------------------------------------------- I lavori

const KEEP_ACTIVITY = 400 * DAY;
const CHUNK = 500;

const removeExpiredInvites = (ctx: Ctx): number => ctx.db.run('DELETE FROM invites WHERE expires_at <= ?', ctx.now());

/** Gli id crescono con il tempo: si guardano ogni volta solo i più vecchi, non tutto il registro. */
async function trimActivity(ctx: Ctx): Promise<void> {
  const OLDEST = `DELETE FROM activity WHERE id IN (SELECT id FROM (SELECT id, at FROM activity ORDER BY id LIMIT ${CHUNK}) WHERE at < ?)`;
  while (ctx.db.run(OLDEST, ctx.now() - KEEP_ACTIVITY) === CHUNK) await pause();
}

/** Aiuta SQLite a scegliere gli indici. Un campione basta: leggere tutto fermerebbe il server per secondi. */
const optimize = (ctx: Ctx): void => ctx.db.raw.exec('PRAGMA analysis_limit = 400; PRAGMA optimize');

type Job = [name: string, work: (ctx: Ctx) => unknown];

/** Ciò che è vecchio si elimina, e che cosa è vecchio lo dice l'ora. */
const CLEANING: Job[] = [
  ['cestino scaduto', purgeExpired],
  ['caricamenti abbandonati', cleanUploads],
  ['contenuti senza riga', cleanOrphans],
  ['diario della sincronizzazione', trimJournal],
  ['eventi eliminati', purgeDeletedEvents],
  ['spese eliminate', purgeDeletedExpenses],
  ['avvisi vecchi', purgeNotices],
  ['sessioni scadute', removeExpiredSessions],
  ['inviti scaduti', removeExpiredInvites],
  ['registro delle attività', trimActivity],
];

/** La copia è l'ultima: così contiene il risultato di tutto il resto. */
const UPKEEP: Job[] = [
  ['statistiche del database', optimize],
  ['copia del database', dailyBackup],
];

/**
 * Se i lavori non si fanno da così tanto, o il server è rimasto spento, o l'ora è sbagliata: basta scrivere il mese o l'anno sbagliato, e in mezzo minuto
 * sparirebbe il cestino di tutti. Nel dubbio le pulizie aspettano la notte dopo.
 */
const LONG_AGO = 25 * DAY;

// ---------------------------------------------------------------- L'orologio

const JUMP = 2 * 60_000;
/** Un salto si misura per difetto: qualche sistema arrotonda al secondo il tempo dall'accensione, e il file cestinato un attimo prima resterebbe indietro. */
const MARGIN = 2000;

/** Le date da cui dipende quando qualcosa sparisce o smette di valere. */
const DATES = [
  'UPDATE invites SET created_at = created_at + :delta, expires_at = expires_at + :delta WHERE created_at BETWEEN :since AND :until',
  'UPDATE events SET deleted_at = deleted_at + :delta WHERE deleted_at BETWEEN :since AND :until',
  'UPDATE expenses SET deleted_at = deleted_at + :delta WHERE deleted_at BETWEEN :since AND :until',
  'UPDATE notices SET created_at = created_at + :delta WHERE created_at BETWEEN :since AND :until',
  'UPDATE sessions SET last_used_at = last_used_at + :delta WHERE last_used_at BETWEEN :since AND :until',
];

/**
 * Un Raspberry fino al 4 non ha orologio: si accende con l'ora dell'ultimo spegnimento, e la corregge quando arriva la rete. In quel momento ciò che è
 * stato scritto dall'accensione diventa di colpo vecchio di giorni, e un file appena cestinato sparirebbe la notte stessa: quelle date si spostano con l'orologio.
 */
function watchClock(ctx: Ctx): () => void {
  // L'ora in cui si è acceso il computer, e non solo Mind: se intanto Mind si è riavviato, ciò che aveva scritto prima ha la stessa ora sbagliata.
  let boot = -TIMES.sinceBoot() + ctx.now();
  let since = boot;
  return () => {
    const jump = Math.floor(ctx.now() - TIMES.sinceBoot() - boot);
    if (jump > JUMP) {
      const delta = jump - MARGIN;
      ctx.db.tx(() => {
        shiftTrash(ctx, delta, since);
        shiftUploads(ctx, delta, since);
        for (const sql of DATES) ctx.db.run(sql, { delta, since, until: ctx.now() - delta });
      });
      since += delta;
      ctx.log.info(`L'ora del sistema è andata avanti di ${Math.round(jump / 60_000)} minuti: ho corretto le date scritte dall'accensione`);
    } else if (jump < -JUMP) {
      since = ctx.now();
    }
    boot += jump;
  };
}

// ---------------------------------------------------------------- Quando

/** Alle tre e mezza di notte. Se a quell'ora il server era spento, appena è passato più di un giorno dall'ultima volta. */
function isDue(now: number, last: number): boolean {
  // Un'ultima volta nel futuro è di quando l'orologio era sbagliato.
  if (now - last > 26 * HOUR || last - now > HOUR) return true;
  const night = new Date(now).setHours(3, 30, 0, 0);
  return last < night && now >= night && now < night + 2 * HOUR;
}

/** Restituisce la funzione che ferma tutto, da aspettare prima di chiudere il database. */
export function startJobs(ctx: Ctx): () => Promise<void> {
  const readyAt = performance.now() + TIMES.first;
  const checkClock = watchClock(ctx);
  let last = Number(ctx.db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'jobs_at'")?.value ?? 0);
  let running: Promise<void> | null = null;
  let stopped = false;

  /** Un lavoro che non riesce non ferma né gli altri né il server. */
  const attempt = async (name: string, work: (ctx: Ctx) => unknown): Promise<void> => {
    if (stopped) return;
    try {
      // Il lavoro si fida dell'ora: si guarda che sia giusta subito prima.
      checkClock();
      await work(ctx);
    } catch (error) {
      if (!stopped) ctx.log.error(`Un lavoro del server non è riuscito: ${name}`, error);
    }
  };

  const run = async (): Promise<void> => {
    const jobs = ctx.now() - last > LONG_AGO ? UPKEEP : [...CLEANING, ...UPKEEP];
    // Si segna prima di cominciare: un lavoro che facesse cadere il server si ripeterebbe a ogni riavvio.
    last = ctx.now();
    const note = "INSERT INTO settings (key, value) VALUES ('jobs_at', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value";
    await attempt('data', () => ctx.db.run(note, JSON.stringify(last)));
    for (const [name, work] of jobs) await attempt(name, work);
    if (!stopped) ctx.log.info(`${jobs === UPKEEP ? 'Copia' : 'Pulizie e copia'} del database: fatto`);
  };

  // Le analisi che l'ultimo spegnimento ha interrotto. Possono durare ore: nessuno le aspetta, neanche chi spegne.
  void attempt('analisi dei file', resumeMedia);

  const timer = setInterval(() => {
    if (running) return;
    void attempt('orologio', () => {
      if (performance.now() < readyAt || !isDue(ctx.now(), last)) return;
      running = run().finally(() => (running = null));
    });
  }, TIMES.every);
  timer.unref();

  return async () => {
    stopped = true;
    clearInterval(timer);
    await running;
  };
}
