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
   - le visite più brevi di 3 secondi;
   - le pagine interne di Chrome (`chrome://...`, la pagina "Nuova scheda") e la pagina di
     debug stessa;
   - il tempo in cui il computer è rimasto senza essere usato per più di un minuto;
   - i video di YouTube (`/watch` e Shorts): arrivano nella tappa M2.
9. Se qualcosa non torna (un sito mancante, una durata molto diversa), annotare quale sito,
   a che ora e quanto tempo ci si è rimasti, e mandarlo a chi sviluppa l'estensione.
10. Il pulsante "Salva ora" scrive subito l'attività in corso. Quando si sta guardando la
    pagina di debug di solito non c'è nessuna attività in corso (aprendola, il sito di
    prima è già stato salvato), quindi è normale che compaia "nessuna attività in corso da
    salvare".
