// Unit tests for dashboard/recap-model.js: pure yearly and all-time recap calculations,
// persistent channel ranking, monthly breakdown, stacked chart data, and LLM exports.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  availableYears,
  buildMonthLlmText,
  buildMonthlyPackJson,
  buildRecapLlmText,
  computeRecap,
  coverageText,
  formatItalianDay,
  formatMonthLabel,
  monthlyCategoryStack,
  parseRecapQuery,
  recapFileName,
  recapQuery,
} from '../dashboard/recap-model.js';
import { computeDaySummary } from '../background/summary.js';
import { LLM_CONTEXT_LINES } from '../background/journal.js';
import { localDay } from '../shared/utils.js';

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
    title: `Titolo ${id}`,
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
  const { watchedSec: _drop, isShort = false, ...rest } = fields;
  return makeSession(id, start, minutes, {
    source: 'youtube',
    domain: 'youtube.com',
    url: isShort ? `https://www.youtube.com/shorts/${videoId}` : `https://www.youtube.com/watch?v=${videoId}`,
    title: `Video ${videoId}`,
    category: 'intrattenimento',
    yt: {
      videoId,
      channel,
      channelUrl: `/@${channel.toLowerCase().replace(/\s+/g, '-')}`,
      isShort,
      videoDurationSec: minutes * 60,
      watchedSec,
      maxPositionSec: watchedSec ?? 0,
    },
    ...rest,
  });
}

function makeSearch(id, start, engine, query, fields = {}) {
  return makeSession(id, start, 0, {
    durationSec: 0,
    domain: engine === 'youtube' ? 'youtube.com' : 'google.com',
    url:
      engine === 'youtube'
        ? `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`
        : `https://www.google.com/search?q=${encodeURIComponent(query)}`,
    title: query,
    search: { engine, query },
    ...fields,
  });
}

test('parseRecapQuery, recapQuery, availableYears and formatting helpers', () => {
  assert.deepEqual(parseRecapQuery(''), { scope: 'all' });
  assert.deepEqual(parseRecapQuery('anno=2025'), { scope: '2025' });
  assert.deepEqual(parseRecapQuery('anno=invalid'), { scope: 'all' });
  assert.equal(recapQuery('all'), '');
  assert.equal(recapQuery('2024'), 'anno=2024');
  assert.deepEqual(availableYears(['2024-03-05', '2026-11-29', '2025-07-01', '2025-08-01', 'bad', null]), [
    '2026',
    '2025',
    '2024',
  ]);
  assert.equal(formatItalianDay('2024-03-05'), '05/03/2024');
  assert.equal(formatMonthLabel('2026-11'), 'novembre 2026');
  assert.equal(recapFileName('all', 'summary', 'md'), 'diario-recap-tutti-gli-anni.md');
  assert.equal(recapFileName('2025', 'pack', 'json'), 'diario-recap-mesi-2025.json');
  assert.equal(recapFileName('2025-08', 'month', 'md'), 'diario-recap-mese-2025-08.md');
});

test('computeRecap aggregates multi-year data, ranks persistent channels by active months, and matches computeDaySummary', () => {
  // Channel "Costante": 1 video in 3 distinct months (2024-11, 2025-01, 2025-02) -> 3 months, 3 videos
  // Channel "Fiammata": 5 videos all in a single month (2025-02) -> 1 month, 5 videos
  const sessions = [
    makeVideo('v1', at(2024, 10, 10, 21, 0), 20, 'vid00000001', 'Costante', {
      source: 'takeout',
      device: 'unknown',
      estimated: true,
      watchedSec: null,
      title: 'Episodio 1',
    }),
    makeVideo('v2', at(2025, 0, 12, 20, 0), 30, 'vid00000002', 'Costante', { title: 'Episodio 2' }),
    makeVideo('v3', at(2025, 1, 5, 20, 0), 15, 'vid00000003', 'Costante', { title: 'Episodio 3' }),
    makeVideo('v4', at(2025, 1, 6, 19, 0), 10, 'vid00000004', 'Fiammata', { title: 'Clip 1' }),
    makeVideo('v5', at(2025, 1, 6, 19, 15), 10, 'vid00000005', 'Fiammata', { title: 'Clip 2' }),
    makeVideo('v6', at(2025, 1, 6, 19, 30), 10, 'vid00000006', 'Fiammata', { title: 'Clip 3' }),
    makeVideo('v7', at(2025, 1, 7, 19, 0), 10, 'vid00000007', 'Fiammata', { title: 'Clip 4' }),
    makeVideo('v8', at(2025, 1, 7, 19, 15), 1, 'shr00000001', 'Fiammata', { isShort: true, title: 'Short 1' }),
    makeSearch('q1', at(2025, 1, 7, 20, 0), 'youtube', 'storia romana'),
    makeSearch('q2', at(2025, 1, 8, 20, 0), 'youtube', 'Storia Romana'),
    makeSearch('q3', at(2025, 1, 8, 20, 5), 'google', 'libri filosofia'),
    makeSession('s1', at(2025, 1, 8, 10, 0), 40, { domain: 'wikipedia.org', category: 'studio', title: 'Storia' }),
    makeSession('s2', at(2025, 1, 8, 11, 0), 10, { domain: 'google.com', category: 'altro' }),
  ];

  const recap = computeRecap(sessions, { scope: 'all', includeEstimates: true });

  assert.equal(recap.coverage.oldestDay, '2024-11-10');
  assert.equal(recap.coverage.newestDay, '2025-02-08');
  assert.equal(recap.coverage.activeYears, 2);
  assert.equal(recap.coverage.activeMonths, 3);
  assert.equal(recap.coverage.activeDays, 6);

  // Totals match the sum of computeDaySummary across all days.
  const days = [...new Set(sessions.map((s) => s.day))];
  const expectedTotalSec = days.reduce(
    (sum, d) => sum + computeDaySummary(d, sessions.filter((s) => s.day === d)).totalSec,
    0,
  );
  assert.equal(recap.totals.totalSec, expectedTotalSec);
  assert.equal(recap.totals.estimatedSec, 20 * 60);
  assert.equal(recap.totals.youtubeVideos, 7);
  assert.equal(recap.totals.youtubeShorts, 1);
  assert.equal(recap.totals.uniqueChannels, 2);
  assert.equal(recap.totals.totalSearches, 3);

  // Persistent channels rank by distinct active months first (Costante: 3 months beats Fiammata: 1 month).
  assert.equal(recap.persistentChannels[0].channel, 'Costante');
  assert.equal(recap.persistentChannels[0].activeMonths, 3);
  assert.equal(recap.persistentChannels[1].channel, 'Fiammata');
  assert.equal(recap.persistentChannels[1].activeMonths, 1);

  // Top channels by video count put Fiammata (5) before Costante (3).
  assert.equal(recap.topChannels[0].channel, 'Fiammata');
  assert.equal(recap.topChannels[0].videos, 5);
  assert.equal(recap.topChannels[1].channel, 'Costante');

  // Top sites exclude google.com and youtube.com, keeping wikipedia.org.
  assert.deepEqual(
    recap.topSites.map((s) => s.domain),
    ['wikipedia.org'],
  );

  // Searches are grouped case-insensitively per engine.
  assert.equal(recap.topSearches[0].query, 'storia romana');
  assert.equal(recap.topSearches[0].count, 2);

  // Years sorted newest first; months sorted oldest first.
  assert.deepEqual(
    recap.years.map((y) => y.year),
    ['2025', '2024'],
  );
  assert.deepEqual(
    recap.months.map((m) => m.ym),
    ['2024-11', '2025-01', '2025-02'],
  );

  // Scope filter for a single year.
  const only2024 = computeRecap(sessions, { scope: '2024', includeEstimates: true });
  assert.equal(only2024.coverage.activeYears, 1);
  assert.equal(only2024.coverage.activeMonths, 1);
  assert.equal(only2024.totals.youtubeVideos, 1);

  // includeEstimates: false drops the estimated Takeout video in 2024.
  const noEst = computeRecap(sessions, { scope: 'all', includeEstimates: false });
  assert.equal(noEst.coverage.oldestDay, '2025-01-12');
  assert.equal(noEst.totals.estimatedSec, 0);
  assert.equal(noEst.totals.youtubeVideos, 6);
});

test('monthlyCategoryStack and LLM exports produce compact, well-structured outputs', () => {
  const sessions = [
    makeVideo('v1', at(2025, 0, 10, 20, 0), 30, 'vid11111111', 'Divulgazione', { title: 'Come funziona un razzo' }),
    makeSession('s1', at(2025, 1, 10, 10, 0), 60, { domain: 'docs.python.org', category: 'studio', title: 'Python Docs' }),
    makeSearch('q1', at(2025, 1, 10, 11, 0), 'youtube', 'razzi orbitali'),
  ];
  const recap = computeRecap(sessions, { scope: '2025', includeEstimates: true });
  const stack = monthlyCategoryStack(recap.months, new Map(), { singleYear: true });
  assert.deepEqual(stack.labels, ['gen', 'feb']);
  assert.equal(stack.datasets[0].category, 'studio');
  assert.deepEqual(stack.datasets[0].sec, [0, 3600]);
  assert.equal(stack.datasets[1].category, 'intrattenimento');
  assert.deepEqual(stack.datasets[1].sec, [1800, 0]);

  assert.match(coverageText(recap.coverage), /^Dati dal 10\/01\/2025 al 10\/02\/2025/);

  const summaryMd = buildRecapLlmText(recap);
  assert.ok(summaryMd.startsWith(LLM_CONTEXT_LINES[0]));
  assert.ok(summaryMd.includes('# Recap attività online — Anno 2025'));
  assert.ok(summaryMd.includes('**Divulgazione**'));
  assert.ok(summaryMd.includes('**docs.python.org**'));
  assert.ok(summaryMd.includes('"razzi orbitali"'));
  assert.ok(summaryMd.includes('## Sintesi mese per mese'));

  const monthMd = buildMonthLlmText(recap.months[0]);
  assert.ok(monthMd.includes('# Dossier mensile — gennaio 2025 (2025-01)'));
  assert.ok(monthMd.includes('Come funziona un razzo'));

  const pack = JSON.parse(buildMonthlyPackJson(recap, { now: at(2026, 11, 1, 12, 0) }));
  assert.equal(pack.format, 'diario-attivita-recap-mensile');
  assert.equal(pack.scope, '2025');
  assert.equal(pack.months.length, 2);
  assert.equal(pack.months[0].ym, '2025-01');
  assert.equal(pack.months[1].searchesList[0].query, 'razzi orbitali');
});
