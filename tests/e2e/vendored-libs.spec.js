// The extension has no build step (PLAN.md invariant 3): the vendored files in
// lib/ must load in Chromium as they are, at the versions package.json pins.
// Pages are served from the repository through page.route; every other
// request is aborted, so the test never reaches the internet (invariant 6).

import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ORIGIN = 'https://diario.test';
const { devDependencies } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

const PAGE = `<!doctype html>
<html><head><meta charset="utf-8">
<script src="/lib/chart.umd.js"></script>
<script type="module">
  import Dexie from '/lib/dexie.mjs';
  window.dexieModule = { Dexie, semVer: Dexie.semVer };
</script>
</head><body></body></html>`;

const FILES = {
  '/index.html': { body: PAGE, contentType: 'text/html' },
  '/lib/dexie.mjs': { path: 'lib/dexie.mjs', contentType: 'text/javascript' },
  '/lib/chart.umd.js': { path: 'lib/chart.umd.js', contentType: 'text/javascript' },
};

test.beforeEach(async ({ page }) => {
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const file = url.origin === ORIGIN ? FILES[url.pathname] : undefined;
    if (!file) return route.abort();
    const body = file.body ?? readFileSync(join(ROOT, file.path));
    return route.fulfill({ status: 200, contentType: file.contentType, body });
  });
});

test('vendored Dexie and Chart.js load unbuilt at the versions package.json pins', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${ORIGIN}/index.html`);
  await page.waitForFunction(() => window.dexieModule !== undefined);

  const loaded = await page.evaluate(async () => {
    const db = new window.dexieModule.Dexie('vendored-libs-check');
    db.version(1).stores({ items: 'id' });
    await db.items.put({ id: 1, ok: true });
    const item = await db.items.get(1);
    await db.delete();
    return {
      dexie: window.dexieModule.semVer,
      dexieRoundTrip: item?.ok === true,
      chart: window.Chart?.version,
    };
  });

  expect(loaded).toEqual({
    dexie: devDependencies.dexie,
    dexieRoundTrip: true,
    chart: devDependencies['chart.js'],
  });
  expect(errors).toEqual([]);
});
