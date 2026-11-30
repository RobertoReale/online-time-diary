// The tab tracker records the active tab of the focused window (spec B1). Acceptance test
// of milestone M1: three routed pages, switching tab between them, give exactly three
// sessions with the right durations (±2 s); a Google results page carries its search.

import { test, expect, routeFixtures } from './harness.js';

const SITES = [
  { url: 'https://site-a.test/', file: 'site-a.html', domain: 'site-a.test', title: 'Sito A', seconds: 6 },
  { url: 'https://site-b.test/', file: 'site-b.html', domain: 'site-b.test', title: 'Sito B', seconds: 8 },
  { url: 'https://site-c.test/', file: 'site-c.html', domain: 'site-c.test', title: 'Sito C', seconds: 10 },
];

const TOLERANCE_SEC = 2;

test('three pages and two tab switches give three sessions of 6, 8 and 10 s', async ({
  context,
  serviceWorker,
}) => {
  await routeFixtures(context, Object.fromEntries(SITES.map((site) => [site.url, site.file])));

  const pages = [];
  for (const site of SITES) {
    const page = await context.newPage();
    await page.goto(site.url);
    pages.push(page);
  }
  // Start from an empty database once all three tabs are loaded: flush() restarts the
  // current activity now, so the time C has been in front so far is under the 3 s minimum
  // when the first switch closes it, and clearAll() drops what loading recorded.
  await serviceWorker.evaluate(async () => {
    await self.diarioDebug.flush();
    await self.diarioDebug.clearAll();
  });
  // On a busy PC a Playwright step can start seconds late, and then a tab really stays in
  // front longer than the wait asked for. So the expected durations are the times between
  // the switches as Chrome reported them to the worker, on the worker's clock.
  await serviceWorker.evaluate(() => {
    self.__switches = [];
    chrome.tabs.onActivated.addListener(({ tabId }) => {
      if (self.__switches.at(-1)?.tabId !== tabId) self.__switches.push({ tabId, at: Date.now() });
    });
  });

  for (const [i, site] of SITES.entries()) {
    // bringToFront() fires tabs.onActivated in headless Chromium.
    await pages[i].bringToFront();
    await pages[i].waitForTimeout(site.seconds * 1000);
  }
  const flushedAt = await serviceWorker.evaluate(async () => {
    const at = Date.now();
    await self.diarioDebug.flush();
    return at;
  });
  const switches = await serviceWorker.evaluate(() => self.__switches);
  expect(switches).toHaveLength(SITES.length);
  const inFrontSec = switches.map(({ at }, i) => ((switches[i + 1]?.at ?? flushedAt) - at) / 1000);

  const sessions = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
  expect(sessions.map((s) => s.domain)).toEqual(SITES.map((site) => site.domain));
  for (const [i, site] of SITES.entries()) {
    expect(sessions[i]).toMatchObject({
      device: 'pc',
      source: 'tab',
      mode: 'foreground',
      url: site.url,
      title: site.title,
      search: null,
    });
    const { durationSec } = sessions[i];
    expect(
      Math.abs(durationSec - inFrontSec[i]),
      `${site.domain}: ${durationSec} s, in front ${inFrontSec[i]} s (planned ${site.seconds} s) ± ${TOLERANCE_SEC}`,
    ).toBeLessThanOrEqual(TOLERANCE_SEC);
  }
});

test('a Google results page gives a session with its search', async ({ context, serviceWorker }) => {
  const url = 'https://www.google.com/search?q=indexeddb';
  await routeFixtures(context, { [url]: 'google-search.html' });

  const page = await context.newPage();
  await page.goto(url);
  await page.waitForTimeout(4_000);
  await serviceWorker.evaluate(() => self.diarioDebug.flush());

  const sessions = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
  expect(sessions).toHaveLength(1);
  expect(sessions[0]).toMatchObject({
    domain: 'google.com',
    url,
    title: 'indexeddb - Cerca con Google',
    search: { engine: 'google', query: 'indexeddb' },
  });
});
