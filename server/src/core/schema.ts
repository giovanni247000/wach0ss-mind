import type { Db } from './db.ts';

// Migrazioni in ordine: `PRAGMA user_version` dice quante ne sono già state applicate.
// Una migrazione pubblicata non si modifica più: se ne aggiunge un'altra in fondo.
const MIGRATIONS: string[] = [
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT, WITHOUT ROWID;

  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    display_name TEXT NOT NULL,
    color TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
    active INTEGER NOT NULL DEFAULT 1,
    password_hash TEXT,
    can_music INTEGER NOT NULL DEFAULT 1,
    can_shared_playlists INTEGER NOT NULL DEFAULT 1,
    quota_bytes INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_seen_at INTEGER
  ) STRICT;

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    device_name TEXT NOT NULL,
    platform TEXT NOT NULL,
    app_version TEXT,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER NOT NULL,
    last_ip TEXT
  ) STRICT;
  CREATE INDEX sessions_user ON sessions(user_id);

  CREATE TABLE invites (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE classes (
    id TEXT PRIMARY KEY,
    area TEXT NOT NULL CHECK (area IN ('files', 'calendar')),
    name TEXT NOT NULL,
    name_key TEXT NOT NULL,
    color TEXT NOT NULL,
    icon TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    scope TEXT NOT NULL CHECK (scope IN ('shared', 'busy', 'personal')),
    position INTEGER NOT NULL,
    name_template TEXT,
    default_grant TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (area, name_key),
    CHECK (area = 'calendar' OR scope <> 'busy')
  ) STRICT;

  -- Livelli: 0 nessuno, 1 solo i propri, 2 tutti. Nessuna riga = nessun permesso.
  CREATE TABLE grants (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    can_view INTEGER NOT NULL,
    can_add INTEGER NOT NULL,
    edit INTEGER NOT NULL CHECK (edit BETWEEN 0 AND 2),
    del INTEGER NOT NULL CHECK (del BETWEEN 0 AND 2),
    PRIMARY KEY (user_id, class_id),
    CHECK (can_view = 1 OR (can_add = 0 AND edit = 0 AND del = 0))
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX grants_class ON grants(class_id);

  CREATE TABLE files (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL,
    sort_key TEXT NOT NULL,
    ext TEXT NOT NULL,
    mime TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('image', 'video', 'audio', 'document', 'archive', 'other')),
    size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    object TEXT NOT NULL UNIQUE,
    owner_id TEXT NOT NULL REFERENCES users(id),
    rev INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    modified_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    -- Una foto vecchia caricata adesso sta tra i recenti come una nota modificata adesso.
    recent_at INTEGER NOT NULL GENERATED ALWAYS AS (max(created_at, modified_at)) VIRTUAL,
    trashed_at INTEGER,
    trashed_by TEXT,
    version_of TEXT,
    search TEXT NOT NULL,
    media TEXT,
    media_state TEXT NOT NULL DEFAULT 'pending' CHECK (media_state IN ('pending', 'done', 'none')),
    has_thumbnail INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX files_owner ON files(owner_id, size);
  CREATE INDEX files_name ON files(name_key, id);
  CREATE INDEX files_search ON files(search, id) WHERE trashed_at IS NULL;
  -- Un ordine per indice. Le ultime tre colonne fanno scartare un file, per tipo o per permessi, senza leggerne la riga.
  CREATE INDEX files_sort ON files(sort_key, id, kind, owner_id, trashed_at) WHERE trashed_at IS NULL;
  CREATE INDEX files_modified ON files(modified_at, id, kind, owner_id, trashed_at) WHERE trashed_at IS NULL;
  CREATE INDEX files_created ON files(created_at, id, kind, owner_id, trashed_at) WHERE trashed_at IS NULL;
  CREATE INDEX files_recent ON files(recent_at, id, kind, owner_id, trashed_at) WHERE trashed_at IS NULL;
  CREATE INDEX files_size ON files(size, id, kind, owner_id, trashed_at) WHERE trashed_at IS NULL;
  CREATE INDEX files_kind ON files(kind) WHERE trashed_at IS NULL;
  CREATE INDEX files_trashed ON files(trashed_at) WHERE trashed_at IS NOT NULL;
  CREATE INDEX files_media ON files(id) WHERE media_state = 'pending';

  CREATE TABLE file_classes (
    file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    class_id TEXT NOT NULL REFERENCES classes(id),
    position INTEGER NOT NULL,
    PRIMARY KEY (file_id, class_id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX file_classes_class ON file_classes(class_id, file_id);

  CREATE TABLE folders (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  ) STRICT;
  CREATE UNIQUE INDEX folders_name ON folders(user_id, ifnull(parent_id, ''), name_key);
  CREATE INDEX folders_parent ON folders(parent_id);

  CREATE TABLE folder_classes (
    folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    PRIMARY KEY (folder_id, class_id)
  ) STRICT, WITHOUT ROWID;

  -- folder_id NULL = radice dell'albero dell'utente. Nessuna riga = "Da sistemare".
  CREATE TABLE placements (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    folder_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
    placed_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, file_id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX placements_folder ON placements(user_id, folder_id);
  CREATE INDEX placements_folder_only ON placements(folder_id) WHERE folder_id IS NOT NULL;
  CREATE INDEX placements_file ON placements(file_id);

  CREATE TABLE uploads (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_ref TEXT NOT NULL,
    name TEXT NOT NULL,
    size INTEGER NOT NULL,
    mime TEXT,
    modified_at INTEGER,
    class_ids TEXT NOT NULL,
    folder_id TEXT,
    sha256 TEXT,
    replace_file_id TEXT,
    base_rev INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    file_id TEXT,
    UNIQUE (user_id, client_ref)
  ) STRICT;
  -- Quelli finiti restano 30 giorni: chi conta lo spazio occupato guarda solo gli aperti.
  CREATE INDEX uploads_open ON uploads(updated_at) WHERE file_id IS NULL;

  -- Diario per la sincronizzazione: una riga per ogni utente che vedeva o vede l'elemento, così nessuno sa di ciò che non lo riguarda.
  CREATE TABLE changes (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('file', 'folder', 'reset')),
    entity_id TEXT NOT NULL DEFAULT '',
    at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX changes_user ON changes(user_id, seq);
  CREATE INDEX changes_at ON changes(at);

  CREATE TABLE events (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id),
    class_id TEXT NOT NULL REFERENCES classes(id),
    title TEXT NOT NULL,
    location TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    all_day INTEGER NOT NULL,
    start_at INTEGER,
    end_at INTEGER,
    start_date TEXT,
    end_date TEXT,
    tz TEXT NOT NULL,
    recurrence TEXT,
    -- Ora di orologio della prima data ("2026-03-29T02:30"), solo per le serie con un orario: da qui si calcolano tutte le altre.
    -- L'istante non basta: se la prima data cade nel salto dell'ora legale, l'intera serie resterebbe spostata.
    start_local TEXT,
    end_local TEXT,
    -- Estremi di tutte le date, comprese quelle spostate a mano: servono a scegliere cosa espandere. Senza fine: 9007199254740991.
    span_start INTEGER NOT NULL,
    span_end INTEGER NOT NULL,
    reminders TEXT NOT NULL DEFAULT '[]',
    search TEXT NOT NULL,
    rev INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    CHECK ((all_day = 1 AND start_date IS NOT NULL AND end_date IS NOT NULL) OR (all_day = 0 AND start_at IS NOT NULL AND end_at IS NOT NULL)),
    CHECK (recurrence IS NULL OR all_day = 1 OR (start_local IS NOT NULL AND end_local IS NOT NULL))
  ) STRICT;
  CREATE INDEX events_span ON events(span_end, span_start) WHERE deleted_at IS NULL;
  CREATE INDEX events_class ON events(class_id);
  CREATE INDEX events_owner ON events(owner_id);

  CREATE TABLE event_exceptions (
    event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    occurrence TEXT NOT NULL,
    cancelled INTEGER NOT NULL DEFAULT 0,
    patch TEXT,
    PRIMARY KEY (event_id, occurrence)
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE event_guests (
    event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'tentative', 'declined')),
    responded_at INTEGER,
    PRIMARY KEY (event_id, user_id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX event_guests_user ON event_guests(user_id);

  CREATE TABLE playlists (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    shared INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX playlists_owner ON playlists(owner_id);

  CREATE TABLE playlist_items (
    id TEXT PRIMARY KEY,
    playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    position INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX playlist_items_list ON playlist_items(playlist_id, position);
  CREATE INDEX playlist_items_file ON playlist_items(file_id);

  CREATE TABLE activity (
    id TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    user_id TEXT,
    action TEXT NOT NULL,
    target_type TEXT,
    target_id TEXT,
    target_name TEXT,
    detail TEXT NOT NULL DEFAULT '{}'
  ) STRICT;
  CREATE INDEX activity_user ON activity(user_id, id);
  CREATE INDEX activity_target ON activity(target_id);
  `,
  // Le segnalazioni sono poche tra moltissime righe, e la prima schermata dell'amministrazione chiede l'ultima a ogni aggiornamento.
  // Chi le cerca deve scrivere la stessa condizione, altrimenti SQLite non usa l'indice.
  "CREATE INDEX activity_report ON activity(id) WHERE action >= 'report.' AND action < 'report/'",
  // 1.2: dentro una classe dei file chi amministra può creare delle sottoclassi. Permessi, colore e icona restano quelli della classe.
  `
  CREATE TABLE subclasses (
    id TEXT PRIMARY KEY,
    class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL,
    position INTEGER NOT NULL,
    UNIQUE (class_id, name_key)
  ) STRICT;

  -- Un file ha solo sottoclassi di classi che ha: \`setSubclasses\` in files/model.ts.
  CREATE TABLE file_subclasses (
    file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    subclass_id TEXT NOT NULL REFERENCES subclasses(id) ON DELETE CASCADE,
    PRIMARY KEY (file_id, subclass_id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX file_subclasses_subclass ON file_subclasses(subclass_id, file_id);

  CREATE TABLE folder_subclasses (
    folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    subclass_id TEXT NOT NULL REFERENCES subclasses(id) ON DELETE CASCADE,
    PRIMARY KEY (folder_id, subclass_id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX folder_subclasses_subclass ON folder_subclasses(subclass_id);

  ALTER TABLE uploads ADD COLUMN subclass_ids TEXT NOT NULL DEFAULT '[]';
  `,
  // 1.2: le spese e gli abbonamenti, con classi loro. SQLite non sa allargare un CHECK: la tabella delle classi si rifà uguale (vedi `migrate`).
  `
  CREATE TABLE classes_next (
    id TEXT PRIMARY KEY,
    area TEXT NOT NULL CHECK (area IN ('files', 'calendar', 'expenses')),
    name TEXT NOT NULL,
    name_key TEXT NOT NULL,
    color TEXT NOT NULL,
    icon TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    scope TEXT NOT NULL CHECK (scope IN ('shared', 'busy', 'personal')),
    position INTEGER NOT NULL,
    name_template TEXT,
    default_grant TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (area, name_key),
    CHECK (area = 'calendar' OR scope <> 'busy')
  ) STRICT;
  INSERT INTO classes_next (id, area, name, name_key, color, icon, description, scope, position, name_template, default_grant, created_at, updated_at)
    SELECT id, area, name, name_key, color, icon, description, scope, position, name_template, default_grant, created_at, updated_at FROM classes;
  DROP TABLE classes;
  ALTER TABLE classes_next RENAME TO classes;

  CREATE TABLE expenses (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id),
    class_id TEXT NOT NULL REFERENCES classes(id),
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    -- In centesimi: con i decimali le somme sbaglierebbero.
    amount INTEGER NOT NULL CHECK (amount > 0),
    currency TEXT NOT NULL,
    date TEXT NOT NULL,
    -- Solo per gli abbonamenti: ogni quanto si rinnovano, fino a quando, e i prezzi di prima. Le date si calcolano: expenses/charges.ts.
    unit TEXT CHECK (unit IN ('week', 'month', 'year')),
    every INTEGER,
    ends_on TEXT,
    past_prices TEXT NOT NULL DEFAULT '[]',
    -- Chi ha contribuito, in parti uguali. Di chi non ha più un account resta solo il conto: altrimenti la sua parte passerebbe agli altri.
    people TEXT NOT NULL DEFAULT '[]',
    former_people INTEGER NOT NULL DEFAULT 0,
    search TEXT NOT NULL,
    rev INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    CHECK ((unit IS NULL) = (every IS NULL)),
    CHECK (unit IS NOT NULL OR ends_on IS NULL)
  ) STRICT;
  CREATE INDEX expenses_date ON expenses(date) WHERE deleted_at IS NULL;
  CREATE INDEX expenses_repeat ON expenses(id) WHERE deleted_at IS NULL AND unit IS NOT NULL;
  CREATE INDEX expenses_class ON expenses(class_id);
  CREATE INDEX expenses_owner ON expenses(owner_id);

  -- Quanti giorni prima di un rinnovo avvisare. Ognuno decide per sé: nessuna riga = nessun avviso.
  CREATE TABLE expense_reminders (
    expense_id TEXT NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    days INTEGER NOT NULL,
    PRIMARY KEY (expense_id, user_id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX expense_reminders_user ON expense_reminders(user_id);
  `,
  `
  -- Dalla 1.5. Gli avvisi di chi amministra, e le notizie dei caricamenti per chi le vuole.
  CREATE TABLE notices (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('notice', 'upload')),
    -- Chi l'ha scritto, o chi ha caricato. Un avviso resta, senza nome, anche se il suo account non c'è più.
    sender_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    text TEXT NOT NULL,
    urgent INTEGER NOT NULL,
    -- Mandato a tutti, e non scegliendo le persone: serve solo a dirlo così.
    to_all INTEGER NOT NULL,
    -- Dei caricamenti restano i file, non i loro nomi: chi la riceve può non vederli più. Sono i primi, count dice quanti erano.
    files TEXT NOT NULL,
    count INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX notices_sender ON notices(sender_id);
  CREATE TABLE notice_recipients (
    notice_id TEXT NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    read_at INTEGER,
    PRIMARY KEY (notice_id, user_id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX notice_recipients_user ON notice_recipients(user_id);

  -- L'indirizzo che Apple dà all'app su un iPhone, e di quale app si tratta. Chi esce lo porta via con la sessione.
  CREATE TABLE push_devices (
    session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE,
    topic TEXT NOT NULL,
    team TEXT NOT NULL,
    sandbox INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;

  -- Vuole sapere quando qualcuno carica un file.
  ALTER TABLE users ADD COLUMN notify_uploads INTEGER NOT NULL DEFAULT 0;
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

/** `target` serve solo alle prove, per ritrovare un database di una versione passata. */
export function migrate(db: Db, target = SCHEMA_VERSION): void {
  const current = Number(db.get('PRAGMA user_version')!['user_version']);
  if (current > SCHEMA_VERSION) {
    throw new Error(`Il database è stato creato da una versione più recente di Mind (schema ${current}, qui ${SCHEMA_VERSION}). Aggiorna il server.`);
  }
  if (current >= target) return;
  // Con i controlli accesi, buttare via una tabella per rifarla cancellerebbe anche le righe che la nominano, permessi compresi. In una transazione non si spengono.
  db.raw.exec('PRAGMA foreign_keys = OFF');
  try {
    for (let version = current; version < target; version++) {
      db.tx(() => {
        db.raw.exec(MIGRATIONS[version]!);
        db.raw.exec(`PRAGMA user_version = ${version + 1}`);
      });
    }
  } finally {
    db.raw.exec('PRAGMA foreign_keys = ON');
  }
}
