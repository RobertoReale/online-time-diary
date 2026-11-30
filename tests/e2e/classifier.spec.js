// Service-worker write path classification (spec B4, PLAN.md M4.1): recorded sessions
// are classified against stored `rules` and `overrides` on write, and the day's summary
// reflects the assigned categories.

import { test, expect, routeFixtures } from './harness.js';
import { RECLASSIFY_META_KEY, overrideKey } from '../../background/classifier.js';
import { DEFAULT_RULES } from '../../shared/categories.js';

const SITES = [
  { url: 'https://site-a.test/', file: 'site-a.html', domain: 'site-a.test' },
  { url: 'https://site-b.test/', file: 'site-b.html', domain: 'site-b.test' },
  { url: 'https://site-c.test/', file: 'site-c.html', domain: 'site-c.test' },
];

function seedRulesAndOverrides({ rules, overrides }) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('diario-attivita');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const idb = request.result;
      const tx = idb.transaction(['rules', 'overrides'], 'readwrite');
      for (const rule of rules) tx.objectStore('rules').add(rule);
      for (const override of overrides) tx.objectStore('overrides').put(override);
      tx.oncomplete = () => {
        idb.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
  });
}

test('service worker classifies recorded sessions using rules and overrides', async ({ context, serviceWorker }) => {
  await routeFixtures(context, Object.fromEntries(SITES.map((site) => [site.url, site.file])));

  const pages = [];
  for (const site of SITES) {
    const page = await context.newPage();
    await page.goto(site.url);
    pages.push(page);
  }
  await serviceWorker.evaluate(async () => {
    await self.diarioDebug.flush();
    await self.diarioDebug.clearAll();
  });
  await serviceWorker.evaluate(seedRulesAndOverrides, {
    rules: [
      { type: 'domain', value: 'site-a.test', category: 'sviluppo e tecnologia', priority: 10 },
      { type: 'domain', value: 'site-b.test', category: 'intrattenimento', priority: 10 },
    ],
    overrides: [{ key: overrideKey('domain', 'site-b.test'), category: 'studio' }],
  });

  for (const page of pages) {
    await page.bringToFront();
    await page.waitForTimeout(4_000);
  }
  await serviceWorker.evaluate(() => self.diarioDebug.flush());

  const sessions = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
  expect(sessions.map((s) => [s.domain, s.category, s.categorySource])).toEqual([
    ['site-a.test', 'sviluppo e tecnologia', 'rule'],
    ['site-b.test', 'studio', 'override'],
    ['site-c.test', 'non classificato', 'default'],
  ]);

  const summary = await serviceWorker.evaluate((day) => self.diarioDebug.summary(day), sessions[0].day);
  expect(summary.byCategory).toEqual({
    'sviluppo e tecnologia': sessions[0].durationSec,
    studio: sessions[1].durationSec,
    'non classificato': sessions[2].durationSec,
  });
});

function countRules() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('diario-attivita');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const idb = request.result;
      const tx = idb.transaction(['rules'], 'readonly');
      const countReq = tx.objectStore('rules').count();
      countReq.onsuccess = () => resolve(countReq.result);
      countReq.onerror = () => reject(countReq.error);
      tx.oncomplete = () => idb.close();
    };
  });
}

test('install handler seeds default rules once and classifies stackoverflow.com', async ({
  context,
  serviceWorker,
}) => {
  await expect.poll(() => serviceWorker.evaluate(countRules)).toBe(DEFAULT_RULES.length);

  await routeFixtures(context, { 'https://stackoverflow.com/questions/1': 'site-a.html' });
  const page = await context.newPage();
  await page.goto('https://stackoverflow.com/questions/1');
  await page.waitForTimeout(4_000);
  await serviceWorker.evaluate(() => self.diarioDebug.flush());

  const sessions = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
  expect(sessions).toHaveLength(1);
  expect(sessions[0]).toMatchObject({
    domain: 'stackoverflow.com',
    category: 'sviluppo e tecnologia',
    categorySource: 'rule',
  });
});

function buildBulkSessions(count, { category = 'non classificato', categorySource = 'default' } = {}) {
  const days = ['2026-11-27', '2026-11-28', '2026-11-29'];
  const perDay = count / days.length;
  const sessions = [];
  for (let i = 0; i < count; i++) {
    const dayIndex = Math.floor(i / perDay);
    const slot = i % perDay;
    const hour = Math.floor((slot * 30) / 3600);
    const minute = Math.floor(((slot * 30) % 3600) / 60);
    const second = (slot * 30) % 60;
    const start = new Date(2026, 10, 27 + dayIndex, hour, minute, second).getTime();
    const end = start + 25_000;
    sessions.push({
      id: `ex-${String(i).padStart(4, '0')}`,
      start,
      end,
      durationSec: 25,
      day: days[dayIndex],
      device: i % 5 === 0 ? 'phone' : 'pc',
      source: i % 5 === 0 ? 'history_sync' : 'tab',
      url: `https://example.test/page-${i}`,
      domain: 'example.test',
      title: `Example page ${i}`,
      mode: 'foreground',
      timePrecision: 'exact',
      estimated: false,
      category,
      categorySource,
      yt: null,
      updatedAt: end,
    });
  }
  return { days, sessions };
}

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

function readMetaFromIdb(key) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('diario-attivita');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const idb = request.result;
      const tx = idb.transaction(['meta'], 'readonly');
      const getReq = tx.objectStore('meta').get(key);
      getReq.onsuccess = () => resolve(getReq.result?.value);
      getReq.onerror = () => reject(getReq.error);
      tx.oncomplete = () => idb.close();
    };
  });
}

function seedInterruptedRun({ override, progress, updatedFirstBlock }) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('diario-attivita');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const idb = request.result;
      const tx = idb.transaction(['overrides', 'meta', 'sessions'], 'readwrite');
      tx.objectStore('overrides').put(override);
      tx.objectStore('meta').put(progress);
      for (const session of updatedFirstBlock) {
        tx.objectStore('sessions').put(session);
      }
      tx.oncomplete = () => {
        idb.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
  });
}

test('adding an override reclassifies 1,200 sessions across 3 days and updates their summaries within 30 s', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());

  const { days, sessions } = buildBulkSessions(1200);
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), sessions);

  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/manifest.json`);
  await page.evaluate(
    async ({ key, category }) => {
      const { putOverride } = await import(new URL('/background/db.js', location.href).href);
      await putOverride({ key, category });
    },
    { key: overrideKey('domain', 'example.test'), category: 'studio' },
  );
  await page.close();

  await expect
    .poll(
      async () => {
        const all = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
        return all.filter((s) => s.category === 'studio' && s.categorySource === 'override').length;
      },
      { timeout: 30_000 },
    )
    .toBe(1200);

  const updated = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
  const byId = new Map(updated.map((s) => [s.id, s]));
  expect(updated).toHaveLength(1200);
  for (const original of sessions) {
    expect(byId.get(original.id)).toEqual({
      ...original,
      category: 'studio',
      categorySource: 'override',
    });
  }

  for (const day of days) {
    await expect
      .poll(async () => (await serviceWorker.evaluate((d) => self.diarioDebug.summary(d), day))?.byCategory, {
        timeout: 30_000,
      })
      .toEqual({ studio: 400 * 25 });
  }
  expect(await serviceWorker.evaluate(readMetaFromIdb, RECLASSIFY_META_KEY)).toBeUndefined();
});

test('interrupted reclassification progress in meta resumes after service worker restart', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());

  const { days, sessions } = buildBulkSessions(1200, {
    category: 'intrattenimento',
    categorySource: 'rule',
  });
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), sessions);

  // Leave ex-0000 as 'intrattenimento' to prove the restarted worker resumes from ex-0499
  // rather than starting over, while ex-0001..ex-0499 reflect block 1's work on days[0].
  const updatedFirstBlock = sessions
    .slice(1, 500)
    .map((s) => ({ ...s, category: 'studio', categorySource: 'override' }));

  await serviceWorker.evaluate(seedInterruptedRun, {
    override: { key: overrideKey('domain', 'example.test'), category: 'studio' },
    progress: {
      key: RECLASSIFY_META_KEY,
      value: {
        phase: 'sessions',
        lastId: sessions[499].id,
        touchedDays: [days[0]],
        generation: 1,
      },
    },
    updatedFirstBlock,
  });

  await restartServiceWorker(context, serviceWorker, extensionId);

  await expect
    .poll(() => serviceWorker.evaluate(readMetaFromIdb, RECLASSIFY_META_KEY), { timeout: 30_000 })
    .toBeUndefined();

  const all = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
  const byId = new Map(all.map((s) => [s.id, s]));
  expect(byId.get(sessions[0].id)).toMatchObject({
    category: 'intrattenimento',
    categorySource: 'rule',
  });
  for (let i = 500; i < 1200; i++) {
    expect(byId.get(sessions[i].id)).toMatchObject({
      category: 'studio',
      categorySource: 'override',
    });
  }

  // days[0] had 400 sessions (1 left as intrattenimento, 399 studio) and was in touchedDays.
  expect((await serviceWorker.evaluate((d) => self.diarioDebug.summary(d), days[0])).byCategory).toEqual({
    intrattenimento: 25,
    studio: 399 * 25,
  });
  expect((await serviceWorker.evaluate((d) => self.diarioDebug.summary(d), days[1])).byCategory).toEqual({
    studio: 400 * 25,
  });
  expect((await serviceWorker.evaluate((d) => self.diarioDebug.summary(d), days[2])).byCategory).toEqual({
    studio: 400 * 25,
  });
});
