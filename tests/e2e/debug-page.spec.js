// The debug page (dashboard/debug.html) lists the raw sessions newest first, and its
// "Salva ora" button writes the current activity through the service worker.

import { test, expect, routeFixtures } from './harness.js';

function seedSession(id, start, durationSec, fields) {
  return {
    id,
    start,
    end: start + durationSec * 1000,
    durationSec,
    day: '2026-11-29',
    device: 'pc',
    source: 'tab',
    url: `https://${fields.domain}/`,
    mode: 'foreground',
    timePrecision: 'exact',
    estimated: false,
    category: 'non classificato',
    categorySource: 'default',
    yt: null,
    search: null,
    updatedAt: start + durationSec * 1000,
    ...fields,
  };
}

test('lists the stored sessions newest first, with their raw fields', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  const older = new Date(2026, 10, 29, 9, 5, 3).getTime();
  const newer = new Date(2026, 10, 29, 21, 30, 0).getTime();
  await serviceWorker.evaluate(
    (sessions) => self.diarioDebug.seed(sessions),
    [
      seedSession('older', older, 45, { domain: 'site-a.test', title: 'Sito A' }),
      seedSession('newer', newer, 3725, {
        domain: 'site-b.test',
        title: 'Sito B',
        mode: 'background_audio',
      }),
    ],
  );

  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/dashboard/debug.html`);
  const rows = page.locator('#sessions tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).locator('td')).toHaveText([
    '2026-11-29 21:30:00',
    '2026-11-29 22:32:05',
    '1 h 02 min 05 s',
    'pc',
    'tab',
    'site-b.test',
    'Sito B',
    'background_audio',
  ]);
  await expect(rows.nth(1).locator('td')).toHaveText([
    '2026-11-29 09:05:03',
    '2026-11-29 09:05:48',
    '45 s',
    'pc',
    'tab',
    'site-a.test',
    'Sito A',
    'foreground',
  ]);
  await expect(page.locator('#status')).toContainText('2 sessioni');

  // "Aggiorna" shows what was stored after the page opened.
  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());
  await page.getByRole('button', { name: 'Aggiorna' }).click();
  await expect(rows).toHaveText(['Nessuna sessione salvata.']);
});

test('"Salva ora" writes the current activity and shows it', async ({ context, extensionId }) => {
  await routeFixtures(context, { 'https://site-a.test/': 'site-a.html' });

  const debugPage = await context.newPage();
  await debugPage.goto(`chrome-extension://${extensionId}/dashboard/debug.html`);
  await expect(debugPage.locator('#sessions tr')).toHaveText(['Nessuna sessione salvata.']);

  // The site opens in a new tab, which becomes the active one: the debug page stays
  // behind it, as when the owner checks the list from another tab.
  const site = await context.newPage();
  await site.goto('https://site-a.test/');
  await site.waitForTimeout(4_000);

  await debugPage.getByRole('button', { name: 'Salva ora' }).click();
  await expect(debugPage.locator('#status')).toContainText('1 sessione scritta');
  const rows = debugPage.locator('#sessions tr');
  await expect(rows).toHaveCount(1);
  await expect(rows.first().locator('td').nth(5)).toHaveText('site-a.test');
});
