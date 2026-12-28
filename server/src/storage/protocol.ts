// I dischi: ciò che si dicono il server, che non ha permessi, e l'aiutante di root (helper.ts), l'unico che li tocca.
// Una richiesta è una riga JSON, e così la risposta. Chi lavora risponde con un codice e dei numeri: le frasi stanno nella pagina.

export type Code =
  // Perché un disco non si può usare così.
  | 'system' // ci sta il sistema
  | 'archive_here' // ci stanno i file di Mind: le copie vanno altrove
  | 'backup_here' // ci stanno le copie: i file di Mind vanno altrove
  | 'used' // lo usa già questo computer per altro
  | 'read_only' // protetto da scrittura
  | 'too_small' // needed, room
  | 'format' // format: da qui in quel formato non si può usare
  | 'nothing' // non c'è niente da aprire, o non c'è l'archivio che si voleva
  | 'folder' // la cartella che contiene l'archivio ha un nome che da qui non si può usare
  | 'newer' // l'archivio viene da una versione più nuova di Mind
  | 'not_empty' // questo Mind ha già dei file: non può passare a quelli di un altro
  | 'previous' // ci sono ancora i file di prima: si eliminano, o se ne toglie l'avviso, e poi si può
  | 'unseen' // non si è ancora guardato che cosa contiene
  | 'replug' // contiene qualcosa, ed è collegato da troppo tempo: va staccato e riattaccato
  | 'internal' // sta dentro il computer: da qui non si cancella, e non si stacca
  | 'twin' // ce n'è un altro che non si distingue da questo
  | 'unknown_system' // non si capisce su quale disco sta il sistema: non se ne cancella nessuno
  | 'missing_program' // program, package
  | 'old_linux' // il sistema non numera i dischi: non si può essere certi di cancellare quello scelto
  | 'mind_data' // contiene dati di Mind, e chi chiede non ha detto di volerli perdere
  // Perché adesso non si è potuto fare.
  | 'busy' // by: 'job', 'copy', 'update', 'import'. Un lavoro alla volta
  | 'changed' // il disco non c'è più, o non è più com'era
  | 'desktop' // è aperto nel desktop di questo computer
  | 'in_use' // lo sta usando un altro programma
  | 'gone' // il file o la cartella non c'è
  | 'unreadable' // il disco dà errore mentre si legge
  | 'dirty' // Windows non l'ha chiuso bene: non ci si può scrivere
  // Perché un lavoro è finito male.
  | 'unplugged' // si è scollegato; from: true se è quello da cui si copiava
  | 'no_space' // needed, room
  | 'disk_errors' // non conserva ciò che riceve
  | 'damaged' // il controllo ha trovato un danno che da solo non sa riparare: com'è non si collega
  | 'fake' // claimed, real: dichiara più spazio di quanto ne ha; `real` è 0 se perde tutto ciò che riceve
  | 'erase_interrupted' // cancellato a metà
  | 'unreadable_files' // count, names: contenuti che dal disco di prima non si leggono più
  | 'not_starting' // il server con i file nuovi non parte
  | 'quota' // needed, room: lo spazio concesso a chi importa non basta
  | 'failed'; // tutto il resto: il motivo è nel registro del computer

/** Un codice e ciò che serve per raccontarlo. */
export interface Reason {
  code: Code;
  [detail: string]: unknown;
}

/** Si può, o perché no. */
export type Verdict = { ok: true } | ({ ok: false } & Reason);

/** Come `Verdict`, per un uso che può chiedere di cancellare prima il disco. `room`: quanto spazio ci sarebbe per Mind. */
export type Choice = { ok: true; erase: boolean; room: number } | ({ ok: false } & Reason);

// ---------------------------------------------------------------- Che cosa c'è

/** `job`: ci si sta lavorando, o il lavoro è rimasto a metà; `other`: lo usa già questo computer, per cose che non sono di Mind. */
export type Use = 'system' | 'archive' | 'backup' | 'previous' | 'job' | 'other';

export interface Disk {
  /** Cambia ogni volta che lo si ricollega: una richiesta vecchia non può toccare il disco sbagliato. */
  id: string;
  /** Resta uguale: serve a ricordarsi di lui. */
  key: string;
  /** Il nome che gli ha dato chi lo usa, oppure marca e modello; null se non dicono nulla. */
  name: string | null;
  /** Le ultime cifre del numero di serie, di solito scritte sull'etichetta: distinguono due dischi uguali. */
  serial: string | null;
  /** `card`: una scheda SD; `memory`: la memoria saldata di certi computer; `internal`: un disco dentro il computer. */
  kind: 'disk' | 'stick' | 'card' | 'memory' | 'internal';
  size: number;
  /** A che cosa serve adesso. Vuoto: Mind non lo usa. */
  uses: Use[];
  parts: Part[];
  /** null: non l'ho ancora guardato, oppure serve ad altro e non lo guardo. */
  contents: Contents | null;
  /** Riassume ciò che si vede qui: chi conferma una cancellazione lo rimanda, e se intanto è cambiato non si cancella nulla. */
  mark: string;
  can: { look: Verdict; eject: Verdict; erase: Verdict; archive: Choice; backup: Choice; adopt: Verdict };
}

/** Una parte del disco che contiene, o può contenere, dei file. */
export interface Part {
  /** Anche questo cambia ogni volta che si ricollega il disco. */
  id: string;
  /** Il nome che le ha dato chi l'ha formattata: resta anche se una scheda SD passa in un altro lettore. null se non ne ha uno. */
  key: string | null;
  label: string | null;
  /** Come lo chiama Linux: "ext4", "ntfs", "exfat", "vfat", "apfs", "crypto_LUKS"… */
  format: string | null;
  size: number;
  /** null finché non la si è guardata. */
  used: number | null;
  free: number | null;
  /** Si può guardare che cosa contiene. */
  readable: boolean;
}

export interface Contents {
  /** `blank`: non c'è mai stato scritto nulla; `unreadable`: c'è qualcosa, ma non si sa che cosa. */
  state: 'files' | 'empty' | 'blank' | 'unreadable';
  /** Perché non si legge: cifrato, di un Mac, parte di un volume su più dischi, manca il programma che lo apre (ntfs-3g), in un formato che questo computer non sa aprire, rovinato, sconosciuto. */
  why: 'encrypted' | 'mac' | 'volume' | 'program' | 'format' | 'broken' | 'unknown' | null;
  used: number | null;
  /** Le prime cose che si vedono aprendolo, e quante altre ce ne sono. */
  names: string[];
  more: number;
  /** C'è anche una parte che non si legge. */
  hidden: boolean;
  /** C'è un sistema operativo: forse è il disco di un computer. */
  system: 'windows' | 'linux' | 'raspberry' | 'mac' | null;
  mind: MindData | null;
}

/** Dati di Mind trovati su un disco. */
export interface MindData {
  /** `previous`: i file rimasti dopo uno spostamento; `arriving`: uno spostamento non finito. */
  what: 'archive' | 'copy' | 'previous' | 'arriving';
  part: string;
  path: string[];
  server_id: string;
  server_name: string;
  /** È di questo stesso Mind. */
  ours: boolean;
  files: number | null;
  /** Quando è stato usato, o finito, l'ultima volta. */
  at: number | null;
  /** Viene da una versione di Mind più nuova di questa, che non lo saprebbe leggere. */
  is_newer: boolean;
}

/** Un disco di cui ci si ricorda anche quando non è collegato. */
export interface Known {
  name: string | null;
  kind: Disk['kind'];
  size: number;
}

export interface BackupDisk extends Known {
  /** L'id del disco; null se non è collegato, o se non è un disco di questo computer. */
  disk: string | null;
  /** Le copie vanno da un'altra parte, per esempio su un altro computer della rete: è collegata, ma da qui non se ne sa altro. */
  elsewhere: boolean;
  folder: string;
  last_seen_at: number | null;
  /** Lo collega Mind, e non una riga scritta a mano in /etc/fstab. */
  managed: boolean;
}

/** I file rimasti dove stavano prima di uno spostamento. */
export interface Previous extends Known {
  disk: string | null;
  bytes: number;
  moved_at: number;
  can: Verdict;
}

export interface Storage {
  disks: Disk[];
  /** Il disco con i file di Mind; null se non si capisce qual è. */
  archive: string | null;
  backup: BackupDisk | null;
  previous: Previous | null;
  job: Job | null;
  /** Sto ancora guardando che cosa c'è in un disco. */
  looking: boolean;
  /** Un numero diverso ogni volta che è cambiato qualcosa. */
  change: number;
}

/** Ciò che cambia mentre si lavora: costa poco, e si può chiedere spesso. */
export type Pulse = Pick<Storage, 'job' | 'looking' | 'change'>;

// ---------------------------------------------------------------- I lavori lunghi

/** `discard`: toglie ciò che uno spostamento non riuscito aveva già copiato; `cleanup`: elimina i file di prima. */
export type JobKind = 'archive' | 'adopt' | 'backup' | 'cleanup' | 'discard';

export interface Job {
  id: string;
  kind: JobKind;
  /** Il disco su cui si lavora, com'era all'inizio: può essere stato staccato. */
  disk: Known & { id: string | null };
  /** `switching`: il server sta per spegnersi, o è spento. */
  state: 'running' | 'switching' | 'done' | 'failed' | 'stopped';
  step: 'wait' | 'erase' | 'connect' | 'copy' | 'check' | 'switch' | 'clean';
  /** Perché è finito male. */
  reason: Reason | null;
  /** In byte, solo per `copy`, `check` e `clean`. */
  done: number;
  total: number;
  /** Quanti secondi mancano, a occhio; null se non si sa ancora. */
  left: number | null;
  started_at: number;
  at: number;
  /** È ripartito dopo che era mancata la corrente. */
  resumed: boolean;
  /** Si può fermare senza conseguenze. */
  can_stop: boolean;
  /** Dopo che è finito male: si può riprendere da dove era arrivato. Un disco cancellato a metà invece si sceglie di nuovo. */
  can_retry: boolean;
}

/** C'è un lavoro, e non è ancora finito. */
export const isActive = (job: Job | null): boolean => job?.state === 'running' || job?.state === 'switching';

// ---------------------------------------------------------------- Le richieste

export interface Folder {
  entries: { name: string; kind: 'folder' | 'file'; size: number; modified_at: number }[];
  /** Da dove riprendere, se ce ne sono ancora. */
  next: number | null;
  /** Quanti nomi non si riescono a leggere. */
  skipped: number;
  /** Quante cose nascoste ci sono, col nome che comincia con un punto: non si elencano. */
  hidden: number;
  /** Ci sono anche dei dati di Mind, che da qui non si aprono: dentro ci sono i file privati di tutti. */
  mind: boolean;
}

/** Un pezzo di file: subito dopo questa riga arrivano `size` byte. */
export interface Chunk {
  size: number;
  total: number;
  modified_at: number;
}

/** Quanti file ha Mind, e quanto spazio occupa in tutto. `others`: quanti appuntamenti e quante playlist. */
export interface Held {
  files: number;
  bytes: number;
  others: number;
}

export interface Asks {
  /** Quanto occupa Mind adesso lo dice il server: l'aiutante non apre il suo database. */
  list: { ask: Held; answer: Storage };
  pulse: { ask: {}; answer: Pulse };
  /** `wall`: le date sono di un orologio, e non dicono di quale fuso (formats.ts). */
  folder: { ask: { part: string; path: string[]; from?: number }; answer: Folder & { wall: boolean } };
  read: { ask: { part: string; path: string[]; offset: number; length: number }; answer: Chunk };
  eject: { ask: { disk: string }; answer: {} };
  use: { ask: { disk: string; mark: string; as: 'archive' | 'backup' | 'adopt'; erase: boolean; lose_mind_data: boolean; held: Held }; answer: {} };
  /** Fa partire una copia adesso. `accept_removed`: anche se in Mind manca più di metà di ciò che la copia contiene. */
  copy: { ask: { accept_removed: boolean }; answer: {} };
  /** Non usa più quel disco per le copie; quelle che ci sono restano. */
  no_backup: { ask: {}; answer: {} };
  /** Elimina i file di prima. `forget`: se ne dimentica e basta, perché il loro disco non c'è più. */
  cleanup: { ask: { forget: boolean }; answer: {} };
  stop: { ask: {}; answer: {} };
  /** `accept_losses`: sposta anche se qualche contenuto non si legge più. */
  retry: { ask: { accept_losses: boolean }; answer: {} };
  dismiss: { ask: {}; answer: {} };
}
export type Op = keyof Asks;
export type Ask = { [K in Op]: { op: K } & Asks[K]['ask'] }[Op];

/** Quanto si legge al massimo in una volta. */
export const CHUNK = 1024 * 1024;
/** Quante voci di una cartella arrivano insieme. */
export const PAGE = 1000;
/** Una richiesta più lunga di così non è una richiesta. */
export const LINE = 256 * 1024;

/** Un codice al posto di un errore: chi ha chiesto lo racconta con le sue parole. */
export class Stop extends Error {
  readonly reason: Reason;
  constructor(code: Code, details: Record<string, unknown> = {}, options?: ErrorOptions) {
    super(`${code}${Object.keys(details).length ? ` ${JSON.stringify(details)}` : ''}`, options);
    this.reason = { code, ...details };
  }
}
