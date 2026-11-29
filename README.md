# Diario Attività

A Chrome extension (Manifest V3) that records, **locally**, how time online is spent on
the PC and the phone, with YouTube in detail. It shows the data in a dashboard and writes a
daily journal that an LLM can read. Nothing leaves the browser: there is no server, no
account and no build step. The full specification, in Italian, is
[`docs/spec-it.md`](docs/spec-it.md); the implementation plan is [`PLAN.md`](PLAN.md).

Status: scaffold only. The manifest points at `background/service-worker.js`, which does
not exist yet, so the extension cannot be loaded until task M0.2.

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
The end-to-end tests never reach the internet: every page is served from the repository
through request routing, and any other request is aborted. Today they check that the
vendored libraries load in Chromium unbuilt; tests with the unpacked extension loaded
arrive with task M0.2.

## File layout

```
manifest.json          extension manifest (Manifest V3)
playwright.config.js   end-to-end test configuration (test tooling only)
lib/
  dexie.mjs            Dexie.js, IndexedDB wrapper (vendored)
  chart.umd.js         Chart.js, charts (vendored)
tests/
  invariants.test.js   guards for the invariants of PLAN.md section 2
  e2e/
    vendored-libs.spec.js  lib/ files load in Chromium at the pinned versions
docs/spec-it.md        specification (Italian)
PLAN.md                implementation plan and progress ledger
MANUAL-CHECKS.md       manual checks for the owner (Italian)
```

Later tasks add `background/` (service worker and pure logic), `content/` (the YouTube
content script), `dashboard/`, `popup/` and `shared/`, following the spec's
"Struttura delle cartelle".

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
