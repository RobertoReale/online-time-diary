// "Importa dati passati" in "Impostazioni" and the unknown device in the views (PLAN.md
// task M9.4): the synthetic Takeout fixtures chosen with "Scegli i file", read and
// recognised in the page, imported by the real service worker; the counts shown are
// checked against planTakeoutImport run here on the same data.

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { test, expect, FIXTURES_DIR } from './harness.js';
import { readTakeoutFile } from '../../shared/takeout.js';
import { existingLookup, planTakeoutImport } from '../../background/takeout-import.js';

const TAKEOUT_DIR = join(FIXTURES_DIR, 'takeout');
const FILES = readdirSync(TAKEOUT_DIR)
  .filter((name) => name.endsWith('.json'))
  .sort();
const HTML_FILE = {
  name: 'cronologia-visualizzazioni.html',
  mimeType: 'text/html',
  buffer: Buffer.from('<!DOCTYPE html><html><body><div>Hai guardato un video inventato</div></body></html>'),
};

const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];

function localDayOf(ms) {
  const date = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The events of the fixture files, in the order the page reads them. */
function fixtureEvents() {
  return FILES.flatMap((name) => readTakeoutFile(readFileSync(join(TAKEOUT_DIR, name), 'utf8')).events);
}

/** The stored sessions the service worker gives the plan (takeoutExistingSessions). */
function existingFor(events, sessions, trackingStartedAt) {
  const { ids, videoIds, searchFrom, searchTo } = existingLookup(events, { trackingStartedAt });
  const idSet = new Set(ids);
  const videoSet = new Set(videoIds);
  return sessions.filter(
    (s) =>
      idSet.has(s.id) ||
      videoSet.has(s.yt?.videoId) ||
      (s.search != null && Number.isFinite(searchFrom) && s.start >= searchFrom && s.start <= searchTo),
  );
}

test('Takeout files chosen in Impostazioni are recognised, imported once, and their month opens', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#impostazioni`);
  const readMeta = () =>
    page.evaluate(async () => {
      const { db, getMeta } = await import(new URL('/background/db.js', location.href).href);
      return {
        rules: await db.rules.count(),
        trackingStartedAt: await getMeta('trackingStartedAt'),
        backfill: await getMeta('backfill'),
      };
    });
  // The install loaded the default rules and ran the backfill on an empty history.
  await expect.poll(async () => (await readMeta()).rules).toBeGreaterThan(0);
  await expect.poll(async () => (await readMeta()).backfill?.state).toBe('done');
  const { trackingStartedAt, backfill } = await readMeta();

  // The M9.1 state, and "Importa di nuovo" runs the backfill again.
  const backfillState = page.locator('#backfill-state');
  await expect(backfillState).toContainText("Nessuna visita prima dell'inizio della registrazione.");
  await expect(backfillState).toContainText('0 visite lette.');
  await page.getByRole('button', { name: 'Importa di nuovo' }).click();
  await expect(page.locator('#backfill-status')).toHaveText('Fatto: 0 visite nuove.');

  // A phone video the YouTube history page dated by day only: the Takeout watch history
  // has it with its exact time, so the import updates it.
  const events = fixtureEvents();
  const watched = events.find((event) => event.kind === 'yt-watch' && !event.music);
  const day = localDayOf(watched.time);
  const [y, m, d] = day.split('-').map(Number);
  const noon = new Date(y, m - 1, d, 12, 0).getTime();
  const account = {
    id: `yt-${watched.videoId}-${day}`,
    start: noon,
    end: noon + 10 * 60 * 1000,
    durationSec: 600,
    day,
    device: 'phone',
    source: 'yt_account',
    url: `https://www.youtube.com/watch?v=${watched.videoId}`,
    domain: 'youtube.com',
    title: 'Video inventato del telefono',
    mode: 'foreground',
    timePrecision: 'day',
    estimated: true,
    category: 'intrattenimento',
    categorySource: 'rule',
    yt: { videoId: watched.videoId, channel: null, channelUrl: null, isShort: false, videoDurationSec: 600, watchedSec: null, maxPositionSec: null },
    search: null,
    updatedAt: noon,
  };
  await serviceWorker.evaluate((session) => self.diarioDebug.seed([session]), account);

  // What the import must give, planned here on the same data.
  const stored = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
  const plan = planTakeoutImport(events, existingFor(events, stored, trackingStartedAt), {
    trackingStartedAt,
    backfillOldest: Number.isFinite(backfill?.oldest) ? backfill.oldest : null,
    now: Date.now(),
  });
  const skippedPlanned = Object.values(plan.skipped).reduce((sum, n) => sum + n, 0);
  expect(plan.add.length).toBeGreaterThan(0);
  expect(plan.update).toHaveLength(1);

  const chooseFiles = () =>
    page.getByLabel('Scegli i file').setInputFiles([
      // As buffers, like the HTML file: Playwright does not mix paths and buffers.
      ...FILES.map((name) => ({ name, mimeType: 'application/json', buffer: readFileSync(join(TAKEOUT_DIR, name)) })),
      HTML_FILE,
    ]);
  await chooseFiles();

  // One row per file: kind, number of events and dates; the HTML export gets its message.
  const rows = page.locator('#takeout-table tbody tr');
  await expect(rows).toHaveCount(FILES.length + 1);
  for (const [i, name] of FILES.entries()) {
    const { kind, events: own } = readTakeoutFile(readFileSync(join(TAKEOUT_DIR, name), 'utf8'));
    await expect(rows.nth(i)).toHaveAttribute('data-kind', kind);
    await expect(rows.nth(i).locator('td.name')).toHaveText(name);
    await expect(rows.nth(i).locator('td.number')).toHaveText(String(own.length));
    await expect(rows.nth(i).locator('td.range')).not.toHaveText('');
  }
  const htmlRow = rows.nth(FILES.length);
  await expect(htmlRow).toHaveAttribute('data-kind', 'html');
  await expect(htmlRow.locator('td.kind')).toContainText(
    "File in formato HTML: rifai l'esportazione scegliendo il formato JSON",
  );
  await expect(htmlRow.locator('td.number')).toHaveText('–');

  // The import: the progress bar, then the counts the plan gives.
  await page.getByRole('button', { name: 'Importa', exact: true }).click();
  const result = page.locator('#takeout-result');
  await expect(result).toHaveAttribute('data-added', String(plan.add.length), { timeout: 30_000 });
  await expect(result).toHaveAttribute('data-updated', String(plan.update.length));
  await expect(result).toHaveAttribute('data-skipped', String(skippedPlanned));
  await expect(result).toContainText(
    `Aggiunte: ${plan.add.length} · aggiornate: ${plan.update.length} · saltate: ${skippedPlanned}`,
  );
  await expect(result).toContainText('Periodo coperto: dal ');
  await expect(page.locator('#takeout-progress')).toHaveAttribute('data-state', 'done');
  await expect(page.locator('#takeout-progress-bar')).toHaveAttribute('value', '1');

  const afterFirst = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
  expect(afterFirst).toHaveLength(stored.length + plan.add.length);
  expect(afterFirst.find((session) => session.id === account.id).timePrecision).toBe('exact');

  // The same files again: nothing added, nothing changed.
  await chooseFiles();
  await expect(rows).toHaveCount(FILES.length + 1);
  await page.getByRole('button', { name: 'Importa', exact: true }).click();
  await expect(result).toHaveAttribute('data-added', '0', { timeout: 30_000 });
  await expect(result).toHaveAttribute('data-updated', '0');
  const afterSecond = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
  expect(afterSecond).toHaveLength(afterFirst.length);
  expect(afterSecond).toEqual(afterFirst);

  // "Settimana / Mese": the picker reaches the fixtures' month, and the Chrome history's.
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#settimana`);
  const picker = page.locator('#period-month');
  const month = day.slice(0, 7);
  const pageMonth = localDayOf(events.find((event) => event.kind === 'page').time).slice(0, 7);
  await expect(picker.locator(`option[value="${month}"]`)).toHaveCount(1);
  await expect(picker.locator(`option[value="${pageMonth}"]`)).toHaveCount(1);
  await picker.selectOption(month);
  await expect(page).toHaveURL(new RegExp(`#settimana\\?mese=${month}$`));
  await expect(picker).toHaveValue(month);
  const [year, monthNumber] = month.split('-').map(Number);
  await expect(page.locator('#period-label')).toHaveText(`${MONTHS[monthNumber - 1]} ${year}`);
  await expect.poll(async () => Number(await page.locator('#period-stat-total').getAttribute('data-sec'))).toBeGreaterThan(0);
  // Past data of an unknown device is named as such.
  await expect(page.locator('#period-stat-devices-label')).toHaveText('PC / telefono / sconosciuto');
  expect(Number(await page.locator('#period-stat-devices').getAttribute('data-unknown-sec'))).toBeGreaterThan(0);
});

test('a day with a session of an unknown device gets the lane "Sconosciuto" in Oggi', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#oggi`);
  const unknownLane = page.locator('.lane-track[data-lane="unknown"]');
  const unknownLabel = page.locator('#lane-label-unknown');
  const ytColumn = page.locator('#yt-numbers th[data-device="unknown"]');
  await expect(page.locator('#today-status')).toContainText('Aggiornato');
  await expect(unknownLane).toBeHidden();
  await expect(unknownLabel).toBeHidden();
  await expect(ytColumn).toBeHidden();

  // A video of an unknown device earlier today (well inside the day, whatever the hour).
  const now = Date.now();
  const start = Math.max(new Date(new Date(now).setHours(0, 0, 0, 0)).getTime() + 60 * 1000, now - 2 * 60 * 60 * 1000);
  const end = Math.min(start + 10 * 60 * 1000, now);
  await serviceWorker.evaluate(
    (session) => self.diarioDebug.seed([session]),
    {
      id: 'takeout-0000000000000001',
      start,
      end,
      durationSec: Math.round((end - start) / 1000),
      day: localDayOf(start),
      device: 'unknown',
      source: 'takeout',
      url: 'https://www.youtube.com/watch?v=vidUnknown',
      domain: 'youtube.com',
      title: 'Video inventato da Takeout',
      mode: 'foreground',
      timePrecision: 'exact',
      estimated: true,
      category: 'intrattenimento',
      categorySource: 'rule',
      yt: { videoId: 'vidUnknown', channel: 'Canale inventato', channelUrl: null, isShort: false, videoDurationSec: null, watchedSec: Math.round((end - start) / 1000), maxPositionSec: null },
      search: null,
      updatedAt: end,
    },
  );
  await page.reload();
  await expect(unknownLabel).toBeVisible();
  await expect(unknownLabel).toHaveText('Sconosciuto');
  await expect(unknownLane.locator('.block[data-id="takeout-0000000000000001"]')).toHaveCount(1);
  await expect(ytColumn).toBeVisible();
  await expect(page.locator('#yt-numbers thead th')).toHaveText(['Valore', 'PC', 'Telefono', 'Sconosciuto', 'Totale']);
  await expect(page.locator('#yt-numbers tr[data-metric="videos"] td[data-device="unknown"]')).toHaveText('1');
  await expect(page.locator('#stat-devices-label')).toHaveText('PC / telefono / sconosciuto');
  await expect(page.locator('#session-list')).toContainText('Sconosciuto');
});
