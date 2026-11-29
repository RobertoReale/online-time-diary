// After a write the service worker stores the day's summary in `summaries` and tells the
// open extension pages with `{ type: 'data-changed', day }`, at most once every 5 s
// (spec, "Riepilogo giornaliero" and B5 "Aggiornamento automatico").

import { test, expect } from './harness.js';
import { computeDaySummary } from '../../background/summary.js';

const DAY = '2026-11-29';

function at(hours, minutes) {
  return new Date(2026, 10, 29, hours, minutes).getTime();
}

/** A session record of DAY shaped as in the spec's "Record di una sessione". */
function session(id, start, end, fields = {}) {
  return {
    id,
    start,
    end,
    durationSec: Math.round((end - start) / 1000),
    day: DAY,
    device: 'pc',
    source: 'tab',
    url: `https://${id}.test/`,
    domain: `${id}.test`,
    title: `Pagina ${id}`,
    mode: 'foreground',
    timePrecision: 'exact',
    estimated: false,
    category: 'studio',
    categorySource: 'default',
    yt: null,
    updatedAt: end,
    ...fields,
  };
}

const PAGE = session('site-a', at(10, 50), at(11, 10));
const BACKGROUND_VIDEO = session('video', at(11, 0), at(11, 30), {
  source: 'youtube',
  url: 'https://www.youtube.com/watch?v=abc123',
  domain: 'youtube.com',
  title: 'Un video',
  mode: 'background_audio',
  category: 'intrattenimento',
  yt: {
    videoId: 'abc123',
    channel: 'Un canale',
    channelUrl: '/@uncanale',
    isShort: false,
    videoDurationSec: 1800,
    watchedSec: 1795,
    maxPositionSec: 1795,
  },
});
const LATER = session('site-b', at(15, 0), at(15, 10));

test('a write stores the summary of its day and sends data-changed, at most once every 5 s', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  // An extension page listening, as the dashboard will.
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/dashboard/debug.html`);
  await page.evaluate(() => {
    window.__messages = [];
    chrome.runtime.onMessage.addListener((message) => {
      if (message?.type === 'data-changed') window.__messages.push(message);
    });
  });
  const messages = () => page.evaluate(() => window.__messages);

  await serviceWorker.evaluate((sessions) => self.diarioDebug.seed(sessions), [PAGE, BACKGROUND_VIDEO]);
  await expect.poll(messages, { timeout: 3000 }).toEqual([{ type: 'data-changed', day: DAY }]);

  const stored = await serviceWorker.evaluate((day) => self.diarioDebug.summary(day), DAY);
  expect(stored).toEqual(computeDaySummary(DAY, [PAGE, BACKGROUND_VIDEO]));
  // 10:50-11:10 the page, then the background video alone until 11:30: the overlap once.
  expect(stored.byHour[10]).toBe(600);
  expect(stored.byHour[11]).toBe(1800);
  expect(stored.totalSec).toBe(2400);
  expect(stored.youtube).toEqual({
    watchedSec: 1795,
    videos: 1,
    shorts: 0,
    backgroundSec: 1800,
    topChannels: [{ channel: 'Un canale', sec: 1795 }],
  });

  // A second write right away updates the summary, but the message waits out the 5 s.
  await serviceWorker.evaluate((sessions) => self.diarioDebug.seed(sessions), [LATER]);
  const updated = await serviceWorker.evaluate((day) => self.diarioDebug.summary(day), DAY);
  expect(updated.totalSec).toBe(3000);
  expect(updated.lastActivity).toBe('15:10');
  await page.waitForTimeout(1000);
  expect(await messages()).toHaveLength(1);
});
