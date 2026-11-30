// How long raw sessions are kept (spec B7, "Conservazione"): for N months, or always (the
// default). Summaries and journals are always kept, so the dashboard's past days and the
// journals stay as they were. Once a day an alarm removes the sessions of the days before
// the cutoff; saving the setting in "Impostazioni" applies it at once. The cutoff is pure;
// the adapter touches chrome.alarms only through the `chrome` it is given.

import { localDay } from '../shared/utils.js';

/** The `meta` key of the setting: a number of months, absent (or null) for "sempre". */
export const RETENTION_META_KEY = 'retentionMonths';

/** Name of the alarm that applies the retention once a day. */
export const RETENTION_ALARM = 'retention-daily';

export const RETENTION_PERIOD_MIN = 24 * 60;

/** The choices "Impostazioni" offers, in months; "sempre" is null. */
export const RETENTION_CHOICES = Object.freeze([1, 3, 6, 12, 24]);

/** `value` as a number of months when it is one of RETENTION_CHOICES, null ("sempre") otherwise. */
export function normalizeRetentionMonths(value) {
  const months = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return RETENTION_CHOICES.includes(months) ? months : null;
}

/**
 * The first day (`YYYY-MM-DD`) whose sessions are kept when sessions are kept for `months`
 * months, seen at `now`: the same date `months` months earlier, or the last day of that
 * month when it is shorter (31 March, 1 month: 28 or 29 February). Sessions of the days
 * before it are removed. Null when `months` is not a valid choice ("sempre").
 */
export function retentionCutoffDay(months, now) {
  const kept = normalizeRetentionMonths(months);
  if (kept === null) return null;
  const today = new Date(now);
  const year = today.getFullYear();
  const month = today.getMonth() - kept;
  const lastDate = new Date(year, month + 1, 0).getDate();
  return localDay(new Date(year, month, Math.min(today.getDate(), lastDate)).getTime());
}

/**
 * The adapter. `store` gives `getMonths()` (the stored setting) and
 * `removeSessionsBefore(day)`, which deletes the sessions of the days before `day` and
 * resolves to how many it deleted. `now` is the clock.
 */
export function createRetention({ chrome, store, now = () => Date.now() }) {
  let queue = Promise.resolve();

  async function apply() {
    const months = normalizeRetentionMonths(await store.getMonths());
    const cutoff = retentionCutoffDay(months, now());
    if (cutoff === null) return { months, cutoff, removed: 0 };
    const removed = await store.removeSessionsBefore(cutoff);
    return { months, cutoff, removed };
  }

  /**
   * Removes the sessions older than the stored setting allows, one run at a time. Resolves
   * to `{ months, cutoff, removed }` (`cutoff` null and nothing removed for "sempre").
   */
  function run() {
    const result = queue.then(apply, apply);
    queue = result.catch(() => {});
    return result;
  }

  /** Creates the daily alarm unless it exists: Chrome may drop alarms on restart. */
  async function start() {
    if (!(await chrome.alarms.get(RETENTION_ALARM))) {
      await chrome.alarms.create(RETENTION_ALARM, { periodInMinutes: RETENTION_PERIOD_MIN });
    }
  }

  /**
   * Adds the alarm listener. Call it synchronously while the service worker script first
   * runs: Chrome only wakes a stopped worker for listeners added then.
   */
  function register() {
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name !== RETENTION_ALARM) return undefined;
      return run().catch((error) => {
        console.error('Diario Attività: impossibile applicare la conservazione dei dati.', error);
      });
    });
    return start();
  }

  return { register, run };
}
