// background/backfill.js (PLAN.md task M9.1): the pure planning of the history backfill,
// and the adapter driven by a fake chrome.* (tests/helpers/fake-chrome.js) with an
// in-memory store.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  BACKFILL_META_KEY,
  BACKFILL_SEARCH_MAX_RESULTS,
  TRACKING_STARTED_META_KEY,
  createBackfill,
  planBackfill,
  trackingStartFrom,
} from '../background/backfill.js';
import { createFakeChrome } from './helpers/fake-chrome.js';

/** Local time on 29 November 2026, or on another day of that month (PLAN.md section 1). */
function at(hours, minutes, seconds = 0, day = 29) {
  return new Date(2026, 10, day, hours, minutes, seconds).getTime();
}

const MIN = 60 * 1000;
const STARTED = at(18, 0);

/** A VisitItem with its page's url and title, made on this PC unless `isLocal` says so. */
function visit(visitId, visitTime, { url = 'https://site-a.test/', title = 'Sito A', transition = 'link', isLocal = true } = {}) {
  return { id: '1', visitId: String(visitId), visitTime, referringVisitId: '0', transition, isLocal, url, title };
}

function plan(visits, trackingStartedAt = STARTED) {
  return planBackfill(visits, { trackingStartedAt });
}

test('planBackfill keeps only the visits before trackingStartedAt', () => {
  const sessions = plan([visit(1, STARTED - 1), visit(2, STARTED), visit(3, STARTED + MIN), visit(4, at(9, 0))]);
  assert.deepEqual(sessions.map((s) => s.id), ['hist-4', 'hist-1']);
});

test('planBackfill: local visits are the PC with hist- ids, remote ones the phone with sync- ids', () => {
  const sessions = plan([
    visit(10, at(9, 0), { isLocal: true }),
    visit(11, at(9, 1), { isLocal: false }),
    // A Chrome without isLocal cannot say: the visit is taken as this PC's.
    { ...visit(12, at(9, 2)), isLocal: undefined },
  ]);
  assert.deepEqual(
    sessions.map((s) => [s.id, s.device]),
    [
      ['hist-10', 'pc'],
      ['sync-11', 'phone'],
      ['hist-12', 'pc'],
    ],
  );
  for (const session of sessions) {
    assert.equal(session.source, 'backfill');
    assert.equal(session.timePrecision, 'exact');
    assert.equal(session.estimated, true);
  }
});

test('planBackfill drops reload, auto_subframe and manual_subframe, and ignored pages', () => {
  const sessions = plan([
    visit(1, at(9, 0), { transition: 'link' }),
    visit(2, at(9, 1), { transition: 'reload' }),
    visit(3, at(9, 2), { transition: 'auto_subframe' }),
    visit(4, at(9, 3), { transition: 'manual_subframe' }),
    visit(5, at(9, 4), { transition: 'typed' }),
    visit(6, at(9, 5), { url: 'chrome://newtab/' }),
    visit(7, at(9, 6), { url: 'file:///C:/notes.txt' }),
  ]);
  assert.deepEqual(sessions.map((s) => s.id), ['hist-1', 'hist-5']);
});

test('planBackfill estimates durations per device: 5 min cap, 1 min for the last of a series', () => {
  const sessions = plan([
    // The PC: 2 min to the next, then 20 min (capped at 5), then the last.
    visit(1, at(9, 0)),
    visit(2, at(9, 2)),
    visit(3, at(9, 22)),
    // The phone, interleaved: its own series, not cut by the PC's visits.
    visit(4, at(9, 1), { isLocal: false }),
    visit(5, at(9, 4), { isLocal: false }),
  ]);
  const byId = Object.fromEntries(sessions.map((s) => [s.id, s]));
  assert.equal(byId['hist-1'].durationSec, 120);
  assert.equal(byId['hist-2'].durationSec, 300);
  assert.equal(byId['hist-3'].durationSec, 60);
  assert.equal(byId['sync-4'].durationSec, 180);
  assert.equal(byId['sync-5'].durationSec, 60);
  assert.equal(byId['hist-1'].end, at(9, 2));
  assert.equal(byId['hist-2'].end, at(9, 7));
});

test('planBackfill ends an estimate at local midnight', () => {
  const [session] = plan([visit(1, at(23, 59, 30, 28))]);
  assert.equal(session.day, '2026-11-28');
  assert.equal(session.end, at(0, 0, 0, 29));
  assert.equal(session.durationSec, 30);
});

test('planBackfill: a YouTube watch or Shorts URL gets yt.videoId and the title without " - YouTube"', () => {
  const sessions = plan([
    visit(1, at(9, 0), { url: 'https://www.youtube.com/watch?v=abc123&t=42s', title: 'Un video - YouTube' }),
    visit(2, at(9, 10), { url: 'https://www.youtube.com/shorts/short9', title: 'Uno short - YouTube' }),
    visit(3, at(9, 20), { url: 'https://www.youtube.com/', title: 'YouTube' }),
  ]);
  const [watch, shorts, home] = sessions;
  assert.equal(watch.yt.videoId, 'abc123');
  assert.equal(watch.yt.isShort, false);
  assert.equal(watch.yt.watchedSec, null);
  assert.equal(watch.title, 'Un video');
  assert.equal(watch.url, 'https://www.youtube.com/watch?v=abc123');
  assert.equal(shorts.yt.videoId, 'short9');
  assert.equal(shorts.yt.isShort, true);
  assert.equal(shorts.title, 'Uno short');
  assert.equal(home.yt, null);
  assert.equal(home.title, 'YouTube');
});

test('planBackfill reads searches from the URL', () => {
  const [session] = plan([visit(1, at(9, 0), { url: 'https://www.google.com/search?q=meteo+roma&sca_esv=1' })]);
  assert.deepEqual(session.search, { engine: 'google', query: 'meteo roma' });
  assert.equal(session.url, 'https://www.google.com/search?q=meteo+roma');
  assert.equal(session.domain, 'google.com');
});

test('planning twice on the same visits yields the same ids, whatever their order', () => {
  const visits = [
    visit(1, at(9, 0)),
    visit(2, at(9, 0)),
    visit(3, at(9, 5), { isLocal: false }),
    visit(4, at(10, 0), { url: 'https://www.youtube.com/watch?v=abc123' }),
  ];
  const first = plan(visits);
  const second = plan([...visits].reverse());
  assert.deepEqual(second.map((s) => s.id), first.map((s) => s.id));
  assert.deepEqual(second, first);
});

test('trackingStartFrom is the oldest live session, or now when there is none', () => {
  assert.equal(trackingStartFrom(at(8, 0), at(12, 0)), at(8, 0));
  assert.equal(trackingStartFrom(undefined, at(12, 0)), at(12, 0));
});

// --- The adapter ---

/** A backfill on a fake Chrome with an in-memory meta table and session store. */
function setup({ now = at(12, 0), meta = {}, sessions = [], oldestLive } = {}) {
  const { chrome, state } = createFakeChrome();
  const db = {
    meta: new Map(Object.entries(meta)),
    sessions: new Map(sessions.map((s) => [s.id, s])),
    writes: [],
    progress: [],
  };
  const store = {
    async getMeta(key) {
      return db.meta.get(key);
    },
    async setMeta(key, value) {
      if (key === BACKFILL_META_KEY) db.progress.push(value);
      db.meta.set(key, value);
    },
    async oldestLiveStart() {
      return oldestLive;
    },
    async putNewSessions(records) {
      db.writes.push(records);
      const fresh = records.filter((record) => !db.sessions.has(record.id));
      for (const record of fresh) db.sessions.set(record.id, record);
      return fresh;
    },
  };
  const backfill = createBackfill({ chrome, store, now: () => now });
  return { chrome, state, db, backfill };
}

/** Adds a page and its visits to the fake history. */
function addPage(state, url, title, visits) {
  state.history.push({ url, title, visits: visits.map((v) => ({ ...v, url: undefined, title: undefined })) });
}

test('the adapter searches the history before trackingStartedAt and writes its sessions', async () => {
  const { state, db, backfill } = setup({ meta: { [TRACKING_STARTED_META_KEY]: STARTED } });
  addPage(state, 'https://site-a.test/', 'Sito A', [visit(1, at(9, 0)), visit(2, at(9, 2), { isLocal: false })]);
  addPage(state, 'https://site-b.test/', 'Sito B', [visit(3, at(10, 0))]);
  const result = await backfill.run();
  assert.deepEqual(state.historyCalls[0].search, {
    text: '',
    startTime: 0,
    endTime: STARTED,
    maxResults: BACKFILL_SEARCH_MAX_RESULTS,
  });
  assert.deepEqual([...db.sessions.keys()].sort(), ['hist-1', 'hist-3', 'sync-2']);
  assert.equal(db.sessions.get('hist-3').title, 'Sito B');
  const expected = { state: 'done', done: 3, total: 3, oldest: at(9, 0), newest: at(10, 0) };
  assert.deepEqual(db.meta.get(BACKFILL_META_KEY), expected);
  assert.deepEqual(result, { ...expected, added: 3 });
  // Progress went through reading (pages) and writing (sessions).
  assert.deepEqual(db.progress[0], { state: 'reading', done: 0, total: 0, oldest: null, newest: null });
  assert.ok(db.progress.some((p) => p.state === 'reading' && p.done === 2 && p.total === 2));
  assert.ok(db.progress.some((p) => p.state === 'writing' && p.done === 0 && p.total === 3));
});

test('a second run adds nothing and never replaces a stored session', async () => {
  const synced = { id: 'sync-2', source: 'chrome_sync', start: at(9, 2) };
  const { state, db, backfill } = setup({ meta: { [TRACKING_STARTED_META_KEY]: STARTED }, sessions: [synced] });
  addPage(state, 'https://site-a.test/', 'Sito A', [visit(1, at(9, 0)), visit(2, at(9, 2), { isLocal: false })]);
  const first = await backfill.run();
  assert.equal(first.added, 1);
  assert.equal(db.sessions.get('sync-2'), synced);
  const second = await backfill.run();
  assert.equal(second.added, 0);
  assert.equal(second.state, 'done');
  assert.equal(db.sessions.size, 2);
});

test('the adapter sets trackingStartedAt when absent, from the oldest live session', async () => {
  const { state, db, backfill } = setup({ now: at(12, 0), oldestLive: at(11, 0) });
  addPage(state, 'https://site-a.test/', 'Sito A', [visit(1, at(10, 30))]);
  addPage(state, 'https://site-b.test/', 'Sito B', [visit(2, at(10, 59, 59)), visit(3, at(11, 0))]);
  await backfill.run();
  assert.deepEqual(state.historyCalls[0].search.endTime, at(11, 0));
  assert.equal(db.meta.get(TRACKING_STARTED_META_KEY), at(11, 0));
  assert.deepEqual([...db.sessions.keys()].sort(), ['hist-1', 'hist-2']);
});

test('installed runs once on install or update, and only when meta.backfill is absent', async () => {
  const { state, db, backfill } = setup({ now: at(12, 0) });
  addPage(state, 'https://site-a.test/', 'Sito A', [visit(1, at(10, 0))]);
  assert.equal(await backfill.installed('chrome_update'), null);
  assert.equal(db.meta.get(TRACKING_STARTED_META_KEY), undefined);
  const result = await backfill.installed('install');
  assert.equal(db.meta.get(TRACKING_STARTED_META_KEY), at(12, 0));
  assert.equal(result.added, 1);
  assert.equal(await backfill.installed('update'), null);
  assert.equal(db.writes.length, 1);
});

test('resume runs again a backfill that was interrupted, and nothing otherwise', async () => {
  const interrupted = { state: 'writing', done: 0, total: 1, oldest: at(10, 0), newest: at(10, 0) };
  const { state, db, backfill } = setup({ meta: { [TRACKING_STARTED_META_KEY]: STARTED, [BACKFILL_META_KEY]: interrupted } });
  addPage(state, 'https://site-a.test/', 'Sito A', [visit(1, at(10, 0))]);
  const result = await backfill.resume();
  assert.equal(result.state, 'done');
  assert.deepEqual([...db.sessions.keys()], ['hist-1']);
  assert.equal(await backfill.resume(), null);
});

test('a failing read leaves meta.backfill in the error state', async () => {
  const { chrome, db, backfill } = setup({ meta: { [TRACKING_STARTED_META_KEY]: STARTED } });
  chrome.history.search = async () => {
    throw new Error('history unavailable');
  };
  await assert.rejects(backfill.run(), /history unavailable/);
  assert.equal(db.meta.get(BACKFILL_META_KEY).state, 'error');
  assert.equal(await backfill.resume(), null);
});

test('the adapter writes in batches of 1,000 sessions', async () => {
  const { state, db, backfill } = setup({ meta: { [TRACKING_STARTED_META_KEY]: STARTED } });
  const visits = Array.from({ length: 2500 }, (_, i) => visit(i + 1, at(0, 0, 0, 1) + i * MIN));
  addPage(state, 'https://site-a.test/', 'Sito A', visits);
  const result = await backfill.run();
  assert.deepEqual(db.writes.map((w) => w.length), [1000, 1000, 500]);
  assert.equal(result.added, 2500);
});
