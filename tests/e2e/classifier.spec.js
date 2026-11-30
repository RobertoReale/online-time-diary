// Service-worker write path classification (spec B4, PLAN.md M4.1): recorded sessions
// are classified against stored `rules` and `overrides` on write, and the day's summary
// reflects the assigned categories.

import { test, expect, routeFixtures } from './harness.js';
import { overrideKey } from '../../background/classifier.js';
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
