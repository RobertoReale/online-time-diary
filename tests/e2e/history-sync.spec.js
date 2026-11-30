// The synced-history read (spec B3a) against Chromium's real chrome.history. A test
// profile has no synced phone, so every visit is local: the read must see `isLocal` (or
// it would switch itself off), write no phone session, and store the read time. The
// selection, estimates and ids are covered in node by tests/history-sync.test.js.

import { test, expect, routeFixtures } from './harness.js';

test('the history sync has its 15-minute alarm and keeps local visits out', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await routeFixtures(context, { 'https://site-a.test/': 'site-a.html' });
  const page = await context.newPage();
  await page.goto('https://site-a.test/');

  const alarm = await serviceWorker.evaluate(() => chrome.alarms.get('history-sync'));
  expect(alarm?.periodInMinutes).toBe(15);

  // The page's visit is in the history, and Chromium says it was made here.
  await expect
    .poll(() =>
      serviceWorker.evaluate(async () => {
        const visits = await chrome.history.getVisits({ url: 'https://site-a.test/' });
        return visits.map((visit) => visit.isLocal);
      }),
    )
    .toEqual([true]);

  const before = await serviceWorker.evaluate(() => Date.now());
  const result = await serviceWorker.evaluate(() => self.diarioDebug.historySync());
  expect(result).toEqual({ status: 'ok', written: 0 });

  const sessions = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
  expect(sessions.filter((s) => s.source === 'chrome_sync')).toEqual([]);

  const extensionPage = await context.newPage();
  await extensionPage.goto(`chrome-extension://${extensionId}/manifest.json`);
  const meta = await extensionPage.evaluate(async () => {
    const { getMeta } = await import(new URL('/background/db.js', location.href).href);
    return { last: await getMeta('lastHistorySync'), unsupported: await getMeta('historySyncUnsupported') };
  });
  expect(meta.last).toBeGreaterThanOrEqual(before);
  expect(meta.unsupported).toBeUndefined();
});
