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
