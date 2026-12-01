import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  YOUTUBE_COLUMNS,
  youtubeByDevice,
  youtubeChannels,
  longestVideos,
  watchedByHour,
  youtubeSearches,
} from '../dashboard/youtube-model.js';
import { computeDaySummary } from '../background/summary.js';

const DAY = '2026-11-29';

/** Local time on 29 November 2026 (unit tests use local Date constructors, PLAN.md 1). */
function at(hours, minutes, seconds = 0, date = 29) {
  return new Date(2026, 10, date, hours, minutes, seconds).getTime();
}

let nextId = 0;

function session(start, end, fields = {}) {
  return {
    id: `s${String(++nextId).padStart(3, '0')}`,
    start,
    end,
    durationSec: Math.round((end - start) / 1000),
    day: DAY,
    device: 'pc',
    source: 'tab',
    url: 'https://example.com/',
    domain: 'example.com',
    title: 'Pagina',
    mode: 'foreground',
    category: 'studio',
    yt: null,
    search: null,
    ...fields,
  };
}

function video(start, end, yt = {}, fields = {}) {
  return session(start, end, {
    source: 'youtube',
    domain: 'youtube.com',
    title: `Video ${yt.videoId ?? 'v1'}`,
    category: 'intrattenimento',
    yt: { videoId: 'v1', channel: 'Canale', isShort: false, videoDurationSec: 900, watchedSec: 600, ...yt },
    ...fields,
  });
}

function search(start, end, query, engine = 'youtube', fields = {}) {
  return session(start, end, { domain: 'youtube.com', title: `YouTube · ricerca: ${query}`, search: { engine, query }, ...fields });
}

/** A day with videos and Shorts on both devices, one in the background, and noise. */
function mixedDay() {
  return [
    session(at(8, 0), at(8, 30)),
    video(at(9, 0), at(9, 20), { videoId: 'a', channel: 'Uno', watchedSec: 1150, videoDurationSec: 1300 }),
    video(at(9, 20), at(9, 21), { videoId: 's1', channel: 'Due', isShort: true, watchedSec: 40, videoDurationSec: 45 }),
    video(at(9, 21), at(9, 22), { videoId: 's2', channel: 'Due', isShort: true, watchedSec: 50, videoDurationSec: 55 }),
    // In the background while the page at 10:00 is in front: its full length is background time.
    session(at(10, 0), at(10, 30)),
    video(at(10, 0), at(10, 15), { videoId: 'b', channel: 'Tre', watchedSec: 880, videoDurationSec: 3600 }, { mode: 'background_audio' }),
    // The phone: video 'a' again, a Short, a video with no known length.
    video(at(20, 0), at(20, 10), { videoId: 'a', channel: 'Uno', watchedSec: 590, videoDurationSec: 1300 }, { device: 'phone', source: 'yt_account' }),
    video(at(20, 10), at(20, 11), { videoId: 's3', channel: 'Due', isShort: true, watchedSec: 30, videoDurationSec: 30 }, { device: 'phone' }),
    video(at(21, 0), at(21, 5), { videoId: 'c', channel: 'Uno', watchedSec: 300, videoDurationSec: null }, { device: 'phone' }),
    // Yesterday's video and an empty session are not part of the day.
    video(at(22, 0, 0, 28), at(22, 30, 0, 28), { videoId: 'old', watchedSec: 1800 }, { day: '2026-11-28' }),
    video(at(23, 0), at(23, 0), { videoId: 'empty', watchedSec: 0 }),
  ];
}

test('youtube: the per-device columns are PC, Telefono, Sconosciuto (optional) and the whole day', () => {
  assert.deepEqual(
    YOUTUBE_COLUMNS.map((column) => [column.key, column.label, column.optional === true]),
    [
      ['pc', 'PC', false],
      ['phone', 'Telefono', false],
      ['unknown', 'Sconosciuto', true],
      ['total', 'Totale', false],
    ],
  );
});

test('youtubeByDevice: minutes watched, videos, Shorts and background, split by PC and phone', () => {
  const result = youtubeByDevice(DAY, mixedDay());
  assert.deepEqual(result.pc, {
    watchedSec: 1150 + 40 + 50 + 880,
    watchedMinutes: Math.round(2120 / 60),
    videos: 2,
    shorts: 2,
    backgroundSec: 900,
    backgroundMinutes: 15,
  });
  assert.deepEqual(result.phone, {
    watchedSec: 590 + 30 + 300,
    watchedMinutes: Math.round(920 / 60),
    videos: 2,
    shorts: 1,
    backgroundSec: 0,
    backgroundMinutes: 0,
  });
  // Video 'a' was seen on both devices: once in the total.
  assert.equal(result.total.videos, 3);
  assert.equal(result.total.shorts, 3);
  assert.equal(result.total.watchedSec, 2120 + 920);
});

test('youtubeByDevice: the whole day matches the daily summary, unknown devices included', () => {
  const sessions = [
    ...mixedDay(),
    video(at(22, 0), at(22, 5), { videoId: 'u', watchedSec: 280 }, { device: 'unknown' }),
  ];
  const { youtube } = computeDaySummary(DAY, sessions);
  const { pc, phone, unknown, total } = youtubeByDevice(DAY, sessions);
  assert.equal(total.watchedSec, youtube.watchedSec);
  assert.equal(total.videos, youtube.videos);
  assert.equal(total.shorts, youtube.shorts);
  assert.equal(total.backgroundSec, youtube.backgroundSec);
  // The unknown device is in the total and in its own column.
  assert.equal(unknown.watchedSec, 280);
  assert.equal(unknown.videos, 1);
  assert.equal(total.watchedSec, pc.watchedSec + phone.watchedSec + unknown.watchedSec);
});

test('youtubeByDevice: a day without videos is all zeros', () => {
  const zero = { watchedSec: 0, watchedMinutes: 0, videos: 0, shorts: 0, backgroundSec: 0, backgroundMinutes: 0 };
  assert.deepEqual(youtubeByDevice(DAY, [session(at(8, 0), at(9, 0))]), { pc: zero, phone: zero, unknown: zero, total: zero });
  assert.deepEqual(youtubeByDevice(DAY, undefined), { pc: zero, phone: zero, unknown: zero, total: zero });
});

test('youtubeChannels: by playback time over both devices, with the number of distinct videos', () => {
  assert.deepEqual(youtubeChannels(DAY, mixedDay()), [
    { channel: 'Uno', watchedSec: 1150 + 590 + 300, videos: 2 },
    { channel: 'Tre', watchedSec: 880, videos: 1 },
    { channel: 'Due', watchedSec: 120, videos: 3 },
  ]);
  assert.equal(youtubeChannels(DAY, mixedDay(), 1).length, 1);
  // A channel name equal to the summary's ranking.
  assert.deepEqual(
    youtubeChannels(DAY, mixedDay()).map((c) => c.channel),
    computeDaySummary(DAY, mixedDay()).youtube.topChannels.map((c) => c.channel),
  );
});

test('longestVideos: by the video\'s own length, one entry per video, unknown lengths left out', () => {
  const list = longestVideos(DAY, mixedDay());
  assert.deepEqual(
    list.map((v) => [v.videoId, v.videoDurationSec, v.watchedSec]),
    [
      ['b', 3600, 880],
      ['a', 1300, 1740],
      ['s2', 55, 50],
      ['s1', 45, 40],
      ['s3', 30, 30],
    ],
  );
  assert.deepEqual(list[0], { videoId: 'b', title: 'Video b', channel: 'Tre', isShort: false, videoDurationSec: 3600, watchedSec: 880 });
  assert.equal(list[2].isShort, true);
  assert.equal(longestVideos(DAY, mixedDay(), 2).length, 2);
});

test('watchedByHour: playback time in the hour it happened, spread over the hours a session spans', () => {
  const hours = watchedByHour(DAY, [
    video(at(9, 0), at(9, 20), { watchedSec: 1150 }),
    // 10:50-11:10 with 1000 s played: half in each hour.
    video(at(10, 50), at(11, 10), { videoId: 'x', watchedSec: 1000 }),
    session(at(12, 0), at(13, 0)),
    // Begins yesterday at 23:50 but counted from today's midnight: only today's part.
    video(at(23, 50, 0, 28), at(0, 10), { videoId: 'y', watchedSec: 600 }),
  ]);
  assert.equal(hours.length, 24);
  assert.equal(hours[0], 300);
  assert.equal(hours[9], 1150);
  assert.equal(hours[10], 500);
  assert.equal(hours[11], 500);
  assert.equal(hours[12], 0);
  assert.equal(hours.reduce((sum, sec) => sum + sec, 0), 300 + 1150 + 1000);
});

test('watchedByHour: the evening hour 23 is the last bucket, and an empty day is 24 zeros', () => {
  const hours = watchedByHour(DAY, [video(at(23, 30), at(23, 59, 59), { watchedSec: 1700 })]);
  assert.equal(hours[23], 1700);
  assert.deepEqual(watchedByHour(DAY, []), new Array(24).fill(0));
});

test('youtubeSearches: only YouTube searches, in time order, a return to the same results listed once', () => {
  const sessions = [
    search(at(18, 5), at(18, 6), 'ricetta pane'),
    search(at(9, 15), at(9, 16), 'lezione chitarra'),
    search(at(9, 30), at(9, 31), 'meteo domani', 'google'),
    // The same results page again, after a video: the same search.
    video(at(9, 16), at(9, 25)),
    search(at(9, 25), at(9, 27), 'lezione chitarra'),
    search(at(20, 0), at(20, 1), 'lezione chitarra', 'youtube', { device: 'phone' }),
    search(at(8, 0, 0, 28), at(8, 1, 0, 28), 'ieri', 'youtube', { day: '2026-11-28' }),
  ];
  assert.deepEqual(
    youtubeSearches(DAY, sessions).map(({ time, query, device }) => [time, query, device]),
    [
      ['09:15', 'lezione chitarra', 'PC'],
      ['18:05', 'ricetta pane', 'PC'],
      ['20:00', 'lezione chitarra', 'Telefono'],
    ],
  );
  assert.deepEqual(youtubeSearches(DAY, []), []);
});
