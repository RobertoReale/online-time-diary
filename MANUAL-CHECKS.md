# Verifiche manuali — Diario Attività

Questo file raccoglie le verifiche da fare a mano, nel proprio Chrome, per controllare che
l'estensione funzioni davvero. I test automatici controllano quasi tutto, ma alcune cose
(per esempio come appare la dashboard o come si comporta con i propri siti) si vedono solo
usandola. Per ogni tappa del lavoro (milestone) verrà aggiunta qui una sezione con passi
numerati e semplici.

## Come caricare l'estensione

Da fare una volta sola.

1. Aprire Chrome e scrivere `chrome://extensions` nella barra degli indirizzi.
2. In alto a destra, attivare "Modalità sviluppatore".
3. Cliccare "Carica estensione non pacchettizzata".
4. Scegliere la cartella `diario-attivita` (quella che contiene `manifest.json`).
5. Nell'elenco compare la scheda "Diario Attività".

## Come ricaricarla dopo un aggiornamento

Da fare ogni volta che i file dell'estensione cambiano, prima di ogni verifica.

1. Aprire `chrome://extensions`.
2. Sulla scheda "Diario Attività", cliccare "Ricarica" (la freccia circolare).

## M0 — Struttura

Serve a controllare che l'estensione si carichi senza errori. Per ora non registra ancora
nulla: è solo la struttura di partenza.

1. Se l'estensione non è ancora caricata, caricarla seguendo "Come caricare l'estensione"
   qui sopra. Se è già caricata, ricaricarla: aprire `chrome://extensions` e, sulla scheda
   "Diario Attività", cliccare "Ricarica" (la freccia circolare).
2. In `chrome://extensions`, controllare che la scheda "Diario Attività" ci sia e che il
   suo interruttore, in basso a destra, sia acceso (blu).
3. Controllare che in pagina non compaia nessun riquadro con un messaggio di errore (per
   esempio "Impossibile caricare l'estensione").
4. Sulla scheda "Diario Attività", controllare che **non** ci sia il pulsante "Errori". Se
   c'è, cliccarlo, copiare il testo che compare e mandarlo a chi sviluppa l'estensione.
5. Per ora non serve cliccare l'icona dell'estensione nella barra di Chrome: il riquadro
   che si apre da lì arriva in una tappa successiva.

## M1 — Tracciamento PC

Serve a controllare che l'estensione registri davvero il tempo passato sui siti, usando
Chrome come al solito per una decina di minuti. Per ora i dati si vedono solo in una pagina
di controllo semplice (la "pagina di debug"): la dashboard vera arriva in una tappa
successiva.

1. Ricaricare l'estensione: aprire `chrome://extensions` e, sulla scheda "Diario Attività",
   cliccare "Ricarica" (la freccia circolare).
2. Sempre in `chrome://extensions`, sulla scheda "Diario Attività", copiare il codice che
   compare accanto a "ID" (una lunga sequenza di lettere, per esempio
   `abcdefghijklmnopabcdefghijklmnop`).
3. In una nuova scheda scrivere nella barra degli indirizzi
   `chrome-extension://` seguito dall'ID copiato e da `/dashboard/debug.html`, per esempio
   `chrome-extension://abcdefghijklmnopabcdefghijklmnop/dashboard/debug.html`, e premere
   Invio. Si apre la pagina "Diario Attività — elenco grezzo delle sessioni". Conviene
   aggiungerla ai preferiti.
4. Prendere un foglio o un blocco note e segnare l'ora di inizio.
5. Usare Chrome normalmente per circa 10 minuti: aprire 3 o 4 siti diversi, passare da una
   scheda all'altra, fare almeno una ricerca su Google. Per ogni sito segnare, a grandi
   linee, quando lo si è aperto e quanto ci si è rimasti.
6. Tornare sulla scheda della pagina di debug e cliccare "Aggiorna".
7. Controllare l'elenco (le sessioni più recenti sono in alto):
   - ci sono i siti visitati, con il dominio giusto (colonna "Dominio") e il titolo della
     pagina (colonna "Titolo");
   - gli orari di "Inizio" e "Fine" e la "Durata" corrispondono, più o meno, a quelli
     segnati sul foglio;
   - la colonna "Dispositivo" dice `pc`, "Fonte" dice `tab`, "Modalità" dice `foreground`.
8. Cose che è normale **non** trovare nell'elenco:
   - le visite più brevi di 3 secondi (o della durata minima scelta in "Impostazioni" →
     "Privacy");
   - le pagine interne di Chrome (`chrome://...`, la pagina "Nuova scheda") e la pagina di
     debug stessa;
   - il tempo in cui il computer è rimasto senza essere usato per più di un minuto;
   - i video di YouTube (`/watch` e Shorts) con "Fonte" `tab`: li registra il modulo
     YouTube, con "Fonte" `youtube` (vedi la sezione M2).
9. Se qualcosa non torna (un sito mancante, una durata molto diversa), annotare quale sito,
   a che ora e quanto tempo ci si è rimasti, e mandarlo a chi sviluppa l'estensione.
10. Il pulsante "Salva ora" scrive subito l'attività in corso. Quando si sta guardando la
    pagina di debug di solito non c'è nessuna attività in corso (aprendola, il sito di
    prima è già stato salvato), quindi è normale che compaia "nessuna attività in corso da
    salvare".

## M2 — YouTube sul PC

Serve a controllare che i video di YouTube guardati sul PC vengano registrati bene: un
video, una pausa, l'audio in sottofondo e qualche Short. Anche qui i dati si vedono nella
pagina di debug (vedi la sezione M1, punti 2 e 3, per aprirla).

1. Ricaricare l'estensione: aprire `chrome://extensions` e, sulla scheda "Diario Attività",
   cliccare "Ricarica" (la freccia circolare). Se YouTube era già aperto, ricaricare anche
   la sua scheda (tasto F5), altrimenti l'estensione non la vede.
2. Prendere un foglio e segnare l'ora. Aprire un video qualsiasi su `www.youtube.com` e
   guardarlo per circa 2 minuti, con la scheda di YouTube davanti.
3. Mettere il video in pausa e lasciarlo fermo per circa 1 minuto, restando sulla scheda
   (muovendo ogni tanto il mouse). Poi farlo ripartire e guardarlo ancora 1 minuto.
4. Con il video che va, passare a un'altra scheda (per esempio un sito di notizie) e
   restarci circa 2 minuti, lasciando che l'audio del video continui in sottofondo. Poi
   tornare su YouTube e mettere in pausa.
5. Aprire gli Shorts (`www.youtube.com/shorts`) e guardarne 3, uno dopo l'altro, per
   almeno 10 secondi ciascuno. Segnare l'ora di fine.
6. Aprire la pagina di debug e cliccare "Aggiorna". Controllare l'elenco (le sessioni più
   recenti sono in alto):
   - c'è una sessione con "Fonte" `youtube`, "Modalità" `foreground` e il titolo del video,
     lunga circa 4 minuti (passi 2 e 3: la pausa sulla scheda conta nella durata);
   - subito dopo c'è una sessione dello **stesso video** con "Modalità" `background_audio`,
     lunga circa 2 minuti (passo 4);
   - nello stesso intervallo c'è anche la sessione del sito aperto al passo 4, con "Fonte"
     `tab`: è normale che i due orari si sovrappongano, perché l'audio andava mentre si
     leggeva l'altra pagina;
   - c'è una sessione `youtube` per ciascuno dei 3 Shorts, con il loro titolo;
   - **non** c'è nessuna sessione con "Fonte" `tab` per le pagine dei video (`/watch`) o degli
     Shorts: i video non devono essere contati due volte.
7. Il tempo di visione effettiva (senza le pause) non compare ancora nella pagina di debug:
   si vedrà nella dashboard, in una tappa successiva.
8. Se qualcosa non torna (un video mancante, una modalità sbagliata, una durata molto
   diversa da quella segnata), annotare il video, l'ora e cosa si stava facendo, e mandarlo a
   chi sviluppa l'estensione.

## M3 — Dashboard Oggi

Serve a controllare che la dashboard si aggiorni da sola mentre si naviga e che i comandi
del popup (riepilogo di oggi, pausa e apertura della dashboard) funzionino in Chrome.

1. Ricaricare l'estensione: aprire `chrome://extensions` e, sulla scheda "Diario Attività",
   cliccare "Ricarica" (la freccia circolare).
2. Cliccare l'icona di "Diario Attività" nella barra in alto di Chrome (se non si vede,
   cliccare l'icona del puzzle e fissarla con la puntina). Si apre il popup con i tre
   numeri di oggi ("Tempo totale di oggi", "Categoria principale", "Minuti YouTube di
   oggi"), i pulsanti di pausa e "Apri dashboard".
3. Cliccare **"Apri dashboard"**: si apre una nuova scheda con la vista "Oggi".
4. Tenere aperta la scheda della dashboard (o spostarla in una finestra affiancata) e
   usare Chrome normalmente per qualche minuto: visitare 2 o 3 siti diversi e guardare un
   video su YouTube per 1 o 2 minuti.
5. Tornare sulla scheda della dashboard **senza ricaricare la pagina** (non premere F5).
   Controllare che, entro pochi secondi (al massimo 30 secondi), i numeri in alto, la
   timeline delle 24 ore, le barre per categoria, la sezione YouTube e l'elenco delle
   sessioni mostrino le nuove attività appena fatte.
6. Nella barra in alto della dashboard cliccare **"Settimana / Mese"**: controllare che si
   vedano le barre per giorno e la mappa delle ore, e che il passaggio tra "Settimana" e
   "Mese" funzioni senza errori.
7. Cliccare di nuovo l'icona dell'estensione nella barra di Chrome e controllare che i tre
   numeri nel popup corrispondano a quelli di oggi nella dashboard.
8. Nel popup, provare la pausa:
   - cliccare **"1 ora"**: sull'icona dell'estensione deve comparire subito il badge `II` e
     il testo dello stato deve indicare l'ora di fine pausa;
   - aprire un nuovo sito per circa 15 secondi, poi tornare sulla dashboard (o sulla pagina
     di debug): questo sito **non** deve essere stato registrato;
   - riaprire il popup e cliccare **"Riprendi"**: il badge `II` sparisce e l'estensione
     torna a registrare normalmente.
9. Se qualcosa non si aggiorna o non corrisponde, annotare cosa mancava o che messaggio
   compariva e mandarlo a chi sviluppa l'estensione.

## M4 — Categorie

Serve a controllare che i siti e i canali vengano classificati nelle categorie giuste,
che la coda "Da classificare" funzioni con un clic e che le correzioni aggiornino anche
le sessioni già registrate e i totali del giorno.

1. Ricaricare l'estensione: aprire `chrome://extensions` e, sulla scheda "Diario Attività",
   cliccare "Ricarica" (la freccia circolare).
2. Aprire la dashboard (dall'icona dell'estensione nella barra di Chrome, cliccare **"Apri
   dashboard"**) e nella barra in alto cliccare **"Oggi"**. Guardare i grafici "Per
   categoria" e la tabella "Sessioni di oggi" e annotare i minuti attuali di 2 o 3
   categorie (incluso `non classificato`, se presente).
3. Se nella coda non c'è nulla di nuovo, visitare per qualche decina di secondi 2 o 3 siti
   poco noti o aprire un video su YouTube, così compaiono nuove sessioni.
4. Nella barra in alto della dashboard cliccare **"Categorie"**:
   - nella sezione **"Da classificare"**, controllare che compaiano i domini o i canali
     YouTube non ancora classificati, ordinati dal più lungo al più breve;
   - correggere **3 siti o canali** cliccando, su ciascuno, il pulsante della categoria
     giusta (per esempio `studio`, `lavoro` o `sviluppo e tecnologia`). Ogni voce deve
     sparire subito dalla coda e comparire in **"Correzioni manuali"**.
5. Tornare su **"Oggi"** (e controllare anche **"Settimana / Mese"**):
   - verificare che le sessioni dei 3 siti o canali appena corretti mostrino la nuova
     categoria e il suo colore;
   - verificare che i totali nelle barre "Per categoria" siano cambiati in modo coerente
     (i minuti sono passati da `non classificato` alle categorie scelte).
6. Tornare su **"Categorie"** e fare una prova su **"Regole di classificazione"** e
   **"Categorie e colori"**:
   - aggiungere una regola per un dominio o una parola chiave, oppure cliccare **"Modifica"**
     su una regola esistente, cambiare categoria o priorità e cliccare **"Salva"**;
   - cambiare il colore di una categoria e tornare su **"Oggi"** per verificare che il
     nuovo colore compaia uguale sia nella timeline sia nel grafico per categoria.
7. Se una voce resta bloccata in coda o i totali in "Oggi" non si aggiornano, annotare il
   dominio/canale e la categoria scelta e mandarlo a chi sviluppa l'estensione.

## M5 — Esplora

Serve a controllare che la vista "Esplora" ritrovi quello che si è fatto: un video
guardato ieri e un sito visitato una settimana fa, e che le esportazioni funzionino.
Conviene farla dopo almeno una settimana di uso dell'estensione.

1. Ricaricare l'estensione: aprire `chrome://extensions` e, sulla scheda "Diario Attività",
   cliccare "Ricarica" (la freccia circolare).
2. Aprire la dashboard (dall'icona dell'estensione nella barra di Chrome, cliccare **"Apri
   dashboard"**) e nella barra in alto cliccare **"Esplora"**.
3. **Un video guardato ieri.** Pensare a un video di YouTube visto ieri e ricordare una
   parola del titolo o il nome del canale.
   - Scrivere quella parola nella casella **"Cerca"**: dopo un attimo i risultati si
     aggiornano da soli.
   - In **"Periodo"** scegliere **"Ieri"** e in **"Tipo"** scegliere **"Video"**.
   - Controllare che il video compaia nell'elenco, con la data di ieri, l'orario e la
     durata giusti, e che in alto **"Tempo totale"** ed **"Elementi trovati"** abbiano
     senso.
   - Cliccare il titolo del video: deve aprirsi in una nuova scheda.
4. **Un sito di una settimana fa.** Cliccare **"Azzera filtri"**, poi:
   - in **"Periodo"** scegliere **"Personalizzato"** e, nei campi **"Dal"** e **"Al"**
     che compaiono, mettere lo stesso giorno di circa una settimana fa;
   - nel campo **"Sito"** scrivere il sito visitato quel giorno (per esempio
     `wikipedia.org`);
   - controllare che compaiano le pagine di quel sito di quel giorno.
5. **Raggruppare e ordinare.** Cliccare **"Azzera filtri"**, scegliere **"Ultimi 7 giorni"**
   e in **"Raggruppa per"** scegliere **"Sito"**: ogni sito mostra il tempo totale e il
   numero di sessioni; cliccando sul nome si apre l'elenco delle sue sessioni. Provare
   anche **"Ordina per"** → **"Durata"**.
6. **La ricerca resta nell'indirizzo.** Con alcuni filtri impostati, aggiungere la pagina ai
   preferiti di Chrome (la stellina), chiuderla e riaprirla dai preferiti: devono tornare
   gli stessi filtri e gli stessi risultati.
7. **Esportare.** Cliccare **"Esporta CSV"** e poi **"Esporta JSON"**: Chrome scarica due
   file che iniziano con `diario-esplora-`. Aprire il file CSV (per esempio con Excel,
   LibreOffice o Fogli Google): deve avere una riga di intestazione e poi una riga per
   ogni elemento trovato, con lettere accentate leggibili. Se Excel mette tutto in una
   colonna, usare "Dati" → "Testo in colonne" con la virgola come separatore.
8. **Cambiare categoria a tutti (facoltativo).** Cercare qualcosa di preciso (per esempio
   il titolo di una lezione), scegliere una categoria in **"Nuova categoria"**, cliccare
   **"Cambia categoria a tutti"** e poi **"Conferma"**. Dopo qualche secondo le sessioni
   trovate mostrano la nuova categoria; nella vista **"Categorie"**, in **"Correzioni
   manuali"**, compare una correzione per ogni pagina, che si può togliere con
   **"Rimuovi"** se serve.
9. Se un video o un sito non si trova, o un'esportazione non parte, annotare cosa si
   cercava, i filtri usati e mandarlo a chi sviluppa l'estensione.

## M6 — Telefono

Serve a controllare che i video guardati nell'app YouTube del telefono e i siti visitati
con Chrome sul telefono arrivino nella dashboard come "telefono". Sul telefono non si
installa nulla: i dati arrivano tramite l'account Google, quindi prima servono tre
condizioni.

**Prima di iniziare, controllare che:**

- **lo stesso account Google** sia usato in Chrome sul PC, in Chrome sul telefono e
  nell'app YouTube del telefono, e che su YouTube, nel Chrome del PC, si sia entrati con
  quell'account;
- **la sincronizzazione della cronologia di Chrome sia attiva** sia sul PC sia sul
  telefono (in Chrome: "Impostazioni" → "Tu e Google", oppure il proprio nome in alto →
  la parte sulla sincronizzazione: la voce "Cronologia" deve essere attiva; i nomi
  esatti cambiano un po' tra una versione di Chrome e l'altra);
- **la cronologia di YouTube non sia in pausa** (sul PC aprire
  `https://www.youtube.com/feed/history`: se in alto o a destra c'è scritto che la
  cronologia delle visualizzazioni è in pausa, riattivarla da lì).

**La prova:**

1. Ricaricare l'estensione: aprire `chrome://extensions` e, sulla scheda "Diario Attività",
   cliccare "Ricarica" (la freccia circolare).
2. Lasciare Chrome aperto sul PC (basta che sia aperto, anche in un'altra scheda).
3. Sul telefono, nell'**app YouTube**, guardare **2 video** per almeno un minuto ciascuno.
   Scegliere video che oggi non si sono guardati sul PC: un video già visto sul PC nello
   stesso giorno viene contato una volta sola, come "PC". Annotare l'ora.
4. Sul telefono, con **Chrome**, visitare **2 siti** (per esempio una pagina di Wikipedia e
   un sito di notizie), restando qualche secondo su ciascuno. Annotare l'ora.
5. Aspettare **20 minuti**, con il PC acceso e Chrome aperto.
6. Aprire la dashboard (dall'icona dell'estensione nella barra di Chrome, cliccare **"Apri
   dashboard"**) e nella barra in alto cliccare **"Oggi"**:
   - nella timeline, nella riga **"Telefono"**, devono comparire dei blocchi tratteggiati
     (il tratteggio vuol dire "tempo stimato");
   - nella tabella **"Sessioni di oggi"** devono esserci i 2 video e i 2 siti, con
     **"Telefono"** nella colonna **"Dispositivo"**. L'ora dei video è quella della
     lettura (precisione di circa 20 minuti) e la loro durata è stimata;
   - togliere la spunta a **"includi stime"**: i blocchi tratteggiati e il loro tempo
     spariscono dai totali; rimetterla.
7. Nella barra in alto cliccare **"Impostazioni"** e guardare **"Sincronizzazioni"**: le
   due voci, **"Navigazione di Chrome sul telefono"** e **"Video guardati nell'app
   YouTube"**, devono avere un'ultima lettura recente e nessun avviso.
8. Se dopo 20 minuti non compare nulla:
   - aspettare altri 20 minuti (la sincronizzazione di Chrome a volte arriva in ritardo);
   - ricontrollare le tre condizioni qui sopra;
   - annotare cosa dice **"Sincronizzazioni"** (data dell'ultima lettura, esito, eventuali
     avvisi) e mandarlo a chi sviluppa l'estensione, senza titoli dei video né indirizzi
     dei siti.

## M7 — Diario

Serve a controllare che il diario di ieri si generi da solo e che un LLM (per esempio
ChatGPT, Claude o Gemini) riesca a leggerlo. Conviene farla un giorno dopo aver usato il PC
normalmente, con l'estensione attiva, per tutto il giorno prima.

1. Ricaricare l'estensione: aprire `chrome://extensions` e, sulla scheda "Diario Attività",
   cliccare "Ricarica" (la freccia circolare).
2. Aprire la dashboard (dall'icona dell'estensione nella barra di Chrome, cliccare **"Apri
   dashboard"**) e nella barra in alto cliccare **"Diario"**.
3. La vista si apre sul giorno di **ieri**: sotto il titolo **"Il diario di un giorno"**
   deve esserci la data di ieri, una riga **"Generato ..."** e il testo del diario, che
   comincia con **"# Diario"**, la data e il giorno della settimana. Controllare che gli
   orari e i siti della **"Timeline"** corrispondano, a grandi linee, a quello che si è
   fatto ieri. Le righe con **"~"** o **"(stimato)"** sono stime (per esempio il telefono).
4. Più in basso, in **"Copia ed esporta"**, le caselle **"Dal"** e **"Al"** devono avere
   tutte e due la data di ieri. Cliccare **"Copia per LLM"**: in alto a destra deve
   comparire **"Copiato negli appunti il diario del ..."**.
5. Aprire un LLM in un'altra scheda, incollare (Ctrl+V) e scrivere sotto: **"come ho
   passato la giornata?"**. Inviare.
6. La risposta deve descrivere la giornata in modo sensato: le ore passate online, le
   attività principali (studio, lavoro, YouTube, social...), i video guardati. Le prime
   due righe incollate spiegano all'LLM di chi sono i dati e cosa vogliono dire le stime:
   se l'LLM tratta come esatti i tempi del telefono, annotarlo.
7. Tornare nella dashboard. Scegliere **"Diari (.md)"** in **"Formato"** e cliccare
   **"Esporta"**: Chrome deve scaricare un file `diario-<data>.md` con lo stesso testo.
   Scegliere poi **"Dati grezzi (.json)"** e cliccare di nuovo **"Esporta"**: deve
   scaricare un file `diario-<data>.json`.
8. Cliccare **"Successivo ›"** per passare a oggi: compare il pulsante **"Genera il
   diario di oggi"**. Cliccarlo: compare il diario di oggi fino a questo momento, con la
   scritta **"Provvisorio"**.
9. Nella barra in alto cliccare **"Esplora"**, cercare una parola (per esempio il nome di
   un sito visitato ieri) e cliccare **"Esporta testo per LLM"**: Chrome deve scaricare un
   file `.txt` con le due righe di spiegazione, i filtri usati e le sessioni trovate, una
   per riga.

## M8 — Privacy e rifinitura

Serve a controllare che il backup salvi davvero i dati e che la pausa fermi la
registrazione. Bastano 10 minuti.

**Fare un backup**

1. Ricaricare l'estensione: aprire `chrome://extensions` e, sulla scheda "Diario Attività",
   cliccare "Ricarica" (la freccia circolare).
2. Aprire la dashboard: cliccare l'icona dell'estensione nella barra di Chrome, poi
   **"Apri dashboard"**. Nella barra in alto cliccare **"Impostazioni"** e scendere fino al
   riquadro **"Backup"**.
3. Se l'estensione registra da più di 7 giorni e non è mai stato fatto un backup, l'icona
   mostra un **"!"** e sotto la barra della dashboard c'è una riga gialla che lo ricorda.
4. Cliccare **"Esporta backup"**. Chrome scarica un file
   `diario-attivita-backup-<data>.json`. Sotto i pulsanti compare **"Backup esportato:
   ... sessioni e tutto il resto del database."** e, sopra, **"Ultimo backup:"** con la data
   e l'ora di adesso.
5. Il "!" sull'icona (se c'era) sparisce entro qualche secondo, e così la riga gialla.
6. Spostare il file scaricato in un posto fuori dal browser (per esempio una chiavetta USB
   o una cartella di cui si fa già una copia). Se si cancellano i dati di Chrome o si
   rimuove l'estensione, è l'unico modo per riavere la cronologia.
7. Per controllare che il file si possa rileggere, cliccare **"Importa backup…"** e
   scegliere lo stesso file. Deve comparire **"Nessun dato nuovo: il contenuto del backup
   era già tutto presente."**: l'importazione aggiunge solo i dati che mancano, non crea
   doppioni.

**Provare la pausa**

8. Nel riquadro **"Pausa"** scegliere **"30 minuti"** in "Durata" e cliccare **"Metti in
   pausa"**. Compare **"In pausa fino alle ..."** con l'ora tra mezz'ora, e l'icona
   dell'estensione mostra **"II"**.
9. Aprire in un'altra scheda un sito che non si è visitato oggi e restarci un minuto.
10. Tornare nella dashboard e cliccare **"Riprendi"**. Compare **"Tracciamento attivo"** e la
    scritta "II" sparisce dall'icona.
11. Cliccare **"Oggi"** nella barra in alto: il sito del passo 9 **non** deve comparire tra
    i siti né nell'elenco delle sessioni.
12. La pausa si può mettere anche dall'icona: cliccarla, poi **"1 ora"**. L'icona mostra
    "II". Cliccare **"Riprendi"** nella stessa finestra per togliere la pausa.

## M9 — Dati passati

Serve a controllare che l'estensione mostri anche il tempo passato prima di installarla:
la cronologia di Chrome di questo PC e l'esportazione di Google Takeout. Prima di
cominciare serve un'esportazione Takeout in formato JSON, scaricata ed estratta (le
istruzioni sono nella dashboard, al passo 3). Conviene fare un backup prima (sezione M8):
l'importazione non cancella niente, ma aggiunge molte sessioni. Bastano 20 minuti.

**La cronologia di Chrome di questo PC**

1. Ricaricare l'estensione: aprire `chrome://extensions` e, sulla scheda "Diario Attività",
   cliccare "Ricarica" (la freccia circolare).
2. Aprire la dashboard: cliccare l'icona dell'estensione nella barra di Chrome, poi
   **"Apri dashboard"**. Nella barra in alto cliccare **"Impostazioni"** e scendere fino al
   riquadro **"Importa dati passati"**.
3. Nella parte **"Cronologia di Chrome di questo PC"** leggere la riga **"Periodo
   coperto: dal ... al ..."** e il numero di visite lette. Il periodo deve iniziare circa 3
   mesi fa (Chrome conserva circa 90 giorni di cronologia) e finire più o meno quando
   l'estensione ha iniziato a registrare. Se compare "Non ancora importata.", cliccare
   **"Importa di nuovo"** e aspettare che compaia il periodo.

**L'esportazione di Google Takeout**

4. Se non si ha ancora un'esportazione, aprire **"Come scaricare i tuoi dati da Google
   Takeout"** (in fondo al riquadro) e seguire i passi. L'esportazione può richiedere da
   qualche minuto a qualche giorno; Google manda un'email quando è pronta. Scaricare il
   file zip ed estrarlo (tasto destro sul file → "Estrai tutto").
5. Nella parte **"Google Takeout"** cliccare **"Scegli la cartella Takeout"** e scegliere la
   cartella estratta. Chrome chiede di confermare il caricamento dei file: confermare (i
   file vengono letti solo nella pagina, non escono dal PC).
6. Compare una tabella con un file per riga. Controllare che:
   - la cronologia delle visualizzazioni di YouTube sia **"Video guardati su YouTube"**,
     quella delle ricerche **"Ricerche su YouTube"**, "Le mie attività" → Ricerca sia
     **"Ricerche Google (Le mie attività)"** e il file di Chrome **"Cronologia di
     Chrome"**, ognuno con un numero di elementi e un periodo;
   - "Le mie attività" → YouTube, se c'è, sia **"Attività YouTube (Le mie attività)"** con
     la scritta **"Non importato: ..."** (i suoi video sono già negli altri file);
   - le immagini e gli altri file siano **"non riconosciuto"**, senza numero.
7. Cliccare **"Importa"**. Una barra mostra l'avanzamento; con molti anni di cronologia può
   servire qualche minuto. Lasciare aperta la pagina.
8. Alla fine compaiono **"Aggiunte: ... · aggiornate: ... · saltate: ..."**, i motivi delle
   saltate e **"Periodo coperto: dal ... al ..."**. Il periodo deve arrivare indietro fino
   ai video più vecchi della propria cronologia di YouTube.
9. Cliccare ancora **"Scegli la cartella Takeout"**, scegliere la stessa cartella e poi
   **"Importa"**: questa volta deve comparire **"Aggiunte: 0 · aggiornate: 0"**. Importare
   due volte gli stessi file non crea doppioni.

**Vedere il passato**

10. Nella barra in alto cliccare **"Settimana / Mese"**, poi **"Mese"**. Nel menu **"Vai al
    mese…"** scegliere un mese di circa un anno fa. Devono comparire i video di YouTube di
    quel mese. Il loro tempo è stimato (Takeout dice quando si è aperto un video, non
    quanto lo si è guardato): togliendo la spunta **"includi stime"** spariscono. I siti
    visitati compaiono solo nei mesi coperti dalla cronologia di Chrome (gli ultimi 3 mesi
    circa).
11. Nella barra in alto cliccare **"Esplora"**. Pensare a un video guardato molto tempo fa e
    scrivere una parola del titolo nella casella **"Cerca"**; in **"Periodo"** lasciare
    **"Sempre"** e in **"Tipo"** scegliere **"Video"**. Il video deve comparire con la sua
    data e l'ora esatta, e in **"Dispositivo"** come **"Sconosciuto"** (Takeout non dice
    se era il PC o il telefono).
12. Se un file non viene riconosciuto, se un periodo sembra sbagliato o se un video vecchio
    non si trova, annotare il nome del file o del video cercato e mandarlo a chi sviluppa
    l'estensione (senza mandare i file di Takeout: contengono dati personali).

## Recap — Riepilogo annuale, multiannuale e pacchetti mensili per LLM

Serve a controllare che la vista "Recap" mostri da che data sono disponibili i dati,
il confronto anno per anno, i canali più costanti nel tempo e le esportazioni compatte
e mensili per un LLM. Conviene provarla dopo aver importato i dati passati (sezione M9).

1. Ricaricare l'estensione: aprire `chrome://extensions` e, sulla scheda "Diario Attività",
   cliccare "Ricarica" (la freccia circolare).
2. Aprire la dashboard e nella barra in alto cliccare **"Recap"**.
3. Sotto il titolo, controllare la riga **"Dati dal … al … · … giorni attivi · … mesi · … anni"**:
   deve mostrare l'intero arco di tempo importato e registrato.
4. Controllare i quattro numeri in alto, il grafico **"Andamento per mese e categoria"** e
   la tabella **"Confronto anno per anno"**.
5. Cliccare un anno nella tabella (o sceglierlo nel menu in alto al posto di **"Tutti gli
   anni"**): tutti i numeri, il grafico e l'elenco dei mesi devono filtrarsi su quell'anno.
   Tornare su **"Tutti gli anni"**.
6. Guardare **"Canali più costanti nel tempo"**: in cima devono esserci i canali seguiti
   in più mesi diversi, non solo quelli con un picco in una singola settimana.
7. Togliere la spunta a **"includi stime"**: i dati stimati (telefono e Takeout) spariscono
   dai totali; rimetterla.
8. Nel riquadro **"Analisi con un LLM"**:
   - cliccare **"Copia sintesi per LLM"** e incollare in un editor o in un LLM per
     controllare che il testo sia compatto e leggibile;
   - cliccare **"Esporta sintesi (.md)"** e **"Esporta pacchetto mensile (.json)"** per
     verificare che Chrome scarichi i due file `diario-recap-...`;
   - nella tabella **"Riepilogo mese per mese"**, cliccare **"Copia LLM"** o **".md"** su
     un singolo mese per ottenere il dossier dettagliato di quel mese.

## Archivio video — Ricerca dettagliata (stile Everything) su tutti i video YouTube

Serve a verificare di poter scorrere e cercare tra **tutti** i video YouTube mai guardati
(importati da Google Takeout, registrati su PC o sincronizzati dal telefono), senza il
limite delle 500 righe di "Esplora" e con gli operatori avanzati in stile Everything.

1. Ricaricare l'estensione: aprire `chrome://extensions` e, sulla scheda "Diario Attività",
   cliccare "Ricarica" (la freccia circolare).
2. Aprire la dashboard e nella barra in alto cliccare **"Archivio video"** (in alternativa,
   cliccare l'icona dell'estensione e premere **"Archivio video ↗"**).
3. Verificare nella barra in basso il numero totale di **video unici** e di
   **visualizzazioni** indicizzate: devono comparire tutti i video importati da Takeout e
   quelli registrati, e scorrendo la tabella si può arrivare fino al video più vecchio senza
   troncamenti.
4. Provare i pulsanti **"Video unici"** e **"Tutte le visualizzazioni"**:
   - in **"Video unici"** un video rivisto più volte compare una sola volta con il badge
     `×N` e il pulsante **"Storico"**: cliccarlo mostra tutte le date in cui lo si è visto;
   - cliccare **"Azzera filtri"** per tornare all'elenco completo.
5. Cliccare **"Sintassi (?)"** in alto a destra per vedere gli operatori e provarne alcuni:
   - cercare con `|` (es. `storia | scienza`), esclusione `-tipo:short`, frase esatta
     `"..."`, canale `canale:"Nome Canale"`, anno `dal:2024 al:2024`, durata `durata:>=15m`,
     orario `ore:22-2`, rivisti `volte:>=2`;
   - provare i pulsanti **`Aa`**, **`\b`** e **`.*`** (espressioni regolari);
   - verificare che le parole trovate siano evidenziate nei titoli e nei canali.
6. Nella barra laterale a sinistra:
   - provare le **Viste rapide** (*Solo video*, *Solo Shorts*, *YouTube Music*, *Rivisti più
     volte*, *Tutte le attività (web + YT)*);
   - espandere un anno in **Anni e mesi** e cliccare un mese;
   - scrivere parte del nome di un canale in **Filtra tra tutti i canali…** e cliccarlo.
7. Selezionare uno o più video con le caselle di spunta e provare **"Categoria ai canali"**
   (o **"Categoria ai video"**), **"Copia URL"** ed **"Esporta"** (CSV, JSON, Markdown o
   Testo per LLM).
8. Cliccare l'icona dell'estensione nella barra di Chrome e scrivere una parola o
   `canale:...` nella casella **"Cerca tra tutti i video YouTube…"**: devono comparire i
   risultati istantanei con il link **"Vedi tutti ↗"** verso l'archivio completo.
9. **Tema chiaro / scuro:** cliccare il pulsante **☀ Chiaro** / **☾ Scuro** in alto a
   destra nella dashboard o in **Archivio video** per forzare il tema chiaro (o scuro)
   anche se il sistema usa l'altro tema; la scelta si applica subito anche al popup e si
   può riportare su **"Automatico (segue il sistema)"** da **Impostazioni → Aspetto**.

## M10 — Archivio personale

Serve a controllare che l'estensione consegni le sessioni all'archivio personale, il
programma su questo PC registrato come `com.robertoreale.lifelog`. Nessun dato passa da
internet: Chrome avvia il programma e gli passa le sessioni direttamente. Bastano 10 minuti.

1. Ricaricare l'estensione: aprire `chrome://extensions` e, sulla scheda "Diario Attività",
   cliccare "Ricarica" (la freccia circolare). L'estensione ora usa anche il permesso per
   comunicare con i programmi installati sul PC.
2. Sempre in `chrome://extensions`, controllare che l'**ID** di "Diario Attività" sia
   ancora lo stesso di prima, cioè quello scritto in `allowed_origins` nel file
   `com.robertoreale.lifelog.json` dell'archivio. Se l'ID è diverso, l'archivio rifiuta la
   connessione: va aggiornato quel file, non l'estensione.
3. Aprire la dashboard (icona dell'estensione → **"Apri dashboard"**), cliccare
   **"Impostazioni"** e guardare il riquadro **"Sincronizzazioni"**: sotto la nota sugli
   altri computer c'è la riga **"Archivio personale: ..."**. Prima del primo invio dice
   **"Archivio personale: non collegato"**.
4. Chiudere Chrome del tutto (tutte le finestre) e riaprirlo: all'avvio l'estensione invia
   le sessioni all'archivio. Il primo invio manda tutte le sessioni, a blocchi di 500, e può
   richiedere qualche minuto se sono molte.
5. Tornare in **"Impostazioni"** e ricaricare la pagina (F5): la riga deve dire
   **"Archivio personale: ultimo invio <data> alle <ora>"**, con la data e l'ora di
   pochi minuti fa.
6. Controllare nell'archivio (la sua cartella `data/inbox`) che siano arrivate le sessioni.
7. Lasciare Chrome aperto per più di un'ora e ricaricare **"Impostazioni"**: l'ora
   dell'ultimo invio deve essere cambiata (l'estensione invia ogni 60 minuti le sessioni
   degli ultimi 14 giorni, e tutte una volta alla settimana).
8. Se la riga resta **"non collegato"** dopo il riavvio, l'archivio non è raggiungibile
   (programma non installato o ID diverso, vedi il passo 2): l'estensione continua a
   registrare normalmente e riprova da sola ogni ora.
