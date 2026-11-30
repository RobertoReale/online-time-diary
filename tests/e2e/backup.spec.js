// "Impostazioni" > "Backup" (spec B7): the whole database exported to one JSON file and
// imported back by merging on each table's primary key, `meta.lastBackupAt`, and the
// reminder after 7 days without a backup (a "!" badge, which the pause "II" overrides, and
// a line under the dashboard's navigation bar).

import { readFile, writeFile } from 'node:fs/promises';

import { test, expect } from './harness.js';
import { computeDaySummary } from '../../background/summary.js';
import { classify } from '../../background/classifier.js';
import { BACKUP_FORMAT, BACKUP_FORMAT_VERSION } from '../../background/backup.js';
import { localDay } from '../../shared/utils.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** An instant on the local day `offset` days from today (negative: in the past). */
function dayAt(offset, hours = 12, minutes = 0) {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, hours, minutes).getTime();
}

function session(id, start, minutes, fields = {}) {
  return {
    id,
    start,
    end: start + minutes * 60_000,
    durationSec: minutes * 60,
    day: localDay(start),
    device: 'pc',
    source: 'tab',
    url: `https://${id}.test/pagina`,
    domain: `${id}.test`,
    title: `Pagina ${id}`,
    mode: 'foreground',
    timePrecision: 'exact',
    estimated: false,
    category: 'non classificato',
    categorySource: 'default',
    yt: null,
    search: null,
    updatedAt: start + minutes * 60_000,
    ...fields,
  };
}

/** Wait for the new day if the test starts within 60 s of midnight. */
async function awayFromMidnight() {
  const left = dayAt(1, 0, 0) - Date.now();
  if (left < 60_000) await new Promise((resolve) => setTimeout(resolve, left + 1000));
}

async function openSettings(context, extensionId) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#impostazioni`);
  await expect(page.locator('#backup-title')).toHaveText('Backup');
  await expect(page.locator('#backup-last')).not.toBeEmpty();
  return { page, errors };
}

/** Every row of every object store, read with the plain IndexedDB API, by store name. */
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

/** Puts `rows` in the object stores named by their keys, with the plain IndexedDB API. */
function putRows(page, rows) {
  return page.evaluate(
    (byStore) =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('diario-attivita');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const idb = open.result;
          const tx = idb.transaction(Object.keys(byStore), 'readwrite');
          for (const [name, list] of Object.entries(byStore)) for (const row of list) tx.objectStore(name).put(row);
          tx.oncomplete = () => {
            idb.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    rows,
  );
}

const counts = (dump) => Object.fromEntries(Object.entries(dump).map(([name, rows]) => [name, rows.length]));

function badge(serviceWorker) {
  return serviceWorker.evaluate(() => chrome.action.getBadgeText({}));
}

/** Clicks "Esporta backup"; resolves to the parsed file and its path. */
async function exportBackup(page) {
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#backup-export').click()]);
  expect(download.suggestedFilename()).toBe(`diario-attivita-backup-${localDay(Date.now())}.json`);
  const path = await download.path();
  return { path, backup: JSON.parse(await readFile(path, 'utf8')) };
}

/** Chooses `path` in "Importa backup…" and waits for the status line to say `status`. */
async function importBackup(page, path, status) {
  await page.locator('#backup-file').setInputFiles(path);
  await expect(page.locator('#backup-status')).toHaveText(status);
}

/**
 * A row in every table: rules and overrides, sessions on five days (one a YouTube video)
 * classified by them, their summaries and journals, a summary whose sessions retention has
 * already removed, ytSeen and ytMeta rows and settings in meta.
 */
async function seedEveryTable(serviceWorker, page) {
  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());
  const rules = [
    { id: 1, type: 'domain', value: 'z-10a.test', category: 'studio', priority: 10 },
    { id: 2, type: 'ytChannel', value: 'Canale Test', category: 'intrattenimento', priority: 10 },
  ];
  const overrides = [{ key: 'domain:x-3a.test', category: 'lavoro' }];
  await putRows(page, { rules, overrides });

  const video = (id, start) =>
    session(id, start, 10, {
      source: 'youtube',
      domain: 'youtube.com',
      url: `https://www.youtube.com/watch?v=${id}`,
      title: `Video ${id}`,
      yt: { videoId: id, channel: 'Canale Test', isShort: false, videoDurationSec: 900, watchedSec: 600 },
    });
  // Ids that sort opposite to their days (lesson L17).
  const sessions = [
    session('z-10a', dayAt(-10, 9), 30),
    session('y-10b', dayAt(-10, 15), 20),
    session('x-3a', dayAt(-3, 10), 45),
    video('vid0000003b', dayAt(-3, 21)),
    session('w-2a', dayAt(-2, 8), 25, { device: 'phone', source: 'history_sync', timePrecision: 'estimated', estimated: true }),
    session('v-1a', dayAt(-1, 11), 40),
  ].map((record) => ({ ...record, ...classify(record, rules, overrides) }));
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), sessions);
  await serviceWorker.evaluate(() => self.diarioDebug.journalCatchUp());

  const day3 = localDay(dayAt(-3));
  const oldDay = localDay(dayAt(-400));
  await putRows(page, {
    summaries: [computeDaySummary(oldDay, [session('gone', dayAt(-400, 10), 50)])],
    ytSeen: [{ key: `vid0000003b|${day3}`, videoId: 'vid0000003b', day: day3 }],
    ytMeta: [{ videoId: 'vid0000003b', title: 'Video vid0000003b', channel: 'Canale Test', fetchedAt: dayAt(-3) }],
    meta: [
      { key: 'lastHistorySync', value: 1234 },
      { key: 'retentionMonths', value: 12 },
    ],
  });
  return sessions;
}

test('export, delete everything, import: every table deep-equals the original; a second import changes nothing', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  test.setTimeout(120_000);
  await awayFromMidnight();
  const { page, errors } = await openSettings(context, extensionId);
  await expect(page.locator('#backup-last')).toHaveText('Nessun backup fatto finora.');
  await seedEveryTable(serviceWorker, page);
  const seeded = await dumpDatabase(page);
  for (const [name, rows] of Object.entries(seeded)) expect(rows.length, name).toBeGreaterThan(0);
  expect(seeded.sessions).toHaveLength(6);
  expect(seeded.summaries).toHaveLength(5);
  expect(seeded.journals).toHaveLength(4);
  expect(seeded.sessions.find((row) => row.id === 'x-3a').category).toBe('lavoro');

  // Never backed up, sessions 10 days old: the reminder is due.
  await serviceWorker.evaluate(() => self.diarioDebug.flush());
  await expect.poll(() => badge(serviceWorker)).toBe('!');
  await expect(page.locator('#backup-reminder')).toBeVisible();
  await expect(page.locator('#backup-reminder-text')).toHaveText('Non hai ancora fatto un backup dei dati.');

  const clicked = Date.now();
  const { path, backup } = await exportBackup(page);
  await expect(page.locator('#backup-status')).toHaveText('Backup esportato: 6 sessioni e tutto il resto del database.');
  const original = await dumpDatabase(page);
  const lastBackup = original.meta.find((row) => row.key === 'lastBackupAt');
  expect(lastBackup.value).toBeGreaterThanOrEqual(clicked);
  expect(lastBackup.value).toBeLessThanOrEqual(Date.now());
  // Only meta.lastBackupAt changed, and the file holds every table as it is now.
  expect({ ...original, meta: original.meta.filter((row) => row.key !== 'lastBackupAt') }).toEqual(seeded);
  expect(backup).toMatchObject({ format: BACKUP_FORMAT, formatVersion: BACKUP_FORMAT_VERSION, exportedAt: lastBackup.value });
  expect(Object.keys(backup.tables).sort()).toEqual(Object.keys(original).sort());
  expect(backup.tables).toEqual(original);
  // The badge and the reminder line go.
  await expect.poll(() => badge(serviceWorker)).toBe('');
  await expect(page.locator('#backup-reminder')).toBeHidden();
  await expect(page.locator('#backup-last')).toHaveText(/^Ultimo backup: \d{1,2}\/\d{1,2}\/\d{4} alle \d{2}:\d{2}\.$/);

  // Everything goes, settings and rules included.
  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());
  const empty = await dumpDatabase(page);
  for (const [name, rows] of Object.entries(empty)) expect(rows, name).toEqual([]);

  const others = Object.values(counts(original)).reduce((sum, n) => sum + n, 0) - 6;
  await importBackup(page, path, `Importazione completata: 6 sessioni nuove e ${others} altri dati nuovi.`);
  await serviceWorker.evaluate(() => self.diarioDebug.backupSettled());
  const restored = await dumpDatabase(page);
  for (const name of Object.keys(original)) expect(restored[name], name).toEqual(original[name]);

  // The same file again: no row count changes, no row changes.
  await importBackup(page, path, 'Nessun dato nuovo: il contenuto del backup era già tutto presente.');
  await serviceWorker.evaluate(() => self.diarioDebug.backupSettled());
  const again = await dumpDatabase(page);
  expect(counts(again)).toEqual(counts(original));
  expect(again).toEqual(original);
  expect(errors).toEqual([]);
});

test('importing merges by id: stored rows stay, missing ones are added, the pause is not imported', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await awayFromMidnight();
  const { page, errors } = await openSettings(context, extensionId);
  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());
  const day2 = localDay(dayAt(-2));
  const kept = session('kept', dayAt(-2, 9), 30, { title: 'Titolo registrato' });
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), [kept]);

  // A file with the same id under another title, a new session on the same day, a new one
  // on a blacklisted domain, a pause and an unknown table.
  await page.evaluate(
    (settings) => chrome.storage.local.set({ privacySettings: settings }),
    { blacklist: ['segreto.test'], domainOnly: [], trackFile: false, minSessionSec: 3 },
  );
  const added = session('added', dayAt(-2, 14), 15);
  const secret = session('secret', dayAt(-2, 16), 15, { url: 'https://segreto.test/x', domain: 'segreto.test' });
  const file = test.info().outputPath('merge.json');
  await writeFile(
    file,
    JSON.stringify({
      format: BACKUP_FORMAT,
      formatVersion: BACKUP_FORMAT_VERSION,
      exportedAt: Date.now(),
      tables: {
        sessions: [{ ...kept, title: 'Titolo del file' }, added, secret],
        meta: [
          { key: 'paused', value: { until: null } },
          { key: 'retentionMonths', value: 6 },
        ],
        unknown: [{ id: 1 }],
      },
    }),
  );
  await importBackup(page, file, 'Importazione completata: 1 sessione nuova e 1 altro dato nuovo; 1 dato era già presente.');
  await serviceWorker.evaluate(() => self.diarioDebug.backupSettled());
  const after = await dumpDatabase(page);
  expect(after.sessions.map((row) => [row.id, row.title]).sort()).toEqual([
    ['added', 'Pagina added'],
    ['kept', 'Titolo registrato'],
  ]);
  // The day's summary counts both sessions.
  const stored = after.sessions.filter((row) => row.day === day2);
  expect(after.summaries.find((row) => row.day === day2)).toEqual(computeDaySummary(day2, stored));
  expect(after.summaries.find((row) => row.day === day2).totalSec).toBe(45 * 60);
  expect(after.meta.find((row) => row.key === 'paused')).toBeUndefined();
  expect(after.meta.find((row) => row.key === 'retentionMonths')).toEqual({ key: 'retentionMonths', value: 6 });
  expect(await badge(serviceWorker)).not.toBe('II');

  // Not a backup: nothing changes.
  const other = test.info().outputPath('other.json');
  await writeFile(other, JSON.stringify({ sessions: [] }));
  await importBackup(page, other, 'Il file scelto non è un backup di Diario Attività.');
  expect(await dumpDatabase(page)).toEqual(after);
  expect(errors).toEqual([]);
});

test('a backup older than 7 days shows "!" and the reminder line; a pause shows "II" instead', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await awayFromMidnight();
  const { page, errors } = await openSettings(context, extensionId);
  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());
  await serviceWorker.evaluate(() => self.diarioDebug.flush());
  await expect.poll(() => badge(serviceWorker)).toBe('');

  // A backup 6 days ago: no reminder yet.
  await putRows(page, { meta: [{ key: 'lastBackupAt', value: Date.now() - 6 * DAY_MS }] });
  await serviceWorker.evaluate(() => self.diarioDebug.flush());
  await page.reload();
  await expect(page.locator('#backup-last')).toHaveText(/^Ultimo backup: /);
  await expect(page.locator('#backup-reminder')).toBeHidden();
  expect(await badge(serviceWorker)).toBe('');

  // 8 days ago: the badge and, on every view, the line.
  await putRows(page, { meta: [{ key: 'lastBackupAt', value: Date.now() - 8 * DAY_MS }] });
  await serviceWorker.evaluate(() => self.diarioDebug.flush());
  await expect.poll(() => badge(serviceWorker)).toBe('!');
  await page.goto(page.url().replace('#impostazioni', '#oggi'));
  await expect(page.locator('#backup-reminder')).toBeVisible();
  await expect(page.locator('#backup-reminder-text')).toHaveText("L'ultimo backup dei dati è di 8 giorni fa.");
  await page.locator('#backup-reminder-link').click();
  await expect(page.locator('#view-impostazioni')).toBeVisible();

  // The pause takes precedence; when it ends the reminder is back.
  await expect(page.locator('#pause-duration option')).toHaveCount(6);
  await page.locator('#pause-duration').selectOption('manual');
  await page.locator('#pause-start').click();
  await expect.poll(() => badge(serviceWorker)).toBe('II');
  await page.locator('#pause-resume-settings').click();
  await expect.poll(() => badge(serviceWorker)).toBe('!');
  expect(errors).toEqual([]);
});
