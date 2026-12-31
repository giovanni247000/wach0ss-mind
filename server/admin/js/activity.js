// Il registro delle attività in frasi. Gli elementi privati arrivano senza nome, e così restano: "un file privato".

/** @typedef {{ id: string, at: number, user_id: string | null, action: string, target_type: string | null, target_id: string | null, target_name: string | null, detail: Record<string, unknown> }} Activity */
/** Un pezzo di frase; `strong` è un nome, di una persona o di una cosa: testo scritto da qualcuno. @typedef {{ text: string, strong?: boolean }} Piece */

/** `%` è l'elemento. Senza autore la frase cambia: è stato il server, da solo. @type {Record<string, { by: string, alone?: string }>} */
const SENTENCES = {
  'auth.login': { by: 'ha fatto l\'accesso' },
  'auth.login_failed': { by: 'ha sbagliato la password' },
  'auth.invite_accepted': { by: 'ha accettato l\'invito' },
  'auth.password_changed': { by: 'ha cambiato password' },
  'file.upload': { by: 'ha caricato %' },
  'file.replace': { by: 'ha sostituito il contenuto di %' },
  'file.rename': { by: 'ha rinominato %' },
  'file.classify': { by: 'ha cambiato le classi di %' },
  'file.trash': { by: 'ha messo nel cestino %' },
  'file.restore': { by: 'ha ripreso dal cestino %' },
  'file.purge': { by: 'ha eliminato per sempre %', alone: 'Il cestino ha eliminato %' },
  'event.create': { by: 'ha creato %' },
  'event.update': { by: 'ha modificato %' },
  'event.delete': { by: 'ha eliminato %' },
  'expense.create': { by: 'ha segnato %' },
  'expense.update': { by: 'ha modificato %' },
  'expense.delete': { by: 'ha eliminato %' },
  'playlist.create': { by: 'ha creato %' },
  'playlist.delete': { by: 'ha eliminato %' },
  'user.create': { by: 'ha aggiunto l\'utente %' },
  'user.update': { by: 'ha modificato l\'utente %' },
  'user.grants': { by: 'ha cambiato i permessi di %' },
  'user.invite': { by: 'ha preparato un invito per %', alone: 'Dal server è stato preparato un invito per %' },
  'user.delete': { by: 'ha eliminato l\'utente %' },
  'class.create': { by: 'ha creato la classe %' },
  'class.update': { by: 'ha modificato la classe %' },
  'class.grants': { by: 'ha cambiato chi può usare la classe %' },
  'class.delete': { by: 'ha eliminato la classe %' },
  'settings.update': { by: 'ha cambiato le impostazioni del server' },
  'notice.send': { by: 'ha inviato un avviso' },
  'notice.withdraw': { by: 'ha ritirato un avviso' },
  'disk.archive': { by: 'ha spostato i file di Mind su %' },
  'disk.adopt': { by: 'ha scelto i file di Mind che stavano su %' },
  'disk.backup': { by: 'ha scelto % per la copia di sicurezza' },
  'disk.no_backup': { by: 'ha smesso di usare % per la copia di sicurezza' },
  'disk.import': { by: 'ha copiato in Mind dei file da %' },
  'disk.cleanup': { by: 'ha eliminato i file rimasti dopo lo spostamento' },
  'report.file': { by: 'ha segnalato %' },
  'report.event': { by: 'ha segnalato %' },
  'report.expense': { by: 'ha segnalato %' },
  'report.playlist': { by: 'ha segnalato %' },
};

/** Perché si segnala qualcosa, con le chiavi del contratto. @type {Record<string, string>} */
export const REASONS = {
  inappropriate: 'è offensivo o inadatto',
  privacy: 'mostra dati o immagini di qualcuno senza permesso',
  rights: 'usa contenuti di altri senza averne i diritti',
  other: 'altro motivo',
};

/** Per qualche modifica il server dice anche che cosa è cambiato, e la frase può essere più precisa. @returns {string | undefined} */
function precise(/** @type {Activity} */ { action, detail, user_id, target_id }) {
  const isSelf = user_id !== null && user_id === target_id;
  if (action === 'user.delete' && isSelf) return 'ha eliminato il proprio account';
  if (action === 'notice.send' && detail?.['people']) return `ha inviato un avviso${detail['urgent'] ? ' urgente' : ''} a ${detail['to_all'] ? 'tutti' : detail['people'] === 1 ? 'una persona' : `${detail['people']} persone`}`;
  if (action !== 'user.update') return undefined;
  if (isSelf) return detail?.['role'] === 'member' ? 'ha lasciato l\'amministrazione' : 'ha modificato il proprio profilo';
  if (detail?.['sessions']) return 'ha scollegato i dispositivi di %';
  if (detail?.['role']) return detail['role'] === 'admin' ? 'ha affidato l\'amministrazione a %' : 'ha tolto l\'amministrazione a %';
  if (detail?.['active'] !== undefined) return detail['active'] ? 'ha riattivato l\'utente %' : 'ha disattivato l\'utente %';
  return undefined;
}

/** I tipi tra cui filtrare, con le chiavi del contratto. @type {[string, string][]} */
export const KINDS = [['file', 'File'], ['event', 'Calendario'], ['expense', 'Spese'], ['playlist', 'Playlist'], ['auth', 'Accessi'], ['admin', 'Amministrazione'], ['report', 'Segnalazioni']];

/** L'elemento di cui si parla. @returns {Piece[]} */
function target(/** @type {Activity} */ entry) {
  const [area = '', what = ''] = entry.action.split('.');
  const kind = area === 'report' ? what : area;
  if (entry.target_name) return [{ text: { event: 'l\'appuntamento ', expense: 'la spesa ', playlist: 'la playlist ' }[kind] ?? '' }, { text: entry.target_name, strong: true }];
  const many = Number(entry.detail?.['count']);
  if (many > 1) return [{ text: `${many} ${{ file: 'file', event: 'appuntamenti', expense: 'spese', playlist: 'playlist' }[kind] ?? 'elementi'}` }];
  return [{ text: { file: 'un file privato', event: 'un appuntamento privato', expense: 'una spesa privata', playlist: 'una playlist privata' }[kind] ?? 'che non c\'è più' }];
}

/** Di chi è ciò che è stato segnalato. @returns {Piece[]} */
function owner(/** @type {Activity} */ { target_name, detail }, /** @type {(id: string) => string | undefined} */ nameOf) {
  if (!detail['owner_id']) return [];
  return [{ text: target_name ? ', di ' : ' di ' }, { text: nameOf(String(detail['owner_id'])) ?? 'una persona eliminata', strong: true }];
}

/** Il motivo di una segnalazione e ciò che ha scritto chi l'ha fatta. @returns {Piece[]} */
function why(/** @type {Record<string, unknown>} */ { reason, note }) {
  const said = REASONS[String(reason)];
  return [...(said ? [{ text: `: ${said}` }] : []), ...(note ? [{ text: `. “${String(note)}”` }] : [])];
}

/**
 * La frase di una riga del registro, a pezzi.
 * @param {Activity} entry
 * @param {(id: string) => string | undefined} nameOf nome di una persona dal suo id
 * @returns {Piece[]}
 */
export function sentence(entry, nameOf) {
  const known = SENTENCES[entry.action];
  if (entry.action === 'auth.login_failed') {
    // Può essere stato chiunque: non si scrive che è stata quella persona.
    const name = entry.target_name ?? (entry.user_id && nameOf(entry.user_id));
    return name ? [{ text: 'Accesso non riuscito come ' }, { text: name, strong: true }] : [{ text: `Accesso non riuscito con ${entry.user_id ? 'il nome utente di una persona eliminata' : 'un nome utente che non esiste'}` }];
  }
  // Chi ha eliminato il proprio account non c'è più, ma il nome è quello di cui parla la riga.
  const own = entry.user_id === entry.target_id ? entry.target_name : null;
  /** @type {Piece[]} */
  const author = entry.user_id ? [{ text: nameOf(entry.user_id) ?? own ?? 'Una persona eliminata', strong: true }, { text: ' ' }] : known?.alone ? [] : [{ text: 'Il server ' }];
  if (entry.action.startsWith('report.')) return [...author, { text: 'ha segnalato ' }, ...target(entry), ...owner(entry, nameOf), ...why(entry.detail)];
  const text = precise(entry) ?? (known ? ((!entry.user_id && known.alone) || known.by) : `ha registrato “${entry.action}”`);
  const at = text.indexOf('%');
  if (at < 0) return [...author, { text }];
  return [...author, { text: text.slice(0, at) }, ...target(entry), { text: text.slice(at + 1) }].filter((piece) => piece.text);
}

/** Dove si apre ciò che è stato segnalato. Senza nome è privato: un file chi amministra lo apre lo stesso, un appuntamento, una spesa o una playlist no. @returns {string | null} */
export function reportedAt(/** @type {Activity} */ { action, target_id: id, target_name: name, detail }) {
  if (!id) return null;
  if (action === 'report.file') return `#/file?vedi=${id}`;
  if (!name) return null;
  if (action === 'report.event') return `#/calendario?evento=${id}${detail['occurrence'] ? `&data=${encodeURIComponent(String(detail['occurrence']))}` : ''}`;
  if (action === 'report.expense') return `#/spese?spesa=${id}`;
  return action === 'report.playlist' ? `#/musica/playlist/${id}` : null;
}

export const plain = (/** @type {Piece[]} */ pieces) => pieces.map((piece) => piece.text).join('');
