// "Impostazioni" > "Pausa", "Conservazione" and "Cancellazione dei dati" (spec B7): a
// pause with a duration on the same `meta.paused` as the popup, retention of the raw
// sessions for N months (summaries and journals kept), and deletion of a day, a range or
// everything, each confirmed in a dialog first.

import { test, expect } from './harness.js';
import { computeDaySummary } from '../../background/summary.js';
import { RETENTION_ALARM, retentionCutoffDay } from '../../background/retention.js';
import { formatClock } from '../../dashboard/today-model.js';
import { localDay } from '../../shared/utils.js';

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
    category: 'studio',
    categorySource: 'rule',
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
  await expect(page.locator('#delete-title')).toHaveText('Cancellazione dei dati');
  // The controls are filled once the view opens.
  await expect(page.locator('#retention-months option')).toHaveCount(6);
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

const byKey = (key) => (a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0);
const ofDay = (rows, day) => rows.filter((row) => row.day === day);
const notOfDays = (rows, days) => rows.filter((row) => !days.includes(row.day));

/** Clicks `button`, checks the dialog asks `question`, and answers with `choice`. */
async function answerDialog(page, button, question, choice) {
  await page.locator(button).click();
  const dialog = page.locator('#confirm-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.locator('#confirm-dialog-text')).toHaveText(question);
  await page.locator(choice === 'yes' ? '#confirm-dialog-yes' : '#confirm-dialog-no').click();
  await expect(dialog).toBeHidden();
}

/** Four days with data (four to one days ago), the journals of all four, ytSeen and ytMeta rows. */
async function seedFourDays(serviceWorker, page) {
  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());
  const video = (id, start) =>
    session(id, start, 10, {
      source: 'youtube',
      domain: 'youtube.com',
      url: `https://www.youtube.com/watch?v=${id}`,
      title: `Video ${id}`,
      category: 'intrattenimento',
      yt: { videoId: id, channel: 'Canale Test', isShort: false, videoDurationSec: 900, watchedSec: 600 },
    });
  // Ids that sort opposite to their days, so that a deletion by id order shows (lesson L17).
  const sessions = [
    session('z-4a', dayAt(-4, 9), 30),
    session('y-4b', dayAt(-4, 15), 20, { category: 'lavoro' }),
    session('x-3a', dayAt(-3, 10), 45),
    video('vid0000003b', dayAt(-3, 21)),
    session('w-2a', dayAt(-2, 8), 25),
    session('v-2b', dayAt(-2, 18), 15, { category: 'lavoro' }),
    session('u-1a', dayAt(-1, 11), 40),
  ];
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), sessions);
  await serviceWorker.evaluate(() => self.diarioDebug.journalCatchUp());
  const day3 = localDay(dayAt(-3));
  await putRows(page, {
    ytSeen: [{ key: `vid0000003b|${day3}`, videoId: 'vid0000003b', day: day3 }],
    ytMeta: [{ videoId: 'vid0000003b', title: 'Video vid0000003b', channel: 'Canale Test', fetchedAt: dayAt(-3) }],
  });
  return sessions;
}

test('deleting one seeded day leaves the other days intact and recomputes its summary', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await awayFromMidnight();
  const { page, errors } = await openSettings(context, extensionId);
  await seedFourDays(serviceWorker, page);
  const before = await dumpDatabase(page);
  const day2 = localDay(dayAt(-2));
  expect(ofDay(before.sessions, day2)).toHaveLength(2);
  expect(before.journals.map((row) => row.day).sort()).toEqual([-4, -3, -2, -1].map((n) => localDay(dayAt(n))));

  await page.locator('#delete-day').fill(day2);
  const [year, month, date] = day2.split('-').map(Number);
  const question =
    `Cancellare le sessioni e i diari del ${date}/${month}/${year}? I riepiloghi di quei giorni verranno ricalcolati. ` +
    "L'operazione non si può annullare.";

  // "Annulla" deletes nothing.
  await answerDialog(page, '#delete-day-btn', question, 'no');
  await expect(page.locator('#delete-status')).toHaveText('Nessun dato cancellato.');
  expect(await dumpDatabase(page)).toEqual(before);

  // "Conferma" deletes that day only.
  await answerDialog(page, '#delete-day-btn', question, 'yes');
  await expect(page.locator('#delete-status')).toHaveText('Cancellate 2 sessioni.');
  const after = await dumpDatabase(page);

  expect(ofDay(after.sessions, day2)).toEqual([]);
  expect(after.sessions.sort(byKey('id'))).toEqual(notOfDays(before.sessions, [day2]).sort(byKey('id')));
  // Its summary is computed again from what is left (nothing); the others are untouched.
  expect(ofDay(after.summaries, day2)).toEqual([computeDaySummary(day2, [])]);
  expect(notOfDays(after.summaries, [day2])).toEqual(notOfDays(before.summaries, [day2]));
  expect(ofDay(before.summaries, day2)[0].totalSec).toBeGreaterThan(0);
  // Its journal goes; the other journals, ytSeen, ytMeta, rules and meta stay.
  expect(after.journals).toEqual(notOfDays(before.journals, [day2]));
  for (const table of ['ytSeen', 'ytMeta', 'rules', 'overrides']) expect(after[table], table).toEqual(before[table]);

  // A day with nothing in it says so.
  await page.locator('#delete-day').fill(localDay(dayAt(-30)));
  await page.locator('#delete-day-btn').click();
  await page.locator('#confirm-dialog-yes').click();
  await expect(page.locator('#delete-status')).toHaveText('Nessuna sessione in quei giorni.');
  expect((await dumpDatabase(page)).sessions).toHaveLength(after.sessions.length);
  expect(errors).toEqual([]);
});

test('a range deletes the days it spans, both ends included; "Cancella tutto" empties the recorded data only', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await awayFromMidnight();
  const { page, errors } = await openSettings(context, extensionId);
  await seedFourDays(serviceWorker, page);
  // The state of a phone sync and the retention setting stay: they are not recorded data.
  // So do the rules and the manual corrections (clearAll emptied the default rules).
  await putRows(page, {
    rules: [{ id: 1, type: 'domain', value: 'u-1a.test', category: 'studio', priority: 10 }],
    overrides: [{ key: 'domain:x-3a.test', category: 'lavoro' }],
    meta: [
      { key: 'lastHistorySync', value: 1234 },
      { key: 'retentionMonths', value: 12 },
    ],
  });
  const before = await dumpDatabase(page);
  const range = [-3, -2].map((n) => localDay(dayAt(n)));

  // Given in reverse order: the two ends are swapped.
  await page.locator('#delete-from').fill(range[1]);
  await page.locator('#delete-to').fill(range[0]);
  await page.locator('#delete-range-btn').click();
  await expect(page.locator('#confirm-dialog-text')).toContainText('Cancellare le sessioni e i diari dal ');
  await page.locator('#confirm-dialog-yes').click();
  await expect(page.locator('#delete-status')).toHaveText('Cancellate 4 sessioni.');
  const afterRange = await dumpDatabase(page);
  expect(afterRange.sessions.sort(byKey('id'))).toEqual(notOfDays(before.sessions, range).sort(byKey('id')));
  expect(afterRange.sessions.map((row) => row.day).sort()).toEqual([-4, -4, -1].map((n) => localDay(dayAt(n))));
  for (const day of range) expect(ofDay(afterRange.summaries, day)).toEqual([computeDaySummary(day, [])]);
  expect(notOfDays(afterRange.summaries, range)).toEqual(notOfDays(before.summaries, range));
  expect(afterRange.journals).toEqual(notOfDays(before.journals, range));

  // A range with an end missing is refused before anything is asked.
  await page.locator('#delete-to').fill('');
  await page.locator('#delete-range-btn').click();
  await expect(page.locator('#delete-status')).toHaveText("Scegli l'inizio e la fine dell'intervallo da cancellare.");
  await expect(page.locator('#confirm-dialog')).toBeHidden();

  // Everything: Esc in the dialog is a "no".
  await page.locator('#delete-all-btn').click();
  await expect(page.locator('#confirm-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#confirm-dialog')).toBeHidden();
  await expect(page.locator('#delete-status')).toHaveText('Nessun dato cancellato.');
  expect((await dumpDatabase(page)).sessions).toHaveLength(3);

  await answerDialog(
    page,
    '#delete-all-btn',
    'Cancellare tutti i dati registrati? Sessioni, riepiloghi, diari e titoli dei video verranno eliminati; ' +
      "regole, categorie e impostazioni restano. L'operazione non si può annullare.",
    'yes',
  );
  await expect(page.locator('#delete-status')).toHaveText('Tutti i dati registrati sono stati cancellati (3 sessioni).');
  const empty = await dumpDatabase(page);
  for (const table of ['sessions', 'summaries', 'journals', 'ytSeen', 'ytMeta']) expect(empty[table], table).toEqual([]);
  expect(empty.rules).toHaveLength(1);
  expect(empty.rules).toEqual(before.rules);
  expect(empty.overrides).toEqual(before.overrides);
  expect(empty.meta).toEqual(before.meta);
  expect(empty.meta.map((row) => row.key)).toContain('lastHistorySync');
  expect(errors).toEqual([]);
});

test('retention of 1 month removes the sessions older than 1 month and keeps their summaries', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await awayFromMidnight();
  // The daily alarm exists from start-up.
  await expect
    .poll(() => serviceWorker.evaluate((name) => chrome.alarms.get(name).then((alarm) => alarm?.periodInMinutes ?? null), RETENTION_ALARM))
    .toBe(24 * 60);

  const { page, errors } = await openSettings(context, extensionId);
  await serviceWorker.evaluate(() => self.diarioDebug.clearAll());
  // "Sempre" by default: nothing is removed.
  await expect(page.locator('#retention-months')).toHaveValue('sempre');
  await expect(page.locator('#retention-text')).toHaveText('Le sessioni vengono conservate per sempre.');

  const cutoff = retentionCutoffDay(1, Date.now());
  const [cy, cm, cd] = cutoff.split('-').map(Number);
  const cutoffAt = (offset, hours) => new Date(cy, cm - 1, cd + offset, hours, 0).getTime();
  const sessions = [
    session('a-old', cutoffAt(-40, 10), 30),
    session('b-old', cutoffAt(-1, 23), 20),
    session('c-kept', cutoffAt(0, 0), 25),
    session('d-kept', dayAt(-3, 9), 15),
  ];
  await serviceWorker.evaluate((records) => self.diarioDebug.seed(records), sessions);
  await serviceWorker.evaluate(() => self.diarioDebug.journalCatchUp());
  expect(await serviceWorker.evaluate(() => self.diarioDebug.applyRetention())).toEqual({ months: null, cutoff: null, removed: 0 });
  const before = await dumpDatabase(page);
  expect(before.sessions).toHaveLength(4);
  expect(before.summaries).toHaveLength(4);

  await page.locator('#retention-months').selectOption('1');
  // "Annulla" saves nothing.
  await page.locator('#retention-save').click();
  await expect(page.locator('#confirm-dialog-text')).toHaveText(
    `Le sessioni dei giorni prima del ${cd}/${cm}/${cy} verranno cancellate adesso, e da domani ogni giorno quelle ` +
      'più vecchie del periodo scelto. I riepiloghi e i diari restano. Continuare?',
  );
  await page.locator('#confirm-dialog-no').click();
  await expect(page.locator('#retention-status')).toHaveText('Nessuna modifica.');
  expect(await dumpDatabase(page)).toEqual(before);

  await page.locator('#retention-save').click();
  await page.locator('#confirm-dialog-yes').click();
  await expect(page.locator('#retention-status')).toHaveText('Impostazioni salvate. Cancellate 2 sessioni più vecchie.');
  await expect(page.locator('#retention-text')).toHaveText(
    `Vengono conservate le sessioni dal ${cd}/${cm}/${cy} in poi; i riepiloghi e i diari restano tutti.`,
  );

  const after = await dumpDatabase(page);
  expect(after.sessions.map((row) => row.id).sort()).toEqual(['c-kept', 'd-kept']);
  // The summaries (and journals) of the removed days stay exactly as they were.
  expect(after.summaries).toEqual(before.summaries);
  expect(after.journals).toEqual(before.journals);
  expect(after.meta.find((row) => row.key === 'retentionMonths')).toEqual({ key: 'retentionMonths', value: 1 });

  // The daily run finds nothing more to remove; the dashboard shows the stored choice.
  expect(await serviceWorker.evaluate(() => self.diarioDebug.applyRetention())).toEqual({ months: 1, cutoff, removed: 0 });
  await page.reload();
  await expect(page.locator('#retention-months')).toHaveValue('1');

  // Back to "Sempre": no question, nothing removed.
  await page.locator('#retention-months').selectOption('sempre');
  await page.locator('#retention-save').click();
  await expect(page.locator('#retention-status')).toHaveText('Impostazioni salvate.');
  await expect(page.locator('#confirm-dialog')).toBeHidden();
  expect(await serviceWorker.evaluate(() => self.diarioDebug.applyRetention())).toEqual({ months: null, cutoff: null, removed: 0 });
  expect(errors).toEqual([]);
});

test('"Pausa" sets meta.paused for the chosen duration, shows "II", and "Riprendi" ends it', async ({
  context,
  serviceWorker,
  extensionId,
}) => {
  await awayFromMidnight();
  const { page, errors } = await openSettings(context, extensionId);
  await expect(page.locator('#pause-state')).toHaveText('Tracciamento attivo');
  await expect(page.locator('#pause-resume-settings')).toBeDisabled();
  await expect(page.locator('#pause-duration option')).toHaveText([
    '30 minuti',
    '1 ora',
    '2 ore',
    '4 ore',
    'Fino a domani',
    'Finché non la riprendo',
  ]);

  await page.locator('#pause-duration').selectOption('2h');
  const clicked = Date.now();
  await page.locator('#pause-start').click();
  await expect(page.locator('#pause-state')).toHaveAttribute('data-paused', 'true');
  const paused = await serviceWorker.evaluate(() =>
    new Promise((resolve) => {
      const request = indexedDB.open('diario-attivita');
      request.onsuccess = () => {
        const get = request.result.transaction(['meta']).objectStore('meta').get('paused');
        get.onsuccess = () => resolve(get.result?.value);
      };
    }),
  );
  expect(Math.abs(paused.until - (clicked + 2 * 60 * 60 * 1000))).toBeLessThan(60_000);
  // After 22:00 the two hours end tomorrow, and the text says so.
  const endsTomorrow = localDay(paused.until) !== localDay(clicked);
  await expect(page.locator('#pause-state')).toHaveText(
    endsTomorrow
      ? `In pausa fino a domani alle ${formatClock(paused.until)}`
      : `In pausa fino alle ${formatClock(paused.until)}`,
  );
  await expect.poll(() => serviceWorker.evaluate(() => chrome.action.getBadgeText({}))).toBe('II');

  // Without an end.
  await page.locator('#pause-duration').selectOption('manual');
  await page.locator('#pause-start').click();
  await expect(page.locator('#pause-state')).toHaveText('Tracciamento in pausa');

  await page.locator('#pause-resume-settings').click();
  await expect(page.locator('#pause-state')).toHaveText('Tracciamento attivo');
  await expect(page.locator('#pause-resume-settings')).toBeDisabled();
  await expect.poll(() => serviceWorker.evaluate(() => chrome.action.getBadgeText({}))).toBe('');
  expect(errors).toEqual([]);
});
