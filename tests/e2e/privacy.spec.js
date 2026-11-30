// The privacy settings of "Impostazioni" (spec B7, "Lista nera" and "Lista 'solo
// dominio'"; B1 file:// and the minimum session length) and the one write filter every
// session goes through (PLAN.md invariant 12, shared/privacy.js).

import { test, expect, routeFixtures } from './harness.js';

const SITES = {
  'https://site-a.test/': 'site-a.html',
  'https://site-b.test/': 'site-b.html',
  'https://www.site-b.test/conto/movimenti': 'site-b.html',
  'https://site-c.test/': 'site-c.html',
  'https://site-c.test/cartella/pagina?id=7': 'site-c.html',
};

/** The dashboard on "Impostazioni", with the page's errors collected in `errors`. */
async function openSettings(context, extensionId) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#impostazioni`);
  await expect(page.locator('#privacy-title')).toHaveText('Privacy');
  // The form is filled from chrome.storage.local once the view opens.
  await expect(page.locator('#privacy-min-sec')).toHaveValue('3');
  return { page, errors };
}

/** Fills the "Privacy" form and saves it. */
async function savePrivacy(page, { blacklist = '', domainOnly = '', trackFile = false, minSessionSec = '3' }) {
  await page.locator('#privacy-blacklist').fill(blacklist);
  await page.locator('#privacy-domain-only').fill(domainOnly);
  await page.locator('#privacy-track-file').setChecked(trackFile);
  await page.locator('#privacy-min-sec').fill(minSessionSec);
  await page.locator('#privacy-save').click();
  await expect(page.locator('#privacy-status')).toHaveText('Impostazioni salvate.');
}

/** Opens each URL in a new tab and keeps it in front for `seconds`, one after the other. */
async function visit(context, urls, seconds = 4) {
  const pages = [];
  for (const url of urls) {
    const page = await context.newPage();
    await page.goto(url);
    await page.bringToFront();
    await page.waitForTimeout(seconds * 1000);
    pages.push(page);
  }
  return pages;
}

/**
 * Every row of every object store of the extension's database, read with the plain
 * IndexedDB API from an extension page (same origin as the service worker), by store name.
 */
function dumpDatabase(page) {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('diario-attivita');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const idb = open.result;
          const names = [...idb.objectStoreNames];
          const tx = idb.transaction(names, 'readonly');
          const dump = {};
          for (const name of names) {
            const request = tx.objectStore(name).getAll();
            request.onsuccess = () => {
              dump[name] = request.result;
            };
          }
          tx.oncomplete = () => {
            idb.close();
            resolve(dump);
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
}

test('a blacklisted site-b.test is never written: after visiting A, B, C no record anywhere in the database contains it', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await routeFixtures(context, SITES);
  const { page: settings, errors } = await openSettings(context, extensionId);
  await savePrivacy(settings, { blacklist: 'site-b.test' });
  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());

  await visit(context, ['https://site-a.test/', 'https://site-b.test/', 'https://www.site-b.test/conto/movimenti', 'https://site-c.test/']);
  await serviceWorker.evaluate(() => self.diarioDebug.flush());

  // The write filter itself, behind the tracker: a session of the domain or of a subdomain
  // handed straight to the write (as a sync would) is dropped too.
  await serviceWorker.evaluate(() => {
    const start = Date.now() - 60_000;
    const base = {
      start,
      end: start + 30_000,
      durationSec: 30,
      day: new Date(start).toLocaleDateString('sv'), // YYYY-MM-DD, local
      device: 'phone',
      source: 'chrome_sync',
      mode: 'foreground',
      title: 'Sito B',
      category: 'non classificato',
      categorySource: 'default',
      yt: null,
      search: null,
    };
    return self.diarioDebug.seed([
      { ...base, id: 'sync-b1', url: 'https://site-b.test/', domain: 'site-b.test' },
      { ...base, id: 'sync-b2', url: 'https://mail.site-b.test/posta', domain: 'mail.site-b.test' },
    ]);
  });

  const dump = await dumpDatabase(settings);
  const domains = dump.sessions.map((s) => s.domain);
  expect(domains).toContain('site-a.test');
  expect(domains).toContain('site-c.test');
  expect(dump.summaries.length).toBeGreaterThan(0);
  for (const table of ['sessions', 'summaries', 'ytSeen', 'meta']) {
    expect(Object.keys(dump), table).toContain(table);
  }
  for (const [table, rows] of Object.entries(dump)) {
    const found = rows.filter((row) => JSON.stringify(row).includes('site-b'));
    expect(found, `${table}: rows containing site-b`).toEqual([]);
  }
  expect(errors).toEqual([]);
});

test('a "solo dominio" site is written without path and title; the settings stay saved', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await routeFixtures(context, SITES);
  const { page: settings, errors } = await openSettings(context, extensionId);

  // A value that is not a domain, or a bad minimum, is refused with a message.
  await settings.locator('#privacy-domain-only').fill('non_valido');
  await settings.locator('#privacy-save').click();
  await expect(settings.locator('#privacy-status')).toHaveText('Lista "solo dominio": non è un dominio: non_valido.');

  await savePrivacy(settings, { domainOnly: 'https://www.Site-C.test/qualcosa', minSessionSec: '2' });
  await expect(settings.locator('#privacy-domain-only')).toHaveValue('site-c.test');
  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());

  await visit(context, ['https://site-c.test/cartella/pagina?id=7', 'https://site-a.test/'], 3);
  await serviceWorker.evaluate(() => self.diarioDebug.flush());

  const sessions = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
  const siteC = sessions.filter((s) => s.domain === 'site-c.test');
  expect(siteC.length).toBeGreaterThan(0);
  for (const session of siteC) {
    expect(session).toMatchObject({ url: 'https://site-c.test/', title: '', search: null, yt: null });
  }
  const siteA = sessions.find((s) => s.domain === 'site-a.test');
  expect(siteA).toMatchObject({ url: 'https://site-a.test/', title: 'Sito A' });
  const dump = await dumpDatabase(settings);
  for (const [table, rows] of Object.entries(dump)) {
    expect(JSON.stringify(rows), table).not.toContain('cartella');
  }

  // Saved in chrome.storage.local: a new dashboard shows them again.
  const again = await context.newPage();
  await again.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#impostazioni`);
  await expect(again.locator('#privacy-domain-only')).toHaveValue('site-c.test');
  await expect(again.locator('#privacy-min-sec')).toHaveValue('2');
  await expect(again.locator('#privacy-track-file')).not.toBeChecked();
  expect(errors).toEqual([]);
});
