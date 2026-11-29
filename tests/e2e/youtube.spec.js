// The YouTube content script on the fake watch page (spec B2): playing the video sends
// yt-heartbeat messages to the service worker, which a listener installed in the worker
// collects. Until task M2.3 the worker itself does nothing with them.

import { test, expect, routeFixtures } from './harness.js';

const WATCH_URL = 'https://www.youtube.com/watch?v=test0000001';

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
