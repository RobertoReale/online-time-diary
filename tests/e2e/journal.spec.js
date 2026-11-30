// The daily journal (spec B6, "Quando" and "Esportazione"; B5, row "Diario"): the start-up
// catch-up builds the missing past days, the "Diario" view shows them, today's is built on
// request, "Copia per LLM" copies the period with its two lines of context, "Esporta"
// saves the `.md` and `.json` files, and "Esplora" exports its results as text for an LLM.

import { readFile } from 'node:fs/promises';
import { test, expect } from './harness.js';
import { localDay } from '../../shared/utils.js';
import { LLM_CONTEXT_LINES, dayWithWeekday } from '../../background/journal.js';

/** The local day `offset` days from today, and an instant on it. */
function dayAt(offset, hours = 0, minutes = 0) {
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
    url: `https://${fields.domain ?? 'example.test'}/`,
    domain: 'example.test',
    title: '',
    mode: 'foreground',
    timePrecision: 'exact',
    estimated: false,
    category: 'studio',
    categorySource: 'rule',
    yt: null,
    search: null,
    updatedAt: start + minutes * 60_000,
    ...fields,
  };
}

/** Two past days with data (two and one day ago) and a session today. */
function seededSessions() {
  return [
    session('s-3', dayAt(-2, 9, 0), 40, { domain: 'docs.python.org', url: 'https://docs.python.org/3/' }),
    session('s-2', dayAt(-1, 10, 0), 25, { domain: 'github.com', url: 'https://github.com/', category: 'lavoro' }),
    session('s-1', dayAt(-1, 21, 0), 12, {
      source: 'youtube',
      domain: 'youtube.com',
      url: 'https://www.youtube.com/watch?v=pasta000001',
      title: 'Pasta fatta in casa',
      category: 'intrattenimento',
      yt: { videoId: 'pasta000001', channel: 'Cucina Test', isShort: false, videoDurationSec: 900, watchedSec: 720 },
    }),
    session('s-0', dayAt(0, 0, 1), 3, { domain: 'oggi.test', url: 'https://oggi.test/' }),
  ];
}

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

test('the start-up catch-up builds both past days, and the .md export holds both journals', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  const before = localDay(dayAt(-2));
  const yesterday = localDay(dayAt(-1));
  const today = localDay(dayAt(0));

  // The 00:05 alarm is set (spec B6, "Quando").
  await expect
    .poll(() => serviceWorker.evaluate(() => chrome.alarms.get('journal-daily').then((alarm) => alarm?.scheduledTime ?? null)))
    .toBe(dayAt(1, 0, 5));

  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), seededSessions());
  expect(await serviceWorker.evaluate(() => self.diarioDebug.allJournals())).toEqual([]);
  // An empty summary without sessions, as "Settimana / Mese" stores for a day without data:
  // that day has nothing to tell and gets no journal.
  await serviceWorker.evaluate(
    (day) =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('diario-attivita');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const idb = request.result;
          const tx = idb.transaction(['summaries'], 'readwrite');
          tx.objectStore('summaries').put({ day, totalSec: 0, byDevice: {}, byCategory: {} });
          tx.oncomplete = () => {
            idb.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    localDay(dayAt(-4)),
  );

  // The catch-up builds the two past days, never today.
  expect(await serviceWorker.evaluate(() => self.diarioDebug.journalCatchUp())).toEqual([before, yesterday]);
  const journals = await serviceWorker.evaluate(() => self.diarioDebug.allJournals());
  expect(journals.map((journal) => journal.day)).toEqual([before, yesterday]);
  expect(journals[0].text.startsWith(`# Diario ${dayWithWeekday(before)}\n`)).toBe(true);
  expect(journals[1].text.startsWith(`# Diario ${dayWithWeekday(yesterday)}\n`)).toBe(true);
  expect(journals[1].text).toContain('· YouTube · "Pasta fatta in casa" — Cucina Test · guardati 12 su 15 min');
  // A second catch-up finds nothing missing.
  expect(await serviceWorker.evaluate(() => self.diarioDebug.journalCatchUp())).toEqual([]);

  // The view opens on yesterday, the last whole day.
  const { page, errors } = await openDashboard(context, extensionId, 'diario');
  await expect(page.locator('main > .view:visible h2')).toHaveText('Diario');
  await expect(page.locator('#journal-day')).toHaveValue(yesterday);
  await expect(page.locator('#journal-text')).toHaveText(journals[1].text);
  await expect(page.locator('#journal-built')).toHaveText(/^Generato alle \d{2}:\d{2}$|^Generato il \d{4}-\d{2}-\d{2} alle \d{2}:\d{2}$/);
  await expect(page.locator('#journal-from')).toHaveValue(yesterday);
  await expect(page.locator('#journal-to')).toHaveValue(yesterday);

  // The day before, with the picker's button.
  await page.click('#journal-prev');
  await expect(page.locator('#journal-day')).toHaveValue(before);
  await expect(page.locator('#journal-text')).toHaveText(journals[0].text);

  // The .md export of both days: the stored journals one after the other.
  await page.fill('#journal-from', before);
  await page.fill('#journal-to', yesterday);
  await page.selectOption('#journal-format', 'md');
  const [mdDownload] = await Promise.all([page.waitForEvent('download'), page.click('#journal-export')]);
  expect(mdDownload.suggestedFilename()).toBe(`diario-${before}_${yesterday}.md`);
  const md = await readFile(await mdDownload.path(), 'utf8');
  expect(md).toContain(`# Diario ${dayWithWeekday(before)}\n`);
  expect(md).toContain(`# Diario ${dayWithWeekday(yesterday)}\n`);
  expect(md).toBe(`${journals[0].text}\n${journals[1].text}`);
  await expect(page.locator('#journal-status')).toHaveText('Esportati 2 diari');

  // The .json export: the raw sessions and summaries of the same days.
  await page.selectOption('#journal-format', 'json');
  const [jsonDownload] = await Promise.all([page.waitForEvent('download'), page.click('#journal-export')]);
  expect(jsonDownload.suggestedFilename()).toBe(`diario-${before}_${yesterday}.json`);
  const exported = JSON.parse(await readFile(await jsonDownload.path(), 'utf8'));
  expect(exported.from).toBe(before);
  expect(exported.to).toBe(yesterday);
  expect(exported.sessions.map((s) => s.id)).toEqual(['s-3', 's-2', 's-1']);
  expect(exported.summaries.map((s) => s.day)).toEqual([before, yesterday]);

  // "Copia per LLM": the two lines of context, then the journals of the period.
  await page.evaluate(() => {
    window.copiedText = null;
    navigator.clipboard.writeText = async (text) => {
      window.copiedText = text;
    };
  });
  await page.click('#journal-copy');
  await expect(page.locator('#journal-status')).toHaveText('Copiati negli appunti 2 diari');
  const copied = await page.evaluate(() => window.copiedText);
  expect(copied).toBe(`${LLM_CONTEXT_LINES[0]}\n${LLM_CONTEXT_LINES[1]}\n\n${journals[0].text}\n${journals[1].text}`);

  // Nothing above built today's journal.
  const days = (await serviceWorker.evaluate(() => self.diarioDebug.allJournals())).map((journal) => journal.day);
  expect(days).not.toContain(today);
  expect(errors).toEqual([]);
});

test("today's journal is built on request, and a past day missing its journal gets it when shown", async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  const yesterday = localDay(dayAt(-1));
  const today = localDay(dayAt(0));
  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), seededSessions());

  // No catch-up has run: yesterday's journal is built when the view shows it.
  const { page, errors } = await openDashboard(context, extensionId, 'diario');
  await expect(page.locator('#journal-text')).toContainText(`# Diario ${dayWithWeekday(yesterday)}`);
  await expect
    .poll(async () => (await serviceWorker.evaluate(() => self.diarioDebug.allJournals())).map((journal) => journal.day))
    .toEqual([yesterday]);

  // Today: nothing yet, and a button to build it.
  await page.click('#journal-next');
  await expect(page.locator('#journal-day')).toHaveValue(today);
  await expect(page.locator('#journal-next')).toBeDisabled();
  await expect(page.locator('#journal-text')).toBeHidden();
  await expect(page.locator('#journal-empty')).toBeHidden();
  await expect(page.locator('#journal-build')).toHaveText('Genera il diario di oggi');
  await page.click('#journal-build');
  await expect(page.locator('#journal-text')).toContainText(`# Diario ${dayWithWeekday(today)}`);
  await expect(page.locator('#journal-text')).toContainText('oggi.test (3 min)');
  await expect(page.locator('#journal-built')).toHaveText(/^Provvisorio: generato alle \d{2}:\d{2}, a giornata non finita$/);
  await expect(page.locator('#journal-build')).toHaveText('Rigenera il diario di oggi');

  // Today's partial journal is not complete: the catch-up still leaves today to requests,
  // and a day without data shows the empty note.
  expect(await serviceWorker.evaluate(() => self.diarioDebug.journalCatchUp())).toEqual([localDay(dayAt(-2))]);
  await page.fill('#journal-day', localDay(dayAt(-5)));
  await page.locator('#journal-day').dispatchEvent('change');
  await expect(page.locator('#journal-empty')).toBeVisible();
  await expect(page.locator('#journal-text')).toBeHidden();
  await expect(page.locator('#journal-build')).toBeHidden();
  expect(errors).toEqual([]);
});

test('Esplora exports its results as text for an LLM', async ({ context, serviceWorker, extensionId }) => {
  const yesterday = localDay(dayAt(-1));
  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), seededSessions());

  const { page, errors } = await openDashboard(context, extensionId, 'esplora?q=github');
  await expect(page.locator('#explore-count')).toHaveText('1');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#explore-export-llm')]);
  expect(download.suggestedFilename()).toMatch(/^diario-esplora-\d{4}-\d{2}-\d{2}-\d{4}\.txt$/);
  const text = await readFile(await download.path(), 'utf8');
  expect(text).toBe(
    [
      ...LLM_CONTEXT_LINES,
      '',
      '# Risultati di una ricerca in Esplora',
      'Filtri: tutte le date · testo "github"',
      'Trovati: 1 elemento, 25 min in totale',
      '',
      `## ${dayWithWeekday(yesterday)}`,
      '- 10:00–10:25 · PC · lavoro · github.com (25 min)',
      '',
    ].join('\n'),
  );
  await expect(page.locator('#explore-status')).toHaveText('Esportate 1 sessioni in testo per LLM');
  expect(errors).toEqual([]);
});
