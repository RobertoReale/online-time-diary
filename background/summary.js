// The daily summary (spec, "Modello dati", "Riepilogo giornaliero") and the throttle of the
// `data-changed` message (spec B5, "Aggiornamento automatico"). Pure: no chrome.*,
// indexedDB or network; the service worker passes the sessions, the storage area and the
// send function in (PLAN.md section 1, "Pure logic is separate from chrome.*").

import { DEFAULT_CATEGORY } from './sessions.js';

/** How many domains and channels the summary lists. */
export const TOP_LIMIT = 20;

/** The `data-changed` message goes out at most once in this many milliseconds (spec B5). */
export const DATA_CHANGED_INTERVAL_MS = 5000;

/** Key, in chrome.storage.session, of the time the last `data-changed` message went out. */
export const DATA_CHANGED_KEY = 'dataChangedSentAt';

/**
 * The version of the way summaries are computed. Version 2 counted the estimated length of
 * a video nobody measured; version 3 counts only the part of it no other session of the
 * same device covers (see videoWatch). The service worker recomputes the stored summaries
 * of older versions once (`meta.summaryVersion`).
 */
export const SUMMARY_VERSION = 3;

/** Key, in `meta`, of the version of the stored summaries. */
export const SUMMARY_VERSION_KEY = 'summaryVersion';

const BACKGROUND_MODE = 'background_audio';

/** The sessions a summary counts: of `day` when given, with a start before their end. */
function countable(sessions, day) {
  return (sessions ?? []).filter(
    (s) => (day === undefined || s?.day === day) && Number.isFinite(s?.start) && Number.isFinite(s?.end) && s.end > s.start,
  );
}

/**
 * The time counted as watched for every video session among `sessions` (one day's):
 * a Map from the session to `{ sec, pieces }`.
 * - A video the PC measured counts its playback, `yt.watchedSec` (`pieces` null).
 * - An estimated video nobody measured (the phone's, the past from Takeout or the Chrome
 *   history) counts the moments of its span that are its own: where sessions of the same
 *   device overlap, each moment belongs to one of them (the one in front, then the later
 *   one, as in the totals). `pieces` are those moments, `[{ start, end }]`. Estimates placed
 *   at the same time (videos known only to their day, all at noon) cannot add up to more
 *   time than passed, so YouTube never counts more than the device's total.
 * - Any other video session counts 0.
 * With "includi stime" off the views leave estimated sessions out, so only measures count.
 */
export function videoWatch(sessions) {
  const counted = countable(sessions);
  const ownedMs = new Map();
  const devices = new Map();
  for (const s of counted) {
    const device = s.device || 'unknown';
    if (!devices.has(device)) devices.set(device, []);
    devices.get(device).push(s);
  }
  for (const own of devices.values()) {
    for (const piece of ownedPieces(own)) {
      if (!ownedMs.has(piece.session)) ownedMs.set(piece.session, []);
      ownedMs.get(piece.session).push({ start: piece.start, end: piece.end });
    }
  }
  const watch = new Map();
  for (const s of counted) {
    if (!s.yt?.videoId) continue;
    if (Number.isFinite(s.yt.watchedSec)) {
      watch.set(s, { sec: Math.max(0, s.yt.watchedSec), pieces: null });
    } else if (s.estimated === true) {
      const pieces = ownedMs.get(s) ?? [];
      watch.set(s, { sec: pieces.reduce((sum, p) => sum + (p.end - p.start), 0) / 1000, pieces });
    } else {
      watch.set(s, { sec: 0, pieces: null });
    }
  }
  return watch;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** `HH:MM` of the instant `ms`, in local time, 24-hour. */
function localTime(ms) {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function toSec(ms) {
  return Math.round(ms / 1000);
}

function add(map, key, value) {
  map.set(key, (map.get(key) ?? 0) + value);
}

/** The local hour boundary after `ms`. Built with local constructors, so DST days work. */
function nextHourStart(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime();
}

/**
 * Which of two sessions running at the same moment owns that moment: the one in the
 * foreground, then the one that started later (what the user turned to), then the id, so
 * the choice never depends on the order of the input.
 */
function outranks(a, b) {
  const aFront = a.mode !== BACKGROUND_MODE;
  const bFront = b.mode !== BACKGROUND_MODE;
  if (aFront !== bFront) return aFront;
  if (a.start !== b.start) return a.start > b.start;
  return String(a.id) > String(b.id);
}

/**
 * Cuts the sessions of one device into pieces that do not overlap: every moment covered
 * by at least one session belongs to exactly one of them (see `outranks`). A video playing
 * in the background next to the page in front is recorded as two overlapping sessions
 * (PLAN.md invariant 11); this is what keeps totals from counting that time twice.
 * Returns `{ session, start, end }` pieces, in time order.
 */
function ownedPieces(sessions) {
  const sorted = [...sessions].sort((a, b) => a.start - b.start);
  const bounds = [...new Set(sorted.flatMap((s) => [s.start, s.end]))].sort((a, b) => a - b);
  const pieces = [];
  let active = [];
  let next = 0;
  for (let i = 0; i < bounds.length - 1; i++) {
    const from = bounds[i];
    const to = bounds[i + 1];
    active = active.filter((s) => s.end > from);
    while (next < sorted.length && sorted[next].start <= from) active.push(sorted[next++]);
    if (active.length === 0) continue;
    const owner = active.reduce((best, s) => (outranks(s, best) ? s : best));
    const last = pieces.at(-1);
    if (last && last.session === owner && last.end === from) last.end = to;
    else pieces.push({ session: owner, start: from, end: to });
  }
  return pieces;
}

/** `[{ <keyName>: key, sec }]` of the largest values of `msByKey`, at most TOP_LIMIT. */
function top(msByKey, keyName) {
  return [...msByKey]
    .sort(([ka, a], [kb, b]) => b - a || (ka < kb ? -1 : ka > kb ? 1 : 0))
    .slice(0, TOP_LIMIT)
    .map(([key, ms]) => ({ [keyName]: key, sec: toSec(ms) }));
}

function secondsOf(msByKey) {
  return Object.fromEntries([...msByKey].map(([key, ms]) => [key, toSec(ms)]));
}

/**
 * The summary of `day` (`YYYY-MM-DD`) from its sessions, in the shape of the spec's
 * "Riepilogo giornaliero". Sessions of other days are ignored.
 *
 * Time is counted once per device: where sessions of one device overlap (a video in the
 * background while another page is in front), the moment goes to one of them, the one in
 * front. So `totalSec`, `byCategory`, `byHour` and `topDomains` hold each moment once,
 * `totalSec` is the sum of `byDevice`, and `byHour` splits sessions at the hour boundaries.
 * The `youtube` block measures videos on their own: `watchedSec` adds up the playback time
 * of every video session (for an unmeasured estimate, the part of its span that is its own,
 * see videoWatch), `backgroundSec` the full length of the background ones,
 * `videos` and `shorts` count distinct videos, `topChannels` ranks channels by playback.
 * `firstActivity` and `lastActivity` are local `HH:MM`, null on a day without sessions.
 * Every value in seconds is rounded on its own, so sums of rounded values may differ from
 * the rounded total by a second.
 */
export function computeDaySummary(day, sessions) {
  const counted = countable(sessions, day);
  const watch = videoWatch(counted);

  const byDeviceMs = new Map([
    ['pc', 0],
    ['phone', 0],
  ]);
  const byCategoryMs = new Map();
  const byDomainMs = new Map();
  const byHourMs = new Array(24).fill(0);

  const devices = new Map();
  for (const s of counted) {
    const device = s.device || 'unknown';
    if (!devices.has(device)) devices.set(device, []);
    devices.get(device).push(s);
  }
  for (const [device, own] of devices) {
    for (const { session, start, end } of ownedPieces(own)) {
      const ms = end - start;
      add(byDeviceMs, device, ms);
      add(byCategoryMs, session.category || DEFAULT_CATEGORY, ms);
      if (session.domain) add(byDomainMs, session.domain, ms);
      for (let from = start; from < end; ) {
        const to = Math.min(nextHourStart(from), end);
        byHourMs[new Date(from).getHours()] += to - from;
        from = to;
      }
    }
  }

  const byDevice = secondsOf(byDeviceMs);
  const totalSec = Object.values(byDevice).reduce((sum, sec) => sum + sec, 0);

  let watchedSec = 0;
  let backgroundMs = 0;
  const videos = new Set();
  const shorts = new Set();
  const byChannelSec = new Map();
  for (const s of counted) {
    const yt = s.yt;
    if (!yt?.videoId) continue;
    const watched = watch.get(s)?.sec ?? 0;
    watchedSec += watched;
    if (s.mode === BACKGROUND_MODE) backgroundMs += s.end - s.start;
    (yt.isShort ? shorts : videos).add(yt.videoId);
    if (yt.channel) add(byChannelSec, yt.channel, watched * 1000);
  }

  return {
    day,
    totalSec,
    byCategory: secondsOf(byCategoryMs),
    byDevice,
    byHour: byHourMs.map(toSec),
    topDomains: top(byDomainMs, 'domain'),
    youtube: {
      watchedSec: Math.round(watchedSec),
      videos: videos.size,
      shorts: shorts.size,
      backgroundSec: toSec(backgroundMs),
      topChannels: top(byChannelSec, 'channel'),
    },
    firstActivity: counted.length ? localTime(counted.reduce((min, s) => Math.min(min, s.start), Infinity)) : null,
    lastActivity: counted.length ? localTime(counted.reduce((max, s) => Math.max(max, s.end), -Infinity)) : null,
  };
}

/**
 * The sender of the `data-changed` message (spec B5): `notify(days)` sends
 * `{ type: 'data-changed', day }` for each day, unless a message went out less than
 * `intervalMs` ago. The time of the last message is kept in `storage` (the
 * chrome.storage.session area, `get`/`set`), not in memory, because Chrome stops the
 * service worker when it is idle (PLAN.md invariant 4); calls run one after the other, so
 * two writes at the same moment cannot both pass the check. `send(message)` delivers one
 * message. Resolves to true when the messages went out, false when the throttle held them.
 */
export function createDataChangedNotifier({ storage, send, now = Date.now, intervalMs = DATA_CHANGED_INTERVAL_MS }) {
  let queue = Promise.resolve();
  return function notify(days) {
    const run = queue.then(async () => {
      const wanted = [...new Set(days ?? [])];
      if (wanted.length === 0) return false;
      const at = now();
      const { [DATA_CHANGED_KEY]: last } = await storage.get(DATA_CHANGED_KEY);
      // A clock set back makes `at` smaller than `last`: the throttle lets that through.
      if (Number.isFinite(last) && at >= last && at - last < intervalMs) return false;
      await storage.set({ [DATA_CHANGED_KEY]: at });
      for (const day of wanted) await send({ type: 'data-changed', day });
      return true;
    });
    queue = run.catch(() => {});
    return run;
  };
}
