# Diario Attività

A Chrome extension (Manifest V3) that records, **locally**, how time online is spent on
the PC and the phone, with YouTube in detail. It shows the data in a dashboard and writes a
daily journal that an LLM can read. Nothing leaves the browser: there is no server, no
account and no build step. The full specification, in Italian, is
[`docs/spec-it.md`](docs/spec-it.md); the implementation plan is [`PLAN.md`](PLAN.md).

Status: PC tracking, no dashboard yet. The service worker records the time spent on the
active tab of the focused Chrome window (see "Tab tracker" below) as sessions in the local
database; the way to see them so far is the debug page (see "Debug page" below).
On YouTube video pages, `content/youtube.js` follows the player and sends `yt-heartbeat`
messages to the service worker (see "YouTube content script" below); the service worker does
not record them yet (task M2.3).
The popup the manifest names (`popup/popup.html`) arrives with a later task.

## Install in developer mode

1. Open `chrome://extensions` in Chrome (or another Chromium-based browser).
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the `diario-attivita` folder (the repository root).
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
in `self.diarioDebug` (`allSessions()`, `seed(sessions)`, `clearAll()`, `flush()`,
`setIdleOverride(state)`).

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
  tracker.js           tab tracker: Chrome events and alarm → current activity → session records
content/
  youtube.js           YouTube content script: video id, metadata, mode, watch counter, heartbeats
dashboard/
  debug.html, debug.js debug page: the raw session list, "Salva ora", "Aggiorna"
shared/
  utils.js             pure helpers: URL normalization, local days, ignored pages, searches, YouTube page kinds
lib/
  dexie.mjs            Dexie.js, IndexedDB wrapper (vendored)
  chart.umd.js         Chart.js, charts (vendored)
tests/
  invariants.test.js   guards for the invariants of PLAN.md section 2
  utils.test.js        unit tests for shared/utils.js
  sessions.test.js     unit tests for background/sessions.js
  tracker.test.js      unit tests for background/tracker.js, on a fake chrome.*
  youtube-content.test.js  unit tests for content/youtube.js: pure core, heartbeats, start-up
  helpers/
    fake-chrome.js     in-memory stand-in for the chrome.* APIs the tracker uses
    load-content-script.js  runs content/youtube.js in a vm context for node --test
  e2e/
    harness.js             Playwright fixtures with the extension loaded, routeFixtures()
    smoke.spec.js          the service worker starts silently; database name, version, tables
    db.spec.js             db.js helpers and diarioDebug share one database
    harness.spec.js        requests are aborted unless routed to a fixture
    tracker.spec.js        three pages and tab switches give three sessions (±2 s); a Google search
    debug-page.spec.js     the debug page lists sessions newest first; "Salva ora", "Aggiorna"
    vendored-libs.spec.js  lib/ files load in Chromium at the pinned versions
    youtube.spec.js        the fake watch page, played 5 s, sends heartbeats of its video
  fixtures/            pages served to the end-to-end tests; youtube-watch.html is a fake
                       watch page with a generated 120 s silent video and a window.__fixture hook
docs/spec-it.md        specification (Italian)
PLAN.md                implementation plan and progress ledger
MANUAL-CHECKS.md       manual checks for the owner (Italian)
```

Later tasks add the rest of `background/` (sync modules, classifier, journal), the rest of `dashboard/`, `popup/` and the rest of `shared/`, following the spec's
"Struttura delle cartelle".

## Tab tracker

`background/tracker.js` implements spec B1 around the pure logic of `sessions.js`. On every
tab, window, idle and start-up event, and on the `checkpoint` alarm (every 30 s), it asks
Chrome what the user is doing and updates the one current activity:

- the active tab of the focused window, while the user is not idle (`idle` and `locked`
  close the activity; idle detection is 60 s);
- with Chrome in the background, an audible, unmuted tab that is not on YouTube, recorded
  with `mode: 'background_audio'`;
- nothing on ignored pages (`chrome://`, `chrome-extension://`, `about:`, the new-tab page,
  `file://`) and on YouTube `/watch` and `/shorts` pages, whose sessions only the content
  script creates (PLAN.md invariant 11). Other YouTube pages are titled "YouTube · home" and
  "YouTube · ricerca: <testo>".

The current activity is kept in `chrome.storage.session`; the `checkpoint` alarm writes its
record so far under the same id. An activity last seen more than 90 s earlier (the PC slept,
Chrome was closed) is closed at its last-seen time. While `meta.paused` is set (`{ until }`,
`until` null meaning indefinitely) nothing is recorded and the icon shows the badge "II";
the tracker reads it on every event and alarm, so a pause or its end takes effect within
30 s, and an expired pause is removed. `self.diarioDebug.flush()` closes and writes the
current activity, then opens a new one for the same tab.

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
  videoDurationSec, currentTime, playing, mode, watchedDeltaSec }
```

every 15 s while the video plays and at once on opening a video, play, pause, end, and a
change of mode (`foreground` / `background_audio`). `watchedDeltaSec` is the time watched
since the previous heartbeat, so a lost message loses at most 15 s; on a video change the
previous video gets a last heartbeat with `playing: false` and its unsent time. While an ad
shows, `currentTime` and `videoDurationSec` are null, since the element's are the ad's.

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

- **The current activity is also copied to `chrome.storage.local`.** The spec keeps it in
  `chrome.storage.session` only, but Chrome empties that area when the browser closes and
  when the extension is reloaded or updated. Without a copy, an activity open when Chrome
  closed would keep its last checkpoint record as it was, never split at midnight. With the
  copy, `runtime.onStartup` and `onInstalled` find it and close it at its last-seen time
  (spec, "Come nasce una sessione", point 4). The session area stays the one the tracker
  reads while Chrome runs.
