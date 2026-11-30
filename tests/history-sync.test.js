// background/history-sync.js (spec B3a): the pure functions, and the adapter driven by a
// fake chrome.* (tests/helpers/fake-chrome.js) with an in-memory store.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  HISTORY_SEARCH_MAX_RESULTS,
  HISTORY_SYNC_ALARM,
  HISTORY_SYNC_OVERLAP_MS,
  HISTORY_SYNC_PERIOD_MIN,
  HISTORY_SYNC_UNSUPPORTED_KEY,
  LAST_HISTORY_SYNC_KEY,
  LAST_VISIT_MS,
  MAX_ESTIMATE_MS,
  createHistorySync,
  estimateDurations,
  isLocalSupported,
  remoteSessions,
  selectRemoteVisits,
  visitToSession,
} from '../background/history-sync.js';
import { createFakeChrome } from './helpers/fake-chrome.js';

/** Local time on 29 November 2026, or on another day of that month (PLAN.md section 1). */
function at(hours, minutes, seconds = 0, day = 29) {
  return new Date(2026, 10, day, hours, minutes, seconds).getTime();
}

const MIN = 60 * 1000;

/** A VisitItem with its page's url and title, made on the phone unless `isLocal` says so. */
function visit(visitId, visitTime, { url = 'https://site-a.test/', title = 'Sito A', transition = 'link', isLocal = false } = {}) {
  return { id: '1', visitId: String(visitId), visitTime, referringVisitId: '0', transition, isLocal, url, title };
}

test('selectRemoteVisits keeps visits made on another device', () => {
  const kept = selectRemoteVisits(
    [visit(1, at(10, 0)), visit(2, at(10, 1), { isLocal: true }), visit(3, at(10, 2))],
    at(9, 0),
  );
  assert.deepEqual(kept.map((v) => v.visitId), ['1', '3']);
  // Without isLocal a visit cannot be told apart: it is not taken for the phone's.
  const { isLocal: _dropped, ...old } = visit(4, at(10, 3));
  assert.deepEqual(selectRemoteVisits([old], at(9, 0)), []);
});

test('selectRemoteVisits drops reload, auto_subframe and manual_subframe', () => {
  const kept = selectRemoteVisits(
    [
      visit(1, at(10, 0), { transition: 'link' }),
      visit(2, at(10, 1), { transition: 'reload' }),
      visit(3, at(10, 2), { transition: 'auto_subframe' }),
      visit(4, at(10, 3), { transition: 'manual_subframe' }),
      visit(5, at(10, 4), { transition: 'typed' }),
    ],
    at(9, 0),
  );
  assert.deepEqual(kept.map((v) => v.visitId), ['1', '5']);
});

test('selectRemoteVisits keeps visits at or after startTime only', () => {
  const kept = selectRemoteVisits([visit(1, at(8, 59, 59)), visit(2, at(9, 0)), visit(3, at(9, 30))], at(9, 0));
  assert.deepEqual(kept.map((v) => v.visitId), ['2', '3']);
});

test('selectRemoteVisits drops pages that are never tracked', () => {
  const kept = selectRemoteVisits(
    [visit(1, at(10, 0), { url: 'chrome://newtab/' }), visit(2, at(10, 1), { url: 'about:blank' }), visit(3, at(10, 2))],
    at(9, 0),
  );
  assert.deepEqual(kept.map((v) => v.visitId), ['3']);
});

test('estimateDurations sorts by time and lasts until the next visit', () => {
  const estimated = estimateDurations([visit(2, at(10, 3)), visit(1, at(10, 0)), visit(3, at(10, 4, 30))]);
  assert.deepEqual(estimated.map((v) => v.visitId), ['1', '2', '3']);
  assert.equal(estimated[0].durationMs, 3 * MIN);
  assert.equal(estimated[1].durationMs, 1.5 * MIN);
});

test('estimateDurations caps a duration at 5 minutes', () => {
  const estimated = estimateDurations([visit(1, at(10, 0)), visit(2, at(10, 40)), visit(3, at(10, 45))]);
  assert.equal(MAX_ESTIMATE_MS, 5 * MIN);
  assert.equal(estimated[0].durationMs, 5 * MIN);
  assert.equal(estimated[1].durationMs, 5 * MIN);
});

test('estimateDurations gives the last visit of a series 1 minute', () => {
  const estimated = estimateDurations([visit(1, at(10, 0)), visit(2, at(10, 2))]);
  assert.equal(LAST_VISIT_MS, MIN);
  assert.equal(estimated[1].durationMs, MIN);
  assert.deepEqual(estimateDurations([visit(1, at(10, 0))]).map((v) => v.durationMs), [MIN]);
  assert.deepEqual(estimateDurations([]), []);
});

test('estimateDurations does not depend on the order the visits were read in', () => {
  const a = visit(10, at(10, 0));
  const b = visit(9, at(10, 0));
  const c = visit(11, at(10, 2));
  assert.deepEqual(estimateDurations([a, b, c]), estimateDurations([c, a, b]));
  assert.deepEqual(estimateDurations([a, b, c]).map((v) => v.visitId), ['9', '10', '11']);
});

test('visitToSession builds an estimated phone session with a sync-<visitId> id', () => {
  const session = visitToSession(
    { ...visit(42, at(10, 0), { url: 'https://site-a.test/page?utm_source=x#top', title: 'Pagina' }), durationMs: 3 * MIN },
    { now: at(10, 30) },
  );
  assert.deepEqual(session, {
    id: 'sync-42',
    start: at(10, 0),
    end: at(10, 3),
    durationSec: 180,
    day: '2026-11-29',
    device: 'phone',
    source: 'chrome_sync',
    url: 'https://site-a.test/page',
    domain: 'site-a.test',
    title: 'Pagina',
    mode: 'foreground',
    timePrecision: 'exact',
    estimated: true,
    category: 'non classificato',
    categorySource: 'default',
    yt: null,
    search: null,
    updatedAt: at(10, 30),
  });
});

test('visitToSession fills yt.videoId for a youtube.com/watch visit', () => {
  const session = visitToSession(
    { ...visit(7, at(10, 0), { url: 'https://m.youtube.com/watch?v=abc123&pp=x', title: 'Video - YouTube' }), durationMs: MIN },
    { now: at(10, 30) },
  );
  assert.equal(session.yt.videoId, 'abc123');
  assert.equal(session.yt.isShort, false);
  assert.equal(session.yt.watchedSec, null);
  const page = visitToSession({ ...visit(8, at(10, 0), { url: 'https://www.youtube.com/@canale' }), durationMs: MIN }, { now: at(10, 30) });
  assert.equal(page.yt, null);
});

test('visitToSession keeps the search of a results page', () => {
  const session = visitToSession(
    { ...visit(5, at(10, 0), { url: 'https://www.google.com/search?q=lasagne&oq=las' }), durationMs: MIN },
    { now: at(10, 30) },
  );
  assert.deepEqual(session.search, { engine: 'google', query: 'lasagne' });
});

test('visitToSession ends an estimate at local midnight', () => {
  const session = visitToSession({ ...visit(3, at(23, 58)), durationMs: 5 * MIN }, { now: at(10, 0, 0, 30) });
  assert.equal(session.end, at(0, 0, 0, 30));
  assert.equal(session.durationSec, 120);
  assert.equal(session.day, '2026-11-29');
});

test('processing the same visits twice yields the same ids, no duplicates', () => {
  const visits = [visit(1, at(10, 0)), visit(2, at(10, 2)), visit(3, at(10, 1), { isLocal: true }), visit(4, at(10, 20))];
  const first = remoteSessions(visits, at(9, 0), at(10, 30));
  const second = remoteSessions([...visits].reverse(), at(9, 0), at(10, 45));
  assert.deepEqual(first.map((s) => s.id), ['sync-1', 'sync-2', 'sync-4']);
  assert.deepEqual(second.map((s) => s.id), first.map((s) => s.id));
  const stored = new Map();
  for (const s of [...first, ...second]) stored.set(s.id, s);
  assert.equal(stored.size, 3);
});

test('isLocalSupported is false when a visit lacks isLocal', () => {
  assert.equal(isLocalSupported([visit(1, at(10, 0)), visit(2, at(10, 1), { isLocal: true })]), true);
  const { isLocal, ...old } = visit(3, at(10, 2));
  assert.equal(isLocal, false);
  assert.equal(isLocalSupported([visit(1, at(10, 0)), old]), false);
  assert.equal(isLocalSupported([]), true);
});

// --- The adapter ---

/** A history sync on a fake Chrome with an in-memory meta table and session store. */
function setup({ now = at(12, 0), meta = {} } = {}) {
  const { chrome, state } = createFakeChrome();
  const clock = { now };
  const db = { meta: new Map(Object.entries(meta)), sessions: new Map(), writes: [] };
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
    },
  };
  const sync = createHistorySync({ chrome, store, now: () => clock.now });
  return { chrome, state, clock, db, sync };
}

/** Adds a page and its visits to the fake history. */
function addPage(state, url, title, visits) {
  state.history.push({ url, title, visits: visits.map((v) => ({ ...v, url: undefined, title: undefined })) });
}

test('the adapter searches from one hour before the last read, then stores the read time', async () => {
  const { state, db, sync } = setup({ now: at(12, 0), meta: { [LAST_HISTORY_SYNC_KEY]: at(11, 45) } });
  addPage(state, 'https://site-a.test/', 'Sito A', [visit(1, at(11, 0)), visit(2, at(11, 50))]);
  addPage(state, 'https://site-b.test/', 'Sito B', [visit(3, at(11, 52), { isLocal: true })]);
  const result = await sync.run();
  assert.deepEqual(result, { status: 'ok', written: 2 });
  assert.deepEqual(state.historyCalls[0].search, {
    text: '',
    startTime: at(11, 45) - HISTORY_SYNC_OVERLAP_MS,
    endTime: at(12, 0),
    maxResults: HISTORY_SEARCH_MAX_RESULTS,
  });
  assert.deepEqual([...db.sessions.keys()].sort(), ['sync-1', 'sync-2']);
  const first = db.sessions.get('sync-1');
  assert.equal(first.title, 'Sito A');
  assert.equal(first.url, 'https://site-a.test/');
  assert.equal(first.durationSec, 300);
  assert.equal(db.sessions.get('sync-2').durationSec, 60);
  assert.equal(db.meta.get(LAST_HISTORY_SYNC_KEY), at(12, 0));
});

test('the written count is what the write kept after its privacy filter', async () => {
  const { chrome, state, sync } = setup({ now: at(12, 0) });
  addPage(state, 'https://site-a.test/', 'Sito A', [visit(1, at(11, 50))]);
  addPage(state, 'https://site-b.test/', 'Sito B', [visit(2, at(11, 52))]);
  // The service worker's putSessions resolves to the records it wrote: here site-b is
  // blacklisted.
  const meta = new Map();
  const filtering = createHistorySync({
    chrome,
    store: {
      getMeta: async (key) => meta.get(key),
      setMeta: async (key, value) => meta.set(key, value),
      putSessions: async (records) => records.filter((record) => record.domain !== 'site-b.test'),
    },
    now: () => at(12, 0),
  });
  assert.deepEqual(await filtering.run(), { status: 'ok', written: 1 });
  // A store that resolves to nothing: every record counts.
  assert.deepEqual(await sync.run(), { status: 'ok', written: 2 });
});

test('the first read looks back one hour from now', async () => {
  const { state, db, sync } = setup({ now: at(12, 0) });
  addPage(state, 'https://site-a.test/', 'Sito A', [visit(1, at(10, 30)), visit(2, at(11, 30))]);
  await sync.run();
  assert.equal(state.historyCalls[0].search.startTime, at(11, 0));
  assert.deepEqual([...db.sessions.keys()], ['sync-2']);
});

test('reading the same visits again creates no duplicate and updates the estimate', async () => {
  const { state, clock, db, sync } = setup({ now: at(12, 0), meta: { [LAST_HISTORY_SYNC_KEY]: at(11, 45) } });
  addPage(state, 'https://site-a.test/', 'Sito A', [visit(1, at(11, 50))]);
  await sync.run();
  assert.equal(db.sessions.get('sync-1').durationSec, 60);
  // A visit synced late, inside the overlap: the earlier visit is no longer the last.
  addPage(state, 'https://site-b.test/', 'Sito B', [visit(2, at(11, 53))]);
  clock.now = at(12, 15);
  await sync.run();
  assert.deepEqual([...db.sessions.keys()].sort(), ['sync-1', 'sync-2']);
  assert.equal(db.sessions.get('sync-1').durationSec, 180);
  clock.now = at(12, 30);
  await sync.run();
  assert.equal(db.sessions.size, 2);
});

test('a missing isLocal disables the sync and writes nothing', async () => {
  const { state, db, sync } = setup({ now: at(12, 0), meta: { [LAST_HISTORY_SYNC_KEY]: at(11, 45) } });
  const { isLocal: _dropped, ...old } = visit(1, at(11, 50));
  addPage(state, 'https://site-a.test/', 'Sito A', [old]);
  addPage(state, 'https://site-b.test/', 'Sito B', [visit(2, at(11, 51))]);
  const result = await sync.run();
  assert.deepEqual(result, { status: 'unsupported', written: 0 });
  assert.equal(db.meta.get(HISTORY_SYNC_UNSUPPORTED_KEY), true);
  assert.equal(db.sessions.size, 0);
  assert.equal(db.writes.length, 0);
  // The last read time stays, so a later Chrome that has the field reads the same visits.
  assert.equal(db.meta.get(LAST_HISTORY_SYNC_KEY), at(11, 45));
});

test('a later read that sees isLocal clears the unsupported flag', async () => {
  const { state, db, sync } = setup({
    now: at(12, 0),
    meta: { [LAST_HISTORY_SYNC_KEY]: at(11, 45), [HISTORY_SYNC_UNSUPPORTED_KEY]: true },
  });
  addPage(state, 'https://site-a.test/', 'Sito A', [visit(1, at(11, 50))]);
  const result = await sync.run();
  assert.equal(result.status, 'ok');
  assert.equal(db.meta.get(HISTORY_SYNC_UNSUPPORTED_KEY), false);
  assert.equal(db.sessions.size, 1);
});

test('a read that sees no visit at all keeps the unsupported flag', async () => {
  const { state, clock, db, sync } = setup({ now: at(12, 0), meta: { [LAST_HISTORY_SYNC_KEY]: at(11, 45) } });
  const { isLocal: _dropped, ...old } = visit(1, at(11, 50));
  addPage(state, 'https://site-a.test/', 'Sito A', [old]);
  assert.equal((await sync.run()).status, 'unsupported');
  assert.equal(db.meta.get(HISTORY_SYNC_UNSUPPORTED_KEY), true);
  // Hours later, with no browsing since: the search finds nothing, so nothing shows the
  // field exists.
  state.history = [];
  clock.now = at(18, 0);
  assert.deepEqual(await sync.run(), { status: 'ok', written: 0 });
  assert.equal(db.meta.get(HISTORY_SYNC_UNSUPPORTED_KEY), true);
});

test('a read with no remote visit writes nothing but stores the read time', async () => {
  const { state, db, sync } = setup({ now: at(12, 0), meta: { [LAST_HISTORY_SYNC_KEY]: at(11, 45) } });
  addPage(state, 'https://site-a.test/', 'Sito A', [visit(1, at(11, 50), { isLocal: true })]);
  assert.deepEqual(await sync.run(), { status: 'ok', written: 0 });
  assert.equal(db.writes.length, 0);
  assert.equal(db.meta.get(LAST_HISTORY_SYNC_KEY), at(12, 0));
});

test('register creates the 15-minute alarm once and reads when it fires', async () => {
  const { chrome, state, db, sync } = setup({ now: at(12, 0), meta: { [LAST_HISTORY_SYNC_KEY]: at(11, 45) } });
  await sync.register();
  assert.deepEqual(state.alarms.get(HISTORY_SYNC_ALARM), { name: HISTORY_SYNC_ALARM, periodInMinutes: HISTORY_SYNC_PERIOD_MIN });
  assert.equal(HISTORY_SYNC_PERIOD_MIN, 15);
  state.alarms.set(HISTORY_SYNC_ALARM, { name: HISTORY_SYNC_ALARM, periodInMinutes: 15, scheduledTime: 1 });
  await sync.register();
  assert.equal(state.alarms.get(HISTORY_SYNC_ALARM).scheduledTime, 1);
  addPage(state, 'https://site-a.test/', 'Sito A', [visit(1, at(11, 50))]);
  await chrome.alarms.onAlarm.dispatch({ name: 'checkpoint' });
  assert.equal(db.sessions.size, 0);
  await chrome.alarms.onAlarm.dispatch({ name: HISTORY_SYNC_ALARM });
  assert.deepEqual([...db.sessions.keys()], ['sync-1']);
});

test('two reads at the same time run one after the other', async () => {
  const { state, db, sync } = setup({ now: at(12, 0), meta: { [LAST_HISTORY_SYNC_KEY]: at(11, 45) } });
  addPage(state, 'https://site-a.test/', 'Sito A', [visit(1, at(11, 50))]);
  const [a, b] = await Promise.all([sync.run(), sync.run()]);
  assert.equal(a.written, 1);
  assert.equal(b.written, 1);
  assert.equal(state.historyCalls.filter((c) => c.search).length, 2);
  assert.equal(db.sessions.size, 1);
});
