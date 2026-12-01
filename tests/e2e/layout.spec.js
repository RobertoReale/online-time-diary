// Long titles never make a card, or the page, wider than the window: the rankings of
// "Oggi" and the queues of "Categorie" cut them with an ellipsis instead.

import { test, expect } from './harness.js';
import { localDay } from '../../shared/utils.js';

const LONG = 'Un titolo molto lungo che non finisce mai '.repeat(12).trim();

test('long titles stay inside their cards in "Oggi" and "Categorie"', async ({ context, serviceWorker, extensionId }) => {
  const now = new Date();
  const at = (h, m) => new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m).getTime();
  const day = localDay(at(0, 0));
  const base = (id, start, end, fields) => ({
    id,
    start,
    end,
    durationSec: Math.round((end - start) / 1000),
    day,
    device: 'pc',
    source: 'tab',
    mode: 'foreground',
    timePrecision: 'exact',
    estimated: false,
    yt: null,
    updatedAt: end,
    ...fields,
  });
  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());
  await serviceWorker.evaluate(
    (records) => self.diarioDebug.seed(records),
    [
      base('long-video', at(0, 10), at(0, 40), {
        source: 'youtube',
        url: 'https://www.youtube.com/watch?v=longtitle01',
        domain: 'youtube.com',
        title: LONG,
        category: 'intrattenimento',
        categorySource: 'rule',
        yt: { videoId: 'longtitle01', channel: `Canale ${LONG}`, isShort: false, videoDurationSec: 1800, watchedSec: 1700 },
      }),
      base('long-page', at(1, 0), at(1, 20), {
        url: 'https://long-title.test/',
        domain: 'long-title.test',
        title: LONG,
        category: 'non classificato',
        categorySource: 'default',
      }),
    ],
  );

  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 900 });
  const pageWidth = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#oggi`);
  await expect(page.locator('#top-videos li .name')).toContainText(LONG);
  expect(await pageWidth()).toBeLessThanOrEqual(0);
  const card = await page.locator('#top-videos').evaluate((list) => {
    const box = list.closest('.card').getBoundingClientRect();
    return [...list.querySelectorAll('li')].every((li) => li.getBoundingClientRect().right <= box.right + 0.5);
  });
  expect(card).toBe(true);

  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#categorie`);
  await expect(page.locator('#unclassified-queue .queue-item')).toHaveCount(1);
  await expect(page.locator('#channel-queue .queue-item')).toHaveCount(1);
  expect(await pageWidth()).toBeLessThanOrEqual(0);
});
