// The extension popup (spec B5, "Popup"): today's three numbers, pause buttons
// ("1 ora", "Fino a domani", "Riprendi"), the "II" badge, and "Apri dashboard".

import { test, expect } from './harness.js';
import { computeDaySummary } from '../../background/summary.js';
import { localDay, nextLocalMidnight } from '../../shared/utils.js';
import { categoryColor } from '../../shared/categories.js';
import { pauseStatusText } from '../../popup/popup-model.js';

/** Wait for the new day if the test starts within 60 s of midnight. */
async function awayFromMidnight() {
  const now = new Date();
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  const left = midnight - now.getTime();
  if (left < 60_000) await new Promise((resolve) => setTimeout(resolve, left + 1000));
}

function seededSessions() {
  const today = new Date();
  const at = (hours, minutes, dayOffset = 0) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() + dayOffset, hours, minutes).getTime();
  const day = localDay(at(0, 0));

  const session = (id, start, end, fields = {}) => ({
    id,
    start,
    end,
    durationSec: Math.round((end - start) / 1000),
    day,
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
  });

  const video = (id, start, end, videoId, watchedSec) =>
    session(id, start, end, {
      source: 'youtube',
      url: `https://www.youtube.com/watch?v=${videoId}`,
      domain: 'youtube.com',
      title: `Video ${videoId}`,
      category: 'intrattenimento',
      yt: {
        videoId,
        channel: 'Canale Test',
        channelUrl: `/@${videoId}`,
        isShort: false,
        videoDurationSec: 3600,
        watchedSec,
        maxPositionSec: watchedSec,
      },
    });

  // 25 min of 'studio', 50 min of 'intrattenimento' (40 min watched on YouTube), plus
  // yesterday's 2 h of 'lavoro' which must not affect today's numbers.
  const todayRecords = [
    session('site-studio', at(9, 0), at(9, 25)),
    video('yt-1', at(10, 0), at(10, 50), 'vid1', 2400),
  ];
  const yesterday = session('site-yesterday', at(18, 0, -1), at(20, 0, -1), {
    day: localDay(at(18, 0, -1)),
    category: 'lavoro',
  });
  return { day, todayRecords, all: [...todayRecords, yesterday] };
}

function readPausedMeta() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('diario-attivita');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const idb = req.result;
      const tx = idb.transaction('meta', 'readonly');
      const get = tx.objectStore('meta').get('paused');
      get.onerror = () => {
        idb.close();
        reject(get.error);
      };
      get.onsuccess = () => {
        idb.close();
        resolve(get.result?.value);
      };
    };
  });
}

test('popup shows today stats, updates meta.paused on pause/resume, and opens the dashboard', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await awayFromMidnight();
  const { day, todayRecords, all } = seededSessions();
  const expected = computeDaySummary(day, todayRecords);
  expect(expected.totalSec).toBe(4500);
  expect(expected.youtube.watchedSec).toBe(2400);

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });

  await page.goto(`chrome-extension://${extensionId}/popup/popup.html`);

  // Empty state before seeding.
  await expect(page.locator('#popup-total')).toHaveText('0 min');
  await expect(page.locator('#popup-top-category')).toHaveText('Nessuna');
  await expect(page.locator('#popup-youtube')).toHaveText('0 min');
  await expect(page.locator('#pause-resume')).toBeDisabled();

  // Seed data while popup is open; data-changed refreshes the three numbers.
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), all);

  await expect(page.locator('#popup-total')).toHaveText('1 h 15 min');
  await expect(page.locator('#popup-top-category')).toHaveText('intrattenimento');
  await expect(page.locator('#popup-youtube')).toHaveText('40 min');
  const swatchBg = await page.locator('#popup-top-category-color').evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(swatchBg).not.toBe('');
  const expectedHex = categoryColor('intrattenimento');
  const expectedRgb = [
    parseInt(expectedHex.slice(1, 3), 16),
    parseInt(expectedHex.slice(3, 5), 16),
    parseInt(expectedHex.slice(5, 7), 16),
  ];
  expect(swatchBg).toBe(`rgb(${expectedRgb.join(', ')})`);

  // Click "1 ora" and verify meta.paused.until is ~1 hour ahead (± 1 min) and badge is "II".
  const beforeOneHour = Date.now();
  await page.locator('#pause-hour').click();
  await expect(page.locator('#pause-resume')).toBeEnabled();

  const pausedOneHour = await serviceWorker.evaluate(readPausedMeta);
  const expectedOneHour = beforeOneHour + 60 * 60 * 1000;
  expect(pausedOneHour).toBeDefined();
  expect(Math.abs(pausedOneHour.until - expectedOneHour)).toBeLessThanOrEqual(60_000);
  await expect(page.locator('#pause-status')).toHaveText(pauseStatusText(pausedOneHour, beforeOneHour));
  await expect
    .poll(() => serviceWorker.evaluate(() => chrome.action.getBadgeText({})))
    .toBe('II');

  // Click "Fino a domani" and verify meta.paused.until is next local midnight.
  const beforeTomorrow = Date.now();
  await page.locator('#pause-tomorrow').click();
  await expect(page.locator('#pause-status')).toHaveText('In pausa fino a domani alle 00:00');
  const pausedTomorrow = await serviceWorker.evaluate(readPausedMeta);
  expect(pausedTomorrow.until).toBe(nextLocalMidnight(beforeTomorrow));

  // Click "Riprendi" and verify meta.paused and badge are cleared.
  await page.locator('#pause-resume').click();
  await expect(page.locator('#pause-resume')).toBeDisabled();
  await expect(page.locator('#pause-status')).toHaveText('Tracciamento attivo');
  await expect
    .poll(() => serviceWorker.evaluate(readPausedMeta))
    .toBeUndefined();
  await expect
    .poll(() => serviceWorker.evaluate(() => chrome.action.getBadgeText({})))
    .toBe('');

  // Click "Apri dashboard" and verify dashboard/dashboard.html opens in a new tab.
  const [dashboardPage] = await Promise.all([
    context.waitForEvent('page'),
    page.locator('#open-dashboard').click(),
  ]);
  await dashboardPage.waitForLoadState();
  expect(dashboardPage.url()).toBe(`chrome-extension://${extensionId}/dashboard/dashboard.html`);
  await expect(dashboardPage.locator('#stat-total')).toHaveText('1 h 15 min');

  expect(errors).toEqual([]);
});
