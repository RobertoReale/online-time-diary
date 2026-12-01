// Backfill of this PC's Chrome history (PLAN.md task M9.1; spec A2, scope extended by the
// plan, and B3a for the estimates and the `sync-<visitId>` ids): the visits made before
// live recording began become sessions with `source: 'backfill'`.
//
// The pure part (trackingStartFrom, planBackfill) never touches chrome.*: it takes the
// visits and the times as arguments, so node --test drives it (tests/backfill.test.js).
// Only the adapter, createBackfill, calls chrome.history (PLAN.md section 1, "Pure logic
// is separate from chrome.*"). Nothing here leaves the browser: chrome.history is a local
// API.

import { normalizeUrl, domainOf, localDay, nextLocalMidnight, extractSearch, isIgnoredUrl, youtubePageInfo } from '../shared/utils.js';
import { DEFAULT_CATEGORY } from './sessions.js';
import { DROPPED_TRANSITIONS, LAST_VISIT_MS, estimateDurations } from './history-sync.js';

/** The `meta` key holding the time live recording began (PLAN.md phase M9). */
export const TRACKING_STARTED_META_KEY = 'trackingStartedAt';

/** The `meta` key holding the backfill's progress: `{ state, done, total, oldest, newest }`. */
export const BACKFILL_META_KEY = 'backfill';

/** The message "Importa di nuovo" in "Impostazioni" sends to run the backfill again (PLAN.md task M9.4). */
export const BACKFILL_RUN_MESSAGE = 'backfill-run';

/** The sources of live recording: the oldest of their sessions is when recording began. */
export const LIVE_SOURCES = Object.freeze(['tab', 'youtube', 'chrome_sync', 'yt_account']);

/** `maxResults` of the backfill's chrome.history.search. */
export const BACKFILL_SEARCH_MAX_RESULTS = 100000;

/** How many pages have their visits read at a time (chrome.history.getVisits). */
export const BACKFILL_READ_BATCH = 100;

/** How many sessions are written at a time (PLAN.md phase M9: batches of 1,000). */
export const BACKFILL_WRITE_BATCH = 1000;

/** States of `meta.backfill` an interrupted run leaves behind, so the next start resumes it. */
const UNFINISHED_STATES = new Set(['reading', 'writing']);

const YOUTUBE_TITLE_SUFFIX = / - YouTube$/;

/**
 * When live recording began, for a database that does not say yet (PLAN.md phase M9):
 * the start of its oldest live session (LIVE_SOURCES), or `now` when it has none, as on
 * a new install.
 */
export function trackingStartFrom(oldestLiveStart, now) {
  return Number.isFinite(oldestLiveStart) ? Math.min(oldestLiveStart, now) : now;
}

/** The `yt` field of a visit to a YouTube video or Short, or null for any other page. */
function videoFields(url) {
  const info = youtubePageInfo(url);
  if (info?.kind !== 'watch' && info?.kind !== 'shorts') return null;
  return {
    videoId: info.videoId,
    channel: null,
    channelUrl: null,
    isShort: info.kind === 'shorts',
    videoDurationSec: null,
    // The history says a video was opened, never how much of it was watched.
    watchedSec: null,
    maxPositionSec: null,
  };
}

/**
 * The session of one visit, with the duration estimateDurations gave it. Local visits get
 * `hist-<visitId>`, the phone's `sync-<visitId>`: the id B3a gives the same visit, so the
 * two never make two sessions of one visit (PLAN.md invariants 9 and 13). An estimate that
 * would cross local midnight ends there, as in B3a.
 */
function visitToSession(visit, device, now) {
  const start = Math.round(visit.visitTime);
  const durationMs = Number.isFinite(visit.durationMs) ? visit.durationMs : LAST_VISIT_MS;
  const end = Math.min(start + Math.round(durationMs), nextLocalMidnight(start));
  const url = normalizeUrl(visit.url ?? '');
  const yt = videoFields(url);
  const title = visit.title ?? '';
  return {
    id: `${device === 'phone' ? 'sync' : 'hist'}-${visit.visitId}`,
    start,
    end,
    durationSec: Math.round((end - start) / 1000),
    day: localDay(start),
    device,
    source: 'backfill',
    url,
    domain: domainOf(url),
    title: yt ? title.replace(YOUTUBE_TITLE_SUFFIX, '') : title,
    mode: 'foreground',
    timePrecision: 'exact',
    estimated: true,
    category: DEFAULT_CATEGORY,
    categorySource: 'default',
    yt,
    search: extractSearch(url),
    updatedAt: now,
  };
}

/**
 * The sessions of the visits made before `trackingStartedAt`, oldest first. Each visit is
 * a chrome.history VisitItem with the `url` and `title` of its HistoryItem added.
 * Dropped: visits at or after `trackingStartedAt` (live recording has them), pages that are
 * never tracked (`isIgnoredUrl`) and the transitions B3a drops. A visit is the phone's when
 * `isLocal === false`, the PC's otherwise; durations are estimated per device as in B3a
 * (time to the next visit of the same device, at most 5 minutes; 1 minute for the last).
 * `now` is the `updatedAt` of the records (`trackingStartedAt` when not given).
 */
export function planBackfill(visits, { trackingStartedAt, now = trackingStartedAt }) {
  const kept = visits.filter(
    (visit) =>
      Number.isFinite(visit?.visitTime) &&
      visit.visitTime < trackingStartedAt &&
      !DROPPED_TRANSITIONS.has(visit.transition) &&
      !isIgnoredUrl(visit.url),
  );
  const pc = kept.filter((visit) => visit.isLocal !== false);
  const phone = kept.filter((visit) => visit.isLocal === false);
  const sessions = [
    ...estimateDurations(pc).map((visit) => visitToSession(visit, 'pc', now)),
    ...estimateDurations(phone).map((visit) => visitToSession(visit, 'phone', now)),
  ];
  return sessions.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id, 'en', { numeric: true }));
}

/**
 * The adapter: reads the history before `meta.trackingStartedAt` and writes its sessions.
 *
 * `store` gives `getMeta(key)`, `setMeta(key, value)`, `oldestLiveStart()` (the start of
 * the oldest session from LIVE_SOURCES, or undefined) and `putNewSessions(records)`, the
 * write path every session goes through (privacy filter, classifier, ytSeen, summaries of
 * the days written) that skips the ids already stored and resolves to the records it
 * wrote. `now` is the clock.
 *
 * Progress is kept in `meta.backfill`: `state` is 'reading' (`done` and `total` count
 * pages), then 'writing' and at last 'done' (`done` and `total` count sessions);
 * `oldest` and `newest` are the start of the oldest and newest visit imported, or null.
 * A run the worker's stop interrupts is started again by resume(): everything is read
 * again, and the sessions already written are skipped by id.
 */
export function createBackfill({ chrome, store, now = () => Date.now() }) {
  let queue = Promise.resolve();

  /** `meta.trackingStartedAt`, set first when absent (PLAN.md phase M9). */
  async function ensureTrackingStart() {
    const stored = await store.getMeta(TRACKING_STARTED_META_KEY);
    if (Number.isFinite(stored)) return stored;
    const value = trackingStartFrom(await store.oldestLiveStart(), now());
    await store.setMeta(TRACKING_STARTED_META_KEY, value);
    return value;
  }

  async function readVisits(trackingStartedAt, progress) {
    const items = await chrome.history.search({
      text: '',
      startTime: 0,
      endTime: trackingStartedAt,
      maxResults: BACKFILL_SEARCH_MAX_RESULTS,
    });
    progress.total = items.length;
    await store.setMeta(BACKFILL_META_KEY, { ...progress });
    const visits = [];
    for (let i = 0; i < items.length; i += BACKFILL_READ_BATCH) {
      const batch = items.slice(i, i + BACKFILL_READ_BATCH);
      const found = await Promise.all(batch.map((item) => chrome.history.getVisits({ url: item.url })));
      batch.forEach((item, j) => {
        for (const visit of found[j]) visits.push({ ...visit, url: item.url, title: item.title ?? '' });
      });
      progress.done = i + batch.length;
      await store.setMeta(BACKFILL_META_KEY, { ...progress });
    }
    return visits;
  }

  async function backfill() {
    const trackingStartedAt = await ensureTrackingStart();
    const previous = await store.getMeta(BACKFILL_META_KEY);
    const progress = {
      state: 'reading',
      done: 0,
      total: 0,
      oldest: previous?.oldest ?? null,
      newest: previous?.newest ?? null,
    };
    await store.setMeta(BACKFILL_META_KEY, { ...progress });
    try {
      const visits = await readVisits(trackingStartedAt, progress);
      const records = planBackfill(visits, { trackingStartedAt, now: now() });
      Object.assign(progress, { state: 'writing', done: 0, total: records.length });
      if (records.length > 0) {
        // A visit read by an earlier run (and kept since) still counts as covered.
        progress.oldest = Math.min(records[0].start, progress.oldest ?? Infinity);
        progress.newest = Math.max(records[records.length - 1].start, progress.newest ?? -Infinity);
      }
      await store.setMeta(BACKFILL_META_KEY, { ...progress });
      let added = 0;
      for (let i = 0; i < records.length; i += BACKFILL_WRITE_BATCH) {
        const batch = records.slice(i, i + BACKFILL_WRITE_BATCH);
        const written = await store.putNewSessions(batch);
        added += Array.isArray(written) ? written.length : 0;
        progress.done = i + batch.length;
        await store.setMeta(BACKFILL_META_KEY, { ...progress });
      }
      progress.state = 'done';
      await store.setMeta(BACKFILL_META_KEY, { ...progress });
      return { ...progress, added };
    } catch (error) {
      await store.setMeta(BACKFILL_META_KEY, { ...progress, state: 'error' });
      throw error;
    }
  }

  /**
   * Reads the history before `meta.trackingStartedAt` and writes the sessions not stored
   * yet. Runs never overlap: a second one waits for the first. Resolves to the final
   * `meta.backfill` with `added`, the number of sessions this run wrote.
   */
  function run() {
    const result = queue.then(backfill, backfill);
    queue = result.catch(() => {});
    return result;
  }

  /**
   * After `chrome.runtime.onInstalled` (`reason`): on an install or an update, sets
   * `meta.trackingStartedAt` when absent, then runs the backfill when it never ran
   * (`meta.backfill` absent). Resolves to the run's result, or null when none was needed.
   */
  async function installed(reason) {
    if (reason !== 'install' && reason !== 'update') return null;
    await ensureTrackingStart();
    if ((await store.getMeta(BACKFILL_META_KEY)) !== undefined) return null;
    return run();
  }

  /** At the worker's start: runs again a backfill its last stop interrupted, else nothing. */
  async function resume() {
    const progress = await store.getMeta(BACKFILL_META_KEY);
    return UNFINISHED_STATES.has(progress?.state) ? run() : null;
  }

  return { run, installed, resume, ensureTrackingStart };
}
