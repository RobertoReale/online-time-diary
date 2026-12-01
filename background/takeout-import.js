// Google Takeout import engine (PLAN.md task M9.3; spec A2; invariant 13): turns the
// events the Takeout parsers read (shared/takeout.js, task M9.2) into new sessions, and
// gives the phone videos the YouTube history page recorded (`source: 'yt_account'`, spec
// B3b) their exact start time.
//
// The pure part (takeoutSessionId, existingLookup, planTakeoutImport) never touches
// chrome.* or the database: it takes the events, the sessions already stored and the
// times as arguments, so node --test drives it (tests/takeout-import.test.js). The writer,
// createTakeoutImport, works through the `store` the service worker gives it. Nothing here
// leaves the browser: the Takeout files are read by an extension page.

import { domainOf, extractSearch, hashString, localDay, nextLocalMidnight, youtubePageInfo, youtubeTitle } from '../shared/utils.js';
import { DEFAULT_CATEGORY } from './sessions.js';
import { LAST_VISIT_MS, MAX_ESTIMATE_MS } from './history-sync.js';

/** The `meta` key holding the import's progress (see createTakeoutImport). */
export const TAKEOUT_IMPORT_META_KEY = 'takeoutImport';

/**
 * The message an extension page sends to import events: `{ type, events }`, or
 * `{ type, importId, count }` once it has sent the `count` events in parts (see
 * TAKEOUT_PART_MESSAGE).
 */
export const TAKEOUT_IMPORT_MESSAGE = 'takeout-import';

/**
 * A part of the events of one import: `{ type, importId, events }`. A message has a size
 * limit (64 MiB in Chrome) that a whole watch history can pass, so the dashboard sends the
 * events in parts and then TAKEOUT_IMPORT_MESSAGE with their `importId` and `count`
 * (PLAN.md task M9.4).
 */
export const TAKEOUT_PART_MESSAGE = 'takeout-import-part';

/** The message the service worker sends to the extension pages after every step of an import. */
export const TAKEOUT_PROGRESS_MESSAGE = 'takeout-import-progress';

/** How far apart an imported event and a stored session may start and still be the same thing. */
export const MATCH_WINDOW_MS = 10 * 60 * 1000;

/** The longest estimate of an imported video: it lasts until the next event, at most this. */
export const VIDEO_MAX_MS = 20 * 60 * 1000;

/** How many sessions are written (or updated) at a time (PLAN.md phase M9: batches of 1,000). */
export const TAKEOUT_WRITE_BATCH = 1000;

/** How many days have their summary recomputed at a time. */
export const TAKEOUT_SUMMARY_BATCH = 50;

/**
 * Why an event became no session, as counted in `skipped`:
 * - `invalid`: not an event the parsers produce (no time, no key, unknown kind);
 * - `duplicate`: the same record appeared earlier among the events (a file chosen twice);
 * - `imported`: its session is already stored, from an earlier import;
 * - `recorded`: it matches a session already recorded (a backfilled visit, a video
 *   recorded on the PC or by the phone's sync, a `yt_account` video already exact);
 * - `live`: a search or a page from the time live recording began, which recorded them;
 * - `covered`: a page from the period the backfill of this PC's history covers (M9.1);
 * - `filtered`: the writer's privacy filter dropped it (blacklisted domain, B7).
 */
export const SKIP_REASONS = Object.freeze(['invalid', 'duplicate', 'imported', 'recorded', 'live', 'covered', 'filtered']);

/** States of `meta.takeoutImport` an interrupted import leaves behind. */
const UNFINISHED_STATES = new Set(['planning', 'writing', 'summaries']);

const YOUTUBE_TITLE_SUFFIX = / - YouTube$/;

const SEARCH_ENGINES = new Set(['youtube', 'google']);

/** The id of the session imported from the Takeout record `sourceKey` (PLAN.md invariant 9). */
export function takeoutSessionId(sourceKey) {
  return `takeout-${hashString(sourceKey)}`;
}

function emptySkipped() {
  return Object.fromEntries(SKIP_REASONS.map((reason) => [reason, 0]));
}

/** True for an event of shared/takeout.js the import can use. */
function isUsableEvent(event) {
  if (!event || typeof event !== 'object') return false;
  if (!Number.isFinite(event.time) || typeof event.sourceKey !== 'string' || event.sourceKey === '') return false;
  if (event.kind === 'yt-watch') return typeof event.videoId === 'string' && event.videoId !== '';
  if (event.kind === 'search') return SEARCH_ENGINES.has(event.engine) && typeof event.query === 'string' && event.query !== '';
  if (event.kind === 'page') return typeof event.url === 'string' && event.url !== '';
  return false;
}

/**
 * What the writer must read from the database before planning: the ids the events would
 * get (`ids`), the videos they name (`videoIds`), and the window in which a stored search
 * can match an imported one (`searchFrom`..`searchTo`, both included; null when no
 * search can be imported, i.e. none before `trackingStartedAt`).
 */
export function existingLookup(events, { trackingStartedAt }) {
  const ids = new Set();
  const videoIds = new Set();
  let first = Infinity;
  let last = -Infinity;
  for (const event of Array.isArray(events) ? events : []) {
    if (!isUsableEvent(event)) continue;
    ids.add(takeoutSessionId(event.sourceKey));
    if (event.kind === 'yt-watch') videoIds.add(event.videoId);
    if (event.kind === 'search' && event.time < trackingStartedAt) {
      first = Math.min(first, event.time);
      last = Math.max(last, event.time);
    }
  }
  const searches = Number.isFinite(first);
  return {
    ids: [...ids],
    videoIds: [...videoIds],
    searchFrom: searches ? first - MATCH_WINDOW_MS : null,
    searchTo: searches ? last + MATCH_WINDOW_MS : null,
  };
}

/** The `yt` field of a session of video `videoId`. */
function ytFields(videoId, { channel = null, channelUrl = null, isShort = false } = {}) {
  return {
    videoId,
    channel: typeof channel === 'string' ? channel : null,
    channelUrl: typeof channelUrl === 'string' ? channelUrl : null,
    isShort,
    videoDurationSec: null,
    // Takeout says a video was opened, never how much of it was watched.
    watchedSec: null,
    maxPositionSec: null,
  };
}

/** A session record of an event, before its duration is known (it ends where it starts). */
function draft(id, event, device, now, fields) {
  return {
    id,
    start: event.time,
    end: event.time,
    durationSec: 0,
    day: localDay(event.time),
    device,
    source: 'takeout',
    url: fields.url,
    domain: domainOf(fields.url),
    title: fields.title,
    mode: 'foreground',
    timePrecision: 'exact',
    estimated: true,
    category: DEFAULT_CATEGORY,
    categorySource: 'default',
    yt: fields.yt ?? null,
    search: fields.search ?? null,
    updatedAt: now,
  };
}

/**
 * The session of a watched video. A YouTube Music video keeps the music.youtube.com
 * address, so the classifier's rules decide whether it is "musica e podcast".
 */
function videoDraft(id, event, device, now) {
  const host = event.music === true ? 'music.youtube.com' : 'www.youtube.com';
  return draft(id, event, device, now, {
    url: `https://${host}/watch?v=${encodeURIComponent(event.videoId)}`,
    title: typeof event.title === 'string' ? event.title : '',
    yt: ytFields(event.videoId, { channel: event.channel, channelUrl: event.channelUrl }),
  });
}

/** The session of a search, with the address of its results page as stored when visited. */
function searchDraft(id, event, now) {
  const { engine, query } = event;
  const youtube = engine === 'youtube';
  const url = youtube
    ? `https://www.youtube.com/results?${new URLSearchParams({ search_query: query })}`
    : `https://www.google.com/search?${new URLSearchParams({ q: query })}`;
  return draft(id, event, 'unknown', now, {
    url,
    title: youtube ? youtubeTitle({ kind: 'search', query }) : query,
    search: { engine, query },
  });
}

/** The session of a visited page; a video's page carries the `yt` field, as in the backfill (M9.1). */
function pageDraft(id, event, now) {
  const info = youtubePageInfo(event.url);
  const isVideo = info?.kind === 'watch' || info?.kind === 'shorts';
  const title = typeof event.title === 'string' ? event.title : '';
  return draft(id, event, 'unknown', now, {
    url: event.url,
    title: isVideo ? title.replace(YOUTUBE_TITLE_SUFFIX, '') : title,
    yt: isVideo ? ytFields(info.videoId, { isShort: info.kind === 'shorts' }) : null,
    search: extractSearch(event.url),
  });
}

function compareDrafts(a, b) {
  return a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Gives the drafts of one device their durations: sorted by time, a video lasts until the
 * next event, at most VIDEO_MAX_MS; a page until the next event, at most MAX_ESTIMATE_MS,
 * and LAST_VISIT_MS when it is the last of the series (as B3a's visits); a search lasts 0.
 * An estimate that would cross local midnight ends there: a session belongs to one day.
 */
function estimateDurations(drafts) {
  const sorted = [...drafts].sort(compareDrafts);
  return sorted.map((session, i) => {
    const next = sorted[i + 1];
    const gap = next ? next.start - session.start : Infinity;
    let ms = 0;
    if (session.kind === 'yt-watch') ms = Math.min(gap, VIDEO_MAX_MS);
    else if (session.kind === 'page') ms = next ? Math.min(gap, MAX_ESTIMATE_MS) : LAST_VISIT_MS;
    const end = Math.min(session.start + ms, nextLocalMidnight(session.start));
    const { kind: _kind, ...record } = session;
    return { ...record, end, durationSec: Math.round((end - session.start) / 1000) };
  });
}

/** `key → starts` of the sessions among `sessions`, for the keys `keyOf` gives (null: none). */
function startsByKey(sessions, keyOf) {
  const index = new Map();
  for (const session of sessions) {
    const key = keyOf(session);
    if (key === null || !Number.isFinite(session.start)) continue;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(session.start);
  }
  return index;
}

/** True when a session's start only stands for its day or its read time (B3b's 'day' and 'approx'). */
function isPlaceholderStart(session) {
  return session.timePrecision === 'approx' || session.timePrecision === 'day';
}

function startsNear(index, key, time) {
  return (index.get(key) ?? []).some((start) => Math.abs(start - time) <= MATCH_WINDOW_MS);
}

function searchKey(engine, query) {
  return `${engine}\u0000${query}`;
}

function videoDayKey(videoId, day) {
  return `${videoId}|${day}`;
}

/**
 * The plan of a Takeout import (PLAN.md task M9.3; spec A2; invariant 13): which sessions
 * to add, which stored sessions to update and how many events are skipped, per reason
 * (SKIP_REASONS). Importing the same events again, against the result, adds and updates
 * nothing: every imported session has the id `takeout-<hash of sourceKey>`, and the only
 * change ever made to a stored session is the exact start of a `yt_account` video.
 *
 * `existing` are the stored sessions the events can match (existingLookup says which).
 * `trackingStartedAt` is when live recording began, `backfillOldest` the start of the
 * oldest visit the backfill of this PC's history imported (null: it covers nothing), `now`
 * the `updatedAt` of the new records.
 *
 * Of the videos of one video on one day, the earliest gives the `yt_account` session of
 * that video and day its exact start (`start`, `end`, `timePrecision: 'exact'`; the
 * duration and the day stay, and one already exact is left alone), whatever the period:
 * the history page's first read records the days before live recording began too.
 * Before `trackingStartedAt` (the past), with `device: 'unknown'`:
 * - another video is skipped when a session of the same video starts within
 *   MATCH_WINDOW_MS (a backfilled visit, or a page this import adds), otherwise added;
 * - a search is skipped when a session with the same engine and query starts within
 *   MATCH_WINDOW_MS, otherwise added, lasting 0;
 * - a page is added only when older than `backfillOldest` (newer ones are the backfill's).
 * From `trackingStartedAt` on, live recording has the searches and pages; another video
 * matching a session of the video that day (the PC's, or a phone visit B3a read) is
 * skipped; the others are added with `device: 'phone'`, videos the 20-minute sync missed.
 *
 * Returns `{ add, update, skipped }`: `add` the new session records, oldest first, with
 * the durations estimateDurations gives them per device; `update` `{ key, day, changes }`
 * entries; `skipped` a count per reason.
 */
export function planTakeoutImport(events, existing, { trackingStartedAt, backfillOldest = null, now = trackingStartedAt }) {
  if (!Number.isFinite(trackingStartedAt)) throw new Error(`invalid trackingStartedAt: ${trackingStartedAt}`);
  const skipped = emptySkipped();
  const stored = (Array.isArray(existing) ? existing : []).filter((session) => session && typeof session.id === 'string');
  const storedIds = new Set(stored.map((session) => session.id));
  const covers = Number.isFinite(backfillOldest);

  const seen = new Set();
  const pages = [];
  const videos = [];
  const pastSearches = [];
  for (const event of Array.isArray(events) ? events : []) {
    if (!isUsableEvent(event)) {
      skipped.invalid += 1;
      continue;
    }
    const id = takeoutSessionId(event.sourceKey);
    if (seen.has(id)) {
      skipped.duplicate += 1;
      continue;
    }
    seen.add(id);
    if (storedIds.has(id)) {
      skipped.imported += 1;
      continue;
    }
    if (event.kind === 'yt-watch') videos.push({ id, event });
    else if (event.time >= trackingStartedAt) skipped.live += 1;
    else if (event.kind === 'search') pastSearches.push({ id, event });
    else if (covers && event.time >= backfillOldest) skipped.covered += 1;
    else pages.push({ ...pageDraft(id, event, now), kind: 'page' });
  }

  // Videos, first: the phone videos the history page recorded (B3b) get their exact start.
  // The page's first read also records the days before live recording began, so this
  // applies to the past too: otherwise those videos would be counted twice.
  const accountSessions = new Map();
  const recordedVideoDays = new Set();
  for (const session of stored) {
    const videoId = session.yt?.videoId;
    if (typeof videoId !== 'string' || typeof session.day !== 'string') continue;
    const key = videoDayKey(videoId, session.day);
    if (session.source === 'yt_account') accountSessions.set(key, session);
    else if (session.source !== 'takeout') recordedVideoDays.add(key);
  }
  const update = [];
  const claimed = new Set();
  const unclaimed = [];
  videos.sort((a, b) => a.event.time - b.event.time || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const { id, event } of videos) {
    const key = videoDayKey(event.videoId, localDay(event.time));
    const account = accountSessions.get(key);
    if (account && !claimed.has(key)) {
      claimed.add(key);
      if (account.timePrecision === 'exact') {
        skipped.recorded += 1;
      } else {
        const length = account.end - account.start;
        const start = event.time;
        update.push({
          key: account.id,
          day: account.day,
          // Matched by day, so the day stays: only the times move.
          changes: { start, end: start + (Number.isFinite(length) && length > 0 ? length : 0), timePrecision: 'exact' },
        });
      }
      continue;
    }
    unclaimed.push({ id, event, key });
  }

  // The ±10-minute references are the sessions as this plan leaves them, so planning the
  // same events again, against the result, decides the same way: a stored session or a
  // page added now, a `yt_account` start made exact here at its exact time, and no start
  // that is still a placeholder (B3b dates a video by its read or by noon, not a viewing).
  const madeExact = new Map(update.map((entry) => [entry.key, entry.changes]));
  const references = [
    ...stored.flatMap((session) => {
      const changes = madeExact.get(session.id);
      if (changes) return [{ ...session, ...changes }];
      return isPlaceholderStart(session) ? [] : [session];
    }),
    ...pages,
  ];
  const videoStarts = startsByKey(references, (s) => (typeof s.yt?.videoId === 'string' ? s.yt.videoId : null));
  const searchStarts = startsByKey(references, (s) =>
    typeof s.search?.engine === 'string' && typeof s.search?.query === 'string' ? searchKey(s.search.engine, s.search.query) : null,
  );
  const past = [...pages];
  for (const { id, event } of pastSearches) {
    if (startsNear(searchStarts, searchKey(event.engine, event.query), event.time)) skipped.recorded += 1;
    else past.push({ ...searchDraft(id, event, now), kind: 'search' });
  }

  const phone = [];
  for (const { id, event, key } of unclaimed) {
    if (event.time < trackingStartedAt) {
      if (startsNear(videoStarts, event.videoId, event.time)) skipped.recorded += 1;
      else past.push({ ...videoDraft(id, event, 'unknown', now), kind: 'yt-watch' });
    } else if (recordedVideoDays.has(key)) {
      skipped.recorded += 1;
    } else {
      phone.push({ ...videoDraft(id, event, 'phone', now), kind: 'yt-watch' });
    }
  }

  const add = [...estimateDurations(past), ...estimateDurations(phone)].sort(compareDrafts);
  return { add, update, skipped };
}

/**
 * The writer of a Takeout import, driven by the `takeout-import` message.
 *
 * `store` gives `getMeta(key)`, `setMeta(key, value)`, `trackingStartedAt()` (set first
 * when absent, PLAN.md phase M9), `backfillOldest()` (number or null),
 * `existingSessions(lookup)` (the stored sessions existingLookup describes),
 * `putNewSessions(records)` (classifier, privacy filter, ytSeen rows, `bulkPut`; skips the
 * ids already stored; no summaries; resolves to the records written),
 * `updateSessions(updates)` (`{ key, changes }` entries), `recomputeSummaries(days)`,
 * `announce(days)` (the `data-changed` message) and `progress(state)` (sends
 * TAKEOUT_PROGRESS_MESSAGE to the extension pages). `now` is the clock.
 *
 * Progress is kept in `meta.takeoutImport`: `state` is 'planning', 'writing' (`done` and
 * `total` count sessions), 'summaries' (`done` and `total` count days) and at last 'done',
 * with `added`, `updated`, `skipped` (per reason), `oldest` and `newest` (the earliest and
 * latest start imported or made exact, or null), and `days` (the days whose summary is
 * still to recompute). After every step the same object goes to `progress`. A stop of the
 * worker interrupts the writing for good (the events lived in the message), not the
 * summaries: resume() recomputes the days left, and the import ends 'interrupted' or
 * 'done'. Importing the same events again writes only what the first run did not.
 */
export function createTakeoutImport({ store, now = () => Date.now() }) {
  let queue = Promise.resolve();

  async function save(progress) {
    const copy = { ...progress, skipped: { ...progress.skipped }, days: [...progress.days] };
    await store.setMeta(TAKEOUT_IMPORT_META_KEY, copy);
    try {
      await store.progress?.(copy);
    } catch {
      // Nobody listening is normal: the import goes on without a page open.
    }
  }

  /** Recomputes the summaries of `progress.days`, TAKEOUT_SUMMARY_BATCH days at a time. */
  async function recomputeSummaries(progress) {
    Object.assign(progress, { state: 'summaries', done: 0, total: progress.days.length });
    await save(progress);
    while (progress.days.length > 0) {
      const slice = progress.days.slice(0, TAKEOUT_SUMMARY_BATCH);
      await store.recomputeSummaries(slice);
      progress.days = progress.days.slice(TAKEOUT_SUMMARY_BATCH);
      progress.done += slice.length;
      await save(progress);
      await store.announce?.(slice);
    }
  }

  function result(progress) {
    const { days: _days, ...rest } = progress;
    return { ...rest, skipped: { ...progress.skipped } };
  }

  async function importEvents(events) {
    const startedAt = now();
    const progress = {
      state: 'planning',
      startedAt,
      done: 0,
      total: 0,
      added: 0,
      updated: 0,
      skipped: emptySkipped(),
      oldest: null,
      newest: null,
      days: [],
    };
    await save(progress);
    try {
      const list = Array.isArray(events) ? events : [];
      const trackingStartedAt = await store.trackingStartedAt();
      const backfillOldest = await store.backfillOldest();
      const existing = await store.existingSessions(existingLookup(list, { trackingStartedAt }));
      const plan = planTakeoutImport(list, existing, { trackingStartedAt, backfillOldest, now: startedAt });
      // A loop, not Math.min(...starts): a watch history can hold more starts than a call has arguments.
      let oldest = null;
      let newest = null;
      for (const start of [...plan.add.map((record) => record.start), ...plan.update.map((entry) => entry.changes.start)]) {
        if (oldest === null || start < oldest) oldest = start;
        if (newest === null || start > newest) newest = start;
      }
      Object.assign(progress, {
        state: 'writing',
        total: plan.add.length + plan.update.length,
        skipped: plan.skipped,
        oldest,
        newest,
      });
      await save(progress);

      const days = new Set();
      for (let i = 0; i < plan.add.length; i += TAKEOUT_WRITE_BATCH) {
        const batch = plan.add.slice(i, i + TAKEOUT_WRITE_BATCH);
        const written = await store.putNewSessions(batch);
        const count = Array.isArray(written) ? written.length : 0;
        for (const record of Array.isArray(written) ? written : []) days.add(record.day);
        progress.added += count;
        progress.skipped.filtered += batch.length - count;
        progress.done += batch.length;
        progress.days = [...days];
        await save(progress);
      }
      for (let i = 0; i < plan.update.length; i += TAKEOUT_WRITE_BATCH) {
        const batch = plan.update.slice(i, i + TAKEOUT_WRITE_BATCH);
        await store.updateSessions(batch.map(({ key, changes }) => ({ key, changes })));
        for (const entry of batch) days.add(entry.day);
        progress.updated += batch.length;
        progress.done += batch.length;
        progress.days = [...days];
        await save(progress);
      }

      progress.days = [...days].sort();
      await recomputeSummaries(progress);
      progress.state = 'done';
      await save(progress);
      return result(progress);
    } catch (error) {
      progress.state = 'error';
      progress.error = String(error?.message ?? error);
      await save(progress);
      throw error;
    }
  }

  /** Finishes an import the worker's stop interrupted: the summaries of the days written. */
  async function finishInterrupted() {
    const stored = await store.getMeta(TAKEOUT_IMPORT_META_KEY);
    if (!UNFINISHED_STATES.has(stored?.state)) return null;
    const progress = {
      ...stored,
      skipped: { ...emptySkipped(), ...stored.skipped },
      days: Array.isArray(stored.days) ? stored.days.filter((day) => typeof day === 'string') : [],
    };
    const wasWriting = stored.state !== 'summaries';
    await recomputeSummaries(progress);
    progress.state = wasWriting ? 'interrupted' : 'done';
    await save(progress);
    return result(progress);
  }

  function enqueue(task) {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  }

  return {
    /**
     * Imports `events` (shared/takeout.js) and resolves to the final `meta.takeoutImport`
     * without `days`. Imports never overlap: a second one waits for the first.
     */
    run(events) {
      return enqueue(() => importEvents(events));
    },

    /** At the worker's start: finishes an import its last stop interrupted, else nothing. */
    resume() {
      return enqueue(finishInterrupted);
    },
  };
}

/**
 * The parts of one import while they arrive (TAKEOUT_PART_MESSAGE): only the latest
 * import's are kept, and only until the import starts. They are a copy of the files the
 * owner chose, nothing that cannot be sent again: when the worker stops in the middle,
 * take() fails and the import is started again from the page.
 */
export function createTakeoutParts() {
  let staged = null;
  return {
    /** Adds `events` to the import `importId` (a new id drops the parts of any other). */
    add(importId, events) {
      if (typeof importId !== 'string' || importId === '') throw new Error('takeout part without an import id');
      if (staged?.importId !== importId) staged = { importId, events: [] };
      for (const event of Array.isArray(events) ? events : []) staged.events.push(event);
      return staged.events.length;
    },

    /** The events of `importId`, which must be `count`; the parts are dropped either way. */
    take(importId, count) {
      const found = staged?.importId === importId ? staged.events : null;
      staged = null;
      if (!found || found.length !== count) {
        throw new Error(
          `parte dei dati non è arrivata al service worker (${found?.length ?? 0} eventi su ${count}): riprova l'importazione`,
        );
      }
      return found;
    },
  };
}
