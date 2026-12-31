// Segnali interni "è cambiato qualcosa": li ascoltano gli aggiornamenti dal vivo.

export type Topic = 'files' | 'folders' | 'calendar' | 'expenses' | 'playlists' | 'classes' | 'me' | 'users' | 'disks' | 'notices';

export interface Change {
  topics: Topic[];
  /** Sessione che ha fatto la modifica, per non farle rileggere ciò che sa già. */
  origin: string | null;
  /** Solo questi utenti; assente = tutti. */
  users?: string[];
}

export class Bus {
  #listeners = new Set<(change: Change) => void>();

  subscribe(listener: (change: Change) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  emit(change: Change): void {
    for (const listener of this.#listeners) listener(change);
  }
}
