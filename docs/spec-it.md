# Piano di sviluppo – Tracker personale di attività (PC + telefono + YouTube)

Nov 29, 2026 · @Roberto

## Come usare questo documento

Questo documento è la specifica completa da dare a un LLM che scrive codice (Claude Code, Cursor o simili). Va costruito **una milestone alla volta**, nell'ordine della sezione "Milestone": ognuna produce qualcosa che funziona e si può provare prima di passare alla successiva.

Regole per l'LLM che sviluppa:

1. Leggi tutto il documento prima di scrivere codice, poi lavora solo sulla milestone corrente.
2. Alla fine di ogni milestone verifica i criteri di accettazione, scrivi cosa hai fatto e cosa resta, e fermati in attesa di conferma.
3. Non aggiungere dipendenze, server, account o permessi non elencati qui senza chiedere.
4. Codice semplice e commentato in italiano: chi lo usa non è necessariamente uno sviluppatore esperto.
5. Quando un dettaglio di YouTube o di Chrome non corrisponde a quanto scritto qui (le pagine e le API cambiano), verifica sul campo, adatta e segnala la differenza.
6. I dati sono personali e sensibili: nessun dato esce dal browser nella versione base.

Per chi lo usa: per far partire il lavoro, incolla nell'LLM tutto il documento (esportato in Markdown) e poi il prompt dell'ultima sezione.

## Obiettivo e principi

L'obiettivo è un'estensione per Chrome che registri in automatico come passo il tempo online, su PC e telefono, con YouTube in dettaglio. Deve mostrarlo in una dashboard sempre aggiornata e produrre ogni giorno un diario leggibile da un LLM.

**Lo scopo personale:** capire cosa cerco e cosa guardo, a che ora e per quanto tempo, soprattutto quanto tempo va ai video, per decidere cosa cambiare. Ogni scelta del piano serve a questo scopo; il resto non si costruisce.

**Cosa deve rispondere, ogni giorno:** quanto tempo ho passato e su cosa (siti, video, canali), in quali categorie, a che ora, da quale dispositivo. Per YouTube deve distinguere i minuti guardati davvero dai video solo aperti o ascoltati in sottofondo.

**Principi:**

- **Locale prima di tutto:** tutti i dati restano nel browser del PC (IndexedDB), sempre, anche nella versione avanzata. Nessun server, nessun account, nessun dato inviato a terzi.
- **Automatico:** dopo l'installazione non serve fare nulla; correggere una categoria è facoltativo. Semplice: a ogni bivio si sceglie la soluzione più facile da costruire e mantenere che risponde allo scopo.
- **Dati grezzi + dati organizzati:** si conservano le sessioni originali; categorie e riassunti si ricalcolano sopra, così una regola nuova vale anche per il passato.
- **Pronto per crescere:** ID univoci e campi dispositivo e sorgente fin da subito, così le funzioni avanzate si aggiungono senza riscrivere nulla.

**Decisioni già prese:**

| Tema | Decisione |
| --- | --- |
| Piattaforma | Estensione Chrome, Manifest V3 (funziona anche su Edge, Brave e altri browser Chromium) |
| Linguaggio | JavaScript moderno (ES modules), nessun passaggio di build obbligatorio |
| Database | IndexedDB tramite la libreria Dexie.js (file incluso nel progetto) |
| Grafici | Chart.js (file incluso nel progetto) |
| Lingua interfaccia | Italiano |
| Dati dal telefono (base) | Nessuna app da installare: i dati arrivano dall'account Google (cronologia YouTube e cronologia Chrome sincronizzata) |
| Server | Nessuno, mai: i dati restano sul PC |

**Come funziona in pratica:**

| Dove | Cosa installo | Cosa viene registrato |
| --- | --- | --- |
| PC | Solo l'estensione di Chrome | Siti, ricerche, video YouTube con minuti esatti, orari |
| Telefono | Niente | Video visti nell'app YouTube (titolo e ora circa, non i minuti) e siti visitati con Chrome (orari esatti, durata stimata) |

La "sincronizzazione" la fa Google: l'app YouTube scrive nella cronologia dell'account, Chrome sul telefono nella cronologia sincronizzata. L'estensione sul PC legge da lì ogni 15–20 minuti, mentre il PC è acceso, e recupera anche gli arretrati.

&#91;embedded content: da dove arrivano i dati · telefono, account Google, PC\]

L'unica cosa installata è l'estensione sul PC: i dati del telefono passano dall'account Google, quelli del PC arrivano diretti.

**Condizioni necessarie:** stesso account Google su PC e telefono; sincronizzazione della cronologia di Chrome attiva; cronologia di YouTube non in pausa; sul telefono, navigare con Chrome (con altri browser i siti visitati dal telefono non arrivano).

## Architettura della versione base

L'estensione ha quattro parti che comunicano tramite messaggi e un unico database locale: il service worker raccoglie e salva, lo script su YouTube osserva il player, la dashboard e il popup leggono e mostrano.

| Parte | Dove gira | Cosa fa |
| --- | --- | --- |
| Service worker | In background (Manifest V3) | Ascolta gli eventi di schede e finestre, produce heartbeat, li unisce in sessioni, sincronizza i dati dal telefono, classifica, genera il diario |
| Content script YouTube | Ogni pagina youtube.com | Legge stato del player, titolo, canale, ID del video, e manda heartbeat al service worker |
| Dashboard | Pagina dell'estensione (dashboard.html) | Mostra oggi, settimana, mese; correzione delle categorie; esportazioni; impostazioni |
| Popup | Icona dell'estensione | Riepilogo di oggi in 3 numeri, pulsante pausa, link alla dashboard |

**Vincoli di Manifest V3 da rispettare:**

- Il service worker viene spento da Chrome dopo circa 30 secondi senza eventi. Nessuno stato importante solo in memoria: la sessione in corso va salvata in `chrome.storage.session`, i dati in IndexedDB.
- Per i timer usare `chrome.alarms` (intervallo minimo 30 secondi), mai `setInterval` nel service worker.
- Gli script di contenuto non possono essere ES modules: `content/youtube.js` è un file unico senza `import`.
- Dashboard, popup e service worker hanno la stessa origine (`chrome-extension://<id>`), quindi leggono lo stesso database IndexedDB.

**Struttura delle cartelle:**

```
diario-attivita/
  manifest.json
  background/
    service-worker.js    punto di ingresso: listener e allarmi
    tracker.js           scheda attiva, finestra, inattività, heartbeat
    sessions.js          heartbeat → sessioni (unione)
    history-sync.js      visite sincronizzate dal telefono
    yt-history-sync.js   cronologia dell'account YouTube
    classifier.js        regole → categoria
    journal.js           diario giornaliero
    db.js                schema Dexie e funzioni di accesso
  content/
    youtube.js           osservatore del player YouTube
  dashboard/
    dashboard.html  dashboard.js  dashboard.css
  popup/
    popup.html  popup.js
  shared/
    categories.js        categorie e regole predefinite
    utils.js             date, normalizzazione URL, ID
  lib/
    dexie.mjs  chart.umd.js
  tests/
    *.test.js            test delle funzioni pure (node --test)
```

**manifest.json di partenza:**

```json
{
  "manifest_version": 3,
  "name": "Diario Attività",
  "version": "0.1.0",
  "description": "Registra in locale il tempo online su PC e telefono, con YouTube in dettaglio.",
  "permissions": ["tabs", "history", "idle", "storage", "unlimitedStorage", "alarms"],
  "host_permissions": ["https://www.youtube.com/*"],
  "background": { "service_worker": "background/service-worker.js", "type": "module" },
  "content_scripts": [{
    "matches": ["https://www.youtube.com/*"],
    "js": ["content/youtube.js"],
    "run_at": "document_idle"
  }],
  "action": { "default_popup": "popup/popup.html" },
  "incognito": "not_allowed"
}
```

Facoltativo, deciso al momento della build: aggiungere `"chrome_url_overrides": { "newtab": "dashboard/dashboard.html" }` per avere la dashboard come pagina "nuova scheda". Chrome non permette di attivarlo o disattivarlo dalle impostazioni, quindi va scelto nel manifest.

Installazione in sviluppo: `chrome://extensions` → Modalità sviluppatore → Carica estensione non pacchettizzata → cartella `diario-attivita`.

## Modello dati

L'unità di base è la **sessione**: un intervallo continuo passato su una cosa sola (una pagina, un video), con inizio, fine, dispositivo e categoria. Tutto il resto (riepiloghi, grafici, diario) si calcola dalle sessioni.

**Schema Dexie (versione 1):**

```js
db.version(1).stores({
  sessions:  'id, start, day, device, source, domain, category, [day+category], yt.videoId',
  summaries: 'day',          // riepilogo calcolato per giorno
  journals:  'day',          // diario testuale per giorno
  rules:     '++id, type',   // regole di classificazione
  overrides: 'key',          // correzioni manuali dell'utente
  ytSeen:    'key',          // videoId|giorno già registrati (deduplica)
  ytMeta:    'videoId',      // cache di titolo, canale, durata dei video
  meta:      'key'           // stato delle sincronizzazioni, versione schema
});
```

**Record di una sessione:**

```js
{
  id: 'c1f6…',                 // UUID (crypto.randomUUID()), stabile: serve anche al backend futuro
  start: 1764423900000,       // ms dall'epoch
  end: 1764426000000,
  durationSec: 2100,
  day: '2026-11-29',          // data locale (fuso dell'utente) dell'inizio
  device: 'pc',               // 'pc' | 'phone' | 'unknown'
  source: 'youtube',          // 'tab' | 'youtube' | 'chrome_sync' | 'yt_account'
  url: 'https://www.youtube.com/watch?v=abc123',  // normalizzato
  domain: 'youtube.com',
  title: 'Titolo del video',
  mode: 'foreground',         // 'foreground' | 'background_audio'
  timePrecision: 'exact',     // 'exact' | 'approx' | 'day'
  estimated: false,           // true se la durata è stimata e non misurata
  category: 'intrattenimento',
  categorySource: 'rule',     // 'rule' | 'override' | 'llm' | 'default'
  yt: {                       // null se non è YouTube
    videoId: 'abc123', channel: 'Nome canale', channelUrl: '/@canale',
    isShort: false, videoDurationSec: 1260,
    watchedSec: 1180,         // secondi di riproduzione effettiva
    maxPositionSec: 1240      // punto più avanzato raggiunto
  },
  updatedAt: 1764426000000
}
```

**Come nasce una sessione (logica "attività corrente"):**

1. Il tracker tiene in `chrome.storage.session` una sola **attività corrente**: `{ sessionId, key, start, lastSeen, dati }`. La `key` identifica cosa stai facendo: per una scheda è l'URL normalizzato; per YouTube è `yt:<videoId>:<mode>`.
2. Ogni evento che cambia attività (cambio scheda, nuova pagina, finestra non più in primo piano, inattività, video che passa da primo piano a sottofondo) **chiude** quella corrente con `end = adesso` e ne apre una nuova.
3. Ogni 30 secondi (allarme `checkpoint`) il tracker aggiorna `lastSeen` e scrive la sessione nel database con `put` sullo stesso `id`. Se Chrome spegne il service worker si perdono al massimo 30 secondi.
4. Al risveglio del service worker: se `adesso - lastSeen > 90 s`, la sessione si chiude a `lastSeen` (il PC era in sospensione o Chrome era chiuso) e non viene allungata.
5. Sessioni sotto i 3 secondi si scartano: sono passaggi veloci tra schede. La soglia è configurabile.
6. Una sessione che attraversa la mezzanotte si divide in due, una per giorno.

**Normalizzazione degli URL** (`shared/utils.js`):

- Togliere `#frammento` e i parametri di tracciamento (`utm_*`, `fbclid`, `gclid`, `si`, `feature`, `pp`).
- YouTube: tenere solo `v` per i video e l'ID per gli Shorts (`/shorts/<id>`).
- Ricerche Google: tenere `q`, che è informazione preziosa per il diario ("ricerca: …").
- Siti nella lista "solo dominio": salvare solo il dominio, senza URL completo e senza titolo.

**Riepilogo giornaliero** (tabella `summaries`), ricalcolato per oggi a ogni aggiornamento e salvato per i giorni passati:

```js
{
  day: '2026-11-29',
  totalSec: 21600,
  byCategory: { studio: 7200, intrattenimento: 5400, … },
  byDevice:   { pc: 18000, phone: 3600 },
  byHour:     [0, 0, …, 1800, …],   // 24 valori in secondi
  topDomains: [{ domain, sec }],      // primi 20
  youtube: { watchedSec, videos, shorts, backgroundSec, topChannels: [{ channel, sec }] },
  firstActivity: '08:12', lastActivity: '00:47'
}
```

## Versione base: specifica dei moduli

La versione base è composta da sette moduli. I primi tre raccolgono dati (PC, YouTube, telefono), gli altri quattro li organizzano, li mostrano e li proteggono.

### B1 · Tracciamento del tempo sul PC (`tracker.js`)

**Cosa conta come attività:** la scheda attiva della finestra Chrome in primo piano, mentre l'utente non è inattivo.

Eventi da ascoltare:

- `chrome.tabs.onActivated`, `chrome.tabs.onUpdated` (solo per la scheda attiva, quando cambiano `url` o `title`), `chrome.tabs.onRemoved`.
- `chrome.windows.onFocusChanged`: con `WINDOW_ID_NONE` Chrome non è più in primo piano e l'attività in primo piano si chiude.
- `chrome.idle.onStateChanged` con `chrome.idle.setDetectionInterval(60)`: `idle` o `locked` chiudono l'attività.
- `chrome.runtime.onStartup` e `onInstalled`: ripristino dello stato e controllo delle sessioni rimaste aperte.

Regole:

- **Eccezione video:** se la scheda attiva è YouTube con un video in riproduzione, lo stato `idle` non chiude l'attività (chi guarda un video non tocca mouse e tastiera). Lo stato `locked` invece la chiude sempre.
- **Audio in sottofondo:** se Chrome non è in primo piano ma una scheda ha `tab.audible === true`, si registra una sessione `mode: 'background_audio'` per quella scheda. Per YouTube questo lo gestisce il content script (B2).
- **Da ignorare:** `chrome://`, `chrome-extension://`, `about:`, la pagina nuova scheda, `file://` (quest'ultima configurabile).
- **Pausa:** se `meta.paused` è vero, il tracker non registra nulla e l'icona mostra il badge "II".
- Per le pagine di YouTube che non sono video (home, ricerca, canale) vale il tracciamento normale, con titolo leggibile: "YouTube · home", "YouTube · ricerca: \<testo>". Per `/watch` e `/shorts` le sessioni le crea solo il modulo B2, per non contare il tempo due volte.

**Ricerche** ("cosa cerco"): ogni pagina di risultati diventa anche una ricerca, con testo e ora, nel campo `search: { engine, query }` della sessione. Motori riconosciuti: Google (`q`), YouTube (`/results?search_query=`), Bing (`q`), DuckDuckGo (`q`), Ecosia (`q`). Le ricerche fatte con Chrome sul telefono arrivano allo stesso modo da B3a; quelle fatte dentro l'app YouTube o l'app Google del telefono non sono visibili.

### B2 · YouTube sul PC (`content/youtube.js`)

**Obiettivo:** per ogni video sapere titolo, canale, se è uno Short, il tempo passato sulla pagina e i secondi di riproduzione effettiva.

- **Navigazione:** YouTube è una single-page app. Ascoltare l'evento `yt-navigate-finish` su `document`. Come rete di sicurezza, controllare `location.href` ogni secondo.
- **Il player:** `document.querySelector('#movie_player video')` (in alternativa `video.html5-main-video`). Riagganciare i listener quando l'elemento cambia. Eventi: `play`, `playing`, `pause`, `ended`, `seeked`, `ratechange`.
- **ID del video:** dal parametro `v` di `/watch` o dal percorso `/shorts/<id>`.
- **Titolo e canale:** prima dal DOM (`ytd-watch-metadata h1`, `ytd-watch-metadata ytd-channel-name a`), poi da `document.title` senza " - YouTube". Se mancano, il service worker chiama l'oEmbed pubblico `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=<id>&format=json` (restituisce `title`, `author_name`, `author_url`) e salva in `ytMeta`.
- **Pubblicità:** se `#movie_player` ha la classe `ad-showing`, il tempo non conta come visione.
- **Tempo guardato:** un timer di 1 secondo nello script; se il video è in riproduzione (non in pausa, non finito, nessuna pubblicità) aggiunge il tempo reale trascorso a `watchedSec`. Aggiorna `maxPositionSec` con `currentTime`, ignorando i salti superiori a 3 secondi.
- **Modalità:** `foreground` se `document.visibilityState === 'visible'` e `document.hasFocus()`; `background_audio` se il video va ma la scheda è nascosta o Chrome non è in primo piano.
- **Messaggi al service worker:** `{ type: 'yt-heartbeat', ts, videoId, title, channel, channelUrl, isShort, videoDurationSec, currentTime, playing, mode, watchedDeltaSec }`. Si manda ogni 15 secondi durante la riproduzione e subito a ogni play, pausa, fine, cambio video o cambio di modalità.
- **Nel service worker:** la chiave dell'attività è `yt:<videoId>:<mode>`. Un video in pausa con la scheda in primo piano resta la stessa sessione: `durationSec` (tempo sulla pagina) cresce, `watchedSec` no, e dopo 60 secondi senza input vale la regola di inattività.
- Ogni video registrato aggiunge `videoId|giorno` alla tabella `ytSeen`, che serve alla deduplica di B3.

### B3 · Dati dal telefono

Il telefono non ha nulla installato. I dati arrivano tramite il PC da due fonti, ciascuna con il suo allarme.

**B3a · Navigazione sincronizzata (`history-sync.js`, ogni 15 minuti)**

1. Leggere `meta.lastHistorySync` e chiamare `chrome.history.search({ text: '', startTime: lastHistorySync - 3600000, endTime: Date.now(), maxResults: 5000 })`. L'ora di sovrapposizione serve a prendere le visite sincronizzate in ritardo.
2. Per ogni risultato, `chrome.history.getVisits({ url })`, tenendo solo le visite con `visitTime >= startTime` e `isLocal === false` (visita fatta su un altro dispositivo).
3. Se il campo `isLocal` non esiste (versione di Chrome vecchia), disattivare la funzione e mostrarlo nelle impostazioni.
4. Scartare le transizioni `reload`, `auto_subframe`, `manual_subframe`.
5. **ID deterministico:** `sync-<visitId>`, così rileggere le stesse visite non crea doppioni.
6. **Durata stimata:** ordinate le visite dal telefono per ora, durata = tempo fino alla visita successiva, con un massimo di 5 minuti; l'ultima visita di una serie vale 1 minuto. `estimated: true`, `device: 'phone'`, `source: 'chrome_sync'`.
7. Le visite a `youtube.com/watch` dal browser del telefono compilano anche `yt.videoId`.

Presupposto: gli unici dispositivi sincronizzati sono questo PC e il telefono. Se ci sono altri computer, le loro visite risulterebbero "telefono"; va scritto nelle impostazioni.

**B3b · Video guardati nell'app YouTube (`yt-history-sync.js`, ogni 20 minuti)**

La pagina `https://www.youtube.com/feed/history` mostra i video visti con l'account da qualsiasi dispositivo. Tre modi di leggerla, da provare in ordine:

1. **Dal service worker:** `fetch('https://www.youtube.com/feed/history', { credentials: 'include' })`. Se nella risposta non ci sono video o c'è la richiesta di accesso, passare al modo 2.
2. **Da una scheda YouTube già aperta:** messaggio al content script, che esegue la stessa `fetch('/feed/history')` dalla propria origine e restituisce il risultato.
3. **Scheda in background:** `chrome.tabs.create({ url, active: false })`, lettura tramite content script, chiusura della scheda. Da implementare solo se i modi 1 e 2 non bastano: al massimo ogni 2 ore, disattivabile nelle impostazioni.

**Lettura della pagina:**

- Estrarre il JSON di `var ytInitialData = …;` dall'HTML.
- Percorrerlo in modo ricorsivo e generico, nell'ordine del documento: YouTube cambia spesso la struttura (`videoRenderer`, `lockupViewModel`, `reelItemRenderer`, `shortsLockupViewModel`), quindi va raccolto ogni oggetto che contiene un `videoId` (o `contentId`) insieme a un titolo.
- Tenere traccia dell'ultima intestazione di sezione incontrata ("Oggi", "Ieri", nome di un giorno della settimana, data come "27 nov") e assegnare a ogni video il giorno di quella sezione. La funzione che converte l'intestazione in data va scritta per italiano e inglese e coperta da test.
- Leggere anche, se presenti, il canale e la durata del video.
- Basta la prima pagina dei risultati (gli ultimi video circa): con la lettura ogni 20 minuti è sufficiente.

**Deduplica e salvataggio:**

- Se esiste già una sessione del PC con lo stesso `yt.videoId` nello stesso giorno, il video è stato visto sul PC: non si registra.
- Se `videoId|giorno` è già in `ytSeen`, è già stato registrato: non si registra.
- Altrimenti si crea una sessione con `device: 'phone'`, `source: 'yt_account'` e `estimated: true`.
- **Ora:** se il video compare per la prima volta in una lettura di oggi, l'inizio è l'ora della lettura (`timePrecision: 'approx'`, precisione di circa 20 minuti). Se il giorno è passato, l'inizio è a mezzogiorno di quel giorno con `timePrecision: 'day'`.
- **Durata stimata:** la durata del video se nota, con un massimo di 20 minuti; per gli Shorts 30 secondi. La dashboard mostra le stime separate (barre tratteggiate) e ha un interruttore "includi stime".

### B4 · Organizzazione automatica (`classifier.js`)

**Categorie predefinite** (modificabili): studio, lavoro, sviluppo e tecnologia, informazione, intrattenimento, social, musica e podcast, comunicazione (email, chat), shopping, servizi e utilità, non classificato.

**Tipi di regola** (in `rules`, ognuna con una priorità):

| Tipo | Esempio | Assegna |
| --- | --- | --- |
| `domain` (anche sottodomini) | `stackoverflow.com` | sviluppo e tecnologia |
| `urlPrefix` | `https://www.youtube.com/feed/subscriptions` | intrattenimento |
| `ytChannel` | `Nome canale` | studio |
| `keyword` (sul titolo, maiuscole indifferenti) | `lezione\|tutorial\|corso` | studio |

L'ordine di decisione è: correzione manuale (`overrides`, per URL, dominio o canale), poi regola con la priorità più alta, poi "non classificato". Per YouTube si prova prima il canale, poi le parole chiave nel titolo, poi la regola di dominio.

`shared/categories.js` contiene circa 150 regole iniziali per i siti e i servizi più comuni (Google, YouTube, social, giornali italiani, posta, e-commerce, strumenti di sviluppo).

**Riclassificazione:** quando cambiano regole o correzioni, si riclassificano tutte le sessioni a blocchi di 500, in background, e si ricalcolano i riepiloghi dei giorni toccati. Così ogni correzione vale anche per il passato.

**Coda "da classificare":** la dashboard elenca domini e canali non classificati, ordinati per tempo totale. Un clic su una categoria crea la correzione per tutto il dominio o il canale.

### B5 · Dashboard e popup

**Viste della dashboard:**

| Vista | Contenuto |
| --- | --- |
| Oggi | Quattro numeri in alto (tempo totale, PC/telefono, minuti YouTube guardati, numero di video); timeline delle 24 ore con due corsie PC e telefono, blocchi colorati per categoria; barre per categoria; siti principali; video e canali principali; elenco cronologico delle sessioni |
| Settimana / Mese | Barre impilate per giorno e categoria; confronto con il periodo precedente ("+3 h di YouTube"); mappa ora × giorno della settimana |
| Esplora | Ricerca nelle sessioni per testo, sito, canale, categoria, dispositivo, intervallo di date |
| Categorie | Coda "da classificare", modifica di regole e categorie, colori |
| Diario | Il diario di ogni giorno, con i pulsanti copia ed esporta |
| Impostazioni | Pausa, liste di esclusione, sincronizzazioni, backup, cancellazione dati |

**Aggiornamento automatico:** dopo ogni scrittura (al massimo una ogni 5 secondi) il service worker manda il messaggio `{ type: 'data-changed', day }`. La vista aperta ricarica solo i dati di quel giorno. Come rete di sicurezza la dashboard si aggiorna comunque ogni 30 secondi.

**Popup:** tempo totale di oggi, categoria principale, minuti YouTube di oggi, pulsante pausa (1 ora / fino a domani / riprendi), pulsante "Apri dashboard".

Stile grafico: pulito, chiaro e scuro automatici, un colore fisso per categoria in tutte le viste, testi in italiano, orari nel formato 24 ore.

**Vista YouTube** (il cuore dello scopo), nella pagina Oggi e come vista a sé per settimana e mese:

- Minuti guardati, numero di video e di Shorts, minuti in sottofondo, separati per PC e telefono.
- Canali principali per tempo, e video più lunghi.
- In che ore del giorno guardi video (barre per ora) e il confronto con la settimana precedente.
- Le ricerche fatte su YouTube, in ordine di ora.

**Vista Esplora** (ricerca e filtri su tutto quello che è stato registrato):

- **Casella di ricerca** su titolo, URL, dominio, canale e testo delle ricerche, senza distinzione tra maiuscole e minuscole.
- **Filtri combinabili:** intervallo di date (oggi, ieri, 7 giorni, 30 giorni, personalizzato), dispositivo (PC / telefono), tipo (pagina, video, Short, ricerca), categoria, sito, canale YouTube, fascia oraria, durata minima.
- **Raggruppa per:** nessuno (elenco delle sessioni), sito, canale, giorno o categoria; ogni gruppo mostra il tempo totale e il numero di sessioni.
- **In cima ai risultati:** tempo totale e numero di elementi trovati.
- **Ordina** per data, durata o nome; clic su un elemento per aprire la pagina.
- **Azioni sui risultati:** cambia categoria a tutti, esporta in CSV, JSON o come testo per LLM.
- Filtri salvati nell'URL della pagina (`dashboard.html#esplora?...`), così una ricerca si può salvare tra i preferiti.
- **Implementazione semplice:** caricare con Dexie le sessioni dell'intervallo di date (indice `start`) e filtrare in memoria. Con qualche migliaio di sessioni al mese è istantaneo; non serve un motore di ricerca.

### B6 · Diario giornaliero per un LLM (`journal.js`)

**Quando:** ogni giorno alle 00:05 (allarme) si genera il diario del giorno appena finito; all'avvio si generano i giorni mancanti. Quello di oggi si genera su richiesta.

**Regole di compattazione:** sessioni consecutive sullo stesso sito, a meno di 2 minuti l'una dall'altra, diventano un unico blocco. I blocchi sotto il minuto si omettono, tranne video e ricerche. Le stime sono sempre indicate.

**Formato (Markdown):**

```markdown
# Diario 2026-11-29 (domenica)
Totale online: 6 h 10 min · PC 5 h 05 · telefono ~1 h 05 (stimato)
Per categoria: studio 2 h 10 · intrattenimento 1 h 45 · social 0 h 50 · …
YouTube: 14 video (3 Shorts), 1 h 32 guardati, 20 min in sottofondo

## Timeline
- 09:12–10:40 · PC · studio · docs.python.org, stackoverflow.com (1 h 28)
- 10:41–11:05 · PC · YouTube · "Titolo del video" — Canale · guardati 22 su 24 min
- ~13:20 · telefono · YouTube · "Titolo" — Canale (durata non misurata)

## Ricerche
- "come funziona indexeddb" (10:02)

## Note
- Prima attività 09:12, ultima 00:47
```

**Esportazione:** "Copia per LLM" copia negli appunti il diario del periodo scelto, preceduto da due righe di contesto (chi sono i dati, cosa significano le stime). "Esporta" salva un file `.md` (diari concatenati) o un `.json` (sessioni e riepiloghi grezzi) per un intervallo di date.

### B7 · Privacy, impostazioni e backup

- **Lista nera:** domini mai registrati.
- **Lista "solo dominio":** domini di cui si salva solo il nome, senza URL né titolo (banca, salute, siti personali).
- **Pausa** con durata, e incognito sempre escluso (`"incognito": "not_allowed"`).
- **Conservazione:** sessioni grezze tenute per N mesi (predefinito: sempre); riepiloghi e diari sempre.
- **Backup:** esportazione completa del database in un file JSON, e importazione con unione per `id` (nessun doppione). Ogni 7 giorni senza backup, un promemoria con un badge sull'icona.
- **Cancellazione:** di un giorno, di un intervallo, di tutto, con conferma.
- Nessuna richiesta di rete tranne quelle a `youtube.com` descritte in B2 e B3b.

## Versione base: milestone e test

La versione base si costruisce in nove milestone. Ognuna ha test automatici, che l'LLM esegue da solo, e una verifica manuale di pochi minuti che fa l'utente su Chrome con i suoi account.

**Come si testa senza l'utente:**

- **Test unitari** con `node --test` su tutte le funzioni pure: normalizzazione URL, unione delle sessioni, divisione a mezzanotte, estrazione delle ricerche, regole di classificazione, lettura di `ytInitialData`, conversione "Oggi / Ieri / 27 nov" in data, deduplica, generazione del diario. Per questo la logica va scritta in funzioni pure separate dalle API `chrome.*`.
- **Test nel browser** con Playwright: Chromium con l'estensione caricata (`launchPersistentContext` con `--disable-extensions-except` e `--load-extension`), pagine locali di prova, poi lettura del database dalla pagina dell'estensione.
- **Pagina YouTube finta** (`tests/fixtures/youtube-watch.html`): un `<video>` dentro `#movie_player` e la struttura `ytd-watch-metadata` con titolo e canale, per provare B2 senza internet, senza account e senza il banner dei cookie.
- **File di esempio** per B3b: `tests/fixtures/feed-history-*.html`. All'inizio l'LLM ne crea uno sintetico; alla milestone M6 l'utente salva una copia reale della sua pagina della cronologia (Ctrl+S), che resta sul suo PC.
- Le dipendenze di sviluppo (Playwright) stanno in `package.json` e servono solo ai test: l'estensione resta senza build.

**Cosa richiede per forza l'utente:** il proprio account YouTube, la sincronizzazione con il telefono, l'uso reale per qualche giorno. Sono le verifiche manuali qui sotto.

| # | Milestone | Contenuto | Fatta quando (test automatici) | Verifica manuale dell'utente |
| --- | --- | --- | --- | --- |
| M0 | Struttura | Cartelle, manifest, Dexie e Chart.js inclusi, `db.js`, test runner, avvio Playwright con l'estensione | L'estensione si carica senza errori; `npm test` passa | Caricare l'estensione in Chrome: nessun errore in `chrome://extensions` |
| M1 | Tracciamento PC | B1 + logica delle sessioni + ricerche + pagina di debug con l'elenco grezzo delle sessioni | Test unitari di sessioni, URL e ricerche; Playwright apre 3 pagine, cambia scheda, trova 3 sessioni con durate corrette (±2 s) | 10 minuti di uso normale: l'elenco corrisponde a quello che si è fatto |
| M2 | YouTube PC | B2 completo | Sulla pagina finta: play 20 s, pausa 10 s, play 10 s → `watchedSec` 30 (±2), `durationSec` 40 (±2); scheda nascosta → `background_audio`; nessun doppione con B1 | Guardare un video, metterlo in pausa, cambiare scheda con l'audio, guardare 3 Shorts: tutto compare corretto |
| M3 | Dashboard Oggi | Vista Oggi, vista YouTube, popup, aggiornamento automatico | Con dati di prova: totali, timeline e grafici coerenti con le sessioni; il messaggio `data-changed` aggiorna la pagina | Tenere la dashboard aperta mentre si naviga: si aggiorna da sola |
| M4 | Categorie | B4: regole iniziali, correzioni, coda "da classificare", riclassificazione | Test delle regole e della priorità; una correzione cambia anche le sessioni passate | Correggere 3 siti o canali e controllare che i totali cambino |
| M5 | Esplora | Ricerca, filtri, raggruppamenti, esportazione CSV/JSON | Su 2.000 sessioni di prova ogni combinazione di filtri dà i risultati attesi in meno di 300 ms | Cercare un video visto ieri e un sito di una settimana fa |
| M6 | Telefono | B3a + B3b, deduplica, stime in dashboard | Parser su file di esempio; conversione delle date; deduplica PC/telefono; ID deterministici senza doppioni a ogni lettura | Guardare 2 video dall'app YouTube e visitare 2 siti con Chrome sul telefono; dopo 20 minuti compaiono come "telefono" |
| M7 | Diario | B6: generazione giornaliera, giorni mancanti, copia ed esporta | Il diario di un giorno di prova corrisponde al testo atteso | Copiare il diario di ieri in un LLM e chiedere "come ho passato la giornata?" |
| M8 | Privacy e rifinitura | B7: liste, pausa, backup e importazione, cancellazione, promemoria backup | Esporta → cancella tutto → importa → dati identici; i domini in lista nera non vengono mai scritti | Fare un backup e provare la pausa |

Alla fine di M8 la versione base è completa. Prima di iniziare la versione avanzata conviene usarla almeno una settimana: i dati reali dicono quali funzioni avanzate servono davvero.

## Versione avanzata

La versione avanzata aggiunge sei funzioni, in ordine di utilità per lo scopo (capire e ridurre il tempo sui video). Restano tutte locali: nessun server, e i dati escono dal PC solo se l'utente lo decide esplicitamente. Ognuna è indipendente: si possono fare in qualsiasi ordine, o saltare.

### A1 · Consapevolezza e limiti su YouTube

- **Obiettivo giornaliero** di minuti YouTube (es. 60), impostabile. L'icona dell'estensione mostra nel badge i minuti di oggi, con colore verde, arancione oltre l'80% e rosso oltre il 100%.
- **Avvisi** con `chrome.notifications` (aggiungere il permesso `notifications`): all'80% e al 100% dell'obiettivo, e dopo 30 minuti di video senza interruzioni.
- **Pausa di riflessione**, facoltativa: superato l'obiettivo, all'apertura di un nuovo video il content script mostra un riquadro ("Oggi hai già guardato 75 minuti. Continuare?") con i pulsanti Continua ed Esci. Non blocca: rallenta e basta.
- **Rapporto settimanale** ogni lunedì mattina: una notifica che apre una pagina con la settimana confrontata con la precedente (ore totali, ore di video, canali principali, ore del giorno con più video).
- Fatta quando: badge, avvisi e riquadro si attivano alle soglie giuste con dati di prova; il rapporto confronta correttamente due settimane di prova.

### A2 · Importazione da Google Takeout (orari esatti e storico)

Google Takeout permette di scaricare la cronologia completa con orari esatti, ed è un file sul PC: resta tutto locale.

- Importare dalla pagina Impostazioni: `watch-history.json` (video YouTube da tutti i dispositivi, con ora esatta), `search-history.json` (ricerche su YouTube, comprese quelle fatte nell'app del telefono) e `BrowserHistory.json` di Chrome.
- Per le sessioni del telefono già presenti (`source: 'yt_account'`): stesso `videoId` e stesso giorno → aggiornare l'inizio all'ora esatta e impostare `timePrecision: 'exact'`. I video non presenti si aggiungono con `source: 'takeout'`.
- Le date antecedenti all'installazione danno lo storico dei mesi passati.
- Nella pagina Impostazioni, istruzioni passo passo per Takeout, compresa l'esportazione programmata ogni 2 mesi.
- Fatta quando: importare due volte lo stesso file non crea doppioni; le ore delle sessioni del telefono diventano esatte.

### A3 · Analisi con un LLM locale

- Integrazione facoltativa con **Ollama** sul PC (`http://localhost:11434`): i dati non lasciano il computer. Va aggiunto il permesso host per `localhost` e va spiegato all'utente come impostare la variabile `OLLAMA_ORIGINS` per accettare richieste dall'estensione.
- **Funzioni:** classificazione dei domini e canali "non classificati" (proposte da confermare con un clic); riassunto in prosa della giornata e della settimana, salvato nel diario; una pagina "Chiedi ai tuoi dati" in cui la domanda viene inviata al modello insieme ai diari del periodo scelto.
- Senza Ollama resta il pulsante "Copia per LLM" della versione base, che lascia all'utente la scelta di cosa incollare e dove.
- Requisito da dire all'utente: serve un PC con abbastanza memoria per un modello locale piccolo.
- Fatta quando: con Ollama spento le funzioni si disattivano senza errori; con Ollama acceso le proposte di categoria arrivano e si possono accettare o rifiutare.

### A4 · Come mi sono sentito (nota del giorno)

- Nel popup, una riga facoltativa: voto da 1 a 5 per energia e per umore, più una nota breve. Si salva nella tabella `notes` (chiave: giorno).
- Il voto e la nota entrano nel diario del giorno, così un LLM può collegare l'uso del tempo a come ci si è sentiti.
- Grafico settimanale e mensile che affianca il voto alle ore di video.

### A5 · Ascolti (Spotify)

- Importazione del file della cronologia degli ascolti che Spotify fornisce su richiesta, nella pagina della privacy dell'account (file JSON).
- Ogni ascolto diventa una sessione `source: 'spotify'`, categoria "musica e podcast", `mode: 'background_audio'`, con artista, brano o episodio e durata esatta.
- Solo importazione di file: nessuna app da registrare, nessuna connessione a Spotify.

### A6 · Tempo nelle app del telefono (solo Android, facoltativo)

- **Android:** installare ActivityWatch sul telefono, esportare periodicamente i dati in JSON dalla sua interfaccia e importare il file nell'estensione. Si ottiene il tempo per app (Instagram, TikTok, YouTube…) con orari esatti. Le sessioni importate hanno `source: 'activitywatch'` e `device: 'phone'`, e sostituiscono le stime per le stesse fasce orarie.
- **iPhone:** Apple non permette di esportare il Tempo di utilizzo; questa funzione non è disponibile.
- È l'unica funzione che richiede di installare qualcosa sul telefono, ed è manuale: da fare solo se, dopo qualche settimana, il tempo sulle app del telefono risulta il pezzo mancante.

## Limiti noti e rischi

Il rischio principale è che YouTube cambi le sue pagine: per questo le parti che le leggono sono isolate, generiche e coperte da test con file di esempio.

| Rischio o limite | Effetto | Come si gestisce |
| --- | --- | --- |
| YouTube cambia il DOM del player o la pagina della cronologia | Titolo, canale o video dal telefono non vengono letti | Lettura generica (per `videoId`), alternativa oEmbed, avviso in dashboard se una lettura trova 0 video per 24 ore |
| Video visti dall'app del telefono | Si sa cosa e il giorno, l'ora è approssimata e i minuti sono stimati | Stime sempre indicate e separabili; ore esatte con l'importazione Takeout (A2) |
| Ricerche fatte nell'app YouTube o nell'app Google del telefono | Non arrivano nella versione base | Importazione Takeout (A2), che include le ricerche su YouTube |
| Sul telefono si usa un browser diverso da Chrome | I siti visitati dal telefono non arrivano | Va detto all'utente: usare Chrome sul telefono |
| Più di un computer sincronizzato con lo stesso account | Le visite dagli altri computer risultano "telefono" | Avviso nelle impostazioni |
| PC spento per giorni | I dati del telefono arrivano in ritardo | B3a recupera gli arretrati; B3b legge solo gli ultimi video circa, quindi per assenze lunghe serve Takeout (A2) |
| Chrome spegne il service worker | Si perdono al massimo 30 secondi | Checkpoint ogni 30 secondi, stato in `chrome.storage.session` |
| Database del browser cancellato (reinstallazione, pulizia dati) | Perdita della cronologia | Backup con promemoria settimanale (B7) |
| Altri browser sul PC (Firefox, Safari) | Non tracciati | Fuori ambito; il codice resta compatibile con i browser Chromium (Edge, Brave) |

**Scelte scartate per semplicità e privacy:** server o database online, app per il telefono scritta da zero, estensione su Firefox per Android, API Google Data Portability (richiede un progetto Google Cloud e la verifica dell'app), registrazione dello schermo.

## Prompt di avvio per l'LLM

Un LLM come Claude Code può scrivere e testare quasi tutto da solo, grazie ai test automatici e alle pagine di prova. Non può però usare il tuo Chrome con i tuoi account: alla fine di ogni milestone servono la tua verifica manuale (pochi minuti) e il tuo via libera.

Da incollare dopo il documento:

```text
Sei lo sviluppatore di questo progetto. Il documento sopra è la specifica completa.

Come lavorare:
1. Leggi tutto il documento. Poi scrivi un breve piano della milestone M0 e inizia.
2. Lavora una milestone alla volta, in ordine (M0 → M8). Non anticipare funzioni
   delle milestone successive.
3. Per ogni milestone: scrivi il codice, scrivi i test automatici indicati,
   eseguili (npm test e Playwright) e correggi finché passano tutti.
4. Alla fine di ogni milestone fermati e scrivimi:
   - cosa hai fatto e quali test passano;
   - la verifica manuale da fare, in passi numerati e semplici (non sono uno
     sviluppatore esperto), incluso come ricaricare l'estensione in Chrome;
   - eventuali differenze tra la specifica e la realtà (pagine YouTube, API Chrome).
   Aspetta il mio "ok" prima della milestone successiva.
5. Scegli sempre la soluzione più semplice che rispetta la specifica. Non aggiungere
   server, account, servizi esterni, dipendenze o permessi non previsti senza chiedere.
6. I dati sono miei e restano sul mio PC: nessuna richiesta di rete tranne quelle
   a youtube.com descritte nella specifica.
7. Commenta il codice in italiano e tieni aggiornato un README.md con: installazione,
   uso, struttura dei file, come eseguire i test.
8. Usa git: un commit per ogni parte completata, con un messaggio chiaro.

La versione avanzata (A1–A6) non va iniziata finché non te lo chiedo.
```

Se vuoi lasciarlo lavorare più a lungo senza interruzioni, sostituisci il punto 4 con: "Prosegui da solo fino a M5 senza fermarti, poi elenca tutte le verifiche manuali da fare". È più veloce, ma un errore scoperto tardi costa di più da correggere.
