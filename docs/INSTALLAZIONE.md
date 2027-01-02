# Installare Wach0ss - Mind

Questa guida è per chi sa aprire un terminale e copiare un comando, non per chi lo fa di mestiere. Per l'installazione serve circa mezz'ora. Il resto si legge quando serve:
[da fuori casa](#raggiungerlo-da-fuori-casa), [copie di sicurezza](#copie-di-sicurezza), [aggiornamenti](#aggiornare), [un altro computer](#cambiare-computer), [problemi](#se-qualcosa-non-va).

Sul server il programma si chiama `nass`: è il comando che scriverai nel terminale.

## Che cosa serve

- **Un computer sempre acceso**: un Raspberry Pi 4 o 5 (va bene anche il 3), un mini PC o un vecchio portatile, con Raspberry Pi OS, Debian o Ubuntu **a 64 bit**. Con un altro Linux si può
  usare [Docker](#con-docker).
- **Un SSD per i file.** La scheda SD va bene per il sistema, non per i file: a forza di scriverci si consuma, e quando si rompe non avvisa.
  Una chiavetta va bene per provare, non per tenerci i file di tutti.
- **Un secondo disco per le copie di sicurezza.** Qualunque disco si può rompere, da un giorno all'altro. Se i file stanno in un posto solo, quel giorno sono persi.
- **Un cavo di rete** tra il computer e il router. Con il Wi-Fi funziona, ma è più lento.
- **Per ogni persona un iPhone con iOS 26.1 o successivo**, cioè dall'iPhone 11 in poi, **oppure un computer** con un browser aggiornato. L'app è solo per iPhone.

Con un Raspberry Pi usa il suo alimentatore ufficiale: se la corrente non basta, i dischi USB si scollegano da soli.

Un portatile si addormenta quando chiudi lo schermo, e un computer con il desktop anche da solo, se per un po' nessuno lo usa. Mentre dorme Mind non risponde. Per tenerlo sveglio:

```bash
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target
```

Per tornare com'era basta lo stesso comando con `unmask` al posto di `mask`.

Se parti da un Raspberry Pi nuovo, prepara la scheda con il programma Raspberry Pi Imager: scegli «Raspberry Pi OS Lite (64-bit)» e, nelle impostazioni, dai un nome al computer, crea il
tuo utente e attiva SSH. Poi, dal terminale del tuo computer, entri così (`pi` e `nas` sono l'utente e il nome che hai scelto):

```bash
ssh pi@nas.local
```

## Un disco per i file

Se i file possono stare sul disco del sistema, perché è un SSD capiente, salta questo passo.

**Dal browser**, che è la strada più semplice, il disco lo prepara Mind. Adesso basta collegarlo: installa Mind, fai [la prima configurazione](#la-prima-configurazione), poi dal browser apri
«Dischi». Il disco è lì: premi «Usa questo disco…», scegli «Per i file di Mind» e conferma. Mind lo prepara, ci sposta i suoi file e da quel momento usa quello: il disco deve restare sempre
collegato.

Se il disco contiene già qualcosa, la pagina dice che cosa. Per cancellarlo premi «Altro» e «Cancella tutto e usalo per Mind…»: ti chiede la password e, se il disco era collegato da un po', di
staccarlo e riattaccarlo, per avere la certezza che sia proprio quello. Un disco che sta dentro il computer da lì si prepara solo se è vuoto: altrimenti si fa dal terminale.

**Dal terminale**, se preferisci fare da te o se usi [Docker](#con-docker), i passi sono quattro.

> **Attenzione.** Preparare un disco cancella tutto ciò che contiene. Controlla due volte di aver scelto quello giusto.

**1. Trova il disco.** Collegalo e scrivi:

```bash
lsblk -o NAME,SIZE,MODEL,FSTYPE,MOUNTPOINT
```

I dischi hanno nomi come `sda` o `nvme0n1`, e le loro partizioni nomi come `sda1` o `nvme0n1p1`. Il tuo lo riconosci dalla dimensione e dal modello. Qui sotto è `sda`: metti il nome giusto. Se
nell'ultima colonna una sua partizione ha una cartella, prima scollegala, per esempio con `sudo umount /dev/sda1`.

**2. Formattalo** in ext4, il formato di Linux. FAT, exFAT e NTFS per i file di Mind non vanno bene: se manca la corrente mentre il server scrive, si possono rovinare.

```bash
sudo apt install parted
sudo parted --script /dev/sda mklabel gpt mkpart nass ext4 0% 100%
sudo mkfs.ext4 -L nass /dev/sda1
```

**3. Fallo collegare a ogni accensione.** Crea la cartella in cui apparirà e leggi il suo codice, l'UUID:

```bash
sudo mkdir -p /mnt/disco
sudo blkid -s UUID -o value /dev/sda1
```

Apri l'elenco dei dischi con `sudo nano /etc/fstab` e aggiungi in fondo questa riga, con il codice che hai letto:

```
UUID=il-codice-che-hai-letto  /mnt/disco  ext4  defaults,noatime,errors=remount-ro,nofail,x-systemd.device-timeout=30  0  2
```

`nofail` è importante: senza, il giorno in cui il disco è scollegato il computer non si accende più. `errors=remount-ro` ferma il disco al primo errore grave, invece di continuare a scriverci
sopra: Mind se ne accorge, lo fa controllare e riparte.

**4. Controlla** che funzioni:

```bash
sudo systemctl daemon-reload
sudo mount -a
findmnt /mnt/disco
```

L'ultimo comando deve mostrare una riga con il disco. Se non mostra nulla, c'è un errore in `/etc/fstab`.

## Installazione

Sul server basta un comando, che scarica Mind da GitHub e lo installa:

```bash
git clone https://github.com/giovanni247000/wach0ss-mind.git && sudo bash wach0ss-mind/install.sh
```

Per ora i file stanno sul disco del sistema, in `/var/lib/nass`: il disco per loro lo scegli dopo, dal browser. Se invece l'hai già preparato dal terminale, aggiungi `--dati` e la cartella:

```bash
git clone https://github.com/giovanni247000/wach0ss-mind.git && sudo bash wach0ss-mind/install.sh --dati /mnt/disco/nass
```

Se risponde «git: command not found», prima installa git, poi ripeti il comando:

```bash
sudo apt update && sudo apt install -y git
```

Se invece è `sudo` che manca, o dice che non sei tra chi può usarlo, è perché installando Debian hai scelto una password per `root`. Basta una volta: entra come `root`, aggiungi il tuo utente
(qui `anna`), poi esci del tutto e rientra:

```bash
su -
apt update && apt install -y sudo git && adduser anna sudo
```

Lo script dice che cosa sta per fare e aspetta la tua conferma. Installa i programmi per le anteprime di foto, video, musica e PDF e quelli per preparare i dischi, Node.js se manca, e Mind; crea
l'archivio, il servizio che parte insieme al computer e un aiutante che lavora sui dischi quando lo chiedi dal browser. In fondo può scrivere una o più righe «Da fare», con ciò che non può
decidere da solo.

Se si interrompe scrive il comando per ripartire da ciò che manca. È la seconda parte di quello di prima, con le stesse opzioni: `sudo bash wach0ss-mind/install.sh`. Con `git clone` si
fermerebbe subito, perché la cartella c'è già.

Alla fine mostra un codice QR. Il programma sta in `/opt/nass`; la cartella `wach0ss-mind` tienila, serve per [aggiornare](#aggiornare).

## La prima configurazione

1. Sull'iPhone apri Mind, tocca «Collega il mio server» e inquadra il codice QR. L'iPhone deve essere nella stessa rete del server.
2. Scegli il nome del server, il tuo nome utente e una password lunga. Chi si collega per primo amministra il server.
3. Scegli se partire con alcune classi già pronte: si possono cambiare o eliminare quando vuoi.

Il codice QR si è chiuso? `sudo nass codice` ne mostra uno nuovo.

**Il browser** di un computer va bene lo stesso, anche senza iPhone: apri l'indirizzo scritto sotto il codice QR, che è simile a `https://192.168.1.20:8443`. Avvisa che la connessione non è
privata: è perché il certificato l'ha fatto il tuo server, e il browser non lo conosce. La connessione è cifrata lo stesso. Per avere la certezza che a rispondere sia proprio lui, confronta
l'impronta SHA-256 mostrata dal browser con quella che scrive `sudo nass impronta`.

**I dischi** si scelgono da lì, alla voce «Dischi»: uno [per i file](#un-disco-per-i-file), un altro per le [copie di sicurezza](#copie-di-sicurezza).

**Le classi** decidono chi vede che cosa. Ogni file ne ha una o più, e i permessi si danno per classe, persona per persona: guardare, aggiungere, modificare, eliminare. In una classe
condivisa chi ha il permesso vede i file di tutti; in una classe «Personale» ognuno vede soltanto i propri.

> Chi amministra il server può aprire tutti i file, anche quelli personali degli altri. Ditevelo prima di cominciare.

**Le altre persone** si aggiungono dall'app, in Altro › Amministrazione › Utenti, oppure dal browser. Alla fine c'è un invito: un codice QR da inquadrare, o un messaggio da mandare in una chat.
Vale sette giorni e si usa una volta sola. La password la sceglie chi lo riceve.

## Raggiungerlo da fuori casa

In casa l'iPhone trova il server da solo. Da fuori serve una strada, e poi un indirizzo da scrivere in Altro › Amministrazione › Accesso da fuori casa (nel browser: Impostazioni). Gli iPhone
già collegati lo imparano da soli la prima volta che sono in casa.

### Tailscale, consigliata

È una rete privata tra i tuoi dispositivi: sul router non si apre nulla, e per tutti gli altri il server non esiste. Per pochi utenti è gratuita.

1. Sul server:

   ```bash
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up
   ```

   Il secondo comando mostra un indirizzo: aprilo e accedi, o crea un account.
2. Installa l'app Tailscale su ogni iPhone e su ogni computer che userà Mind da fuori casa, e invita nella rete le altre persone dal sito di Tailscale.
3. Nell'elenco dei dispositivi, sul sito di Tailscale, copia il nome del server, che finisce con `.ts.net`. Lì accanto disattiva anche la scadenza della chiave («Disable key expiry»):
   altrimenti dopo qualche mese il server si scollega.
4. In Mind scrivi il nome con la porta: `https://nas.nome-rete.ts.net:8443`.

Anche **WireGuard** e **ZeroTier** vanno bene. L'indirizzo da scrivere è quello del server in quella rete, per esempio `https://10.8.0.1:8443`.

### Un nome pubblico e una porta aperta

Il server si raggiunge da Internet attraverso il router. Non serve installare nulla sugli iPhone, ma chiunque può provare a entrare: servono password lunghe, e Mind e il sistema vanno tenuti
aggiornati. Dopo alcuni tentativi sbagliati Mind fa aspettare sempre di più.

1. Procurati un nome che segua l'indirizzo di casa tua anche quando cambia. Molti router lo offrono, alla voce «DNS dinamico».
2. Nel router assegna al server un indirizzo fisso, e inoltra al server la porta TCP 8443.
3. In Mind scrivi il nome con la porta: `https://casa.esempio.it:8443`.

Se da fuori non risponde, può darsi che il tuo operatore non dia un indirizzo pubblico, come succede spesso con le connessioni mobili e alcune in fibra. Lo si può chiedere, oppure si usa Tailscale.

Qui un certificato pubblico non serve: l'app riconosce il server dalla sua impronta. È utile solo per aprire Mind dal browser senza avvisi. Si ottiene gratis così, dopo aver inoltrato al server
anche la porta 80, che servirà pure ai rinnovi:

```bash
sudo apt install certbot
sudo certbot certonly --standalone -d casa.esempio.it --deploy-hook /opt/nass/deploy/certificato.sh
```

Poi in `/etc/nass/nass.env` togli il `#` davanti a `NASS_TLS_CERT` e `NASS_TLS_KEY`, e riavvia con `sudo systemctl restart nass`. Ai rinnovi pensa certbot.

### Un tunnel di Cloudflare

Per chi ha già un dominio su Cloudflare: sul router non si apre nulla, e sugli iPhone non si installa altro. La pagina di accesso però la vede chiunque, e ciò che passa si apre sui computer di Cloudflare,
quindi in teoria lo possono leggere: dillo anche a chi inviti. Inoltre i piani normali [non sono pensati](https://www.cloudflare.com/service-specific-terms-application-services/) per film, musica e grandi quantità di file: se
ne passano molti, Cloudflare può limitarli.

1. Sul server installa [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/).
2. Incolla questo, con il tuo nome nella seconda riga. Nel terminale compare un indirizzo: aprilo, accedi a Cloudflare e scegli il dominio di quel nome, poi va avanti da solo. L'accesso e il tunnel
   sono soltanto per Mind: se ne hai altri, restano come sono.

   ```bash
   sudo bash -e <<'FINE'
   NOME=mind.esempio.it
   QUI=/etc/mind-cloudflare
   mkdir -p $QUI && cd $QUI
   export HOME=$QUI TUNNEL_ORIGIN_CERT=$QUI/.cloudflared/cert.pem
   [ -s $TUNNEL_ORIGIN_CERT ] || cloudflared tunnel login </dev/null
   PORTA=$(sed -n 's/^NASS_HTTP_PORT=//p' /etc/nass/nass.env)
   if [ -z "$PORTA" ]; then
     PORTA=18443
     if ss -ltn | grep -q ":$PORTA "; then echo "La porta $PORTA è già usata"; exit 1; fi
     echo "NASS_HTTP_PORT=$PORTA" >> /etc/nass/nass.env
     systemctl restart nass
   fi
   [ -f mind.json ] || cloudflared tunnel create --credentials-file $QUI/mind.json ${NOME//./-}
   ID=$(grep -oE '[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}' mind.json | head -n 1)
   DNS=$(cloudflared tunnel route dns $ID $NOME 2>&1) || { echo "$DNS"; exit 1; }
   case $DNS in *"$NOME."*)
     cloudflared tunnel delete $ID || true
     rm -f mind.json $TUNNEL_ORIGIN_CERT
     echo "Nella pagina di Cloudflare hai scelto un altro dominio. Incolla di nuovo tutto e scegli quello di $NOME"
     exit 1 ;;
   esac
   printf 'tunnel: %s\ncredentials-file: %s/mind.json\ningress:\n  - hostname: %s\n    service: http://127.0.0.1:%s\n  - service: http_status:404\n' $ID $QUI $NOME $PORTA > mind.yml
   printf '[Unit]\nDescription=Mind da fuori casa, con Cloudflare\nWants=network-online.target\nAfter=network-online.target\n\n[Service]\nType=notify\nTimeoutStartSec=60\nExecStart=%s --no-autoupdate --config %s/mind.yml tunnel run\nRestart=always\nRestartSec=5\n\n[Install]\nWantedBy=multi-user.target\n' "$(command -v cloudflared)" $QUI > /etc/systemd/system/mind-cloudflare.service
   systemctl daemon-reload
   systemctl enable mind-cloudflare
   systemctl restart mind-cloudflare
   echo "Fatto: https://$NOME"
   FINE
   ```

3. In Mind, in Impostazioni › Accesso da fuori casa, scrivi `https://mind.esempio.it`.

Davanti a questo nome non mettere Cloudflare Access: l'app non può superare la sua pagina. Per toglierlo dal server c'è il comando qui sotto; il tunnel e il nome restano nel tuo account finché non li
elimini da lì.

```bash
sudo systemctl disable --now mind-cloudflare; sudo rm -r /etc/mind-cloudflare /etc/systemd/system/mind-cloudflare.service
```

### Un proxy inverso

È la strada di chi ha già un sito web, con il suo certificato, **su questo stesso computer**. Per il resto vale ciò che è scritto qui sopra: la pagina di accesso la vede chiunque.

1. In `/etc/nass/nass.env` togli il `#` davanti a `NASS_HTTP_PORT=8080`, e riavvia con `sudo systemctl restart nass`.
2. Inoltra un nome a `http://127.0.0.1:8080`. Il proxy deve aggiungere `X-Forwarded-For`, altrimenti quando qualcuno sbaglia troppe volte la password restano fuori tutti, e non deve limitare la
   dimensione dei file.
3. In Mind scrivi il nome: `https://nass.esempio.it`.

Con Caddy basta questo:

```
nass.esempio.it {
    reverse_proxy 127.0.0.1:8080
}
```

Con nginx, dentro il blocco `server` che ha già il certificato:

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    client_max_body_size 0;
    proxy_request_buffering off;
    proxy_buffering off;
    proxy_read_timeout 1h;
}
```

## Avvisi e notifiche

Chi amministra può scrivere un avviso a tutti o a chi sceglie, dalla pagina «Avvisi» nel browser o dall'app, in Altro › Amministrazione › Avvisi. Arriva come notifica sugli iPhone, normale o
urgente, e resta tra gli avvisi di ognuno; chi l'ha scritto vede chi l'ha letto. Un avviso urgente si fa sentire anche mentre l'iPhone è in una Full immersion, per esempio Non disturbare,
se chi lo riceve non l'ha vietato a Mind. Con la suoneria spenta non suona.

Ognuno può anche farsi dire quando qualcuno carica un file, e chi è stato: l'interruttore è in Altro › Avvisi, e nel browser nel proprio profilo. Se ne parla solo a chi quel file lo può vedere,
e di molti caricati insieme arriva una notifica sola.

Serve l'app per iPhone dalla versione 1.4. **Senza fare altro** le notifiche arrivano quando l'iPhone si collega al server: subito se Mind è aperta, altrimenti quando iOS la lascia lavorare,
anche dopo qualche ora.

### Farle arrivare sempre subito

A un'app chiusa può scrivere solo Apple, e lo fa solo per chi pubblica l'app su App Store: serve una sua chiave. Chi usa l'app di un altro non la può avere, e resta con ciò che è scritto qui sopra.

1. Entra su [developer.apple.com/account](https://developer.apple.com/account) con l'account che pubblica l'app. In «Certificates, Identifiers & Profiles» apri «Keys» e premi il +.
2. Scrivi un nome, per esempio `Mind avvisi`, spunta «Apple Push Notifications service (APNs)» e premi «Configure»: scegli «Sandbox & Production» e «Team Scoped (All Topics)».
3. Conferma con «Continue» e «Register», poi «Download». Il file, `AuthKey_….p8`, si scarica una volta sola: conservalo, e non darlo a nessuno.
4. Nella pagina web del server apri «Avvisi», e in fondo, sotto «Consegna immediata», scegli il file. Il Key ID si scrive da solo.
5. Apri Mind sull'iPhone. Nella stessa pagina ora si legge «Attiva».

Il server deve poter uscire su Internet, verso `api.push.apple.com`, porta 443. Con la chiave il testo degli avvisi, e il nome dei file caricati per chi vuole saperlo, passano dal servizio di
notifica di Apple. Per smettere c'è «Togli la chiave», nella stessa pagina: gli avvisi continuano ad arrivare come prima. La chiave resta nel database del server, e quindi anche nelle sue copie.

## Mind nel Finder, sul Mac

Su un Mac l'app Wach0ss - Mind mette le tue cartelle nella barra laterale del Finder, come fa iCloud: apri, modifichi, sposti ed elimini con i programmi di sempre. Serve macOS 26 o successivo.
Calendario, spese, musica e amministrazione restano sull'iPhone e nella pagina web.

1. Nell'App Store del Mac cerca «Wach0ss - Mind» e installala: è gratis. Se non c'è ancora, Apple la sta finendo di verificare.
2. Apri Mind. Un server della stessa rete compare da solo; altrimenti scegli «Altro indirizzo» e scrivilo. Poi nome utente e password, gli stessi dell'iPhone.
3. Se Mind chiede «È il tuo server?», confronta il codice con quello della pagina web, in Panoramica, o con quello di `sudo nass impronta`.
4. Nel Finder apri «Mind», nella barra laterale, e premi «Abilita»: macOS lo chiede una volta sola.

Un file si scarica quando lo apri e, quando lo salvi, torna sul server da solo. Se il server non risponde, le modifiche aspettano sul Mac. L'icona del cervello, in alto a destra, apre le cartelle e dice
se qualcosa non va. Fuori casa serve lo stesso accesso degli iPhone: con Tailscale va installato anche sul Mac.

## Copie di sicurezza

Ogni notte il server mette da parte una copia del suo database, e tiene le ultime 14. Serve se il database si rovina, non se si rompe il disco: per quello ci vuole un secondo disco.

**Dal browser.** Collega il secondo disco e apri «Dischi». Premi «Usa questo disco…», oppure «Altro» se contiene già qualcosa, e scegli la copia di sicurezza. Mind ci aggiunge la cartella
`copia-mind` e non tocca il resto: va bene anche un disco con altre cose, in formato exFAT o NTFS. La prima copia comincia subito, e può volerci qualche ora; poi si fa da sola ogni notte, verso le
quattro e mezza, e copia solo le novità.

Il disco si può anche tenere altrove: prima di staccarlo premi «Scollega», e quando lo ricolleghi la copia parte da sola.

**Dal terminale.** Prepara il secondo disco [come il primo](#un-disco-per-i-file), con un'altra cartella: qui è `/mnt/copia`. Se ne hai uno exFAT con dentro altre cose non formattarlo: in
`/etc/fstab` la sua riga è questa, e la copia la può leggere solo `root`. Per la copia scegli una cartella tutta sua, come `/mnt/copia/nass`.

```
UUID=il-codice-che-hai-letto  /mnt/copia  exfat  noatime,nosuid,nodev,noexec,uid=0,gid=0,fmask=0177,dmask=0077,iocharset=utf8,nofail,x-systemd.device-timeout=30  0  0
```

Poi:

```bash
sudo nass copia /mnt/copia
```

Il server può restare acceso. Se si interrompe, basta ripetere il comando. Per farla ogni notte, da sola:

```bash
sudo /opt/nass/deploy/install.sh --copia /mnt/copia
```

Ogni tanto controlla che vada tutto bene:

- La pagina «Dischi» dice di quando è l'ultima copia, e che cosa fare se una non riesce. Anche l'app, in Altro › Amministrazione, e il browser, in Panoramica, avvisano quando ha più di un mese; se
  deve partire da sola ogni notte, già dopo tre giorni.
- Dal terminale lo dice `sudo nass stato`, insieme alla cartella in cui va; `sudo systemctl status nass-copia` racconta com'è andata l'ultima notte.
- `sudo nass controlla /mnt/copia --sha256` rilegge tutta la copia, da cima a fondo. Se trova qualcosa di rovinato, `sudo nass copia /mnt/copia` lo riprende dall'archivio.

Tre cose da sapere:

- La copia segue l'archivio: ciò che elimini da Mind alla copia successiva sparisce anche lì. Se però manca più di metà dei file si ferma e ti chiede che cosa fare, perché potrebbe essere un
  guaio.
- La copia non è cifrata e contiene i file di tutti, anche quelli personali. Tienila in un posto sicuro.
- Un furto o un incendio si portano via tutti e due i dischi. Se puoi, tieni un terzo disco da un'altra parte e aggiornalo ogni tanto con `sudo nass copia`.

## Rimettere una copia

`nass ripristina` spegne il server, rimette la copia e lo riaccende. Gli iPhone continuano a funzionare come prima: non vanno ricollegati.

Negli esempi i file stanno in `/mnt/disco/nass` e la copia in `/mnt/copia`. Se hai scelto i dischi dal browser le cartelle sono simili a `/mnt/mind-1a2b3c4d/nass` e
`/mnt/mind-5e6f7a8b/copia-mind`: le tue le mostra questo comando, alle voci `NASS_DATA_DIR` e `NASS_COPIA`.

```bash
sudo grep ^NASS_ /etc/nass/nass.env
```

**Il disco dei file si è rotto, e l'avevi scelto dal browser.** Stacca quello rotto, collega quello nuovo e ricomincia da un Mind vuoto, indicando la cartella della tua copia:

```bash
sudo mv /etc/nass/nass.env /etc/nass/nass.env.prima
sudo bash wach0ss-mind/install.sh --copia /mnt/mind-5e6f7a8b/copia-mind
```

Rifai [la prima configurazione](#la-prima-configurazione) con un nome utente e una password qualunque: servono solo per aprire «Dischi» e scegliere quello nuovo
[per i file](#un-disco-per-i-file). Intanto può esserci scritto che la copia non è riuscita, ed è giusto: quella buona non va sovrascritta con un Mind vuoto. Alla fine rimettila:

```bash
sudo nass ripristina /mnt/mind-5e6f7a8b/copia-mind
```

Da qui valgono di nuovo il nome utente e la password di prima, e la copia continua ogni notte. Se in `nass.env` avevi cambiato altro, per esempio la porta, riprendilo da `nass.env.prima`.

**Il disco dei file si è rotto, e l'avevi preparato dal terminale.** Prepara [quello nuovo](#un-disco-per-i-file) allo stesso modo e collegalo alla stessa cartella: in `/etc/fstab` la sua riga
prende il posto di quella del vecchio. Poi:

```bash
sudo nass ripristina /mnt/copia
```

**Si è rotta la scheda SD, o cambi computer, e i file stanno su un disco esterno.** Collega il disco senza formattarlo, [installa Mind](#installazione) senza opzioni e fai la prima
configurazione con un nome utente e una password qualunque. Poi apri «Dischi» e, sulla scheda di quel disco, premi «Passa a questi file…»: da lì in poi rientri con il nome utente e la password
di prima. Se c'è anche il disco delle copie, premi «Riprendi le copie su questo disco».

Dal terminale, invece: collega il disco con i passi 3 e 4 di [Un disco per i file](#un-disco-per-i-file), e installa Mind indicando la sua cartella con `--dati`. Lo script riconosce l'archivio.

**Ti è rimasta soltanto la copia.** Installa Mind come la prima volta e, se i file vanno su un altro disco, sceglilo. Prima di caricare qualunque cosa collega il disco della copia (qui è `sda1`: il
nome giusto lo dice `lsblk`) e rimettila. Se l'avevi fatta dal browser sta nella cartella `copia-mind`:

```bash
sudo mkdir -p /mnt/copia
sudo mount /dev/sda1 /mnt/copia
sudo nass ripristina /mnt/copia/copia-mind
sudo umount /mnt/copia
```

Poi, in «Dischi», premi «Riprendi le copie su questo disco». Se hai cambiato computer, lascia spento quello vecchio.

**Mind è già installato, e il disco con i file viene da un'altra installazione.** Un Mind usa un gruppo di file alla volta. Se il tuo è ancora vuoto basta «Passa a questi file…», come qui sopra.
Se contiene già dei file si cambia dal terminale: collega il disco con i passi 3 e 4 di [Un disco per i file](#un-disco-per-i-file), senza formattarlo, e poi:

```bash
sudo mv /etc/nass/nass.env /etc/nass/nass.env.prima
sudo bash wach0ss-mind/install.sh --dati /mnt/disco/nass
```

I file che usavi fino a quel momento restano dove sono, ma non si vedono più: per tornarci servono gli stessi due comandi, con la loro cartella. Se stavano su un disco scelto dal browser, che si
scollega da solo appena apri «Dischi», prima ricollegalo con i passi 3 e 4 di [Un disco per i file](#un-disco-per-i-file), senza formattarlo e in una cartella tutta sua, per esempio
`/mnt/miei`: quella da indicare è allora `/mnt/miei/nass`. Dove vanno le copie si sceglie di nuovo.

**Il database si è rovinato**, ma i file ci sono ancora. Bastano le copie di ogni notte, che stanno nella cartella dei file:

```bash
sudo ls /mnt/disco/nass/backups
sudo nass ripristina /mnt/disco/nass/backups/nass-20261224.db
```

**Rivuoi un solo file**, eliminato da troppo tempo per essere ancora nel cestino. Serve una copia fatta prima che lo eliminassi, per esempio quella di un terzo disco che aggiorni ogni tanto: la
copia di ogni notte segue l'archivio, e non ce l'ha più.

Se è proprio il disco delle copie di ogni notte, e da allora era staccato, prima di ricollegarlo spegni la copia: altrimenti riparte subito, e toglie il file anche da lì.

```bash
sudo systemctl disable --now nass-copia.timer
```

Nella copia i file hanno nomi che capisce solo Mind. Questo comando li mostra in cartelle normali, con i loro nomi veri, senza occupare altro spazio (tranne che su exFAT):

```bash
sudo NASS_DATA_DIR=/mnt/copia nass esporta /mnt/copia/leggibile
```

Prendi quello che ti serve, poi elimina la cartella `leggibile`. Se avevi spento la copia, riaccendila con `sudo systemctl enable --now nass-copia.timer`.

## Spostare i file su un altro disco

**Dal browser.** Collega il disco nuovo, apri «Dischi», premi «Usa questo disco…» e scegli «Per i file di Mind», come [la prima volta](#un-disco-per-i-file). Mentre i file si copiano puoi usare
Mind; alla fine si spegne per qualche minuto, e si riaccende da solo con il disco nuovo. Se manca la corrente riprende da dove era arrivato.

I file di prima restano dov'erano: li elimini tu, dalla stessa pagina, quando hai visto che c'è tutto. Finché non lo fai, o non togli il loro avviso, non si può fare un altro spostamento.

**Dal terminale.** Serve anche per riportare i file sul disco del sistema, in `/var/lib/nass`, che dal browser non si può. Prepara il disco nuovo, per esempio in `/mnt/nuovo`, e dai questi tre
comandi. Al posto di `/mnt/disco/nass` metti la cartella che `sudo nass stato` chiama «Cartella dei dati». Con molti file il secondo può durare ore, e intanto il server resta spento:

```bash
sudo systemctl stop nass
sudo cp -aT /mnt/disco/nass /mnt/nuovo/nass
sudo /opt/nass/deploy/install.sh --dati /mnt/nuovo/nass
```

Lo script controlla che nella cartella nuova ci sia proprio il tuo archivio, e riaccende il server. Quella di prima la elimini tu, quando hai visto che c'è tutto. Se quella di prima stava su
un disco scelto dal browser, quel disco si scollega da solo appena apri «Dischi»: ciò che contiene resta lì, e se non ti serve più lo cancelli da quella pagina.

## Aggiornare

Dalla cartella in cui avevi dato il primo comando:

```bash
git -C wach0ss-mind pull && sudo bash wach0ss-mind/install.sh
```

Scarica ciò che è cambiato e rifà soltanto i passi che servono. Lo script riconosce Mind, ricorda dove sono i file e le copie, e non li tocca. Se la cartella `wach0ss-mind` non c'è più, ripeti il
comando dell'installazione: fa lo stesso. Se in quel momento Mind sta facendo una copia o lavorando su un disco lo dice e si ferma: ripeti quando ha finito. Se avevi spento la copia di ogni
notte, spenta resta.

La pagina «Dischi» non c'era nella versione 1.0.0: chi aggiorna la trova pronta, e i dischi che usava restano collegati come prima. Se il disco dei file l'avevi preparato dal terminale, lo script
scrive tra i «Da fare» la riga nuova da mettere in `/etc/fstab`: con quella, dalla prossima accensione, il disco si ferma al primo errore grave. Se le copie vanno su un disco exFAT cambia anche
la sua, con quella in [Copie di sicurezza](#copie-di-sicurezza): così le può leggere solo `root`.

Spese e sottoclassi ci sono dalla versione 1.2.0. Chi aggiorna non ha ancora classi per le spese: le crea chi amministra, dalla pagina «Spese», e finché non lo fa gli altri non vedono nulla di nuovo.

Dalla versione 1.3.0 la pagina web ha i suoi temi: ognuno sceglie il proprio dal profilo, alla voce «Aspetto», e vale per quel browser.

Dalla versione 1.4.0, sempre nella pagina web: il lettore si chiude con la × in fondo alla sua barra; nella pagina «File» i recenti si nascondono con «Nascondi» e tornano con «Mostra»; nella
pagina «Spese» la voce «Tutto» dice quanto si è speso da sempre, anno per anno.

Dalla versione 1.5.0 chi amministra può mandare avvisi agli iPhone delle persone, e ognuno può farsi dire quando qualcuno carica un file: come funziona è scritto in
[Avvisi e notifiche](#avvisi-e-notifiche). Chi aggiorna non riceve nulla di nuovo finché qualcuno non scrive un avviso, o finché non accende l'interruttore.

Aggiorna anche Node.js, se l'aveva installato lui: da lì vengono pure le regole dell'ora legale dei vari Paesi, che ogni tanto cambiano. Al resto del computer pensi tu, ogni tanto:

```bash
sudo apt update
sudo apt full-upgrade
```

**Tornare alla versione di prima.** Se dopo l'aggiornamento qualcosa non va, la versione di prima è ancora lì:

```bash
sudo /opt/nass/precedente/deploy/install.sh
```

Se quella nuova aveva cambiato il database, lo script lo dice e scrive il comando per rimettere quello di prima dell'aggiornamento, che resta da parte per due settimane. In quel caso ciò che è
stato aggiunto dopo sparisce dagli elenchi, ma i file non si perdono: per un mese restano nella cartella `lost`, e `sudo nass controlla` li elenca.

## Il comando nass

Si usa sul server, da un terminale. `nass aiuto` elenca tutto, `nass aiuto copia` spiega un comando.

| comando | |
|---|---|
| `nass stato` | Il server è acceso? Indirizzi, spazio, ultima copia |
| `nass codice` | Il codice QR per configurare un server nuovo |
| `nass invito <nome-utente>` | Un invito nuovo, anche per chi ha dimenticato la password |
| `nass collega` | Il codice QR per collegare un altro iPhone |
| `nass impronta` | Il codice di sicurezza del server, da confrontare con quello dell'app |
| `nass copia <cartella>` | Copia di sicurezza completa, meglio se su un altro disco |
| `nass ripristina <cartella o file>` | Rimette una copia |
| `nass esporta <cartella>` | Tutti i file in cartelle normali, con i loro nomi |
| `nass controlla` | Ogni file ha il suo contenuto? |

Può chiedere la password di `sudo`. Copiare, ripristinare, aggiornare e lavorare sui dischi si fa una cosa alla volta: se il turno è di un'altra il comando lo dice e si ferma, e basta
ripeterlo dopo.

**Dove sta che cosa**

| | |
|---|---|
| `/var/lib/nass`, o la cartella sul disco che hai scelto | i file, il database e il certificato. `sudo nass stato` dice qual è. Non spostare e non rinominare nulla a mano |
| `/mnt/mind-1a2b3c4d` | un disco scelto dal browser: l'ultima parte viene dal suo codice. I file di Mind stanno in `nass`, le copie in `copia-mind` |
| `/etc/nass/nass.env` | la configurazione, con ogni voce spiegata. Dopo una modifica: `sudo systemctl restart nass` |
| `/var/lib/nass-dischi` | ciò che Mind ricorda dei dischi scelti dal browser |
| `/opt/nass` | il programma, e questa guida |

**I dischi dal browser** li può toccare soltanto chi amministra Mind, e per cancellarne uno serve la sua password. Se preferisci che da lì non si possa proprio, spegni l'aiutante che lo fa: gli
aggiornamenti lo lasciano spento.

```bash
sudo systemctl disable --now nass-dischi.socket
```

## Con Docker

Per chi usa già Docker, o ha un Linux diverso da Debian e Ubuntu. Su un Mac o su Windows no: lì Docker tiene le cartelle del computer in un modo che rovinerebbe il database, e Mind si
rifiuta di partire.

```bash
git clone https://github.com/giovanni247000/wach0ss-mind.git
cd wach0ss-mind/server/deploy
sudo install -d -o 1000 -g 1000 -m 700 /mnt/disco/nass
nano .env
```

Nel file `.env` scrivi la cartella dei file, l'indirizzo di questo computer nella rete di casa e il fuso orario, che da dentro il contenitore Mind non può scoprire da solo:

```
NASS_DATI=/mnt/disco/nass
NASS_ADVERTISE=192.168.1.20:8443
TZ=Europe/Rome
```

Poi crea l'archivio:

```bash
docker compose run --rm nass node src/cli.ts crea
```

Aggiungi a `.env` la riga `NASS_SERVER_ID=…` che ti ha mostrato: così il server non parte mai con il disco sbagliato. E accendilo:

```bash
docker compose up -d
docker compose exec nass nass codice
```

I comandi sono gli stessi, preceduti da `docker compose exec nass`. Cambiano poche cose:

- **I dischi** da dentro un contenitore non si vedono, e la pagina «Dischi» lo dice: per prepararli, spostare i file e fare le copie ci sono i comandi.
- **L'indirizzo non deve cambiare**: con Docker il server non si annuncia nella rete di casa. Nel router assegna al computer un indirizzo fisso.
- **Copie**: il disco deve essere dell'utente del contenitore, con `sudo chown 1000:1000 /mnt/copia`, e apparire anche lì dentro. Accanto a `compose.yaml` crea `compose.override.yaml`:

  ```yaml
  services:
    nass:
      volumes:
        - /mnt/copia:/copia
  ```

  Poi `docker compose up -d`, e da lì in avanti `docker compose exec nass nass copia /copia`.
- **Rimettere una copia**: `docker compose stop`, poi `docker compose run --rm nass node src/cli.ts ripristina /copia`, poi `docker compose up -d`.
- **Aggiornare**: `git pull`, poi `docker compose up -d --build`. I tuoi `.env` e `compose.override.yaml` restano come sono.
- **Proxy inverso**: la porta di `NASS_HTTP_PORT` si vede solo da dentro il contenitore. Un proxy in un altro contenitore la raggiunge se condivide la sua rete, con `network_mode: "service:nass"`.

## Cambiare computer

Con i file si spostano anche le persone, i permessi e tutto il resto. Su quello vecchio non cancellare niente finché non hai finito.

1. **Prendi i file.** Se stanno su un disco esterno vengono via con lui. Se stanno sulla scheda SD, collega un disco USB e fai una [copia di sicurezza](#copie-di-sicurezza).
2. **Spegni il computer vecchio**, e quando è spento stacca il disco. Due computer con lo stesso Mind, accesi insieme, si confondono: con questo comando Mind non riparte nemmeno la prossima volta.

   ```bash
   sudo systemctl disable --now nass && sudo poweroff
   ```

3. **Installa Mind su quello nuovo** e collega il disco. In [Rimettere una copia](#rimettere-una-copia) i casi sono due: «cambi computer, e i file stanno su un disco esterno», oppure «ti è rimasta
   soltanto la copia».
4. **Guarda che ci sia tutto.** Valgono il nome utente e la password di prima, e nella rete di casa gli iPhone trovano da soli il computer nuovo. Se ti colleghi anche da fuori, ripeti
   [quel passo](#raggiungerlo-da-fuori-casa).
5. **Riaccendi quello vecchio, senza il disco**, e [elimina tutto](#eliminare-tutto-senza-lasciare-tracce).

## Togliere Mind

```bash
sudo /opt/nass/deploy/install.sh --disinstalla
```

Toglie il programma e il servizio, e lascia i file: se reinstalli Mind li ritrova. Li elimina solo se, quando te lo chiede, scrivi per intero il percorso della loro cartella. Per portarli via
con i loro nomi, prima usa `sudo nass esporta`.

I dischi scelti dal browser restano collegati finché contengono qualcosa di Mind, e lo script scrive il comando per scollegarli.

Mind si ricorda dove sono i file anche quando non ci sono più. Per ricominciare da capo in una cartella nuova, togli anche questo promemoria:

```bash
sudo rm /etc/nass/nass.env
```

### Eliminare tutto, senza lasciare tracce

Per un computer che cambia padrone, o mestiere. Non si torna indietro:

```bash
git -C wach0ss-mind pull && sudo bash wach0ss-mind/elimina.sh
```

Se la cartella `wach0ss-mind` non c'è più:

```bash
git clone https://github.com/giovanni247000/wach0ss-mind.git && sudo bash wach0ss-mind/elimina.sh
```

Prima dice che cosa sta per togliere, e va avanti solo se scrivi ELIMINA. Toglie il programma, i file di tutte le persone, le impostazioni, i programmi che aveva installato con apt e che non servono
ad altro, il registro del sistema e la cartella `wach0ss-mind`. La copia di sicurezza non la tocca: alla fine dice dov'è.

Un file eliminato si può ancora recuperare con programmi appositi, finché qualcosa non ci scrive sopra. Per questo lo script chiede se riscrivere tutto lo spazio libero. Riguarda il disco del
sistema: se i file stavano su un altro disco e lo dai via, cancella quello per intero da un altro computer. Anche per la scheda SD, se il Raspberry non ti serve per altro, è la strada più sicura.

A mano resta da togliere ciò che avevi aggiunto tu: la riga di un disco in `/etc/fstab`, la porta aperta sul router, [Tailscale](#tailscale-consigliata), [il tunnel di Cloudflare](#un-tunnel-di-cloudflare).

## Se qualcosa non va

Il primo comando da provare è sempre `sudo nass stato`. Il secondo mostra che cosa ha scritto il server negli ultimi minuti:

```bash
sudo journalctl -u nass -n 50
```

**L'iPhone non trova il server**, ma `nass stato` dice che è acceso.
- L'iPhone deve essere nella stessa rete, non in quella degli ospiti.
- Sull'iPhone, in Impostazioni › Privacy e sicurezza › Rete locale, Wach0ss - Mind deve essere attivo.
- Se il computer ha un firewall: `sudo ufw allow 8443/tcp`.
- Prova con il codice QR di `sudo nass collega`.
- Se succede solo ogni tanto, forse il computer si addormenta: [così resta sveglio](#che-cosa-serve).

**Il server è spento, e `journalctl` dice «Non trovo l'archivio».** Il disco dei file è scollegato, oppure è un altro. Collegalo: entro un minuto il server riparte da solo. Se non riparte prova
un'altra porta USB, e guarda se il computer riconosce il disco con `lsblk -f`. Se si è rotto, [rimetti una copia](#rimettere-una-copia).

**Un lavoro sui dischi si è fermato, o la pagina «Dischi» non funziona.** I file restano dov'erano, e la pagina dice che cosa si può fare. Ciò che è successo è scritto qui:

```bash
sudo journalctl -u nass-dischi -u nass-dischi-lavoro -n 50
```

**Una chiavetta o un disco nuovo non si lascia preparare.** Prima di usarlo Mind ci scrive qua e là e rilegge, perché ce ne sono di finti, che prendono tutto e non conservano quasi nulla. Se dice
che non conserva ciò che ci scrive, usane un altro. Se dice che ha perso il contatto, collegalo direttamente al computer, in un'altra porta USB, e riprova: se succede ancora, non regge.

**«La porta 8443 è già usata da un altro programma».** In `/etc/nass/nass.env` togli il `#` davanti a `NASS_PORT`, scegli un altro numero e riavvia con `sudo systemctl restart nass`. In casa gli
iPhone trovano la porta nuova da soli; l'indirizzo da fuori casa va corretto a mano.

**Una persona ha dimenticato la password.** `sudo nass invito nome-utente` prepara un invito nuovo: chi lo apre sceglie un'altra password e ritrova tutto com'era. Vale anche per chi amministra. Se
non ricordi i nomi utente, scrivine uno qualunque: il comando elenca quelli che ci sono.

**Lo spazio è finito.** Sotto 1 GB libero i caricamenti si fermano, ma tutto il resto funziona. Svuota il cestino, da Panoramica nel browser, oppure [passa a un disco più
grande](#spostare-i-file-su-un-altro-disco).

Se un altro programma ha riempito il disco fino all'ultimo byte, i file si leggono ancora, ma può darsi che non si riesca né a entrare nel browser né a svuotare il cestino, e che Mind, una volta
spento, non riparta. Prima libera qualche decina di MB su quel disco, per esempio togliendo la copia notturna più vecchia: sta in `/mnt/disco/nass/backups`, o in
`/var/lib/nass/backups`. Poi svuota il cestino.

**«Il disco del server dà errori», o la pagina web dice che il disco dei file ha dato un errore.** Quando un disco dà un errore grave, Linux smette di usarlo per non peggiorare le cose. Se è un disco
collegato al computer, Mind ci pensa da solo: si ferma, lo fa controllare, lo ricollega e riparte, di solito in meno di un minuto. Con un disco grande e pieno il controllo può durare di più. Se è quello
del sistema, per esempio la scheda SD di un Raspberry, bisogna riavviare il computer.

A volte è solo il cavo, o un alimentatore troppo debole per il disco: prova prima a cambiare quelli. Se succede ancora il disco si sta rompendo. Controlla di avere una copia di sicurezza recente, collega un
altro disco e sposta lì i file, dalla pagina «Dischi». Che cosa è successo lo dice il sistema:

```bash
sudo dmesg | grep -i -e error -e 'I/O' | tail -n 20
```

Se il danno è grave, il controllo non riesce a ripararlo da solo. Mind allora riparte lo stesso, ma in sola lettura: si entra, i file si aprono e si scaricano, e nessuno può aggiungere o cambiare nulla.
Collega un altro disco e spostaci i file subito, dalla pagina «Dischi».

**Riparare un disco a mano.** Serve se la pagina «Dischi» dice che il controllo non riesce a ripararlo da solo, o se Mind resta in sola lettura e non hai un altro disco su cui spostare i file. La
riparazione può perdere qualcosa di ciò che era rovinato: se puoi, prima scarica altrove ciò che ti serve. Cerca il nome della parte che contiene i file, per esempio `sda1`:

```bash
lsblk -o NAME,SIZE,MODEL,FSTYPE,LABEL,MOUNTPOINT
```

Poi, con quel nome al posto di `sda1`:

```bash
sudo systemctl stop nass
sudo umount /dev/sda1
sudo fsck -y /dev/sda1
sudo systemctl start nass
```

Se `umount` risponde «not mounted» va bene lo stesso: il disco non era collegato.

**Mancano le anteprime** di foto, video o PDF. Se `sudo nass stato` elenca dei «Programmi mancanti», `sudo /opt/nass/deploy/install.sh` li installa e le anteprime arrivano da sole.

**«Il database è rovinato».** Di solito è la corrente che va e viene, o un disco che sta per rompersi. [Rimetti una copia notturna](#rimettere-una-copia), poi controlla i file con
`sudo nass controlla --sha256`. Se però il messaggio parla della copia, l'archivio del server sta bene: basta rifarla, con `sudo nass copia /mnt/copia`.

**L'app dice «Risponde un server con un certificato diverso».** Il server è stato reinstallato da zero, senza rimettere una copia, oppure a quell'indirizzo risponde un altro dispositivo. Se il
server è il tuo, esci dall'account sull'iPhone e inquadra il codice QR di `sudo nass collega`.

**Il computer non si accende più dopo aver scollegato il disco.** In `/etc/fstab` manca `nofail`. Ricollega il disco, accendi, e correggi la riga [come spiegato qui](#un-disco-per-i-file).
