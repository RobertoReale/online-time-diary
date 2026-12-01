// The stored summaries of an older SUMMARY_VERSION are recomputed once when the service
// worker starts: version 2 counts the estimated length of unmeasured videos (the phone's,
// the past imported from Takeout), which version 1 counted as 0 minutes of YouTube.

import { test, expect } from './harness.js';
import { localDay } from '../../shared/utils.js';

async function restartServiceWorker(context, serviceWorker, extensionId) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/manifest.json`);
  const cdp = await context.newCDPSession(page);
  const version = {};
  cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
    for (const entry of versions) {
      if (entry.scriptURL === serviceWorker.url()) Object.assign(version, entry);
    }
  });
  await cdp.send('ServiceWorker.enable');
  await expect.poll(() => version.versionId).toBeDefined();
  if (version.runningStatus !== 'stopped') {
    await cdp.send('ServiceWorker.stopWorker', { versionId: version.versionId });
    await expect.poll(() => version.runningStatus).toBe('stopped');
  }
  await cdp.send('ServiceWorker.startWorker', { scopeURL: `chrome-extension://${extensionId}/` });
  await expect.poll(() => version.runningStatus).toBe('running');
  await cdp.detach();
  await page.close();
}

/** Puts `summary` and the summary version `version` straight into the database, as version 1 left them. */
function storeStale({ summary, version, journal }) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('diario-attivita');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const idb = request.result;
      const tx = idb.transaction(['summaries', 'meta', 'journals'], 'readwrite');
      tx.objectStore('summaries').put(summary);
      tx.objectStore('journals').put(journal);
      tx.objectStore('meta').put({ key: 'summaryVersion', value: version });
      tx.oncomplete = () => {
        idb.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
  });
}

test('a summary stored by version 1 gets the estimated minutes of YouTube at the next start', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  const past = new Date(2025, 2, 10);
  const at = (h, m) => new Date(past.getFullYear(), past.getMonth(), past.getDate(), h, m).getTime();
  const day = localDay(at(0, 0));
  const start = at(21, 0);
  const end = at(21, 18);

  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());
  await serviceWorker.evaluate(
    (records) => self.diarioDebug.seed(records),
    [
      {
        id: 'takeout-old-video',
        start,
        end,
        durationSec: 1080,
        day,
        device: 'unknown',
        source: 'takeout',
        url: 'https://www.youtube.com/watch?v=old00000001',
        domain: 'youtube.com',
        title: 'Un video del passato',
        mode: 'foreground',
        timePrecision: 'exact',
        estimated: true,
        category: 'intrattenimento',
        categorySource: 'rule',
        yt: { videoId: 'old00000001', channel: 'Canale Vecchio', isShort: false, videoDurationSec: null, watchedSec: null },
        updatedAt: end,
      },
    ],
  );
  const fresh = await serviceWorker.evaluate((d) => self.diarioDebug.summary(d), day);
  expect(fresh.youtube.watchedSec).toBe(1080);

  // What version 1 stored: the same day with 0 s of YouTube.
  const stale = { ...fresh, youtube: { ...fresh.youtube, watchedSec: 0, topChannels: [{ channel: 'Canale Vecchio', sec: 0 }] } };
  const builtAt = at(23, 59) + 10 * 60_000;
  await serviceWorker.evaluate(storeStale, {
    summary: stale,
    version: 1,
    journal: { day, text: 'YouTube: 1 video, 0 min guardati', builtAt },
  });
  expect((await serviceWorker.evaluate((d) => self.diarioDebug.summary(d), day)).youtube.watchedSec).toBe(0);

  await restartServiceWorker(context, serviceWorker, extensionId);

  await expect
    .poll(async () => (await serviceWorker.evaluate((d) => self.diarioDebug.summary(d), day))?.youtube, { timeout: 30_000 })
    .toMatchObject({ watchedSec: 1080, topChannels: [{ channel: 'Canale Vecchio', sec: 1080 }] });

  // Its journal, built before, is built again with the same time, so it stays complete.
  const journalOf = async () => (await serviceWorker.evaluate(() => self.diarioDebug.allJournals())).find((row) => row.day === day);
  await expect.poll(async () => (await journalOf())?.text, { timeout: 30_000 }).toContain(
    'YouTube: 1 video, 18 min guardati (di cui ~18 min stimati)',
  );
  expect((await journalOf()).builtAt).toBe(builtAt);
});
