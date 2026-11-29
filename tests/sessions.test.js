import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_MIN_SEC,
  WAKE_GAP_MS,
  activityKey,
  openActivity,
  checkpoint,
  closeActivity,
  resumeAfterWake,
} from '../background/sessions.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Local time on 29 November 2026 (unit tests use local Date constructors, PLAN.md 1). */
function at(hours, minutes, seconds = 0) {
  return new Date(2026, 10, 29, hours, minutes, seconds).getTime();
}

const TAB = { url: 'https://example.com/article?id=7&utm_source=news#top', title: 'An article' };

const VIDEO = {
  url: 'https://www.youtube.com/watch?v=abc123&t=42s',
  title: 'A video',
  mode: 'foreground',
  yt: {
    videoId: 'abc123',
    channel: 'A channel',
    channelUrl: '/@achannel',
    isShort: false,
    videoDurationSec: 1260,
    watchedSec: 0,
    maxPositionSec: 0,
  },
};

// --- openActivity and the key -----------------------------------------------------------

test('openActivity starts an activity at now with a new UUID and the normalized URL as key', () => {
  const now = at(10, 0);
  const activity = openActivity(TAB, now);
  assert.match(activity.sessionId, UUID);
  assert.equal(activity.key, 'https://example.com/article?id=7');
  assert.equal(activity.start, now);
  assert.equal(activity.lastSeen, now);
  assert.equal(activity.data.url, 'https://example.com/article?id=7');
  assert.equal(activity.data.title, 'An article');
  assert.notEqual(openActivity(TAB, now).sessionId, activity.sessionId);
});

test('openActivity keys a YouTube video as yt:<videoId>:<mode>', () => {
  assert.equal(openActivity(VIDEO, at(10, 0)).key, 'yt:abc123:foreground');
  assert.equal(
    openActivity({ ...VIDEO, mode: 'background_audio' }, at(10, 0)).key,
    'yt:abc123:background_audio',
  );
});

test('activityKey gives the same key to URLs that differ only in tracking parameters', () => {
  assert.equal(
    activityKey({ url: 'https://example.com/a?utm_medium=x#f' }),
    activityKey({ url: 'https://example.com/a' }),
  );
  assert.equal(activityKey({ ...VIDEO, mode: undefined }), 'yt:abc123:foreground');
});

test('an activity survives a JSON round trip (it lives in chrome.storage.session)', () => {
  const activity = openActivity(VIDEO, at(10, 0));
  assert.deepEqual(JSON.parse(JSON.stringify(activity)), activity);
});

// --- checkpoint -----------------------------------------------------------------------

test('a checkpoint keeps the same id, moves lastSeen and returns the record to put', () => {
  const activity = openActivity(TAB, at(10, 0));
  const first = checkpoint(activity, at(10, 0, 30));
  assert.equal(first.session.id, activity.sessionId);
  assert.equal(first.activity.sessionId, activity.sessionId);
  assert.equal(first.activity.lastSeen, at(10, 0, 30));
  assert.equal(first.activity.start, at(10, 0));
  assert.equal(first.session.start, at(10, 0));
  assert.equal(first.session.end, at(10, 0, 30));
  assert.equal(first.session.durationSec, 30);
  assert.equal(first.session.updatedAt, at(10, 0, 30));

  const second = checkpoint(first.activity, at(10, 1));
  assert.equal(second.session.id, activity.sessionId);
  assert.equal(second.session.durationSec, 60);
  assert.equal(second.activity.lastSeen, at(10, 1));

  const [closed] = closeActivity(second.activity, at(10, 1, 10));
  assert.equal(closed.id, activity.sessionId);
  assert.equal(closed.durationSec, 70);
});

test('a checkpoint does not change the activity it was given', () => {
  const activity = openActivity(TAB, at(10, 0));
  checkpoint(activity, at(10, 0, 30));
  assert.equal(activity.lastSeen, at(10, 0));
});

test('a checkpoint before minSec writes nothing, so a discarded activity leaves no record', () => {
  const activity = openActivity(TAB, at(10, 0));
  const early = checkpoint(activity, at(10, 0, 1));
  assert.equal(early.session, null);
  assert.equal(early.activity.lastSeen, at(10, 0, 1));
  assert.deepEqual(closeActivity(early.activity, at(10, 0, 2)), []);
  assert.notEqual(checkpoint(activity, at(10, 0, 3)).session, null);
});

// --- closeActivity --------------------------------------------------------------------

test('a 2 s activity is discarded', () => {
  const activity = openActivity(TAB, at(10, 0));
  assert.deepEqual(closeActivity(activity, at(10, 0, 2)), []);
});

test(`an activity of exactly ${DEFAULT_MIN_SEC} s is kept, and minSec is configurable`, () => {
  const activity = openActivity(TAB, at(10, 0));
  const kept = closeActivity(activity, at(10, 0, 3));
  assert.equal(kept.length, 1);
  assert.equal(kept[0].durationSec, 3);
  assert.deepEqual(closeActivity(activity, at(10, 0, 4), { minSec: 5 }), []);
  assert.equal(closeActivity(activity, at(10, 0, 1), { minSec: 0 }).length, 1);
});

test('closing sets end and durationSec and keeps the activity id', () => {
  const activity = openActivity(TAB, at(10, 0));
  const [session] = closeActivity(activity, at(10, 5));
  assert.equal(session.id, activity.sessionId);
  assert.equal(session.start, at(10, 0));
  assert.equal(session.end, at(10, 5));
  assert.equal(session.durationSec, 300);
  assert.equal(session.day, '2026-11-29');
  assert.equal(session.updatedAt, at(10, 5));
});

test('a 23:59:30-00:00:40 activity is split at local midnight into 30 s and 40 s', () => {
  const start = new Date(2026, 10, 29, 23, 59, 30).getTime();
  const end = new Date(2026, 10, 30, 0, 0, 40).getTime();
  const midnight = new Date(2026, 10, 30).getTime();
  const activity = openActivity(TAB, start);
  const sessions = closeActivity(activity, end);

  assert.equal(sessions.length, 2);
  const [first, second] = sessions;
  assert.equal(first.day, '2026-11-29');
  assert.equal(second.day, '2026-11-30');
  assert.equal(first.durationSec, 30);
  assert.equal(second.durationSec, 40);
  assert.equal(first.start, start);
  assert.equal(first.end, midnight);
  assert.equal(second.start, midnight);
  assert.equal(second.end, end);

  assert.equal(first.id, activity.sessionId);
  assert.match(second.id, UUID);
  assert.notEqual(second.id, first.id);
  assert.equal(second.url, first.url);
  assert.equal(second.title, first.title);
});

test('an activity across two midnights gives one session per day', () => {
  const activity = openActivity(TAB, new Date(2026, 10, 29, 23, 0).getTime());
  const sessions = closeActivity(activity, new Date(2026, 11, 1, 1, 0).getTime());
  assert.deepEqual(
    sessions.map((s) => [s.day, s.durationSec]),
    [
      ['2026-11-29', 3600],
      ['2026-11-30', 86400],
      ['2026-12-01', 3600],
    ],
  );
  assert.equal(new Set(sessions.map((s) => s.id)).size, 3);
});

test('a video watched across midnight shares watchedSec between the days by duration, counted once', () => {
  // 23:59:00 - 00:02:00: 60 s before midnight and 120 s after, 90 s of playback in all.
  const activity = openActivity(
    { ...VIDEO, yt: { ...VIDEO.yt, watchedSec: 90, maxPositionSec: 700 } },
    new Date(2026, 10, 29, 23, 59).getTime(),
  );
  const sessions = closeActivity(activity, new Date(2026, 10, 30, 0, 2).getTime());
  assert.deepEqual(
    sessions.map((s) => [s.day, s.durationSec, s.yt.watchedSec]),
    [
      ['2026-11-29', 60, 30],
      ['2026-11-30', 120, 60],
    ],
  );
  // Facts about the video itself are not shares: every part keeps them.
  assert.ok(sessions.every((s) => s.yt.videoDurationSec === 1260 && s.yt.maxPositionSec === 700));
  // The activity itself is untouched, and odd shares still add up to the whole.
  assert.equal(activity.data.yt.watchedSec, 90);
  const odd = openActivity({ ...VIDEO, yt: { ...VIDEO.yt, watchedSec: 10 } }, new Date(2026, 10, 29, 23, 0).getTime());
  const parts = closeActivity(odd, new Date(2026, 11, 1, 1, 0).getTime());
  assert.equal(parts.length, 3);
  assert.equal(Math.round(parts.reduce((total, s) => total + s.yt.watchedSec, 0) * 1000), 10_000);
});

test('an activity ending exactly at midnight is not split', () => {
  const activity = openActivity(TAB, at(23, 59));
  const sessions = closeActivity(activity, new Date(2026, 10, 30).getTime());
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].durationSec, 60);
});

// --- resumeAfterWake ------------------------------------------------------------------

function seenAt(lastSeen) {
  return checkpoint(openActivity(TAB, at(10, 0)), lastSeen).activity;
}

test('a wake 91 s after lastSeen closes the activity at lastSeen', () => {
  const lastSeen = at(10, 1);
  const activity = seenAt(lastSeen);
  const wake = lastSeen + 91_000;
  const result = resumeAfterWake(activity, wake);

  assert.equal(result.activity, null);
  assert.equal(result.sessions.length, 1);
  const [session] = result.sessions;
  assert.equal(session.id, activity.sessionId);
  assert.equal(session.end, lastSeen);
  assert.equal(session.durationSec, 60);
  assert.equal(session.updatedAt, wake);
});

test('a wake 89 s after lastSeen leaves the activity unchanged', () => {
  const activity = seenAt(at(10, 1));
  const before = structuredClone(activity);
  const result = resumeAfterWake(activity, at(10, 1) + 89_000);
  assert.equal(result.activity, activity);
  assert.deepEqual(activity, before);
  assert.deepEqual(result.sessions, []);
});

test(`the wake threshold is ${WAKE_GAP_MS} ms, exclusive`, () => {
  const activity = seenAt(at(10, 1));
  assert.equal(resumeAfterWake(activity, at(10, 1) + WAKE_GAP_MS).activity, activity);
  assert.equal(resumeAfterWake(activity, at(10, 1) + WAKE_GAP_MS + 1).activity, null);
});

test('a wake closing at lastSeen splits at midnight and drops a short activity', () => {
  const opened = openActivity(TAB, at(23, 59, 30));
  const lastSeen = new Date(2026, 10, 30, 0, 0, 40).getTime();
  const { activity } = checkpoint(opened, lastSeen);
  const split = resumeAfterWake(activity, lastSeen + 3_600_000);
  assert.deepEqual(split.sessions.map((s) => [s.day, s.durationSec]), [
    ['2026-11-29', 30],
    ['2026-11-30', 40],
  ]);

  const neverCheckpointed = openActivity(TAB, at(10, 0));
  const dropped = resumeAfterWake(neverCheckpointed, at(11, 0));
  assert.equal(dropped.activity, null);
  assert.deepEqual(dropped.sessions, []);
});

test('a wake with no stored activity does nothing', () => {
  assert.deepEqual(resumeAfterWake(null, at(10, 0)), { activity: null, sessions: [] });
  assert.deepEqual(resumeAfterWake(undefined, at(10, 0)), { activity: null, sessions: [] });
});

// --- the session record ---------------------------------------------------------------

const RECORD_FIELDS = [
  'id', 'start', 'end', 'durationSec', 'day', 'device', 'source', 'url', 'domain', 'title',
  'mode', 'timePrecision', 'estimated', 'category', 'categorySource', 'yt', 'search',
  'updatedAt',
];

test('a tab session has every field of the spec record, with the M1 defaults', () => {
  const [session] = closeActivity(openActivity(TAB, at(10, 0)), at(10, 1));
  assert.deepEqual(Object.keys(session).sort(), [...RECORD_FIELDS].sort());
  assert.deepEqual(
    { ...session, id: 'x' },
    {
      id: 'x',
      start: at(10, 0),
      end: at(10, 1),
      durationSec: 60,
      day: '2026-11-29',
      device: 'pc',
      source: 'tab',
      url: 'https://example.com/article?id=7',
      domain: 'example.com',
      title: 'An article',
      mode: 'foreground',
      timePrecision: 'exact',
      estimated: false,
      category: 'non classificato',
      categorySource: 'default',
      yt: null,
      search: null,
      updatedAt: at(10, 1),
    },
  );
});

test('a session on a search results page carries the search', () => {
  const google = { url: 'https://www.google.com/search?q=indexeddb&sourceid=chrome', title: 'g' };
  const [session] = closeActivity(openActivity(google, at(10, 0)), at(10, 1));
  assert.deepEqual(session.search, { engine: 'google', query: 'indexeddb' });
  assert.equal(session.url, 'https://www.google.com/search?q=indexeddb');
  assert.equal(session.domain, 'google.com');

  const youtube = { url: 'https://www.youtube.com/results?search_query=lofi+beats', title: 'y' };
  const [ytSearch] = closeActivity(openActivity(youtube, at(10, 0)), at(10, 1));
  assert.deepEqual(ytSearch.search, { engine: 'youtube', query: 'lofi beats' });
  assert.equal(ytSearch.source, 'tab');
  assert.equal(ytSearch.yt, null);
});

test('a YouTube video session has source youtube, its mode and a copy of the yt fields', () => {
  const data = { ...VIDEO, mode: 'background_audio' };
  const activity = openActivity(data, at(10, 0));
  const [session] = closeActivity(activity, at(10, 2));
  assert.equal(session.source, 'youtube');
  assert.equal(session.mode, 'background_audio');
  assert.equal(session.url, 'https://www.youtube.com/watch?v=abc123');
  assert.equal(session.domain, 'youtube.com');
  assert.deepEqual(session.yt, VIDEO.yt);
  assert.notEqual(session.yt, activity.data.yt);
  assert.equal(session.search, null);
});

test('an explicit source in the activity data wins', () => {
  const [session] = closeActivity(openActivity({ ...TAB, source: 'youtube' }, at(10, 0)), at(10, 1));
  assert.equal(session.source, 'youtube');
});
