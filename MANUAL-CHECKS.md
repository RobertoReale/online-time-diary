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
