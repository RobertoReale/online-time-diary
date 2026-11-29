// YouTube on the PC (spec B2), on the fake watch page: the content script sends
// yt-heartbeat messages, and the service worker turns them into YouTube sessions. Every
// page is served from tests/fixtures/ (PLAN.md invariant 6).

import { test, expect, routeFixtures } from './harness.js';

const VIDEO_ID = 'test0000001';
const WATCH_URL = `https://www.youtube.com/watch?v=${VIDEO_ID}`;
const SITE_A = 'https://site-a.test/';

/** Closes and writes every activity, then returns every stored session. */
async function flushAndRead(serviceWorker) {
  await serviceWorker.evaluate(() => self.diarioDebug.flush());
  return serviceWorker.evaluate(() => self.diarioDebug.allSessions());
}

/** Asserts `value` is `target` within the spec's tolerance of 2 s. */
function expectAbout(value, target, what) {
  expect(Math.abs(value - target), `${what}: ${value}, expected ${target} ± 2`).toBeLessThanOrEqual(2);
}

/** Installs, in the service worker, a listener that keeps every yt-heartbeat it gets. */
async function collectHeartbeats(serviceWorker) {
  await serviceWorker.evaluate(() => {
    self.__heartbeats = [];
    chrome.runtime.onMessage.addListener((message) => {
      if (message?.type === 'yt-heartbeat') self.__heartbeats.push(message);
    });
  });
  return () => serviceWorker.evaluate(() => self.__heartbeats);
}

test('playing the fake watch page for 5 s sends heartbeats of that video', async ({ context, serviceWorker }) => {
  await routeFixtures(context, { [WATCH_URL]: 'youtube-watch.html' });
  const heartbeats = await collectHeartbeats(serviceWorker);

  const page = await context.newPage();
  await page.goto(WATCH_URL);
  await page.evaluate(() => window.__fixture.play());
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
  await page.evaluate(() => window.__fixture.pause());
  await expect.poll(async () => (await heartbeats()).at(-1)?.playing).toBe(false);
  const all = await heartbeats();
  expect(all.every((m) => m.videoId === 'test0000001')).toBe(true);
  const watchedSec = all.reduce((total, m) => total + m.watchedDeltaSec, 0);
  expect(watchedSec).toBeGreaterThanOrEqual(3);
  expect(watchedSec).toBeLessThanOrEqual(7);
});

test('play 20 s, pause 10 s, play 10 s, flush: one session with watchedSec 30 and durationSec 40', async ({
  context,
  serviceWorker,
}) => {
  await routeFixtures(context, { [WATCH_URL]: 'youtube-watch.html' });
  const page = await context.newPage();
  await page.goto(WATCH_URL);
  await page.evaluate(() => window.__fixture.play());
  await page.waitForTimeout(20_000);
  await page.evaluate(() => window.__fixture.pause());
  await page.waitForTimeout(10_000);
  await page.evaluate(() => window.__fixture.play());
  await page.waitForTimeout(10_000);
  // No pause before the flush: the worker credits the time since the last heartbeat.
  const sessions = await flushAndRead(serviceWorker);

  const videos = sessions.filter((s) => s.source === 'youtube');
  expect(videos).toHaveLength(1);
  const [session] = videos;
  expectAbout(session.yt.watchedSec, 30, 'watchedSec');
  expectAbout(session.durationSec, 40, 'durationSec');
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
  await page.evaluate(() => window.__fixture.play());
  await page.waitForTimeout(5_000);

  // The watch page loses the focus as soon as the second page opens, before it loads.
  const behindSince = Date.now();
  const other = await context.newPage();
  await other.goto(SITE_A);
  await other.bringToFront();
  await page.waitForTimeout(8_000);
  expect(await page.evaluate(() => document.querySelector('video').paused)).toBe(false);
  const behindSec = (Date.now() - behindSince) / 1000;
  const sessions = await flushAndRead(serviceWorker);

  const videos = sessions.filter((s) => s.source === 'youtube');
  expect(videos.map((s) => s.mode)).toEqual(['foreground', 'background_audio']);
  const background = videos[1];
  expectAbout(background.durationSec, behindSec, 'background durationSec');
  expectAbout(background.yt.watchedSec, behindSec, 'background watchedSec');
  expectAbout(videos[0].yt.watchedSec, 5, 'foreground watchedSec');
  expect(background.yt.videoId).toBe(VIDEO_ID);

  // The page in front is recorded too, over the same time (README, "Differences from the spec").
  const front = sessions.filter((s) => s.source === 'tab' && s.domain === 'site-a.test');
  expect(front).toHaveLength(1);
  expect(front[0].start).toBeLessThan(background.end);
  expect(background.start).toBeLessThan(front[0].end);
  expect(sessions.filter((s) => s.source === 'tab' && s.url.includes('/watch'))).toEqual([]);
});
