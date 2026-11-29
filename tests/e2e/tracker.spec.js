// The tab tracker records the active tab of the focused window (spec B1): one routed page
// open for 5 s and a flush give exactly one session for it, with the right duration.

import { test, expect, routeFixtures } from './harness.js';

test('one page open for 5 s gives one session of about 5 s after flush()', async ({
  context,
  serviceWorker,
}) => {
  await routeFixtures(context, { 'https://site-a.test/': 'site-a.html' });

  const page = await context.newPage();
  await page.goto('https://site-a.test/');
  await page.waitForTimeout(5_000);
  const written = await serviceWorker.evaluate(() => self.diarioDebug.flush());
  expect(written.map((session) => session.domain)).toEqual(['site-a.test']);

  const sessions = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
  // The start-up about:blank tab is an ignored page: nothing else is recorded.
  expect(sessions).toHaveLength(1);
  const [session] = sessions.filter((s) => s.domain === 'site-a.test');
  expect(session).toMatchObject({
    device: 'pc',
    source: 'tab',
    mode: 'foreground',
    url: 'https://site-a.test/',
    title: 'Sito A',
  });
  expect(session.durationSec).toBeGreaterThanOrEqual(3);
  expect(session.durationSec).toBeLessThanOrEqual(7);
});
