# PLAN.md — Diario Attività (base version, milestones M0–M9)

A Chrome extension (Manifest V3) that records, locally, how time online is spent on the PC
and the phone, with YouTube in detail, shows it in a live dashboard, and writes a daily
journal an LLM can read. The full specification, in Italian, is `docs/spec-it.md`; this
plan turns its **base version** (milestones M0–M8), plus phase M9 (the spec's advanced feature A2, brought forward at the owner's request and extended with a backfill of the PC's own Chrome history), into tasks. Each phase is one milestone
of the spec's table "Versione base: milestone e test".

**Finished** means: all 35 tasks below are committed with both gates green, every
"Fatta quando" criterion of the spec's milestone table is covered by an automated test, and
`MANUAL-CHECKS.md` holds, in Italian, the manual check of every milestone.

**Out of scope:** the advanced version (A1 and A3–A6 in the spec; A2 is phase M9). Also out: the
`chrome_url_overrides` New Tab page (the owner decided against it), B3b "mode 3" (the
background tab; the spec says to build it only if modes 1 and 2 prove insufficient, which
only real use can show), browsers other than Chromium-based ones, any server.

## 1. How this plan is executed

### The gates

Every commit must leave both of these green. Both run from the repository root.

| Gate | Command | Green means |
|---|---|---|
| unit | `npm test` | exit 0, `# fail 0` |
| e2e | `npx playwright test` | exit 0, 0 failed, 0 flaky |

`npm test` is `node --test "tests/*.test.js"` (defined in `package.json` by task M0.1).
`npx playwright test` runs `tests/e2e/*.spec.js` in Chromium with the unpacked extension
loaded (harness created by task M0.2). Neither exists before M0.1/M0.2; from M0.2 on both
are green before every commit. The same commands are in `phasekit.json` and
`AGENT-RULES.md`.

### Rules of engagement

1. **One task, one commit.** Conventional Commit message, in English. A task that cannot be
   one commit is two tasks.
2. **Gates green before every commit**, not at the end of the phase.
3. **Documentation changes in the same commit as the change that invalidated it**:
   `README.md` (English) and `MANUAL-CHECKS.md` (Italian).
4. **No new dependencies** beyond the three this plan names: `dexie`, `chart.js`
   (vendored into `lib/`) and `@playwright/test` (dev only). Exact versions, lockfile
   committed.
5. **No behaviour change inside a refactor commit.**
6. **If a task turns out to be wrong or impossible, stop and report.** Do not improvise a
   different task.
7. **Tick the ledger only after the commit exists.**
8. **The spec is the reference for detail.** Each task names the spec section it
   implements; read that section of `docs/spec-it.md`, not the whole file. When the spec and
   this plan disagree, this plan wins and the report says so. When Chrome or YouTube
   behave differently from the spec (spec rule 5), adapt, and record the difference in the
   README section "Differences from the spec".

### Project conventions

- **Layout** is the spec's ("Struttura delle cartelle"), plus: `background/summary.js`
  (daily summary), `shared/explore.js` (Explore engine), `dashboard/debug.html` +
  `debug.js` (raw session list), `tests/e2e/` (Playwright specs and `harness.js`),
  `tests/helpers/`, `tests/fixtures/`, and `tests/fixtures/private/` (git-ignored, the
  owner's real data).
- **Pure logic is separate from `chrome.*`.** Modules in `shared/` and the pure modules
  of `background/` (`sessions.js`, `classifier.js`, `journal.js`, `summary.js`, the parsing
  and estimating functions of the two sync modules) never reference `chrome`, `indexedDB`,
  `document` or `fetch` directly; they take what they need as arguments (including `now`).
  Only `service-worker.js`, `tracker.js` and the sync modules' adapter functions touch
  `chrome.*`. This is what makes `node --test` possible (spec, "Come si testa").
- **Unit tests build timestamps with local `Date` constructors** (`new Date(2026, 10, 29,
  23, 59)`), never with hard-coded epoch milliseconds, so they pass in any time zone.
- **The content script is tested in Node by loading it with `vm.runInNewContext`**
  (helper `tests/helpers/load-content-script.js`): its pure functions are top-level
  function declarations, and its start-up runs only when `chrome?.runtime?.id` exists.
- **The service worker exposes `self.diarioDebug`**, a small object of functions used by
  the debug page and by the e2e tests through `serviceWorker.evaluate(...)`: at least
  `flush()` (close and write the current activity), `allSessions()`, `seed(sessions)`,
  `clearAll()`. It never sends anything anywhere.
- **UI language is Italian, 24-hour times.** Strings quoted in this plan are copied
  verbatim; other UI text is written in plain Italian.
- **Code comments, identifiers, README and commit messages are in English.**
- **`MANUAL-CHECKS.md` is in Italian**, written for a non-developer: numbered, simple
  steps, each milestone under `## M<n> — <titolo>`, always starting with how to reload the
  extension (`chrome://extensions` → "Ricarica" on Diario Attività). The last task of each
  milestone adds that milestone's section, from the spec's column "Verifica manuale
  dell'utente".

### Session protocol

Each run executes exactly one task and stops. It begins by verifying the previous task
actually landed, not by trusting the ledger, and ends by reporting what it committed.

## 2. Invariants

Things that must not break, with the reason they exist. Each one that can have a test has
one, named so that deleting the behaviour fails the test.

1. **No network request except the two to `youtube.com`**: the oEmbed lookup (B2) and
   `/feed/history` (B3b). The data is personal and sensitive (spec rule 6, B7); nothing
   leaves the browser. Test: `tests/invariants.test.js` scans every `.js` file outside
   `lib/`, `tests/` and `node_modules/` for `fetch(`, `XMLHttpRequest`, `WebSocket`,
   `sendBeacon` and `EventSource`, and fails on any use not on its two-entry allow list.
2. **Manifest permissions are exactly the approved ones**: the spec's (`tabs`, `history`, `idle`,
   `storage`, `unlimitedStorage`, `alarms`; host `https://www.youtube.com/*`), plus
   `nativeMessaging`, approved by the owner at task M10.1 for the local archive (it starts a
   program on this PC and reaches no network), and `"incognito": "not_allowed"`. No `key`: it
   would change the extension's id. Spec rule 3: no permission the owner did not approve.
   Test: `tests/invariants.test.js` compares `manifest.json` to these lists.
3. **No build step.** The extension loads from the repository folder as it is; Dexie and
   Chart.js are committed files in `lib/`. Spec, "Decisioni già prese". `package.json`
   holds test tooling only.
4. **The service worker keeps no important state only in memory and never uses
   `setInterval`.** Chrome stops it after about 30 s idle (spec, "Vincoli di Manifest V3");
   the current activity lives in `chrome.storage.session`, timers are `chrome.alarms`.
   Test: `tests/invariants.test.js` fails on `setInterval` anywhere under `background/`.
5. **`content/youtube.js` has no `import` or `export`.** Content scripts cannot be ES
   modules; one would silently fail to load. Test: `tests/invariants.test.js`.
6. **Tests never touch the internet and never need a Google or YouTube account.** The gates
   run unattended and must give the same answer on any machine. e2e tests serve every page
   from `tests/fixtures/` through `context.route`, and abort any request they did not
   route.
7. **The owner's real data is never committed.** `tests/fixtures/private/` is in
   `.gitignore`; tests that read it skip when it is absent, so the gates stay green on a
   clean clone; no title, channel or URL from it appears in a commit message, a report, a
   log written to the repository, or this plan.
8. **Schema changes add `db.version(n+1)` with an upgrade; `db.version(1)` is never edited
   once M0.2 lands.** An edited version silently breaks the database of an installed
   extension.
9. **Session ids are stable**: `crypto.randomUUID()` for sessions recorded on the PC,
   `sync-<visitId>` for synced phone visits, and a deterministic id for YouTube-account
   videos (task M6.3). Re-reading the same data must never create duplicates (B3), and the
   ids are kept for a future backend (spec, "Pronto per crescere").
10. **Raw sessions are kept; categories and summaries are derived.** Reclassification
    changes only `category` and `categorySource`; summaries can always be recomputed from
    sessions. Spec principle "Dati grezzi + dati organizzati": a new rule must apply to the
    past.
11. **Only B2 (the content script) creates sessions for `/watch` and `/shorts`.** The tab
    tracker skips them; otherwise every video's time is counted twice (B1, last rule).
    Video activities are kept per tab, next to the tab activity (owner's decision at
    M2.3): a video playing in a hidden or unfocused tab and the page in front are both
    recorded, as sessions that overlap in time. Background time is shown apart
    (`backgroundSec`), and totals (M3.1 on) must not count the overlap twice.
12. **A blacklisted domain is never written to the database, and a "solo dominio" domain
    is written without URL path and without title** (B7). From M8.1 every write path goes
    through one filter function.
13. **Past-data imports never double count and never overwrite recorded data.** Every
    imported session has a deterministic id derived from its source record, so importing
    the same data twice changes no row count. An imported event that matches a session
    already recorded is skipped (rules in M9.3); the only change ever made to an existing
    session is that a `yt_account` session may receive its exact start time from Takeout.
    Spec A2. Tests: `tests/backfill.test.js`, `tests/takeout-import.test.js`.

## 3. PHASE M0 — Skeleton

**Why this phase exists:** every later task needs a loadable extension, a database, and
two working gates. After this phase "it works" has a command.

### M0.1 — Scaffold the extension, vendored libraries and unit gate

**Spec.** `docs/spec-it.md`, "Architettura della versione base" (folder structure,
starting `manifest.json`) and "Decisioni già prese". The repository holds only the spec and
the plan files today; there is no `package.json`, so `npm test` cannot run.

**Change.**
- `package.json`: `"name": "diario-attivita"`, `"private": true`, `"type": "module"`,
  scripts `"test": "node --test \"tests/*.test.js\""` and `"e2e": "playwright test"`;
  devDependencies `@playwright/test`, `dexie` (4.x), `chart.js` (4.x), each at an exact
  version (no `^`). Commit `package-lock.json`.
- Copy `node_modules/dexie/dist/dexie.mjs` to `lib/dexie.mjs` and
  `node_modules/chart.js/dist/chart.umd.js` to `lib/chart.umd.js` (both committed, with
  their licence headers intact). The README records both versions and how to refresh them.
- `manifest.json` exactly as the spec's "manifest.json di partenza", without
  `chrome_url_overrides`. Create the folders of the spec's layout with only the files this
  task needs; no empty placeholder modules.
- `.gitignore` (it already holds `.phasekit/`): add `node_modules/`, `test-results/`,
  `playwright-report/`, `tests/fixtures/private/`.
- `tests/invariants.test.js` with the tests for invariants 1, 2, 4 and 5 (section 2). They
  pass trivially today and guard every later task.
- `README.md` (English): what the extension is, install in developer mode, how to run the
  tests, file layout, the vendored library versions, an empty "Differences from the spec"
  section.
- `MANUAL-CHECKS.md` (Italian): a short introduction (what the file is, how to load the
  unpacked extension: `chrome://extensions` → "Modalità sviluppatore" → "Carica estensione
  non pacchettizzata" → cartella `diario-attivita`, and how to reload it). No milestone
  section yet.

**Blast radius.** New files only. No `background/` code yet: the manifest points at
`background/service-worker.js`, which M0.2 creates, so the extension is not loadable until
then; that is expected.

**Done when.** `npm ci && npm test` exits 0 and reports `# fail 0` with at least the four
invariant tests passing; `git ls-files lib` lists `lib/dexie.mjs` and `lib/chart.umd.js`;
`grep -c '"\^' package.json` prints `0`.

### M0.2 — Database module, service worker entry and Playwright harness

**Spec.** docs/spec-it.md, "Modello dati" (the Dexie schema, version 1) and "Come si
testa senza l'utente" (Playwright with a persistent context and the unpacked extension).
After M0.1 the e2e gate has nothing to run.

**Change.**
- `background/db.js`: imports `../lib/dexie.mjs`, declares the schema **exactly** as the
  spec's `db.version(1).stores({...})` (eight tables), exports the `db` instance and small
  access helpers (`putSession`, `getSessionsBetween(startMs, endMs)`, `getMeta(key)`,
  `setMeta(key, value)`).
- `background/service-worker.js`: module entry; opens the database; defines
  `self.diarioDebug` with `allSessions()`, `seed(sessions)`, `clearAll()` and a `flush()`
  that does nothing yet (M1.3 fills it); logs nothing on success.
- `playwright.config.js`: `testDir: 'tests/e2e'`, `workers: 1`, `retries: 0`,
  `fullyParallel: false`, timeout 90 s.
- `tests/e2e/harness.js`: a Playwright `test` extended with fixtures `context` (a
  persistent context in a fresh temporary profile, `channel: 'chromium'`, headless, args
  `--disable-extensions-except=<repo>`, `--load-extension=<repo>`,
  `--autoplay-policy=no-user-gesture-required`), `serviceWorker` (waits for the
  extension's service worker), `extensionId`, and a helper `routeFixtures(context, map)`
  that serves URLs from `tests/fixtures/` and aborts every request not in the map
  (invariant 6). If headless extension loading fails with the installed Playwright, use
  `headless: false` and say so in the README; if neither works, stop and report.
- `tests/e2e/smoke.spec.js`: the service worker starts, `diarioDebug.allSessions()`
  returns `[]`, the database is named and versioned as declared with the eight tables, and
  no error is logged by the service worker.
- Install the browser with `npx playwright install chromium`; document it in the README.
- `MANUAL-CHECKS.md`: section `## M0 — Struttura` (load the extension; no errors in
  `chrome://extensions`; the "Errori" button is absent).

**Blast radius.** `background/db.js`, `background/service-worker.js`, Playwright files,
README, MANUAL-CHECKS.md. `db.version(1)` is frozen after this commit (invariant 8).

**Done when.** `npm test` passes; `npx playwright test` passes with `smoke.spec.js` green
(1 passed or more, 0 failed).

## 4. PHASE M1 — PC tracking

**Why this phase exists:** spec module B1. The session is the unit everything else is
computed from; this phase produces correct sessions for ordinary tabs.

### M1.1 — URL normalization, days and search extraction

**Spec.** "Normalizzazione degli URL" and B1 "Ricerche" and "Da ignorare".

**Change.** `shared/utils.js`, pure functions with unit tests in `tests/utils.test.js`:
- `normalizeUrl(url, { domainOnly })`: drop `#fragment` and `utm_*`, `fbclid`, `gclid`,
  `si`, `feature`, `pp`; YouTube keeps only `v` on `/watch` and the id on `/shorts/<id>`;
  Google search keeps `q`; a domain-only site returns `https://<host>/`.
- `domainOf(url)`: host without a leading `www.`.
- `localDay(ms)`: `YYYY-MM-DD` in local time. `startOfLocalDay(ms)`, `nextLocalMidnight(ms)`.
- `isIgnoredUrl(url, { ignoreFile })`: `chrome://`, `chrome-extension://`, `about:`, the
  new-tab page (`chrome://newtab/`, `chrome-search://`), and `file://` when `ignoreFile` is
  true (default true).
- `extractSearch(url)`: `{ engine, query }` or `null` for Google (`q`), YouTube
  (`/results?search_query=`), Bing (`q`), DuckDuckGo (`q`), Ecosia (`q`).
- `youtubePageInfo(url)`: `{ kind: 'watch'|'shorts'|'home'|'search'|'channel'|'other',
  videoId, query }`, and `youtubeTitle(info)` producing exactly "YouTube · home" and
  "YouTube · ricerca: <testo>".
- `newId()`: `crypto.randomUUID()`.

**Blast radius.** `shared/utils.js` and its test only.

**Done when.** `npm test` passes and `tests/utils.test.js` has at least one case per bullet
above, including: a URL with `utm_source` and `#x` normalizes without both; a `/shorts/<id>`
URL keeps only the id; `localDay(new Date(2026, 10, 29, 23, 59).getTime())` is
`'2026-11-29'`.

### M1.2 — Pure session logic ("attività corrente")

**Spec.** "Come nasce una sessione (logica 'attività corrente')", points 1–6.

**Change.** `background/sessions.js`, pure, no `chrome.*`, with `tests/sessions.test.js`:
- `openActivity(data, now)` → `{ sessionId, key, start, lastSeen, data }` where `key` is
  the normalized URL, or `yt:<videoId>:<mode>` for YouTube.
- `checkpoint(activity, now)` → updated `lastSeen` plus the session record to `put`.
- `closeActivity(activity, now, { minSec })` → an array of session records: empty when
  shorter than `minSec` (default 3); split in two at local midnight when it crosses it, the
  second part with a new id; `end` and `durationSec` set.
- `resumeAfterWake(activity, now)` → if `now - lastSeen > 90 000` ms, the sessions closed
  at `lastSeen` and no current activity; otherwise the activity unchanged.
- Session records have every field of the spec's "Record di una sessione" (`yt: null`,
  `category: 'non classificato'`, `categorySource: 'default'` until M4, `device: 'pc'`,
  `timePrecision: 'exact'`, `estimated: false`, `search` when the URL is a search page,
  `updatedAt`).

**Blast radius.** `background/sessions.js` and its test only.

**Done when.** `npm test` passes and `tests/sessions.test.js` covers: a 2 s activity is
discarded; a 23:59:30–00:00:40 activity yields two sessions with days `2026-11-29` and
`2026-11-30` and durations 30 s and 40 s; a wake 91 s after `lastSeen` closes at
`lastSeen`; a wake 89 s after does not; a checkpoint keeps the same `id`.

### M1.3 — Tab tracker and service-worker wiring

**Spec.** B1 in full, and "Vincoli di Manifest V3".

**Change.** `background/tracker.js` (chrome adapter around `sessions.js`) and
`background/service-worker.js`:
- Listen to `tabs.onActivated`, `tabs.onUpdated` (active tab, `url` or `title` changes),
  `tabs.onRemoved`, `windows.onFocusChanged` (`WINDOW_ID_NONE` closes the foreground
  activity), `idle.onStateChanged` with `idle.setDetectionInterval(60)` (`idle` and
  `locked` close; the video exception is wired in M2.3), `runtime.onStartup`,
  `runtime.onInstalled` (restore state, apply `resumeAfterWake`).
- Current activity stored in `chrome.storage.session`; alarm `checkpoint` every 30 s
  (`periodInMinutes: 0.5`) writes it with `put` on the same id.
- Skip ignored URLs, and `/watch` and `/shorts` on YouTube (invariant 11); other YouTube
  pages get the titles from `youtubeTitle`.
- Background audio for non-YouTube tabs: when Chrome loses focus and a tab is
  `audible`, an activity with `mode: 'background_audio'`.
- Pause: when `meta.paused` is set (an object `{ until }`; `until` null means
  indefinitely), record nothing and show the badge "II"; clear both when `until` passes.
- `diarioDebug.flush()` closes and writes the current activity, then reopens it for the
  same tab.

**Blast radius.** `background/tracker.js`, `background/service-worker.js`. No UI.

**Done when.** `npm test` and `npx playwright test` pass; `grep -n setInterval background/`
prints nothing; a new e2e test `tests/e2e/tracker.spec.js` opens one routed page
(`https://site-a.test/`), waits 5 s, calls `flush()`, and finds exactly one session with
`domain: 'site-a.test'` and `durationSec` between 3 and 7.

### M1.4 — Debug page and the three-page acceptance test

**Spec.** Milestone M1: "pagina di debug con l'elenco grezzo delle sessioni"; acceptance
"Playwright apre 3 pagine, cambia scheda, trova 3 sessioni con durate corrette (±2 s)".

**Change.**
- `dashboard/debug.html` + `dashboard/debug.js`: a table of the raw sessions (start, end,
  duration, device, source, domain, title, mode), newest first, a "Salva ora" button
  calling the flush, and an "Aggiorna" button. Reachable at
  `chrome-extension://<id>/dashboard/debug.html`.
- `tests/e2e/tracker.spec.js`: routed pages `https://site-a.test/`,
  `https://site-b.test/`, `https://site-c.test/` from `tests/fixtures/site-*.html`; open A
  for 6 s, B for 8 s, C for 10 s using `bringToFront()`, flush, and assert exactly three
  sessions with those domains and durations 6, 8 and 10 s ± 2 s. A second test: a Google
  search URL (`https://www.google.com/search?q=indexeddb`, routed) produces a session with
  `search: { engine: 'google', query: 'indexeddb' }`.
- README: the debug page. `MANUAL-CHECKS.md`: `## M1 — Tracciamento PC` from the spec's
  M1 manual check (10 minutes of normal use; the debug page list matches what was done).

**Blast radius.** New debug page, the e2e spec, docs. If `bringToFront()` does not fire
`tabs.onActivated` in headless Chromium, activate tabs through
`serviceWorker.evaluate(() => chrome.tabs.update(id, { active: true }))` and say so.

**Done when.** `npx playwright test tests/e2e/tracker.spec.js` passes (both tests) and the
full gates are green.

## 5. PHASE M2 — YouTube on the PC

**Why this phase exists:** spec module B2, the core of the owner's goal: minutes actually
watched, separated from videos only opened or heard in the background.

### M2.1 — Fake YouTube page and the content script's pure core

**Spec.** B2, and "Pagina YouTube finta" in "Come si testa".

**Change.**
- `tests/fixtures/youtube-watch.html`: `#movie_player` containing a `<video
  class="html5-main-video">`, and `ytd-watch-metadata` with `h1` (title) and
  `ytd-channel-name a` (channel, `href="/@canale-test"`); `document.title` "Video di prova
  - YouTube". The video source is a 120 s silent PCM WAV generated in the page by a small
  inline script (Blob URL), so no codec or network is needed. A button-free test hook:
  `window.__fixture = { play(), pause(), showAd(on) }` (`showAd` toggles the `ad-showing`
  class).
- `content/youtube.js`, pure part only (top-level function declarations, no `import`):
  `videoIdFromUrl(href)` (`/watch?v=`, `/shorts/<id>`), `readMetadata(doc)` (DOM first,
  then `document.title` without " - YouTube"), `computeMode(visibilityState, hasFocus)`,
  and a watch accumulator `createWatchCounter()` with `tick(nowMs, { playing, ended, ad,
  currentTime })` that adds real elapsed time only while playing with no ad, and tracks
  `maxPositionSec` ignoring jumps over 3 s. Start-up guarded by `chrome?.runtime?.id`.
- `tests/helpers/load-content-script.js` and `tests/youtube-content.test.js`.

**Blast radius.** The fixture, `content/youtube.js`, the helper and the test.

**Done when.** `npm test` passes, covering: both URL shapes; metadata from DOM and from the
title fallback; ticks during an ad add nothing; a 10 s seek does not move
`maxPositionSec` by more than 3 s per tick; `computeMode('hidden', false)` is
`'background_audio'`.

### M2.2 — Content script runtime: player, navigation, heartbeats

**Spec.** B2 bullets "Navigazione", "Il player", "Messaggi al service worker".

**Change.** The runtime part of `content/youtube.js`: listen to `yt-navigate-finish` and
poll `location.href` every second as a safety net; find the player
(`#movie_player video`, else `video.html5-main-video`) and re-attach `play`, `playing`,
`pause`, `ended`, `seeked`, `ratechange` when the element changes; a 1 s timer feeding
the watch counter; send `{ type: 'yt-heartbeat', ts, videoId, title, channel,
channelUrl, isShort, videoDurationSec, currentTime, playing, mode, watchedDeltaSec }`
every 15 s while playing and immediately on play, pause, end, video change and mode
change. `watchedDeltaSec` is the watched time since the previous heartbeat, so a lost
message loses at most 15 s.

**Blast radius.** `content/youtube.js` only. The service worker may log unknown messages
until M2.3; it must not throw.

**Done when.** `npm test` passes; an e2e test in `tests/e2e/youtube.spec.js` serves the
fixture at `https://www.youtube.com/watch?v=test0000001` (routed), plays 5 s, and asserts
through a listener installed with `serviceWorker.evaluate` that at least one
`yt-heartbeat` with `videoId: 'test0000001'` and `playing: true` arrived.

### M2.3 — YouTube sessions in the service worker

**Spec.** B2 bullets "Nel service worker", the `ytSeen` bullet, the oEmbed bullet; B1
"Eccezione video". Milestone M2 acceptance.

**Decision (owner, after the first run stopped: headless Chromium never reports a tab
as hidden).** Video activities are kept separately, one per tab, next to the tab
tracker's activity, and their sessions may overlap the page in front (invariant 11; README
"Differences from the spec"). The e2e test reaches `background_audio` through the focus
half of the mode rule, with Playwright's focus emulation off on the watch page; the
"hidden" half stays covered by the unit test of `computeMode('hidden', false)`.

**Change.**
- In the service worker, `yt-heartbeat` drives the video activity of its tab with key
  `yt:<videoId>:<mode>`: same key → extend; different key → close and open. `yt` fields
  set from the message, `watchedSec` summed from `watchedDeltaSec`, `source: 'youtube'`,
  `mode` from the message. A paused video in the foreground stays the same session. At a
  flush or close between two heartbeats, the time since the last heartbeat that said
  "playing" is credited (and not counted again by the next heartbeat).
- Every recorded video adds `<videoId>|<day>` to `ytSeen`.
- When title or channel is missing, look up `ytMeta`, else fetch
  `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=<id>&format=json`
  and cache `title`, `author_name`, `author_url`. The fetch goes through a function that
  takes `fetchImpl`, unit-tested with a stub; this is one of the two allowed requests
  (invariant 1).
- Idle exception: `idle` does not close an activity whose tab is YouTube with a video
  playing; `locked` always closes.

- `content/youtube.js` sends `maxPositionSec` in the heartbeat.
- `background/sessions.js`: a session split at midnight shares `yt.watchedSec` between its
  parts in proportion to their durations instead of copying it into each (unit test).

**Blast radius.** `background/service-worker.js`, `background/tracker.js`, a small
`background/yt-meta.js` if useful; by the owner's decision also `background/sessions.js`
(midnight split) and `content/youtube.js` (`maxPositionSec`). Do not change the B1 rules
except the idle exception.

**Done when.** Both gates pass, and `tests/e2e/youtube.spec.js` asserts, on the fixture:
play 20 s, pause 10 s, play 10 s, flush (no pause before it) → one session with
`watchedSec` 30 ± 2 and `durationSec` 40 ± 2; with focus emulation off on the watch page
(`Emulation.setFocusEmulationEnabled({ enabled: false })`) and `bringToFront` on a second
routed page while playing → a session with `mode: 'background_audio'`, alongside the
second page's tab session; no session with `source: 'tab'` exists for the `/watch` URL
(invariant 11). README records the overlap and that headless Chromium never reports a
background tab as hidden. `MANUAL-CHECKS.md`: `## M2 — YouTube sul PC` (watch a video,
pause, switch tab with audio, watch 3 Shorts; check on the debug page).

## 6. PHASE M3 — Dashboard

**Why this phase exists:** spec module B5. The data is useless until it can be read at a
glance; this phase makes the dashboard and the popup.

### M3.1 — Daily summary and the `data-changed` message

**Spec.** "Riepilogo giornaliero" in "Modello dati"; B5 "Aggiornamento automatico".

**Change.** `background/summary.js`, pure: `computeDaySummary(day, sessions)` returning
exactly the spec's summary shape (`totalSec`, `byCategory`, `byDevice`, `byHour` with 24
values, split across hour boundaries, `topDomains` top 20, `youtube` with `watchedSec`,
`videos`, `shorts`, `backgroundSec`, `topChannels`, `firstActivity`, `lastActivity` as
`HH:MM`). In the service worker: after each write, recompute today's summary into
`summaries` and send `{ type: 'data-changed', day }` with `chrome.runtime.sendMessage`, at
most once every 5 s (throttle with the timestamp kept in `chrome.storage.session`, not in
memory).

**Blast radius.** New `background/summary.js` and its test; service-worker write path.

**Done when.** `npm test` passes with `tests/summary.test.js` covering: a session from
10:50 to 11:10 adds 600 s to hour 10 and 600 s to hour 11; `byDevice` sums equal
`totalSec`; `videos` counts distinct non-Short videos and `shorts` the Shorts.

### M3.2 — Dashboard shell and the "Oggi" view

**Spec.** B5 "Viste della dashboard", row "Oggi"; style paragraph.

**Change.** `dashboard/dashboard.html`, `dashboard.js` (ES module), `dashboard.css`. A
navigation bar with the six views of B5 ("Oggi", "Settimana / Mese", "Esplora",
"Categorie", "Diario", "Impostazioni"); views not built yet show "In arrivo". The "Oggi"
view: four numbers (tempo totale, PC/telefono, minuti YouTube guardati, numero di video); a
24-hour timeline with two lanes "PC" and "Telefono", blocks coloured by category; bars by
category (Chart.js from `../lib/chart.umd.js`); top sites; top videos and channels; the
chronological session list. Refresh on `data-changed` for today and every 30 s as a safety
net. Light and dark follow `prefers-color-scheme`; one fixed colour per category, defined
once in `shared/categories.js` (category list from B4, created here, rules come in M4).
Popup and the action link stay as they are until M3.5.

**Blast radius.** `dashboard/*`, a new `shared/categories.js` with only the category names
and colours.

**Done when.** Both gates pass, and `tests/e2e/dashboard.spec.js`: seeds a fixed day of
sessions (PC and phone, two categories, two videos) with `diarioDebug.seed`, opens
`dashboard.html`, and asserts the four numbers and the number of timeline blocks match
what `computeDaySummary` gives for the same data; then seeds one more session, triggers
`data-changed`, and asserts the total updates within 3 s without a reload.

### M3.3 — YouTube view for today

**Spec.** B5 "Vista YouTube".

**Change.** A YouTube section in "Oggi": minutes watched, number of videos and of Shorts,
minutes in background, each split PC / telefono; top channels by time; longest videos;
watched time by hour (bars); YouTube searches of the day in time order.

**Blast radius.** `dashboard/*` only.

**Done when.** Both gates pass and `tests/e2e/dashboard.spec.js` gains a test asserting,
on seeded data, the minutes watched per device, the Shorts count and the order of two
YouTube searches.

### M3.4 — "Settimana / Mese" view, YouTube included

**Spec.** B5 row "Settimana / Mese", and the YouTube view "come vista a sé per settimana
e mese". The spec's milestone table schedules no milestone for this view; it is placed
here.

**Change.** Stacked bars per day and category (Chart.js); comparison with the previous
period as text ("+3 h di YouTube" style, sign and unit included); a heatmap hour × weekday;
the YouTube block for the period (minutes watched, top channels, hours of the day, change
vs the previous period). Past days read `summaries`; missing summaries are computed and
stored.

**Blast radius.** `dashboard/*`, a read helper in `background/db.js` if needed.

**Done when.** Both gates pass and an e2e test seeds two consecutive weeks and asserts the
YouTube comparison line shows the seeded difference in hours.

### M3.5 — Popup

**Spec.** B5 "Popup".

**Change.** `popup/popup.html` + `popup.js`: today's total time, top category, YouTube
minutes today; pause buttons "1 ora", "Fino a domani", "Riprendi" (setting `meta.paused`
as in M1.3); a button "Apri dashboard" opening `dashboard/dashboard.html` in a tab.

**Blast radius.** `popup/*`.

**Done when.** Both gates pass and an e2e test opens `popup/popup.html` as a page, seeds
data, checks the three numbers, clicks "1 ora" and asserts `meta.paused.until` is about one
hour ahead (± 1 min). `MANUAL-CHECKS.md`: `## M3 — Dashboard Oggi` (keep the dashboard
open while browsing; it updates by itself; try the popup pause).

## 7. PHASE M4 — Categories

**Why this phase exists:** spec module B4. "Su cosa" passo il tempo needs categories, and
a correction must apply to the past.

### M4.1 — Classifier engine

**Spec.** B4 "Tipi di regola" and the decision order.

**Change.** `background/classifier.js`, pure: `classify(session, rules, overrides)` →
`{ category, categorySource }`. Order: override (by URL, then domain, then channel) →
highest-priority rule → "non classificato". For YouTube: channel rules, then keyword on
title, then domain rule. `domain` rules match subdomains; `keyword` is a case-insensitive
`|`-separated list on the title. Apply it in the service worker on every session write.

**Blast radius.** New `background/classifier.js` and its test; service-worker write path.

**Done when.** `npm test` passes with `tests/classifier.test.js` covering each rule type,
subdomain matching, priority between two matching rules, override beating a rule, and the
YouTube order (a channel rule beats a keyword rule beats the `youtube.com` domain rule).

### M4.2 — Default rules

**Spec.** B4: "circa 150 regole iniziali" and the default category list.

**Change.** In `shared/categories.js`, about 150 default rules (common Google services,
YouTube, social networks, Italian newspapers, mail, e-commerce, development tools), each
`{ type, value, category, priority }`, loaded into `rules` on `onInstalled` when the table
is empty.

**Blast radius.** `shared/categories.js`, the install handler.

**Done when.** `npm test` passes with a test asserting: at least 140 rules; every rule's
category is one of the B4 categories; no two rules with the same `type` and `value`;
`stackoverflow.com` classifies as "sviluppo e tecnologia".

### M4.3 — Reclassification of the past

**Spec.** B4 "Riclassificazione". Invariant 10.

**Change.** When `rules` or `overrides` change, reclassify all sessions in blocks of 500,
writing only `category` and `categorySource`, then recompute the summaries of the days
touched. Progress kept in `meta` so an interrupted run resumes after the service worker
restarts.

**Blast radius.** Service worker, `background/db.js`.

**Done when.** Both gates pass and an e2e test seeds 1,200 sessions over 3 days for
`example.test`, adds an override to "studio", and asserts within 30 s that all of them and
the three days' `byCategory` show "studio", with every other session field unchanged.

### M4.4 — "Categorie" view

**Spec.** B4 "Coda 'da classificare'"; B5 row "Categorie".

**Change.** The "Categorie" view: the "da classificare" queue (unclassified domains and
channels by total time; one click on a category creates the override for the whole domain
or channel); editing rules (add, change, delete, priority); category colours.

**Blast radius.** `dashboard/*`.

**Done when.** Both gates pass and an e2e test classifies one queued domain with a click
and asserts it leaves the queue and its sessions change category. `MANUAL-CHECKS.md`:
`## M4 — Categorie` (correct 3 sites or channels; check the totals change).

## 8. PHASE M5 — Explore

**Why this phase exists:** B5 "Vista Esplora": finding a video from yesterday or a site
from last week.

### M5.1 — Explore engine

**Spec.** B5 "Vista Esplora", all bullets except the UI.

**Change.** `shared/explore.js`, pure: `filterSessions(sessions, filters)` (text over
title, URL, domain, channel, search query, case-insensitive; date range; device; type
`pagina`/`video`/`short`/`ricerca`; category; site; channel; hour range; minimum
duration), `groupSessions(sessions, by)` (`nessuno`, `sito`, `canale`, `giorno`,
`categoria`, each group with total time and count), `sortSessions(list, by, dir)`
(date, duration, name), and `filtersToHash` / `filtersFromHash` for
`dashboard.html#esplora?...`.

**Blast radius.** New module and its test.

**Done when.** `npm test` passes with `tests/explore.test.js`, which generates 2,000
deterministic sessions (seeded generator) and asserts, for at least eight filter
combinations, the exact expected count, and that each combination runs in under 300 ms
(`performance.now()`); `filtersFromHash(filtersToHash(f))` deep-equals `f`.

### M5.2 — "Esplora" view and CSV/JSON export

**Spec.** B5 "Vista Esplora" (UI and actions).

**Change.** The "Esplora" view: search box, combinable filters, group-by, sort, totals on
top ("tempo totale" and number of items), click to open the page, filters kept in the URL
hash, actions "cambia categoria a tutti" (creates overrides), export CSV and JSON of the
results. Sessions loaded with Dexie on the `start` index for the date range, filtered in
memory with `shared/explore.js`. The "testo per LLM" export comes in M7.2.

**Blast radius.** `dashboard/*`.

**Done when.** Both gates pass and an e2e test seeds sessions, opens
`dashboard.html#esplora?q=<a seeded title word>`, asserts the result count, and downloads
the CSV (Playwright `download` event) with one header row plus that many rows.
`MANUAL-CHECKS.md`: `## M5 — Esplora` (find a video watched yesterday and a site from a
week ago).

## 9. PHASE M6 — Phone

**Why this phase exists:** spec module B3. Phone data reaches the PC through the Google
account; this phase reads it, estimates durations and avoids duplicates. Task M6.5 is a
decision gate; M6.1–M6.4 do not depend on its answer.

### M6.1 — Synced Chrome visits (B3a)

**Spec.** B3a, points 1–7, and its "Presupposto".

**Change.** `background/history-sync.js`: pure functions `selectRemoteVisits(visits,
startTime)` (keep `isLocal === false` and `visitTime >= startTime`; drop transitions
`reload`, `auto_subframe`, `manual_subframe`), `estimateDurations(visits)` (sorted by time,
duration to the next visit capped at 5 min, last of a series 1 min), `visitToSession(...)`
(`id: 'sync-<visitId>'`, `device: 'phone'`, `source: 'chrome_sync'`, `estimated: true`,
`yt.videoId` for `youtube.com/watch`); and an adapter calling `chrome.history.search` /
`getVisits` with the one-hour overlap, on an alarm every 15 min, storing
`meta.lastHistorySync`. If `isLocal` is absent, set `meta.historySyncUnsupported = true`
and skip. Sessions go through the same classifier and write path.

**Blast radius.** New module, an alarm in the service worker.

**Done when.** `npm test` passes with `tests/history-sync.test.js` covering: local visits
and the three transitions dropped; durations 5 min cap and 1 min tail; processing the same
visits twice yields the same ids (no duplicates); a missing `isLocal` disables the sync.

### M6.2 — History page parser (B3b), on a synthetic fixture

**Spec.** B3b "Lettura della pagina".

**Change.** `background/yt-history-sync.js`, pure part: `extractInitialData(html)` (the
JSON of `var ytInitialData = …;`), `collectVideos(data, now)` (recursive generic walk in
document order collecting every object with `videoId` or `contentId` plus a title, with
channel and duration when present, marking Shorts, and assigning each the day of the last
section header met), `headerToDay(text, now)` for Italian and English ("Oggi"/"Today",
"Ieri"/"Yesterday", weekday names, dates like "27 nov" / "Nov 27", with year rollover in
January). `tests/fixtures/feed-history-synthetic.html` built by hand to contain
`videoRenderer`, `lockupViewModel`, `reelItemRenderer` and `shortsLockupViewModel` items
under at least three headers.

**Blast radius.** New module, fixture and test. No network, no `chrome.*`.

**Done when.** `npm test` passes with `tests/yt-history-parser.test.js`: every synthetic
video found, in document order, with the right day; `headerToDay` covers every form above
in both languages, including "27 dic" seen on 2027-01-03 resolving to 2026-12-27.

### M6.3 — History sync (B3b) and deduplication

**Spec.** B3b modes 1 and 2, "Deduplica e salvataggio". Mode 3 is out of scope.

**Change.** Adapter in `background/yt-history-sync.js` on an alarm every 20 min: mode 1
`fetch('https://www.youtube.com/feed/history', { credentials: 'include' })`; if no video
or a sign-in page, mode 2 through a message to the content script of an open YouTube tab
doing the same fetch (`/feed/history`); if neither works, record the reason in `meta`.
Pure `decideNewSessions(videos, { pcVideoDays, ytSeen, readAt })`: skip a video already
seen on the PC that day or already in `ytSeen`; otherwise a session `device: 'phone'`,
`source: 'yt_account'`, `estimated: true`, deterministic `id: 'yt-<videoId>-<day>'`,
start at read time with `timePrecision: 'approx'` when the day is today, at 12:00 with
`'day'` otherwise; duration = video duration capped at 20 min, Shorts 30 s. Record
`meta.lastYtHistoryVideoAt`; when a read has found 0 videos for 24 h, set a warning flag.

**Blast radius.** The module, the service worker's alarm, a message handler in
`content/youtube.js` (still no `import`, invariant 5). These are the only `/feed/history`
requests (invariant 1).

**Done when.** `npm test` passes with tests covering: a video watched on the PC the same
day is skipped; a second read creates nothing new; today vs past day precision and start
time; the 20 min cap and the 30 s Shorts rule.

### M6.4 — Estimates in the dashboard and sync status

**Spec.** B3b "La dashboard mostra le stime separate (barre tratteggiate) e ha un
interruttore 'includi stime'"; B3a "Presupposto"; the risk table row on 0 videos for 24 h.

**Change.** Estimated sessions drawn hatched in the timeline and the bars; a toggle
"includi stime" (default on) on "Oggi" and "Settimana / Mese" that excludes them from all
numbers when off. A first "Impostazioni" view with a "Sincronizzazioni" section: last read
of each source, the unsupported/warning flags in plain Italian, and the note that other
computers synced to the same account would count as "telefono".

**Blast radius.** `dashboard/*`.

**Done when.** Both gates pass and an e2e test seeds one exact PC session and one
estimated phone session and asserts the total changes by the estimated amount when
"includi stime" is switched off.

### M6.5 — DECISION GATE: validate the parser on the owner's real history page

**Problem.** M6.2's parser has only seen a synthetic page; YouTube's real structure is the
main risk the spec names ("Limiti noti e rischi"). Only the owner can provide a real page,
and it is personal data (invariant 7).

**Change.**
1. If `tests/fixtures/private/feed-history-real.html` does not exist: **stop** and ask
   the owner, in the report, to save their page `https://www.youtube.com/feed/history`
   with Chrome (Ctrl+S, "Pagina web, solo HTML") to exactly that path, then answer. This is
   the owner's decision: the arbiter must escalate it, not answer it. Do not change
   anything else while waiting.
2. When the file exists: run the parser on it; adapt `collectVideos` / `headerToDay` to
   what the real page contains; add `tests/yt-history-real.test.js`, which skips when the
   file is absent and otherwise asserts at least one video, every video with an 11-char
   `videoId`, a non-empty title and a day not after today, and days non-increasing in
   document order. Add every structural difference found to "Differences from the spec" in
   the README, described by structure only.
3. In the report, give only counts (videos per day, Shorts, how many had channel and
   duration), never titles or channels, so the owner can compare with their history.

**Scope.** `background/yt-history-sync.js`, the new test, README. The private file is
never added to git (`git status` must not show it).

**Done when.** Both gates pass with `tests/yt-history-real.test.js` run (not skipped) on
this machine; `git ls-files tests/fixtures/private` prints nothing; `MANUAL-CHECKS.md`:
`## M6 — Telefono` (watch 2 videos in the YouTube app and visit 2 sites with Chrome on the
phone; after 20 minutes they appear as "telefono"; includes the conditions from the spec:
same Google account, Chrome history sync on, YouTube history not paused).

## 10. PHASE M7 — Journal

**Why this phase exists:** spec module B6: a daily text an LLM can read.

### M7.1 — Journal generator

**Spec.** B6 "Regole di compattazione" and "Formato (Markdown)": the example there is the
format.

**Change.** `background/journal.js`, pure: `buildJournal(day, sessions, summary)` →
Markdown with the heading `# Diario <YYYY-MM-DD> (<giorno della settimana in italiano>)`,
the totals lines ("Totale online", "Per categoria", "YouTube"), `## Timeline`,
`## Ricerche`, `## Note`, exactly as the spec's example lays them out. Compaction:
consecutive sessions on the same site less than 2 min apart merge into one block; blocks
under 1 min are omitted except videos and searches; estimates are always marked (`~` on
the time, "(stimato)", "(durata non misurata)"). Durations `X h YY` / `N min` as in the
example.

**Blast radius.** New module and its test.

**Done when.** `npm test` passes with `tests/journal.test.js`, which builds a fixed day
(PC sites to merge, a sub-minute block to drop, a PC video with watched/total minutes, a
phone video without measured duration, a search) and compares the output with an expected
string stored in `tests/fixtures/journal-expected.md`, character for character.

### M7.2 — Scheduling, "Diario" view, copy and export

**Spec.** B6 "Quando" and "Esportazione"; B5 row "Diario"; Explore's "testo per LLM".

**Change.** Alarm at 00:05 builds yesterday's journal into `journals`; at start-up, build
the missing days since the last one; today's is built on request. The "Diario" view: a day
picker, the journal, "Copia per LLM" (copies the chosen period preceded by two lines of
context in Italian: whose data it is and what the estimates mean), "Esporta" to `.md`
(journals concatenated) or `.json` (raw sessions and summaries) for a date range. In
"Esplora", the "testo per LLM" export of the results.

**Blast radius.** Service worker alarms, `dashboard/*`.

**Done when.** Both gates pass and an e2e test seeds two past days, triggers the start-up
catch-up through `diarioDebug`, asserts both journals exist, and downloads the `.md`
export containing both headings. `MANUAL-CHECKS.md`: `## M7 — Diario` (copy yesterday's
journal into an LLM and ask "come ho passato la giornata?").

## 11. PHASE M8 — Privacy and polish

**Why this phase exists:** spec module B7. The data is sensitive; the owner must be able to
exclude, pause, back up and delete it.

### M8.1 — Blacklist, "solo dominio" list and the single write filter

**Spec.** B7 "Lista nera", "Lista 'solo dominio'"; B1 `file://` "configurabile". Invariant
12.

**Change.** One function `applyPrivacy(session, settings)` (pure, in `shared/utils.js` or a
new `shared/privacy.js`) returning `null` for a blacklisted domain (subdomains included)
or the session stripped of URL path and title for a domain-only one; every write path (tab
tracker, YouTube, both syncs) calls it. "Impostazioni" gains the two lists, the `file://`
toggle and the minimum session length (default 3 s).

**Blast radius.** Every write path; `dashboard/*`.

**Done when.** Both gates pass; a unit test covers `applyPrivacy`; an e2e test blacklists
`site-b.test`, visits A, B, C, flushes, and finds no record containing `site-b` anywhere in
the database (sessions, summaries, ytSeen, meta).

### M8.2 — Pause, retention and deletion

**Spec.** B7 "Pausa", "Conservazione", "Cancellazione".

**Change.** In "Impostazioni": pause with duration (same `meta.paused` as M1.3/M3.5);
retention of raw sessions for N months (default "sempre"; summaries and journals always
kept), applied daily by an alarm; delete a day, a date range or everything, each behind a
confirmation dialog, recomputing summaries of the affected days (and removing them when
everything is deleted).

**Blast radius.** Service worker, `dashboard/*`, `background/db.js`.

**Done when.** Both gates pass and e2e tests assert: deleting one seeded day leaves the
other days intact; retention of 1 month removes sessions older than 1 month and keeps their
summaries.

### M8.3 — Backup, import and reminder

**Spec.** B7 "Backup".

**Change.** Export of the whole database to one JSON file (all tables, with a format
version); import merging by `id` (and by primary key for the other tables) with no
duplicates; `meta.lastBackupAt`; after 7 days without a backup, a badge on the icon and a
reminder line in the dashboard (the pause badge "II" takes precedence). Final README pass:
installation, use, file layout, tests, differences from the spec.

**Blast radius.** Service worker, `dashboard/*`, README.

**Done when.** Both gates pass and an e2e test seeds data in every table, exports, deletes
everything, imports, and asserts each table deep-equals the original; importing the same
file a second time changes no row count. `MANUAL-CHECKS.md`: `## M8 — Privacy e
rifinitura` (make a backup, try the pause).

## 12. PHASE M9 — Past data

**Why this phase exists:** the owner wants to see how they spent their time since they
started using their Google account, not only since the extension was installed. Two
sources: the PC's own Chrome history (about 90 days, read with `chrome.history`, no file
needed) and a Google Takeout export the owner downloads (YouTube watch and search history,
Google searches from "Le mie attività", Chrome history). Spec A2, extended with the local
backfill. Past data says what and when, never how long: every duration in this phase is
estimated and marked so. Task M9.5 is a decision gate; M9.1–M9.4 do not depend on its
answer.

**Rules for the whole phase.**
- `meta.trackingStartedAt` is the time live recording began. Set it on install when
  absent; on an existing database where it is absent, set it to the `start` of the oldest
  session whose `source` is `tab`, `youtube`, `chrome_sync` or `yt_account` (now, if
  none). It never changes afterwards.
- New `source` values: `backfill` (M9.1) and `takeout` (M9.3). `device: 'unknown'` is used
  when the source cannot tell the device (the spec's session record already allows it).
- Every imported session gets `estimated: true` and goes through the classifier (M4.1) and
  `applyPrivacy` (M8.1).
- Writes use `bulkPut` in batches of 1,000. Afterwards the summaries of every touched day
  are recomputed with progress kept in `meta`, resumable after a service-worker restart
  (the M4.3 pattern). Journals of imported days are not pre-built: the "Diario" view
  builds a missing day's journal when that day is opened.
- No new dependency, no new manifest permission (`history` is already granted; files are
  read through `<input type="file">` in an extension page), no network request
  (invariant 1). If any of these seems needed, stop and report.

### M9.1 — Backfill of this PC's Chrome history

**Spec.** A2 (scope extended by this plan); B3a for the duration estimate and the
`sync-<visitId>` ids.

**Change.** `background/backfill.js`:
- Pure `planBackfill(visits, { trackingStartedAt })`: keep visits with
  `visitTime < trackingStartedAt`; drop ignored URLs (`isIgnoredUrl`) and the transitions
  `reload`, `auto_subframe`, `manual_subframe`; `device: 'pc'` when `isLocal !== false`,
  `'phone'` when `isLocal === false`; durations per device with M6.1's
  `estimateDurations` (5 min cap, 1 min for the last of a series); ids `hist-<visitId>` for
  local visits and `sync-<visitId>` for remote ones (the M6.1 scheme, so B3a never
  duplicates them); `search` from `extractSearch`; for `youtube.com/watch` and `/shorts`
  URLs, `yt.videoId` and the title without " - YouTube", no `watchedSec`;
  `source: 'backfill'`, `timePrecision: 'exact'`.
- Adapter: `chrome.history.search({ text: '', startTime: 0, endTime: trackingStartedAt,
  maxResults: 100000 })`, then `getVisits` per URL in batches; progress in `meta.backfill`
  (`{ state, done, total, oldest, newest }`), resumable. Runs once by itself after
  `onInstalled` (reason `install` or `update`) when `meta.backfill` is absent, and on
  demand through `diarioDebug.runBackfill()` (the button comes in M9.4).
- `meta.backfill.oldest` records the oldest visit imported; M9.3 uses it.

**Blast radius.** New module and its test; an `onInstalled` hook and
`diarioDebug.runBackfill()` in the service worker. No UI.

**Done when.** `npm test` passes with `tests/backfill.test.js` covering: visits at or after
`trackingStartedAt` dropped; device and id for local and remote visits; the three
transitions dropped; the 5 min cap and 1 min tail, per device; a YouTube watch URL gets
`yt.videoId`; planning twice on the same visits yields the same ids. An e2e test adds two
visits with `chrome.history.addUrl`, sets `meta.trackingStartedAt` one hour in the future
through `diarioDebug`, runs the backfill, and finds exactly those two sessions with
`source: 'backfill'`; a second run adds nothing.

### M9.2 — Takeout file detection and parsers

**Spec.** A2: `watch-history.json`, `search-history.json`, `BrowserHistory.json` (also
`History.json`), plus "Le mie attività" → Search.

**Problem.** Takeout translates folder names, file names and the `title` text into the
account's language (an Italian account gets Italian names and titles such as
"Hai guardato …"). Nothing may depend on file names or on title wording.

**Change.** `shared/takeout.js`, pure, with `tests/takeout-parse.test.js` and synthetic
fixtures in `tests/fixtures/takeout/` (an English and an Italian variant of each kind, a
handful of records each, invented titles only):
- `detectTakeoutFile(text)` → `'yt-watch' | 'yt-search' | 'google-search' |
  'chrome-history' | 'html' | 'unknown'`, by content only: HTML text is `'html'`; an object
  with a `Browser History` array is `chrome-history`; an array of activity records
  (`header`, `time`, `titleUrl`) is `yt-watch` when most `titleUrl`s are
  `youtube.com/watch` links, `yt-search` when most are `youtube.com/results?search_query=`
  links, `google-search` when most are `google.<tld>/search?q=` links; anything else
  `unknown`.
- `parseYtWatch(records)` → events `{ kind: 'yt-watch', time, videoId, title, channel,
  channelUrl, music }`: `videoId` from `titleUrl`; `time` from the ISO `time`; channel from
  `subtitles[0]`; `music: true` when `header` is "YouTube Music"; title = `title` with a
  known leading verb removed ("Watched ", "Hai guardato "), otherwise kept whole. Skipped:
  records without `titleUrl` (removed videos) and ads (any `details[].name` containing
  "Google Ads").
- `parseYtSearch(records)` and `parseGoogleSearch(records)` → `{ kind: 'search', engine:
  'youtube' | 'google', query, time }`, the query read from the URL parameter
  (`search_query` or `q`), never from `title`. Google records that are not `/search?q=`
  links (visited results, other products) are skipped.
- `parseChromeHistory(json)` → `{ kind: 'page', time, url, title }` from `time_usec`
  (microseconds), skipping ignored URLs.
- Every event carries a `sourceKey` stable across exports:
  `<kind>|<time ms>|<videoId, or engine+query, or normalized url>`.

**Blast radius.** New module, fixtures and test. No `chrome.*`, no DOM.

**Done when.** `npm test` passes: every fixture detected correctly in both languages; ads
and removed videos skipped; Italian titles stripped of "Hai guardato "; queries with `+`
and `%20` decoded; `time_usec` converted to the right local day; a generated
50,000-record watch history parses in under 3 s.

### M9.3 — Import engine: deduplication, durations, phone videos made exact

**Spec.** A2 ("Per le sessioni del telefono già presenti…", "Fatta quando"); invariant 13.

**Change.** `background/takeout-import.js`: pure core `planTakeoutImport(events, existing,
{ trackingStartedAt, backfillOldest })` → `{ add, update, skipped }` with counts per
reason, and a writer.
- **Events before `trackingStartedAt`** (the past):
  - `yt-watch`: skipped when a session with the same `yt.videoId` starts within ±10 min (a
    backfilled visit); otherwise added with `source: 'takeout'`, `device: 'unknown'`,
    `timePrecision: 'exact'`, `category` "musica e podcast" candidates left to the
    classifier.
  - `search`: skipped when a session with the same `search.engine` and `search.query`
    starts within ±10 min; otherwise added with `durationSec: 0`.
  - `page`: added only when older than `backfillOldest` (newer days are covered by M9.1,
    which knows the device), with `device: 'unknown'`.
- **Events from `trackingStartedAt` on** (live recording exists): only `yt-watch` is used.
  A `yt_account` session for the same video and day is **updated** with the exact start
  (`start`, `end`, `day` if it changes, `timePrecision: 'exact'`; nothing else). A PC
  session for the same video and day: skipped. Otherwise added as `device: 'phone'`,
  `source: 'takeout'` (a video the 20-min sync missed, e.g. while the PC was off). Searches
  and pages from this period are skipped.
- **Durations** (added sessions only): events sorted by time within each device; a video
  lasts until the next event, capped at 20 min; a page until the next event, capped at
  5 min, 1 min for the last of a series; a search 0.
- **Ids**: `takeout-<hash of sourceKey>`, with a small pure string hash added to
  `shared/utils.js` and tested for stability.
- Writer: classifier, `applyPrivacy`, `bulkPut` in batches of 1,000, then the resumable
  summary recomputation; progress in `meta.takeoutImport`; driven by a `takeout-import`
  message from the dashboard, which receives progress messages.

**Blast radius.** New module and its test; the service worker's message handling.

**Done when.** `npm test` passes with `tests/takeout-import.test.js` covering every rule
above with fixed sessions, plus: planning the same events twice against the result of the
first gives zero `add` and zero `update`; an update changes only `start`, `end`, `day` and
`timePrecision`.

### M9.4 — "Importa dati passati" in Impostazioni, and the unknown device in every view

**Spec.** A2 (Impostazioni page, Takeout instructions); B5.

**Change.**
- In "Impostazioni", a section "Importa dati passati":
  - "Cronologia di Chrome di questo PC": the M9.1 state (period covered, number of visits)
    and a button "Importa di nuovo".
  - "Google Takeout": buttons "Scegli la cartella Takeout" (`<input type="file"
    webkitdirectory>`) and "Scegli i file" (`multiple`, `.json`). Every file is read and
    detected (M9.2); a table lists each file with its detected kind, number of records and
    date range, "non riconosciuto" for unknown files, and for HTML files the message
    "File in formato HTML: rifai l'esportazione scegliendo il formato JSON". A button
    "Importa" runs M9.3 with a progress bar; the result shows the counts added, updated and
    skipped and the period covered. Files over 300 MB are refused with a message in
    Italian.
  - Step-by-step instructions in Italian: takeout.google.com → "Deseleziona tutto" →
    "YouTube e YouTube Music" (only "cronologia", format JSON) → "Chrome" → "Le mie
    attività" (format JSON) → create the export → download and extract the zip → choose
    the extracted folder here. Plus how to check YouTube's auto-delete setting at
    myactivity.google.com.
- `device: 'unknown'` in every view: label "Sconosciuto"; the "Oggi" timeline gets a third
  lane "Sconosciuto" only on days that have such sessions; Explore's device filter gains
  "sconosciuto"; the journal writes "dispositivo sconosciuto".
- "Settimana / Mese" gets a period picker that reaches any past month with data.

**Blast radius.** `dashboard/*`, the journal's device wording, Explore's device filter.

**Done when.** Both gates pass and an e2e test uses `setInputFiles` on "Scegli i file" with
the synthetic Takeout fixtures, imports, asserts the counts shown equal what
`planTakeoutImport` gives for the same data, imports the same files again and asserts the
session count is unchanged, and opens "Settimana / Mese" on the fixtures' month.

### M9.5 — DECISION GATE: validate the import on the owner's real Takeout export

**Problem.** The parsers have only seen synthetic files; the real files' shape, language
and size are the risk. Only the owner can provide a real export, and it is personal data
(invariant 7).

**Change.**
1. If `tests/fixtures/private/takeout/` does not exist or holds no `.json` file (searched
   recursively): **stop** and ask the owner, in the report, to extract their Takeout zip
   into that folder (subfolders allowed), then answer. This is the owner's decision: the
   arbiter must escalate it, not answer it. Change nothing else while waiting.
2. When it exists: run detection and parsing on every JSON file in it; adapt
   `shared/takeout.js` to what the real files contain; add `tests/takeout-real.test.js`,
   which skips when the folder is absent and otherwise asserts: every file detected as a
   known kind or reported as ignored with a reason; at least one `yt-watch` event; every
   `videoId` 11 characters; every time a valid date not in the future; planning an import
   against an empty database twice yields identical ids. Add every structural difference
   found to "Differences from the spec" in the README, described by structure only.
3. In the report, give only counts (events per kind and per year, oldest and newest date,
   skipped per reason), never titles, channels, queries or URLs.

**Scope.** `shared/takeout.js`, `background/takeout-import.js`, the new test, README.
Nothing under `tests/fixtures/private/` is added to git.

**Done when.** Both gates pass with `tests/takeout-real.test.js` run (not skipped) on this
machine; `git ls-files tests/fixtures/private` prints nothing; `MANUAL-CHECKS.md`:
`## M9 — Dati passati` (open "Impostazioni" → "Importa dati passati"; check the period of
the Chrome backfill; choose the Takeout folder and import; open "Settimana / Mese" on a
month of a year ago; find in "Esplora" a video watched long ago).

## 13. PHASE M10 — Personal archive

**Why this phase exists:** the owner keeps one local archive of everything seen and read. The
diary holds what nothing else has: the seconds really watched and the phone app's videos.

### M10.1 — Hand the sessions to the local archive

**Spec.** None: a request of the owner, made after the spec. The owner approves the permission
`nativeMessaging`, which starts a program on this PC and reaches no network. Amend invariant 2 of
section 2 and its test to list it, and the permission list in `AGENT-RULES.md`. Invariant 1 stands.

**Change.**
- `manifest.json`: add `nativeMessaging`. Do not add a `key`: it would change the extension's id,
  and Chrome would open an empty database.
- `background/hub-push.js`, built like `background/retention.js` (an adapter given `chrome`, a
  `store` and `now`): an alarm every 60 minutes, and one run when Chrome starts. A run opens
  `chrome.runtime.connectNative('com.robertoreale.lifelog')` and sends pages of 500 sessions as
  `{ type: 'rows', id, rows }`, each only after the `{ type: 'ack', id }` of the page before, then
  disconnects. `id` is an integer from 0 (the page's number in the run); `rows` are the session
  records as the `sessions` store holds them, the same objects a backup's `tables.sessions` lists.
  The host refuses more than 5,000 rows in one message. It answers `{ type: 'ping' }` with
  `{ type: 'pong' }`, and anything it cannot accept with `{ type: 'error', error }` (with the `id`
  when the message had a valid one): an error ends the run like a disconnection.
- What a run sends: the sessions of the last 14 days, by the `day` index. The first run, and one
  every 7 days, sends all of them, because categories and corrections change old rows. The archive
  replaces a row it has by its id, so sending one twice is harmless.
- State in `meta.hubPush`: `{ lastOkAt, lastFullAt, error }`, `lastFullAt` set only after the last
  acknowledgement of a complete run. A missing host, a disconnection or 30 seconds without an answer
  ends the run, stores the error and leaves the rest to the next alarm. It never throws into the
  service worker, never deletes a session, and never delays the tracker.
- In "Impostazioni", one line: `Archivio personale: ultimo invio <data e ora>`, or
  `Archivio personale: non collegato`.

**Blast radius.** `manifest.json`, `background/hub-push.js`, `background/service-worker.js`, the
settings page, `tests/invariants.test.js`, `PLAN.md`, `AGENT-RULES.md`, `README.md`,
`MANUAL-CHECKS.md`.

**Done when.** `npm test` and `npx playwright test` pass, with unit tests on a fake port covering:
a first run that sends everything in pages; a later run that sends 14 days; no second page before
the acknowledgement of the first; a missing host, and an `error` reply, stored as an error; an interrupted full run that
leaves `lastFullAt` unchanged.

## 14. Progress ledger

Ticked only when the commit exists. `phasekit status` shows this next to the git log.

- [x] M0.1 Scaffold the extension, vendored libraries and unit gate
- [x] M0.2 Database module, service worker entry and Playwright harness
- [x] M1.1 URL normalization, days and search extraction
- [x] M1.2 Pure session logic
- [x] M1.3 Tab tracker and service-worker wiring
- [x] M1.4 Debug page and the three-page acceptance test
- [x] M2.1 Fake YouTube page and the content script's pure core
- [x] M2.2 Content script runtime: player, navigation, heartbeats
- [x] M2.3 YouTube sessions in the service worker
- [x] M3.1 Daily summary and the data-changed message
- [x] M3.2 Dashboard shell and the Oggi view
- [x] M3.3 YouTube view for today
- [x] M3.4 Settimana / Mese view, YouTube included
- [x] M3.5 Popup
- [x] M4.1 Classifier engine
- [x] M4.2 Default rules
- [x] M4.3 Reclassification of the past
- [x] M4.4 Categorie view
- [x] M5.1 Explore engine
- [x] M5.2 Esplora view and CSV/JSON export
- [x] M6.1 Synced Chrome visits (B3a)
- [x] M6.2 History page parser (B3b), on a synthetic fixture
- [x] M6.3 History sync (B3b) and deduplication
- [x] M6.4 Estimates in the dashboard and sync status
- [x] M6.5 DECISION GATE: validate the parser on the owner's real history page
- [x] M7.1 Journal generator
- [x] M7.2 Scheduling, Diario view, copy and export
- [x] M8.1 Blacklist, solo dominio list and the single write filter
- [x] M8.2 Pause, retention and deletion
- [x] M8.3 Backup, import and reminder
- [x] M9.1 Backfill of this PC's Chrome history
- [x] M9.2 Takeout file detection and parsers
- [x] M9.3 Import engine: deduplication, durations, phone videos made exact
- [x] M9.4 Importa dati passati in Impostazioni, and the unknown device in every view
- [x] M9.5 DECISION GATE: validate the import on the owner's real Takeout export
- [x] M10.1 Hand the sessions to the local archive
