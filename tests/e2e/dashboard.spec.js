// The dashboard (spec B5): the navigation between the six views and the "Oggi" view, which
// shows what computeDaySummary gives for today's sessions and redraws itself on the
// service worker's `data-changed` message, without a reload.

import { test, expect } from './harness.js';
import { computeDaySummary, DATA_CHANGED_KEY } from '../../background/summary.js';
import { localDay } from '../../shared/utils.js';
import { todayStats, dayBounds } from '../../dashboard/today-model.js';

const VIEW_NAMES = ['Oggi', 'Settimana / Mese', 'Recap', 'Esplora', 'Categorie', 'Diario', 'Impostazioni'];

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

/**
 * Today's YouTube on both devices: on the PC a video, a Short and a video in the
 * background behind a page; on the phone the same video again and two Shorts, one of them
 * the PC's; two YouTube searches (seeded in reverse order) and a Google search.
 */
function youtubeDay() {
  const today = new Date();
  const at = (hours, minutes) => new Date(today.getFullYear(), today.getMonth(), today.getDate(), hours, minutes).getTime();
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
    search: null,
    updatedAt: end,
    ...fields,
  });
  const video = (id, start, end, yt, fields = {}) =>
    session(id, start, end, {
      source: 'youtube',
      url: yt.isShort ? `https://www.youtube.com/shorts/${yt.videoId}` : `https://www.youtube.com/watch?v=${yt.videoId}`,
      domain: 'youtube.com',
      title: `Video ${yt.videoId}`,
      category: 'intrattenimento',
      yt: { channel: 'Canale Uno', channelUrl: '/@uno', isShort: false, maxPositionSec: yt.watchedSec, ...yt },
      ...fields,
    });
  const search = (id, start, end, engine, query, fields = {}) =>
    session(id, start, end, {
      url:
        engine === 'youtube'
          ? `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`
          : `https://www.google.com/search?q=${encodeURIComponent(query)}`,
      domain: engine === 'youtube' ? 'youtube.com' : 'google.com',
      title: engine === 'youtube' ? `YouTube · ricerca: ${query}` : `${query} - Cerca con Google`,
      search: { engine, query },
      ...fields,
    });
  const phone = { device: 'phone', source: 'yt_account', timePrecision: 'approx' };
  return {
    day,
    sessions: [
      // The ids sort the other way round from the times, and the database returns a day's
      // sessions in id order: only sorting by time puts these two right.
      search('search-1', at(19, 55), at(19, 57), 'youtube', 'ricetta pane', { device: 'phone', source: 'chrome_sync' }),
      search('search-2', at(9, 40), at(9, 42), 'youtube', 'lezione chitarra'),
      search('search-google', at(9, 50), at(9, 51), 'google', 'meteo domani'),
      video('pc-video', at(10, 0), at(10, 20), { videoId: 'vid1', videoDurationSec: 1260, watchedSec: 1190 }),
      video('pc-short', at(10, 20), at(10, 21), { videoId: 'short1', isShort: true, videoDurationSec: 50, watchedSec: 45 }),
      session('pc-page', at(11, 0), at(11, 20)),
      video(
        'pc-background',
        at(11, 0),
        at(11, 10),
        { videoId: 'vid2', channel: 'Canale Due', videoDurationSec: 3000, watchedSec: 540 },
        { mode: 'background_audio' },
      ),
      video('phone-video', at(20, 0), at(20, 15), { videoId: 'vid1', videoDurationSec: 1260, watchedSec: 870 }, phone),
      video('phone-short-1', at(20, 15), at(20, 16), { videoId: 'short2', isShort: true, videoDurationSec: 55, watchedSec: 50 }, phone),
      video('phone-short-2', at(20, 16), at(20, 17), { videoId: 'short1', isShort: true, videoDurationSec: 50, watchedSec: 40 }, phone),
    ],
  };
}

test('the YouTube section of "Oggi" splits minutes and Shorts by device and lists the searches in time order', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await awayFromMidnight();
  const { day, sessions } = youtubeDay();
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), sessions);
  const summary = computeDaySummary(day, sessions);
  // 1190 + 45 + 540 s on the PC, 870 + 50 + 40 on the phone; Shorts short1 and short2.
  expect(summary.youtube.watchedSec).toBe(1775 + 960);
  expect(summary.youtube.shorts).toBe(2);

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html`);

  const cell = (metric, device) => page.locator(`#yt-numbers tr[data-metric="${metric}"] td[data-device="${device}"]`);
  await expect(page.locator('#yt-numbers tbody th')).toHaveText(['Minuti guardati', 'Video', 'Shorts', 'Minuti in sottofondo']);
  await expect(page.locator('#yt-numbers thead th')).toHaveText(['Valore', 'PC', 'Telefono', 'Totale']);

  // Minutes watched per device: 1775 s is 30 min, 960 s is 16 min.
  await expect(cell('watched', 'pc')).toHaveText('30 min');
  await expect(cell('watched', 'phone')).toHaveText('16 min');
  await expect(cell('watched', 'total')).toHaveText(`${Math.round(summary.youtube.watchedSec / 60)} min`);
  await expect(cell('watched', 'pc')).toHaveAttribute('data-value', '30');
  await expect(cell('watched', 'phone')).toHaveAttribute('data-value', '16');

  // Shorts: one on the PC, two on the phone, two distinct in the day (short1 on both).
  await expect(cell('shorts', 'pc')).toHaveText('1');
  await expect(cell('shorts', 'phone')).toHaveText('2');
  await expect(cell('shorts', 'total')).toHaveText(String(summary.youtube.shorts));
  await expect(cell('videos', 'pc')).toHaveText('2');
  await expect(cell('videos', 'phone')).toHaveText('1');
  await expect(cell('videos', 'total')).toHaveText(String(summary.youtube.videos));
  await expect(cell('background', 'pc')).toHaveText('10 min');
  await expect(cell('background', 'phone')).toHaveText('0 min');

  // The two YouTube searches in time order, not in the order they were written; the Google
  // search is not one of them.
  await expect(page.locator('#yt-searches li')).toHaveCount(2);
  await expect(page.locator('#yt-searches li .time')).toHaveText(['09:40', '19:55']);
  await expect(page.locator('#yt-searches li .name')).toHaveText([/^lezione chitarra PC$/, /^ricetta pane Telefono$/]);

  // Channels by time, the longest videos by their length, playback by hour.
  await expect(page.locator('#yt-channels li .name')).toHaveText([/^Canale Uno/, /^Canale Due/]);
  await expect(page.locator('#yt-longest li .name')).toHaveText([/^Video vid2/, /^Video vid1/, /^Video short2/, /^Video short1/]);
  await expect(page.locator('#yt-longest li .time').first()).toHaveText('50 min');
  const hours = await page.evaluate(() => Chart.getChart(document.getElementById('yt-hour-chart')).data.datasets[0].data);
  expect(hours).toHaveLength(24);
  expect(hours[10]).toBe(20.6);
  expect(hours[11]).toBe(9);
  expect(hours[20]).toBe(16);
  expect(hours.reduce((sum, minutes) => sum + minutes, 0)).toBeCloseTo(45.6, 5);
  expect(errors).toEqual([]);
});

test('the navigation bar has the six views and each one opens its own section', async ({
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
  await expect(page.locator('#yt-numbers td[data-device="total"]')).toHaveText(['0 min', '0', '0', '0 min']);
  await expect(page.locator('#yt-searches')).toHaveText('Nessuna ricerca su YouTube oggi.');
  await expect(page.locator('#yt-hour-empty')).toBeVisible();

  await links.filter({ hasText: 'Settimana / Mese' }).click();
  const weekView = page.locator('main > .view:visible');
  await expect(weekView).toHaveCount(1);
  await expect(weekView.locator('h2')).toHaveText('Settimana / Mese');
  await expect(weekView.locator('.coming')).toHaveCount(0);
  await expect(page.locator('.views-nav a[aria-current="page"]')).toHaveText('Settimana / Mese');
  await expect(page.locator('#period-category-empty')).toBeVisible();
  await expect(page.locator('#heatmap-empty')).toBeVisible();
  await expect(page.locator('#period-yt-hour-empty')).toBeVisible();

  await links.filter({ hasText: 'Recap' }).click();
  const recapView = page.locator('main > .view:visible');
  await expect(recapView).toHaveCount(1);
  await expect(recapView.locator('h2')).toHaveText('Recap');
  await expect(page.locator('.views-nav a[aria-current="page"]')).toHaveText('Recap');
  await expect(page.locator('#recap-monthly-empty')).toBeVisible();
  await expect(page.locator('#recap-years-empty')).toBeVisible();
  await expect(page.locator('#recap-months-empty')).toBeVisible();

  await links.filter({ hasText: 'Categorie' }).click();
  const categoriesView = page.locator('main > .view:visible');
  await expect(categoriesView).toHaveCount(1);
  await expect(categoriesView.locator('h2')).toHaveText('Categorie');
  await expect(categoriesView.locator('.coming')).toHaveCount(0);
  await expect(page.locator('.views-nav a[aria-current="page"]')).toHaveText('Categorie');
  await expect(page.locator('#queue-empty')).toBeVisible();
  await expect(page.locator('#overrides-empty')).toBeVisible();

  await links.filter({ hasText: 'Esplora' }).click();
  const exploreView = page.locator('main > .view:visible');
  await expect(exploreView).toHaveCount(1);
  await expect(exploreView.locator('h2')).toHaveText('Esplora');
  await expect(exploreView.locator('.coming')).toHaveCount(0);
  await expect(page.locator('.views-nav a[aria-current="page"]')).toHaveText('Esplora');
  await expect(page.locator('#explore-count')).toHaveText('0');
  await expect(page.locator('#explore-empty')).toBeVisible();

  await links.filter({ hasText: 'Impostazioni' }).click();
  const settingsView = page.locator('main > .view:visible');
  await expect(settingsView).toHaveCount(1);
  await expect(settingsView.locator('h2')).toHaveText('Impostazioni');
  await expect(settingsView.locator('.coming')).toHaveCount(0);
  await expect(page.locator('.views-nav a[aria-current="page"]')).toHaveText('Impostazioni');
  await expect(page.locator('.sync-source')).toHaveCount(2);

  await links.filter({ hasText: 'Diario' }).click();
  const journalView = page.locator('main > .view:visible');
  await expect(journalView).toHaveCount(1);
  await expect(journalView.locator('h2')).toHaveText('Diario');
  await expect(journalView.locator('.coming')).toHaveCount(0);
  await expect(page.locator('#journal-empty')).toBeVisible();
  await expect(page.locator('.views-nav a[aria-current="page"]')).toHaveText('Diario');
  await links.filter({ hasText: 'Oggi' }).click();
  await expect(page.locator('#view-oggi')).toBeVisible();
  expect(new URL(page.url()).hash).toBe('#oggi');

  // A view can be opened from its address, and Esplora keeps its filters after "?".
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#esplora?q=test`);
  await expect(page.locator('main > .view:visible h2')).toHaveText('Esplora');
  await expect(page.locator('#explore-q')).toHaveValue('test');

  // Light and dark follow the system setting.
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.emulateMedia({ colorScheme: 'light' });
  expect(await background()).toBe('rgb(245, 246, 248)');
  await page.emulateMedia({ colorScheme: 'dark' });
  expect(await background()).toBe('rgb(17, 20, 24)');
  expect(errors).toEqual([]);
});

test('"Settimana / Mese" shows stacked bars, heatmap, missing summary backfill and YouTube comparison in hours', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  const atDay = (year, monthIndex, date, hours, minutes = 0) =>
    new Date(year, monthIndex, date, hours, minutes).getTime();

  const makeSession = (id, day, start, end, fields = {}) => ({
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
    search: null,
    updatedAt: end,
    ...fields,
  });

  const makeVideo = (id, day, start, end, videoId, channel, watchedSec, fields = {}) =>
    makeSession(id, day, start, end, {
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
        videoDurationSec: watchedSec,
        watchedSec,
        maxPositionSec: watchedSec,
      },
      ...fields,
    });

  // Week 1 (2026-11-09..15): 2 h of YouTube + 1 h studio.
  // Week 2 (2026-11-16..22): 5 h of YouTube + 30 min studio -> "+3 h di YouTube".
  const sessions = [
    makeSession('w1-studio', '2026-11-09', atDay(2026, 10, 9, 9, 0), atDay(2026, 10, 9, 10, 0)),
    makeVideo('w1-yt', '2026-11-09', atDay(2026, 10, 9, 10, 0), atDay(2026, 10, 9, 12, 0), 'w1v1', 'Canale Uno', 7200),
    makeVideo('w2-yt-mon', '2026-11-16', atDay(2026, 10, 16, 20, 0), atDay(2026, 10, 16, 23, 0), 'w2v1', 'Canale Due', 10800),
    makeSession('w2-studio', '2026-11-18', atDay(2026, 10, 18, 14, 0), atDay(2026, 10, 18, 14, 30), {
      device: 'phone',
      source: 'chrome_sync',
    }),
    makeVideo('w2-yt-wed', '2026-11-18', atDay(2026, 10, 18, 21, 0), atDay(2026, 10, 18, 23, 0), 'w2v2', 'Canale Uno', 7200),
  ];
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), sessions);

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });

  // Open dashboard first so we can remove stored summaries for past days and verify that
  // "Settimana / Mese" recomputes and stores them.
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html`);
  await page.evaluate(async () => {
    const req = indexedDB.open('diario-attivita');
    const idb = await new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await new Promise((resolve, reject) => {
      const tx = idb.transaction('summaries', 'readwrite');
      tx.objectStore('summaries').delete('2026-11-09');
      tx.objectStore('summaries').delete('2026-11-16');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    idb.close();
  });
  expect(await serviceWorker.evaluate(() => self.diarioDebug.summary('2026-11-16'))).toBeUndefined();

  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#settimana?settimana=2026-11-16`);
  await expect(page.locator('#period-label')).toHaveText('16–22 novembre 2026');
  await expect(page.locator('#period-stat-total')).toHaveText('5 h 30 min');
  await expect(page.locator('#period-stat-devices')).toHaveText('5 h 00 min / 30 min');
  await expect(page.locator('#period-stat-youtube')).toHaveText('300 min');

  // Comparison with the previous week: +3 h di YouTube.
  await expect(page.locator('#period-comparison li[data-key="youtube"]')).toHaveText('+3 h di YouTube');
  await expect(page.locator('#period-comparison li[data-key="total"]')).toHaveText('+2 h 30 min in totale');

  // Missing past summaries were recomputed and stored.
  const storedW2 = await serviceWorker.evaluate(() => self.diarioDebug.summary('2026-11-16'));
  const storedW1 = await serviceWorker.evaluate(() => self.diarioDebug.summary('2026-11-09'));
  expect(storedW2?.youtube.watchedSec).toBe(10800);
  expect(storedW1?.youtube.watchedSec).toBe(7200);

  // Stacked bars per day and category.
  const catChart = await page.evaluate(() => {
    const chart = Chart.getChart(document.getElementById('period-category-chart'));
    return {
      labels: chart.data.labels,
      datasets: chart.data.datasets.map((ds) => ({ label: ds.label, data: ds.data })),
    };
  });
  expect(catChart.labels).toEqual(['lun 16', 'mar 17', 'mer 18', 'gio 19', 'ven 20', 'sab 21', 'dom 22']);
  expect(catChart.datasets).toEqual([
    { label: 'intrattenimento', data: [180, 0, 120, 0, 0, 0, 0] },
    { label: 'studio', data: [0, 0, 30, 0, 0, 0, 0] },
  ]);

  // Heatmap: 7 rows, Monday hour 20 = 3600 s, Wednesday hour 21 = 3600 s.
  await expect(page.locator('#heatmap tbody tr')).toHaveCount(7);
  await expect(page.locator('#heatmap td[data-weekday="0"][data-hour="20"]')).toHaveAttribute('data-sec', '3600');
  await expect(page.locator('#heatmap td[data-weekday="2"][data-hour="21"]')).toHaveAttribute('data-sec', '3600');

  // YouTube block for the period: minutes, change, top channels, hours vs previous week.
  await expect(page.locator('#period-yt-watched')).toHaveText('300 min');
  await expect(page.locator('#period-yt-change')).toContainText('+3 h');
  await expect(page.locator('#period-yt-channels li .name')).toHaveText(['Canale Due', 'Canale Uno']);
  const ytHourChart = await page.evaluate(() => {
    const chart = Chart.getChart(document.getElementById('period-yt-hour-chart'));
    return chart.data.datasets.map((ds) => ds.data);
  });
  expect(ytHourChart).toHaveLength(2);
  expect(ytHourChart[0][20]).toBe(60);
  expect(ytHourChart[0][21]).toBe(120);
  expect(ytHourChart[1][10]).toBe(60);

  // Switch to Month view for November 2026.
  await page.locator('#period-kind-month').click();
  await expect(page.locator('#period-label')).toHaveText('novembre 2026');
  await expect(page.locator('#period-yt-watched')).toHaveText('420 min');
  expect(errors).toEqual([]);
});
