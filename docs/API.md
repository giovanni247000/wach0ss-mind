# Wach0ss - Mind: contratto API (v1)

Questo documento è l'unica fonte di verità tra server, app iOS, estensioni e pannello web.
Se il codice e questo documento non coincidono, uno dei due ha un errore.

- Base: `https://<host>:8443/api/v1`
- Corpo delle richieste e delle risposte: JSON UTF-8, chiavi in `snake_case`.
- **Istanti**: interi, millisecondi dal 1970 UTC (`1766566800000`). In Swift: `.millisecondsSince1970`.
- **Date senza ora**: stringhe `YYYY-MM-DD`.
- **Fusi orari**: nomi IANA (`Europe/Zurich`).
- **ID**: stringhe opache di 26 caratteri (ULID minuscolo). Mai interpretarle.
- I campi opzionali assenti valgono `null`. Nelle `PATCH` un campo **assente** non cambia, un campo `null` si svuota.
- I client devono ignorare i campi che non conoscono.
- Autenticazione: `Authorization: Bearer <token>` su tutto, tranne le rotte marcate *(pubblica)* e gli indirizzi per il browser (5.5).
- **Richieste ripetute**: una modifica (`POST`, `PUT`, `PATCH`, `DELETE`) può portare `Idempotency-Key: <testo a caso, al massimo 100 caratteri>`. Se la risposta si perde per strada il
  client ripete la richiesta identica con la stessa chiave: per 10 minuti il server dà la stessa risposta senza eseguirla di nuovo. Una richiesta rifiutata non si ricorda. Non serve per i
  pezzi di un caricamento, che si riconoscono da `Upload-Offset`.
- **Fuso di chi chiede**: `Time-Zone: Europe/Zurich`, facoltativa. È il suo giorno quello che finisce nei testi scritti dal server: i nomi composti da un modello (5.4), quelli delle
  versioni messe da parte, la scadenza di un invito. Senza, vale il fuso del server.

## 1. Errori

Stato HTTP coerente e corpo:

```json
{ "error": { "code": "forbidden", "message": "Non hai il permesso di eliminare questo file.", "details": {} } }
```

`message` è in italiano ed è già adatto a essere mostrato. `code` è stabile:

| HTTP | code | Quando |
|---|---|---|
| 400 | `bad_request` | JSON non valido, header mancanti |
| 401 | `unauthorized` | token assente, scaduto o revocato, utente disattivato: **solo questo** fa uscire l'app |
| 401 | `invalid_credentials` | nome utente o password errati (`/auth/login`, `/me/password`, `DELETE /me`, le rotte dei dischi che la chiedono): la sessione resta valida |
| 403 | `forbidden` | la risorsa si vede, ma l'azione non è permessa |
| 403 | `invalid_code` | codice di configurazione o di invito errato, scaduto, già usato, o di un utente disattivato: sempre la stessa risposta |
| 404 | `not_found` | non esiste **oppure l'utente non può vederla** (mai distinguere i due casi) |
| 409 | `conflict` | `rev`/`base_rev` superati; `details.current_rev` |
| 409 | `name_taken` | nome già usato (cartella, utente, classe) |
| 409 | `class_in_use` | classe ancora usata; `details.count` |
| 409 | `offset_mismatch` | `Upload-Offset` oltre i byte arrivati; `details.offset` è quello giusto |
| 409 | `last_admin` | l'operazione lascerebbe il server senza un amministratore attivo **con una password** (un invito non ancora accettato non conta); si controlla nella stessa transazione della modifica |
| 409 | `setup_required` / `setup_done` | server da configurare / già configurato |
| 409 | `disk_refused` | con i dischi come sono adesso non si può; `details` dice perché (§12) |
| 410 | `upload_expired` | caricamento scaduto o annullato, oppure finito in un file che chi chiede non può più vedere |
| 413 | `too_large` / `quota_exceeded` | corpo troppo grande / quota dell'utente superata |
| 415 | `transcode_unavailable` | audio non riproducibile e ffmpeg assente |
| 416 | `range_not_satisfiable` | Range fuori dal file |
| 422 | `validation` | dati non validi; `details.fields` = `{campo: messaggio}` |
| 422 | `class_required` | il file deve avere almeno una classe |
| 422 | `checksum_mismatch` | SHA-256 diverso da quello dichiarato |
| 429 | `rate_limited` | troppi tentativi; `details.retry_after` in secondi |
| 503 | `not_ready` | il file convertito non è ancora pronto; `details.retry_after` in secondi, anche nell'intestazione `Retry-After`. Per i dischi: chi li gestisce non risponde (§12) |
| 507 | `insufficient_storage` | disco quasi pieno |
| 500 | `internal` | errore imprevisto (nessun dettaglio tecnico nel messaggio) |

## 2. Concetti

### 2.1 Un solo archivio, tante sistemazioni

I file stanno in **un archivio unico**. Ogni utente ha un **proprio albero di cartelle** e ci mette i file come vuole:
spostare un file nella propria cartella non lo sposta per gli altri. Un file visibile ma mai sistemato da un utente
gli appare in **"Da sistemare"** (`placed: false`).

### 2.2 Classi

Le crea solo l'amministratore. Ce ne sono di tre aree: `files`, `calendar` e, dalla 1.2, `expenses` (§13).
Ogni file ha **almeno una** classe, ogni evento e ogni spesa ne ha **esattamente una**.

`scope` di una classe:

| scope | area | significato |
|---|---|---|
| `shared` | tutte | la vede chi ha il permesso `view` sulla classe |
| `busy` | solo calendar | gli altri vedono solo "Occupato" con l'orario, senza dettagli |
| `personal` | tutte | ognuno vede soltanto i propri elementi |

### 2.3 Permessi (grant)

Per ogni coppia utente/classe:

```ts
type Level = "none" | "own" | "all";
type Grant = { view: boolean; add: boolean; edit: Level; delete: Level };
```

- Nessuna riga = nessun permesso. Senza `view` non vale nessun altro permesso: il server azzera anche `add`, `edit` e `delete`.
- `own` = solo sugli elementi di cui l'utente è proprietario; `all` = anche su quelli degli altri, ma **solo nelle classi `shared`**:
  in `personal` e `busy` ognuno tocca soltanto i propri, qualunque sia il livello.
- Senza `view` non si vede nulla di quella classe, **nemmeno i propri elementi**.

**File** (utente U, file f, classi C):

- **Basta una classe `personal` e il file è privato**: lo vede solo il proprietario, qualunque siano le altre classi. È privato anche un file senza classi.
- *visibile* al proprietario se C è vuoto o se ha `view` su almeno una classe di C; agli altri se il file non è privato e hanno `view` su almeno una classe di C.
- *modificabile* (nome, classi, contenuto) se è visibile e **per ogni** c∈C il permesso `edit` lo consente. Un file senza classi è modificabile dal proprietario.
- *eliminabile* con la stessa regola su `delete`.
- Per **aggiungere** una classe a un file serve `add` su quella classe; una classe `personal` può metterla solo il proprietario, o un amministratore.
- Per **togliere** una classe serve lo stesso permesso che per eliminare da quella classe: togliendola il file sparisce a chi lo vedeva da lì.
- Mettere una classe `personal` a un file condiviso lo toglie agli altri: serve il permesso di eliminarlo da **tutte** le sue classi. Al contrario, un file che
  smette di essere privato entra in quel momento, per gli altri, in tutte le classi che gli restano: serve `add` su ognuna.
- L'insieme finale non può essere vuoto (422 `class_required`). Una classe che U non vede equivale a una che non esiste (422 `validation`).
- `class_ids` contiene solo le classi che U può conoscere: quelle con `view` e (`scope=shared` oppure U è proprietario).
- **Sottoclassi.** Una classe dei file può averne (un livello solo). Non hanno permessi, colore o icona loro: vale tutto ciò che vale per la classe, e `subclass_ids` contiene solo quelle
  delle classi in `class_ids`. Di una classe un file può averne più d'una. Tolta la classe se ne vanno le sue; una sottoclasse di una classe che il file non ha, o che non esiste → 422 `validation`.
  - Se la richiesta porta `subclass_ids`, di ogni classe divisa **che il file ancora non aveva** ne serve almeno una: altrimenti 422 `class_required`. Chi aveva già la classe senza sottoclasse può
    restare così. Se la richiesta non lo porta (app fino alla 1.1, app File) la classe basta: il file entra senza, e quelle che aveva nelle classi che gli restano non cambiano.
- Mettere il file in una propria cartella è sempre permesso a chi lo vede.

**Eventi** (utente U, evento e, classe c):

- accesso `full` se U è invitato, oppure se ha `view` su c e (`scope=shared` oppure U è proprietario);
- accesso `busy` se ha `view` su c e `scope=busy`;
- altrimenti l'evento non esiste per U. Le rotte con l'id rispondono 404 anche quando l'accesso è `busy`;
- modifica ed eliminazione richiedono accesso `full` e il livello `edit`/`delete` su c;
- per cambiare classe servono `edit` e `delete` su quella vecchia e `add` su quella nuova; in una classe `busy` o `personal` può metterlo solo il proprietario,
  nemmeno un amministratore, perché da quel momento non lo vedrebbe più;
- `class_id` è `""` per chi non ha `view` sulla classe (per esempio un invitato).

**Amministratore**: ha tutti i permessi su tutte le classi.

- *File*: li può aprire e gestire tutti. I file privati degli altri (senza classe, o con una classe `personal`) restano però fuori dai suoi elenchi,
  dal riepilogo, dalla sincronizzazione e dalla musica: li trova chiedendo i file di quella persona (`owner=<id>`). Accanto ai propri file di una
  classe `personal` l'app scrive "La vedi tu e chi amministra il server".
- *Eventi*: quelli degli altri nelle classi `busy` e `personal` restano privati anche per lui.

**Cambiare lo `scope`.** In una classe `personal` o `busy` tutti hanno `view`, perché serve per usarla: allargarla pubblicherebbe ciò che è nato privato.
Restringere (`shared` → `busy` → `personal`) si può sempre; allargare solo se la classe non contiene elementi di utenti diversi da chi esegue, cestino ed eventi
eliminati compresi: altrimenti 409 `class_in_use` con `details.count`. La stessa regola vale quando si elimina una classe (§8).

**Numeri ed elenchi derivati.** Totali, conteggi per classe, `file_count`, `track_count`, `duration`, copertine, album, artisti e `fs_name` si calcolano sui soli
elementi che chi chiede può vedere, e parlano solo delle classi che può conoscere. L'id di una classe che non può conoscere si comporta come un id inesistente.

### 2.4 Tipi

```ts
type User = { id: string; username: string; display_name: string; color: string; role: "admin" | "member"; active: boolean };

type Can = { music: boolean; shared_playlists: boolean };

type Class = {
  id: string; area: "files" | "calendar" | "expenses"; name: string; color: string; icon: string; description: string;
  scope: "shared" | "busy" | "personal"; position: number;
  name_template: string | null;          // solo files, vedi 5.4
  subclasses: { id: string; name: string }[];   // nell'ordine scelto; vuoto se la classe non è divisa, e sempre per calendario e spese (dalla 1.2)
  grant: Grant;                          // i permessi di chi chiede
};

type Folder = {
  id: string; parent_id: string | null; name: string;
  default_class_ids: string[];           // classi assegnate da sole ai file caricati qui, già senza quelle che non si possono usare (regola in 5.4)
  default_subclass_ids: string[];        // le sottoclassi di quelle classi
  file_count: number;                    // file direttamente dentro, visibili
  created_at: number; updated_at: number;
};

type File = {
  id: string; name: string; ext: string; mime: string;
  kind: "image" | "video" | "audio" | "document" | "archive" | "other";
  size: number; sha256: string;
  rev: number;                           // cresce SOLO quando cambia il contenuto, non per forza di uno; insieme all'id identifica i byte
  class_ids: string[];                   // la prima è la principale
  subclass_ids: string[];                // le sottoclassi di quelle classi (2.3)
  owner_id: string;
  placed: boolean; folder_id: string | null;   // placed=true e folder_id=null → radice del mio albero
  fs_name: string;                       // nome unico dentro la cartella, per l'app File (5.7)
  created_at: number; modified_at: number; updated_at: number;
  trashed_at: number | null; trashed_by: string | null;
  media: Media | null;
  has_thumbnail: boolean;
  can: { edit: boolean; delete: boolean };
  placements?: Placement[];              // solo admin, con include=placements
};

type Media = {
  duration: number | null;               // secondi
  title: string | null; artist: string | null; album: string | null; track: number | null; disc: number | null; year: number | null; genre: string | null;
  width: number | null; height: number | null; taken_at: number | null;
  has_cover: boolean;
};

type Placement = { user_id: string; path: string };   // path = "Casa/Bollette", "" = radice
type Page<T> = { items: T[]; next_cursor: string | null };
```

Chiavi `icon` ammesse (l'app le traduce in SF Symbols, il pannello web in emoji):
`document invoice contract photo video music book archive person people home work studio school health money car travel food
sport heart star lock key target flag idea tools project map chat mail phone calendar clock gift pet plant code box`.
I colori sono `#RRGGBB`.

## 3. Avvio, accesso, profilo

### `GET /info` *(pubblica)*

```json
{ "product": "nass", "api": 1, "version": "1.1.0", "server_id": "…", "name": "Casa", "needs_setup": false }
```

### `POST /setup` *(pubblica, solo se `needs_setup`)*

Il codice di configurazione viene stampato dal server al primo avvio (terminale, log, `nass codice`).

```json
{ "setup_code": "K7QF-2M9X", "server_name": "Casa", "username": "gio", "display_name": "Gio", "password": "…",
  "starter_classes": true, "device": { "name": "iPhone", "platform": "ios", "app_version": "1.0" } }
```

→ `AuthResponse`. Con `starter_classes` crea:
file → Documenti, Fatture, Foto, Video, Musica (`shared`), Personale (`personal`);
calendario → Privato (`busy`), Studio (`shared`), Obiettivo (`shared`).
Tutte con `default_grant` `{view: true, add: true, edit: "own", delete: "own"}`: chi viene invitato può subito caricare file e segnare i propri appuntamenti.
Due configurazioni insieme: una vince, l'altra riceve 409 `setup_done`.

```ts
type AuthResponse = { token: string; session_id: string; user: User };
```

### Accesso

- `POST /auth/login` *(pubblica)* `{username, password, device}` → `AuthResponse`
- `POST /auth/invite/lookup` *(pubblica)* `{code}` → `{username, display_name, server_name, expires_at}`
- `POST /auth/invite/accept` *(pubblica)* `{code, password, device}` → `AuthResponse`. Imposta la password e revoca le sessioni precedenti dell'utente.
- `POST /auth/logout` → 204

Password: almeno 8 caratteri, massimo 200. Le sessioni durano 180 giorni dall'ultimo uso. Nome utente: 2–32 caratteri tra lettere minuscole, cifre, `.`, `_` e `-`;
in ingresso maiuscole e spazi ai lati non contano.

Freno ai tentativi su login, inviti, configurazione, `POST /me/password`, `DELETE /me` e le rotte dei dischi che chiedono la password (§12): 429 `rate_limited`. Una sessione già aperta non
viene mai frenata.

### `GET /bootstrap`

Tutto quello che serve per disegnare l'app, in una sola chiamata.

```ts
type Bootstrap = {
  server: { id: string; name: string; version: string; fingerprint: string;   // identità del server, vedi §10
            addresses: Addresses; trash_days: number; allow_unclassified: boolean;
            features: { thumbnails: boolean; media: boolean; transcode: boolean } };
  me: User & { can: Can; quota_bytes: number | null; used_bytes: number; session_id: string;
               notifications: { uploads: boolean; push: boolean } };   // dalla 1.5, §14
  users: User[];          // anche i disattivati, per mostrare i nomi
  classes: Class[];       // solo quelle con view (tutte per l'admin), ordinate per area e position
  expense_classes: Class[];   // quelle delle spese, a parte: le app fino alla 1.1 non conoscono la loro area e non leggerebbero più niente (dalla 1.2)
};
type Addresses = { local: string[]; remote: string | null };   // URL completi "https://192.168.1.20:8443"
```

`GET /server/qr` → `image/svg+xml`: il codice per collegare un altro dispositivo, `nass://pair?…` (§11). Dice solo dov'è il server e com'è il suo certificato: per entrare serve comunque la password.

### Profilo

- `PATCH /me` `{display_name?, color?}` → `User`
- `POST /me/password` `{current_password, new_password}` → 204 (revoca le altre sessioni)
- `GET /me/sessions` → `{items: Session[]}`, `DELETE /me/sessions/{id}` → 204
- `DELETE /me` `{password, shared: "transfer" | "delete", new_admin_id?, erase_server?}` → 204. Elimina il proprio account; prima l'app dice quanti elementi sono coinvolti.
  - Spariscono subito, senza cestino: file privati (§2.3), eventi `personal` e `busy`, spese `personal`, cartelle, playlist private, caricamenti aperti, sessioni.
  - Ciò che è condiviso con gli altri lo decide l'utente: con `transfer` file, eventi, spese e playlist condivisi passano all'amministratore più anziano; con `delete` eventi,
    spese e playlist vengono eliminati e i file finiscono nel cestino di quell'amministratore, da cui spariscono dopo `trash_days`.
  - Nel registro delle attività restano il suo nome e che cosa ha fatto, fino a 400 giorni; dei suoi accessi spariscono invece dispositivo, indirizzo IP e nome utente.
  - Se è l'ultimo amministratore (`last_admin`) e ci sono altri utenti attivi con una password serve `new_admin_id`: quella persona diventa amministratore e riceve ciò che passa di mano.
    Senza → 409 `last_admin`, `details.candidates` = id tra cui scegliere. Se restano solo utenti disattivati o mai entrati → 409 `last_admin` con `candidates: []`: prima vanno eliminati.
  - Se è l'unico utente serve `erase_server: true` (altrimenti 409 `last_admin` con `details.only_user: true`): il server cancella tutto l'archivio e torna da configurare,
    con la stessa identità. L'app lo spiega e fa scrivere il nome del server prima di procedere.

```ts
type Session = { id: string; device_name: string; platform: string; app_version: string | null; created_at: number; last_used_at: number; last_ip: string | null; current: boolean };
```

## 4. Cartelle (sempre e solo le proprie)

- `GET /folders` → `{items: Folder[]}` (tutte, in ordine alfabetico: l'albero lo costruisce il client)
- `GET /folders/{id}` → `Folder`
- `POST /folders` `{name, parent_id, default_class_ids?, default_subclass_ids?}` → 201 `Folder`
- `PATCH /folders/{id}` `{name?, parent_id?, default_class_ids?, default_subclass_ids?}` → `Folder`. Una cartella non può finire dentro sé stessa o una sua discendente (422),
  e una dentro l'altra sono al massimo 40. `parent_id: null` la porta nella radice, `default_class_ids: null` toglie le classi predefinite.
- `DELETE /folders/{id}` → 204. Elimina la cartella e le sottocartelle; **i file non si toccano** e tornano in "Da sistemare".

I nomi sono unici (senza distinguere maiuscole) dentro la stessa cartella → 409 `name_taken`.

## 5. File

### 5.1 Elenco: `GET /files`

| parametro | valori |
|---|---|
| `folder` | id, `root` (radice del mio albero), `unplaced` ("Da sistemare") |
| `class` | id, ripetibile (`class=a&class=b`) |
| `class_match` | `any` (predefinito) o `all` |
| `subclass` | id, ripetibile: basta che il file ne abbia una. `none`, insieme a `class`: i file che in quella classe non ne hanno |
| `unclassified` | `1` → solo i file senza classe |
| `kind` | un valore di `File.kind`, ripetibile |
| `owner` | id utente |
| `query` | testo; ogni parola deve comparire in nome, titolo, artista o album (senza accenti né maiuscole) |
| `sort` | `name` (predefinito: senza accenti né maiuscole, "Foto 2" prima di "Foto 10"), `modified`, `created`, `recent` (la data più nuova tra arrivo e ultima modifica), `size` |
| `order` | `asc` / `desc` (predefinito `asc` per `name`, `desc` per gli altri) |
| `limit` | 1–200, predefinito 100 |
| `cursor` | valore di `next_cursor` |
| `include` | `placements` (solo admin) |

→ `Page<File>`. Senza `folder` cerca in tutto l'archivio visibile: **filtrare per classe mostra tutti i file di quella classe
ovunque li abbia messi ciascun utente**. I filtri si sommano. Un cursore vale solo con gli stessi parametri con cui è nato (422 `validation`).

- `GET /files/summary` → `{total, unplaced, unclassified, by_class: {id: n}, by_kind: {kind: n}, trash: n}`
- `GET /files/{id}` → `File`
- `GET /files/{id}/placements` (admin) → `{items: Placement[]}`

### 5.2 Modifiche

- `PATCH /files/{id}` `{name?, class_ids?, subclass_ids?, modified_at?}` → `File`
- `PUT /files/{id}/placement` `{folder_id: string | null}` → `File`
- `DELETE /files/{id}/placement` → `File` (torna in "Da sistemare")
- `DELETE /files/{id}` → 204 (cestino)
- `POST /files/batch` `{op, ids, folder_id?, class_ids?, subclass_ids?, mode?}` → `{ok: string[], failed: [{id, code, message}]}`
  - `op`: `move` (usa `folder_id`), `unplace`, `classify` (usa `class_ids` e `subclass_ids`; `mode`: `replace` predefinito, `add`, `remove`; con questi due `class_ids` può essere vuoto, per cambiare solo le sottoclassi), `trash`, `restore`, `purge`
  - massimo 500 id; ogni file è valutato da solo.

I nomi vengono ripuliti: normalizzazione NFC, niente `/`, `\`, caratteri di controllo, punti iniziali; massimo 200 caratteri.
L'estensione non cambia mai da sola: se il nuovo nome non ha estensione il server conserva quella attuale.

### 5.3 Cestino

- `GET /trash` → `Page<File>`: i file che l'utente potrebbe eliminare (l'admin li vede tutti), dal più recente.
- `POST /files/{id}/restore` → `File`: torna dov'era, per ognuno. Può farlo chi lo vede nel cestino.
- `DELETE /trash/{id}` → 204, eliminazione definitiva: admin, oppure proprietario con permesso `delete`.
- `DELETE /trash` → 204, svuota il cestino (solo admin).
- Un file nel cestino si può leggere (`GET /files/{id}`, contenuto, miniatura) solo da chi lo vede lì; modifiche, cartelle e playlist rispondono 404 a tutti.

Dopo `trash_days` giorni i file vengono eliminati da soli.

### 5.4 Caricamento a pezzi, riprendibile

`POST /uploads`

```json
{ "client_ref": "uuid-del-client", "name": "IMG_0001.HEIC", "size": 2483021, "mime": "image/heic", "modified_at": 1766566800000,
  "class_ids": ["…"], "subclass_ids": ["…"], "folder_id": null, "sha256": null, "replace_file_id": null, "base_rev": null }
```

→ 201 `Upload`:

```ts
type Upload = { id: string; offset: number; size: number; expires_at: number; file: File | null };
```

- `client_ref` rende la richiesta ripetibile: stesso utente e stesso `client_ref` → stesso caricamento con i dati della prima richiesta (200), o il file già finito. Se però `size`,
  `modified_at`, `sha256`, `replace_file_id` o `base_rev` sono diversi, il contenuto è un altro: per questi campi valgono i dati nuovi e si riparte da `offset: 0`, buttando i byte già
  arrivati. Continuare darebbe un file metà vecchio e metà nuovo. Se il primo era già finito → 200 con `file`: chi carica confronta `size` e `modified_at` e, se non sono i suoi, invia il
  contenuto nuovo con `replace_file_id`.
  Se quel file per chi chiede non esiste più (permessi cambiati, eliminato) → 410 `upload_expired`, mai i suoi dati.
- `folder_id`: una propria cartella, oppure `"unplaced"` per "Da sistemare" (come nell'elenco, 5.1); `null` o assente = radice del proprio albero (`placed: true`). Se la cartella sparisce
  prima della fine il file entra lo stesso, in "Da sistemare".
- Se `class_ids` è vuoto si usano le `default_class_ids` della cartella, con le sue `default_subclass_ids`, scartando quelle su cui l'utente non ha (più) `add`. Se non ne resta nessuna, **o se tra quelle scartate ce n'è una
  `personal`** (con le sole altre il file nascerebbe visibile a tutti): con `allow_unclassified` il file entra **senza classe**, visibile solo al proprietario finché non lo classifica;
  altrimenti 422 `class_required`.
- **La classe è obbligatoria per le persone**: app, Condividi e pannello non fanno partire un caricamento senza almeno una classe, e senza una sottoclasse di quelle divise, qualunque sia
  `allow_unclassified`. Non ne propongono mai una da sé. Se la cartella (o la pagina di una classe da cui si parte) le ha già, si trovano messe, e prima di partire si chiede se sono giuste.
  L'impostazione (predefinita `true`) esiste per l'app File, che non può chiederla: ciò che si copia lì aspetta in "Da classificare", con il numero in evidenza.
  Con `allow_unclassified: false` l'estensione File non propone come destinazione le cartelle senza `default_class_ids`.
- `size: 0` termina subito (`file` valorizzato).
- `replace_file_id` + `base_rev` sostituiscono il contenuto di un file esistente (`name`, `class_ids` e `folder_id` ignorati). Proprietario e classi non cambiano.
  Il contenuto precedente finisce nel cestino come copia "nome (versione del …)", con lo stesso proprietario e le stesse classi; ripristinato torna nella cartella dell'originale.
  Nei 10 minuti dopo che una versione è stata messa da parte, le altre sostituzioni della stessa persona non ne aggiungono una nuova: chi salva ogni minuto non riempie il cestino.
- Permesso (`add` sulle classi, `edit` con `replace_file_id`), `base_rev` e quota si controllano alla creazione **e di nuovo all'ultimo byte**, nella transazione che
  registra il file. Se qualcosa non vale più il caricamento è annullato con l'errore corrispondente (403, 404, 409 `conflict`, 413, 422).
- `used_bytes` = file di cui l'utente è proprietario, cestino e versioni precedenti compresi, più la dimensione dichiarata dei caricamenti aperti a suo carico
  (con `replace_file_id` è a carico del proprietario del file).
- Un caricamento esiste solo per chi l'ha creato: agli altri `GET` e `PATCH` rispondono 404, come se non ci fosse. `DELETE` risponde sempre 204, e su quello di un altro non fa nulla.

`PATCH /uploads/{id}` con `Upload-Offset: <n>`, `Content-Type: application/octet-stream` e i byte grezzi (un pezzo o tutto il resto)
→ 200 `Upload`. Quando `offset == size` il server finisce da solo e `file` è valorizzato; ripetere l'ultimo pezzo dà la stessa risposta.
Se `offset == size` ma `file` è `null`, i byte ci sono tutti e manca solo la registrazione (risposta persa, server riavviato, file grande ancora da mettere al sicuro): una `PATCH` **vuota**
con `Upload-Offset: <size>` la completa, o aspetta quella in corso, e dà la risposta finale, errori compresi. Anche `GET /uploads/{id}` in questo stato risponde subito e, se nessuno sta già
chiudendo il file, fa ripartire la chiusura. La registrazione non si interrompe se chi carica si scollega o manda un'altra `PATCH`. Finché dura il server manda `102 Processing` ogni 15
secondi (`res.writeProcessing()`): dopo 60 secondi senza un segno iOS in background rimanda da capo l'intero file, e così all'infinito.
Per ogni caricamento scrive una sola `PATCH` alla volta e vince l'ultima: il server chiude la precedente, aspetta che abbia finito di scrivere e riparte dal punto raggiunto. Chi invia non tiene
mai aperte due `PATCH` per lo stesso caricamento.
Un `Upload-Offset` **più basso** di quello raggiunto è ammesso: i byte che il server ha già vengono letti e scartati. Serve a chi può inviare solo il file intero
dall'inizio (gli invii in background di iOS). Più alto → 409 `offset_mismatch`. Byte oltre `size` → 413 `too_large`.
Se la connessione cade, i byte già arrivati restano validi: `GET /uploads/{id}` → `Upload` dice da dove ripartire.
`DELETE /uploads/{id}` → 204 annulla (anche se non esiste più). I caricamenti fermi da 48 ore vengono eliminati.

**Modello di nome.** Se la classe principale ha `name_template`, il nome finale è il modello con i segnaposto sostituiti:
`{nome}` (nome originale senza estensione), `{classe}`, `{data}` (`YYYY-MM-DD` di `modified_at`, nel fuso di `Time-Zone`), `{anno}`, `{mese}` (due cifre), `{utente}` (nome mostrato). In fondo resta sempre
l'estensione originale: con `{data} {nome}`, "Bolletta luce.pdf" diventa "2026-12-24 Bolletta luce.pdf". Una graffa che non è uno dei sei segnaposto resta com'è.
Si applica quando il file entra per la prima volta in una classe, non alle rinomine successive.

### 5.5 Contenuto

`GET /files/{id}/content` (e `HEAD`): `Range` singolo, `ETag: "<id>-<rev>"`, `If-None-Match`, `If-Range`, `Accept-Ranges: bytes`.
Sempre `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`.

- Il permesso si controlla prima di `If-None-Match`: mai 304 per un file che non si può più vedere.
- Il nome va in due forme: `filename="…"` solo ASCII (il resto e le virgolette diventano `_`) e `filename*=UTF-8''…`.
- Un `mime` che non ha la forma `tipo/sottotipo` in ASCII si salva come `application/octet-stream`.

Con `?playable=1` un audio che iOS non sa leggere (ogg, opus, wma…) viene servito convertito in AAC/M4A (sempre con `Range`, `ETag: "<id>-<rev>-m4a"`);
gli altri file arrivano com'è l'originale. La conversione parte da sola dopo l'analisi del file, non al primo ascolto. Se chi ascolta arriva prima che sia finita, il server aspetta al massimo
20 secondi, poi risponde 503 `not_ready` con `details.retry_after`; il lettore mostra "Preparo il brano…" e riprova. La conversione continua anche se il telefono si scollega, una sola per file.

Con `?playable=aac` un audio viene convertito comunque, anche se iOS lo leggerebbe: è per i browser, che non aprono tutto ciò che apre un iPhone.
Con `?inline=1` immagini e PDF arrivano con `Content-Disposition: inline`, da mostrare nella pagina; ogni altro tipo resta un allegato, perché HTML e SVG aperti da questo indirizzo
potrebbero agire al posto di chi li guarda.

#### Indirizzi per il browser

Un lettore, un PDF o uno scaricamento in una pagina web non sanno mandare `Authorization`. `POST /files/{id}/link` → `{ "url", "expires_at" }`: `url`
(`/api/v1/files/{id}/content?ticket=…`, relativo al server) apre quel file, e solo quello, con `GET` e `HEAD`; si possono aggiungere `&playable=…` e `&inline=1`. Vale 12 ore, finché dura
la sessione che l'ha chiesto e fino al prossimo riavvio del server; permessi e cestino si ricontrollano a ogni richiesta. Quando non vale più la risposta è `401`: se ne chiede un altro.

#### Più file insieme: `POST /downloads`

`{ "file_ids": [...], "folder_ids": [...] }`, uno dei due o entrambi, al massimo 20.000 file in tutto → `201 { "url", "expires_at", "name", "count", "bytes" }`. `GET` di `url` (senza
`Authorization`, come sopra; vale un'ora) dà un archivio ZIP non compresso, lungo `bytes`, che il server scrive mentre lo manda: niente `Range`. Le cartelle, solo le proprie, portano
con sé quelle che contengono; i file che chi chiede non può vedere mancano, e il contenuto si decide di nuovo a ogni `GET`, con i permessi di quel momento. Due nomi uguali nella stessa
cartella diventano `nome.pdf` e `nome (2).pdf`. Se un file sparisce a metà la connessione si interrompe: l'archivio non risulta mai completo. `422` se non c'è nulla da scaricare.

### 5.6 Miniature

`GET /files/{id}/thumbnail?size=small|large` → JPEG (lato massimo 320 o 1280). Per l'audio è la copertina. 404 se non disponibile.
`ETag` come sopra. Il server la crea alla prima richiesta.

### 5.7 Sincronizzazione (app File, Spotlight)

`GET /sync/files?cursor=<c>&limit=500`

```ts
type SyncPage = {
  cursor: string; more: boolean; reset: boolean;
  folders: { upserted: Folder[]; deleted: string[] };
  files:   { upserted: File[];   deleted: string[] };
};
```

- Senza `cursor` parte l'elenco completo, a pagine. Il cursore ricorda il punto del diario in cui l'elenco è **cominciato**, non quello in cui finisce: ciò che è cambiato mentre lo si leggeva
  arriva subito dopo, come novità. Perciò anche l'ultima pagina dell'elenco può avere `more: true`: si continua finché è `false`, e da lì il cursore serve per chiedere solo le novità.
- Le novità dicono com'è l'elemento adesso, non com'era quando la modifica è stata registrata.
- `files.upserted` contiene solo file visibili e fuori dal cestino. Un file cestinato, eliminato o non più visibile arriva in `files.deleted`; ripristinato, o di nuovo visibile, torna in
  `files.upserted`.
- Eliminare una cartella mette in `folders.deleted` il suo id **e quello di ogni sottocartella**, e in `files.upserted` ogni file che contenevano, ora con `placed: false`. Una cartella compare in
  `folders.upserted` anche quando cambia il suo `file_count`.
- In una pagina si applicano prima le cartelle aggiornate, poi i file aggiornati, poi le eliminazioni.
- Tutti i cursori (`cursor`, `next_cursor`) sono ASCII e lunghi al massimo 300 caratteri: iOS rifiuta pagine e ancore oltre 500 byte, quindi un nome lungo non ci va dentro intero.
- Dopo `nass ripristina` ogni cursore dà `reset: true`.
- `GET /sync/cursor` → `{cursor}`: il punto in cui ci si trova adesso, senza elenco. Chi legge l'elenco dopo averlo chiesto e poi le novità da lì non perde nulla.
- `reset: true` quando ciò che l'utente può vedere cambia per una ragione diversa dalla modifica di un singolo file (i suoi permessi, il suo ruolo, lo `scope` o
  l'eliminazione di una classe), oppure se il cursore è troppo vecchio: il client butta lo stato e riparte. Le liste di questa risposta sono vuote, `more` è `true` e il suo cursore è già
  l'inizio dell'elenco nuovo; ripartire senza cursore è lo stesso. Un cursore di un altro utente vale come troppo vecchio.
- Compaiono solo elementi che l'utente vede o vedeva: chi non c'entra non riceve né righe né segnali dal vivo. Un file che non vede più arriva come `deleted`.
- `deleted` e `reset` valgono per tutto ciò che il telefono ne conserva: copia scaricata, miniatura, voce Spotlight, brano in coda.
- `fs_name` è unico, senza distinguere maiuscole, tra file e cartelle dello stesso contenitore dell'utente. In caso di omonimia il
  primo sistemato tiene il nome, gli altri diventano `nome (xxxx).ext` con le ultime 4 lettere dell'id. Quando un'operazione cambia
  il `fs_name` di altri file, anche quelli compaiono tra gli aggiornati.

## 6. Calendario

```ts
type Recurrence = {
  freq: "daily" | "weekly" | "monthly" | "yearly"; interval: number;            // 1–99
  weekdays: ("mo"|"tu"|"we"|"th"|"fr"|"sa"|"su")[] | null;                       // solo weekly; null = come adesso, o il giorno della data guardata se prima non era weekly
  month_mode: "day" | "nth_weekday" | "last_weekday" | null;                     // solo monthly/yearly; null = day. nth_weekday e last_weekday si ricavano dalla data guardata
  month_day: number | null;                                                      // 1–31, solo con month_mode day; null = come adesso, o il giorno della data guardata se cambiano freq o month_mode
  until: string | null; count: number | null;                                    // al massimo uno dei due; until compreso; count 1–999
};

type EventCore = {
  title: string; class_id: string; location: string; notes: string;
  all_day: boolean;
  start: number | null; end: number | null;                  // con orario
  start_date: string | null; end_date: string | null;        // tutto il giorno, ENTRAMBE comprese
  tz: string;                                                // fuso in cui l'evento "vive"
  recurrence: Recurrence | null;
  reminders: number[];                                       // minuti prima dell'inizio, al massimo 5; per tutto il giorno, prima delle 00:00 in ore di orologio (-540 = alle 9)
};

type Guest = { user_id: string; status: "pending" | "accepted" | "tentative" | "declined" };

type Event = EventCore & { id: string; owner_id: string; guests: Guest[]; rev: number; created_at: number; updated_at: number;
                           can: { edit: boolean; delete: boolean } };

type Occurrence = Omit<Event, "created_at"> & {
  occurrence: string | null;     // chiave della data nella serie: giorno e ora NOMINALI nel fuso dell'evento, "2026-12-24T09:00" o "2026-12-24"; null se non ricorrente.
                                 // Resta uguale se la data viene spostata o l'ora legale la fa slittare: per disegnare si usano solo start/end o start_date/end_date
  exception: boolean;            // data modificata singolarmente
  access: "full" | "busy";       // busy: di vero ci sono solo id, owner_id, all_day, orari e occurrence. title "Occupato"; class_id, location e notes "";
                                 // tz quello della richiesta; recurrence null; reminders e guests []; exception false; rev e updated_at 0; can tutto false
};
```

`recurrence` si manda sempre intera. La "data guardata" è quella indicata da `occurrence`, com'è dopo la modifica; quando si crea un evento è l'inizio. Nelle risposte `weekdays`,
`month_mode` e `month_day` sono sempre scritti quando servono.

**Promemoria.** `reminders` vale per il proprietario e per gli invitati che non hanno rifiutato. Il valore arriva a chiunque veda l'evento per intero, altrimenti chi lo modifica cancellerebbe
quelli del proprietario: **decide l'app** se programmarli, e chi vede soltanto l'evento non riceve nulla. Sono notifiche locali: l'app
programma le prossime 60 (iOS ne tiene 64 per app) e le aggiorna a ogni apertura e con l'aggiornamento in background. Gli inviti e le modifiche degli
altri non passano dal servizio di Apple, che serve solo agli avvisi e ai file caricati (sezione 14): arrivano quando l'app si aggiorna, e la schermata degli inviti lo dice.

- `GET /calendar/occurrences?from=YYYY-MM-DD&to=YYYY-MM-DD&tz=<IANA>&class=<id>&owner=<id>` → `{items: Occurrence[]}`, giorni compresi nel fuso `tz`,
  massimo 400 giorni e 50.000 date (oltre, 422 su `to`), ordinati per inizio. `class` si può ripetere.
- `GET /calendar/events/{id}` → `Event` (la serie, con l'orario della **prima** data: non serve a riempire il modulo di modifica, che parte sempre dall'`Occurrence` guardata)
- `GET /calendar/events/{id}/occurrence?key=<chiave>` → `Occurrence`: quella data, 404 se non esiste più. Senza `key` la prossima data non finita, o l'ultima passata. Per un evento che non
  si ripete `key` si ignora.
- `POST /calendar/events` `EventCore & {guest_ids?: string[]}` → 201 `Event` (serve `add` sulla classe)
- `PATCH /calendar/events/{id}` `{scope?, occurrence?, rev?, …campi da cambiare, guest_ids?}` → `{events: Event[], occurrence: {id: string, occurrence: string | null} | null}`.
  `events` sono gli eventi toccati (con `following` prima la vecchia serie, poi la nuova); `occurrence` è la data indicata nella richiesta com'è adesso, con id e chiave nuovi se sono cambiati.
  `null` svuota `location`, `notes`, `reminders` e `guest_ids`; `recurrence: null` toglie la ripetizione.
- `DELETE /calendar/events/{id}?scope=&occurrence=` → 204
- `POST /calendar/events/{id}/restore` → `Event` (annulla un'eliminazione completa, entro 30 giorni; può farlo chi poteva eliminarlo)
- `POST /calendar/events/{id}/respond` `{status}` → `Event` (solo invitati)
- `GET /calendar/invites` → `{items: Occurrence[]}`: inviti senza risposta che hanno ancora una data non finita; per ognuno la prossima
- `GET /calendar/search?query=` → `{items: Occurrence[]}`: per ogni evento la prossima data i cui testi contengono le parole cercate, o l'ultima passata, in ordine di
  data. Al massimo 500 eventi: se sono di più restano i futuri e poi i passati più recenti

Ricerca, inviti, link e filtro `class` lavorano solo sugli eventi con accesso `full`: altrimenti basterebbe cercare una parola per scoprire il titolo di un impegno
privato. Con il filtro `class` le occorrenze `busy` non compaiono, perché rivelerebbero la classe. Il proprietario non può essere tra gli invitati: `guest_ids` lo ignora.

`scope`: `one` (solo questa data), `following` (questa e le successive), `all` (tutta la serie, predefinito). `occurrence` serve con `one` e `following`, e con `all`
quando cambiano orario o ricorrenza (altrimenti 422). Per un evento che non si ripete `scope` e `occurrence` si ignorano.

- `one`: crea un'eccezione. Non può cambiare `recurrence`, `class_id` né gli invitati (422 `validation`): la classe decide chi vede, e una serie non può avere
  permessi diversi da una data all'altra. Se tutto torna uguale alla serie l'eccezione sparisce.
- `all`: `start`/`end` si riferiscono alla data che l'utente stava guardando; il server applica lo stesso spostamento a tutta la serie, in modo che quella data finisca
  esattamente dove l'ha messa.
- `following`: chiude la serie il giorno prima e ne crea una nuova con le modifiche. La nuova ha lo stesso proprietario e gli stessi invitati della vecchia, chiunque la modifichi;
  `add` serve solo se cambia la classe. Se prima non resta nessuna data equivale ad `all`.
- Le eccezioni seguono la loro data: testi cambiati e date eliminate sopravvivono ad `all` e `following`; un orario spostato a mano si perde solo se cambia l'orario della serie.
- Se cambiano orario o giorni della serie, le risposte degli invitati tornano `pending` (tranne quella di chi sta modificando); con `following` solo nella serie nuova. Mai con `one`:
  la risposta vale per tutta la serie e spostare una data non la cancella.
- Eliminare l'ultima data rimasta elimina l'evento.
- Un client manda solo i campi cambiati; `start` ed `end` (o `start_date` ed `end_date`) sempre insieme, `tz` solo se l'ha cambiato l'utente.
  Se cambia `all_day` manda anche `reminders`, che cambia significato: `-540` su un evento con orario vorrebbe dire nove ore dopo l'inizio. Se mancano, quelli di prima si tolgono.
- Da una data di tipo diverso dalla serie (con orario in una serie di tutto il giorno, o viceversa) i promemoria si cambiano solo con `one`: con `all` e `following`
  `reminders` con dentro qualcosa è rifiutato (422), a meno che la serie prenda anche l'orario di quella data.

Regole di ricorrenza: le date si calcolano **nel fuso dell'evento**, quindi le 9:00 restano le 9:00 anche con l'ora legale. Un orario che non esiste
(salto dell'ora) slitta in avanti; uno doppio usa il primo. `month_mode: day` nei mesi corti usa l'ultimo giorno (come Outlook), e il 29 febbraio
negli anni normali diventa il 28. La settimana comincia sempre di lunedì. Date ammesse 1900–2200; un evento che si ripete dura al massimo 366 giorni.
L'algoritmo completo, uguale nel server e nella dimostrazione dell'app, con 117 casi di prova: [RICORRENZE.md](RICORRENZE.md).

## 7. Musica (serve `can.music`)

- `GET /music/tracks?query=&class=&artist=&album=&sort=title|artist|album|recent|random&seed=&limit=&cursor=` → `Page<File>` (solo `kind: audio`).
  `sort=artist` ordina per artista, album, disco, numero del brano, titolo; chi non dice il disco sta nel primo, e i brani senza artista o senza album vengono prima degli altri.
  `sort=random` pesca fra tutti i brani che
  rispondono alla domanda: `seed` (intero da 1 a 2147483647; se manca vale 1) decide l'ordine, lo stesso su tutte le pagine.
- `GET /music/albums` → `{items: [{album, artist, year, track_count, duration, cover_file_id}]}`: una riga per ogni coppia titolo e artista, così come è scritta
  nei file. Gli ospiti («Mina feat. Ornella») e le raccolte li riunisce l'app.
- `GET /music/artists` → `{items: [{artist, track_count, album_count, cover_file_id}]}`: una riga per ogni artista, così come è scritto nei file

```ts
type Playlist = { id: string; name: string; owner_id: string; shared: boolean; track_count: number; duration: number;
                  cover_file_ids: string[]; can_edit: boolean; created_at: number; updated_at: number };
type PlaylistItem = { id: string; file: File };
```

- `GET /playlists` → `{items: Playlist[]}`: le mie e quelle condivise
- `POST /playlists` `{name, shared?, file_ids?}` → 201 `Playlist` (`shared` richiede `can.shared_playlists`)
- `GET /playlists/{id}` → `{playlist: Playlist, items: PlaylistItem[]}` (solo i brani che l'utente può vedere)
- `PATCH /playlists/{id}` `{name?, shared?}` → `Playlist`
- `DELETE /playlists/{id}` → 204
- `POST /playlists/{id}/items` `{file_ids, at?}` → `{playlist, items}`. Un brano che l'utente non vede → 404, come un id inesistente, e non si aggiunge nulla.
- `PUT /playlists/{id}/items` `{item_ids}` → `{playlist, items}`: nuovo ordine; gli id assenti vengono tolti, quelli che l'utente non vede restano in fondo
- `DELETE /playlists/{id}/items/{item_id}` → 204

Una playlist ha al massimo 5000 brani, e una richiesta ne porta al massimo altrettanti. Modifica solo il proprietario (o l'admin, per quelle condivise).

## 8. Amministrazione (solo `role: admin`)

```ts
type AdminUser = User & { can: Can; quota_bytes: number | null; used_bytes: number; grants: (Grant & {class_id: string})[];
                          created_at: number; last_seen_at: number | null; has_password: boolean; invite_expires_at: number | null; session_count: number };
type AdminClass = Omit<Class, "grant" | "subclasses"> & { subclasses: { id: string; name: string; item_count: number }[]; default_grant: Grant; item_count: number; grants: (Grant & {user_id: string})[] };
type Invite = { code: string; expires_at: number;
                link: string;              // nass://invite?…, per il QR
                web_link: string | null;   // https://<sito>/i#…, si può toccare in qualunque chat; null se il server non conosce il sito dell'app
                message: string };         // testo pronto da mandare: passi, link e scadenza
```

**Valori predefiniti.** Utente: `role` `member`, `can` `{music: true, shared_playlists: true}`, `quota_bytes` `null` (nessun limite). Classe: `scope` `shared`,
`default_grant` nessun permesso; app e pannello chiedono sempre i permessi nella schermata di creazione, con "Tutti vedono e aggiungono" già scelto.
Impostazioni: `trash_days` 30, `allow_unclassified` `true`.

- `GET /admin/users` → `{items: AdminUser[]}`, in ordine alfabetico come in `Bootstrap.users`
- `POST /admin/users` `{username, display_name, color?, role?, can?, quota_bytes?, password?, copy_grants_from?, grants?}` → 201 `{user: AdminUser, invite: Invite | null}`.
  Senza `password` crea un invito. Senza `grants` né `copy_grants_from` usa i `default_grant` delle classi.
- `PATCH /admin/users/{id}` `{username?, display_name?, color?, role?, active?, can?, quota_bytes?}` → `AdminUser` (`active: false` chiude le sessioni)
- `PUT /admin/users/{id}/grants` `{grants: (Grant & {class_id})[]}` → `AdminUser`. Cambiano **solo le classi inviate**: per togliere un permesso si invia la riga con `view: false`.
  I client inviano solo le righe modificate, così una schermata parziale o vecchia non tocca ciò che nessuno ha cambiato. La stessa classe due volte → 422.
- `POST /admin/users/{id}/invite` → `Invite` (nuovo codice, 7 giorni; serve anche per una password dimenticata)
- `DELETE /admin/users/{id}/sessions` → 204
- `DELETE /admin/users/{id}` `{transfer_to}` → 204. `transfer_to` è un altro utente attivo; per sé stessi c'è `DELETE /me` (qui 422). Passano a lui file, eventi, spese e playlist
  condivisi, cestino compreso. I file **privati** passano all'amministratore che esegue l'operazione, che poteva già aprirli: mai a un altro membro.
  Spariscono eventi `personal`/`busy`, spese `personal`, cartelle, playlist private e caricamenti aperti.
- `GET /admin/classes` → `{items: AdminClass[], expense_classes: AdminClass[]}`: quelle delle spese a parte, come in `/bootstrap`. `item_count` non comprende il cestino. Per i file conta anche quelli privati degli altri; per una classe `busy` o `personal` del calendario
  solo gli eventi di chi chiede e quelli a cui è invitato, perché gli altri non li può vedere; per una `personal` delle spese solo le proprie.
- `POST /admin/classes` `{area, name, color, icon, description?, scope?, name_template?, subclasses?, default_grant?}` → 201 `AdminClass`. `default_grant` viene dato a tutti gli utenti esistenti e a quelli futuri.
- `PATCH /admin/classes/{id}` `{name?, color?, icon?, description?, scope?, name_template?, subclasses?, default_grant?}` → `AdminClass` (`default_grant` vale solo per i nuovi utenti; per lo `scope` vedi §2.3)
  - `subclasses`: `{items: {id?, name}[], removed?: id[]}`. `items` è l'elenco nell'ordine voluto: senza `id` se ne crea una, a meno che ci sia già con quel nome; una che manca da `items` e da
    `removed` resta, in fondo, perché può averla appena creata qualcun altro. I file di una tolta restano nella classe. Al massimo 100, nomi fino a 60 caratteri, diversi tra loro (409 `name_taken`).
    Solo per le classi dei file.
- `PUT /admin/classes/{id}/grants` `{grants: (Grant & {user_id})[]}` → `AdminClass`. Come sopra: cambiano solo gli utenti inviati.
- `PUT /admin/classes/order` `{area, ids}` → 204
- `DELETE /admin/classes/{id}?reassign_to=<id>` → 204. `reassign_to` è un'altra classe della stessa area.
  - Manca `reassign_to` e qualche elemento resterebbe senza classe → 409 `class_in_use` con `details.count`.
  - Se una classe `personal` o `busy` contiene elementi di altri utenti, `reassign_to` serve sempre (409 `class_in_use`), anche se quei file hanno altre classi, e il suo
    `scope` deve essere uguale o più stretto (422 `validation`): altrimenti eliminandola diventerebbero pubblici.
  - Conteggi e riassegnazione comprendono il cestino, gli eventi eliminati ancora ripristinabili e i caricamenti in corso.
  - Le cartelle che assegnavano la classe assegnano quella nuova, allo stesso posto. Se era `personal` e nessuna altrettanto riservata la sostituisce (o se la si allarga cambiandone lo
    `scope`), quelle cartelle perdono **tutte** le classi predefinite: con le sole altre, ciò che si copia lì diventerebbe visibile in silenzio.
- `GET /admin/settings`, `PATCH /admin/settings` → `{server_name, remote_address: string | null, trash_days, allow_unclassified}`.
  `remote_address` accetta solo `https://nome[:porta]` (422 `validation`); `trash_days` 1–365.
- `GET /admin/connection` → `{addresses: Addresses, fingerprint: string, pair_link: string}`
- `GET /admin/qr?data=<link>` → `image/svg+xml`: il QR di un link `nass://` o `https://`, per il pannello web
- `GET /admin/stats` → `{disk: {total, free}, files: {count, bytes}, trash: {count, bytes}, by_kind: [{kind, count, bytes}], by_class: [{class_id, count, bytes}], by_user: [{user_id, count, bytes}], server: {version, node, platform, arch, uptime, started_at, last_backup_at: number | null, nightly_backup: boolean}}`.
  `last_backup_at` è l'ultima copia fatta con `nass copia` su un altro disco; `nightly_backup` dice se deve partire da sola ogni notte. Chi amministra va avvisato quando la copia manca, e
  quando ha più di 3 giorni se parte ogni notte o più di 30 se si fa a mano
- `GET /admin/activity?user=&kind=&limit=&cursor=` → `Page<Activity>`. `kind`: `file`, `event`, `expense`, `playlist`, `auth`, `admin` (utenti, classi, impostazioni, avvisi e dischi), `report` (segnalazioni)

```ts
type Activity = { id: string; at: number; user_id: string | null; action: string; target_type: string | null; target_id: string | null; target_name: string | null; detail: object };
```

`action`: `auth.login auth.login_failed auth.invite_accepted auth.password_changed file.upload file.replace file.rename file.classify file.trash file.restore
file.purge event.create event.update event.delete expense.create expense.update expense.delete playlist.create playlist.delete user.create user.update user.grants user.invite user.delete
class.create class.update class.grants class.delete settings.update notice.send notice.withdraw disk.archive disk.adopt disk.backup disk.no_backup disk.import disk.cleanup
report.file report.event report.expense report.playlist`.
Togliere una data, o una data e le successive, è `event.update` con `detail` `{scope, occurrence, removed: true}`: `event.delete` vuol dire che è sparito l'evento intero.
Creare una persona scrive solo `user.create`, anche se nasce con un invito e dei permessi.

`detail`, dove non è vuoto: `{device, ip}` in `auth.login`, `auth.login_failed` e `auth.invite_accepted`; `{size}` in `file.upload` e `file.replace`; `{from}` (il nome di prima) in
`file.rename`; `{from, to}` (id delle classi) in `file.classify`; `{count}`, senza `target_*`, quando un'operazione riguarda più file insieme; `{scope, occurrence}` per una data di un evento
che si ripete, e `{restored: true}` quando si annulla un'eliminazione; `{role}` in `user.create`; i campi cambiati in `user.update`, `class.update` e `settings.update`;
`{sessions: "closed"}` in `user.update` quando si scollegano i dispositivi; `{classes: n}` in `user.grants`; `{users: n}` in `class.grants`; `{reassigned_to}` (il nome) in `class.delete`;
`{erased: true}` in `disk.archive` e `disk.backup` quando prima il disco è stato cancellato; `{count, bytes}`, quanti file sono entrati, in `disk.import`;
`{reason, note?, owner_id, occurrence?}` in `report.*` (§11).

Il registro non racconta all'amministratore ciò che elenchi e calendario gli nascondono: per i file privati, per gli eventi che prima o dopo la modifica stanno in una
classe `busy` o `personal` e per le playlist non condivise, `target_name` è `null` e `detail` è `{}`; in una segnalazione da `detail` manca solo `occurrence`. In
`auth.login_failed` il nome digitato si registra solo se l'utente esiste: nel campo sbagliato spesso finisce la password.

## 9. Aggiornamenti dal vivo: `GET /live`

Server-Sent Events. Ogni 25 secondi un commento `: ping`.

```
event: change
data: {"topics":["files"],"origin":"<session_id di chi ha fatto la modifica>"}
```

`topics`: `files`, `folders`, `calendar`, `expenses`, `playlists`, `classes`, `me` (permessi o profilo cambiati → rifare `/bootstrap`), `users`, `disks` (solo a chi amministra, §12), `notices` (§14).
È solo un segnale: i dati si richiedono con le rotte normali. Arriva soltanto a chi è interessato dalla modifica. Verso lo stesso dispositivo passano almeno 2 secondi tra un segnale e l'altro: il
primo parte subito, i seguenti si uniscono, e se vengono da sessioni diverse `origin` è `null`.
L'app, l'app File e Condividi usano la stessa sessione: `origin` non va usato per ignorare un segnale.

Prima di spegnersi per colpa del disco dei file, il server lo dice: un ultimo evento `away`, senza argomenti. Con `"away":"disk"` il disco si è staccato, e quando torna il server riparte da solo. Con
`"away":"disk_error"` ha dato un errore grave: il server lo fa controllare e ricollegare, e riparte appena ha finito.
Chi non conosce questo evento può ignorarlo: subito dopo il flusso si chiude, come per ogni altro spegnimento.

Il flusso si chiude subito quando la sessione finisce (uscita, revoca, cambio password, invito accettato, utente disattivato o eliminato).
Se alla riconnessione arriva 401 `unauthorized`, la sessione è finita.

## 10. Collegamento e sicurezza

- Il server ha sempre una **propria identità**: un certificato autofirmato creato al primo avvio, valido fino al 2049 e mai rigenerato, nemmeno se cambiano nome o
  indirizzi, perché scollegherebbe tutti i telefoni (`nass copia` lo comprende). L'impronta `fp` è lo SHA-256 del DER di questo certificato, esadecimale minuscolo:
  sta nei link, in `/admin/connection` e in `Bootstrap.server.fingerprint`, ed è **sempre** presente.
- Un certificato pubblico (Let's Encrypt, Tailscale: `NASS_TLS_CERT`) **si aggiunge**, non sostituisce: sulla stessa porta il server lo presenta solo a chi chiede uno dei nomi
  che copre (SNI). A tutti gli altri (indirizzi IP, `.local`, nomi sconosciuti) presenta la propria identità. Così lo stesso telefono funziona in casa e fuori, e rinnovarlo non tocca nessuno.
- L'app accetta un certificato in due soli casi: l'impronta coincide (nome, scadenza e catena non contano), oppure l'indirizzo è un nome di dominio e il certificato supera la
  verifica normale di iOS per quel nome. Per un indirizzo numerico o `.local`, che in una rete può annunciare chiunque, vale solo l'impronta.
- Certificato rifiutato = indirizzo non raggiungibile: l'app prova il prossimo e non manda nulla. Se risponde solo un'altra impronta mostra l'errore del certificato e **non propone
  mai di accettarla**: su un'altra rete `192.168.1.20` è il dispositivo di qualcun altro. L'impronta si cambia solo uscendo e rifacendo il collegamento.
- Collegamento a mano o trovato in rete: prima di chiedere un codice o una password l'app mostra le prime 16 cifre dell'impronta, maiuscole a gruppi di 4 (`22BD D931 2E63 7791`),
  da confrontare con quelle del pannello, dell'avvio del server e di `nass impronta`.
- Bonjour: `_nass._tcp`, TXT `id=<server_id>`, `v=1`.
- Link e QR (tutti i valori codificati per URL, `h` ripetibile, senza `https://` e **sempre con la porta**, anche 443: senza, l'app intende 8443):
  - collegamento: `nass://pair?h=192.168.1.20:8443&h=nass.local:8443&fp=<sha256>&n=Casa` (al primo avvio anche `&s=<codice di configurazione>`)
  - invito: `nass://invite?h=…&fp=…&n=Casa&c=<codice invito>`
  - invito come pagina web: `https://<sito>/i#h=…&fp=…&n=Casa&c=…`, gli stessi parametri dopo `#`, che quindi non arrivano mai al sito. La pagina dice "1. Installa l'app", "2. Apri l'invito".
- L'app riconosce tutti e tre dallo scanner, da un link aperto e da "Ho un invito", con "Incolla", anche dentro un messaggio intero: serve a chi installa l'app dopo averlo ricevuto.
- Il nome `n` lo sceglie chi ha scritto il link: prima di chiedere una password l'app mostra sempre anche l'indirizzo.
- Un link aperto quando l'app è già collegata: se ha la stessa impronta del server attuale l'app ne prova gli indirizzi, ma lì accetta **solo** quel certificato, e se risponde chiede al server
  l'elenco aggiornato. Quelli scritti nel link non si conservano mai: un link lo scrive chiunque, e l'impronta non è un segreto. Poi, se porta un invito o un altro server, l'app **chiede** se
  uscire e usarlo, dicendo che cosa si perde; senza risposta non si conserva. Nella dimostrazione si esce e basta.
- Altri link interni all'app: `nass://file/<id>`, `nass://class/<id>`, `nass://event/<id>?o=<chiave>` (avvisi e widget mettono sempre `o`; senza, si apre la prossima
  data o l'ultima passata), `nass://event` (nuovo appuntamento), `nass://playlist/<id>`, `nass://calendar`, `nass://music`, `nass://upload`, `nass://scan`.

## 11. Segnalazioni: `POST /reports`

"Segnala a chi amministra": per avvisare che una cosa messa da un'altra persona non dovrebbe stare lì.

`{type: "file" | "event" | "expense" | "playlist", id, reason: "inappropriate" | "privacy" | "rights" | "other", note?, occurrence?}` → 204. `note`: un testo di al massimo 500 caratteri.
`occurrence`: di un evento che si ripete, la data che si ha davanti: può avere un titolo suo.

- 404 se chi segnala non vede l'elemento, e quindi anche per un file nel cestino o un evento che gli appare solo come "Occupato"; 403 se è suo. Per una playlist, chi non ha `can.music`
  riceve sempre 403, come dalle rotte della sezione 7.
- Scrive `report.file`, `report.event`, `report.expense` o `report.playlist` nel registro delle attività, con `{reason, note?, owner_id, occurrence?}` in `detail`: `owner_id` è di chi è l'elemento. Se è
  privato mancano il nome e `occurrence`, ma il resto c'è: sono parole di chi segnala, e chi amministra non può aprire un appuntamento privato.
- La stessa segnalazione, ripetuta nelle 24 ore, si scrive una volta sola.
- L'elemento non cambia. A chi l'ha messo non arriva nulla, a meno che amministri: gli amministratori ricevono il segnale dal vivo `users`.
- Se chi ha segnalato elimina l'account, la sua nota sparisce.
- Le leggono solo gli amministratori, con `GET /admin/activity?kind=report`: app e pannello mostrano l'ultima già nella prima schermata dell'amministrazione, per sette giorni.

## 12. Dischi (solo `role: admin`)

I dischi collegati al computer su cui gira Mind: che cosa contengono, su quale stanno i file di Mind e su quale la copia di sicurezza, che cosa copiare in Mind. Il server non ha il permesso
di toccarli: lo chiede a un aiutante, che c'è solo dove Mind è installato con `install.sh`, su un Linux con systemd. Altrove `available` è `false`, `reason` dice perché, e tutto il resto funziona.

| Rotta | Che cosa fa |
|---|---|
| `GET /admin/disks` | i dischi, e ciò che si sta facendo |
| `GET /admin/disks/pulse` | solo ciò che cambia mentre si lavora |
| `GET /admin/disks/files` | che cosa contiene una cartella di un disco |
| `POST /admin/disks/{id}/use` | ci mette i file di Mind, o la copia di sicurezza; oppure passa ai file di un altro Mind |
| `POST /admin/disks/{id}/eject` | lo scollega: poi si può staccare |
| `POST /admin/disks/backup/run` | fa adesso la copia di sicurezza |
| `DELETE /admin/disks/backup` | smette di usare il disco delle copie |
| `DELETE /admin/disks/previous` | elimina i file rimasti dopo uno spostamento |
| `POST /admin/disks/job/stop` · `POST /admin/disks/job/retry` · `DELETE /admin/disks/job` | ferma il lavoro in corso · riprende quello finito male · chiude l'avviso |
| `POST /admin/disks/import` · `DELETE /admin/disks/import` | copia in Mind i file di un disco · la ferma, o ne chiude l'avviso |

Le rotte che cambiano qualcosa rispondono 200 con ciò che darebbe `GET /admin/disks` in quel momento. Aprire un disco lento può richiedere minuti.

**Password.** Una pagina lasciata aperta non deve bastare per cancellare un disco, né per portarsi via i file di tutti. Serve `password`, quella di chi chiede, per cancellare (`erase: true`),
scegliere o lasciare il disco delle copie, togliere dalla copia ciò che in Mind non c'è più (`accept_removed: true`), passare ai file di un altro Mind, eliminare i file di prima. Se manca 422
`validation` con `fields.password`, se è sbagliata 401 `invalid_credentials`, dopo troppi errori 429 `rate_limited`.

**Rifiuti.** 409 `disk_refused`: con i dischi come sono adesso non si può, e `details` è il `Reason` che dice perché (12.5). 503 `not_ready`: l'aiutante non risponde, e `details.reason` è uno dei
valori di `reason` qui sotto. Per passare a un altro disco il server si spegne e si riaccende da solo: intanto la connessione è rifiutata.

### 12.1 Che cosa c'è

```ts
type Disks = Common & {
  available: true;
  disks: Disk[];
  archive: string | null;        // l'id di quello con i file di Mind; null se non si capisce qual è
  // Quello delle copie, che ci sia o no: `disk` è il suo id, null se non è collegato. `elsewhere`: allora non è un disco di questo computer, per esempio sta sulla
  // rete, e se ne sa solo la cartella. `managed`: lo collega Mind, e non una riga scritta a mano in /etc/fstab
  backup: (Known & { disk: string | null; elsewhere: boolean; folder: string; last_seen_at: number | null; managed: boolean }) | null;
  // I file rimasti dov'erano prima di uno spostamento. `can`: si possono eliminare
  previous: (Known & { disk: string | null; bytes: number; moved_at: number; can: Verdict }) | null;
  job: Job | null;               // 12.3
  import: Import | null;         // 12.4
  looking: boolean;              // sta ancora guardando che cosa contiene qualche disco
  change: number;                // diverso quando cambiano i dischi, o il passo di un lavoro. Non con `import` e `copy`
};
type NoDisks = Common & {
  available: false;
  reason: "docker"               // in un contenitore i dischi del computer non si vedono
        | "system"               // non è un Linux con systemd
        | "off"                  // l'aiutante non c'è, o è spento
        | "broken";              // c'è, e non risponde come dovrebbe
};
type Common = {
  held: { files: number; bytes: number; others: number };       // quanto c'è in Mind, cestino compreso; `others`: appuntamenti, playlist e spese
  read_only: boolean;                                           // il disco con i file di Mind ha dato un errore, e il sistema lascia solo leggere
  error_at: number | null;                                      // quando quel disco ha dato l'ultimo errore, se è successo da meno di 30 giorni
  copy: Copy | null;                                            // l'ultima copia di sicurezza, 12.2
  last_backup_at: number | null; nightly_backup: boolean;       // come in /admin/stats
};

type Known = {
  title: string;                 // come chiamarlo: "Vacanze", "SanDisk Ultra"; due uguali si distinguono dalla fine del numero di serie
  about: string;                 // che cos'è: "Disco USB da 1 TB"
  name: string | null; kind: "disk" | "stick" | "card" | "memory" | "internal"; size: number;
};
type Disk = Known & {
  id: string;                    // cambia ogni volta che lo si ricollega, come gli id delle parti: una richiesta vecchia non può toccare il disco sbagliato
  key: string;                   // resta uguale: serve a riconoscerlo
  serial: string | null;         // le ultime cifre
  uses: ("system" | "archive" | "backup" | "previous" | "job" | "other")[];    // a che cosa serve adesso; vuoto: Mind non lo usa
  parts: { id: string; key: string | null; label: string | null; format: string | null; size: number; used: number | null; free: number | null; readable: boolean }[];    // `key`: come per il disco
  contents: Contents | null;     // null: non l'ha ancora guardato, oppure serve già a qualcosa e non lo guarda
  mark: string;                  // riassume ciò che si vede qui: chi conferma lo rimanda, e se intanto è cambiato non si fa nulla
  can: { look: Verdict; eject: Verdict; erase: Verdict; adopt: Verdict; archive: Choice; backup: Choice };
};
type Contents = {
  state: "files" | "empty" | "blank" | "unreadable";            // `blank`: non c'è mai stato scritto nulla
  why: "encrypted" | "mac" | "volume" | "program" | "format" | "broken" | "unknown" | null;    // perché non si legge
  used: number | null; names: string[]; more: number;           // le prime cose che contiene, e quante altre ce ne sono
  hidden: boolean;                                              // c'è anche una parte che non si legge
  system: "windows" | "linux" | "raspberry" | "mac" | null;     // forse è il disco di un computer
  mind: { what: "archive" | "copy" | "previous" | "arriving"; part: string; path: string[]; server_id: string; server_name: string;
          ours: boolean; files: number | null; at: number | null; is_newer: boolean } | null;  // dati di Mind trovati lì; `ours`: di questo
};

type Reason = { code: string } & object;                        // un codice di 12.5, e i suoi numeri
type Verdict = { ok: true } | ({ ok: false } & Reason);         // si può, o perché no
type Choice = { ok: true; erase: boolean; room: number }        // `erase`: prima va cancellato; `room`: quanto spazio ci sarebbe per Mind
            | ({ ok: false } & Reason);
```

`GET /admin/disks/pulse` → `{available: true, job, import, copy, looking, change}`, oppure `{available: false, reason, copy}`. Costa poco: si chiede ogni 2 secondi finché c'è un lavoro, una
copia o un'importazione in corso, o `looking`. Quando una di queste cose finisce, o `change` non è più quello che si ha, si rilegge tutto. Il resto del tempo basta il segnale dal vivo `disks` (§9).

`GET /admin/disks/files?part=<id>&path=DCIM&path=100APPLE&from=0` → la cartella `DCIM/100APPLE` di quella parte, prima le cartelle e poi i file, in ordine alfabetico:

```ts
type DiskFolder = {
  entries: { name: string; kind: "folder" | "file"; size: number; modified_at: number }[];     // al massimo 1000
  next: number | null;           // il `from` della pagina dopo
  skipped: number;               // quanti nomi non si riescono a leggere, in tutta la cartella
  hidden: number;                // quante cose nascoste ci sono, che non si elencano: il loro nome comincia con un punto
  mind: boolean;                 // ci sono anche dati di Mind: da qui non si aprono, dentro ci sono i file privati di tutti
};
```

- Senza `path` è la cartella principale. Mancano i file nascosti, i collegamenti, e ciò che i sistemi mettono da soli in ogni disco.
- `name` è scritto com'è sul disco e va rimandato identico: se cambia la forma di un accento la cartella non si trova più.
- Un disco FAT32 non dice di quale fuso sono le sue date: valgono in quello di chi chiede (`Time-Zone`, §1), come quando lo si collega al proprio computer.
- Di un disco che serve già a Mind o al sistema non si guarda nulla: 409 `gone`, come per una cartella che non c'è.

### 12.2 Che cosa se ne può fare

- `POST /admin/disks/{id}/use` `{as, mark, erase, lose_mind_data?, password?}`. `mark` è quello che il disco aveva quando si è chiesta conferma. Il lavoro comincia, e si segue in `job`.
  - `as: "archive"`: sposta lì i file di Mind. Li copia a server acceso e li rilegge; poi il server si spegne per il tempo di copiare le ultime novità, e riparte dal disco nuovo. Quelli di
    prima restano dov'erano (`previous`).
  - `as: "backup"`: ci fa la copia di sicurezza, subito e poi ogni notte.
  - `as: "adopt"`: passa ai file di un altro Mind che stanno già lì (`contents.mind`), per esempio dopo aver rifatto la scheda SD. Solo se in questo non c'è ancora nulla: né file, né
    appuntamenti, né playlist, né spese. `erase` è `false`.
  - `erase: true`: prima cancella tutto. Serve se lo dice `can.archive` o `can.backup`, e si può chiedere se `can.erase` lo permette. Se ci sono dati di Mind vuole anche `lose_mind_data: true`.
- `POST /admin/disks/{id}/eject`: quando risponde, il disco si può staccare. Vale anche per quello delle copie: appena lo si riattacca si usa di nuovo.
- `POST /admin/disks/backup/run` `{accept_removed?, password?}`: si segue in `copy`, non in `job`. Se in Mind manca più di metà di ciò che la copia contiene finisce con `many_removed`; con
  `accept_removed: true` va avanti lo stesso, e quei file spariscono anche da lì: per questo vuole la password.
- `DELETE /admin/disks/backup` `{password}`: le copie già fatte restano sul disco.
- `DELETE /admin/disks/previous` `{password, forget?}`. Con `forget: true` se ne dimentica soltanto, e quei file restano dove sono: per quando il loro disco non c'è più, o per spostare di nuovo i
  file senza eliminare quelli di prima. Se lo spostamento ne aveva lasciato indietro qualcuno che non si leggeva, `can` è `unreadable_files` e non si eliminano: forse da lì si recupera ancora.

```ts
type Copy = {
  state: "running" | "done" | "failed";
  step: "copy" | "check";        // la prima copia su un disco nuovo alla fine si rilegge tutta, e i numeri ricominciano da zero
  started_at: number; at: number;
  files: number; of_files: number; bytes: number; of_bytes: number;            // mentre copia, di quelli che mancavano; alla fine, tutto ciò che la copia contiene
  code: string | null;           // perché è finita male, con accanto i suoi numeri: many_removed (removed, of), unplugged, no_space (needed, room), read_only,
                                 // disk_errors, taken (in quella cartella c'è altro, o la copia di un altro Mind), failed; o unreadable_files (count, names): la
                                 // copia c'è, ma di quei file il contenuto non si legge più nemmeno in Mind
};
```

### 12.3 I lavori

```ts
type Job = {
  id: string; kind: "archive" | "adopt" | "backup" | "cleanup" | "discard";    // `discard`: toglie ciò che uno spostamento non riuscito aveva già copiato
  disk: Known & { id: string | null };                                         // com'era quando si è cominciato
  state: "running" | "switching" | "done" | "failed" | "stopped";              // `switching`: il server sta per spegnersi, o è spento
  step: "wait" | "erase" | "connect" | "copy" | "check" | "switch" | "clean";
  reason: Reason | null;         // perché è finito male
  done: number; total: number;   // in byte
  left: number | null;           // in secondi, a occhio
  started_at: number; at: number;
  resumed: boolean;              // è ripartito dopo che era mancata la corrente
  can_stop: boolean; can_retry: boolean;
};
```

Uno alla volta. Li fa un programma a parte, che va avanti a server spento e riprende da solo se manca la corrente. Quando è finito resta in `job` finché qualcuno non chiude l'avviso. Se è finito
male lasciando qualcosa a metà, va prima ripreso o lasciato perdere: fino ad allora a chi ne vuole cominciare un altro si risponde `busy`.

- `POST /admin/disks/job/stop`, se `can_stop`: i file di Mind restano dov'erano.
- `POST /admin/disks/job/retry` `{accept_losses?}`, se `can_retry`: continua da dov'era arrivato. Dopo `unreadable_files`, con `accept_losses: true` va avanti senza quei contenuti; se
  intanto sono diventati di più, si ferma e lo chiede di nuovo. Un `adopt` non si riprende se in questo Mind è arrivato qualcosa (`not_empty`): resterebbe indietro.
- `DELETE /admin/disks/job`: chiude l'avviso. Dopo uno spostamento finito male, prima toglie dal disco ciò che aveva già copiato. Se invece i file erano già passati al disco nuovo, e quello è
  tornato, il lavoro finisce: diventa `done`, e l'avviso si chiude la volta dopo.

### 12.4 Copiare in Mind i file di un disco

`POST /admin/disks/import` `{part, path: string[], names: string[] | null, class_ids: string[], subclass_ids?: string[]}`. `path` è una cartella del disco, `names` quali sue voci (al massimo 10.000): file, o cartelle con
tutto ciò che contengono. `null` vuol dire tutte. Sul disco non cambia nulla.

```ts
type Import = {
  id: string; user_id: string;                   // di chi sono i file: la cartella dove finiscono la apre solo lui
  disk: { id: string; title: string; about: string };
  state: "counting" | "running" | "done" | "stopped" | "failed";
  found: { files: number; bytes: number };       // quanti file si sono scelti, e quanti byte ci sono da copiare: crescono mentre li conta
  done: { files: number; bytes: number };        // già copiati; nei byte c'è anche il file a metà
  skipped: { already: number;                    // copiati un'altra volta, e in Mind ci sono ancora
             trashed: number;                    // copiati un'altra volta, e adesso nel cestino: restano lì
             unreadable: number };               // non si leggono, continuano a cambiare, o sono spariti dopo il conteggio
  current: string | null;                        // il file che sta copiando: "DCIM/100APPLE/IMG_0001.HEIC"
  left: number | null;                           // in secondi; null finché non si è visto quanto va veloce
  error: Reason | null;                          // con `failed`
  started_at: number; finished_at: number | null;
  folder: { id: string; name: string } | null;   // dove finiscono; null se non è ancora nata, o se l'hanno eliminata
};
```

- Prima li conta, poi guarda se ci stanno (nello spazio che resta, e in quello concesso a chi li importa), poi li copia uno alla volta. A che punto è: `done.files` più i tre di `skipped`, su
  `found.files`.
- Sono di chi li importa, e finiscono in una sua cartella con il nome del disco, con dentro le stesse cartelle, tranne quelle vuote: se c'è già si usa quella. I nomi si ripuliscono come sempre
  (5.2), ciò che sul disco sta più in fondo di 40 cartelle resta nell'ultima possibile, e la data è quella che il file ha sul disco.
- `class_ids`, con `subclass_ids`, vale per tutti, con le regole di un caricamento (5.4): quando le classi sono obbligatorie un elenco vuoto è 422 `class_required`, e la prima dà il modello del nome. Le
  `default_class_ids` delle cartelle qui non contano.
- **Rifarla non fa doppioni**, nemmeno dopo mesi o dopo aver riattaccato il disco: un file si riconosce dal disco, dal posto, dalla dimensione e dalla data. Quindi, se si ferma a metà, si rifà e
  continua da lì. Un file cambiato sul disco entra come file nuovo, e quello di prima resta; uno eliminato per sempre entra di nuovo. Ognuno ha i suoi: due persone che importano lo stesso disco
  ne hanno una copia ciascuna.
- Va avanti anche a pagina chiusa, e la vede chiunque amministri. Si ferma (`stopped`) se chi l'ha chiesta non amministra più, e quando il server si spegne: allora si perde anche l'avviso, ma non i
  file già entrati.
- `failed` ha in `error`: `unplugged`, se il disco si è staccato o non legge più nulla; `no_space` o `quota`, con `needed` (quanto manca da copiare) e `room` (quanto posto c'è); `failed` per il
  resto, con in `message`, se c'è, la regola che ha detto di no: per esempio una classe eliminata a metà. Un file che non si legge invece non ferma gli altri.
- `DELETE /admin/disks/import` la ferma: i file già entrati restano, quello a metà no. Quando è finita, chiude l'avviso.
- Una alla volta. Intanto quel disco si può solo guardare (`busy` con `by: "import"`, anche in `can`), e i file di Mind non cambiano disco: `archive` e `adopt` sono `busy` su tutti. Al contrario, mentre
  un lavoro `archive` o `adopt` va avanti una copia non comincia (`busy` con `by: "job"`): alla fine il server si spegne, e la fermerebbe a metà. Da un disco che serve già a qualcosa non si copia:
  il rifiuto è quello di `can.look`.
- Nel registro scrive una riga sola, `disk.import`, quando finisce e se è entrato qualcosa. Il segnale `disks` parte quando comincia e quando finisce.

### 12.5 Perché no

I `code` di un `Reason`, con ciò che portano con sé:

| code | Quando |
|---|---|
| `system` `archive_here` `backup_here` `used` | il disco serve già: ci stanno il sistema, i file di Mind, la copia di sicurezza, o lo usa quel computer per altro |
| `previous` | ci sono ancora i file rimasti da uno spostamento: si eliminano, o si toglie il loro avviso (`forget`), e poi si può |
| `read_only` | è protetto da scrittura. Per un `cleanup`: da quello di prima non si riesce a togliere nulla, perché ormai si può solo leggere |
| `too_small` | non basta: `needed`, `room` |
| `format` | in quel formato (`format`) da qui non si può usare |
| `nothing` | non c'è niente da aprire, o non c'è l'archivio che si voleva |
| `folder` `newer` `not_empty` | non si passa a quell'archivio: la sua cartella ha un nome che da qui non si può usare, viene da una versione più nuova, o questo Mind ha già dei file, degli appuntamenti, delle playlist o delle spese |
| `unseen` | non ha ancora finito di guardare che cosa contiene |
| `replug` | contiene qualcosa, ed è collegato da più di un quarto d'ora: prima di cancellarlo va staccato e riattaccato, così è sicuro quale sia |
| `internal` | sta dentro il computer: da qui non si stacca, e se contiene qualcosa non si cancella |
| `twin` `unknown_system` | non si cancella nulla: ce n'è un altro che non si distingue da questo (una copia esatta non si può nemmeno usare com'è); non si capisce su quale disco sta il sistema |
| `missing_program` | sul computer manca `program`: lo installa il pacchetto `package` |
| `old_linux` | non si cancella nulla: prima della versione 5.15 Linux non numera i dischi, e non si può essere certi che quello sia ancora il disco scelto |
| `mind_data` | contiene dati di Mind, e manca `lose_mind_data: true` |
| `busy` | si aspetta che finisca `by`: `job`, `copy`, `update` (Mind si sta aggiornando), `import` |
| `changed` | il disco non c'è più, o non è più com'era; o il computer si è riacceso prima di cominciare a cancellarlo. Si rilegge l'elenco |
| `desktop` `in_use` | è aperto nel desktop di quel computer; lo sta usando un altro programma |
| `gone` | non c'è ciò che si chiede: quella cartella, un lavoro da fermare o da riprendere, un disco delle copie, i file di prima |
| `unreadable` | il disco dà errore mentre si legge; in `can.adopt`, di quell'archivio non si riesce a leggere di chi è |
| `dirty` | Windows non l'ha chiuso bene: non ci si può scrivere |
| `unplugged` | si è scollegato; `from: true` se è quello da cui si copiava. Per un `cleanup` è uno dei due |
| `no_space` | si è riempito: `needed` e `room`, quando si sanno |
| `disk_errors` `fake` | dà errori, o non conserva ciò che riceve (`from: true` se è quello da cui si copiava). Per un `cleanup` è uno dei due, e i file di prima restano finché quello nuovo non torna a scrivere; dichiara più spazio (`claimed`) di quanto ne ha (`real`, 0 se perde tutto ciò che riceve) |
| `damaged` | il controllo del disco ha trovato un danno che da solo non sa riparare: com'è non si può collegare, si può solo cancellare |
| `erase_interrupted` | è rimasto cancellato a metà: si sceglie di nuovo |
| `unreadable_files` | dal disco di prima non si leggono più dei contenuti: quanti (`count`), e i primi (`names`). Per un `cleanup`: mancano in quello nuovo, e allora i file di prima non si toccano |
| `not_starting` | con i file nuovi il server non parte |
| `quota` | solo in `import.error`: `needed`, `room` |
| `failed` | tutto il resto: il motivo è nel registro del computer |

## 13. Spese (dalla 1.2)

Le spese fatte e gli abbonamenti che si rinnovano da soli. Un server di prima non ha `expense_classes` in `/bootstrap`: lì i client non mostrano niente.

```ts
type Repeat = { unit: "week" | "month" | "year"; every: number };      // 1–60: {unit: "month", every: 3} = ogni tre mesi
type ExpenseCore = {
  title: string; class_id: string;     // una classe dell'area expenses
  amount: number;                      // in centesimi, da 1 a 100.000.000.000. Di un abbonamento è il prezzo di adesso
  currency: "CHF"|"EUR"|"USD"|"GBP"|"SEK"|"NOK"|"DKK"|"PLN"|"CZK"|"RON"|"CAD"|"AUD";
  date: string;                        // quando si è speso, o la prima volta che si paga l'abbonamento
  notes: string;
  repeat: Repeat | null;               // null = una spesa fatta una volta sola
  ends_on: string | null;              // l'ultimo giorno in cui può ancora rinnovarsi, compreso; solo con repeat
  reminder: number | null;             // quanti giorni prima (0–60) avvisare CHI CHIEDE: ognuno ha il suo, e gli altri non lo vedono
  people: string[];                    // gli id di chi ha contribuito, al massimo 50; vuoto = non indicato
};
type Expense = ExpenseCore & {
  id: string; owner_id: string; rev: number; created_at: number; updated_at: number; can: { edit: boolean; delete: boolean };
  past_prices: { until: string; amount: number }[];   // i prezzi di prima, dal più vecchio: valgono per i rinnovi che vengono prima di until
  next_on: string | null;              // la prossima volta che si paga, da oggi compreso; null se non ce n'è più una
  charges: { date: string; amount: number }[];        // che cosa si è pagato, o si pagherà, nel periodo chiesto
  former_people: number;               // quante altre persone avevano contribuito e non hanno più un account
};
```

**Permessi.** Come per gli eventi, senza `busy`: si vede una spesa se si ha `view` sulla classe e la classe è `shared`, oppure la spesa è propria. Quelle `personal` degli altri non le vede
nemmeno chi amministra. Per cambiare classe servono `edit` e `delete` su quella vecchia e `add` su quella nuova; in una `personal` può metterla solo il proprietario.

- `GET /expenses?from=YYYY-MM-DD&to=YYYY-MM-DD` → `{items: Expense[]}`: le spese fatte in quei giorni e **tutti** gli abbonamenti, anche conclusi; dalla più recente. Al massimo 1100 giorni e
  20.000 spese (oltre, 422 su `to`)
- `GET /expenses?query=` → `{items: Expense[]}`: di qualunque data, con tutte le parole cercate nel titolo o nelle note; al massimo 200. `charges` contiene solo la prima data
- `GET /expenses/{id}` → `Expense`. `charges` è tutto ciò che si è pagato finora
- `POST /expenses` `ExpenseCore` → 201 `Expense` (serve `add` sulla classe). `notes`, `repeat`, `ends_on`, `reminder` e `people` possono mancare
- `PATCH /expenses/{id}` `{…campi da cambiare, amount_from?, rev?}` → `Expense`. Con `rev` diverso da quello attuale 409 `conflict` e `details.current_rev`
- `PUT /expenses/{id}/reminder` `{days: number | null}` → `Expense`. Basta vedere la spesa
- `DELETE /expenses/{id}` → 204
- `POST /expenses/{id}/restore` → `Expense` (entro 30 giorni; può farlo chi poteva eliminarla)

**Quando si paga.** I rinnovi si contano sempre dalla prima data: un abbonamento cominciato il 31 si paga l'ultimo giorno dei mesi più corti e poi torna al 31; il 29 febbraio, negli anni normali,
diventa il 28. "Oggi" è il giorno di chi chiede (`Time-Zone`).

**Un prezzo nuovo.** `amount` con `amount_from` vale da quel giorno: i rinnovi di prima restano al prezzo che avevano, e un aumento non cambia i conti dei mesi passati. Con `amount_from` uguale
alla prima data il prezzo nuovo vale da sempre. Senza `amount_from` si corregge il prezzo di adesso, che vale dall'ultimo cambio. Senza più `repeat` spariscono `ends_on` e i prezzi di prima.

**Chi ha contribuito.** Persone del server, scelte da chi può modificare la spesa; aggiungerne una sospesa è un 422 su `people`. Contribuire non dà il permesso di vedere: quello resta della
classe. I client dividono ogni importo in parti uguali tra `people.length + former_people` persone; i centesimi che avanzano vanno ai primi di `people`, che arriva sempre nello stesso ordine.
Chi elimina l'account esce da `people` ed entra in `former_people`: così la sua parte non passa agli altri.

**Avvisi.** Sono notifiche locali, come i promemoria del calendario: l'app legge le spese dei prossimi giorni e programma un avviso alle 9 del mattino, `reminder` giorni prima di ogni data in
`charges`. Vale anche per una spesa sola che deve ancora arrivare.

Ogni valuta fa conto a sé: il server non converte e non somma.

## 14. Avvisi e notifiche (dalla 1.5)

Due cose finiscono nello stesso elenco di una persona, e sul suo iPhone come notifica: gli **avvisi**, scritti da chi amministra a tutti o a chi sceglie, e le **notizie dei
caricamenti**, per chi le ha chieste. Un server più vecchio non ha `me.notifications` in `/bootstrap`: l'app allora non mostra né gli uni né le altre.

```ts
type Notice = { id: string; kind: "notice" | "upload"; sender_id: string | null;   // null: chi l'ha scritto non ha più un account
                title: string; body: string;    // pronti da mostrare: "Avviso da Anna" e il testo; "Anna ha caricato 12 file" e "a.pdf, b.pdf, c.pdf e altri 9"
                urgent: boolean; created_at: number; read_at: number | null;
                file_id: string | null };       // solo se la notizia è di un file solo, e lo si vede ancora
type SentNotice = { id: string; sender_id: string | null; text: string; urgent: boolean; to_all: boolean; created_at: number;
                    recipients: { user_id: string; read_at: number | null }[] };
```

### 14.1 Per tutti

- `GET /notices` → `{items: Notice[]}`: i propri, dal più nuovo, al massimo 100
- `POST /notices/read` `{ids}` → 204. Conta solo la prima volta; gli id di altri si ignorano
- `PUT /me/notifications` `{uploads}` → `{uploads, push}`. `uploads`: vuole sapere quando qualcuno carica un file. All'inizio è `false`
- `PUT /me/push` `{token, topic, team, sandbox}` → `{uploads, push}`: l'indirizzo che Apple ha dato all'app su questo dispositivo (`token`, esadecimale), il suo bundle id, il team che
  l'ha firmata, e se è installata da Xcode. L'app lo ripete a ogni avvio. Vale finché dura la sessione; lo stesso indirizzo in un'altra sessione passa a quella
- `DELETE /me/push` → 204

**Le notizie dei caricamenti** parlano solo di file nuovi che chi le riceve trova nel proprio archivio: mai dei file privati di altri, delle nuove versioni, di ciò che viene copiato da un
disco, e mai a chi ha caricato. Si aspettano 8 secondi senza altri file, e finché ne stanno arrivando (al massimo 5 minuti): di molti insieme se ne dice una volta sola.

### 14.2 Per chi amministra

- `GET /admin/notices` → `{items: SentNotice[]}`: gli avvisi di chiunque amministri, dal più nuovo
- `POST /admin/notices` `{text, urgent?, user_ids}` → 201 `SentNotice`. `text` fino a 500 caratteri, gli a capo restano. `user_ids: null` = a tutte le persone attive, chi scrive compreso;
  il campo è obbligatorio, così dimenticarlo non scrive a tutti. Una persona che non c'è, o è disattivata → 422
- `DELETE /admin/notices/{id}` → 204: sparisce dagli elenchi di tutti

Gli avvisi restano 90 giorni, le notizie dei caricamenti 30.

### 14.3 Il servizio di notifica di Apple

A un'app chiusa può scrivere solo Apple (APNs), e per chiederglielo serve la chiave di chi pubblica l'app. Senza chiave non parte nulla verso Apple: `push` è `false`, e l'app fa da sé, con
notifiche locali, quando si collega (canale dal vivo o aggiornamento in secondo piano). Quando `push` è `true` non ne crea. `push` vale per la sessione che lo chiede: c'è la chiave, il
dispositivo si è fatto conoscere, e l'ultima risposta di Apple non è un rifiuto della chiave. Se cambia arriva il segnale `me`.

- `GET /admin/push` → `{state, key_id, devices, reason}`. `state`: `off` (nessuna chiave), `waiting` (nessun iPhone si è ancora fatto conoscere), `ready`, `refused` (Apple non accetta la
  chiave: `reason` è la sua parola, per esempio `InvalidProviderToken`), `unreachable` (Apple non risponde). Se non lo sa ancora il server lo chiede ad Apple, con un indirizzo che non è di nessuno
- `PUT /admin/push` `{key_id, key}` → come sopra. `key` è il testo del file `.p8`: resta nel database del server e nelle sue copie, e nessuna rotta lo restituisce
- `DELETE /admin/push` → 204

La notifica ha titolo e testo della `Notice` (i nomi lunghi accorciati), `apns-collapse-id` uguale al suo `id`, `interruption-level` `time-sensitive` se è urgente e `active` altrimenti,
e `link`: `nass://file/{id}` per la notizia di un file solo, `nass://notice/{id}` per il resto. Se Apple non risponde si riprova dopo 5 e 30 secondi, 2, 10 e 30 minuti. Un indirizzo che Apple
dice non valere più si dimentica.
