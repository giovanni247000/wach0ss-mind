// Errori previsti: arrivano al client con codice stabile e messaggio in italiano (API.md, sezione 1).

export type ErrorCode =
  | 'bad_request' | 'unauthorized' | 'invalid_credentials' | 'forbidden' | 'invalid_code' | 'not_found' | 'conflict'
  | 'name_taken' | 'class_in_use' | 'offset_mismatch' | 'last_admin' | 'setup_required' | 'setup_done' | 'upload_expired'
  | 'too_large' | 'quota_exceeded' | 'transcode_unavailable' | 'range_not_satisfiable' | 'validation' | 'class_required'
  | 'checksum_mismatch' | 'rate_limited' | 'not_ready' | 'insufficient_storage' | 'disk_refused' | 'internal';

const STATUS: Record<ErrorCode, number> = {
  bad_request: 400, unauthorized: 401, invalid_credentials: 401, forbidden: 403, invalid_code: 403, not_found: 404,
  conflict: 409, name_taken: 409, class_in_use: 409, offset_mismatch: 409, last_admin: 409, setup_required: 409, setup_done: 409,
  upload_expired: 410, too_large: 413, quota_exceeded: 413, transcode_unavailable: 415, range_not_satisfiable: 416,
  disk_refused: 409, validation: 422, class_required: 422, checksum_mismatch: 422, rate_limited: 429, not_ready: 503, insufficient_storage: 507, internal: 500,
};

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = STATUS[code];
    this.details = details;
  }

  toJSON(): object {
    return { error: { code: this.code, message: this.message, details: this.details } };
  }
}

export const notFound = (what = 'Elemento', found: 'trovato' | 'trovata' = 'trovato'): ApiError => new ApiError('not_found', `${what} non ${found}.`);
export const forbidden = (message = 'Non hai il permesso di farlo.'): ApiError => new ApiError('forbidden', message);
export const diskFull = (): ApiError => new ApiError('insufficient_storage', 'Il disco del server è quasi pieno. Avvisa chi lo amministra.');
export const invalid = (fields: Record<string, string>): ApiError =>
  new ApiError('validation', Object.values(fields)[0] ?? 'Dati non validi.', { fields });

/** Gli errori di Linux di cui Node non sa il nome: al suo posto scrive «Unknown system error -117». */
const UNNAMED: Record<number, string> = { 74: 'EBADMSG', 117: 'EUCLEAN', 122: 'EDQUOT' };

/** Il codice di un errore, anche quando Node non lo conosce. */
export function codeOf(error: unknown): string {
  const { code = '', errno = 0 } = (error ?? {}) as NodeJS.ErrnoException;
  return code.startsWith('Unknown system error') ? (UNNAMED[Math.abs(errno)] ?? code) : code;
}

/** Il disco è rovinato in quel punto. */
export const DAMAGE = ['EIO', 'EUCLEAN', 'EBADMSG'];

/** Il disco non accetta altri byte: lo dice il file system, o SQLite con il suo codice 13. */
export function isDiskFull(error: unknown): boolean {
  const code = codeOf(error);
  return code === 'ENOSPC' || code === 'EDQUOT' || (code === 'ERR_SQLITE_ERROR' && (error as { errcode?: number }).errcode === 13);
}

/** Il codice con cui SQLite spiega l'errore, senza i dettagli; 0 se l'errore non è suo. */
export const sqliteCode = (error: unknown): number => ((error as { errcode?: number } | null)?.errcode ?? 0) & 0xff;

/** Il disco dà errori, oppure ne ha dati e adesso il sistema lascia solo leggere. */
export const isDiskFailing = (error: unknown): boolean => [...DAMAGE, 'EROFS'].includes(codeOf(error)) || [8, 10].includes(sqliteCode(error));

/** Il file del database è rovinato, o non è un database. */
export const isBroken = (error: unknown): boolean => [11, 26].includes(sqliteCode(error));

/** Che cosa impedisce di usare il database, detto a chi gestisce il server; niente, se il motivo è un altro. */
export function databaseTrouble(error: unknown): string | undefined {
  if (DAMAGE.includes(codeOf(error))) return 'Il disco con i file di Mind dà errori: il database non si riesce a leggere.';
  switch (sqliteCode(error)) {
    case 5: return "L'archivio è occupato da un altro lavoro. Riprova tra qualche minuto.";
    case 8: case 13: case 14: return 'Non riesco a scrivere nella cartella dei dati: il disco è pieno, o non ne ho i permessi.';
    case 11: case 26: return 'Il database è rovinato. Spegni il server e rimetti una delle copie notturne: nass aiuto ripristina';
  }
}
