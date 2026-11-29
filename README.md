# Diario Attività

A Chrome extension (Manifest V3) that records, **locally**, how time online is spent on
the PC and the phone, with YouTube in detail. It shows the data in a dashboard and writes a
daily journal that an LLM can read. Nothing leaves the browser: there is no server, no
account and no build step. The full specification, in Italian, is
[`docs/spec-it.md`](docs/spec-it.md); the implementation plan is [`PLAN.md`](PLAN.md).

Status: skeleton. The extension loads and its service worker opens the local database,
but it records nothing yet. `content/youtube.js` is intentionally empty until task M2.1:
Chrome refuses to load an extension whose manifest lists a missing content script file.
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
in `self.diarioDebug` (`allSessions()`, `seed(sessions)`, `clearAll()`, `flush()`).

## File layout

```
manifest.json          extension manifest (Manifest V3)
playwright.config.js   end-to-end test configuration (test tooling only)
background/
  service-worker.js    service worker entry: opens the database, defines self.diarioDebug
  db.js                Dexie schema (version 1, frozen) and access helpers
  sessions.js          pure "current activity" logic: open, checkpoint, close (midnight split), wake-up
content/
  youtube.js           YouTube content script (empty until task M2.1)
shared/
  utils.js             pure helpers: URL normalization, local days, ignored pages, searches, YouTube page kinds
lib/
  dexie.mjs            Dexie.js, IndexedDB wrapper (vendored)
  chart.umd.js         Chart.js, charts (vendored)
tests/
  invariants.test.js   guards for the invariants of PLAN.md section 2
  utils.test.js        unit tests for shared/utils.js
  sessions.test.js     unit tests for background/sessions.js
  e2e/
    harness.js             Playwright fixtures with the extension loaded, routeFixtures()
    smoke.spec.js          the service worker starts silently; database name, version, tables
    db.spec.js             db.js helpers and diarioDebug share one database
    harness.spec.js        requests are aborted unless routed to a fixture
    vendored-libs.spec.js  lib/ files load in Chromium at the pinned versions
  fixtures/            pages served to the end-to-end tests
docs/spec-it.md        specification (Italian)
PLAN.md                implementation plan and progress ledger
MANUAL-CHECKS.md       manual checks for the owner (Italian)
```

Later tasks add the rest of `background/` (tracker and pure logic), the content script's
code, `dashboard/`, `popup/` and the rest of `shared/`, following the spec's "Struttura delle
cartelle".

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
