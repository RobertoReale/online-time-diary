// background/tracker.js (spec B1) driven by a fake chrome.* (tests/helpers/fake-chrome.js)
// and an in-memory store, with the clock passed in.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CHECKPOINT_ALARM,
  CHECKPOINT_PERIOD_MIN,
  IDLE_DETECTION_SEC,
  PAUSE_BADGE,
  badgeText,
  createTracker,
  readHeartbeat,
  tabActivityData,
  videoMayContinue,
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
async function setup({
  start = at(10, 0),
  db = { sessions: new Map(), paused: undefined, ytMeta: new Map() },
  local,
  lookupMeta,
  settings,
} = {}) {
  const { chrome, state } = createFakeChrome();
  if (local) Object.assign(state.local, structuredClone(local));
  const clock = { now: start };
  const store = {
    // The privacy settings of "Impostazioni"; given only when a test passes `settings`
    // (an object it may change later, as the owner would).
    ...(settings ? { getSettings: async () => structuredClone(settings) } : {}),
    async putSessions(records) {
      for (const record of records) db.sessions.set(record.id, structuredClone(record));
    },
    async getPaused() {
      return db.paused;
    },
    async clearPaused() {
      db.paused = undefined;
    },
    async getYtMeta(videoId) {
      return structuredClone(db.ytMeta.get(videoId));
    },
    async putYtMeta(record) {
      db.ytMeta.set(record.videoId, structuredClone(record));
    },
    async fillVideoMeta(videoId, meta) {
      for (const session of db.sessions.values()) {
        if (session.yt?.videoId !== videoId) continue;
        session.title ||= meta.title ?? '';
        session.yt.channel ||= meta.channel;
        session.yt.channelUrl ||= meta.channelUrl;
      }
    },
  };
  const tracker = createTracker({ chrome, store, now: () => clock.now, lookupMeta });
  await tracker.register();
  const env = { chrome, state, clock, db, store, tracker };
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

/**
 * Makes the next store.putSessions hang, as an IndexedDB write can for seconds on a busy
 * PC. Resolves `reached` once the write has started; `release()` lets it finish.
 */
function holdNextWrite(env) {
  const { putSessions } = env.store;
  let release;
  let started;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const reached = new Promise((resolve) => {
    started = resolve;
  });
  env.store.putSessions = async (records) => {
    env.store.putSessions = putSessions;
    started();
    await held;
    return putSessions(records);
  };
  return { reached, release };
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

test('a switch is dated when its event arrives, even while the one before it is still writing', async () => {
  const env = await setup();
  await activate(env, { id: 10, url: SITE_A, title: 'Sito A' });
  env.advance(10);
  // The switch to B hangs writing A's session while the user moves on to C at 10:00:15;
  // the write ends at 10:00:22, and only then is the switch to C handled.
  const write = holdNextWrite(env);
  const toB = activate(env, { id: 11, url: SITE_B, title: 'Sito B' });
  await write.reached;
  env.advance(5);
  const toC = activate(env, { id: 12, url: 'https://site-c.test/', title: 'Sito C' });
  env.advance(7);
  write.release();
  await Promise.all([toB, toC]);

  assert.deepEqual(
    env.sessions().map((s) => [s.domain, s.start, s.end, s.durationSec]),
    [
      ['site-a.test', at(10, 0), at(10, 0, 10), 10],
      ['site-b.test', at(10, 0, 10), at(10, 0, 15), 5],
    ],
  );
  assert.equal(env.current().tabId, 12);
  assert.equal(env.current().start, at(10, 0, 15));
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

// --- YouTube video activities (spec B2, B1 video exception) ----------------------------

const VIDEO_ID = 'test0000001';
const WATCH = `https://www.youtube.com/watch?v=${VIDEO_ID}`;

/** A watch page in tab `id`, made the active tab of window 1. */
function openWatchPage(env, { id = 20, url = WATCH } = {}) {
  return activate(env, { id, url, title: 'Video di prova - YouTube' });
}

/**
 * Delivers a yt-heartbeat from tab `tabId` through the registered runtime.onMessage
 * listener, as the content script's sendMessage does, and waits until it is handled.
 */
async function beat(env, fields = {}, { tabId = 20 } = {}) {
  const message = {
    type: 'yt-heartbeat',
    ts: env.clock.now,
    videoId: VIDEO_ID,
    title: 'Video di prova',
    channel: 'Canale di prova',
    channelUrl: 'https://www.youtube.com/@canale-test',
    isShort: false,
    videoDurationSec: 120,
    currentTime: 0,
    maxPositionSec: 0,
    playing: false,
    mode: 'foreground',
    watchedDeltaSec: 0,
    ...fields,
  };
  const url = env.tab(tabId)?.url;
  await env.chrome.runtime.onMessage.dispatch(message, { tab: { id: tabId, url }, url });
  await env.tracker.settled();
}

const videos = (env) => env.state.session.videoActivities ?? {};
const ytSessions = (env) => env.sessions().filter((s) => s.source === 'youtube');

test('play 20 s, pause 10 s, play 10 s, flush: one YouTube session of 40 s with 30 s watched', async () => {
  const env = await setup();
  await openWatchPage(env);
  await beat(env); // the page opens, paused
  await beat(env, { playing: true }); // play
  env.advance(15);
  await beat(env, { playing: true, watchedDeltaSec: 15, currentTime: 15, maxPositionSec: 15 });
  env.advance(5);
  await beat(env, { playing: false, watchedDeltaSec: 5, currentTime: 20, maxPositionSec: 20 }); // pause
  env.advance(5);
  await env.alarm(); // a paused video in front stays the same session
  env.advance(5);
  await beat(env, { playing: true, currentTime: 20, maxPositionSec: 20 }); // play again
  env.advance(10);
  // No heartbeat in the last 10 s: the flush credits the time since the last "playing".
  const written = await env.tracker.flush();

  assert.equal(written.length, 1);
  const [session] = written;
  assert.deepEqual(env.sessions().map((s) => s.id), [session.id], 'the checkpoint was replaced, no tab session');
  assert.equal(session.durationSec, 40);
  assert.equal(session.source, 'youtube');
  assert.equal(session.mode, 'foreground');
  assert.equal(session.url, WATCH);
  assert.equal(session.title, 'Video di prova');
  assert.deepEqual(session.yt, {
    videoId: VIDEO_ID,
    channel: 'Canale di prova',
    channelUrl: 'https://www.youtube.com/@canale-test',
    isShort: false,
    videoDurationSec: 120,
    watchedSec: 30,
    maxPositionSec: 20,
  });
  assert.equal(env.current(), null, 'the tab tracker never covers the watch page (invariant 11)');

  // The reopened session does not count the credited 10 s again when the next heartbeat
  // reports them.
  const reopened = videos(env)[20];
  assert.equal(reopened.key, `yt:${VIDEO_ID}:foreground`);
  assert.equal(reopened.creditSec, 10);
  env.advance(5);
  await beat(env, { playing: true, watchedDeltaSec: 15, currentTime: 35, maxPositionSec: 35 });
  env.advance(1);
  const next = await env.tracker.flush();
  assert.deepEqual(next.map((s) => [s.durationSec, s.yt.watchedSec, s.yt.maxPositionSec]), [[6, 6, 35]]);
});

test('a mode change closes the foreground session with its watched time and opens a background_audio one', async () => {
  const env = await setup();
  await openWatchPage(env);
  await beat(env, { playing: true });
  env.advance(10);
  // The tab goes behind another page: the video plays on as background audio, and the
  // page in front is recorded too, at the same time.
  await activate(env, { id: 10, url: SITE_A, title: 'Sito A' });
  await beat(env, { playing: true, mode: 'background_audio', watchedDeltaSec: 10 });
  env.advance(20);
  await beat(env, { playing: true, mode: 'background_audio', watchedDeltaSec: 15 });
  env.advance(4);
  await beat(env, { playing: false, mode: 'background_audio', watchedDeltaSec: 4 }); // paused behind: closed
  assert.deepEqual(videos(env), {});
  env.advance(6);
  await env.tracker.flush();

  assert.deepEqual(
    ytSessions(env).map((s) => [s.mode, s.durationSec, s.yt.watchedSec]),
    [
      ['foreground', 10, 10],
      ['background_audio', 24, 19],
    ],
  );
  assert.deepEqual(
    env.sessions().filter((s) => s.source === 'tab').map((s) => [s.domain, s.durationSec]),
    [['site-a.test', 30]],
  );
});

test('a heartbeat is dated when it arrives, even while the one before it is still writing', async () => {
  const env = await setup();
  await openWatchPage(env);
  await beat(env, { playing: true });
  env.advance(10);
  // The mode change hangs writing the foreground session; the pause behind arrives at
  // 10:00:14, and the write ends at 10:00:20.
  const write = holdNextWrite(env);
  const behind = beat(env, { playing: true, mode: 'background_audio', watchedDeltaSec: 10 });
  await write.reached;
  env.advance(4);
  const paused = beat(env, { playing: false, mode: 'background_audio', watchedDeltaSec: 4 });
  env.advance(6);
  write.release();
  await Promise.all([behind, paused]);

  assert.deepEqual(
    ytSessions(env).map((s) => [s.mode, s.start, s.end, s.durationSec, s.yt.watchedSec]),
    [
      ['foreground', at(10, 0), at(10, 0, 10), 10, 10],
      ['background_audio', at(10, 0, 10), at(10, 0, 14), 4, 4],
    ],
  );
});

test('a paused video in front grows durationSec but not watchedSec, and ends when its tab goes behind', async () => {
  const env = await setup();
  await openWatchPage(env);
  await beat(env);
  env.advance(30);
  await env.alarm();
  env.advance(30);
  await env.alarm();
  const [checkpointed] = ytSessions(env);
  assert.deepEqual([checkpointed.durationSec, checkpointed.yt.watchedSec], [60, 0]);

  env.advance(5);
  await activate(env, { id: 10, url: SITE_A, title: 'Sito A' });
  assert.deepEqual(videos(env), {});
  assert.deepEqual(ytSessions(env).map((s) => s.durationSec), [65]);
});

test('idle exception: idle keeps a playing video and closes a paused one; locked always closes', async () => {
  const env = await setup();
  await openWatchPage(env);
  await beat(env, { playing: true });
  env.advance(70);
  await setIdle(env, 'idle');
  assert.ok(videos(env)[20], 'a video playing is still watched while nobody touches the mouse');
  env.advance(5);
  await beat(env, { playing: true, watchedDeltaSec: 15 });
  env.advance(5);
  await setIdle(env, 'locked');
  assert.deepEqual(videos(env), {});
  const [watched] = ytSessions(env);
  assert.deepEqual([watched.durationSec, watched.yt.watchedSec], [80, 20]);

  // While locked, heartbeats open nothing.
  await beat(env, { playing: true, watchedDeltaSec: 15 });
  assert.deepEqual(videos(env), {});

  // Back to active, a paused video in front opens; idle then closes it.
  await setIdle(env, 'active');
  env.advance(1);
  await beat(env, { playing: false });
  assert.ok(videos(env)[20]);
  env.advance(60);
  await setIdle(env, 'idle');
  assert.deepEqual(videos(env), {});
  assert.deepEqual(ytSessions(env).map((s) => s.durationSec), [80, 60]);
});

test('leaving the video: its last heartbeat, sent from the next page, closes it and opens nothing', async () => {
  const env = await setup();
  await openWatchPage(env);
  await beat(env, { playing: true });
  env.advance(8);
  // In-page navigation to the home: the URL changes, then the content script sends the
  // old video's last heartbeat from the new page.
  env.tab(20).url = 'https://www.youtube.com/';
  await beat(env, { playing: false, watchedDeltaSec: 8 });
  assert.deepEqual(videos(env), {});
  assert.deepEqual(ytSessions(env).map((s) => [s.durationSec, s.yt.watchedSec]), [[8, 8]]);
});

test('a tab behind that leaves its video, or closes, ends the video with the time since the last heartbeat', async () => {
  const env = await setup();
  await activate(env, { id: 10, url: SITE_A, title: 'Sito A' });
  env.state.tabs.push({ id: 20, windowId: 1, active: false, url: WATCH, title: 'Video di prova - YouTube' });
  await beat(env, { playing: true, mode: 'background_audio' });
  env.advance(12);
  await navigate(env, 20, 'https://site-b.test/', 'Sito B'); // the page unloads: no last heartbeat
  assert.deepEqual(videos(env), {});
  assert.deepEqual(ytSessions(env).map((s) => [s.mode, s.durationSec, s.yt.watchedSec]), [['background_audio', 12, 12]]);

  env.state.tabs.push({ id: 21, windowId: 1, active: false, url: WATCH, title: 'Video di prova - YouTube' });
  await beat(env, { playing: true, mode: 'background_audio' }, { tabId: 21 });
  env.advance(7);
  env.state.tabs = env.state.tabs.filter((tab) => tab.id !== 21);
  await env.chrome.tabs.onRemoved.dispatch(21, { windowId: 1 });
  assert.deepEqual(ytSessions(env).map((s) => s.durationSec), [12, 7]);
});

test('after a sleep the video closes at lastSeen; a playing video whose heartbeats stopped closes uncredited', async () => {
  const env = await setup();
  await openWatchPage(env);
  await beat(env, { playing: true });
  env.advance(10);
  await beat(env, { playing: true, watchedDeltaSec: 10 });
  env.advance(600); // the PC slept
  await beat(env, { playing: true, watchedDeltaSec: 610 });
  // Closed at the last sign of life; the heartbeat after the sleep starts a new session,
  // and the time it reports lies before that start.
  assert.deepEqual(ytSessions(env).map((s) => [s.durationSec, s.yt.watchedSec]), [[10, 10]]);
  assert.equal(videos(env)[20].data.yt.watchedSec, 0);

  env.advance(30);
  await env.alarm();
  env.advance(30);
  await env.alarm();
  env.advance(40); // 100 s without a heartbeat, though the alarm still saw the page
  await env.alarm();
  assert.deepEqual(videos(env), {});
  // Ends at the last checkpoint, so the record already written is replaced, not left over.
  assert.deepEqual(ytSessions(env).map((s) => [s.durationSec, s.yt.watchedSec]), [[10, 10], [60, 0]]);
});

test('while meta.paused is set, heartbeats record nothing', async () => {
  const env = await setup();
  env.db.paused = { until: null };
  await openWatchPage(env);
  await beat(env, { playing: true });
  env.advance(20);
  await beat(env, { playing: true, watchedDeltaSec: 15 });
  assert.deepEqual(videos(env), {});
  await env.tracker.flush();
  assert.deepEqual(env.sessions(), []);
});

test('a missing channel comes from the ytMeta cache, else from one oEmbed lookup that fills the stored sessions', async () => {
  const asked = [];
  const env = await setup({
    lookupMeta: async (videoId) => {
      asked.push(videoId);
      return { title: 'Titolo oEmbed', channel: 'Canale oEmbed', channelUrl: 'https://www.youtube.com/@oembed' };
    },
  });
  env.db.ytMeta.set('cached00001', { videoId: 'cached00001', title: 'In cache', channel: 'Canale in cache', channelUrl: null });
  await activate(env, { id: 20, url: 'https://www.youtube.com/shorts/cached00001' });
  await beat(env, { videoId: 'cached00001', isShort: true, title: null, channel: null, channelUrl: null, playing: true });
  assert.deepEqual(asked, [], 'a cached video is not looked up');
  assert.equal(videos(env)[20].data.title, 'In cache');
  assert.equal(videos(env)[20].data.url, 'https://www.youtube.com/shorts/cached00001');

  env.advance(10);
  await navigate(env, 20, 'https://www.youtube.com/shorts/short000002');
  await beat(env, { videoId: 'cached00001', isShort: true, title: null, channel: null, watchedDeltaSec: 10 });
  await beat(env, { videoId: 'short000002', isShort: true, title: 'Short di prova', channel: null, playing: true });
  env.advance(10);
  await beat(env, { videoId: 'short000002', isShort: true, title: 'Short di prova', channel: null, playing: true, watchedDeltaSec: 10 });
  await env.tracker.flush();

  assert.deepEqual(asked, ['short000002'], 'one lookup per video');
  assert.deepEqual(env.db.ytMeta.get('short000002'), {
    videoId: 'short000002',
    title: 'Titolo oEmbed',
    channel: 'Canale oEmbed',
    channelUrl: 'https://www.youtube.com/@oembed',
    fetchedAt: at(10, 0, 10),
  });
  assert.deepEqual(
    ytSessions(env).map((s) => [s.yt.videoId, s.title, s.yt.channel, s.yt.isShort]),
    [
      ['cached00001', 'In cache', 'Canale in cache', true],
      ['short000002', 'Short di prova', 'Canale oEmbed', true],
    ],
  );
});

test('readHeartbeat refuses anything but a well-formed heartbeat; videoMayContinue is the B1 video exception', () => {
  assert.equal(readHeartbeat({ type: 'debug-flush' }), null);
  assert.equal(readHeartbeat({ type: 'yt-heartbeat', videoId: '../x' }), null);
  const read = readHeartbeat({ type: 'yt-heartbeat', videoId: 'abc', mode: 'weird', watchedDeltaSec: -3, title: '  ' });
  assert.deepEqual([read.mode, read.watchedDeltaSec, read.title, read.playing], ['foreground', 0, null, false]);
  assert.equal(videoMayContinue('active', false), true);
  assert.equal(videoMayContinue('idle', true), true);
  assert.equal(videoMayContinue('idle', false), false);
  assert.equal(videoMayContinue('locked', true), false);
});

// --- Privacy settings (spec B7; B1 file:// and minimum length) --------------------------

test('the minimum session length comes from the settings, read again at every event', async () => {
  const settings = { minSessionSec: 10 };
  const env = await setup({ settings });
  await activate(env, { id: 10, url: SITE_A, title: 'Sito A' });
  env.advance(8);
  await activate(env, { id: 11, url: SITE_B, title: 'Sito B' });
  assert.deepEqual(env.sessions(), [], 'shorter than 10 s: dropped');

  settings.minSessionSec = 5;
  env.advance(8);
  await activate(env, { id: 10, url: SITE_A, title: 'Sito A' });
  assert.deepEqual(
    env.sessions().map((s) => [s.domain, s.durationSec]),
    [['site-b.test', 8]],
  );
});

test('without settings the minimum is 3 s; an invalid stored value falls back to 3 s', async () => {
  const env = await setup({ settings: { minSessionSec: 'molti' } });
  await activate(env, { id: 10, url: SITE_A, title: 'Sito A' });
  env.advance(2);
  await activate(env, { id: 11, url: SITE_B, title: 'Sito B' });
  env.advance(3);
  await activate(env, { id: 10, url: SITE_A, title: 'Sito A' });
  assert.deepEqual(
    env.sessions().map((s) => [s.domain, s.durationSec]),
    [['site-b.test', 3]],
  );
});

test('file:// pages are recorded only when the settings say so', async () => {
  const FILE = 'file:///C:/Users/documento.html';
  const settings = { trackFile: false };
  const env = await setup({ settings });
  await activate(env, { id: 10, url: FILE, title: 'documento.html' });
  assert.equal(env.current(), null);

  settings.trackFile = true;
  await env.alarm();
  assert.equal(env.current().data.url, FILE);
  env.advance(10);
  await activate(env, { id: 11, url: SITE_A, title: 'Sito A' });
  assert.deepEqual(
    env.sessions().map((s) => [s.url, s.title, s.durationSec]),
    [[FILE, 'documento.html', 10]],
  );
  assert.equal(tabActivityData({ url: FILE, title: 'x' }), null, 'ignored by default');
  assert.deepEqual(tabActivityData({ url: FILE, title: 'x' }, 'foreground', { trackFile: true }), {
    url: FILE,
    title: 'x',
    mode: 'foreground',
  });
});

test('a blacklisted domain (subdomains included) is never the current activity', async () => {
  const env = await setup({ settings: { blacklist: ['site-b.test'] } });
  await activate(env, { id: 10, url: SITE_A, title: 'Sito A' });
  env.advance(10);
  await activate(env, { id: 11, url: 'https://www.site-b.test/conto', title: 'Il mio conto' });
  assert.equal(env.current(), null);
  assert.ok(!JSON.stringify(env.state.session).includes('site-b'));
  assert.ok(!JSON.stringify(env.state.local).includes('site-b'));
  env.advance(10);
  await activate(env, { id: 12, url: 'https://mail.site-b.test/', title: 'Posta' });
  assert.equal(env.current(), null);
  await env.tracker.flush();
  assert.deepEqual(
    env.sessions().map((s) => [s.domain, s.durationSec]),
    [['site-a.test', 10]],
  );
});

test('a blacklisted YouTube opens no video activity; a "solo dominio" YouTube asks oEmbed nothing', async () => {
  const asked = [];
  const lookupMeta = async (videoId) => {
    asked.push(videoId);
    return { title: 'Titolo oEmbed', channel: 'Canale oEmbed', channelUrl: null };
  };
  const blocked = await setup({ settings: { blacklist: ['youtube.com'] }, lookupMeta });
  await openWatchPage(blocked);
  await beat(blocked, { playing: true });
  assert.deepEqual(videos(blocked), {});

  const domainOnly = await setup({ settings: { domainOnly: ['youtube.com'] }, lookupMeta });
  await openWatchPage(domainOnly);
  await beat(domainOnly, { playing: true, channel: null });
  assert.equal(Object.keys(videos(domainOnly)).length, 1, 'the time is still recorded');
  assert.deepEqual(asked, []);
  assert.equal(domainOnly.db.ytMeta.size, 0);
});

test('badgeText: the pause "II" takes precedence over the backup reminder "!"', () => {
  assert.equal(badgeText({ paused: true, backupDue: true }), 'II');
  assert.equal(badgeText({ paused: true, backupDue: false }), 'II');
  assert.equal(badgeText({ paused: false, backupDue: true }), '!');
  assert.equal(badgeText({ paused: false, backupDue: false }), '');
});

test('the badge shows "!" while the backup reminder is due, "II" instead during a pause, and recording goes on', async () => {
  const env = await setup();
  const asked = [];
  let due = true;
  env.store.getBackupDue = async (when) => {
    asked.push(when);
    return due;
  };
  await activate(env, { id: 10, url: SITE_A, title: 'Sito A' });
  assert.equal(env.state.badge, '!');
  assert.equal(env.current().data.url, SITE_A, 'the reminder does not stop the recording');
  assert.equal(asked.at(-1), at(10, 0), 'asked with the time of the check');

  env.advance(30);
  env.db.paused = { until: null };
  await env.alarm();
  assert.equal(env.state.badge, 'II');
  assert.equal(env.current(), null);

  env.advance(30);
  env.db.paused = undefined;
  await env.alarm();
  assert.equal(env.state.badge, '!', 'back to the reminder when the pause ends');

  // A backup was made: the next check takes the badge off.
  due = false;
  env.advance(30);
  await env.alarm();
  assert.equal(env.state.badge, '');
  assert.equal(env.current().data.url, SITE_A);
});

test('a failed check of the last backup shows no reminder and does not stop the recording', async () => {
  const env = await setup();
  env.store.getBackupDue = async () => {
    throw new Error('database closed');
  };
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args);
  try {
    await activate(env, { id: 10, url: SITE_A, title: 'Sito A' });
  } finally {
    console.error = original;
  }
  assert.equal(env.state.badge ?? '', '');
  assert.equal(env.current().data.url, SITE_A);
  assert.equal(logged.length, 1);
});
