// Estimates in the dashboard (PLAN.md M6.4; spec B3b "barre tratteggiate" and "includi
// stime"; B3a "Presupposto"; the risk-table row on 0 videos for 24 hours).

import { test, expect } from './harness.js';
import { localDay } from '../../shared/utils.js';

/** Waits out the last minute before midnight, so "today" stays the same day for the test. */
async function awayFromMidnight() {
  const now = new Date();
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  const left = midnight - now.getTime();
  if (left < 60_000) await new Promise((resolve) => setTimeout(resolve, left + 1000));
}

const EXACT_SEC = 3600;
const ESTIMATED_SEC = 300;

/** Today: one measured PC session (09:00–10:00) and one estimated phone visit (18:00–18:05). */
function seededDay() {
  const today = new Date();
  const at = (hours, minutes) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate(), hours, minutes).getTime();
  const day = localDay(at(0, 0));
  const base = {
    day,
    mode: 'foreground',
    categorySource: 'default',
    yt: null,
    search: null,
  };
  const pc = {
    ...base,
    id: 'exact-pc',
    start: at(9, 0),
    end: at(10, 0),
    durationSec: EXACT_SEC,
    device: 'pc',
    source: 'tab',
    url: 'https://lavoro.test/',
    domain: 'lavoro.test',
    title: 'Relazione',
    timePrecision: 'exact',
    estimated: false,
    category: 'lavoro',
    updatedAt: at(10, 0),
  };
  const phone = {
    ...base,
    id: 'sync-1',
    start: at(18, 0),
    end: at(18, 5),
    durationSec: ESTIMATED_SEC,
    device: 'phone',
    source: 'chrome_sync',
    url: 'https://notizie.test/',
    domain: 'notizie.test',
    title: 'Notizie',
    timePrecision: 'approx',
    estimated: true,
    category: 'informazione',
    updatedAt: at(18, 5),
  };
  return { day, pc, phone };
}

test('"Oggi": the estimate is hatched, and switching "includi stime" off takes exactly its time out of the total', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await awayFromMidnight();
  const { pc, phone } = seededDay();
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), [pc, phone]);

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html`);

  const toggle = page.locator('#today-include-estimates');
  const total = page.locator('#stat-total');
  await expect(toggle).toBeChecked();
  await expect(total).toHaveAttribute('data-sec', String(EXACT_SEC + ESTIMATED_SEC));
  await expect(total).toHaveText('1 h 05 min');
  await expect(page.locator('#stat-estimated')).toHaveText('di cui stimati 5 min');
  await expect(page.locator('#stat-devices')).toHaveText('1 h 00 min / 5 min');

  // The estimate is drawn hatched on the phone lane; the measured session is solid.
  const phoneBlock = page.locator('.lane-track[data-lane="phone"] .block[data-id="sync-1"]');
  const pcBlock = page.locator('.lane-track[data-lane="pc"] .block[data-id="exact-pc"]');
  await expect(phoneBlock).toHaveClass(/\bestimated\b/);
  await expect(pcBlock).not.toHaveClass(/\bestimated\b/);
  expect(await phoneBlock.evaluate((node) => getComputedStyle(node).backgroundImage)).toContain('repeating-linear-gradient');
  expect(await pcBlock.evaluate((node) => getComputedStyle(node).backgroundImage)).toBe('none');

  // The bars: measured minutes solid (dataset 0), estimated minutes hatched (dataset 1).
  const bars = () =>
    page.evaluate(() => {
      const chart = Chart.getChart(document.getElementById('category-chart'));
      return {
        labels: chart.data.labels,
        exact: chart.data.datasets[0].data,
        estimated: chart.data.datasets[1].data,
        hatched: chart.data.datasets[1].backgroundColor.map((fill) => fill instanceof CanvasPattern),
      };
    });
  expect(await bars()).toEqual({
    labels: ['lavoro', 'informazione'],
    exact: [60, 0],
    estimated: [0, 5],
    hatched: [true, true],
  });
  await expect(page.locator('#session-list tr')).toHaveCount(2);

  // Off: the total drops by exactly the estimated time, and the estimate leaves every number.
  await toggle.uncheck();
  await expect(total).toHaveAttribute('data-sec', String(EXACT_SEC));
  await expect(total).toHaveText('1 h 00 min');
  await expect(page.locator('#stat-estimated')).toBeHidden();
  await expect(page.locator('#stat-devices')).toHaveText('1 h 00 min / 0 min');
  await expect(phoneBlock).toHaveCount(0);
  await expect(pcBlock).toHaveCount(1);
  await expect(page.locator('#session-list tr')).toHaveCount(1);
  await expect(page.locator('#top-sites li .name')).toHaveText(['lavoro.test']);
  expect(await bars()).toMatchObject({ labels: ['lavoro'], exact: [60], estimated: [0] });

  // The choice holds after a reload, and back on everything returns.
  await page.reload();
  await expect(toggle).not.toBeChecked();
  await expect(total).toHaveAttribute('data-sec', String(EXACT_SEC));
  await toggle.check();
  await expect(total).toHaveAttribute('data-sec', String(EXACT_SEC + ESTIMATED_SEC));
  await expect(phoneBlock).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('"Settimana / Mese": the estimate is a hatched slice of its day, and "includi stime" off takes it out', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await awayFromMidnight();
  const { pc, phone } = seededDay();
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), [pc, phone]);

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#settimana`);

  const toggle = page.locator('#period-include-estimates');
  const total = page.locator('#period-stat-total');
  await expect(toggle).toBeChecked();
  await expect(total).toHaveAttribute('data-sec', String(EXACT_SEC + ESTIMATED_SEC));
  await expect(page.locator('#period-stat-devices')).toHaveText('1 h 00 min / 5 min');

  const stack = () =>
    page.evaluate(() => {
      const chart = Chart.getChart(document.getElementById('period-category-chart'));
      return chart.data.datasets.map((ds) => ({
        label: ds.label,
        estimated: ds.estimated === true,
        total: ds.data.reduce((sum, value) => sum + value, 0),
        hatched: ds.backgroundColor instanceof CanvasPattern,
      }));
    });
  expect(await stack()).toEqual([
    { label: 'lavoro', estimated: false, total: 60, hatched: false },
    { label: 'informazione', estimated: false, total: 0, hatched: false },
    { label: 'informazione (stima)', estimated: true, total: 5, hatched: true },
  ]);

  await toggle.uncheck();
  await expect(total).toHaveAttribute('data-sec', String(EXACT_SEC));
  await expect(page.locator('#period-stat-devices')).toHaveText('1 h 00 min / 0 min');
  expect(await stack()).toEqual([{ label: 'lavoro', estimated: false, total: 60, hatched: false }]);

  // One setting for both views: "Oggi" is off too.
  await page.locator('.views-nav a[data-view="oggi"]').click();
  await expect(page.locator('#today-include-estimates')).not.toBeChecked();
  await expect(page.locator('#stat-total')).toHaveAttribute('data-sec', String(EXACT_SEC));
  expect(errors).toEqual([]);
});

/** Writes `values` into the meta table from an extension page (raw IndexedDB, same origin). */
function writeMeta(page, values) {
  return page.evaluate(
    (entries) =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('diario-attivita');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const idb = open.result;
          const tx = idb.transaction('meta', 'readwrite');
          for (const [key, value] of entries) tx.objectStore('meta').put({ key, value });
          tx.oncomplete = () => {
            idb.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    Object.entries(values),
  );
}

test('"Impostazioni" → "Sincronizzazioni": last reads, the flags in Italian and the note on other computers', async ({
  context,
  extensionId,
}) => {
  await awayFromMidnight();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#impostazioni`);

  const view = page.locator('main > .view:visible');
  await expect(view.locator('h2')).toHaveText('Impostazioni');
  await expect(view.locator('#sync-title')).toHaveText('Sincronizzazioni');
  const chromeSync = page.locator('.sync-source[data-source="chrome-sync"]');
  const youtube = page.locator('.sync-source[data-source="yt-account"]');
  await expect(chromeSync.locator('.sync-last-value')).toHaveText('mai');
  await expect(youtube.locator('.sync-last-value')).toHaveText('mai');
  await expect(page.locator('.sync-warning')).toHaveCount(0);
  await expect(page.locator('#sync-note')).toContainText('altri computer');
  await expect(page.locator('#sync-note')).toContainText('"telefono"');
  await expect(page.locator('#hub-push-line')).toHaveText('Archivio personale: non collegato');

  const now = new Date();
  const earlier = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 30).getTime();
  await writeMeta(page, {
    lastHistorySync: earlier,
    historySyncUnsupported: true,
    ytHistoryLastRead: {
      at: earlier,
      mode: null,
      videos: 0,
      written: 0,
      reasons: { worker: 'signed-out', tab: 'no-youtube-tab' },
    },
    ytHistoryNoVideosWarning: true,
    hubPush: { lastOkAt: earlier, lastFullAt: earlier, error: null },
  });
  await page.reload();

  await expect(chromeSync.locator('.sync-last-value')).toHaveText('oggi alle 00:30');
  await expect(chromeSync.locator('.sync-warning')).toContainText('la lettura della navigazione del telefono è disattivata');
  await expect(youtube.locator('.sync-last-value')).toHaveText('oggi alle 00:30');
  await expect(youtube.locator('.sync-detail')).toHaveText([
    'Nessun video trovato.',
    "Lettura diretta: non risulta l'accesso a YouTube.",
    'Lettura da una scheda di YouTube: nessuna scheda di YouTube aperta.',
    'Ultima lettura con almeno un video: mai.',
  ]);
  await expect(youtube.locator('.sync-warning')).toContainText('Da più di 24 ore');
  await expect(page.locator('#hub-push-line')).toHaveText(
    `Archivio personale: ultimo invio ${now.getDate()}/${now.getMonth() + 1}/${now.getFullYear()} alle 00:30`,
  );
  expect(errors).toEqual([]);
});
