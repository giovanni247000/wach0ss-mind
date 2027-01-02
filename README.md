<p align="center"><img src="site/icona.png" width="128" height="128" alt=""></p>

<h1 align="center">Wach0ss - Mind</h1>

<p align="center"><strong>File, calendario e musica condivisi, su un computer che è tuo.</strong></p>

<p align="center">
  <a href="https://giovanni247000.github.io/wach0ss-mind/">Sito</a> ·
  <a href="docs/INSTALLAZIONE.md">Installazione</a> ·
  <a href="docs/Wach0ss-Mind-Guida.pdf">Guida in PDF</a> ·
  <a href="https://giovanni247000.github.io/wach0ss-mind/assistenza.html">Assistenza</a> ·
  <a href="#english">English</a>
</p>

<p align="center"><a href="https://github.com/giovanni247000/wach0ss-mind/actions/workflows/prove.yml"><img src="https://github.com/giovanni247000/wach0ss-mind/actions/workflows/prove.yml/badge.svg" alt="Prove"></a></p>

Qui c'è il **server**: un programma gratuito che gira su un Raspberry Pi, un mini PC o un vecchio portatile con Linux. Le persone che inviti lo usano dall'app per iPhone
[Wach0ss - Mind](https://apps.apple.com/app/id6851924038), gratis sull'App Store, da qualunque computer con il browser e, su un Mac, anche [dal Finder](docs/INSTALLAZIONE.md#mind-nel-finder-sul-mac).
I file restano a casa tua: niente abbonamenti, niente pubblicità, niente servizi di altri in mezzo.

## Installazione

Un comando solo, nel terminale del computer Linux:

```bash
git clone https://github.com/giovanni247000/wach0ss-mind.git && sudo bash wach0ss-mind/install.sh
```

Dice che cosa sta per fare, aspetta la tua conferma e alla fine mostra un codice QR: inquadralo con l'app, scegli nome e password, e amministri il server. Senza iPhone si fa lo stesso dal
browser, all'indirizzo scritto sotto il codice.

- **Che cosa serve**: Raspberry Pi 3, 4 o 5, oppure un PC, con Raspberry Pi OS, Debian o Ubuntu **a 64 bit**. Con un altro Linux si può usare [Docker](docs/INSTALLAZIONE.md#con-docker).
- **Un disco esterno**, per i file o per le copie di sicurezza: collegalo quando vuoi e apri la pagina «Dischi» dal browser. Lo prepara Mind, e ci sposta i file da solo.
- **L'app** vuole un iPhone con iOS 26.1 o successivo, cioè dall'iPhone 11 in poi; quella per Mac, macOS 26 o successivo. La pagina web, un browser aggiornato.
- **«git: command not found»**: prima `sudo apt update && sudo apt install -y git`.

Per aggiornare, dalla stessa cartella:

```bash
git -C wach0ss-mind pull && sudo bash wach0ss-mind/install.sh
```

Se la versione nuova non va, con questo torni a quella di prima:

```bash
sudo /opt/nass/precedente/deploy/install.sh
```

Per eliminarlo con tutti i file, senza lasciare tracce. Prima dice che cosa sta per togliere, e va avanti solo se scrivi ELIMINA:

```bash
git -C wach0ss-mind pull && sudo bash wach0ss-mind/elimina.sh
```

La [guida all'installazione](docs/INSTALLAZIONE.md) spiega anche come raggiungerlo da fuori casa, fare le copie di sicurezza, rimetterle, spostare i file, cambiare computer, e che cosa fare se qualcosa non va.

## Che cosa fa

- **Un archivio, tante sistemazioni.** I file sono di tutti quelli che possono vederli, ma ognuno li tiene nelle proprie cartelle. Li tengono insieme le **classi**, che crea chi amministra:
  cerchi «Fatture» e le trovi tutte, dovunque ciascuno le abbia messe.
- **Sottoclassi**, se servono: Fatture può dividersi in Fornitori, Utenze e Affitto. Caricando un file classe e sottoclasse si scelgono sempre; una cartella le può avere già, e allora si chiede solo se sono giuste.
- **Permessi** persona per persona e classe per classe: solo guardare, aggiungere, modificare i propri o quelli di tutti, eliminare.
- **Calendario condiviso** con classi proprie, inviti, ripetizioni e promemoria. Un impegno privato agli altri appare come «Occupato».
- **Spese e abbonamenti**: chi ha speso, chi ha contribuito e quanto tocca a ciascuno, i totali del mese, dell'anno e di sempre, i prossimi rinnovi con un avviso sull'iPhone. Chi le vede lo sceglie chi amministra, classe per classe.
- **Avvisi**: chi amministra scrive a tutti o a chi sceglie, e l'avviso arriva come notifica sugli iPhone, normale o urgente. Ognuno può anche farsi dire quando qualcuno carica un file, e chi è stato.
  Per farli arrivare subito anche ad app chiusa c'è [un passo in più](docs/INSTALLAZIONE.md#avvisi-e-notifiche).
- **Musica**: album, artisti e playlist dai brani dell'archivio, anche a telefono bloccato e senza rete.
- **Dal computer**, nel browser: lo stesso archivio, lo stesso calendario, le stesse spese, la stessa musica. I file e le cartelle si trascinano dentro, e si scaricano anche tutti insieme.
  Ognuno può scegliere un tema con il suo sfondo.
- **Su iPhone**: app File, menu Condividi, widget, Siri e Comandi Rapidi, scansioni, notifiche, dodici temi.
- **Su Mac**: le tue cartelle stanno nella barra laterale del Finder, come quelle di iCloud. Apri, modifichi e salvi con i programmi di sempre, e tutto torna sul server da solo.
  L'app è nell'App Store del Mac; se lì non c'è ancora, Apple la sta finendo di verificare. [Come si collega](docs/INSTALLAZIONE.md#mind-nel-finder-sul-mac).
- **Dischi**: chi amministra li gestisce dal browser. Li prepara, li collega e li scollega, ci sposta i file di Mind, ci fa una copia di sicurezza ogni notte, o ne importa il contenuto.
- **Sul server**: anteprime di foto, video e PDF, cestino, ripristino delle copie, esportazione di tutto in cartelle normali.

Sottoclassi e spese ci sono dalla versione 1.2 dell'app per iPhone, gli avvisi dalla 1.4. Con quelle di prima tutto il resto continua a funzionare, e le spese si usano dal browser.
Dalla 1.4, quando nell'App Store esce una versione nuova, l'app chiede di aggiornarla prima di continuare.

## Il comando `nass`

Sul server si chiama `nass`. `nass aiuto` elenca tutto; questi sono i più usati:

| | |
|---|---|
| `sudo nass stato` | È acceso? Indirizzi, spazio, ultima copia |
| `sudo nass codice` | Il codice QR per la prima configurazione |
| `sudo nass collega` | Il codice QR per collegare un altro iPhone |
| `sudo nass invito nome-utente` | Un invito nuovo, anche per chi ha dimenticato la password |
| `sudo nass copia /mnt/copia` | Copia di sicurezza su un altro disco |
| `sudo nass esporta /mnt/copia/esportati` | Tutti i file in cartelle normali, con i loro nomi |

## Usarlo fuori casa

Senza aprire porte sul router ci sono due strade, e la guida ha i comandi pronti da incollare:

- **[Una rete privata come Tailscale](docs/INSTALLAZIONE.md#raggiungerlo-da-fuori-casa)**: la più semplice, e nessuno in mezzo può leggere ciò che passa. Va installata anche sugli iPhone.
- **[Un tunnel di Cloudflare](docs/INSTALLAZIONE.md#un-tunnel-di-cloudflare)**, se hai un dominio lì: sugli iPhone non si installa altro.

## Com'è fatto

Node.js e SQLite, senza nessuna libreria esterna; le anteprime le fanno ffmpeg, libvips e Poppler, installati con apt. Il traffico è sempre cifrato, e l'app riconosce il server dalla sua
impronta. Le prove girano a ogni modifica su Ubuntu e Debian, x64 e arm64, e comprendono un'installazione intera.

Per dargli un'occhiata senza installarlo, con Node 24.7 o successivo: parte un server con persone, file e appuntamenti inventati, e la sua pagina web.

```bash
git clone https://github.com/giovanni247000/wach0ss-mind.git
cd wach0ss-mind/server && npm run prova
```

```bash
cd wach0ss-mind/server && npm test
```

| | |
|---|---|
| `server/` | il programma, la pagina web, gli script di installazione e le prove |
| `docs/API.md` | come parlano il server, l'app e la pagina web |
| `docs/RICORRENZE.md` | le regole degli appuntamenti che si ripetono |
| `site/` | le pagine di [giovanni247000.github.io/wach0ss-mind](https://giovanni247000.github.io/wach0ss-mind/) |

## Licenza

© 2026 Giovanni Rocco, tutti i diritti riservati. Il server si può scaricare, installare e usare gratis, a casa e al lavoro. Non si può ridistribuire, vendere o pubblicare modificato senza
permesso. È offerto così com'è, senza garanzie: [LICENSE](LICENSE).

## English

Wach0ss - Mind is a file archive, a shared calendar, an expense book and a music library for a home or a small office. This is the **server**, a free program for Linux; people use it from
the iPhone app [Wach0ss - Mind](https://apps.apple.com/app/id6851924038), free on the App Store, from any computer's web browser and, on a Mac, from the Finder. Files stay on your own
computer: no subscriptions, no ads, no third-party services. The apps, the web page, the server and the guide are in Italian. The iPhone app needs iOS 26.1 or later (iPhone 11 or newer);
the Mac app needs macOS 26 or later, and comes to the Mac App Store as soon as Apple has reviewed it.

On a Raspberry Pi 3, 4 or 5, or on a PC, with 64-bit Raspberry Pi OS, Debian or Ubuntu:

```bash
git clone https://github.com/giovanni247000/wach0ss-mind.git && sudo bash wach0ss-mind/install.sh
```

It says what it is about to do, asks for your confirmation and, at the end, shows a QR code to scan with the app, and the address to open in a browser. External disks, for files or backups,
are set up later from the web page. To update it, from the same folder: `git -C wach0ss-mind pull && sudo bash wach0ss-mind/install.sh`.
To remove it with all its files, leaving nothing behind: `git -C wach0ss-mind pull && sudo bash wach0ss-mind/elimina.sh`.

[Support](https://giovanni247000.github.io/wach0ss-mind/assistenza.html) · [Privacy policy](https://giovanni247000.github.io/wach0ss-mind/privacy-en.html) ·
© 2026 Giovanni Rocco, all rights reserved: free to install and use, not to redistribute. See [LICENSE](LICENSE).
