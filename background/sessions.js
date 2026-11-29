// The "current activity" logic (spec, "Come nasce una sessione", points 1-6), kept pure:
// no chrome.*, indexedDB or network. The tracker (background/tracker.js) stores the
// activity in chrome.storage.session, passes `now` in, and writes the records returned
// here with `put`. See PLAN.md section 1, "Pure logic is separate from chrome.*".

import { normalizeUrl, domainOf, localDay, nextLocalMidnight, extractSearch, newId } from '../shared/utils.js';

/** Sessions shorter than this are quick tab switches and are dropped (spec point 5). */
export const DEFAULT_MIN_SEC = 3;

/** A wake-up this long after `lastSeen` means the PC slept or Chrome was closed (point 4). */
export const WAKE_GAP_MS = 90_000;

/** Category of every new session until the classifier (milestone M4) assigns one. */
export const DEFAULT_CATEGORY = 'non classificato';

/**
 * What the activity is about (spec point 1): `yt:<videoId>:<mode>` for a YouTube video,
 * the normalized URL otherwise. Two activities with the same key are the same activity.
 */
export function activityKey(data) {
  const videoId = data?.yt?.videoId;
  if (videoId) return `yt:${videoId}:${data.mode ?? 'foreground'}`;
  return normalizeUrl(data?.url ?? '');
}

/**
 * A new current activity starting at `now`. `data` describes it: `url`, `title`,
 * optional `source` ('tab' or 'youtube'), `mode` ('foreground' by default) and `yt` (the
 * video fields of the session record, for YouTube). The URL is stored normalized.
 */
export function openActivity(data, now) {
  const stored = { ...data, url: normalizeUrl(data?.url ?? ''), mode: data?.mode ?? 'foreground' };
  return {
    sessionId: newId(),
    key: activityKey(stored),
    start: now,
    lastSeen: now,
    data: stored,
  };
}

/**
 * The periodic save (spec point 3): the activity with `lastSeen` moved to `now`, and the
 * session record so far, to `put` under the activity's own id. `session` is null while the
 * activity is shorter than `minSec`: closing it then discards it, and a record written
 * now would be left behind in the database.
 */
export function checkpoint(activity, now, { minSec = DEFAULT_MIN_SEC } = {}) {
  const updated = { ...activity, lastSeen: now };
  const end = Math.max(now, activity.start);
  const session =
    end - activity.start < minSec * 1000
      ? null
      : buildRecord(activity, { id: activity.sessionId, start: activity.start, end, updatedAt: now });
  return { activity: updated, session };
}

/**
 * The session records of an activity that ends at `now` (spec points 2, 5 and 6): none when
 * it lasted less than `minSec` seconds; otherwise one per local day it touches, cut at
 * local midnight. The first record keeps the activity's id, so it replaces what the
 * checkpoints wrote; every later part gets a new id. `updatedAt` defaults to `now`.
 */
export function closeActivity(activity, now, { minSec = DEFAULT_MIN_SEC, updatedAt = now } = {}) {
  const end = Math.max(now, activity.start);
  if (end - activity.start < minSec * 1000) return [];
  const records = [];
  let partStart = activity.start;
  let id = activity.sessionId;
  while (partStart < end) {
    const partEnd = Math.min(nextLocalMidnight(partStart), end);
    records.push(buildRecord(activity, { id, start: partStart, end: partEnd, updatedAt }));
    partStart = partEnd;
    id = newId();
  }
  shareWatchedTime(records);
  return records;
}

/** Seconds rounded to the millisecond, so shares carry no float noise. */
function roundSec(sec) {
  return Math.round(sec * 1000) / 1000;
}

/**
 * The per-day parts of one activity each start with a copy of the whole activity's
 * `yt.watchedSec`, which would count a video watched across midnight twice. Shares it
 * among the parts in proportion to their durations instead; the last part takes the
 * rounding remainder, so the parts add up to the whole. `durationSec` is already per part.
 */
function shareWatchedTime(records) {
  const watchedSec = records[0]?.yt?.watchedSec;
  if (records.length < 2 || !Number.isFinite(watchedSec)) return;
  const totalMs = records.at(-1).end - records[0].start;
  let leftSec = watchedSec;
  records.forEach((record, i) => {
    const shareSec =
      i === records.length - 1 ? leftSec : roundSec((watchedSec * (record.end - record.start)) / totalMs);
    record.yt.watchedSec = shareSec;
    leftSec = roundSec(leftSec - shareSec);
  });
}

/**
 * What to do with a stored activity when the service worker wakes up (spec point 4). More
 * than WAKE_GAP_MS after `lastSeen`, the activity is closed at `lastSeen`, not stretched
 * over the gap, and there is no current activity any more. Otherwise it is returned
 * unchanged and nothing is written.
 */
export function resumeAfterWake(activity, now, { minSec = DEFAULT_MIN_SEC } = {}) {
  if (!activity) return { activity: null, sessions: [] };
  if (now - activity.lastSeen > WAKE_GAP_MS) {
    return {
      activity: null,
      sessions: closeActivity(activity, activity.lastSeen, { minSec, updatedAt: now }),
    };
  }
  return { activity, sessions: [] };
}

/** A session record with every field of the spec's "Record di una sessione". */
function buildRecord(activity, { id, start, end, updatedAt }) {
  const data = activity.data ?? {};
  const url = data.url ?? '';
  const yt = data.yt ? { ...data.yt } : null;
  return {
    id,
    start,
    end,
    durationSec: Math.round((end - start) / 1000),
    day: localDay(start),
    device: 'pc',
    source: data.source ?? (yt ? 'youtube' : 'tab'),
    url,
    domain: domainOf(url),
    title: data.title ?? '',
    mode: data.mode ?? 'foreground',
    timePrecision: 'exact',
    estimated: false,
    category: DEFAULT_CATEGORY,
    categorySource: 'default',
    yt,
    search: extractSearch(url),
    updatedAt,
  };
}
