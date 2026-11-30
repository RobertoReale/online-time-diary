// Visits made with Chrome on the phone, which reach this PC through Chrome sync (spec B3a).
//
// The pure part (selectRemoteVisits, estimateDurations, visitToSession) never touches
// chrome.*: it takes the visits and the clock as arguments, so node --test drives it
// (tests/history-sync.test.js). Only the adapter, createHistorySync, calls
// chrome.history and chrome.alarms (PLAN.md section 1, "Pure logic is separate from
// chrome.*"). Nothing here leaves the browser: chrome.history is a local API.

import { normalizeUrl, domainOf, localDay, nextLocalMidnight, extractSearch, isIgnoredUrl, youtubePageInfo } from '../shared/utils.js';
import { DEFAULT_CATEGORY } from './sessions.js';

/** Name of the alarm that reads the synced history (spec B3a: every 15 minutes). */
export const HISTORY_SYNC_ALARM = 'history-sync';

/** The alarm period, in minutes. */
export const HISTORY_SYNC_PERIOD_MIN = 15;

/** Each read goes back this far before the previous one, for visits synced late (point 1). */
export const HISTORY_SYNC_OVERLAP_MS = 60 * 60 * 1000;

/** `maxResults` of chrome.history.search (point 1). */
export const HISTORY_SEARCH_MAX_RESULTS = 5000;

/** The `meta` key holding the time of the last completed read. */
export const LAST_HISTORY_SYNC_KEY = 'lastHistorySync';

/** The `meta` key set to true when this Chrome does not say which visits are remote (point 3). */
export const HISTORY_SYNC_UNSUPPORTED_KEY = 'historySyncUnsupported';

/** Transitions that are not a page the owner chose to open (point 4). */
export const DROPPED_TRANSITIONS = new Set(['reload', 'auto_subframe', 'manual_subframe']);

/** The longest estimated duration of a visit: the time to the next one, at most this (point 6). */
export const MAX_ESTIMATE_MS = 5 * 60 * 1000;

/** The estimated duration of the last visit of a series (point 6). */
export const LAST_VISIT_MS = 60 * 1000;

/**
 * True when every visit says whether it was made on this device (`isLocal`, a boolean).
 * Chrome versions without the field cannot tell the phone's visits from the PC's (point 3).
 */
export function isLocalSupported(visits) {
  return visits.every((visit) => typeof visit?.isLocal === 'boolean');
}

/**
 * The visits made on another device (`isLocal === false`) at or after `startTime`
 * (points 2 and 4), without the transitions in DROPPED_TRANSITIONS and without the pages
 * that are never tracked (`isIgnoredUrl`, as on the PC). Each visit is a
 * chrome.history VisitItem with the `url` and `title` of its HistoryItem added.
 */
export function selectRemoteVisits(visits, startTime) {
  return visits.filter(
    (visit) =>
      visit?.isLocal === false &&
      visit.visitTime >= startTime &&
      !DROPPED_TRANSITIONS.has(visit.transition) &&
      !isIgnoredUrl(visit.url),
  );
}

function compareVisits(a, b) {
  return a.visitTime - b.visitTime || String(a.visitId).localeCompare(String(b.visitId), 'en', { numeric: true });
}

/**
 * The visits sorted by time, each with `durationMs` added (point 6): the time until the
 * next visit, at most MAX_ESTIMATE_MS; the last visit of the series gets LAST_VISIT_MS.
 * Visits with the same time are ordered by `visitId`, so the result does not depend on the
 * order they were read in.
 */
export function estimateDurations(visits) {
  const sorted = [...visits].sort(compareVisits);
  return sorted.map((visit, i) => {
    const next = sorted[i + 1];
    const durationMs = next ? Math.min(next.visitTime - visit.visitTime, MAX_ESTIMATE_MS) : LAST_VISIT_MS;
    return { ...visit, durationMs };
  });
}

/** The `yt` field of a phone visit to a YouTube video page (point 7), or null. */
function videoFields(url) {
  const info = youtubePageInfo(url);
  if (info?.kind !== 'watch') return null;
  return {
    videoId: info.videoId,
    channel: null,
    channelUrl: null,
    isShort: false,
    videoDurationSec: null,
    watchedSec: null,
    maxPositionSec: null,
  };
}

/**
 * The session record of one remote visit (points 5-7), with the duration estimateDurations
 * gave it (LAST_VISIT_MS without one). Its id is `sync-<visitId>`, so reading the same
 * visit again replaces the record instead of adding one (PLAN.md invariant 9). An
 * estimate that would cross local midnight ends there: a session belongs to one day
 * (spec, "Come nasce una sessione", point 6). `now` is the time of the read.
 */
export function visitToSession(visit, { now }) {
  const start = Math.round(visit.visitTime);
  const durationMs = Number.isFinite(visit.durationMs) ? visit.durationMs : LAST_VISIT_MS;
  const end = Math.min(start + Math.round(durationMs), nextLocalMidnight(start));
  const url = normalizeUrl(visit.url ?? '');
  return {
    id: `sync-${visit.visitId}`,
    start,
    end,
    durationSec: Math.round((end - start) / 1000),
    day: localDay(start),
    device: 'phone',
    source: 'chrome_sync',
    url,
    domain: domainOf(url),
    title: visit.title ?? '',
    mode: 'foreground',
    timePrecision: 'exact',
    estimated: true,
    category: DEFAULT_CATEGORY,
    categorySource: 'default',
    yt: videoFields(url),
    search: extractSearch(url),
    updatedAt: now,
  };
}

/**
 * The session records of the remote visits among `visits` at or after `startTime`, read
 * at `now`: selectRemoteVisits, then estimateDurations, then visitToSession.
 */
export function remoteSessions(visits, startTime, now) {
  return estimateDurations(selectRemoteVisits(visits, startTime)).map((visit) => visitToSession(visit, { now }));
}

/**
 * The adapter (spec B3a): reads the synced history on the HISTORY_SYNC_ALARM alarm.
 *
 * `store` gives `getMeta(key)`, `setMeta(key, value)` and `putSessions(records)`, the
 * write path every session goes through (privacy filter, classifier, ytSeen, summaries),
 * which resolves to the records it wrote. `now` is the
 * clock.
 */
export function createHistorySync({ chrome, store, now = () => Date.now() }) {
  let queue = Promise.resolve();

  async function read() {
    const readAt = now();
    const last = await store.getMeta(LAST_HISTORY_SYNC_KEY);
    // The first read has no previous one: it looks back one overlap from now. Older visits
    // are past data (PLAN.md phase M9).
    const since = Number.isFinite(last) ? Math.min(last, readAt) : readAt;
    const startTime = since - HISTORY_SYNC_OVERLAP_MS;
    const items = await chrome.history.search({
      text: '',
      startTime,
      endTime: readAt,
      maxResults: HISTORY_SEARCH_MAX_RESULTS,
    });
    const visits = [];
    for (const item of items) {
      const found = await chrome.history.getVisits({ url: item.url });
      if (!isLocalSupported(found)) {
        // Every visit would look like the PC's or like the phone's: write nothing (point 3).
        await store.setMeta(HISTORY_SYNC_UNSUPPORTED_KEY, true);
        return { status: 'unsupported', written: 0 };
      }
      for (const visit of found) visits.push({ ...visit, url: item.url, title: item.title ?? '' });
    }
    const records = remoteSessions(visits, startTime, readAt);
    const written = records.length > 0 ? await store.putSessions(records) : [];
    // Only visits that carried isLocal prove this Chrome has the field: a read that saw no
    // visit at all proves nothing and leaves the flag as it is.
    if (visits.length > 0 && (await store.getMeta(HISTORY_SYNC_UNSUPPORTED_KEY))) {
      await store.setMeta(HISTORY_SYNC_UNSUPPORTED_KEY, false);
    }
    await store.setMeta(LAST_HISTORY_SYNC_KEY, readAt);
    // The write's privacy filter may drop records; a store that does not say counts them all.
    return { status: 'ok', written: Array.isArray(written) ? written.length : records.length };
  }

  /**
   * Reads the visits since the previous read, less the overlap, and writes the phone's.
   * Reads never run at the same time: a second one waits for the first. Resolves to
   * `{ status: 'ok' | 'unsupported', written }`.
   */
  function run() {
    const result = queue.then(read, read);
    queue = result.catch(() => {});
    return result;
  }

  /** Creates the alarm unless it exists: Chrome may drop alarms on restart. */
  async function start() {
    if (!(await chrome.alarms.get(HISTORY_SYNC_ALARM))) {
      await chrome.alarms.create(HISTORY_SYNC_ALARM, { periodInMinutes: HISTORY_SYNC_PERIOD_MIN });
    }
  }

  /**
   * Adds the alarm listener. Call it synchronously while the service worker script first
   * runs: Chrome only wakes a stopped worker for listeners added then.
   */
  function register() {
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name !== HISTORY_SYNC_ALARM) return undefined;
      return run().catch((error) => {
        console.error('Diario Attività: impossibile leggere la cronologia sincronizzata.', error);
      });
    });
    return start();
  }

  return { register, run };
}
