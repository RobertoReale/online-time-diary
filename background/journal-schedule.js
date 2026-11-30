// When the daily journals are built (spec B6, "Quando"): every day at 00:05 an alarm
// builds the journal of the day just ended; when Chrome starts (or the extension is
// installed or updated) the days still missing are built. Today's is built on request, by
// the dashboard. The journal itself comes from the pure `journal.js`; this adapter only
// touches chrome.alarms and chrome.runtime through the `chrome` it is given.

import { journalDaysToBuild, nextJournalBuildTime, previousDay } from './journal.js';
import { localDay } from '../shared/utils.js';

/** Name of the alarm that builds yesterday's journal at 00:05. */
export const JOURNAL_ALARM = 'journal-daily';

/**
 * The adapter. `store` gives `sessionDays()` (the days that have data, `YYYY-MM-DD`),
 * `journals()` (the stored `journals` rows, `{ day, text, builtAt }`) and
 * `build(day, builtAt)`, which builds the journal of `day` from its sessions and stores it.
 * `now` is the clock.
 */
export function createJournalScheduler({ chrome, store, now = () => Date.now() }) {
  let queue = Promise.resolve();

  async function buildMissing({ rebuildYesterday }) {
    const at = now();
    const sessionDays = await store.sessionDays();
    const days = journalDaysToBuild(sessionDays, await store.journals(), localDay(at));
    // At 00:05 yesterday's journal is built again even if one exists: a journal built
    // between midnight and 00:05 may lack what the phone's history read later adds.
    const yesterday = previousDay(at);
    if (rebuildYesterday && sessionDays.includes(yesterday) && !days.includes(yesterday)) days.push(yesterday);
    days.sort();
    for (const day of days) await store.build(day, at);
    return days;
  }

  /** Runs builds one after the other: a second request waits for the first. */
  function serial(options) {
    const task = () => buildMissing(options);
    const result = queue.then(task, task);
    queue = result.catch(() => {});
    return result;
  }

  /**
   * The start-up catch-up: builds the journal of every day before today that has data and
   * no complete journal. Resolves to the days built, oldest first.
   */
  function catchUp() {
    return serial({ rebuildYesterday: false });
  }

  /** What the 00:05 alarm does: yesterday's journal, and any other day still missing. */
  function daily() {
    return serial({ rebuildYesterday: true });
  }

  /** Sets the alarm for the next 00:05. One-shot, so the time stays 00:05 across DST. */
  function schedule() {
    return chrome.alarms.create(JOURNAL_ALARM, { when: nextJournalBuildTime(now()) });
  }

  function report(error) {
    console.error('Diario Attività: impossibile generare il diario.', error);
  }

  /**
   * Adds the listeners and makes sure the alarm exists (Chrome may drop alarms on restart).
   * Call it synchronously while the service worker script first runs: Chrome only wakes a
   * stopped worker for listeners added then.
   */
  function register() {
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name !== JOURNAL_ALARM) return undefined;
      return daily()
        .catch(report)
        .then(() => schedule())
        .catch(report);
    });
    const startUp = () => catchUp().catch(report);
    chrome.runtime.onStartup.addListener(startUp);
    chrome.runtime.onInstalled.addListener(startUp);
    return (async () => {
      if (!(await chrome.alarms.get(JOURNAL_ALARM))) await schedule();
    })();
  }

  return { register, catchUp, daily };
}
