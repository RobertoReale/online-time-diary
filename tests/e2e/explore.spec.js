// "Esplora" view (spec B5, "Vista Esplora"): a search opened from the address, the totals
// on top, filters and grouping kept in the URL hash, the CSV and JSON exports of the
// results, "cambia categoria a tutti", and a click that opens the page.

import { readFile } from 'node:fs/promises';
import { test, expect, routeFixtures } from './harness.js';
import { localDay } from '../../shared/utils.js';

/**
 * Sessions over the last ten days. The word "lasagne" is in three titles (one of them a
 * video, one yesterday, one eight days ago); the other sessions must not match it. Ids
 * sort opposite to the start times, so a missing sort cannot hide behind Dexie's id order.
 */
function seededSessions() {
  const now = new Date();
  const at = (dayOffset, hours, minutes) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset, hours, minutes).getTime();
  const session = (id, start, minutes, fields = {}) => ({
    id,
    start,
    end: start + minutes * 60_000,
    durationSec: minutes * 60,
    day: localDay(start),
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
    updatedAt: start + minutes * 60_000,
    ...fields,
  });
  return [
    session('z-recipe-old', at(-8, 12, 0), 10, {
      url: 'https://ricette.test/lasagne-classiche',
      domain: 'ricette.test',
      title: 'Lasagne classiche alla bolognese',
    }),
    session('y-recipe-yesterday', at(-1, 19, 30), 6, {
      url: 'https://ricette.test/lasagne-verdi',
      domain: 'ricette.test',
      title: 'Lasagne verdi',
      device: 'phone',
      source: 'history_sync',
    }),
    session('x-video-yesterday', at(-1, 21, 0), 15, {
      source: 'youtube',
      url: 'https://www.youtube.com/watch?v=lasagna01',
      domain: 'youtube.com',
      title: 'Come fare le LASAGNE in casa',
      category: 'intrattenimento',
      categorySource: 'rule',
      yt: {
        videoId: 'lasagna01',
        channel: 'Cucina Facile',
        channelUrl: '/@cucinafacile',
        isShort: false,
        videoDurationSec: 900,
        watchedSec: 900,
        maxPositionSec: 900,
      },
    }),
    session('w-other-yesterday', at(-1, 9, 0), 20, {
      url: 'https://site-a.test/',
      domain: 'site-a.test',
      title: 'Documentazione',
    }),
    session('v-other-today', at(0, 0, 10), 5, {
      url: 'https://news.test/oggi',
      domain: 'news.test',
      title: 'Notizie del giorno',
    }),
    session('u-search', at(-2, 8, 0), 1, {
      url: 'https://www.google.com/search?q=pizza',
      domain: 'google.com',
      title: 'pizza - Cerca con Google',
      search: { engine: 'google', query: 'pizza' },
    }),
  ];
}

const LASAGNE_IDS = ['x-video-yesterday', 'y-recipe-yesterday', 'z-recipe-old'];

async function openDashboard(context, extensionId, hash) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#${hash}`);
  return { page, errors };
}

/** Splits a CSV with no line breaks inside fields into its lines (the BOM removed). */
function csvLines(text) {
  return (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).split('\r\n').filter((line) => line !== '');
}

test('a search opened from the address shows its results and totals, and the CSV holds exactly them', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), seededSessions());

  const { page, errors } = await openDashboard(context, extensionId, 'esplora?q=lasagne');
  await expect(page.locator('main > .view:visible h2')).toHaveText('Esplora');
  await expect(page.locator('#explore-q')).toHaveValue('lasagne');

  // Three results, newest first; 10 + 6 + 15 minutes on top.
  await expect(page.locator('#explore-count')).toHaveText('3');
  await expect(page.locator('#explore-total')).toHaveAttribute('data-total-sec', String(31 * 60));
  const rows = page.locator('#explore-results tr.explore-row');
  await expect(rows).toHaveCount(3);
  expect(await rows.evaluateAll((trs) => trs.map((tr) => tr.dataset.id))).toEqual(LASAGNE_IDS);

  // The CSV: one header row plus one row per result, in the same order.
  const [csvDownload] = await Promise.all([page.waitForEvent('download'), page.click('#explore-export-csv')]);
  expect(csvDownload.suggestedFilename()).toMatch(/^diario-esplora-\d{4}-\d{2}-\d{2}-\d{4}\.csv$/);
  const csv = await readFile(await csvDownload.path(), 'utf8');
  expect(csv.charCodeAt(0)).toBe(0xfeff);
  const lines = csvLines(csv);
  expect(lines).toHaveLength(1 + 3);
  const header = lines[0].split(',');
  expect(header[0]).toBe('giorno');
  const idColumn = header.indexOf('id');
  expect(lines.slice(1).map((line) => line.split(',')[idColumn])).toEqual(LASAGNE_IDS);

  // The JSON: the same sessions, the filters and the totals.
  const [jsonDownload] = await Promise.all([page.waitForEvent('download'), page.click('#explore-export-json')]);
  const exported = JSON.parse(await readFile(await jsonDownload.path(), 'utf8'));
  expect(exported.filters.text).toBe('lasagne');
  expect(exported.totals).toEqual({ totalSec: 31 * 60, count: 3 });
  expect(exported.sessions.map((s) => s.id)).toEqual(LASAGNE_IDS);

  expect(errors).toEqual([]);
});

test('filters, period, grouping and sort are kept in the URL hash and narrow the results', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), seededSessions());

  const { page, errors } = await openDashboard(context, extensionId, 'esplora');
  const count = page.locator('#explore-count');
  await expect(count).toHaveText('6');

  // Typing in the search box searches and writes the hash.
  await page.fill('#explore-q', 'lasagne');
  await expect(count).toHaveText('3');
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#esplora?q=lasagne');

  // The video found yesterday.
  await page.selectOption('#explore-period', 'ieri');
  await expect(count).toHaveText('2');
  await page.selectOption('#explore-type', 'video');
  await expect(count).toHaveText('1');
  await expect(page.locator('#explore-results tr.explore-row')).toHaveAttribute('data-id', 'x-video-yesterday');
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#esplora?q=lasagne&periodo=ieri&tipo=video');

  // A site from a week ago.
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#esplora?sito=ricette.test`);
  await expect(count).toHaveText('2');
  await page.selectOption('#explore-period', '7giorni');
  await expect(count).toHaveText('1');
  await page.selectOption('#explore-period', '30giorni');
  await expect(count).toHaveText('2');

  // Grouping by site: one group per site, each with its total and count; the sort applies
  // to the groups (by date: the latest session of each, newest first).
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#esplora?raggruppa=sito`);
  await expect(page.locator('#explore-group')).toHaveValue('sito');
  const groups = page.locator('#explore-results details.explore-group');
  await expect(groups.locator('.explore-group-name')).toHaveText([
    'news.test',
    'youtube.com',
    'ricette.test',
    'site-a.test',
    'google.com',
  ]);
  await page.selectOption('#explore-sort', 'durata');
  await expect(groups.locator('.explore-group-name')).toHaveText([
    'site-a.test',
    'ricette.test',
    'youtube.com',
    'news.test',
    'google.com',
  ]);
  const recipes = groups.nth(1);
  await expect(recipes.locator('.explore-group-count')).toHaveText('2 sessioni');
  await expect(recipes.locator('.explore-group-total')).toHaveText('16 min');
  await recipes.locator('summary').click();
  await expect(recipes.locator('tr.explore-row')).toHaveCount(2);

  // Sorting by duration, shortest first, in the plain list.
  await page.selectOption('#explore-group', 'nessuno');
  await page.selectOption('#explore-sort', 'durata');
  await page.selectOption('#explore-dir', 'asc');
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#esplora?ordina=durata&verso=asc');
  await expect
    .poll(() => page.locator('#explore-results tr.explore-row').evaluateAll((trs) => trs.map((tr) => tr.dataset.id)))
    .toEqual(['u-search', 'v-other-today', 'y-recipe-yesterday', 'z-recipe-old', 'x-video-yesterday', 'w-other-yesterday']);

  // "Azzera filtri" keeps the order but drops the filters.
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#esplora?q=pizza&ordina=durata&verso=asc`);
  await expect(count).toHaveText('1');
  await page.click('#explore-reset');
  await expect(count).toHaveText('6');
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#esplora?ordina=durata&verso=asc');

  expect(errors).toEqual([]);
});

test('"cambia categoria a tutti" creates URL overrides that reclassify exactly the results', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), seededSessions());

  const { page, errors } = await openDashboard(context, extensionId, 'esplora?q=lasagne');
  await expect(page.locator('#explore-count')).toHaveText('3');
  await page.selectOption('#explore-new-category', 'studio');
  await page.click('#explore-recategorize');
  await expect(page.locator('#explore-confirm')).toBeVisible();
  await expect(page.locator('#explore-confirm-text')).toContainText('3 pagine');
  await page.click('#explore-confirm-yes');
  await expect(page.locator('#explore-confirm')).toBeHidden();

  const categories = async () => {
    const all = await serviceWorker.evaluate(() => self.diarioDebug.allSessions());
    return Object.fromEntries(all.map((s) => [s.id, `${s.category}:${s.categorySource}`]));
  };
  await expect
    .poll(categories)
    .toEqual({
      'z-recipe-old': 'studio:override',
      'y-recipe-yesterday': 'studio:override',
      'x-video-yesterday': 'studio:override',
      'w-other-yesterday': 'non classificato:default',
      'v-other-today': 'non classificato:default',
      'u-search': 'non classificato:default',
    });

  // The view shows the new categories, and filtering on it finds the three.
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#esplora?categoria=studio`);
  await expect(page.locator('#explore-count')).toHaveText('3');

  // The overrides are listed in "Categorie", one per page.
  await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#categorie`);
  await expect(page.locator('#overrides-list tr[data-key^="url:"]')).toHaveCount(3);

  expect(errors).toEqual([]);
});

test('a click on a result opens its page', async ({ context, serviceWorker, extensionId }) => {
  await routeFixtures(context, { 'https://site-a.test/': 'site-a.html' });
  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), seededSessions());

  const { page, errors } = await openDashboard(context, extensionId, 'esplora?q=documentazione');
  await expect(page.locator('#explore-count')).toHaveText('1');
  const [opened] = await Promise.all([
    context.waitForEvent('page'),
    page.locator('#explore-results tr.explore-row a').click(),
  ]);
  await opened.waitForLoadState();
  expect(opened.url()).toBe('https://site-a.test/');
  expect(errors).toEqual([]);
});
