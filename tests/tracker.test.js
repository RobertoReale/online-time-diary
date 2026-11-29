// background/tracker.js (spec B1) driven by a fake chrome.* (tests/helpers/fake-chrome.js)
// and an in-memory store, with the clock passed in.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CHECKPOINT_ALARM,
  CHECKPOINT_PERIOD_MIN,
  IDLE_DETECTION_SEC,
  PAUSE_BADGE,
  createTracker,
  tabActivityData,
} from '../background/tracker.js';
import { createFakeChrome, WINDOW_ID_NONE } from './helpers/fake-chrome.js';

/** Local time on 29 November 2026, or on another day of that month (PLAN.md section 1). */
function at(hours, minutes, seconds = 0, day = 29) {
  return new Date(2026, 10, day, hours, minutes, seconds).getTime();
}

const SITE_A = 'https://site-a.test/';
const SITE_B = 'https://site-b.test/';

/**
 * A registered tracker on a fake Chrome with one focused window (id 1) and no tab. `db`
 * and `local` (the chrome.storage.local contents) can be shared with an earlier setup, to
 * play a browser restart.
 */
async function setup({ start = at(10, 0), db = { sessions: new Map(), paused: undefined }, local } = {}) {
  const { chrome, state } = createFakeChrome();
  if (local) Object.assign(state.local, structuredClone(local));
  const clock = { now: start };
  const store = {
    async putSessions(records) {
      for (const record of records) db.sessions.set(record.id, structuredClone(record));
    },
    async getPaused() {
      return db.paused;
    },
    async clearPaused() {
      db.paused = undefined;
    },
  };
  const tracker = createTracker({ chrome, store, now: () => clock.now });
  await tracker.register();
  const env = { chrome, state, clock, db, tracker };
  env.advance = (seconds) => {
    clock.now += seconds * 1000;
  };
  env.sessions = () => [...db.sessions.values()].sort((a, b) => a.start - b.start);
  env.current = () => state.session.currentActivity ?? null;
  env.tab = (id) => state.tabs.find((tab) => tab.id === id);
  env.alarm = () => chrome.alarms.onAlarm.dispatch({ name: CHECKPOINT_ALARM });
  return env;
}

/** Makes a new tab active in its window, as a click on it would, and fires onActivated. */
async function activate(env, { id, url, title = '', windowId = 1, ...rest }) {
  for (const tab of env.state.tabs) if (tab.windowId === windowId) tab.active = false;
  let tab = env.tab(id);
  if (!tab) {
    tab = { id, windowId, url, title, audible: false, ...rest };
    env.state.tabs.push(tab);
  }
  tab.active = true;
  await env.chrome.tabs.onActivated.dispatch({ tabId: id, windowId });
  return tab;
}

/** Changes a tab's URL and title and fires onUpdated for each, as a page load does. */
async function navigate(env, id, url, title) {
  const tab = env.tab(id);
  tab.url = url;
  await env.chrome.tabs.onUpdated.dispatch(id, { url }, { ...tab });
  if (title !== undefined) {
    tab.title = title;
    await env.chrome.tabs.onUpdated.dispatch(id, { title }, { ...tab });
  }
}

/** Moves the OS focus away from Chrome (windowId NONE) or to a Chrome window. */
async function focus(env, windowId) {
  for (const window of env.state.windows) window.focused = window.id === windowId;
  await env.chrome.windows.onFocusChanged.dispatch(windowId);
}

async function setIdle(env, idleState) {
  env.state.idleState = idleState;
  await env.chrome.idle.onStateChanged.dispatch(idleState);
}

test('register() adds every B1 listener, a 30 s checkpoint alarm and 60 s idle detection', async () => {
  const env = await setup();
  const { chrome, state } = env;
  assert.deepEqual(state.alarms.get(CHECKPOINT_ALARM), { name: 'checkpoint', periodInMinutes: 0.5 });
  assert.equal(CHECKPOINT_PERIOD_MIN, 0.5);
  assert.equal(state.detectionIntervalSec, 60);
  assert.equal(IDLE_DETECTION_SEC, 60);
  for (const event of [
    chrome.tabs.onActivated,
    chrome.tabs.onUpdated,
    chrome.tabs.onRemoved,
    chrome.windows.onFocusChanged,
    chrome.idle.onStateChanged,
    chrome.runtime.onStartup,
    chrome.runtime.onInstalled,
    chrome.alarms.onAlarm,
  ]) {
    assert.equal(event.listeners.length, 1);
  }
});

test('register() keeps an existing checkpoint alarm instead of restarting its period', async () => {
  const { chrome, state } = createFakeChrome();
  const existing = { name: CHECKPOINT_ALARM, periodInMinutes: 0.5, scheduledTime: 42 };
  state.alarms.set(CHECKPOINT_ALARM, existing);
  await createTracker({ chrome, store: {}, now: () => 0 }).register();
  assert.equal(state.alarms.get(CHECKPOINT_ALARM), existing);
});

test('switching tabs closes the first session at the switch; the new activity is in chrome.storage.session', async () => {
  const env = await setup();
  await activate(env, { id: 10, url: SITE_A, title: 'Sito A' });
  env.advance(10);
  await activate(env, { id: 11, url: SITE_B, title: 'Sito B' });

  const [session] = env.sessions();
  assert.equal(env.sessions().length, 1);
  assert.equal(session.domain, 'site-a.test');
  assert.equal(session.title, 'Sito A');
  assert.equal(session.start, at(10, 0));
  assert.equal(session.end, at(10, 0, 10));
  assert.equal(session.durationSec, 10);
  assert.equal(session.mode, 'foreground');

  const current = env.current();
  assert.equal(current.tabId, 11);
  assert.equal(current.data.url, SITE_B);
  assert.equal(current.start, at(10, 0, 10));
  // The local copy follows the session one (it survives a browser restart).
  assert.deepEqual(env.state.local.currentActivity, current);
});

test('the checkpoint alarm puts the record so far under the activity id, and the close replaces it', async () => {
  const env = await setup();
  await activate(env, { id: 10, url: SITE_A, title: 'Sito A' });
  const { sessionId } = env.current();
  env.advance(30);
  await env.alarm();
  assert.deepEqual(
    env.sessions().map((s) => [s.id, s.durationSec]),
    [[sessionId, 30]],
  );
  assert.equal(env.current().lastSeen, at(10, 0, 30));

  // Another alarm is not the checkpoint: nothing is written.
  env.advance(5);
  await env.chrome.alarms.onAlarm.dispatch({ name: 'something-else' });
  assert.equal(env.sessions()[0].durationSec, 30);

  env.advance(10);
  await activate(env, { id: 11, url: SITE_B });
  assert.deepEqual(
    env.sessions().map((s) => [s.id, s.durationSec]),
    [[sessionId, 45]],
  );
});

test('a title change or a URL differing only in fragment and tracking parameters keeps the session', async () => {
  const env = await setup();
  await activate(env, { id: 10, url: SITE_A, title: '' });
  const { sessionId } = env.current();
  env.advance(2);
  await navigate(env, 10, SITE_A, 'Sito A');
  env.advance(2);
  await navigate(env, 10, `${SITE_A}?utm_source=news#capitolo-2`);
  assert.equal(env.current().sessionId, sessionId);
  assert.equal(env.current().data.title, 'Sito A');

  env.advance(2);
  await navigate(env, 10, `${SITE_A}altra-pagina`, 'Altra pagina');
  const [session] = env.sessions();
  assert.equal(session.id, sessionId);
  assert.equal(session.title, 'Sito A');
  assert.equal(session.durationSec, 6);
  assert.equal(env.current().data.url, `${SITE_A}altra-pagina`);
  assert.notEqual(env.current().sessionId, sessionId);
});

test('changes in a tab that is not the active one are ignored', async () => {
  const env = await setup();
  await activate(env, { id: 11, url: SITE_B, title: 'Sito B' });
  await activate(env, { id: 10, url: SITE_A, title: 'Sito A' });
  const before = env.current();
  env.advance(5);
  await navigate(env, 11, 'https://site-c.test/', 'Sito C');
  assert.deepEqual(env.current(), before);
  assert.deepEqual(env.sessions(), []);
});

test('ignored pages (chrome://, the new tab page, chrome-extension://, about:, file://) are not recorded', async () => {
  const env = await setup();
  await activate(env, { id: 10, url: SITE_A, title: 'Sito A' });
  const ignored = [
    'chrome://extensions/',
    'chrome://newtab/',
    'chrome-extension://abcdefghijklmnopabcdefghijklmnop/dashboard/debug.html',
    'about:blank',
    'file:///C:/Users/documento.html',
  ];
  let id = 20;
  for (const url of ignored) {
    env.advance(10);
    await activate(env, { id: id++, url, title: url });
    assert.equal(env.current(), null, url);
    await env.alarm();
  }
  assert.deepEqual(
    env.sessions().map((s) => [s.domain, s.durationSec]),
    [['site-a.test', 10]],
  );
});

test('invariant 11: the tab tracker never records YouTube /watch or /shorts pages', async () => {
  const env = await setup();
  const videos = [
    'https://www.youtube.com/watch?v=abc123',
    'https://www.youtube.com/shorts/xyz789',
    'https://m.youtube.com/watch?v=abc123&t=42s',
    'https://www.youtube.com/watch',
  ];
  let id = 10;
  for (const url of videos) {
    await activate(env, { id: id++, url, title: 'Un video - YouTube' });
    assert.equal(env.current(), null, url);
    env.advance(30);
    await env.alarm();
  }
  // Nor as background audio, with Chrome in the background.
  env.tab(10).audible = true;
  await focus(env, WINDOW_ID_NONE);
  env.advance(30);
  await env.alarm();
  assert.equal(env.current(), null);
  assert.deepEqual(env.sessions(), []);
  assert.equal(tabActivityData({ url: videos[0], title: 'x' }), null);
});

test('other YouTube pages are recorded, home and search with readable titles', async () => {
  const env = await setup();
  await activate(env, { id: 10, url: 'https://www.youtube.com/', title: 'YouTube' });
  env.advance(5);
  await navigate(env, 10, 'https://www.youtube.com/results?search_query=musica+lofi', 'musica lofi - YouTube');
  env.advance(5);
  await navigate(env, 10, 'https://www.youtube.com/@uncanale', 'Un canale - YouTube');
  env.advance(5);
  await activate(env, { id: 11, url: SITE_A });

  assert.deepEqual(
    env.sessions().map((s) => [s.title, s.search, s.durationSec]),
    [
      ['YouTube · home', null, 5],
      ['YouTube · ricerca: musica lofi', { engine: 'youtube', query: 'musica lofi' }, 5],
      ['Un canale - YouTube', null, 5],
    ],
  );
  assert.ok(env.sessions().every((s) => s.source === 'tab' && s.domain === 'youtube.com'));
});

test('windows.onFocusChanged with WINDOW_ID_NONE closes the foreground activity; focus back opens a new one', async () => {
  const env = await setup();
  await activate(env, { id: 10, url: SITE_A, title: 'Sito A' });
  const first = env.current().sessionId;
  env.advance(10);
  await focus(env, WINDOW_ID_NONE);
  assert.equal(env.current(), null);
  assert.deepEqual(
    env.sessions().map((s) => [s.id, s.durationSec]),
    [[first, 10]],
  );

  env.advance(20);
  await env.alarm();
  assert.equal(env.current(), null);
  await focus(env, 1);
  assert.equal(env.current().data.url, SITE_A);
  assert.notEqual(env.current().sessionId, first);
  assert.equal(env.current().start, at(10, 0, 30));
});

test('the WINDOW_ID_NONE event closes the activity even before getLastFocused reports it', async () => {
  const env = await setup();
  await activate(env, { id: 10, url: SITE_A });
  env.advance(10);
  await env.chrome.windows.onFocusChanged.dispatch(WINDOW_ID_NONE); // state.windows still focused
  assert.equal(env.current(), null);
  assert.equal(env.sessions()[0].durationSec, 10);
});

test('with Chrome in the background, an audible tab is recorded with mode background_audio', async () => {
  const env = await setup();
  await activate(env, { id: 10, url: 'https://radio.test/diretta', title: 'Radio' });
  await activate(env, { id: 11, url: SITE_A, title: 'Sito A' });
  env.tab(10).audible = true;
  await env.chrome.tabs.onUpdated.dispatch(10, { audible: true }, { ...env.tab(10) });
  // Chrome in the foreground: the active tab is the activity, the audible one is not.
  assert.equal(env.current().tabId, 11);

  env.advance(10);
  await focus(env, WINDOW_ID_NONE);
  assert.equal(env.current().tabId, 10);
  assert.equal(env.current().data.mode, 'background_audio');
  env.advance(30);
  await env.alarm();
  env.advance(30);
  env.tab(10).audible = false;
  await env.chrome.tabs.onUpdated.dispatch(10, { audible: false }, { ...env.tab(10) });
  assert.equal(env.current(), null);

  assert.deepEqual(
    env.sessions().map((s) => [s.domain, s.mode, s.title, s.durationSec]),
    [
      ['site-a.test', 'foreground', 'Sito A', 10],
      ['radio.test', 'background_audio', 'Radio', 60],
    ],
  );
});

test('the active tab playing sound when Chrome loses focus goes on as a new background_audio session', async () => {
  const env = await setup();
  await activate(env, { id: 10, url: 'https://radio.test/', title: 'Radio', audible: true });
  const foreground = env.current().sessionId;
  env.advance(10);
  await focus(env, WINDOW_ID_NONE);
  assert.notEqual(env.current().sessionId, foreground);
  assert.equal(env.current().data.mode, 'background_audio');
  env.advance(20);
  await focus(env, 1);
  assert.equal(env.current().data.mode, 'foreground');

  assert.deepEqual(
    env.sessions().map((s) => [s.id === foreground, s.mode, s.durationSec]),
    [
      [true, 'foreground', 10],
      [false, 'background_audio', 20],
    ],
  );
});

test('background audio ignores YouTube tabs (the content script records them) and muted tabs', async () => {
  const env = await setup();
  await activate(env, { id: 10, url: 'https://www.youtube.com/', title: 'YouTube', audible: true });
  await activate(env, { id: 11, url: 'https://radio.test/', title: 'Radio', audible: true, mutedInfo: { muted: true } });
  await activate(env, { id: 12, url: SITE_A, title: 'Sito A' });
  env.advance(10);
  await focus(env, WINDOW_ID_NONE);
  assert.equal(env.current(), null);

  // The muted tab is unmuted: now it is heard.
  env.tab(11).mutedInfo = { muted: false };
  await env.chrome.tabs.onUpdated.dispatch(11, { mutedInfo: { muted: false } }, { ...env.tab(11) });
  assert.equal(env.current().tabId, 11);
  assert.equal(env.current().data.mode, 'background_audio');
});

test('idle and locked close the activity; back to active opens a new one', async () => {
  const env = await setup();
  await activate(env, { id: 10, url: SITE_A, title: 'Sito A' });
  env.advance(30);
  await env.alarm();
  env.advance(30);
  await env.alarm();
  env.advance(15);
  await setIdle(env, 'idle');
  assert.equal(env.current(), null);
  env.advance(30);
  await env.alarm();
  assert.equal(env.current(), null);

  env.advance(15);
  await setIdle(env, 'active');
  assert.equal(env.current().start, at(10, 2, 0));
  env.advance(20);
  await setIdle(env, 'locked');
  assert.equal(env.current(), null);

  assert.deepEqual(
    env.sessions().map((s) => [s.start, s.durationSec]),
    [
      [at(10, 0), 75],
      [at(10, 2), 20],
    ],
  );
});

test('setIdleOverride fixes the idle state over idle events and queries; null gives it back to Chrome', async () => {
  const env = await setup();
  env.state.idleState = 'idle'; // nobody has touched the PC for a minute
  await activate(env, { id: 10, url: SITE_A, title: 'Sito A' });
  assert.equal(env.current(), null);

  await env.tracker.setIdleOverride('active');
  const { sessionId } = env.current();
  assert.equal(env.current().data.url, SITE_A);
  env.advance(10);
  await env.chrome.idle.onStateChanged.dispatch('locked');
  await env.alarm();
  assert.equal(env.current().sessionId, sessionId);
  // Kept in the session area, so a restarted worker keeps it too.
  assert.equal(env.state.session.idleOverride, 'active');

  env.advance(5);
  await env.tracker.setIdleOverride(null);
  assert.equal(env.current(), null);
  assert.deepEqual(
    env.sessions().map((s) => [s.id, s.durationSec]),
    [[sessionId, 15]],
  );
  await assert.rejects(env.tracker.setIdleOverride('asleep'), TypeError);
});

test('closing the active tab closes its session; closing the last window leaves no activity', async () => {
  const env = await setup();
  await activate(env, { id: 11, url: SITE_B, title: 'Sito B' });
  await activate(env, { id: 10, url: SITE_A, title: 'Sito A' });
  env.advance(8);
  // Chrome activates the neighbouring tab when the active one closes.
  env.state.tabs = env.state.tabs.filter((tab) => tab.id !== 10);
  env.tab(11).active = true;
  await env.chrome.tabs.onRemoved.dispatch(10, { windowId: 1, isWindowClosing: false });
  assert.equal(env.current().tabId, 11);

  env.advance(4);
  env.state.tabs = [];
  env.state.windows = [];
  await env.chrome.tabs.onRemoved.dispatch(11, { windowId: 1, isWindowClosing: true });
  assert.equal(env.current(), null);
  assert.deepEqual(
    env.sessions().map((s) => [s.domain, s.durationSec]),
    [
      ['site-a.test', 8],
      ['site-b.test', 4],
    ],
  );
});

test('an activity last seen more than 90 s ago is closed at lastSeen, not stretched over the sleep', async () => {
  const env = await setup();
  await activate(env, { id: 10, url: SITE_A, title: 'Sito A' });
  const first = env.current().sessionId;
  env.advance(30);
  await env.alarm();
  // The PC sleeps; on waking, Chrome fires the late alarm.
  env.clock.now = at(10, 20);
  await env.alarm();
  assert.deepEqual(
    env.sessions().map((s) => [s.id, s.end, s.durationSec]),
    [[first, at(10, 0, 30), 30]],
  );
  // The user is back on the same page: a new session starts now.
  assert.notEqual(env.current().sessionId, first);
  assert.equal(env.current().start, at(10, 20));

  // 89 s without a checkpoint is not a sleep: the same session goes on.
  const second = env.current().sessionId;
  env.advance(89);
  await env.alarm();
  assert.equal(env.current().sessionId, second);
  assert.equal(env.sessions().at(-1).durationSec, 89);
});

test('after a browser restart, onStartup closes the activity kept in chrome.storage.local at lastSeen, split at midnight', async () => {
  const before = await setup({ start: at(23, 59, 0) });
  await activate(before, { id: 10, url: SITE_A, title: 'Sito A' });
  const { sessionId } = before.current();
  for (let i = 0; i < 3; i += 1) {
    before.advance(30);
    await before.alarm();
  }
  before.advance(10);
  await before.alarm(); // last checkpoint at 00:00:40
  // The checkpoint record still spans midnight.
  assert.deepEqual(
    before.sessions().map((s) => [s.day, s.durationSec]),
    [['2026-11-29', 100]],
  );

  // Chrome closes and reopens hours later: the session area is empty, tab ids are new.
  const after = await setup({ start: at(8, 0, 0, 30), db: before.db, local: before.state.local });
  after.state.tabs.push({ id: 500, windowId: 1, active: true, url: 'chrome://newtab/', title: 'Nuova scheda' });
  await after.chrome.runtime.onStartup.dispatch();

  assert.deepEqual(
    after.sessions().map((s) => [s.id === sessionId, s.day, s.start, s.end, s.durationSec]),
    [
      [true, '2026-11-29', at(23, 59, 0), at(0, 0, 0, 30), 60],
      [false, '2026-11-30', at(0, 0, 0, 30), at(0, 0, 40, 30), 40],
    ],
  );
  assert.equal(after.current(), null);
  assert.equal(after.state.local.currentActivity, null);
});

test('while meta.paused is set nothing is recorded and the badge shows "II"; both clear when until passes', async () => {
  const env = await setup();
  await activate(env, { id: 10, url: SITE_A, title: 'Sito A' });
  env.advance(10);
  env.db.paused = { until: at(10, 5) };
  await env.alarm();
  assert.equal(env.current(), null);
  assert.equal(env.state.badge, PAUSE_BADGE);
  assert.equal(PAUSE_BADGE, 'II');

  env.advance(60);
  await activate(env, { id: 11, url: SITE_B, title: 'Sito B' });
  env.clock.now = at(10, 4, 59);
  await env.alarm();
  assert.equal(env.current(), null);
  assert.deepEqual(
    env.sessions().map((s) => [s.domain, s.durationSec]),
    [['site-a.test', 10]],
  );

  env.clock.now = at(10, 5);
  await env.alarm();
  assert.equal(env.db.paused, undefined);
  assert.equal(env.state.badge, '');
  assert.equal(env.current().data.url, SITE_B);
  assert.equal(env.current().start, at(10, 5));
});

test('a pause with until null lasts until it is removed', async () => {
  const env = await setup();
  env.db.paused = { until: null };
  await activate(env, { id: 10, url: SITE_A });
  env.clock.now = at(10, 0, 0, 30);
  await env.alarm();
  assert.equal(env.current(), null);
  assert.equal(env.state.badge, 'II');
  assert.deepEqual(env.db.paused, { until: null });

  env.db.paused = undefined; // "Riprendi"
  await env.alarm();
  assert.equal(env.state.badge, '');
  assert.equal(env.current().data.url, SITE_A);
  assert.deepEqual(env.sessions(), []);
});

test('flush() writes the current activity and reopens it for the same tab', async () => {
  const env = await setup();
  assert.deepEqual(await env.tracker.flush(), []);

  await activate(env, { id: 10, url: SITE_A, title: 'Sito A' });
  const first = env.current().sessionId;
  env.advance(5);
  const written = await env.tracker.flush();
  assert.deepEqual(
    written.map((s) => [s.id, s.domain, s.durationSec]),
    [[first, 'site-a.test', 5]],
  );
  assert.deepEqual(env.sessions(), written);

  const reopened = env.current();
  assert.notEqual(reopened.sessionId, first);
  assert.equal(reopened.tabId, 10);
  assert.equal(reopened.data.url, SITE_A);
  assert.equal(reopened.start, at(10, 0, 5));
});
