// YouTube on the PC (spec B2), on the fake watch page: the content script sends
// yt-heartbeat messages, and the service worker turns them into YouTube sessions. Every
// page is served from tests/fixtures/ (PLAN.md invariant 6).

import { test, expect, routeFixtures } from './harness.js';

const VIDEO_ID = 'test0000001';
const WATCH_URL = `https://www.youtube.com/watch?v=${VIDEO_ID}`;
const SITE_A = 'https://site-a.test/';

// The waits below follow the spec's scenarios (play 20 s, pause 10 s, ...), but on a busy
// PC any Playwright step can start seconds late while the video keeps playing, and then
// the video really plays longer. So the expected times are the ones the page and the
// worker measured with their own clocks (the same system clock), and the check stays the
// spec's ±2 s on what really happened, not on what the test asked for.

/** Closes and writes every activity. Returns the worker's clock at the flush and every stored session. */
async function flushAndRead(serviceWorker) {
  const flushedAt = await serviceWorker.evaluate(async () => {
    const at = Date.now();
    await self.diarioDebug.flush();
    return at;
  });
  const sessions = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
  return { flushedAt, sessions };
}

/** Calls `window.__fixture[action]()` on the watch page; returns the page's clock when it did. */
function fixtureAction(page, action) {
  return page.evaluate(async (name) => {
    const at = Date.now();
    await window.__fixture[name]();
    return at;
  }, action);
}

/** The seconds from `fromMs` to `toMs`. */
function secondsBetween(fromMs, toMs) {
  return (toMs - fromMs) / 1000;
}

/** Asserts `value` is `target` within the spec's tolerance of 2 s. */
function expectAbout(value, target, what) {
  expect(Math.abs(value - target), `${what}: ${value}, expected ${target} ± 2`).toBeLessThanOrEqual(2);
}

/**
 * Installs, in the service worker, a listener that keeps every yt-heartbeat it gets, with
 * the worker's clock when it arrived (`receivedAt`).
 */
async function collectHeartbeats(serviceWorker) {
  await serviceWorker.evaluate(() => {
    self.__heartbeats = [];
    chrome.runtime.onMessage.addListener((message) => {
      if (message?.type === 'yt-heartbeat') self.__heartbeats.push({ ...message, receivedAt: Date.now() });
    });
  });
  return () => serviceWorker.evaluate(() => self.__heartbeats);
}

test('playing the fake watch page for 5 s sends heartbeats of that video', async ({ context, serviceWorker }) => {
  await routeFixtures(context, { [WATCH_URL]: 'youtube-watch.html' });
  const heartbeats = await collectHeartbeats(serviceWorker);

  const page = await context.newPage();
  await page.goto(WATCH_URL);
  const playedAt = await fixtureAction(page, 'play');
  await page.waitForTimeout(5_000);

  await expect
    .poll(async () => (await heartbeats()).some((m) => m.videoId === 'test0000001' && m.playing === true))
    .toBe(true);
  const playing = (await heartbeats()).find((m) => m.videoId === 'test0000001' && m.playing === true);
  expect(playing).toMatchObject({
    title: 'Video di prova',
    channel: 'Canale di prova',
    channelUrl: 'https://www.youtube.com/@canale-test',
    isShort: false,
    videoDurationSec: 120,
  });

  // A pause is reported at once, with the time watched since the previous heartbeat.
  const pausedAt = await fixtureAction(page, 'pause');
  await expect.poll(async () => (await heartbeats()).at(-1)?.playing).toBe(false);
  const all = await heartbeats();
  expect(all.every((m) => m.videoId === 'test0000001')).toBe(true);
  const watchedSec = all.reduce((total, m) => total + m.watchedDeltaSec, 0);
  expectAbout(watchedSec, secondsBetween(playedAt, pausedAt), 'watchedSec');
});

test('play 20 s, pause 10 s, play 10 s, flush: one session with watchedSec 30 and durationSec 40', async ({
  context,
  serviceWorker,
}) => {
  await routeFixtures(context, { [WATCH_URL]: 'youtube-watch.html' });
  const heartbeats = await collectHeartbeats(serviceWorker);
  const page = await context.newPage();
  await page.goto(WATCH_URL);
  const firstPlayAt = await fixtureAction(page, 'play');
  await page.waitForTimeout(20_000);
  const pausedAt = await fixtureAction(page, 'pause');
  await page.waitForTimeout(10_000);
  const secondPlayAt = await fixtureAction(page, 'play');
  await page.waitForTimeout(10_000);
  // No pause before the flush: the worker credits the time since the last heartbeat.
  const { flushedAt, sessions } = await flushAndRead(serviceWorker);
  // The time on the page (spec B2) starts when the worker first hears of the watch page,
  // still paused, and goes on through the pause.
  const pageSeenAt = (await heartbeats())[0].receivedAt;

  const videos = sessions.filter((s) => s.source === 'youtube');
  expect(videos).toHaveLength(1);
  const [session] = videos;
  const playedSec = secondsBetween(firstPlayAt, pausedAt) + secondsBetween(secondPlayAt, flushedAt);
  expectAbout(session.yt.watchedSec, playedSec, 'watchedSec');
  expectAbout(session.durationSec, secondsBetween(pageSeenAt, flushedAt), 'durationSec');
  expect(session).toMatchObject({
    url: WATCH_URL,
    domain: 'youtube.com',
    title: 'Video di prova',
    mode: 'foreground',
    device: 'pc',
    yt: {
      videoId: VIDEO_ID,
      channel: 'Canale di prova',
      channelUrl: 'https://www.youtube.com/@canale-test',
      isShort: false,
      videoDurationSec: 120,
    },
  });
  // The furthest point the heartbeats reported: the second play started at about 20 s.
  expect(session.yt.maxPositionSec).toBeGreaterThanOrEqual(18);

  // Invariant 11: only the content script records the watch page, never the tab tracker.
  expect(sessions.filter((s) => s.source === 'tab' && s.url.includes('/watch'))).toEqual([]);

  // Every recorded video adds <videoId>|<day> to ytSeen.
  const seen = await serviceWorker.evaluate(() => self.diarioDebug.allYtSeen());
  expect(seen).toEqual([{ key: `${VIDEO_ID}|${session.day}`, videoId: VIDEO_ID, day: session.day }]);
});

test('behind another page, the playing video is a background_audio session next to the page in front', async ({
  context,
  serviceWorker,
}) => {
  await routeFixtures(context, { [WATCH_URL]: 'youtube-watch.html', [SITE_A]: 'site-a.html' });
  const page = await context.newPage();
  await page.goto(WATCH_URL);
  // Headless Chromium never reports a tab behind another as hidden, and Playwright's focus
  // emulation keeps every page focused. With the emulation off, the page loses the focus
  // when another one comes to the front, and the content script's mode rule
  // (visible and focused, else background_audio) sees it as Chrome does.
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: false });
  await page.bringToFront();
  // The page's own clock says when it went behind: the last 'blur' of its window.
  await page.evaluate(() => {
    window.addEventListener('blur', () => {
      window.__blurredAt = Date.now();
    });
  });
  const playedAt = await fixtureAction(page, 'play');
  await page.waitForTimeout(5_000);

  // The watch page loses the focus as soon as the second page opens, before it loads.
  const other = await context.newPage();
  await other.goto(SITE_A);
  await other.bringToFront();
  await page.waitForTimeout(8_000);
  expect(await page.evaluate(() => document.querySelector('video').paused)).toBe(false);
  const blurredAt = await page.evaluate(() => window.__blurredAt ?? null);
  expect(blurredAt, 'the watch page never lost the focus').not.toBeNull();
  const { flushedAt, sessions } = await flushAndRead(serviceWorker);
  const behindSec = secondsBetween(blurredAt, flushedAt);

  const videos = sessions.filter((s) => s.source === 'youtube');
  expect(videos.map((s) => s.mode)).toEqual(['foreground', 'background_audio']);
  const background = videos[1];
  expectAbout(background.durationSec, behindSec, 'background durationSec');
  expectAbout(background.yt.watchedSec, behindSec, 'background watchedSec');
  expectAbout(videos[0].yt.watchedSec, secondsBetween(playedAt, blurredAt), 'foreground watchedSec');
  expect(background.yt.videoId).toBe(VIDEO_ID);

  // The page in front is recorded too, over the same time (README, "Differences from the spec").
  const front = sessions.filter((s) => s.source === 'tab' && s.domain === 'site-a.test');
  expect(front).toHaveLength(1);
  expect(front[0].start).toBeLessThan(background.end);
  expect(background.start).toBeLessThan(front[0].end);
  expect(sessions.filter((s) => s.source === 'tab' && s.url.includes('/watch'))).toEqual([]);
});
