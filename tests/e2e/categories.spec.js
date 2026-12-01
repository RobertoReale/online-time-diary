// "Categorie" view (spec B4 "Coda 'da classificare'" and B5 row "Categorie"):
// one-click classification of queued domains and YouTube channels, editing rules
// (add, change, delete, priority), overrides management, and category colours.

import { test, expect } from './harness.js';
import { localDay } from '../../shared/utils.js';

function makeSessions(day, at) {
  const session = (id, start, end, fields = {}) => ({
    id,
    start,
    end,
    durationSec: Math.round((end - start) / 1000),
    day,
    device: 'pc',
    source: 'tab',
    url: `https://${id}.test/`,
    domain: `${id}.test`,
    title: `Pagina ${id}`,
    mode: 'foreground',
    timePrecision: 'exact',
    estimated: false,
    category: 'non classificato',
    categorySource: 'default',
    yt: null,
    updatedAt: end,
    ...fields,
  });

  return [
    session('queue-big-1', at(9, 0), at(9, 20), {
      url: 'https://big-unclassified.test/a',
      domain: 'big-unclassified.test',
      title: 'Big A',
    }),
    session('queue-big-2', at(9, 20), at(9, 30), {
      url: 'https://www.big-unclassified.test/b',
      domain: 'big-unclassified.test',
      title: 'Big B',
    }),
    session('queue-yt', at(10, 0), at(10, 20), {
      source: 'youtube',
      url: 'https://www.youtube.com/watch?v=vid99',
      domain: 'youtube.com',
      title: 'Corso sconosciuto',
      yt: {
        videoId: 'vid99',
        channel: 'Canale Nuovo',
        channelUrl: '/@canale-nuovo',
        isShort: false,
        videoDurationSec: 1200,
        watchedSec: 1100,
        maxPositionSec: 1100,
      },
    }),
    session('queue-small', at(11, 0), at(11, 10), {
      url: 'https://small-unclassified.test/',
      domain: 'small-unclassified.test',
      title: 'Small Site',
    }),
    session('already-classified', at(12, 0), at(12, 15), {
      url: 'https://github.com/org/repo',
      domain: 'github.com',
      title: 'Repo',
      category: 'sviluppo e tecnologia',
      categorySource: 'rule',
    }),
  ];
}

function seedRule(rule) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('diario-attivita');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const idb = request.result;
      const tx = idb.transaction(['rules'], 'readwrite');
      tx.objectStore('rules').add(rule);
      tx.oncomplete = () => {
        idb.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
  });
}

test('classifying a queued domain and channel with one click removes them from the queue and reclassifies sessions', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  const now = new Date();
  const at = (h, m) => new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m).getTime();
  const day = localDay(at(0, 0));
  const sessions = makeSessions(day, at);

  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());
  await serviceWorker.evaluate(seedRule, {
    type: 'domain',
    value: 'github.com',
    category: 'sviluppo e tecnologia',
    priority: 10,
  });
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), sessions);

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#categorie`);

  // Queue lists unclassified domains and channels ordered by total time descending.
  const queueTargets = page.locator('#unclassified-queue .queue-item .queue-target');
  await expect(queueTargets).toHaveText(['big-unclassified.test', 'Canale Nuovo', 'small-unclassified.test']);

  // Classify "big-unclassified.test" as "studio" with one click.
  await page
    .locator('#unclassified-queue .queue-item[data-value="big-unclassified.test"] button[data-category="studio"]')
    .click();

  // Leaves the queue immediately and appears in overrides.
  await expect(queueTargets).toHaveText(['Canale Nuovo', 'small-unclassified.test']);
  await expect(page.locator('#overrides-list tr[data-key="domain:big-unclassified.test"]')).toHaveCount(1);

  // Both sessions of big-unclassified.test and the day's summary change category.
  await expect
    .poll(async () => {
      const all = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
      return all
        .filter((s) => s.domain === 'big-unclassified.test')
        .map((s) => `${s.category}:${s.categorySource}`);
    })
    .toEqual(['studio:override', 'studio:override']);

  await expect
    .poll(async () => (await serviceWorker.evaluate((d) => self.diarioDebug.summary(d), day))?.byCategory?.studio)
    .toBe(1800);

  // Classify the queued YouTube channel "Canale Nuovo" as "lavoro".
  await page
    .locator('#unclassified-queue .queue-item[data-value="Canale Nuovo"] button[data-category="lavoro"]')
    .click();
  await expect(queueTargets).toHaveText(['small-unclassified.test']);
  await expect
    .poll(async () => {
      const all = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
      return all.find((s) => s.id === 'queue-yt')?.category;
    })
    .toBe('lavoro');

  // Remove the override for big-unclassified.test -> sessions revert and domain returns to queue.
  await page
    .locator('#overrides-list tr[data-key="domain:big-unclassified.test"] button[data-action="delete-override"]')
    .click();
  await expect(queueTargets).toHaveText(['big-unclassified.test', 'small-unclassified.test']);
  await expect
    .poll(async () => {
      const all = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
      return all.find((s) => s.id === 'queue-big-1')?.category;
    })
    .toBe('non classificato');

  expect(errors).toEqual([]);
});

test('editing rules (add, change, priority, delete) and category colours updates sessions and other views', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  const now = new Date();
  const at = (h, m) => new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m).getTime();
  const day = localDay(at(0, 0));

  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), [
    {
      id: 'sub-page',
      start: at(14, 0),
      end: at(14, 30),
      durationSec: 1800,
      day,
      device: 'pc',
      source: 'tab',
      url: 'https://docs.custom.test/guide',
      domain: 'docs.custom.test',
      title: 'Custom Guide',
      mode: 'foreground',
      timePrecision: 'exact',
      estimated: false,
      category: 'non classificato',
      categorySource: 'default',
      yt: null,
      updatedAt: at(14, 30),
    },
  ]);

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#categorie`);

  // Add a custom category and edit the colour of "studio".
  await page.locator('#new-category-name').fill('progetto');
  await page.locator('#new-category-color').fill('#123456');
  await page.locator('#add-category-form button[type="submit"]').click();
  await expect(page.locator('#category-colors li[data-category="progetto"]')).toHaveCount(1);

  const studioColorInput = page.locator('#category-colors input[data-category="studio"]');
  await studioColorInput.fill('#224466');
  await studioColorInput.dispatchEvent('change');
  await expect(page.locator('#category-colors button[data-action="reset-category-color"][data-category="studio"]')).toBeVisible();

  // Add a base rule for custom.test (priority 10 -> intrattenimento) and a higher-priority rule for docs.custom.test.
  await page.locator('#rule-type').selectOption('domain');
  await page.locator('#rule-value').fill('custom.test');
  await page.locator('#rule-category').selectOption('intrattenimento');
  await page.locator('#rule-priority').fill('10');
  await page.locator('#add-rule-form button[type="submit"]').click();

  await expect
    .poll(async () => (await serviceWorker.evaluate(() => self.diarioDebug.allSessions()))[0]?.category)
    .toBe('intrattenimento');

  await page.locator('#rule-type').selectOption('domain');
  await page.locator('#rule-value').fill('docs.custom.test');
  await page.locator('#rule-category').selectOption('progetto');
  await page.locator('#rule-priority').fill('30');
  await page.locator('#add-rule-form button[type="submit"]').click();

  await expect
    .poll(async () => (await serviceWorker.evaluate(() => self.diarioDebug.allSessions()))[0]?.category)
    .toBe('progetto');

  // Filter rules to find docs.custom.test, edit its category to "studio" and priority to 50.
  await page.locator('#rules-filter').fill('docs.custom.test');
  const ruleRow = page.locator('#rules-list tr').first();
  await expect(ruleRow).toContainText('docs.custom.test');
  await ruleRow.locator('button[data-action="edit-rule"]').click();
  await ruleRow.locator('[data-field="category"]').selectOption('studio');
  await ruleRow.locator('[data-field="priority"]').fill('50');
  await ruleRow.locator('button[data-action="save-rule"]').click();

  await expect(ruleRow.locator('td.priority-cell')).toHaveText('50');
  await expect
    .poll(async () => (await serviceWorker.evaluate(() => self.diarioDebug.allSessions()))[0]?.category)
    .toBe('studio');

  // Navigate to "Oggi" and verify the custom colour for "studio" (#224466 -> rgb(34, 68, 102)) is used there too.
  await page.locator('.views-nav a[data-view="oggi"]').click();
  await expect(page.locator('.lane-track[data-lane="pc"] .block[data-id="sub-page"]')).toHaveCSS(
    'background-color',
    'rgb(34, 68, 102)',
  );

  // Return to Categorie and delete the docs.custom.test rule -> falls back to custom.test ("intrattenimento").
  await page.locator('.views-nav a[data-view="categorie"]').click();
  await page.locator('#rules-filter').fill('docs.custom.test');
  await page.locator('#rules-list tr').first().locator('button[data-action="delete-rule"]').click();
  await expect(page.locator('#rules-empty')).toBeVisible();
  await expect
    .poll(async () => (await serviceWorker.evaluate(() => self.diarioDebug.allSessions()))[0]?.category)
    .toBe('intrattenimento');

  expect(errors).toEqual([]);
});

test('YouTube channels a general rule classified are listed to review, and estimated videos count as watched', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  const now = new Date();
  const at = (h, m) => new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m).getTime();
  const day = localDay(at(0, 0));
  const phoneVideo = (id, channel, start, end, title) => ({
    id,
    start,
    end,
    durationSec: Math.round((end - start) / 1000),
    day,
    device: 'phone',
    source: 'yt_account',
    url: `https://www.youtube.com/watch?v=${id}`,
    domain: 'youtube.com',
    title,
    mode: 'foreground',
    timePrecision: 'approx',
    estimated: true,
    category: 'intrattenimento',
    categorySource: 'rule',
    yt: { videoId: id, channel, channelUrl: null, isShort: false, videoDurationSec: null, watchedSec: null },
    updatedAt: end,
  });

  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());
  await serviceWorker.evaluate(
    (records) => self.diarioDebug.seed(records),
    [
      phoneVideo('lez00000001', 'Lezioni Uno', at(0, 10), at(0, 30), 'Derivate'),
      phoneVideo('lez00000002', 'Lezioni Uno', at(0, 40), at(0, 50), 'Integrali'),
      phoneVideo('sva00000001', 'Svago Due', at(1, 0), at(1, 5), 'Scherzi'),
    ],
  );

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });

  // "Oggi": the 35 estimated minutes count as watched, and the note says they are estimated.
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#oggi`);
  await expect(page.locator('#stat-youtube')).toHaveText('35 min');
  await expect(page.locator('#stat-youtube-estimated')).toHaveText('di cui stimati 35 min');

  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#categorie`);
  const channels = page.locator('#channel-queue .queue-item .queue-target');
  await expect(channels).toHaveText(['Lezioni Uno', 'Svago Due']);
  await expect(
    page.locator('#channel-queue .queue-item[data-value="Lezioni Uno"] button.is-current'),
  ).toHaveAttribute('data-category', 'intrattenimento');
  await expect(page.locator('#unclassified-queue .queue-item')).toHaveCount(0);

  await page.locator('#channel-queue .queue-item[data-value="Lezioni Uno"] button[data-category="studio"]').click();
  await expect(channels).toHaveText(['Svago Due']);
  await expect
    .poll(async () => {
      const all = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
      return all.filter((s) => s.yt?.channel === 'Lezioni Uno').map((s) => `${s.category}:${s.categorySource}`);
    })
    .toEqual(['studio:override', 'studio:override']);

  // Confirming the current category is a choice too: the channel leaves the list.
  await page.locator('#channel-queue .queue-item[data-value="Svago Due"] button[data-category="intrattenimento"]').click();
  await expect(page.locator('#channel-queue-empty')).toBeVisible();

  expect(errors).toEqual([]);
});
