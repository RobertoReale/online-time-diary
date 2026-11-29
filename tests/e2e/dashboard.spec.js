// The dashboard (spec B5): the navigation between the six views and the "Oggi" view, which
// shows what computeDaySummary gives for today's sessions and redraws itself on the
// service worker's `data-changed` message, without a reload.

import { test, expect } from './harness.js';
import { computeDaySummary, DATA_CHANGED_KEY } from '../../background/summary.js';
import { localDay } from '../../shared/utils.js';
import { todayStats, dayBounds } from '../../dashboard/today-model.js';

const VIEW_NAMES = ['Oggi', 'Settimana / Mese', 'Esplora', 'Categorie', 'Diario', 'Impostazioni'];

/**
 * The view shows the current day, so the seeded day is today. A run that starts in the
 * last minute before midnight waits for the new day: otherwise the page and the test could
 * disagree on which day "today" is.
 */
async function awayFromMidnight() {
  const now = new Date();
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  const left = midnight - now.getTime();
  if (left < 60_000) await new Promise((resolve) => setTimeout(resolve, left + 1000));
}

/** Today's fixed day of sessions: PC and phone, two categories, two videos. */
function fixedDay() {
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
  const video = (id, start, end, videoId, watchedSec, channel) =>
    session(id, start, end, {
      source: 'youtube',
      url: `https://www.youtube.com/watch?v=${videoId}`,
      domain: 'youtube.com',
      title: `Video ${videoId}`,
      category: 'intrattenimento',
      yt: {
        videoId,
        channel,
        channelUrl: `/@${videoId}`,
        isShort: false,
        videoDurationSec: 1800,
        watchedSec,
        maxPositionSec: watchedSec,
      },
    });

  const sessions = [
    session('site-a', at(9, 0), at(9, 30)),
    video('pc-video-1', at(10, 0), at(10, 20), 'video1', 1190, 'Canale Uno'),
    video('pc-video-2', at(10, 20), at(10, 50), 'video2', 1500, 'Canale Due'),
    session('site-c', at(13, 0), at(13, 45), { device: 'phone', source: 'chrome_sync', timePrecision: 'approx' }),
  ];
  // Yesterday's session is in the database but belongs to no part of today's view.
  const yesterday = session('site-old', at(20, 0, -1), at(21, 0, -1), { day: localDay(at(20, 0, -1)) });
  const later = session('site-b', at(15, 0), at(15, 30));
  return { day, sessions, yesterday, later };
}

/** The share of the day each lane's blocks cover, in seconds, from their CSS widths. */
async function laneSeconds(page, day) {
  const { start, end } = dayBounds(day);
  const widths = await page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll('.lane-track')].map((track) => [
        track.dataset.lane,
        [...track.querySelectorAll('.block')].reduce((sum, block) => sum + parseFloat(block.style.width), 0),
      ]),
    ),
  );
  return Object.fromEntries(Object.entries(widths).map(([lane, pct]) => [lane, ((end - start) * pct) / 100 / 1000]));
}

test('"Oggi" shows the summary of the seeded day and redraws on data-changed without a reload', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await awayFromMidnight();
  const { day, sessions, yesterday, later } = fixedDay();
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), [...sessions, yesterday]);
  const expected = computeDaySummary(day, [...sessions, yesterday]);
  // 30 + 20 + 30 min on the PC, 45 on the phone; 1190 + 1500 s of the two videos.
  expect(expected.totalSec).toBe(7500);
  expect(expected.byDevice).toEqual({ pc: 4800, phone: 2700 });
  expect(expected.youtube.watchedSec).toBe(2690);
  expect(expected.youtube.videos).toBe(2);

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html`);

  // The four numbers, as text and as the raw values next to it.
  const stats = todayStats(expected);
  await expect(page.locator('#stat-total')).toHaveText(stats.total.text);
  expect(stats.total.text).toBe('2 h 05 min');
  await expect(page.locator('#stat-total')).toHaveAttribute('data-sec', String(expected.totalSec));
  await expect(page.locator('#stat-devices')).toHaveText(stats.devices.text);
  expect(stats.devices.text).toBe('1 h 20 min / 45 min');
  await expect(page.locator('#stat-devices')).toHaveAttribute('data-pc-sec', String(expected.byDevice.pc));
  await expect(page.locator('#stat-devices')).toHaveAttribute('data-phone-sec', String(expected.byDevice.phone));
  await expect(page.locator('#stat-youtube')).toHaveText(stats.youtube.text);
  await expect(page.locator('#stat-youtube')).toHaveAttribute(
    'data-minutes',
    String(Math.round(expected.youtube.watchedSec / 60)),
  );
  await expect(page.locator('#stat-videos')).toHaveText(String(expected.youtube.videos));

  // One block per session of the day on its device's lane; together the blocks of a lane
  // cover the time computeDaySummary gives that device (the fixed day has no overlap).
  const pcBlocks = page.locator('.lane-track[data-lane="pc"] .block');
  const phoneBlocks = page.locator('.lane-track[data-lane="phone"] .block');
  await expect(pcBlocks).toHaveCount(sessions.filter((s) => s.device === 'pc').length);
  await expect(phoneBlocks).toHaveCount(sessions.filter((s) => s.device === 'phone').length);
  const covered = await laneSeconds(page, day);
  expect(Math.abs(covered.pc - expected.byDevice.pc)).toBeLessThan(1);
  expect(Math.abs(covered.phone - expected.byDevice.phone)).toBeLessThan(1);
  await expect(page.locator('.lane-track .block[data-id="site-old"]')).toHaveCount(0);

  // The bars by category, the rankings and the session list.
  const chart = await page.evaluate(() => {
    const instance = Chart.getChart(document.getElementById('category-chart'));
    return { labels: instance.data.labels, data: instance.data.datasets[0].data };
  });
  expect(chart).toEqual({ labels: ['studio', 'intrattenimento'], data: [75, 50] });
  await expect(page.locator('#top-sites li .name')).toHaveText(['youtube.com', 'site-c.test', 'site-a.test']);
  await expect(page.locator('#top-videos li .name')).toHaveText([/^Video video2 Canale Due/, /^Video video1 Canale Uno/]);
  await expect(page.locator('#top-channels li .name')).toHaveText(['Canale Due', 'Canale Uno']);
  await expect(page.locator('#session-list tr')).toHaveCount(4);
  await expect(page.locator('#session-list tr td.time')).toHaveText([
    '09:00–09:30',
    '10:00–10:20',
    '10:20–10:50',
    '13:00–13:45',
  ]);

  // One more session. The throttle lets one message out every 5 s and the first seed has
  // just sent one, so its stored time is cleared: the new write announces itself.
  await page.evaluate(() => {
    window.__sameDocument = true;
    window.__dataChanged = [];
    chrome.runtime.onMessage.addListener((message) => {
      if (message?.type === 'data-changed') window.__dataChanged.push(message.day);
    });
  });
  await serviceWorker.evaluate((key) => chrome.storage.session.remove(key), DATA_CHANGED_KEY);
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), [later]);
  const updated = computeDaySummary(day, [...sessions, yesterday, later]);
  expect(updated.totalSec).toBe(9300);
  await expect(page.locator('#stat-total')).toHaveText(todayStats(updated).total.text, { timeout: 3000 });
  await expect(pcBlocks).toHaveCount(4);
  expect(await page.evaluate(() => window.__dataChanged)).toEqual([day]);
  expect(await page.evaluate(() => window.__sameDocument)).toBe(true);
  expect(errors).toEqual([]);
});

test('the navigation bar has the six views; those not built yet say "In arrivo"', async ({
  context,
  extensionId,
}) => {
  await awayFromMidnight();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html`);

  const links = page.locator('.views-nav a');
  await expect(links).toHaveText(VIEW_NAMES);
  await expect(page.locator('.views-nav a[aria-current="page"]')).toHaveText('Oggi');

  // An empty database: zeros and the empty lists.
  await expect(page.locator('#stat-total')).toHaveText('0 min');
  await expect(page.locator('#stat-devices')).toHaveText('0 min / 0 min');
  await expect(page.locator('#stat-youtube')).toHaveText('0 min');
  await expect(page.locator('#stat-videos')).toHaveText('0');
  await expect(page.locator('#session-list')).toHaveText('Nessuna sessione registrata oggi.');
  await expect(page.locator('#category-empty')).toBeVisible();

  for (const name of VIEW_NAMES.slice(1)) {
    await links.filter({ hasText: name }).click();
    const view = page.locator('main > .view:visible');
    await expect(view).toHaveCount(1);
    await expect(view.locator('h2')).toHaveText(name);
    await expect(view.locator('.coming')).toHaveText('In arrivo');
    await expect(page.locator('.views-nav a[aria-current="page"]')).toHaveText(name);
  }
  await links.filter({ hasText: 'Oggi' }).click();
  await expect(page.locator('#view-oggi')).toBeVisible();
  expect(new URL(page.url()).hash).toBe('#oggi');

  // A view can be opened from its address, and Esplora will keep its filters after "?".
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#esplora?q=test`);
  await expect(page.locator('main > .view:visible h2')).toHaveText('Esplora');

  // Light and dark follow the system setting.
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.emulateMedia({ colorScheme: 'light' });
  expect(await background()).toBe('rgb(245, 246, 248)');
  await page.emulateMedia({ colorScheme: 'dark' });
  expect(await background()).toBe('rgb(17, 20, 24)');
  expect(errors).toEqual([]);
});
