import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

import {
  buildSearchIndex,
  buildSearchParams,
  classifySessionKind,
  exploreStateToSearchUrl,
  exportSearchResults,
  fold,
  highlightParts,
  parseSearchParams,
  parseSearchQuery,
  searchItems,
} from '../shared/search.js';
import { localDay } from '../shared/utils.js';

function makeSession(id, atParts, sec, extra = {}) {
  const start = new Date(...atParts).getTime();
  const end = start + sec * 1000;
  return {
    id,
    start,
    end,
    durationSec: sec,
    day: localDay(start),
    device: 'pc',
    source: 'tab',
    url: `https://example.test/${id}`,
    domain: 'example.test',
    title: `Pagina ${id}`,
    mode: 'foreground',
    timePrecision: 'exact',
    estimated: false,
    category: 'altro',
    categorySource: 'default',
    yt: null,
    search: null,
    updatedAt: end,
    ...extra,
  };
}

function makeVideo(id, atParts, sec, videoId, title, channel, extra = {}) {
  const isShort = extra.isShort ?? false;
  const isMusic = extra.isMusic ?? false;
  const { isShort: _s, isMusic: _m, watchedSec, videoDurationSec, channelUrl, ...rest } = extra;
  const host = isMusic ? 'music.youtube.com' : 'www.youtube.com';
  const url = isShort ? `https://www.youtube.com/shorts/${videoId}` : `https://${host}/watch?v=${videoId}`;
  return makeSession(id, atParts, sec, {
    source: 'takeout',
    device: 'unknown',
    estimated: true,
    url,
    domain: isMusic ? 'music.youtube.com' : 'youtube.com',
    title,
    category: isMusic ? 'musica e podcast' : 'intrattenimento',
    yt: {
      videoId,
      channel,
      channelUrl: channelUrl ?? (channel ? `/@${channel.toLowerCase().replace(/\s+/g, '')}` : null),
      isShort,
      videoDurationSec: videoDurationSec ?? null,
      watchedSec: watchedSec !== undefined ? watchedSec : null,
      maxPositionSec: null,
    },
    ...rest,
  });
}

function sampleDataset() {
  return [
    // Rewatched video across 2023 (Takeout, no channel in backfill? Here Takeout has channel) and 2026 (PC live).
    makeVideo('v1-old', [2023, 4, 10, 22, 30], 900, 'vid00000001', 'La città di Roma antica', 'Storia Viva', {
      category: 'studio',
      source: 'takeout',
      device: 'unknown',
      estimated: true,
    }),
    makeVideo('v1-new', [2026, 10, 20, 21, 15], 1200, 'vid00000001', 'La città di Roma antica', null, {
      category: 'studio',
      source: 'youtube',
      device: 'pc',
      estimated: false,
      watchedSec: 1100,
      videoDurationSec: 1500,
    }),
    // Short on phone
    makeVideo('v2-short', [2026, 10, 25, 13, 5], 30, 'vid00000002', 'Trucco rapido JavaScript', 'Dev Flash', {
      isShort: true,
      source: 'yt_account',
      device: 'phone',
      estimated: true,
      category: 'lavoro',
    }),
    // YouTube Music in background
    makeVideo('v3-music', [2025, 6, 15, 10, 0], 240, 'vid00000003', 'Notturno Op. 9 No. 2', 'Chopin Classic', {
      isMusic: true,
      mode: 'background_audio',
      source: 'youtube',
      device: 'pc',
      estimated: false,
      watchedSec: 240,
    }),
    // Video without channel (e.g. removed channel / Chrome backfill)
    makeVideo('v4-noch', [2024, 1, 2, 1, 20], 400, 'vid00000004', 'Documentario sulle stelle', null, {
      source: 'backfill',
      device: 'pc',
      category: 'non classificato',
    }),
    // YouTube search
    makeSession('s-yt-search', [2026, 10, 25, 12, 0], 0, {
      source: 'takeout',
      url: 'https://www.youtube.com/results?search_query=storia+romana',
      domain: 'youtube.com',
      title: 'YouTube · ricerca: storia romana',
      search: { engine: 'youtube', query: 'storia romana' },
      category: 'studio',
    }),
    // Google search
    makeSession('s-google', [2026, 10, 24, 9, 0], 0, {
      source: 'tab',
      url: 'https://www.google.com/search?q=ricetta+carbonara',
      domain: 'google.com',
      title: 'ricetta carbonara - Cerca con Google',
      search: { engine: 'google', query: 'ricetta carbonara' },
      category: 'altro',
    }),
    // Regular web page
    makeSession('p-wiki', [2026, 10, 26, 15, 0], 600, {
      source: 'tab',
      url: 'https://it.wikipedia.org/wiki/Impero_romano',
      domain: 'it.wikipedia.org',
      title: 'Impero romano - Wikipedia',
      category: 'studio',
    }),
  ];
}

const NOW = new Date(2026, 10, 28, 12, 0).getTime();

test('fold normalizes accents and case while preserving ASCII fast path', () => {
  assert.equal(fold('Città & Caffè'), 'citta & caffe');
  assert.equal(fold('Perché È Così'), 'perche e cosi');
  assert.equal(fold('Hello World 123'), 'hello world 123');
  assert.equal(fold(null), '');
});

test('classifySessionKind distinguishes video, short, music, searches, and pages', () => {
  const data = sampleDataset();
  assert.equal(classifySessionKind(data[0]), 'yt_video');
  assert.equal(classifySessionKind(data[2]), 'yt_short');
  assert.equal(classifySessionKind(data[3]), 'yt_music');
  assert.equal(classifySessionKind(data[5]), 'search_yt');
  assert.equal(classifySessionKind(data[6]), 'search_google');
  assert.equal(classifySessionKind(data[7]), 'page');
});

test('buildSearchIndex deduplicates unique videos, enriches missing metadata, and preserves all watch dates', () => {
  const sessions = sampleDataset();
  const ytMeta = [{ videoId: 'vid00000004', title: 'Documentario sulle stelle', channel: 'Astro Lab', channelUrl: '/@astrolab' }];
  const index = buildSearchIndex(sessions, { ytMeta, now: NOW });

  assert.equal(index.videoEntries.length, 4);
  assert.equal(index.sessionEntries.length, 8);

  const rewatched = index.videoEntries.find((v) => v.videoId === 'vid00000001');
  assert.equal(rewatched.watchCount, 2);
  // Channel recovered from older Takeout session even though newer session had channel: null
  assert.equal(rewatched.channel, 'Storia Viva');
  // Duration combines Takeout (900) + PC live watchedSec (1100)
  assert.equal(rewatched.durationSec, 2000);
  // Has a measured watch so estimated is false
  assert.equal(rewatched.estimated, false);
  assert.deepEqual(rewatched.years, ['2023', '2026']);
  assert.ok(rewatched.devices.includes('pc') && rewatched.devices.includes('unknown'));
  assert.ok(rewatched.sources.includes('takeout') && rewatched.sources.includes('youtube'));

  // Session entry for v1-new also gets enriched channel from aggregation
  const newSession = index.sessionEntries.find((s) => s.id === 'v1-new');
  assert.equal(newSession.channel, 'Storia Viva');
  assert.equal(newSession.watchCount, 2);

  // ytMeta fills channel for v4-noch
  const astro = index.videoEntries.find((v) => v.videoId === 'vid00000004');
  assert.equal(astro.channel, 'Astro Lab');
  assert.equal(astro.channelUrl, 'https://www.youtube.com/@astrolab');

  // Facets smart counts
  assert.equal(index.facets.smartCounts.yt_all, 4);
  assert.equal(index.facets.smartCounts.yt_video, 2);
  assert.equal(index.facets.smartCounts.yt_short, 1);
  assert.equal(index.facets.smartCounts.yt_music, 1);
  assert.equal(index.facets.smartCounts.rewatched, 1);
  assert.equal(index.facets.smartCounts.searches, 2);
  assert.equal(index.facets.smartCounts.all, 8);
});

test('Everything-style operators: AND, OR, NOT, quotes, wildcards, case, whole-word, regex, and diacritics', () => {
  const index = buildSearchIndex(sampleDataset(), { now: NOW });
  const vids = index.videoEntries;

  // Diacritic-insensitive matching: "citta" matches "La città di Roma antica"
  assert.deepEqual(
    searchItems(vids, 'citta roma', { now: NOW }).results.map((r) => r.videoId),
    ['vid00000001'],
  );

  // OR with | and OR keyword
  assert.deepEqual(
    searchItems(vids, 'javascript | chopin', { now: NOW }).results.map((r) => r.videoId),
    ['vid00000002', 'vid00000003'],
  );
  assert.deepEqual(
    searchItems(vids, 'roma OR stelle', { now: NOW }).results.map((r) => r.videoId),
    ['vid00000001', 'vid00000004'],
  );

  // Inline OR group (prefix match "Storia Viva" scores higher than mid-word "Dev Flash")
  assert.deepEqual(
    searchItems(vids, 'canale:storia|canale:flash', { now: NOW }).results.map((r) => r.videoId),
    ['vid00000001', 'vid00000002'],
  );

  // Negation with - and !
  assert.deepEqual(
    searchItems(vids, '-tipo:short !tipo:music', { now: NOW }).results.map((r) => r.videoId),
    ['vid00000001', 'vid00000004'],
  );

  // Exact phrase with quotes
  assert.equal(searchItems(vids, '"roma antica"', { now: NOW }).totalMatches, 1);
  assert.equal(searchItems(vids, '"antica roma"', { now: NOW }).totalMatches, 0);

  // Quoted value after field operator
  assert.deepEqual(
    searchItems(vids, 'canale:"Storia Viva"', { now: NOW }).results.map((r) => r.videoId),
    ['vid00000001'],
  );
  assert.equal(searchItems(vids, '-canale:"Storia Viva"', { now: NOW }).totalMatches, 3);

  // Wildcards
  assert.deepEqual(
    searchItems(vids, 'doc*stelle', { now: NOW }).results.map((r) => r.videoId),
    ['vid00000004'],
  );

  // Case sensitivity
  assert.equal(searchItems(vids, 'JavaScript', { matchCase: true, now: NOW }).totalMatches, 1);
  assert.equal(searchItems(vids, 'javascript', { matchCase: true, now: NOW }).totalMatches, 0);

  // Whole word
  assert.equal(searchItems(vids, 'roma', { wholeWord: true, now: NOW }).totalMatches, 1);
  assert.equal(searchItems(vids, 'rom', { wholeWord: true, now: NOW }).totalMatches, 0);

  // Regex mode and inline regex:
  assert.deepEqual(
    searchItems(vids, 'Op\\.\\s*\\d+', { regex: true, now: NOW }).results.map((r) => r.videoId),
    ['vid00000003'],
  );
  assert.deepEqual(
    searchItems(vids, 'regex:^La\\s+citt', { now: NOW }).results.map((r) => r.videoId),
    ['vid00000001'],
  );

  // Invalid regex returns clean error without throwing
  const bad = searchItems(vids, '[unclosed', { regex: true, now: NOW });
  assert.ok(bad.error);
  assert.equal(bad.totalMatches, 0);
});

test('domain operators: date/year, hour, duration, views, device, source, category, id, type/is', () => {
  const index = buildSearchIndex(sampleDataset(), { now: NOW });
  const vids = index.videoEntries;
  const all = index.sessionEntries;

  // Date: unique video watched in 2023 AND 2026 matches BOTH data:2023 and data:2026!
  assert.deepEqual(
    searchItems(vids, 'data:2023', { now: NOW }).results.map((r) => r.videoId),
    ['vid00000001'],
  );
  assert.deepEqual(
    searchItems(vids, 'dal:2026-01-01', { now: NOW }).results.map((r) => r.videoId),
    ['vid00000002', 'vid00000001'],
  );
  assert.deepEqual(
    searchItems(vids, 'al:2024', { now: NOW }).results.map((r) => r.videoId),
    ['vid00000001', 'vid00000004'],
  );

  // Hour wrap-around (22:00 to 02:00) matches 22:30 (v1-old) and 01:20 (v4-noch)
  assert.deepEqual(
    searchItems(vids, 'ore:22-2', { now: NOW }).results.map((r) => r.videoId),
    ['vid00000001', 'vid00000004'],
  );

  // Duration with units
  assert.deepEqual(
    searchItems(vids, 'durata:>=10m', { now: NOW }).results.map((r) => r.videoId),
    ['vid00000001'],
  );
  assert.deepEqual(
    searchItems(vids, 'dur:<60s', { now: NOW }).results.map((r) => r.videoId),
    ['vid00000002'],
  );

  // Watch count (views / volte)
  assert.deepEqual(
    searchItems(vids, 'volte:>=2', { now: NOW }).results.map((r) => r.videoId),
    ['vid00000001'],
  );

  // Device and source
  assert.deepEqual(
    searchItems(vids, 'dispositivo:telefono', { now: NOW }).results.map((r) => r.videoId),
    ['vid00000002'],
  );
  assert.deepEqual(
    searchItems(vids, 'fonte:takeout', { now: NOW }).results.map((r) => r.videoId),
    ['vid00000001'],
  );

  // Category, videoId, and flags (is:sottofondo, is:rivisto, is:senzacanale, is:misurata)
  assert.deepEqual(
    searchItems(vids, 'cat:studio', { now: NOW }).results.map((r) => r.videoId),
    ['vid00000001'],
  );
  assert.deepEqual(
    searchItems(vids, 'id:vid00000003', { now: NOW }).results.map((r) => r.videoId),
    ['vid00000003'],
  );
  assert.deepEqual(
    searchItems(vids, 'is:sottofondo', { now: NOW }).results.map((r) => r.videoId),
    ['vid00000003'],
  );
  assert.deepEqual(
    searchItems(vids, 'is:senzacanale', { now: NOW }).results.map((r) => r.videoId),
    ['vid00000004'],
  );
  assert.deepEqual(
    searchItems(vids, 'is:misurata', { now: NOW }).results.map((r) => r.videoId),
    ['vid00000001', 'vid00000003'],
  );

  // Full sessions mode: site + searches + pages
  assert.deepEqual(
    searchItems(all, 'sito:wikipedia.org', { smartView: 'all', now: NOW }).results.map((r) => r.id),
    ['p-wiki'],
  );
  assert.deepEqual(
    searchItems(all, 'ricerca:carbonara', { smartView: 'all', now: NOW }).results.map((r) => r.id),
    ['s-google'],
  );
  assert.deepEqual(
    searchItems(all, 'tipo:ricerca_yt', { smartView: 'all', now: NOW }).results.map((r) => r.id),
    ['s-yt-search'],
  );
});

test('sidebar facet scopes, sorting, and grouping work accurately', () => {
  const index = buildSearchIndex(sampleDataset(), { now: NOW });
  const vids = index.videoEntries;

  // Scope by year and channel
  assert.deepEqual(
    searchItems(vids, '', { scopeYear: '2025', now: NOW }).results.map((r) => r.videoId),
    ['vid00000003'],
  );
  assert.deepEqual(
    searchItems(vids, '', { scopeChannel: 'storia viva', now: NOW }).results.map((r) => r.videoId),
    ['vid00000001'],
  );

  // Sort by duration desc and title asc
  assert.deepEqual(
    searchItems(vids, '', { sortBy: 'duration', sortDir: 'desc', now: NOW }).results.map((r) => r.videoId),
    ['vid00000001', 'vid00000004', 'vid00000003', 'vid00000002'],
  );
  assert.deepEqual(
    searchItems(vids, '', { sortBy: 'title', sortDir: 'asc', now: NOW }).results.map((r) => r.videoId),
    ['vid00000004', 'vid00000001', 'vid00000003', 'vid00000002'],
  );

  // Grouping by year (newest year first)
  const grouped = searchItems(vids, '', { groupBy: 'year', now: NOW });
  assert.deepEqual(
    grouped.groups.map((g) => g.key),
    ['2026', '2025', '2024'],
  );
});

test('highlightParts safely splits diacritic-folded matches and merges overlaps', () => {
  const parts = highlightParts('La città di Roma antica', ['citta', 'roma'], false);
  assert.deepEqual(parts, [
    { text: 'La ', hit: false },
    { text: 'città', hit: true },
    { text: ' di ', hit: false },
    { text: 'Roma', hit: true },
    { text: ' antica', hit: false },
  ]);

  const parsed = parseSearchQuery('titolo:"roma antica" -tipo:short');
  assert.deepEqual(parsed.highlightTerms, ['roma antica']);
});

test('exportSearchResults produces formula-safe CSV, valid JSON, Markdown, and LLM text for all rows', () => {
  const sessions = [
    makeVideo('f1', [2026, 5, 1, 10, 0], 180, 'vidFormula1', '=SUM(A1:A2), "quote"', 'Canale X'),
  ];
  const index = buildSearchIndex(sessions, { now: NOW });

  const csv = exportSearchResults(index.videoEntries, 'csv', { now: NOW });
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.ok(csv.includes(`"'=SUM(A1:A2), ""quote"""`));
  assert.ok(csv.includes('vidFormula1'));

  const json = JSON.parse(exportSearchResults(index.videoEntries, 'json', { query: 'test', mode: 'videos', now: NOW }));
  assert.equal(json.count, 1);
  assert.equal(json.query, 'test');
  assert.equal(json.items[0].videoId, 'vidFormula1');

  const md = exportSearchResults(index.videoEntries, 'markdown', { now: NOW });
  assert.ok(md.includes('https://www.youtube.com/watch?v=vidFormula1'));
  assert.ok(md.includes('Canale X'));

  const llm = exportSearchResults(index.videoEntries, 'llm', { query: 'test', mode: 'videos', now: NOW });
  assert.ok(llm.includes('# Risultati ricerca archivio YouTube e attività'));
  assert.ok(llm.includes('Canale X'));
});

test('URL search params round-trip and Esplora handoff translates filters cleanly', () => {
  const state = {
    q: 'canale:"Storia Viva" -short',
    mode: 'sessions',
    smartView: 'yt_all',
    scopeYear: null,
    scopeMonth: '2024-05',
    scopeChannel: 'Storia Viva',
    scopeCategory: 'studio',
    deviceFilter: 'pc',
    sourceFilter: 'takeout',
    onlyMeasured: true,
    onlyRewatched: true,
    sortBy: 'duration',
    sortDir: 'asc',
    groupBy: 'channel',
  };
  const qs = buildSearchParams(state);
  assert.deepEqual(parseSearchParams(qs), state);

  const url = exploreStateToSearchUrl({
    filters: {
      text: 'lasagne',
      type: 'video',
      channel: 'Cucina Facile',
      category: 'intrattenimento',
      device: 'phone',
      from: '2025-01-01',
      to: '2025-12-31',
      hourFrom: 20,
      hourTo: 23,
      minDurationSec: 300,
    },
  });
  assert.ok(url.startsWith('search.html?'));
  const parsed = parseSearchParams(url.slice('search.html?'.length));
  assert.equal(parsed.smartView, 'yt_video');
  assert.equal(parsed.scopeChannel, 'Cucina Facile');
  assert.equal(parsed.scopeCategory, 'intrattenimento');
  assert.equal(parsed.deviceFilter, 'phone');
  assert.ok(parsed.q.includes('lasagne'));
  assert.ok(parsed.q.includes('dal:2025-01-01'));
  assert.ok(parsed.q.includes('al:2025-12-31'));
  assert.ok(parsed.q.includes('ore:20-23'));
  assert.ok(parsed.q.includes('durata:>=300s'));
});

test('performance: indexing and searching 20,000 YouTube watch sessions stays fast', () => {
  const channels = ['Canale Storia', 'Tech Lab', 'Musica Classica', 'Cucina Casa', 'Scienza Facile', 'Podcast Italia'];
  const topics = ['storia', 'fisica', 'javascript', 'ricetta', 'chitarra', 'astronomia', 'cinema', 'viaggi'];
  const sessions = [];
  const baseMs = new Date(2020, 0, 1, 10, 0).getTime();

  for (let i = 0; i < 20_000; i++) {
    const vidIndex = i % 15_000; // 15,000 unique videos, 5,000 rewatches
    const start = baseMs + i * 3600_000;
    const ch = channels[vidIndex % channels.length];
    const topic = topics[vidIndex % topics.length];
    sessions.push({
      id: `takeout-${i}`,
      start,
      end: start + 600_000,
      durationSec: 600,
      day: localDay(start),
      device: 'unknown',
      source: 'takeout',
      url: `https://www.youtube.com/watch?v=vid${String(vidIndex).padStart(8, '0')}`,
      domain: 'youtube.com',
      title: `Episodio ${vidIndex}: guida completa su ${topic}`,
      mode: 'foreground',
      timePrecision: 'exact',
      estimated: true,
      category: 'intrattenimento',
      categorySource: 'rule',
      yt: {
        videoId: `vid${String(vidIndex).padStart(8, '0')}`,
        channel: ch,
        channelUrl: null,
        isShort: false,
        videoDurationSec: null,
        watchedSec: null,
        maxPositionSec: null,
      },
      search: null,
      updatedAt: start,
    });
  }

  const tBuild0 = performance.now();
  const index = buildSearchIndex(sessions, { now: NOW });
  const buildMs = performance.now() - tBuild0;
  assert.equal(index.videoEntries.length, 15_000);
  assert.equal(index.sessionEntries.length, 20_000);
  assert.ok(buildMs < 2000, `buildSearchIndex took ${buildMs.toFixed(1)} ms`);

  const tSearch0 = performance.now();
  const res = searchItems(index.videoEntries, 'storia canale:"Canale Storia" volte:>=2 -cinema', { now: NOW });
  const searchMs = performance.now() - tSearch0;
  assert.ok(res.totalMatches > 0);
  assert.ok(searchMs < 300, `searchItems took ${searchMs.toFixed(1)} ms`);
});
