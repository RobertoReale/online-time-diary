// background/yt-history-sync.js, deduplication and saving (spec B3b, "Deduplica e
// salvataggio") and the adapter's modes 1 and 2, on a fake chrome.* and an in-memory
// store; plus the content script's answer to the mode 2 message. The page is the
// hand-built tests/fixtures/feed-history-synthetic.html; nothing here reaches the network.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  LAST_YT_HISTORY_VIDEO_KEY,
  MAX_VIDEO_ESTIMATE_SEC,
  NO_VIDEOS_WARNING_MS,
  SHORT_ESTIMATE_SEC,
  YOUTUBE_TABS,
  YT_HISTORY_LAST_READ_KEY,
  YT_HISTORY_NO_VIDEOS_SINCE_KEY,
  YT_HISTORY_READ_MESSAGE,
  YT_HISTORY_SYNC_ALARM,
  YT_HISTORY_SYNC_PERIOD_MIN,
  YT_HISTORY_WARNING_KEY,
  createYtHistorySync,
  decideNewSessions,
  estimatedDurationSec,
  noVideosState,
  pcVideoDayKeys,
  readHistoryPage,
} from '../background/yt-history-sync.js';
import { ytSeenEntries } from '../background/yt-meta.js';
import { createFakeChrome } from './helpers/fake-chrome.js';
import { loadContentScript } from './helpers/load-content-script.js';

const FIXTURE = readFileSync(new URL('./fixtures/feed-history-synthetic.html', import.meta.url), 'utf8');
const HISTORY_URL = 'https://www.youtube.com/feed/history';

/** A time on Monday 30 November 2026, local: the day the fixture's headers are read. */
function at(hour, minute = 0, day = 30) {
  return new Date(2026, 10, day, hour, minute).getTime();
}

/** One video as collectVideos gives it. */
function video(videoId, day, { title = `Titolo ${videoId}`, channel = null, durationSec = null, isShort = false } = {}) {
  return { videoId, title, channel, durationSec, isShort, day };
}

/** The session of `videoId` among `records`. */
function sessionOf(records, videoId) {
  return records.find((record) => record.yt.videoId === videoId);
}

// --- decideNewSessions ---------------------------------------------------------------

test('decideNewSessions: a video watched on the PC the same day is skipped, on another day it is not', () => {
  const videos = [video('pcVideo0001', '2026-11-30'), video('pcVideo0001', '2026-11-29'), video('phoneOnly01', '2026-11-30')];
  const pcSessions = [
    { device: 'pc', day: '2026-11-30', yt: { videoId: 'pcVideo0001' } },
    { device: 'pc', day: '2026-11-30', yt: null },
    // A phone session of the same video is not the PC's: it does not count here.
    { device: 'phone', day: '2026-11-30', yt: { videoId: 'phoneOnly01' } },
  ];
  const records = decideNewSessions(videos, { pcVideoDays: pcVideoDayKeys(pcSessions), ytSeen: new Set(), readAt: at(15) });
  assert.deepEqual(
    records.map((record) => record.id),
    ['yt-pcVideo0001-2026-11-29', 'yt-phoneOnly01-2026-11-30'],
  );
});

test('pcVideoDayKeys: the videoId|day keys of the PC sessions of a video only', () => {
  const keys = pcVideoDayKeys([
    { device: 'pc', day: '2026-11-30', yt: { videoId: 'aaaaaaaaaaa' } },
    { device: 'pc', day: '2026-11-29', yt: { videoId: 'aaaaaaaaaaa' } },
    { device: 'phone', day: '2026-11-30', yt: { videoId: 'bbbbbbbbbbb' } },
    { device: 'pc', day: '2026-11-30', yt: null },
  ]);
  assert.deepEqual([...keys].sort(), ['aaaaaaaaaaa|2026-11-29', 'aaaaaaaaaaa|2026-11-30']);
});

test('decideNewSessions: a video already in ytSeen that day is skipped', () => {
  const videos = [video('seenVideo01', '2026-11-30'), video('seenVideo01', '2026-11-28')];
  const records = decideNewSessions(videos, { pcVideoDays: new Set(), ytSeen: new Set(['seenVideo01|2026-11-30']), readAt: at(15) });
  assert.deepEqual(records.map((record) => record.id), ['yt-seenVideo01-2026-11-28']);
});

test('decideNewSessions: a second read of the same page creates nothing new, and ids are deterministic', () => {
  const data = readHistoryPage(FIXTURE, { url: HISTORY_URL, now: at(15) });
  const first = decideNewSessions(data.videos, { pcVideoDays: new Set(), ytSeen: new Set(), readAt: at(15) });
  assert.equal(first.length, 12);
  for (const record of first) assert.equal(record.id, `yt-${record.yt.videoId}-${record.day}`);
  // The same page read again 20 minutes later, with the ytSeen rows the first write left.
  const seen = new Set(ytSeenEntries(first).map((entry) => entry.key));
  const again = readHistoryPage(FIXTURE, { url: HISTORY_URL, now: at(15, 20) });
  assert.deepEqual(decideNewSessions(again.videos, { pcVideoDays: new Set(), ytSeen: seen, readAt: at(15, 20) }), []);
  // Without ytSeen the ids would still be the same, so a put would replace, never add.
  const replayed = decideNewSessions(again.videos, { pcVideoDays: new Set(), ytSeen: new Set(), readAt: at(15, 20) });
  assert.deepEqual(replayed.map((record) => record.id), first.map((record) => record.id));
});

test('decideNewSessions: the same video twice in one list on the same day gives one session', () => {
  const records = decideNewSessions([video('twiceVideo1', '2026-11-30'), video('twiceVideo1', '2026-11-30')], { readAt: at(15) });
  assert.equal(records.length, 1);
});

test('decideNewSessions: a video whose day is unknown is skipped', () => {
  const records = decideNewSessions([video('noDayVideo1', null), video('withDay0001', '2026-11-30')], { readAt: at(15) });
  assert.deepEqual(records.map((record) => record.yt.videoId), ['withDay0001']);
});

test('decideNewSessions: a video of today ends at the read time with approx precision', () => {
  const [record] = decideNewSessions([video('todayVideo1', '2026-11-30', { durationSec: 300 })], { readAt: at(15, 7) });
  assert.equal(record.start, at(15, 2));
  assert.equal(record.end, at(15, 7));
  assert.equal(record.timePrecision, 'approx');
  assert.equal(record.day, '2026-11-30');
});

test('decideNewSessions: the videos of today one read finds are placed one before the other, newest last', () => {
  const records = decideNewSessions(
    [
      video('newestVid01', '2026-11-30', { durationSec: 600 }),
      video('pastDayVid1', '2026-11-29', { durationSec: 300 }),
      video('olderVid001', '2026-11-30', { durationSec: 3600 }),
      video('oldestVid01', '2026-11-30', { isShort: true }),
    ],
    { readAt: at(15, 30) },
  );
  const span = (id) => [sessionOf(records, id).start, sessionOf(records, id).end];
  assert.deepEqual(span('newestVid01'), [at(15, 20), at(15, 30)]);
  assert.deepEqual(span('olderVid001'), [at(15, 0), at(15, 20)]);
  assert.deepEqual(span('oldestVid01'), [at(15, 0) - 30_000, at(15, 0)]);
  assert.equal(sessionOf(records, 'pastDayVid1').start, new Date(2026, 10, 29, 12, 0).getTime());
});

test('decideNewSessions: a video of a past day starts at noon of that day with day precision', () => {
  const [record] = decideNewSessions([video('pastVideo01', '2026-11-27', { durationSec: 300 })], { readAt: at(15, 7) });
  assert.equal(record.start, new Date(2026, 10, 27, 12, 0).getTime());
  assert.equal(record.end, new Date(2026, 10, 27, 12, 5).getTime());
  assert.equal(record.timePrecision, 'day');
  assert.equal(record.day, '2026-11-27');
});

test('decideNewSessions: today is the local day of the read, also just after midnight', () => {
  const readAt = new Date(2026, 11, 1, 0, 10).getTime();
  const records = decideNewSessions([video('decVideo001', '2026-12-01'), video('novVideo001', '2026-11-30')], { readAt });
  assert.equal(sessionOf(records, 'decVideo001').timePrecision, 'approx');
  assert.equal(sessionOf(records, 'novVideo001').timePrecision, 'day');
  assert.equal(sessionOf(records, 'novVideo001').start, at(12));
});

test('decideNewSessions: the duration is the video duration capped at 20 minutes', () => {
  const records = decideNewSessions(
    [
      video('shortVideo1', '2026-11-29', { durationSec: 12 * 60 + 34 }),
      video('exactly20m1', '2026-11-29', { durationSec: 20 * 60 }),
      video('longVideo01', '2026-11-29', { durationSec: 3723 }),
    ],
    { readAt: at(15) },
  );
  assert.equal(MAX_VIDEO_ESTIMATE_SEC, 20 * 60);
  assert.equal(sessionOf(records, 'shortVideo1').durationSec, 12 * 60 + 34);
  assert.equal(sessionOf(records, 'exactly20m1').durationSec, 20 * 60);
  assert.equal(sessionOf(records, 'longVideo01').durationSec, 20 * 60);
  assert.equal(sessionOf(records, 'longVideo01').end - sessionOf(records, 'longVideo01').start, 20 * 60 * 1000);
  // The video's own duration is kept as it is.
  assert.equal(sessionOf(records, 'longVideo01').yt.videoDurationSec, 3723);
});

test('decideNewSessions: a Short counts 30 seconds, whatever its duration', () => {
  const records = decideNewSessions(
    [video('shortsNoDur', '2026-11-30', { isShort: true }), video('shortsWithD', '2026-11-30', { isShort: true, durationSec: 59 })],
    { readAt: at(15) },
  );
  assert.equal(SHORT_ESTIMATE_SEC, 30);
  for (const record of records) {
    assert.equal(record.durationSec, 30);
    assert.equal(record.end - record.start, 30_000);
    assert.equal(record.yt.isShort, true);
    assert.equal(record.url, `https://www.youtube.com/shorts/${record.yt.videoId}`);
  }
});

test('estimatedDurationSec: a video whose duration is unknown counts as the cap', () => {
  assert.equal(estimatedDurationSec(video('liveVideo01', '2026-11-30')), MAX_VIDEO_ESTIMATE_SEC);
  assert.equal(estimatedDurationSec(video('zeroVideo01', '2026-11-30', { durationSec: 0 })), MAX_VIDEO_ESTIMATE_SEC);
});

test('decideNewSessions: an estimate of today never starts before midnight', () => {
  const readAt = new Date(2026, 11, 1, 0, 5).getTime();
  const [record] = decideNewSessions([video('earlyVideo1', '2026-12-01', { durationSec: 600 })], { readAt });
  assert.equal(record.start, new Date(2026, 11, 1, 0, 0).getTime());
  assert.equal(record.end, readAt);
  assert.equal(record.durationSec, 300);
});

test('decideNewSessions: the session record of a phone video', () => {
  const [record] = decideNewSessions(
    [video('recordVideo', '2026-11-29', { title: 'Un titolo', channel: 'Un canale', durationSec: 125 })],
    { readAt: at(15) },
  );
  assert.deepEqual(record, {
    id: 'yt-recordVideo-2026-11-29',
    start: at(12, 0, 29),
    end: at(12, 0, 29) + 125_000,
    durationSec: 125,
    day: '2026-11-29',
    device: 'phone',
    source: 'yt_account',
    url: 'https://www.youtube.com/watch?v=recordVideo',
    domain: 'youtube.com',
    title: 'Un titolo',
    mode: 'foreground',
    timePrecision: 'day',
    estimated: true,
    category: 'non classificato',
    categorySource: 'default',
    yt: {
      videoId: 'recordVideo',
      channel: 'Un canale',
      channelUrl: null,
      isShort: false,
      videoDurationSec: 125,
      watchedSec: null,
      maxPositionSec: null,
    },
    search: null,
    updatedAt: at(15),
  });
});

// --- readHistoryPage, noVideosState ----------------------------------------------------

test('readHistoryPage: the fixture gives its videos and no reason', () => {
  const page = readHistoryPage(FIXTURE, { url: HISTORY_URL, now: at(15) });
  assert.equal(page.videos.length, 12);
  assert.equal(page.reason, null);
});

test('readHistoryPage: why a page gives no video', () => {
  const empty = '<script>var ytInitialData = {"contents":{"sectionListRenderer":{"contents":[]}}};</script>';
  assert.equal(readHistoryPage(empty, { url: HISTORY_URL, now: at(15) }).reason, 'no-videos');
  assert.equal(readHistoryPage('<html><body>Errore</body></html>', { url: HISTORY_URL, now: at(15) }).reason, 'no-initial-data');
  assert.equal(readHistoryPage('<html></html>', { url: 'https://accounts.google.com/v3/signin/identifier', now: at(15) }).reason, 'signed-out');
  const signInPrompt = `${empty}<a href="https://accounts.google.com/ServiceLogin?service=youtube">Accedi</a>`;
  assert.equal(readHistoryPage(signInPrompt, { url: HISTORY_URL, now: at(15) }).reason, 'signed-out');
  assert.equal(readHistoryPage(undefined, { now: at(15) }).reason, 'no-initial-data');
});

test('readHistoryPage: the page\'s own LOGGED_IN decides, not the sign-in address every page carries', () => {
  // The owner's real page (task M6.5) is signed in and still holds SIGNIN_URL in its ytcfg.
  const ytcfg = (loggedIn) => `<script>ytcfg.set({"LOGGED_IN":${loggedIn},"SESSION_INDEX":"0","SIGNIN_URL":"https://accounts.google.com/ServiceLogin?service=youtube"});</script>`;
  const empty = '<script>var ytInitialData = {"contents":{"sectionListRenderer":{"contents":[]}}};</script>';
  assert.equal(readHistoryPage(`${ytcfg(true)}${empty}`, { url: HISTORY_URL, now: at(15) }).reason, 'no-videos');
  assert.equal(readHistoryPage(`${ytcfg(false)}${empty}`, { url: HISTORY_URL, now: at(15) }).reason, 'signed-out');
  const statedOnly = '<script>ytcfg.set({"LOGGED_IN" : false});</script>';
  assert.equal(readHistoryPage(`${statedOnly}${empty}`, { url: HISTORY_URL, now: at(15) }).reason, 'signed-out');
  assert.equal(readHistoryPage(`${ytcfg(true)}${empty}`, { url: 'https://accounts.google.com/v3/signin/identifier', now: at(15) }).reason, 'signed-out');
  assert.equal(readHistoryPage(`${ytcfg(true)}${FIXTURE}`, { url: HISTORY_URL, now: at(15) }).reason, null);
});

test('noVideosState: the warning is set once reads have found no video for 24 hours', () => {
  const first = noVideosState({ noVideosSince: null, found: 0, readAt: at(10) });
  assert.deepEqual(first, { noVideosSince: at(10), warning: false });
  const almost = noVideosState({ noVideosSince: first.noVideosSince, found: 0, readAt: at(10) + NO_VIDEOS_WARNING_MS - 1 });
  assert.deepEqual(almost, { noVideosSince: at(10), warning: false });
  const day = noVideosState({ noVideosSince: first.noVideosSince, found: 0, readAt: at(10) + NO_VIDEOS_WARNING_MS });
  assert.deepEqual(day, { noVideosSince: at(10), warning: true });
  assert.deepEqual(noVideosState({ noVideosSince: at(10), found: 3, readAt: at(11, 0, 31) }), { noVideosSince: null, warning: false });
});

// --- The adapter -----------------------------------------------------------------------

/** A response of the page request. */
function response(html, { status = 200, url = HISTORY_URL } = {}) {
  return { ok: status >= 200 && status < 300, status, url, text: async () => html };
}

/**
 * A YouTube history sync on a fake Chrome with an in-memory store that writes ytSeen rows
 * the way the service worker does. `page` answers the mode 1 request (a response, or an
 * Error to throw).
 */
function setup({ now = at(15), page = response(FIXTURE), sessions = [] } = {}) {
  const { chrome, state } = createFakeChrome();
  const clock = { now };
  const db = { meta: new Map(), sessions: new Map(sessions.map((s) => [s.id, s])), ytSeen: new Set(), writes: [] };
  const requests = [];
  const store = {
    async getMeta(key) {
      return db.meta.get(key);
    },
    async setMeta(key, value) {
      db.meta.set(key, value);
    },
    async putSessions(records) {
      db.writes.push(records);
      for (const record of records) db.sessions.set(record.id, record);
      for (const entry of ytSeenEntries(records)) db.ytSeen.add(entry.key);
    },
    async pcVideoKeys(days) {
      return pcVideoDayKeys([...db.sessions.values()].filter((session) => days.includes(session.day)));
    },
    async seenKeys(keys) {
      return new Set(keys.filter((key) => db.ytSeen.has(key)));
    },
  };
  const sync = createYtHistorySync({
    chrome,
    store,
    request: async (url, init) => {
      requests.push({ url, init });
      if (clock.page instanceof Error) throw clock.page;
      return clock.page;
    },
    now: () => clock.now,
  });
  clock.page = page;
  return { chrome, state, clock, db, requests, sync };
}

/** A YouTube tab whose content script answers the mode 2 message with `answer`. */
function youtubeTab(state, id, answer, extra = {}) {
  state.tabs.push({ id, windowId: 1, active: false, url: 'https://www.youtube.com/watch?v=abcdefghijk', ...extra });
  if (answer !== undefined) state.tabMessages.set(id, async () => answer);
}

test('adapter mode 1: the service worker reads the page with its cookies and writes the new videos', async () => {
  const { db, requests, sync, state } = setup();
  const outcome = await sync.run();
  assert.deepEqual(requests, [{ url: HISTORY_URL, init: { credentials: 'include' } }]);
  assert.deepEqual(state.sentMessages, []);
  assert.deepEqual(outcome, { at: at(15), mode: 'worker', videos: 12, written: 12, reasons: { worker: null, tab: null } });
  assert.equal(db.sessions.size, 12);
  assert.ok([...db.sessions.values()].every((session) => session.device === 'phone' && session.source === 'yt_account'));
  assert.equal(db.meta.get(LAST_YT_HISTORY_VIDEO_KEY), at(15));
  assert.deepEqual(db.meta.get(YT_HISTORY_LAST_READ_KEY), outcome);
  assert.equal(db.meta.get(YT_HISTORY_WARNING_KEY), false);
});

test('adapter: a second read creates nothing new and leaves the first sessions as they were', async () => {
  const { db, clock, sync } = setup();
  await sync.run();
  const before = structuredClone([...db.sessions.values()]);
  clock.now = at(15, 20);
  const outcome = await sync.run();
  assert.equal(outcome.videos, 12);
  assert.equal(outcome.written, 0);
  assert.equal(db.writes.length, 1);
  assert.deepEqual([...db.sessions.values()], before);
  assert.equal(db.meta.get(LAST_YT_HISTORY_VIDEO_KEY), at(15, 20));
});

test('adapter: a video the PC recorded that day is not written', async () => {
  const pc = { id: 'pc-1', device: 'pc', source: 'youtube', day: '2026-11-30', yt: { videoId: 'oggiVideo01' } };
  const { db, sync } = setup({ sessions: [pc] });
  const outcome = await sync.run();
  assert.equal(outcome.written, 11);
  assert.equal(db.sessions.has('yt-oggiVideo01-2026-11-30'), false);
  // The same video on the day before was not on the PC: it is written.
  assert.equal(db.sessions.has('yt-oggiVideo01-2026-11-29'), true);
});

test('adapter mode 2: a sign-in page sends the request through an open YouTube tab', async () => {
  const signIn = response('<html>Accedi</html>', { url: 'https://accounts.google.com/v3/signin/identifier' });
  const { db, state, sync } = setup({ page: signIn });
  // A discarded tab runs no script, a tab without the content script cannot answer, a
  // tab that is not YouTube is never asked.
  youtubeTab(state, 7, undefined, { discarded: true });
  youtubeTab(state, 8, undefined);
  state.tabs.push({ id: 9, windowId: 1, url: 'https://example.com/' });
  state.tabMessages.set(9, async () => ({ ok: true, status: 200, url: HISTORY_URL, html: FIXTURE }));
  youtubeTab(state, 10, { ok: true, status: 200, url: HISTORY_URL, html: FIXTURE });
  const outcome = await sync.run();
  assert.deepEqual(
    state.sentMessages,
    [{ tabId: 8, message: { type: YT_HISTORY_READ_MESSAGE } }, { tabId: 10, message: { type: YT_HISTORY_READ_MESSAGE } }],
  );
  assert.deepEqual(outcome, { at: at(15), mode: 'tab', videos: 12, written: 12, reasons: { worker: 'signed-out', tab: null } });
  assert.equal(db.sessions.size, 12);
});

test('adapter mode 2: a page with no video from mode 1 also goes through a tab; a failed request does too', async () => {
  for (const page of [response('<html></html>'), response('', { status: 500 }), new Error('offline')]) {
    const { state, sync } = setup({ page });
    youtubeTab(state, 3, { ok: true, status: 200, url: HISTORY_URL, html: FIXTURE });
    const outcome = await sync.run();
    assert.equal(outcome.mode, 'tab');
    assert.equal(outcome.written, 12);
  }
});

test('adapter: when neither mode works, the reasons go to meta and nothing is written', async () => {
  const signIn = response('<html>Accedi</html>', { url: 'https://accounts.google.com/v3/signin/identifier' });
  const { db, state, clock, sync } = setup({ page: signIn });
  let outcome = await sync.run();
  assert.deepEqual(outcome, { at: at(15), mode: null, videos: 0, written: 0, reasons: { worker: 'signed-out', tab: 'no-youtube-tab' } });
  assert.deepEqual(db.meta.get(YT_HISTORY_LAST_READ_KEY), outcome);
  assert.equal(db.meta.get(LAST_YT_HISTORY_VIDEO_KEY), undefined);
  assert.equal(db.writes.length, 0);

  youtubeTab(state, 4, undefined);
  outcome = await sync.run();
  assert.deepEqual(outcome.reasons, { worker: 'signed-out', tab: 'no-content-script' });

  state.tabMessages.set(4, async () => ({ ok: false, status: 403, url: HISTORY_URL, html: '' }));
  outcome = await sync.run();
  assert.deepEqual(outcome.reasons, { worker: 'signed-out', tab: 'http-403' });

  state.tabMessages.set(4, async () => ({ ok: false, status: null, error: 'Failed' }));
  clock.page = new Error('offline');
  outcome = await sync.run();
  assert.deepEqual(outcome.reasons, { worker: 'request-failed', tab: 'request-failed' });
  assert.equal(db.writes.length, 0);
});

test('adapter: 24 hours of reads with no video set the warning flag; a read with videos clears it', async () => {
  const { db, clock, sync } = setup({ page: response('<html></html>') });
  await sync.run();
  assert.equal(db.meta.get(YT_HISTORY_NO_VIDEOS_SINCE_KEY), at(15));
  assert.equal(db.meta.get(YT_HISTORY_WARNING_KEY), false);
  clock.now = new Date(2026, 11, 1, 14, 59).getTime(); // 23 h 59 min later
  await sync.run();
  assert.equal(db.meta.get(YT_HISTORY_WARNING_KEY), false);
  clock.now = new Date(2026, 11, 1, 15, 0).getTime(); // 24 h later
  await sync.run();
  assert.equal(db.meta.get(YT_HISTORY_WARNING_KEY), true);
  assert.equal(db.meta.get(YT_HISTORY_NO_VIDEOS_SINCE_KEY), at(15));
  clock.page = response(FIXTURE);
  clock.now = new Date(2026, 11, 1, 15, 20).getTime();
  await sync.run();
  assert.equal(db.meta.get(YT_HISTORY_WARNING_KEY), false);
  assert.equal(db.meta.get(YT_HISTORY_NO_VIDEOS_SINCE_KEY), null);
  assert.equal(db.meta.get(LAST_YT_HISTORY_VIDEO_KEY), clock.now);
});

test('adapter: register creates the 20-minute alarm once and reads on it, not on other alarms', async () => {
  const { chrome, state, requests, sync } = setup();
  await sync.register();
  assert.deepEqual(state.alarms.get(YT_HISTORY_SYNC_ALARM), { name: YT_HISTORY_SYNC_ALARM, periodInMinutes: YT_HISTORY_SYNC_PERIOD_MIN });
  assert.equal(YT_HISTORY_SYNC_PERIOD_MIN, 20);
  // An existing alarm is kept: creating it again would move its next run.
  const other = setup();
  other.state.alarms.set(YT_HISTORY_SYNC_ALARM, { name: YT_HISTORY_SYNC_ALARM, periodInMinutes: 20, kept: true });
  await other.sync.register();
  assert.equal(other.state.alarms.get(YT_HISTORY_SYNC_ALARM).kept, true);
  await chrome.alarms.onAlarm.dispatch({ name: 'history-sync' });
  assert.equal(requests.length, 0);
  await chrome.alarms.onAlarm.dispatch({ name: YT_HISTORY_SYNC_ALARM });
  assert.equal(requests.length, 1);
});

test('adapter: the tabs of mode 2 are the YouTube pages the content script runs on', () => {
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.ok(manifest.content_scripts.some((script) => script.matches.includes(YOUTUBE_TABS)));
});

// --- The content script's side of mode 2 -----------------------------------------------

test('content script: answers the history message with the page it requests from its origin', async () => {
  const script = loadContentScript();
  const requests = [];
  const answer = await new Promise((resolve) => {
    const kept = script.answerHistoryRequest({ type: YT_HISTORY_READ_MESSAGE }, resolve, async (url, init) => {
      requests.push({ url, init: { ...init } });
      return response(FIXTURE);
    });
    assert.equal(kept, true);
  });
  assert.deepEqual(requests, [{ url: HISTORY_URL, init: { credentials: 'include' } }]);
  assert.deepEqual({ ...answer }, { ok: true, status: 200, url: HISTORY_URL, html: FIXTURE });
});

test('content script: a failed request answers ok false; other messages are not its own', async () => {
  const script = loadContentScript();
  const failed = await new Promise((resolve) => {
    script.answerHistoryRequest({ type: YT_HISTORY_READ_MESSAGE }, resolve, async () => {
      throw new Error('offline');
    });
  });
  assert.deepEqual({ ...failed }, { ok: false, status: null, error: 'offline' });
  const refused = await new Promise((resolve) => {
    script.answerHistoryRequest({ type: YT_HISTORY_READ_MESSAGE }, resolve, async () => response('', { status: 403 }));
  });
  assert.deepEqual({ ...refused }, { ok: false, status: 403, url: HISTORY_URL, html: '' });
  let called = false;
  assert.equal(script.answerHistoryRequest({ type: 'heartbeat' }, () => {}, async () => { called = true; }), false);
  assert.equal(called, false);
});
