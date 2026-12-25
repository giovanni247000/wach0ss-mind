import { closeSync, constants, existsSync, fstatSync, openSync, statSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { watchDisk } from './disks.ts';

// Una cartella tenuta aperta mentre ci si lavora. Se il suo disco si stacca, lo stesso percorso porta a una cartella qualunque del disco di sistema, e a
// scriverci lo si riempirebbe.

export interface Anchor {
  /** Vale quanto il percorso normale, ma porta sempre a quella cartella. */
  readonly path: string;
  /** Al suo posto c'è ancora lei, e il suo disco è collegato. */
  isThere(): boolean;
  close(): void;
}

/** `folder` è un percorso vero: se l'ultimo pezzo è un collegamento ci si ferma. */
export function anchor(folder: string): Anchor {
  const file = openSync(folder, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  const { dev, ino } = fstatSync(file);
  let isPulled = false;
  // Un servizio che ha un elenco dei dischi tutto suo continua a vedere anche quello che non c'è più.
  const unwatch = watchDisk(folder, () => { isPulled = true; }, { every: 500 });
  return {
    // Linux dà un percorso anche a ciò che è già aperto. Dove non c'è (sul Mac, per le prove) si usa quello di partenza.
    path: existsSync('/proc/self/fd') ? `/proc/self/fd/${file}` : folder,
    isThere() {
      if (isPulled) return false;
      try {
        const now = statSync(folder);
        return now.dev === dev && now.ino === ino;
      } catch {
        return false;
      }
    },
    close() {
      unwatch();
      closeSync(file);
    },
  };
}

/** Dopo un errore: il disco si è staccato? Gli errori arrivano qualche istante prima che il sistema se ne accorga. */
export async function wasPulled(isPulled: () => boolean): Promise<boolean> {
  for (let tries = 0; !isPulled() && tries < 20; tries++) await pause(100);
  return isPulled();
}

/**
 * Le cartelle da cui si legge e in cui si scrive, tenute aperte finché dura il lavoro. Se il disco di una si stacca ci si ferma: ciò che da lì non si legge più non è perso, e
 * chi lo crede perso finirebbe il lavoro senza.
 */
export class Hold {
  readonly #held: { anchor: Anchor; gone: () => Error }[] = [];

  /** `gone`: che cosa dire se il suo disco si stacca. */
  add(folder: string, gone: () => Error): Anchor {
    const one = anchor(folder);
    this.#held.push({ anchor: one, gone });
    return one;
  }

  check(): void {
    const lost = this.#held.find(({ anchor }) => !anchor.isThere());
    if (lost) throw lost.gone();
  }

  /** Qualcosa non si legge, o non si scrive: è rovinato, o il suo disco si sta staccando? */
  async doubt(): Promise<void> {
    await wasPulled(() => this.#held.some(({ anchor }) => !anchor.isThere()));
    this.check();
  }

  close(): void {
    for (const { anchor } of this.#held) anchor.close();
  }
}
