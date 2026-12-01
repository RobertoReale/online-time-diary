import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  IGNORED_REASONS,
  IMPORTED_KINDS,
  detectTakeoutFile,
  parseYtWatch,
  parseYtSearch,
  parseGoogleSearch,
  parseChromeHistory,
  readTakeoutFile,
} from '../shared/takeout.js';
import { localDay } from '../shared/utils.js';

const fixtureText = (name) =>
  readFileSync(new URL(`./fixtures/takeout/${name}`, import.meta.url), 'utf8');
const fixture = (name) => JSON.parse(fixtureText(name));

// English and Italian variants of each kind: the file names differ as Takeout's do, so
// detection can only work from the content.
const FIXTURES = {
  'yt-watch': ['watch-history.json', 'cronologia-visualizzazioni.json'],
  'yt-search': ['search-history.json', 'cronologia-ricerche.json'],
  'google-search': ['MyActivity.json', 'LeMieAttivita.json'],
  'chrome-history': ['BrowserHistory.json', 'Cronologia.json'],
};

// --- detectTakeoutFile -----------------------------------------------------------------

for (const [kind, names] of Object.entries(FIXTURES)) {
  for (const name of names) {
    test(`detectTakeoutFile recognises ${name} as ${kind}`, () => {
      assert.equal(detectTakeoutFile(fixtureText(name)), kind);
    });
  }
}

// --- readTakeoutFile -------------------------------------------------------------------

const PARSER_OF = {
  'yt-watch': (text) => parseYtWatch(JSON.parse(text)),
  'yt-search': (text) => parseYtSearch(JSON.parse(text)),
  'google-search': (text) => parseGoogleSearch(JSON.parse(text)),
  'chrome-history': (text) => parseChromeHistory(JSON.parse(text)),
};

for (const [kind, names] of Object.entries(FIXTURES)) {
  for (const name of names) {
    test(`readTakeoutFile gives ${name} the kind and the events of its parser`, () => {
      const text = fixtureText(name);
      const read = readTakeoutFile(text);
      assert.equal(read.kind, kind);
      assert.ok(read.events.length > 0);
      assert.deepEqual(read.events, PARSER_OF[kind](text));
    });
  }
}

test('readTakeoutFile: an HTML export, an unknown file and a non-string have no events', () => {
  assert.deepEqual(readTakeoutFile('<!DOCTYPE html><html></html>'), { kind: 'html', events: [] });
  assert.deepEqual(readTakeoutFile('{"a": 1}'), { kind: 'unknown', events: [] });
  assert.deepEqual(readTakeoutFile('not json'), { kind: 'unknown', events: [] });
  assert.deepEqual(readTakeoutFile(undefined), { kind: 'unknown', events: [] });
});

test('detectTakeoutFile reads the content, not the titles or the header', () => {
  // Titles and header claim "watched", the links are searches: the links decide.
  const records = fixture('search-history.json').map((r) => ({
    ...r,
    header: 'YouTube Music',
    title: `Watched ${r.title}`,
  }));
  assert.equal(detectTakeoutFile(JSON.stringify(records)), 'yt-search');
});

test('detectTakeoutFile: HTML exports are html, with or without a BOM or leading blanks', () => {
  assert.equal(detectTakeoutFile('<!DOCTYPE html><html><body>x</body></html>'), 'html');
  assert.equal(detectTakeoutFile('\uFEFF\n  <html><head></head></html>'), 'html');
});

test('detectTakeoutFile accepts a JSON file that starts with a BOM', () => {
  assert.equal(detectTakeoutFile(`\uFEFF${fixtureText('watch-history.json')}`), 'yt-watch');
});

test('detectTakeoutFile: anything else is unknown', () => {
  const otherLinks = [1, 2, 3].map((n) => ({
    header: 'Chrome',
    title: `Visited Invented Page ${n}`,
    titleUrl: `https://site-${n}.test/`,
    time: '2026-11-29T08:00:00.000Z',
  }));
  for (const text of [
    'not json at all',
    '',
    '[]',
    '{}',
    '{"Browser History": "not an array"}',
    '"a string"',
    '[1, 2, 3]',
    JSON.stringify([{ title: 'x', titleUrl: 'https://www.youtube.com/watch?v=abc' }]),
    JSON.stringify(otherLinks),
  ]) {
    assert.equal(detectTakeoutFile(text), 'unknown', text.slice(0, 60));
  }
  assert.equal(detectTakeoutFile(null), 'unknown');
});

test('detectTakeoutFile needs more than half of the linked records to be of the kind', () => {
  const watch = fixture('watch-history.json').filter((r) => r.titleUrl); // 4 video links
  const others = [1, 2, 3, 4].map((n) => ({
    header: 'YouTube',
    title: `Visited ${n}`,
    titleUrl: `https://site-${n}.test/`,
    time: '2026-11-29T08:00:00.000Z',
  }));
  assert.equal(detectTakeoutFile(JSON.stringify([...watch, ...others])), 'unknown');
  assert.equal(detectTakeoutFile(JSON.stringify([...watch, ...others.slice(1)])), 'yt-watch');
});

// --- the YouTube activity log ("My Activity" → YouTube, PLAN.md task M9.5) ---------------

/** `n` records of the activity log, all of the same shape, invented titles. */
function activityRecords(n, { title, titleUrl, details }) {
  return Array.from({ length: n }, (_, i) => ({
    header: 'YouTube',
    title: `${title} ${i}`,
    titleUrl: titleUrl(i),
    ...(details ? { details } : {}),
    products: ['YouTube'],
    time: new Date(2026, 10, 20, 10, 0, i).toISOString(),
  }));
}

const videoLink = (i) => `https://www.youtube.com/watch?v=vid${String(i).padStart(8, '0')}`;
const AD_DETAILS = [{ name: 'From Google Ads' }];

test('detectTakeoutFile: video links mixed with searches or subscriptions are the activity log', () => {
  const watched = activityRecords(30, { title: 'Watched Invented Video', titleUrl: videoLink });
  const liked = activityRecords(20, { title: 'Liked Invented Video', titleUrl: videoLink });
  const searched = activityRecords(5, {
    title: 'Searched for invented query',
    titleUrl: (i) => `https://www.youtube.com/results?search_query=invented+${i}`,
  });
  const subscribed = activityRecords(5, {
    title: 'Subscribed to Invented Channel',
    titleUrl: (i) => `https://www.youtube.com/channel/UCinvented${i}`,
  });
  assert.equal(detectTakeoutFile(JSON.stringify([...watched, ...liked, ...searched, ...subscribed])), 'yt-activity');
  // Either sign is enough: the log of an account with search history paused has no searches.
  assert.equal(detectTakeoutFile(JSON.stringify([...watched, ...liked, ...searched])), 'yt-activity');
  assert.equal(detectTakeoutFile(JSON.stringify([...watched, ...liked, ...subscribed])), 'yt-activity');
  // The titles play no part: the same log in Italian.
  const italian = [...watched, ...liked, ...searched].map((r, i) => ({ ...r, title: `Hai guardato ${i}` }));
  assert.equal(detectTakeoutFile(JSON.stringify(italian)), 'yt-activity');
  // Nothing of it is imported.
  assert.deepEqual(readTakeoutFile(JSON.stringify([...watched, ...searched])), { kind: 'yt-activity', events: [] });
});

test('detectTakeoutFile: a watch history stays yt-watch below 1 % of searches and channels, and with ads', () => {
  const searchAt = (i) => `https://www.youtube.com/results?search_query=invented+${i}`;
  const search = activityRecords(1, { title: 'Searched for invented query', titleUrl: searchAt });
  assert.equal(detectTakeoutFile(JSON.stringify([...activityRecords(199, { title: 'Watched', titleUrl: videoLink }), ...search])), 'yt-watch');
  assert.equal(detectTakeoutFile(JSON.stringify([...activityRecords(99, { title: 'Watched', titleUrl: videoLink }), ...search])), 'yt-activity');
  // Ads are not activities of the owner: a watch history holds them, whatever they link to.
  const ads = activityRecords(10, { title: 'Visited', titleUrl: searchAt, details: AD_DETAILS });
  assert.equal(detectTakeoutFile(JSON.stringify([...activityRecords(40, { title: 'Watched', titleUrl: videoLink }), ...ads])), 'yt-watch');
  // A search history holding ad videos is still a search history.
  const searches = activityRecords(40, { title: 'Searched for', titleUrl: searchAt });
  const adVideos = activityRecords(10, { title: 'Watched', titleUrl: videoLink, details: AD_DETAILS });
  assert.equal(detectTakeoutFile(JSON.stringify([...searches, ...adVideos])), 'yt-search');
});

test('every kind detectTakeoutFile gives is imported or ignored with a reason, never both', () => {
  const kinds = ['yt-watch', 'yt-search', 'google-search', 'chrome-history', 'yt-activity', 'html', 'unknown'];
  assert.deepEqual([...IMPORTED_KINDS].sort(), ['chrome-history', 'google-search', 'yt-search', 'yt-watch']);
  for (const kind of kinds) {
    const reason = IGNORED_REASONS[kind];
    assert.notEqual(IMPORTED_KINDS.includes(kind), typeof reason === 'string' && reason.length > 0, kind);
  }
  assert.deepEqual(Object.keys(IGNORED_REASONS).sort(), ['html', 'unknown', 'yt-activity']);
});

// --- parseYtWatch ----------------------------------------------------------------------

test('parseYtWatch: videos with id, exact time, channel and music flag', () => {
  const events = parseYtWatch(fixture('watch-history.json'));
  assert.deepEqual(events, [
    {
      kind: 'yt-watch',
      time: Date.parse('2026-11-29T21:15:03.123Z'),
      videoId: 'fakeVid0001',
      title: 'Invented Video About Teapots',
      channel: 'Invented Channel One',
      channelUrl: 'https://www.youtube.com/channel/UCfakechannel0001',
      music: false,
      sourceKey: `yt-watch|${Date.parse('2026-11-29T21:15:03.123Z')}|fakeVid0001`,
    },
    {
      kind: 'yt-watch',
      time: Date.parse('2026-11-28T09:30:45.500Z'),
      videoId: 'fakeSong001',
      title: 'Invented Song Title',
      channel: 'Invented Band - Topic',
      channelUrl: 'https://www.youtube.com/channel/UCfakechannel0002',
      music: true,
      sourceKey: `yt-watch|${Date.parse('2026-11-28T09:30:45.500Z')}|fakeSong001`,
    },
    {
      kind: 'yt-watch',
      time: Date.parse('2026-11-27T07:05:00.000Z'),
      videoId: 'fakeVid0002',
      // No known verb in front: the title is kept whole.
      title: 'https://www.youtube.com/watch?v=fakeVid0002',
      channel: null,
      channelUrl: null,
      music: false,
      sourceKey: `yt-watch|${Date.parse('2026-11-27T07:05:00.000Z')}|fakeVid0002`,
    },
  ]);
});

test('parseYtWatch skips ads and removed videos, in both languages', () => {
  for (const name of FIXTURES['yt-watch']) {
    const ids = parseYtWatch(fixture(name)).map((e) => e.videoId);
    assert.ok(!ids.includes('fakeAd00001'), `${name}: the ad is skipped`);
    assert.equal(ids.length, 3, `${name}: the removed video is skipped`);
  }
});

test('parseYtWatch strips "Hai guardato " from Italian titles', () => {
  const titles = parseYtWatch(fixture('cronologia-visualizzazioni.json')).map((e) => e.title);
  assert.deepEqual(titles, [
    'Video inventato sulle teiere',
    'Canzone inventata',
    'https://www.youtube.com/watch?v=fakeVid0002',
  ]);
});

test('parseYtWatch: the same history in two languages gives the same sourceKeys', () => {
  const keys = (name) => parseYtWatch(fixture(name)).map((e) => e.sourceKey);
  assert.deepEqual(keys('cronologia-visualizzazioni.json'), keys('watch-history.json'));
});

test('parseYtWatch keeps titles without a known verb, and only strips it at the start', () => {
  const record = (title) => ({
    header: 'YouTube',
    title,
    titleUrl: 'https://www.youtube.com/watch?v=fakeVid0009',
    time: '2026-11-29T10:00:00Z',
  });
  const titles = parseYtWatch([
    record('Vu Invented Title'),
    record('Not Watched Invented'),
    record('Watched Watched Twice'),
  ]).map((e) => e.title);
  assert.deepEqual(titles, ['Vu Invented Title', 'Not Watched Invented', 'Watched Twice']);
});

test('parseYtWatch reads Shorts links and skips non-video links and bad times', () => {
  const events = parseYtWatch([
    { header: 'YouTube', title: 'Watched S', titleUrl: 'https://www.youtube.com/shorts/fakeShort01', time: '2026-11-29T10:00:00Z' },
    { header: 'YouTube', title: 'Watched C', titleUrl: 'https://www.youtube.com/@invented', time: '2026-11-29T10:00:00Z' },
    { header: 'YouTube', title: 'Watched T', titleUrl: 'https://www.youtube.com/watch?v=fakeVid0003', time: 'not a time' },
    null,
  ]);
  assert.deepEqual(events.map((e) => e.videoId), ['fakeShort01']);
  assert.deepEqual(parseYtWatch('not an array'), []);
});

// --- parseYtSearch / parseGoogleSearch ---------------------------------------------------

test('parseYtSearch decodes + and %20 and reads the query from the link', () => {
  for (const name of FIXTURES['yt-search']) {
    assert.deepEqual(parseYtSearch(fixture(name)), [
      {
        kind: 'search',
        engine: 'youtube',
        query: 'invented teapot repair',
        time: Date.parse('2026-11-29T20:59:00.000Z'),
        sourceKey: `search|${Date.parse('2026-11-29T20:59:00.000Z')}|youtube:invented teapot repair`,
      },
      {
        kind: 'search',
        engine: 'youtube',
        query: 'made up song',
        time: Date.parse('2026-11-28T09:29:10.000Z'),
        sourceKey: `search|${Date.parse('2026-11-28T09:29:10.000Z')}|youtube:made up song`,
      },
      {
        kind: 'search',
        engine: 'youtube',
        query: 'caffè & tè',
        time: Date.parse('2026-11-27T12:00:00.000Z'),
        sourceKey: `search|${Date.parse('2026-11-27T12:00:00.000Z')}|youtube:caffè & tè`,
      },
    ], name);
  }
});

test('parseYtSearch never reads the query from the title', () => {
  const [event] = parseYtSearch([
    {
      header: 'YouTube',
      title: 'Searched for something else entirely',
      titleUrl: 'https://www.youtube.com/results?search_query=the+real+query',
      time: '2026-11-29T10:00:00Z',
    },
  ]);
  assert.equal(event.query, 'the real query');
});

test('parseGoogleSearch keeps /search?q= links only, from any Google domain', () => {
  for (const name of FIXTURES['google-search']) {
    const events = parseGoogleSearch(fixture(name));
    assert.deepEqual(
      events.map((e) => [e.engine, e.query, e.time]),
      [
        ['google', 'invented weather word', Date.parse('2026-11-29T08:00:00.000Z')],
        ['google', 'made up recipe', Date.parse('2026-11-28T19:45:00.000Z')],
        ['google', 'teapot images', Date.parse('2026-11-27T10:00:00.000Z')],
      ],
      name,
    );
    assert.equal(events[1].sourceKey, `search|${events[1].time}|google:made up recipe`);
    assert.ok(events.every((e) => e.kind === 'search'));
  }
});

test('the search parsers do not take each other\'s records', () => {
  assert.deepEqual(parseYtSearch(fixture('MyActivity.json')), []);
  assert.deepEqual(parseGoogleSearch(fixture('search-history.json')), []);
  assert.deepEqual(parseGoogleSearch(fixture('watch-history.json')), []);
});

// --- parseChromeHistory ----------------------------------------------------------------

test('parseChromeHistory: pages with time from time_usec and normalized url', () => {
  for (const name of FIXTURES['chrome-history']) {
    const events = parseChromeHistory(fixture(name));
    assert.deepEqual(
      events.map((e) => [e.kind, e.time, e.url]),
      [
        ['page', 1764450903123, 'https://site-a.test/page'],
        ['page', 1764370000000, 'https://site-b.test/'],
      ],
      name,
    );
    assert.equal(events[0].sourceKey, 'page|1764450903123|https://site-a.test/page');
  }
  assert.equal(parseChromeHistory(fixture('BrowserHistory.json'))[0].title, 'Invented Page A');
  assert.equal(parseChromeHistory(fixture('Cronologia.json'))[0].title, 'Pagina inventata A');
});

test('parseChromeHistory converts time_usec to the right local day', () => {
  const usec = (date) => date.getTime() * 1000;
  const json = {
    'Browser History': [
      { url: 'https://site-a.test/', title: 'A', time_usec: usec(new Date(2026, 10, 29, 23, 59, 59, 999)) + 999 },
      { url: 'https://site-b.test/', title: 'B', time_usec: usec(new Date(2026, 10, 30, 0, 0, 0)) },
      { url: 'https://site-c.test/', title: 'C', time_usec: String(usec(new Date(2026, 10, 30, 12, 0))) },
    ],
  };
  const events = parseChromeHistory(json);
  assert.deepEqual(events.map((e) => localDay(e.time)), ['2026-11-29', '2026-11-30', '2026-11-30']);
  assert.equal(events[0].time, new Date(2026, 10, 29, 23, 59, 59, 999).getTime());
});

test('parseChromeHistory skips ignored pages and entries without a valid time', () => {
  const events = parseChromeHistory({
    'Browser History': [
      { url: 'chrome://settings/', time_usec: 1764450903123456 },
      { url: 'about:blank', time_usec: 1764450903123456 },
      { url: 'file:///C:/invented.txt', time_usec: 1764450903123456 },
      { url: '', time_usec: 1764450903123456 },
      { url: 'https://site-a.test/', time_usec: 'soon' },
      { url: 'https://site-a.test/', time_usec: 0 },
      { url: 'https://site-a.test/', time_usec: 1764450903123456 },
    ],
  });
  assert.deepEqual(events.map((e) => e.url), ['https://site-a.test/']);
  assert.equal(events[0].title, '');
  assert.deepEqual(parseChromeHistory([]), []);
  assert.deepEqual(parseChromeHistory(null), []);
});

// --- sourceKey and performance ---------------------------------------------------------

test('sourceKeys are the same on every parse and differ by time', () => {
  const a = parseChromeHistory(fixture('BrowserHistory.json')).map((e) => e.sourceKey);
  const b = parseChromeHistory(fixture('Cronologia.json')).map((e) => e.sourceKey);
  assert.deepEqual(a, b);
  const twice = parseYtSearch([
    { header: 'YouTube', title: 'x', titleUrl: 'https://www.youtube.com/results?search_query=same', time: '2026-11-29T10:00:00Z' },
    { header: 'YouTube', title: 'x', titleUrl: 'https://www.youtube.com/results?search_query=same', time: '2026-11-29T10:00:01Z' },
  ]);
  assert.notEqual(twice[0].sourceKey, twice[1].sourceKey);
});

test('a generated 50,000-record watch history is detected and parsed in under 3 s', () => {
  const base = Date.parse('2026-11-29T21:00:00.000Z');
  const records = [];
  for (let i = 0; i < 50000; i += 1) {
    const id = `gen${String(i).padStart(8, '0')}`;
    records.push({
      header: i % 10 === 0 ? 'YouTube Music' : 'YouTube',
      title: `Watched Generated Video ${i}`,
      titleUrl: `https://www.youtube.com/watch?v\u003d${id}`,
      subtitles: [{ name: `Generated Channel ${i % 300}`, url: `https://www.youtube.com/channel/UCgen${i % 300}` }],
      time: new Date(base - i * 60000).toISOString(),
      products: ['YouTube'],
      activityControls: ['YouTube watch history'],
    });
  }
  const text = JSON.stringify(records);
  const started = performance.now();
  assert.equal(detectTakeoutFile(text), 'yt-watch');
  const events = parseYtWatch(JSON.parse(text));
  const elapsed = performance.now() - started;
  assert.equal(events.length, 50000);
  assert.ok(elapsed < 3000, `took ${Math.round(elapsed)} ms`);
});
