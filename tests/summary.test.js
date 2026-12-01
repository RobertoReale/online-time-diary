import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  TOP_LIMIT,
  DATA_CHANGED_INTERVAL_MS,
  DATA_CHANGED_KEY,
  computeDaySummary,
  videoWatch,
  SUMMARY_VERSION,
  SUMMARY_VERSION_KEY,
  createDataChangedNotifier,
} from '../background/summary.js';
import { createFakeChrome } from './helpers/fake-chrome.js';

const DAY = '2026-11-29';

/** Local time on 29 November 2026 (unit tests use local Date constructors, PLAN.md 1). */
function at(hours, minutes, seconds = 0) {
  return new Date(2026, 10, 29, hours, minutes, seconds).getTime();
}

let nextId = 0;

/** A session record of DAY from `start` to `end`, with the fields the summary reads. */
function session(start, end, fields = {}) {
  return {
    id: `s${++nextId}`,
    start,
    end,
    durationSec: Math.round((end - start) / 1000),
    day: DAY,
    device: 'pc',
    source: 'tab',
    url: 'https://example.com/',
    domain: 'example.com',
    title: '',
    mode: 'foreground',
    category: 'studio',
    yt: null,
    ...fields,
  };
}

/** A YouTube session: `yt` fields on top of a video of 600 s watched for its whole length. */
function video(start, end, yt = {}, fields = {}) {
  return session(start, end, {
    source: 'youtube',
    url: `https://www.youtube.com/watch?v=${yt.videoId ?? 'v1'}`,
    domain: 'youtube.com',
    category: 'intrattenimento',
    yt: {
      videoId: 'v1',
      channel: 'Channel A',
      channelUrl: '/@a',
      isShort: false,
      videoDurationSec: 600,
      watchedSec: (end - start) / 1000,
      maxPositionSec: 0,
      ...yt,
    },
    ...fields,
  });
}

function sum(values) {
  return values.reduce((total, value) => total + value, 0);
}

// --- shape --------------------------------------------------------------------------------

test('computeDaySummary returns exactly the fields of the spec, even for a day without sessions', () => {
  const summary = computeDaySummary(DAY, []);
  assert.deepEqual(summary, {
    day: DAY,
    totalSec: 0,
    byCategory: {},
    byDevice: { pc: 0, phone: 0 },
    byHour: new Array(24).fill(0),
    topDomains: [],
    youtube: { watchedSec: 0, videos: 0, shorts: 0, backgroundSec: 0, topChannels: [] },
    firstActivity: null,
    lastActivity: null,
  });
});

test('computeDaySummary ignores sessions of other days and sessions without a positive length', () => {
  const summary = computeDaySummary(DAY, [
    session(at(9, 0), at(9, 10)),
    session(at(10, 0), at(10, 10), { day: '2026-11-28' }),
    session(at(11, 0), at(11, 0)),
  ]);
  assert.equal(summary.totalSec, 600);
  assert.equal(summary.firstActivity, '09:00');
  assert.equal(summary.lastActivity, '09:10');
});

// --- byHour ------------------------------------------------------------------------------

test('a session from 10:50 to 11:10 adds 600 s to hour 10 and 600 s to hour 11', () => {
  const summary = computeDaySummary(DAY, [session(at(10, 50), at(11, 10))]);
  const expected = new Array(24).fill(0);
  expected[10] = 600;
  expected[11] = 600;
  assert.deepEqual(summary.byHour, expected);
  assert.equal(summary.byHour.length, 24);
  assert.equal(summary.totalSec, 1200);
});

test('a session across several hours fills every hour it touches, and byHour adds up to totalSec', () => {
  const summary = computeDaySummary(DAY, [session(at(7, 30), at(10, 15)), session(at(23, 0), at(23, 59, 30))]);
  assert.equal(summary.byHour[7], 1800);
  assert.equal(summary.byHour[8], 3600);
  assert.equal(summary.byHour[9], 3600);
  assert.equal(summary.byHour[10], 900);
  assert.equal(summary.byHour[23], 3570);
  assert.equal(sum(summary.byHour), summary.totalSec);
});

// --- byDevice and totalSec -----------------------------------------------------------------

test('byDevice sums equal totalSec, phone and pc each counted', () => {
  const summary = computeDaySummary(DAY, [
    session(at(8, 0), at(9, 0)),
    session(at(12, 0), at(12, 20), { device: 'phone', estimated: true }),
    session(at(12, 10), at(12, 40)), // overlaps the phone in time: a different device, both count
    session(at(20, 0), at(20, 5), { device: 'unknown' }),
  ]);
  assert.deepEqual(summary.byDevice, { pc: 3600 + 1800, phone: 1200, unknown: 300 });
  assert.equal(sum(Object.values(summary.byDevice)), summary.totalSec);
  assert.equal(summary.totalSec, 6900);
});

test('a video in the background next to the page in front counts its overlap once (invariant 11)', () => {
  const page = session(at(10, 0), at(10, 30), { category: 'studio' });
  const background = video(at(10, 20), at(10, 50), { watchedSec: 1800 }, { mode: 'background_audio' });
  const summary = computeDaySummary(DAY, [background, page]);
  // 10:00-10:30 the page in front, 10:30-10:50 the video alone: 50 minutes, not 60.
  assert.equal(summary.totalSec, 3000);
  assert.deepEqual(summary.byDevice, { pc: 3000, phone: 0 });
  assert.deepEqual(summary.byCategory, { studio: 1800, intrattenimento: 1200 });
  assert.deepEqual(summary.topDomains, [
    { domain: 'example.com', sec: 1800 },
    { domain: 'youtube.com', sec: 1200 },
  ]);
  assert.equal(summary.byHour[10], 3000);
  // The YouTube block measures the video on its own, overlap included.
  assert.equal(summary.youtube.backgroundSec, 1800);
  assert.equal(summary.youtube.watchedSec, 1800);
});

test('the order of the sessions does not change the summary', () => {
  const sessions = [
    session(at(9, 0), at(9, 45), { category: 'lavoro' }),
    video(at(9, 30), at(10, 0), {}, { mode: 'background_audio' }),
    session(at(9, 40), at(9, 50), { category: 'social', domain: 'social.example' }),
    video(at(11, 0), at(11, 5), { videoId: 's1', isShort: true, channel: 'Channel B' }),
  ];
  const forward = computeDaySummary(DAY, sessions);
  const backward = computeDaySummary(DAY, [...sessions].reverse());
  assert.deepEqual(backward, forward);
  // Two foreground sessions overlapping: the one started later owns the shared minutes.
  assert.deepEqual(forward.byCategory, { lavoro: 2400, social: 600, intrattenimento: 600 + 300 });
  assert.equal(forward.totalSec, 3900);
});

// --- topDomains and byCategory ---------------------------------------------------------

test('topDomains lists the first 20 domains by time, largest first', () => {
  const sessions = [];
  for (let i = 0; i < TOP_LIMIT + 5; i++) {
    sessions.push(session(at(0, 30 * i), at(0, 30 * i + 1 + i), { domain: `site${i}.example` }));
  }
  const summary = computeDaySummary(DAY, sessions);
  assert.equal(summary.topDomains.length, TOP_LIMIT);
  assert.deepEqual(summary.topDomains[0], { domain: 'site24.example', sec: 25 * 60 });
  const secs = summary.topDomains.map((entry) => entry.sec);
  assert.deepEqual(secs, [...secs].sort((a, b) => b - a));
});

test('a session without a category counts as "non classificato"', () => {
  const summary = computeDaySummary(DAY, [session(at(9, 0), at(9, 10), { category: undefined })]);
  assert.deepEqual(summary.byCategory, { 'non classificato': 600 });
});

// --- youtube -----------------------------------------------------------------------------

test('videos counts distinct non-Short videos and shorts the Shorts', () => {
  const summary = computeDaySummary(DAY, [
    video(at(9, 0), at(9, 10), { videoId: 'v1' }),
    video(at(9, 10), at(9, 12), { videoId: 'v1' }, { mode: 'background_audio' }), // same video again
    video(at(9, 20), at(9, 30), { videoId: 'v2', channel: 'Channel B' }),
    video(at(10, 0), at(10, 0, 30), { videoId: 's1', isShort: true, channel: 'Channel B' }),
    video(at(10, 1), at(10, 1, 30), { videoId: 's2', isShort: true, channel: 'Channel C' }),
    video(at(10, 2), at(10, 2, 30), { videoId: 's2', isShort: true, channel: 'Channel C' }),
    session(at(11, 0), at(11, 10)),
  ]);
  assert.equal(summary.youtube.videos, 2);
  assert.equal(summary.youtube.shorts, 2);
});

test('watchedSec adds up playback time, backgroundSec the background sessions, topChannels by playback', () => {
  const summary = computeDaySummary(DAY, [
    video(at(9, 0), at(9, 10), { videoId: 'v1', watchedSec: 500 }),
    video(at(9, 10), at(9, 20), { videoId: 'v1', watchedSec: 590.4 }, { mode: 'background_audio' }),
    video(at(9, 30), at(9, 40), { videoId: 'v2', channel: 'Channel B', watchedSec: 1200 }),
    video(at(9, 45), at(9, 50), { videoId: 'v3', channel: null, watchedSec: null }),
  ]);
  assert.equal(summary.youtube.watchedSec, 2290);
  assert.equal(summary.youtube.backgroundSec, 600);
  assert.deepEqual(summary.youtube.topChannels, [
    { channel: 'Channel B', sec: 1200 },
    { channel: 'Channel A', sec: 1090 },
  ]);
});

// --- first and last activity ---------------------------------------------------------------

test('firstActivity and lastActivity are the local HH:MM of the first start and the last end', () => {
  const summary = computeDaySummary(DAY, [
    session(at(14, 5), at(14, 30)),
    session(at(8, 12, 40), at(8, 30)),
    session(at(23, 40), at(23, 47, 59)),
  ]);
  assert.equal(summary.firstActivity, '08:12');
  assert.equal(summary.lastActivity, '23:47');
});

// --- the data-changed throttle -------------------------------------------------------------

function notifierWith(clock) {
  const { chrome } = createFakeChrome();
  const sent = [];
  const notify = createDataChangedNotifier({
    storage: chrome.storage.session,
    send: async (message) => {
      sent.push(message);
    },
    now: () => clock.now,
  });
  return { chrome, sent, notify };
}

test('data-changed goes out at most once every 5 s, with the time kept in chrome.storage.session', async () => {
  const clock = { now: at(10, 0) };
  const { chrome, sent, notify } = notifierWith(clock);
  assert.equal(DATA_CHANGED_INTERVAL_MS, 5000);

  assert.equal(await notify([DAY]), true);
  assert.deepEqual(sent, [{ type: 'data-changed', day: DAY }]);
  assert.deepEqual(await chrome.storage.session.get(DATA_CHANGED_KEY), { [DATA_CHANGED_KEY]: at(10, 0) });

  clock.now = at(10, 0, 4);
  assert.equal(await notify([DAY]), false);
  assert.equal(sent.length, 1);

  clock.now = at(10, 0, 5);
  assert.equal(await notify([DAY, DAY, '2026-11-28']), true);
  assert.deepEqual(sent.slice(1), [
    { type: 'data-changed', day: DAY },
    { type: 'data-changed', day: '2026-11-28' },
  ]);
});

test('the throttle survives a restart of the service worker: a new notifier reads the stored time', async () => {
  const clock = { now: at(10, 0) };
  const first = notifierWith(clock);
  await first.notify([DAY]);
  const sent = [];
  const restarted = createDataChangedNotifier({
    storage: first.chrome.storage.session,
    send: async (message) => sent.push(message),
    now: () => at(10, 0, 2),
  });
  assert.equal(await restarted([DAY]), false);
  assert.deepEqual(sent, []);
});

test('two writes at the same moment send one message, and nothing to notify sends nothing', async () => {
  const clock = { now: at(10, 0) };
  const { sent, notify } = notifierWith(clock);
  assert.equal(await notify([]), false);
  const results = await Promise.all([notify([DAY]), notify([DAY])]);
  assert.deepEqual(results, [true, false]);
  assert.equal(sent.length, 1);
});

test('a failed send does not stop later messages', async () => {
  const { chrome } = createFakeChrome();
  let now = at(10, 0);
  let fail = true;
  const notify = createDataChangedNotifier({
    storage: chrome.storage.session,
    send: async () => {
      if (fail) throw new Error('no receiver');
    },
    now: () => now,
  });
  await assert.rejects(notify([DAY]), /no receiver/);
  fail = false;
  now = at(10, 0, 6);
  assert.equal(await notify([DAY]), true);
});

test('videoWatch: the measured playback, the own part of an estimate, else 0', () => {
  const measured = video(at(10, 0), at(10, 10), { videoId: 'm', watchedSec: 420 });
  const phone = video(at(11, 0), at(11, 12), { videoId: 'p', watchedSec: null }, { device: 'phone', source: 'yt_account', estimated: true });
  const unmeasured = video(at(12, 0), at(12, 5), { videoId: 'u', watchedSec: null });
  const watch = videoWatch([measured, phone, unmeasured]);
  assert.deepEqual(watch.get(measured), { sec: 420, pieces: null });
  assert.deepEqual(watch.get(phone), { sec: 720, pieces: [{ start: at(11, 0), end: at(11, 12) }] });
  assert.deepEqual(watch.get(unmeasured), { sec: 0, pieces: null });
});

test('videoWatch: estimates placed at the same time share it, so they never add up to more than passed', () => {
  const noon = (id) =>
    video(at(12, 0), at(12, 20), { videoId: id, watchedSec: null }, { device: 'phone', source: 'yt_account', estimated: true });
  const sessions = [noon('a'), noon('b'), noon('c')];
  const total = [...videoWatch(sessions).values()].reduce((sum, { sec }) => sum + sec, 0);
  assert.equal(total, 1200);
  const summary = computeDaySummary(DAY, sessions);
  assert.equal(summary.youtube.watchedSec, 1200);
  assert.equal(summary.youtube.watchedSec <= summary.totalSec, true);
});

test('computeDaySummary: an estimated video counts its length in watchedSec and in its channel', () => {
  const summary = computeDaySummary(DAY, [
    video(at(9, 0), at(9, 10), { videoId: 'pc1', channel: 'Channel A', watchedSec: 300 }),
    video(at(20, 0), at(20, 20), { videoId: 'old1', channel: 'Channel B', watchedSec: null }, {
      device: 'unknown',
      source: 'takeout',
      estimated: true,
    }),
  ]);
  assert.equal(summary.youtube.watchedSec, 300 + 1200);
  assert.deepEqual(summary.youtube.topChannels, [
    { channel: 'Channel B', sec: 1200 },
    { channel: 'Channel A', sec: 300 },
  ]);
  assert.equal(SUMMARY_VERSION, 3);
  assert.equal(SUMMARY_VERSION_KEY, 'summaryVersion');
});
