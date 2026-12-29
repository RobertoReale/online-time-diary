# Online Time Diary

A Chrome extension (Manifest V3) that records, **locally**, how time online is spent on
the PC and the phone, with YouTube in detail. It shows the data in a dashboard and writes a
daily journal that an LLM can read. Nothing goes over the network beyond two YouTube
lookups: there is no server, no account and no build step. The only thing that leaves the
browser is a copy of the sessions handed, through native messaging, to the owner's local
archive, a program on this PC (see "Personal archive"). Its interface is in Italian, where it is called "Diario
Attività", the name Chrome shows for it. The full specification, in Italian, is
[`docs/spec-it.md`](docs/spec-it.md); the implementation plan is [`PLAN.md`](PLAN.md).

Status: the base version of the spec (milestones M0 to M8) is built. The service worker
records, as sessions in the local database:

- the time spent on the active tab of the focused Chrome window (see "Tab tracker");
- every YouTube video watched on the PC, from the heartbeats of `content/youtube.js` (see
  "YouTube content script" and "YouTube sessions");
- the phone's Chrome visits, from the synced history (see "Phone visits");
- the videos watched with the YouTube account on any device, from the YouTube history page
  (see "YouTube history sync").

Each session is classified into a category (see "Classifier"). Each day gets a summary and
a journal for an LLM (see "Daily summary" and "Daily journal"). The privacy lists, the
pause, retention, deletion and backup are in "Impostazioni". Of the past data (the spec's
A2, milestone M9 of the plan), this PC's Chrome history from before the installation is
imported (see "History backfill"), and so is a Google Takeout export the owner chooses in
"Impostazioni" → "Importa dati passati" (see "Takeout parsers", "Takeout import" and
"Dashboard").

## Use

- **The icon** opens the popup (`popup/popup.html`): today's total time, top category and
  YouTube minutes, the pause buttons, a lazy-loaded Everything-style quick search over all
  watched YouTube videos, "Apri dashboard" and "Archivio video ↗". The icon's badge shows
  "II" during a pause and "!" when a backup is due.
- **The dashboard** (`dashboard/dashboard.html`) has seven views plus a dedicated
  full-screen **Archivio video** page (`dashboard/search.html`). "Oggi" and "Settimana /
  Mese" show the numbers and charts. "Recap" shows yearly and all-time totals, persistent
  channels across months, and compact / per-month LLM exports. "Esplora" searches and
  filters every session and exports the results. **Archivio video** (`dashboard/search.html`)
  indexes every watched YouTube video (from Google Takeout, PC live tracking, phone sync,
  and Chrome backfill) in memory with virtual scrolling (no 500-row cap), unique-video vs
  all-watch modes, Everything-style query syntax, sidebar facets, bulk recategorization,
  and exports. "Categorie" holds the queue of unclassified sites, the rules and the manual
  corrections. "Diario" shows the daily journals, copies them for an LLM and exports them.
  "Impostazioni" holds the phone syncs, the import of past data, privacy, pause, retention,
  backup and deletion (see "Dashboard").
- **The debug page** (`dashboard/debug.html`) lists the raw sessions (see "Debug page").
- **Backups:** export one from "Impostazioni" → "Backup" at least once a week and keep the
  file outside the browser. Removing the extension or clearing the browser's data deletes
  the database (see "Backup").

## Install in developer mode

1. Open `chrome://extensions` in Chrome (or another Chromium-based browser).
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the repository root (the folder that holds
   `manifest.json`).
4. After changing any file, click the reload icon on the extension's card.

The extension loads from the folder as it is: there is nothing to build.

## Running the tests

Requires Node.js 22 or later (`node --test` with a glob pattern).

```
npm ci        # install the test tooling, exact versions from package-lock.json
npm test      # unit tests: node --test "tests/*.test.js"
npx playwright install chromium   # once: the browser for the end-to-end tests
npx playwright test               # end-to-end tests in tests/e2e/ (Chromium)
```

`package.json` holds test tooling only; the extension itself never uses `node_modules/`.

`npx playwright install chromium` downloads Playwright's own Chromium build (Chrome for
Testing). The end-to-end tests launch that build (`channel: 'chromium'`), as Playwright's
guide to testing Chrome extensions recommends, and run it headless.

The end-to-end tests load the unpacked extension from the repository root, in a fresh
temporary browser profile per test, through the harness `tests/e2e/harness.js`:

- fixtures `context` (Chromium with the extension loaded), `serviceWorker` (the
  extension's service worker, once it has started) and `extensionId`;
- `routeFixtures(context, map)`, which serves the URLs in `map` from files in
  `tests/fixtures/`, for example `{ 'https://site-a.test/': 'site-a.html' }`.

The tests never reach the internet: the `context` fixture aborts every request that is not
one of the extension's own files, and `routeFixtures` aborts every URL not in its map.
Tests drive the service worker through `serviceWorker.evaluate(...)` and the debug hooks
in `self.diarioDebug` (`allSessions()`, `allYtSeen()`, `seed(sessions)`, `summary(day)`,
`clearAll()`, `flush()`, `setIdleOverride(state)`, `historySync()`, `ytHistorySync()`,
`journalCatchUp()`, `journalDaily()`, `allJournals()`, `applyRetention()`,
`backupSettled()`, `runBackfill()`, `setTrackingStartedAt(ms)`).

Chromium takes the idle state of `chrome.idle` from the operating system: on a PC nobody
has touched for a minute it is `idle` (or `locked`), and the tab tracker then records
nothing. So the `context` fixture calls `diarioDebug.setIdleOverride('active')` before
every test, and the tests give the same answer whether or not someone is using the PC. A
test of the idle rule can set `'idle'` or `'locked'` itself; `null` gives the state back to
Chrome.

## File layout

```
manifest.json          extension manifest (Manifest V3)
playwright.config.js   end-to-end test configuration (test tooling only)
background/
  service-worker.js    service worker entry: opens the database, defines self.diarioDebug
  db.js                Dexie schema (version 1, frozen) and access helpers
  sessions.js          pure "current activity" logic: open, checkpoint, close (midnight split), wake-up
  tracker.js           tracker: Chrome events, alarm and yt-heartbeats → tab and video activities → session records
  yt-meta.js           oEmbed lookup (through a passed-in fetchImpl), metadata merge, ytSeen rows
  summary.js           pure daily summary (computeDaySummary) and the data-changed throttle
  journal.js           pure daily journal (buildJournal): one day as Markdown for an LLM; when a
                       journal is complete, the days to catch up, the text copied for an LLM
  journal-schedule.js  journal schedule (B6): the 00:05 alarm and the start-up catch-up (adapter)
  retention.js         retention (B7): pure cutoff day for N months; the daily alarm (adapter)
  hub-push.js          the sessions to the local archive (M10.1): pure plan and settings line; hourly native messaging run (adapter)
  backup.js            pure backup (B7): the file's format, reading it back, the merge by key, the 7-day reminder
  classifier.js        pure classifier (classify, overrideKey): overrides and rules -> category
  history-sync.js      phone visits from Chrome sync (B3a): pure selection, estimates, records; alarm adapter
  backfill.js          this PC's Chrome history before live recording (M9.1): pure planBackfill; adapter
                       with progress in meta.backfill, run after the install and on demand
  takeout-import.js    Google Takeout import (M9.3): pure planTakeoutImport (dedup, exact phone starts,
                       estimates); the writer, with progress in meta.takeoutImport, driven by a message
  yt-history-sync.js   YouTube-account history (B3b): pure parser of the history page (videos and their days),
                       deduplication into phone sessions; alarm adapter (modes 1 and 2)
content/
  youtube.js           YouTube content script: video id, metadata, mode, watch counter, heartbeats
dashboard/
  dashboard.html, dashboard.js, dashboard.css
                       dashboard: navigation between the seven views ("Oggi", "Settimana / Mese", "Recap",
                       "Esplora", "Categorie", "Diario", "Impostazioni") plus the "Archivio video" link to
                       search.html; "Impostazioni" holds "Sincronizzazioni", "Importa dati passati",
                       "Privacy", "Pausa", "Conservazione", "Backup", "Cancellazione dei dati" and the
                       confirmation dialog; the backup reminder line under the navigation bar
  today-model.js       pure: what "Oggi" shows (four numbers, timeline lanes and blocks, bars, rankings,
                       list); the device labels "PC", "Telefono", "Sconosciuto"
  estimates-model.js   pure: estimated sessions apart (summaries without them, hatched parts of the bars)
  settings-model.js    pure: the "Sincronizzazioni" section (last reads, flags and warnings in Italian)
                       and the "Privacy" form (values from the stored settings and back); pause
                       lengths, retention choices and texts, deletion requests and their questions
  youtube-model.js     pure: the YouTube section of "Oggi" (per device, channels, longest, hours, searches)
  period-model.js      pure: what "Settimana / Mese" shows (totals, stacked bars, comparison, heatmap, YouTube,
                       the months of the month picker)
  recap-model.js       pure: what "Recap" shows (coverage, yearly comparison, persistent channels by active
                       months, monthly breakdown, stacked monthly chart, compact and per-month LLM exports)
  takeout-model.js     pure: "Importa dati passati" (backfill state, the table of Takeout files, size
                       limit, events in parts, progress bar and result texts)
  categories-model.js  pure: what "Categorie" shows (unclassified queue, rules/overrides helpers, colours)
  explore-model.js     pure: "Esplora" state in the hash, rows, CSV/JSON/LLM-text exports, bulk category overrides
  search.html, search.css, search.js, search-page.js
                       dedicated full-viewport Everything-style Video Archive & Search page: virtualized list
                       over all YouTube videos (unique videos or every watch session) and all sessions,
                       sidebar facets, bulk recategorization, and CSV/JSON/Markdown/LLM exports
  journal-model.js     pure: "Diario" days and periods, which journals to build, status line, .md/.json exports
  debug.html, debug.js debug page: the raw session list, "Salva ora", "Aggiorna"
popup/
  popup.html, popup.js, popup.css
                       toolbar popup: today's three numbers, pause buttons, lazy Everything-style quick
                       video search, "Apri dashboard" and "Archivio video ↗"
  popup-model.js       pure: popup summary values, pause targets and status text
shared/
  utils.js             pure helpers: URL normalization, local days, ignored pages, searches, YouTube page
                       kinds, a stable 64-bit string hash (hashString)
  categories.js        the categories of spec B4, their fixed colours and default classification rules
  explore.js           pure Explore engine: filter, group, sort sessions; filters <-> #esplora?... hash
  search.js            pure Everything-style search engine: in-memory index (unique videos + sessions),
                       boolean/wildcard/regex/field-operator parser, relevance ranking, facets, highlights, exports
  theme.js, theme-init.js
                       shared light/dark/system theme state (localStorage `diario.theme`), cross-tab sync,
                       and synchronous `<head>` init script to prevent theme flashes on load
  privacy.js           pure privacy settings and applyPrivacy, the filter every session is written through
  takeout.js           pure Google Takeout parsers (M9.2): a file's kind from its content, its events;
                       readTakeoutFile (kind and events in one read, M9.4)
lib/
  dexie.mjs            Dexie.js, IndexedDB wrapper (vendored)
  chart.umd.js         Chart.js, charts (vendored)
tests/
  invariants.test.js   guards for the invariants of PLAN.md section 2
  utils.test.js        unit tests for shared/utils.js
  privacy.test.js      unit tests for shared/privacy.js: applyPrivacy, domain lists, settings defaults
  sessions.test.js     unit tests for background/sessions.js
  tracker.test.js      unit tests for background/tracker.js, on a fake chrome.*: tabs and YouTube videos
  yt-meta.test.js      unit tests for background/yt-meta.js, with a stubbed request function
  summary.test.js      unit tests for background/summary.js: hours, devices, overlap, YouTube, throttle
  youtube-content.test.js  unit tests for content/youtube.js: pure core, heartbeats, start-up
  today-model.test.js  unit tests for dashboard/today-model.js and shared/categories.js
  youtube-model.test.js  unit tests for dashboard/youtube-model.js
  period-model.test.js  unit tests for dashboard/period-model.js
  recap-model.test.js  unit tests for dashboard/recap-model.js
  categories-model.test.js  unit tests for dashboard/categories-model.js
  popup-model.test.js  unit tests for popup/popup-model.js
  classifier.test.js   unit tests for background/classifier.js and DEFAULT_RULES in shared/categories.js
  explore.test.js      unit tests for shared/explore.js: 2,000 seeded sessions, filter combinations under 300 ms
  search.test.js       unit tests and 20,000-session benchmark for shared/search.js (Everything-style search)
  theme.test.js        unit tests for shared/theme.js (light/dark/system theme helpers)
  explore-model.test.js  unit tests for dashboard/explore-model.js
  estimates-model.test.js  unit tests for dashboard/estimates-model.js and the timeline's estimated flag
  settings-model.test.js  unit tests for dashboard/settings-model.js
  history-sync.test.js  unit tests for background/history-sync.js: selection, estimates, ids, adapter
  yt-history-parser.test.js  unit tests for the parser in background/yt-history-sync.js, on the synthetic page
  yt-history-sync.test.js    unit tests for deduplication, estimates and the adapter of background/yt-history-sync.js
  yt-history-real.test.js    the parser on the owner's saved history page; skipped when that file is absent
  journal.test.js      unit tests for background/journal.js: a fixed day against fixtures/journal-expected.md;
                       scheduling helpers, LLM text, single session lines
  journal-schedule.test.js  unit tests for background/journal-schedule.js, on a fake chrome.*
  retention.test.js    unit tests for background/retention.js: cutoff days, the run, the daily alarm
  hub-push.test.js     unit tests for background/hub-push.js on a fake native port: full and 14-day runs,
                       pages one acknowledgement at a time, missing host, error replies, timeouts
  backup.test.js       unit tests for background/backup.js: file format, merge by key, reminder and its texts
  takeout-parse.test.js  unit tests for shared/takeout.js: detection of the English and Italian fixtures,
                       the activity log, ads and removed videos, title verbs, decoded queries, local days,
                       50,000 records
  takeout-real.test.js  the owner's real Takeout export (tests/fixtures/private/takeout/, skipped when
                       absent): every file's kind, video ids, times, the same ids on every plan
  takeout-import.test.js  unit tests for background/takeout-import.js: every rule of the plan against fixed
                       sessions, estimates, the same events twice, the writer's batches, progress and resume
  takeout-model.test.js  unit tests for dashboard/takeout-model.js: the fixtures' rows, HTML and unknown files,
                       the 300 MB limit, parts, progress, result and backfill texts
  backfill.test.js     unit tests for background/backfill.js: planning (cut-off, devices, ids, transitions,
                       estimates, YouTube fields), the adapter's progress, batches, install run and resume
  journal-model.test.js  unit tests for dashboard/journal-model.js
  helpers/
    fake-chrome.js     in-memory stand-in for the chrome.* APIs the tracker and the history sync use
    load-content-script.js  runs content/youtube.js in a vm context for node --test
  e2e/
    harness.js             Playwright fixtures with the extension loaded, routeFixtures()
    smoke.spec.js          the service worker starts silently; database name, version, tables
    db.spec.js             db.js helpers and diarioDebug share one database
    harness.spec.js        requests are aborted unless routed to a fixture
    tracker.spec.js        three pages and tab switches give three sessions (±2 s); a Google search
    debug-page.spec.js     the debug page lists sessions newest first; "Salva ora", "Aggiorna"
    vendored-libs.spec.js  lib/ files load in Chromium at the pinned versions
    youtube.spec.js        the fake watch page: heartbeats; play/pause/play gives one session (±2 s);
                           a video behind another page is background_audio; no tab session for /watch
    summary.spec.js        a write stores the day's summary and sends data-changed, once per 5 s
    dashboard.spec.js      "Oggi" matches computeDaySummary and redraws on data-changed; the seven views;
                           the YouTube section: minutes and Shorts per device, searches in time order;
                           "Settimana / Mese": stacked bars, heatmap, summary backfill, YouTube comparison
    popup.spec.js          today's three numbers, pause buttons ("1 ora", "Fino a domani", "Riprendi"),
                           "II" badge, "Apri dashboard"
    classifier.spec.js     default rules seeded on install; service worker classifies recorded sessions against rules and overrides
    categories.spec.js     "Categorie" view: one-click queue classification, rules editing, category colours,
                           the channels to review; estimated videos count as watched in "Oggi"
    summary-upgrade.spec.js  a summary stored by version 1 is recomputed at the next start
    layout.spec.js         long titles stay inside their cards in "Oggi" and "Categorie"
    explore.spec.js        "Esplora": a search from the address, totals, CSV/JSON download, filters in the
                           hash, grouping and sort, "cambia categoria a tutti", a click opens the page
    search.spec.js         "Archivio video": Everything-style search, 1,200-video virtual scrolling (no 500 cap),
                           unique vs all watches, sidebar facets, bulk recategorization, exports, popup quick search
    theme.spec.js          light/dark/system theme toggle synced across Dashboard, Archivio video, and Popup
    journal.spec.js        the 00:05 alarm; the start-up catch-up builds two seeded past days; "Diario"
                           shows them, builds today's on request; "Copia per LLM"; .md and .json
                           exports; Esplora's "testo per LLM" export
    history-sync.spec.js   the 15-minute alarm exists; real Chromium reports isLocal, local visits give no session
    estimates.spec.js      estimates hatched in "Oggi" and "Settimana / Mese"; "includi stime" off takes
                           exactly their time out; "Impostazioni" → "Sincronizzazioni"
    privacy.spec.js        a blacklisted site-b.test leaves no trace in any table after visiting A, B, C;
                           a "solo dominio" site is stored without path and title; the "Privacy" form
    data-deletion.spec.js  deleting one day leaves the other days intact; a range; "Cancella tutto";
                           retention of 1 month removes older sessions and keeps their summaries; "Pausa"
    backup.spec.js         every table seeded, exported, deleted and imported back deep-equal; a second
                           import changes nothing; merge by id; the "!" badge and line, "II" first
    backfill.spec.js       the install sets trackingStartedAt and runs the backfill; two chrome.history.addUrl
                           visits before it become two backfill sessions; a second run adds nothing;
                           in a batch mixing a stored id and a new one, the stored session is left as it is
    takeout-import.spec.js the takeout-import message: past sessions added and classified, a yt_account video
                           made exact, summaries recomputed, progress messages; importing again changes nothing
    past-data.spec.js      "Importa dati passati": "Importa di nuovo"; the Takeout fixtures chosen with "Scegli i
                           file", the table, the counts equal to planTakeoutImport, a second import adds no
                           session; the month picker opens the fixtures' month; the lane "Sconosciuto" in "Oggi"
    recap.spec.js          "Recap": multi-year coverage, persistent channels across months, year drill-down,
                           estimate toggle, and compact / per-month LLM exports
  fixtures/            pages served to the end-to-end tests; youtube-watch.html is a fake
                       watch page with a generated 120 s silent video and a window.__fixture hook;
                       feed-history-synthetic.html is a hand-built history page for the parser;
                       journal-expected.md is the journal of journal.test.js's fixed day (kept LF
                       by .gitattributes, since the test compares it character for character);
                       private/ (git-ignored, never committed) holds the owner's real data, such as
                       the saved history page feed-history-real.html; takeout/ holds invented Takeout
                       files, an English and an Italian variant of each kind
docs/spec-it.md        specification (Italian)
PLAN.md                implementation plan and progress ledger
MANUAL-CHECKS.md       manual checks for the owner (Italian)
```

The layout is the spec's "Struttura delle cartelle", with the additions listed in PLAN.md
section 1 ("Project conventions").

## Tab tracker

`background/tracker.js` implements spec B1 around the pure logic of `sessions.js`. On every
tab, window, idle and start-up event, and on the `checkpoint` alarm (every 30 s), it asks
Chrome what the user is doing and updates the one current activity:

- the active tab of the focused window, while the user is not idle (`idle` and `locked`
  close the activity; idle detection is 60 s);
- with Chrome in the background, an audible, unmuted tab that is not on YouTube, recorded
  with `mode: 'background_audio'`;
- nothing on ignored pages (`chrome://`, `chrome-extension://`, `about:`, the new-tab page,
  and `file://` unless "Impostazioni" → "Privacy" turns it on), on blacklisted domains, and
  on YouTube `/watch` and `/shorts` pages, whose sessions only the content script creates
  (PLAN.md invariant 11). Other YouTube pages are titled "YouTube · home" and
  "YouTube · ricerca: <testo>".

Sessions shorter than the minimum length of "Impostazioni" → "Privacy" (3 s unless changed)
are dropped. The tracker reads the privacy settings again before every event it handles.

Events are handled one at a time, in the order they arrive, and each is dated when it
arrives (heartbeats too), not when its turn comes: on a busy PC the writes of the events
before it can take seconds.

The current activity is kept in `chrome.storage.session`; the `checkpoint` alarm writes its
record so far under the same id. An activity last seen more than 90 s earlier (the PC slept,
Chrome was closed) is closed at its last-seen time. While `meta.paused` is set (`{ until }`,
`until` null meaning indefinitely) nothing is recorded and the icon shows the badge "II";
the tracker reads it on every event and alarm, so an expired pause is removed within 30 s,
and the popup sends `{ type: 'pause-changed' }` so a pause or resume from the toolbar takes
effect right away. `self.diarioDebug.flush()` closes and writes the current activity and
every video activity, then opens new ones for the same tabs.

## Privacy filter

Spec B7, PLAN.md invariant 12. `shared/privacy.js` holds the settings of "Impostazioni" →
"Privacy" and `applyPrivacy(session, settings)`, the one filter every session goes through
before it is written. The service worker's single write function (used by the tab tracker,
the YouTube videos, both phone syncs and `diarioDebug.seed`) applies it before anything
else, so no session, `ytSeen` row or summary is ever derived from a filtered session:

- **Lista nera:** a session whose domain is on the list, or is a subdomain of one
  (`site-b.test` also covers `www.site-b.test` and `mail.site-b.test`), is dropped.
- **Lista "solo dominio":** the session is kept with its time, but its URL becomes
  `https://<host>/` and it loses its title, its search and its video fields (`yt`: the video
  id and the channel would tell what was read as well as the path). The tracker also asks
  oEmbed nothing for a video on such a domain, since the answer would be cached in `ytMeta`.
- **`file://`:** dropped unless the "Registra anche i file" box is ticked.
- The blacklist wins when a domain is on both lists.

The settings are `{ blacklist, domainOnly, trackFile, minSessionSec }` in
`chrome.storage.local` under `privacySettings`, not in the database: a blacklisted domain
must not appear in any table, `meta` included. The lists apply from when they are saved;
what is already stored does not change (see "Pause, retention and deletion"). Entries are stored as bare
host names: whatever the owner types (`https://www.Banca.it/conto`) is reduced to
`banca.it`, and an entry that is not a domain is refused with a message. The phone syncs
report as written only the sessions the filter kept.

## Pause, retention and deletion

Spec B7, from "Impostazioni":

- **Pausa:** a length (30 minuti, 1 ora, 2 ore, 4 ore, "Fino a domani" or "Finché non la
  riprendo") sets the same `meta.paused` (`{ until }`, `until: null` for no end) as the
  popup's buttons; "Riprendi" deletes it. Both then send `pause-changed`, so the service
  worker shows or hides the "II" badge and closes or opens the current activity at once.
- **Conservazione:** `meta.retentionMonths` is 1, 3, 6, 12 or 24, or absent for "Sempre"
  (the default). `background/retention.js` computes the first day kept: the same date N
  months earlier (the month's last day when that month is shorter). The sessions of the
  days before it are deleted by the `retention-daily` alarm (every 24 hours) and at once
  when the setting is saved (`retention-changed` message). Summaries and journals are never
  touched by it, so past days keep their totals in the dashboard.
- **Cancellazione:** a day, a range (both ends included, given in either order) or
  everything, through the `delete-data` message to the service worker (`background/db.js`:
  `deleteDays`, `deleteEverything`). A day or a range loses its sessions and its journals,
  and its summaries are computed again from what is left (an empty summary). Its `ytSeen`
  rows are kept: they hold only a video id and a day, and without them the next read of the
  YouTube history would record the deleted videos again. "Cancella tutto" empties
  `sessions`, `summaries`, `journals`, `ytSeen` and `ytMeta`; the rules, the manual
  corrections and `meta` (pause, retention, categories, the state of the phone syncs) stay.

## Backup

Spec B7, "Backup". "Impostazioni" → "Backup" has two buttons; the pure part is
`background/backup.js`.

- **Esporta backup** writes `meta.lastBackupAt` (the time, in ms) and reads every table of
  the database in one transaction, then downloads
  `diario-attivita-backup-YYYY-MM-DD.json`:
  `{ format: 'diario-attivita-backup', formatVersion: 1, exportedAt, schemaVersion, tables }`,
  where `tables` holds every row of every table by table name, `meta` included (so the file
  carries the time of its own backup). A later layout raises `formatVersion`; a file with a
  higher version than the extension knows is refused.
- **Importa backup…** reads such a file and merges it by primary key: the sessions' `id`,
  and the key of every other table (`day`, `key`, `videoId`, the rules' `id`). A row
  whose key is already stored is left as it is, so importing the same file twice adds
  nothing the second time and recorded data is never overwritten. Everything runs in one
  transaction. The file's sessions go through the privacy filter first, like every write,
  so a domain on today's blacklist is not imported. The summaries of the days that got
  sessions are then computed again from what is stored, and the service worker classifies
  every session again with the rules now stored (the imported ones carry the categories of
  the browser they came from). Two `meta` rows are never imported, because they describe the
  browser the backup was made in: `paused` and the progress of an unfinished
  reclassification. Tables in the file that the database does not have are ignored, and so
  are rows without a valid key.
- Export and import run in the dashboard page, not in the service worker. The page opens the
  same database, and a whole database can be larger than what a runtime message may carry.
  Both send `backup-changed` to the service worker, which updates the badge at once. After
  an import it also sends `data-changed` and starts the reclassification.
- **Reminder:** 7 days after the last backup (before the first one, 7 days after the oldest
  recorded session; with nothing recorded there is nothing to save), the icon shows the
  badge "!". The pause badge "II" takes precedence over it. The tracker checks it whenever
  it checks the current activity (every tab event and the 30-second alarm), so the badge
  follows within 30 s. The dashboard shows the reminder line under its navigation bar on
  every view.

## Personal archive

PLAN.md task M10.1, a request of the owner made after the spec. The owner keeps one local
archive of everything seen and read; the diary hands it the sessions, which hold what
nothing else has (the seconds really watched, the phone app's videos).
`background/hub-push.js` does it with the permission `nativeMessaging`: Chrome starts the
program registered as the native messaging host `com.robertoreale.lifelog` and talks to it
through its standard input and output. Nothing goes over the network. The manifest has no
`key`: one would change the extension's id, and Chrome would open an empty database; the
host's manifest lists the extension's current id instead.

- **When:** an alarm every 60 minutes, and one run when Chrome starts.
- **What:** the sessions of the last 14 days (today included), read through the `day`
  index. The first run, and one every 7 days, sends every session, read 500 at a time in
  primary-key order, because categories and corrections change old rows. The rows are the
  records as the `sessions` store holds them, the same objects a backup's
  `tables.sessions` lists. The archive replaces a row it has by its id, so a row sent twice
  is harmless.
- **How:** `{ type: 'rows', id, rows }` messages of at most 500 rows, `id` counting the
  pages of the run from 0, each sent only after the host's `{ type: 'ack', id }` for the one
  before; then the port is closed. With nothing to send, a `{ type: 'ping' }` that the host
  answers `{ type: 'pong' }` checks that the archive is there.
- **Failures:** a missing host, a disconnection, an `{ type: 'error', error }` reply or 30
  seconds without an answer end the run; the error is stored and the next alarm tries again.
  A run never throws into the service worker, never changes or deletes a session, and does
  not hold the database while it waits for the host. Two runs never overlap.
- **State:** `meta.hubPush` = `{ lastOkAt, lastFullAt, error }`. `lastOkAt` is the end of
  the last run the host fully acknowledged; `lastFullAt` the start of the last complete full
  run, set only after its last acknowledgement, so an interrupted full run is done again.
- **"Impostazioni" → "Sincronizzazioni"** shows one line: `Archivio personale: ultimo invio
  <data> alle <ora>`, or `Archivio personale: non collegato` until a run succeeds.

The e2e tests never reach the owner's archive: the host's manifest allows only the
extension's id as Chrome installed it, and the copy Playwright loads gets another id, so
Chrome refuses the connection ("Access to the specified native messaging host is
forbidden.").

## YouTube content script

`content/youtube.js` runs on `https://www.youtube.com/*` (spec B2). It notices video changes
from YouTube's `yt-navigate-finish` event and, as a safety net, by checking `location.href`
every second. It listens to the player (`#movie_player video`, else
`video.html5-main-video`) for `play`, `playing`, `pause`, `ended`, `seeked` and
`ratechange`, re-attaching when the element changes, and a 1 s timer feeds the watch
counter, which counts only real playback without an ad. On a `/watch` or `/shorts` page it
sends the runtime message

```
{ type: 'yt-heartbeat', ts, videoId, title, channel, channelUrl, isShort,
  videoDurationSec, currentTime, maxPositionSec, playing, mode, watchedDeltaSec }
```

every 15 s while the video plays and at once on opening a video, play, pause, end, and a
change of mode (`foreground` / `background_audio`). `watchedDeltaSec` is the time watched
since the previous heartbeat, so a lost message loses at most 15 s; on a video change the
previous video gets a last heartbeat with `playing: false` and its unsent time. While an ad
shows, `currentTime` and `videoDurationSec` are null, since the element's are the ad's.
`maxPositionSec` is the furthest point reached, ignoring seeks.

## YouTube sessions

The tracker (`background/tracker.js`) turns the heartbeats into sessions with
`source: 'youtube'`, keeping one video activity per tab, next to the tab activity (see
"Differences from the spec"). Its key is `yt:<videoId>:<mode>`: a heartbeat with the same
key extends it, a different one (another video, or a change between `foreground` and
`background_audio`) closes it and opens a new one. The `yt` fields come from the
heartbeats; `watchedSec` is the sum of their `watchedDeltaSec`, plus, when a session is
written between two heartbeats (the checkpoint, a close, `diarioDebug.flush()`), the time
since the last heartbeat that said "playing"; a flushed video remembers that credit so the
next heartbeat does not count it twice.

- A paused video in the foreground stays the same session while its tab is in front:
  `durationSec` grows, `watchedSec` does not. A paused video in the background is closed.
- The idle rule has the spec's video exception: `idle` does not close a video that is
  playing; `locked` always closes it. Pause (`meta.paused`) records nothing.
- A video is closed when its tab closes or leaves it (its last heartbeat arrives from the
  next page and opens nothing), after a sleep at its last-seen time, and, when its
  heartbeats stop for more than 90 s while it was playing, without crediting the silence.
- When the page gave no title or channel, the service worker looks in the `ytMeta` table,
  else asks `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=<id>&format=json`
  once per video, caches `title`, `author_name` and `author_url` in `ytMeta` and fills the
  gaps of the open activity and of the sessions already stored. That request is one of the
  only two the extension makes (PLAN.md invariant 1); it carries no cookie, and the service
  worker's request function refuses any other URL.
- Every recorded session of a video adds `<videoId>|<day>` to `ytSeen`, which the
  YouTube-account history sync (B3b) will use to avoid counting the same video twice.
- A video watched across midnight is split like any session, and its `watchedSec` is shared
  between the two days in proportion to their durations.

## Classifier

`background/classifier.js` is pure: `classify(session, rules, overrides)` returns
`{ category, categorySource }` (`'override'`, `'rule'`, or `'default'`). Overrides are
checked first (`url:<url>`, then `domain:<domain>`, then `channel:<channel>`), then
matching rules (`domain` including subdomains, `urlPrefix`, `ytChannel`, case-insensitive
`keyword` `|`-list on the title) by highest `priority` (on YouTube: `ytChannel`, then
`keyword`, then `urlPrefix`, then `domain`), falling back to `'non classificato'`. The
service worker applies it on every live session write and when oEmbed fills missing video
metadata; `diarioDebug.seed` keeps seeded categories as given. On `runtime.onInstalled`,
`shared/categories.js`'s `DEFAULT_RULES` are loaded into `rules` when the table is empty.
Whenever `rules` or `overrides` change (detected via `background/db.js` hooks and
notified to the service worker with `{ type: 'rules-changed' }`), the service worker
reclassifies all sessions in blocks of 500, updating only `category` and `categorySource`,
then recomputes the summaries of the days touched and announces them. Progress is kept in
`meta.reclassifyProgress` so an interrupted run resumes when the service worker restarts.

## Phone visits (synced Chrome history)

`background/history-sync.js` reads the visits Chrome sync brings from the phone (spec B3a).
Every 15 minutes (alarm `history-sync`) the adapter calls `chrome.history.search` from one
hour before the previous read (`meta.lastHistorySync`; the first read looks back one hour
from now), then `chrome.history.getVisits` for each page. The pure part keeps the visits
with `isLocal === false` at or after that start, without `reload`, `auto_subframe`,
`manual_subframe` and the pages the tracker ignores (`selectRemoteVisits`); sorts them and
gives each the time to the next visit, at most 5 minutes, and 1 minute to the last one
(`estimateDurations`); and turns each into a session (`visitToSession`) with
`id: 'sync-<visitId>'`, `device: 'phone'`, `source: 'chrome_sync'`, `estimated: true`,
`timePrecision: 'exact'`, the search of a results page and, for `youtube.com/watch`,
`yt.videoId` (no `watchedSec`). The records go through the tracker's write path:
classifier, `ytSeen` rows, summaries, `data-changed`. Reading the same visits again
replaces the same ids, so the one-hour overlap never duplicates a visit and lets a visit
that was last get its real estimate once the next one arrives. An estimate that would cross
local midnight ends there.

If Chrome returns visits without `isLocal`, phone and PC visits cannot be told apart: the
read writes nothing, sets `meta.historySyncUnsupported = true` and keeps
`meta.lastHistorySync`; a later read that sees visits carrying the field sets the flag back
to `false` (a read that finds no visit at all leaves it as it is).
Assumption of the spec: the only synced devices are this PC and the phone, so another
synced computer's visits would count as the phone's. `diarioDebug.historySync()` runs a
read at once.

## History backfill

`background/backfill.js` turns this PC's Chrome history from before live recording into
sessions (PLAN.md task M9.1; spec A2, whose scope the plan extends to the local history).
`meta.trackingStartedAt` is when live recording began: set at the install, or, on a
database that lacks it, to the start of the oldest session from `tab`, `youtube`,
`chrome_sync` or `yt_account` (now when there is none). The extension never changes it
afterwards; `diarioDebug.setTrackingStartedAt(ms)` moves it for tests.

The adapter calls `chrome.history.search({ text: '', startTime: 0, endTime:
trackingStartedAt, maxResults: 100000 })`, then `chrome.history.getVisits` for 100 pages at
a time. The pure `planBackfill` keeps the visits before `trackingStartedAt`, without the
pages the tracker ignores and the transitions B3a drops (`reload`, `auto_subframe`,
`manual_subframe`). A visit with `isLocal === false` is the phone's (`device: 'phone'`,
`id: 'sync-<visitId>'`, the id B3a gives the same visit), any other is this PC's
(`device: 'pc'`, `id: 'hist-<visitId>'`). Durations are estimated per device as in B3a (time
to the next visit, at most 5 minutes; 1 minute for the last; never past midnight). Every
session has `source: 'backfill'`, `timePrecision: 'exact'`, `estimated: true` and the search
of a results page; a `youtube.com/watch` or `/shorts` visit also gets `yt.videoId` and its
title without " - YouTube" (no `watchedSec`).

Sessions are written 1,000 at a time through the tracker's write path (privacy filter,
classifier, `ytSeen` rows, the summaries of the days written, `data-changed`), except that
an id already stored is skipped: a run never replaces recorded data, so a phone visit B3a
has read keeps its `chrome_sync` session, and running the backfill again adds nothing
(PLAN.md invariant 13). Each batch's summaries are recomputed in the batch's own
transaction, so no separate summary pass is needed.

Progress is in `meta.backfill`, `{ state, done, total, oldest, newest }`: `state` is
`reading` (`done` of `total` pages read), then `writing` (`done` of `total` sessions
written), then `done`, or `error` when a run failed; `oldest` and `newest` are the starts of
the oldest and newest visit imported (kept across runs). The backfill runs by itself after
`runtime.onInstalled` with reason `install` or `update` when `meta.backfill` is absent, and
on demand through `diarioDebug.runBackfill()`, which resolves to the final progress plus
`added`, the sessions it wrote. Runs never overlap. A run the worker's stop interrupts
(`reading` or `writing`) starts again when the worker starts: the history is read again and
what is already stored is skipped.

## Takeout parsers

`shared/takeout.js` reads the files of a Google Takeout export (spec A2, PLAN.md task M9.2).
It is pure: it takes a file's text or parsed JSON and returns events; nothing is written yet.
`readTakeoutFile(text)` gives a file's kind and the events of that kind's parser, parsing the
JSON once.
Takeout translates folder names, file names and titles into the account's language, so
nothing depends on them: `detectTakeoutFile(text)` decides by content alone. HTML text is
`html`; an object with a `Browser History` array is `chrome-history`; an array of activity
records (`header`, `time`, `titleUrl`) is `yt-watch`, `yt-search` or `google-search` when
more than half of the records that have a `titleUrl` link to a YouTube video, a YouTube
search (`/results?search_query=`) or a Google search (`google.<tld>/search?q=`); anything
else is `unknown`. A file of video links that also holds YouTube searches or channel pages
(ads aside) in at least 1% of its linked records is `yt-activity`, the YouTube activity log
of "My Activity" (PLAN.md task M9.5): its likes, dislikes and shares link to the video
exactly as a watch does, and differ from one only in the title's translated wording, so it
is not imported; its watches and searches are those of the two YouTube history files.
`IMPORTED_KINDS` lists the kinds whose events are imported, `IGNORED_REASONS` says why each
other kind (`html`, `yt-activity`, `unknown`) is not.

| Parser | Events |
|---|---|
| `parseYtWatch(records)` | `{ kind: 'yt-watch', time, videoId, title, channel, channelUrl, music }`; ads (a `details[].name` containing "Google Ads") and removed videos (no `titleUrl`) skipped; a leading "Watched " or "Hai guardato " removed from the title; `music` when `header` is "YouTube Music" |
| `parseYtSearch(records)` | `{ kind: 'search', engine: 'youtube', query, time }`, the query from `search_query` |
| `parseGoogleSearch(records)` | `{ kind: 'search', engine: 'google', query, time }`, the query from `q`; visited results and other products skipped |
| `parseChromeHistory(json)` | `{ kind: 'page', time, url, title }`, `time` from `time_usec` (microseconds), `url` normalized; ignored pages skipped |

Queries always come from the link, never from the title. Every event has a `sourceKey`,
the same in every export of the same record: `yt-watch|<time ms>|<videoId>`,
`search|<time ms>|<engine>:<query>` or `page|<time ms>|<normalized url>`.

## Takeout import

`background/takeout-import.js` turns the parsers' events into sessions (PLAN.md task M9.3;
spec A2; invariant 13). The pure `planTakeoutImport(events, existing, { trackingStartedAt,
backfillOldest, now })` returns `{ add, update, skipped }`: the new session records, the
`{ key, day, changes }` updates of stored sessions, and a count per reason of the events
that became nothing. Every new session has the id `takeout-<hashString(sourceKey)>` (a
64-bit hash, `shared/utils.js`), `source: 'takeout'`, `timePrecision: 'exact'` and
`estimated: true`, so importing the same events again adds nothing.

Of the videos of one video and day, the earliest gives the `yt_account` session of that
video and day (spec B3b) its exact start: `start` and `end` move together (the estimated
duration stays), `timePrecision` becomes `exact`, and nothing else changes; the day cannot
change, since the match is by day. A session already exact is left alone. This applies
before `trackingStartedAt` too: the history page's first read records the last week, days
before live recording began, and without it those videos would be counted twice.

Before `trackingStartedAt` (the past, `device: 'unknown'`):
- any other video is skipped when a session of the same `yt.videoId` starts within ±10
  minutes (a backfilled visit), otherwise added; a YouTube Music video keeps the
  `music.youtube.com` address, so the classifier's rules make it "musica e podcast";
- a search is skipped when a session with the same `search.engine` and `search.query` starts
  within ±10 minutes, otherwise added with `durationSec: 0` and the address of its results
  page;
- a page is added only when older than `backfillOldest`, the start of the oldest visit the
  backfill imported (`meta.backfill.oldest`; when null, the backfill covers nothing). A
  video page gets `yt.videoId`, a results page its `search`, as in the backfill.

The ±10-minute rule compares with the sessions as the import leaves them, so importing the
same events again decides the same way. The pages added by the same import count: a video
or a search that is also in Takeout's Chrome history becomes one session, not two. A
`yt_account` start made exact by the import counts at its exact time. A start that is
still a placeholder (`timePrecision` `day` or `approx`: B3b's noon or read time) never
counts, since it is not a viewing.

From `trackingStartedAt` on, live recording has the searches and the pages, which are
skipped. Any other video with a session that day that is not from Takeout (the PC's, or a
phone visit B3a read) is skipped. Every other video is added with `device: 'phone'`: one
the 20-minute sync missed, or another viewing of a video it recorded once that day.

Durations are estimated for the added sessions only, per device (the past's `unknown`, the
phone's), in time order: a video lasts until the next event, at most 20 minutes; a page
until the next event, at most 5 minutes, 1 minute for the last; a search 0; never past
midnight.

The skip reasons are `invalid` (not a parser event), `duplicate` (the same record twice
among the events), `imported` (its session is stored), `recorded` (it matches a recorded
session), `live` (a search or page from `trackingStartedAt` on), `covered` (a page the
backfill covers) and `filtered` (dropped by the privacy filter while writing).

An extension page sends `{ type: 'takeout-import', events }`; the answer is `{ ok: true,
state, added, updated, skipped, oldest, newest, ... }` or `{ ok: false, error }`. A message
has a size limit (64 MiB in Chrome) that a whole watch history can pass, so the dashboard
sends the events first in parts, `{ type: 'takeout-import-part', importId, events }`, and
then `{ type: 'takeout-import', importId, count }`. The worker keeps the parts of the latest
import in memory only until it starts (`createTakeoutParts`): they are a copy of the files,
and if the worker stops in between, the import fails with a message to start it again. A
synthetic 150,000-video watch history (a 50 MB file) imported this way in about 70 s. The
writer reads the stored sessions the events can match (by id, by `yt.videoId`, and those
with a search in the window of the past searches), plans, then writes the new sessions
1,000 at a time through the tracker's write path (privacy filter, classifier, `ytSeen`
rows; an id already stored is skipped) without their summaries, applies the updates 1,000
at a time, and at last recomputes the summaries of every touched day, 50 days per
transaction. Progress is in `meta.takeoutImport`: `state` goes `planning`, `writing`
(`done` of `total` sessions), `summaries` (`done` of `total` days), `done`, or `error`;
with `added`, `updated`, `skipped`, `oldest`, `newest` (the earliest and latest start
imported or made exact) and `days` (the days whose summary is still due). After every step
the same object goes to the extension pages as a `takeout-import-progress` message. Imports
never overlap. A stop of the worker ends the writing (the events lived in the message); at
the next start the summaries of the days already written are recomputed and the import ends
`interrupted`, and importing the same files again writes only what is missing.

## YouTube history page parser

`background/yt-history-sync.js` holds the pure parser of `https://www.youtube.com/feed/history`
(spec B3b, "Lettura della pagina"); the next section says how the page is read. `extractInitialData(html)`
returns the object assigned by `var ytInitialData = {...};` (or `window["ytInitialData"]`),
or null; the end of the JSON is found by matching brackets outside strings, so a title
holding `};` does not cut it. `collectVideos(data, now)` walks that object in document
order without relying on renderer names: a video is any object holding exactly one video
id (`videoId` or `contentId`, 11 characters) and a title (`title`, `headline` or
`primaryText`; the shallowest one), in its own fields or in objects nested in it without
a list in between, so a section or a shelf (which hold lists) is never taken for a video and
a menu's copy of the id inside a list is not counted again. This covers `videoRenderer`,
`lockupViewModel`, `reelItemRenderer` and `shortsLockupViewModel`. Each video is
`{ videoId, title, channel, durationSec, isShort, day }`: the channel comes from a byline
(`ownerText`, `longBylineText`, `shortBylineText`) or the first part of a lockup's first
metadata row, the duration from the first `M:SS` / `H:MM:SS` text outside the title, both
null when absent; a video is a Short when it carries a `reel…` / `shorts…` key, a
`/shorts/` URL or `WEB_PAGE_TYPE_SHORTS`. `day` is the day of the last section header met:
any value under a key containing "header", read before the other keys of its object
because the page puts a section's header after its videos. A header whose text is not a
day, and the videos before the first header, give a null day: a day is never guessed.
`headerToDay(text, now)` reads Italian and English: "Oggi"/"Today", "Ieri"/"Yesterday",
a weekday name (the last such day before today, one to seven days back), "27 nov" /
"Nov 27" (abbreviated or full month, optional year). A date without a year is never after
today, so "27 dic" read on 3 January is December of the year before.

The parser has been checked on a real history page, saved by the owner with Chrome
(Ctrl+S, "Pagina web, solo HTML") to `tests/fixtures/private/feed-history-real.html`,
which is git-ignored and never committed. `tests/yt-history-real.test.js` reads it when it
is there and is skipped otherwise: at least one video, every video with an 11-character id,
a non-empty title and a day not after today, days never increasing in document order, and
the signed-in page not taken for a sign-in prompt. It reads the headers at the time YouTube
made the page (`TIME_CREATED_MS` in the page's ytcfg, else the file's modification time):
headers are relative, and a weekday name read days later points to another week. What the
real page showed is listed under "Differences from the spec".

## YouTube history sync

Every 20 minutes (alarm `yt-history-sync`) the adapter of `background/yt-history-sync.js`
reads the history page (spec B3b, modes 1 and 2; mode 3, a background tab, is not built).
Mode 1: the service worker requests `https://www.youtube.com/feed/history` with
`credentials: 'include'`. When that brings no video (a sign-in page, an error status, a
failed request, a page without videos), mode 2 sends the message `yt-history-read` to the
content script of an open YouTube tab (discarded tabs skipped; a tab whose script does not
answer is passed over for the next), which requests the same URL from the page's origin and
answers `{ ok, status, url, html }`. These two are the only `/feed/history` requests.
`readHistoryPage` parses the HTML and says why there is no video: `signed-out` (the
response came from Google's sign-in, or the page's ytcfg says `"LOGGED_IN":false`; a page
that does not say counts as signed out when it links to Google's sign-in),
`no-initial-data`, `no-videos`; the
adapter adds `http-<status>`, `request-failed`, `no-youtube-tab`, `no-content-script`.

The pure `decideNewSessions(videos, { pcVideoDays, ytSeen, readAt })` skips a video when
the PC has a session of it on the same day (`pcVideoDays`, `videoId|day` keys of sessions
with `device: 'pc'`), when its `videoId|day` is in `ytSeen`, when it appeared earlier in
the same list, and when its day is unknown (`day: null`). Every other video becomes a
session `id: 'yt-<videoId>-<day>'`, `device: 'phone'`, `source: 'yt_account'`,
`estimated: true`: a video of today was watched before the read (`timePrecision:
'approx'`), so, in the page's order (newest first), the first ends at the read time and
each next one ends where the previous began, never before midnight: none runs past the read
and they do not overlap. One of a past day starts at local noon (`'day'`). The estimated
duration is the video's, capped at 20 minutes; a Short counts 30 seconds; a video whose
duration the page does not give (a live stream) counts the cap. A past day's estimate that
would cross midnight ends there. The records
go through the tracker's write path, whose `ytSeen` rows make the next read skip them.

Each read stores in `meta`: `ytHistoryLastRead` (`{ at, mode: 'worker' | 'tab' | null,
videos, written, reasons: { worker, tab } }`), `lastYtHistoryVideoAt` (the last read that
found a video, new or not), `ytHistoryNoVideosSince` (the first of the current run of
reads without a video, null after a read with one) and `ytHistoryNoVideosWarning`, true
once that run has lasted 24 hours. `diarioDebug.ytHistorySync()` runs a read at once.

## Daily summary

`background/summary.js` is pure: `computeDaySummary(day, sessions)` returns the spec's
"Riepilogo giornaliero" (`day`, `totalSec`, `byCategory`, `byDevice`, `byHour`, `topDomains`,
`youtube`, `firstActivity`, `lastActivity`).

- Time is counted once per device. Where sessions of one device overlap (a video playing
  in the background while another page is in front), each moment goes to one session: the
  one in the foreground, then the one that started later. `totalSec`, `byCategory`,
  `byHour` and `topDomains` follow that rule, and `totalSec` is the sum of `byDevice`
  (always with `pc` and `phone`). Sessions of different devices are added up.
- `byHour` has 24 values in seconds; a session is split at the hour boundaries (10:50 to
  11:10 adds 600 s to hour 10 and 600 s to hour 11). `topDomains` and
  `youtube.topChannels` list at most 20 entries, largest first.
- The `youtube` block measures the video sessions on their own (`videoWatch`):
  `watchedSec` adds up the playback the PC measured (`yt.watchedSec`, overlap included)
  and, for an estimated session nobody measured (the phone's videos, the past from Takeout
  or the Chrome history), the moments of its span that are its own by the rule above, so
  estimates placed at the same time (videos known only to their day, all at noon) never
  count more time than passed and YouTube never exceeds the device's total;
  `backgroundSec` the length of those with
  `mode: 'background_audio'`, `videos` and `shorts` count distinct video ids (non-Shorts,
  Shorts), `topChannels` ranks channels by `watchedSec`. The YouTube section of "Oggi",
  "Video e canali principali" and the journal count the same way.
- `SUMMARY_VERSION` (3) names the way summaries are computed. At start-up the service
  worker recomputes, once, the stored summaries of the days holding an estimated video when
  `meta.summaryVersion` is older (version 1 counted those videos as 0 minutes, version 2
  counted overlapping estimates more than once), builds their journals again, then stores
  the version; a day whose sessions the retention deleted keeps its summary.
- `firstActivity` and `lastActivity` are the local `HH:MM` of the first start and the last
  end, null on a day without sessions. Each value is rounded to the second on its own.

After every write to `sessions` (the tracker's writes, the oEmbed fill of titles and
channels, `diarioDebug.seed`) the service worker recomputes, in the same transaction, the
summaries of the days the write touched and stores them in `summaries`. That is today for
the tracker's writes, plus the day before when a session closed across midnight or after
a sleep. Then it sends `{ type: 'data-changed', day }` for those days with
`chrome.runtime.sendMessage`, at most once every 5 s: the time of the last message is in
`chrome.storage.session` (`dataChangedSentAt`), not in memory, since Chrome stops the
worker when it is idle. A write inside the 5 s still updates the summary but sends no
message; pages refresh on their own every 30 s as a safety net (spec B5). With no
extension page open nobody receives the message, which is normal.

## Daily journal

`background/journal.js` is pure: `buildJournal(day, sessions, summary)` returns the day's
journal (spec B6) as Markdown, laid out as the spec's example. `summary` is the day's
`computeDaySummary` result (computed from `sessions` when it is missing); sessions of other
days are ignored.

- **Heading and totals.** `# Diario <YYYY-MM-DD> (<weekday in Italian>)`, then "Totale
  online" (the total, then each device with time), "Per categoria" (largest first) and
  "YouTube" (videos with the Shorts among them, minutes watched, minutes in the
  background), all from the summary. A device with an estimated session that day reads
  `~X h YY (stimato)`.
- **Timeline.** Page sessions of one device on the same site (domain), each starting less
  than 2 minutes after the block before it ends, form one block:
  `start–end · device · category · site (duration)`, the category being the one with the most
  time in the block. Blocks under 1 minute are left out. Every video and every search has a
  line of its own, whatever its length: a video measured on the PC reads
  `"title" — channel · guardati W su T min` (seconds for a video under a minute, plus
  "· in sottofondo" for background play), one without a measured watch time
  `~HH:MM · ... (durata non misurata)`; a search reads `HH:MM · device · category · ricerca: "query"`.
  An unmeasured video opened again on the same device less than 2 minutes after its previous
  opening ended (a reload, the Chrome history's repeated visits) joins that line, which then
  says `(durata non misurata, aperto N volte)`.
- **Estimates are always marked.** `~` before the time of a session whose start is
  approximate, and before the range of a block whose end comes from an estimated duration;
  "(stimato)" after an estimated duration; "ora non nota" when only the day is known (a past
  day's phone video), and those lines come last.
- **Ricerche** lists every search with its time (and the device when it is not the PC); the
  same query searched again within 2 minutes is listed once. **Note** gives the first and
  last activity of the summary. An empty section reads "- nessuna" / "- nessuna attività".
- **Durations** follow the example: `N min` under an hour, `X h YY` from an hour on, the
  total `X h YY min`; categories and devices always `X h YY` ("0 h 50"). Minutes are rounded.

### When journals are built

Journals are stored in the `journals` table as `{ day, text, builtAt }` (spec B6, "Quando";
`storeJournal(day, builtAt)` in `background/db.js` builds one from the day's stored sessions
and summary). A journal is *complete* when it was built after its day ended; one built
during its day (today's, on request) is not, and is built again when next needed.

- **00:05.** `background/journal-schedule.js` keeps a one-shot alarm, `journal-daily`, at
  the next local 00:05 (one-shot rather than periodic, so it stays at 00:05 across daylight
  saving changes; it is set again after each run and created at start-up when missing). It
  builds yesterday's journal, even when one exists, then any other missing day.
- **Start-up catch-up.** On `runtime.onStartup` and `onInstalled`, every day before today
  that has sessions and no complete journal is built, oldest first. The days that have
  sessions come from the `day` index of `sessions` (`uniqueKeys`), not from `summaries`:
  "Settimana / Mese" stores empty summaries for days without data, which would give empty
  journals.
- **Today** is built only on request: "Genera il diario di oggi" in the "Diario" view, or a
  copy or export whose period includes today.
- Builds never run at the same time. `self.diarioDebug.journalCatchUp()`,
  `journalDaily()` and `allJournals()` let the end-to-end tests drive all this.

## Dashboard

`chrome-extension://<id>/dashboard/dashboard.html`, also opened by the popup's "Apri
dashboard" button. A navigation bar switches between the seven views: "Oggi", "Settimana /
Mese", "Recap", "Esplora", "Categorie", "Diario" and "Impostazioni", alongside the
"Archivio video" link to the dedicated full-screen Everything-style search page
(`dashboard/search.html`). Each view has its own address (`#oggi`, `#settimana`, `#recap`,
`#esplora`, `#categorie`, `#diario`, `#impostazioni`, after `dashboard.html`), and
anything after a `?` holds view parameters (`#settimana?settimana=YYYY-MM-DD`,
`#settimana?mese=YYYY-MM`, `#recap?anno=YYYY`, and Esplora's filters).
"Impostazioni" has the "Sincronizzazioni", "Importa dati passati", "Privacy", "Pausa",
"Conservazione", "Backup" and "Cancellazione dei dati" sections. When a backup is due (see "Backup"), a line under
the navigation bar says so on every view, with a link to "Impostazioni".

"Oggi" reads today's sessions and stored summary straight from the database, in one
transaction. A day stored before the summaries existed gets its summary computed with
`computeDaySummary`. The view shows:

- four numbers: total time, PC / phone time, minutes of YouTube watched, number of videos
  (Shorts are not counted here). When the day has time of an `unknown` device (a Takeout
  import), it is a third value and the label reads "PC / telefono / sconosciuto";
- a 24-hour timeline with a "PC" lane and a "Telefono" lane, and a third lane
  "Sconosciuto" only on a day that has a session of an `unknown` device (any `device` other
  than `pc` and `phone`). Each session of the day is one block on its device's lane,
  coloured by its category. A video in the background is drawn as a thinner strip over the
  lower part of the page in front that it overlaps;
- the bars by category (Chart.js, minutes), the top sites, and the top videos and
  channels (10 of each);
- a YouTube section (spec B5, "Vista YouTube"), described below;
- the chronological list of the day's sessions.

The YouTube section shows, for the PC, the phone (a column "Sconosciuto" for an `unknown`
device, on a day that has a video of one) and the whole day: minutes watched,
number of videos, number of Shorts and minutes in the background. They are measured like
the summary's `youtube` block, so the "Totale" column matches it: minutes watched add up
each video session's playback time, background minutes the full length of the background
sessions, videos and Shorts are distinct ids (a video seen on both devices counts on each
device and once in the total).
Below them:

- the top channels by playback time, with how many distinct videos of each;
- the longest videos, by their own length (`yt.videoDurationSec`), with the time watched;
  videos whose length is not known are left out of this list;
- the YouTube searches of the day (sessions with `search.engine === 'youtube'`) in time
  order, with the device. Coming back to the same results page, with no other YouTube
  search in between, is listed once;
- the minutes watched by hour of the day (Chart.js bars). A session records how much was
  played, not when, so its playback time is spread over the hours it spans, in proportion.

"Settimana / Mese" (pure `dashboard/period-model.js`) reads the daily `summaries` of the
chosen week (Monday–Sunday) or month and the preceding one. Besides "‹ Precedente",
"Attuale" and "Successivo ›", a month picker lists every month with data (a stored summary
or sessions, up to the current month), so months of imported past data are one choice
away; missing summaries for past
days are computed with `computeDaySummary` and stored. Ongoing periods are compared on
the elapsed days only, against the same number of first days of the previous period. It
shows:

- the period totals, stacked daily bars by category (Chart.js), and the comparison lines
  with the previous period (`"+3 h di YouTube"` style);
- a weekday × hour heatmap aggregated from the summaries' `byHour`;
- the period's YouTube block: minutes watched, background minutes, change vs the previous
  period, top channels, and playback minutes by hour compared against the previous period.

**Estimates.** Sessions with `estimated: true` (today the phone's synced visits and its
YouTube videos, sections below) are measured by guess, so "Oggi" and "Settimana / Mese"
keep them apart (pure `dashboard/estimates-model.js`, spec B3b):

- they are drawn hatched: their timeline blocks, and their share of the bars by category
  and of the stacked daily bars, stacked after the measured time of the same category.
  Under "Tempo totale" and "Minuti YouTube guardati" of both views, and next to "Guardati"
  of "YouTube nel periodo", "di cui stimati …" says how much of it is estimated;
- the switch "includi stime" (on by default) is one setting for both views, remembered in
  the page's `localStorage`. Off, every number, chart and list of the two views comes from
  the measured sessions only: each day's summary is recomputed with `computeDaySummary`
  without its estimates (a day with none keeps its stored summary), and nothing is stored.
  How much time the estimates add is the summary with them minus the summary without, so
  an estimate overlapping measured time of the same device is counted only for the part it
  adds. "Settimana / Mese" now reads the sessions of every elapsed day of the two periods
  it compares, to tell the estimates apart.

"Impostazioni" (pure `dashboard/settings-model.js`) starts with the "Sincronizzazioni"
section. For each source of phone data, the synced Chrome visits (`meta.lastHistorySync`)
and the YouTube history (`meta.ytHistoryLastRead`, `meta.lastYtHistoryVideoAt`), it shows
when it was last read and, in plain Italian, the outcome of the last YouTube read (how it
was read, videos found and newly recorded, or why each way found none). Two flags become
warnings: `meta.historySyncUnsupported` (this Chrome does not say which visits are remote,
so the visit sync is off) and `meta.ytHistoryNoVideosWarning` (no video for 24 hours). Below
them, the spec's assumption (B3a, "Presupposto"): other computers synced to the same Google
account would count as "telefono". The section reads `meta` when the view opens and every
30 s.

"Importa dati passati" (pure `dashboard/takeout-model.js`, PLAN.md task M9.4) has two
sources. "Cronologia di Chrome di questo PC" shows `meta.backfill` (the period covered and
the number of visits read, or the run in progress) and "Importa di nuovo", which sends
`{ type: 'backfill-run' }` and runs the backfill again (see "History backfill").
"Google Takeout" has "Scegli la cartella Takeout" (`<input type="file" webkitdirectory>`)
and "Scegli i file" (`multiple`, `.json`). Every chosen file is listed in a table: a file
over 300 MB is refused unread; one that is neither `.json` nor `.html` (pictures, CSV) is
listed as "non riconosciuto" unread; the others are read in the page and recognised by
`readTakeoutFile` (see "Takeout parsers"), with their kind, number of events and dates,
"non riconosciuto" for an unknown file, and for an HTML export the message to export again
in JSON. `archive_browser.html`, the index page of every Takeout archive, is not an
export and gets no message. The YouTube activity log ("Le mie attività" → YouTube) is
listed as "Attività YouTube (Le mie attività)" with the reason it is not imported. "Importa" sends the events of the recognised files to the
service worker in parts of 20,000 (`takeout-import-part` messages, then `takeout-import`
with the count; see "Takeout import"), shows a progress bar from the
`takeout-import-progress` messages, and then the counts added, updated and skipped (with the
reasons) and the period covered. Below, step-by-step instructions in Italian for the export
on takeout.google.com and for checking YouTube's auto-delete at myactivity.google.com.

The "Privacy" section is a form: the blacklist and the "solo dominio" list (one domain per
line), the `file://` box and the minimum session length in seconds (0 to 600, default 3).
"Salva" stores them in `chrome.storage.local` (see "Privacy filter"); the form is filled
when the view opens, not by the automatic refreshes, so what is being typed stays.

Three more sections follow (spec B7; see "Pause, retention and deletion"): "Pausa" (a
duration, "Metti in pausa", "Riprendi" and the current state), "Conservazione" (how long
raw sessions are kept) and "Cancellazione dei dati" (a day, a range, everything). Every
deletion, a retention that removes sessions included, first asks in a confirmation dialog
(`<dialog>`); "Annulla" or Esc changes nothing.

"Categorie" (pure `dashboard/categories-model.js`) lists unclassified domains and YouTube
channels sorted by total time ("Da classificare"): clicking any category saves an override
in `overrides` and triggers background reclassification across stored sessions and daily
summaries. "Canali YouTube da controllare" (`channelReviewQueue`) lists the channels whose
videos took their category from a general rule (YouTube's domain, a title keyword), so a
channel of lessons is not left in "intrattenimento" unnoticed: the first 50 by time, with
their current category marked; a click on any category, the current one included, saves a
channel override and the channel leaves the list, as it does once a "Canale YouTube" rule
matches it. It also lets the user manage manual overrides, add/edit/delete classification
rules and their priorities, add custom categories, and customize category colours (saved in
`meta.categories` and shared across the dashboard views).

"Esplora" (pure `dashboard/explore-model.js` on top of the Explore engine below) searches
everything recorded. The URL hash is its state: the form writes the filters to
`#esplora?...` (no new history entry per keystroke) and every redraw reads them back, so a
search can be bookmarked; besides the engine's filter parameters, `raggruppa`, `ordina`
and `verso` keep the group-by and sort when they are not the default (plain list, newest
first). Each redraw reads with Dexie, on the `start` index, only the sessions of the
date range (all of them when no period is set) and filters them in memory. It shows:

- a search box and the combinable filters (period, or a custom "Dal" / "Al" range; device;
  type; category; site; YouTube channel; hour range; minimum duration in minutes), group
  by and sort, and "Azzera filtri";
- the total time and the number of items found (overlapping time counted once);
- the results as a table (at most 500 rows are drawn; the exports hold all of them) or
  as one collapsible group per site, channel, day or category with its total time and
  number of sessions. A result's title opens its page in a new tab (http and https only);
- "Esporta CSV" and "Esporta JSON". The CSV (UTF-8 with a byte order mark, comma
  separated, RFC 4180 quoting) has one header row and one row per result, in the shown
  order; a text field starting with `=`, `+`, `-` or `@` gets a leading `'`, so a page
  title cannot become a spreadsheet formula. The JSON holds the filters, the totals and
  the sessions as stored;
- "Esporta testo per LLM": a `.txt` file that starts with the same two lines of context as
  the journal copy, then the filters in words and the totals, then every result in time
  order under its day's heading (`## YYYY-MM-DD (weekday)`), one line each, written as in
  the journal's timeline but with nothing merged or left out (a page adds its title);
- "Cambia categoria a tutti": after a confirmation, it saves one URL override
  (`url:<normalized URL>`) per distinct page among the results, in one transaction, so
  exactly those pages change category (the rest of their site does not) and the service
  worker reclassifies the past. Results without a URL are left as they are. The
  overrides are listed, and can be removed, in "Categorie".

"Recap" (pure `dashboard/recap-model.js`) aggregates the whole database or one chosen year
(`#recap` or `#recap?anno=YYYY`), respecting the shared "includi stime" toggle. It shows
the exact date coverage ("Dati dal … al …"), totals, a monthly stacked bar chart by
category, a year-by-year comparison table (clicking a year opens that year), the most
persistent YouTube channels ranked by distinct active months (separating long-term
interests from short spikes), top channels by video count, top non-YouTube sites, frequent
searches, and a month-by-month table. For LLM analysis across thousands of videos, it
provides three exports: a compact Markdown summary (copy or `.md`) that fits in a single
prompt, a structured monthly JSON pack (`diario-recap-mesi-*.json`) for hierarchical
month → year → overall synthesis, and per-month "Copia LLM" / `.md` buttons.

"Diario" (pure `dashboard/journal-model.js`) shows one day's journal as stored, with when it
was built. It opens on yesterday, the last whole day; "‹ Precedente", the date picker and
"Successivo ›" (never past today) choose the day. A past day with sessions and no complete
journal gets it built when shown, as the start-up catch-up would; a day without sessions
says "Nessuna attività registrata in questo giorno."; today shows "Genera il diario di
oggi" (then "Rigenera il diario di oggi"). Below, a period "Dal" / "Al" (set to the chosen
day whenever the day changes) with:

- "Copia per LLM": puts on the clipboard two lines of context in Italian (whose data it is,
  what `~`, "(stimato)", "(durata non misurata)" and "ora non nota" mean), a blank line, and
  the journals of the period one after the other. Days without data are left out;
- "Esporta" with "Diari (.md)": the same journals one after the other, without the context,
  in `diario-YYYY-MM-DD.md` or `diario-<from>_<to>.md`; with "Dati grezzi (.json)": the
  stored sessions (oldest first) and summaries of the period, with the export time.

The page redraws when the service worker sends `{ type: 'data-changed', day }` for a
shown day, and every 30 s as a safety net, without reloading. Light and dark follow the
system setting (`prefers-color-scheme`) by default, and can be overridden to **Chiaro**,
**Scuro**, or **Automatico (segue il sistema)** from the topbar toggle (`☀ Chiaro` /
`☾ Scuro`) or from "Impostazioni" → "Aspetto" (`shared/theme.js`, synced across Dashboard,
"Archivio video", and Popup, Chart.js charts included). What the views show is
computed by the pure `dashboard/today-model.js`, `dashboard/youtube-model.js`,
`dashboard/period-model.js`, `dashboard/recap-model.js`, `dashboard/categories-model.js`,
`dashboard/explore-model.js`, `dashboard/estimates-model.js`,
`dashboard/settings-model.js` and `dashboard/journal-model.js`, all tested in node. Each
category has one fixed colour, defaulting to `shared/categories.js` (with any custom
colours/categories stored in `meta.categories`), the same in every dashboard view and in
both schemes.

## Explore engine

`shared/explore.js` is the in-memory search behind the "Esplora" view (spec B5, see
"Dashboard"). `filterSessions(sessions, filters, { now })` applies every filter that
is set (unset filters are null, see `defaultFilters()`):

- text: each word must appear, case-insensitive, in the title, URL, domain, YouTube channel
  or search query;
- dates: a period relative to `now` (`oggi`, `ieri`, `7giorni`, `30giorni`, today
  included) or a custom inclusive `from` / `to` day range; `resolveDateRange` gives the
  days to load;
- device, type (`pagina`, `video`, `short`, `ricerca`), category, site (its subdomains
  match too), channel (case-insensitive);
- hour range: the local hour the session starts in, end excluded, wrapping past midnight
  (`22`–`2`); sessions known only to the day (`timePrecision: 'day'`) never match it;
- minimum duration in seconds.

`groupSessions` groups by `nessuno`, `sito`, `canale`, `giorno` or `categoria`, longest
group first; `totalsOf` and every group's `totalSec` count time that overlapping sessions
of one device share only once (a background video next to the page in front), like the
daily summary. `sortSessions` sorts sessions or groups by `data`, `durata` or `nome`.
`filtersToHash` / `filtersFromHash` write and read `esplora?q=...&tipo=...` (parameters
`q`, `periodo`, `dal`, `al`, `dispositivo`, `tipo`, `categoria`, `sito`, `canale`,
`dalle`, `alle`, `durata`), dropping values that are not valid.

## Video Archive & Everything-style search

`dashboard/search.html` (`dashboard/search-page.js`, `dashboard/search.js`, pure
`shared/search.js`) provides a dedicated full-viewport Everything-style search workspace
over **all** watched YouTube videos (from Google Takeout, live PC playback, phone history
sync, and Chrome backfill) as well as all other recorded sessions, without Esplora's
500-row display limit:

- **Fast two-stage indexing & virtual scrolling:** opens immediately on the `yt.videoId`
  IndexedDB index (enriched with `ytMeta` and cross-session metadata), renders tens or
  hundreds of thousands of rows smoothly with virtual scrolling, and loads non-YouTube
  sessions lazily when switching to "Tutte le attività", "Ricerche", or "Non classificati"
  (or typing a web/search operator).
- **Unique videos vs. all watches:** toggles between deduplicated unique videos (1 row per
  `videoId`, with watch count `×N`, first/last watch dates, total duration, and a "Storico"
  jump to all watch dates) and individual watch sessions.
- **Everything-style syntax:** space = AND, `|` or `OR` = OR, `-` or `!` = NOT, `"exact
  phrase"`, `*` / `?` wildcards, `Aa` (match case), `\b` (whole word), `.*` (regex),
  diacritic-insensitive folding, `<mark>` match highlights, and field operators in both
  Italian and English (`canale:`/`channel:`, `titolo:`/`title:`, `cat:`, `tipo:`/`is:`,
  `dal:`/`after:`, `al:`/`before:`, `data:`/`date:`, `ore:`/`hour:`, `durata:`/`dur:`,
  `volte:`/`views:`, `dispositivo:`/`device:`, `fonte:`/`source:`, `id:`, `sito:`/`site:`,
  `ricerca:`/`query:`, `regex:`).
- **Sidebar facets, bulk actions & exports:** Smart Views with live counts, collapsible
  Year/Month tree, searchable list across every YouTube channel, categories with colour
  swatches, multi-column sorting and collapsible grouping, bulk category overrides by video
  URL or channel, keyboard navigation (`/`, `Ctrl+K`, `↑`/`↓`, `Enter`, `Esc`), and full
  CSV, JSON, Markdown and LLM-text exports.

## Popup

Clicking the extension's toolbar icon opens `popup/popup.html` (logic in `popup/popup.js`
and pure `popup/popup-model.js`). It reads today's summary (falling back to
`computeDaySummary` when missing) and `meta.paused` directly from IndexedDB, refreshes on
`data-changed` for today, and follows the system light/dark scheme:

- three numbers for today: total time, top category (with its fixed colour swatch), and
  YouTube minutes watched;
- pause controls ("1 ora", "Fino a domani", "Riprendi") that update `meta.paused` and
  notify the service worker with `{ type: 'pause-changed' }` so tracking and the `"II"`
  badge update immediately;
- a lazy-loaded Everything-style quick search box over all watched YouTube videos (indexes
  only once you type, keeping popup startup instant) with highlighted results, keyboard
  navigation (`↑`/`↓`, `Enter`, `Ctrl+Enter`), and an "Archivio video ↗" button;
- "Apri dashboard", which opens `dashboard/dashboard.html` in a new tab.

## Debug page

`chrome-extension://<id>/dashboard/debug.html` (the id is on the extension's card in
`chrome://extensions`) shows every stored session, newest first: start, end, duration,
device, source, domain, title and mode, as raw values. It reads the database directly.
**Salva ora** closes and writes the current activity, like `diarioDebug.flush()`: the page
sends the runtime message `{ type: 'debug-flush' }` to the service worker, which answers
`{ ok, written }`. Messaging stays inside the extension. **Aggiorna** re-reads the list.
Opening the page in the active tab already closes the activity of the tab before it,
because extension pages are not tracked.

## Database

`background/db.js` declares the spec's Dexie schema, version 1, in the IndexedDB database
`diario-attivita` (Dexie stores version 1 as IndexedDB version 10). Version 1 is frozen: a
schema change adds `db.version(2)` with an upgrade function and never edits version 1,
because an installed extension already holds a database built from it.

## Vendored libraries

| File | Library | Version | Licence |
|---|---|---|---|
| `lib/dexie.mjs` | [Dexie.js](https://dexie.org) | 4.4.7 | Apache-2.0 |
| `lib/chart.umd.js` | [Chart.js](https://www.chartjs.org) | 4.6.2 | MIT |

Both are unmodified copies of the npm packages' distribution files, licence headers
included. Do not edit them by hand. To refresh one:

1. Set the new exact version (no `^`) in `devDependencies` of `package.json` and run
   `npm install`, so that `package-lock.json` follows.
2. Copy the file again:
   - `node_modules/dexie/dist/dexie.mjs` → `lib/dexie.mjs`
   - `node_modules/chart.js/dist/chart.umd.js` → `lib/chart.umd.js`
3. Update the version in the table above, run the tests, and commit `package.json`,
   `package-lock.json`, the copied file and this README together.

## Differences from the spec

- **A YouTube video and the page in front can be recorded at the same time.** The spec
  keeps one current activity. A video playing in a hidden or unfocused tab while the user
  reads another page is two things at once, and one slot would lose either the page or the
  video; so each tab playing a video has its own video activity, next to the tab activity,
  and their sessions overlap in time. Background time is the sessions with
  `mode: 'background_audio'` (the summary's `backgroundSec`); the summary's totals count
  the overlap once (see "Daily summary"). Decision of the owner, recorded in PLAN.md
  task M2.3.
- **Headless Chromium never reports a tab behind another as hidden.** Under Playwright,
  `document.visibilityState` stays `visible` when another page is brought to the front, a
  tab is switched or the window minimized, and focus emulation keeps every page focused. The
  end-to-end test of `background_audio` therefore turns focus emulation off on the watch page
  (`Emulation.setFocusEmulationEnabled({ enabled: false })`), so it loses the focus when
  another page comes to the front; the "hidden" half of the rule is covered by the unit test
  of `computeMode`. In real Chrome both halves apply.

- **A journal block never lists more than one site.** The spec's example has a line
  `09:12–10:40 · PC · studio · docs.python.org, stackoverflow.com (1 h 28)`, but its rule,
  repeated by the plan (task M7.1), merges only consecutive sessions on the same site; under
  that rule two sites never share a block, so each gets its own line and moving back and
  forth between two sites gives one line per visit longer than a minute. The rule was kept.

- **The current activity is also copied to `chrome.storage.local`.** The spec keeps it in
  `chrome.storage.session` only, but Chrome empties that area when the browser closes and
  when the extension is reloaded or updated. Without a copy, an activity open when Chrome
  closed would keep its last checkpoint record as it was, never split at midnight. With the
  copy, `runtime.onStartup` and `onInstalled` find it and close it at its last-seen time
  (spec, "Come nasce una sessione", point 4). The session area stays the one the tracker
  reads while Chrome runs.
- **The real history page (checked at task M6.5) is in the account's language, not
  necessarily Italian.** The owner's page was English (`<html lang="en">`): its section
  headers were "Today", "Yesterday" and weekday names, in `itemSectionHeaderRenderer.title`
  as `runs` or `simpleText`, where the spec's examples are "Oggi", "Ieri", "27 nov";
  `headerToDay` reads both languages. Each `itemSectionRenderer` puts its `header` after its
  `contents`. The first page held 200 entries, all within the last week (no header with a
  date appeared), and ends with a `continuationItemRenderer`; the rest of the history loads
  on scroll and is not read.
- **On the real page a video is a `lockupViewModel`, its channel and length are in separate
  places, and Shorts come in two shapes.** A lockup (`contentType`
  `LOCKUP_CONTENT_TYPE_VIDEO`) has its id in `contentId` and its title in
  `metadata.lockupMetadataViewModel.title.content`; its metadata has one row, whose first
  part is the channel (with a "Verified" icon when there is one) and whose second is the
  view count (a number after a play icon, without the word "views"). Some rows hold only the
  channel. The length is only in the thumbnail badge (`thumbnailBadgeViewModel.text`). A
  video by two channels has an `avatarStackViewModel` instead of one avatar, and its row reads
  first channel, "and" + second channel, view count: the parser keeps the first channel.
  Shorts are a `reelShelfRenderer` of `shortsLockupViewModel` items (title in
  `overlayMetadata.primaryText`, id in the `reelWatchEndpoint` of `onTap`, no channel, no
  length) and also plain `videoRenderer` items whose endpoint is a `reelWatchEndpoint` to
  `/shorts/` (with channel and length); both count as Shorts (30 seconds). No
  `reelItemRenderer` appeared. A video watched on several days appears once in each day's
  section, never twice in one. The parser needed no change for any of this.
- **Every YouTube page carries Google's sign-in address, signed in or not.** The page's
  configuration (ytcfg) holds `SIGNIN_URL` (`accounts.google.com/ServiceLogin...`) next to
  `"LOGGED_IN":true`, so the spec's "c'è la richiesta di accesso" (B3b, mode 1) cannot be a
  link to the sign-in page: a signed-in history with no video would read as signed out.
  `isSignInPage` follows the page's `LOGGED_IN` and looks for the link only on a page that
  does not state it.
- **Importing a backup is more than a merge by `id`.** The spec asks only for a merge by
  `id` with no duplicates. Three more rules keep the invariants of PLAN.md section 2:
  - the imported sessions go through today's privacy lists (invariant 12);
  - they are then classified with the rules now stored (invariant 10);
  - the pause and an unfinished reclassification in the file's `meta` are not imported.

  A stored row always wins over the file's row with the same key (see "Backup").
- **The backup reminder needs something to count from.** "Ogni 7 giorni senza backup"
  counts from the last backup. Before the first one, it counts from the oldest recorded
  session, so a new installation shows no reminder until it has a week of data.
- **A real Takeout export holds more than the spec's three files, and each file holds more
  than its name says** (checked at PLAN.md task M9.5 on the owner's export, in English, by
  structure only):
  - **"My Activity" → YouTube** (`My Activity/YouTube/MyActivity.json`) is an array of the
    same activity records as the watch history, and most of its links are videos, so it
    was read as a watch history. It also holds likes, dislikes and shares, whose records
    link to the video exactly like a watch (same fields, same `activityControls`, same
    `subtitles`) and differ only in the title's leading verb, which Takeout translates;
    plus YouTube searches, subscriptions (links to `/channel/<id>`) and viewed posts. Its
    likes went back further than its watches. Its watches and searches are the
    records of the two history files (same time and video for 98% of the watches), and
    the rest would be double counted near them. It is now detected as `yt-activity` and
    not imported (see "Takeout parsers").
  - **`watch-history.json`** also holds viewed community posts (links to `/post/<id>`),
    ads (`details` "From Google Ads", `activityControls` with "Web & App Activity"; links to
    videos, to `google.com/url` redirects or to the Play Store) and removed videos (no
    `titleUrl`). Every record has `activityControls`. A few times have no milliseconds
    (`…T10:00:00Z`). Only videos that are not ads are imported, as before.
  - **`search-history.json`** also holds ads: videos and visited links, none of them a
    search link, so none is imported.
  - **"My Activity" → Search** also holds visited results (`google.com/url?q=` redirects),
    places (`local.google.com/place`), searches in other tabs (`/search?q=` with `udm` or
    `tbm`, imported as searches) and image searches with no `titleUrl` (title only: no
    query to read, so not imported). Some records carry `locationInfos`.
  - **Chrome's `History.json`** holds, next to `Browser History`, the arrays `Typed Url`,
    `Session` and `Shared Tab Group`. Its entries have `page_transition_qualifier` (not
    `page_transition`), `favicon_url` and `client_id`, one per synced device: the history is
    the account's, from more than one device, and nothing says which one is this PC, so its
    pages keep `device: 'unknown'`. It covers about the last 90 days only, the same period
    as the backfill of this PC's history, and holds `chrome-extension://` pages (ignored).
  - Folder and file names were `Takeout/YouTube and YouTube Music/history/`,
    `Takeout/My Activity/<product>/MyActivity.json` and `Takeout/Chrome/History.json`;
    detection never reads them.

## How this project was built

This extension was not written by hand, and not in one long chat with an AI either. It was
built by a small, repeatable process that anyone can reuse:

1. **A specification first.** The owner described what they wanted, in their own language
   (`docs/spec-it.md`): what to record, what to show, the known limits.
2. **A plan made of small, checkable tasks.** `PLAN.md` turns the spec into numbered tasks.
   Each one says what to change, what it may touch, and exactly when it is *done*. The
   project's invariants, the rules no task may break, sit at the top. `AGENT-RULES.md` says
   how an agent behaves while working (language, commits, when to stop and ask).
3. **An unattended runner.** [phasekit](https://github.com/RobertoReale/phasekit) walks the
   plan one task at a time: a fresh coding-agent session per task on its own git branch, the
   gates (`npm test`, `npx playwright test`) before every merge, an independent reviewer
   from another model family, an arbiter for technical questions, lessons passed from one
   task to the next, and a stop whenever only a person can decide. Two of those stops, the
   *decision gates*, waited for real data from the owner; that data never enters git.
4. **A person in charge, through a conversational operator.** The owner did not drive
   phasekit by typing commands. They opened the repository in VS Code and talked, in plain
   language, to an AI coding assistant (Claude Code), which operated phasekit for them:
   checking progress, quota and the forecast, correcting a lesson that turned out wrong,
   drafting plan amendments on a side branch and checking them with `phasekit lint`,
   moving the work to another account when one ran low, and scheduling what had to happen
   after the run finished. The owner made the decisions; the assistant did the typing and
   the checking; phasekit did the long, repetitive part overnight.

The result is visible in the history: one commit per task, each merged only with both
gates green, and a ledger at the end of `PLAN.md` that says what is done.
