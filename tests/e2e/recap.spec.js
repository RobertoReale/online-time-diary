// The "Recap" view: multi-year and single-year summaries, persistent channels across
// months, estimate toggle, and compact + per-month LLM exports.

import { readFile } from 'node:fs/promises';
import { test, expect } from './harness.js';
import { localDay } from '../../shared/utils.js';

function at(year, monthIndex, day, hours, minutes = 0) {
  return new Date(year, monthIndex, day, hours, minutes).getTime();
}

function makeSession(id, start, minutes, fields = {}) {
  const end = start + minutes * 60_000;
  return {
    id,
    start,
    end,
    durationSec: minutes * 60,
    day: localDay(start),
    device: 'pc',
    source: 'tab',
    url: `https://${fields.domain ?? 'example.test'}/`,
    domain: 'example.test',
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
  };
}

function makeVideo(id, start, minutes, videoId, channel, fields = {}) {
  const watchedSec = fields.watchedSec !== undefined ? fields.watchedSec : minutes * 60;
  const { watchedSec: _drop, ...rest } = fields;
  return makeSession(id, start, minutes, {
    source: 'youtube',
    domain: 'youtube.com',
    url: `https://www.youtube.com/watch?v=${videoId}`,
    title: `Video ${videoId}`,
    category: 'intrattenimento',
    yt: {
      videoId,
      channel,
      channelUrl: `/@${channel.toLowerCase()}`,
      isShort: false,
      videoDurationSec: minutes * 60,
      watchedSec,
      maxPositionSec: watchedSec ?? 0,
    },
    ...rest,
  });
}

function makeSearch(id, start, engine, query) {
  return makeSession(id, start, 0, {
    durationSec: 0,
    domain: engine === 'youtube' ? 'youtube.com' : 'google.com',
    url:
      engine === 'youtube'
        ? `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`
        : `https://www.google.com/search?q=${encodeURIComponent(query)}`,
    title: query,
    search: { engine, query },
  });
}

test('Recap shows multi-year coverage, persistent channels, year drill-down and LLM exports', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  const sessions = [
    // 2024 (estimated Takeout video)
    makeVideo('r-2024-1', at(2024, 9, 15, 21, 0), 20, 'recap000001', 'Canale Costante', {
      source: 'takeout',
      device: 'unknown',
      estimated: true,
      watchedSec: null,
      title: 'Documentario 2024',
    }),
    // 2025: Canale Costante in Jan & Feb, Canale Picco 3 times in Feb, plus a site and searches.
    makeVideo('r-2025-1', at(2025, 0, 10, 20, 0), 30, 'recap000002', 'Canale Costante', { title: 'Lezione 2025' }),
    makeVideo('r-2025-2', at(2025, 1, 4, 20, 0), 15, 'recap000003', 'Canale Costante', { title: 'Approfondimento' }),
    makeVideo('r-2025-3', at(2025, 1, 5, 18, 0), 10, 'recap000004', 'Canale Picco', { title: 'Clip A' }),
    makeVideo('r-2025-4', at(2025, 1, 5, 18, 15), 10, 'recap000005', 'Canale Picco', { title: 'Clip B' }),
    makeVideo('r-2025-5', at(2025, 1, 5, 18, 30), 10, 'recap000006', 'Canale Picco', { title: 'Clip C' }),
    makeSession('r-2025-site', at(2025, 1, 6, 9, 0), 45, {
      domain: 'wikipedia.org',
      category: 'studio',
      title: 'Storia antica',
    }),
    makeSearch('r-2025-q1', at(2025, 1, 6, 10, 0), 'youtube', 'astronomia amatoriale'),
    makeSearch('r-2025-q2', at(2025, 1, 7, 10, 0), 'youtube', 'astronomia amatoriale'),
  ];

  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), sessions);

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });

  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#recap`);

  // Coverage banner and multi-year KPIs.
  await expect(page.locator('#recap-coverage')).toHaveText(
    'Dati dal 15/10/2024 al 07/02/2025 · 6 giorni attivi · 3 mesi · 2 anni',
  );
  await expect(page.locator('#recap-stat-total')).toHaveText('2 h 20 min');
  await expect(page.locator('#recap-stat-youtube')).toHaveText('6 video');
  await expect(page.locator('#recap-stat-channels-searches')).toHaveText('2 canali · 2 ricerche');

  // Year-by-year table lists 2025 and 2024.
  await expect(page.locator('#recap-years-body tr')).toHaveCount(2);
  await expect(page.locator('#recap-years-body tr[data-year="2025"]')).toContainText('Canale Picco');
  await expect(page.locator('#recap-years-body tr[data-year="2024"]')).toContainText('Canale Costante');

  // Persistent channels put Canale Costante (3 months) first; Top channels put Canale Picco (3 videos) or tie.
  await expect(page.locator('#recap-persistent-channels li .name').first()).toContainText('Canale Costante');
  await expect(page.locator('#recap-persistent-channels li .time').first()).toHaveText('3 mesi');
  await expect(page.locator('#recap-top-sites li .name')).toHaveText([/^wikipedia\.org/]);
  await expect(page.locator('#recap-top-searches li .name')).toHaveText([/^astronomia amatoriale/]);

  // Monthly table shows 3 months (newest first).
  await expect(page.locator('#recap-months-body tr')).toHaveCount(3);
  await expect(page.locator('#recap-months-body tr').first()).toHaveAttribute('data-ym', '2025-02');

  // Compact LLM copy & Markdown export.
  await page.evaluate(() => {
    window.copiedText = null;
    navigator.clipboard.writeText = async (text) => {
      window.copiedText = text;
    };
  });
  await page.click('#recap-copy-llm');
  await expect(page.locator('#recap-status')).toHaveText('Sintesi copiata negli appunti per LLM');
  const copied = await page.evaluate(() => window.copiedText);
  expect(copied).toContain('# Recap attività online — Tutti gli anni');
  expect(copied).toContain('**Canale Costante**: 3 mesi');
  expect(copied).toContain('astronomia amatoriale');

  const [mdDownload] = await Promise.all([page.waitForEvent('download'), page.click('#recap-export-md')]);
  expect(mdDownload.suggestedFilename()).toBe('diario-recap-tutti-gli-anni.md');
  const mdText = await readFile(await mdDownload.path(), 'utf8');
  expect(mdText).toBe(copied);

  // Structured monthly JSON pack export.
  const [packDownload] = await Promise.all([page.waitForEvent('download'), page.click('#recap-export-pack')]);
  expect(packDownload.suggestedFilename()).toBe('diario-recap-mesi-tutti-gli-anni.json');
  const pack = JSON.parse(await readFile(await packDownload.path(), 'utf8'));
  expect(pack.format).toBe('diario-attivita-recap-mensile');
  expect(pack.months.map((m) => m.ym)).toEqual(['2024-10', '2025-01', '2025-02']);

  // Single-month Markdown export from the table.
  const [monthDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#recap-months-body tr[data-ym="2025-02"] button[data-action="download-month"]'),
  ]);
  expect(monthDownload.suggestedFilename()).toBe('diario-recap-mese-2025-02.md');
  const monthMd = await readFile(await monthDownload.path(), 'utf8');
  expect(monthMd).toContain('# Dossier mensile — febbraio 2025 (2025-02)');
  expect(monthMd).toContain('Canale Picco');

  // Drill down into 2025 by clicking the year button.
  await page.click('#recap-years-body button[data-year="2025"]');
  await expect(page.locator('#recap-scope')).toHaveValue('2025');
  await expect(page.locator('#recap-stat-total')).toHaveText('2 h 00 min');
  await expect(page.locator('#recap-months-body tr')).toHaveCount(2);

  // Return to all years and toggle off "includi stime": the estimated 2024 video disappears.
  await page.selectOption('#recap-scope', 'all');
  await expect(page.locator('#recap-stat-total')).toHaveText('2 h 20 min');
  await page.uncheck('#recap-include-estimates');
  await expect(page.locator('#recap-stat-total')).toHaveText('2 h 00 min');
  await expect(page.locator('#recap-years-body tr')).toHaveCount(1);

  expect(errors).toEqual([]);
});
