// The backfill of this PC's Chrome history (PLAN.md task M9.1) against Chromium's real
// chrome.history. The planning (transitions, devices, estimates, YouTube fields) is
// covered in node by tests/backfill.test.js; here the visits come from the real history
// and the sessions reach the real database.

import { test, expect } from './harness.js';

const PAGES = ['https://site-a.test/backfill-one', 'https://site-b.test/backfill-two'];

test('the backfill imports the visits made before trackingStartedAt, and a second run adds nothing', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  // The install set when live recording began and ran the backfill once, on an empty history.
  const extensionPage = await context.newPage();
  await extensionPage.goto(`chrome-extension://${extensionId}/manifest.json`);
  const readMeta = () =>
    extensionPage.evaluate(async () => {
      const { getMeta } = await import(new URL('/background/db.js', location.href).href);
      return { trackingStartedAt: await getMeta('trackingStartedAt'), backfill: await getMeta('backfill') };
    });
  await expect.poll(async () => (await readMeta()).backfill?.state).toBe('done');
  const installed = await readMeta();
  expect(typeof installed.trackingStartedAt).toBe('number');
  expect(installed.backfill).toEqual({ state: 'done', done: 0, total: 0, oldest: null, newest: null });
  await extensionPage.close();

  // A run on demand waits for any run still going: runs queue.
  const first = await serviceWorker.evaluate(() => self.diarioDebug.runBackfill());
  expect(first.state).toBe('done');
  expect(first.added).toBe(0);

  const before = await serviceWorker.evaluate(async (urls) => {
    for (const url of urls) await chrome.history.addUrl({ url });
    return Date.now();
  }, PAGES);
  // The visits are in the history, made on this PC.
  await expect
    .poll(() =>
      serviceWorker.evaluate(async (urls) => {
        const found = await Promise.all(urls.map((url) => chrome.history.getVisits({ url })));
        return found.map((visits) => visits.map((visit) => visit.isLocal));
      }, PAGES),
    )
    .toEqual([[true], [true]]);

  // Live recording "began" one hour from now, so both visits are past data.
  await serviceWorker.evaluate((at) => self.diarioDebug.setTrackingStartedAt(at), before + 60 * 60 * 1000);
  const result = await serviceWorker.evaluate(() => self.diarioDebug.runBackfill());
  expect(result).toMatchObject({ state: 'done', done: 2, total: 2, added: 2 });

  const sessions = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
  const imported = sessions.filter((session) => session.source === 'backfill');
  expect(imported).toHaveLength(2);
  expect(sessions).toHaveLength(2);
  expect(imported.map((session) => session.url).sort()).toEqual(PAGES);
  for (const session of imported) {
    expect(session.id).toMatch(/^hist-\d+$/);
    expect(session).toMatchObject({ device: 'pc', timePrecision: 'exact', estimated: true });
    // visitTime has a fraction of a millisecond and the backfill rounds it to the nearest
    // one, so a visit in the second half of the millisecond `before` was read in starts at
    // before + 1 (seen: start 1 ms after `before` under a full run).
    expect(session.start).toBeLessThanOrEqual(before + 1);
  }
  expect(result.oldest).toBe(Math.min(...imported.map((session) => session.start)));
  expect(result.newest).toBe(Math.max(...imported.map((session) => session.start)));

  const again = await serviceWorker.evaluate(() => self.diarioDebug.runBackfill());
  expect(again).toMatchObject({ state: 'done', added: 0 });
  const after = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
  expect(after).toEqual(sessions);
});

test('in a batch with both new and stored ids, the backfill writes the new session and leaves the stored one as it is', async ({
  serviceWorker,
}) => {
  await serviceWorker.evaluate(() => self.diarioDebug.runBackfill());
  const before = await serviceWorker.evaluate(async (urls) => {
    for (const url of urls) await chrome.history.addUrl({ url });
    return Date.now();
  }, PAGES);
  await expect
    .poll(() =>
      serviceWorker.evaluate(async (urls) => {
        const found = await Promise.all(urls.map((url) => chrome.history.getVisits({ url })));
        return found.map((visits) => visits.length);
      }, PAGES),
    )
    .toEqual([1, 1]);
  const [visitId] = await serviceWorker.evaluate(
    async (url) => (await chrome.history.getVisits({ url })).map((visit) => visit.visitId),
    PAGES[0],
  );

  // Recorded data that holds the id the first visit would get, on another day and with
  // its own category: the backfill must not replace it (PLAN.md invariant 13).
  const yesterday = before - 24 * 60 * 60 * 1000;
  const day = await serviceWorker.evaluate((ms) => {
    const date = new Date(ms);
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }, yesterday);
  const stored = {
    id: `hist-${visitId}`,
    start: yesterday,
    end: yesterday + 120_000,
    durationSec: 120,
    day,
    device: 'pc',
    source: 'tab',
    url: 'https://site-c.test/recorded',
    domain: 'site-c.test',
    title: 'Già registrata',
    mode: 'foreground',
    timePrecision: 'exact',
    estimated: false,
    category: 'studio',
    categorySource: 'manual',
    yt: null,
    search: null,
    updatedAt: yesterday,
  };
  await serviceWorker.evaluate((session) => self.diarioDebug.seed([session]), stored);
  const summaryBefore = await serviceWorker.evaluate((d) => self.diarioDebug.summary(d), day);

  await serviceWorker.evaluate((at) => self.diarioDebug.setTrackingStartedAt(at), before + 60 * 60 * 1000);
  const result = await serviceWorker.evaluate(() => self.diarioDebug.runBackfill());
  expect(result).toMatchObject({ state: 'done', done: 2, total: 2, added: 1 });

  const sessions = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
  expect(sessions).toHaveLength(2);
  expect(sessions.find((session) => session.id === stored.id)).toEqual(stored);
  const imported = sessions.filter((session) => session.source === 'backfill');
  expect(imported.map((session) => session.url)).toEqual([PAGES[1]]);
  expect(await serviceWorker.evaluate((d) => self.diarioDebug.summary(d), day)).toEqual(summaryBefore);
});
