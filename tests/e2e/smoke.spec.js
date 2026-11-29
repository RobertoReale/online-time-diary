// The unpacked extension loads in Chromium: the service worker starts without logging
// anything, `self.diarioDebug` answers, and the database is exactly the schema version 1
// that background/db.js declares (spec, "Modello dati"; PLAN.md invariant 8).

import { test, expect } from './harness.js';

// The IndexedDB layout Dexie builds from db.version(1).stores({...}). Dexie stores
// version n as IndexedDB version n * 10.
const EXPECTED_DB = {
  name: 'diario-attivita',
  version: 10,
  stores: {
    journals: { keyPath: 'day', autoIncrement: false, indexes: {} },
    meta: { keyPath: 'key', autoIncrement: false, indexes: {} },
    overrides: { keyPath: 'key', autoIncrement: false, indexes: {} },
    rules: { keyPath: 'id', autoIncrement: true, indexes: { type: 'type' } },
    sessions: {
      keyPath: 'id',
      autoIncrement: false,
      indexes: {
        '[day+category]': ['day', 'category'],
        category: 'category',
        day: 'day',
        device: 'device',
        domain: 'domain',
        source: 'source',
        start: 'start',
        'yt.videoId': 'yt.videoId',
      },
    },
    summaries: { keyPath: 'day', autoIncrement: false, indexes: {} },
    ytMeta: { keyPath: 'videoId', autoIncrement: false, indexes: {} },
    ytSeen: { keyPath: 'key', autoIncrement: false, indexes: {} },
  },
};

// Reads the database the service worker opened straight from IndexedDB, without Dexie.
function readDatabaseLayout() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('diario-attivita');
    request.onerror = () => reject(request.error);
    request.onupgradeneeded = () => {
      // Never create the database from here: abort, so only Dexie's schema can build it.
      request.transaction.abort();
      reject(new Error('the database did not exist yet'));
    };
    request.onsuccess = () => {
      const idb = request.result;
      const names = [...idb.objectStoreNames].sort();
      const transaction = idb.transaction(names, 'readonly');
      const stores = {};
      for (const name of names) {
        const store = transaction.objectStore(name);
        const indexes = {};
        for (const indexName of [...store.indexNames].sort()) {
          indexes[indexName] = store.index(indexName).keyPath;
        }
        stores[name] = { keyPath: store.keyPath, autoIncrement: store.autoIncrement, indexes };
      }
      idb.close();
      resolve({ name: idb.name, version: idb.version, stores });
    };
  });
}

/**
 * Stops the extension's service worker and starts it again through the DevTools
 * protocol, from an extension page (same storage partition as the worker). Playwright
 * keeps the same Worker object across the restart. chrome.runtime.reload() cannot be
 * used: under Playwright's launch flags it unloads the extension for good.
 */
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

test('the service worker starts silently and opens the version 1 database', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  expect(extensionId).toMatch(/^[a-p]{32}$/);

  // The worker's first start can run before launchPersistentContext returns, before any
  // listener exists. Restart it, so that a whole start-up runs while this test listens.
  // Uncaught exceptions are not console messages, but a throw while the module runs
  // leaves diarioDebug undefined, and a failed db.open() is logged with console.error.
  const messages = [];
  context.on('console', (message) => {
    if (message.worker()) messages.push(`${message.type()}: ${message.text()}`);
  });
  await restartServiceWorker(context, serviceWorker, extensionId);

  await expect
    .poll(() => serviceWorker.evaluate(() => typeof self.diarioDebug?.allSessions).catch(() => 'unavailable'))
    .toBe('function');
  expect(await serviceWorker.evaluate(() => self.diarioDebug.allSessions())).toEqual([]);
  expect(await serviceWorker.evaluate(readDatabaseLayout)).toEqual(EXPECTED_DB);
  expect(await serviceWorker.evaluate(() => indexedDB.databases())).toEqual([
    { name: EXPECTED_DB.name, version: EXPECTED_DB.version },
  ]);
  expect(messages).toEqual([]);
});
