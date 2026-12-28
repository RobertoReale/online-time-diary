// Everything-style Video Archive & Search page (dashboard/search.html) and popup quick search:
// browsing ALL watched YouTube videos across Takeout/PC/phone without any 500-row cap via
// virtual scrolling, deduplicated unique videos vs all watch sessions, Everything-style query
// syntax, sidebar facets, grouping, bulk recategorization, and full exports.

import { readFile } from 'node:fs/promises';
import { test, expect } from './harness.js';
import { localDay } from '../../shared/utils.js';

function at(year, monthIndex, day, hours, minutes = 0) {
  return new Date(year, monthIndex, day, hours, minutes).getTime();
}

function makeVideo(id, start, sec, videoId, title, channel, fields = {}) {
  const isShort = fields.isShort ?? false;
  const isMusic = fields.isMusic ?? false;
  const { isShort: _s, isMusic: _m, watchedSec, ...rest } = fields;
  const host = isMusic ? 'music.youtube.com' : 'www.youtube.com';
  return {
    id,
    start,
    end: start + sec * 1000,
    durationSec: sec,
    day: localDay(start),
    device: 'unknown',
    source: 'takeout',
    url: isShort ? `https://www.youtube.com/shorts/${videoId}` : `https://${host}/watch?v=${videoId}`,
    domain: isMusic ? 'music.youtube.com' : 'youtube.com',
    title,
    mode: 'foreground',
    timePrecision: 'exact',
    estimated: true,
    category: isMusic ? 'musica e podcast' : 'intrattenimento',
    categorySource: 'rule',
    yt: {
      videoId,
      channel,
      channelUrl: channel ? `/@${channel.toLowerCase().replace(/\s+/g, '')}` : null,
      isShort,
      videoDurationSec: sec,
      watchedSec: watchedSec !== undefined ? watchedSec : null,
      maxPositionSec: null,
    },
    search: null,
    updatedAt: start + sec * 1000,
    ...rest,
  };
}

function makeWebSession(id, start, sec, url, domain, title, fields = {}) {
  return {
    id,
    start,
    end: start + sec * 1000,
    durationSec: sec,
    day: localDay(start),
    device: 'pc',
    source: 'tab',
    url,
    domain,
    title,
    mode: 'foreground',
    timePrecision: 'exact',
    estimated: false,
    category: 'studio',
    categorySource: 'rule',
    yt: null,
    search: null,
    updatedAt: start + sec * 1000,
    ...fields,
  };
}

function richHistory() {
  return [
    // Rewatched video in 2022 (Takeout) and 2026 (PC live)
    makeVideo('v-roma-2022', at(2022, 4, 12, 22, 15), 1200, 'vidRoma0001', 'La città di Roma antica', 'Storia Viva', {
      category: 'studio',
    }),
    makeVideo('v-roma-2026', at(2026, 9, 20, 21, 0), 900, 'vidRoma0001', 'La città di Roma antica', 'Storia Viva', {
      device: 'pc',
      source: 'youtube',
      estimated: false,
      watchedSec: 880,
      category: 'studio',
    }),
    // Short on phone
    makeVideo('v-short', at(2026, 10, 5, 13, 30), 30, 'vidShort001', 'Trucco veloce JavaScript', 'Dev Flash', {
      isShort: true,
      device: 'phone',
      source: 'yt_account',
      category: 'lavoro',
    }),
    // YouTube Music
    makeVideo('v-music', at(2025, 6, 10, 10, 0), 240, 'vidMusic001', 'Notturno in Mi bemolle', 'Chopin Classic', {
      isMusic: true,
      mode: 'background_audio',
      device: 'pc',
      source: 'youtube',
      estimated: false,
      watchedSec: 240,
    }),
    // Video without channel
    makeVideo('v-astro', at(2024, 1, 8, 1, 20), 600, 'vidAstro001', 'Viaggio tra le galassie', null, {
      category: 'non classificato',
    }),
    // Non-YouTube web session and search (loaded lazily when switching to all/searches)
    makeWebSession('p-wiki', at(2026, 10, 6, 14, 0), 300, 'https://it.wikipedia.org/wiki/Roma', 'it.wikipedia.org', 'Roma - Wikipedia'),
    makeWebSession(
      's-yt-q',
      at(2026, 10, 6, 15, 0),
      0,
      'https://www.youtube.com/results?search_query=storia+romana',
      'youtube.com',
      'YouTube · ricerca: storia romana',
      { search: { engine: 'youtube', query: 'storia romana' } },
    ),
  ];
}

test('Video Archive supports Everything-style search, unique vs all watches, sidebar facets, bulk recategorization, and exports', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), richHistory());

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });

  // Reachable directly from the dashboard topbar.
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#oggi`);
  await page.click('#nav-video-search');
  await page.waitForURL(`chrome-extension://${extensionId}/dashboard/search.html`);

  // Defaults to Video unici: 4 distinct YouTube videos (5 watch sessions total).
  await expect(page.locator('#search-rows .result-row')).toHaveCount(4);
  await expect(page.locator('#search-status-metrics')).toContainText('4 video unici (5 visualizzazioni)');

  // Diacritic-insensitive search + highlight <mark>.
  await page.fill('#search-q', 'citta');
  await expect(page.locator('#search-rows .result-row')).toHaveCount(1);
  await expect(page.locator('#search-rows .result-row mark')).toHaveText('città');

  // Everything-style OR and negation operators.
  await page.fill('#search-q', 'javascript | chopin');
  await expect(page.locator('#search-rows .result-row')).toHaveCount(2);
  await page.fill('#search-q', '-tipo:short -tipo:music');
  await expect(page.locator('#search-rows .result-row')).toHaveCount(2);

  // Syntax cheatsheet opens and clickable example runs search.
  await page.click('#search-syntax-toggle');
  await expect(page.locator('#search-syntax-sheet')).toBeVisible();
  await page.locator('.syntax-example', { hasText: 'volte:>=2' }).click();
  await expect(page.locator('#search-q')).toHaveValue('volte:>=2');
  await expect(page.locator('#search-rows .result-row')).toHaveCount(1);

  // Clicking "Storico" on the rewatched video jumps to Tutte le visualizzazioni showing both dates.
  await page.locator('#search-rows .result-row button', { hasText: 'Storico' }).click();
  await expect(page.locator('#search-mode-sessions')).toHaveClass(/active/);
  await expect(page.locator('#search-q')).toHaveValue('id:vidRoma0001');
  await expect(page.locator('#search-rows .result-row')).toHaveCount(2);

  // Reset filters returns to all 4 unique YouTube videos.
  await page.click('#search-reset-filters');
  await expect(page.locator('#search-mode-videos')).toHaveClass(/active/);
  await expect(page.locator('#search-rows .result-row')).toHaveCount(4);

  // Sidebar channel search + click scopes to that channel.
  await page.fill('#search-channel-filter', 'chopin');
  await expect(page.locator('#search-channel-list button')).toHaveCount(1);
  await page.locator('#search-channel-list button').first().click();
  await expect(page.locator('#search-rows .result-row')).toHaveCount(1);
  await expect(page.locator('#search-rows .result-row')).toHaveAttribute('data-video-id', 'vidMusic001');

  // Clear channel filter via scope chip.
  await page.locator('#search-scope-bar .scope-chip', { hasText: 'Canale: Chopin Classic' }).click();
  await expect(page.locator('#search-rows .result-row')).toHaveCount(4);

  // Year tree: clicking 2022 finds the video watched in 2022 even though it was rewatched in 2026!
  await page.locator('#search-year-tree button[data-year="2022"]').click();
  await expect(page.locator('#search-rows .result-row')).toHaveCount(1);
  await expect(page.locator('#search-rows .result-row')).toHaveAttribute('data-video-id', 'vidRoma0001');
  await page.click('#search-reset-filters');

  // Smart view "Tutte le attività (web + YT)" lazily loads web pages & searches too.
  await page.locator('button[data-smart-view="all"]').click();
  await expect(page.locator('#search-rows .result-row')).toHaveCount(7);
  await page.fill('#search-q', 'sito:wikipedia.org');
  await expect(page.locator('#search-rows .result-row')).toHaveCount(1);
  await page.click('#search-reset-filters');

  // Grouping by channel shows collapsible group headers.
  await page.selectOption('#search-group', 'channel');
  await expect(page.locator('#search-rows .group-row')).toHaveCount(4);
  await page.selectOption('#search-group', 'none');

  // Bulk recategorization by channel writes a channel override and updates DB sessions.
  page.on('dialog', (dialog) => dialog.accept());
  await page.locator('#search-rows .result-row[data-video-id="vidShort001"] .row-check').click();
  await expect(page.locator('#search-bulk-bar')).toBeVisible();
  await page.selectOption('#search-bulk-category', 'studio');
  await page.click('#search-bulk-apply-channel');
  await expect
    .poll(async () => {
      const all = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
      return all.find((s) => s.id === 'v-short')?.category;
    })
    .toBe('studio');

  // Export CSV contains all 4 unique videos.
  const [csvDownload] = await Promise.all([page.waitForEvent('download'), page.click('#search-export-btn')]);
  const csv = await readFile(await csvDownload.path(), 'utf8');
  expect(csv.charCodeAt(0)).toBe(0xfeff);
  expect(csv).toContain('vidRoma0001');
  expect(csv).toContain('vidShort001');
  expect(csv).toContain('vidMusic001');
  expect(csv).toContain('vidAstro001');

  expect(errors).toEqual([]);
});

test('virtual scrolling browses ALL 1,200 imported Takeout videos without any 500-row cap', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  const baseMs = at(2020, 0, 1, 9, 0);
  const manyVideos = [];
  for (let i = 0; i < 1200; i++) {
    const num = String(i + 1).padStart(4, '0');
    manyVideos.push(
      makeVideo(
        `tk-${num}`,
        baseMs + i * 3600_000,
        600,
        `vidBulk${num}`,
        `Video archivio #${num}`,
        `Canale ${(i % 15) + 1}`,
      ),
    );
  }

  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), manyVideos);

  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 800 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto(`chrome-extension://${extensionId}/dashboard/search.html`);
  await expect(page.locator('#search-status-metrics')).toHaveAttribute('data-matches', '1200');
  await expect(page.locator('#search-status-metrics')).toContainText(/1\.?200 video unici/);

  // DOM renders only the virtualized window (far fewer than 1,200 nodes), yet the very first
  // (newest: #1200) and the very last (oldest: #0001) are both reachable by scrolling!
  const renderedCount = await page.locator('#search-rows .result-row').count();
  expect(renderedCount).toBeGreaterThan(10);
  expect(renderedCount).toBeLessThan(150);
  await expect(page.locator('#search-rows .result-row').first()).toContainText('Video archivio #1200');

  // Scroll to the very bottom of the virtualized viewport and confirm video #0001 renders!
  await page.locator('#search-viewport').evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(page.locator('#search-rows .result-row', { hasText: 'Video archivio #0001' })).toBeVisible();

  // Direct search finds #0001 instantly regardless of scroll position.
  await page.fill('#search-q', '#0001');
  await expect(page.locator('#search-rows .result-row')).toHaveCount(1);
  await expect(page.locator('#search-rows .result-row')).toContainText('Video archivio #0001');

  expect(errors).toEqual([]);
});

test('Esplora handoff and popup quick search launch the Video Archive pre-filtered', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), richHistory());

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  // From Esplora with query + video filter -> jumps to search.html carrying the filters.
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#esplora?q=roma&tipo=video`);
  await expect(page.locator('#explore-count')).toHaveText('2');
  await page.click('#explore-open-advanced');
  await page.waitForURL(/dashboard\/search\.html\?/);
  await expect(page.locator('#search-q')).toHaveValue('roma');
  await expect(page.locator('#search-rows .result-row')).toHaveCount(1);

  // Popup quick video search finds imported videos lazily and launches full search.
  const popup = await context.newPage();
  popup.on('pageerror', (error) => errors.push(error.message));
  await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);
  await popup.fill('#popup-search-input', 'canale:"Storia Viva"');
  await expect(popup.locator('#popup-search-results')).toBeVisible();
  await expect(popup.locator('#popup-search-list .popup-search-item')).toHaveCount(1);
  await expect(popup.locator('#popup-search-list')).toContainText('La città di Roma antica');

  const [fullSearchPage] = await Promise.all([
    context.waitForEvent('page'),
    popup.click('#popup-search-open-all'),
  ]);
  await fullSearchPage.waitForLoadState();
  expect(fullSearchPage.url()).toContain('dashboard/search.html?q=');
  await expect(fullSearchPage.locator('#search-rows .result-row')).toHaveCount(1);

  expect(errors).toEqual([]);
});
