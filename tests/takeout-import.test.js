// background/takeout-import.js (PLAN.md task M9.3; spec A2; invariant 13): the plan of a
// Google Takeout import against fixed stored sessions, and the writer driven with an
// in-memory store. Times are built with local Date constructors (PLAN.md section 1).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  MATCH_WINDOW_MS,
  SKIP_REASONS,
  TAKEOUT_IMPORT_META_KEY,
  TAKEOUT_SUMMARY_BATCH,
  TAKEOUT_WRITE_BATCH,
  VIDEO_MAX_MS,
  createTakeoutImport,
  createTakeoutParts,
  existingLookup,
  planTakeoutImport,
  takeoutSessionId,
} from '../background/takeout-import.js';
import { DEFAULT_CATEGORY } from '../background/sessions.js';
import { classify } from '../background/classifier.js';
import { DEFAULT_RULES } from '../shared/categories.js';
import { domainOf, extractSearch, hashString, localDay } from '../shared/utils.js';
import { parseYtWatch } from '../shared/takeout.js';

const MIN = 60 * 1000;

/** Local time in 2026: `day` of `month` (0-based, November by default). */
function at(hours, minutes, day = 29, month = 10) {
  return new Date(2026, month, day, hours, minutes).getTime();
}

/** Live recording began on 20 November 2026 at 18:00. */
const STARTED = at(18, 0, 20);
/** The backfill of this PC's history reached back to 1 November 2026. */
const BACKFILL_OLDEST = at(0, 0, 1);
const NOW = at(12, 0, 30);

function watch(videoId, time, { title = `Video ${videoId}`, music = false } = {}) {
  return {
    kind: 'yt-watch',
    time,
    videoId,
    title,
    channel: 'Canale inventato',
    channelUrl: 'https://www.youtube.com/channel/UCinventato',
    music,
    sourceKey: `yt-watch|${time}|${videoId}`,
  };
}

function search(engine, query, time) {
  return { kind: 'search', engine, query, time, sourceKey: `search|${time}|${engine}:${query}` };
}

function page(url, time, title = 'Pagina inventata') {
  return { kind: 'page', time, url, title, sourceKey: `page|${time}|${url}` };
}

/** A stored session, as the other write paths leave it. */
function stored({ id, start, end = start + 20 * MIN, device = 'pc', source = 'tab', url = 'https://site-a.test/', videoId = null, query = null, engine = 'google', timePrecision = 'exact' }) {
  return {
    id,
    start,
    end,
    durationSec: Math.round((end - start) / 1000),
    day: localDay(start),
    device,
    source,
    url,
    domain: domainOf(url),
    title: 'Sessione registrata',
    mode: 'foreground',
    timePrecision,
    estimated: source !== 'tab' && source !== 'youtube',
    category: 'intrattenimento',
    categorySource: 'rule',
    yt: videoId
      ? { videoId, channel: 'Canale', channelUrl: null, isShort: false, videoDurationSec: 600, watchedSec: null, maxPositionSec: null }
      : null,
    search: query ? { engine, query } : null,
    updatedAt: start,
  };
}

/** The phone video the YouTube history page recorded (B3b), with its deterministic id. */
function ytAccount(videoId, start, { timePrecision = 'approx', minutes = 20 } = {}) {
  return {
    ...stored({ id: `yt-${videoId}-${localDay(start)}`, start, end: start + minutes * MIN, device: 'phone', source: 'yt_account', videoId, timePrecision }),
    url: `https://www.youtube.com/watch?v=${videoId}`,
    domain: 'youtube.com',
  };
}

function plan(events, existing = [], options = {}) {
  return planTakeoutImport(events, existing, { trackingStartedAt: STARTED, backfillOldest: BACKFILL_OLDEST, now: NOW, ...options });
}

/** The stored sessions after a plan is written: updates applied, new records added. */
function applyPlan(existing, { add, update }) {
  const rows = new Map(existing.map((session) => [session.id, structuredClone(session)]));
  for (const { key, changes } of update) Object.assign(rows.get(key), changes);
  for (const record of add) rows.set(record.id, structuredClone(record));
  return [...rows.values()];
}

function idOf(event) {
  return takeoutSessionId(event.sourceKey);
}

function skippedTotal(skipped) {
  return Object.values(skipped).reduce((sum, n) => sum + n, 0);
}

// --- ids --------------------------------------------------------------------------------

test('ids are takeout-<hash of sourceKey>, the same whatever the order of the events', () => {
  const events = [watch('vidA', at(9, 0, 10)), search('google', 'meteo', at(9, 5, 10)), page('https://site-b.test/', at(9, 0, 15, 9))];
  assert.equal(idOf(events[0]), `takeout-${hashString(events[0].sourceKey)}`);
  const forward = plan(events);
  const backward = plan([...events].reverse());
  assert.deepEqual(forward, backward);
  assert.deepEqual(forward.add.map((s) => s.id).sort(), events.map(idOf).sort());
});

// --- the past: videos -------------------------------------------------------------------

test('past video: added with source takeout, device unknown, exact time, estimated, category left to the classifier', () => {
  const event = watch('vidA', at(9, 0, 10), { title: 'Video inventato sulle teiere' });
  const { add, update, skipped } = plan([event]);
  assert.deepEqual(update, []);
  assert.equal(skippedTotal(skipped), 0);
  assert.equal(add.length, 1);
  const [session] = add;
  assert.equal(session.id, idOf(event));
  assert.equal(session.start, event.time);
  assert.equal(session.day, localDay(event.time));
  assert.equal(session.source, 'takeout');
  assert.equal(session.device, 'unknown');
  assert.equal(session.timePrecision, 'exact');
  assert.equal(session.estimated, true);
  assert.equal(session.mode, 'foreground');
  assert.equal(session.category, DEFAULT_CATEGORY);
  assert.equal(session.categorySource, 'default');
  assert.equal(session.url, 'https://www.youtube.com/watch?v=vidA');
  assert.equal(session.domain, 'youtube.com');
  assert.equal(session.title, 'Video inventato sulle teiere');
  assert.equal(session.search, null);
  assert.equal(session.updatedAt, NOW);
  assert.deepEqual(session.yt, {
    videoId: 'vidA',
    channel: 'Canale inventato',
    channelUrl: 'https://www.youtube.com/channel/UCinventato',
    isShort: false,
    videoDurationSec: null,
    watchedSec: null,
    maxPositionSec: null,
  });
});

test('past video: a YouTube Music one keeps music.youtube.com, so the default rules make it "musica e podcast"', () => {
  const { add } = plan([watch('vidM', at(9, 0, 10), { music: true }), watch('vidV', at(11, 0, 10))]);
  const music = add.find((s) => s.yt.videoId === 'vidM');
  const video = add.find((s) => s.yt.videoId === 'vidV');
  assert.equal(music.url, 'https://music.youtube.com/watch?v=vidM');
  assert.equal(music.domain, 'music.youtube.com');
  assert.equal(music.category, DEFAULT_CATEGORY);
  assert.equal(classify(music, DEFAULT_RULES).category, 'musica e podcast');
  assert.notEqual(classify(video, DEFAULT_RULES).category, 'musica e podcast');
});

test('past video: skipped when a session of the same video starts within ±10 min (a backfilled visit)', () => {
  const visit = stored({ id: 'hist-1', start: at(10, 0, 10), device: 'pc', source: 'backfill', url: 'https://www.youtube.com/watch?v=vidA', videoId: 'vidA' });
  const events = [
    watch('vidA', at(10, 10, 10)), // exactly 10 min after: the same visit
    watch('vidA', at(9, 50, 10)), // exactly 10 min before
    watch('vidA', at(10, 10, 10) + 1000), // 10 min 1 s after: another viewing
    watch('vidB', at(10, 0, 10)), // another video at the same time
  ];
  const { add, skipped } = plan(events, [visit]);
  assert.equal(skipped.recorded, 2);
  assert.deepEqual(add.map((s) => s.id).sort(), [idOf(events[2]), idOf(events[3])].sort());
  assert.equal(MATCH_WINDOW_MS, 10 * MIN);
});

// --- the past: searches -----------------------------------------------------------------

test('past search: skipped when a session with the same engine and query starts within ±10 min, otherwise added lasting 0', () => {
  const visit = stored({ id: 'hist-2', start: at(10, 0, 10), source: 'backfill', url: 'https://www.google.com/search?q=meteo+roma', query: 'meteo roma' });
  const events = [
    search('google', 'meteo roma', at(10, 5, 10)), // the backfilled visit
    search('google', 'meteo roma', at(9, 50, 10)), // still within 10 min
    search('youtube', 'meteo roma', at(10, 5, 10)), // another engine
    search('google', 'meteo milano', at(10, 5, 10)), // another query
    search('google', 'meteo roma', at(10, 10, 10) + 1000), // more than 10 min after
  ];
  const { add, skipped } = plan(events, [visit]);
  assert.equal(skipped.recorded, 2);
  assert.deepEqual(add.map((s) => s.id).sort(), events.slice(2).map(idOf).sort());
  for (const session of add) {
    assert.equal(session.durationSec, 0);
    assert.equal(session.end, session.start);
    assert.equal(session.device, 'unknown');
    assert.equal(session.source, 'takeout');
    assert.equal(session.yt, null);
    // The address is the results page's, as a visit to it would be stored.
    assert.deepEqual(extractSearch(session.url), session.search);
  }
  const youtube = add.find((s) => s.search.engine === 'youtube');
  assert.deepEqual(youtube.search, { engine: 'youtube', query: 'meteo roma' });
  assert.equal(youtube.url, 'https://www.youtube.com/results?search_query=meteo+roma');
  assert.equal(youtube.title, 'YouTube · ricerca: meteo roma');
  const google = add.find((s) => s.search.query === 'meteo milano');
  assert.equal(google.url, 'https://www.google.com/search?q=meteo+milano');
  assert.equal(google.domain, 'google.com');
});

// --- the past: pages --------------------------------------------------------------------

test('past page: added only when older than backfillOldest (newer days are the backfill\'s), with device unknown', () => {
  const events = [
    page('https://site-b.test/older', at(9, 0, 15, 9)), // 15 October: before the backfill
    page('https://site-b.test/edge', BACKFILL_OLDEST), // the backfill's oldest visit
    page('https://site-b.test/covered', at(9, 0, 10)), // 10 November: the backfill has it
  ];
  const { add, skipped } = plan(events);
  assert.deepEqual(add.map((s) => s.id), [idOf(events[0])]);
  assert.equal(skipped.covered, 2);
  assert.equal(add[0].device, 'unknown');
  assert.equal(add[0].source, 'takeout');
  assert.equal(add[0].url, 'https://site-b.test/older');
  assert.equal(add[0].domain, 'site-b.test');
  assert.equal(add[0].title, 'Pagina inventata');
  assert.equal(add[0].yt, null);
  assert.equal(add[0].search, null);

  // A backfill that imported nothing covers nothing.
  assert.equal(plan(events, [], { backfillOldest: null }).add.length, 3);
});

test('past page: a video page carries yt and its title without " - YouTube", a results page its search', () => {
  const video = page('https://www.youtube.com/watch?v=vidP', at(9, 0, 15, 9), 'Video inventato - YouTube');
  const short = page('https://www.youtube.com/shorts/shortP', at(9, 30, 15, 9), 'Short inventato - YouTube');
  const results = page('https://www.google.com/search?q=gatti', at(10, 0, 15, 9), 'gatti - Cerca con Google');
  const { add } = plan([video, short, results]);
  const byId = new Map(add.map((s) => [s.id, s]));
  assert.equal(byId.get(idOf(video)).yt.videoId, 'vidP');
  assert.equal(byId.get(idOf(video)).yt.isShort, false);
  assert.equal(byId.get(idOf(video)).title, 'Video inventato');
  assert.equal(byId.get(idOf(short)).yt.videoId, 'shortP');
  assert.equal(byId.get(idOf(short)).yt.isShort, true);
  assert.deepEqual(byId.get(idOf(results)).search, { engine: 'google', query: 'gatti' });
  assert.equal(byId.get(idOf(results)).title, 'gatti - Cerca con Google');
});

test('past video or search matching a page this import adds is skipped: one visit, one session', () => {
  const events = [
    page('https://www.youtube.com/watch?v=vidC', at(10, 0, 15, 9)),
    watch('vidC', at(10, 3, 15, 9)),
    page('https://www.google.com/search?q=gatti', at(10, 20, 15, 9)),
    search('google', 'gatti', at(10, 21, 15, 9)),
  ];
  const { add, skipped } = plan(events);
  assert.deepEqual(add.map((s) => s.id).sort(), [idOf(events[0]), idOf(events[2])].sort());
  assert.equal(skipped.recorded, 2);
});

// --- from trackingStartedAt on -----------------------------------------------------------

test('from trackingStartedAt on, searches and pages are skipped: live recording has them', () => {
  const events = [
    search('google', 'meteo', STARTED),
    page('https://site-b.test/', STARTED + MIN),
    search('youtube', 'meteo', at(9, 0, 25)),
    search('google', 'meteo', STARTED - 1), // the last moment of the past
  ];
  const { add, skipped } = plan(events);
  assert.equal(skipped.live, 3);
  assert.deepEqual(add.map((s) => s.id), [idOf(events[3])]);
});

test('a yt_account video of the same day gets its exact start: start, end and timePrecision change, nothing else', () => {
  const approx = ytAccount('vidA', at(20, 15, 25)); // read within 20 min of the viewing
  const byDay = ytAccount('vidB', at(12, 0, 24), { timePrecision: 'day', minutes: 7 }); // a past day: noon
  const events = [watch('vidA', at(20, 2, 25)), watch('vidB', at(7, 41, 24))];
  const result = plan(events, [approx, byDay]);
  assert.deepEqual(result.add, []);
  assert.equal(skippedTotal(result.skipped), 0);
  assert.deepEqual(result.update, [
    { key: byDay.id, day: '2026-11-24', changes: { start: at(7, 41, 24), end: at(7, 48, 24), timePrecision: 'exact' } },
    { key: approx.id, day: '2026-11-25', changes: { start: at(20, 2, 25), end: at(20, 22, 25), timePrecision: 'exact' } },
  ]);
  const allowed = new Set(['start', 'end', 'day', 'timePrecision']);
  const after = new Map(applyPlan([approx, byDay], result).map((s) => [s.id, s]));
  for (const before of [approx, byDay]) {
    const entry = result.update.find((u) => u.key === before.id);
    for (const field of Object.keys(entry.changes)) assert.ok(allowed.has(field), `update touches ${field}`);
    const changed = after.get(before.id);
    for (const field of Object.keys(before)) {
      if (!allowed.has(field)) assert.deepEqual(changed[field], before[field], `${field} changed`);
    }
    assert.equal(changed.timePrecision, 'exact');
    assert.equal(changed.day, localDay(changed.start));
    assert.equal(changed.end - changed.start, before.end - before.start);
  }
});

test('a yt_account video from before trackingStartedAt (the history page\'s first read) is made exact too, not counted twice', () => {
  // The first read of the history page records the last week, before live recording began.
  const before = ytAccount('vidW', at(12, 0, 18), { timePrecision: 'day', minutes: 20 });
  const event = watch('vidW', at(21, 30, 18));
  const { add, update, skipped } = plan([event], [before]);
  assert.deepEqual(add, []);
  assert.equal(skippedTotal(skipped), 0);
  assert.deepEqual(update, [{ key: before.id, day: '2026-11-18', changes: { start: at(21, 30, 18), end: at(21, 50, 18), timePrecision: 'exact' } }]);
});

test('a yt_account start that is still a placeholder is no reference for ±10 min: the same events twice give the same decisions', () => {
  // The page's first read dated the video by day only: its start is noon, not a viewing.
  const before = ytAccount('vidX', at(12, 0, 18), { timePrecision: 'day' });
  const nearPlaceholder = [watch('vidX', at(9, 0, 18)), watch('vidX', at(12, 5, 18))];
  const first = plan(nearPlaceholder, [before]);
  assert.deepEqual(first.update.map((u) => [u.key, u.changes.start]), [[before.id, at(9, 0, 18)]]);
  // 12:05 is 3 h after the exact viewing at 09:00: another viewing, whatever noon said.
  assert.deepEqual(first.add.map((s) => s.id), [idOf(nearPlaceholder[1])]);
  const second = plan(nearPlaceholder, applyPlan([before], first));
  assert.deepEqual(second.add, []);
  assert.deepEqual(second.update, []);

  // A record 5 min after the viewing that made the session exact is that same viewing.
  const nearExact = [watch('vidX', at(9, 0, 18)), watch('vidX', at(9, 5, 18))];
  const once = plan(nearExact, [before]);
  assert.deepEqual(once.add, []);
  assert.equal(once.update.length, 1);
  assert.equal(once.skipped.recorded, 1);
  const twice = plan(nearExact, applyPlan([before], once));
  assert.deepEqual(twice.add, []);
  assert.deepEqual(twice.update, []);
  assert.equal(twice.skipped.recorded, 2);

  // A read time (approx) just after midnight is no viewing either: a viewing the evening
  // before, 5 min earlier, is another day's video, not that one.
  const readAfterMidnight = ytAccount('vidY', at(0, 3, 19));
  const evening = watch('vidY', at(23, 58, 18));
  const result = plan([evening], [readAfterMidnight]);
  assert.deepEqual(result.update, []);
  assert.deepEqual(result.add.map((s) => [s.id, s.device]), [[idOf(evening), 'unknown']]);
});

test('a PC session of the same video and day skips the event; on another day the video is added for the phone', () => {
  const pc = stored({ id: 'pc-1', start: at(21, 0, 25), device: 'pc', source: 'youtube', url: 'https://www.youtube.com/watch?v=vidA', videoId: 'vidA' });
  const sameDay = watch('vidA', at(8, 0, 25));
  const otherDay = watch('vidA', at(8, 0, 26));
  const { add, update, skipped } = plan([sameDay, otherDay], [pc]);
  assert.deepEqual(update, []);
  assert.equal(skipped.recorded, 1);
  assert.deepEqual(add.map((s) => s.id), [idOf(otherDay)]);
});

test('a phone visit B3a read for the same video and day also skips the event: it is recorded already', () => {
  const synced = stored({ id: 'sync-9', start: at(13, 0, 25), device: 'phone', source: 'chrome_sync', url: 'https://www.youtube.com/watch?v=vidS', videoId: 'vidS' });
  const { add, skipped } = plan([watch('vidS', at(13, 1, 25))], [synced]);
  assert.deepEqual(add, []);
  assert.equal(skipped.recorded, 1);
});

test('a video no session recorded, from trackingStartedAt on, is added with device phone and source takeout', () => {
  const event = watch('vidN', at(23, 0, 22));
  const { add, update } = plan([event], [ytAccount('vidN', at(12, 0, 21), { timePrecision: 'day' })]);
  assert.deepEqual(update, []);
  assert.equal(add.length, 1);
  assert.equal(add[0].id, idOf(event));
  assert.equal(add[0].device, 'phone');
  assert.equal(add[0].source, 'takeout');
  assert.equal(add[0].timePrecision, 'exact');
  assert.equal(add[0].estimated, true);
  assert.equal(add[0].yt.videoId, 'vidN');
});

test('of several events of one video on one day, the earliest makes the yt_account session exact; the others are more phone viewings', () => {
  const account = ytAccount('vidA', at(8, 10, 25));
  const events = [watch('vidA', at(19, 0, 25)), watch('vidA', at(7, 55, 25))];
  const { add, update } = plan(events, [account]);
  assert.equal(update.length, 1);
  assert.equal(update[0].changes.start, at(7, 55, 25));
  assert.deepEqual(add.map((s) => [s.id, s.device]), [[idOf(events[0]), 'phone']]);
});

test('a phone video an earlier import added does not hide another viewing of it that day, from a newer export', () => {
  const earlier = watch('vidT', at(9, 0, 25));
  const later = watch('vidT', at(22, 0, 25));
  const firstImport = plan([earlier]);
  const { add, skipped } = plan([earlier, later], applyPlan([], firstImport));
  assert.equal(skipped.imported, 1);
  assert.deepEqual(add.map((s) => [s.id, s.device]), [[idOf(later), 'phone']]);
});

test('a yt_account session already exact is left alone', () => {
  const account = ytAccount('vidA', at(8, 10, 25), { timePrecision: 'exact' });
  const { add, update, skipped } = plan([watch('vidA', at(7, 0, 25))], [account]);
  assert.deepEqual(update, []);
  assert.deepEqual(add, []);
  assert.equal(skipped.recorded, 1);
});

// --- durations ----------------------------------------------------------------------------

test('durations: until the next event of the device; a video at most 20 min, a page at most 5 min and 1 min when last, a search 0', () => {
  const events = [
    page('https://site-b.test/a', at(9, 0, 15, 9)),
    page('https://site-b.test/b', at(9, 2, 15, 9)),
    watch('vid1', at(9, 10, 15, 9)),
    search('google', 'teiere', at(9, 25, 15, 9)),
    watch('vid2', at(9, 31, 15, 9)),
    page('https://site-b.test/c', at(10, 30, 15, 9)),
  ];
  const { add } = plan(events);
  assert.deepEqual(
    add.map((s) => [s.id, s.durationSec, (s.end - s.start) / 1000]),
    [
      [idOf(events[0]), 120, 120], // until the next page
      [idOf(events[1]), 300, 300], // 8 min to the next event: 5 min at most
      [idOf(events[2]), 900, 900], // until the search
      [idOf(events[3]), 0, 0], // a search
      [idOf(events[4]), 1200, 1200], // 59 min to the next event: 20 min at most
      [idOf(events[5]), 60, 60], // the last page
    ],
  );
  // The last video of a series lasts the 20 minutes.
  assert.equal(plan([watch('vid3', at(9, 0, 10))]).add[0].durationSec, VIDEO_MAX_MS / 1000);
});

test('durations: an estimate ends at local midnight', () => {
  const { add } = plan([watch('vidL', at(23, 50, 10)), page('https://site-b.test/late', at(23, 59, 15, 9))]);
  const video = add.find((s) => s.yt?.videoId === 'vidL');
  assert.equal(video.durationSec, 600);
  assert.equal(video.end, at(0, 0, 11));
  const late = add.find((s) => s.url === 'https://site-b.test/late');
  assert.equal(late.durationSec, 60);
  assert.equal(late.day, '2026-10-15');
});

test('durations: the past (device unknown) and the phone are separate series', () => {
  const events = [watch('vidP', at(17, 50, 20)), watch('vidQ', at(18, 0, 20)), watch('vidR', at(18, 5, 20))];
  const { add } = plan(events);
  assert.deepEqual(
    add.map((s) => [s.yt.videoId, s.device, s.durationSec]),
    [
      ['vidP', 'unknown', 1200], // the phone video 10 min later is another series
      ['vidQ', 'phone', 300],
      ['vidR', 'phone', 1200],
    ],
  );
});

// --- the same data twice ----------------------------------------------------------------------

/** Stored sessions and events touching every rule. */
function mixedScenario() {
  const existing = [
    stored({ id: 'hist-1', start: at(10, 0, 10), source: 'backfill', url: 'https://www.youtube.com/watch?v=vidA', videoId: 'vidA' }),
    stored({ id: 'hist-2', start: at(11, 0, 10), source: 'backfill', url: 'https://www.google.com/search?q=meteo', query: 'meteo' }),
    stored({ id: 'pc-1', start: at(21, 0, 25), source: 'youtube', url: 'https://www.youtube.com/watch?v=vidPc', videoId: 'vidPc' }),
    ytAccount('vidAcc', at(20, 15, 25)),
  ];
  const events = [
    watch('vidA', at(10, 4, 10)), // backfilled visit: recorded
    watch('vidOld', at(9, 0, 3, 9)), // past: added
    search('google', 'meteo', at(11, 2, 10)), // backfilled: recorded
    search('youtube', 'teiere', at(16, 0, 12)), // past: added
    page('https://site-b.test/old', at(9, 0, 15, 9)), // past, before the backfill: added
    page('https://site-b.test/new', at(9, 0, 12)), // covered by the backfill
    search('google', 'meteo', at(9, 0, 22)), // live
    page('https://site-b.test/live', at(9, 0, 22)), // live
    watch('vidPc', at(8, 0, 25)), // PC session that day: recorded
    watch('vidAcc', at(20, 1, 25)), // yt_account: updated
    watch('vidMissed', at(7, 0, 26)), // missed by the sync: added for the phone
  ];
  return { existing, events };
}

test('planning the same events twice, against the result of the first, adds and updates nothing', () => {
  const { existing, events } = mixedScenario();
  const first = plan(events, existing);
  assert.deepEqual(first.add.map((s) => s.yt?.videoId ?? s.search?.query ?? s.url), ['vidOld', 'https://site-b.test/old', 'teiere', 'vidMissed']);
  assert.equal(first.update.length, 1);
  assert.equal(first.add.length + first.update.length + skippedTotal(first.skipped), events.length);
  assert.deepEqual(first.skipped, { invalid: 0, duplicate: 0, imported: 0, recorded: 3, live: 2, covered: 1, filtered: 0 });

  const afterFirst = applyPlan(existing, first);
  const second = plan(events, afterFirst);
  assert.deepEqual(second.add, []);
  assert.deepEqual(second.update, []);
  assert.equal(skippedTotal(second.skipped), events.length);
  assert.equal(second.skipped.imported, 4);
  // The event that made the yt_account session exact now finds it exact.
  assert.equal(second.skipped.recorded, first.skipped.recorded + 1);
  // Nothing changes the second time: applying it leaves the sessions as they were.
  assert.deepEqual(applyPlan(afterFirst, second), afterFirst);
});

test('the same events twice add and update nothing, over 20,000 seeded random cases', () => {
  // A fixed seed: the same cases on every run. Placeholder yt_account starts, backfilled
  // visits, PC and synced sessions, stored searches; events on both sides of
  // trackingStartedAt and of backfillOldest, often within 10 min of each other.
  let seed = 12345;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const pick = (list) => list[Math.floor(random() * list.length)];
  const days = [[30, 9], [31, 9], [18, 10], [19, 10], [20, 10], [21, 10]];
  const randomTime = () => {
    const [day, month] = pick(days);
    return at(pick([8, 9, 12, 17, 18, 23]), Math.floor(random() * 60), day, month);
  };
  for (let trial = 0; trial < 20000; trial++) {
    const existing = [];
    const count = Math.floor(random() * 5);
    for (let i = 0; i < count; i++) {
      const kind = pick(['account', 'backfill', 'pc', 'sync', 'search']);
      const videoId = pick(['v1', 'v2']);
      const start = randomTime();
      if (kind === 'account') {
        const timePrecision = pick(['day', 'approx', 'exact']);
        const [year, month, date] = localDay(start).split('-').map(Number);
        const session = ytAccount(videoId, timePrecision === 'day' ? new Date(year, month - 1, date, 12, 0).getTime() : start, { timePrecision });
        if (!existing.some((s) => s.id === session.id)) existing.push(session);
      } else if (kind === 'backfill') {
        existing.push(stored({ id: `hist-${i}`, start, source: 'backfill', url: `https://www.youtube.com/watch?v=${videoId}`, videoId }));
      } else if (kind === 'pc') {
        existing.push(stored({ id: `pc-${i}`, start, source: 'youtube', url: `https://www.youtube.com/watch?v=${videoId}`, videoId }));
      } else if (kind === 'sync') {
        existing.push(stored({ id: `sync-${i}`, start, device: 'phone', source: 'chrome_sync', url: `https://www.youtube.com/watch?v=${videoId}`, videoId }));
      } else {
        existing.push(stored({ id: `hist-s${i}`, start, source: 'backfill', query: pick(['a', 'b']), engine: pick(['google', 'youtube']) }));
      }
    }
    const events = [];
    const eventCount = 1 + Math.floor(random() * 8);
    for (let i = 0; i < eventCount; i++) {
      const time = randomTime();
      const kind = pick(['watch', 'watch', 'search', 'page']);
      if (kind === 'watch') events.push(watch(pick(['v1', 'v2']), time));
      else if (kind === 'search') events.push(search(pick(['google', 'youtube']), pick(['a', 'b']), time));
      else events.push(page(pick(['https://www.youtube.com/watch?v=v1', 'https://www.google.com/search?q=a', 'https://site-b.test/p']), time));
    }
    const backfillOldest = pick([BACKFILL_OLDEST, null]);
    const first = plan(events, existing, { backfillOldest });
    const second = plan(events, applyPlan(existing, first), { backfillOldest });
    if (second.add.length > 0 || second.update.length > 0) {
      assert.fail(`trial ${trial}: the second plan adds ${second.add.length} and updates ${second.update.length}\n${JSON.stringify({ existing, events })}`);
    }
  }
});

test('skipped: a stored id is imported, the same record twice a duplicate, an unusable event invalid', () => {
  const event = watch('vidA', at(9, 0, 10));
  const storedImport = { ...plan([event]).add[0] };
  const other = watch('vidB', at(9, 30, 10));
  const { add, skipped } = plan(
    [event, other, { ...other }, null, { kind: 'yt-watch', time: Number.NaN, videoId: 'x', sourceKey: 'k' }, { kind: 'other', time: 1, sourceKey: 'z' }],
    [storedImport],
  );
  assert.deepEqual(add.map((s) => s.id), [idOf(other)]);
  assert.equal(skipped.imported, 1);
  assert.equal(skipped.duplicate, 1);
  assert.equal(skipped.invalid, 3);
  assert.deepEqual(Object.keys(skipped), [...SKIP_REASONS]);
});

test('existingLookup names the ids, the videos and the window of the past searches', () => {
  const events = [
    watch('vidA', at(9, 0, 10)),
    search('google', 'meteo', at(9, 0, 12)),
    search('google', 'gatti', at(15, 0, 5)),
    search('google', 'live', at(9, 0, 22)), // from trackingStartedAt on: never matched
    page('https://site-b.test/', at(9, 0, 15, 9)),
    null,
  ];
  const lookup = existingLookup(events, { trackingStartedAt: STARTED });
  assert.deepEqual(lookup.ids, events.slice(0, 5).map(idOf));
  assert.deepEqual(lookup.videoIds, ['vidA']);
  assert.equal(lookup.searchFrom, at(15, 0, 5) - MATCH_WINDOW_MS);
  assert.equal(lookup.searchTo, at(9, 0, 12) + MATCH_WINDOW_MS);
  const none = existingLookup([watch('vidA', at(9, 0, 10))], { trackingStartedAt: STARTED });
  assert.equal(none.searchFrom, null);
  assert.equal(none.searchTo, null);
});

test('the parsed Takeout watch histories, English and Italian, plan the same sessions', () => {
  const read = (name) => JSON.parse(readFileSync(new URL(`./fixtures/takeout/${name}`, import.meta.url), 'utf8'));
  const options = { trackingStartedAt: new Date(2100, 0, 1).getTime(), backfillOldest: null, now: NOW };
  const english = planTakeoutImport(parseYtWatch(read('watch-history.json')), [], options);
  const italian = planTakeoutImport(parseYtWatch(read('cronologia-visualizzazioni.json')), [], options);
  assert.ok(english.add.length > 0);
  assert.deepEqual(italian.add.map((s) => [s.id, s.start, s.durationSec]), english.add.map((s) => [s.id, s.start, s.durationSec]));
});

// --- the writer -----------------------------------------------------------------------------

/** An in-memory store with the same contract as the service worker's. */
function memoryStore({ sessions = [], trackingStartedAt = STARTED, backfillOldest = BACKFILL_OLDEST, meta = {}, blocked = [], failPut = false } = {}) {
  const rows = new Map(sessions.map((s) => [s.id, structuredClone(s)]));
  const metaRows = new Map(Object.entries(meta));
  const calls = { put: [], update: [], summaries: [], announce: [], progress: [], lookup: [] };
  const store = {
    getMeta: async (key) => structuredClone(metaRows.get(key)),
    setMeta: async (key, value) => {
      metaRows.set(key, structuredClone(value));
    },
    trackingStartedAt: async () => trackingStartedAt,
    backfillOldest: async () => backfillOldest,
    existingSessions: async (lookup) => {
      calls.lookup.push(lookup);
      return [...rows.values()].map((s) => structuredClone(s));
    },
    putNewSessions: async (records) => {
      if (failPut) throw new Error('disk full');
      calls.put.push(records.length);
      const written = records.filter((r) => !rows.has(r.id) && !blocked.includes(r.domain));
      for (const record of written) rows.set(record.id, structuredClone(record));
      return written;
    },
    updateSessions: async (updates) => {
      calls.update.push(structuredClone(updates));
      for (const { key, changes } of updates) Object.assign(rows.get(key), changes);
    },
    recomputeSummaries: async (days) => {
      calls.summaries.push([...days]);
    },
    announce: async (days) => {
      calls.announce.push([...days]);
    },
    progress: async (state) => {
      calls.progress.push(state);
    },
  };
  return { store, rows, metaRows, calls };
}

test('the writer: batches of 1,000, then the summaries of the touched days in blocks, progress in meta and in messages', async () => {
  const events = [];
  for (let i = 0; i < 2500; i++) events.push(page(`https://site-b.test/${i}`, new Date(2026, 5, 1, 0, 30).getTime() + i * 60 * MIN));
  const memory = memoryStore();
  const importer = createTakeoutImport({ store: memory.store, now: () => NOW });
  const result = await importer.run(events);

  assert.equal(TAKEOUT_WRITE_BATCH, 1000);
  assert.deepEqual(memory.calls.put, [1000, 1000, 500]);
  assert.equal(memory.rows.size, 2500);
  assert.deepEqual(memory.calls.lookup, [existingLookup(events, { trackingStartedAt: STARTED })]);

  const days = [...new Set(events.map((e) => localDay(e.time)))].sort();
  assert.ok(days.length > TAKEOUT_SUMMARY_BATCH * 2);
  assert.deepEqual(memory.calls.summaries.flat(), days);
  assert.ok(memory.calls.summaries.every((block) => block.length <= TAKEOUT_SUMMARY_BATCH));
  assert.deepEqual(memory.calls.announce, memory.calls.summaries);

  const final = memory.metaRows.get(TAKEOUT_IMPORT_META_KEY);
  assert.equal(final.state, 'done');
  assert.equal(final.added, 2500);
  assert.equal(final.updated, 0);
  assert.deepEqual(final.days, []);
  assert.equal(final.oldest, events[0].time);
  assert.equal(final.newest, events.at(-1).time);
  assert.equal(result.state, 'done');
  assert.equal(result.added, 2500);
  assert.equal('days' in result, false);

  const states = memory.calls.progress.map((p) => p.state);
  assert.equal(states[0], 'planning');
  assert.equal(states.at(-1), 'done');
  assert.deepEqual([...new Set(states)], ['planning', 'writing', 'summaries', 'done']);
  const writing = memory.calls.progress.filter((p) => p.state === 'writing').map((p) => [p.done, p.total]);
  assert.deepEqual(writing, [[0, 2500], [1000, 2500], [2000, 2500], [2500, 2500]]);
});

test('the writer makes a yt_account session exact, recomputes its day, and a second run writes nothing', async () => {
  const { existing, events } = mixedScenario();
  const memory = memoryStore({ sessions: existing });
  const importer = createTakeoutImport({ store: memory.store, now: () => NOW });
  const first = await importer.run(events);
  assert.equal(first.added, 4);
  assert.equal(first.updated, 1);
  assert.deepEqual(first.skipped, { invalid: 0, duplicate: 0, imported: 0, recorded: 3, live: 2, covered: 1, filtered: 0 });
  // The store receives Dexie's { key, changes } entries.
  assert.deepEqual(memory.calls.update, [[{ key: 'yt-vidAcc-2026-11-25', changes: { start: at(20, 1, 25), end: at(20, 21, 25), timePrecision: 'exact' } }]]);
  assert.equal(memory.rows.get('yt-vidAcc-2026-11-25').timePrecision, 'exact');
  assert.ok(memory.calls.summaries.flat().includes('2026-11-25'));

  const putCalls = memory.calls.put.length;
  const second = await importer.run(events);
  assert.equal(second.added, 0);
  assert.equal(second.updated, 0);
  assert.equal(second.skipped.imported, 4);
  assert.equal(memory.calls.put.length, putCalls);
  assert.equal(memory.calls.update.length, 1);
});

test('the writer counts the records the privacy filter drops as filtered', async () => {
  const events = [page('https://blocked.test/a', at(9, 0, 15, 9)), page('https://site-b.test/b', at(9, 1, 15, 9))];
  const memory = memoryStore({ blocked: ['blocked.test'] });
  const result = await createTakeoutImport({ store: memory.store, now: () => NOW }).run(events);
  assert.equal(result.added, 1);
  assert.equal(result.skipped.filtered, 1);
  assert.deepEqual(memory.calls.summaries, [['2026-10-15']]);
});

test('imports never overlap: the second plans against what the first wrote', async () => {
  const events = [watch('vidA', at(9, 0, 10)), page('https://site-b.test/', at(9, 0, 15, 9))];
  const memory = memoryStore();
  const importer = createTakeoutImport({ store: memory.store, now: () => NOW });
  const [first, second] = await Promise.all([importer.run(events), importer.run(events)]);
  assert.equal(first.added, 2);
  assert.equal(second.added, 0);
  assert.deepEqual(memory.calls.put, [2]);
});

test('resume finishes the summaries an interrupted import left, and does nothing otherwise', async () => {
  const writing = memoryStore({
    meta: { [TAKEOUT_IMPORT_META_KEY]: { state: 'writing', done: 1000, total: 3000, added: 1000, updated: 0, skipped: {}, days: ['2026-10-01', '2026-10-02'] } },
  });
  const resumed = await createTakeoutImport({ store: writing.store }).resume();
  assert.deepEqual(writing.calls.summaries, [['2026-10-01', '2026-10-02']]);
  assert.equal(resumed.state, 'interrupted');
  assert.equal(writing.metaRows.get(TAKEOUT_IMPORT_META_KEY).state, 'interrupted');
  assert.deepEqual(writing.metaRows.get(TAKEOUT_IMPORT_META_KEY).days, []);

  const summaries = memoryStore({ meta: { [TAKEOUT_IMPORT_META_KEY]: { state: 'summaries', added: 5, skipped: {}, days: ['2026-10-03'] } } });
  assert.equal((await createTakeoutImport({ store: summaries.store }).resume()).state, 'done');
  assert.deepEqual(summaries.calls.summaries, [['2026-10-03']]);

  for (const meta of [{}, { [TAKEOUT_IMPORT_META_KEY]: { state: 'done', days: [] } }]) {
    const idle = memoryStore({ meta });
    assert.equal(await createTakeoutImport({ store: idle.store }).resume(), null);
    assert.deepEqual(idle.calls.summaries, []);
  }
});

test('a failing write leaves meta.takeoutImport in the error state', async () => {
  const memory = memoryStore({ failPut: true });
  await assert.rejects(createTakeoutImport({ store: memory.store, now: () => NOW }).run([watch('vidA', at(9, 0, 10))]), /disk full/);
  const final = memory.metaRows.get(TAKEOUT_IMPORT_META_KEY);
  assert.equal(final.state, 'error');
  assert.equal(final.error, 'disk full');
});

test('createTakeoutParts: the parts of one import come back whole, in order, once (PLAN.md M9.4)', () => {
  const parts = createTakeoutParts();
  assert.equal(parts.add('imp-1', [{ n: 1 }, { n: 2 }]), 2);
  assert.equal(parts.add('imp-1', [{ n: 3 }]), 3);
  assert.deepEqual(parts.take('imp-1', 3), [{ n: 1 }, { n: 2 }, { n: 3 }]);
  // Taken once: a second take finds nothing.
  assert.throws(() => parts.take('imp-1', 3), /riprova/);
});

test('createTakeoutParts: a missing part or another import fails instead of importing less', () => {
  const parts = createTakeoutParts();
  parts.add('imp-1', [{ n: 1 }]);
  assert.throws(() => parts.take('imp-1', 2), /1 eventi su 2/);
  parts.add('imp-1', [{ n: 1 }]);
  // A new import drops the parts of the one before.
  parts.add('imp-2', [{ n: 9 }]);
  assert.throws(() => parts.take('imp-1', 1), /0 eventi su 1/);
  assert.throws(() => parts.add('', []), /import id/);
  // An empty import is fine.
  parts.add('imp-3', []);
  assert.deepEqual(parts.take('imp-3', 0), []);
});
