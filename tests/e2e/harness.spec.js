// The harness keeps every test off the internet (PLAN.md invariant 6): without
// routeFixtures() each request is aborted, and with it only the mapped URLs are served,
// from tests/fixtures/. The extension's own files still load.
//
// Only .test hosts are used, which never resolve: a request the harness failed to stop
// shows up as net::ERR_NAME_NOT_RESOLVED instead of the net::ERR_FAILED of an abort.

import { test, expect, routeFixtures } from './harness.js';

test('requests are aborted unless routeFixtures maps them to a fixture file', async ({
  context,
  extensionId,
}) => {
  // A page whose navigation was aborted commits its error page late, and that commit
  // interrupts the next navigation of the same page: each navigation gets its own page.
  const blocked = await context.newPage();
  await expect(blocked.goto('https://fixture.test/page')).rejects.toThrow(/net::ERR_FAILED/);

  await routeFixtures(context, { 'https://fixture.test/page': 'harness-page.html' });

  const page = await context.newPage();
  const response = await page.goto('https://fixture.test/page');
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toBe('text/html; charset=utf-8');
  await expect(page).toHaveTitle('Pagina del banco di prova');
  await expect(page.locator('#contenuto')).toHaveText('Pagina servita da tests/fixtures/.');

  const failures = [];
  page.on('requestfailed', (request) => failures.push(`${request.url()} ${request.failure()?.errorText}`));
  const fetched = await page.evaluate((urls) =>
    Promise.all(urls.map((url) => fetch(url, { mode: 'no-cors' }).then(() => 'loaded', () => 'failed'))),
    ['https://fixture.test/other', 'https://elsewhere.test/'],
  );
  expect(fetched).toEqual(['failed', 'failed']);
  expect(failures.sort()).toEqual([
    'https://elsewhere.test/ net::ERR_FAILED',
    'https://fixture.test/other net::ERR_FAILED',
  ]);

  const extensionPage = await context.newPage();
  await extensionPage.goto(`chrome-extension://${extensionId}/manifest.json`);
  expect(await extensionPage.evaluate(() => fetch('/background/db.js').then((r) => r.status))).toBe(200);
});
