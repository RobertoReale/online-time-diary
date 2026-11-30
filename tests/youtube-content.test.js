// The pure core of content/youtube.js (spec B2), loaded with vm by
// tests/helpers/load-content-script.js. The browser side of the fixture page is exercised
// by the e2e tests from task M2.2 on.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { loadContentScript } from './helpers/load-content-script.js';

const script = loadContentScript();

// --- videoIdFromUrl --------------------------------------------------------------------

test('videoIdFromUrl reads the v parameter of /watch', () => {
  assert.equal(script.videoIdFromUrl('https://www.youtube.com/watch?v=test0000001'), 'test0000001');
  assert.equal(script.videoIdFromUrl('https://www.youtube.com/watch?list=PL1&v=abc-DEF_123&t=42s'), 'abc-DEF_123');
});

test('videoIdFromUrl reads the id of /shorts/<id>', () => {
  assert.equal(script.videoIdFromUrl('https://www.youtube.com/shorts/short000001'), 'short000001');
  assert.equal(script.videoIdFromUrl('https://www.youtube.com/shorts/short000001/?feature=share'), 'short000001');
});

test('videoIdFromUrl is null for pages that are not a video', () => {
  for (const href of [
    'https://www.youtube.com/',
    'https://www.youtube.com/results?search_query=ricetta',
    'https://www.youtube.com/@canale-test',
    'https://www.youtube.com/watch',
    'https://www.youtube.com/watch?v=',
    'https://www.youtube.com/shorts/',
    'https://www.youtube.com/watch/abc?v=x',
    'non è un indirizzo',
  ]) {
    assert.equal(script.videoIdFromUrl(href), null, href);
  }
});

// --- readMetadata ----------------------------------------------------------------------

/** An element with the text and href it would have in the page. */
function fakeElement(textContent, href) {
  return {
    textContent,
    href,
    getAttribute: (name) => (name === 'href' ? href ?? null : null),
  };
}

/** A document with `title` and the elements answered by querySelector, by selector. */
function fakeDocument(title, elements = {}) {
  return { title, querySelector: (selector) => elements[selector] ?? null };
}

const TITLE_SELECTOR = 'ytd-watch-metadata h1';
const CHANNEL_SELECTOR = 'ytd-watch-metadata ytd-channel-name a';

test('readMetadata takes title and channel from the ytd-watch-metadata DOM first', () => {
  const doc = fakeDocument('Titolo vecchio - YouTube', {
    [TITLE_SELECTOR]: fakeElement('\n    Video di prova\n  '),
    [CHANNEL_SELECTOR]: fakeElement(' Canale di prova ', 'https://www.youtube.com/@canale-test'),
  });
  assert.deepEqual({ ...script.readMetadata(doc) }, {
    title: 'Video di prova',
    channel: 'Canale di prova',
    channelUrl: 'https://www.youtube.com/@canale-test',
  });
});

test('readMetadata falls back to document.title without " - YouTube"', () => {
  const doc = fakeDocument('Video di prova - YouTube');
  assert.deepEqual({ ...script.readMetadata(doc) }, { title: 'Video di prova', channel: null, channelUrl: null });
});

test('readMetadata uses the title fallback when the DOM heading is still empty', () => {
  const doc = fakeDocument('Video di prova - YouTube', { [TITLE_SELECTOR]: fakeElement('   ') });
  assert.equal(script.readMetadata(doc).title, 'Video di prova');
});

test('readMetadata gives null when neither the DOM nor document.title has a title', () => {
  assert.equal(script.readMetadata(fakeDocument('YouTube')).title, null);
  assert.equal(script.readMetadata(fakeDocument('')).title, null);
});

// --- computeMode -----------------------------------------------------------------------

test("computeMode is 'foreground' only when the tab is visible and focused", () => {
  assert.equal(script.computeMode('visible', true), 'foreground');
  assert.equal(script.computeMode('visible', false), 'background_audio');
  assert.equal(script.computeMode('hidden', true), 'background_audio');
  assert.equal(script.computeMode('hidden', false), 'background_audio');
});

// --- createWatchCounter ----------------------------------------------------------------

/** Local time on 29 November 2026 plus `seconds` (PLAN.md section 1). */
function at(seconds) {
  return new Date(2026, 10, 29, 21, 0, seconds).getTime();
}

const PLAYING = { playing: true, ended: false, ad: false };

test('the watch counter adds the real elapsed time while the video plays', () => {
  const counter = script.createWatchCounter();
  for (let second = 0; second <= 10; second += 1) counter.tick(at(second), { ...PLAYING, currentTime: second });
  assert.equal(counter.watchedSec, 10);
  assert.equal(counter.maxPositionSec, 10);
});

test('the watch counter adds nothing while paused or ended, and resumes after', () => {
  const counter = script.createWatchCounter();
  counter.tick(at(0), { ...PLAYING, currentTime: 0 });
  counter.tick(at(5), { ...PLAYING, currentTime: 5 });
  assert.equal(counter.tick(at(6), { ...PLAYING, playing: false, currentTime: 5 }), 0);
  assert.equal(counter.tick(at(15), { ...PLAYING, playing: false, currentTime: 5 }), 0);
  assert.equal(counter.watchedSec, 5);
  counter.tick(at(16), { ...PLAYING, currentTime: 5 });
  assert.equal(counter.tick(at(18), { ...PLAYING, currentTime: 7 }), 2);
  assert.equal(counter.tick(at(19), { ...PLAYING, ended: true, currentTime: 7 }), 0);
  assert.equal(counter.watchedSec, 7);
});

test('ticks during an ad add nothing to watchedSec and do not move maxPositionSec', () => {
  const counter = script.createWatchCounter();
  counter.tick(at(0), { ...PLAYING, currentTime: 30 });
  counter.tick(at(1), { ...PLAYING, currentTime: 31 });
  const before = counter.watchedSec;
  // The ad plays in the same <video>: its currentTime is the ad's own.
  for (let second = 2; second <= 7; second += 1) {
    assert.equal(counter.tick(at(second), { ...PLAYING, ad: true, currentTime: second - 2 }), 0);
  }
  assert.equal(counter.watchedSec, before);
  assert.equal(counter.maxPositionSec, 31);
  counter.tick(at(8), { ...PLAYING, currentTime: 31 });
  counter.tick(at(9), { ...PLAYING, currentTime: 32 });
  assert.equal(counter.watchedSec, before + 1);
  assert.equal(counter.maxPositionSec, 32);
});

test('an ad at the start does not set the starting position', () => {
  const counter = script.createWatchCounter();
  counter.tick(at(0), { ...PLAYING, ad: true, currentTime: 14 });
  counter.tick(at(1), { ...PLAYING, currentTime: 0 });
  counter.tick(at(2), { ...PLAYING, currentTime: 1 });
  assert.equal(counter.maxPositionSec, 1);
  assert.equal(counter.watchedSec, 1);
});

test('a 10 s seek does not move maxPositionSec by more than 3 s per tick', () => {
  const counter = script.createWatchCounter();
  for (let second = 0; second <= 20; second += 1) counter.tick(at(second), { ...PLAYING, currentTime: second });
  assert.equal(counter.maxPositionSec, 20);
  // Seek from 20 s to 30 s, then keep playing from there.
  let previous = counter.maxPositionSec;
  for (let second = 21; second <= 30; second += 1) {
    counter.tick(at(second), { ...PLAYING, currentTime: second + 9 });
    assert.ok(counter.maxPositionSec - previous <= 3, `tick ${second}: ${previous} -> ${counter.maxPositionSec}`);
    previous = counter.maxPositionSec;
  }
  assert.equal(counter.maxPositionSec, 20);
  // Real time still counts while the seeked video plays: only the position is ignored.
  assert.equal(counter.watchedSec, 30);
});

test('maxPositionSec follows steps of up to 3 s (fast playback) and ignores seeks back', () => {
  const counter = script.createWatchCounter();
  counter.tick(at(0), { ...PLAYING, currentTime: 100 });
  counter.tick(at(1), { ...PLAYING, currentTime: 102 });
  counter.tick(at(2), { ...PLAYING, currentTime: 105 });
  assert.equal(counter.maxPositionSec, 105);
  counter.tick(at(3), { ...PLAYING, currentTime: 40 });
  counter.tick(at(4), { ...PLAYING, currentTime: 41 });
  assert.equal(counter.maxPositionSec, 105);
});

test('the watch counter ignores a currentTime that is not a number yet', () => {
  const counter = script.createWatchCounter();
  counter.tick(at(0), { ...PLAYING, currentTime: Number.NaN });
  counter.tick(at(1), { ...PLAYING, currentTime: 0 });
  counter.tick(at(2), { ...PLAYING, currentTime: 1 });
  assert.equal(counter.maxPositionSec, 1);
  assert.equal(counter.watchedSec, 2);
});

// --- Heartbeats ------------------------------------------------------------------------

/** A snapshotPage() result for the fixture's video. */
function snapshot({ playing = false, ended = false, ad = false, currentTime = 0, mode = 'foreground', title = 'Video di prova' } = {}) {
  return {
    metadata: { title, channel: 'Canale di prova', channelUrl: 'https://www.youtube.com/@canale-test' },
    player: { playing, ended, ad, currentTime: ad ? null : currentTime, durationSec: ad ? null : 120 },
    mode,
  };
}

/** A heartbeat tracker whose messages land, as plain objects, in the returned array. */
function trackerWithInbox() {
  const sent = [];
  const tracker = script.createHeartbeatTracker({ send: (message) => sent.push({ ...message }) });
  return { tracker, sent };
}

/** Runs the 1 s timer from second `from` to second `to`, both included. */
function runTimer(tracker, from, to, state) {
  for (let s = from; s <= to; s += 1) {
    tracker.update(at(s), snapshot({ currentTime: s, ...state }), 'timer');
  }
}

const sum = (values) => values.reduce((total, value) => total + value, 0);

test('opening a video sends a heartbeat at once, a page that is not a video sends nothing', () => {
  const { tracker, sent } = trackerWithInbox();
  tracker.navigate(at(0), null, false, snapshot());
  tracker.update(at(1), snapshot({ playing: true }), 'play');
  assert.equal(sent.length, 0);

  tracker.navigate(at(2), 'test0000001', false, snapshot());
  assert.deepEqual(sent, [
    {
      type: 'yt-heartbeat',
      ts: at(2),
      videoId: 'test0000001',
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
    },
  ]);
});

test('while a video plays, a heartbeat goes out every 15 s with the watched time since the previous one', () => {
  const { tracker, sent } = trackerWithInbox();
  tracker.navigate(at(0), 'test0000001', false, snapshot());
  tracker.update(at(1), snapshot({ playing: true, currentTime: 1 }), 'play');
  runTimer(tracker, 2, 46, { playing: true });

  assert.deepEqual(sent.map((m) => m.ts), [at(0), at(1), at(16), at(31), at(46)]);
  assert.deepEqual(sent.map((m) => m.playing), [false, true, true, true, true]);
  assert.deepEqual(sent.map((m) => m.watchedDeltaSec), [0, 0, 15, 15, 15]);
  // The furthest point reached travels with every heartbeat, for the session's maxPositionSec.
  assert.deepEqual(sent.map((m) => m.maxPositionSec), [0, 1, 16, 31, 46]);
  assert.ok(sent.every((m) => m.watchedDeltaSec <= 15), 'a lost message loses at most 15 s');
});

test('pause and end send at once, counting the time up to that moment; a paused video sends nothing periodic', () => {
  const { tracker, sent } = trackerWithInbox();
  tracker.navigate(at(0), 'test0000001', false, snapshot({ playing: true }));
  runTimer(tracker, 1, 10, { playing: true });
  tracker.update(at(10) + 500, snapshot({ currentTime: 10.5 }), 'pause');
  runTimer(tracker, 11, 60, { playing: false, currentTime: 10.5 });

  assert.equal(sent.length, 2);
  assert.equal(sent[1].ts, at(10) + 500);
  assert.equal(sent[1].playing, false);
  assert.equal(sent[1].watchedDeltaSec, 10.5);

  tracker.update(at(61), snapshot({ playing: true, currentTime: 10.5 }), 'play');
  runTimer(tracker, 62, 70, { playing: true });
  tracker.update(at(70) + 250, snapshot({ ended: true, currentTime: 120 }), 'ended');
  assert.deepEqual(sent.slice(2).map((m) => [m.playing, m.watchedDeltaSec]), [[true, 0], [false, 9.25]]);
});

test('a mode change sends a heartbeat at once, even while paused', () => {
  const { tracker, sent } = trackerWithInbox();
  tracker.navigate(at(0), 'test0000001', false, snapshot());
  runTimer(tracker, 1, 5, { mode: 'foreground' });
  runTimer(tracker, 6, 10, { mode: 'background_audio' });
  tracker.update(at(11), snapshot({ mode: 'foreground' }), 'mode');

  assert.deepEqual(sent.map((m) => [m.ts, m.mode]), [
    [at(0), 'foreground'],
    [at(6), 'background_audio'],
    [at(11), 'foreground'],
  ]);
});

test('a video change closes the previous video with its unsent watched time, then opens the new one', () => {
  const { tracker, sent } = trackerWithInbox();
  tracker.navigate(at(0), 'test0000001', false, snapshot({ playing: true }));
  runTimer(tracker, 1, 9, { playing: true });
  tracker.navigate(at(10), 'short000001', true, snapshot({ playing: true, title: 'Short di prova' }));

  assert.deepEqual(
    sent.slice(1).map((m) => [m.videoId, m.title, m.isShort, m.playing, m.watchedDeltaSec]),
    [
      ['test0000001', 'Video di prova', false, false, 10],
      ['short000001', 'Short di prova', true, true, 0],
    ],
  );
  assert.equal(sent[1].maxPositionSec, 9, 'the last heartbeat of a video carries its own furthest point');
  assert.equal(tracker.videoId, 'short000001');

  tracker.navigate(at(20), null, false, snapshot({ playing: true }));
  assert.deepEqual(sent.slice(3).map((m) => [m.videoId, m.watchedDeltaSec]), [['short000001', 10]]);
  assert.equal(tracker.videoId, null);
});

test('time during an ad is not in watchedDeltaSec, and the sum of the deltas is the watched time', () => {
  const { tracker, sent } = trackerWithInbox();
  tracker.navigate(at(0), 'test0000001', false, snapshot({ playing: true }));
  runTimer(tracker, 1, 20, { playing: true, ad: true });
  runTimer(tracker, 21, 40, { playing: true });
  tracker.update(at(40), snapshot({ currentTime: 30 }), 'pause');

  assert.equal(sent[1].currentTime, null, "an ad's position is not the video's");
  assert.equal(sum(sent.map((m) => m.watchedDeltaSec)), 19);
});

// --- snapshotPage ----------------------------------------------------------------------

/** A page with the fixture's player: `video` fields and whether an ad shows. */
function fakeWatchPage({ video, ad = false, visibilityState = 'visible', focused = true }) {
  const player = { classList: { contains: (name) => name === 'ad-showing' && ad } };
  return {
    ...fakeDocument('Video di prova - YouTube', {
      '#movie_player': player,
      '#movie_player video': video,
    }),
    visibilityState,
    hasFocus: () => focused,
  };
}

test('snapshotPage reads the player, the ad and the mode of the page', () => {
  const video = { paused: false, ended: false, currentTime: 12.5, duration: 120 };
  const page = script.snapshotPage(fakeWatchPage({ video }));
  assert.deepEqual({ ...page.player }, { playing: true, ended: false, ad: false, currentTime: 12.5, durationSec: 120 });
  assert.equal(page.mode, 'foreground');
  assert.equal(page.metadata.title, 'Video di prova');

  const hidden = script.snapshotPage(fakeWatchPage({ video, ad: true, visibilityState: 'hidden' }));
  assert.deepEqual({ ...hidden.player }, { playing: true, ended: false, ad: true, currentTime: null, durationSec: null });
  assert.equal(hidden.mode, 'background_audio');

  const loading = script.snapshotPage(fakeWatchPage({ video: { paused: true, ended: false, currentTime: 0, duration: Number.NaN } }));
  assert.equal(loading.player.playing, false);
  assert.equal(loading.player.durationSec, null);
});

test('findPlayer falls back to video.html5-main-video', () => {
  const video = {};
  assert.equal(script.findPlayer(fakeDocument('', { 'video.html5-main-video': video })), video);
  assert.equal(script.findPlayer(fakeDocument('')), null);
});

// --- Start-up and fixture --------------------------------------------------------------

/** Something with addEventListener, whose listeners a test can fire and count. */
function fakeEventTarget(fields = {}) {
  const listeners = new Map();
  return Object.assign(fields, {
    addEventListener(type, listener) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    removeEventListener(type, listener) {
      listeners.set(type, (listeners.get(type) ?? []).filter((l) => l !== listener));
    },
    fire(type) {
      for (const listener of listeners.get(type) ?? []) listener({ type });
    },
    listenerCount(type) {
      return (listeners.get(type) ?? []).length;
    },
  });
}

/** The browser globals start() uses, around a fake watch page, with a manual clock. */
function fakeBrowser(href) {
  const clock = { ms: at(0) };
  const timers = [];
  const sent = [];
  const video = fakeEventTarget({ paused: true, ended: false, currentTime: 0, duration: 120 });
  const elements = { '#movie_player': { classList: { contains: () => false } }, '#movie_player video': video };
  const document = fakeEventTarget({
    title: 'Video di prova - YouTube',
    visibilityState: 'visible',
    hasFocus: () => true,
    querySelector: (selector) => elements[selector] ?? null,
  });
  const chrome = {
    runtime: {
      id: 'diario-test',
      sendMessage: (message) => {
        sent.push({ ...message });
        return Promise.resolve();
      },
      onMessage: {
        listeners: [],
        addListener(listener) {
          this.listeners.push(listener);
        },
      },
    },
  };
  const globals = {
    chrome,
    document,
    window: fakeEventTarget(),
    location: { href },
    Date: { now: () => clock.ms },
    setInterval: (callback, ms) => timers.push({ callback, ms }),
    clearInterval: (id) => {
      if (timers[id - 1]) timers[id - 1].cleared = true;
    },
  };
  /** Advances the clock by `seconds`, firing the 1 s timer once per second. */
  function runSeconds(seconds) {
    for (let i = 0; i < seconds; i += 1) {
      clock.ms += 1000;
      for (const timer of timers) if (!timer.cleared) timer.callback();
    }
  }
  return { globals, clock, timers, sent, video, elements, document, chrome, runSeconds };
}

test('the start-up is guarded by chrome.runtime.id, so loading without it is harmless', () => {
  assert.doesNotThrow(() => loadContentScript());
  assert.doesNotThrow(() => loadContentScript({ chrome: {} }));
  assert.match(readFileSync(new URL('../content/youtube.js', import.meta.url), 'utf8'), /if \(globalThis\.chrome\?\.runtime\?\.id\) start\(\);/);
});

test('in the extension, the script follows the player and the navigation and sends heartbeats', () => {
  const browser = fakeBrowser('https://www.youtube.com/watch?v=test0000001');
  loadContentScript(browser.globals);
  assert.deepEqual(browser.timers.map((t) => t.ms), [1000], 'one 1 s timer');
  assert.deepEqual(browser.sent.map((m) => [m.videoId, m.playing]), [['test0000001', false]]);

  browser.video.paused = false;
  browser.video.fire('play');
  browser.runSeconds(15);
  assert.deepEqual(browser.sent.slice(1).map((m) => [m.playing, m.watchedDeltaSec]), [[true, 0], [true, 15]]);

  // YouTube's own navigation event, to a Short.
  browser.globals.location.href = 'https://www.youtube.com/shorts/short000001';
  browser.document.fire('yt-navigate-finish');
  assert.deepEqual(browser.sent.slice(3).map((m) => [m.videoId, m.isShort]), [['test0000001', false], ['short000001', true]]);

  // The safety net: a URL change with no event is seen within a second.
  browser.globals.location.href = 'https://www.youtube.com/watch?v=test0000002';
  browser.runSeconds(1);
  assert.deepEqual(browser.sent.slice(5).map((m) => m.videoId), ['short000001', 'test0000002']);

  // A new <video> element gets the listeners, the old one loses them.
  const next = fakeEventTarget({ paused: true, ended: false, currentTime: 0, duration: 60 });
  browser.elements['#movie_player video'] = next;
  browser.runSeconds(1);
  for (const type of ['play', 'playing', 'pause', 'ended', 'seeked', 'ratechange']) {
    assert.equal(browser.video.listenerCount(type), 0, type);
    assert.equal(next.listenerCount(type), 1, type);
  }
  browser.video.fire('pause');
  const before = browser.sent.length;
  next.fire('pause');
  assert.equal(browser.sent.length, before + 1);
  assert.equal(browser.sent.at(-1).videoDurationSec, 60);

  // An orphaned script (extension reloaded) stops instead of throwing.
  delete browser.chrome.runtime.id;
  assert.doesNotThrow(() => next.fire('pause'));
  assert.ok(browser.timers.every((t) => t.cleared));
  assert.equal(next.listenerCount('pause'), 0);
});

test('in the extension, the script answers the service worker\'s history message with the page\'s request (B3b mode 2)', async () => {
  const browser = fakeBrowser('https://www.youtube.com/watch?v=test0000001');
  const requests = [];
  browser.globals.fetch = async (url, init) => {
    requests.push({ url, init: { ...init } });
    return { ok: true, status: 200, url, text: async () => '<html>cronologia</html>' };
  };
  loadContentScript(browser.globals);
  const listeners = browser.chrome.runtime.onMessage.listeners;
  assert.equal(listeners.length, 1);
  assert.equal(listeners[0]({ type: 'something-else' }, {}, () => {}), false);
  const answer = await new Promise((resolve) => {
    assert.equal(listeners[0]({ type: 'yt-history-read' }, {}, resolve), true);
  });
  assert.deepEqual(requests, [{ url: 'https://www.youtube.com/feed/history', init: { credentials: 'include' } }]);
  assert.deepEqual({ ...answer }, { ok: true, status: 200, url: 'https://www.youtube.com/feed/history', html: '<html>cronologia</html>' });
});

test('the fake YouTube page has the structure the content script reads', () => {
  const html = readFileSync(new URL('./fixtures/youtube-watch.html', import.meta.url), 'utf8');
  assert.match(html, /<title>Video di prova - YouTube<\/title>/);
  assert.match(html, /<div id="movie_player"[^>]*>\s*<video class="html5-main-video"/);
  assert.match(html, /<ytd-watch-metadata>[\s\S]*<h1>[\s\S]*<\/h1>[\s\S]*<ytd-channel-name>\s*<a href="\/@canale-test">/);
  assert.doesNotMatch(html, /<button/i, 'the test hook is window.__fixture, not buttons');
  assert.doesNotMatch(html, /\bsrc="https?:/, 'the page loads nothing from the network');
});
