# Ricorrenze: algoritmo e casi di prova

Completa la sezione 6 di [API.md](API.md). Vale allo stesso modo per il server (`calendar/recurrence.ts`) e per la dimostrazione dell'app (NassDemo): stesse regole, stessi casi.

**Verifica.** Un prototipo che usa solo `Intl` è stato confrontato con un oracolo scritto a parte con `Temporal` (Node 26): 6,5 milioni di conversioni su 420 fusi e 23.235 cambi d'ora
(1973–2050), 56.000 serie casuali (1,9 milioni di date), 108.000 modifiche concatenate, 21.600 "prossima data". Nessuna differenza. Una seconda realizzazione, ricavata da questo testo e
non dal prototipo, dà le stesse risposte su altre 255.000 richieste casuali. I casi della sezione 14 coincidono anche con date calcolate a mano.

## 1. Cosa si salva

| campo | contenuto |
|---|---|
| `start_at`, `end_at` | istanti della **prima data** (per i singoli, dell'evento) |
| `start_local`, `end_local` | solo serie con orario: ora **nominale** della prima data, `"2026-03-29T02:30"`. È la fonte da cui si calcolano tutte le altre. L'istante non basta: se la prima data cade nel salto dell'ora direbbe 3:30 e tutta la serie resterebbe alle 3:30 (I11, B09) |
| `start_date`, `end_date` | eventi di tutto il giorno, estremi compresi |
| `recurrence` | JSON normalizzato: `weekdays`, `month_mode`, `month_day` sempre espliciti quando servono, `null` quando non c'entrano (4.5) |
| `span_start`, `span_end` | ms; estremi di tutte le date, **eccezioni spostate comprese** (6.1) |
| `event_exceptions.occurrence` | la chiave (4.4) |
| `event_exceptions.cancelled`, `.patch` | data eliminata (`patch` null), oppure solo i campi diversi dalla serie: `title`, `location`, `notes`, `reminders`, `time` = `{all_day, start, end, start_date, end_date, tz}` sempre intero |

Sempre vero, dopo ogni scrittura: la prima data rispetta la regola ed è `start`; ogni eccezione ha una chiave che esiste nella serie; resta almeno una data non eliminata; `patch` non è mai vuoto.

## 2. Date e orologio

- **Giorno** = numero intero di giorni dal 1970-01-01: `Date.UTC(a, m-1, g) / 86400000`. Mai sommare 24 ore a un istante per cambiare giorno.
- **Giorno della settimana** = `(giorno + 3) mod 7`, 0 = lunedì. `lunedì(g) = g - settimana(g)`. La settimana comincia di lunedì **sempre**, qualunque sia l'impostazione del telefono.
- **Mese** = `anno*12 + (mese-1)`, così sommare mesi è una somma.
- **Orologio** (`muro`) = ora scritta sul muro trattata come se fosse UTC. Da qui in poi `muro`, `minuto` e `durata` sono in **minuti** (`muro = giorno*1440 + minuto`);
  `istante` e `orologio` lavorano in ms, quindi si moltiplica per 60000 prima e si divide dopo.
- Date ammesse: dal 1900 al 2200. `start` ed `end` si troncano al minuto (`DatePicker` manda anche i secondi, E01).

## 3. Fusi orari con il solo `Intl`

```ts
scarto(tz, t)               // ms da aggiungere a UTC all'istante t: formatToParts(t) -> Date.UTC(parti) - t
orologio(tz, t) = t + scarto(tz, t)

istante(tz, muro) {
  const prima = scarto(tz, muro - 24h), t = muro - prima
  if (scarto(tz, t) === prima) return t          // normale; ora doppia: la PRIMA
  const dopo = scarto(tz, muro + 24h), u = muro - dopo
  if (scarto(tz, u) === dopo) return u           // subito dopo un cambio
  return t                                       // ora inesistente: AVANTI di quanto dura il salto (02:30 -> 03:30)
}
```

- È lo stesso risultato di `Temporal` "compatible" e di `Calendar.date(from:)` in Swift (provato: 02:30 del 29-03-2026 → 01:30Z, 02:30 del 25-10-2026 → 00:30Z).
- Formattatore: `en-US`, `calendar: "gregory"`, `numberingSystem: "latn"`, `hourCycle: "h23"`, uno per fuso, riusato. Fuso sconosciuto → `RangeError` → 422.
- Memoria: per ogni fuso lo scarto all'inizio di ogni giorno UTC. Se inizio e fine del giorno coincidono vale per tutto il giorno, altrimenti si chiede a `Intl`. È esatto: tra il 1973 e il 2050 due cambi
  non distano mai meno di 167 ore. Costi misurati su M1: creare un `DateTimeFormat` 70 µs, `formatToParts` 4 µs, dalla memoria 0,07 µs. Mettere un tetto alla memoria (20.000 giorni per fuso).
- `inizioGiorno(tz, g) = istante(tz, g*24h)`: dove la mezzanotte non esiste il giorno comincia all'1:00 (A08).

## 4. La regola

### 4.1 Forma

`S` = giorno della prima data; `minuto`; `durata` = minuti di orologio tra inizio e fine (`end_local - start_local`), oppure giorni oltre il primo per tutto il giorno;
`i` = `interval`; `until` (giorno, compreso) o `count` o nessuno dei due.

Ogni periodo previsto ha **una e una sola** data per ogni giorno scelto: nessun mese salta, quindi la data numero `k` si calcola senza cicli.

```ts
data(k):                                                           // k = 0 è S
  daily    S + k*i
  weekly   w = giorni scelti in ordine (0 = lunedì), m = quanti sono, j = k + (quanti w vengono prima del giorno di S)
           lunedì(S) + 7*i*floor(j/m) + w[j mod m]
  monthly  nelMese(mese(S) + k*i)
  yearly   nelMese(mese(S) + k*12*i)

nelMese(M):
  day           min(month_day, giorni di M)
  nth_weekday   primo giorno di quel tipo in M + 7*(n-1), n = 1…4
  last_weekday  ultimo giorno di quel tipo in M
```

`n` e giorno della settimana di `nth_weekday`/`last_weekday` si ricavano da `S`, che li rispetta sempre. **Il quinto vale "ultimo"**: `nth_weekday` su una data dal 29 in poi si salva
come `last_weekday` (D06).

### 4.2 Da una data al suo numero

```ts
primoDa(g):                                                        // il più piccolo k >= 0 con data(k) >= g
  g <= S   0
  daily    ceil((g - S) / i)
  weekly   s = floor((g - lunedì(S)) / 7)
           dentro = s mod i ≠ 0 ? m : (quanti w vengono prima del giorno di g)
           max(0, floor(s/i)*m + dentro - (quanti w vengono prima del giorno di S))
  mesi     k = max(0, floor((mese(g) - mese(S)) / passo));  data(k) >= g ? k : k+1

quante    = count ?? (until ? primoDa(until + 1) : infinito)       // le date eliminate o spostate contano
numero(g) = k = primoDa(g);  k < quante && data(k) === g ? k : -1
```

### 4.3 L'inizio si allinea

In creazione e quando cambia la regola: `S` = primo giorno ≥ di quello chiesto che rispetta la regola (settimanale: primo giorno scelto; mensile: `nelMese` di quel mese, altrimenti del
successivo; annuale: idem, nel mese della data). `start` nella risposta è quello allineato (C02, D03, D07). Se dopo l'allineamento `quante < 1` → 422 (C07).

### 4.4 La chiave

`YYYY-MM-DD`, più `THH:MM` se la serie ha un orario: giorno e ora **nominali**, nel fuso dell'evento. Quindi:

- il 29 marzo una serie delle 2:30 ha chiave `2026-03-29T02:30` anche se si vede alle 3:30 (B02);
- non cambia se la data viene spostata (F02) o diventa di tutto il giorno (F09);
- cambia quando `all`/`following` cambiano ora, giorni, fuso o tipo della serie (7.5);
- per riconoscerla: stessa forma della serie, stessa ora nominale, `numero(giorno) >= 0`; altrimenti 404.
- Non dice dove disegnare la data: chi guarda da un altro fuso la vede in un altro giorno (A04).

### 4.5 `recurrence` nelle richieste

Si manda sempre **intera**; un campo assente vale `null`, uno che non c'entra con `freq` si ignora. Significato di `null`, dove `x` è la data guardata com'è dopo la modifica (in creazione: l'inizio):

| campo | `null` vuol dire |
|---|---|
| `weekdays` (settimanale) | come adesso se era già settimanale (H24), altrimenti il giorno di `x`. Un elenco vuoto vale `null` |
| `month_mode` (mensile, annuale) | `day` |
| `month_day` (`month_mode: day`) | come adesso se `freq` e `month_mode` non cambiano (H24), altrimenti il giorno del mese di `x` |
| `until` e `count` | senza fine |

`nth_weekday` ha sempre il numero (primo… quarto) e il giorno della settimana di `x`; `last_weekday` il giorno della settimana di `x`; l'annuale il mese di `x`.

## 5. L'orario di una data

```ts
orario(k):
  tutto il giorno   start_date = data(k), end_date = data(k) + durata
  con orario        muro  = data(k)*1440 + minuto
                    start = istante(tz, muro)
                    end   = istante(tz, muro + durata)              // fine di OROLOGIO: 22:00–06:00 resta 22:00–06:00
                    if (end <= start) end = start + durata          // solo dentro un salto dell'ora (B02, B03)
```

Mai `end = start + (end_at - start_at)`: un turno 22–6 creato la notte del cambio dura 9 ore vere e da lì in poi finirebbe sempre alle 7 (B06); un fine settimana ven 18 – dom 20 a marzo finirebbe
alle 21 (B07).

## 6. Elenco

### 6.1 Prima scelta in SQL

```
A = inizioGiorno(tz, from);  B = inizioGiorno(tz, to + 1)
… WHERE deleted_at IS NULL AND span_start < :B AND span_end >= :A AND <visibile per l'utente, da access/grants.ts>
```

`span_start`/`span_end` si ricalcolano a ogni scrittura dell'evento **o di una sua eccezione**: minimo degli inizi e massimo delle fini tra prima data, ultima data (`quante - 1`) e ogni
eccezione con `time`. Tutto il giorno: `start_date*24h - 14h` e `(end_date+1)*24h + 12h` (vale in ogni fuso). Senza fine, o oltre il 2200: `9007199254740991`.
Con `start_at`/`series_end_at` una data spostata fuori dai limiti della serie sparisce dal calendario (F04, F05: provato su SQLite). Indice parziale `(span_end, span_start) WHERE deleted_at IS NULL`:
0,6 ms su 50.000 eventi con lo schema vero (al contrario, `(span_start, span_end)`, 3,9 ms). Eccezioni e invitati si leggono con **una** query ciascuno per tutti gli eventi trovati.

### 6.2 Le date

```ts
tocca(o) = o.all_day ? o.start_date <= to && o.end_date >= from     // solo date, nessun fuso
                     : o.start < B && (o.end > A || o.start >= A)   // fine esclusa; durata zero compresa

per ogni serie:
  dal = tutto il giorno ? from - durata : giorno(orologio(E.tz, A) - durata) - 1
  al  = tutto il giorno ? to            : giorno(orologio(E.tz, B))
  per k da primoDa(dal), finché k < quante e data(k) <= al:
    x = eccezioni[chiave(k)]
    se x è eliminata o ha time: salta
    se tocca(orario(k)): aggiungi (testi della serie + x.patch)
  per ogni eccezione con time (ovunque sia la sua chiave):
    se tocca(time): aggiungi
```

Ordine: istante d'inizio (tutto il giorno: `inizioGiorno(tz della domanda, start_date)`), poi prima il tutto il giorno, poi `id`, poi chiave (A06). `from > to`, più di 400 giorni o fuso sconosciuto → 422.

## 7. Modifiche

Tutto in una transazione. Dopo i permessi, `rev` diverso → 409 prima di ogni altra cosa. Per un evento che non si ripete `scope` e `occurrence` si ignorano.

### 7.1 La data guardata

```ts
se occurrence manca: con one/following → 422; con all → 422 se nel corpo c'è un campo di orario o recurrence (H25), altrimenti k = 0
k = numero dalla chiave; -1 o data eliminata → 404
nominale = orario(k)
vecchio  = eccezioni[chiave]?.time ?? nominale                      // quello che l'utente vedeva
nuovo    = vecchio con i campi ricevuti: all_day, start, end, start_date, end_date, tz   (validato, al minuto)
toccato  = nuovo ≠ vecchio                                          // un client che rimanda tutto uguale non cambia niente
```

### 7.2 `one`

- `recurrence` diversa, `class_id` diverso o `guest_ids` presente → 422 (F07).
- Testi: uguali a quelli della serie → si tolgono da `patch`, altrimenti ci finiscono. I promemoria di una data di un altro tipo (con orario
  in una serie di tutto il giorno, o viceversa) restano scritti anche se uguali: quelli che la serie avrà domani non saranno i suoi (H32). Orario toccato: uguale a `nominale` → si toglie `time`, altrimenti si salva intero.
- `patch` vuoto → la riga sparisce e `exception` torna `false` (F06). Nessun limite a dove si sposta: anche prima della data precedente (F03) o fuori dalla serie (F04, F05).

### 7.3 `following` diventa `all`

Se tutte le date prima di `k` sono eliminate (o `k = 0`): altrimenti resterebbe una serie senza date (I06, I07).

### 7.4 `all` e `following`: la serie nuova

```ts
// in minuti; un estremo non toccato resta nominale: serve quando la data guardata è slittata per l'ora legale
muroInizio = nuovo.start === nominale.start && stesso fuso ? data(k)*1440 + minuto          : orologio(nuovo.tz, nuovo.start)
muroFine   = nuovo.end   === nominale.end   && stesso fuso ? data(k)*1440 + minuto + durata : orologio(nuovo.tz, nuovo.end)
G      = toccato ? giorno(muroInizio) : data(k)                     // tutto il giorno: nuovo.start_date
minuto', durata' = da muroInizio e muroFine                         // muroFine <= muroInizio (ora doppia): durata' = minuti veri tra nuovo.start e nuovo.end
                                                                    // se non toccato: quelli della serie
all_day', tz'    = quelli di nuovo                                  // se non toccato: TUTTO come la serie, mai come l'eccezione guardata
d      = G - data(k)                                                // spostamento in giorni, dalla data NOMINALE (H15)
```

**Stessi giorni** (`recurrence` assente, oppure con la stessa `freq` e gli stessi `weekdays` / `month_mode` + `month_day`, letti come in 4.5; `interval` può cambiare):

| | regola nuova | S' con `all` | S' con `following` |
|---|---|---|---|
| `d = 0` | invariata (il 31 resta 31 anche guardando il 28 febbraio) | S | data(k) |
| giornaliera | invariata | S + d | G |
| settimanale | ogni giorno ruotato di `d` (H06) | S + d | G |
| mensile, annuale | ricavata da `G` (l'annuale prende anche il mese, H23): `day` → `month_day` = giorno di G; `nth_weekday` → ennesimo di G; `last_weekday` → resta tale solo se G è l'ultimo del suo mese, altrimenti ennesimo (H13, H14) | `nelMese(mese(G) - k*passo)`, con il passo di prima | G |

Così la data guardata sta **esattamente** dove l'ha messa l'utente. Sommare `d` a `S` nelle mensili è sbagliato: il 10 del mese (da febbraio 2027), con il 10 marzo spostato al 30,
diventerebbe il 2 marzo, 2 aprile… (H10); il secondo martedì spostato a mercoledì 12 agosto finirebbe al 19 (H12).

Settimanale con `interval` (nuovo) maggiore di 1 e più giorni: se la rotazione li porta in settimane diverse (`floor((w+d)/7)` non è uguale per tutti) → 422, la regola non lo sa scrivere (H09).

**Giorni diversi** (cambia `freq`, `weekdays`, `month_mode` o `month_day`): la regola è quella ricevuta, letta come in 4.5 ("quarto giovedì" se guardo il 24 dicembre, H26);
S' = allinea(`S + d` con `all`, `G` con `following`).

**Promemoria.** Con un orario contano dal suo inizio, senza dalla mezzanotte: tra i due tipi non si passano. Se la data guardata è di un tipo diverso dalla serie e la serie ne prende l'orario,
prende anche i suoi promemoria, salvo quelli ricevuti (H34); se invece l'orario non è `toccato`, `reminders` con dentro qualcosa → 422 (H31), vuoto li toglie a tutta la serie (H33).
Chi cambia tipo senza mandare `reminders` resta senza (H35); con `one`, una data che torna del tipo della serie riprende i suoi (H36, H37).

**Fine.** Se `until` e `count` non sono stati cambiati, **il numero di date non cambia**: `N = quante` con `all`, `quante - k` con `following`.
`count` → `N` (10 volte dalla quarta: 3 + 7, I01). `until` resta com'è; se però con gli stessi giorni e lo stesso intervallo le date non sono più `N`, diventa la data numero `N-1` (H07, H08, I08).
Se l'utente li ha cambiati valgono come scritti.

**`recurrence: null`**: resta un evento solo, la data guardata com'è sullo schermo, con i suoi testi (H18, I12).

**`following`**, oltre alla serie nuova: la vecchia riceve `until = data(k) - 1`, `count = null` e conserva eccezioni e risposte precedenti. La nuova ha lo **stesso proprietario** della vecchia
(non chi modifica), gli stessi invitati, i testi e la classe della serie più i campi ricevuti, `rev = 1`. Serve solo `edit`; `add` soltanto se cambia la classe.

**Controlli finali**: `quante' >= 1`; durata al massimo 366 giorni; almeno una data non eliminata (H27). Altrimenti 422 e non cambia niente.

### 7.5 Le eccezioni seguono la loro data

`mossa` = cambia l'ora, la durata, il fuso, il tipo o `d ≠ 0` **per la serie**. Per ogni eccezione numero `e` (con `following` solo `e >= k`):

| | |
|---|---|
| nuova chiave | giorni e intervallo invariati: data numero `e` (con `following`: `e - k`) della serie nuova. Altrimenti: quella del giorno `data(e) + d`, se è ancora nella serie; se no l'eccezione cade |
| eliminata | resta eliminata, sempre |
| testi modificati | restano. Solo per la data guardata: i campi ricevuti vincono sui suoi |
| promemoria modificati | restano se la data resta dello stesso tipo; se cambia tipo prende quelli della serie (H29, H30). Finché è di un tipo diverso dalla serie ha solo i suoi, anche nessuno (H32, H33) |
| `time` | si perde se la serie è `mossa` (tutte prendono il nuovo orario); per la data guardata, se `toccato` |

Allungare o accorciare la serie quindi non tocca le altre modifiche (H16).

### 7.6 Risposta

`events`: `one` e `all` → la serie; `following` → prima la vecchia, poi la nuova. `occurrence`: `id` e chiave della data guardata, **nuovi** se sono cambiati; `null` se quella data non esiste più
o se la richiesta non ne indicava una. Per un evento che non si ripete la chiave è `null`; se comincia a ripetersi è quella della prima data.

## 8. Eliminazione

- `one`: se è l'ultima data rimasta (`quante - eliminate = 1`) si elimina l'evento (`deleted_at`) **senza** aggiungere l'eccezione, così `restore` la riporta (G03). Altrimenti eccezione `cancelled`.
- `following`: se prima non resta niente → si elimina l'evento (G05). Altrimenti `until = data(k) - 1`, `count = null`, via le eccezioni da `k` in poi (G04).
- `all`, o evento che non si ripete: `deleted_at`. Un evento con `deleted_at` non esiste per nessuna rotta tranne `restore`; dopo 30 giorni si cancella davvero.
- `restore` riporta solo un evento eliminato per intero. Una data tolta con `one` o `following` non torna: l'app chiede conferma.

## 9. Invitati

Le risposte tornano `pending` quando la serie è `mossa`, cambiano giorni o intervallo, o la ripetizione sparisce: con `all` nella serie, con `following` solo nella nuova. Mai con `one`, né per testi, classe, `until`,
`count` o quando la vecchia serie viene chiusa (L01). Chi sta modificando conserva la propria. Cambiare `guest_ids` conserva le risposte di chi resta (L02).
Evento singolo: `pending` se cambiano orario, fuso o ricorrenza.

## 10. Una data sola: link, inviti, ricerca

**Con la chiave** (avviso, widget): quella data, con i testi e l'orario della sua eccezione; 404 se la chiave non esiste o la data è eliminata.

**Senza chiave**: la data non finita (`end > adesso`, oppure `start >= adesso`) che comincia prima; se non ce ne sono, l'ultima. Tutto il giorno: finisce a mezzanotte nel fuso dell'evento.
Senza ciclare dall'inizio: `oggi` = giorno di `adesso` nel fuso dell'evento; in avanti da `primoDa(oggi - durata in giorni - 1)` alla prima non finita, saltando eliminate e spostate; le spostate si guardano
a parte; delle candidate si prende quella che comincia prima. Se non ce n'è nessuna, all'indietro da `min(quante - 1, primoDa(oggi + 1))` (N01–N04).

Gli **inviti** si elencano solo se c'è una data non finita: altrimenti uno vecchio, mai aperto, resterebbe in cima per sempre.

## 11. Date "Occupato"

Chi vede cosa e quali campi si coprono sta in [API.md](API.md) (2.3 e 6) e in `access/grants.ts`. Qui conta l'ordine: **prima** si calcolano le date con la regola e le eccezioni vere, **poi** si coprono
quelle con accesso `busy`. Così una data spostata da sola è occupata dove è stata spostata e una eliminata è libera. L'ordine dell'elenco usa solo inizio, tutto il giorno, `id` e chiave: non tradisce il titolo.

## 12. Per l'app e la demo

- Il modulo di modifica si riempie con l'`Occurrence` guardata, **mai** con l'`Event` di `GET /calendar/events/{id}`, che porta l'orario della prima data. Mandarlo con la chiave di un'altra data
  sposta tutta la serie (provato: da una riunione settimanale nata l'8 gennaio 2026, spostata di un'ora guardando il 24 dicembre, nasce una serie che comincia il 23 gennaio 2025).
- Mandare solo i campi che l'utente ha cambiato, ma `start` ed `end` (o `start_date` ed `end_date`) sempre insieme; `tz` solo se l'ha cambiato lui (H20: altrimenti chi viaggia sposta la serie).
- Chi passa da tutto il giorno a un orario, o viceversa, manda anche `reminders`, che cambia significato: `-540` su un evento con orario vorrebbe dire nove ore **dopo** l'inizio.
- Chiedere finestre di 6–8 settimane. Con 300 serie e 3.000 eventi singoli 42 giorni sono 4.300 date, 20 ms e 1 MB di JSON; 400 giorni sono 41.000 date e 10 MB (misurato su M1).
- "secondo martedì", "il 31": si ricavano da `month_day` e dalla data della **chiave**, non da `start`, che può essere stato spostato.
- `Calendar.RecurrenceRule` di Foundation **non** segue queste regole (provato): il 31 di ogni mese salta al 1° marzo senza `matchingPolicy = .previousTimePreservingSmallerComponents`, il quinto venerdì salta i mesi,
  e "ogni 2 settimane mar e dom" cambia date secondo `firstWeekday` (4, 16, 18, 30 agosto con domenica; 4, 9, 18, 23 con lunedì). La demo usi l'algoritmo di questo documento.
- Promemoria di tutto il giorno: ora di **orologio** sul telefono, non minuti trascorsi. `-540` il 29 marzo con `date(byAdding: .minute, value: 540, to: startOfDay)` dà le 10:00, il 25 ottobre le 8:00 (provato).
  `date(from:)` con anno, mese, giorno, `hour: 0` e `minute: 540` dà sempre le 9:00; da lì si ricavano i componenti per `UNCalendarNotificationTrigger`, senza fuso.

## 13. Limiti (422 fuori da qui)

`interval` 1–99 · `count` 1–999, mai insieme a `until` · `month_day` 1–31 · date 1900–2200 · `end >= start`, `end_date >= start_date` (durata zero ammessa con orario) · evento che si ripete: durata al massimo 366 giorni ·
`weekdays`: doppioni tolti, ordine da lunedì ·
`reminders`: al massimo 5 interi, 0–40320 con orario, da −1439 a 40320 per tutto il giorno; si controllano solo quando arrivano.

## 14. Casi di prova

Valori predefiniti omessi: `tz` = `Europe/Zurich` (evento e domanda), `metodo` = `PATCH`, `id` = `A`, `title` = `T`; in `recurrence` i campi assenti sono `null`. Gli istanti sono ISO con scarto:
`Date.parse()` dà i millisecondi dell'API.

- `evento` → creato con id `A`; `altri` → `B`, `C`…; ogni `following` che divide crea la lettera libera successiva. `errore` accanto a `evento`: la creazione risponde così.
- `passi`, in ordine: `scope`, `occurrence`, `corpo`; poi quello che ci si aspetta: `errore` (e nulla cambia), `eliminato` (evento sparito), `eventi` (id in `events`), `guardata` (`[id, chiave]` di `occurrence`), `guests`.
- `serie`: stato finale di ogni evento. `start_local`/`end_local` compaiono solo quando non coincidono con l'ora mostrata. `eccezioni`: chiave → `"eliminata"` o `patch`.
- `prove`: domanda a `/calendar/occurrences` e risposta **nell'ordine giusto**: `[id, occurrence, start | start_date, end | end_date, title = "T", exception = false]`.
- `prossima`: per la sezione 10.

### A. Intervallo chiesto, fusi, mezzanotte

```json
[
{"id":"A01","perche":"La fine è esclusa: chi finisce a mezzanotte non tocca il giorno dopo.",
 "evento":{"all_day":false,"start":"2026-12-24T22:00+01:00","end":"2026-12-25T00:00+01:00"},
 "prove":[
  {"from":"2026-12-24","to":"2026-12-24","date":[["A",null,"2026-12-24T22:00+01:00","2026-12-25T00:00+01:00"]]},
  {"from":"2026-12-25","to":"2026-12-25","date":[]}]},
{"id":"A02","perche":"A cavallo di mezzanotte: compare in tutti e due i giorni, una volta sola se si chiedono insieme.",
 "evento":{"all_day":false,"start":"2026-12-24T23:00+01:00","end":"2026-12-25T01:00+01:00"},
 "prove":[
  {"from":"2026-12-24","to":"2026-12-24","date":[["A",null,"2026-12-24T23:00+01:00","2026-12-25T01:00+01:00"]]},
  {"from":"2026-12-25","to":"2026-12-25","date":[["A",null,"2026-12-24T23:00+01:00","2026-12-25T01:00+01:00"]]},
  {"from":"2026-12-24","to":"2026-12-25","date":[["A",null,"2026-12-24T23:00+01:00","2026-12-25T01:00+01:00"]]},
  {"from":"2026-12-26","to":"2026-12-26","date":[]}]},
{"id":"A03","perche":"Durata zero a mezzanotte: appartiene al giorno che comincia.",
 "evento":{"all_day":false,"start":"2026-12-24T00:00+01:00","end":"2026-12-24T00:00+01:00"},
 "prove":[
  {"from":"2026-12-24","to":"2026-12-24","date":[["A",null,"2026-12-24T00:00+01:00","2026-12-24T00:00+01:00"]]},
  {"from":"2026-12-23","to":"2026-12-23","date":[]}]},
{"id":"A04","perche":"Chi guarda da New York vede l'evento di Zurigo il giorno prima: decide `tz` della domanda, non la chiave né il fuso dell'evento.",
 "evento":{"all_day":false,"start":"2026-12-25T00:30+01:00","end":"2026-12-25T01:30+01:00"},
 "prove":[
  {"from":"2026-12-24","to":"2026-12-24","tz":"America/New_York","date":[["A",null,"2026-12-24T18:30-05:00","2026-12-24T19:30-05:00"]]},
  {"from":"2026-12-25","to":"2026-12-25","tz":"America/New_York","date":[]},
  {"from":"2026-12-25","to":"2026-12-25","date":[["A",null,"2026-12-25T00:30+01:00","2026-12-25T01:30+01:00"]]}]},
{"id":"A05","perche":"Tutto il giorno: solo date, estremi compresi, nessun fuso.",
 "evento":{"all_day":true,"start_date":"2026-12-24","end_date":"2026-12-26"},
 "prove":[
  {"from":"2026-12-26","to":"2026-12-26","tz":"Pacific/Honolulu","date":[["A",null,"2026-12-24","2026-12-26"]]},
  {"from":"2026-12-27","to":"2026-12-27","tz":"Pacific/Kiritimati","date":[]},
  {"from":"2026-12-23","to":"2026-12-23","tz":"Pacific/Honolulu","date":[]},
  {"from":"2026-12-24","to":"2026-12-24","tz":"Pacific/Kiritimati","date":[["A",null,"2026-12-24","2026-12-26"]]}]},
{"id":"A06","perche":"Ordine: inizio nel fuso della domanda; a pari inizio prima il tutto il giorno; poi id.",
 "evento":{"all_day":false,"start":"2026-12-24T00:00+01:00","end":"2026-12-24T01:00+01:00"},
 "altri":[
  {"all_day":true,"start_date":"2026-12-24","end_date":"2026-12-24"},
  {"all_day":false,"start":"2026-12-24T09:00+01:00","end":"2026-12-24T10:00+01:00"},
  {"all_day":true,"start_date":"2026-12-23","end_date":"2026-12-25"}],
 "prove":[{"from":"2026-12-24","to":"2026-12-24","date":[["D",null,"2026-12-23","2026-12-25"],["B",null,"2026-12-24","2026-12-24"],["A",null,"2026-12-24T00:00+01:00","2026-12-24T01:00+01:00"],["C",null,"2026-12-24T09:00+01:00","2026-12-24T10:00+01:00"]]}]},
{"id":"A07","perche":"Massimo 400 giorni, estremi compresi.",
 "evento":{"all_day":false,"start":"2026-12-24T09:00+01:00","end":"2026-12-24T10:00+01:00"},
 "prove":[
  {"from":"2026-01-01","to":"2027-02-04","date":[["A",null,"2026-12-24T09:00+01:00","2026-12-24T10:00+01:00"]]},
  {"from":"2026-01-01","to":"2027-02-05","errore":422},
  {"from":"2026-12-25","to":"2026-12-24","errore":422},
  {"from":"2026-12-24","to":"2026-12-24","tz":"Europa/Zurigo","errore":422}]},
{"id":"A08","perche":"La mezzanotte che non esiste (Santiago, 6 settembre 2026): il giorno comincia all'1:00 e l'evento delle 0:00 slitta all'1:00.",
 "evento":{"all_day":false,"start":"2026-09-04T00:00-04:00","end":"2026-09-04T01:00-04:00","tz":"America/Santiago","recurrence":{"freq":"daily","interval":1}},
 "prove":[
  {"from":"2026-09-05","to":"2026-09-07","tz":"America/Santiago","date":[["A","2026-09-05T00:00","2026-09-05T00:00-04:00","2026-09-05T01:00-04:00"],["A","2026-09-06T00:00","2026-09-06T01:00-03:00","2026-09-06T02:00-03:00"],["A","2026-09-07T00:00","2026-09-07T00:00-03:00","2026-09-07T01:00-03:00"]]},
  {"from":"2026-09-06","to":"2026-09-06","tz":"America/Santiago","date":[["A","2026-09-06T00:00","2026-09-06T01:00-03:00","2026-09-06T02:00-03:00"]]}]}
]
```

### B. Ora legale

```json
[
{"id":"B01","perche":"Le 9:00 restano le 9:00 quando comincia l'ora legale (29 marzo 2026).",
 "evento":{"all_day":false,"start":"2026-03-27T09:00+01:00","end":"2026-03-27T10:00+01:00","recurrence":{"freq":"daily","interval":1}},
 "prove":[{"from":"2026-03-28","to":"2026-03-30","date":[["A","2026-03-28T09:00","2026-03-28T09:00+01:00","2026-03-28T10:00+01:00"],["A","2026-03-29T09:00","2026-03-29T09:00+02:00","2026-03-29T10:00+02:00"],["A","2026-03-30T09:00","2026-03-30T09:00+02:00","2026-03-30T10:00+02:00"]]}]},
{"id":"B02","perche":"Ora inesistente: avanti di quanto dura il salto. La chiave resta quella nominale (02:30). Fine e inizio coinciderebbero: si usa la durata.",
 "evento":{"all_day":false,"start":"2026-03-27T02:30+01:00","end":"2026-03-27T03:30+01:00","recurrence":{"freq":"daily","interval":1}},
 "prove":[{"from":"2026-03-28","to":"2026-03-30","date":[["A","2026-03-28T02:30","2026-03-28T02:30+01:00","2026-03-28T03:30+01:00"],["A","2026-03-29T02:30","2026-03-29T03:30+02:00","2026-03-29T04:30+02:00"],["A","2026-03-30T02:30","2026-03-30T02:30+02:00","2026-03-30T03:30+02:00"]]}]},
{"id":"B03","perche":"Nel salto la fine verrebbe prima dell'inizio (3:15 prima delle 3:30): si usa la durata, mai una durata negativa.",
 "evento":{"all_day":false,"start":"2026-03-27T02:30+01:00","end":"2026-03-27T03:15+01:00","recurrence":{"freq":"daily","interval":1}},
 "prove":[{"from":"2026-03-29","to":"2026-03-29","date":[["A","2026-03-29T02:30","2026-03-29T03:30+02:00","2026-03-29T04:15+02:00"]]}]},
{"id":"B04","perche":"Se la fine esiste ed è dopo l'inizio resta quella dell'orologio, anche se quel giorno l'evento dura meno.",
 "evento":{"all_day":false,"start":"2026-03-27T02:30+01:00","end":"2026-03-27T04:00+01:00","recurrence":{"freq":"daily","interval":1}},
 "prove":[{"from":"2026-03-29","to":"2026-03-29","date":[["A","2026-03-29T02:30","2026-03-29T03:30+02:00","2026-03-29T04:00+02:00"]]}]},
{"id":"B05","perche":"Ora doppia (25 ottobre 2026): vale la prima.",
 "evento":{"all_day":false,"start":"2026-10-23T02:30+02:00","end":"2026-10-23T03:30+02:00","recurrence":{"freq":"daily","interval":1}},
 "prove":[{"from":"2026-10-24","to":"2026-10-26","date":[["A","2026-10-24T02:30","2026-10-24T02:30+02:00","2026-10-24T03:30+02:00"],["A","2026-10-25T02:30","2026-10-25T02:30+02:00","2026-10-25T03:30+01:00"],["A","2026-10-26T02:30","2026-10-26T02:30+01:00","2026-10-26T03:30+01:00"]]}]},
{"id":"B06","perche":"Turno 22-6 creato proprio la notte del cambio (dura 9 ore vere): le settimane dopo finisce comunque alle 6, non alle 7.",
 "evento":{"all_day":false,"start":"2026-10-24T22:00+02:00","end":"2026-10-25T06:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["sa"]}},
 "prove":[{"from":"2026-10-24","to":"2026-11-01","date":[["A","2026-10-24T22:00","2026-10-24T22:00+02:00","2026-10-25T06:00+01:00"],["A","2026-10-31T22:00","2026-10-31T22:00+01:00","2026-11-01T06:00+01:00"]]}]},
{"id":"B07","perche":"Fine settimana (ven 18 - dom 20) a cavallo del cambio: finisce alle 20. La data cominciata due giorni prima dell'intervallo va trovata.",
 "evento":{"all_day":false,"start":"2026-02-27T18:00+01:00","end":"2026-03-01T20:00+01:00","recurrence":{"freq":"monthly","interval":1,"month_mode":"last_weekday"}},
 "prove":[{"from":"2026-03-29","to":"2026-03-29","date":[["A","2026-03-27T18:00","2026-03-27T18:00+01:00","2026-03-29T20:00+02:00"]]}]},
{"id":"B08","perche":"Ora legale di mezz'ora (Lord Howe, 4 ottobre 2026): 2:15 diventa 2:45.",
 "evento":{"all_day":false,"start":"2026-10-02T02:15+10:30","end":"2026-10-02T03:15+10:30","tz":"Australia/Lord_Howe","recurrence":{"freq":"daily","interval":1}},
 "prove":[{"from":"2026-10-03","to":"2026-10-05","tz":"Australia/Lord_Howe","date":[["A","2026-10-03T02:15","2026-10-03T02:15+10:30","2026-10-03T03:15+10:30"],["A","2026-10-04T02:15","2026-10-04T02:45+11:00","2026-10-04T03:15+11:00"],["A","2026-10-05T02:15","2026-10-05T02:15+11:00","2026-10-05T03:15+11:00"]]}]},
{"id":"B09","perche":"L'ultima domenica di marzo alle 2:30 non esiste mai: la prima data è già slittata, quindi l'ora nominale va salvata a parte (start_local).",
 "evento":{"all_day":false,"start":"2026-03-22T02:30+01:00","end":"2026-03-22T04:30+01:00","recurrence":{"freq":"yearly","interval":1,"month_mode":"last_weekday"}},
 "serie":[{"id":"A","start":"2026-03-29T03:30+02:00","end":"2026-03-29T04:30+02:00","start_local":"2026-03-29T02:30","end_local":"2026-03-29T04:30","recurrence":{"freq":"yearly","interval":1,"month_mode":"last_weekday"}}],
 "prove":[{"from":"2026-03-01","to":"2027-03-31","date":[["A","2026-03-29T02:30","2026-03-29T03:30+02:00","2026-03-29T04:30+02:00"],["A","2027-03-28T02:30","2027-03-28T03:30+02:00","2027-03-28T04:30+02:00"]]}]},
{"id":"B10","perche":"Giornaliero a Zurigo guardato da New York nelle settimane in cui i due cambi non coincidono (USA 8 marzo, Europa 29 marzo 2026).",
 "evento":{"all_day":false,"start":"2026-03-01T09:00+01:00","end":"2026-03-01T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["mo"]}},
 "prove":[{"from":"2026-03-02","to":"2026-03-30","tz":"America/New_York","date":[["A","2026-03-02T09:00","2026-03-02T03:00-05:00","2026-03-02T04:00-05:00"],["A","2026-03-09T09:00","2026-03-09T04:00-04:00","2026-03-09T05:00-04:00"],["A","2026-03-16T09:00","2026-03-16T04:00-04:00","2026-03-16T05:00-04:00"],["A","2026-03-23T09:00","2026-03-23T04:00-04:00","2026-03-23T05:00-04:00"],["A","2026-03-30T09:00","2026-03-30T03:00-04:00","2026-03-30T04:00-04:00"]]}]}
]
```

### C. Giornaliere e settimanali

```json
[
{"id":"C01","perche":"Ogni 3 giorni dal 2016: si arriva alla data con un calcolo, non con un ciclo (4011 giorni = 1337 x 3).",
 "evento":{"all_day":false,"start":"2016-01-01T09:00+01:00","end":"2016-01-01T10:00+01:00","recurrence":{"freq":"daily","interval":3}},
 "prove":[{"from":"2026-12-24","to":"2026-12-31","date":[["A","2026-12-25T09:00","2026-12-25T09:00+01:00","2026-12-25T10:00+01:00"],["A","2026-12-28T09:00","2026-12-28T09:00+01:00","2026-12-28T10:00+01:00"],["A","2026-12-31T09:00","2026-12-31T09:00+01:00","2026-12-31T10:00+01:00"]]}]},
{"id":"C02","perche":"L'inizio (martedì) non è tra i giorni scelti: il server lo porta al primo giorno valido, `start` è sempre la prima data.",
 "evento":{"all_day":false,"start":"2026-12-01T09:00+01:00","end":"2026-12-01T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["mo","we","fr"]}},
 "serie":[{"id":"A","start":"2026-12-02T09:00+01:00","end":"2026-12-02T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["mo","we","fr"]}}],
 "prove":[{"from":"2026-12-01","to":"2026-12-14","date":[["A","2026-12-02T09:00","2026-12-02T09:00+01:00","2026-12-02T10:00+01:00"],["A","2026-12-04T09:00","2026-12-04T09:00+01:00","2026-12-04T10:00+01:00"],["A","2026-12-07T09:00","2026-12-07T09:00+01:00","2026-12-07T10:00+01:00"],["A","2026-12-09T09:00","2026-12-09T09:00+01:00","2026-12-09T10:00+01:00"],["A","2026-12-11T09:00","2026-12-11T09:00+01:00","2026-12-11T10:00+01:00"],["A","2026-12-14T09:00","2026-12-14T09:00+01:00","2026-12-14T10:00+01:00"]]}]},
{"id":"C03","perche":"Ogni 2 settimane, martedì e domenica: la settimana comincia di lunedì per tutti (con la domenica verrebbe 4, 16, 18, 30 agosto).",
 "evento":{"all_day":false,"start":"2026-08-04T09:00+02:00","end":"2026-08-04T10:00+02:00","recurrence":{"freq":"weekly","interval":2,"weekdays":["tu","su"]}},
 "prove":[{"from":"2026-08-01","to":"2026-09-10","date":[["A","2026-08-04T09:00","2026-08-04T09:00+02:00","2026-08-04T10:00+02:00"],["A","2026-08-09T09:00","2026-08-09T09:00+02:00","2026-08-09T10:00+02:00"],["A","2026-08-18T09:00","2026-08-18T09:00+02:00","2026-08-18T10:00+02:00"],["A","2026-08-23T09:00","2026-08-23T09:00+02:00","2026-08-23T10:00+02:00"],["A","2026-09-01T09:00","2026-09-01T09:00+02:00","2026-09-01T10:00+02:00"],["A","2026-09-06T09:00","2026-09-06T09:00+02:00","2026-09-06T10:00+02:00"]]}]},
{"id":"C04","perche":"`count` conta le date, non le settimane; la prima settimana è incompleta.",
 "evento":{"all_day":false,"start":"2026-12-02T09:00+01:00","end":"2026-12-02T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["mo","we","fr"],"count":5}},
 "prove":[{"from":"2026-11-30","to":"2027-01-31","date":[["A","2026-12-02T09:00","2026-12-02T09:00+01:00","2026-12-02T10:00+01:00"],["A","2026-12-04T09:00","2026-12-04T09:00+01:00","2026-12-04T10:00+01:00"],["A","2026-12-07T09:00","2026-12-07T09:00+01:00","2026-12-07T10:00+01:00"],["A","2026-12-09T09:00","2026-12-09T09:00+01:00","2026-12-09T10:00+01:00"],["A","2026-12-11T09:00","2026-12-11T09:00+01:00","2026-12-11T10:00+01:00"]]}]},
{"id":"C05","perche":"`until` è compreso.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"until":"2026-12-24"}},
 "prove":[{"from":"2026-12-01","to":"2027-01-31","date":[["A","2026-12-03T09:00","2026-12-03T09:00+01:00","2026-12-03T10:00+01:00"],["A","2026-12-10T09:00","2026-12-10T09:00+01:00","2026-12-10T10:00+01:00"],["A","2026-12-17T09:00","2026-12-17T09:00+01:00","2026-12-17T10:00+01:00"],["A","2026-12-24T09:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00"]]}]},
{"id":"C06","perche":"`until` può non essere una data della serie, e resta com'è scritto.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"until":"2026-12-30"}},
 "serie":[{"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"until":"2026-12-30"}}],
 "prove":[{"from":"2026-12-01","to":"2027-01-31","date":[["A","2026-12-03T09:00","2026-12-03T09:00+01:00","2026-12-03T10:00+01:00"],["A","2026-12-10T09:00","2026-12-10T09:00+01:00","2026-12-10T10:00+01:00"],["A","2026-12-17T09:00","2026-12-17T09:00+01:00","2026-12-17T10:00+01:00"],["A","2026-12-24T09:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00"]]}]},
{"id":"C07","perche":"Serie senza nemmeno una data (il primo venerdì è dopo `until`): rifiutata.",
 "evento":{"all_day":false,"start":"2026-12-21T09:00+01:00","end":"2026-12-21T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["fr"],"until":"2026-12-24"}},
 "errore":422},
{"id":"C08","perche":"`weekdays` assente: il giorno dell'inizio, e la risposta lo dice.",
 "evento":{"all_day":false,"start":"2026-12-06T09:00+01:00","end":"2026-12-06T10:00+01:00","recurrence":{"freq":"weekly","interval":2}},
 "serie":[{"id":"A","start":"2026-12-06T09:00+01:00","end":"2026-12-06T10:00+01:00","recurrence":{"freq":"weekly","interval":2,"weekdays":["su"]}}],
 "prove":[{"from":"2026-12-01","to":"2027-01-04","date":[["A","2026-12-06T09:00","2026-12-06T09:00+01:00","2026-12-06T10:00+01:00"],["A","2026-12-20T09:00","2026-12-20T09:00+01:00","2026-12-20T10:00+01:00"],["A","2027-01-03T09:00","2027-01-03T09:00+01:00","2027-01-03T10:00+01:00"]]}]},
{"id":"C09","perche":"Tutto il giorno, tre giorni ogni settimana: la domenica appartiene alla data di venerdì.",
 "evento":{"all_day":true,"start_date":"2026-12-04","end_date":"2026-12-06","recurrence":{"freq":"weekly","interval":1}},
 "prove":[
  {"from":"2026-12-13","to":"2026-12-13","date":[["A","2026-12-11","2026-12-11","2026-12-13"]]},
  {"from":"2026-12-14","to":"2026-12-17","date":[]}]},
{"id":"C10","perche":"Più lungo del periodo (3 giorni, ogni giorno): le date si sovrappongono e ci sono tutte.",
 "evento":{"all_day":true,"start_date":"2026-12-01","end_date":"2026-12-03","recurrence":{"freq":"daily","interval":1,"count":5}},
 "prove":[{"from":"2026-12-04","to":"2026-12-04","date":[["A","2026-12-02","2026-12-02","2026-12-04"],["A","2026-12-03","2026-12-03","2026-12-05"],["A","2026-12-04","2026-12-04","2026-12-06"]]}]}
]
```

### D. Mensili e annuali

```json
[
{"id":"D01","perche":"Il 31 di ogni mese: nei mesi corti l'ultimo giorno, poi torna al 31.",
 "evento":{"all_day":false,"start":"2026-01-31T09:00+01:00","end":"2026-01-31T10:00+01:00","recurrence":{"freq":"monthly","interval":1}},
 "serie":[{"id":"A","start":"2026-01-31T09:00+01:00","end":"2026-01-31T10:00+01:00","recurrence":{"freq":"monthly","interval":1,"month_mode":"day","month_day":31}}],
 "prove":[{"from":"2026-01-01","to":"2026-06-30","date":[["A","2026-01-31T09:00","2026-01-31T09:00+01:00","2026-01-31T10:00+01:00"],["A","2026-02-28T09:00","2026-02-28T09:00+01:00","2026-02-28T10:00+01:00"],["A","2026-03-31T09:00","2026-03-31T09:00+02:00","2026-03-31T10:00+02:00"],["A","2026-04-30T09:00","2026-04-30T09:00+02:00","2026-04-30T10:00+02:00"],["A","2026-05-31T09:00","2026-05-31T09:00+02:00","2026-05-31T10:00+02:00"],["A","2026-06-30T09:00","2026-06-30T09:00+02:00","2026-06-30T10:00+02:00"]]}]},
{"id":"D02","perche":"`month_day` 31 con inizio il 28 febbraio: solo con questo campo si può scrivere.",
 "evento":{"all_day":false,"start":"2026-02-28T09:00+01:00","end":"2026-02-28T10:00+01:00","recurrence":{"freq":"monthly","interval":1,"month_mode":"day","month_day":31}},
 "serie":[{"id":"A","start":"2026-02-28T09:00+01:00","end":"2026-02-28T10:00+01:00","recurrence":{"freq":"monthly","interval":1,"month_mode":"day","month_day":31}}],
 "prove":[{"from":"2026-02-01","to":"2026-05-31","date":[["A","2026-02-28T09:00","2026-02-28T09:00+01:00","2026-02-28T10:00+01:00"],["A","2026-03-31T09:00","2026-03-31T09:00+02:00","2026-03-31T10:00+02:00"],["A","2026-04-30T09:00","2026-04-30T09:00+02:00","2026-04-30T10:00+02:00"],["A","2026-05-31T09:00","2026-05-31T09:00+02:00","2026-05-31T10:00+02:00"]]}]},
{"id":"D03","perche":"`month_day` diverso dal giorno d'inizio: si va avanti alla prima data valida.",
 "evento":{"all_day":false,"start":"2026-01-15T09:00+01:00","end":"2026-01-15T10:00+01:00","recurrence":{"freq":"monthly","interval":1,"month_mode":"day","month_day":31}},
 "prove":[{"from":"2026-01-01","to":"2026-03-31","date":[["A","2026-01-31T09:00","2026-01-31T09:00+01:00","2026-01-31T10:00+01:00"],["A","2026-02-28T09:00","2026-02-28T09:00+01:00","2026-02-28T10:00+01:00"],["A","2026-03-31T09:00","2026-03-31T09:00+02:00","2026-03-31T10:00+02:00"]]}]},
{"id":"D04","perche":"Ogni 3 mesi, il 31, partendo da novembre.",
 "evento":{"all_day":true,"start_date":"2026-11-30","end_date":"2026-11-30","recurrence":{"freq":"monthly","interval":3,"month_day":31}},
 "prove":[{"from":"2026-11-01","to":"2027-12-05","date":[["A","2026-11-30","2026-11-30","2026-11-30"],["A","2027-02-28","2027-02-28","2027-02-28"],["A","2027-05-31","2027-05-31","2027-05-31"],["A","2027-08-31","2027-08-31","2027-08-31"],["A","2027-11-30","2027-11-30","2027-11-30"]]}]},
{"id":"D05","perche":"Secondo martedì del mese.",
 "evento":{"all_day":false,"start":"2026-07-14T09:00+02:00","end":"2026-07-14T10:00+02:00","recurrence":{"freq":"monthly","interval":1,"month_mode":"nth_weekday"}},
 "prove":[{"from":"2026-07-01","to":"2026-10-31","date":[["A","2026-07-14T09:00","2026-07-14T09:00+02:00","2026-07-14T10:00+02:00"],["A","2026-08-11T09:00","2026-08-11T09:00+02:00","2026-08-11T10:00+02:00"],["A","2026-09-08T09:00","2026-09-08T09:00+02:00","2026-09-08T10:00+02:00"],["A","2026-10-13T09:00","2026-10-13T09:00+02:00","2026-10-13T10:00+02:00"]]}]},
{"id":"D06","perche":"Quinto venerdì: vale \"ultimo\" (la risposta dice last_weekday), così nessun mese resta senza data.",
 "evento":{"all_day":false,"start":"2026-01-30T09:00+01:00","end":"2026-01-30T10:00+01:00","recurrence":{"freq":"monthly","interval":1,"month_mode":"nth_weekday"}},
 "serie":[{"id":"A","start":"2026-01-30T09:00+01:00","end":"2026-01-30T10:00+01:00","recurrence":{"freq":"monthly","interval":1,"month_mode":"last_weekday"}}],
 "prove":[{"from":"2026-01-01","to":"2026-05-31","date":[["A","2026-01-30T09:00","2026-01-30T09:00+01:00","2026-01-30T10:00+01:00"],["A","2026-02-27T09:00","2026-02-27T09:00+01:00","2026-02-27T10:00+01:00"],["A","2026-03-27T09:00","2026-03-27T09:00+01:00","2026-03-27T10:00+01:00"],["A","2026-04-24T09:00","2026-04-24T09:00+02:00","2026-04-24T10:00+02:00"],["A","2026-05-29T09:00","2026-05-29T09:00+02:00","2026-05-29T10:00+02:00"]]}]},
{"id":"D07","perche":"Ultimo venerdì con inizio un venerdì qualsiasi: avanti all'ultimo del mese.",
 "evento":{"all_day":false,"start":"2026-01-09T09:00+01:00","end":"2026-01-09T10:00+01:00","recurrence":{"freq":"monthly","interval":1,"month_mode":"last_weekday"}},
 "prove":[{"from":"2026-01-01","to":"2026-02-28","date":[["A","2026-01-30T09:00","2026-01-30T09:00+01:00","2026-01-30T10:00+01:00"],["A","2026-02-27T09:00","2026-02-27T09:00+01:00","2026-02-27T10:00+01:00"]]}]},
{"id":"D08","perche":"29 febbraio: 28 negli anni normali, di nuovo 29 nei bisestili.",
 "evento":{"all_day":true,"start_date":"2024-02-29","end_date":"2024-02-29","recurrence":{"freq":"yearly","interval":1}},
 "serie":[{"id":"A","start_date":"2024-02-29","end_date":"2024-02-29","recurrence":{"freq":"yearly","interval":1,"month_mode":"day","month_day":29}}],
 "prove":[
  {"from":"2024-01-01","to":"2024-12-31","date":[["A","2024-02-29","2024-02-29","2024-02-29"]]},
  {"from":"2025-01-01","to":"2025-12-31","date":[["A","2025-02-28","2025-02-28","2025-02-28"]]},
  {"from":"2027-02-01","to":"2028-03-06","date":[["A","2027-02-28","2027-02-28","2027-02-28"],["A","2028-02-29","2028-02-29","2028-02-29"]]}]},
{"id":"D09","perche":"Ogni 4 anni dal 29 febbraio 2024; il 2100 non è bisestile.",
 "evento":{"all_day":true,"start_date":"2024-02-29","end_date":"2024-02-29","recurrence":{"freq":"yearly","interval":4}},
 "prove":[
  {"from":"2027-02-01","to":"2028-03-06","date":[["A","2028-02-29","2028-02-29","2028-02-29"]]},
  {"from":"2100-01-01","to":"2100-12-31","date":[["A","2100-02-28","2100-02-28","2100-02-28"]]}]},
{"id":"D10","perche":"Quarto giovedì di novembre.",
 "evento":{"all_day":true,"start_date":"2026-11-26","end_date":"2026-11-26","recurrence":{"freq":"yearly","interval":1,"month_mode":"nth_weekday"}},
 "prove":[{"from":"2026-11-01","to":"2027-12-05","date":[["A","2026-11-26","2026-11-26","2026-11-26"],["A","2027-11-25","2027-11-25","2027-11-25"]]}]},
{"id":"D11","perche":"Mensile il 31 con `count`: anche i mesi corti contano.",
 "evento":{"all_day":true,"start_date":"2026-01-31","end_date":"2026-01-31","recurrence":{"freq":"monthly","interval":1,"count":3}},
 "prove":[{"from":"2026-01-01","to":"2026-12-31","date":[["A","2026-01-31","2026-01-31","2026-01-31"],["A","2026-02-28","2026-02-28","2026-02-28"],["A","2026-03-31","2026-03-31","2026-03-31"]]}]}
]
```

### E. Dati non validi

```json
[
{"id":"E01","perche":"I secondi si tolgono (DatePicker li manda).",
 "evento":{"all_day":false,"start":"2026-12-24T09:00:13.456+01:00","end":"2026-12-24T10:00:59+01:00","recurrence":{"freq":"daily","interval":1,"count":1}},
 "prove":[{"from":"2026-12-24","to":"2026-12-24","date":[["A","2026-12-24T09:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00"]]}]},
{"id":"E02","perche":"`until` e `count` insieme.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"until":"2026-12-24","count":3}},
 "errore":422},
{"id":"E03","perche":"Fine prima dell'inizio.",
 "evento":{"all_day":false,"start":"2026-12-24T09:00+01:00","end":"2026-12-24T08:00+01:00"},
 "errore":422},
{"id":"E04","perche":"Intervallo zero.",
 "evento":{"all_day":false,"start":"2026-12-24T09:00+01:00","end":"2026-12-24T10:00+01:00","recurrence":{"freq":"daily","interval":0}},
 "errore":422},
{"id":"E05","perche":"Data impossibile.",
 "evento":{"all_day":true,"start_date":"2026-02-30","end_date":"2026-02-30"},
 "errore":422}
]
```

### F. `one`

```json
[
{"id":"F01","perche":"Solo il titolo di una data.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[{"scope":"one","occurrence":"2026-12-24T09:00","corpo":{"title":"Natale"},"eventi":["A"],"guardata":["A","2026-12-24T09:00"]}],
 "serie":[{"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]},"eccezioni":{"2026-12-24T09:00":{"title":"Natale"}}}],
 "prove":[{"from":"2026-12-17","to":"2026-12-31","date":[["A","2026-12-17T09:00","2026-12-17T09:00+01:00","2026-12-17T10:00+01:00"],["A","2026-12-24T09:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00","Natale",true],["A","2026-12-31T09:00","2026-12-31T09:00+01:00","2026-12-31T10:00+01:00"]]}]},
{"id":"F02","perche":"Spostata a un altro giorno: sta dove l'ho messa e non più dov'era. La chiave non cambia.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[{"scope":"one","occurrence":"2026-12-24T09:00","corpo":{"start":"2026-12-23T15:00+01:00","end":"2026-12-23T16:00+01:00"},"eventi":["A"],"guardata":["A","2026-12-24T09:00"]}],
 "serie":[{"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]},"eccezioni":{"2026-12-24T09:00":{"time":{"all_day":false,"start":"2026-12-23T15:00+01:00","end":"2026-12-23T16:00+01:00"}}}}],
 "prove":[
  {"from":"2026-12-23","to":"2026-12-23","date":[["A","2026-12-24T09:00","2026-12-23T15:00+01:00","2026-12-23T16:00+01:00","T",true]]},
  {"from":"2026-12-24","to":"2026-12-24","date":[]}]},
{"id":"F03","perche":"Spostata prima della data precedente: permesso, l'ordine è quello mostrato.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[{"scope":"one","occurrence":"2026-12-24T09:00","corpo":{"start":"2026-12-16T08:00+01:00","end":"2026-12-16T09:00+01:00"},"eventi":["A"],"guardata":["A","2026-12-24T09:00"]}],
 "prove":[{"from":"2026-12-14","to":"2026-12-24","date":[["A","2026-12-24T09:00","2026-12-16T08:00+01:00","2026-12-16T09:00+01:00","T",true],["A","2026-12-17T09:00","2026-12-17T09:00+01:00","2026-12-17T10:00+01:00"]]}]},
{"id":"F04","perche":"Ultima data spostata OLTRE la fine della serie: va trovata lo stesso (span_end).",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"count":4}},
 "passi":[{"scope":"one","occurrence":"2026-12-24T09:00","corpo":{"start":"2027-01-08T09:00+01:00","end":"2027-01-08T10:00+01:00"},"eventi":["A"],"guardata":["A","2026-12-24T09:00"]}],
 "serie":[{"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"count":4},"eccezioni":{"2026-12-24T09:00":{"time":{"all_day":false,"start":"2027-01-08T09:00+01:00","end":"2027-01-08T10:00+01:00"}}}}],
 "prove":[
  {"from":"2027-01-04","to":"2027-01-10","date":[["A","2026-12-24T09:00","2027-01-08T09:00+01:00","2027-01-08T10:00+01:00","T",true]]},
  {"from":"2026-12-24","to":"2026-12-24","date":[]}]},
{"id":"F05","perche":"Prima data spostata PRIMA dell'inizio della serie: va trovata lo stesso (span_start).",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[{"scope":"one","occurrence":"2026-12-03T09:00","corpo":{"start":"2026-12-01T09:00+01:00","end":"2026-12-01T10:00+01:00"},"eventi":["A"],"guardata":["A","2026-12-03T09:00"]}],
 "serie":[{"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]},"eccezioni":{"2026-12-03T09:00":{"time":{"all_day":false,"start":"2026-12-01T09:00+01:00","end":"2026-12-01T10:00+01:00"}}}}],
 "prove":[{"from":"2026-11-30","to":"2026-12-02","date":[["A","2026-12-03T09:00","2026-12-01T09:00+01:00","2026-12-01T10:00+01:00","T",true]]}]},
{"id":"F06","perche":"Riportata com'era: l'eccezione sparisce.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[
  {"scope":"one","occurrence":"2026-12-24T09:00","corpo":{"title":"Natale","start":"2026-12-24T11:00+01:00","end":"2026-12-24T12:00+01:00"},"eventi":["A"],"guardata":["A","2026-12-24T09:00"]},
  {"scope":"one","occurrence":"2026-12-24T09:00","corpo":{"title":"T","start":"2026-12-24T09:00+01:00","end":"2026-12-24T10:00+01:00"},"eventi":["A"],"guardata":["A","2026-12-24T09:00"]}],
 "serie":[{"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}}],
 "prove":[{"from":"2026-12-24","to":"2026-12-24","date":[["A","2026-12-24T09:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00"]]}]},
{"id":"F07","perche":"Classe, ripetizione e invitati non si cambiano su una data sola.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[
  {"scope":"one","occurrence":"2026-12-24T09:00","corpo":{"class_id":"c2"},"errore":422},
  {"scope":"one","occurrence":"2026-12-24T09:00","corpo":{"recurrence":{"freq":"daily","interval":1}},"errore":422},
  {"scope":"one","occurrence":"2026-12-24T09:00","corpo":{"recurrence":null},"errore":422},
  {"scope":"one","occurrence":"2026-12-24T09:00","corpo":{"guest_ids":["u2"]},"errore":422}],
 "prove":[{"from":"2026-12-24","to":"2026-12-24","date":[["A","2026-12-24T09:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00"]]}]},
{"id":"F08","perche":"Chiavi che non esistono: ora diversa, giorno fuori serie, data eliminata, `occurrence` mancante.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[
  {"scope":"one","occurrence":"2026-12-24T10:00","corpo":{"title":"x"},"errore":404},
  {"scope":"one","occurrence":"2026-12-25T09:00","corpo":{"title":"x"},"errore":404},
  {"scope":"one","occurrence":"2026-12-24","corpo":{"title":"x"},"errore":404},
  {"scope":"one","corpo":{"title":"x"},"errore":422},
  {"metodo":"DELETE","scope":"one","occurrence":"2026-12-24T09:00"},
  {"scope":"one","occurrence":"2026-12-24T09:00","corpo":{"title":"x"},"errore":404},
  {"metodo":"DELETE","scope":"one","occurrence":"2026-12-24T09:00","errore":404}],
 "prove":[{"from":"2026-12-17","to":"2026-12-31","date":[["A","2026-12-17T09:00","2026-12-17T09:00+01:00","2026-12-17T10:00+01:00"],["A","2026-12-31T09:00","2026-12-31T09:00+01:00","2026-12-31T10:00+01:00"]]}]},
{"id":"F09","perche":"Da orario a tutto il giorno per una data sola: la chiave conserva la forma della serie.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[{"scope":"one","occurrence":"2026-12-24T09:00","corpo":{"all_day":true,"start_date":"2026-12-24","end_date":"2026-12-26"},"eventi":["A"],"guardata":["A","2026-12-24T09:00"]}],
 "prove":[{"from":"2026-12-26","to":"2026-12-26","date":[["A","2026-12-24T09:00","2026-12-24","2026-12-26","T",true]]}]}
]
```

### G. Eliminazioni

```json
[
{"id":"G01","perche":"Una data eliminata conta comunque in `count`: non ne nasce una in fondo.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"count":4}},
 "passi":[{"metodo":"DELETE","scope":"one","occurrence":"2026-12-10T09:00"}],
 "serie":[{"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"count":4},"eccezioni":{"2026-12-10T09:00":"eliminata"}}],
 "prove":[{"from":"2026-12-01","to":"2027-01-31","date":[["A","2026-12-03T09:00","2026-12-03T09:00+01:00","2026-12-03T10:00+01:00"],["A","2026-12-17T09:00","2026-12-17T09:00+01:00","2026-12-17T10:00+01:00"],["A","2026-12-24T09:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00"]]}]},
{"id":"G02","perche":"Eliminata la prima data: `start` della serie non si muove.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[{"metodo":"DELETE","scope":"one","occurrence":"2026-12-03T09:00"}],
 "serie":[{"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]},"eccezioni":{"2026-12-03T09:00":"eliminata"}}],
 "prove":[{"from":"2026-12-01","to":"2026-12-17","date":[["A","2026-12-10T09:00","2026-12-10T09:00+01:00","2026-12-10T10:00+01:00"],["A","2026-12-17T09:00","2026-12-17T09:00+01:00","2026-12-17T10:00+01:00"]]}]},
{"id":"G03","perche":"Eliminata l'ultima data rimasta: si elimina l'evento intero, senza aggiungere l'eccezione, così `restore` la riporta.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"count":2}},
 "passi":[
  {"metodo":"DELETE","scope":"one","occurrence":"2026-12-03T09:00"},
  {"metodo":"DELETE","scope":"one","occurrence":"2026-12-10T09:00","eliminato":true}]},
{"id":"G04","perche":"`following` da metà: la serie si chiude al giorno prima; `count` diventa `until`.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"count":10}},
 "passi":[{"metodo":"DELETE","scope":"following","occurrence":"2026-12-17T09:00"}],
 "serie":[{"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"until":"2026-12-16"}}],
 "prove":[{"from":"2026-12-01","to":"2027-02-28","date":[["A","2026-12-03T09:00","2026-12-03T09:00+01:00","2026-12-03T10:00+01:00"],["A","2026-12-10T09:00","2026-12-10T09:00+01:00","2026-12-10T10:00+01:00"]]}]},
{"id":"G05","perche":"`following` dalla prima data rimasta (la precedente è eliminata): evento eliminato, non una serie invisibile.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[
  {"metodo":"DELETE","scope":"one","occurrence":"2026-12-03T09:00"},
  {"metodo":"DELETE","scope":"following","occurrence":"2026-12-10T09:00","eliminato":true}]}
]
```

### H. `all`

```json
[
{"id":"H01","perche":"Titolo per tutta la serie: una data con un titolo proprio lo conserva.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[
  {"scope":"one","occurrence":"2026-12-17T09:00","corpo":{"title":"Speciale"},"eventi":["A"],"guardata":["A","2026-12-17T09:00"]},
  {"scope":"all","occurrence":"2026-12-24T09:00","corpo":{"title":"Nuovo"},"eventi":["A"],"guardata":["A","2026-12-24T09:00"]}],
 "serie":[{"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]},"eccezioni":{"2026-12-17T09:00":{"title":"Speciale"}}}],
 "prove":[{"from":"2026-12-10","to":"2026-12-24","date":[["A","2026-12-10T09:00","2026-12-10T09:00+01:00","2026-12-10T10:00+01:00","Nuovo"],["A","2026-12-17T09:00","2026-12-17T09:00+01:00","2026-12-17T10:00+01:00","Speciale",true],["A","2026-12-24T09:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00","Nuovo"]]}]},
{"id":"H02","perche":"Stessa cosa, ma partendo proprio dalla data speciale: quella che guardo prende quello che ho scritto.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[
  {"scope":"one","occurrence":"2026-12-17T09:00","corpo":{"title":"Speciale"},"eventi":["A"],"guardata":["A","2026-12-17T09:00"]},
  {"scope":"all","occurrence":"2026-12-17T09:00","corpo":{"title":"Nuovo"},"eventi":["A"],"guardata":["A","2026-12-17T09:00"]}],
 "serie":[{"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}}],
 "prove":[{"from":"2026-12-10","to":"2026-12-24","date":[["A","2026-12-10T09:00","2026-12-10T09:00+01:00","2026-12-10T10:00+01:00","Nuovo"],["A","2026-12-17T09:00","2026-12-17T09:00+01:00","2026-12-17T10:00+01:00","Nuovo"],["A","2026-12-24T09:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00","Nuovo"]]}]},
{"id":"H03","perche":"Titolo per tutta la serie: gli spostamenti singoli restano.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[
  {"scope":"one","occurrence":"2026-12-24T09:00","corpo":{"start":"2026-12-23T15:00+01:00","end":"2026-12-23T16:00+01:00"},"eventi":["A"],"guardata":["A","2026-12-24T09:00"]},
  {"scope":"all","occurrence":"2026-12-10T09:00","corpo":{"title":"Nuovo"},"eventi":["A"],"guardata":["A","2026-12-10T09:00"]}],
 "prove":[{"from":"2026-12-21","to":"2026-12-27","date":[["A","2026-12-24T09:00","2026-12-23T15:00+01:00","2026-12-23T16:00+01:00","Nuovo",true]]}]},
{"id":"H04","perche":"Nuova ora per tutta la serie: le date eliminate restano eliminate, i testi restano, gli spostamenti singoli si perdono. Le chiavi cambiano ora.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[
  {"metodo":"DELETE","scope":"one","occurrence":"2026-12-10T09:00"},
  {"scope":"one","occurrence":"2026-12-17T09:00","corpo":{"title":"Speciale"},"eventi":["A"],"guardata":["A","2026-12-17T09:00"]},
  {"scope":"one","occurrence":"2026-12-24T09:00","corpo":{"start":"2026-12-23T15:00+01:00","end":"2026-12-23T16:00+01:00"},"eventi":["A"],"guardata":["A","2026-12-24T09:00"]},
  {"scope":"all","occurrence":"2026-12-31T09:00","corpo":{"start":"2026-12-31T10:00+01:00","end":"2026-12-31T11:00+01:00"},"eventi":["A"],"guardata":["A","2026-12-31T10:00"]}],
 "serie":[{"id":"A","start":"2026-12-03T10:00+01:00","end":"2026-12-03T11:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]},"eccezioni":{"2026-12-10T10:00":"eliminata","2026-12-17T10:00":{"title":"Speciale"}}}],
 "prove":[{"from":"2026-12-01","to":"2026-12-31","date":[["A","2026-12-03T10:00","2026-12-03T10:00+01:00","2026-12-03T11:00+01:00"],["A","2026-12-17T10:00","2026-12-17T10:00+01:00","2026-12-17T11:00+01:00","Speciale",true],["A","2026-12-24T10:00","2026-12-24T10:00+01:00","2026-12-24T11:00+01:00"],["A","2026-12-31T10:00","2026-12-31T10:00+01:00","2026-12-31T11:00+01:00"]]}]},
{"id":"H05","perche":"Serie nata d'estate, ora cambiata guardando una data d'inverno: vale l'ora di orologio, non lo spostamento in millisecondi rispetto all'inizio.",
 "evento":{"all_day":false,"start":"2026-07-02T09:00+02:00","end":"2026-07-02T10:00+02:00","recurrence":{"freq":"weekly","interval":1}},
 "passi":[{"scope":"all","occurrence":"2026-12-24T09:00","corpo":{"start":"2026-12-24T10:00+01:00","end":"2026-12-24T11:00+01:00"},"eventi":["A"],"guardata":["A","2026-12-24T10:00"]}],
 "serie":[{"id":"A","start":"2026-07-02T10:00+02:00","end":"2026-07-02T11:00+02:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}}],
 "prove":[
  {"from":"2026-07-02","to":"2026-07-02","date":[["A","2026-07-02T10:00","2026-07-02T10:00+02:00","2026-07-02T11:00+02:00"]]},
  {"from":"2026-12-24","to":"2026-12-24","date":[["A","2026-12-24T10:00","2026-12-24T10:00+01:00","2026-12-24T11:00+01:00"]]}]},
{"id":"H06","perche":"Lun-mer-ven, il mercoledì trascinato a giovedì: si spostano tutti i giorni (mar-gio-sab).",
 "evento":{"all_day":false,"start":"2026-11-30T09:00+01:00","end":"2026-11-30T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["mo","we","fr"]}},
 "passi":[{"scope":"all","occurrence":"2026-12-09T09:00","corpo":{"start":"2026-12-10T09:00+01:00","end":"2026-12-10T10:00+01:00"},"eventi":["A"],"guardata":["A","2026-12-10T09:00"]}],
 "serie":[{"id":"A","start":"2026-12-01T09:00+01:00","end":"2026-12-01T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["tu","th","sa"]}}],
 "prove":[{"from":"2026-11-30","to":"2026-12-12","date":[["A","2026-12-01T09:00","2026-12-01T09:00+01:00","2026-12-01T10:00+01:00"],["A","2026-12-03T09:00","2026-12-03T09:00+01:00","2026-12-03T10:00+01:00"],["A","2026-12-05T09:00","2026-12-05T09:00+01:00","2026-12-05T10:00+01:00"],["A","2026-12-08T09:00","2026-12-08T09:00+01:00","2026-12-08T10:00+01:00"],["A","2026-12-10T09:00","2026-12-10T09:00+01:00","2026-12-10T10:00+01:00"],["A","2026-12-12T09:00","2026-12-12T09:00+01:00","2026-12-12T10:00+01:00"]]}]},
{"id":"H07","perche":"Un giorno più tardi con `until` sull'ultima data: `until` si sposta, non si perde una data.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"until":"2026-12-24"}},
 "passi":[{"scope":"all","occurrence":"2026-12-10T09:00","corpo":{"start":"2026-12-11T09:00+01:00","end":"2026-12-11T10:00+01:00"},"eventi":["A"],"guardata":["A","2026-12-11T09:00"]}],
 "serie":[{"id":"A","start":"2026-12-04T09:00+01:00","end":"2026-12-04T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["fr"],"until":"2026-12-25"}}],
 "prove":[{"from":"2026-12-01","to":"2027-01-31","date":[["A","2026-12-04T09:00","2026-12-04T09:00+01:00","2026-12-04T10:00+01:00"],["A","2026-12-11T09:00","2026-12-11T09:00+01:00","2026-12-11T10:00+01:00"],["A","2026-12-18T09:00","2026-12-18T09:00+01:00","2026-12-18T10:00+01:00"],["A","2026-12-25T09:00","2026-12-25T09:00+01:00","2026-12-25T10:00+01:00"]]}]},
{"id":"H08","perche":"Un giorno prima con `until` mercoledì 30: senza correzione nascerebbe una quinta data il 30.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"until":"2026-12-30"}},
 "passi":[{"scope":"all","occurrence":"2026-12-10T09:00","corpo":{"start":"2026-12-09T09:00+01:00","end":"2026-12-09T10:00+01:00"},"eventi":["A"],"guardata":["A","2026-12-09T09:00"]}],
 "serie":[{"id":"A","start":"2026-12-02T09:00+01:00","end":"2026-12-02T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["we"],"until":"2026-12-23"}}],
 "prove":[{"from":"2026-12-01","to":"2027-01-31","date":[["A","2026-12-02T09:00","2026-12-02T09:00+01:00","2026-12-02T10:00+01:00"],["A","2026-12-09T09:00","2026-12-09T09:00+01:00","2026-12-09T10:00+01:00"],["A","2026-12-16T09:00","2026-12-16T09:00+01:00","2026-12-16T10:00+01:00"],["A","2026-12-23T09:00","2026-12-23T09:00+01:00","2026-12-23T10:00+01:00"]]}]},
{"id":"H09","perche":"Ogni 2 settimane lunedì e domenica, domenica trascinata a lunedì: la coppia finirebbe in due settimane diverse, la regola non lo sa scrivere.",
 "evento":{"all_day":false,"start":"2026-11-30T09:00+01:00","end":"2026-11-30T10:00+01:00","recurrence":{"freq":"weekly","interval":2,"weekdays":["mo","su"]}},
 "passi":[{"scope":"all","occurrence":"2026-12-06T09:00","corpo":{"start":"2026-12-07T09:00+01:00","end":"2026-12-07T10:00+01:00"},"errore":422}],
 "prove":[{"from":"2026-11-30","to":"2026-12-20","date":[["A","2026-11-30T09:00","2026-11-30T09:00+01:00","2026-11-30T10:00+01:00"],["A","2026-12-06T09:00","2026-12-06T09:00+01:00","2026-12-06T10:00+01:00"],["A","2026-12-14T09:00","2026-12-14T09:00+01:00","2026-12-14T10:00+01:00"],["A","2026-12-20T09:00","2026-12-20T09:00+01:00","2026-12-20T10:00+01:00"]]}]},
{"id":"H10","perche":"Il 10 del mese (dal 10 febbraio 2027), il 10 marzo spostato al 30: diventa \"il 30\" (28 febbraio nel mese corto). Sommando 20 giorni all'inizio verrebbe il 2 marzo, 2 aprile…",
 "evento":{"all_day":false,"start":"2027-02-10T09:00+01:00","end":"2027-02-10T10:00+01:00","recurrence":{"freq":"monthly","interval":1}},
 "passi":[{"scope":"all","occurrence":"2027-03-10T09:00","corpo":{"start":"2027-03-30T09:00+02:00","end":"2027-03-30T10:00+02:00"},"eventi":["A"],"guardata":["A","2027-03-30T09:00"]}],
 "serie":[{"id":"A","start":"2027-02-28T09:00+01:00","end":"2027-02-28T10:00+01:00","recurrence":{"freq":"monthly","interval":1,"month_mode":"day","month_day":30}}],
 "prove":[{"from":"2027-02-01","to":"2027-05-31","date":[["A","2027-02-28T09:00","2027-02-28T09:00+01:00","2027-02-28T10:00+01:00"],["A","2027-03-30T09:00","2027-03-30T09:00+02:00","2027-03-30T10:00+02:00"],["A","2027-04-30T09:00","2027-04-30T09:00+02:00","2027-04-30T10:00+02:00"],["A","2027-05-30T09:00","2027-05-30T09:00+02:00","2027-05-30T10:00+02:00"]]}]},
{"id":"H11","perche":"Il 31 del mese, il 30 aprile (accorciato) spostato al 29: diventa \"il 29\". Togliendo un giorno all'inizio (30 gennaio) aprile resterebbe al 30.",
 "evento":{"all_day":false,"start":"2026-01-31T09:00+01:00","end":"2026-01-31T10:00+01:00","recurrence":{"freq":"monthly","interval":1}},
 "passi":[{"scope":"all","occurrence":"2026-04-30T09:00","corpo":{"start":"2026-04-29T09:00+02:00","end":"2026-04-29T10:00+02:00"},"eventi":["A"],"guardata":["A","2026-04-29T09:00"]}],
 "serie":[{"id":"A","start":"2026-01-29T09:00+01:00","end":"2026-01-29T10:00+01:00","recurrence":{"freq":"monthly","interval":1,"month_mode":"day","month_day":29}}],
 "prove":[{"from":"2026-01-01","to":"2026-05-31","date":[["A","2026-01-29T09:00","2026-01-29T09:00+01:00","2026-01-29T10:00+01:00"],["A","2026-02-28T09:00","2026-02-28T09:00+01:00","2026-02-28T10:00+01:00"],["A","2026-03-29T09:00","2026-03-29T09:00+02:00","2026-03-29T10:00+02:00"],["A","2026-04-29T09:00","2026-04-29T09:00+02:00","2026-04-29T10:00+02:00"],["A","2026-05-29T09:00","2026-05-29T09:00+02:00","2026-05-29T10:00+02:00"]]}]},
{"id":"H12","perche":"Secondo martedì (dal 14 luglio), l'11 agosto spostato a mercoledì 12: secondo mercoledì. Sommando un giorno all'inizio (15 luglio = terzo mercoledì) agosto andrebbe al 19.",
 "evento":{"all_day":false,"start":"2026-07-14T09:00+02:00","end":"2026-07-14T10:00+02:00","recurrence":{"freq":"monthly","interval":1,"month_mode":"nth_weekday"}},
 "passi":[{"scope":"all","occurrence":"2026-08-11T09:00","corpo":{"start":"2026-08-12T09:00+02:00","end":"2026-08-12T10:00+02:00"},"eventi":["A"],"guardata":["A","2026-08-12T09:00"]}],
 "serie":[{"id":"A","start":"2026-07-08T09:00+02:00","end":"2026-07-08T10:00+02:00","recurrence":{"freq":"monthly","interval":1,"month_mode":"nth_weekday"}}],
 "prove":[{"from":"2026-07-01","to":"2026-09-30","date":[["A","2026-07-08T09:00","2026-07-08T09:00+02:00","2026-07-08T10:00+02:00"],["A","2026-08-12T09:00","2026-08-12T09:00+02:00","2026-08-12T10:00+02:00"],["A","2026-09-09T09:00","2026-09-09T09:00+02:00","2026-09-09T10:00+02:00"]]}]},
{"id":"H13","perche":"Ultimo venerdì, il 25 dicembre spostato a giovedì 24, che NON è l'ultimo giovedì (31): diventa quarto giovedì.",
 "evento":{"all_day":false,"start":"2026-10-30T09:00+01:00","end":"2026-10-30T10:00+01:00","recurrence":{"freq":"monthly","interval":1,"month_mode":"last_weekday"}},
 "passi":[{"scope":"all","occurrence":"2026-12-25T09:00","corpo":{"start":"2026-12-24T09:00+01:00","end":"2026-12-24T10:00+01:00"},"eventi":["A"],"guardata":["A","2026-12-24T09:00"]}],
 "serie":[{"id":"A","start":"2026-10-22T09:00+02:00","end":"2026-10-22T10:00+02:00","recurrence":{"freq":"monthly","interval":1,"month_mode":"nth_weekday"}}],
 "prove":[{"from":"2026-10-01","to":"2027-01-31","date":[["A","2026-10-22T09:00","2026-10-22T09:00+02:00","2026-10-22T10:00+02:00"],["A","2026-11-26T09:00","2026-11-26T09:00+01:00","2026-11-26T10:00+01:00"],["A","2026-12-24T09:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00"],["A","2027-01-28T09:00","2027-01-28T09:00+01:00","2027-01-28T10:00+01:00"]]}]},
{"id":"H14","perche":"Ultimo venerdì, il 27 novembre spostato a giovedì 26, che è l'ultimo: resta \"ultimo\".",
 "evento":{"all_day":false,"start":"2026-10-30T09:00+01:00","end":"2026-10-30T10:00+01:00","recurrence":{"freq":"monthly","interval":1,"month_mode":"last_weekday"}},
 "passi":[{"scope":"all","occurrence":"2026-11-27T09:00","corpo":{"start":"2026-11-26T09:00+01:00","end":"2026-11-26T10:00+01:00"},"eventi":["A"],"guardata":["A","2026-11-26T09:00"]}],
 "serie":[{"id":"A","start":"2026-10-29T09:00+01:00","end":"2026-10-29T10:00+01:00","recurrence":{"freq":"monthly","interval":1,"month_mode":"last_weekday"}}],
 "prove":[{"from":"2026-10-01","to":"2026-12-31","date":[["A","2026-10-29T09:00","2026-10-29T09:00+01:00","2026-10-29T10:00+01:00"],["A","2026-11-26T09:00","2026-11-26T09:00+01:00","2026-11-26T10:00+01:00"],["A","2026-12-31T09:00","2026-12-31T09:00+01:00","2026-12-31T10:00+01:00"]]}]},
{"id":"H15","perche":"Si guarda una data spostata alle 10 e si scrive 11 per tutta la serie: tutte alle 11 (lo spostamento si misura dalla chiave, non dalle 10).",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[
  {"scope":"one","occurrence":"2026-12-24T09:00","corpo":{"start":"2026-12-24T10:00+01:00","end":"2026-12-24T11:00+01:00"},"eventi":["A"],"guardata":["A","2026-12-24T09:00"]},
  {"scope":"all","occurrence":"2026-12-24T09:00","corpo":{"start":"2026-12-24T11:00+01:00","end":"2026-12-24T12:00+01:00"},"eventi":["A"],"guardata":["A","2026-12-24T11:00"]}],
 "serie":[{"id":"A","start":"2026-12-03T11:00+01:00","end":"2026-12-03T12:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}}],
 "prove":[{"from":"2026-12-17","to":"2026-12-24","date":[["A","2026-12-17T11:00","2026-12-17T11:00+01:00","2026-12-17T12:00+01:00"],["A","2026-12-24T11:00","2026-12-24T11:00+01:00","2026-12-24T12:00+01:00"]]}]},
{"id":"H16","perche":"Allungare la serie non tocca eliminazioni e spostamenti.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"count":4}},
 "passi":[
  {"metodo":"DELETE","scope":"one","occurrence":"2026-12-10T09:00"},
  {"scope":"one","occurrence":"2026-12-17T09:00","corpo":{"start":"2026-12-18T09:00+01:00","end":"2026-12-18T10:00+01:00"},"eventi":["A"],"guardata":["A","2026-12-17T09:00"]},
  {"scope":"all","occurrence":"2026-12-24T09:00","corpo":{"recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"count":6}},"eventi":["A"],"guardata":["A","2026-12-24T09:00"]}],
 "serie":[{"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"count":6},"eccezioni":{"2026-12-10T09:00":"eliminata","2026-12-17T09:00":{"time":{"all_day":false,"start":"2026-12-18T09:00+01:00","end":"2026-12-18T10:00+01:00"}}}}],
 "prove":[{"from":"2026-12-01","to":"2027-01-31","date":[["A","2026-12-03T09:00","2026-12-03T09:00+01:00","2026-12-03T10:00+01:00"],["A","2026-12-17T09:00","2026-12-18T09:00+01:00","2026-12-18T10:00+01:00","T",true],["A","2026-12-24T09:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00"],["A","2026-12-31T09:00","2026-12-31T09:00+01:00","2026-12-31T10:00+01:00"],["A","2027-01-07T09:00","2027-01-07T09:00+01:00","2027-01-07T10:00+01:00"]]}]},
{"id":"H17","perche":"Aggiungere il lunedì: le date che esistono ancora conservano le loro eccezioni.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[
  {"metodo":"DELETE","scope":"one","occurrence":"2026-12-10T09:00"},
  {"scope":"all","occurrence":"2026-12-24T09:00","corpo":{"recurrence":{"freq":"weekly","interval":1,"weekdays":["mo","th"]}},"eventi":["A"],"guardata":["A","2026-12-24T09:00"]}],
 "serie":[{"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["mo","th"]},"eccezioni":{"2026-12-10T09:00":"eliminata"}}],
 "prove":[{"from":"2026-12-01","to":"2026-12-17","date":[["A","2026-12-03T09:00","2026-12-03T09:00+01:00","2026-12-03T10:00+01:00"],["A","2026-12-07T09:00","2026-12-07T09:00+01:00","2026-12-07T10:00+01:00"],["A","2026-12-14T09:00","2026-12-14T09:00+01:00","2026-12-14T10:00+01:00"],["A","2026-12-17T09:00","2026-12-17T09:00+01:00","2026-12-17T10:00+01:00"]]}]},
{"id":"H18","perche":"Togliere la ripetizione guardando il 17: resta un evento solo, il 17 (non il primo della serie).",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[{"scope":"all","occurrence":"2026-12-17T09:00","corpo":{"recurrence":null},"eventi":["A"],"guardata":["A",null]}],
 "serie":[{"id":"A","start":"2026-12-17T09:00+01:00","end":"2026-12-17T10:00+01:00","recurrence":null}],
 "prove":[{"from":"2026-12-01","to":"2027-01-31","date":[["A",null,"2026-12-17T09:00+01:00","2026-12-17T10:00+01:00"]]}]},
{"id":"H19","perche":"Un evento singolo che comincia a ripetersi; `scope` e `occurrence` non servono.",
 "evento":{"all_day":false,"start":"2026-12-24T09:00+01:00","end":"2026-12-24T10:00+01:00"},
 "passi":[{"corpo":{"recurrence":{"freq":"weekly","interval":1,"count":2}},"eventi":["A"],"guardata":["A","2026-12-24T09:00"]}],
 "serie":[{"id":"A","start":"2026-12-24T09:00+01:00","end":"2026-12-24T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"count":2}}],
 "prove":[{"from":"2026-12-01","to":"2027-01-31","date":[["A","2026-12-24T09:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00"],["A","2026-12-31T09:00","2026-12-31T09:00+01:00","2026-12-31T10:00+01:00"]]}]},
{"id":"H20","perche":"Solo il fuso: la data guardata conserva l'istante (9:00 a Zurigo = 3:00 a New York), le altre seguono New York. Le chiavi cambiano, l'eliminata resta eliminata.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[
  {"metodo":"DELETE","scope":"one","occurrence":"2026-12-10T09:00"},
  {"scope":"all","occurrence":"2026-12-24T09:00","corpo":{"tz":"America/New_York"},"eventi":["A"],"guardata":["A","2026-12-24T03:00"]}],
 "serie":[{"id":"A","start":"2026-12-03T03:00-05:00","end":"2026-12-03T04:00-05:00","tz":"America/New_York","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]},"eccezioni":{"2026-12-10T03:00":"eliminata"}}],
 "prove":[
  {"from":"2026-12-07","to":"2026-12-24","date":[["A","2026-12-17T03:00","2026-12-17T09:00+01:00","2026-12-17T10:00+01:00"],["A","2026-12-24T03:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00"]]},
  {"from":"2027-03-18","to":"2027-03-18","date":[["A","2027-03-18T03:00","2027-03-18T08:00+01:00","2027-03-18T09:00+01:00"]]}]},
{"id":"H21","perche":"Da orario a tutto il giorno.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[
  {"metodo":"DELETE","scope":"one","occurrence":"2026-12-10T09:00"},
  {"scope":"all","occurrence":"2026-12-24T09:00","corpo":{"all_day":true,"start_date":"2026-12-24","end_date":"2026-12-24"},"eventi":["A"],"guardata":["A","2026-12-24"]}],
 "serie":[{"id":"A","start_date":"2026-12-03","end_date":"2026-12-03","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]},"eccezioni":{"2026-12-10":"eliminata"}}],
 "prove":[{"from":"2026-12-01","to":"2026-12-24","date":[["A","2026-12-03","2026-12-03","2026-12-03"],["A","2026-12-17","2026-12-17","2026-12-17"],["A","2026-12-24","2026-12-24","2026-12-24"]]}]},
{"id":"H22","perche":"Solo la fine: cambia la durata di tutte.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[{"scope":"all","occurrence":"2026-12-24T09:00","corpo":{"end":"2026-12-24T10:30+01:00"},"eventi":["A"],"guardata":["A","2026-12-24T09:00"]}],
 "serie":[{"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:30+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}}],
 "prove":[{"from":"2026-12-03","to":"2026-12-10","date":[["A","2026-12-03T09:00","2026-12-03T09:00+01:00","2026-12-03T10:30+01:00"],["A","2026-12-10T09:00","2026-12-10T09:00+01:00","2026-12-10T10:30+01:00"]]}]},
{"id":"H23","perche":"Annuale 30 aprile spostato al 2 maggio, con `recurrence` rimandata com'era: cambia il mese.",
 "evento":{"all_day":true,"start_date":"2025-04-30","end_date":"2025-04-30","recurrence":{"freq":"yearly","interval":1}},
 "passi":[{"scope":"all","occurrence":"2026-04-30","corpo":{"start_date":"2026-05-02","end_date":"2026-05-02","recurrence":{"freq":"yearly","interval":1,"month_mode":"day","month_day":30}},"eventi":["A"],"guardata":["A","2026-05-02"]}],
 "serie":[{"id":"A","start_date":"2025-05-02","end_date":"2025-05-02","recurrence":{"freq":"yearly","interval":1,"month_mode":"day","month_day":2}}],
 "prove":[{"from":"2025-04-01","to":"2026-05-05","date":[["A","2025-05-02","2025-05-02","2025-05-02"],["A","2026-05-02","2026-05-02","2026-05-02"]]}]},
{"id":"H24","perche":"`recurrence` rimandata senza `month_day` o senza `weekdays` vuol dire \"come adesso\": \"il 31\" resta il 31 anche se la serie è nata il 30 aprile, e lun-mer-ven restano tre giorni.",
 "evento":{"all_day":false,"start":"2026-04-30T09:00+02:00","end":"2026-04-30T10:00+02:00","recurrence":{"freq":"monthly","interval":1,"month_mode":"day","month_day":31}},
 "altri":[{"all_day":false,"start":"2026-06-01T18:00+02:00","end":"2026-06-01T19:00+02:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["mo","we","fr"],"until":"2026-06-12"}}],
 "passi":[
  {"scope":"all","occurrence":"2026-06-30T09:00","corpo":{"title":"Nuovo","recurrence":{"freq":"monthly","interval":1,"month_mode":"day"}},"eventi":["A"],"guardata":["A","2026-06-30T09:00"]},
  {"id":"B","scope":"all","occurrence":"2026-06-03T18:00","corpo":{"recurrence":{"freq":"weekly","interval":1,"until":"2026-06-19"}},"eventi":["B"],"guardata":["B","2026-06-03T18:00"]}],
 "serie":[
  {"id":"A","start":"2026-04-30T09:00+02:00","end":"2026-04-30T10:00+02:00","recurrence":{"freq":"monthly","interval":1,"month_mode":"day","month_day":31}},
  {"id":"B","start":"2026-06-01T18:00+02:00","end":"2026-06-01T19:00+02:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["mo","we","fr"],"until":"2026-06-19"}}],
 "prove":[
  {"from":"2026-06-08","to":"2026-07-31","date":[["B","2026-06-08T18:00","2026-06-08T18:00+02:00","2026-06-08T19:00+02:00"],["B","2026-06-10T18:00","2026-06-10T18:00+02:00","2026-06-10T19:00+02:00"],["B","2026-06-12T18:00","2026-06-12T18:00+02:00","2026-06-12T19:00+02:00"],["B","2026-06-15T18:00","2026-06-15T18:00+02:00","2026-06-15T19:00+02:00"],["B","2026-06-17T18:00","2026-06-17T18:00+02:00","2026-06-17T19:00+02:00"],["B","2026-06-19T18:00","2026-06-19T18:00+02:00","2026-06-19T19:00+02:00"],["A","2026-06-30T09:00","2026-06-30T09:00+02:00","2026-06-30T10:00+02:00","Nuovo"],["A","2026-07-31T09:00","2026-07-31T09:00+02:00","2026-07-31T10:00+02:00","Nuovo"]]},
  {"from":"2026-05-01","to":"2026-05-31","date":[["A","2026-05-31T09:00","2026-05-31T09:00+02:00","2026-05-31T10:00+02:00","Nuovo"]]}]},
{"id":"H25","perche":"Orario cambiato senza dire quale data si guardava: rifiutato (altrimenti la serie comincerebbe da lì e il passato sparirebbe).",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[
  {"scope":"all","corpo":{"start":"2026-12-24T10:00+01:00","end":"2026-12-24T11:00+01:00"},"errore":422},
  {"scope":"all","corpo":{"title":"Nuovo"},"eventi":["A"],"guardata":null}],
 "prove":[{"from":"2026-12-03","to":"2026-12-03","date":[["A","2026-12-03T09:00","2026-12-03T09:00+01:00","2026-12-03T10:00+01:00","Nuovo"]]}]},
{"id":"H26","perche":"Da settimanale (dal 5 novembre) a \"quarto giovedì\" guardando il 24 dicembre: \"quarto\" si ricava dalla data guardata, non dall'inizio (primo giovedì).",
 "evento":{"all_day":false,"start":"2026-11-05T09:00+01:00","end":"2026-11-05T10:00+01:00","recurrence":{"freq":"weekly","interval":1}},
 "passi":[{"scope":"all","occurrence":"2026-12-24T09:00","corpo":{"recurrence":{"freq":"monthly","interval":1,"month_mode":"nth_weekday"}},"eventi":["A"],"guardata":["A","2026-12-24T09:00"]}],
 "serie":[{"id":"A","start":"2026-11-26T09:00+01:00","end":"2026-11-26T10:00+01:00","recurrence":{"freq":"monthly","interval":1,"month_mode":"nth_weekday"}}],
 "prove":[{"from":"2026-11-01","to":"2027-01-31","date":[["A","2026-11-26T09:00","2026-11-26T09:00+01:00","2026-11-26T10:00+01:00"],["A","2026-12-24T09:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00"],["A","2027-01-28T09:00","2027-01-28T09:00+01:00","2027-01-28T10:00+01:00"]]}]},
{"id":"H27","perche":"Accorciare fino a lasciare solo date eliminate: rifiutato.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[
  {"metodo":"DELETE","scope":"one","occurrence":"2026-12-03T09:00"},
  {"scope":"all","occurrence":"2026-12-10T09:00","corpo":{"recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"count":1}},"errore":422}],
 "prove":[{"from":"2026-12-01","to":"2026-12-10","date":[["A","2026-12-10T09:00","2026-12-10T09:00+01:00","2026-12-10T10:00+01:00"]]}]},
{"id":"H28","perche":"Una settimana più tardi: ogni data si sposta di sette giorni, la data guardata sta dove l'ho messa.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"count":4}},
 "passi":[{"scope":"all","occurrence":"2026-12-17T09:00","corpo":{"start":"2026-12-24T09:00+01:00","end":"2026-12-24T10:00+01:00"},"eventi":["A"],"guardata":["A","2026-12-24T09:00"]}],
 "serie":[{"id":"A","start":"2026-12-10T09:00+01:00","end":"2026-12-10T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"count":4}}],
 "prove":[{"from":"2026-12-01","to":"2027-01-31","date":[["A","2026-12-10T09:00","2026-12-10T09:00+01:00","2026-12-10T10:00+01:00"],["A","2026-12-17T09:00","2026-12-17T09:00+01:00","2026-12-17T10:00+01:00"],["A","2026-12-24T09:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00"],["A","2026-12-31T09:00","2026-12-31T09:00+01:00","2026-12-31T10:00+01:00"]]}]},
{"id":"H29","perche":"La serie prende un orario: i promemoria di una data sola contavano da mezzanotte, e lasciati lì suonerebbero nove ore dopo l'inizio.",
 "evento":{"all_day":true,"start_date":"2027-01-06","end_date":"2027-01-06","recurrence":{"freq":"weekly","interval":1,"weekdays":["we"],"count":4}},
 "passi":[
  {"scope":"one","occurrence":"2027-01-13","corpo":{"reminders":[-540]},"eventi":["A"],"guardata":["A","2027-01-13"]},
  {"scope":"all","occurrence":"2027-01-20","corpo":{"all_day":false,"start":"2027-01-20T11:00+01:00","end":"2027-01-20T12:00+01:00","reminders":[15]},"eventi":["A"],"guardata":["A","2027-01-20T11:00"]}],
 "serie":[{"id":"A","start":"2027-01-06T11:00+01:00","end":"2027-01-06T12:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["we"],"count":4},"eccezioni":{}}],
 "prove":[{"from":"2027-01-13","to":"2027-01-13","date":[["A","2027-01-13T11:00","2027-01-13T11:00+01:00","2027-01-13T12:00+01:00"]]}]},
{"id":"H30","perche":"Una data di tutto il giorno riprende l'orario della serie che si sposta: riprende anche i suoi promemoria.",
 "evento":{"all_day":false,"start":"2027-01-05T09:00+01:00","end":"2027-01-05T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["tu"],"count":4}},
 "passi":[
  {"scope":"one","occurrence":"2027-01-12T09:00","corpo":{"all_day":true,"start_date":"2027-01-12","end_date":"2027-01-12","reminders":[-540]},"eventi":["A"],"guardata":["A","2027-01-12T09:00"]},
  {"scope":"all","occurrence":"2027-01-19T09:00","corpo":{"start":"2027-01-19T11:00+01:00","end":"2027-01-19T12:00+01:00"},"eventi":["A"],"guardata":["A","2027-01-19T11:00"]}],
 "serie":[{"id":"A","start":"2027-01-05T11:00+01:00","end":"2027-01-05T12:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["tu"],"count":4},"eccezioni":{}}],
 "prove":[{"from":"2027-01-12","to":"2027-01-12","date":[["A","2027-01-12T11:00","2027-01-12T11:00+01:00","2027-01-12T12:00+01:00"]]}]},
{"id":"H31","perche":"Da una data di tutto il giorno i promemoria non si danno a una serie con orario: conterebbero da un altro momento.",
 "evento":{"all_day":false,"start":"2027-01-05T09:00+01:00","end":"2027-01-05T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["tu"],"count":4}},
 "passi":[
  {"scope":"one","occurrence":"2027-01-12T09:00","corpo":{"all_day":true,"start_date":"2027-01-12","end_date":"2027-01-12","reminders":[-540]},"eventi":["A"],"guardata":["A","2027-01-12T09:00"]},
  {"scope":"all","occurrence":"2027-01-12T09:00","corpo":{"reminders":[900]},"errore":422}],
 "prove":[{"from":"2027-01-19","to":"2027-01-19","date":[["A","2027-01-19T09:00","2027-01-19T09:00+01:00","2027-01-19T10:00+01:00"]]}]},
{"id":"H32","perche":"Una data con un orario suo non prende i promemoria dati poi alla serie di tutto il giorno: \"alle 9\" suonerebbe nove ore dopo che è cominciata.",
 "evento":{"all_day":true,"start_date":"2027-01-06","end_date":"2027-01-06","recurrence":{"freq":"weekly","interval":1,"weekdays":["we"],"count":4}},
 "passi":[
  {"scope":"one","occurrence":"2027-01-13","corpo":{"all_day":false,"start":"2027-01-13T10:00+01:00","end":"2027-01-13T11:00+01:00","reminders":[]},"eventi":["A"],"guardata":["A","2027-01-13"]},
  {"scope":"all","occurrence":"2027-01-20","corpo":{"reminders":[-540]},"eventi":["A"],"guardata":["A","2027-01-20"]}],
 "serie":[{"id":"A","start_date":"2027-01-06","end_date":"2027-01-06","recurrence":{"freq":"weekly","interval":1,"weekdays":["we"],"count":4},"eccezioni":{"2027-01-13":{"time":{"all_day":false,"start":"2027-01-13T10:00+01:00","end":"2027-01-13T11:00+01:00"},"reminders":[]}}}],
 "prove":[{"from":"2027-01-13","to":"2027-01-13","date":[["A","2027-01-13","2027-01-13T10:00+01:00","2027-01-13T11:00+01:00","T",true]]}]},
{"id":"H33","perche":"Tolti a tutta la serie i promemoria guardando una data di tutto il giorno, quella data resta senza anche quando la serie ne riceve altri.",
 "evento":{"all_day":false,"start":"2027-01-05T09:00+01:00","end":"2027-01-05T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["tu"],"count":4}},
 "passi":[
  {"scope":"one","occurrence":"2027-01-12T09:00","corpo":{"all_day":true,"start_date":"2027-01-12","end_date":"2027-01-12","reminders":[-540]},"eventi":["A"],"guardata":["A","2027-01-12T09:00"]},
  {"scope":"all","occurrence":"2027-01-12T09:00","corpo":{"reminders":[]},"eventi":["A"],"guardata":["A","2027-01-12T09:00"]},
  {"scope":"all","occurrence":"2027-01-19T09:00","corpo":{"reminders":[15]},"eventi":["A"],"guardata":["A","2027-01-19T09:00"]}],
 "serie":[{"id":"A","start":"2027-01-05T09:00+01:00","end":"2027-01-05T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["tu"],"count":4},"eccezioni":{"2027-01-12T09:00":{"time":{"all_day":true,"start_date":"2027-01-12","end_date":"2027-01-12"},"reminders":[]}}}],
 "prove":[{"from":"2027-01-12","to":"2027-01-12","date":[["A","2027-01-12T09:00","2027-01-12","2027-01-12","T",true]]}]},
{"id":"H34","perche":"Trascinata con Tutti la sola data con orario di una serie di tutto il giorno: la serie ne prende l'orario e anche i promemoria.",
 "evento":{"all_day":true,"start_date":"2027-01-06","end_date":"2027-01-06","reminders":[-540],"recurrence":{"freq":"weekly","interval":1,"weekdays":["we"],"count":4}},
 "passi":[
  {"scope":"one","occurrence":"2027-01-13","corpo":{"all_day":false,"start":"2027-01-13T10:00+01:00","end":"2027-01-13T11:00+01:00","reminders":[15]},"eventi":["A"],"guardata":["A","2027-01-13"]},
  {"scope":"all","occurrence":"2027-01-13","corpo":{"start":"2027-01-13T14:00+01:00","end":"2027-01-13T15:00+01:00"},"eventi":["A"],"guardata":["A","2027-01-13T14:00"]},
  {"scope":"one","occurrence":"2027-01-20T14:00","corpo":{"reminders":[15]},"eventi":["A"],"guardata":["A","2027-01-20T14:00"]}],
 "serie":[{"id":"A","start":"2027-01-06T14:00+01:00","end":"2027-01-06T15:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["we"],"count":4},"eccezioni":{}}],
 "prove":[{"from":"2027-01-20","to":"2027-01-20","date":[["A","2027-01-20T14:00","2027-01-20T14:00+01:00","2027-01-20T15:00+01:00"]]}]},
{"id":"H35","perche":"Una serie di tutto il giorno prende un orario senza che si dica dei promemoria: resta senza, quelli di prima suonerebbero ad appuntamento finito.",
 "evento":{"all_day":true,"start_date":"2027-01-06","end_date":"2027-01-06","reminders":[-540],"recurrence":{"freq":"weekly","interval":1,"weekdays":["we"],"count":4}},
 "passi":[
  {"scope":"all","occurrence":"2027-01-06","corpo":{"all_day":false,"start":"2027-01-06T08:00+01:00","end":"2027-01-06T09:00+01:00"},"eventi":["A"],"guardata":["A","2027-01-06T08:00"]},
  {"scope":"one","occurrence":"2027-01-13T08:00","corpo":{"reminders":[]},"eventi":["A"],"guardata":["A","2027-01-13T08:00"]}],
 "serie":[{"id":"A","start":"2027-01-06T08:00+01:00","end":"2027-01-06T09:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["we"],"count":4},"eccezioni":{}}],
 "prove":[{"from":"2027-01-13","to":"2027-01-13","date":[["A","2027-01-13T08:00","2027-01-13T08:00+01:00","2027-01-13T09:00+01:00"]]}]},
{"id":"H36","perche":"Lo stesso per una data sola: diventa di tutto il giorno senza dire dei promemoria, e non eredita quelli della serie con orario.",
 "evento":{"all_day":false,"start":"2027-01-05T09:00+01:00","end":"2027-01-05T10:00+01:00","reminders":[15],"recurrence":{"freq":"weekly","interval":1,"weekdays":["tu"],"count":4}},
 "passi":[{"scope":"one","occurrence":"2027-01-12T09:00","corpo":{"all_day":true,"start_date":"2027-01-12","end_date":"2027-01-12"},"eventi":["A"],"guardata":["A","2027-01-12T09:00"]}],
 "serie":[{"id":"A","start":"2027-01-05T09:00+01:00","end":"2027-01-05T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["tu"],"count":4},"eccezioni":{"2027-01-12T09:00":{"time":{"all_day":true,"start_date":"2027-01-12","end_date":"2027-01-12"},"reminders":[]}}}],
 "prove":[{"from":"2027-01-12","to":"2027-01-12","date":[["A","2027-01-12T09:00","2027-01-12","2027-01-12","T",true]]}]},
{"id":"H37","perche":"Quella data torna com'era: riprende anche i promemoria della serie, e non è più un'eccezione.",
 "evento":{"all_day":false,"start":"2027-01-05T09:00+01:00","end":"2027-01-05T10:00+01:00","reminders":[15],"recurrence":{"freq":"weekly","interval":1,"weekdays":["tu"],"count":4}},
 "passi":[
  {"scope":"one","occurrence":"2027-01-12T09:00","corpo":{"all_day":true,"start_date":"2027-01-12","end_date":"2027-01-12","reminders":[-540]},"eventi":["A"],"guardata":["A","2027-01-12T09:00"]},
  {"scope":"one","occurrence":"2027-01-12T09:00","corpo":{"all_day":false,"start":"2027-01-12T09:00+01:00","end":"2027-01-12T10:00+01:00"},"eventi":["A"],"guardata":["A","2027-01-12T09:00"]}],
 "serie":[{"id":"A","start":"2027-01-05T09:00+01:00","end":"2027-01-05T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["tu"],"count":4},"eccezioni":{}}],
 "prove":[{"from":"2027-01-12","to":"2027-01-12","date":[["A","2027-01-12T09:00","2027-01-12T09:00+01:00","2027-01-12T10:00+01:00"]]}]}
]
```

### I. `following`

```json
[
{"id":"I01","perche":"10 volte, da qui in avanti alla quarta: 3 + 7, non 3 + 10.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"count":10}},
 "passi":[{"scope":"following","occurrence":"2026-12-24T09:00","corpo":{"title":"Nuovo"},"eventi":["A","B"],"guardata":["B","2026-12-24T09:00"]}],
 "serie":[
  {"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"until":"2026-12-23"}},
  {"id":"B","start":"2026-12-24T09:00+01:00","end":"2026-12-24T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"count":7}}],
 "prove":[{"from":"2026-12-01","to":"2027-03-31","date":[["A","2026-12-03T09:00","2026-12-03T09:00+01:00","2026-12-03T10:00+01:00"],["A","2026-12-10T09:00","2026-12-10T09:00+01:00","2026-12-10T10:00+01:00"],["A","2026-12-17T09:00","2026-12-17T09:00+01:00","2026-12-17T10:00+01:00"],["B","2026-12-24T09:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00","Nuovo"],["B","2026-12-31T09:00","2026-12-31T09:00+01:00","2026-12-31T10:00+01:00","Nuovo"],["B","2027-01-07T09:00","2027-01-07T09:00+01:00","2027-01-07T10:00+01:00","Nuovo"],["B","2027-01-14T09:00","2027-01-14T09:00+01:00","2027-01-14T10:00+01:00","Nuovo"],["B","2027-01-21T09:00","2027-01-21T09:00+01:00","2027-01-21T10:00+01:00","Nuovo"],["B","2027-01-28T09:00","2027-01-28T09:00+01:00","2027-01-28T10:00+01:00","Nuovo"],["B","2027-02-04T09:00","2027-02-04T09:00+01:00","2027-02-04T10:00+01:00","Nuovo"]]}]},
{"id":"I02","perche":"Il 31 del mese, da qui in avanti dal 30 aprile (accorciato): maggio resta il 31.",
 "evento":{"all_day":false,"start":"2026-01-31T09:00+01:00","end":"2026-01-31T10:00+01:00","recurrence":{"freq":"monthly","interval":1}},
 "passi":[{"scope":"following","occurrence":"2026-04-30T09:00","corpo":{"title":"Nuovo"},"eventi":["A","B"],"guardata":["B","2026-04-30T09:00"]}],
 "serie":[
  {"id":"A","start":"2026-01-31T09:00+01:00","end":"2026-01-31T10:00+01:00","recurrence":{"freq":"monthly","interval":1,"month_mode":"day","month_day":31,"until":"2026-04-29"}},
  {"id":"B","start":"2026-04-30T09:00+02:00","end":"2026-04-30T10:00+02:00","recurrence":{"freq":"monthly","interval":1,"month_mode":"day","month_day":31}}],
 "prove":[{"from":"2026-03-01","to":"2026-07-31","date":[["A","2026-03-31T09:00","2026-03-31T09:00+02:00","2026-03-31T10:00+02:00"],["B","2026-04-30T09:00","2026-04-30T09:00+02:00","2026-04-30T10:00+02:00","Nuovo"],["B","2026-05-31T09:00","2026-05-31T09:00+02:00","2026-05-31T10:00+02:00","Nuovo"],["B","2026-06-30T09:00","2026-06-30T09:00+02:00","2026-06-30T10:00+02:00","Nuovo"],["B","2026-07-31T09:00","2026-07-31T09:00+02:00","2026-07-31T10:00+02:00","Nuovo"]]}]},
{"id":"I03","perche":"29 febbraio, da qui in avanti dal 28 febbraio 2027: nel 2028 torna il 29.",
 "evento":{"all_day":true,"start_date":"2024-02-29","end_date":"2024-02-29","recurrence":{"freq":"yearly","interval":1}},
 "passi":[{"scope":"following","occurrence":"2027-02-28","corpo":{"title":"Nuovo"},"eventi":["A","B"],"guardata":["B","2027-02-28"]}],
 "serie":[
  {"id":"A","start_date":"2024-02-29","end_date":"2024-02-29","recurrence":{"freq":"yearly","interval":1,"month_mode":"day","month_day":29,"until":"2027-02-27"}},
  {"id":"B","start_date":"2027-02-28","end_date":"2027-02-28","recurrence":{"freq":"yearly","interval":1,"month_mode":"day","month_day":29}}],
 "prove":[{"from":"2027-02-01","to":"2028-03-06","date":[["B","2027-02-28","2027-02-28","2027-02-28","Nuovo"],["B","2028-02-29","2028-02-29","2028-02-29","Nuovo"]]}]},
{"id":"I04","perche":"Da una data spostata e rinominata, cambiando solo il luogo: la serie nuova resta giovedì alle 9 col titolo della serie; quella data conserva spostamento e titolo.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[
  {"scope":"one","occurrence":"2026-12-24T09:00","corpo":{"title":"Natale","start":"2026-12-23T15:00+01:00","end":"2026-12-23T16:00+01:00"},"eventi":["A"],"guardata":["A","2026-12-24T09:00"]},
  {"scope":"following","occurrence":"2026-12-24T09:00","corpo":{"location":"Aula 2"},"eventi":["A","B"],"guardata":["B","2026-12-24T09:00"]}],
 "serie":[
  {"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"until":"2026-12-23"}},
  {"id":"B","start":"2026-12-24T09:00+01:00","end":"2026-12-24T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]},"eccezioni":{"2026-12-24T09:00":{"title":"Natale","time":{"all_day":false,"start":"2026-12-23T15:00+01:00","end":"2026-12-23T16:00+01:00"}}}}],
 "prove":[{"from":"2026-12-17","to":"2026-12-31","date":[["A","2026-12-17T09:00","2026-12-17T09:00+01:00","2026-12-17T10:00+01:00"],["B","2026-12-24T09:00","2026-12-23T15:00+01:00","2026-12-23T16:00+01:00","Natale",true],["B","2026-12-31T09:00","2026-12-31T09:00+01:00","2026-12-31T10:00+01:00"]]}]},
{"id":"I05","perche":"Le date già eliminate più avanti restano eliminate nella serie nuova.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[
  {"metodo":"DELETE","scope":"one","occurrence":"2026-12-31T09:00"},
  {"scope":"following","occurrence":"2026-12-17T09:00","corpo":{"title":"Nuovo"},"eventi":["A","B"],"guardata":["B","2026-12-17T09:00"]}],
 "serie":[
  {"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"until":"2026-12-16"}},
  {"id":"B","start":"2026-12-17T09:00+01:00","end":"2026-12-17T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]},"eccezioni":{"2026-12-31T09:00":"eliminata"}}],
 "prove":[{"from":"2026-12-10","to":"2027-01-07","date":[["A","2026-12-10T09:00","2026-12-10T09:00+01:00","2026-12-10T10:00+01:00"],["B","2026-12-17T09:00","2026-12-17T09:00+01:00","2026-12-17T10:00+01:00","Nuovo"],["B","2026-12-24T09:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00","Nuovo"],["B","2027-01-07T09:00","2027-01-07T09:00+01:00","2027-01-07T10:00+01:00","Nuovo"]]}]},
{"id":"I06","perche":"Sulla prima data equivale ad `all`: stesso id, una sola serie.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[{"scope":"following","occurrence":"2026-12-03T09:00","corpo":{"title":"Nuovo"},"eventi":["A"],"guardata":["A","2026-12-03T09:00"]}],
 "serie":[{"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}}],
 "prove":[{"from":"2026-12-03","to":"2026-12-10","date":[["A","2026-12-03T09:00","2026-12-03T09:00+01:00","2026-12-03T10:00+01:00","Nuovo"],["A","2026-12-10T09:00","2026-12-10T09:00+01:00","2026-12-10T10:00+01:00","Nuovo"]]}]},
{"id":"I07","perche":"Anche quando tutte le date precedenti sono eliminate: niente serie invisibili.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[
  {"metodo":"DELETE","scope":"one","occurrence":"2026-12-03T09:00"},
  {"metodo":"DELETE","scope":"one","occurrence":"2026-12-10T09:00"},
  {"scope":"following","occurrence":"2026-12-17T09:00","corpo":{"title":"Nuovo"},"eventi":["A"],"guardata":["A","2026-12-17T09:00"]}],
 "serie":[{"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]},"eccezioni":{"2026-12-03T09:00":"eliminata","2026-12-10T09:00":"eliminata"}}],
 "prove":[{"from":"2026-12-01","to":"2026-12-24","date":[["A","2026-12-17T09:00","2026-12-17T09:00+01:00","2026-12-17T10:00+01:00","Nuovo"],["A","2026-12-24T09:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00","Nuovo"]]}]},
{"id":"I08","perche":"Nuovo giorno e nuova ora da qui in avanti, con `until`: stesso numero di date rimaste.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"until":"2027-01-07"}},
 "passi":[{"scope":"following","occurrence":"2026-12-24T09:00","corpo":{"start":"2026-12-25T10:00+01:00","end":"2026-12-25T11:00+01:00"},"eventi":["A","B"],"guardata":["B","2026-12-25T10:00"]}],
 "serie":[
  {"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"until":"2026-12-23"}},
  {"id":"B","start":"2026-12-25T10:00+01:00","end":"2026-12-25T11:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["fr"],"until":"2027-01-08"}}],
 "prove":[{"from":"2026-12-01","to":"2027-01-31","date":[["A","2026-12-03T09:00","2026-12-03T09:00+01:00","2026-12-03T10:00+01:00"],["A","2026-12-10T09:00","2026-12-10T09:00+01:00","2026-12-10T10:00+01:00"],["A","2026-12-17T09:00","2026-12-17T09:00+01:00","2026-12-17T10:00+01:00"],["B","2026-12-25T10:00","2026-12-25T10:00+01:00","2026-12-25T11:00+01:00"],["B","2027-01-01T10:00","2027-01-01T10:00+01:00","2027-01-01T11:00+01:00"],["B","2027-01-08T10:00","2027-01-08T10:00+01:00","2027-01-08T11:00+01:00"]]}]},
{"id":"I09","perche":"La nuova prima data cade prima della divisione: le date vecchie restano, quelle nuove si aggiungono. Nessuna regola speciale.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"count":5}},
 "passi":[{"scope":"following","occurrence":"2026-12-24T09:00","corpo":{"start":"2026-12-11T09:00+01:00","end":"2026-12-11T10:00+01:00"},"eventi":["A","B"],"guardata":["B","2026-12-11T09:00"]}],
 "serie":[
  {"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"until":"2026-12-23"}},
  {"id":"B","start":"2026-12-11T09:00+01:00","end":"2026-12-11T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["fr"],"count":2}}],
 "prove":[{"from":"2026-12-01","to":"2027-01-31","date":[["A","2026-12-03T09:00","2026-12-03T09:00+01:00","2026-12-03T10:00+01:00"],["A","2026-12-10T09:00","2026-12-10T09:00+01:00","2026-12-10T10:00+01:00"],["B","2026-12-11T09:00","2026-12-11T09:00+01:00","2026-12-11T10:00+01:00"],["A","2026-12-17T09:00","2026-12-17T09:00+01:00","2026-12-17T10:00+01:00"],["B","2026-12-18T09:00","2026-12-18T09:00+01:00","2026-12-18T10:00+01:00"]]}]},
{"id":"I10","perche":"Ogni 2 settimane lun e ven, da qui in avanti da un venerdì: le settimane attive restano le stesse.",
 "evento":{"all_day":false,"start":"2026-11-30T09:00+01:00","end":"2026-11-30T10:00+01:00","recurrence":{"freq":"weekly","interval":2,"weekdays":["mo","fr"]}},
 "passi":[{"scope":"following","occurrence":"2026-12-18T09:00","corpo":{"title":"Nuovo"},"eventi":["A","B"],"guardata":["B","2026-12-18T09:00"]}],
 "serie":[
  {"id":"A","start":"2026-11-30T09:00+01:00","end":"2026-11-30T10:00+01:00","recurrence":{"freq":"weekly","interval":2,"weekdays":["mo","fr"],"until":"2026-12-17"}},
  {"id":"B","start":"2026-12-18T09:00+01:00","end":"2026-12-18T10:00+01:00","recurrence":{"freq":"weekly","interval":2,"weekdays":["mo","fr"]}}],
 "prove":[{"from":"2026-11-30","to":"2027-01-15","date":[["A","2026-11-30T09:00","2026-11-30T09:00+01:00","2026-11-30T10:00+01:00"],["A","2026-12-04T09:00","2026-12-04T09:00+01:00","2026-12-04T10:00+01:00"],["A","2026-12-14T09:00","2026-12-14T09:00+01:00","2026-12-14T10:00+01:00"],["B","2026-12-18T09:00","2026-12-18T09:00+01:00","2026-12-18T10:00+01:00","Nuovo"],["B","2026-12-28T09:00","2026-12-28T09:00+01:00","2026-12-28T10:00+01:00","Nuovo"],["B","2027-01-01T09:00","2027-01-01T09:00+01:00","2027-01-01T10:00+01:00","Nuovo"],["B","2027-01-11T09:00","2027-01-11T09:00+01:00","2027-01-11T10:00+01:00","Nuovo"],["B","2027-01-15T09:00","2027-01-15T09:00+01:00","2027-01-15T10:00+01:00","Nuovo"]]}]},
{"id":"I11","perche":"Da qui in avanti proprio dal giorno del salto dell'ora: la serie nuova è ancora \"alle 2:30\", non alle 3:30.",
 "evento":{"all_day":false,"start":"2026-03-27T02:30+01:00","end":"2026-03-27T03:30+01:00","recurrence":{"freq":"daily","interval":1}},
 "passi":[{"scope":"following","occurrence":"2026-03-29T02:30","corpo":{"title":"Nuovo"},"eventi":["A","B"],"guardata":["B","2026-03-29T02:30"]}],
 "serie":[
  {"id":"A","start":"2026-03-27T02:30+01:00","end":"2026-03-27T03:30+01:00","recurrence":{"freq":"daily","interval":1,"until":"2026-03-28"}},
  {"id":"B","start":"2026-03-29T03:30+02:00","end":"2026-03-29T04:30+02:00","start_local":"2026-03-29T02:30","end_local":"2026-03-29T03:30","recurrence":{"freq":"daily","interval":1}}],
 "prove":[{"from":"2026-03-28","to":"2026-03-30","date":[["A","2026-03-28T02:30","2026-03-28T02:30+01:00","2026-03-28T03:30+01:00"],["B","2026-03-29T02:30","2026-03-29T03:30+02:00","2026-03-29T04:30+02:00","Nuovo"],["B","2026-03-30T02:30","2026-03-30T02:30+02:00","2026-03-30T03:30+02:00","Nuovo"]]}]},
{"id":"I12","perche":"Togliere la ripetizione da qui in avanti: la serie si chiude e resta questa data.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[{"scope":"following","occurrence":"2026-12-17T09:00","corpo":{"recurrence":null},"eventi":["A","B"],"guardata":["B",null]}],
 "serie":[
  {"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"until":"2026-12-16"}},
  {"id":"B","start":"2026-12-17T09:00+01:00","end":"2026-12-17T10:00+01:00","recurrence":null}],
 "prove":[{"from":"2026-12-01","to":"2027-01-31","date":[["A","2026-12-03T09:00","2026-12-03T09:00+01:00","2026-12-03T10:00+01:00"],["A","2026-12-10T09:00","2026-12-10T09:00+01:00","2026-12-10T10:00+01:00"],["B",null,"2026-12-17T09:00+01:00","2026-12-17T10:00+01:00"]]}]},
{"id":"I13","perche":"Da settimanale a mensile da qui in avanti: \"il 24\".",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[{"scope":"following","occurrence":"2026-12-24T09:00","corpo":{"recurrence":{"freq":"monthly","interval":1}},"eventi":["A","B"],"guardata":["B","2026-12-24T09:00"]}],
 "serie":[
  {"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"until":"2026-12-23"}},
  {"id":"B","start":"2026-12-24T09:00+01:00","end":"2026-12-24T10:00+01:00","recurrence":{"freq":"monthly","interval":1,"month_mode":"day","month_day":24}}],
 "prove":[{"from":"2026-12-01","to":"2027-02-28","date":[["A","2026-12-03T09:00","2026-12-03T09:00+01:00","2026-12-03T10:00+01:00"],["A","2026-12-10T09:00","2026-12-10T09:00+01:00","2026-12-10T10:00+01:00"],["A","2026-12-17T09:00","2026-12-17T09:00+01:00","2026-12-17T10:00+01:00"],["B","2026-12-24T09:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00"],["B","2027-01-24T09:00","2027-01-24T09:00+01:00","2027-01-24T10:00+01:00"],["B","2027-02-24T09:00","2027-02-24T09:00+01:00","2027-02-24T10:00+01:00"]]}]},
{"id":"I14","perche":"`until` prima della data guardata: rifiutato, la serie resta com'era.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[{"scope":"following","occurrence":"2026-12-24T09:00","corpo":{"recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"until":"2026-12-20"}},"errore":422}],
 "prove":[{"from":"2026-12-24","to":"2026-12-24","date":[["A","2026-12-24T09:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00"]]}]},
{"id":"I15","perche":"Dopo la divisione la vecchia serie non conosce più le date successive; la nuova sì.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[
  {"scope":"following","occurrence":"2026-12-24T09:00","corpo":{"title":"Nuovo"},"eventi":["A","B"],"guardata":["B","2026-12-24T09:00"]},
  {"scope":"one","occurrence":"2026-12-31T09:00","corpo":{"title":"x"},"errore":404},
  {"id":"B","scope":"one","occurrence":"2026-12-31T09:00","corpo":{"title":"Capodanno"},"eventi":["B"],"guardata":["B","2026-12-31T09:00"]}],
 "prove":[{"from":"2026-12-17","to":"2026-12-31","date":[["A","2026-12-17T09:00","2026-12-17T09:00+01:00","2026-12-17T10:00+01:00"],["B","2026-12-24T09:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00","Nuovo"],["B","2026-12-31T09:00","2026-12-31T09:00+01:00","2026-12-31T10:00+01:00","Capodanno",true]]}]},
{"id":"I16","perche":"Due divisioni di seguito, poi `all` sull'ultima: le altre non si muovono.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[
  {"scope":"following","occurrence":"2026-12-17T09:00","corpo":{"title":"Due"},"eventi":["A","B"],"guardata":["B","2026-12-17T09:00"]},
  {"id":"B","scope":"following","occurrence":"2026-12-31T09:00","corpo":{"title":"Tre"},"eventi":["B","C"],"guardata":["C","2026-12-31T09:00"]},
  {"id":"C","scope":"all","occurrence":"2027-01-07T09:00","corpo":{"start":"2027-01-07T18:00+01:00","end":"2027-01-07T19:00+01:00"},"eventi":["C"],"guardata":["C","2027-01-07T18:00"]}],
 "serie":[
  {"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"until":"2026-12-16"}},
  {"id":"B","start":"2026-12-17T09:00+01:00","end":"2026-12-17T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"until":"2026-12-30"}},
  {"id":"C","start":"2026-12-31T18:00+01:00","end":"2026-12-31T19:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}}],
 "prove":[{"from":"2026-12-10","to":"2027-01-07","date":[["A","2026-12-10T09:00","2026-12-10T09:00+01:00","2026-12-10T10:00+01:00"],["B","2026-12-17T09:00","2026-12-17T09:00+01:00","2026-12-17T10:00+01:00","Due"],["B","2026-12-24T09:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00","Due"],["C","2026-12-31T18:00","2026-12-31T18:00+01:00","2026-12-31T19:00+01:00","Tre"],["C","2027-01-07T18:00","2027-01-07T18:00+01:00","2027-01-07T19:00+01:00","Tre"]]}]}
]
```

### L. Invitati

```json
[
{"id":"L01","perche":"Le risposte tornano `pending` solo se cambiano orario o giorni, e mai per una data sola, per i testi o per la fine della serie.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","guests":[{"user_id":"u2","status":"accepted"},{"user_id":"u3","status":"declined"}],"recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"count":6}},
 "passi":[
  {"scope":"one","occurrence":"2026-12-10T09:00","corpo":{"start":"2026-12-11T09:00+01:00","end":"2026-12-11T10:00+01:00"},"eventi":["A"],"guardata":["A","2026-12-10T09:00"],"guests":{"A":["u2:accepted","u3:declined"]}},
  {"scope":"all","occurrence":"2026-12-17T09:00","corpo":{"title":"Nuovo"},"eventi":["A"],"guardata":["A","2026-12-17T09:00"],"guests":{"A":["u2:accepted","u3:declined"]}},
  {"scope":"all","occurrence":"2026-12-17T09:00","corpo":{"recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"count":8}},"eventi":["A"],"guardata":["A","2026-12-17T09:00"],"guests":{"A":["u2:accepted","u3:declined"]}},
  {"scope":"following","occurrence":"2026-12-31T09:00","corpo":{"start":"2026-12-31T10:00+01:00","end":"2026-12-31T11:00+01:00"},"eventi":["A","B"],"guardata":["B","2026-12-31T10:00"],"guests":{"A":["u2:accepted","u3:declined"],"B":["u2:pending","u3:pending"]}},
  {"scope":"all","occurrence":"2026-12-17T09:00","corpo":{"start":"2026-12-17T08:00+01:00","end":"2026-12-17T09:00+01:00"},"eventi":["A"],"guardata":["A","2026-12-17T08:00"],"guests":{"B":["u2:pending","u3:pending"],"A":["u2:pending","u3:pending"]}}],
 "serie":[
  {"id":"A","start":"2026-12-03T08:00+01:00","end":"2026-12-03T09:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"until":"2026-12-30"}},
  {"id":"B","start":"2026-12-31T10:00+01:00","end":"2026-12-31T11:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"count":4}}],
 "prove":[{"from":"2026-12-01","to":"2027-01-31","date":[["A","2026-12-03T08:00","2026-12-03T08:00+01:00","2026-12-03T09:00+01:00","Nuovo"],["A","2026-12-10T08:00","2026-12-10T08:00+01:00","2026-12-10T09:00+01:00","Nuovo"],["A","2026-12-17T08:00","2026-12-17T08:00+01:00","2026-12-17T09:00+01:00","Nuovo"],["A","2026-12-24T08:00","2026-12-24T08:00+01:00","2026-12-24T09:00+01:00","Nuovo"],["B","2026-12-31T10:00","2026-12-31T10:00+01:00","2026-12-31T11:00+01:00","Nuovo"],["B","2027-01-07T10:00","2027-01-07T10:00+01:00","2027-01-07T11:00+01:00","Nuovo"],["B","2027-01-14T10:00","2027-01-14T10:00+01:00","2027-01-14T11:00+01:00","Nuovo"],["B","2027-01-21T10:00","2027-01-21T10:00+01:00","2027-01-21T11:00+01:00","Nuovo"]]}]},
{"id":"L02","perche":"Cambiare gli invitati conserva le risposte di chi resta; `following` li cambia solo da lì in avanti.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","guests":[{"user_id":"u2","status":"accepted"},{"user_id":"u3","status":"tentative"}],"recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[{"scope":"following","occurrence":"2026-12-24T09:00","corpo":{"guest_ids":["u2","u4"]},"eventi":["A","B"],"guardata":["B","2026-12-24T09:00"],"guests":{"A":["u2:accepted","u3:tentative"],"B":["u2:accepted","u4:pending"]}}],
 "serie":[
  {"id":"A","start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"until":"2026-12-23"}},
  {"id":"B","start":"2026-12-24T09:00+01:00","end":"2026-12-24T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}}],
 "prove":[{"from":"2026-12-24","to":"2026-12-24","date":[["B","2026-12-24T09:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00"]]}]}
]
```

### N. Prossima data

```json
[
{"id":"N01","perche":"In corso: vale ancora. Appena finita: la successiva.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "prossima":[
  {"adesso":"2026-12-24T09:30+01:00","data":["A","2026-12-24T09:00","2026-12-24T09:00+01:00","2026-12-24T10:00+01:00"]},
  {"adesso":"2026-12-24T10:00+01:00","data":["A","2026-12-31T09:00","2026-12-31T09:00+01:00","2026-12-31T10:00+01:00"]},
  {"adesso":"2020-01-01T00:00+01:00","data":["A","2026-12-03T09:00","2026-12-03T09:00+01:00","2026-12-03T10:00+01:00"]}]},
{"id":"N02","perche":"Serie finita: l'ultima data rimasta (il 24 è eliminato).",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"],"count":4}},
 "passi":[{"metodo":"DELETE","scope":"one","occurrence":"2026-12-24T09:00"}],
 "prossima":[{"adesso":"2027-03-01T00:00+01:00","data":["A","2026-12-17T09:00","2026-12-17T09:00+01:00","2026-12-17T10:00+01:00"]}]},
{"id":"N03","perche":"La successiva è eliminata; una più lontana è stata anticipata e viene prima.",
 "evento":{"all_day":false,"start":"2026-12-03T09:00+01:00","end":"2026-12-03T10:00+01:00","recurrence":{"freq":"weekly","interval":1,"weekdays":["th"]}},
 "passi":[
  {"metodo":"DELETE","scope":"one","occurrence":"2026-12-31T09:00"},
  {"scope":"one","occurrence":"2027-01-14T09:00","corpo":{"start":"2027-01-02T09:00+01:00","end":"2027-01-02T10:00+01:00"},"eventi":["A"],"guardata":["A","2027-01-14T09:00"]}],
 "prossima":[
  {"adesso":"2026-12-24T12:00+01:00","data":["A","2027-01-14T09:00","2027-01-02T09:00+01:00","2027-01-02T10:00+01:00"]},
  {"adesso":"2027-01-02T12:00+01:00","data":["A","2027-01-07T09:00","2027-01-07T09:00+01:00","2027-01-07T10:00+01:00"]}]},
{"id":"N04","perche":"Tutto il giorno: oggi vale fino a mezzanotte nel fuso dell'evento.",
 "evento":{"all_day":true,"start_date":"2026-12-24","end_date":"2026-12-25","recurrence":{"freq":"yearly","interval":1}},
 "prossima":[
  {"adesso":"2026-12-25T23:59+01:00","data":["A","2026-12-24","2026-12-24","2026-12-25"]},
  {"adesso":"2026-12-26T00:00+01:00","data":["A","2027-12-24","2027-12-24","2027-12-25"]}]}
]
```
